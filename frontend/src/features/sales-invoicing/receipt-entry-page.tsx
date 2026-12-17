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
    { label: "PERMISSION", value: canPost ? "POST" : "DENIED", ok: canPost },
    { label: "CUSTOMER", value: customerId ? "SET" : "NOT SET", ok: Boolean(customerId) },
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
      label: "BANK DATE",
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
  const canSubmit = checks.every((check) => check.ok) && !posting;

  const creditOptionLabel = (creditId: string): string => {
    const credit = creditById.get(creditId);
    if (!credit) return "—";
    const origin = credit.source_payment_id
      ? (receiptNumberById.get(credit.source_payment_id) ??
        receiptNumberByListId.get(credit.source_payment_id) ??
        null)
      : null;
    return `${formatMoneyGBP(credit.remaining_amount)} LEFT${
      origin ? ` · FROM ${origin}` : ""
    } · ${credit.created_at.slice(0, 10)}`;
  };

  const balanceToAllocate = amountValid
    ? formatMoneyGBP(remainder)
    : "ENTER RECEIPT AMOUNT";
  const openArDisplay = customerId
    ? invoicesQuery.isPending
      ? "LOADING..."
      : formatMoneyGBP(totalOpenAr)
    : "SELECT CUSTOMER";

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
      setFormError(apiErrorMessage(error, "THE CUSTOMER RECEIPT COULD NOT BE POSTED."));
    } finally {
      setPosting(false);
    }
  };

  return (
    <>
      <PageHeader
        documentRail
        title="NEW CUSTOMER RECEIPT"
        subtitle="POSTS ON ENTRY · DR BANK / CR AR, ALLOCATIONS SETTLE INVOICES"
        breadcrumbs={[
          { label: "BANKING" },
          { label: "CUSTOMER RECEIPTS", to: "/sales/customer-receipts" },
          { label: "NEW RECEIPT" },
        ]}
        actions={
          <Link className="btn" to="/sales/customer-receipts">
            [ CANCEL ]
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert" data-testid="receipt-form-error">
          [!] {formError}
        </div>
      ) : null}
      {!canPost ? (
        <div className="error-state" role="alert">
          [!] finance:receipt:post IS REQUIRED TO POST A CUSTOMER RECEIPT.
        </div>
      ) : null}

      <Panel aria-labelledby="receipt-entry-meta-title">
        <PanelHead title="CUSTOMER RECEIPT" id="receipt-entry-meta-title" meta="ENTRY" />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="receipt-customer">CUSTOMER *</label>
            <Select
              id="receipt-customer"
              aria-label="Customer"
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
                {customersQuery.isPending ? "LOADING CUSTOMERS" : "SELECT CUSTOMER"}
              </option>
              {(customersQuery.data?.data ?? []).map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.code} · {customer.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="receipt-method">PAYMENT METHOD *</label>
            <Select
              id="receipt-method"
              aria-label="Payment method"
              value={paymentMethodId}
              disabled={!canPost}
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
            <label className="doc-meta-label" htmlFor="receipt-bank-account">BANK ACCOUNT</label>
            <Select
              id="receipt-bank-account"
              aria-label="Bank account"
              data-testid="receipt-bank-account"
              value={bankAccountId}
              disabled={!canPost}
              onChange={(event) => setBankAccountId(event.target.value)}
            >
              <option value="">
                {bankAccountsQuery.isPending ? "LOADING BANK ACCOUNTS" : "FALLBACK (CUSTOMER DEFAULT / DETERMINATION)"}
              </option>
              {(bankAccountsQuery.data?.data ?? []).map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </Select>
            <p className="field-hint">
              PRE-FILLED FROM THE CUSTOMER DEFAULT; BLANK USES THE SERVER FALLBACK
            </p>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="receipt-amount">AMOUNT (CASH RECEIVED) *</label>
            <Input
              id="receipt-amount"
              aria-label="Receipt amount"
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
              <p className="field-error">[!] AMOUNT MUST BE &gt; 0 WITH AT MOST 2 DECIMALS</p>
            ) : overBound ? (
              <p className="field-error" data-testid="receipt-over-bound">
                [!] ABOVE OPEN AR {formatMoneyGBP(totalOpenAr)} PLUS HELD CREDIT{" "}
                {formatMoneyGBP(heldCreditTotal)} — TICK PREPAYMENT BELOW TO POST IT AS
                CUSTOMER CREDIT
              </p>
            ) : (
              <p className="field-hint">
                OPEN AR {formatMoneyGBP(totalOpenAr)} · HELD CREDIT{" "}
                {formatMoneyGBP(heldCreditTotal)}
              </p>
            )}
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="receipt-bank-date">BANK DATE *</label>
            <Input
              id="receipt-bank-date"
              aria-label="Bank date"
              type="date"
              value={documentDate}
              disabled={!canPost}
              onChange={(event) => setDocumentDate(event.target.value)}
            />
            <p className="field-hint">
              ACCOUNTING DATE FOLLOWS THE CASH CUTOFF ON POSTING; THE BANK
              DATE IS PRESERVED
            </p>
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="receipt-reference">REFERENCE</label>
            <Input
              id="receipt-reference"
              aria-label="Receipt reference"
              autoComplete="off"
              maxLength={100}
              value={reference}
              placeholder="E.G. CUSTOMER REMITTANCE 12"
              disabled={!canPost}
              onChange={(event) => setReference(event.target.value)}
            />
          </div>
          <div className="doc-meta-cell">
            <span className="doc-meta-label">PREPAYMENT</span>
            <label className="check-control" htmlFor="receipt-prepayment">
              <input
                id="receipt-prepayment"
                type="checkbox"
                checked={isPrepayment}
                disabled={!canPost}
                onChange={(event) => setIsPrepayment(event.target.checked)}
              />
              <span>{isPrepayment ? "ON" : "OFF"}</span>
            </label>
            <p className="field-hint">
              ON = THIS RECEIPT MAY EXCEED OPEN AR PLUS HELD CREDIT AND IS HELD
              AS CUSTOMER CREDIT ON THE ACCOUNT
            </p>
          </div>
        </div>
        <PanelBody>
          <p className="doc-summary-note" data-testid="receipt-remainder-credit">
            {amountValid
              ? isPositiveDecimal(remainder) && compareDecimalStrings(remainder, "0") > 0
                ? `CASH ALLOCATED ${formatMoneyGBP(cashAllocated)} OF ${formatMoneyGBP(amount.trim())}. THE UNALLOCATED REMAINDER ${formatMoneyGBP(remainder)} WILL BE HELD AS CUSTOMER CREDIT ON THE ACCOUNT — IT IS NOT APPLIED UNTIL ALLOCATED TO AN INVOICE.`
                : `CASH ALLOCATED ${formatMoneyGBP(cashAllocated)} OF ${formatMoneyGBP(amount.trim())}. NOTHING REMAINS UNALLOCATED.`
              : "ENTER A RECEIPT AMOUNT, THEN ALLOCATE IT BELOW. ANY UNALLOCATED CASH REMAINDER IS HELD AS CUSTOMER CREDIT ON THE ACCOUNT."}
          </p>
          {cashOverAmount ? (
            <p className="doc-summary-note" data-testid="receipt-cash-over">
              [!] CASH ALLOCATIONS {formatMoneyGBP(cashAllocated)} EXCEED THE
              RECEIPT AMOUNT {formatMoneyGBP(amount.trim())}.
            </p>
          ) : null}
          {overBound ? (
            <p className="doc-summary-note" data-testid="receipt-prepayment-warning">
              [!] THIS AMOUNT EXCEEDS OPEN AR PLUS HELD CREDIT (
              {formatMoneyGBP(bound)}). WITHOUT THE PREPAYMENT FLAG THE SERVER
              REJECTS IT.
            </p>
          ) : null}
        </PanelBody>
      </Panel>

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="receipt-entry-allocations-title">
            <PanelHead
              title="ALLOCATE TO OPEN INVOICES"
              id="receipt-entry-allocations-title"
              meta={customerId ? `${String(openInvoices.length).padStart(2, "0")} OPEN INVOICES` : "NO CUSTOMER SELECTED"}
            />
            <div
              className="receipt-allocation-summary"
              data-testid="receipt-allocation-summary"
            >
              <div className="receipt-allocation-metric">
                <span className="doc-meta-label">BALANCE TO ALLOCATE</span>
                <strong data-testid="receipt-balance-to-allocate">
                  {balanceToAllocate}
                </strong>
              </div>
              <div className="receipt-allocation-metric">
                <span className="doc-meta-label">OPEN AR</span>
                <strong data-testid="receipt-open-ar">{openArDisplay}</strong>
              </div>
            </div>
            {!customerId ? (
              <div className="empty-state">
                <strong>NO CUSTOMER SELECTED</strong>
                SELECT A CUSTOMER TO SEE THEIR OPEN INVOICES AND HELD CREDIT.
              </div>
            ) : invoicesQuery.isPending ? (
              <div className="empty-state">
                <strong>LOADING OPEN INVOICES</strong>
                READING ISSUED AND PARTLY PAID INVOICES WITH OPEN BALANCES.
              </div>
            ) : invoicesQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  [!] {apiErrorMessage(invoicesQuery.error, "THE CUSTOMER INVOICES COULD NOT BE LOADED.")}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void invoicesQuery.refetch()}>[ RETRY ]</Button>
                </div>
              </PanelBody>
            ) : openInvoices.length === 0 ? (
              <div className="empty-state">
                <strong>NO OPEN INVOICES</strong>
                THIS CUSTOMER HAS NO ISSUED OR PARTLY PAID INVOICES. A RECEIPT
                NOW POSTS ENTIRELY AS CUSTOMER CREDIT (TICK PREPAYMENT IF IT
                EXCEEDS ANY HELD CREDIT ROW).
              </div>
            ) : (
              <>
                <div
                  className="receipt-allocation-help"
                  data-testid="receipt-allocation-help"
                >
                  <p className="doc-summary-note">
                    TYPE THE AMOUNT TO SETTLE AGAINST EACH INVOICE IN THE
                    ALLOCATE COLUMN, OR USE THE BUTTON. ANY UNALLOCATED
                    REMAINDER IS HELD AS CUSTOMER CREDIT.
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
                    [ AUTO-ALLOCATE OLDEST FIRST ]
                  </Button>
                </div>
                <div className="table-scroll">
                <table
                  className="data-table doc-table doc-edit-table receipt-allocation-table"
                  data-testid="receipt-allocation-table"
                >
                  <caption className="sr-only">
                    Open sales invoices with due dates, open balances,
                    allocation source and the amount to allocate now.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">INVOICE #</th>
                      <th scope="col">STATUS</th>
                      <th scope="col">DUE DATE</th>
                      <th scope="col" className="num">OPEN BALANCE</th>
                      <th scope="col">SOURCE</th>
                      <th scope="col">HELD CREDIT</th>
                      <th scope="col" className="num">ALLOCATE</th>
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
                              aria-label={`Allocation source for ${invoice.document_number}`}
                              value={draft.source}
                              disabled={!canPost}
                              onChange={(event) =>
                                updateDraft(invoice.id, {
                                  source: event.target.value as AllocationSource,
                                })
                              }
                            >
                              <option value="CASH">CASH</option>
                              <option value="PARTY_CREDIT" disabled={openCredits.length === 0}>
                                CUSTOMER CREDIT
                              </option>
                            </Select>
                          </td>
                          <td>
                            {draft.source === "PARTY_CREDIT" ? (
                              <Select
                                id={`receipt-alloc-${index}-credit`}
                                aria-label={`Held credit row for ${invoice.document_number}`}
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
                                  {openCredits.length === 0 ? "NO HELD CREDIT" : "SELECT CREDIT ROW"}
                                </option>
                                {openCredits.map((credit) => (
                                  <option key={credit.id} value={credit.id}>
                                    {creditOptionLabel(credit.id)}
                                  </option>
                                ))}
                              </Select>
                            ) : (
                              <span className="field-hint">FROM THIS RECEIPT</span>
                            )}
                          </td>
                          <td className="num">
                            <Input
                              id={`receipt-alloc-${index}-amount`}
                              aria-label={`Allocation amount for ${invoice.document_number}`}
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
                                [!] ABOVE OPEN BALANCE {formatMoneyGBP(invoice.open_balance)}
                              </p>
                            ) : creditMissing ? (
                              <p className="field-error">[ ! ] PICK A HELD CREDIT ROW</p>
                            ) : creditOver ? (
                              <p className="field-error">
                                [!] ABOVE THAT CREDIT ROW&apos;S REMAINING BALANCE
                              </p>
                            ) : (
                              <p className="field-hint">OPEN {formatMoneyGBP(invoice.open_balance)}</p>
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
                  HELD CUSTOMER CREDIT:{" "}
                  {openCredits.map((credit) => creditOptionLabel(credit.id)).join(" · ")}
                </p>
              </PanelBody>
            ) : null}
          </Panel>
        </div>

        <aside className="rail" aria-label="Receipt checks">
          <Panel aria-labelledby="receipt-entry-checks-title">
            <PanelHead title="CHECKS" id="receipt-entry-checks-title" meta="BEFORE POSTING" />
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
                POSTING DEBITS BANK AND CREDITS AR IN ONE JOURNAL. ALLOCATED
                INVOICES MOVE TO PARTLY PAID OR PAID; ANY CASH REMAINDER IS
                HELD AS CUSTOMER CREDIT. A POSTED RECEIPT CANNOT BE EDITED —
                USE REVERSE TO CORRECT IT.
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
                {posting ? "[ POSTING ... ]" : "[ POST RECEIPT ]"}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
