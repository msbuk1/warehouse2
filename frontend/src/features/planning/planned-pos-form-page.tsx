import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { formatQuantity, formatTimestamp } from "@/features/inventory/format";
import {
  formatMoneyGBP,
  normalizeDecimalText,
} from "@/features/ledger/format";
import { ReasonDialog } from "@/features/ledger/reason-dialog";
import { isReauthenticationRequired } from "@/features/identity/errors";
import { ReauthDialog } from "@/features/identity/reauth-dialog";
import { ApiError, type ApiResult } from "@/lib/api/client";
import type { ProductRecord } from "@/lib/api/catalog";
import {
  productsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import { suppliersQueryOptions } from "@/features/partners/queries";
import { purchaseOrderQueryOptions } from "@/features/purchasing/queries";
import { isPositiveQuantity, isValidUnitCost } from "@/features/purchasing/schemas";
import type { PlannedPoOut } from "./api";
import {
  estimatedLineTotal,
  plannedPoEstimatedTotal,
  plannedPoStatusTone,
} from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { HorizonBanner } from "./horizon-banner";
import {
  productPickerColumns,
  supplierLabel,
  supplierPickerColumns,
  warehouseLabel,
  warehousePickerColumns,
} from "./pickers";
import {
  approvalQueryOptions,
  cancelPlannedPoAndInvalidate,
  createPlannedPoAndInvalidate,
  decidePlannedPoAndInvalidate,
  plannedPoQueryOptions,
  planningKeys,
  releasePlannedPoAndInvalidate,
  submitPlannedPoAndInvalidate,
  updatePlannedPoAndInvalidate,
} from "./queries";

export interface PlannedPoFormPageProps {
  plannedPoId?: string;
  canCreate: boolean;
  canEdit: boolean;
  canCancel: boolean;
  canRelease: boolean;
  canViewReleasedPo?: boolean;
}

interface DraftLine {
  key: string;
  id: string | null;
  productId: string;
  quantity: string;
  requiredDate: string;
  estimatedUnitCost: string;
  notes: string;
  sourceSuggestionId: string | null;
}

let draftLineCounter = 0;

function blankLine(): DraftLine {
  draftLineCounter += 1;
  return {
    key: `planned-po-line-${draftLineCounter}`,
    id: null,
    productId: "",
    quantity: "",
    requiredDate: "",
    estimatedUnitCost: "",
    notes: "",
    sourceSuggestionId: null,
  };
}

function draftLineFromServer(
  line: PlannedPoOut["lines"][number],
): DraftLine {
  draftLineCounter += 1;
  return {
    key: `planned-po-line-${draftLineCounter}`,
    id: line.id,
    productId: line.product_id,
    quantity: line.quantity,
    requiredDate: line.required_date ?? "",
    estimatedUnitCost: line.estimated_unit_cost ?? "",
    notes: line.notes ?? "",
    sourceSuggestionId: line.source_suggestion_id,
  };
}

function isValidDateText(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

/**
 * One form screen for new and existing planned purchase orders (feature
 * 19), following the PO form pattern: header pickers, an editable line
 * grid while DRAFT, and an approval panel. The backend detail payload has
 * no approval status/value fields, so the panel optionally reads the
 * approval record (`approvals:view`) for its summary and pending state.
 * Money and quantities stay decimal strings end to end.
 */
export function PlannedPoFormPage({
  plannedPoId,
  canCreate,
  canEdit,
  canCancel,
  canRelease,
  canViewReleasedPo = false,
}: PlannedPoFormPageProps) {
  const isNew = plannedPoId === undefined;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const detailQuery = useQuery({
    ...plannedPoQueryOptions(plannedPoId ?? ""),
    enabled: !isNew,
  });

  const [detail, setDetail] = useState<PlannedPoOut | null>(null);
  const [etag, setEtag] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [requestedDate, setRequestedDate] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<DraftLine[]>(() => [blankLine()]);
  const [isDirty, setIsDirty] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [supplierPickerOpen, setSupplierPickerOpen] = useState(false);
  const [warehousePickerOpen, setWarehousePickerOpen] = useState(false);
  const [productPickerIndex, setProductPickerIndex] = useState<number | null>(null);
  const [removeIndex, setRemoveIndex] = useState<number | null>(null);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitReason, setSubmitReason] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [decideOpen, setDecideOpen] = useState(false);
  const [decideDecision, setDecideDecision] = useState<"APPROVED" | "REJECTED">(
    "APPROVED",
  );
  const [decideReason, setDecideReason] = useState("");
  const [decideError, setDecideError] = useState<string | null>(null);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [releasedPo, setReleasedPo] = useState<{
    id: string;
    documentNumber: string;
  } | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const initializedRef = useRef<string | null>(null);

  const applyResult = useCallback((result: ApiResult<PlannedPoOut>) => {
    const data = result.data;
    setDetail(data);
    setEtag(result.etag ?? `"${data.version}"`);
    setSupplierId(data.supplier_id ?? "");
    setWarehouseId(data.warehouse_id ?? "");
    setRequestedDate(data.requested_date ?? "");
    setNotes(data.notes ?? "");
    setLines(data.lines.length > 0 ? data.lines.map(draftLineFromServer) : [blankLine()]);
    setIsDirty(false);
    if (data.released_po_id) {
      setReleasedPo((current) =>
        current && current.id === data.released_po_id
          ? current
          : { id: data.released_po_id as string, documentNumber: "" },
      );
    }
  }, []);

  useEffect(() => {
    if (isNew || !detailQuery.data || initializedRef.current === plannedPoId) {
      return;
    }
    initializedRef.current = plannedPoId ?? null;
    applyResult(detailQuery.data);
  }, [applyResult, detailQuery.data, isNew, plannedPoId]);

  // Reference data ------------------------------------------------------------
  const suppliersQuery = useQuery(
    suppliersQueryOptions({ isActive: true, pageSize: 100 }),
  );
  const suppliers = useMemo(
    () => suppliersQuery.data?.data ?? [],
    [suppliersQuery.data?.data],
  );
  const supplierById = useMemo(
    () => new Map(suppliers.map((row) => [row.id, row])),
    [suppliers],
  );
  const warehousesQuery = useQuery(
    warehousesQueryOptions({ isActive: true, pageSize: 100 }),
  );
  const warehouses = useMemo(
    () => warehousesQuery.data?.data ?? [],
    [warehousesQuery.data?.data],
  );
  const warehouseById = useMemo(
    () => new Map(warehouses.map((row) => [row.id, row])),
    [warehouses],
  );
  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const products = useMemo(
    () => (productsQuery.data?.data ?? []).filter((row) => row.is_active),
    [productsQuery.data?.data],
  );
  const productById = useMemo(
    () => new Map(products.map((row) => [row.id, row])),
    [products],
  );

  const approvalQuery = useQuery(
    approvalQueryOptions(detail?.approval_id ?? ""),
  );
  const approval = approvalQuery.data ?? null;
  const approvalStatus = approval?.status ?? null;
  const isPendingApproval = approvalStatus === "PENDING";

  const releasedPoQuery = useQuery({
    ...purchaseOrderQueryOptions(detail?.released_po_id ?? ""),
    enabled: Boolean(detail?.released_po_id) && canViewReleasedPo,
  });
  const releasedPoId = releasedPo?.id ?? detail?.released_po_id ?? null;
  const releasedPoNumber =
    releasedPo?.documentNumber ||
    releasedPoQuery.data?.data.document_number ||
    null;

  // Derived state -------------------------------------------------------------
  const status = detail?.status ?? null;
  const editable = isNew
    ? canCreate
    : Boolean(detail && status === "DRAFT" && canEdit && !isPendingApproval);
  const showSubmit =
    !isNew && detail !== null && status === "DRAFT" && canCreate && !isPendingApproval;
  const showDecide =
    !isNew &&
    detail !== null &&
    status === "DRAFT" &&
    canRelease &&
    (isPendingApproval || (Boolean(detail.approval_id) && approvalStatus === null));
  const showRelease = !isNew && detail !== null && status === "APPROVED" && canRelease;
  const showCancel =
    !isNew &&
    detail !== null &&
    (status === "DRAFT" || status === "APPROVED") &&
    canCancel;

  const pickedLines = useMemo(
    () => lines.filter((line) => line.productId),
    [lines],
  );
  const lineErrors = useMemo(
    () =>
      lines.map((line) => {
        const picked = Boolean(line.productId);
        return {
          quantity: picked && !isPositiveQuantity(line.quantity),
          cost:
            picked &&
            line.estimatedUnitCost.trim() !== "" &&
            !isValidUnitCost(line.estimatedUnitCost),
          date:
            picked &&
            line.requiredDate.trim() !== "" &&
            !isValidDateText(line.requiredDate),
        };
      }),
    [lines],
  );
  const linesValid =
    pickedLines.length > 0 &&
    lineErrors.every((error) => !error.quantity && !error.cost && !error.date);
  const estimatedTotal = useMemo(
    () =>
      plannedPoEstimatedTotal(
        pickedLines.map((line) => ({
          quantity: line.quantity || "0",
          estimated_unit_cost:
            line.estimatedUnitCost.trim() === ""
              ? null
              : line.estimatedUnitCost.trim(),
        })),
      ),
    [pickedLines],
  );

  const supplierDisplay = supplierId
    ? (supplierById.get(supplierId)
      ? supplierLabel(supplierById.get(supplierId) as NonNullable<ReturnType<typeof supplierById.get>>)
      : "")
    : "";
  const warehouseDisplay = warehouseId
    ? (warehouseById.get(warehouseId)
      ? warehouseLabel(warehouseById.get(warehouseId) as NonNullable<ReturnType<typeof warehouseById.get>>)
      : "")
    : "";

  const currentEtag = (): string => {
    if (etag) return etag;
    if (detail) return `"${detail.version}"`;
    throw new Error("THE RECORD ETAG IS NOT AVAILABLE. RELOAD THE RECORD AND TRY AGAIN.");
  };

  const buildPayload = () => ({
    supplier_id: supplierId,
    warehouse_id: warehouseId,
    requested_date: requestedDate.trim() || null,
    notes: notes.trim() || null,
    lines: pickedLines.map((line) => ({
      product_id: line.productId,
      quantity: normalizeDecimalText(line.quantity),
      required_date: line.requiredDate.trim() || null,
      estimated_unit_cost:
        line.estimatedUnitCost.trim() === ""
          ? null
          : normalizeDecimalText(line.estimatedUnitCost),
      notes: line.notes.trim() || null,
      ...(line.sourceSuggestionId
        ? { source_suggestion_id: line.sourceSuggestionId }
        : {}),
    })),
  });

  const handleSave = async () => {
    if (busyAction) return;
    setFormError(null);
    if (!supplierId || !warehouseId || !linesValid) {
      setFormError(
        "SUPPLIER, WAREHOUSE AND AT LEAST ONE VALID LINE ARE REQUIRED (QUANTITY ABOVE ZERO).",
      );
      return;
    }
    setBusyAction("SAVE");
    try {
      const payload = buildPayload();
      if (isNew) {
        const created = await createPlannedPoAndInvalidate(queryClient, payload);
        applyResult(created);
        showToast("PLANNED PO CREATED.");
        void navigate({
          to: "/planning/planned-pos/$plannedPoId",
          params: { plannedPoId: created.data.id },
          replace: true,
        });
        return;
      }
      if (!detail) {
        throw new Error("THE PLANNED PO IS NOT LOADED.");
      }
      const patched = await updatePlannedPoAndInvalidate(
        queryClient,
        detail.id,
        payload,
        currentEtag(),
      );
      applyResult(patched);
      showToast("PLANNED PO SAVED.");
    } catch (error) {
      setFormError(
        apiErrorMessage(error, "THE PLANNED PO COULD NOT BE SAVED."),
      );
      if (error instanceof ApiError && error.status === 409 && !isNew) {
        const fresh = await detailQuery.refetch();
        if (fresh.data) {
          applyResult(fresh.data);
        }
      }
    } finally {
      setBusyAction(null);
    }
  };

  const invalidateApproval = (approvalId: string | null) => {
    if (approvalId) {
      void queryClient.invalidateQueries({
        queryKey: planningKeys.approval(approvalId),
      });
    }
  };

  const submit = useMutation({
    mutationFn: (reason: string) => {
      if (!detail) throw new Error("THE PLANNED PO IS NOT LOADED.");
      return submitPlannedPoAndInvalidate(queryClient, detail.id, reason);
    },
    onSuccess: (result) => {
      applyResult(result);
      invalidateApproval(result.data.approval_id);
      setSubmitOpen(false);
      setSubmitReason("");
      setSubmitError(null);
      showToast(
        result.data.status === "APPROVED"
          ? "PLANNED PO APPROVED."
          : "SUBMITTED FOR APPROVAL.",
      );
    },
    onError: (error) => {
      setSubmitError(
        apiErrorMessage(error, "THE PLANNED PO COULD NOT BE SUBMITTED."),
      );
    },
  });

  const decide = useMutation({
    mutationFn: (input: { decision: "APPROVED" | "REJECTED"; reason: string }) => {
      if (!detail) throw new Error("THE PLANNED PO IS NOT LOADED.");
      return decidePlannedPoAndInvalidate(
        queryClient,
        detail.id,
        input.decision,
        input.reason,
      );
    },
    onSuccess: (result) => {
      applyResult(result);
      invalidateApproval(result.data.approval_id);
      setDecideOpen(false);
      setDecideReason("");
      setDecideError(null);
      showToast("APPROVAL DECISION RECORDED.");
    },
    onError: (error) => {
      if (isReauthenticationRequired(error)) {
        setReauthOpen(true);
        return;
      }
      setDecideError(
        apiErrorMessage(error, "THE DECISION COULD NOT BE RECORDED."),
      );
    },
  });

  const handleReleaseConfirm = async () => {
    if (!detail || busyAction) return;
    setReleaseError(null);
    setBusyAction("RELEASE");
    try {
      const released = await releasePlannedPoAndInvalidate(queryClient, detail.id);
      setReleasedPo({
        id: released.data.id,
        documentNumber: released.data.document_number,
      });
      setReleaseOpen(false);
      showToast(`RELEASED ONTO ${released.data.document_number}.`);
      const fresh = await detailQuery.refetch();
      if (fresh.data) {
        applyResult(fresh.data);
      }
    } catch (error) {
      setReleaseError(
        apiErrorMessage(error, "THE PLANNED PO COULD NOT BE RELEASED."),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelConfirm = async (reason: string) => {
    if (!detail) return;
    setCancelBusy(true);
    setCancelError(null);
    try {
      const cancelled = await cancelPlannedPoAndInvalidate(
        queryClient,
        detail.id,
        reason,
      );
      applyResult(cancelled);
      setCancelOpen(false);
      showToast("PLANNED PO CANCELLED.");
    } catch (error) {
      setCancelError(
        apiErrorMessage(error, "THE PLANNED PO COULD NOT BE CANCELLED."),
      );
    } finally {
      setCancelBusy(false);
    }
  };

  // Line editing --------------------------------------------------------------
  const updateLine = (index: number, patch: Partial<DraftLine>) => {
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
    setIsDirty(true);
  };

  const handleProductSelect = (product: ProductRecord) => {
    const index = productPickerIndex;
    if (index === null) return;
    setLines((current) =>
      current.map((line, i) =>
        i === index ? { ...line, productId: product.id } : line,
      ),
    );
    setIsDirty(true);
    setProductPickerIndex(null);
  };

  const addLine = () => {
    setLines((current) => [...current, blankLine()]);
    setIsDirty(true);
  };

  const actuallyRemoveLine = (index: number) => {
    setLines((current) => {
      const next = current.filter((_, i) => i !== index);
      return next.length === 0 ? [blankLine()] : next;
    });
    setIsDirty(true);
    setRemoveIndex(null);
  };

  const requestRemoveLine = (index: number) => {
    const line = lines[index];
    if (
      line &&
      (line.productId || line.quantity.trim() || line.estimatedUnitCost.trim())
    ) {
      setRemoveIndex(index);
    } else {
      actuallyRemoveLine(index);
    }
  };

  // Loading / error states ------------------------------------------------------
  if (!isNew && detailQuery.isPending && !detail) {
    return (
      <>
        <PageHeader
          title="PLANNED PO"
          subtitle="LOADING PLANNED PO"
          breadcrumbs={[
            { label: "PLANNING" },
            { label: "PLANNED POS", to: "/planning/planned-pos" },
            { label: "DOCUMENT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING PLANNED PO</strong>
          READING THE PLANNED PO.
        </div>
      </>
    );
  }

  if (!isNew && detailQuery.isError && !detail) {
    return (
      <>
        <PageHeader
          title="PLANNED PO"
          subtitle="THE PLANNED PO COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "PLANNING" },
            { label: "PLANNED POS", to: "/planning/planned-pos" },
            { label: "DOCUMENT" },
          ]}
        />
        <Panel aria-labelledby="planned-po-load-error-title">
          <PanelHead title="PLANNED PO" id="planned-po-load-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                detailQuery.error,
                "THE PLANNED PO COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/planning/planned-pos">
                [ BACK TO PLANNED POS ]
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const title = detail?.document_number ?? "NEW PLANNED PO";
  const warehouseName = warehouseId
    ? (warehouseById.get(warehouseId)?.name ?? "")
    : "";
  const subtitleParts = [
    "PLANNED PURCHASE ORDER",
    detail ? detail.status : "DRAFT",
    warehouseName,
    detail?.currency_code ?? "GBP",
  ].filter(Boolean);

  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitleParts.join(" · ")}
        breadcrumbs={[
          { label: "PLANNING" },
          { label: "PLANNED POS", to: "/planning/planned-pos" },
          { label: detail?.document_number ?? "NEW PLANNED PO" },
        ]}
        unsaved={editable && isDirty}
        actions={
          <>
            {detail ? (
              <span className="doc-status-line">
                <StatusPill tone={plannedPoStatusTone(detail.status)}>
                  <span data-testid="planned-po-detail-status">{detail.status}</span>
                </StatusPill>
              </span>
            ) : null}
            <Link className="btn" to="/planning/planned-pos">
              [ BACK ]
            </Link>
            {editable ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleSave()}
              >
                {busyAction === "SAVE" ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : null}
          </>
        }
      />
      <HorizonBanner />
      {formError ? (
        <div className="error-state" role="alert" data-testid="planned-po-form-error">
          [!] {formError}
        </div>
      ) : null}
      {isPendingApproval ? (
        <div className="empty-state" data-testid="planned-po-pending-banner">
          APPROVAL PENDING — EDITS BLOCKED UNTIL A DECISION IS RECORDED.
        </div>
      ) : null}
      {detail?.status === "APPROVED" ? (
        <div className="empty-state" data-testid="planned-po-approved-banner">
          APPROVED — EDITS BLOCKED. RELEASE TO RAISE THE PURCHASE ORDER.
        </div>
      ) : null}
      {detail?.status === "ORDERED" ? (
        <div className="empty-state" data-testid="planned-po-ordered-banner">
          ORDERED — RELEASED ONTO{" "}
          {releasedPoId ? (
            <Link
              className="row-link"
              to="/purchasing/purchase-orders/$purchaseOrderId"
              params={{ purchaseOrderId: releasedPoId }}
              data-testid="planned-po-released-link"
            >
              [ {releasedPoNumber ?? "VIEW RELEASED PO"} ]
            </Link>
          ) : (
            "A PURCHASE ORDER"
          )}
          .
        </div>
      ) : null}
      {detail?.status === "CANCELLED" ? (
        <div className="empty-state" data-testid="planned-po-cancelled-banner">
          CANCELLED{detail.cancel_reason ? ` — ${detail.cancel_reason}` : ""}
          {detail.cancelled_at
            ? ` · ${formatTimestamp(detail.cancelled_at)}${detail.cancelled_by ? ` · ${detail.cancelled_by}` : ""}`
            : ""}
        </div>
      ) : null}

      <div className="stack">
        <section className="form-section" aria-labelledby="planned-po-header-title">
          <div className="form-section-head">
            <span className="ordinal">01</span>
            <h2 id="planned-po-header-title">PLANNED PO HEADER</h2>
            <span className="panel-meta">{detail?.currency_code ?? "GBP"}</span>
          </div>
          <div className="form-grid">
            <LookupField
              id="planned-po-supplier"
              label="SUPPLIER"
              required
              value={supplierDisplay}
              placeholder="SELECT SUPPLIER"
              disabled={!editable}
              hint="PICKED, NEVER TYPED"
              testId="planned-po-supplier-display"
              onBrowse={() => setSupplierPickerOpen(true)}
              onClear={
                editable
                  ? () => {
                      setSupplierId("");
                      setIsDirty(true);
                    }
                  : undefined
              }
            />
            <LookupField
              id="planned-po-warehouse"
              label="WAREHOUSE"
              required
              value={warehouseDisplay}
              placeholder="SELECT WAREHOUSE"
              disabled={!editable}
              hint="PICKED, NEVER TYPED"
              testId="planned-po-warehouse-display"
              onBrowse={() => setWarehousePickerOpen(true)}
              onClear={
                editable
                  ? () => {
                      setWarehouseId("");
                      setIsDirty(true);
                    }
                  : undefined
              }
            />
            <Field label="REQUESTED DATE" htmlFor="planned-po-requested-date">
              <Input
                id="planned-po-requested-date"
                type="date"
                aria-label="Requested date"
                disabled={!editable}
                value={requestedDate}
                onChange={(event) => {
                  setRequestedDate(event.target.value);
                  setIsDirty(true);
                }}
              />
            </Field>
            <Field label="NOTES" htmlFor="planned-po-notes">
              <Input
                id="planned-po-notes"
                aria-label="Notes"
                autoComplete="off"
                maxLength={500}
                disabled={!editable}
                value={notes}
                placeholder="OPTIONAL NOTE"
                onChange={(event) => {
                  setNotes(event.target.value);
                  setIsDirty(true);
                }}
              />
            </Field>
          </div>
        </section>

        <Panel aria-labelledby="planned-po-lines-title">
          <PanelHead
            title="PLANNED PO LINES"
            id="planned-po-lines-title"
            meta={`${String(pickedLines.length).padStart(2, "0")} LINES`}
          />
          <div className="table-scroll">
            <table className="data-table doc-table doc-edit-table entry-lines-table planned-lines-table">
              <caption className="sr-only">
                Planned purchase order lines with product, quantity, required
                date, estimated unit cost, line total, note and source
                suggestion.
              </caption>
              <thead>
                <tr>
                  <th scope="col">PRODUCT</th>
                  <th scope="col" className="num col-qty">QTY</th>
                  <th scope="col">REQUIRED</th>
                  <th scope="col" className="num col-unit">EST. UNIT COST</th>
                  <th scope="col" className="num col-total">LINE ESTIMATE</th>
                  <th scope="col">NOTE</th>
                  <th scope="col">SOURCE</th>
                  {editable ? <th scope="col" className="col-remove">LINE</th> : null}
                </tr>
              </thead>
              <tbody>
                {lines.map((line, index) => {
                  const product = line.productId
                    ? productById.get(line.productId)
                    : undefined;
                  const errors = lineErrors[index] ?? {
                    quantity: false,
                    cost: false,
                    date: false,
                  };
                  const lineTotal = estimatedLineTotal(
                    line.quantity,
                    line.estimatedUnitCost.trim() === ""
                      ? null
                      : line.estimatedUnitCost.trim(),
                  );
                  return (
                    <tr
                      key={line.key}
                      className={
                        errors.quantity || errors.cost || errors.date
                          ? "is-invalid"
                          : undefined
                      }
                    >
                      <td>
                        {editable ? (
                          <div className="lookup-control">
                            <Input
                              id={`planned-po-line-${index}-product`}
                              aria-label={`Product for line ${index + 1}`}
                              readOnly
                              value={product ? product.sku : ""}
                              placeholder="SELECT PRODUCT"
                              onClick={() => setProductPickerIndex(index)}
                            />
                            <Button
                              type="button"
                              size="sm"
                              aria-label={`Browse product for line ${index + 1}`}
                              onClick={() => setProductPickerIndex(index)}
                            >
                              [ ... ]
                            </Button>
                          </div>
                        ) : product ? (
                          <span>
                            <span className="sku">{product.sku}</span> ·{" "}
                            {product.description}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="num col-qty">
                        {editable ? (
                          <>
                            <Input
                              id={`planned-po-line-${index}-quantity`}
                              aria-label={`Quantity for line ${index + 1}`}
                              inputMode="decimal"
                              style={{ textAlign: "right" }}
                              value={line.quantity}
                              autoComplete="off"
                              placeholder="0"
                              aria-invalid={errors.quantity ? true : undefined}
                              onChange={(event) =>
                                updateLine(index, { quantity: event.target.value })
                              }
                            />
                            {errors.quantity ? (
                              <p className="field-error">[!] QTY MUST BE &gt; 0</p>
                            ) : null}
                          </>
                        ) : (
                          formatQuantity(line.quantity)
                        )}
                      </td>
                      <td>
                        {editable ? (
                          <Input
                            id={`planned-po-line-${index}-required-date`}
                            type="date"
                            aria-label={`Required date for line ${index + 1}`}
                            value={line.requiredDate}
                            aria-invalid={errors.date ? true : undefined}
                            onChange={(event) =>
                              updateLine(index, { requiredDate: event.target.value })
                            }
                          />
                        ) : (
                          line.requiredDate || "—"
                        )}
                      </td>
                      <td className="num col-unit">
                        {editable ? (
                          <Input
                            id={`planned-po-line-${index}-estimated-cost`}
                            aria-label={`Estimated unit cost for line ${index + 1}`}
                            inputMode="decimal"
                            style={{ textAlign: "right" }}
                            value={line.estimatedUnitCost}
                            autoComplete="off"
                            placeholder="0.00"
                            aria-invalid={errors.cost ? true : undefined}
                            onChange={(event) =>
                              updateLine(index, {
                                estimatedUnitCost: event.target.value,
                              })
                            }
                          />
                        ) : line.estimatedUnitCost ? (
                          formatMoneyGBP(line.estimatedUnitCost)
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="num col-total">
                        {lineTotal === null ? "—" : formatMoneyGBP(lineTotal)}
                      </td>
                      <td>
                        {editable ? (
                          <Input
                            id={`planned-po-line-${index}-note`}
                            aria-label={`Note for line ${index + 1}`}
                            autoComplete="off"
                            maxLength={500}
                            value={line.notes}
                            placeholder="OPTIONAL"
                            onChange={(event) =>
                              updateLine(index, { notes: event.target.value })
                            }
                          />
                        ) : (
                          line.notes || "—"
                        )}
                      </td>
                      <td>
                        {line.sourceSuggestionId ? (
                          <StatusPill tone="muted">FROM SUGGESTION</StatusPill>
                        ) : (
                          "—"
                        )}
                      </td>
                      {editable ? (
                        <td className="col-remove">
                          <Button
                            type="button"
                            size="sm"
                            aria-label={`Remove line ${index + 1}`}
                            onClick={() => requestRemoveLine(index)}
                          >
                            [ X ]
                          </Button>
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="doc-summary">
            <div className="doc-summary-left">
              {editable ? (
                <Button type="button" onClick={addLine}>
                  [ ADD LINE ]
                </Button>
              ) : null}
              <p className="doc-summary-note">
                <strong>{String(pickedLines.length).padStart(2, "0")}</strong>{" "}
                LINES · ESTIMATES IN GBP
              </p>
            </div>
            <div className="doc-totals">
              <dl className="totals-list">
                <div className="totals-row is-total">
                  <dt>ESTIMATED TOTAL</dt>
                  <dd data-testid="planned-po-estimate-total">
                    {estimatedTotal === null
                      ? "—"
                      : formatMoneyGBP(estimatedTotal)}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </Panel>

        {!isNew ? (
          <Panel aria-labelledby="planned-po-approval-title">
            <PanelHead
              title="APPROVAL"
              id="planned-po-approval-title"
              meta={detail?.status ?? ""}
            />
            <PanelBody>
              <div data-testid="planned-po-approval-panel">
                {approval ? (
                  <dl>
                    <div className="kv">
                      <dt>APPROVAL STATUS</dt>
                      <dd>
                        <StatusPill
                          tone={
                            approval.status === "PENDING"
                              ? "warning"
                              : approval.status === "APPROVED"
                                ? "success"
                                : "muted"
                          }
                        >
                          <span data-testid="planned-po-approval-status">
                            {approval.status}
                          </span>
                        </StatusPill>
                      </dd>
                    </div>
                    <div className="kv">
                      <dt>VALUE</dt>
                      <dd>{formatMoneyGBP(String(approval.value))}</dd>
                    </div>
                    <div className="kv">
                      <dt>THRESHOLD</dt>
                      <dd>{formatMoneyGBP(String(approval.threshold))}</dd>
                    </div>
                    <div className="kv">
                      <dt>REQUESTED BY</dt>
                      <dd>
                        {approval.requested_by} ·{" "}
                        {formatTimestamp(approval.requested_at)}
                      </dd>
                    </div>
                    {approval.decided_by ? (
                      <div className="kv">
                        <dt>DECIDED BY</dt>
                        <dd>
                          {approval.decided_by} ·{" "}
                          {formatTimestamp(approval.decided_at ?? "")}
                        </dd>
                      </div>
                    ) : null}
                    {approval.decision_reason ? (
                      <div className="kv">
                        <dt>DECISION REASON</dt>
                        <dd>{approval.decision_reason}</dd>
                      </div>
                    ) : approval.reason ? (
                      <div className="kv">
                        <dt>SUBMIT REASON</dt>
                        <dd>{approval.reason}</dd>
                      </div>
                    ) : null}
                  </dl>
                ) : detail?.approval_id ? (
                  <p className="cell-sub" data-testid="planned-po-approval-unknown">
                    APPROVAL RECORDED — SEE THE APPROVALS INBOX FOR DETAIL.
                  </p>
                ) : (
                  <p className="cell-sub">NO APPROVAL SUBMITTED YET.</p>
                )}
              </div>
              <div className="form-actions">
                {showSubmit ? (
                  <>
                    <Button
                      type="button"
                      disabled={isDirty || submit.isPending}
                      onClick={() => {
                        setSubmitError(null);
                        setSubmitOpen(true);
                      }}
                    >
                      [ SUBMIT FOR APPROVAL ]
                    </Button>
                    {isDirty ? (
                      <span className="cell-sub" data-testid="planned-po-submit-hint">
                        SAVE BEFORE SUBMITTING
                      </span>
                    ) : null}
                  </>
                ) : null}
                {showDecide ? (
                  <>
                    <Button
                      type="button"
                      variant="primary"
                      disabled={decide.isPending}
                      onClick={() => {
                        setDecideDecision("APPROVED");
                        setDecideError(null);
                        setDecideOpen(true);
                      }}
                    >
                      [ APPROVE ]
                    </Button>
                    <Button
                      type="button"
                      variant="danger"
                      disabled={decide.isPending}
                      onClick={() => {
                        setDecideDecision("REJECTED");
                        setDecideError(null);
                        setDecideOpen(true);
                      }}
                    >
                      [ REJECT ]
                    </Button>
                  </>
                ) : null}
                {showRelease ? (
                  <Button
                    type="button"
                    variant="primary"
                    disabled={busyAction !== null}
                    onClick={() => {
                      setReleaseError(null);
                      setReleaseOpen(true);
                    }}
                  >
                    [ RELEASE ]
                  </Button>
                ) : null}
                {showCancel ? (
                  <Button
                    type="button"
                    variant="danger"
                    disabled={cancelBusy}
                    onClick={() => {
                      setCancelError(null);
                      setCancelOpen(true);
                    }}
                  >
                    [ CANCEL ]
                  </Button>
                ) : null}
              </div>
              {releasedPoId && detail?.status === "ORDERED" ? (
                <p className="doc-summary-note" data-testid="planned-po-released-note">
                  RELEASED ONTO{" "}
                  <Link
                    className="row-link"
                    to="/purchasing/purchase-orders/$purchaseOrderId"
                    params={{ purchaseOrderId: releasedPoId }}
                  >
                    [ {releasedPoNumber ?? "VIEW RELEASED PO"} ]
                  </Link>
                </p>
              ) : null}
            </PanelBody>
          </Panel>
        ) : null}

        {detail ? (
          <Panel aria-labelledby="planned-po-audit-title">
            <PanelHead title="AUDIT TRAIL" id="planned-po-audit-title" meta="EVENTS" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>CREATED</dt>
                  <dd>
                    {formatTimestamp(detail.created_at)} · {detail.created_by}
                  </dd>
                </div>
                <div className="kv">
                  <dt>UPDATED</dt>
                  <dd>
                    {formatTimestamp(detail.updated_at)} · {detail.updated_by}
                  </dd>
                </div>
                {detail.cancel_reason ? (
                  <div className="kv">
                    <dt>CANCEL REASON</dt>
                    <dd>
                      {detail.cancel_reason}
                      {detail.cancelled_at
                        ? ` · ${formatTimestamp(detail.cancelled_at)}`
                        : ""}
                      {detail.cancelled_by ? ` · ${detail.cancelled_by}` : ""}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
        ) : null}
      </div>

      <EntityPicker
        open={supplierPickerOpen}
        title="SELECT SUPPLIER"
        searchLabel="Search suppliers"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Active suppliers that planned purchase orders can be raised against."
        records={suppliers}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={supplierPickerColumns}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError
            ? "THE SUPPLIER LIST COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={supplierId ? [supplierId] : []}
        emptyMessage="NO ACTIVE SUPPLIERS"
        onSelect={(row) => {
          setSupplierId(row.id);
          setIsDirty(true);
          setSupplierPickerOpen(false);
        }}
        onClose={() => setSupplierPickerOpen(false)}
      />
      <EntityPicker
        open={warehousePickerOpen}
        title="SELECT WAREHOUSE"
        searchLabel="Search warehouses"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Active warehouses that planned purchase orders can be raised against."
        records={warehouses}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? "THE WAREHOUSE LIST COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={warehouseId ? [warehouseId] : []}
        emptyMessage="NO ACTIVE WAREHOUSES"
        onSelect={(row) => {
          setWarehouseId(row.id);
          setIsDirty(true);
          setWarehousePickerOpen(false);
        }}
        onClose={() => setWarehousePickerOpen(false)}
      />
      <EntityPicker
        open={productPickerIndex !== null}
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
        caption="Active products that can be planned."
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={productPickerColumns}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? "THE PRODUCT LIST COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={
          productPickerIndex !== null && lines[productPickerIndex]?.productId
            ? [lines[productPickerIndex].productId]
            : []
        }
        emptyMessage="NO ACTIVE PRODUCTS"
        onSelect={handleProductSelect}
        onClose={() => setProductPickerIndex(null)}
      />

      <ConfirmDialog
        open={removeIndex !== null}
        title="REMOVE LINE"
        description={
          removeIndex !== null
            ? `LINE ${removeIndex + 1} WILL BE REMOVED. THIS CANNOT BE UNDONE BEFORE SAVING.`
            : undefined
        }
        confirmLabel="[ REMOVE ]"
        onConfirm={() => {
          if (removeIndex !== null) {
            actuallyRemoveLine(removeIndex);
          }
        }}
        onClose={() => setRemoveIndex(null)}
      />

      <Dialog
        open={submitOpen}
        onClose={() => {
          if (!submit.isPending) {
            setSubmitOpen(false);
            setSubmitError(null);
          }
        }}
        aria-labelledby="planned-po-submit-title"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">APPROVAL</span>
            <h2 className="dialog-title" id="planned-po-submit-title">
              SUBMIT FOR APPROVAL
            </h2>
            <p className="dialog-sub">
              {detail?.document_number ?? ""} · SUBMITTING REQUESTS APPROVAL
              WHEN THE ESTIMATED VALUE MEETS THE THRESHOLD.
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {submitError ? (
            <p className="auth-error" role="alert">
              [!] {submitError}
            </p>
          ) : null}
          <Field
            label="REASON"
            htmlFor="planned-po-submit-reason"
            required
            hint="AT LEAST 3 CHARACTERS"
          >
            <Textarea
              id="planned-po-submit-reason"
              rows={3}
              value={submitReason}
              aria-invalid={
                submitReason.trim().length > 0 && submitReason.trim().length < 3
                  ? true
                  : undefined
              }
              onChange={(event) => setSubmitReason(event.target.value)}
            />
          </Field>
          {submitReason.trim().length > 0 && submitReason.trim().length < 3 ? (
            <p className="field-hint" role="note" data-testid="planned-po-submit-reason-hint">
              [!] A REASON OF AT LEAST 3 CHARACTERS IS REQUIRED.
            </p>
          ) : null}
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => {
              setSubmitOpen(false);
              setSubmitError(null);
            }}
            disabled={submit.isPending}
          >
            [ CANCEL ]
          </Button>
          <Button
            variant="primary"
            disabled={submit.isPending || submitReason.trim().length < 3}
            onClick={() => submit.mutate(submitReason.trim())}
          >
            {submit.isPending ? "[ SUBMITTING ... ]" : "[ SUBMIT ]"}
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={decideOpen}
        onClose={() => {
          if (!decide.isPending) {
            setDecideOpen(false);
            setDecideError(null);
          }
        }}
        aria-labelledby="planned-po-decide-title"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">APPROVAL</span>
            <h2 className="dialog-title" id="planned-po-decide-title">
              DECIDE PLANNED PO
            </h2>
            <p className="dialog-sub">
              {detail?.document_number ?? ""}
              {approval
                ? ` · VALUE ${formatMoneyGBP(String(approval.value))}`
                : ""}
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {decideError ? (
            <p className="auth-error" role="alert">
              [!] {decideError}
            </p>
          ) : null}
          <Field label="DECISION" htmlFor="planned-po-decision-value" required>
            <Select
              id="planned-po-decision-value"
              value={decideDecision}
              onChange={(event) =>
                setDecideDecision(event.target.value as "APPROVED" | "REJECTED")
              }
            >
              <option value="APPROVED">APPROVE</option>
              <option value="REJECTED">REJECT</option>
            </Select>
          </Field>
          <Field
            label="REASON"
            htmlFor="planned-po-decision-reason"
            required
            hint="AT LEAST 3 CHARACTERS"
          >
            <Textarea
              id="planned-po-decision-reason"
              rows={3}
              value={decideReason}
              aria-invalid={
                decideReason.trim().length > 0 && decideReason.trim().length < 3
                  ? true
                  : undefined
              }
              onChange={(event) => setDecideReason(event.target.value)}
            />
          </Field>
          {decideReason.trim().length > 0 && decideReason.trim().length < 3 ? (
            <p className="field-hint" role="note">
              [!] A REASON OF AT LEAST 3 CHARACTERS IS REQUIRED.
            </p>
          ) : null}
          <p className="auth-hint">
            RECORDING A DECISION REQUIRES RE-AUTHENTICATION.
          </p>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => {
              setDecideOpen(false);
              setDecideError(null);
            }}
            disabled={decide.isPending}
          >
            [ CANCEL ]
          </Button>
          <Button
            variant="primary"
            disabled={decide.isPending || decideReason.trim().length < 3}
            onClick={() =>
              decide.mutate({ decision: decideDecision, reason: decideReason.trim() })
            }
          >
            {decide.isPending ? "[ SAVING ... ]" : "[ RECORD DECISION ]"}
          </Button>
        </div>
      </Dialog>

      <ReauthDialog
        open={reauthOpen}
        onClose={() => setReauthOpen(false)}
        onAuthenticated={() =>
          showToast("RE-AUTHENTICATED. RECORD THE DECISION AGAIN.")
        }
      />

      <ConfirmDialog
        open={releaseOpen}
        title="RELEASE PLANNED PO"
        description={
          detail ? (
            <>
              RELEASE {detail.document_number} ONTO A PURCHASE ORDER AT
              ENTERED. SUPPLIER {supplierDisplay || "—"} · WAREHOUSE{" "}
              {warehouseDisplay || "—"}. THE PO NUMBER WILL BE ASSIGNED AT
              ENTERED.
              <ul>
                {pickedLines.map((line, index) => {
                  const product = productById.get(line.productId);
                  return (
                    <li key={line.key}>
                      LINE {index + 1} ·{" "}
                      {product ? `${product.sku} · ${product.description}` : "—"}{" "}
                      · QTY {formatQuantity(line.quantity)}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : undefined
        }
        confirmLabel="[ RELEASE ]"
        busyLabel="[ RELEASING ... ]"
        busy={busyAction === "RELEASE"}
        error={releaseError}
        onConfirm={() => void handleReleaseConfirm()}
        onClose={() => {
          if (busyAction !== "RELEASE") {
            setReleaseOpen(false);
            setReleaseError(null);
          }
        }}
      />

      {detail ? (
        <ReasonDialog
          open={cancelOpen}
          title="CANCEL PLANNED PO"
          subject={`${detail.document_number} · ${detail.status}`}
          note="THE PLANNED PO BECOMES CANCELLED AND CANNOT BE EDITED OR RELEASED. A PENDING APPROVAL BLOCKS CANCELLATION."
          confirmLabel="[ CANCEL PLANNED PO ]"
          busyLabel="[ CANCELLING ... ]"
          busy={cancelBusy}
          error={cancelError}
          onConfirm={(reason) => void handleCancelConfirm(reason)}
          onClose={() => {
            if (!cancelBusy) {
              setCancelOpen(false);
              setCancelError(null);
            }
          }}
        />
      ) : null}
    </>
  );
}
