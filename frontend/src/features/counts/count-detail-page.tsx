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
      setLocalError("Enter a number of 0 or more (at most 4 decimal places).");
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
        placeholder="Not counted"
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
      {saving ? <span className="cell-sub">Saving…</span> : null}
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
          "The counted quantity could not be saved.",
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
      showToast("Count line added.");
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
      setAddError(apiErrorMessage(error, "The line could not be added."));
    },
  });

  const start = useMutation({
    mutationFn: () => startCountAndInvalidate(queryClient, sessionId),
    onSuccess: () => {
      showToast("Counting started. Snapshot taken.");
      setStartOpen(false);
      setStartError(null);
    },
    onError: (error) => {
      setStartError(apiErrorMessage(error, "The count could not be started."));
    },
  });

  const submit = useMutation({
    mutationFn: () => submitCountAndInvalidate(queryClient, sessionId),
    onSuccess: (result) => {
      showToast(
        result.data.status === "APPROVED"
          ? "Stock count submitted and approved."
          : "Stock count submitted for approval.",
      );
      setSubmitOpen(false);
      setSubmitError(null);
    },
    onError: (error) => {
      setSubmitError(apiErrorMessage(error, "The count could not be submitted."));
    },
  });

  const decide = useMutation({
    mutationFn: () => {
      if (!decisionKind) {
        throw new Error("No decision selected.");
      }
      return decideCountAndInvalidate(queryClient, sessionId, decisionKind, {
        reason: decisionReason.trim(),
      });
    },
    onSuccess: () => {
      showToast("Stock count decision recorded.");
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
        apiErrorMessage(error, "The decision could not be recorded."),
      );
    },
  });

  const cancel = useMutation({
    mutationFn: () => cancelCountAndInvalidate(queryClient, sessionId, cancelReason),
    onSuccess: () => {
      showToast("Stock count cancelled.");
      setCancelOpen(false);
      setCancelReason("");
      setCancelError(null);
    },
    onError: (error) => {
      setCancelError(apiErrorMessage(error, "The stock count could not be cancelled."));
    },
  });

  const post = useMutation({
    mutationFn: () => postCountAndInvalidate(queryClient, sessionId, postReason),
    onSuccess: (result) => {
      setPostSkippedBlanks(result.data.skipped_blank_line_ids.length);
      showToast("Stock count variance posted.");
      setPostOpen(false);
      setPostError(null);
    },
    onError: (error) => {
      setPostError(apiErrorMessage(error, "The variance could not be posted."));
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
            title="Stock count"
            subtitle="The stock count could not be loaded"
            breadcrumbs={[
              { label: "Inventory" },
              { label: "Counts", to: "/inventory/counts" },
              { label: "Stock count" },
            ]}
          />
          <Panel aria-labelledby="count-load-error">
            <PanelHead title="Stock count" id="count-load-error" meta="" />
            <PanelBody>
              <div className="error-state" role="alert">
                {apiErrorMessage(
                  sessionQuery.error,
                  "The stock count could not be loaded.",
                )}
              </div>
              <div className="form-actions">
                <Button onClick={() => void sessionQuery.refetch()}>
                  Retry
                </Button>
                {isUnauthenticated(sessionQuery.error) ? (
                  <Link className="btn" to="/login">
                    Sign in
                  </Link>
                ) : null}
                <Link className="btn" to="/inventory/counts">
                  Back to counts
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
          title="Stock count"
          subtitle="Loading stock count"
          breadcrumbs={[
            { label: "Inventory" },
            { label: "Counts", to: "/inventory/counts" },
            { label: "Stock count" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading stock count</strong>
          Reading the count session and its lines.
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
      header: "Status",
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
      header: "Reason",
      render: (row) => row.decision_reason ?? row.reason ?? "—",
    },
    {
      key: "decider",
      header: "Decider",
      render: (row) => row.decided_by ?? "—",
    },
    {
      key: "time",
      header: "Time",
      render: (row) =>
        formatTimestamp(row.decided_at ?? row.requested_at),
    },
    {
      key: "requested",
      header: "Requested by",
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
    const ariaLabel = `Counted quantity for ${line.product_sku ?? line.product_id}`;
    if (!editable) {
      if (line.counted_quantity === null) {
        return <span className="cell-sub">Not counted</span>;
      }
      if (isSerialLine(line)) {
        return serialFound(line) ? "Found" : "Not found";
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
              { value: "FOUND", label: "Found" },
              { value: "NOT_FOUND", label: "Not found" },
            ]}
            value={found === null ? "" : found ? "FOUND" : "NOT_FOUND"}
            onChange={(value) =>
              saveLine.mutate({
                lineId: line.id,
                countedQuantity: value === "FOUND" ? "1" : "0",
              })
            }
          />
          {saving ? <span className="cell-sub">Saving…</span> : null}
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
              <StatusPill tone="warning">Allocated exceeds counted</StatusPill>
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
    { label: "Number", value: session.document_number },
    { label: "Warehouse", value: warehouseLabel },
    { label: "Status", value: sentenceCase(session.status) },
    { label: "Snapshot", value: formatTimestamp(session.snapshot_at) },
    { label: "Submitted", value: formatTimestamp(session.submitted_at) },
    {
      label: "Counted",
      value: `${session.counted_line_count} counted · ${session.blank_line_count} blank`,
    },
    {
      label: "Variance value",
      value: formatMoneyGBP(session.variance_value_at_submit),
    },
    { label: "Scope", value: scopeSummary(session) },
    {
      label: "Created by",
      value: `${session.created_by} · ${formatTimestamp(session.created_at)}`,
    },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={session.document_number}
        subtitle={`${warehouseLabel} · Count sheet`}
        breadcrumbs={[
          { label: "Inventory" },
          { label: "Counts", to: "/inventory/counts" },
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
          <strong>Posted</strong>
          {postSkippedBlanks} blank{" "}
          {postSkippedBlanks === 1 ? "line was" : "lines were"} skipped at
          posting — blank is never counted as zero.
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="count-meta-title">
            <PanelHead title="Session" id="count-meta-title" meta={sentenceCase(status)} />
            <div className="doc-meta-grid">
              {metaCells.map((cell) => (
                <div className="doc-meta-cell" key={cell.label}>
                  <span className="doc-meta-label">{cell.label}</span>
                  <span className="doc-meta-value">{cell.value}</span>
                </div>
              ))}
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Posted document</span>
                <span className="doc-meta-value">
                  {session.stock_document_id ? (
                    <Link
                      className="row-link"
                      to="/inventory/documents/$documentId"
                      params={{ documentId: session.stock_document_id }}
                    >
                      View adjustment document
                    </Link>
                  ) : status === "POSTED" ? (
                    "No variance — no adjustment document"
                  ) : (
                    "—"
                  )}
                </span>
              </div>
              {session.cancellation_reason ? (
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">Cancelled</span>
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
              Blind counting — snapshot quantities are hidden until this count
              is submitted.
            </p>
          ) : null}
          {status === "COUNTING" && !canExecute ? (
            <p className="cell-sub" role="status" data-testid="count-read-only">
              Read only · inventory:count:execute required to count
            </p>
          ) : null}

          <Panel aria-labelledby="count-sheet-title">
            <PanelHead
              title="Count sheet"
              id="count-sheet-title"
              meta={
                linesPending
                  ? "Loading"
                  : `${loadedLines.length} of ${linesTotal} lines loaded`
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
                      Add line
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => window.print()}
                  >
                    Print sheet
                  </Button>
                </>
              }
            />
            {status === "DRAFT" ? (
              <div className="empty-state">
                <strong>Not started</strong>
                Start counting to take the immutable snapshot and open the
                count sheet.
              </div>
            ) : linesPending && loadedLines.length === 0 ? (
              <div className="empty-state">
                <strong>Loading lines</strong>
                Reading the count sheet.
              </div>
            ) : loadedLines.length === 0 ? (
              <div className="empty-state">
                <strong>No lines</strong>
                No stock was found in scope at the snapshot. Add a found-stock
                line while counting.
              </div>
            ) : (
              <>
                <div className="table-scroll">
                  <table className="data-table doc-table doc-table-auto">
                    <caption className="sr-only">
                      Count sheet grouped by location with product, lot or
                      serial, counted quantity and counter.
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Product</th>
                        <th scope="col">Lot / serial</th>
                        {snapshotVisible ? (
                          <th scope="col" className="num">
                            Snapshot
                          </th>
                        ) : null}
                        <th scope="col" className="num">
                          Counted
                        </th>
                        {varianceVisible ? (
                          <>
                            <th scope="col" className="num">
                              Expected
                            </th>
                            <th scope="col" className="num">
                              Variance
                            </th>
                            <th scope="col" className="num">
                              Value
                            </th>
                          </>
                        ) : null}
                        <th scope="col">Counter</th>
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
                                {countedInGroup}/{group.lines.length} counted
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
                          ? "Loading lines…"
                          : "Load more lines"}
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
                title="Review"
                id="count-review-title"
                meta={`Variance ${formatMoneyGBP(session.variance_value_at_submit)}`}
              />
              <PanelBody>
                <p className="cell-sub">
                  Variance value at submit {formatMoneyGBP(session.variance_value_at_submit)}{" "}
                  · {session.counted_line_count} counted ·{" "}
                  {session.blank_line_count} not counted
                </p>
                <p className="mini-label">Loaded lines not counted</p>
                {blankLoadedLines.length === 0 ? (
                  <p className="cell-sub">None among loaded lines.</p>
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
                <p className="mini-label">Allocated warnings</p>
                {allocatedWarningLines.length === 0 ? (
                  <p className="cell-sub">None.</p>
                ) : (
                  <div className="dimension-list">
                    {allocatedWarningLines.map((line) => (
                      <span key={line.id} className="cell-sub">
                        {line.product_sku ?? line.product_id.slice(0, 8)} ·{" "}
                        {line.location_code ?? line.location_id.slice(0, 8)} ·
                        allocated exceeds counted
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
                        Approve
                      </Button>
                      <Button
                        variant="danger"
                        onClick={() => {
                          setDecisionKind("REJECTED");
                          setDecisionReason("");
                          setDecisionError(null);
                        }}
                      >
                        Reject
                      </Button>
                    </div>
                  ) : (
                    <p className="cell-sub" role="status">
                      Read only · inventory:count:approve required to decide
                    </p>
                  )
                ) : null}
              </PanelBody>
              <PanelFoot>
                <p className="cell-sub">
                  {countedLoaded} counted of {loadedLines.length} loaded lines
                </p>
              </PanelFoot>
            </Panel>
          ) : null}

          {showApprovals ? (
            <Panel aria-labelledby="count-approvals-title">
              <PanelHead
                title="Approvals"
                id="count-approvals-title"
                meta={
                  approvalsQuery.data
                    ? `${approvalsQuery.data.pagination.total} records`
                    : "Loading"
                }
              />
              {approvalsQuery.isPending ? (
                <div className="empty-state">
                  <strong>Loading approvals</strong>
                  Reading the approval history.
                </div>
              ) : approvalsQuery.isError ? (
                <PanelBody>
                  <div className="error-state" role="alert">
                    {apiErrorMessage(
                      approvalsQuery.error,
                      "The approval history could not be loaded.",
                    )}
                  </div>
                </PanelBody>
              ) : (
                <DataTable
                  columns={approvalColumns}
                  rows={approvalsQuery.data.data}
                  getRowKey={(row) => row.id}
                  caption="Approval history for this stock count with status, reason, decider and time."
                  emptyTitle="No approvals"
                  emptyMessage="No approval has been requested for this count yet."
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

        <aside className="rail" aria-label="Stock count actions">
          <Panel aria-labelledby="count-actions-title">
            <PanelHead title="Actions" id="count-actions-title" meta={sentenceCase(status)} />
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
                    Start counting
                  </Button>
                ) : (
                  <p className="cell-sub" role="status">
                    Read only · inventory:count:execute required to start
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
                    Submit for approval
                  </Button>
                ) : (
                  <p className="cell-sub" role="status">
                    Read only · inventory:count:execute required to submit
                  </p>
                )
              ) : null}
              {status === "SUBMITTED" ? (
                <p className="cell-sub" role="status">
                  Awaiting approval decision — see the review panel.
                </p>
              ) : null}
              {status === "APPROVED" ? (
                canExecute ? (
                  <Button
                    variant="primary"
                    className="btn-block"
                    onClick={() => {
                      setPostReason(`Stock count ${session.document_number}`);
                      setPostError(null);
                      setPostOpen(true);
                    }}
                  >
                    Post variance
                  </Button>
                ) : (
                  <p className="cell-sub" role="status">
                    Read only · inventory:count:execute required to post
                  </p>
                )
              ) : null}
              {status === "POSTED" ? (
                <p className="cell-sub" role="status">
                  Posted and immutable. Corrections use a new count or a
                  reversal.
                </p>
              ) : null}
              {status === "CANCELLED" ? (
                <p className="cell-sub" role="status">
                  Cancelled{session.cancellation_reason ? ` — ${session.cancellation_reason}` : ""}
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
                    Cancel count
                  </Button>
                ) : (
                  <p className="cell-sub" role="status">
                    Read only · inventory:count:cancel required to cancel
                  </p>
                )}
              </PanelFoot>
            ) : null}
          </Panel>

          <Panel aria-labelledby="count-status-title">
            <PanelHead title="Status" id="count-status-title" meta="Session" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>Status</dt>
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
                  <dt>Snapshot</dt>
                  <dd>{formatTimestamp(session.snapshot_at)}</dd>
                </div>
                <div className="kv">
                  <dt>Submitted</dt>
                  <dd>{formatTimestamp(session.submitted_at)}</dd>
                </div>
                <div className="kv">
                  <dt>Warehouse</dt>
                  <dd>{warehouseLabel}</dd>
                </div>
                <div className="kv">
                  <dt>Scope</dt>
                  <dd>{scopeSummary(session)}</dd>
                </div>
                <div className="kv">
                  <dt>Variance value</dt>
                  <dd>{formatMoneyGBP(session.variance_value_at_submit)}</dd>
                </div>
                {session.stock_document_id ? (
                  <div className="kv">
                    <dt>Adjustment</dt>
                    <dd>
                      <Link
                        className="row-link"
                        to="/inventory/documents/$documentId"
                        params={{ documentId: session.stock_document_id }}
                      >
                        View adjustment document
                      </Link>
                    </dd>
                  </div>
                ) : status === "POSTED" ? (
                  <div className="kv">
                    <dt>Adjustment</dt>
                    <dd>No variance — no adjustment document</dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={startOpen}
        title="Start counting"
        description={`${session.document_number}. Starting takes an immutable snapshot of system quantities in scope. Counters without approval access count blind.`}
        confirmLabel="Start counting"
        busy={start.isPending}
        busyLabel="Starting…"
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
        title="Submit for approval"
        description={`${session.counted_line_count} counted · ${session.blank_line_count} blank (not counted — never zero). Submitting freezes the variances for approval.`}
        confirmLabel="Submit for approval"
        busy={submit.isPending}
        busyLabel="Submitting…"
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
            <span className="dialog-eyebrow">Cancel</span>
            <h2 className="dialog-title" id="count-cancel-title">
              Cancel stock count
            </h2>
            <p className="dialog-sub">
              {session.document_number}. Cancelling before posting records the
              actor, time and reason.
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {cancelError ? (
            <p className="auth-error" role="alert">
              {cancelError}
            </p>
          ) : null}
          <Field label="Reason" htmlFor="count-cancel-reason" required>
            <Textarea
              id="count-cancel-reason"
              rows={3}
              value={cancelReason}
              onChange={(event) => setCancelReason(event.target.value)}
              placeholder="Why is this count being cancelled?"
            />
          </Field>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setCancelOpen(false)}
            disabled={cancel.isPending}
          >
            Back
          </Button>
          <Button
            variant="danger"
            disabled={cancel.isPending || cancelReason.trim() === ""}
            onClick={() => cancel.mutate()}
          >
            {cancel.isPending ? "Cancelling…" : "Cancel count"}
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
            <span className="dialog-eyebrow">Approval</span>
            <h2 className="dialog-title" id="count-decision-title">
              {decisionKind === "APPROVED" ? "Approve count" : "Reject count"}
            </h2>
            <p className="dialog-sub">
              {session.document_number} · Variance{" "}
              {formatMoneyGBP(session.variance_value_at_submit)}
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {decisionError ? (
            <p className="auth-error" role="alert">
              {decisionError}
            </p>
          ) : null}
          <Field label="Reason" htmlFor="count-decision-reason" required>
            <Textarea
              id="count-decision-reason"
              rows={3}
              value={decisionReason}
              onChange={(event) => setDecisionReason(event.target.value)}
              placeholder="At least 3 characters"
            />
          </Field>
          <p className="auth-hint">
            {decisionKind === "APPROVED"
              ? "Approving unlocks posting. The counter cannot approve their own count."
              : "Rejecting returns this count to counting for a recount."}
          </p>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setDecisionKind(null)}
            disabled={decide.isPending}
          >
            Back
          </Button>
          <Button
            variant={decisionKind === "APPROVED" ? "primary" : "danger"}
            disabled={decide.isPending || decisionReason.trim().length < 3}
            onClick={() => decide.mutate()}
          >
            {decide.isPending
              ? "Recording…"
              : decisionKind === "APPROVED"
                ? "Approve"
                : "Reject"}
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
            <span className="dialog-eyebrow">Posting</span>
            <h2 className="dialog-title" id="count-post-title">
              Post variance
            </h2>
            <p className="dialog-sub">
              {session.document_number} · Expected is recomputed at posting ·
              variance at submit {formatMoneyGBP(session.variance_value_at_submit)}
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
            label="Reason"
            htmlFor="count-post-reason"
            hint="At most 255 characters · Recorded on the adjustment document"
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
            Posting creates the linked adjustment document through the stock
            engine. Blank lines are skipped, never counted as zero.
          </p>
        </div>
        <div className="dialog-foot">
          <Button onClick={() => setPostOpen(false)} disabled={post.isPending}>
            Back
          </Button>
          <Button
            variant="primary"
            disabled={post.isPending || postReason.trim().length > 255}
            onClick={() => post.mutate()}
          >
            {post.isPending ? "Posting…" : "Post variance"}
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
            <span className="dialog-eyebrow">Counting</span>
            <h2 className="dialog-title" id="count-add-line-title">
              Add line
            </h2>
            <p className="dialog-sub">
              Found stock at snapshot zero. A lot or serial is required for
              tracked products.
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
            label="Product"
            required
            value={
              addProduct ? `${addProduct.sku} · ${addProduct.description}` : ""
            }
            placeholder="Select product"
            onBrowse={() => setAddProductPickerOpen(true)}
            onClear={() => {
              setAddProductId("");
              setAddLotId("");
            }}
          />
          <Field label="Location" htmlFor="count-add-location" required>
            <Select
              id="count-add-location"
              aria-label="Location"
              value={addLocationId}
              onChange={(event) => setAddLocationId(event.target.value)}
            >
              <option value="">Select location in scope</option>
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
              label={addProduct?.serial_tracked ? "Serial" : "Lot"}
              htmlFor="count-add-lot"
              required
            >
              <Select
                id="count-add-lot"
                aria-label={addProduct?.serial_tracked ? "Serial" : "Lot"}
                value={addLotId}
                onChange={(event) => setAddLotId(event.target.value)}
              >
                <option value="">Select lot</option>
                {(addLotsQuery.data?.data ?? []).map((lot) => (
                  <option key={lot.id} value={lot.id}>
                    {lot.serial_number ?? lot.lot_number ?? lot.id.slice(0, 8)}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field
            label="Counted quantity"
            htmlFor="count-add-counted"
            hint="Optional · Leave blank to count it on the sheet"
          >
            <Input
              id="count-add-counted"
              inputMode="decimal"
              style={{ textAlign: "right" }}
              value={addCounted}
              autoComplete="off"
              placeholder="Not counted"
              aria-invalid={
                !isBlankCountedText(addCounted) &&
                !isSavableCountedQuantity(addCounted)
                  ? true
                  : undefined
              }
              onChange={(event) => setAddCounted(event.target.value)}
            />
          </Field>
          <Field label="Note" htmlFor="count-add-note">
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
            Back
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
            {addLine.isPending ? "Adding…" : "Add line"}
          </Button>
        </div>
      </Dialog>

      <EntityPicker
        open={addProductPickerOpen}
        title="Select product"
        searchLabel="Search products"
        searchPlaceholder="Search SKU or description"
        caption="Active products that can be added to this count."
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={[
          {
            key: "sku",
            header: "SKU",
            render: (row: ProductRecord) => (
              <span className="sku">{row.sku}</span>
            ),
          },
          {
            key: "description",
            header: "Description",
            render: (row: ProductRecord) => row.description,
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? "The product list could not be loaded."
            : undefined
        }
        addedKeys={addProductId ? [addProductId] : []}
        emptyMessage="No active products"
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
          showToast("Re-authenticated. Record the decision again.")
        }
      />
    </>
  );
}
