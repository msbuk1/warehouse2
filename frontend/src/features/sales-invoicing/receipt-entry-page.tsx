import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusDot } from "@/components/ui/status-dot";
import { StatusPill } from "@/components/ui/status-pill";
import {
  addDecimalStrings,
  compareDecimalStrings,
  formatMoneyGBP,
  isPositiveDecimal,
  normalizeDecimal,
  normalizeMoney2dp,
  sumDecimalStrings,
  todayISODate,
} from "@/features/ledger/format";
import { subtractDecimalStrings } from "@/features/inventory/format";
import { bankAccountsQueryOptions } from "@/features/banking/queries";
import { customersQueryOptions, paymentMethodsQueryOptions } from "@/features/partners/queries";
import { isValidMoneyAmount } from "@/features/purchasing/payment-constants";
import {
  createPaymentAndInvalidate,
  partyCreditsQueryOptions,
  paymentsQueryOptions,
  paymentQueryOptions,
} from "@/features/purchasing/payment-queries";
import { t } from "@/lib/labels";
import { useQueries } from "@tanstack/react-query";
import { invoiceStatusLabel, invoiceStatusTone } from "./constants";
import { apiErrorMessage } from "./errors";
import { salesInvoicesQueryOptions } from "./queries";

export interface ReceiptEntryPageProps {
  canPost: boolean;
}

type AllocationSource = "CASH" | "PARTY_CREDIT";

interface DraftAllocation {
  amount: string;
  source: AllocationSource;
  partyCreditId: string;
}

/**
 * Customer receipt entry (feature 17): reuses the shared feature-12
 * payment aggregate with type RECEIPT — the one payment write path.
 * Open balances come from the sales-invoice payload (server-derived);
 * bounds mirror the server exactly: per-invoice allocations never
 * exceed the open balance, cash allocations never exceed the receipt
 * amount, credit draws never exceed the named credit row, and the
 * receipt amount must sit within open AR plus held customer credit
 * unless flagged as an explicit prepayment. Any unallocated cash
 * remainder is held as customer credit (DEC-17).
 */
export function ReceiptEntryPage({ canPost }: ReceiptEntryPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [customerId, setCustomerId] = useState("");
  const [bankAccountId, setBankAccountId] = useState("");
  const [paymentMethodId, setPaymentMethodId] = useState("");
  const [amount, setAmount] = useState("");
  const [documentDate, setDocumentDate] = useState(() => todayISODate());
  const [reference, setReference] = useState("");
  const [isPrepayment, setIsPrepayment] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, DraftAllocation>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);

  const customersQuery = useQuery(customersQueryOptions({ pageSize: 100 }));
  const bankAccountsQuery = useQuery({
    ...bankAccountsQueryOptions({ pageSize: 100 }),
    retry: false,
  });
  const methodsQuery = useQuery(
    paymentMethodsQueryOptions({ pageSize: 100, isActive: true }),
  );
  const activeMethods = useMemo(
    () => (methodsQuery.data?.data ?? []).filter((row) => row.is_active),
    [methodsQuery.data?.data],
  );

  const invoicesQuery = useQuery({
    ...salesInvoicesQueryOptions({
      customerId: customerId || undefined,
      invoiceType: "INVOICE",
      pageSize: 100,
    }),
    enabled: Boolean(customerId),
    retry: false,
  });
  const openInvoices = useMemo(
    () =>
      (invoicesQuery.data?.data ?? []).filter(
        (row) =>
          (row.status === "ISSUED" || row.status === "PARTIALLY_PAID") &&
          compareDecimalStrings(row.open_balance, "0") > 0,
      ),
    [invoicesQuery.data?.data],
  );

  const creditsQuery = useQuery({
    ...partyCreditsQueryOptions({
      customerId: customerId || undefined,
      status: "OPEN",
      partyType: "CUSTOMER",
      pageSize: 100,
    }),
    enabled: Boolean(customerId),
    retry: false,
  });
  const openCredits = useMemo(
    () =>
      (creditsQuery.data?.data ?? []).filter(
        (row) => compareDecimalStrings(row.remaining_amount, "0") > 0,
      ),
    [creditsQuery.data?.data],
  );
  const creditById = useMemo(
    () => new Map(openCredits.map((row) => [row.id, row])),
    [openCredits],
  );

  // Origin receipt numbers for credit rows (named by number, never GUID).
  const priorReceiptsQuery = useQuery({
    ...paymentsQueryOptions({
      customerId: customerId || undefined,
      paymentType: "RECEIPT",
      pageSize: 100,
    }),
    enabled: Boolean(customerId),
    retry: false,
  });
  const priorReceiptIds = useMemo(
    () => (priorReceiptsQuery.data?.data ?? []).map((row) => row.id),
    [priorReceiptsQuery.data?.data],
  );
  const priorReceiptDetails = useQueries({
    queries: priorReceiptIds.map((id) => paymentQueryOptions(id)),
  });
  const receiptNumberById = useMemo(() => {
    const map = new Map<string, string>();
    for (const q of priorReceiptDetails) {
      const row = q.data?.data;
      if (row) map.set(row.id, row.document_number);
    }
    return map;
  }, [priorReceiptDetails]);
  // Also map from the list payload directly.
  const receiptNumberByListId = useMemo(
    () =>
      new Map(
        (priorReceiptsQuery.data?.data ?? []).map((row) => [row.id, row.document_number]),
      ),
    [priorReceiptsQuery.data?.data],
  );

  const draftFor = (invoiceId: string): DraftAllocation =>
    drafts[invoiceId] ?? { amount: "", source: "CASH" as const, partyCreditId: "" };
  const updateDraft = (invoiceId: string, patch: Partial<DraftAllocation>) => {
    setDrafts((current) => ({
      ...current,
      [invoiceId]: { ...draftFor(invoiceId), ...patch },
    }));
  };

  const enteredEntries = useMemo(
    () =>
      openInvoices
        .map((invoice) => ({ invoice, draft: draftFor(invoice.id) }))
        .filter((entry) => entry.draft.amount.trim() !== ""),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drafts, openInvoices],
  );

  const cashAllocated = useMemo(
    () =>
      enteredEntries
        .filter((entry) => entry.draft.source === "CASH")
        .reduce(
          (total, entry) =>
            isValidMoneyAmount(entry.draft.amount)
              ? addDecimalStrings(total, entry.draft.amount.trim())
              : total,
          "0",
        ),
    [enteredEntries],
  );
  const creditDrawById = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of enteredEntries) {
      if (entry.draft.source !== "PARTY_CREDIT" || !entry.draft.partyCreditId) continue;
      const current = map.get(entry.draft.partyCreditId) ?? "0";
      map.set(
        entry.draft.partyCreditId,
        isValidMoneyAmount(entry.draft.amount)
          ? addDecimalStrings(current, entry.draft.amount.trim())
          : current,
      );
    }
    return map;
  }, [enteredEntries]);

  const totalOpenAr = useMemo(
    () => sumDecimalStrings(openInvoices.map((row) => row.open_balance)),
    [openInvoices],
  );
  const heldCreditTotal = useMemo(
    () => sumDecimalStrings(openCredits.map((row) => row.remaining_amount)),
    [openCredits],
  );
  const amountValid = isValidMoneyAmount(amount);
  const bound = addDecimalStrings(totalOpenAr, heldCreditTotal);
  const overBound =
    amountValid && !isPrepayment && compareDecimalStrings(amount.trim(), bound) > 0;
  const cashOverAmount =
    amountValid && compareDecimalStrings(cashAllocated, amount.trim()) > 0;
  const remainder =
    amountValid && compareDecimalStrings(amount.trim(), cashAllocated) > 0
      ? subtractDecimalStrings(amount.trim(), cashAllocated)
      : "0";

  const allocationsValid = enteredEntries.every((entry) => {
    const draft = entry.draft;
    if (!isValidMoneyAmount(draft.amount)) return false;
    if (compareDecimalStrings(draft.amount.trim(), entry.invoice.open_balance) > 0)
      return false;
    if (draft.source === "PARTY_CREDIT") {
      if (!draft.partyCreditId || !creditById.has(draft.partyCreditId)) return false;
      const drawn = creditDrawById.get(draft.partyCreditId) ?? "0";
      if (compareDecimalStrings(drawn, creditById.get(draft.partyCreditId)?.remaining_amount ?? "0") > 0)
        return false;
    }
    return true;
  });

  const checks = [
    { label: t("common.permission", "Permission"), value: canPost ? t("sales-invoicing.post", "Post") : t("common.denied", "Denied"), ok: canPost },
    { label: t("common.customer", "Customer"), value: customerId ? t("common.set", "Set") : t("common.not-set", "Not set"), ok: Boolean(customerId) },
    {
      label: t("common.payment-method", "Payment method"),
      value: paymentMethodId ? t("common.set", "Set") : t("common.not-set", "Not set"),
      ok: Boolean(paymentMethodId),
    },
    {
      label: t("common.amount", "Amount"),
      value: amountValid ? formatMoneyGBP(amount.trim()) : t("sales-invoicing.invalid", "Invalid"),
      ok: amountValid,
    },
    {
      label: t("sales-invoicing.bank-date", "Bank date"),
      value: documentDate || t("common.not-set", "Not set"),
      ok: /^\d{4}-\d{2}-\d{2}$/.test(documentDate),
    },
    {
      label: t("common.allocations", "Allocations"),
      value: allocationsValid && !cashOverAmount ? t("sales-invoicing.valid", "Valid") : t("sales-invoicing.invalid", "Invalid"),
      ok: allocationsValid && !cashOverAmount,
    },
    {
      label: t("sales-invoicing.prepayment-bound", "Prepayment bound"),
      value: isPrepayment
        ? t("sales-invoicing.prepayment-flagged", "Prepayment flagged")
        : overBound
          ? t("sales-invoicing.above-bound", "Above {bound}", { bound: formatMoneyGBP(bound) })
          : t("sales-invoicing.within-bound", "Within bound"),
      ok: !overBound,
    },
  ];
  const canSubmit = checks.every((check) => check.ok) && !posting;

  const creditOptionLabel = (creditId: string): string => {
    const credit = creditById.get(creditId);
    if (!credit) return "—";
    const origin = credit.source_payment_id
      ? (receiptNumberById.get(credit.source_payment_id) ??
        receiptNumberByListId.get(credit.source_payment_id) ??
        null)
      : null;
    return t(
      "sales-invoicing.remaining-amount-left-origin-created-at",
      "{remainingAmount} left{origin} · {createdAt}",
      { remainingAmount: formatMoneyGBP(credit.remaining_amount), origin: origin ? ` · ${t("sales-invoicing.from-origin", "From {origin}", { origin })}` : "", createdAt: credit.created_at.slice(0, 10) },
    );
  };

  const balanceToAllocate = amountValid
    ? formatMoneyGBP(remainder)
    : t("sales-invoicing.enter-receipt-amount", "Enter receipt amount");
  const openArDisplay = customerId
    ? invoicesQuery.isPending
      ? t("common.loading-2", "Loading…")
      : formatMoneyGBP(totalOpenAr)
    : t("common.select-customer", "Select customer");

  const autoAllocateOldestFirst = () => {
    if (!canPost || !amountValid || openInvoices.length === 0) {
      return;
    }
    const ordered = [...openInvoices].sort((a, b) => {
      const dateCompare = a.document_date.localeCompare(b.document_date);
      if (dateCompare !== 0) {
        return dateCompare;
      }
      return a.document_number.localeCompare(b.document_number);
    });
    let remaining = amount.trim();
    const nextDrafts: Record<string, DraftAllocation> = {};
    for (const invoice of ordered) {
      if (compareDecimalStrings(remaining, "0") <= 0) {
        break;
      }
      const rawAmountToApply =
        compareDecimalStrings(remaining, invoice.open_balance) >= 0
          ? invoice.open_balance
          : remaining;
      let amountToApply = normalizeMoney2dp(rawAmountToApply);
      if (compareDecimalStrings(amountToApply, rawAmountToApply) > 0) {
        amountToApply = normalizeDecimal(rawAmountToApply, 2);
      }
      if (
        !isValidMoneyAmount(amountToApply) ||
        compareDecimalStrings(amountToApply, invoice.open_balance) > 0
      ) {
        continue;
      }
      nextDrafts[invoice.id] = {
        amount: amountToApply,
        source: "CASH",
        partyCreditId: "",
      };
      remaining = subtractDecimalStrings(remaining, amountToApply);
    }
    setDrafts(nextDrafts);
    setFormError(null);
  };

  const handlePost = async () => {
    if (!canSubmit) return;
    setFormError(null);
    setPosting(true);
    try {
      const created = await createPaymentAndInvalidate(queryClient, {
        payment_type: "RECEIPT",
        customer_id: customerId,
        // Omitted when blank: server falls back to the customer default.
        ...(bankAccountId ? { bank_account_id: bankAccountId } : {}),
        payment_method_id: paymentMethodId,
        amount: amount.trim(),
        document_date: documentDate,
        is_prepayment: isPrepayment,
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        allocations: enteredEntries.map((entry) => ({
          sales_invoice_id: entry.invoice.id,
          amount: entry.draft.amount.trim(),
          ...(entry.draft.source === "PARTY_CREDIT"
            ? { party_credit_id: entry.draft.partyCreditId }
            : {}),
        })),
      });
      void navigate({
        to: "/sales/customer-receipts/$paymentId",
        params: { paymentId: created.data.id },
      });
    } catch (error) {
      setFormError(apiErrorMessage(error, t(
        "sales-invoicing.the-customer-receipt-could-not-be-posted",
        "The customer receipt could not be posted.",
      )));
    } finally {
      setPosting(false);
    }
  };

  return (
    <>
      <PageHeader
        documentRail
        title={t("sales-invoicing.new-customer-receipt", "New customer receipt")}
        subtitle={t(
          "sales-invoicing.posts-on-entry-dr-bank-cr-ar",
          "Posts on entry · Dr bank / Cr AR, allocations settle invoices",
        )}
        breadcrumbs={[
          { label: t("common.banking", "Banking") },
          { label: t("sales-invoicing.customer-receipts", "Customer receipts"), to: "/sales/customer-receipts" },
          { label: t("sales-invoicing.new-receipt", "New receipt") },
        ]}
        actions={
          <Link className="btn" to="/sales/customer-receipts">
            {t("common.cancel", "Cancel")}
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert" data-testid="receipt-form-error">
          {formError}
        </div>
      ) : null}
      {!canPost ? (
        <div className="error-state" role="alert">
          {t(
            "sales-invoicing.finance-receipt-post-is-required-to-post",
            "finance:receipt:post is required to post a customer receipt.",
          )}
        </div>
      ) : null}

      <Panel aria-labelledby="receipt-entry-meta-title">
        <PanelHead title={t("sales-invoicing.customer-receipt", "Customer receipt")} id="receipt-entry-meta-title" meta={t("common.entry", "Entry")} />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="receipt-customer">{t("sales-invoicing.customer", "Customer *")}</label>
            <Select
              id="receipt-customer"
              aria-label={t("common.customer", "Customer")}
              value={customerId}
              disabled={!canPost}
              onChange={(event) => {
                const nextCustomerId = event.target.value;
                setCustomerId(nextCustomerId);
                // Feature 13: pre-fill from the customer's default company
                // bank account; the user can override or clear it.
                const customer = (customersQuery.data?.data ?? []).find(
                  (row) => row.id === nextCustomerId,
                );
                setBankAccountId(customer?.default_bank_account_id ?? "");
                setDrafts({});
                setFormError(null);
              }}
            >
              <option value="">
                {customersQuery.isPending ? t("sales-invoicing.loading-customers", "Loading customers") : t("common.select-customer", "Select customer")}
              </option>
              {(customersQuery.data?.data ?? []).map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.code} · {customer.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="receipt-method">{t("sales-invoicing.payment-method", "Payment method *")}</label>
            <Select
              id="receipt-method"
              aria-label={t("common.payment-method", "Payment method")}
              value={paymentMethodId}
              disabled={!canPost}
              onChange={(event) => setPaymentMethodId(event.target.value)}
            >
              <option value="">
                {methodsQuery.isPending ? t("sales-invoicing.loading-methods", "Loading methods") : t("sales-invoicing.select-method", "Select method")}
              </option>
              {activeMethods.map((method) => (
                <option key={method.id} value={method.id}>
                  {method.code} · {method.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="receipt-bank-account">{t("common.bank-account", "Bank account")}</label>
            <Select
              id="receipt-bank-account"
              aria-label={t("common.bank-account", "Bank account")}
              data-testid="receipt-bank-account"
              value={bankAccountId}
              disabled={!canPost}
              onChange={(event) => setBankAccountId(event.target.value)}
            >
              <option value="">
                {bankAccountsQuery.isPending ? t("common.loading-bank-accounts", "Loading bank accounts") : t(
                  "sales-invoicing.fallback-customer-default-determination",
                  "Fallback (customer default / determination)",
                )}
              </option>
              {(bankAccountsQuery.data?.data ?? []).map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </Select>
            <p className="field-hint">
              {t(
                "sales-invoicing.pre-filled-from-the-customer-default-blank",
                "Pre-filled from the customer default; blank uses the server fallback",
              )}
            </p>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="receipt-amount">{t("sales-invoicing.amount-cash-received", "Amount, cash received *")}</label>
            <Input
              id="receipt-amount"
              aria-label={t("sales-invoicing.receipt-amount", "Receipt amount")}
              inputMode="decimal"
              style={{ textAlign: "right" }}
              value={amount}
              autoComplete="off"
              placeholder="0.00"
              disabled={!canPost}
              aria-invalid={amount.trim() !== "" && !amountValid ? true : undefined}
              onChange={(event) => setAmount(event.target.value)}
            />
            {amount.trim() !== "" && !amountValid ? (
              <p className="field-error">{t("sales-invoicing.amount-must-be-0-with-at-most", "Amount must be > 0 with at most 2 decimals")}</p>
            ) : overBound ? (
              <p className="field-error" data-testid="receipt-over-bound">
                {t(
                  "sales-invoicing.above-open-ar-total-open-ar-plus-held-credit",
                  "Above open AR {totalOpenAr} plus held credit {heldCreditTotal} — tick prepayment below to post it as customer credit",
                  { totalOpenAr: formatMoneyGBP(totalOpenAr), heldCreditTotal: formatMoneyGBP(heldCreditTotal) },
                )}
              </p>
            ) : (
              <p className="field-hint">
                {t(
                  "sales-invoicing.open-ar-total-open-ar-held-credit-held-credit-total",
                  "Open AR {totalOpenAr} · Held credit {heldCreditTotal}",
                  { totalOpenAr: formatMoneyGBP(totalOpenAr), heldCreditTotal: formatMoneyGBP(heldCreditTotal) },
                )}
              </p>
            )}
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="receipt-bank-date">{t("sales-invoicing.bank-date-2", "Bank date *")}</label>
            <Input
              id="receipt-bank-date"
              aria-label={t("sales-invoicing.bank-date", "Bank date")}
              type="date"
              value={documentDate}
              disabled={!canPost}
              onChange={(event) => setDocumentDate(event.target.value)}
            />
            <p className="field-hint">
              {t(
                "sales-invoicing.accounting-date-follows-the-cash-cutoff-on",
                "Accounting date follows the cash cutoff on posting; the bank date is preserved",
              )}
            </p>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="receipt-reference">{t("common.reference", "Reference")}</label>
            <Input
              id="receipt-reference"
              aria-label={t("sales-invoicing.receipt-reference", "Receipt reference")}
              autoComplete="off"
              maxLength={100}
              value={reference}
              placeholder={t("sales-invoicing.e-g-customer-remittance-12", "e.g. Customer remittance 12")}
              disabled={!canPost}
              onChange={(event) => setReference(event.target.value)}
            />
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">{t("sales-invoicing.prepayment", "Prepayment")}</span>
            <label className="check-control" htmlFor="receipt-prepayment">
              <input
                id="receipt-prepayment"
                type="checkbox"
                checked={isPrepayment}
                disabled={!canPost}
                onChange={(event) => setIsPrepayment(event.target.checked)}
              />
              <span>{isPrepayment ? t("common.on", "On") : t("common.off", "Off")}</span>
            </label>
            <p className="field-hint">
              {t(
                "sales-invoicing.on-this-receipt-may-exceed-open-ar",
                "On = this receipt may exceed open AR plus held credit and is held as customer credit on the account",
              )}
            </p>
          </div>
        </div>
        <PanelBody>
          <p className="doc-summary-note" data-testid="receipt-remainder-credit">
            {amountValid
              ? isPositiveDecimal(remainder) && compareDecimalStrings(remainder, "0") > 0
                ? t(
                  "sales-invoicing.cash-allocated-cash-allocated-of-amount-the-unallocated",
                  "Cash allocated {cashAllocated} of {amount}. The unallocated remainder {remainder} will be held as customer credit on the account — it is not applied until allocated to an invoice.",
                  { cashAllocated: formatMoneyGBP(cashAllocated), amount: formatMoneyGBP(amount.trim()), remainder: formatMoneyGBP(remainder) },
                )
                : t(
                  "sales-invoicing.cash-allocated-cash-allocated-of-amount-nothing-remains",
                  "Cash allocated {cashAllocated} of {amount}. Nothing remains unallocated.",
                  { cashAllocated: formatMoneyGBP(cashAllocated), amount: formatMoneyGBP(amount.trim()) },
                )
              : t(
                "sales-invoicing.enter-a-receipt-amount-then-allocate-it",
                "Enter a receipt amount, then allocate it below. Any unallocated cash remainder is held as customer credit on the account.",
              )}
          </p>
          {cashOverAmount ? (
            <p className="doc-summary-note" data-testid="receipt-cash-over">
              {t(
                "sales-invoicing.cash-allocations-cash-allocated-exceed-the-receipt-amount",
                "Cash allocations {cashAllocated} exceed the receipt amount {amount}.",
                { cashAllocated: formatMoneyGBP(cashAllocated), amount: formatMoneyGBP(amount.trim()) },
              )}
            </p>
          ) : null}
          {overBound ? (
            <p className="doc-summary-note" data-testid="receipt-prepayment-warning">
              {t(
                "sales-invoicing.this-amount-exceeds-open-ar-plus-held",
                "This amount exceeds open AR plus held credit ({bound}). Without the prepayment flag the server rejects it.",
                { bound: formatMoneyGBP(bound) },
              )}
            </p>
          ) : null}
        </PanelBody>
      </Panel>

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="receipt-entry-allocations-title">
            <PanelHead
              title={t("sales-invoicing.allocate-to-open-invoices", "Allocate to open invoices")}
              id="receipt-entry-allocations-title"
              meta={customerId ? t(
                "sales-invoicing.count-open-invoices",
                "{count} open invoices",
                { count: String(openInvoices.length).padStart(2, "0") },
              ) : t("sales-invoicing.no-customer-selected", "No customer selected")}
            />
            <div
              className="receipt-allocation-summary"
              data-testid="receipt-allocation-summary"
            >
              <div className="receipt-allocation-metric">
                <span className="doc-meta-label">{t("sales-invoicing.balance-to-allocate", "Balance to allocate")}</span>
                <strong data-testid="receipt-balance-to-allocate">
                  {balanceToAllocate}
                </strong>
              </div>
              <div className="receipt-allocation-metric">
                <span className="doc-meta-label">{t("sales-invoicing.open-ar", "Open AR")}</span>
                <strong data-testid="receipt-open-ar">{openArDisplay}</strong>
              </div>
            </div>
            {!customerId ? (
              <div className="empty-state">
                <strong>{t("sales-invoicing.no-customer-selected", "No customer selected")}</strong>
                {t(
                  "sales-invoicing.select-a-customer-to-see-their-open",
                  "Select a customer to see their open invoices and held credit.",
                )}
              </div>
            ) : invoicesQuery.isPending ? (
              <div className="empty-state">
                <strong>{t("sales-invoicing.loading-open-invoices-2", "Loading open invoices")}</strong>
                {t(
                  "sales-invoicing.reading-issued-and-partly-paid-invoices-with",
                  "Reading issued and partly paid invoices with open balances.",
                )}
              </div>
            ) : invoicesQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  {apiErrorMessage(invoicesQuery.error, t(
                    "sales-invoicing.the-customer-invoices-could-not-be-loaded",
                    "The customer invoices could not be loaded.",
                  ))}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void invoicesQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
                </div>
              </PanelBody>
            ) : openInvoices.length === 0 ? (
              <div className="empty-state">
                <strong>{t("common.no-open-invoices", "No open invoices")}</strong>
                {t(
                  "sales-invoicing.this-customer-has-no-issued-or-partly",
                  "This customer has no issued or partly paid invoices. A receipt now posts entirely as customer credit (tick prepayment if it exceeds any held credit row).",
                )}
              </div>
            ) : (
              <>
                <div
                  className="receipt-allocation-help"
                  data-testid="receipt-allocation-help"
                >
                  <p className="doc-summary-note">
                    {t(
                      "sales-invoicing.type-the-amount-to-settle-against-each",
                      "Type the amount to settle against each invoice in the allocate column, or use the button. Any unallocated remainder is held as customer credit.",
                    )}
                  </p>
                  <Button
                    size="sm"
                    data-testid="receipt-auto-allocate"
                    disabled={
                      !canPost ||
                      !amountValid ||
                      posting ||
                      openInvoices.length === 0
                    }
                    onClick={autoAllocateOldestFirst}
                  >
                    {t("sales-invoicing.auto-allocate-oldest-first", "Auto-allocate oldest first")}
                  </Button>
                </div>
                <div className="table-scroll">
                <table
                  className="data-table doc-table doc-edit-table receipt-allocation-table"
                  data-testid="receipt-allocation-table"
                >
                  <caption className="sr-only">
                    {t(
                      "sales-invoicing.open-sales-invoices-with-due-dates-open",
                      "Open sales invoices with due dates, open balances, allocation source and the amount to allocate now.",
                    )}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">{t("common.invoice", "Invoice #")}</th>
                      <th scope="col">{t("common.status", "Status")}</th>
                      <th scope="col">{t("common.due-date", "Due date")}</th>
                      <th scope="col" className="num">{t("common.open-balance", "Open balance")}</th>
                      <th scope="col">{t("common.source", "Source")}</th>
                      <th scope="col">{t("sales-invoicing.held-credit", "Held credit")}</th>
                      <th scope="col" className="num">{t("common.allocate", "Allocate")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {openInvoices.map((invoice, index) => {
                      const draft = draftFor(invoice.id);
                      const entered = draft.amount.trim() !== "";
                      const amountInvalid =
                        entered &&
                        (!isValidMoneyAmount(draft.amount) ||
                          compareDecimalStrings(draft.amount.trim(), invoice.open_balance) > 0);
                      const creditMissing =
                        entered &&
                        draft.source === "PARTY_CREDIT" &&
                        (!draft.partyCreditId || !creditById.has(draft.partyCreditId));
                      const creditOver =
                        entered &&
                        draft.source === "PARTY_CREDIT" &&
                        Boolean(draft.partyCreditId) &&
                        creditById.has(draft.partyCreditId) &&
                        compareDecimalStrings(
                          creditDrawById.get(draft.partyCreditId) ?? "0",
                          creditById.get(draft.partyCreditId)?.remaining_amount ?? "0",
                        ) > 0;
                      return (
                        <tr key={invoice.id}>
                          <td className="col-sku">
                            <Link
                              className="row-link"
                              to="/sales/sales-invoices/$salesInvoiceId"
                              params={{ salesInvoiceId: invoice.id }}
                            >
                              {invoice.document_number}
                            </Link>
                          </td>
                          <td>
                            <StatusPill tone={invoiceStatusTone(invoice.status)}>
                              {invoiceStatusLabel(invoice.status)}
                            </StatusPill>
                          </td>
                          <td>{invoice.due_date}</td>
                          <td className="num" data-testid={`receipt-open-balance-${index}`}>
                            {formatMoneyGBP(invoice.open_balance)}
                          </td>
                          <td>
                            <Select
                              id={`receipt-alloc-${index}-source`}
                              aria-label={t(
                                "sales-invoicing.allocation-source-for-document-number",
                                "Allocation source for {documentNumber}",
                                { documentNumber: invoice.document_number },
                              )}
                              value={draft.source}
                              disabled={!canPost}
                              onChange={(event) =>
                                updateDraft(invoice.id, {
                                  source: event.target.value as AllocationSource,
                                })
                              }
                            >
                              <option value="CASH">{t("common.cash", "Cash")}</option>
                              <option value="PARTY_CREDIT" disabled={openCredits.length === 0}>
                                {t("sales-invoicing.customer-credit", "Customer credit")}
                              </option>
                            </Select>
                          </td>
                          <td>
                            {draft.source === "PARTY_CREDIT" ? (
                              <Select
                                id={`receipt-alloc-${index}-credit`}
                                aria-label={t(
                                  "sales-invoicing.held-credit-row-for-document-number",
                                  "Held credit row for {documentNumber}",
                                  { documentNumber: invoice.document_number },
                                )}
                                value={draft.partyCreditId}
                                disabled={!canPost}
                                aria-invalid={creditMissing ? true : undefined}
                                onChange={(event) =>
                                  updateDraft(invoice.id, {
                                    partyCreditId: event.target.value,
                                  })
                                }
                              >
                                <option value="">
                                  {openCredits.length === 0 ? t("sales-invoicing.no-held-credit", "No held credit") : t("sales-invoicing.select-credit-row", "Select credit row")}
                                </option>
                                {openCredits.map((credit) => (
                                  <option key={credit.id} value={credit.id}>
                                    {creditOptionLabel(credit.id)}
                                  </option>
                                ))}
                              </Select>
                            ) : (
                              <span className="field-hint">{t("sales-invoicing.from-this-receipt", "From this receipt")}</span>
                            )}
                          </td>
                          <td className="num">
                            <Input
                              id={`receipt-alloc-${index}-amount`}
                              aria-label={t(
                                "sales-invoicing.allocation-amount-for-document-number",
                                "Allocation amount for {documentNumber}",
                                { documentNumber: invoice.document_number },
                              )}
                              inputMode="decimal"
                              style={{ textAlign: "right" }}
                              value={draft.amount}
                              autoComplete="off"
                              placeholder="0.00"
                              disabled={!canPost}
                              aria-invalid={amountInvalid ? true : undefined}
                              onChange={(event) =>
                                updateDraft(invoice.id, { amount: event.target.value })
                              }
                            />
                            {entered && amountInvalid ? (
                              <p className="field-error">
                                {t(
                                  "sales-invoicing.above-open-balance-open-balance",
                                  "Above open balance {openBalance}",
                                  { openBalance: formatMoneyGBP(invoice.open_balance) },
                                )}
                              </p>
                            ) : creditMissing ? (
                              <p className="field-error">{t("sales-invoicing.pick-a-held-credit-row", "Pick a held credit row")}</p>
                            ) : creditOver ? (
                              <p className="field-error">
                                {t(
                                  "sales-invoicing.above-that-credit-rows-remaining-balance",
                                  "Above that credit row's remaining balance",
                                )}
                              </p>
                            ) : (
                              <p className="field-hint">{t(
                                "sales-invoicing.open-open-balance",
                                "Open {openBalance}",
                                { openBalance: formatMoneyGBP(invoice.open_balance) },
                              )}</p>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              </>
            )}
            {customerId && openCredits.length > 0 ? (
              <PanelBody>
                <p className="doc-summary-note" data-testid="receipt-held-credits">
                  {t(
                    "sales-invoicing.held-customer-credit-credit",
                    "Held customer credit: {credit}",
                    { credit: openCredits.map((credit) => creditOptionLabel(credit.id)).join(" · ") },
                  )}
                </p>
              </PanelBody>
            ) : null}
          </Panel>
        </div>

        <aside className="rail" aria-label={t("sales-invoicing.receipt-checks", "Receipt checks")}>
          <Panel aria-labelledby="receipt-entry-checks-title">
            <PanelHead title={t("common.checks", "Checks")} id="receipt-entry-checks-title" meta={t("common.before-posting", "Before posting")} />
            <PanelBody>
              <ul className="checks-list">
                {checks.map((check) => (
                  <li key={check.label} className={check.ok ? "check-ok" : "check-warn"}>
                    <StatusDot tone={check.ok ? "bright" : "faint"} />
                    <span className="check-label">{check.label}</span>
                    <span className="check-value">{check.value}</span>
                  </li>
                ))}
              </ul>
              <p className="checks-note">
                {t(
                  "sales-invoicing.posting-debits-bank-and-credits-ar-in",
                  "Posting debits bank and credits AR in one journal. Allocated invoices move to partly paid or paid; any cash remainder is held as customer credit. A posted receipt cannot be edited — use reverse to correct it.",
                )}
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canSubmit}
                data-testid="receipt-post-submit"
                onClick={() => void handlePost()}
              >
                {posting ? t("common.action-posting", "Posting…") : t("sales-invoicing.post-receipt", "Post receipt")}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
