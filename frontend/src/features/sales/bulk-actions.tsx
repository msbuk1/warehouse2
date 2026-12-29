import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { todayISODate } from "@/features/ledger/format";
import { t, tn } from "@/lib/labels";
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
        {t("sales.selected-selected-count", "Selected {selectedCount}", { selectedCount })}
      </span>
      <div className="bulk-actions" role="group" aria-label={t("common.bulk-actions", "Bulk actions")}>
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
          {t("common.action-clear", "Clear")}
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
          <span className="dialog-eyebrow">{t("sales.bulk-result", "Bulk result")}</span>
          <h2 id={titleId} className="dialog-title">
            {title}
          </h2>
          <p className="dialog-sub">
            {t(
              "sales.each-selected-document-was-processed-individually-partial",
              "Each selected document was processed individually · Partial success is possible.",
            )}
          </p>
        </div>
      </div>
      {result ? (
        <div className="dialog-body">
          <p className="bulk-result-summary" data-testid="bulk-result-summary">
            {t(
              "sales.succeeded-succeeded-failed-failed-skipped-skipped",
              "Succeeded {succeeded} · Failed {failed} · Skipped {skipped}",
              { succeeded: result.succeeded, failed: result.failed, skipped: result.skipped },
            )}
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
                        {t("sales.created-created", "Created {created}", { created: created.join(", ") })}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="cell-sub">{t("sales.no-result-rows-returned", "No result rows returned.")}</p>
          )}
        </div>
      ) : null}
      <div className="dialog-foot">
        <Button onClick={onClose} data-testid="bulk-result-close">
          {t("common.action-close", "Close")}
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
          <span className="dialog-eyebrow">{t("sales.bulk-dispatch", "Bulk dispatch")}</span>
          <h2 id={titleId} className="dialog-title">
            {t("sales.dispatch-shipments", "Dispatch shipments")}
          </h2>
          <p className="dialog-sub">
            {tn("sales.count-selected-shipments-values-apply-to-all", shipmentIds.length, { one: "{count} selected shipment · Values apply to all selected shipments.", other: "{count} selected shipments · Values apply to all selected shipments." })}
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
            {error}
          </div>
        ) : null}
        <p className="field-hint">
          {t(
            "sales.shared-values-apply-to-all-selected-shipments",
            "Shared values apply to all selected shipments · Empty optional fields are sent as null.",
          )}
        </p>
        <div className="bulk-form-field">
          <label htmlFor="bulk-dispatch-date">{t("sales.dispatch-date", "Dispatch date")}</label>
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
          <label htmlFor="bulk-dispatch-carrier">{t("sales.carrier", "Carrier")}</label>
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
          <label htmlFor="bulk-dispatch-tracking">{t("sales.tracking-number", "Tracking number")}</label>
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
          {t("common.action-cancel", "Cancel")}
        </Button>
        <Button
          variant="primary"
          data-testid="bulk-dispatch-submit"
          disabled={busy}
          onClick={submit}
        >
          {busy ? t("sales.action-dispatching", "Dispatching…") : t("sales.action-dispatch", "Dispatch")}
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
          <span className="dialog-eyebrow">{t("sales.bulk-invoice", "Bulk invoice")}</span>
          <h2 id={titleId} className="dialog-title">
            {t("sales.create-invoices", "Create invoices")}
          </h2>
          <p className="dialog-sub">
            {tn("sales.count-selected-shipments-one-invoice-per-selected", shipmentIds.length, { one: "{count} selected shipment · One invoice per selected dispatched shipment.", other: "{count} selected shipments · One invoice per selected dispatched shipment." })}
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
            {error}
          </div>
        ) : null}
        <p className="field-hint">
          {t(
            "sales.one-invoice-per-selected-dispatched-shipment-for",
            "One invoice per selected dispatched shipment for all remaining invoiceable quantities. Rows with nothing left to invoice are reported as skipped.",
          )}
        </p>
        <div className="bulk-form-field">
          <label htmlFor="bulk-invoice-date">{t("common.document-date", "Document date")}</label>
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
          {t("common.action-cancel", "Cancel")}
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
          {busy ? t("sales.creating-invoices", "Creating invoices…") : t("sales.create-invoice", "Create invoice")}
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
      label: t("sales.acknowledge", "Acknowledge"),
      workingLabel: t("sales.acknowledging", "Acknowledging…"),
      confirmTitle: t("sales.acknowledge-sales-orders", "Acknowledge sales orders"),
      confirmLabel: t("sales.acknowledge", "Acknowledge"),
      busyLabel: t("sales.acknowledging", "Acknowledging…"),
      resultTitle: t("sales.acknowledge-result", "Acknowledge result"),
      description:
        t(
          "sales.each-selected-document-is-processed-individually-blocked",
          "Each selected document is processed individually; blocked rows are reported in the result.",
        ),
      testId: "bulk-action-acknowledge",
      request: bulkAcknowledgeSalesOrders,
    },
    allocate: {
      label: t("common.allocate", "Allocate"),
      workingLabel: t("sales.allocating", "Allocating…"),
      confirmTitle: t("sales.allocate-sales-orders", "Allocate sales orders"),
      confirmLabel: t("common.allocate", "Allocate"),
      busyLabel: t("sales.allocating", "Allocating…"),
      resultTitle: t("sales.allocate-result", "Allocate result"),
      description:
        t(
          "sales.allocation-reserves-stock-only-each-selected-document",
          "Allocation reserves stock only. Each selected document is processed individually; blocked rows are reported in the result.",
        ),
      testId: "bulk-action-allocate",
      request: bulkAllocateSalesOrders,
    },
    "create-shipments": {
      label: t("sales.create-shipments", "Create shipments"),
      workingLabel: t("sales.creating-shipments", "Creating shipments…"),
      confirmTitle: t("sales.create-shipments", "Create shipments"),
      confirmLabel: t("sales.create-shipments", "Create shipments"),
      busyLabel: t("sales.creating-shipments", "Creating shipments…"),
      resultTitle: t("sales.create-shipments-result", "Create shipments result"),
      description:
        t(
          "sales.each-selected-document-is-processed-individually-blocked",
          "Each selected document is processed individually; blocked rows are reported in the result.",
        ),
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
        apiErrorMessage(error, t("sales.the-bulk-action-could-not-be-completed", "The bulk action could not be completed.")),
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
            ? tn("sales.count-selected-orders-description", selectedIds.length, { one: "{count} selected order. {description}", other: "{count} selected orders. {description}" }, { description: meta.description })
            : undefined
        }
        confirmLabel={meta?.confirmLabel ?? t("common.action-confirm", "Confirm")}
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
        title={result?.title ?? t("sales.bulk-result", "Bulk result")}
        result={result?.result ?? null}
        onClose={() => setResult(null)}
      />
    </>
  );
}
