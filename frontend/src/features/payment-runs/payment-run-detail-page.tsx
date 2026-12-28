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
        [line.id]: `ABOVE OPEN BALANCE ${formatMoneyGBP(line.open_balance_at_proposal)} OR INVALID`,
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
            ? `LINE ADJUSTED. CASH NOW ${formatMoneyGBP(updatedLine.cash_amount)}.`
            : "LINE ADJUSTED.",
        );
      } else if (reasonAction.kind === "supplier") {
        await adjustPaymentRunSupplierAndInvalidate(
          queryClient,
          run.id,
          reasonAction.supplier.supplier_id,
          { included: reasonAction.included, reason },
        );
        showToast(
          reasonAction.included ? "SUPPLIER INCLUDED." : "SUPPLIER EXCLUDED.",
        );
      } else if (reasonAction.kind === "cancel") {
        await cancelPaymentRunAndInvalidate(queryClient, run.id, { reason });
        showToast("PAYMENT RUN CANCELLED.");
      } else {
        await reverseStandaloneAllocationAndInvalidate(
          queryClient,
          run.id,
          reasonAction.line.id,
          reasonAction.allocation.allocation_id,
          { reason },
        );
        showToast("STAND-ALONE ALLOCATION REVERSED.");
      }
      setReasonAction(null);
      setReasonText("");
    } catch (error) {
      setReasonError(
        apiErrorMessage(error, "THE CHANGE COULD NOT BE SAVED."),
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
      showToast("PAYMENT RUN CONFIRMED. BACS FILE READY.");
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
        apiErrorMessage(error, "THE PAYMENT RUN COULD NOT BE CONFIRMED."),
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
      setDownloadError(apiErrorMessage(error, "THE BACS FILE COULD NOT BE DOWNLOADED."));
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
        apiErrorMessage(error, "THE REMITTANCE COULD NOT BE DOWNLOADED."),
      );
    } finally {
      setDownloadBusy(null);
    }
  };

  if (detailQuery.isPending) {
    return (
      <>
        <PageHeader
          title="PAYMENT RUN"
          subtitle="LOADING PAYMENT RUN"
          breadcrumbs={[
            { label: "BANKING" },
            { label: "PAYMENT RUNS", to: "/purchasing/payment-runs" },
            { label: "DOCUMENT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING PAYMENT RUN</strong>
          READING THE PROPOSAL.
        </div>
      </>
    );
  }

  if (detailQuery.isError || !run) {
    return (
      <>
        <PageHeader
          title="PAYMENT RUN"
          subtitle="THE PAYMENT RUN COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "BANKING" },
            { label: "PAYMENT RUNS", to: "/purchasing/payment-runs" },
            { label: "DOCUMENT" },
          ]}
        />
        <Panel aria-labelledby="payment-run-load-error-title">
          <PanelHead title="PAYMENT RUN" id="payment-run-load-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(detailQuery.error, "THE PAYMENT RUN COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/purchasing/payment-runs">
                [ BACK TO PAYMENT RUNS ]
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
      header: "TYPE",
      render: (row) => exceptionTypeLabel(row.exception_type),
    },
    {
      key: "supplier",
      header: "SUPPLIER",
      render: (row) => (row.supplier_id ? supplierLabel(row.supplier_id) : "—"),
    },
    {
      key: "invoice",
      header: "INVOICE #",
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
      header: "AMOUNT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "message",
      header: "MESSAGE",
      render: (row) => row.message,
    },
  ];

  const reasonIsShort = reasonText.trim().length < PAYMENT_RUN_REASON_MIN_LENGTH;

  const reasonTitle = (action: ReasonAction): string => {
    switch (action.kind) {
      case "line":
        if (action.adjustedAmount !== undefined) return "ADJUST LINE AMOUNT";
        return action.included ? "INCLUDE LINE" : "EXCLUDE LINE";
      case "supplier":
        return action.included ? "INCLUDE SUPPLIER" : "EXCLUDE SUPPLIER";
      case "cancel":
        return "CANCEL PAYMENT RUN";
      case "reverse-allocation":
        return "REVERSE ALLOCATION";
    }
  };

  const reasonSubmitLabel = (action: ReasonAction): string => {
    switch (action.kind) {
      case "line":
        if (action.adjustedAmount !== undefined) return "[ SAVE ADJUSTMENT ]";
        return action.included ? "[ INCLUDE LINE ]" : "[ EXCLUDE LINE ]";
      case "supplier":
        return action.included ? "[ INCLUDE SUPPLIER ]" : "[ EXCLUDE SUPPLIER ]";
      case "cancel":
        return "[ CANCEL RUN ]";
      case "reverse-allocation":
        return "[ REVERSE ALLOCATION ]";
    }
  };

  return (
    <>
      <PageHeader
        documentRail
        title={run.document_number}
        subtitle={[
          "PAYMENT RUN",
          bankAccount ? bankAccount.name : "—",
          `RUN DATE ${run.run_date}`,
          `${run.payment_count} PAYMENTS`,
        ].join(" · ")}
        breadcrumbs={[
          { label: "BANKING" },
          { label: "PAYMENT RUNS", to: "/purchasing/payment-runs" },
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
              [ BACK ]
            </Link>
            {isProposed && canCancel ? (
              <Button
                type="button"
                variant="danger"
                onClick={() => openReason({ kind: "cancel" })}
              >
                [ CANCEL RUN ]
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
                [ CONFIRM RUN ]
              </Button>
            ) : null}
          </>
        }
      />

      {downloadError ? (
        <div className="error-state" role="alert" data-testid="payment-run-download-error">
          [!] {downloadError}
        </div>
      ) : null}

      {isConfirmed ? (
        <Panel aria-labelledby="payment-run-confirmed-title">
          <PanelHead title="CONFIRMED" id="payment-run-confirmed-title" meta="BACS READY" />
          <PanelBody>
            <p className="doc-summary-note" data-testid="payment-run-confirmed-banner">
              PAYMENT RUN CONFIRMED
              {run.confirmed_at ? ` ON ${formatTimestamp(run.confirmed_at)}` : ""}
              {run.confirmed_by ? ` BY ${run.confirmed_by}` : ""}. ONE BACS
              PAYMENT PER SUPPLIER HAS POSTED.
              {run.file_name
                ? ` FILE ${run.file_name}${run.file_byte_size !== null ? ` · ${run.file_byte_size} BYTES` : ""}${run.file_sha256 ? ` · SHA ${run.file_sha256.slice(0, 12)}…` : ""}.`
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
                    ? "[ DOWNLOADING ... ]"
                    : "[ DOWNLOAD BACS FILE ]"}
                </Button>
              </div>
            ) : null}
          </PanelBody>
        </Panel>
      ) : null}

      {run.status === "CANCELLED" ? (
        <div className="error-state" role="alert" data-testid="payment-run-cancelled-notice">
          [!] THIS PAYMENT RUN WAS CANCELLED
          {run.cancelled_by ? ` BY ${run.cancelled_by}` : ""}
          {run.cancelled_at ? ` ON ${formatTimestamp(run.cancelled_at)}` : "."}
          {run.cancelled_reason ? ` REASON: ${run.cancelled_reason}` : ""}
        </div>
      ) : null}

      {staleLines.length > 0 ? (
        <div className="error-state" role="alert" data-testid="payment-run-stale">
          [!] THE PROPOSAL HAS CHANGED SINCE IT WAS PROPOSED. REVIEW THE
          CHANGED LINES BEFORE CONFIRMING.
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
          READ ONLY · RUN {paymentRunStatusLabel(run.status, run.status_label)} —
          CORRECTIONS USE PAYMENT REVERSAL
        </p>
      ) : !canRun ? (
        <p className="cell-sub" role="status" data-testid="payment-run-read-only">
          READ ONLY · accounting:payment:run REQUIRED TO ADJUST THIS RUN
        </p>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="payment-run-meta-title">
            <PanelHead title="RUN" id="payment-run-meta-title" meta="PROPOSAL" />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">BANK ACCOUNT</span>
                <span className="doc-meta-value" data-testid="payment-run-bank-account">
                  {bankAccount ? bankAccount.name : "—"}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">RUN DATE</span>
                <span className="doc-meta-value">{run.run_date}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">STATUS</span>
                <span className="doc-meta-value">
                  {paymentRunStatusLabel(run.status, run.status_label)}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">SUPPLIER FILTER</span>
                <span className="doc-meta-value">
                  {run.supplier_filter_id
                    ? supplierLabel(run.supplier_filter_id)
                    : "ALL SUPPLIERS"}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">FILE</span>
                <span className="doc-meta-value">
                  {run.file_name ?? "—"}
                  {run.file_sha256 ? (
                    <span className="cell-sub"> SHA {run.file_sha256.slice(0, 12)}…</span>
                  ) : null}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">CREATED</span>
                <span className="doc-meta-value">
                  {formatTimestamp(run.created_at)} · {run.created_by}
                </span>
              </div>
              {run.confirmed_at ? (
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">CONFIRMED</span>
                  <span className="doc-meta-value">
                    {formatTimestamp(run.confirmed_at)} · {run.confirmed_by ?? "—"}
                  </span>
                </div>
              ) : null}
            </div>
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  PER SUPPLIER: INVOICES − DEBIT NOTES − CREDITS = CASH.
                  ADJUSTMENTS NEED A REASON; SPLITS RECOMPUTE ON SAVE.
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>INVOICES</dt>
                    <dd data-testid="payment-run-total-invoices">
                      {formatMoneyGBP(run.total_invoice_amount)}
                    </dd>
                  </div>
                  <div className="totals-row">
                    <dt>DEBIT NOTES</dt>
                    <dd>{formatMoneyGBP(run.total_debit_note_amount)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>CREDITS</dt>
                    <dd>{formatMoneyGBP(run.total_credit_amount)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>PAYMENTS</dt>
                    <dd>[ {run.payment_count} ]</dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>CASH TO PAY</dt>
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
                  meta={`${String(supplier.lines.length).padStart(2, "0")} LINES`}
                  actions={
                    <>
                      {supplier.resulting_payment_id ? (
                        <Link
                          className="btn btn-sm"
                          to="/purchasing/supplier-payments/$paymentId"
                          params={{ paymentId: supplier.resulting_payment_id }}
                          aria-label={`View resulting payment for ${supplierLabel(supplier.supplier_id)}`}
                        >
                          [ VIEW PAYMENT ]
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
                            ? "[ DOWNLOADING ... ]"
                            : "[ REMITTANCE ]"}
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
                          {anyIncluded ? "[ EXCLUDE SUPPLIER ]" : "[ INCLUDE SUPPLIER ]"}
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
                    INVOICES {formatMoneyGBP(supplier.total_invoice_amount)} −
                    DEBIT NOTES {formatMoneyGBP(supplier.total_debit_note_amount)} −
                    CREDITS {formatMoneyGBP(supplier.total_credit_amount)} = CASH{" "}
                    {formatMoneyGBP(supplier.total_cash_amount)}
                  </p>
                  {missingBankSupplierIds.has(supplier.supplier_id) ? (
                    <p className="doc-summary-note" role="alert">
                      [!] MISSING BANK DETAILS — THIS SUPPLIER CANNOT BE PAID BY BACS.
                    </p>
                  ) : null}
                  {isConfirmed && !supplier.resulting_payment_id ? (
                    <p className="doc-summary-note">
                      ZERO-NET SUPPLIER — DEBIT NOTES AND CREDIT SETTLED THESE
                      INVOICES; NO PAYMENT POSTED. STAND-ALONE ALLOCATIONS CAN
                      BE REVERSED BELOW.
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
                        <th scope="col">INCLUDED</th>
                        <th scope="col">INVOICE #</th>
                        <th scope="col">DUE DATE</th>
                        <th scope="col" className="num">OPEN BALANCE</th>
                        <th scope="col" className="num">DEBIT NOTE</th>
                        <th scope="col" className="num">CREDIT</th>
                        <th scope="col" className="num">CASH</th>
                        <th scope="col" className="num">ADJUSTED</th>
                        <th scope="col">ALLOCATIONS</th>
                        {editable ? <th scope="col">ACTIONS</th> : null}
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
                                  EXCLUDED: {line.exclusion_reason}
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
                                    <p className="field-error">[!] {amountError}</p>
                                  ) : (
                                    <p className="field-hint">
                                      BLANK = {formatMoneyGBP(line.open_balance_at_proposal)}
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
                                            [ REVERSE ]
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
                                  {line.included ? "[ EXCLUDE ]" : "[ INCLUDE ]"}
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
              <strong>NO SUPPLIERS PROPOSED</strong>
              NO DUE INVOICES MATCHED THIS RUN. SEE THE EXCEPTIONS PANEL FOR
              EVERY EXCLUSION.
            </div>
          ) : null}

          <Panel aria-labelledby="payment-run-exceptions-title">
            <PanelHead
              title="EXCEPTIONS"
              id="payment-run-exceptions-title"
              meta={`${String(run.exceptions.length).padStart(2, "0")} REPORTED`}
            />
            <DataTable
              columns={exceptionColumns}
              rows={run.exceptions}
              getRowKey={(row) => row.id}
              caption="Proposal exceptions: inactive suppliers, missing bank details, unapplied debit notes and credits, user exclusions and zero-net suppliers."
              emptyTitle="NO EXCEPTIONS"
              emptyMessage="EVERY PROPOSED INVOICE IS INCLUDED WITH COMPLETE DETAILS."
            />
          </Panel>
        </div>

        <aside className="rail" aria-label="Payment run audit rail">
          <Panel aria-labelledby="payment-run-audit-title">
            <PanelHead title="AUDIT TRAIL" id="payment-run-audit-title" meta="EVENTS" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>CREATED</dt>
                  <dd>
                    {formatTimestamp(run.created_at)} · {run.created_by}
                  </dd>
                </div>
                {run.confirmed_at ? (
                  <div className="kv">
                    <dt>CONFIRMED</dt>
                    <dd>
                      {formatTimestamp(run.confirmed_at)} · {run.confirmed_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                {run.cancelled_at ? (
                  <div className="kv">
                    <dt>CANCELLED</dt>
                    <dd>
                      {formatTimestamp(run.cancelled_at)} · {run.cancelled_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>UPDATED</dt>
                  <dd>{formatTimestamp(run.updated_at)}</dd>
                </div>
                <div className="kv">
                  <dt>CURRENCY</dt>
                  <dd>{run.currency_code}</dd>
                </div>
              </dl>
            </PanelBody>
            {isProposed && canPay ? (
              <PanelBody>
                <p className="checks-note">
                  CONFIRMING POSTS ONE BACS PAYMENT PER SUPPLIER, GENERATES
                  THE BACS FILE AND REMITTANCES, AND CANNOT BE UNDONE HERE —
                  CORRECTIONS USE PAYMENT REVERSAL.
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
                <span className="dialog-eyebrow">REASON REQUIRED</span>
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
                        : `${run.document_number} · CASH ${formatMoneyGBP(run.total_cash_amount)}`}
                </p>
              </div>
              <IconButton label="Close reason dialog" size="sm" onClick={closeReason}>
                <X aria-hidden="true" />
              </IconButton>
            </div>
            <div className="dialog-body">
              {reasonError ? (
                <div className="error-state" role="alert">
                  [!] {reasonError}
                </div>
              ) : null}
              {reasonAction.kind === "line" ? (
                <p className="doc-summary-note">
                  OPEN BALANCE {formatMoneyGBP(reasonAction.line.open_balance_at_proposal)}{" "}
                  · CURRENT TARGET {formatMoneyGBP(reasonAction.line.adjusted_amount)}{" "}
                  · CASH NOW {formatMoneyGBP(reasonAction.line.cash_amount)}
                  {reasonAction.adjustedAmount !== undefined
                    ? ` · NEW TARGET ${formatMoneyGBP(reasonAction.adjustedAmount)}`
                    : ""}
                  {reasonAction.included !== undefined
                    ? ` · ${reasonAction.included ? "WILL BE INCLUDED" : "WILL BE EXCLUDED"}`
                    : ""}
                  . SPLITS RECOMPUTE ON SAVE.
                </p>
              ) : reasonAction.kind === "supplier" ? (
                <p className="doc-summary-note">
                  {reasonAction.supplier.lines.length} LINES · CASH{" "}
                  {formatMoneyGBP(reasonAction.supplier.total_cash_amount)}. EVERY
                  LINE {reasonAction.included ? "WILL BE INCLUDED" : "WILL BE EXCLUDED"}.
                </p>
              ) : reasonAction.kind === "cancel" ? (
                <p className="doc-summary-note">
                  {includedSupplierCount} SUPPLIERS · CASH{" "}
                  {formatMoneyGBP(run.total_cash_amount)}. NO PAYMENT HAS POSTED;
                  CANCELLING CLOSES THIS PROPOSAL.
                </p>
              ) : (
                <p className="doc-summary-note">
                  THIS STAND-ALONE {allocationSourceLabel(
                    reasonAction.allocation.source_type,
                  )}{" "}
                  ALLOCATION SETTLED THE INVOICE WITHOUT A PAYMENT. REVERSING
                  REOPENS IT.
                </p>
              )}
              <div className="field">
                <label htmlFor={reasonId}>REASON *</label>
                <Input
                  id={reasonId}
                  value={reasonText}
                  autoComplete="off"
                  maxLength={500}
                  disabled={reasonBusy}
                  placeholder="E.G. PAY NEXT RUN"
                  onChange={(event) => setReasonText(event.target.value)}
                />
                <p className="field-hint">
                  REQUIRED · AT LEAST {PAYMENT_RUN_REASON_MIN_LENGTH} CHARACTERS ·
                  AUDITED
                </p>
                {reasonText.trim() !== "" && reasonIsShort ? (
                  <p className="field-error">
                    [!] REASON MUST BE AT LEAST {PAYMENT_RUN_REASON_MIN_LENGTH}{" "}
                    CHARACTERS
                  </p>
                ) : null}
              </div>
            </div>
            <div className="dialog-foot">
              <Button onClick={closeReason} disabled={reasonBusy}>
                [ CANCEL ]
              </Button>
              <Button
                variant="danger"
                disabled={reasonBusy || reasonIsShort}
                onClick={() => void submitReason()}
              >
                {reasonBusy ? "[ SAVING ... ]" : reasonSubmitLabel(reasonAction)}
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
            <span className="dialog-eyebrow">CONFIRM</span>
            <h2 id={confirmTitleId} className="dialog-title">
              CONFIRM PAYMENT RUN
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
              [!] {confirmError}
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
              <dt>SUPPLIERS</dt>
              <dd>[ {includedSupplierCount} ]</dd>
            </div>
            <div className="totals-row">
              <dt>INVOICES</dt>
              <dd>{formatMoneyGBP(run.total_invoice_amount)}</dd>
            </div>
            <div className="totals-row">
              <dt>DEBIT NOTES</dt>
              <dd>{formatMoneyGBP(run.total_debit_note_amount)}</dd>
            </div>
            <div className="totals-row">
              <dt>CREDITS</dt>
              <dd>{formatMoneyGBP(run.total_credit_amount)}</dd>
            </div>
            <div className="totals-row is-total">
              <dt>CASH TO PAY</dt>
              <dd>{formatMoneyGBP(run.total_cash_amount)}</dd>
            </div>
          </dl>
          <p className="doc-summary-note">
            ONE BACS PAYMENT PER INCLUDED SUPPLIER WILL POST ([{" "}
            {run.payment_count} ] PAYMENTS). THE BACS FILE AND ONE REMITTANCE
            PER SUPPLIER WILL BE GENERATED. THIS CANNOT BE UNDONE HERE —
            CORRECTIONS USE PAYMENT REVERSAL.
          </p>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setConfirmOpen(false)}
            disabled={confirmBusy}
          >
            [ CANCEL ]
          </Button>
          <Button
            variant="primary"
            disabled={confirmBusy}
            onClick={() => void submitConfirm()}
          >
            {confirmBusy ? "[ CONFIRMING ... ]" : "[ CONFIRM RUN ]"}
          </Button>
        </div>
      </Dialog>

      <ReauthDialog
        open={reauthOpen}
        onClose={() => setReauthOpen(false)}
        onAuthenticated={() =>
          showToast("RE-AUTHENTICATED. CONFIRM THE RUN AGAIN.")
        }
      />
    </>
  );
}
