import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { todayISODate } from "@/features/ledger/format";
import {
  bulkAcknowledgeSalesOrders,
  bulkAllocateSalesOrders,
  bulkCreateShipmentsForSalesOrders,
  invalidateAfterSalesBulkAction,
  type BulkActionOut,
  type BulkActionOutcome,
  type BulkCreateInvoicesInput,
  type BulkDispatchInput,
} from "./bulk-api";
import { apiErrorMessage } from "./errors";

export interface BulkActionConfig {
  key: string;
  label: string;
  workingLabel: string;
  testId: string;
  onClick: () => void;
}

export interface BulkActionBarProps {
  selectedCount: number;
  actions: BulkActionConfig[];
  busyAction: string | null;
  onClear: () => void;
  testId?: string;
}

export function BulkActionBar({
  selectedCount,
  actions,
  busyAction,
  onClear,
  testId = "bulk-action-bar",
}: BulkActionBarProps) {
  return (
    <div className="bulk-bar" data-testid={testId}>
      <span className="bulk-count" aria-live="polite" aria-atomic="true">
        SELECTED [ {selectedCount} ]
      </span>
      <div className="bulk-actions" role="group" aria-label="Bulk actions">
        {actions.map((action) => (
          <Button
            key={action.key}
            size="sm"
            data-testid={action.testId}
            disabled={busyAction !== null}
            onClick={action.onClick}
          >
            {busyAction === action.key
              ? action.workingLabel
              : action.label}
          </Button>
        ))}
        <Button
          size="sm"
          data-testid="bulk-action-clear"
          disabled={busyAction !== null}
          onClick={onClear}
        >
          [ CLEAR ]
        </Button>
      </div>
    </div>
  );
}

function outcomeTone(outcome: BulkActionOutcome): StatusPillTone {
  if (outcome === "SUCCEEDED") {
    return "success";
  }
  if (outcome === "FAILED") {
    return "danger";
  }
  return "warning";
}

export interface BulkResultDialogProps {
  open: boolean;
  title: string;
  result: BulkActionOut | null;
  onClose: () => void;
}

export function BulkResultDialog({
  open,
  title,
  result,
  onClose,
}: BulkResultDialogProps) {
  const titleId = useId();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby={titleId}
      className="confirm-dialog"
      data-testid="bulk-result-dialog"
    >
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">BULK RESULT</span>
          <h2 id={titleId} className="dialog-title">
            {title}
          </h2>
          <p className="dialog-sub">
            EACH SELECTED DOCUMENT WAS PROCESSED INDIVIDUALLY · PARTIAL
            SUCCESS IS POSSIBLE.
          </p>
        </div>
      </div>
      {result ? (
        <div className="dialog-body">
          <p className="bulk-result-summary" data-testid="bulk-result-summary">
            SUCCEEDED {result.succeeded} · FAILED {result.failed} · SKIPPED{" "}
            {result.skipped}
          </p>
          {result.results.length > 0 ? (
            <ul className="bulk-result-list">
              {result.results.map((row, index) => {
                const created = row.created_document_numbers ?? [];
                return (
                  <li
                    key={`${row.id}-${index}`}
                    data-testid={`bulk-result-row-${index}`}
                  >
                    <div className="bulk-result-row-head">
                      <span className="bulk-result-document">
                        {row.document_number ?? row.id}
                      </span>
                      <StatusPill tone={outcomeTone(row.outcome)}>
                        {row.outcome}
                      </StatusPill>
                    </div>
                    <p className="bulk-result-message">{row.message ?? "—"}</p>
                    {created.length > 0 ? (
                      <p className="bulk-result-created">
                        CREATED {created.join(", ")}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="cell-sub">NO RESULT ROWS RETURNED.</p>
          )}
        </div>
      ) : null}
      <div className="dialog-foot">
        <Button onClick={onClose} data-testid="bulk-result-close">
          [ CLOSE ]
        </Button>
      </div>
    </Dialog>
  );
}

export interface DispatchBulkDialogProps {
  shipmentIds: string[];
  busy: boolean;
  error: string | null;
  onSubmit: (input: BulkDispatchInput) => void;
  onClose: () => void;
}

export function DispatchBulkDialog({
  shipmentIds,
  busy,
  error,
  onSubmit,
  onClose,
}: DispatchBulkDialogProps) {
  const titleId = useId();
  const [dispatchDate, setDispatchDate] = useState(() => todayISODate());
  const [carrier, setCarrier] = useState("");
  const [trackingNumber, setTrackingNumber] = useState("");

  const submit = () => {
    onSubmit({
      shipment_ids: shipmentIds,
      dispatch_date: dispatchDate || null,
      carrier: carrier.trim() ? carrier.trim() : null,
      tracking_number: trackingNumber.trim() ? trackingNumber.trim() : null,
    });
  };

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) {
          onClose();
        }
      }}
      aria-labelledby={titleId}
      className="confirm-dialog"
      data-testid="bulk-dispatch-dialog"
    >
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">BULK DISPATCH</span>
          <h2 id={titleId} className="dialog-title">
            DISPATCH SHIPMENTS
          </h2>
          <p className="dialog-sub">
            {shipmentIds.length} SELECTED SHIPMENT
            {shipmentIds.length === 1 ? "" : "S"} · VALUES APPLY TO ALL
            SELECTED SHIPMENTS.
          </p>
        </div>
      </div>
      <div className="dialog-body">
        {error ? (
          <div
            className="error-state"
            role="alert"
            data-testid="bulk-dispatch-error"
          >
            [!] {error}
          </div>
        ) : null}
        <p className="field-hint">
          SHARED VALUES APPLY TO ALL SELECTED SHIPMENTS · EMPTY OPTIONAL
          FIELDS ARE SENT AS NULL.
        </p>
        <div className="bulk-form-field">
          <label htmlFor="bulk-dispatch-date">DISPATCH DATE</label>
          <Input
            id="bulk-dispatch-date"
            data-testid="bulk-dispatch-date"
            type="date"
            value={dispatchDate}
            disabled={busy}
            onChange={(event) => setDispatchDate(event.target.value)}
          />
        </div>
        <div className="bulk-form-field">
          <label htmlFor="bulk-dispatch-carrier">CARRIER</label>
          <Input
            id="bulk-dispatch-carrier"
            data-testid="bulk-dispatch-carrier"
            type="text"
            maxLength={100}
            value={carrier}
            disabled={busy}
            onChange={(event) => setCarrier(event.target.value)}
          />
        </div>
        <div className="bulk-form-field">
          <label htmlFor="bulk-dispatch-tracking">TRACKING NUMBER</label>
          <Input
            id="bulk-dispatch-tracking"
            data-testid="bulk-dispatch-tracking"
            type="text"
            maxLength={100}
            value={trackingNumber}
            disabled={busy}
            onChange={(event) => setTrackingNumber(event.target.value)}
          />
        </div>
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          [ CANCEL ]
        </Button>
        <Button
          variant="primary"
          data-testid="bulk-dispatch-submit"
          disabled={busy}
          onClick={submit}
        >
          {busy ? "[ DISPATCHING ... ]" : "[ DISPATCH ]"}
        </Button>
      </div>
    </Dialog>
  );
}

export interface CreateInvoicesBulkDialogProps {
  shipmentIds: string[];
  busy: boolean;
  error: string | null;
  onSubmit: (input: BulkCreateInvoicesInput) => void;
  onClose: () => void;
}

export function CreateInvoicesBulkDialog({
  shipmentIds,
  busy,
  error,
  onSubmit,
  onClose,
}: CreateInvoicesBulkDialogProps) {
  const titleId = useId();
  const [documentDate, setDocumentDate] = useState(() => todayISODate());

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) {
          onClose();
        }
      }}
      aria-labelledby={titleId}
      className="confirm-dialog"
      data-testid="bulk-invoice-dialog"
    >
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">BULK INVOICE</span>
          <h2 id={titleId} className="dialog-title">
            CREATE INVOICES
          </h2>
          <p className="dialog-sub">
            {shipmentIds.length} SELECTED SHIPMENT
            {shipmentIds.length === 1 ? "" : "S"} · ONE INVOICE PER SELECTED
            DISPATCHED SHIPMENT.
          </p>
        </div>
      </div>
      <div className="dialog-body">
        {error ? (
          <div
            className="error-state"
            role="alert"
            data-testid="bulk-invoice-error"
          >
            [!] {error}
          </div>
        ) : null}
        <p className="field-hint">
          ONE INVOICE PER SELECTED DISPATCHED SHIPMENT FOR ALL REMAINING
          INVOICEABLE QUANTITIES. ROWS WITH NOTHING LEFT TO INVOICE ARE
          REPORTED AS SKIPPED.
        </p>
        <div className="bulk-form-field">
          <label htmlFor="bulk-invoice-date">DOCUMENT DATE</label>
          <Input
            id="bulk-invoice-date"
            data-testid="bulk-invoice-date"
            type="date"
            value={documentDate}
            disabled={busy}
            onChange={(event) => setDocumentDate(event.target.value)}
          />
        </div>
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          [ CANCEL ]
        </Button>
        <Button
          variant="primary"
          data-testid="bulk-invoice-submit"
          disabled={busy}
          onClick={() =>
            onSubmit({
              shipment_ids: shipmentIds,
              document_date: documentDate || null,
            })
          }
        >
          {busy ? "[ CREATING INVOICES ... ]" : "[ CREATE INVOICE ]"}
        </Button>
      </div>
    </Dialog>
  );
}

type SalesOrderBulkAction = "acknowledge" | "allocate" | "create-shipments";

interface SalesOrderBulkMeta {
  label: string;
  workingLabel: string;
  confirmTitle: string;
  confirmLabel: string;
  busyLabel: string;
  resultTitle: string;
  description: string;
  testId: string;
  request: (salesOrderIds: string[]) => Promise<BulkActionOut>;
}

const SALES_ORDER_BULK_ORDER: SalesOrderBulkAction[] = [
  "acknowledge",
  "allocate",
  "create-shipments",
];

const SALES_ORDER_BULK_META: Record<SalesOrderBulkAction, SalesOrderBulkMeta> =
  {
    acknowledge: {
      label: "[ ACKNOWLEDGE ]",
      workingLabel: "[ ACKNOWLEDGING ... ]",
      confirmTitle: "ACKNOWLEDGE SALES ORDERS",
      confirmLabel: "[ ACKNOWLEDGE ]",
      busyLabel: "[ ACKNOWLEDGING ... ]",
      resultTitle: "ACKNOWLEDGE RESULT",
      description:
        "EACH SELECTED DOCUMENT IS PROCESSED INDIVIDUALLY; BLOCKED ROWS ARE REPORTED IN THE RESULT.",
      testId: "bulk-action-acknowledge",
      request: bulkAcknowledgeSalesOrders,
    },
    allocate: {
      label: "[ ALLOCATE ]",
      workingLabel: "[ ALLOCATING ... ]",
      confirmTitle: "ALLOCATE SALES ORDERS",
      confirmLabel: "[ ALLOCATE ]",
      busyLabel: "[ ALLOCATING ... ]",
      resultTitle: "ALLOCATE RESULT",
      description:
        "ALLOCATION RESERVES STOCK ONLY. EACH SELECTED DOCUMENT IS PROCESSED INDIVIDUALLY; BLOCKED ROWS ARE REPORTED IN THE RESULT.",
      testId: "bulk-action-allocate",
      request: bulkAllocateSalesOrders,
    },
    "create-shipments": {
      label: "[ CREATE SHIPMENTS ]",
      workingLabel: "[ CREATING SHIPMENTS ... ]",
      confirmTitle: "CREATE SHIPMENTS",
      confirmLabel: "[ CREATE SHIPMENTS ]",
      busyLabel: "[ CREATING SHIPMENTS ... ]",
      resultTitle: "CREATE SHIPMENTS RESULT",
      description:
        "EACH SELECTED DOCUMENT IS PROCESSED INDIVIDUALLY; BLOCKED ROWS ARE REPORTED IN THE RESULT.",
      testId: "bulk-action-create-shipments",
      request: bulkCreateShipmentsForSalesOrders,
    },
  };

export interface SalesOrderBulkActionsProps {
  selectedIds: string[];
  onClearSelection: () => void;
  canAcknowledge: boolean;
  canAllocate: boolean;
  canCreateShipments: boolean;
}

export function SalesOrderBulkActions({
  selectedIds,
  onClearSelection,
  canAcknowledge,
  canAllocate,
  canCreateShipments,
}: SalesOrderBulkActionsProps) {
  const queryClient = useQueryClient();
  const [confirmAction, setConfirmAction] =
    useState<SalesOrderBulkAction | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    title: string;
    result: BulkActionOut;
  } | null>(null);

  const allowed = new Set<SalesOrderBulkAction>();
  if (canAcknowledge) allowed.add("acknowledge");
  if (canAllocate) allowed.add("allocate");
  if (canCreateShipments) allowed.add("create-shipments");

  const mutation = useMutation({
    mutationFn: (input: {
      action: SalesOrderBulkAction;
      salesOrderIds: string[];
    }) => SALES_ORDER_BULK_META[input.action].request(input.salesOrderIds),
    onSuccess: (data, variables) => {
      setConfirmAction(null);
      setConfirmError(null);
      onClearSelection();
      setResult({
        title: SALES_ORDER_BULK_META[variables.action].resultTitle,
        result: data,
      });
      invalidateAfterSalesBulkAction(queryClient);
    },
    onError: (error) => {
      setConfirmError(
        apiErrorMessage(error, "THE BULK ACTION COULD NOT BE COMPLETED."),
      );
    },
  });

  const activeAction = mutation.isPending
    ? (mutation.variables?.action ?? null)
    : null;
  const actions: BulkActionConfig[] = SALES_ORDER_BULK_ORDER.filter((action) =>
    allowed.has(action),
  ).map((action) => ({
    key: action,
    label: SALES_ORDER_BULK_META[action].label,
    workingLabel: SALES_ORDER_BULK_META[action].workingLabel,
    testId: SALES_ORDER_BULK_META[action].testId,
    onClick: () => {
      setConfirmError(null);
      setConfirmAction(action);
    },
  }));
  const meta = confirmAction ? SALES_ORDER_BULK_META[confirmAction] : null;

  return (
    <>
      {selectedIds.length > 0 && actions.length > 0 ? (
        <BulkActionBar
          selectedCount={selectedIds.length}
          actions={actions}
          busyAction={activeAction}
          onClear={onClearSelection}
        />
      ) : null}
      <ConfirmDialog
        open={confirmAction !== null}
        title={meta?.confirmTitle ?? ""}
        description={
          meta
            ? `${selectedIds.length} SELECTED ORDER${selectedIds.length === 1 ? "" : "S"}. ${meta.description}`
            : undefined
        }
        confirmLabel={meta?.confirmLabel ?? "[ CONFIRM ]"}
        busyLabel={meta?.busyLabel}
        busy={mutation.isPending}
        error={confirmError}
        onConfirm={() => {
          if (confirmAction) {
            mutation.mutate({ action: confirmAction, salesOrderIds: selectedIds });
          }
        }}
        onClose={() => {
          if (!mutation.isPending) {
            setConfirmAction(null);
            setConfirmError(null);
          }
        }}
      />
      <BulkResultDialog
        open={result !== null}
        title={result?.title ?? "BULK RESULT"}
        result={result?.result ?? null}
        onClose={() => setResult(null)}
      />
    </>
  );
}
