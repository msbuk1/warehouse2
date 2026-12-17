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
    { label: "PERMISSION", value: canCreate ? "CREATE" : "DENIED", ok: canCreate },
    {
      label: "SUPPLIER",
      value: supplierId ? "SET" : "NOT SET",
      ok: Boolean(supplierId),
    },
    {
      label: "PAYMENT METHOD",
      value: paymentMethodId ? "SET" : "NOT SET",
      ok: Boolean(paymentMethodId),
    },
    {
      label: "AMOUNT",
      value: amountValid ? formatMoneyGBP(amount.trim()) : "INVALID",
      ok: amountValid,
    },
    {
      label: "DOCUMENT DATE",
      value: documentDate || "NOT SET",
      ok: /^\d{4}-\d{2}-\d{2}$/.test(documentDate),
    },
    {
      label: "ALLOCATIONS",
      value: allocationsValid && !cashOverAmount ? "VALID" : "INVALID",
      ok: allocationsValid && !cashOverAmount,
    },
    {
      label: "PREPAYMENT BOUND",
      value: isPrepayment
        ? "PREPAYMENT FLAGGED"
        : overBound
          ? `ABOVE ${formatMoneyGBP(bound)}`
          : "WITHIN BOUND",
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
      showToast("SUPPLIER PAYMENT POSTED.");
      void navigate({
        to: "/purchasing/supplier-payments/$paymentId",
        params: { paymentId: created.data.id },
      });
    } catch (error) {
      setFormError(apiErrorMessage(error, "THE SUPPLIER PAYMENT COULD NOT BE POSTED."));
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
    return `${formatMoneyGBP(credit.remaining_amount)} LEFT${
      origin ? ` · FROM ${origin}` : ""
    } · ${credit.created_at.slice(0, 10)}`;
  };

  return (
    <>
      <PageHeader
        documentRail
        title="NEW SUPPLIER PAYMENT"
        subtitle="POSTS ON ENTRY · DR AP / CR BANK, ALLOCATIONS SETTLE INVOICES"
        breadcrumbs={[
          { label: "PURCHASING" },
          { label: "SUPPLIER PAYMENTS", to: "/purchasing/supplier-payments" },
          { label: "NEW PAYMENT" },
        ]}
        actions={
          <Link className="btn" to="/purchasing/supplier-payments">
            [ CANCEL ]
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert" data-testid="payment-form-error">
          [!] {formError}
        </div>
      ) : null}
      {!canCreate ? (
        <div className="error-state" role="alert">
          [!] purchasing:payment:create IS REQUIRED TO POST A SUPPLIER PAYMENT.
        </div>
      ) : null}

      <Panel aria-labelledby="payment-entry-meta-title">
        <PanelHead title="SUPPLIER PAYMENT" id="payment-entry-meta-title" meta="ENTRY" />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="payment-supplier">
              SUPPLIER *
            </label>
            <Select
              id="payment-supplier"
              aria-label="Supplier"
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
                {suppliersQuery.isPending ? "LOADING SUPPLIERS" : "SELECT SUPPLIER"}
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
              PAYMENT METHOD *
            </label>
            <Select
              id="payment-method"
              aria-label="Payment method"
              value={paymentMethodId}
              disabled={!canCreate}
              onChange={(event) => setPaymentMethodId(event.target.value)}
            >
              <option value="">
                {methodsQuery.isPending ? "LOADING METHODS" : "SELECT METHOD"}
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
              BANK ACCOUNT
            </label>
            <Select
              id="payment-bank-account"
              aria-label="Bank account"
              data-testid="payment-bank-account"
              value={bankAccountId}
              disabled={!canCreate}
              onChange={(event) => setBankAccountId(event.target.value)}
            >
              <option value="">
                {bankAccountsQuery.isPending
                  ? "LOADING BANK ACCOUNTS"
                  : "FALLBACK (SUPPLIER DEFAULT / DETERMINATION)"}
              </option>
              {(bankAccountsQuery.data?.data ?? []).map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </Select>
            <p className="field-hint">
              PRE-FILLED FROM THE SUPPLIER DEFAULT; BLANK USES THE SERVER FALLBACK
            </p>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="payment-amount">
              AMOUNT (CASH PAID) *
            </label>
            <Input
              id="payment-amount"
              aria-label="Payment amount"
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
              <p className="field-error">[!] AMOUNT MUST BE &gt; 0 WITH AT MOST 2 DECIMALS</p>
            ) : overBound ? (
              <p className="field-error" data-testid="payment-over-bound">
                [!] ABOVE OPEN AP {formatMoneyGBP(totalOpenAp)} PLUS HELD CREDIT{" "}
                {formatMoneyGBP(heldCreditTotal)} — TICK PREPAYMENT BELOW TO POST IT
                AS SUPPLIER CREDIT
              </p>
            ) : (
              <p className="field-hint">
                OPEN AP {formatMoneyGBP(totalOpenAp)} · HELD CREDIT{" "}
                {formatMoneyGBP(heldCreditTotal)}
              </p>
            )}
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="payment-document-date">
              BANK / DOCUMENT DATE *
            </label>
            <Input
              id="payment-document-date"
              aria-label="Bank document date"
              type="date"
              value={documentDate}
              disabled={!canCreate}
              onChange={(event) => setDocumentDate(event.target.value)}
            />
            <p className="field-hint">
              ACCOUNTING DATE FOLLOWS THE CASH CUTOFF ON POSTING; THE BANK DATE
              IS PRESERVED
            </p>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="payment-reference">
              REFERENCE
            </label>
            <Input
              id="payment-reference"
              aria-label="Payment reference"
              autoComplete="off"
              maxLength={100}
              value={reference}
              placeholder="E.G. BACS RUN 12"
              disabled={!canCreate}
              onChange={(event) => setReference(event.target.value)}
            />
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">PREPAYMENT</span>
            <label className="check-control" htmlFor="payment-prepayment">
              <input
                id="payment-prepayment"
                type="checkbox"
                checked={isPrepayment}
                disabled={!canCreate}
                onChange={(event) => setIsPrepayment(event.target.checked)}
              />
              <span>{isPrepayment ? "ON" : "OFF"}</span>
            </label>
            <p className="field-hint">
              ON = THIS PAYMENT MAY EXCEED OPEN AP PLUS HELD CREDIT AND IS HELD
              AS SUPPLIER CREDIT ON THE ACCOUNT
            </p>
          </div>
        </div>
        <PanelBody>
          <p className="doc-summary-note" data-testid="payment-remainder-credit">
            {amountValid
              ? isPositiveDecimal(remainder) && compareDecimalStrings(remainder, "0") > 0
                ? `CASH ALLOCATED ${formatMoneyGBP(cashAllocated)} OF ${formatMoneyGBP(amount.trim())}. THE UNALLOCATED REMAINDER ${formatMoneyGBP(remainder)} WILL BE HELD AS SUPPLIER CREDIT ON THE ACCOUNT — IT IS NOT EXPENSE UNTIL APPLIED TO AN INVOICE.`
                : `CASH ALLOCATED ${formatMoneyGBP(cashAllocated)} OF ${formatMoneyGBP(amount.trim())}. NOTHING REMAINS UNALLOCATED.`
              : "ENTER A PAYMENT AMOUNT, THEN ALLOCATE IT BELOW. ANY UNALLOCATED CASH REMAINDER IS HELD AS SUPPLIER CREDIT ON THE ACCOUNT."}
          </p>
          {cashOverAmount ? (
            <p className="doc-summary-note" data-testid="payment-cash-over">
              [!] CASH ALLOCATIONS {formatMoneyGBP(cashAllocated)} EXCEED THE
              PAYMENT AMOUNT {formatMoneyGBP(amount.trim())}.
            </p>
          ) : null}
          {overBound ? (
            <p className="doc-summary-note" data-testid="payment-prepayment-warning">
              [!] THIS AMOUNT EXCEEDS OPEN AP PLUS HELD CREDIT (
              {formatMoneyGBP(bound)}). WITHOUT THE PREPAYMENT FLAG THE SERVER
              REJECTS IT.
            </p>
          ) : null}
        </PanelBody>
      </Panel>

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="payment-entry-allocations-title">
            <PanelHead
              title="ALLOCATE TO OPEN INVOICES"
              id="payment-entry-allocations-title"
              meta={
                supplierId
                  ? `${String(openInvoices.length).padStart(2, "0")} OPEN INVOICES`
                  : "NO SUPPLIER SELECTED"
              }
            />
            {!supplierId ? (
              <div className="empty-state">
                <strong>NO SUPPLIER SELECTED</strong>
                SELECT A SUPPLIER TO SEE THEIR OPEN INVOICES AND HELD CREDIT.
              </div>
            ) : invoicesQuery.isPending || priorPaymentsQuery.isPending ? (
              <div className="empty-state">
                <strong>LOADING OPEN INVOICES</strong>
                READING RECORDED AND PARTLY PAID INVOICES WITH LIVE BALANCES.
              </div>
            ) : invoicesQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  [!]{" "}
                  {apiErrorMessage(
                    invoicesQuery.error,
                    "THE SUPPLIER INVOICES COULD NOT BE LOADED.",
                  )}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void invoicesQuery.refetch()}>[ RETRY ]</Button>
                </div>
              </PanelBody>
            ) : openInvoices.length === 0 ? (
              <div className="empty-state">
                <strong>NO OPEN INVOICES</strong>
                THIS SUPPLIER HAS NO RECORDED OR PARTLY PAID INVOICES. A PAYMENT
                NOW POSTS ENTIRELY AS SUPPLIER CREDIT (TICK PREPAYMENT IF IT
                EXCEEDS ANY HELD CREDIT ROW).
              </div>
            ) : (
              <div className="table-scroll">
                <table className="data-table doc-table doc-edit-table">
                  <caption className="sr-only">
                    Open supplier invoices with grand totals, amounts already
                    allocated, open balances, allocation source and the amount
                    to allocate now.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">INVOICE #</th>
                      <th scope="col">SUPPLIER REF</th>
                      <th scope="col">STATUS</th>
                      <th scope="col">DOCUMENT DATE</th>
                      <th scope="col" className="num">TOTAL</th>
                      <th scope="col" className="num">PAID SO FAR</th>
                      <th scope="col" className="num">OPEN BALANCE</th>
                      <th scope="col">SOURCE</th>
                      <th scope="col">HELD CREDIT</th>
                      <th scope="col" className="num">ALLOCATE</th>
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
                              aria-label={`Allocation source for ${invoice.document_number}`}
                              value={draft.source}
                              disabled={!canCreate}
                              onChange={(event) =>
                                updateDraft(invoice.id, {
                                  source: event.target.value as AllocationSource,
                                })
                              }
                            >
                              <option value="CASH">CASH</option>
                              <option value="PARTY_CREDIT" disabled={openCredits.length === 0}>
                                SUPPLIER CREDIT
                              </option>
                            </Select>
                          </td>
                          <td>
                            {draft.source === "PARTY_CREDIT" ? (
                              <Select
                                id={`payment-alloc-${index}-credit`}
                                aria-label={`Held credit row for ${invoice.document_number}`}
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
                                    ? "NO HELD CREDIT"
                                    : "SELECT CREDIT ROW"}
                                </option>
                                {openCredits.map((credit) => (
                                  <option key={credit.id} value={credit.id}>
                                    {creditOptionLabel(credit.id)}
                                  </option>
                                ))}
                              </Select>
                            ) : (
                              <span className="field-hint">FROM THIS PAYMENT</span>
                            )}
                          </td>
                          <td className="num">
                            <Input
                              id={`payment-alloc-${index}-amount`}
                              aria-label={`Allocation amount for ${invoice.document_number}`}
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
                                [!] ABOVE OPEN BALANCE {formatMoneyGBP(balance)}
                              </p>
                            ) : creditMissing ? (
                              <p className="field-error">[ ! ] PICK A HELD CREDIT ROW</p>
                            ) : creditOver ? (
                              <p className="field-error">
                                [!] ABOVE THAT CREDIT ROW&apos;S REMAINING BALANCE
                              </p>
                            ) : (
                              <p className="field-hint">
                                OPEN {formatMoneyGBP(balance)}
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
                  HELD SUPPLIER CREDIT:{" "}
                  {openCredits.map((credit) => creditOptionLabel(credit.id)).join(" · ")}
                </p>
              </PanelBody>
            ) : null}
          </Panel>
        </div>

        <aside className="rail" aria-label="Payment checks">
          <Panel aria-labelledby="payment-entry-checks-title">
            <PanelHead title="CHECKS" id="payment-entry-checks-title" meta="BEFORE POSTING" />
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
                POSTING DEBITS AP AND CREDITS BANK IN ONE JOURNAL. ALLOCATED
                INVOICES MOVE TO PARTLY PAID OR PAID; ANY CASH REMAINDER IS
                HELD AS SUPPLIER CREDIT. A POSTED PAYMENT CANNOT BE EDITED —
                USE REVERSE TO CORRECT IT.
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canPost}
                onClick={() => void handlePost()}
              >
                {posting ? "[ POSTING ... ]" : "[ POST PAYMENT ]"}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
