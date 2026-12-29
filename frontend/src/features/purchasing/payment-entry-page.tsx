import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusDot } from "@/components/ui/status-dot";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  addDecimalStrings,
  compareDecimalStrings,
  formatMoneyGBP,
  isPositiveDecimal,
  sumDecimalStrings,
  todayISODate,
} from "@/features/ledger/format";
import { bankAccountsQueryOptions } from "@/features/banking/queries";
import { paymentMethodsQueryOptions, suppliersQueryOptions } from "@/features/partners/queries";
import { t } from "@/lib/labels";
import { apiErrorMessage } from "./errors";
import {
  invoiceStatusLabel,
  invoiceStatusTone,
} from "./invoice-constants";
import { purchaseInvoicesQueryOptions } from "./invoice-queries";
import {
  allocatedByInvoice,
  isValidMoneyAmount,
  openBalance,
} from "./payment-constants";
import type { PaymentAllocationRequest } from "./payment-api";
import {
  createPaymentAndInvalidate,
  partyCreditsQueryOptions,
  paymentQueryOptions,
  paymentsQueryOptions,
} from "./payment-queries";

export interface PaymentEntryPageProps {
  canCreate: boolean;
}

type AllocationSource = "CASH" | "PARTY_CREDIT";

interface DraftAllocation {
  amount: string;
  source: AllocationSource;
  partyCreditId: string;
}

interface PaymentCheck {
  label: string;
  value: string;
  ok: boolean;
}

/**
 * Payment entry and allocation workbench (feature 12): pick a supplier,
 * then allocate this payment's cash across their open invoices, or draw
 * a portion from a named held supplier-credit row. Bounds mirror the
 * server: per-invoice allocations never exceed the open balance (grand
 * total less live allocations — the invoice payload carries no paid
 * field, so live allocations are summed from payment details), cash
 * allocations never exceed the payment amount, credit draws never
 * exceed that credit row, and the payment amount itself must sit within
 * open AP plus held credit unless recorded as an explicit prepayment.
 * Any unallocated cash remainder is held as supplier credit (DEC-16).
 */
export function PaymentEntryPage({ canCreate }: PaymentEntryPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const [supplierId, setSupplierId] = useState("");
  const [bankAccountId, setBankAccountId] = useState("");
  const [paymentMethodId, setPaymentMethodId] = useState("");
  const [amount, setAmount] = useState("");
  const [documentDate, setDocumentDate] = useState(() => todayISODate());
  const [reference, setReference] = useState("");
  const [isPrepayment, setIsPrepayment] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, DraftAllocation>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);

  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));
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
    ...purchaseInvoicesQueryOptions({
      supplierId: supplierId || undefined,
      pageSize: 100,
    }),
    enabled: Boolean(supplierId),
  });
  const openInvoices = useMemo(
    () =>
      (invoicesQuery.data?.data ?? []).filter(
        (row) => row.status === "RECORDED" || row.status === "PARTIALLY_PAID",
      ),
    [invoicesQuery.data?.data],
  );

  // Live allocations per invoice, summed from this supplier's POSTED
  // payment details (REVERSED allocations never count).
  const priorPaymentsQuery = useQuery({
    ...paymentsQueryOptions({ supplierId: supplierId || undefined, pageSize: 100 }),
    enabled: Boolean(supplierId),
    retry: false,
  });
  const postedPaymentIds = useMemo(
    () =>
      (priorPaymentsQuery.data?.data ?? [])
        .filter((row) => row.status === "POSTED")
        .map((row) => row.id),
    [priorPaymentsQuery.data?.data],
  );
  const paymentDetailQueries = useQueries({
    queries: postedPaymentIds.map((id) => paymentQueryOptions(id)),
  });
  const priorPayments = useMemo(
    () =>
      paymentDetailQueries
        .map((query) => query.data?.data)
        .filter((row): row is NonNullable<typeof row> => Boolean(row)),
    [paymentDetailQueries],
  );
  const allocatedMap = useMemo(
    () => allocatedByInvoice(priorPayments),
    [priorPayments],
  );
  const paymentNumberById = useMemo(
    () => new Map(priorPayments.map((row) => [row.id, row.document_number])),
    [priorPayments],
  );

  const creditsQuery = useQuery({
    ...partyCreditsQueryOptions({
      supplierId: supplierId || undefined,
      status: "OPEN",
      pageSize: 100,
    }),
    enabled: Boolean(supplierId),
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

  const openBalances = useMemo(() => {
    const map = new Map<string, string>();
    for (const invoice of openInvoices) {
      map.set(
        invoice.id,
        openBalance(invoice.grand_total, allocatedMap.get(invoice.id) ?? "0"),
      );
    }
    return map;
  }, [allocatedMap, openInvoices]);

  const totalOpenAp = useMemo(
    () => sumDecimalStrings([...openBalances.values()]),
    [openBalances],
  );
  const heldCreditTotal = useMemo(
    () => sumDecimalStrings(openCredits.map((row) => row.remaining_amount)),
    [openCredits],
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
    // draftFor reads current drafts; openInvoices identity drives recompute.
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
      if (entry.draft.source !== "PARTY_CREDIT" || !entry.draft.partyCreditId) {
        continue;
      }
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

  const amountValid = isValidMoneyAmount(amount);
  const bound = addDecimalStrings(totalOpenAp, heldCreditTotal);
  const overBound =
    amountValid && !isPrepayment && compareDecimalStrings(amount.trim(), bound) > 0;
  const cashOverAmount =
    amountValid && compareDecimalStrings(cashAllocated, amount.trim()) > 0;
  const remainder =
    amountValid && compareDecimalStrings(amount.trim(), cashAllocated) > 0
      ? addDecimalStrings(amount.trim(), `-${cashAllocated.startsWith("-") ? cashAllocated.slice(1) : cashAllocated}`)
      : "0";

  const allocationsValid = enteredEntries.every((entry) => {
    const draft = entry.draft;
    if (!isValidMoneyAmount(draft.amount)) return false;
    if (
      compareDecimalStrings(
        draft.amount.trim(),
        openBalances.get(entry.invoice.id) ?? "0",
      ) > 0
    ) {
      return false;
    }
    if (draft.source === "PARTY_CREDIT") {
      if (!draft.partyCreditId || !creditById.has(draft.partyCreditId)) return false;
      const drawn = creditDrawById.get(draft.partyCreditId) ?? "0";
      const remaining = creditById.get(draft.partyCreditId)?.remaining_amount ?? "0";
      if (compareDecimalStrings(drawn, remaining) > 0) return false;
    }
    return true;
  });

  const checks: PaymentCheck[] = [
    { label: t("common.permission", "Permission"), value: canCreate ? t("common.create", "Create") : t("common.denied", "Denied"), ok: canCreate },
    {
      label: t("common.supplier", "Supplier"),
      value: supplierId ? t("common.set", "Set") : t("common.not-set", "Not set"),
      ok: Boolean(supplierId),
    },
    {
      label: t("common.payment-method", "Payment method"),
      value: paymentMethodId ? t("common.set", "Set") : t("common.not-set", "Not set"),
      ok: Boolean(paymentMethodId),
    },
    {
      label: t("common.amount", "Amount"),
      value: amountValid ? formatMoneyGBP(amount.trim()) : t("purchasing.invalid", "Invalid"),
      ok: amountValid,
    },
    {
      label: t("common.document-date", "Document date"),
      value: documentDate || t("common.not-set", "Not set"),
      ok: /^\d{4}-\d{2}-\d{2}$/.test(documentDate),
    },
    {
      label: t("common.allocations", "Allocations"),
      value: allocationsValid && !cashOverAmount ? t("purchasing.valid", "Valid") : t("purchasing.invalid", "Invalid"),
      ok: allocationsValid && !cashOverAmount,
    },
    {
      label: t("purchasing.prepayment-bound", "Prepayment bound"),
      value: isPrepayment
        ? t("purchasing.prepayment-flagged", "Prepayment flagged")
        : overBound
          ? t("purchasing.above-bound", "Above {bound}", { bound: formatMoneyGBP(bound) })
          : t("purchasing.within-bound", "Within bound"),
      ok: !overBound,
    },
  ];
  const canPost = checks.every((check) => check.ok) && !posting;

  const buildPayload = (): {
    supplier_id: string;
    bank_account_id?: string;
    payment_method_id: string;
    amount: string;
    document_date: string;
    is_prepayment: boolean;
    allocations: PaymentAllocationRequest[];
    reference?: string;
  } => ({
    supplier_id: supplierId,
    // Omitted when blank: the server falls back to the supplier default,
    // then the BANK determination default.
    ...(bankAccountId ? { bank_account_id: bankAccountId } : {}),
    payment_method_id: paymentMethodId,
    amount: amount.trim(),
    document_date: documentDate,
    is_prepayment: isPrepayment,
    ...(reference.trim() ? { reference: reference.trim() } : {}),
    allocations: enteredEntries.map((entry) => ({
      purchase_invoice_id: entry.invoice.id,
      amount: entry.draft.amount.trim(),
      ...(entry.draft.source === "PARTY_CREDIT"
        ? { party_credit_id: entry.draft.partyCreditId }
        : {}),
    })),
  });

  const handlePost = async () => {
    if (!canPost) return;
    setFormError(null);
    setPosting(true);
    try {
      const created = await createPaymentAndInvalidate(queryClient, buildPayload());
      showToast(t("purchasing.supplier-payment-posted", "Supplier payment posted."));
      void navigate({
        to: "/purchasing/supplier-payments/$paymentId",
        params: { paymentId: created.data.id },
      });
    } catch (error) {
      setFormError(apiErrorMessage(error, t(
        "purchasing.the-supplier-payment-could-not-be-posted",
        "The supplier payment could not be posted.",
      )));
    } finally {
      setPosting(false);
    }
  };

  const creditOptionLabel = (creditId: string): string => {
    const credit = creditById.get(creditId);
    if (!credit) return "—";
    const origin = credit.source_payment_id
      ? (paymentNumberById.get(credit.source_payment_id) ?? null)
      : null;
    return t(
      "purchasing.remaining-amount-left-origin-created-at",
      "{remainingAmount} left{origin} · {createdAt}",
      { remainingAmount: formatMoneyGBP(credit.remaining_amount), origin: origin ? ` · ${t("purchasing.from-origin", "From {origin}", { origin })}` : "", createdAt: credit.created_at.slice(0, 10) },
    );
  };

  return (
    <>
      <PageHeader
        documentRail
        title={t("purchasing.new-supplier-payment", "New supplier payment")}
        subtitle={t(
          "purchasing.posts-on-entry-dr-ap-cr-bank",
          "Posts on entry · Dr AP / Cr bank, allocations settle invoices",
        )}
        breadcrumbs={[
          { label: t("common.banking", "Banking") },
          { label: t("purchasing.supplier-payments", "Supplier payments"), to: "/purchasing/supplier-payments" },
          { label: t("purchasing.new-payment", "New payment") },
        ]}
        actions={
          <Link className="btn" to="/purchasing/supplier-payments">
            {t("common.cancel", "Cancel")}
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert" data-testid="payment-form-error">
          {formError}
        </div>
      ) : null}
      {!canCreate ? (
        <div className="error-state" role="alert">
          {t(
            "purchasing.purchasing-payment-create-is-required-to-post",
            "purchasing:payment:create is required to post a supplier payment.",
          )}
        </div>
      ) : null}

      <Panel aria-labelledby="payment-entry-meta-title">
        <PanelHead title={t("purchasing.supplier-payment", "Supplier payment")} id="payment-entry-meta-title" meta={t("common.entry", "Entry")} />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="payment-supplier">
              {t("purchasing.supplier-2", "Supplier *")}
            </label>
            <Select
              id="payment-supplier"
              aria-label={t("common.supplier", "Supplier")}
              value={supplierId}
              disabled={!canCreate}
              onChange={(event) => {
                const nextSupplierId = event.target.value;
                setSupplierId(nextSupplierId);
                // Feature 13: pre-fill from the supplier's default company
                // bank account; the user can override or clear it.
                const supplier = (suppliersQuery.data?.data ?? []).find(
                  (row) => row.id === nextSupplierId,
                );
                setBankAccountId(supplier?.default_bank_account_id ?? "");
                setDrafts({});
                setFormError(null);
              }}
            >
              <option value="">
                {suppliersQuery.isPending ? t("purchasing.loading-suppliers", "Loading suppliers") : t("common.select-supplier", "Select supplier")}
              </option>
              {(suppliersQuery.data?.data ?? []).map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.code} · {supplier.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="payment-method">
              {t("purchasing.payment-method", "Payment method *")}
            </label>
            <Select
              id="payment-method"
              aria-label={t("common.payment-method", "Payment method")}
              value={paymentMethodId}
              disabled={!canCreate}
              onChange={(event) => setPaymentMethodId(event.target.value)}
            >
              <option value="">
                {methodsQuery.isPending ? t("purchasing.loading-methods", "Loading methods") : t("purchasing.select-method", "Select method")}
              </option>
              {activeMethods.map((method) => (
                <option key={method.id} value={method.id}>
                  {method.code} · {method.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="payment-bank-account">
              {t("common.bank-account", "Bank account")}
            </label>
            <Select
              id="payment-bank-account"
              aria-label={t("common.bank-account", "Bank account")}
              data-testid="payment-bank-account"
              value={bankAccountId}
              disabled={!canCreate}
              onChange={(event) => setBankAccountId(event.target.value)}
            >
              <option value="">
                {bankAccountsQuery.isPending
                  ? t("common.loading-bank-accounts", "Loading bank accounts")
                  : t(
                    "purchasing.fallback-supplier-default-determination",
                    "Fallback (supplier default / determination)",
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
                "purchasing.pre-filled-from-the-supplier-default-blank",
                "Pre-filled from the supplier default; blank uses the server fallback",
              )}
            </p>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="payment-amount">
              {t("purchasing.amount-cash-paid", "Amount (cash paid) *")}
            </label>
            <Input
              id="payment-amount"
              aria-label={t("purchasing.payment-amount", "Payment amount")}
              inputMode="decimal"
              style={{ textAlign: "right" }}
              value={amount}
              autoComplete="off"
              placeholder="0.00"
              disabled={!canCreate}
              aria-invalid={amount.trim() !== "" && !amountValid ? true : undefined}
              onChange={(event) => setAmount(event.target.value)}
            />
            {amount.trim() !== "" && !amountValid ? (
              <p className="field-error">{t("purchasing.amount-must-be-0-with-at-most", "Amount must be > 0 with at most 2 decimals")}</p>
            ) : overBound ? (
              <p className="field-error" data-testid="payment-over-bound">
                {t(
                  "purchasing.above-open-ap-total-open-ap-plus-held-credit",
                  "Above open AP {totalOpenAp} plus held credit {heldCreditTotal} — tick prepayment below to post it as supplier credit",
                  { totalOpenAp: formatMoneyGBP(totalOpenAp), heldCreditTotal: formatMoneyGBP(heldCreditTotal) },
                )}
              </p>
            ) : (
              <p className="field-hint">
                {t(
                  "purchasing.open-ap-total-open-ap-held-credit-held-credit-total",
                  "Open AP {totalOpenAp} · Held credit {heldCreditTotal}",
                  { totalOpenAp: formatMoneyGBP(totalOpenAp), heldCreditTotal: formatMoneyGBP(heldCreditTotal) },
                )}
              </p>
            )}
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="payment-document-date">
              {t("purchasing.bank-document-date-2", "Bank / document date *")}
            </label>
            <Input
              id="payment-document-date"
              aria-label={t("purchasing.bank-document-date-3", "Bank document date")}
              type="date"
              value={documentDate}
              disabled={!canCreate}
              onChange={(event) => setDocumentDate(event.target.value)}
            />
            <p className="field-hint">
              {t(
                "purchasing.accounting-date-follows-the-cash-cutoff-on",
                "Accounting date follows the cash cutoff on posting; the bank date is preserved",
              )}
            </p>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="payment-reference">
              {t("common.reference", "Reference")}
            </label>
            <Input
              id="payment-reference"
              aria-label={t("purchasing.payment-reference", "Payment reference")}
              autoComplete="off"
              maxLength={100}
              value={reference}
              placeholder={t("purchasing.e-g-bacs-run-12", "e.g. BACS run 12")}
              disabled={!canCreate}
              onChange={(event) => setReference(event.target.value)}
            />
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">{t("purchasing.prepayment", "Prepayment")}</span>
            <label className="check-control" htmlFor="payment-prepayment">
              <input
                id="payment-prepayment"
                type="checkbox"
                checked={isPrepayment}
                disabled={!canCreate}
                onChange={(event) => setIsPrepayment(event.target.checked)}
              />
              <span>{isPrepayment ? t("common.on", "On") : t("common.off", "Off")}</span>
            </label>
            <p className="field-hint">
              {t(
                "purchasing.on-this-payment-may-exceed-open-ap",
                "On = this payment may exceed open AP plus held credit and is held as supplier credit on the account",
              )}
            </p>
          </div>
        </div>
        <PanelBody>
          <p className="doc-summary-note" data-testid="payment-remainder-credit">
            {amountValid
              ? isPositiveDecimal(remainder) && compareDecimalStrings(remainder, "0") > 0
                ? t(
                  "purchasing.cash-allocated-cash-allocated-of-amount-the-unallocated",
                  "Cash allocated {cashAllocated} of {amount}. The unallocated remainder {remainder} will be held as supplier credit on the account — it is not expense until applied to an invoice.",
                  { cashAllocated: formatMoneyGBP(cashAllocated), amount: formatMoneyGBP(amount.trim()), remainder: formatMoneyGBP(remainder) },
                )
                : t(
                  "purchasing.cash-allocated-cash-allocated-of-amount-nothing-remains",
                  "Cash allocated {cashAllocated} of {amount}. Nothing remains unallocated.",
                  { cashAllocated: formatMoneyGBP(cashAllocated), amount: formatMoneyGBP(amount.trim()) },
                )
              : t(
                "purchasing.enter-a-payment-amount-then-allocate-it",
                "Enter a payment amount, then allocate it below. Any unallocated cash remainder is held as supplier credit on the account.",
              )}
          </p>
          {cashOverAmount ? (
            <p className="doc-summary-note" data-testid="payment-cash-over">
              {t(
                "purchasing.cash-allocations-cash-allocated-exceed-the-payment-amount",
                "Cash allocations {cashAllocated} exceed the payment amount {amount}.",
                { cashAllocated: formatMoneyGBP(cashAllocated), amount: formatMoneyGBP(amount.trim()) },
              )}
            </p>
          ) : null}
          {overBound ? (
            <p className="doc-summary-note" data-testid="payment-prepayment-warning">
              {t(
                "purchasing.this-amount-exceeds-open-ap-plus-held",
                "This amount exceeds open AP plus held credit ({bound}). Without the prepayment flag the server rejects it.",
                { bound: formatMoneyGBP(bound) },
              )}
            </p>
          ) : null}
        </PanelBody>
      </Panel>

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="payment-entry-allocations-title">
            <PanelHead
              title={t("purchasing.allocate-to-open-invoices", "Allocate to open invoices")}
              id="payment-entry-allocations-title"
              meta={
                supplierId
                  ? t(
                    "purchasing.count-open-invoices",
                    "{count} open invoices",
                    { count: String(openInvoices.length).padStart(2, "0") },
                  )
                  : t("purchasing.no-supplier-selected", "No supplier selected")
              }
            />
            {!supplierId ? (
              <div className="empty-state">
                <strong>{t("purchasing.no-supplier-selected", "No supplier selected")}</strong>
                {t(
                  "purchasing.select-a-supplier-to-see-their-open",
                  "Select a supplier to see their open invoices and held credit.",
                )}
              </div>
            ) : invoicesQuery.isPending || priorPaymentsQuery.isPending ? (
              <div className="empty-state">
                <strong>{t("purchasing.loading-open-invoices", "Loading open invoices")}</strong>
                {t(
                  "purchasing.reading-recorded-and-partly-paid-invoices-with",
                  "Reading recorded and partly paid invoices with live balances.",
                )}
              </div>
            ) : invoicesQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  {apiErrorMessage(
                    invoicesQuery.error,
                    t(
                      "purchasing.the-supplier-invoices-could-not-be-loaded",
                      "The supplier invoices could not be loaded.",
                    ),
                  )}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void invoicesQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
                </div>
              </PanelBody>
            ) : openInvoices.length === 0 ? (
              <div className="empty-state">
                <strong>{t("common.no-open-invoices", "No open invoices")}</strong>
                {t(
                  "purchasing.this-supplier-has-no-recorded-or-partly",
                  "This supplier has no recorded or partly paid invoices. A payment now posts entirely as supplier credit (tick prepayment if it exceeds any held credit row).",
                )}
              </div>
            ) : (
              <div className="table-scroll">
                <table className="data-table doc-table doc-edit-table">
                  <caption className="sr-only">
                    {t(
                      "purchasing.open-supplier-invoices-with-grand-totals-amounts",
                      "Open supplier invoices with grand totals, amounts already allocated, open balances, allocation source and the amount to allocate now.",
                    )}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">{t("common.invoice", "Invoice #")}</th>
                      <th scope="col">{t("purchasing.supplier-ref", "Supplier ref")}</th>
                      <th scope="col">{t("common.status", "Status")}</th>
                      <th scope="col">{t("common.document-date", "Document date")}</th>
                      <th scope="col" className="num">{t("common.total", "Total")}</th>
                      <th scope="col" className="num">{t("purchasing.paid-so-far", "Paid so far")}</th>
                      <th scope="col" className="num">{t("common.open-balance", "Open balance")}</th>
                      <th scope="col">{t("common.source", "Source")}</th>
                      <th scope="col">{t("purchasing.held-credit", "Held credit")}</th>
                      <th scope="col" className="num">{t("common.allocate", "Allocate")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {openInvoices.map((invoice, index) => {
                      const draft = draftFor(invoice.id);
                      const paidSoFar = allocatedMap.get(invoice.id) ?? "0";
                      const balance = openBalances.get(invoice.id) ?? invoice.grand_total;
                      const entered = draft.amount.trim() !== "";
                      const amountInvalid =
                        entered &&
                        (!isValidMoneyAmount(draft.amount) ||
                          compareDecimalStrings(draft.amount.trim(), balance) > 0);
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
                              to="/purchasing/purchase-invoices/$purchaseInvoiceId"
                              params={{ purchaseInvoiceId: invoice.id }}
                            >
                              {invoice.document_number}
                            </Link>
                          </td>
                          <td>{invoice.invoice_reference}</td>
                          <td>
                            <StatusPill tone={invoiceStatusTone(invoice.status)}>
                              {invoiceStatusLabel(invoice.status)}
                            </StatusPill>
                          </td>
                          <td>{invoice.document_date}</td>
                          <td className="num">{formatMoneyGBP(invoice.grand_total)}</td>
                          <td className="num">{formatMoneyGBP(paidSoFar)}</td>
                          <td className="num" data-testid={`payment-open-balance-${index}`}>
                            {formatMoneyGBP(balance)}
                          </td>
                          <td>
                            <Select
                              id={`payment-alloc-${index}-source`}
                              aria-label={t(
                                "purchasing.allocation-source-for-document-number",
                                "Allocation source for {documentNumber}",
                                { documentNumber: invoice.document_number },
                              )}
                              value={draft.source}
                              disabled={!canCreate}
                              onChange={(event) =>
                                updateDraft(invoice.id, {
                                  source: event.target.value as AllocationSource,
                                })
                              }
                            >
                              <option value="CASH">{t("common.cash", "Cash")}</option>
                              <option value="PARTY_CREDIT" disabled={openCredits.length === 0}>
                                {t("purchasing.supplier-credit", "Supplier credit")}
                              </option>
                            </Select>
                          </td>
                          <td>
                            {draft.source === "PARTY_CREDIT" ? (
                              <Select
                                id={`payment-alloc-${index}-credit`}
                                aria-label={t(
                                  "purchasing.held-credit-row-for-document-number",
                                  "Held credit row for {documentNumber}",
                                  { documentNumber: invoice.document_number },
                                )}
                                value={draft.partyCreditId}
                                disabled={!canCreate}
                                aria-invalid={creditMissing ? true : undefined}
                                onChange={(event) =>
                                  updateDraft(invoice.id, {
                                    partyCreditId: event.target.value,
                                  })
                                }
                              >
                                <option value="">
                                  {openCredits.length === 0
                                    ? t("purchasing.no-held-credit", "No held credit")
                                    : t("purchasing.select-credit-row", "Select credit row")}
                                </option>
                                {openCredits.map((credit) => (
                                  <option key={credit.id} value={credit.id}>
                                    {creditOptionLabel(credit.id)}
                                  </option>
                                ))}
                              </Select>
                            ) : (
                              <span className="field-hint">{t("purchasing.from-this-payment", "From this payment")}</span>
                            )}
                          </td>
                          <td className="num">
                            <Input
                              id={`payment-alloc-${index}-amount`}
                              aria-label={t(
                                "purchasing.allocation-amount-for-document-number",
                                "Allocation amount for {documentNumber}",
                                { documentNumber: invoice.document_number },
                              )}
                              inputMode="decimal"
                              style={{ textAlign: "right" }}
                              value={draft.amount}
                              autoComplete="off"
                              placeholder="0.00"
                              disabled={!canCreate}
                              aria-invalid={amountInvalid ? true : undefined}
                              onChange={(event) =>
                                updateDraft(invoice.id, { amount: event.target.value })
                              }
                            />
                            {entered && amountInvalid ? (
                              <p className="field-error">
                                {t(
                                  "purchasing.above-open-balance-balance",
                                  "Above open balance {balance}",
                                  { balance: formatMoneyGBP(balance) },
                                )}
                              </p>
                            ) : creditMissing ? (
                              <p className="field-error">{t("purchasing.pick-a-held-credit-row", "Pick a held credit row")}</p>
                            ) : creditOver ? (
                              <p className="field-error">
                                {t(
                                  "purchasing.above-that-credit-rows-remaining-balance",
                                  "Above that credit row's remaining balance",
                                )}
                              </p>
                            ) : (
                              <p className="field-hint">
                                {t("purchasing.open-balance", "Open {balance}", { balance: formatMoneyGBP(balance) })}
                              </p>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {supplierId && openCredits.length > 0 ? (
              <PanelBody>
                <p className="doc-summary-note" data-testid="payment-held-credits">
                  {t(
                    "purchasing.held-supplier-credit-credit",
                    "Held supplier credit: {credit}",
                    { credit: openCredits.map((credit) => creditOptionLabel(credit.id)).join(" · ") },
                  )}
                </p>
              </PanelBody>
            ) : null}
          </Panel>
        </div>

        <aside className="rail" aria-label={t("purchasing.payment-checks", "Payment checks")}>
          <Panel aria-labelledby="payment-entry-checks-title">
            <PanelHead title={t("common.checks", "Checks")} id="payment-entry-checks-title" meta={t("common.before-posting", "Before posting")} />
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
                  "purchasing.posting-debits-ap-and-credits-bank-in",
                  "Posting debits AP and credits bank in one journal. Allocated invoices move to partly paid or paid; any cash remainder is held as supplier credit. A posted payment cannot be edited — use reverse to correct it.",
                )}
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canPost}
                onClick={() => void handlePost()}
              >
                {posting ? t("common.action-posting", "Posting…") : t("purchasing.post-payment", "Post payment")}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
