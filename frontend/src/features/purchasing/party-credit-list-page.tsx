import { useId, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  compareDecimalStrings,
  formatMoneyGBP,
} from "@/features/ledger/format";
import { suppliersQueryOptions } from "@/features/partners/queries";
import { t } from "@/lib/labels";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { invoiceStatusLabel, invoiceStatusTone } from "./invoice-constants";
import { purchaseInvoicesQueryOptions } from "./invoice-queries";
import type { PartyCreditOut } from "./payment-api";
import {
  CREDIT_PAGE_SIZE,
  CREDIT_STATUS_FILTER_OPTIONS,
  allocatedByInvoice,
  creditStatusTone,
  isValidMoneyAmount,
  openBalance,
} from "./payment-constants";
import {
  applyPartyCreditAndInvalidate,
  partyCreditsQueryOptions,
  paymentQueryOptions,
  paymentsQueryOptions,
} from "./payment-queries";

export interface PartyCreditListPageProps {
  canApply: boolean;
}

/**
 * Held supplier credit (feature 12, DEC-16/17): unapplied payment
 * remainders held on the supplier account. Allocate to invoice settles one open
 * invoice from a named credit row (no journal — the money already left
 * the bank when the credit was created). The credit payload carries no
 * application history lines, so applied amounts are shown as totals.
 */
export function PartyCreditListPage({ canApply }: PartyCreditListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [supplierInput, setSupplierInput] = useState("");
  const [statusInput, setStatusInput] = useState("");
  const [appliedSupplier, setAppliedSupplier] = useState("");
  const [appliedStatus, setAppliedStatus] = useState("");
  const [page, setPage] = useState(1);
  const [applyCredit, setApplyCredit] = useState<PartyCreditOut | null>(null);
  const [applyInvoiceId, setApplyInvoiceId] = useState("");
  const [applyAmount, setApplyAmount] = useState("");
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const applyTitleId = useId();
  const applyInvoiceSelectId = useId();
  const applyAmountId = useId();

  const query = useQuery(
    partyCreditsQueryOptions({
      page,
      pageSize: CREDIT_PAGE_SIZE,
      supplierId: appliedSupplier || undefined,
      status: appliedStatus || undefined,
    }),
  );
  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));
  const supplierById = useMemo(
    () => new Map((suppliersQuery.data?.data ?? []).map((row) => [row.id, row])),
    [suppliersQuery.data?.data],
  );
  // Origin payment numbers from the payments list (id -> document number).
  const paymentsListQuery = useQuery({
    ...paymentsQueryOptions({ pageSize: 100 }),
    retry: false,
  });
  const paymentNumberById = useMemo(
    () =>
      new Map(
        (paymentsListQuery.data?.data ?? []).map((row) => [row.id, row.document_number]),
      ),
    [paymentsListQuery.data?.data],
  );

  // Open invoices + live balances for the credit being applied.
  const applySupplierId = applyCredit?.supplier_id ?? "";
  const applyInvoicesQuery = useQuery({
    ...purchaseInvoicesQueryOptions({
      supplierId: applySupplierId || undefined,
      pageSize: 100,
    }),
    enabled: Boolean(applyCredit && applySupplierId),
    retry: false,
  });
  const applyOpenInvoices = useMemo(
    () =>
      (applyInvoicesQuery.data?.data ?? []).filter(
        (row) => row.status === "RECORDED" || row.status === "PARTIALLY_PAID",
      ),
    [applyInvoicesQuery.data?.data],
  );
  const applyPaymentsQuery = useQuery({
    ...paymentsQueryOptions({
      supplierId: applySupplierId || undefined,
      pageSize: 100,
    }),
    enabled: Boolean(applyCredit && applySupplierId),
    retry: false,
  });
  const applyPostedPaymentIds = useMemo(
    () =>
      (applyPaymentsQuery.data?.data ?? [])
        .filter((row) => row.status === "POSTED")
        .map((row) => row.id),
    [applyPaymentsQuery.data?.data],
  );
  const applyPaymentDetailQueries = useQueries({
    queries: applyPostedPaymentIds.map((id) => paymentQueryOptions(id)),
  });
  const applyAllocatedMap = useMemo(
    () =>
      allocatedByInvoice(
        applyPaymentDetailQueries
          .map((q) => q.data?.data)
          .filter((row): row is NonNullable<typeof row> => Boolean(row)),
      ),
    [applyPaymentDetailQueries],
  );
  const applyOpenBalance = (invoiceId: string, grandTotal: string): string =>
    openBalance(grandTotal, applyAllocatedMap.get(invoiceId) ?? "0");

  const selectedApplyInvoice = applyOpenInvoices.find(
    (row) => row.id === applyInvoiceId,
  );
  const applyBalance = selectedApplyInvoice
    ? applyOpenBalance(selectedApplyInvoice.id, selectedApplyInvoice.grand_total)
    : null;
  const applyAmountValid = isValidMoneyAmount(applyAmount);
  const applyOverCredit =
    applyAmountValid &&
    applyCredit !== null &&
    compareDecimalStrings(applyAmount.trim(), applyCredit.remaining_amount) > 0;
  const applyOverBalance =
    applyAmountValid &&
    applyBalance !== null &&
    compareDecimalStrings(applyAmount.trim(), applyBalance) > 0;
  const canApplySubmit =
    Boolean(applyCredit) &&
    Boolean(selectedApplyInvoice) &&
    applyAmountValid &&
    !applyOverCredit &&
    !applyOverBalance &&
    !applyBusy;

  const openApply = (credit: PartyCreditOut) => {
    setApplyCredit(credit);
    setApplyInvoiceId("");
    setApplyAmount("");
    setApplyError(null);
  };

  const handleApplyConfirm = async () => {
    if (!applyCredit || !canApplySubmit) return;
    setApplyBusy(true);
    setApplyError(null);
    try {
      const outcome = await applyPartyCreditAndInvalidate(queryClient, applyCredit.id, {
        purchase_invoice_id: applyInvoiceId,
        amount: applyAmount.trim(),
      });
      showToast(
        (outcome.data.purchase_invoice_id === applyInvoiceId ? t(
          "purchasing.cash-allocated-apply-amount-settled-the-invoice",
          "Cash allocated. {applyAmount} settled the invoice.",
          { applyAmount: formatMoneyGBP(applyAmount.trim()) },
        ) : t(
          "purchasing.cash-allocated-apply-amount-settled-an-invoice",
          "Cash allocated. {applyAmount} settled an invoice.",
          { applyAmount: formatMoneyGBP(applyAmount.trim()) },
        )),
      );
      setApplyCredit(null);
    } catch (error) {
      setApplyError(apiErrorMessage(error, t("purchasing.the-cash-could-not-be-allocated", "The cash could not be allocated.")));
    } finally {
      setApplyBusy(false);
    }
  };

  const columns: DataTableColumn<PartyCreditOut>[] = [
    {
      key: "supplier",
      header: t("common.supplier", "Supplier"),
      render: (row) => {
        const supplier = row.supplier_id ? supplierById.get(row.supplier_id) : undefined;
        return supplier ? `${supplier.code} · ${supplier.name}` : "—";
      },
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => <StatusPill tone={creditStatusTone(row.status)}>{row.status}</StatusPill>,
    },
    {
      key: "amount",
      header: t("purchasing.held", "Held"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
    {
      key: "applied",
      header: t("common.allocated", "Allocated"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.applied_amount),
    },
    {
      key: "remaining",
      header: t("purchasing.remaining", "Remaining"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.remaining_amount),
    },
    {
      key: "origin",
      header: t("purchasing.origin-payment", "Origin payment"),
      render: (row) => {
        if (!row.source_payment_id) return "—";
        const number = paymentNumberById.get(row.source_payment_id);
        return number ? (
          <Link
            className="row-link"
            to="/purchasing/supplier-payments/$paymentId"
            params={{ paymentId: row.source_payment_id }}
          >
            {number}
          </Link>
        ) : (
          "—"
        );
      },
    },
    {
      key: "created",
      header: t("common.created", "Created"),
      render: (row) => row.created_at.slice(0, 10),
    },
    {
      key: "actions",
      header: t("common.actions", "Actions"),
      render: (row) =>
        canApply && row.status === "OPEN" && compareDecimalStrings(row.remaining_amount, "0") > 0 ? (
          <button
            type="button"
            className="row-action"
            onClick={() => openApply(row)}
            aria-label={t(
              "purchasing.allocate-cash-of-remaining-amount",
              "Allocate cash of {remainingAmount}",
              { remainingAmount: formatMoneyGBP(row.remaining_amount) },
            )}
          >
            {t("purchasing.action-allocate", "Allocate")}
          </button>
        ) : (
          "—"
        ),
    },
  ];

  const filterActive = appliedSupplier !== "" || appliedStatus !== "";

  return (
    <>
      <PageHeader
        title={t("purchasing.supplier-cash-allocation", "Supplier cash allocation")}
        subtitle={t(
          "purchasing.purchase-to-pay-cash-held-on-supplier",
          "Purchase to pay · Cash held on supplier account until allocated",
        )}
        breadcrumbs={[{ label: t("common.banking", "Banking") }, { label: t("purchasing.supplier-cash-allocation", "Supplier cash allocation") }]}
      />
      <Panel aria-labelledby="credit-list-title">
        <PanelHead
          title={t("purchasing.supplier-cash-on-account", "Supplier cash on account")}
          id="credit-list-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("purchasing.supplier-cash-allocation-filters", "Supplier cash allocation filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setAppliedSupplier(supplierInput);
            setAppliedStatus(statusInput);
          }}
        >
          <div className="filter-field">
            <label htmlFor="credit-list-supplier">{t("common.supplier", "Supplier")}</label>
            <Select
              id="credit-list-supplier"
              aria-label={t("common.supplier", "Supplier")}
              value={supplierInput}
              onChange={(event) => setSupplierInput(event.target.value)}
            >
              <option value="">{t("common.all-suppliers", "All suppliers")}</option>
              {(suppliersQuery.data?.data ?? []).map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.code} · {supplier.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="credit-list-status">{t("common.status", "Status")}</label>
            <Select
              id="credit-list-status"
              aria-label={t("purchasing.cash-on-account-status", "Cash on account status")}
              value={statusInput}
              onChange={(event) => setStatusInput(event.target.value)}
            >
              {CREDIT_STATUS_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setSupplierInput("");
                setStatusInput("");
                setAppliedSupplier("");
                setAppliedStatus("");
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("purchasing.loading-supplier-cash-allocation", "Loading supplier cash allocation")}</strong>
            {t(
              "purchasing.reading-cash-held-on-supplier-accounts",
              "Reading cash held on supplier accounts.",
            )}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t(
                "purchasing.the-supplier-cash-allocation-could-not-be",
                "The supplier cash allocation could not be loaded.",
              ))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption={t(
              "purchasing.supplier-cash-held-on-account-with-held",
              "Supplier cash held on account, with held, allocated and remaining amounts, origin payment and status.",
            )}
            emptyTitle={filterActive ? t("purchasing.no-matching-cash-on-account", "No matching cash on account") : t("purchasing.no-cash-on-account", "No cash on account")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "purchasing.unallocated-payment-remainders-appear-here-as-cash",
                  "Unallocated payment remainders appear here as cash on account.",
                )
            }
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit={t("purchasing.supplier-cash-balances", "supplier cash balances")}
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <Dialog
        open={applyCredit !== null}
        onClose={() => {
          if (!applyBusy) {
            setApplyCredit(null);
            setApplyError(null);
          }
        }}
        aria-labelledby={applyTitleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("purchasing.allocate-cash", "Allocate cash")}</span>
            <h2 id={applyTitleId} className="dialog-title">
              {t("purchasing.allocate-supplier-cash", "Allocate supplier cash")}
            </h2>
            <p className="dialog-sub">
              {applyCredit
                ? t(
                  "purchasing.remaining-amount-remaining-applied-amount-already-allocated",
                  "{remainingAmount} remaining · {appliedAmount} already allocated",
                  { remainingAmount: formatMoneyGBP(applyCredit.remaining_amount), appliedAmount: formatMoneyGBP(applyCredit.applied_amount) },
                )
                : ""}
            </p>
            <p className="dialog-sub">
              {t(
                "purchasing.settles-the-chosen-open-invoice-from-this",
                "Settles the chosen open invoice from this cash on account. No journal posts — the cash left the bank when the payment was posted.",
              )}
            </p>
          </div>
          <IconButton
            label={t("purchasing.close-allocate-cash-dialog", "Close allocate cash dialog")}
            size="sm"
            onClick={() => {
              if (!applyBusy) setApplyCredit(null);
            }}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {applyError ? (
            <div className="error-state" role="alert">
              {applyError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={applyInvoiceSelectId}>{t("purchasing.target-invoice", "Target invoice *")}</label>
            <Select
              id={applyInvoiceSelectId}
              aria-label={t("purchasing.target-purchase-invoice", "Target purchase invoice")}
              value={applyInvoiceId}
              disabled={applyBusy}
              onChange={(event) => {
                setApplyInvoiceId(event.target.value);
                setApplyError(null);
              }}
            >
              <option value="">
                {applyInvoicesQuery.isPending
                  ? t("purchasing.loading-open-invoices", "Loading open invoices")
                  : t("purchasing.select-open-invoice", "Select open invoice")}
              </option>
              {applyOpenInvoices.map((invoice) => (
                <option key={invoice.id} value={invoice.id}>
                  {invoice.document_number} · {invoice.invoice_reference} ·{" "}
                  {t("purchasing.invoice-open-status", "{invoice} open · {status}", { invoice: formatMoneyGBP(
                    applyOpenBalance(invoice.id, invoice.grand_total),
                  ), status: invoiceStatusLabel(invoice.status) })}
                </option>
              ))}
            </Select>
            {selectedApplyInvoice ? (
              <p className="field-hint" data-testid="apply-credit-open-balance">
                {t(
                  "purchasing.open-balance-apply-balance-status",
                  "Open balance {applyBalance} · Status",
                  { applyBalance: formatMoneyGBP(applyBalance ?? "0") },
                )}{" "}
                <StatusPill tone={invoiceStatusTone(selectedApplyInvoice.status)}>
                  {invoiceStatusLabel(selectedApplyInvoice.status)}
                </StatusPill>
              </p>
            ) : applyCredit && applyOpenInvoices.length === 0 && !applyInvoicesQuery.isPending ? (
              <p className="field-error">{t("purchasing.no-open-invoices-for-this-supplier", "No open invoices for this supplier")}</p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor={applyAmountId}>{t("purchasing.amount-to-allocate", "Amount to allocate *")}</label>
            <Input
              id={applyAmountId}
              aria-label={t("purchasing.amount-to-allocate-2", "Amount to allocate")}
              inputMode="decimal"
              style={{ textAlign: "right" }}
              value={applyAmount}
              autoComplete="off"
              placeholder="0.00"
              disabled={applyBusy}
              aria-invalid={
                applyAmount.trim() !== "" &&
                (!applyAmountValid || applyOverCredit || applyOverBalance)
                  ? true
                  : undefined
              }
              onChange={(event) => setApplyAmount(event.target.value)}
            />
            {applyAmount.trim() !== "" && !applyAmountValid ? (
              <p className="field-error">{t("purchasing.amount-must-be-0-with-at-most", "Amount must be > 0 with at most 2 decimals")}</p>
            ) : applyOverCredit ? (
              <p className="field-error">
                {t(
                  "purchasing.above-the-cash-on-account-remaining-amount",
                  "Above the cash on account {remainingAmount}",
                  { remainingAmount: formatMoneyGBP(applyCredit?.remaining_amount ?? "0") },
                )}
              </p>
            ) : applyOverBalance ? (
              <p className="field-error">
                {t(
                  "purchasing.above-the-invoice-open-balance-apply-balance",
                  "Above the invoice open balance {applyBalance}",
                  { applyBalance: formatMoneyGBP(applyBalance ?? "0") },
                )}
              </p>
            ) : (
              <p className="field-hint">
                {t(
                  "purchasing.bounded-by-the-cash-on-account-and",
                  "Bounded by the cash on account and the invoice open balance",
                )}
              </p>
            )}
          </div>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => {
              setApplyCredit(null);
              setApplyError(null);
            }}
            disabled={applyBusy}
          >
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={!canApplySubmit}
            onClick={() => void handleApplyConfirm()}
          >
            {applyBusy ? t("common.action-allocating", "Allocating…") : t("purchasing.allocate-cash", "Allocate cash")}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
