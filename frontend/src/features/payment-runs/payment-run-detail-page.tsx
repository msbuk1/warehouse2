import { useId, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { bankAccountsQueryOptions } from "@/features/banking/queries";
import { ReauthDialog } from "@/features/identity/reauth-dialog";
import { formatTimestamp } from "@/features/inventory/format";
import {
  compareDecimalStrings,
  decimalEquals,
  formatMoneyGBP,
  normalizeDecimal,
} from "@/features/ledger/format";
import { suppliersQueryOptions } from "@/features/partners/queries";
import { isValidMoneyAmount } from "@/features/purchasing/payment-constants";
import {
  downloadPaymentRunFile,
  downloadPaymentRunRemittance,
  type PaymentRunExceptionOut,
  type PaymentRunLineAllocationOut,
  type PaymentRunLineOut,
  type PaymentRunOut,
  type PaymentRunSupplierOut,
} from "./api";
import {
  PAYMENT_RUN_REASON_MIN_LENGTH,
  allocationSourceLabel,
  exceptionTypeLabel,
  paymentRunStatusLabel,
  paymentRunStatusTone,
  staleReasonLabel,
} from "./constants";
import {
  apiErrorMessage,
  changedLinesFromError,
  isReauthenticationRequired,
  isUnauthenticated,
  type ChangedLine,
} from "./errors";
import {
  adjustPaymentRunLineAndInvalidate,
  adjustPaymentRunSupplierAndInvalidate,
  cancelPaymentRunAndInvalidate,
  confirmPaymentRunAndInvalidate,
  paymentRunQueryOptions,
  reverseStandaloneAllocationAndInvalidate,
} from "./queries";

export interface PaymentRunDetailPageProps {
  paymentRunId: string;
  canRun: boolean;
  canPay: boolean;
  canCancel: boolean;
  canReverse: boolean;
}

type ReasonAction =
  | {
      kind: "line";
      supplier: PaymentRunSupplierOut;
      line: PaymentRunLineOut;
      included?: boolean;
      adjustedAmount?: string;
    }
  | { kind: "supplier"; supplier: PaymentRunSupplierOut; included: boolean }
  | { kind: "cancel" }
  | {
      kind: "reverse-allocation";
      supplier: PaymentRunSupplierOut;
      line: PaymentRunLineOut;
      allocation: PaymentRunLineAllocationOut;
    };

async function saveBlob(blob: Blob, filename: string): Promise<void> {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Payment-run review workbench (feature 24): per-supplier netting
 * (invoices − debit notes − credits = cash), line adjustments with a
 * mandatory reason, the exceptions panel, and — once confirmed — the
 * BACS file, remittances, resulting payments and stand-alone DN/credit
 * allocation reversals for zero-net suppliers.
 */
export function PaymentRunDetailPage({
  paymentRunId,
  canRun,
  canPay,
  canCancel,
  canReverse,
}: PaymentRunDetailPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const titleId = useId();
  const reasonId = "payment-run-reason";
  const confirmTitleId = useId();

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [amountErrors, setAmountErrors] = useState<Record<string, string>>({});
  const [reasonAction, setReasonAction] = useState<ReasonAction | null>(null);
  const [reasonText, setReasonText] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [reasonBusy, setReasonBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [staleLines, setStaleLines] = useState<ChangedLine[]>([]);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const detailQuery = useQuery(paymentRunQueryOptions(paymentRunId));
  const run: PaymentRunOut | null = detailQuery.data?.data ?? null;

  const suppliersQuery = useQuery({
    ...suppliersQueryOptions({ pageSize: 100 }),
    retry: false,
  });
  const supplierById = useMemo(
    () => new Map((suppliersQuery.data?.data ?? []).map((row) => [row.id, row])),
    [suppliersQuery.data?.data],
  );
  const bankAccountsQuery = useQuery({
    ...bankAccountsQueryOptions({ pageSize: 100 }),
    retry: false,
  });
  const bankAccountById = useMemo(
    () => new Map((bankAccountsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [bankAccountsQuery.data?.data],
  );

  const supplierLabel = (supplierId: string): string => {
    const supplier = supplierById.get(supplierId);
    return supplier ? `${supplier.code} · ${supplier.name}` : "—";
  };

  const invoiceNumberById = useMemo(() => {
    const map = new Map<string, string>();
    for (const supplier of run?.suppliers ?? []) {
      for (const line of supplier.lines) {
        map.set(line.purchase_invoice_id, line.invoice_number);
      }
    }
    return map;
  }, [run]);

  const isProposed = run?.status === "PROPOSED";
  const editable = Boolean(isProposed && canRun);
  const isConfirmed = run?.status === "CONFIRMED";

  const openReason = (action: ReasonAction) => {
    setReasonText("");
    setReasonError(null);
    setReasonAction(action);
  };

  const closeReason = () => {
    if (reasonBusy) return;
    setReasonAction(null);
    setReasonError(null);
  };

  const handleAmountBlur = (line: PaymentRunLineOut) => {
    const draft = drafts[line.id];
    if (draft === undefined || !run) return;
    const trimmed = draft.trim();
    const target =
      trimmed === ""
        ? normalizeDecimal(line.open_balance_at_proposal, 2)
        : normalizeDecimal(trimmed, 2);
    if (
      trimmed !== "" &&
      (!isValidMoneyAmount(trimmed) ||
        compareDecimalStrings(trimmed, line.open_balance_at_proposal) > 0)
    ) {
      setAmountErrors((current) => ({
        ...current,
        [line.id]: `Above open balance ${formatMoneyGBP(line.open_balance_at_proposal)} or invalid`,
      }));
      return;
    }
    setAmountErrors((current) => {
      const next = { ...current };
      delete next[line.id];
      return next;
    });
    if (decimalEquals(target, line.adjusted_amount)) {
      setDrafts((current) => {
        const next = { ...current };
        delete next[line.id];
        return next;
      });
      return;
    }
    const supplier = run.suppliers.find((row) =>
      row.lines.some((candidate) => candidate.id === line.id),
    );
    if (!supplier) return;
    openReason({ kind: "line", supplier, line, adjustedAmount: target });
  };

  const submitReason = async () => {
    if (!reasonAction || !run) return;
    setReasonBusy(true);
    setReasonError(null);
    const reason = reasonText.trim();
    try {
      if (reasonAction.kind === "line") {
        const result = await adjustPaymentRunLineAndInvalidate(
          queryClient,
          run.id,
          reasonAction.line.id,
          {
            reason,
            ...(reasonAction.included !== undefined
              ? { included: reasonAction.included }
              : {}),
            ...(reasonAction.adjustedAmount !== undefined
              ? { adjusted_amount: reasonAction.adjustedAmount }
              : {}),
          },
        );
        const updatedSupplier = result.data.suppliers.find(
          (row) => row.supplier_id === reasonAction.supplier.supplier_id,
        );
        const updatedLine = updatedSupplier?.lines.find(
          (row) => row.id === reasonAction.line.id,
        );
        setDrafts((current) => {
          const next = { ...current };
          delete next[reasonAction.line.id];
          return next;
        });
        showToast(
          updatedLine
            ? `Line adjusted. Cash now ${formatMoneyGBP(updatedLine.cash_amount)}.`
            : "Line adjusted.",
        );
      } else if (reasonAction.kind === "supplier") {
        await adjustPaymentRunSupplierAndInvalidate(
          queryClient,
          run.id,
          reasonAction.supplier.supplier_id,
          { included: reasonAction.included, reason },
        );
        showToast(
          reasonAction.included ? "Supplier included." : "Supplier excluded.",
        );
      } else if (reasonAction.kind === "cancel") {
        await cancelPaymentRunAndInvalidate(queryClient, run.id, { reason });
        showToast("Payment run cancelled.");
      } else {
        await reverseStandaloneAllocationAndInvalidate(
          queryClient,
          run.id,
          reasonAction.line.id,
          reasonAction.allocation.allocation_id,
          { reason },
        );
        showToast("Stand-alone allocation reversed.");
      }
      setReasonAction(null);
      setReasonText("");
    } catch (error) {
      setReasonError(
        apiErrorMessage(error, "The change could not be saved."),
      );
    } finally {
      setReasonBusy(false);
    }
  };

  const submitConfirm = async () => {
    if (!run) return;
    setConfirmBusy(true);
    setConfirmError(null);
    setStaleLines([]);
    try {
      await confirmPaymentRunAndInvalidate(queryClient, run.id);
      setConfirmOpen(false);
      showToast("Payment run confirmed. BACS file ready.");
    } catch (error) {
      if (isReauthenticationRequired(error)) {
        setConfirmOpen(false);
        setReauthOpen(true);
        return;
      }
      const changed = changedLinesFromError(error);
      if (changed.length > 0) {
        setStaleLines(changed);
      }
      setConfirmError(
        apiErrorMessage(error, "The payment run could not be confirmed."),
      );
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleDownloadFile = async () => {
    if (!run) return;
    setDownloadBusy("file");
    setDownloadError(null);
    try {
      const { blob, filename } = await downloadPaymentRunFile(
        run.id,
        run.file_name ?? `${run.document_number}-bacs.txt`,
      );
      await saveBlob(blob, filename);
    } catch (error) {
      setDownloadError(apiErrorMessage(error, "The BACS file could not be downloaded."));
    } finally {
      setDownloadBusy(null);
    }
  };

  const handleDownloadRemittance = async (supplier: PaymentRunSupplierOut) => {
    if (!run) return;
    const key = `remittance-${supplier.supplier_id}`;
    setDownloadBusy(key);
    setDownloadError(null);
    try {
      const { blob, filename } = await downloadPaymentRunRemittance(
        run.id,
        supplier.supplier_id,
        supplier.remittance_file_name ?? `remittance-${supplier.supplier_id}.pdf`,
      );
      await saveBlob(blob, filename);
    } catch (error) {
      setDownloadError(
        apiErrorMessage(error, "The remittance could not be downloaded."),
      );
    } finally {
      setDownloadBusy(null);
    }
  };

  if (detailQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Payment run"
          subtitle="Loading payment run"
          breadcrumbs={[
            { label: "Banking" },
            { label: "Payment runs", to: "/purchasing/payment-runs" },
            { label: "Document" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading payment run</strong>
          Reading the proposal.
        </div>
      </>
    );
  }

  if (detailQuery.isError || !run) {
    return (
      <>
        <PageHeader
          title="Payment run"
          subtitle="The payment run could not be loaded"
          breadcrumbs={[
            { label: "Banking" },
            { label: "Payment runs", to: "/purchasing/payment-runs" },
            { label: "Document" },
          ]}
        />
        <Panel aria-labelledby="payment-run-load-error-title">
          <PanelHead title="Payment run" id="payment-run-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(detailQuery.error, "The payment run could not be loaded.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>Retry</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
              <Link className="btn" to="/purchasing/payment-runs">
                Back to payment runs
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const bankAccount = bankAccountById.get(run.bank_account_id);
  const includedSupplierCount = run.suppliers.filter((row) =>
    row.lines.some((line) => line.included),
  ).length;
  const missingBankSupplierIds = new Set(
    run.exceptions
      .filter((row) => row.exception_type === "MISSING_BANK_DETAILS" && row.supplier_id)
      .map((row) => row.supplier_id as string),
  );

  const exceptionColumns: DataTableColumn<PaymentRunExceptionOut>[] = [
    {
      key: "type",
      header: "Type",
      render: (row) => exceptionTypeLabel(row.exception_type),
    },
    {
      key: "supplier",
      header: "Supplier",
      render: (row) => (row.supplier_id ? supplierLabel(row.supplier_id) : "—"),
    },
    {
      key: "invoice",
      header: "Invoice #",
      render: (row) => {
        if (!row.purchase_invoice_id) return "—";
        const number = invoiceNumberById.get(row.purchase_invoice_id);
        return number ? (
          <Link
            className="row-link"
            to="/purchasing/purchase-invoices/$purchaseInvoiceId"
            params={{ purchaseInvoiceId: row.purchase_invoice_id }}
          >
            {number}
          </Link>
        ) : (
          "—"
        );
      },
    },
    {
      key: "amount",
      header: "Amount",
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "message",
      header: "Message",
      render: (row) => row.message,
    },
  ];

  const reasonIsShort = reasonText.trim().length < PAYMENT_RUN_REASON_MIN_LENGTH;

  const reasonTitle = (action: ReasonAction): string => {
    switch (action.kind) {
      case "line":
        if (action.adjustedAmount !== undefined) return "Adjust line amount";
        return action.included ? "Include line" : "Exclude line";
      case "supplier":
        return action.included ? "Include supplier" : "Exclude supplier";
      case "cancel":
        return "Cancel payment run";
      case "reverse-allocation":
        return "Reverse allocation";
    }
  };

  const reasonSubmitLabel = (action: ReasonAction): string => {
    switch (action.kind) {
      case "line":
        if (action.adjustedAmount !== undefined) return "Save adjustment";
        return action.included ? "Include line" : "Exclude line";
      case "supplier":
        return action.included ? "Include supplier" : "Exclude supplier";
      case "cancel":
        return "Cancel run";
      case "reverse-allocation":
        return "Reverse allocation";
    }
  };

  return (
    <>
      <PageHeader
        documentRail
        title={run.document_number}
        subtitle={[
          "Payment run",
          bankAccount ? bankAccount.name : "—",
          `Run date ${run.run_date}`,
          `${run.payment_count} payment(s)`,
        ].join(" · ")}
        breadcrumbs={[
          { label: "Banking" },
          { label: "Payment runs", to: "/purchasing/payment-runs" },
          { label: run.document_number },
        ]}
        actions={
          <>
            <span className="doc-status-line">
              <StatusPill tone={paymentRunStatusTone(run.status)}>
                {paymentRunStatusLabel(run.status, run.status_label)}
              </StatusPill>
            </span>
            <Link className="btn" to="/purchasing/payment-runs">
              Back
            </Link>
            {isProposed && canCancel ? (
              <Button
                type="button"
                variant="danger"
                onClick={() => openReason({ kind: "cancel" })}
              >
                Cancel run
              </Button>
            ) : null}
            {isProposed && canPay ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  setConfirmError(null);
                  setStaleLines([]);
                  setConfirmOpen(true);
                }}
              >
                Confirm run
              </Button>
            ) : null}
          </>
        }
      />

      {downloadError ? (
        <div className="error-state" role="alert" data-testid="payment-run-download-error">
          {downloadError}
        </div>
      ) : null}

      {isConfirmed ? (
        <Panel aria-labelledby="payment-run-confirmed-title">
          <PanelHead title="Confirmed" id="payment-run-confirmed-title" meta="BACS ready" />
          <PanelBody>
            <p className="doc-summary-note" data-testid="payment-run-confirmed-banner">
              Payment run confirmed
              {run.confirmed_at ? ` on ${formatTimestamp(run.confirmed_at)}` : ""}
              {run.confirmed_by ? ` by ${run.confirmed_by}` : ""}. One BACS
              payment per supplier has posted.
              {run.file_name
                ? ` File ${run.file_name}${run.file_byte_size !== null ? ` · ${run.file_byte_size} bytes` : ""}${run.file_sha256 ? ` · SHA ${run.file_sha256.slice(0, 12)}…` : ""}.`
                : ""}
            </p>
            {canPay ? (
              <div className="form-actions">
                <Button
                  variant="primary"
                  disabled={downloadBusy === "file"}
                  onClick={() => void handleDownloadFile()}
                  data-testid="payment-run-download-file"
                >
                  {downloadBusy === "file"
                    ? "Downloading…"
                    : "Download BACS file"}
                </Button>
              </div>
            ) : null}
          </PanelBody>
        </Panel>
      ) : null}

      {run.status === "CANCELLED" ? (
        <div className="error-state" role="alert" data-testid="payment-run-cancelled-notice">
          This payment run was cancelled
          {run.cancelled_by ? ` by ${run.cancelled_by}` : ""}
          {run.cancelled_at ? ` on ${formatTimestamp(run.cancelled_at)}.` : "."}
          {run.cancelled_reason ? ` Reason: ${run.cancelled_reason}` : ""}
        </div>
      ) : null}

      {staleLines.length > 0 ? (
        <div className="error-state" role="alert" data-testid="payment-run-stale">
          The proposal has changed since it was proposed. Review the
          changed lines before confirming.
          <ul>
            {staleLines.map((changed, index) => (
              <li key={`${changed.line_id ?? changed.purchase_invoice_id ?? "supplier"}-${index}`}>
                {changed.invoice_number ?? supplierLabel(changed.supplier_id)} —{" "}
                {staleReasonLabel(changed.reason)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {!isProposed ? (
        <p className="cell-sub" role="status" data-testid="payment-run-read-only">
          Read only · Run{" "}
          {paymentRunStatusLabel(run.status, run.status_label).toLowerCase()} —
          corrections use payment reversal
        </p>
      ) : !canRun ? (
        <p className="cell-sub" role="status" data-testid="payment-run-read-only">
          Read only · accounting:payment:run required to adjust this run
        </p>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="payment-run-meta-title">
            <PanelHead title="Run" id="payment-run-meta-title" meta="Proposal" />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Bank account</span>
                <span className="doc-meta-value" data-testid="payment-run-bank-account">
                  {bankAccount ? bankAccount.name : "—"}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Run date</span>
                <span className="doc-meta-value">{run.run_date}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Status</span>
                <span className="doc-meta-value">
                  {paymentRunStatusLabel(run.status, run.status_label)}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Supplier filter</span>
                <span className="doc-meta-value">
                  {run.supplier_filter_id
                    ? supplierLabel(run.supplier_filter_id)
                    : "All suppliers"}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">File</span>
                <span className="doc-meta-value">
                  {run.file_name ?? "—"}
                  {run.file_sha256 ? (
                    <span className="cell-sub"> SHA {run.file_sha256.slice(0, 12)}…</span>
                  ) : null}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Created</span>
                <span className="doc-meta-value">
                  {formatTimestamp(run.created_at)} · {run.created_by}
                </span>
              </div>
              {run.confirmed_at ? (
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">Confirmed</span>
                  <span className="doc-meta-value">
                    {formatTimestamp(run.confirmed_at)} · {run.confirmed_by ?? "—"}
                  </span>
                </div>
              ) : null}
            </div>
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  Per supplier: invoices − debit notes − credits = cash.
                  Adjustments need a reason; splits recompute on save.
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>Invoices</dt>
                    <dd data-testid="payment-run-total-invoices">
                      {formatMoneyGBP(run.total_invoice_amount)}
                    </dd>
                  </div>
                  <div className="totals-row">
                    <dt>Debit notes</dt>
                    <dd>{formatMoneyGBP(run.total_debit_note_amount)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>Credits</dt>
                    <dd>{formatMoneyGBP(run.total_credit_amount)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>Payments</dt>
                    <dd>{run.payment_count}</dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>Cash to pay</dt>
                    <dd data-testid="payment-run-total-cash">
                      {formatMoneyGBP(run.total_cash_amount)}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          </Panel>

          {run.suppliers.map((supplier, supplierIndex) => {
            const anyIncluded = supplier.lines.some((line) => line.included);
            return (
              <Panel
                key={supplier.id}
                aria-labelledby={`payment-run-supplier-${supplierIndex}-title`}
              >
                <PanelHead
                  title={supplierLabel(supplier.supplier_id)}
                  id={`payment-run-supplier-${supplierIndex}-title`}
                  meta={`${String(supplier.lines.length).padStart(2, "0")} lines`}
                  actions={
                    <>
                      {supplier.resulting_payment_id ? (
                        <Link
                          className="btn btn-sm"
                          to="/purchasing/supplier-payments/$paymentId"
                          params={{ paymentId: supplier.resulting_payment_id }}
                          aria-label={`View resulting payment for ${supplierLabel(supplier.supplier_id)}`}
                        >
                          View payment
                        </Link>
                      ) : null}
                      {isConfirmed && canPay && supplier.remittance_file_name ? (
                        <Button
                          size="sm"
                          disabled={downloadBusy === `remittance-${supplier.supplier_id}`}
                          onClick={() => void handleDownloadRemittance(supplier)}
                          data-testid={`payment-run-remittance-${supplier.supplier_id}`}
                        >
                          {downloadBusy === `remittance-${supplier.supplier_id}`
                            ? "Downloading…"
                            : "Remittance"}
                        </Button>
                      ) : null}
                      {editable ? (
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() =>
                            openReason({
                              kind: "supplier",
                              supplier,
                              included: !anyIncluded,
                            })
                          }
                          data-testid={`payment-run-supplier-toggle-${supplierIndex}`}
                        >
                          {anyIncluded ? "Exclude supplier" : "Include supplier"}
                        </Button>
                      ) : null}
                    </>
                  }
                />
                <PanelBody>
                  <p
                    className="doc-summary-note"
                    data-testid={`payment-run-supplier-totals-${supplierIndex}`}
                  >
                    Invoices {formatMoneyGBP(supplier.total_invoice_amount)} −
                    debit notes {formatMoneyGBP(supplier.total_debit_note_amount)} −
                    credits {formatMoneyGBP(supplier.total_credit_amount)} = cash{" "}
                    {formatMoneyGBP(supplier.total_cash_amount)}
                  </p>
                  {missingBankSupplierIds.has(supplier.supplier_id) ? (
                    <p className="doc-summary-note" role="alert">
                      Missing bank details — this supplier cannot be paid by BACS.
                    </p>
                  ) : null}
                  {isConfirmed && !supplier.resulting_payment_id ? (
                    <p className="doc-summary-note">
                      Zero-net supplier — debit notes and credit settled these
                      invoices; no payment posted. Stand-alone allocations can
                      be reversed below.
                    </p>
                  ) : null}
                </PanelBody>
                <div className="table-scroll">
                  <table className="data-table doc-table doc-edit-table payment-run-lines-table">
                    <caption className="sr-only">
                      {`Proposed invoice lines for ${supplierLabel(supplier.supplier_id)} with debit-note, credit and cash splits.`}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Included</th>
                        <th scope="col">Invoice #</th>
                        <th scope="col">Due date</th>
                        <th scope="col" className="num">Open balance</th>
                        <th scope="col" className="num">Debit note</th>
                        <th scope="col" className="num">Credit</th>
                        <th scope="col" className="num">Cash</th>
                        <th scope="col" className="num">Adjusted</th>
                        <th scope="col">Allocations</th>
                        {editable ? <th scope="col">Actions</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {supplier.lines.map((line, lineIndex) => {
                        const amountError = amountErrors[line.id];
                        const standaloneReverse = (allocation: PaymentRunLineAllocationOut) =>
                          isConfirmed &&
                          canReverse &&
                          !supplier.resulting_payment_id &&
                          (allocation.source_type === "DEBIT_NOTE" ||
                            allocation.source_type === "PARTY_CREDIT");
                        return (
                          <tr key={line.id}>
                            <td>
                              <input
                                id={`payment-run-line-${supplierIndex}-${lineIndex}-included`}
                                type="checkbox"
                                aria-label={`Included ${line.invoice_number}`}
                                checked={line.included}
                                disabled={!editable}
                                onChange={(event) =>
                                  openReason({
                                    kind: "line",
                                    supplier,
                                    line,
                                    included: event.target.checked,
                                  })
                                }
                              />
                            </td>
                            <td className="col-sku">
                              <Link
                                className="row-link"
                                to="/purchasing/purchase-invoices/$purchaseInvoiceId"
                                params={{ purchaseInvoiceId: line.purchase_invoice_id }}
                              >
                                {line.invoice_number}
                              </Link>
                              {!line.included && line.exclusion_reason ? (
                                <span className="cell-sub">
                                  Excluded: {line.exclusion_reason}
                                </span>
                              ) : null}
                            </td>
                            <td>{line.due_date ?? "—"}</td>
                            <td className="num">
                              {formatMoneyGBP(line.open_balance_at_proposal)}
                            </td>
                            <td className="num">{formatMoneyGBP(line.dn_amount)}</td>
                            <td className="num">{formatMoneyGBP(line.credit_amount)}</td>
                            <td className="num">{formatMoneyGBP(line.cash_amount)}</td>
                            <td className="num">
                              {editable ? (
                                <>
                                  <Input
                                    id={`payment-run-line-${supplierIndex}-${lineIndex}-adjusted`}
                                    aria-label={`Adjusted amount for ${line.invoice_number}`}
                                    inputMode="decimal"
                                    style={{ textAlign: "right" }}
                                    value={drafts[line.id] ?? ""}
                                    autoComplete="off"
                                    placeholder={normalizeDecimal(
                                      line.open_balance_at_proposal,
                                      2,
                                    )}
                                    aria-invalid={amountError ? true : undefined}
                                    onChange={(event) => {
                                      const nextDraft = event.target.value;
                                      setDrafts((current) => ({
                                        ...current,
                                        [line.id]: nextDraft,
                                      }));
                                      setAmountErrors((current) => {
                                        const next = { ...current };
                                        delete next[line.id];
                                        return next;
                                      });
                                    }}
                                    onBlur={() => handleAmountBlur(line)}
                                  />
                                  {amountError ? (
                                    <p className="field-error">{amountError}</p>
                                  ) : (
                                    <p className="field-hint">
                                      Blank = {formatMoneyGBP(line.open_balance_at_proposal)}
                                    </p>
                                  )}
                                </>
                              ) : (
                                formatMoneyGBP(line.adjusted_amount)
                              )}
                            </td>
                            <td>
                              {line.allocations.length === 0
                                ? "—"
                                : line.allocations.map((allocation) => (
                                    <span
                                      key={allocation.id}
                                      className="cell-sub"
                                      style={{ display: "block" }}
                                    >
                                      {allocationSourceLabel(allocation.source_type)}
                                      {standaloneReverse(allocation) ? (
                                        <>
                                          {" "}
                                          <Button
                                            size="sm"
                                            variant="danger"
                                            onClick={() =>
                                              openReason({
                                                kind: "reverse-allocation",
                                                supplier,
                                                line,
                                                allocation,
                                              })
                                            }
                                            data-testid={`payment-run-reverse-${allocation.id}`}
                                          >
                                            Reverse
                                          </Button>
                                        </>
                                      ) : null}
                                    </span>
                                  ))}
                            </td>
                            {editable ? (
                              <td>
                                <Button
                                  size="sm"
                                  variant="danger"
                                  onClick={() =>
                                    openReason({
                                      kind: "line",
                                      supplier,
                                      line,
                                      included: !line.included,
                                    })
                                  }
                                  data-testid={`payment-run-line-toggle-${supplierIndex}-${lineIndex}`}
                                >
                                  {line.included ? "Exclude" : "Include"}
                                </Button>
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Panel>
            );
          })}

          {run.suppliers.length === 0 ? (
            <div className="empty-state">
              <strong>No suppliers proposed</strong>
              No due invoices matched this run. See the exceptions panel for
              every exclusion.
            </div>
          ) : null}

          <Panel aria-labelledby="payment-run-exceptions-title">
            <PanelHead
              title="Exceptions"
              id="payment-run-exceptions-title"
              meta={`${String(run.exceptions.length).padStart(2, "0")} reported`}
            />
            <DataTable
              columns={exceptionColumns}
              rows={run.exceptions}
              getRowKey={(row) => row.id}
              caption="Proposal exceptions: inactive suppliers, missing bank details, unapplied debit notes and credits, user exclusions and zero-net suppliers."
              emptyTitle="No exceptions"
              emptyMessage="Every proposed invoice is included with complete details."
            />
          </Panel>
        </div>

        <aside className="rail" aria-label="Payment run audit rail">
          <Panel aria-labelledby="payment-run-audit-title">
            <PanelHead title="Audit trail" id="payment-run-audit-title" meta="Events" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>Created</dt>
                  <dd>
                    {formatTimestamp(run.created_at)} · {run.created_by}
                  </dd>
                </div>
                {run.confirmed_at ? (
                  <div className="kv">
                    <dt>Confirmed</dt>
                    <dd>
                      {formatTimestamp(run.confirmed_at)} · {run.confirmed_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                {run.cancelled_at ? (
                  <div className="kv">
                    <dt>Cancelled</dt>
                    <dd>
                      {formatTimestamp(run.cancelled_at)} · {run.cancelled_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>Updated</dt>
                  <dd>{formatTimestamp(run.updated_at)}</dd>
                </div>
                <div className="kv">
                  <dt>Currency</dt>
                  <dd>{run.currency_code}</dd>
                </div>
              </dl>
            </PanelBody>
            {isProposed && canPay ? (
              <PanelBody>
                <p className="checks-note">
                  Confirming posts one BACS payment per supplier, generates
                  the BACS file and remittances, and cannot be undone here —
                  corrections use payment reversal.
                </p>
              </PanelBody>
            ) : null}
          </Panel>
        </aside>
      </div>

      <Dialog
        open={reasonAction !== null}
        onClose={closeReason}
        aria-labelledby={titleId}
        className="confirm-dialog"
      >
        {reasonAction ? (
          <>
            <div className="dialog-head">
              <div className="dialog-head-main">
                <span className="dialog-eyebrow">Reason required</span>
                <h2 id={titleId} className="dialog-title">
                  {reasonTitle(reasonAction)}
                </h2>
                <p className="dialog-sub">
                  {reasonAction.kind === "line"
                    ? `${reasonAction.line.invoice_number} · ${supplierLabel(reasonAction.supplier.supplier_id)}`
                    : reasonAction.kind === "supplier"
                      ? supplierLabel(reasonAction.supplier.supplier_id)
                      : reasonAction.kind === "reverse-allocation"
                        ? `${reasonAction.line.invoice_number} · ${allocationSourceLabel(reasonAction.allocation.source_type)}`
                        : `${run.document_number} · Cash ${formatMoneyGBP(run.total_cash_amount)}`}
                </p>
              </div>
              <IconButton label="Close reason dialog" size="sm" onClick={closeReason}>
                <X aria-hidden="true" />
              </IconButton>
            </div>
            <div className="dialog-body">
              {reasonError ? (
                <div className="error-state" role="alert">
                  {reasonError}
                </div>
              ) : null}
              {reasonAction.kind === "line" ? (
                <p className="doc-summary-note">
                  Open balance {formatMoneyGBP(reasonAction.line.open_balance_at_proposal)}{" "}
                  · Current target {formatMoneyGBP(reasonAction.line.adjusted_amount)}{" "}
                  · Cash now {formatMoneyGBP(reasonAction.line.cash_amount)}
                  {reasonAction.adjustedAmount !== undefined
                    ? ` · New target ${formatMoneyGBP(reasonAction.adjustedAmount)}`
                    : ""}
                  {reasonAction.included !== undefined
                    ? ` · ${reasonAction.included ? "will be included" : "will be excluded"}`
                    : ""}
                  . Splits recompute on save.
                </p>
              ) : reasonAction.kind === "supplier" ? (
                <p className="doc-summary-note">
                  {reasonAction.supplier.lines.length} lines · Cash{" "}
                  {formatMoneyGBP(reasonAction.supplier.total_cash_amount)}. Every
                  line {reasonAction.included ? "will be included" : "will be excluded"}.
                </p>
              ) : reasonAction.kind === "cancel" ? (
                <p className="doc-summary-note">
                  {includedSupplierCount} suppliers · Cash{" "}
                  {formatMoneyGBP(run.total_cash_amount)}. No payment has posted;
                  cancelling closes this proposal.
                </p>
              ) : (
                <p className="doc-summary-note">
                  This stand-alone {allocationSourceLabel(
                    reasonAction.allocation.source_type,
                  ).toLowerCase()}{" "}
                  allocation settled the invoice without a payment. Reversing
                  reopens it.
                </p>
              )}
              <div className="field">
                <label htmlFor={reasonId}>Reason *</label>
                <Input
                  id={reasonId}
                  value={reasonText}
                  autoComplete="off"
                  maxLength={500}
                  disabled={reasonBusy}
                  placeholder="e.g. Pay next run"
                  onChange={(event) => setReasonText(event.target.value)}
                />
                <p className="field-hint">
                  Required · At least {PAYMENT_RUN_REASON_MIN_LENGTH} characters ·
                  audited
                </p>
                {reasonText.trim() !== "" && reasonIsShort ? (
                  <p className="field-error">
                    Reason must be at least {PAYMENT_RUN_REASON_MIN_LENGTH}{" "}
                    characters
                  </p>
                ) : null}
              </div>
            </div>
            <div className="dialog-foot">
              <Button onClick={closeReason} disabled={reasonBusy}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={reasonBusy || reasonIsShort}
                onClick={() => void submitReason()}
              >
                {reasonBusy ? "Saving…" : reasonSubmitLabel(reasonAction)}
              </Button>
            </div>
          </>
        ) : null}
      </Dialog>

      <Dialog
        open={confirmOpen}
        onClose={() => {
          if (!confirmBusy) setConfirmOpen(false);
        }}
        aria-labelledby={confirmTitleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">Confirm</span>
            <h2 id={confirmTitleId} className="dialog-title">
              Confirm payment run
            </h2>
            <p className="dialog-sub">
              {run.document_number} · {formatMoneyGBP(run.total_cash_amount)}
            </p>
          </div>
          <IconButton
            label="Close confirm dialog"
            size="sm"
            onClick={() => {
              if (!confirmBusy) setConfirmOpen(false);
            }}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {confirmError ? (
            <div className="error-state" role="alert">
              {confirmError}
              {staleLines.length > 0 ? (
                <ul>
                  {staleLines.map((changed, index) => (
                    <li
                      key={`${changed.line_id ?? changed.purchase_invoice_id ?? "supplier"}-${index}`}
                    >
                      {changed.invoice_number ?? supplierLabel(changed.supplier_id)} —{" "}
                      {staleReasonLabel(changed.reason)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          <dl className="totals-list">
            <div className="totals-row">
              <dt>Suppliers</dt>
              <dd>{includedSupplierCount}</dd>
            </div>
            <div className="totals-row">
              <dt>Invoices</dt>
              <dd>{formatMoneyGBP(run.total_invoice_amount)}</dd>
            </div>
            <div className="totals-row">
              <dt>Debit notes</dt>
              <dd>{formatMoneyGBP(run.total_debit_note_amount)}</dd>
            </div>
            <div className="totals-row">
              <dt>Credits</dt>
              <dd>{formatMoneyGBP(run.total_credit_amount)}</dd>
            </div>
            <div className="totals-row is-total">
              <dt>Cash to pay</dt>
              <dd>{formatMoneyGBP(run.total_cash_amount)}</dd>
            </div>
          </dl>
          <p className="doc-summary-note">
            One BACS payment per included supplier will post
            ({run.payment_count} payment(s)). The BACS file and one remittance
            per supplier will be generated. This cannot be undone here —
            corrections use payment reversal.
          </p>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setConfirmOpen(false)}
            disabled={confirmBusy}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={confirmBusy}
            onClick={() => void submitConfirm()}
          >
            {confirmBusy ? "Confirming…" : "Confirm run"}
          </Button>
        </div>
      </Dialog>

      <ReauthDialog
        open={reauthOpen}
        onClose={() => setReauthOpen(false)}
        onAuthenticated={() =>
          showToast("Re-authenticated. Confirm the run again.")
        }
      />
    </>
  );
}
