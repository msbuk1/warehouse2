import { useId, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  compareDecimalStrings,
  formatMoneyGBP,
  normalizeDecimal,
  normalizeMoney2dp,
  sumDecimalStrings,
} from "@/features/ledger/format";
import type { PartyCreditOut } from "@/features/purchasing/payment-api";
import { isValidMoneyAmount } from "@/features/purchasing/payment-constants";
import {
  applyPartyCreditAndInvalidate,
  applyPartyCreditOldestFirstAndInvalidate,
} from "@/features/purchasing/payment-queries";
import { t, tn, tx } from "@/lib/labels";
import {
  invoiceStatusLabel,
  invoiceStatusTone,
  subtractDecimal,
} from "./constants";
import { apiErrorMessage } from "./errors";
import { salesInvoicesQueryOptions } from "./queries";

type ApplyMode = "oldest" | "manual";

export interface ApplyCustomerCreditDialogProps {
  credit: PartyCreditOut;
  onClose: () => void;
}

export function ApplyCustomerCreditDialog({
  credit,
  onClose,
}: ApplyCustomerCreditDialogProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [mode, setMode] = useState<ApplyMode>("oldest");
  const [oldestAmountInput, setOldestAmountInput] = useState("");
  const [oldestAmountEdited, setOldestAmountEdited] = useState(false);
  const [applyInvoiceId, setApplyInvoiceId] = useState("");
  const [applyAmount, setApplyAmount] = useState("");
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [oldestResult, setOldestResult] = useState<
    Awaited<ReturnType<typeof applyPartyCreditOldestFirstAndInvalidate>> | null
  >(null);
  const applyTitleId = useId();
  const oldestAmountId = useId();
  const applyInvoiceSelectId = useId();
  const applyAmountId = useId();

  const applyCustomerId = credit.customer_id ?? "";
  const applyInvoicesQuery = useQuery({
    ...salesInvoicesQueryOptions({
      customerId: applyCustomerId || undefined,
      invoiceType: "INVOICE",
      pageSize: 100,
    }),
    enabled: Boolean(applyCustomerId),
    retry: false,
  });
  const applyOpenInvoices = useMemo(
    () =>
      (applyInvoicesQuery.data?.data ?? []).filter(
        (row) =>
          (row.status === "ISSUED" || row.status === "PARTIALLY_PAID") &&
          compareDecimalStrings(row.open_balance, "0") > 0,
      ),
    [applyInvoicesQuery.data?.data],
  );
  const oldestFirstInvoices = useMemo(
    () =>
      [...applyOpenInvoices].sort((a, b) => {
        const dateCompare = a.document_date.localeCompare(b.document_date);
        if (dateCompare !== 0) {
          return dateCompare;
        }
        return a.document_number.localeCompare(b.document_number);
      }),
    [applyOpenInvoices],
  );
  const totalOpenAr = useMemo(
    () => sumDecimalStrings(applyOpenInvoices.map((row) => row.open_balance)),
    [applyOpenInvoices],
  );

  const defaultOldestAmount = (() => {
    if (applyInvoicesQuery.isPending || applyInvoicesQuery.isError) {
      return "";
    }
    // Compare the raw server decimal strings (often 4dp) before converting
    // the cap into the 2dp value accepted by the money-amount inputs.
    const cap =
      compareDecimalStrings(credit.remaining_amount, totalOpenAr) <= 0
        ? credit.remaining_amount
        : totalOpenAr;
    if (compareDecimalStrings(cap, "0") <= 0) {
      return "";
    }
    let normalized = normalizeMoney2dp(cap);
    if (compareDecimalStrings(normalized, cap) > 0) {
      // Half-cent rounding must never prefill above the credit or open AR cap.
      normalized = normalizeDecimal(cap, 2);
    }
    if (
      !isValidMoneyAmount(normalized) ||
      compareDecimalStrings(normalized, credit.remaining_amount) > 0 ||
      compareDecimalStrings(normalized, totalOpenAr) > 0
    ) {
      return "";
    }
    return normalized;
  })();
  const oldestAmount = oldestAmountEdited
    ? oldestAmountInput
    : defaultOldestAmount;

  const oldestAmountValid = isValidMoneyAmount(oldestAmount);
  const oldestOverCredit =
    oldestAmountValid &&
    compareDecimalStrings(oldestAmount.trim(), credit.remaining_amount) > 0;
  const oldestOverOpenAr =
    oldestAmountValid &&
    compareDecimalStrings(oldestAmount.trim(), totalOpenAr) > 0;
  const remainingAfterOldest =
    oldestAmountValid && !oldestOverCredit
      ? subtractDecimal(credit.remaining_amount, oldestAmount.trim())
      : null;
  const canSubmitOldest =
    oldestAmountValid &&
    !oldestOverCredit &&
    applyOpenInvoices.length > 0 &&
    !applyInvoicesQuery.isPending &&
    !applyBusy;

  const oldestPreview = useMemo(() => {
    const startRemaining = oldestAmountValid ? oldestAmount.trim() : "0";
    return oldestFirstInvoices
      .reduce<{
        remaining: string;
        rows: Array<{ invoice: (typeof oldestFirstInvoices)[number]; planned: string }>;
      }>(
        (state, invoice) => {
          const hasRemaining = compareDecimalStrings(state.remaining, "0") > 0;
          const planned = hasRemaining
            ? compareDecimalStrings(state.remaining, invoice.open_balance) >= 0
              ? invoice.open_balance
              : state.remaining
            : "0";
          const nextRemaining = hasRemaining
            ? subtractDecimal(state.remaining, planned)
            : state.remaining;
          return {
            remaining: nextRemaining,
            rows: [...state.rows, { invoice, planned }],
          };
        },
        { remaining: startRemaining, rows: [] },
      )
      .rows;
  }, [oldestAmount, oldestAmountValid, oldestFirstInvoices]);

  const selectedApplyInvoice = applyOpenInvoices.find(
    (row) => row.id === applyInvoiceId,
  );
  const applyAmountValid = isValidMoneyAmount(applyAmount);
  const applyOverCredit =
    applyAmountValid &&
    compareDecimalStrings(applyAmount.trim(), credit.remaining_amount) > 0;
  const applyOverBalance =
    applyAmountValid &&
    selectedApplyInvoice !== undefined &&
    compareDecimalStrings(applyAmount.trim(), selectedApplyInvoice.open_balance) >
      0;
  const canApplySubmit =
    Boolean(selectedApplyInvoice) &&
    applyAmountValid &&
    !applyOverCredit &&
    !applyOverBalance &&
    !applyBusy;

  const handleApplyOldestFirst = async () => {
    if (!canSubmitOldest) {
      return;
    }
    setApplyBusy(true);
    setApplyError(null);
    try {
      const applied = await applyPartyCreditOldestFirstAndInvalidate(
        queryClient,
        credit.id,
        { amount: oldestAmount.trim() },
      );
      setOldestResult(applied);
      showToast(
        tn("sales-invoicing.cash-allocated-amount-applied-settled-count-invoices", applied.applications.length, { one: "Cash allocated. {amountApplied} settled {count} invoice.", other: "Cash allocated. {amountApplied} settled {count} invoices." }, { amountApplied: formatMoneyGBP(applied.amount_applied) }),
      );
    } catch (error) {
      setApplyError(apiErrorMessage(error, t("sales-invoicing.the-cash-could-not-be-allocated", "The cash could not be allocated.")));
    } finally {
      setApplyBusy(false);
    }
  };

  const handleApplyConfirm = async () => {
    if (!canApplySubmit) {
      return;
    }
    setApplyBusy(true);
    setApplyError(null);
    try {
      await applyPartyCreditAndInvalidate(queryClient, credit.id, {
        sales_invoice_id: applyInvoiceId,
        amount: applyAmount.trim(),
      });
      showToast(
        t(
          "sales-invoicing.cash-allocated-apply-amount-settled-the-invoice",
          "Cash allocated. {applyAmount} settled the invoice.",
          { applyAmount: formatMoneyGBP(applyAmount.trim()) },
        ),
      );
      setApplyBusy(false);
      onClose();
    } catch (error) {
      setApplyError(apiErrorMessage(error, t("sales-invoicing.the-cash-could-not-be-allocated", "The cash could not be allocated.")));
      setApplyBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={() => {
        if (!applyBusy) {
          onClose();
        }
      }}
      aria-labelledby={applyTitleId}
      className="confirm-dialog"
      data-testid="apply-credit-dialog"
    >
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{t("sales-invoicing.allocate-cash", "Allocate cash")}</span>
          <h2 id={applyTitleId} className="dialog-title">
            {t("sales-invoicing.allocate-customer-cash", "Allocate customer cash")}
          </h2>
          <p className="dialog-sub">
            {t(
              "sales-invoicing.remaining-amount-remaining-applied-amount-already-allocated",
              "{remainingAmount} remaining · {appliedAmount} already allocated",
              { remainingAmount: formatMoneyGBP(credit.remaining_amount), appliedAmount: formatMoneyGBP(credit.applied_amount) },
            )}
          </p>
          <p className="dialog-sub">
            {t(
              "sales-invoicing.settles-open-invoices-from-this-cash-on",
              "Settles open invoices from this cash on account. No journal posts — the cash arrived when the receipt was posted.",
            )}
          </p>
        </div>
        <IconButton
          label={t("sales-invoicing.close-allocate-cash-dialog", "Close allocate cash dialog")}
          size="sm"
          onClick={() => {
            if (!applyBusy) {
              onClose();
            }
          }}
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {applyError ? (
          <div
            className="error-state"
            role="alert"
            data-testid="apply-credit-error"
          >
            {applyError}
          </div>
        ) : null}
        <dl className="apply-credit-summary" data-testid="apply-credit-balance">
          <div>
            <dt>{t("sales-invoicing.cash-on-account-to-allocate", "Cash on account to allocate")}</dt>
            <dd data-testid="apply-credit-credit-balance">
              {formatMoneyGBP(credit.remaining_amount)}
            </dd>
          </div>
          <div>
            <dt>{t("sales-invoicing.open-invoices-total", "Open invoices total")}</dt>
            <dd data-testid="apply-credit-open-ar">
              {applyInvoicesQuery.isPending
                ? t("common.loading-2", "Loading…")
                : applyInvoicesQuery.isError
                  ? "—"
                  : formatMoneyGBP(totalOpenAr)}
            </dd>
          </div>
        </dl>

        {oldestResult ? (
          <div className="apply-credit-result" data-testid="apply-credit-result">
            <p
              className="doc-summary-note"
              data-testid="apply-credit-result-summary"
            >
              {tn("sales-invoicing.allocated-amount-applied-across-count-invoices-remaining-cas", oldestResult.applications.length, { one: "Allocated {amountApplied} across {count} invoice · Remaining cash {remainingAmount}.", other: "Allocated {amountApplied} across {count} invoices · Remaining cash {remainingAmount}." }, { amountApplied: formatMoneyGBP(oldestResult.amount_applied), remainingAmount: formatMoneyGBP(oldestResult.remaining_amount) })}
            </p>
            {compareDecimalStrings(
              oldestResult.amount_requested,
              oldestResult.amount_applied,
            ) > 0 ? (
              <p className="field-hint">
                {t("sales-invoicing.requested-amount-requested-amount-requested2-remains-as-cash", "Requested {amountRequested} · {amountRequested2} remains as cash on account.", { amountRequested: formatMoneyGBP(oldestResult.amount_requested), amountRequested2: formatMoneyGBP(
                  subtractDecimal(
                    oldestResult.amount_requested,
                    oldestResult.amount_applied,
                  ),
                ) })}
              </p>
            ) : null}
            {oldestResult.applications.length > 0 ? (
              <ul className="apply-credit-result-list">
                {oldestResult.applications.map((application) => (
                  <li
                    key={application.allocation_id}
                    data-testid={`apply-credit-result-${application.document_number}`}
                  >
                    <span>{application.document_number}</span>
                    <span>
                      {tx(
                        "sales-invoicing.open-invoice-open-balance-amount",
                        "Open {invoiceOpenBalance} · {amount}",
                        { invoiceOpenBalance: formatMoneyGBP(application.invoice_open_balance), amount: <strong>{formatMoneyGBP(application.amount)}</strong> },
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="cell-sub">{t("sales-invoicing.no-invoices-were-settled", "No invoices were settled.")}</p>
            )}
          </div>
        ) : (
          <>
            <SegmentedControl
              label={t("sales-invoicing.cash-allocation-mode", "Cash allocation mode")}
              options={[
                { value: "oldest", label: t("sales-invoicing.oldest-first", "Oldest first") },
                { value: "manual", label: t("sales-invoicing.manual-invoice", "Manual invoice") },
              ]}
              value={mode}
              onChange={(value) => {
                setMode(value as ApplyMode);
                setApplyError(null);
              }}
            />

            {mode === "oldest" ? (
              <>
                <p className="field-hint">
                  {t(
                    "sales-invoicing.allocates-to-open-invoices-in-document-date",
                    "Allocates to open invoices in document date order, then invoice number. Any excess over open invoices remains as cash on account.",
                  )}
                </p>
                <div className="field">
                  <label htmlFor={oldestAmountId}>
                    {t("sales-invoicing.amount-to-allocate-oldest-first", "Amount to allocate (oldest first) *")}
                  </label>
                  <Input
                    id={oldestAmountId}
                    aria-label={t("sales-invoicing.amount-to-allocate-oldest-first-2", "Amount to allocate oldest first")}
                    data-testid="apply-credit-oldest-first-amount"
                    inputMode="decimal"
                    style={{ textAlign: "right" }}
                    value={oldestAmount}
                    autoComplete="off"
                    placeholder="0.00"
                    disabled={applyBusy}
                    aria-invalid={
                      oldestAmount.trim() !== "" &&
                      (!oldestAmountValid || oldestOverCredit)
                        ? true
                        : undefined
                    }
                    onChange={(event) => {
                      setOldestAmountInput(event.target.value);
                      setOldestAmountEdited(true);
                      setApplyError(null);
                    }}
                  />
                  {oldestAmount.trim() !== "" && !oldestAmountValid ? (
                    <p className="field-error">
                      {t("sales-invoicing.amount-must-be-0-with-at-most", "Amount must be > 0 with at most 2 decimals")}
                    </p>
                  ) : oldestOverCredit ? (
                    <p className="field-error">
                      {t(
                        "sales-invoicing.above-the-cash-on-account-remaining-amount",
                        "Above the cash on account {remainingAmount}",
                        { remainingAmount: formatMoneyGBP(credit.remaining_amount) },
                      )}
                    </p>
                  ) : oldestOverOpenAr ? (
                    <p className="field-hint" data-testid="apply-credit-excess-hint">
                      {t("sales-invoicing.cash-on-account-remaining-amount-remaining-after-allocation", "Cash on account {remainingAmount} · remaining after allocation {remainingAfterOldest} · Amount exceeds open AR by {oldestAmount} (held as cash on account)", { remainingAmount: formatMoneyGBP(credit.remaining_amount), remainingAfterOldest: remainingAfterOldest
                        ? formatMoneyGBP(remainingAfterOldest)
                        : "—", oldestAmount: formatMoneyGBP(
                        subtractDecimal(oldestAmount.trim(), totalOpenAr),
                      ) })}
                    </p>
                  ) : (
                    <p className="field-hint">
                      {t(
                        "sales-invoicing.cash-on-account-remaining-amount-remaining-after-allocation-2",
                        "Cash on account {remainingAmount} · remaining after allocation",
                        { remainingAmount: formatMoneyGBP(credit.remaining_amount) },
                      )}{" "}
                      <span data-testid="apply-credit-remaining-after">
                        {remainingAfterOldest
                          ? formatMoneyGBP(remainingAfterOldest)
                          : "—"}
                      </span>
                    </p>
                  )}
                </div>
                <div className="apply-credit-preview" data-testid="apply-credit-preview">
                  <span className="field-label">
                    {t("sales-invoicing.preview-oldest-document-date-first", "Preview · Oldest document date first")}
                  </span>
                  {applyInvoicesQuery.isPending ? (
                    <p className="cell-sub">{t("sales-invoicing.loading-open-invoices", "Loading open invoices…")}</p>
                  ) : applyInvoicesQuery.isError ? (
                    <p className="field-error" role="alert">
                      {t("sales-invoicing.open-invoices-could-not-be-loaded", "Open invoices could not be loaded.")}
                    </p>
                  ) : oldestFirstInvoices.length === 0 ? (
                    <p className="field-error">
                      {t("sales-invoicing.no-open-invoices-for-this-customer", "No open invoices for this customer")}
                    </p>
                  ) : (
                    <ul className="apply-credit-preview-list">
                      {oldestPreview.map(({ invoice, planned }) => (
                        <li
                          key={invoice.id}
                          data-testid={`apply-credit-preview-${invoice.document_number}`}
                        >
                          <span className="apply-credit-preview-doc">
                            {invoice.document_number}
                            <span className="cell-sub">
                              {invoice.document_date} ·{" "}
                              {invoiceStatusLabel(invoice.status)}
                            </span>
                          </span>
                          <span className="apply-credit-preview-amounts">
                            <span>
                              {t(
                                "sales-invoicing.open-open-balance",
                                "Open {openBalance}",
                                { openBalance: formatMoneyGBP(invoice.open_balance) },
                              )}
                            </span>
                            <strong>
                              {t(
                                "sales-invoicing.allocate-planned",
                                "Allocate {planned}",
                                { planned: formatMoneyGBP(planned) },
                              )}
                            </strong>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="field">
                  <label htmlFor={applyInvoiceSelectId}>
                    {t("sales-invoicing.target-invoice", "Target invoice *")}
                  </label>
                  <Select
                    id={applyInvoiceSelectId}
                    aria-label={t("sales-invoicing.target-sales-invoice", "Target sales invoice")}
                    value={applyInvoiceId}
                    disabled={applyBusy}
                    onChange={(event) => {
                      setApplyInvoiceId(event.target.value);
                      setApplyError(null);
                    }}
                  >
                    <option value="">
                      {applyInvoicesQuery.isPending
                        ? t("sales-invoicing.loading-open-invoices-2", "Loading open invoices")
                        : t("sales-invoicing.select-open-invoice", "Select open invoice")}
                    </option>
                    {oldestFirstInvoices.map((invoice) => (
                      <option key={invoice.id} value={invoice.id}>
                        {invoice.document_number} ·{" "}
                        {t(
                          "sales-invoicing.open-balance-open-status",
                          "{openBalance} open · {status}",
                          { openBalance: formatMoneyGBP(invoice.open_balance), status: invoiceStatusLabel(invoice.status) },
                        )}
                      </option>
                    ))}
                  </Select>
                  {selectedApplyInvoice ? (
                    <p
                      className="field-hint"
                      data-testid="apply-customer-credit-open-balance"
                    >
                      {t(
                        "sales-invoicing.open-balance-open-balance-status",
                        "Open balance {openBalance} · status",
                        { openBalance: formatMoneyGBP(selectedApplyInvoice.open_balance) },
                      )}{" "}
                      <StatusPill
                        tone={invoiceStatusTone(selectedApplyInvoice.status)}
                      >
                        {invoiceStatusLabel(selectedApplyInvoice.status)}
                      </StatusPill>
                    </p>
                  ) : oldestFirstInvoices.length === 0 &&
                    !applyInvoicesQuery.isPending ? (
                    <p className="field-error">
                      {t("sales-invoicing.no-open-invoices-for-this-customer", "No open invoices for this customer")}
                    </p>
                  ) : null}
                </div>
                <div className="field">
                  <label htmlFor={applyAmountId}>{t("sales-invoicing.amount-to-allocate", "Amount to allocate *")}</label>
                  <Input
                    id={applyAmountId}
                    aria-label={t("sales-invoicing.amount-to-allocate-2", "Amount to allocate")}
                    data-testid="apply-credit-manual-amount"
                    inputMode="decimal"
                    style={{ textAlign: "right" }}
                    value={applyAmount}
                    autoComplete="off"
                    placeholder="0.00"
                    disabled={applyBusy}
                    aria-invalid={
                      applyAmount.trim() !== "" &&
                      (!applyAmountValid ||
                        applyOverCredit ||
                        applyOverBalance)
                        ? true
                        : undefined
                    }
                    onChange={(event) => setApplyAmount(event.target.value)}
                  />
                  {applyAmount.trim() !== "" && !applyAmountValid ? (
                    <p className="field-error">
                      {t("sales-invoicing.amount-must-be-0-with-at-most", "Amount must be > 0 with at most 2 decimals")}
                    </p>
                  ) : applyOverCredit ? (
                    <p className="field-error">
                      {t(
                        "sales-invoicing.above-the-cash-on-account-remaining-amount",
                        "Above the cash on account {remainingAmount}",
                        { remainingAmount: formatMoneyGBP(credit.remaining_amount) },
                      )}
                    </p>
                  ) : applyOverBalance ? (
                    <p className="field-error">
                      {t(
                        "sales-invoicing.above-the-invoice-open-balance-open-balance",
                        "Above the invoice open balance {openBalance}",
                        { openBalance: formatMoneyGBP(selectedApplyInvoice?.open_balance ?? "0") },
                      )}
                    </p>
                  ) : (
                    <p className="field-hint">
                      {t(
                        "sales-invoicing.cash-on-account-remaining-amount-bounded-by-the",
                        "Cash on account {remainingAmount} · bounded by the cash on account and the invoice open balance",
                        { remainingAmount: formatMoneyGBP(credit.remaining_amount) },
                      )}
                    </p>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>
      <div className="dialog-foot">
        {oldestResult ? (
          <Button
            variant="primary"
            data-testid="apply-credit-close-result"
            onClick={onClose}
          >
            {t("common.action-close", "Close")}
          </Button>
        ) : (
          <>
            <Button
              onClick={onClose}
              disabled={applyBusy}
              data-testid="apply-credit-cancel"
            >
              {t("common.action-cancel", "Cancel")}
            </Button>
            {mode === "oldest" ? (
              <Button
                variant="primary"
                data-testid="apply-credit-oldest-first"
                disabled={!canSubmitOldest}
                onClick={() => void handleApplyOldestFirst()}
              >
                {applyBusy ? t("common.action-allocating", "Allocating…") : t("sales-invoicing.allocate-oldest-first", "Allocate oldest first")}
              </Button>
            ) : (
              <Button
                variant="primary"
                data-testid="apply-credit-manual-submit"
                disabled={!canApplySubmit}
                onClick={() => void handleApplyConfirm()}
              >
                {applyBusy ? t("common.action-allocating", "Allocating…") : t("sales-invoicing.allocate-cash", "Allocate cash")}
              </Button>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
