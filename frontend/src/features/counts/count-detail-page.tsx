import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import type { ApprovalRecord } from "@/lib/api/identity";
import type { ProductRecord } from "@/lib/api/catalog";
import { formatMoneyGBP } from "@/features/ledger/format";
import { normalizeDecimalText, compareDecimalStrings } from "@/features/ledger/format";
import { formatQuantity, formatTimestamp } from "@/features/inventory/format";
import { lotsQueryOptions } from "@/features/inventory/queries";
import { ReauthDialog } from "@/features/identity/reauth-dialog";
import {
  locationsQueryOptions,
  productsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import { AttachmentsPanel } from "@/features/attachments/attachments-panel";
import {
  addCountLine,
  putCountLine,
  type StockCountLineRecord,
} from "./api";
import { apiErrorMessage, isReauthenticationRequired, isUnauthenticated } from "./errors";
import {
  scopeSummary,
  stockCountStatusDone,
  stockCountStatusTone,
} from "./format";
import {
  cancelCountAndInvalidate,
  countApprovalsQueryOptions,
  countLinesQueryOptions,
  countSessionQueryOptions,
  decideCountAndInvalidate,
  postCountAndInvalidate,
  startCountAndInvalidate,
  submitCountAndInvalidate,
} from "./queries";
import { isBlankCountedText, isSavableCountedQuantity } from "./schemas";
import { t, tn } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export interface CountDetailPageProps {
  sessionId: string;
  canExecute: boolean;
  canApprove: boolean;
  canCancel: boolean;
}

const LINES_PAGE_SIZE = 100;

function isSerialLine(line: StockCountLineRecord): boolean {
  return line.serial_number !== null;
}

function serialFound(line: StockCountLineRecord): boolean | null {
  if (line.counted_quantity === null) {
    return null;
  }
  return compareDecimalStrings(line.counted_quantity, "1") === 0;
}

function CountedQuantityCell({
  line,
  ariaLabel,
  disabled,
  saving,
  error,
  onSave,
}: {
  line: StockCountLineRecord;
  ariaLabel: string;
  disabled: boolean;
  saving: boolean;
  error?: string;
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState(line.counted_quantity ?? "");
  const [localError, setLocalError] = useState<string | null>(null);
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) {
      setValue(line.counted_quantity ?? "");
    }
  }, [line.counted_quantity]);

  const save = () => {
    focusedRef.current = false;
    const text = value.trim();
    // Blank means uncounted, never zero: nothing is sent for an empty cell.
    if (text === "") {
      setLocalError(null);
      return;
    }
    if (!isSavableCountedQuantity(text)) {
      setLocalError(t(
        "counts.enter-a-number-of-0-or-more",
        "Enter a number of 0 or more (at most 4 decimal places).",
      ));
      return;
    }
    setLocalError(null);
    if (
      line.counted_quantity !== null &&
      compareDecimalStrings(
        normalizeDecimalText(text),
        line.counted_quantity,
      ) === 0
    ) {
      return;
    }
    onSave(normalizeDecimalText(text));
  };

  return (
    <span>
      <Input
        aria-label={ariaLabel}
        inputMode="decimal"
        style={{ textAlign: "right" }}
        value={value}
        autoComplete="off"
        placeholder={t("counts.not-counted", "Not counted")}
        disabled={disabled || saving}
        aria-invalid={localError || error ? true : undefined}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onChange={(event) => setValue(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            (event.target as HTMLInputElement).blur();
          }
        }}
      />
      {saving ? <span className="cell-sub">{t("common.saving", "Saving…")}</span> : null}
      {localError || error ? (
        <span className="field-error" role="alert">
          {localError ?? error}
        </span>
      ) : null}
    </span>
  );
}

export function CountDetailPage({
  sessionId,
  canExecute,
  canApprove,
  canCancel,
}: CountDetailPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const [loadedPages, setLoadedPages] = useState(1);
  const [startOpen, setStartOpen] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [decisionKind, setDecisionKind] = useState<"APPROVED" | "REJECTED" | null>(
    null,
  );
  const [decisionReason, setDecisionReason] = useState("");
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [postOpen, setPostOpen] = useState(false);
  const [postReason, setPostReason] = useState("");
  const [postError, setPostError] = useState<string | null>(null);
  const [postSkippedBlanks, setPostSkippedBlanks] = useState<number | null>(null);
  const [lineErrors, setLineErrors] = useState<Record<string, string>>({});

  const [addOpen, setAddOpen] = useState(false);
  const [addProductId, setAddProductId] = useState("");
  const [addLocationId, setAddLocationId] = useState("");
  const [addLotId, setAddLotId] = useState("");
  const [addCounted, setAddCounted] = useState("");
  const [addNote, setAddNote] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [addProductPickerOpen, setAddProductPickerOpen] = useState(false);

  const sessionQuery = useQuery(countSessionQueryOptions(sessionId));
  const session = sessionQuery.data?.data;

  const lineQueries = useQueries({
    queries: Array.from({ length: loadedPages }, (_, index) =>
      countLinesQueryOptions(sessionId, {
        page: index + 1,
        pageSize: LINES_PAGE_SIZE,
      }),
    ),
  });
  const linesTotal = lineQueries[0]?.data?.pagination.total ?? 0;
  const loadedLines = useMemo(() => {
    const byId = new Map<string, StockCountLineRecord>();
    for (const pageQuery of lineQueries) {
      for (const line of pageQuery.data?.data ?? []) {
        byId.set(line.id, line);
      }
    }
    return [...byId.values()];
  }, [lineQueries]);
  const linesPending = lineQueries.some((entry) => entry.isPending);
  const hasMoreLines = loadedLines.length < linesTotal;

  // History stays visible after a rejection: `submitted_at` is cleared on
  // reject, but `approval_id` remains set, so key off either.
  const showApprovals = Boolean(session?.submitted_at || session?.approval_id);
  const approvalsQuery = useQuery({
    ...countApprovalsQueryOptions(sessionId),
    enabled: Boolean(sessionId && showApprovals),
  });

  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const warehouseById = useMemo(
    () =>
      new Map(
        (warehousesQuery.data?.data ?? []).map((row) => [
          row.id,
          `${row.code} · ${row.name}`,
        ]),
      ),
    [warehousesQuery.data?.data],
  );
  const locationsQuery = useQuery(locationsQueryOptions({ pageSize: 100 }));
  const locationById = useMemo(
    () => new Map((locationsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [locationsQuery.data?.data],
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
  const addProduct = addProductId ? productById.get(addProductId) : undefined;
  const addProductTracked = Boolean(
    addProduct?.lot_tracked || addProduct?.serial_tracked,
  );
  const addLotsQuery = useQuery(
    lotsQueryOptions({ pageSize: 100, productId: addProductId || undefined }),
  );

  const invalidateLinesAndSession = () => {
    void queryClient.invalidateQueries({
      queryKey: ["stock-counts", "lines", sessionId],
    });
    void queryClient.invalidateQueries({
      queryKey: ["stock-counts", "session", sessionId],
      exact: true,
    });
    void queryClient.invalidateQueries({ queryKey: ["stock-counts", "list"] });
  };

  const saveLine = useMutation({
    mutationFn: ({
      lineId,
      countedQuantity,
    }: {
      lineId: string;
      countedQuantity: string;
    }) =>
      putCountLine(sessionId, lineId, { counted_quantity: countedQuantity }),
    onSuccess: (_data, variables) => {
      setLineErrors((current) => {
        const next = { ...current };
        delete next[variables.lineId];
        return next;
      });
      invalidateLinesAndSession();
    },
    onError: (error, variables) => {
      setLineErrors((current) => ({
        ...current,
        [variables.lineId]: apiErrorMessage(
          error,
          t("counts.the-counted-quantity-could-not-be-saved", "The counted quantity could not be saved."),
        ),
      }));
    },
  });

  const addLine = useMutation({
    mutationFn: () => {
      const counted = addCounted.trim();
      return addCountLine(sessionId, {
        product_id: addProductId,
        location_id: addLocationId,
        ...(addProductTracked ? { lot_id: addLotId } : {}),
        ...(counted !== "" ? { counted_quantity: counted } : {}),
        ...(addNote.trim() ? { note: addNote.trim() } : {}),
      });
    },
    onSuccess: () => {
      showToast(t("counts.count-line-added", "Count line added."));
      setAddOpen(false);
      setAddProductId("");
      setAddLocationId("");
      setAddLotId("");
      setAddCounted("");
      setAddNote("");
      setAddError(null);
      invalidateLinesAndSession();
    },
    onError: (error) => {
      setAddError(apiErrorMessage(error, t("counts.the-line-could-not-be-added", "The line could not be added.")));
    },
  });

  const start = useMutation({
    mutationFn: () => startCountAndInvalidate(queryClient, sessionId),
    onSuccess: () => {
      showToast(t("counts.counting-started-snapshot-taken", "Counting started. Snapshot taken."));
      setStartOpen(false);
      setStartError(null);
    },
    onError: (error) => {
      setStartError(apiErrorMessage(error, t("counts.the-count-could-not-be-started", "The count could not be started.")));
    },
  });

  const submit = useMutation({
    mutationFn: () => submitCountAndInvalidate(queryClient, sessionId),
    onSuccess: (result) => {
      showToast(
        result.data.status === "APPROVED"
          ? t("counts.stock-count-submitted-and-approved", "Stock count submitted and approved.")
          : t("counts.stock-count-submitted-for-approval", "Stock count submitted for approval."),
      );
      setSubmitOpen(false);
      setSubmitError(null);
    },
    onError: (error) => {
      setSubmitError(apiErrorMessage(error, t("counts.the-count-could-not-be-submitted", "The count could not be submitted.")));
    },
  });

  const decide = useMutation({
    mutationFn: () => {
      if (!decisionKind) {
        throw new Error(t("counts.no-decision-selected", "No decision selected."));
      }
      return decideCountAndInvalidate(queryClient, sessionId, decisionKind, {
        reason: decisionReason.trim(),
      });
    },
    onSuccess: () => {
      showToast(t("counts.stock-count-decision-recorded", "Stock count decision recorded."));
      setDecisionKind(null);
      setDecisionReason("");
      setDecisionError(null);
    },
    onError: (error) => {
      if (isReauthenticationRequired(error)) {
        setReauthOpen(true);
        return;
      }
      setDecisionError(
        apiErrorMessage(error, t("counts.the-decision-could-not-be-recorded", "The decision could not be recorded.")),
      );
    },
  });

  const cancel = useMutation({
    mutationFn: () => cancelCountAndInvalidate(queryClient, sessionId, cancelReason),
    onSuccess: () => {
      showToast(t("counts.stock-count-cancelled", "Stock count cancelled."));
      setCancelOpen(false);
      setCancelReason("");
      setCancelError(null);
    },
    onError: (error) => {
      setCancelError(apiErrorMessage(error, t("counts.the-stock-count-could-not-be-cancelled", "The stock count could not be cancelled.")));
    },
  });

  const post = useMutation({
    mutationFn: () => postCountAndInvalidate(queryClient, sessionId, postReason),
    onSuccess: (result) => {
      setPostSkippedBlanks(result.data.skipped_blank_line_ids.length);
      showToast(t("counts.stock-count-variance-posted", "Stock count variance posted."));
      setPostOpen(false);
      setPostError(null);
    },
    onError: (error) => {
      setPostError(apiErrorMessage(error, t("counts.the-variance-could-not-be-posted", "The variance could not be posted.")));
    },
  });

  // Blind rendering: the server nulls snapshot-derived fields while counting
  // for non-approvers. Columns appear only when a loaded payload carries them.
  const snapshotVisible =
    loadedLines.length > 0 &&
    loadedLines.some((line) => line.snapshot_qty !== null);
  const varianceVisible = loadedLines.some(
    (line) =>
      line.variance_at_submit !== null || line.variance_at_posting !== null,
  );

  const sortedLines = useMemo(() => {
    const byText = (a: string, b: string) =>
      a < b ? -1 : a > b ? 1 : 0;
    return [...loadedLines].sort((a, b) => {
      const location = byText(
        a.location_code ?? a.location_id,
        b.location_code ?? b.location_id,
      );
      if (location !== 0) {
        return location;
      }
      const product = byText(
        a.product_sku ?? a.product_id,
        b.product_sku ?? b.product_id,
      );
      if (product !== 0) {
        return product;
      }
      return byText(
        a.serial_number ?? a.lot_number ?? "",
        b.serial_number ?? b.lot_number ?? "",
      );
    });
  }, [loadedLines]);

  const lineGroups = useMemo(() => {
    const groups: { locationId: string; lines: StockCountLineRecord[] }[] = [];
    for (const line of sortedLines) {
      const existing = groups.find((group) => group.locationId === line.location_id);
      if (existing) {
        existing.lines.push(line);
      } else {
        groups.push({ locationId: line.location_id, lines: [line] });
      }
    }
    return groups;
  }, [sortedLines]);

  const blankLoadedLines = loadedLines.filter(
    (line) => line.counted_quantity === null,
  );
  const allocatedWarningLines = loadedLines.filter(
    (line) => line.allocated_exceeds_counted,
  );
  const countedLoaded = loadedLines.length - blankLoadedLines.length;

  const scopeLocationsForAdd = useMemo(() => {
    if (!session) {
      return [];
    }
    return session.scope_location_ids
      .map((id) => locationById.get(id))
      .filter((row): row is NonNullable<typeof row> => Boolean(row));
  }, [session, locationById]);

  if (sessionQuery.isPending || !session) {
    if (sessionQuery.isError) {
      return (
        <>
          <PageHeader
            title={t("counts.stock-count", "Stock count")}
            subtitle={t("counts.the-stock-count-could-not-be-loaded", "The stock count could not be loaded")}
            breadcrumbs={[
              { label: t("common.inventory", "Inventory") },
              { label: t("counts.counts", "Counts"), to: "/inventory/counts" },
              { label: t("counts.stock-count", "Stock count") },
            ]}
          />
          <Panel aria-labelledby="count-load-error">
            <PanelHead title={t("counts.stock-count", "Stock count")} id="count-load-error" meta="" />
            <PanelBody>
              <div className="error-state" role="alert">
                {apiErrorMessage(
                  sessionQuery.error,
                  t("counts.the-stock-count-could-not-be-loaded-2", "The stock count could not be loaded."),
                )}
              </div>
              <div className="form-actions">
                <Button onClick={() => void sessionQuery.refetch()}>
                  {t("common.action-retry", "Retry")}
                </Button>
                {isUnauthenticated(sessionQuery.error) ? (
                  <Link className="btn" to="/login">
                    {t("common.sign-in", "Sign in")}
                  </Link>
                ) : null}
                <Link className="btn" to="/inventory/counts">
                  {t("counts.back-to-counts", "Back to counts")}
                </Link>
              </div>
            </PanelBody>
          </Panel>
        </>
      );
    }
    return (
      <>
        <PageHeader
          title={t("counts.stock-count", "Stock count")}
          subtitle={t("counts.loading-stock-count", "Loading stock count")}
          breadcrumbs={[
            { label: t("common.inventory", "Inventory") },
            { label: t("counts.counts", "Counts"), to: "/inventory/counts" },
            { label: t("counts.stock-count", "Stock count") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("counts.loading-stock-count", "Loading stock count")}</strong>
          {t("counts.reading-the-count-session-and-its-lines", "Reading the count session and its lines.")}
        </div>
      </>
    );
  }

  const editable = session.status === "COUNTING" && canExecute;
  const status = session.status;
  const warehouseLabel =
    warehouseById.get(session.warehouse_id) ??
    session.warehouse_code ??
    session.warehouse_id.slice(0, 8);
  const columnCount =
    3 + (snapshotVisible ? 1 : 0) + (varianceVisible ? 3 : 0) + 1;

  const approvalColumns: DataTableColumn<ApprovalRecord>[] = [
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill
          tone={
            row.status === "APPROVED"
              ? "success"
              : row.status === "REJECTED"
                ? "danger"
                : "warning"
          }
        >
          {row.status}
        </StatusPill>
      ),
    },
    {
      key: "reason",
      header: t("common.reason", "Reason"),
      render: (row) => row.decision_reason ?? row.reason ?? "—",
    },
    {
      key: "decider",
      header: t("counts.decider", "Decider"),
      render: (row) => row.decided_by ?? "—",
    },
    {
      key: "time",
      header: t("counts.time", "Time"),
      render: (row) =>
        formatTimestamp(row.decided_at ?? row.requested_at),
    },
    {
      key: "requested",
      header: t("common.requested-by", "Requested by"),
      render: (row) => (
        <>
          {row.requested_by}
          <br />
          <span className="cell-sub">{formatTimestamp(row.requested_at)}</span>
        </>
      ),
    },
  ];

  const renderCountedCell = (line: StockCountLineRecord) => {
    const saving =
      saveLine.isPending && saveLine.variables?.lineId === line.id;
    const ariaLabel = t(
      "counts.counted-quantity-for-product-sku",
      "Counted quantity for {productSku}",
      { productSku: line.product_sku ?? line.product_id },
    );
    if (!editable) {
      if (line.counted_quantity === null) {
        return <span className="cell-sub">{t("counts.not-counted", "Not counted")}</span>;
      }
      if (isSerialLine(line)) {
        return serialFound(line) ? t("counts.found", "Found") : t("counts.not-found", "Not found");
      }
      return formatQuantity(line.counted_quantity);
    }
    if (isSerialLine(line)) {
      const found = serialFound(line);
      return (
        <span>
          <SegmentedControl
            label={ariaLabel}
            options={[
              { value: "FOUND", label: t("counts.found", "Found") },
              { value: "NOT_FOUND", label: t("counts.not-found", "Not found") },
            ]}
            value={found === null ? "" : found ? "FOUND" : "NOT_FOUND"}
            onChange={(value) =>
              saveLine.mutate({
                lineId: line.id,
                countedQuantity: value === "FOUND" ? "1" : "0",
              })
            }
          />
          {saving ? <span className="cell-sub">{t("common.saving", "Saving…")}</span> : null}
          {lineErrors[line.id] ? (
            <span className="field-error" role="alert">
              {lineErrors[line.id]}
            </span>
          ) : null}
        </span>
      );
    }
    return (
      <CountedQuantityCell
        line={line}
        ariaLabel={ariaLabel}
        disabled={false}
        saving={saving}
        error={lineErrors[line.id]}
        onSave={(countedQuantity) =>
          saveLine.mutate({ lineId: line.id, countedQuantity })
        }
      />
    );
  };

  const renderLineRow = (line: StockCountLineRecord) => {
    const location = locationById.get(line.location_id);
    const expected = line.expected_at_posting ?? line.expected_at_submit;
    const variance = line.variance_at_posting ?? line.variance_at_submit;
    return (
      <tr key={line.id}>
        <td>
          <span className="sku">
            {line.product_sku ?? line.product_id.slice(0, 8)}
          </span>{" "}
          {line.product_description ?? ""}
          {line.allocated_exceeds_counted ? (
            <>
              <br />
              <StatusPill tone="warning">{t("counts.allocated-exceeds-counted", "Allocated exceeds counted")}</StatusPill>
            </>
          ) : null}
        </td>
        <td>{line.serial_number ?? line.lot_number ?? "—"}</td>
        {snapshotVisible ? (
          <td className="num">{formatQuantity(line.snapshot_qty)}</td>
        ) : null}
        <td className="num">{renderCountedCell(line)}</td>
        {varianceVisible ? (
          <>
            <td className="num">{formatQuantity(expected)}</td>
            <td className="num">{formatQuantity(variance)}</td>
            <td className="num">
              {formatMoneyGBP(line.variance_value_at_submit)}
            </td>
          </>
        ) : null}
        <td>
          {line.counted_by ? (
            <>
              {line.counted_by}
              <br />
              <span className="cell-sub">
                {formatTimestamp(line.counted_at)}
              </span>
            </>
          ) : (
            <span className="cell-sub">—</span>
          )}
          {line.note ? (
            <>
              <br />
              <span className="cell-sub">{line.note}</span>
            </>
          ) : null}
          {location && !line.location_code ? (
            <>
              <br />
              <span className="cell-sub">{location.code}</span>
            </>
          ) : null}
        </td>
      </tr>
    );
  };

  const metaCells: { label: string; value: React.ReactNode }[] = [
    { label: t("counts.number", "Number"), value: session.document_number },
    { label: t("common.warehouse", "Warehouse"), value: warehouseLabel },
    { label: t("common.status", "Status"), value: sentenceCase(session.status) },
    { label: t("counts.snapshot", "Snapshot"), value: formatTimestamp(session.snapshot_at) },
    { label: t("counts.submitted", "Submitted"), value: formatTimestamp(session.submitted_at) },
    {
      label: t("counts.counted", "Counted"),
      value: t("counts.counted-and-blank", "{counted} counted · {blank} blank", { counted: session.counted_line_count, blank: session.blank_line_count }),
    },
    {
      label: t("counts.variance-value", "Variance value"),
      value: formatMoneyGBP(session.variance_value_at_submit),
    },
    { label: t("common.scope", "Scope"), value: scopeSummary(session) },
    {
      label: t("counts.created-by", "Created by"),
      value: `${session.created_by} · ${formatTimestamp(session.created_at)}`,
    },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={session.document_number}
        subtitle={t("counts.warehouse-label-count-sheet", "{warehouseLabel} · Count sheet", { warehouseLabel })}
        breadcrumbs={[
          { label: t("common.inventory", "Inventory") },
          { label: t("counts.counts", "Counts"), to: "/inventory/counts" },
          { label: session.document_number },
        ]}
        actions={
          <span className="doc-status-line">
            <StatusPill
              tone={stockCountStatusTone(status)}
              done={stockCountStatusDone(status)}
            >
              {status}
            </StatusPill>
          </span>
        }
      />

      {status === "POSTED" && postSkippedBlanks !== null && postSkippedBlanks > 0 ? (
        <div className="empty-state" role="status">
          <strong>{t("common.posted", "Posted")}</strong>
          {tn("counts.count-blank-lines-were-skipped-at-posting", postSkippedBlanks, { one: "{count} blank line was skipped at posting — blank is never counted as zero.", other: "{count} blank lines were skipped at posting — blank is never counted as zero." })}
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="count-meta-title">
            <PanelHead title={t("counts.session", "Session")} id="count-meta-title" meta={sentenceCase(status)} />
            <div className="doc-meta-grid">
              {metaCells.map((cell) => (
                <div className="doc-meta-cell" key={cell.label}>
                  <span className="doc-meta-label">{cell.label}</span>
                  <span className="doc-meta-value">{cell.value}</span>
                </div>
              ))}
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("counts.posted-document", "Posted document")}</span>
                <span className="doc-meta-value">
                  {session.stock_document_id ? (
                    <Link
                      className="row-link"
                      to="/inventory/documents/$documentId"
                      params={{ documentId: session.stock_document_id }}
                    >
                      {t("counts.view-adjustment-document", "View adjustment document")}
                    </Link>
                  ) : status === "POSTED" ? (
                    t("counts.no-variance-no-adjustment-document", "No variance — no adjustment document")
                  ) : (
                    "—"
                  )}
                </span>
              </div>
              {session.cancellation_reason ? (
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">{t("common.cancelled", "Cancelled")}</span>
                  <span className="doc-meta-value">
                    {session.cancellation_reason} ·{" "}
                    {formatTimestamp(session.cancelled_at)}
                  </span>
                </div>
              ) : null}
            </div>
          </Panel>

          {status === "COUNTING" && !snapshotVisible ? (
            <p className="cell-sub" role="status">
              {t(
                "counts.blind-counting-snapshot-quantities-are-hidden-until",
                "Blind counting — snapshot quantities are hidden until this count is submitted.",
              )}
            </p>
          ) : null}
          {status === "COUNTING" && !canExecute ? (
            <p className="cell-sub" role="status" data-testid="count-read-only">
              {t(
                "counts.read-only-inventory-count-execute-required-to",
                "Read only · inventory:count:execute required to count",
              )}
            </p>
          ) : null}

          <Panel aria-labelledby="count-sheet-title">
            <PanelHead
              title={t("counts.count-sheet", "Count sheet")}
              id="count-sheet-title"
              meta={
                linesPending
                  ? t("common.loading", "Loading")
                  : t(
                    "counts.loaded-lines-of-lines-total-lines-loaded",
                    "{loadedLines} of {linesTotal} lines loaded",
                    { loadedLines: loadedLines.length, linesTotal },
                  )
              }
              actions={
                <>
                  {editable ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        setAddError(null);
                        setAddOpen(true);
                      }}
                    >
                      {t("common.add-line", "Add line")}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => window.print()}
                  >
                    {t("counts.print-sheet", "Print sheet")}
                  </Button>
                </>
              }
            />
            {status === "DRAFT" ? (
              <div className="empty-state">
                <strong>{t("counts.not-started", "Not started")}</strong>
                {t(
                  "counts.start-counting-to-take-the-immutable-snapshot",
                  "Start counting to take the immutable snapshot and open the count sheet.",
                )}
              </div>
            ) : linesPending && loadedLines.length === 0 ? (
              <div className="empty-state">
                <strong>{t("counts.loading-lines", "Loading lines")}</strong>
                {t("counts.reading-the-count-sheet", "Reading the count sheet.")}
              </div>
            ) : loadedLines.length === 0 ? (
              <div className="empty-state">
                <strong>{t("common.no-lines", "No lines")}</strong>
                {t(
                  "counts.no-stock-was-found-in-scope-at",
                  "No stock was found in scope at the snapshot. Add a found-stock line while counting.",
                )}
              </div>
            ) : (
              <>
                <div className="table-scroll">
                  <table className="data-table doc-table doc-table-auto">
                    <caption className="sr-only">
                      {t(
                        "counts.count-sheet-grouped-by-location-with-product",
                        "Count sheet grouped by location with product, lot or serial, counted quantity and counter.",
                      )}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">{t("common.product", "Product")}</th>
                        <th scope="col">{t("common.lot-serial", "Lot / serial")}</th>
                        {snapshotVisible ? (
                          <th scope="col" className="num">
                            {t("counts.snapshot", "Snapshot")}
                          </th>
                        ) : null}
                        <th scope="col" className="num">
                          {t("counts.counted", "Counted")}
                        </th>
                        {varianceVisible ? (
                          <>
                            <th scope="col" className="num">
                              {t("counts.expected", "Expected")}
                            </th>
                            <th scope="col" className="num">
                              {t("common.variance", "Variance")}
                            </th>
                            <th scope="col" className="num">
                              {t("common.value", "Value")}
                            </th>
                          </>
                        ) : null}
                        <th scope="col">{t("counts.counter", "Counter")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lineGroups.map((group) => {
                        const location = locationById.get(group.locationId);
                        const countedInGroup = group.lines.filter(
                          (line) => line.counted_quantity !== null,
                        ).length;
                        return [
                          <tr key={`group-${group.locationId}`}>
                            <td colSpan={columnCount}>
                              <strong>
                                {group.lines[0]?.location_code ??
                                  location?.code ??
                                  group.locationId.slice(0, 8)}
                              </strong>{" "}
                              {location?.name ? `· ${location.name}` : ""}{" "}
                              <span className="cell-sub">
                                {t(
                                  "counts.counted-in-group-lines-counted",
                                  "{countedInGroup}/{lines} counted",
                                  { countedInGroup, lines: group.lines.length },
                                )}
                              </span>
                            </td>
                          </tr>,
                          ...group.lines.map(renderLineRow),
                        ];
                      })}
                    </tbody>
                  </table>
                </div>
                {hasMoreLines ? (
                  <div className="doc-summary">
                    <div className="doc-summary-left">
                      <Button
                        type="button"
                        disabled={linesPending}
                        onClick={() => setLoadedPages((current) => current + 1)}
                      >
                        {linesPending
                          ? t("counts.loading-lines-2", "Loading lines…")
                          : t("counts.load-more-lines", "Load more lines")}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </Panel>

          {status === "SUBMITTED" || status === "APPROVED" || status === "POSTED" ? (
            <Panel aria-labelledby="count-review-title">
              <PanelHead
                title={t("counts.review", "Review")}
                id="count-review-title"
                meta={t(
                  "counts.variance-variance-value-at-submit",
                  "Variance {varianceValueAtSubmit}",
                  { varianceValueAtSubmit: formatMoneyGBP(session.variance_value_at_submit) },
                )}
              />
              <PanelBody>
                <p className="cell-sub">
                  {t(
                    "counts.variance-value-at-submit-variance-value-at-submit-counted-li",
                    "Variance value at submit {varianceValueAtSubmit} · {countedLineCount} counted · {blankLineCount} not counted",
                    { varianceValueAtSubmit: formatMoneyGBP(session.variance_value_at_submit), countedLineCount: session.counted_line_count, blankLineCount: session.blank_line_count },
                  )}
                </p>
                <p className="mini-label">{t("counts.loaded-lines-not-counted", "Loaded lines not counted")}</p>
                {blankLoadedLines.length === 0 ? (
                  <p className="cell-sub">{t("counts.none-among-loaded-lines", "None among loaded lines.")}</p>
                ) : (
                  <div className="dimension-list">
                    {blankLoadedLines.map((line) => (
                      <span key={line.id} className="cell-sub">
                        {line.product_sku ?? line.product_id.slice(0, 8)} ·{" "}
                        {line.location_code ?? line.location_id.slice(0, 8)}
                      </span>
                    ))}
                  </div>
                )}
                <p className="mini-label">{t("counts.allocated-warnings", "Allocated warnings")}</p>
                {allocatedWarningLines.length === 0 ? (
                  <p className="cell-sub">{t("counts.none", "None.")}</p>
                ) : (
                  <div className="dimension-list">
                    {allocatedWarningLines.map((line) => (
                      <span key={line.id} className="cell-sub">
                        {line.product_sku ?? line.product_id.slice(0, 8)} ·{" "}
                        {line.location_code ?? line.location_id.slice(0, 8)} {t("counts.allocated-exceeds-counted-2", "· allocated exceeds counted")}
                      </span>
                    ))}
                  </div>
                )}
                {status === "SUBMITTED" ? (
                  canApprove ? (
                    <div className="form-actions">
                      <Button
                        variant="primary"
                        onClick={() => {
                          setDecisionKind("APPROVED");
                          setDecisionReason("");
                          setDecisionError(null);
                        }}
                      >
                        {t("counts.action-approve", "Approve")}
                      </Button>
                      <Button
                        variant="danger"
                        onClick={() => {
                          setDecisionKind("REJECTED");
                          setDecisionReason("");
                          setDecisionError(null);
                        }}
                      >
                        {t("counts.action-reject", "Reject")}
                      </Button>
                    </div>
                  ) : (
                    <p className="cell-sub" role="status">
                      {t(
                        "counts.read-only-inventory-count-approve-required-to",
                        "Read only · inventory:count:approve required to decide",
                      )}
                    </p>
                  )
                ) : null}
              </PanelBody>
              <PanelFoot>
                <p className="cell-sub">
                  {t(
                    "counts.counted-loaded-counted-of-loaded-lines-loaded-lines",
                    "{countedLoaded} counted of {loadedLines} loaded lines",
                    { countedLoaded, loadedLines: loadedLines.length },
                  )}
                </p>
              </PanelFoot>
            </Panel>
          ) : null}

          {showApprovals ? (
            <Panel aria-labelledby="count-approvals-title">
              <PanelHead
                title={t("counts.approvals", "Approvals")}
                id="count-approvals-title"
                meta={
                  approvalsQuery.data
                    ? t("common.total-records", "{total} records", { total: approvalsQuery.data.pagination.total })
                    : t("common.loading", "Loading")
                }
              />
              {approvalsQuery.isPending ? (
                <div className="empty-state">
                  <strong>{t("counts.loading-approvals", "Loading approvals")}</strong>
                  {t("counts.reading-the-approval-history", "Reading the approval history.")}
                </div>
              ) : approvalsQuery.isError ? (
                <PanelBody>
                  <div className="error-state" role="alert">
                    {apiErrorMessage(
                      approvalsQuery.error,
                      t(
                        "counts.the-approval-history-could-not-be-loaded",
                        "The approval history could not be loaded.",
                      ),
                    )}
                  </div>
                </PanelBody>
              ) : (
                <DataTable
                  columns={approvalColumns}
                  rows={approvalsQuery.data.data}
                  getRowKey={(row) => row.id}
                  caption={t(
                    "counts.approval-history-for-this-stock-count-with",
                    "Approval history for this stock count with status, reason, decider and time.",
                  )}
                  emptyTitle={t("counts.no-approvals", "No approvals")}
                  emptyMessage={t(
                    "counts.no-approval-has-been-requested-for-this",
                    "No approval has been requested for this count yet.",
                  )}
                />
              )}
            </Panel>
          ) : null}

          <AttachmentsPanel
            recordType="stock_count"
            recordId={sessionId}
            canUpload={canExecute || canApprove}
          />
        </div>

        <aside className="rail" aria-label={t("counts.stock-count-actions", "Stock count actions")}>
          <Panel aria-labelledby="count-actions-title">
            <PanelHead title={t("common.actions", "Actions")} id="count-actions-title" meta={sentenceCase(status)} />
            <PanelBody>
              {status === "DRAFT" ? (
                canExecute ? (
                  <Button
                    variant="primary"
                    className="btn-block"
                    onClick={() => {
                      setStartError(null);
                      setStartOpen(true);
                    }}
                  >
                    {t("counts.start-counting", "Start counting")}
                  </Button>
                ) : (
                  <p className="cell-sub" role="status">
                    {t(
                      "counts.read-only-inventory-count-execute-required-to-2",
                      "Read only · inventory:count:execute required to start",
                    )}
                  </p>
                )
              ) : null}
              {status === "COUNTING" ? (
                canExecute ? (
                  <Button
                    variant="primary"
                    className="btn-block"
                    onClick={() => {
                      setSubmitError(null);
                      setSubmitOpen(true);
                    }}
                  >
                    {t("counts.submit-for-approval", "Submit for approval")}
                  </Button>
                ) : (
                  <p className="cell-sub" role="status">
                    {t(
                      "counts.read-only-inventory-count-execute-required-to-3",
                      "Read only · inventory:count:execute required to submit",
                    )}
                  </p>
                )
              ) : null}
              {status === "SUBMITTED" ? (
                <p className="cell-sub" role="status">
                  {t(
                    "counts.awaiting-approval-decision-see-the-review-panel",
                    "Awaiting approval decision — see the review panel.",
                  )}
                </p>
              ) : null}
              {status === "APPROVED" ? (
                canExecute ? (
                  <Button
                    variant="primary"
                    className="btn-block"
                    onClick={() => {
                      setPostReason(t(
                        "counts.stock-count-document-number",
                        "Stock count {documentNumber}",
                        { documentNumber: session.document_number },
                      ));
                      setPostError(null);
                      setPostOpen(true);
                    }}
                  >
                    {t("counts.post-variance", "Post variance")}
                  </Button>
                ) : (
                  <p className="cell-sub" role="status">
                    {t(
                      "counts.read-only-inventory-count-execute-required-to-4",
                      "Read only · inventory:count:execute required to post",
                    )}
                  </p>
                )
              ) : null}
              {status === "POSTED" ? (
                <p className="cell-sub" role="status">
                  {t(
                    "counts.posted-and-immutable-corrections-use-a-new",
                    "Posted and immutable. Corrections use a new count or a reversal.",
                  )}
                </p>
              ) : null}
              {status === "CANCELLED" ? (
                <p className="cell-sub" role="status">
                  {t(
                    "counts.cancelled-cancellation-reason",
                    "Cancelled{cancellationReason}",
                    { cancellationReason: session.cancellation_reason ? ` — ${session.cancellation_reason}` : "" },
                  )}
                </p>
              ) : null}
            </PanelBody>
            {status !== "POSTED" && status !== "CANCELLED" ? (
              <PanelFoot>
                {canCancel ? (
                  <Button
                    variant="danger"
                    className="btn-block"
                    onClick={() => {
                      setCancelReason("");
                      setCancelError(null);
                      setCancelOpen(true);
                    }}
                  >
                    {t("counts.cancel-count", "Cancel count")}
                  </Button>
                ) : (
                  <p className="cell-sub" role="status">
                    {t(
                      "counts.read-only-inventory-count-cancel-required-to",
                      "Read only · inventory:count:cancel required to cancel",
                    )}
                  </p>
                )}
              </PanelFoot>
            ) : null}
          </Panel>

          <Panel aria-labelledby="count-status-title">
            <PanelHead title={t("common.status", "Status")} id="count-status-title" meta={t("counts.session", "Session")} />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>{t("common.status", "Status")}</dt>
                  <dd>
                    <StatusPill
                      tone={stockCountStatusTone(status)}
                      done={stockCountStatusDone(status)}
                    >
                      {status}
                    </StatusPill>
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("counts.snapshot", "Snapshot")}</dt>
                  <dd>{formatTimestamp(session.snapshot_at)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("counts.submitted", "Submitted")}</dt>
                  <dd>{formatTimestamp(session.submitted_at)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.warehouse", "Warehouse")}</dt>
                  <dd>{warehouseLabel}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.scope", "Scope")}</dt>
                  <dd>{scopeSummary(session)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("counts.variance-value", "Variance value")}</dt>
                  <dd>{formatMoneyGBP(session.variance_value_at_submit)}</dd>
                </div>
                {session.stock_document_id ? (
                  <div className="kv">
                    <dt>{t("counts.adjustment", "Adjustment")}</dt>
                    <dd>
                      <Link
                        className="row-link"
                        to="/inventory/documents/$documentId"
                        params={{ documentId: session.stock_document_id }}
                      >
                        {t("counts.view-adjustment-document", "View adjustment document")}
                      </Link>
                    </dd>
                  </div>
                ) : status === "POSTED" ? (
                  <div className="kv">
                    <dt>{t("counts.adjustment", "Adjustment")}</dt>
                    <dd>{t("counts.no-variance-no-adjustment-document", "No variance — no adjustment document")}</dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={startOpen}
        title={t("counts.start-counting", "Start counting")}
        description={t("counts.confirm-start", "{document}. Starting takes an immutable snapshot of system quantities in scope. Counters without approval access count blind.", { document: session.document_number })}
        confirmLabel={t("counts.start-counting", "Start counting")}
        busy={start.isPending}
        busyLabel={t("counts.action-starting", "Starting…")}
        error={startError}
        onConfirm={() => start.mutate()}
        onClose={() => {
          if (!start.isPending) {
            setStartOpen(false);
          }
        }}
      />

      <ConfirmDialog
        open={submitOpen}
        title={t("counts.submit-for-approval", "Submit for approval")}
        description={t(
          "counts.counted-line-count-counted-blank-line-count-blank-not-counte",
          "{countedLineCount} counted · {blankLineCount} blank (not counted — never zero). Submitting freezes the variances for approval.",
          { countedLineCount: session.counted_line_count, blankLineCount: session.blank_line_count },
        )}
        confirmLabel={t("counts.submit-for-approval", "Submit for approval")}
        busy={submit.isPending}
        busyLabel={t("counts.action-submitting", "Submitting…")}
        error={submitError}
        onConfirm={() => submit.mutate()}
        onClose={() => {
          if (!submit.isPending) {
            setSubmitOpen(false);
          }
        }}
      />

      <Dialog
        open={cancelOpen}
        onClose={() => {
          if (!cancel.isPending) {
            setCancelOpen(false);
          }
        }}
        aria-labelledby="count-cancel-title"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("common.cancel", "Cancel")}</span>
            <h2 className="dialog-title" id="count-cancel-title">
              {t("counts.cancel-stock-count", "Cancel stock count")}
            </h2>
            <p className="dialog-sub">
              {session.document_number}{t(
                "counts.cancelling-before-posting-records-the-actor-time",
                ". Cancelling before posting records the actor, time and reason.",
              )}
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {cancelError ? (
            <p className="auth-error" role="alert">
              {cancelError}
            </p>
          ) : null}
          <Field label={t("common.reason", "Reason")} htmlFor="count-cancel-reason" required>
            <Textarea
              id="count-cancel-reason"
              rows={3}
              value={cancelReason}
              onChange={(event) => setCancelReason(event.target.value)}
              placeholder={t("counts.why-is-this-count-being-cancelled", "Why is this count being cancelled?")}
            />
          </Field>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setCancelOpen(false)}
            disabled={cancel.isPending}
          >
            {t("counts.action-back", "Back")}
          </Button>
          <Button
            variant="danger"
            disabled={cancel.isPending || cancelReason.trim() === ""}
            onClick={() => cancel.mutate()}
          >
            {cancel.isPending ? t("common.action-cancelling", "Cancelling…") : t("counts.cancel-count", "Cancel count")}
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={decisionKind !== null}
        onClose={() => {
          if (!decide.isPending) {
            setDecisionKind(null);
          }
        }}
        aria-labelledby="count-decision-title"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("common.approval", "Approval")}</span>
            <h2 className="dialog-title" id="count-decision-title">
              {decisionKind === "APPROVED" ? t("counts.approve-count", "Approve count") : t("counts.reject-count", "Reject count")}
            </h2>
            <p className="dialog-sub">
              {session.document_number} · {t(
                "counts.variance-variance-value-at-submit",
                "Variance {varianceValueAtSubmit}",
                { varianceValueAtSubmit: formatMoneyGBP(session.variance_value_at_submit) },
              )}
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {decisionError ? (
            <p className="auth-error" role="alert">
              {decisionError}
            </p>
          ) : null}
          <Field label={t("common.reason", "Reason")} htmlFor="count-decision-reason" required>
            <Textarea
              id="count-decision-reason"
              rows={3}
              value={decisionReason}
              onChange={(event) => setDecisionReason(event.target.value)}
              placeholder={t("counts.at-least-3-characters", "At least 3 characters")}
            />
          </Field>
          <p className="auth-hint">
            {decisionKind === "APPROVED"
              ? t(
                "counts.approving-unlocks-posting-the-counter-cannot-approve",
                "Approving unlocks posting. The counter cannot approve their own count.",
              )
              : t(
                "counts.rejecting-returns-this-count-to-counting-for",
                "Rejecting returns this count to counting for a recount.",
              )}
          </p>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setDecisionKind(null)}
            disabled={decide.isPending}
          >
            {t("counts.action-back", "Back")}
          </Button>
          <Button
            variant={decisionKind === "APPROVED" ? "primary" : "danger"}
            disabled={decide.isPending || decisionReason.trim().length < 3}
            onClick={() => decide.mutate()}
          >
            {decide.isPending
              ? t("common.action-recording", "Recording…")
              : decisionKind === "APPROVED"
                ? t("counts.action-approve", "Approve")
                : t("counts.action-reject", "Reject")}
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={postOpen}
        onClose={() => {
          if (!post.isPending) {
            setPostOpen(false);
          }
        }}
        aria-labelledby="count-post-title"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("counts.posting", "Posting")}</span>
            <h2 className="dialog-title" id="count-post-title">
              {t("counts.post-variance", "Post variance")}
            </h2>
            <p className="dialog-sub">
              {session.document_number} · {t(
                "counts.expected-is-recomputed-at-posting-variance-at",
                "Expected is recomputed at posting · variance at submit {varianceValueAtSubmit}",
                { varianceValueAtSubmit: formatMoneyGBP(session.variance_value_at_submit) },
              )}
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {postError ? (
            <p className="auth-error" role="alert">
              {postError}
            </p>
          ) : null}
          <Field
            label={t("common.reason", "Reason")}
            htmlFor="count-post-reason"
            hint={t(
              "counts.at-most-255-characters-recorded-on-the",
              "At most 255 characters · Recorded on the adjustment document",
            )}
          >
            <Input
              id="count-post-reason"
              value={postReason}
              maxLength={255}
              autoComplete="off"
              onChange={(event) => setPostReason(event.target.value)}
            />
          </Field>
          <p className="auth-hint">
            {t(
              "counts.posting-creates-the-linked-adjustment-document-through",
              "Posting creates the linked adjustment document through the stock engine. Blank lines are skipped, never counted as zero.",
            )}
          </p>
        </div>
        <div className="dialog-foot">
          <Button onClick={() => setPostOpen(false)} disabled={post.isPending}>
            {t("counts.action-back", "Back")}
          </Button>
          <Button
            variant="primary"
            disabled={post.isPending || postReason.trim().length > 255}
            onClick={() => post.mutate()}
          >
            {post.isPending ? t("common.action-posting", "Posting…") : t("counts.post-variance", "Post variance")}
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={addOpen}
        onClose={() => {
          if (!addLine.isPending) {
            setAddOpen(false);
          }
        }}
        aria-labelledby="count-add-line-title"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("counts.counting", "Counting")}</span>
            <h2 className="dialog-title" id="count-add-line-title">
              {t("common.add-line", "Add line")}
            </h2>
            <p className="dialog-sub">
              {t(
                "counts.found-stock-at-snapshot-zero-a-lot",
                "Found stock at snapshot zero. A lot or serial is required for tracked products.",
              )}
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {addError ? (
            <p className="auth-error" role="alert">
              {addError}
            </p>
          ) : null}
          <LookupField
            id="count-add-product"
            label={t("common.product", "Product")}
            required
            value={
              addProduct ? `${addProduct.sku} · ${addProduct.description}` : ""
            }
            placeholder={t("common.select-product", "Select product")}
            onBrowse={() => setAddProductPickerOpen(true)}
            onClear={() => {
              setAddProductId("");
              setAddLotId("");
            }}
          />
          <Field label={t("common.location", "Location")} htmlFor="count-add-location" required>
            <Select
              id="count-add-location"
              aria-label={t("common.location", "Location")}
              value={addLocationId}
              onChange={(event) => setAddLocationId(event.target.value)}
            >
              <option value="">{t("counts.select-location-in-scope", "Select location in scope")}</option>
              {(scopeLocationsForAdd.length > 0
                ? scopeLocationsForAdd
                : session.scope_location_ids.map((id) => locationById.get(id)).filter(Boolean)
              ).map((location) =>
                location ? (
                  <option key={location.id} value={location.id}>
                    {location.code}
                    {location.name ? ` · ${location.name}` : ""}
                  </option>
                ) : null,
              )}
            </Select>
          </Field>
          {addProductTracked ? (
            <Field
              label={addProduct?.serial_tracked ? t("common.serial", "Serial") : t("common.lot", "Lot")}
              htmlFor="count-add-lot"
              required
            >
              <Select
                id="count-add-lot"
                aria-label={addProduct?.serial_tracked ? t("common.serial", "Serial") : t("common.lot", "Lot")}
                value={addLotId}
                onChange={(event) => setAddLotId(event.target.value)}
              >
                <option value="">{t("counts.select-lot", "Select lot")}</option>
                {(addLotsQuery.data?.data ?? []).map((lot) => (
                  <option key={lot.id} value={lot.id}>
                    {lot.serial_number ?? lot.lot_number ?? lot.id.slice(0, 8)}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field
            label={t("counts.counted-quantity", "Counted quantity")}
            htmlFor="count-add-counted"
            hint={t(
              "counts.optional-leave-blank-to-count-it-on",
              "Optional · Leave blank to count it on the sheet",
            )}
          >
            <Input
              id="count-add-counted"
              inputMode="decimal"
              style={{ textAlign: "right" }}
              value={addCounted}
              autoComplete="off"
              placeholder={t("counts.not-counted", "Not counted")}
              aria-invalid={
                !isBlankCountedText(addCounted) &&
                !isSavableCountedQuantity(addCounted)
                  ? true
                  : undefined
              }
              onChange={(event) => setAddCounted(event.target.value)}
            />
          </Field>
          <Field label={t("common.note", "Note")} htmlFor="count-add-note">
            <Input
              id="count-add-note"
              value={addNote}
              maxLength={500}
              autoComplete="off"
              onChange={(event) => setAddNote(event.target.value)}
            />
          </Field>
        </div>
        <div className="dialog-foot">
          <Button onClick={() => setAddOpen(false)} disabled={addLine.isPending}>
            {t("counts.action-back", "Back")}
          </Button>
          <Button
            variant="primary"
            disabled={
              addLine.isPending ||
              !addProductId ||
              !addLocationId ||
              (addProductTracked && !addLotId) ||
              (!isBlankCountedText(addCounted) &&
                !isSavableCountedQuantity(addCounted))
            }
            onClick={() => addLine.mutate()}
          >
            {addLine.isPending ? t("common.action-adding", "Adding…") : t("common.add-line", "Add line")}
          </Button>
        </div>
      </Dialog>

      <EntityPicker
        open={addProductPickerOpen}
        title={t("common.select-product", "Select product")}
        searchLabel={t("common.search-products", "Search products")}
        searchPlaceholder={t("common.search-sku-or-description", "Search SKU or description")}
        caption={t(
          "counts.active-products-that-can-be-added-to",
          "Active products that can be added to this count.",
        )}
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={[
          {
            key: "sku",
            header: t("common.sku", "SKU"),
            render: (row: ProductRecord) => (
              <span className="sku">{row.sku}</span>
            ),
          },
          {
            key: "description",
            header: t("common.description", "Description"),
            render: (row: ProductRecord) => row.description,
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? t("common.the-product-list-could-not-be-loaded", "The product list could not be loaded.")
            : undefined
        }
        addedKeys={addProductId ? [addProductId] : []}
        emptyMessage={t("common.no-active-products", "No active products")}
        onSelect={(row) => {
          setAddProductId(row.id);
          setAddLotId("");
          setAddProductPickerOpen(false);
        }}
        onClose={() => setAddProductPickerOpen(false)}
      />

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
    </>
  );
}
