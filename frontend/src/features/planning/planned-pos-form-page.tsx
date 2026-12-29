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
import type { PurchasePriceSource } from "@/features/purchasing/api";
import { PriceSourceNote } from "@/features/purchasing/price-source-note";
import { priceToSend } from "@/features/purchasing/purchase-price";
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
import { t, tx } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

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
  priceSource: PurchasePriceSource | null;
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
    priceSource: null,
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
    priceSource: line.price_source,
    notes: line.notes ?? "",
    sourceSuggestionId: line.source_suggestion_id,
  };
}

/** Clears a price that was found for another product or supplier. */
function withoutFoundPrice(line: DraftLine): Partial<DraftLine> {
  return line.priceSource === "SUPPLIER_ITEM" || line.priceSource === "LAST_PURCHASE"
    ? { estimatedUnitCost: "", priceSource: null }
    : {};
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
    throw new Error(t(
      "common.the-record-etag-is-not-available-reload",
      "The record ETag is not available. Reload the record and try again.",
    ));
  };

  const buildPayload = () => ({
    supplier_id: supplierId,
    warehouse_id: warehouseId,
    requested_date: requestedDate.trim() || null,
    notes: notes.trim() || null,
    lines: pickedLines.map((line) => ({
      ...(line.id ? { id: line.id } : {}),
      product_id: line.productId,
      quantity: normalizeDecimalText(line.quantity),
      required_date: line.requiredDate.trim() || null,
      estimated_unit_cost: priceToSend({
        id: line.id,
        unitCost: line.estimatedUnitCost.trim()
          ? normalizeDecimalText(line.estimatedUnitCost)
          : "",
        priceSource: line.priceSource,
        findPrice: false,
      }),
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
        t(
          "planning.supplier-warehouse-and-at-least-one-valid",
          "Supplier, warehouse and at least one valid line are required (quantity above zero).",
        ),
      );
      return;
    }
    setBusyAction("SAVE");
    try {
      const payload = buildPayload();
      if (isNew) {
        const created = await createPlannedPoAndInvalidate(queryClient, payload);
        applyResult(created);
        showToast(t("planning.planned-po-created", "Planned PO created."));
        void navigate({
          to: "/planning/planned-pos/$plannedPoId",
          params: { plannedPoId: created.data.id },
          replace: true,
        });
        return;
      }
      if (!detail) {
        throw new Error(t("planning.the-planned-po-is-not-loaded", "The planned PO is not loaded."));
      }
      const patched = await updatePlannedPoAndInvalidate(
        queryClient,
        detail.id,
        payload,
        currentEtag(),
      );
      applyResult(patched);
      showToast(t("planning.planned-po-saved", "Planned PO saved."));
    } catch (error) {
      setFormError(
        apiErrorMessage(error, t("planning.the-planned-po-could-not-be-saved", "The planned PO could not be saved.")),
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
      if (!detail) throw new Error(t("planning.the-planned-po-is-not-loaded", "The planned PO is not loaded."));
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
          ? t("planning.planned-po-approved", "Planned PO approved.")
          : t("planning.submitted-for-approval", "Submitted for approval."),
      );
    },
    onError: (error) => {
      setSubmitError(
        apiErrorMessage(error, t("planning.the-planned-po-could-not-be-submitted", "The planned PO could not be submitted.")),
      );
    },
  });

  const decide = useMutation({
    mutationFn: (input: { decision: "APPROVED" | "REJECTED"; reason: string }) => {
      if (!detail) throw new Error(t("planning.the-planned-po-is-not-loaded", "The planned PO is not loaded."));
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
      showToast(t("planning.approval-decision-recorded", "Approval decision recorded."));
    },
    onError: (error) => {
      if (isReauthenticationRequired(error)) {
        setReauthOpen(true);
        return;
      }
      setDecideError(
        apiErrorMessage(error, t("planning.the-decision-could-not-be-recorded", "The decision could not be recorded.")),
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
      showToast(t(
        "planning.released-onto-document-number",
        "Released onto {documentNumber}.",
        { documentNumber: released.data.document_number },
      ));
      const fresh = await detailQuery.refetch();
      if (fresh.data) {
        applyResult(fresh.data);
      }
    } catch (error) {
      setReleaseError(
        apiErrorMessage(error, t("planning.the-planned-po-could-not-be-released", "The planned PO could not be released.")),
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
      showToast(t("planning.planned-po-cancelled", "Planned PO cancelled."));
    } catch (error) {
      setCancelError(
        apiErrorMessage(error, t("planning.the-planned-po-could-not-be-cancelled", "The planned PO could not be cancelled.")),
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
        i === index
          ? { ...line, productId: product.id, ...withoutFoundPrice(line) }
          : line,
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
          title={t("planning.planned-po-2", "Planned PO")}
          subtitle={t("planning.loading-planned-po", "Loading planned PO")}
          breadcrumbs={[
            { label: t("planning.planning", "Planning") },
            { label: t("planning.planned-pos", "Planned POs"), to: "/planning/planned-pos" },
            { label: t("common.document", "Document") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("planning.loading-planned-po", "Loading planned PO")}</strong>
          {t("planning.reading-the-planned-po", "Reading the planned PO.")}
        </div>
      </>
    );
  }

  if (!isNew && detailQuery.isError && !detail) {
    return (
      <>
        <PageHeader
          title={t("planning.planned-po-2", "Planned PO")}
          subtitle={t("planning.the-planned-po-could-not-be-loaded", "The planned PO could not be loaded")}
          breadcrumbs={[
            { label: t("planning.planning", "Planning") },
            { label: t("planning.planned-pos", "Planned POs"), to: "/planning/planned-pos" },
            { label: t("common.document", "Document") },
          ]}
        />
        <Panel aria-labelledby="planned-po-load-error-title">
          <PanelHead title={t("planning.planned-po-2", "Planned PO")} id="planned-po-load-error-title" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                detailQuery.error,
                t("planning.the-planned-po-could-not-be-loaded-2", "The planned PO could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/planning/planned-pos">
                {t("planning.back-to-planned-pos", "Back to planned POs")}
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const title = detail?.document_number ?? t("planning.new-planned-po", "New planned PO");
  const warehouseName = warehouseId
    ? (warehouseById.get(warehouseId)?.name ?? "")
    : "";
  const subtitleParts = [
    t("planning.planned-purchase-order", "Planned purchase order"),
    sentenceCase(detail ? detail.status : "DRAFT"),
    warehouseName,
    detail?.currency_code ?? "GBP",
  ].filter(Boolean);

  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitleParts.join(" · ")}
        breadcrumbs={[
          { label: t("planning.planning", "Planning") },
          { label: t("planning.planned-pos", "Planned POs"), to: "/planning/planned-pos" },
          { label: detail?.document_number ?? t("planning.new-planned-po", "New planned PO") },
        ]}
        unsaved={editable && isDirty}
        actions={
          <>
            {detail ? (
              <span className="doc-status-line">
                <StatusPill tone={plannedPoStatusTone(detail.status)}>
                  <span data-testid="planned-po-detail-status">{sentenceCase(detail.status)}</span>
                </StatusPill>
              </span>
            ) : null}
            <Link className="btn" to="/planning/planned-pos">
              {t("common.back", "Back")}
            </Link>
            {editable ? (
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleSave()}
              >
                {busyAction === "SAVE" ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : null}
          </>
        }
      />
      <HorizonBanner />
      {formError ? (
        <div className="error-state" role="alert" data-testid="planned-po-form-error">
          {formError}
        </div>
      ) : null}
      {isPendingApproval ? (
        <div className="empty-state" data-testid="planned-po-pending-banner">
          {t(
            "planning.approval-pending-edits-blocked-until-a-decision",
            "Approval pending — edits blocked until a decision is recorded.",
          )}
        </div>
      ) : null}
      {detail?.status === "APPROVED" ? (
        <div className="empty-state" data-testid="planned-po-approved-banner">
          {t(
            "planning.approved-edits-blocked-release-to-raise-the",
            "Approved — edits blocked. Release to raise the purchase order.",
          )}
        </div>
      ) : null}
      {detail?.status === "ORDERED" ? (
        <div className="empty-state" data-testid="planned-po-ordered-banner">
          {t("planning.ordered-released-onto", "Ordered — released onto")}{" "}
          {releasedPoId ? (
            <Link
              className="row-link"
              to="/purchasing/purchase-orders/$purchaseOrderId"
              params={{ purchaseOrderId: releasedPoId }}
              data-testid="planned-po-released-link"
            >
              {releasedPoNumber ?? t("planning.view-released-po", "View released PO")}
            </Link>
          ) : (
            t("planning.a-purchase-order", "a purchase order")
          )}
          .
        </div>
      ) : null}
      {detail?.status === "CANCELLED" ? (
        <div className="empty-state" data-testid="planned-po-cancelled-banner">
          {t("planning.cancelled-cancel-reason-cancelled-at", "Cancelled{cancelReason}{cancelledAt}", { cancelReason: detail.cancel_reason ? ` — ${detail.cancel_reason}` : "", cancelledAt: detail.cancelled_at
            ? ` · ${formatTimestamp(detail.cancelled_at)}${detail.cancelled_by ? ` · ${detail.cancelled_by}` : ""}`
            : "" })}
        </div>
      ) : null}

      <div className="stack">
        <section className="form-section" aria-labelledby="planned-po-header-title">
          <div className="form-section-head">
            <span className="ordinal">01</span>
            <h2 id="planned-po-header-title">{t("planning.planned-po-header", "Planned PO header")}</h2>
            <span className="panel-meta">{detail?.currency_code ?? t("common.gbp", "GBP")}</span>
          </div>
          <div className="form-grid">
            <LookupField
              id="planned-po-supplier"
              label={t("common.supplier", "Supplier")}
              required
              value={supplierDisplay}
              placeholder={t("common.select-supplier", "Select supplier")}
              disabled={!editable}
              hint={t("planning.picked-never-typed", "Picked, never typed")}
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
              label={t("common.warehouse", "Warehouse")}
              required
              value={warehouseDisplay}
              placeholder={t("common.select-warehouse", "Select warehouse")}
              disabled={!editable}
              hint={t("planning.picked-never-typed", "Picked, never typed")}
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
            <Field label={t("planning.requested-date", "Requested date")} htmlFor="planned-po-requested-date">
              <Input
                id="planned-po-requested-date"
                type="date"
                aria-label={t("planning.requested-date", "Requested date")}
                disabled={!editable}
                value={requestedDate}
                onChange={(event) => {
                  setRequestedDate(event.target.value);
                  setIsDirty(true);
                }}
              />
            </Field>
            <Field label={t("common.notes", "Notes")} htmlFor="planned-po-notes">
              <Input
                id="planned-po-notes"
                aria-label={t("common.notes", "Notes")}
                autoComplete="off"
                maxLength={500}
                disabled={!editable}
                value={notes}
                placeholder={t("planning.optional-note", "Optional note")}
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
            title={t("planning.planned-po-lines", "Planned PO lines")}
            id="planned-po-lines-title"
            meta={t("common.count-lines", "{count} lines", { count: String(pickedLines.length).padStart(2, "0") })}
          />
          <div className="table-scroll">
            <table className="data-table doc-table doc-edit-table entry-lines-table planned-lines-table">
              <caption className="sr-only">
                {t(
                  "planning.planned-purchase-order-lines-with-product-quantity",
                  "Planned purchase order lines with product, quantity, required date, estimated unit cost, line total, note and source suggestion.",
                )}
              </caption>
              <thead>
                <tr>
                  <th scope="col">{t("common.product", "Product")}</th>
                  <th scope="col" className="num col-qty">{t("common.qty", "Qty")}</th>
                  <th scope="col">{t("common.required", "Required")}</th>
                  <th scope="col" className="num col-unit">{t("planning.est-unit-cost", "Est. unit cost")}</th>
                  <th scope="col" className="num col-total">{t("planning.line-estimate", "Line estimate")}</th>
                  <th scope="col">{t("common.note", "Note")}</th>
                  <th scope="col">{t("common.source", "Source")}</th>
                  {editable ? <th scope="col" className="col-remove">{t("common.line", "Line")}</th> : null}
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
                              aria-label={t("planning.product-for-line-index", "Product for line {index}", { index: index + 1 })}
                              readOnly
                              value={product ? product.sku : ""}
                              placeholder={t("common.select-product", "Select product")}
                              onClick={() => setProductPickerIndex(index)}
                            />
                            <Button
                              type="button"
                              size="sm"
                              aria-label={t(
                                "common.browse-product-for-line-index",
                                "Browse product for line {index}",
                                { index: index + 1 },
                              )}
                              onClick={() => setProductPickerIndex(index)}
                            >
                              {t("common.action-browse", "Browse")}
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
                              aria-label={t("common.quantity-for-line-index", "Quantity for line {index}", { index: index + 1 })}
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
                              <p className="field-error">{t("common.qty-must-be-0", "Qty must be > 0")}</p>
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
                            aria-label={t(
                              "planning.required-date-for-line-index",
                              "Required date for line {index}",
                              { index: index + 1 },
                            )}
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
                            aria-label={t(
                              "planning.estimated-unit-cost-for-line-index",
                              "Estimated unit cost for line {index}",
                              { index: index + 1 },
                            )}
                            inputMode="decimal"
                            style={{ textAlign: "right" }}
                            value={line.estimatedUnitCost}
                            autoComplete="off"
                            placeholder="0.00"
                            aria-invalid={errors.cost ? true : undefined}
                            onChange={(event) =>
                              updateLine(index, {
                                estimatedUnitCost: event.target.value,
                                priceSource: event.target.value.trim() ? "TYPED" : null,
                              })
                            }
                          />
                        ) : line.estimatedUnitCost ? (
                          formatMoneyGBP(line.estimatedUnitCost)
                        ) : (
                          "—"
                        )}
                        {line.estimatedUnitCost.trim() ? (
                          <PriceSourceNote
                            line={{
                              unitCost: line.estimatedUnitCost,
                              priceSource: line.priceSource,
                              priceOrderNumber: null,
                            }}
                            testId={`planned-po-line-${index}-price-source`}
                          />
                        ) : editable && line.productId ? (
                          <span className="cell-sub">{t("planning.looked-up-on-save", "Looked up on save")}</span>
                        ) : null}
                      </td>
                      <td className="num col-total">
                        {lineTotal === null ? "—" : formatMoneyGBP(lineTotal)}
                      </td>
                      <td>
                        {editable ? (
                          <Input
                            id={`planned-po-line-${index}-note`}
                            aria-label={t("planning.note-for-line-index", "Note for line {index}", { index: index + 1 })}
                            autoComplete="off"
                            maxLength={500}
                            value={line.notes}
                            placeholder={t("common.optional", "Optional")}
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
                          <StatusPill tone="muted">{t("planning.from-suggestion", "From suggestion")}</StatusPill>
                        ) : (
                          "—"
                        )}
                      </td>
                      {editable ? (
                        <td className="col-remove">
                          <Button
                            type="button"
                            size="sm"
                            aria-label={t("common.remove-line-index", "Remove line {index}", { index: index + 1 })}
                            onClick={() => requestRemoveLine(index)}
                          >
                            ×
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
                  {t("common.add-line", "Add line")}
                </Button>
              ) : null}
              <p className="doc-summary-note">
                {tx(
                  "planning.count-lines-estimates-in-gbp",
                  "{count} lines · Estimates in GBP",
                  { count: <strong>{String(pickedLines.length).padStart(2, "0")}</strong> },
                )}
              </p>
            </div>
            <div className="doc-totals">
              <dl className="totals-list">
                <div className="totals-row is-total">
                  <dt>{t("planning.estimated-total", "Estimated total")}</dt>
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
              title={t("common.approval", "Approval")}
              id="planned-po-approval-title"
              meta={detail ? sentenceCase(detail.status) : ""}
            />
            <PanelBody>
              <div data-testid="planned-po-approval-panel">
                {approval ? (
                  <dl>
                    <div className="kv">
                      <dt>{t("planning.approval-status", "Approval status")}</dt>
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
                            {sentenceCase(approval.status)}
                          </span>
                        </StatusPill>
                      </dd>
                    </div>
                    <div className="kv">
                      <dt>{t("common.value", "Value")}</dt>
                      <dd>{formatMoneyGBP(String(approval.value))}</dd>
                    </div>
                    <div className="kv">
                      <dt>{t("planning.threshold", "Threshold")}</dt>
                      <dd>{formatMoneyGBP(String(approval.threshold))}</dd>
                    </div>
                    <div className="kv">
                      <dt>{t("common.requested-by", "Requested by")}</dt>
                      <dd>
                        {approval.requested_by} ·{" "}
                        {formatTimestamp(approval.requested_at)}
                      </dd>
                    </div>
                    {approval.decided_by ? (
                      <div className="kv">
                        <dt>{t("planning.decided-by", "Decided by")}</dt>
                        <dd>
                          {approval.decided_by} ·{" "}
                          {formatTimestamp(approval.decided_at ?? "")}
                        </dd>
                      </div>
                    ) : null}
                    {approval.decision_reason ? (
                      <div className="kv">
                        <dt>{t("planning.decision-reason", "Decision reason")}</dt>
                        <dd>{approval.decision_reason}</dd>
                      </div>
                    ) : approval.reason ? (
                      <div className="kv">
                        <dt>{t("planning.submit-reason", "Submit reason")}</dt>
                        <dd>{approval.reason}</dd>
                      </div>
                    ) : null}
                  </dl>
                ) : detail?.approval_id ? (
                  <p className="cell-sub" data-testid="planned-po-approval-unknown">
                    {t(
                      "planning.approval-recorded-see-the-approvals-inbox-for",
                      "Approval recorded — see the approvals inbox for detail.",
                    )}
                  </p>
                ) : (
                  <p className="cell-sub">{t("planning.no-approval-submitted-yet", "No approval submitted yet.")}</p>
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
                      {t("planning.submit-for-approval", "Submit for approval")}
                    </Button>
                    {isDirty ? (
                      <span className="cell-sub" data-testid="planned-po-submit-hint">
                        {t("planning.save-before-submitting", "Save before submitting")}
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
                      {t("planning.action-approve", "Approve")}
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
                      {t("planning.action-reject", "Reject")}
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
                    {t("common.action-release", "Release")}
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
                    {t("common.action-cancel", "Cancel")}
                  </Button>
                ) : null}
              </div>
              {releasedPoId && detail?.status === "ORDERED" ? (
                <p className="doc-summary-note" data-testid="planned-po-released-note">
                  {tx("planning.released-onto-released-po-number", "Released onto {releasedPoNumber}", { releasedPoNumber: <Link
                    className="row-link"
                    to="/purchasing/purchase-orders/$purchaseOrderId"
                    params={{ purchaseOrderId: releasedPoId }}
                  >
                    {releasedPoNumber ?? t("planning.view-released-po", "View released PO")}
                  </Link> })}
                </p>
              ) : null}
            </PanelBody>
          </Panel>
        ) : null}

        {detail ? (
          <Panel aria-labelledby="planned-po-audit-title">
            <PanelHead title={t("common.audit-trail", "Audit trail")} id="planned-po-audit-title" meta={t("common.events", "Events")} />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>{t("common.created", "Created")}</dt>
                  <dd>
                    {formatTimestamp(detail.created_at)} · {detail.created_by}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("common.updated", "Updated")}</dt>
                  <dd>
                    {formatTimestamp(detail.updated_at)} · {detail.updated_by}
                  </dd>
                </div>
                {detail.cancel_reason ? (
                  <div className="kv">
                    <dt>{t("common.cancel-reason", "Cancel reason")}</dt>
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
        title={t("common.select-supplier", "Select supplier")}
        searchLabel={t("common.search-suppliers", "Search suppliers")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "planning.active-suppliers-that-planned-purchase-orders-can",
          "Active suppliers that planned purchase orders can be raised against.",
        )}
        records={suppliers}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={supplierPickerColumns}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError
            ? t("common.the-supplier-list-could-not-be-loaded", "The supplier list could not be loaded.")
            : undefined
        }
        addedKeys={supplierId ? [supplierId] : []}
        emptyMessage={t("planning.no-active-suppliers", "No active suppliers")}
        onSelect={(row) => {
          setSupplierId(row.id);
          if (row.id !== supplierId) {
            setLines((current) =>
              current.map((line) => ({ ...line, ...withoutFoundPrice(line) })),
            );
          }
          setIsDirty(true);
          setSupplierPickerOpen(false);
        }}
        onClose={() => setSupplierPickerOpen(false)}
      />
      <EntityPicker
        open={warehousePickerOpen}
        title={t("common.select-warehouse", "Select warehouse")}
        searchLabel={t("planning.search-warehouses", "Search warehouses")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "planning.active-warehouses-that-planned-purchase-orders-can",
          "Active warehouses that planned purchase orders can be raised against.",
        )}
        records={warehouses}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? t("planning.the-warehouse-list-could-not-be-loaded", "The warehouse list could not be loaded.")
            : undefined
        }
        addedKeys={warehouseId ? [warehouseId] : []}
        emptyMessage={t("planning.no-active-warehouses", "No active warehouses")}
        onSelect={(row) => {
          setWarehouseId(row.id);
          setIsDirty(true);
          setWarehousePickerOpen(false);
        }}
        onClose={() => setWarehousePickerOpen(false)}
      />
      <EntityPicker
        open={productPickerIndex !== null}
        title={t("common.select-product", "Select product")}
        searchLabel={t("common.search-products", "Search products")}
        searchPlaceholder={t("common.search-sku-or-description", "Search SKU or description")}
        caption={t("planning.active-products-that-can-be-planned", "Active products that can be planned.")}
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={productPickerColumns}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? t("common.the-product-list-could-not-be-loaded", "The product list could not be loaded.")
            : undefined
        }
        addedKeys={
          productPickerIndex !== null && lines[productPickerIndex]?.productId
            ? [lines[productPickerIndex].productId]
            : []
        }
        emptyMessage={t("common.no-active-products", "No active products")}
        onSelect={handleProductSelect}
        onClose={() => setProductPickerIndex(null)}
      />

      <ConfirmDialog
        open={removeIndex !== null}
        title={t("common.remove-line", "Remove line")}
        description={
          removeIndex !== null
            ? t(
              "planning.line-remove-index-will-be-removed-this-cannot",
              "Line {removeIndex} will be removed. This cannot be undone before saving.",
              { removeIndex: removeIndex + 1 },
            )
            : undefined
        }
        confirmLabel={t("common.action-remove", "Remove")}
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
            <span className="dialog-eyebrow">{t("common.approval", "Approval")}</span>
            <h2 className="dialog-title" id="planned-po-submit-title">
              {t("planning.submit-for-approval", "Submit for approval")}
            </h2>
            <p className="dialog-sub">
              {detail?.document_number ?? ""} · {t(
                "planning.submitting-requests-approval-when-the-estimated-value",
                "Submitting requests approval when the estimated value meets the threshold.",
              )}
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {submitError ? (
            <p className="auth-error" role="alert">
              {submitError}
            </p>
          ) : null}
          <Field
            label={t("common.reason", "Reason")}
            htmlFor="planned-po-submit-reason"
            required
            hint={t("planning.at-least-3-characters", "At least 3 characters")}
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
              {t(
                "planning.a-reason-of-at-least-3-characters",
                "A reason of at least 3 characters is required.",
              )}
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
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={submit.isPending || submitReason.trim().length < 3}
            onClick={() => submit.mutate(submitReason.trim())}
          >
            {submit.isPending ? t("planning.action-submitting", "Submitting…") : t("planning.action-submit", "Submit")}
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
            <span className="dialog-eyebrow">{t("common.approval", "Approval")}</span>
            <h2 className="dialog-title" id="planned-po-decide-title">
              {t("planning.decide-planned-po", "Decide planned PO")}
            </h2>
            <p className="dialog-sub">
              {detail?.document_number ?? ""}
              {approval
                ? ` · ${t(
                  "planning.value-approval",
                  "Value {approval}",
                  { approval: formatMoneyGBP(String(approval.value)) },
                )}`
                : ""}
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {decideError ? (
            <p className="auth-error" role="alert">
              {decideError}
            </p>
          ) : null}
          <Field label={t("planning.decision", "Decision")} htmlFor="planned-po-decision-value" required>
            <Select
              id="planned-po-decision-value"
              value={decideDecision}
              onChange={(event) =>
                setDecideDecision(event.target.value as "APPROVED" | "REJECTED")
              }
            >
              <option value="APPROVED">{t("planning.approve", "Approve")}</option>
              <option value="REJECTED">{t("planning.reject", "Reject")}</option>
            </Select>
          </Field>
          <Field
            label={t("common.reason", "Reason")}
            htmlFor="planned-po-decision-reason"
            required
            hint={t("planning.at-least-3-characters", "At least 3 characters")}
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
              {t(
                "planning.a-reason-of-at-least-3-characters",
                "A reason of at least 3 characters is required.",
              )}
            </p>
          ) : null}
          <p className="auth-hint">
            {t(
              "planning.recording-a-decision-requires-re-authentication",
              "Recording a decision requires re-authentication.",
            )}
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
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={decide.isPending || decideReason.trim().length < 3}
            onClick={() =>
              decide.mutate({ decision: decideDecision, reason: decideReason.trim() })
            }
          >
            {decide.isPending ? t("common.action-saving", "Saving…") : t("planning.record-decision", "Record decision")}
          </Button>
        </div>
      </Dialog>

      <ReauthDialog
        open={reauthOpen}
        onClose={() => setReauthOpen(false)}
        onAuthenticated={() =>
          showToast(t(
            "common.re-authenticated-record-the-decision-again",
            "Re-authenticated. Record the decision again.",
          ))
        }
      />

      <ConfirmDialog
        open={releaseOpen}
        title={t("planning.release-planned-po", "Release planned PO")}
        description={
          detail ? (
            <>
              {t(
                "planning.release-document-number-onto-a-purchase-order-with",
                "Release {documentNumber} onto a purchase order with the status entered. Supplier {supplierDisplay} · Warehouse {warehouseDisplay}. The PO number will be assigned when it is entered.",
                { documentNumber: detail.document_number, supplierDisplay: supplierDisplay || "—", warehouseDisplay: warehouseDisplay || "—" },
              )}
              <ul>
                {pickedLines.map((line, index) => {
                  const product = productById.get(line.productId);
                  return (
                    <li key={line.key}>
                      {t(
                        "planning.line-index-sku-qty-quantity",
                        "Line {index} · {sku} · Qty {quantity}",
                        { index: index + 1, sku: product ? `${product.sku} · ${product.description}` : "—", quantity: formatQuantity(line.quantity) },
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : undefined
        }
        confirmLabel={t("common.action-release", "Release")}
        busyLabel={t("common.action-releasing", "Releasing…")}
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
          title={t("planning.cancel-planned-po", "Cancel planned PO")}
          subject={`${detail.document_number} · ${sentenceCase(detail.status)}`}
          note={t(
            "planning.the-planned-po-becomes-cancelled-and-cannot",
            "The planned PO becomes cancelled and cannot be edited or released. A pending approval blocks cancellation.",
          )}
          confirmLabel={t("planning.cancel-planned-po", "Cancel planned PO")}
          busyLabel={t("common.action-cancelling", "Cancelling…")}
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
