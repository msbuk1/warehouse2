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
import { t } from "@/lib/labels";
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
        [line.id]: t(
          "payment-runs.above-open-balance-open-balance-at-proposal-or-invalid",
          "Above open balance {openBalanceAtProposal} or invalid",
          { openBalanceAtProposal: formatMoneyGBP(line.open_balance_at_proposal) },
        ),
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
            ? t(
              "payment-runs.line-adjusted-cash-now-cash-amount",
              "Line adjusted. Cash now {cashAmount}.",
              { cashAmount: formatMoneyGBP(updatedLine.cash_amount) },
            )
            : t("payment-runs.line-adjusted", "Line adjusted."),
        );
      } else if (reasonAction.kind === "supplier") {
        await adjustPaymentRunSupplierAndInvalidate(
          queryClient,
          run.id,
          reasonAction.supplier.supplier_id,
          { included: reasonAction.included, reason },
        );
        showToast(
          reasonAction.included ? t("payment-runs.supplier-included", "Supplier included.") : t("payment-runs.supplier-excluded", "Supplier excluded."),
        );
      } else if (reasonAction.kind === "cancel") {
        await cancelPaymentRunAndInvalidate(queryClient, run.id, { reason });
        showToast(t("payment-runs.payment-run-cancelled", "Payment run cancelled."));
      } else {
        await reverseStandaloneAllocationAndInvalidate(
          queryClient,
          run.id,
          reasonAction.line.id,
          reasonAction.allocation.allocation_id,
          { reason },
        );
        showToast(t("payment-runs.stand-alone-allocation-reversed", "Stand-alone allocation reversed."));
      }
      setReasonAction(null);
      setReasonText("");
    } catch (error) {
      setReasonError(
        apiErrorMessage(error, t("payment-runs.the-change-could-not-be-saved", "The change could not be saved.")),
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
      showToast(t(
        "payment-runs.payment-run-confirmed-bacs-file-ready",
        "Payment run confirmed. BACS file ready.",
      ));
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
        apiErrorMessage(error, t(
          "payment-runs.the-payment-run-could-not-be-confirmed",
          "The payment run could not be confirmed.",
        )),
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
      setDownloadError(apiErrorMessage(error, t(
        "payment-runs.the-bacs-file-could-not-be-downloaded",
        "The BACS file could not be downloaded.",
      )));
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
        apiErrorMessage(error, t(
          "payment-runs.the-remittance-could-not-be-downloaded",
          "The remittance could not be downloaded.",
        )),
      );
    } finally {
      setDownloadBusy(null);
    }
  };

  if (detailQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("payment-runs.payment-run", "Payment run")}
          subtitle={t("payment-runs.loading-payment-run", "Loading payment run")}
          breadcrumbs={[
            { label: t("common.banking", "Banking") },
            { label: t("payment-runs.payment-runs", "Payment runs"), to: "/purchasing/payment-runs" },
            { label: t("common.document", "Document") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("payment-runs.loading-payment-run", "Loading payment run")}</strong>
          {t("payment-runs.reading-the-proposal", "Reading the proposal.")}
        </div>
      </>
    );
  }

  if (detailQuery.isError || !run) {
    return (
      <>
        <PageHeader
          title={t("payment-runs.payment-run", "Payment run")}
          subtitle={t("payment-runs.the-payment-run-could-not-be-loaded", "The payment run could not be loaded")}
          breadcrumbs={[
            { label: t("common.banking", "Banking") },
            { label: t("payment-runs.payment-runs", "Payment runs"), to: "/purchasing/payment-runs" },
            { label: t("common.document", "Document") },
          ]}
        />
        <Panel aria-labelledby="payment-run-load-error-title">
          <PanelHead title={t("payment-runs.payment-run", "Payment run")} id="payment-run-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(detailQuery.error, t("payment-runs.the-payment-run-could-not-be-loaded-2", "The payment run could not be loaded."))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/purchasing/payment-runs">
                {t("payment-runs.back-to-payment-runs", "Back to payment runs")}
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
      header: t("common.type", "Type"),
      render: (row) => exceptionTypeLabel(row.exception_type),
    },
    {
      key: "supplier",
      header: t("common.supplier", "Supplier"),
      render: (row) => (row.supplier_id ? supplierLabel(row.supplier_id) : "—"),
    },
    {
      key: "invoice",
      header: t("common.invoice", "Invoice #"),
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
      header: t("common.amount", "Amount"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "message",
      header: t("payment-runs.message", "Message"),
      render: (row) => row.message,
    },
  ];

  const reasonIsShort = reasonText.trim().length < PAYMENT_RUN_REASON_MIN_LENGTH;

  const reasonTitle = (action: ReasonAction): string => {
    switch (action.kind) {
      case "line":
        if (action.adjustedAmount !== undefined) return t("payment-runs.adjust-line-amount", "Adjust line amount");
        return action.included ? t("payment-runs.include-line", "Include line") : t("payment-runs.exclude-line", "Exclude line");
      case "supplier":
        return action.included ? t("payment-runs.include-supplier", "Include supplier") : t("payment-runs.exclude-supplier", "Exclude supplier");
      case "cancel":
        return t("payment-runs.cancel-payment-run", "Cancel payment run");
      case "reverse-allocation":
        return t("payment-runs.reverse-allocation", "Reverse allocation");
    }
  };

  const reasonSubmitLabel = (action: ReasonAction): string => {
    switch (action.kind) {
      case "line":
        if (action.adjustedAmount !== undefined) return t("payment-runs.save-adjustment", "Save adjustment");
        return action.included ? t("payment-runs.include-line", "Include line") : t("payment-runs.exclude-line", "Exclude line");
      case "supplier":
        return action.included ? t("payment-runs.include-supplier", "Include supplier") : t("payment-runs.exclude-supplier", "Exclude supplier");
      case "cancel":
        return t("payment-runs.cancel-run", "Cancel run");
      case "reverse-allocation":
        return t("payment-runs.reverse-allocation", "Reverse allocation");
    }
  };

  return (
    <>
      <PageHeader
        documentRail
        title={run.document_number}
        subtitle={[
          t("payment-runs.payment-run", "Payment run"),
          bankAccount ? bankAccount.name : "—",
          t("payment-runs.run-date-run-date", "Run date {runDate}", { runDate: run.run_date }),
          `${run.payment_count} payment(s)`,
        ].join(" · ")}
        breadcrumbs={[
          { label: t("common.banking", "Banking") },
          { label: t("payment-runs.payment-runs", "Payment runs"), to: "/purchasing/payment-runs" },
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
              {t("common.back", "Back")}
            </Link>
            {isProposed && canCancel ? (
              <Button
                type="button"
                variant="danger"
                onClick={() => openReason({ kind: "cancel" })}
              >
                {t("payment-runs.cancel-run", "Cancel run")}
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
                {t("payment-runs.confirm-run", "Confirm run")}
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
          <PanelHead title={t("payment-runs.confirmed", "Confirmed")} id="payment-run-confirmed-title" meta={t("payment-runs.bacs-ready", "BACS ready")} />
          <PanelBody>
            <p className="doc-summary-note" data-testid="payment-run-confirmed-banner">
              {t("payment-runs.payment-run-confirmed-confirmed-at-confirmed-by-one-bacs", "Payment run confirmed{confirmedAt}{confirmedBy}. One BACS payment per supplier has posted.", { confirmedAt: run.confirmed_at ? ` ${t(
                "payment-runs.on-confirmed-at",
                "on {confirmedAt}",
                { confirmedAt: formatTimestamp(run.confirmed_at) },
              )}` : "", confirmedBy: run.confirmed_by ? ` ${t("payment-runs.by-confirmed-by", "by {confirmedBy}", { confirmedBy: run.confirmed_by })}` : "" })}
              {run.file_name
                ? ` ${t("payment-runs.file-file-name-file-byte-size-file-sha256", "File {fileName}{fileByteSize}{fileSha256}.", { fileName: run.file_name, fileByteSize: run.file_byte_size !== null ? ` · ${t(
                  "payment-runs.file-byte-size-bytes",
                  "{fileByteSize} bytes",
                  { fileByteSize: run.file_byte_size },
                )}` : "", fileSha256: run.file_sha256 ? ` · ${t(
                  "payment-runs.sha-file-sha256",
                  "SHA {fileSha256}…",
                  { fileSha256: run.file_sha256.slice(0, 12) },
                )}` : "" })}`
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
                    ? t("common.action-downloading", "Downloading…")
                    : t("payment-runs.download-bacs-file", "Download BACS file")}
                </Button>
              </div>
            ) : null}
          </PanelBody>
        </Panel>
      ) : null}

      {run.status === "CANCELLED" ? (
        <div className="error-state" role="alert" data-testid="payment-run-cancelled-notice">
          {t("payment-runs.this-payment-run-was-cancelled-cancelled-by-cancelled-at", "This payment run was cancelled{cancelledBy}{cancelledAt}{cancelledReason}", { cancelledBy: run.cancelled_by ? ` ${t("payment-runs.by-cancelled-by", "by {cancelledBy}", { cancelledBy: run.cancelled_by })}` : "", cancelledAt: run.cancelled_at ? ` ${t(
            "payment-runs.on-cancelled-at",
            "on {cancelledAt}.",
            { cancelledAt: formatTimestamp(run.cancelled_at) },
          )}` : ".", cancelledReason: run.cancelled_reason ? ` ${t(
            "payment-runs.reason-cancelled-reason",
            "Reason: {cancelledReason}",
            { cancelledReason: run.cancelled_reason },
          )}` : "" })}
        </div>
      ) : null}

      {staleLines.length > 0 ? (
        <div className="error-state" role="alert" data-testid="payment-run-stale">
          {t(
            "payment-runs.the-proposal-has-changed-since-it-was",
            "The proposal has changed since it was proposed. Review the changed lines before confirming.",
          )}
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
          {t(
            "payment-runs.read-only-run-status-corrections-use-payment",
            "Read only · Run {status} — corrections use payment reversal",
            { status: paymentRunStatusLabel(run.status, run.status_label).toLowerCase() },
          )}
        </p>
      ) : !canRun ? (
        <p className="cell-sub" role="status" data-testid="payment-run-read-only">
          {t(
            "payment-runs.read-only-accounting-payment-run-required-to",
            "Read only · accounting:payment:run required to adjust this run",
          )}
        </p>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="payment-run-meta-title">
            <PanelHead title={t("common.run", "Run")} id="payment-run-meta-title" meta={t("payment-runs.proposal", "Proposal")} />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("common.bank-account", "Bank account")}</span>
                <span className="doc-meta-value" data-testid="payment-run-bank-account">
                  {bankAccount ? bankAccount.name : "—"}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("payment-runs.run-date", "Run date")}</span>
                <span className="doc-meta-value">{run.run_date}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("common.status", "Status")}</span>
                <span className="doc-meta-value">
                  {paymentRunStatusLabel(run.status, run.status_label)}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("payment-runs.supplier-filter", "Supplier filter")}</span>
                <span className="doc-meta-value">
                  {run.supplier_filter_id
                    ? supplierLabel(run.supplier_filter_id)
                    : t("common.all-suppliers", "All suppliers")}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("payment-runs.file", "File")}</span>
                <span className="doc-meta-value">
                  {run.file_name ?? "—"}
                  {run.file_sha256 ? (
                    <span className="cell-sub"> {t(
                      "payment-runs.sha-file-sha256-2",
                      "SHA {fileSha256}",
                      { fileSha256: run.file_sha256.slice(0, 12) },
                    )}…</span>
                  ) : null}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("common.created", "Created")}</span>
                <span className="doc-meta-value">
                  {formatTimestamp(run.created_at)} · {run.created_by}
                </span>
              </div>
              {run.confirmed_at ? (
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">{t("payment-runs.confirmed", "Confirmed")}</span>
                  <span className="doc-meta-value">
                    {formatTimestamp(run.confirmed_at)} · {run.confirmed_by ?? "—"}
                  </span>
                </div>
              ) : null}
            </div>
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  {t(
                    "payment-runs.per-supplier-invoices-debit-notes-credits-cash",
                    "Per supplier: invoices − debit notes − credits = cash. Adjustments need a reason; splits recompute on save.",
                  )}
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>{t("common.invoices", "Invoices")}</dt>
                    <dd data-testid="payment-run-total-invoices">
                      {formatMoneyGBP(run.total_invoice_amount)}
                    </dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("payment-runs.debit-notes", "Debit notes")}</dt>
                    <dd>{formatMoneyGBP(run.total_debit_note_amount)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("payment-runs.credits", "Credits")}</dt>
                    <dd>{formatMoneyGBP(run.total_credit_amount)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>{t("payment-runs.payments", "Payments")}</dt>
                    <dd>{run.payment_count}</dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>{t("payment-runs.cash-to-pay", "Cash to pay")}</dt>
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
                  meta={t(
                    "common.count-lines",
                    "{count} lines",
                    { count: String(supplier.lines.length).padStart(2, "0") },
                  )}
                  actions={
                    <>
                      {supplier.resulting_payment_id ? (
                        <Link
                          className="btn btn-sm"
                          to="/purchasing/supplier-payments/$paymentId"
                          params={{ paymentId: supplier.resulting_payment_id }}
                          aria-label={t(
                            "payment-runs.view-resulting-payment-for-value",
                            "View resulting payment for {value}",
                            { value: supplierLabel(supplier.supplier_id) },
                          )}
                        >
                          {t("payment-runs.view-payment", "View payment")}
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
                            ? t("common.action-downloading", "Downloading…")
                            : t("payment-runs.action-remittance", "Remittance")}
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
                          {anyIncluded ? t("payment-runs.exclude-supplier", "Exclude supplier") : t("payment-runs.include-supplier", "Include supplier")}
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
                    {t(
                      "payment-runs.invoices-total-invoice-amount-debit-notes-total-debit-note-a",
                      "Invoices {totalInvoiceAmount} − debit notes {totalDebitNoteAmount} − credits {totalCreditAmount} = cash {totalCashAmount}",
                      { totalInvoiceAmount: formatMoneyGBP(supplier.total_invoice_amount), totalDebitNoteAmount: formatMoneyGBP(supplier.total_debit_note_amount), totalCreditAmount: formatMoneyGBP(supplier.total_credit_amount), totalCashAmount: formatMoneyGBP(supplier.total_cash_amount) },
                    )}
                  </p>
                  {missingBankSupplierIds.has(supplier.supplier_id) ? (
                    <p className="doc-summary-note" role="alert">
                      {t(
                        "payment-runs.missing-bank-details-this-supplier-cannot-be",
                        "Missing bank details — this supplier cannot be paid by BACS.",
                      )}
                    </p>
                  ) : null}
                  {isConfirmed && !supplier.resulting_payment_id ? (
                    <p className="doc-summary-note">
                      {t(
                        "payment-runs.zero-net-supplier-debit-notes-and-credit",
                        "Zero-net supplier — debit notes and credit settled these invoices; no payment posted. Stand-alone allocations can be reversed below.",
                      )}
                    </p>
                  ) : null}
                </PanelBody>
                <div className="table-scroll">
                  <table className="data-table doc-table doc-edit-table payment-run-lines-table">
                    <caption className="sr-only">
                      {t(
                        "payment-runs.proposed-invoice-lines-for-value-with-debit",
                        "Proposed invoice lines for {value} with debit-note, credit and cash splits.",
                        { value: supplierLabel(supplier.supplier_id) },
                      )}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">{t("payment-runs.included", "Included")}</th>
                        <th scope="col">{t("common.invoice", "Invoice #")}</th>
                        <th scope="col">{t("common.due-date", "Due date")}</th>
                        <th scope="col" className="num">{t("common.open-balance", "Open balance")}</th>
                        <th scope="col" className="num">{t("payment-runs.debit-note", "Debit note")}</th>
                        <th scope="col" className="num">{t("common.credit", "Credit")}</th>
                        <th scope="col" className="num">{t("common.cash", "Cash")}</th>
                        <th scope="col" className="num">{t("payment-runs.adjusted", "Adjusted")}</th>
                        <th scope="col">{t("common.allocations", "Allocations")}</th>
                        {editable ? <th scope="col">{t("common.actions", "Actions")}</th> : null}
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
                                aria-label={t(
                                  "payment-runs.included-invoice-number",
                                  "Included {invoiceNumber}",
                                  { invoiceNumber: line.invoice_number },
                                )}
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
                                  {t(
                                    "payment-runs.excluded-exclusion-reason",
                                    "Excluded: {exclusionReason}",
                                    { exclusionReason: line.exclusion_reason },
                                  )}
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
                                    aria-label={t(
                                      "payment-runs.adjusted-amount-for-invoice-number",
                                      "Adjusted amount for {invoiceNumber}",
                                      { invoiceNumber: line.invoice_number },
                                    )}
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
                                      {t(
                                        "payment-runs.blank-open-balance-at-proposal",
                                        "Blank = {openBalanceAtProposal}",
                                        { openBalanceAtProposal: formatMoneyGBP(line.open_balance_at_proposal) },
                                      )}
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
                                            {t("common.action-reverse", "Reverse")}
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
                                  {line.included ? t("payment-runs.action-exclude", "Exclude") : t("payment-runs.action-include", "Include")}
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
              <strong>{t("payment-runs.no-suppliers-proposed", "No suppliers proposed")}</strong>
              {t(
                "payment-runs.no-due-invoices-matched-this-run-see",
                "No due invoices matched this run. See the exceptions panel for every exclusion.",
              )}
            </div>
          ) : null}

          <Panel aria-labelledby="payment-run-exceptions-title">
            <PanelHead
              title={t("payment-runs.exceptions", "Exceptions")}
              id="payment-run-exceptions-title"
              meta={t(
                "payment-runs.count-reported",
                "{count} reported",
                { count: String(run.exceptions.length).padStart(2, "0") },
              )}
            />
            <DataTable
              columns={exceptionColumns}
              rows={run.exceptions}
              getRowKey={(row) => row.id}
              caption={t(
                "payment-runs.proposal-exceptions-inactive-suppliers-missing-bank-details",
                "Proposal exceptions: inactive suppliers, missing bank details, unapplied debit notes and credits, user exclusions and zero-net suppliers.",
              )}
              emptyTitle={t("payment-runs.no-exceptions", "No exceptions")}
              emptyMessage={t(
                "payment-runs.every-proposed-invoice-is-included-with-complete",
                "Every proposed invoice is included with complete details.",
              )}
            />
          </Panel>
        </div>

        <aside className="rail" aria-label={t("payment-runs.payment-run-audit-rail", "Payment run audit rail")}>
          <Panel aria-labelledby="payment-run-audit-title">
            <PanelHead title={t("common.audit-trail", "Audit trail")} id="payment-run-audit-title" meta={t("common.events", "Events")} />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>{t("common.created", "Created")}</dt>
                  <dd>
                    {formatTimestamp(run.created_at)} · {run.created_by}
                  </dd>
                </div>
                {run.confirmed_at ? (
                  <div className="kv">
                    <dt>{t("payment-runs.confirmed", "Confirmed")}</dt>
                    <dd>
                      {formatTimestamp(run.confirmed_at)} · {run.confirmed_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                {run.cancelled_at ? (
                  <div className="kv">
                    <dt>{t("common.cancelled", "Cancelled")}</dt>
                    <dd>
                      {formatTimestamp(run.cancelled_at)} · {run.cancelled_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>{t("common.updated", "Updated")}</dt>
                  <dd>{formatTimestamp(run.updated_at)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.currency", "Currency")}</dt>
                  <dd>{run.currency_code}</dd>
                </div>
              </dl>
            </PanelBody>
            {isProposed && canPay ? (
              <PanelBody>
                <p className="checks-note">
                  {t(
                    "payment-runs.confirming-posts-one-bacs-payment-per-supplier",
                    "Confirming posts one BACS payment per supplier, generates the BACS file and remittances, and cannot be undone here — corrections use payment reversal.",
                  )}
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
                <span className="dialog-eyebrow">{t("common.reason-required", "Reason required")}</span>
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
                        : t(
                          "payment-runs.document-number-cash-total-cash-amount",
                          "{documentNumber} · Cash {totalCashAmount}",
                          { documentNumber: run.document_number, totalCashAmount: formatMoneyGBP(run.total_cash_amount) },
                        )}
                </p>
              </div>
              <IconButton label={t("payment-runs.close-reason-dialog", "Close reason dialog")} size="sm" onClick={closeReason}>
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
                  {t("payment-runs.open-balance-open-balance-at-proposal-current-target-adjuste", "Open balance {openBalanceAtProposal} · Current target {adjustedAmount} · Cash now {cashAmount}{adjustedAmount2}{value}. Splits recompute on save.", { openBalanceAtProposal: formatMoneyGBP(reasonAction.line.open_balance_at_proposal), adjustedAmount: formatMoneyGBP(reasonAction.line.adjusted_amount), cashAmount: formatMoneyGBP(reasonAction.line.cash_amount), adjustedAmount2: reasonAction.adjustedAmount !== undefined
                    ? ` · ${t(
                      "payment-runs.new-target-adjusted-amount",
                      "New target {adjustedAmount}",
                      { adjustedAmount: formatMoneyGBP(reasonAction.adjustedAmount) },
                    )}`
                    : "", value: reasonAction.included !== undefined
                    ? ` · ${reasonAction.included ? t("payment-runs.will-be-included", "will be included") : t("payment-runs.will-be-excluded", "will be excluded")}`
                    : "" })}
                </p>
              ) : reasonAction.kind === "supplier" ? (
                <p className="doc-summary-note">
                  {reasonAction.included ? t(
                    "payment-runs.lines-lines-cash-total-cash-amount-every-line-will",
                    "{lines} lines · Cash {totalCashAmount}. Every line will be included.",
                    { lines: reasonAction.supplier.lines.length, totalCashAmount: formatMoneyGBP(reasonAction.supplier.total_cash_amount) },
                  ) : t(
                    "payment-runs.lines-lines-cash-total-cash-amount-every-line-will-2",
                    "{lines} lines · Cash {totalCashAmount}. Every line will be excluded.",
                    { lines: reasonAction.supplier.lines.length, totalCashAmount: formatMoneyGBP(reasonAction.supplier.total_cash_amount) },
                  )}
                </p>
              ) : reasonAction.kind === "cancel" ? (
                <p className="doc-summary-note">
                  {t(
                    "payment-runs.included-supplier-count-suppliers-cash-total-cash-amount-no",
                    "{includedSupplierCount} suppliers · Cash {totalCashAmount}. No payment has posted; cancelling closes this proposal.",
                    { includedSupplierCount, totalCashAmount: formatMoneyGBP(run.total_cash_amount) },
                  )}
                </p>
              ) : (
                <p className="doc-summary-note">
                  {t("payment-runs.this-stand-alone-source-type-allocation-settled-the", "This stand-alone {sourceType} allocation settled the invoice without a payment. Reversing reopens it.", { sourceType: allocationSourceLabel(
                    reasonAction.allocation.source_type,
                  ).toLowerCase() })}
                </p>
              )}
              <div className="field">
                <label htmlFor={reasonId}>{t("common.reason-2", "Reason *")}</label>
                <Input
                  id={reasonId}
                  value={reasonText}
                  autoComplete="off"
                  maxLength={500}
                  disabled={reasonBusy}
                  placeholder={t("payment-runs.e-g-pay-next-run", "e.g. Pay next run")}
                  onChange={(event) => setReasonText(event.target.value)}
                />
                <p className="field-hint">
                  {t(
                    "payment-runs.required-at-least-minimum-characters-audit",
                    "Required · At least {minimum} characters · audited",
                    { minimum: PAYMENT_RUN_REASON_MIN_LENGTH },
                  )}
                </p>
                {reasonText.trim() !== "" && reasonIsShort ? (
                  <p className="field-error">
                    {t(
                      "payment-runs.reason-must-be-at-least-minimum-characters",
                      "Reason must be at least {minimum} characters",
                      { minimum: PAYMENT_RUN_REASON_MIN_LENGTH },
                    )}
                  </p>
                ) : null}
              </div>
            </div>
            <div className="dialog-foot">
              <Button onClick={closeReason} disabled={reasonBusy}>
                {t("common.action-cancel", "Cancel")}
              </Button>
              <Button
                variant="danger"
                disabled={reasonBusy || reasonIsShort}
                onClick={() => void submitReason()}
              >
                {reasonBusy ? t("common.action-saving", "Saving…") : reasonSubmitLabel(reasonAction)}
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
            <span className="dialog-eyebrow">{t("common.confirm", "Confirm")}</span>
            <h2 id={confirmTitleId} className="dialog-title">
              {t("payment-runs.confirm-payment-run", "Confirm payment run")}
            </h2>
            <p className="dialog-sub">
              {run.document_number} · {formatMoneyGBP(run.total_cash_amount)}
            </p>
          </div>
          <IconButton
            label={t("payment-runs.close-confirm-dialog", "Close confirm dialog")}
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
              <dt>{t("common.suppliers", "Suppliers")}</dt>
              <dd>{includedSupplierCount}</dd>
            </div>
            <div className="totals-row">
              <dt>{t("common.invoices", "Invoices")}</dt>
              <dd>{formatMoneyGBP(run.total_invoice_amount)}</dd>
            </div>
            <div className="totals-row">
              <dt>{t("payment-runs.debit-notes", "Debit notes")}</dt>
              <dd>{formatMoneyGBP(run.total_debit_note_amount)}</dd>
            </div>
            <div className="totals-row">
              <dt>{t("payment-runs.credits", "Credits")}</dt>
              <dd>{formatMoneyGBP(run.total_credit_amount)}</dd>
            </div>
            <div className="totals-row is-total">
              <dt>{t("payment-runs.cash-to-pay", "Cash to pay")}</dt>
              <dd>{formatMoneyGBP(run.total_cash_amount)}</dd>
            </div>
          </dl>
          <p className="doc-summary-note">
            {t(
              "payment-runs.one-bacs-payment-per-included-supplier-will",
              "One BACS payment per included supplier will post ({paymentCount} payment(s)). The BACS file and one remittance per supplier will be generated. This cannot be undone here — corrections use payment reversal.",
              { paymentCount: run.payment_count },
            )}
          </p>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setConfirmOpen(false)}
            disabled={confirmBusy}
          >
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={confirmBusy}
            onClick={() => void submitConfirm()}
          >
            {confirmBusy ? t("payment-runs.action-confirming", "Confirming…") : t("payment-runs.confirm-run", "Confirm run")}
          </Button>
        </div>
      </Dialog>

      <ReauthDialog
        open={reauthOpen}
        onClose={() => setReauthOpen(false)}
        onAuthenticated={() =>
          showToast(t(
            "payment-runs.re-authenticated-confirm-the-run-again",
            "Re-authenticated. Confirm the run again.",
          ))
        }
      />
    </>
  );
}
