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
        `CASH ALLOCATED. ${formatMoneyGBP(applied.amount_applied)} SETTLED ${applied.applications.length} INVOICE${applied.applications.length === 1 ? "" : "S"}.`,
      );
    } catch (error) {
      setApplyError(apiErrorMessage(error, "THE CASH COULD NOT BE ALLOCATED."));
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
        `CASH ALLOCATED. ${formatMoneyGBP(applyAmount.trim())} SETTLED THE INVOICE.`,
      );
      setApplyBusy(false);
      onClose();
    } catch (error) {
      setApplyError(apiErrorMessage(error, "THE CASH COULD NOT BE ALLOCATED."));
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
          <span className="dialog-eyebrow">ALLOCATE CASH</span>
          <h2 id={applyTitleId} className="dialog-title">
            ALLOCATE CUSTOMER CASH
          </h2>
          <p className="dialog-sub">
            {formatMoneyGBP(credit.remaining_amount)} REMAINING ·{" "}
            {formatMoneyGBP(credit.applied_amount)} ALREADY ALLOCATED
          </p>
          <p className="dialog-sub">
            SETTLES OPEN INVOICES FROM THIS CASH ON ACCOUNT. NO JOURNAL POSTS
            — THE CASH ARRIVED WHEN THE RECEIPT WAS POSTED.
          </p>
        </div>
        <IconButton
          label="Close allocate cash dialog"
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
            [!] {applyError}
          </div>
        ) : null}
        <dl className="apply-credit-summary" data-testid="apply-credit-balance">
          <div>
            <dt>CASH ON ACCOUNT TO ALLOCATE</dt>
            <dd data-testid="apply-credit-credit-balance">
              {formatMoneyGBP(credit.remaining_amount)}
            </dd>
          </div>
          <div>
            <dt>OPEN INVOICES TOTAL</dt>
            <dd data-testid="apply-credit-open-ar">
              {applyInvoicesQuery.isPending
                ? "LOADING…"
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
              ALLOCATED {formatMoneyGBP(oldestResult.amount_applied)} ACROSS{" "}
              {oldestResult.applications.length} INVOICE
              {oldestResult.applications.length === 1 ? "" : "S"} · REMAINING
              CASH {formatMoneyGBP(oldestResult.remaining_amount)}.
            </p>
            {compareDecimalStrings(
              oldestResult.amount_requested,
              oldestResult.amount_applied,
            ) > 0 ? (
              <p className="field-hint">
                REQUESTED {formatMoneyGBP(oldestResult.amount_requested)} ·{" "}
                {formatMoneyGBP(
                  subtractDecimal(
                    oldestResult.amount_requested,
                    oldestResult.amount_applied,
                  ),
                )}{" "}
                REMAINS AS CASH ON ACCOUNT.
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
                      OPEN {formatMoneyGBP(application.invoice_open_balance)} ·{" "}
                      <strong>{formatMoneyGBP(application.amount)}</strong>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="cell-sub">NO INVOICES WERE SETTLED.</p>
            )}
          </div>
        ) : (
          <>
            <SegmentedControl
              label="Cash allocation mode"
              options={[
                { value: "oldest", label: "OLDEST FIRST" },
                { value: "manual", label: "MANUAL INVOICE" },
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
                  ALLOCATES TO OPEN INVOICES IN DOCUMENT DATE ORDER, THEN
                  INVOICE NUMBER. ANY EXCESS OVER OPEN INVOICES REMAINS AS CASH
                  ON ACCOUNT.
                </p>
                <div className="field">
                  <label htmlFor={oldestAmountId}>
                    AMOUNT TO ALLOCATE (OLDEST FIRST) *
                  </label>
                  <Input
                    id={oldestAmountId}
                    aria-label="Amount to allocate oldest first"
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
                      [ ! ] AMOUNT MUST BE &gt; 0 WITH AT MOST 2 DECIMALS
                    </p>
                  ) : oldestOverCredit ? (
                    <p className="field-error">
                      [!] ABOVE THE CASH ON ACCOUNT{" "}
                      {formatMoneyGBP(credit.remaining_amount)}
                    </p>
                  ) : oldestOverOpenAr ? (
                    <p className="field-hint" data-testid="apply-credit-excess-hint">
                      CASH ON ACCOUNT {formatMoneyGBP(credit.remaining_amount)} ·
                      REMAINING AFTER ALLOCATION{" "}
                      {remainingAfterOldest
                        ? formatMoneyGBP(remainingAfterOldest)
                        : "—"}{" "}
                      · AMOUNT EXCEEDS OPEN AR BY{" "}
                      {formatMoneyGBP(
                        subtractDecimal(oldestAmount.trim(), totalOpenAr),
                      )}{" "}
                      (HELD AS CASH ON ACCOUNT)
                    </p>
                  ) : (
                    <p className="field-hint">
                      CASH ON ACCOUNT {formatMoneyGBP(credit.remaining_amount)} ·
                      REMAINING AFTER ALLOCATION{" "}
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
                    PREVIEW · OLDEST DOCUMENT DATE FIRST
                  </span>
                  {applyInvoicesQuery.isPending ? (
                    <p className="cell-sub">LOADING OPEN INVOICES ...</p>
                  ) : applyInvoicesQuery.isError ? (
                    <p className="field-error" role="alert">
                      [!] OPEN INVOICES COULD NOT BE LOADED.
                    </p>
                  ) : oldestFirstInvoices.length === 0 ? (
                    <p className="field-error">
                      [ ! ] NO OPEN INVOICES FOR THIS CUSTOMER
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
                              OPEN {formatMoneyGBP(invoice.open_balance)}
                            </span>
                            <strong>
                              ALLOCATE {formatMoneyGBP(planned)}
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
                    TARGET INVOICE *
                  </label>
                  <Select
                    id={applyInvoiceSelectId}
                    aria-label="Target sales invoice"
                    value={applyInvoiceId}
                    disabled={applyBusy}
                    onChange={(event) => {
                      setApplyInvoiceId(event.target.value);
                      setApplyError(null);
                    }}
                  >
                    <option value="">
                      {applyInvoicesQuery.isPending
                        ? "LOADING OPEN INVOICES"
                        : "SELECT OPEN INVOICE"}
                    </option>
                    {oldestFirstInvoices.map((invoice) => (
                      <option key={invoice.id} value={invoice.id}>
                        {invoice.document_number} ·{" "}
                        {formatMoneyGBP(invoice.open_balance)} OPEN ·{" "}
                        {invoiceStatusLabel(invoice.status)}
                      </option>
                    ))}
                  </Select>
                  {selectedApplyInvoice ? (
                    <p
                      className="field-hint"
                      data-testid="apply-customer-credit-open-balance"
                    >
                      OPEN BALANCE{" "}
                      {formatMoneyGBP(selectedApplyInvoice.open_balance)} ·
                      STATUS{" "}
                      <StatusPill
                        tone={invoiceStatusTone(selectedApplyInvoice.status)}
                      >
                        {invoiceStatusLabel(selectedApplyInvoice.status)}
                      </StatusPill>
                    </p>
                  ) : oldestFirstInvoices.length === 0 &&
                    !applyInvoicesQuery.isPending ? (
                    <p className="field-error">
                      [ ! ] NO OPEN INVOICES FOR THIS CUSTOMER
                    </p>
                  ) : null}
                </div>
                <div className="field">
                  <label htmlFor={applyAmountId}>AMOUNT TO ALLOCATE *</label>
                  <Input
                    id={applyAmountId}
                    aria-label="Amount to allocate"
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
                      [ ! ] AMOUNT MUST BE &gt; 0 WITH AT MOST 2 DECIMALS
                    </p>
                  ) : applyOverCredit ? (
                    <p className="field-error">
                      [!] ABOVE THE CASH ON ACCOUNT{" "}
                      {formatMoneyGBP(credit.remaining_amount)}
                    </p>
                  ) : applyOverBalance ? (
                    <p className="field-error">
                      [!] ABOVE THE INVOICE OPEN BALANCE{" "}
                      {formatMoneyGBP(selectedApplyInvoice?.open_balance ?? "0")}
                    </p>
                  ) : (
                    <p className="field-hint">
                      CASH ON ACCOUNT {formatMoneyGBP(credit.remaining_amount)} ·
                      BOUNDED BY THE CASH ON ACCOUNT AND THE INVOICE OPEN
                      BALANCE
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
            [ CLOSE ]
          </Button>
        ) : (
          <>
            <Button
              onClick={onClose}
              disabled={applyBusy}
              data-testid="apply-credit-cancel"
            >
              [ CANCEL ]
            </Button>
            {mode === "oldest" ? (
              <Button
                variant="primary"
                data-testid="apply-credit-oldest-first"
                disabled={!canSubmitOldest}
                onClick={() => void handleApplyOldestFirst()}
              >
                {applyBusy ? "[ ALLOCATING ... ]" : "[ ALLOCATE OLDEST FIRST ]"}
              </Button>
            ) : (
              <Button
                variant="primary"
                data-testid="apply-credit-manual-submit"
                disabled={!canApplySubmit}
                onClick={() => void handleApplyConfirm()}
              >
                {applyBusy ? "[ ALLOCATING ... ]" : "[ ALLOCATE CASH ]"}
              </Button>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
