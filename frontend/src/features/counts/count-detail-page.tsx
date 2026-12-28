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
      setLocalError("ENTER A NUMBER OF 0 OR MORE (AT MOST 4 DECIMAL PLACES).");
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
        placeholder="NOT COUNTED"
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
      {saving ? <span className="cell-sub">SAVING ...</span> : null}
      {localError || error ? (
        <span className="field-error" role="alert">
          [!] {localError ?? error}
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
          "THE COUNTED QUANTITY COULD NOT BE SAVED.",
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
      showToast("COUNT LINE ADDED.");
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
      setAddError(apiErrorMessage(error, "THE LINE COULD NOT BE ADDED."));
    },
  });

  const start = useMutation({
    mutationFn: () => startCountAndInvalidate(queryClient, sessionId),
    onSuccess: () => {
      showToast("COUNTING STARTED. SNAPSHOT TAKEN.");
      setStartOpen(false);
      setStartError(null);
    },
    onError: (error) => {
      setStartError(apiErrorMessage(error, "THE COUNT COULD NOT BE STARTED."));
    },
  });

  const submit = useMutation({
    mutationFn: () => submitCountAndInvalidate(queryClient, sessionId),
    onSuccess: (result) => {
      showToast(
        result.data.status === "APPROVED"
          ? "STOCK COUNT SUBMITTED AND APPROVED."
          : "STOCK COUNT SUBMITTED FOR APPROVAL.",
      );
      setSubmitOpen(false);
      setSubmitError(null);
    },
    onError: (error) => {
      setSubmitError(apiErrorMessage(error, "THE COUNT COULD NOT BE SUBMITTED."));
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
      showToast("STOCK COUNT DECISION RECORDED.");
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
        apiErrorMessage(error, "THE DECISION COULD NOT BE RECORDED."),
      );
    },
  });

  const cancel = useMutation({
    mutationFn: () => cancelCountAndInvalidate(queryClient, sessionId, cancelReason),
    onSuccess: () => {
      showToast("STOCK COUNT CANCELLED.");
      setCancelOpen(false);
      setCancelReason("");
      setCancelError(null);
    },
    onError: (error) => {
      setCancelError(apiErrorMessage(error, "THE STOCK COUNT COULD NOT BE CANCELLED."));
    },
  });

  const post = useMutation({
    mutationFn: () => postCountAndInvalidate(queryClient, sessionId, postReason),
    onSuccess: (result) => {
      setPostSkippedBlanks(result.data.skipped_blank_line_ids.length);
      showToast("STOCK COUNT VARIANCE POSTED.");
      setPostOpen(false);
      setPostError(null);
    },
    onError: (error) => {
      setPostError(apiErrorMessage(error, "THE VARIANCE COULD NOT BE POSTED."));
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
            title="STOCK COUNT"
            subtitle="THE STOCK COUNT COULD NOT BE LOADED"
            breadcrumbs={[
              { label: "INVENTORY" },
              { label: "COUNTS", to: "/inventory/counts" },
              { label: "STOCK COUNT" },
            ]}
          />
          <Panel aria-labelledby="count-load-error">
            <PanelHead title="STOCK COUNT" id="count-load-error" meta="[!]" />
            <PanelBody>
              <div className="error-state" role="alert">
                [!]{" "}
                {apiErrorMessage(
                  sessionQuery.error,
                  "THE STOCK COUNT COULD NOT BE LOADED.",
                )}
              </div>
              <div className="form-actions">
                <Button onClick={() => void sessionQuery.refetch()}>
                  [ RETRY ]
                </Button>
                {isUnauthenticated(sessionQuery.error) ? (
                  <Link className="btn" to="/login">
                    [ SIGN IN ]
                  </Link>
                ) : null}
                <Link className="btn" to="/inventory/counts">
                  [ BACK TO COUNTS ]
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
          title="STOCK COUNT"
          subtitle="LOADING STOCK COUNT"
          breadcrumbs={[
            { label: "INVENTORY" },
            { label: "COUNTS", to: "/inventory/counts" },
            { label: "STOCK COUNT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING STOCK COUNT</strong>
          READING THE COUNT SESSION AND ITS LINES.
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
      header: "STATUS",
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
      header: "REASON",
      render: (row) => row.decision_reason ?? row.reason ?? "—",
    },
    {
      key: "decider",
      header: "DECIDER",
      render: (row) => row.decided_by ?? "—",
    },
    {
      key: "time",
      header: "TIME",
      render: (row) =>
        formatTimestamp(row.decided_at ?? row.requested_at),
    },
    {
      key: "requested",
      header: "REQUESTED BY",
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
        return <span className="cell-sub">NOT COUNTED</span>;
      }
      if (isSerialLine(line)) {
        return serialFound(line) ? "FOUND" : "NOT FOUND";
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
              { value: "FOUND", label: "FOUND" },
              { value: "NOT FOUND", label: "NOT FOUND" },
            ]}
            value={found === null ? "" : found ? "FOUND" : "NOT FOUND"}
            onChange={(value) =>
              saveLine.mutate({
                lineId: line.id,
                countedQuantity: value === "FOUND" ? "1" : "0",
              })
            }
          />
          {saving ? <span className="cell-sub">SAVING ...</span> : null}
          {lineErrors[line.id] ? (
            <span className="field-error" role="alert">
              [!] {lineErrors[line.id]}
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
              <StatusPill tone="warning">ALLOCATED EXCEEDS COUNTED</StatusPill>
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
    { label: "NUMBER", value: session.document_number },
    { label: "WAREHOUSE", value: warehouseLabel },
    { label: "STATUS", value: session.status },
    { label: "SNAPSHOT", value: formatTimestamp(session.snapshot_at) },
    { label: "SUBMITTED", value: formatTimestamp(session.submitted_at) },
    {
      label: "COUNTED",
      value: `${session.counted_line_count} COUNTED · ${session.blank_line_count} BLANK`,
    },
    {
      label: "VARIANCE VALUE",
      value: formatMoneyGBP(session.variance_value_at_submit),
    },
    { label: "SCOPE", value: scopeSummary(session) },
    {
      label: "CREATED BY",
      value: `${session.created_by} · ${formatTimestamp(session.created_at)}`,
    },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={session.document_number}
        subtitle={`${warehouseLabel} · COUNT SHEET`}
        breadcrumbs={[
          { label: "INVENTORY" },
          { label: "COUNTS", to: "/inventory/counts" },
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
          <strong>POSTED</strong>
          {postSkippedBlanks} BLANK{" "}
          {postSkippedBlanks === 1 ? "LINE WAS" : "LINES WERE"} SKIPPED AT
          POSTING — BLANK IS NEVER COUNTED AS ZERO.
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="count-meta-title">
            <PanelHead title="SESSION" id="count-meta-title" meta={status} />
            <div className="doc-meta-grid">
              {metaCells.map((cell) => (
                <div className="doc-meta-cell" key={cell.label}>
                  <span className="doc-meta-label">{cell.label}</span>
                  <span className="doc-meta-value">{cell.value}</span>
                </div>
              ))}
              <div className="doc-meta-cell">
                <span className="doc-meta-label">POSTED DOCUMENT</span>
                <span className="doc-meta-value">
                  {session.stock_document_id ? (
                    <Link
                      className="row-link"
                      to="/inventory/documents/$documentId"
                      params={{ documentId: session.stock_document_id }}
                    >
                      VIEW ADJUSTMENT DOCUMENT
                    </Link>
                  ) : status === "POSTED" ? (
                    "NO VARIANCE — NO ADJUSTMENT DOCUMENT"
                  ) : (
                    "—"
                  )}
                </span>
              </div>
              {session.cancellation_reason ? (
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">CANCELLED</span>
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
              BLIND COUNTING — SNAPSHOT QUANTITIES ARE HIDDEN UNTIL THIS COUNT
              IS SUBMITTED.
            </p>
          ) : null}
          {status === "COUNTING" && !canExecute ? (
            <p className="cell-sub" role="status" data-testid="count-read-only">
              READ ONLY · inventory:count:execute REQUIRED TO COUNT
            </p>
          ) : null}

          <Panel aria-labelledby="count-sheet-title">
            <PanelHead
              title="COUNT SHEET"
              id="count-sheet-title"
              meta={
                linesPending
                  ? "LOADING"
                  : `${loadedLines.length} OF ${linesTotal} LINES LOADED`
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
                      [ ADD LINE ]
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => window.print()}
                  >
                    [ PRINT SHEET ]
                  </Button>
                </>
              }
            />
            {status === "DRAFT" ? (
              <div className="empty-state">
                <strong>NOT STARTED</strong>
                START COUNTING TO TAKE THE IMMUTABLE SNAPSHOT AND OPEN THE
                COUNT SHEET.
              </div>
            ) : linesPending && loadedLines.length === 0 ? (
              <div className="empty-state">
                <strong>LOADING LINES</strong>
                READING THE COUNT SHEET.
              </div>
            ) : loadedLines.length === 0 ? (
              <div className="empty-state">
                <strong>NO LINES</strong>
                NO STOCK WAS FOUND IN SCOPE AT THE SNAPSHOT. ADD A FOUND-STOCK
                LINE WHILE COUNTING.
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
                        <th scope="col">PRODUCT</th>
                        <th scope="col">LOT / SERIAL</th>
                        {snapshotVisible ? (
                          <th scope="col" className="num">
                            SNAPSHOT
                          </th>
                        ) : null}
                        <th scope="col" className="num">
                          COUNTED
                        </th>
                        {varianceVisible ? (
                          <>
                            <th scope="col" className="num">
                              EXPECTED
                            </th>
                            <th scope="col" className="num">
                              VARIANCE
                            </th>
                            <th scope="col" className="num">
                              VALUE
                            </th>
                          </>
                        ) : null}
                        <th scope="col">COUNTER</th>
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
                                {countedInGroup}/{group.lines.length} COUNTED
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
                          ? "[ LOADING LINES ... ]"
                          : "[ LOAD MORE LINES ]"}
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
                title="REVIEW"
                id="count-review-title"
                meta={`VARIANCE ${formatMoneyGBP(session.variance_value_at_submit)}`}
              />
              <PanelBody>
                <p className="cell-sub">
                  VARIANCE VALUE AT SUBMIT {formatMoneyGBP(session.variance_value_at_submit)}{" "}
                  · {session.counted_line_count} COUNTED ·{" "}
                  {session.blank_line_count} NOT COUNTED
                </p>
                <p className="mini-label">NOT COUNTED LINES (LOADED)</p>
                {blankLoadedLines.length === 0 ? (
                  <p className="cell-sub">NONE AMONG LOADED LINES.</p>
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
                <p className="mini-label">ALLOCATED WARNINGS</p>
                {allocatedWarningLines.length === 0 ? (
                  <p className="cell-sub">NONE.</p>
                ) : (
                  <div className="dimension-list">
                    {allocatedWarningLines.map((line) => (
                      <span key={line.id} className="cell-sub">
                        {line.product_sku ?? line.product_id.slice(0, 8)} ·{" "}
                        {line.location_code ?? line.location_id.slice(0, 8)} ·
                        ALLOCATED EXCEEDS COUNTED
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
                        [ APPROVE ]
                      </Button>
                      <Button
                        variant="danger"
                        onClick={() => {
                          setDecisionKind("REJECTED");
                          setDecisionReason("");
                          setDecisionError(null);
                        }}
                      >
                        [ REJECT ]
                      </Button>
                    </div>
                  ) : (
                    <p className="cell-sub" role="status">
                      READ ONLY · inventory:count:approve REQUIRED TO DECIDE
                    </p>
                  )
                ) : null}
              </PanelBody>
              <PanelFoot>
                <p className="cell-sub">
                  {countedLoaded} COUNTED OF {loadedLines.length} LOADED LINES
                </p>
              </PanelFoot>
            </Panel>
          ) : null}

          {showApprovals ? (
            <Panel aria-labelledby="count-approvals-title">
              <PanelHead
                title="APPROVALS"
                id="count-approvals-title"
                meta={
                  approvalsQuery.data
                    ? `${approvalsQuery.data.pagination.total} RECORDS`
                    : "LOADING"
                }
              />
              {approvalsQuery.isPending ? (
                <div className="empty-state">
                  <strong>LOADING APPROVALS</strong>
                  READING THE APPROVAL HISTORY.
                </div>
              ) : approvalsQuery.isError ? (
                <PanelBody>
                  <div className="error-state" role="alert">
                    [!]{" "}
                    {apiErrorMessage(
                      approvalsQuery.error,
                      "THE APPROVAL HISTORY COULD NOT BE LOADED.",
                    )}
                  </div>
                </PanelBody>
              ) : (
                <DataTable
                  columns={approvalColumns}
                  rows={approvalsQuery.data.data}
                  getRowKey={(row) => row.id}
                  caption="Approval history for this stock count with status, reason, decider and time."
                  emptyTitle="NO APPROVALS"
                  emptyMessage="NO APPROVAL HAS BEEN REQUESTED FOR THIS COUNT YET."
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
            <PanelHead title="ACTIONS" id="count-actions-title" meta={status} />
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
                    [ START COUNTING ]
                  </Button>
                ) : (
                  <p className="cell-sub" role="status">
                    READ ONLY · inventory:count:execute REQUIRED TO START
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
                    [ SUBMIT FOR APPROVAL ]
                  </Button>
                ) : (
                  <p className="cell-sub" role="status">
                    READ ONLY · inventory:count:execute REQUIRED TO SUBMIT
                  </p>
                )
              ) : null}
              {status === "SUBMITTED" ? (
                <p className="cell-sub" role="status">
                  AWAITING APPROVAL DECISION — SEE THE REVIEW PANEL.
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
                    [ POST VARIANCE ]
                  </Button>
                ) : (
                  <p className="cell-sub" role="status">
                    READ ONLY · inventory:count:execute REQUIRED TO POST
                  </p>
                )
              ) : null}
              {status === "POSTED" ? (
                <p className="cell-sub" role="status">
                  POSTED AND IMMUTABLE. CORRECTIONS USE A NEW COUNT OR A
                  REVERSAL.
                </p>
              ) : null}
              {status === "CANCELLED" ? (
                <p className="cell-sub" role="status">
                  CANCELLED{session.cancellation_reason ? ` — ${session.cancellation_reason}` : ""}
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
                    [ CANCEL COUNT ]
                  </Button>
                ) : (
                  <p className="cell-sub" role="status">
                    READ ONLY · inventory:count:cancel REQUIRED TO CANCEL
                  </p>
                )}
              </PanelFoot>
            ) : null}
          </Panel>

          <Panel aria-labelledby="count-status-title">
            <PanelHead title="STATUS" id="count-status-title" meta="SESSION" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>STATUS</dt>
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
                  <dt>SNAPSHOT</dt>
                  <dd>{formatTimestamp(session.snapshot_at)}</dd>
                </div>
                <div className="kv">
                  <dt>SUBMITTED</dt>
                  <dd>{formatTimestamp(session.submitted_at)}</dd>
                </div>
                <div className="kv">
                  <dt>WAREHOUSE</dt>
                  <dd>{warehouseLabel}</dd>
                </div>
                <div className="kv">
                  <dt>SCOPE</dt>
                  <dd>{scopeSummary(session)}</dd>
                </div>
                <div className="kv">
                  <dt>VARIANCE VALUE</dt>
                  <dd>{formatMoneyGBP(session.variance_value_at_submit)}</dd>
                </div>
                {session.stock_document_id ? (
                  <div className="kv">
                    <dt>ADJUSTMENT</dt>
                    <dd>
                      <Link
                        className="row-link"
                        to="/inventory/documents/$documentId"
                        params={{ documentId: session.stock_document_id }}
                      >
                        VIEW ADJUSTMENT DOCUMENT
                      </Link>
                    </dd>
                  </div>
                ) : status === "POSTED" ? (
                  <div className="kv">
                    <dt>ADJUSTMENT</dt>
                    <dd>NO VARIANCE — NO ADJUSTMENT DOCUMENT</dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={startOpen}
        title="START COUNTING"
        description={`${session.document_number}. STARTING TAKES AN IMMUTABLE SNAPSHOT OF SYSTEM QUANTITIES IN SCOPE. COUNTERS WITHOUT APPROVAL ACCESS COUNT BLIND.`}
        confirmLabel="[ START COUNTING ]"
        busy={start.isPending}
        busyLabel="[ STARTING ... ]"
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
        title="SUBMIT FOR APPROVAL"
        description={`${session.counted_line_count} COUNTED · ${session.blank_line_count} BLANK (NOT COUNTED — NEVER ZERO). SUBMITTING FREEZES THE VARIANCES FOR APPROVAL.`}
        confirmLabel="[ SUBMIT FOR APPROVAL ]"
        busy={submit.isPending}
        busyLabel="[ SUBMITTING ... ]"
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
            <span className="dialog-eyebrow">CANCEL</span>
            <h2 className="dialog-title" id="count-cancel-title">
              CANCEL STOCK COUNT
            </h2>
            <p className="dialog-sub">
              {session.document_number}. CANCELLING BEFORE POSTING RECORDS THE
              ACTOR, TIME AND REASON.
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {cancelError ? (
            <p className="auth-error" role="alert">
              [!] {cancelError}
            </p>
          ) : null}
          <Field label="REASON" htmlFor="count-cancel-reason" required>
            <Textarea
              id="count-cancel-reason"
              rows={3}
              value={cancelReason}
              onChange={(event) => setCancelReason(event.target.value)}
              placeholder="WHY IS THIS COUNT BEING CANCELLED?"
            />
          </Field>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setCancelOpen(false)}
            disabled={cancel.isPending}
          >
            [ BACK ]
          </Button>
          <Button
            variant="danger"
            disabled={cancel.isPending || cancelReason.trim() === ""}
            onClick={() => cancel.mutate()}
          >
            {cancel.isPending ? "[ CANCELLING ... ]" : "[ CANCEL COUNT ]"}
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
            <span className="dialog-eyebrow">APPROVAL</span>
            <h2 className="dialog-title" id="count-decision-title">
              {decisionKind === "APPROVED" ? "APPROVE COUNT" : "REJECT COUNT"}
            </h2>
            <p className="dialog-sub">
              {session.document_number} · VARIANCE{" "}
              {formatMoneyGBP(session.variance_value_at_submit)}
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {decisionError ? (
            <p className="auth-error" role="alert">
              [!] {decisionError}
            </p>
          ) : null}
          <Field label="REASON" htmlFor="count-decision-reason" required>
            <Textarea
              id="count-decision-reason"
              rows={3}
              value={decisionReason}
              onChange={(event) => setDecisionReason(event.target.value)}
              placeholder="AT LEAST 3 CHARACTERS"
            />
          </Field>
          <p className="auth-hint">
            {decisionKind === "APPROVED"
              ? "APPROVING UNLOCKS POSTING. THE COUNTER CANNOT APPROVE THEIR OWN COUNT."
              : "REJECTING RETURNS THIS COUNT TO COUNTING FOR A RECOUNT."}
          </p>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setDecisionKind(null)}
            disabled={decide.isPending}
          >
            [ BACK ]
          </Button>
          <Button
            variant={decisionKind === "APPROVED" ? "primary" : "danger"}
            disabled={decide.isPending || decisionReason.trim().length < 3}
            onClick={() => decide.mutate()}
          >
            {decide.isPending
              ? "[ RECORDING ... ]"
              : decisionKind === "APPROVED"
                ? "[ APPROVE ]"
                : "[ REJECT ]"}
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
            <span className="dialog-eyebrow">POSTING</span>
            <h2 className="dialog-title" id="count-post-title">
              POST VARIANCE
            </h2>
            <p className="dialog-sub">
              {session.document_number} · EXPECTED IS RECOMPUTED AT POSTING ·
              VARIANCE AT SUBMIT {formatMoneyGBP(session.variance_value_at_submit)}
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {postError ? (
            <p className="auth-error" role="alert">
              [!] {postError}
            </p>
          ) : null}
          <Field
            label="REASON"
            htmlFor="count-post-reason"
            hint="AT MOST 255 CHARACTERS · RECORDED ON THE ADJUSTMENT DOCUMENT"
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
            POSTING CREATES THE LINKED ADJUSTMENT DOCUMENT THROUGH THE STOCK
            ENGINE. BLANK LINES ARE SKIPPED, NEVER COUNTED AS ZERO.
          </p>
        </div>
        <div className="dialog-foot">
          <Button onClick={() => setPostOpen(false)} disabled={post.isPending}>
            [ BACK ]
          </Button>
          <Button
            variant="primary"
            disabled={post.isPending || postReason.trim().length > 255}
            onClick={() => post.mutate()}
          >
            {post.isPending ? "[ POSTING ... ]" : "[ POST VARIANCE ]"}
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
            <span className="dialog-eyebrow">COUNTING</span>
            <h2 className="dialog-title" id="count-add-line-title">
              ADD LINE
            </h2>
            <p className="dialog-sub">
              FOUND STOCK AT SNAPSHOT ZERO. A LOT OR SERIAL IS REQUIRED FOR
              TRACKED PRODUCTS.
            </p>
          </div>
        </div>
        <div className="dialog-body">
          {addError ? (
            <p className="auth-error" role="alert">
              [!] {addError}
            </p>
          ) : null}
          <LookupField
            id="count-add-product"
            label="PRODUCT"
            required
            value={
              addProduct ? `${addProduct.sku} · ${addProduct.description}` : ""
            }
            placeholder="SELECT PRODUCT"
            onBrowse={() => setAddProductPickerOpen(true)}
            onClear={() => {
              setAddProductId("");
              setAddLotId("");
            }}
          />
          <Field label="LOCATION" htmlFor="count-add-location" required>
            <Select
              id="count-add-location"
              aria-label="Location"
              value={addLocationId}
              onChange={(event) => setAddLocationId(event.target.value)}
            >
              <option value="">SELECT LOCATION IN SCOPE</option>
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
              label={addProduct?.serial_tracked ? "SERIAL" : "LOT"}
              htmlFor="count-add-lot"
              required
            >
              <Select
                id="count-add-lot"
                aria-label={addProduct?.serial_tracked ? "Serial" : "Lot"}
                value={addLotId}
                onChange={(event) => setAddLotId(event.target.value)}
              >
                <option value="">SELECT LOT</option>
                {(addLotsQuery.data?.data ?? []).map((lot) => (
                  <option key={lot.id} value={lot.id}>
                    {lot.serial_number ?? lot.lot_number ?? lot.id.slice(0, 8)}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field
            label="COUNTED QUANTITY"
            htmlFor="count-add-counted"
            hint="OPTIONAL · LEAVE BLANK TO COUNT IT ON THE SHEET"
          >
            <Input
              id="count-add-counted"
              inputMode="decimal"
              style={{ textAlign: "right" }}
              value={addCounted}
              autoComplete="off"
              placeholder="NOT COUNTED"
              aria-invalid={
                !isBlankCountedText(addCounted) &&
                !isSavableCountedQuantity(addCounted)
                  ? true
                  : undefined
              }
              onChange={(event) => setAddCounted(event.target.value)}
            />
          </Field>
          <Field label="NOTE" htmlFor="count-add-note">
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
            [ BACK ]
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
            {addLine.isPending ? "[ ADDING ... ]" : "[ ADD LINE ]"}
          </Button>
        </div>
      </Dialog>

      <EntityPicker
        open={addProductPickerOpen}
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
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
            header: "DESCRIPTION",
            render: (row: ProductRecord) => row.description,
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? "THE PRODUCT LIST COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={addProductId ? [addProductId] : []}
        emptyMessage="NO ACTIVE PRODUCTS"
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
          showToast("RE-AUTHENTICATED. RECORD THE DECISION AGAIN.")
        }
      />
    </>
  );
}
