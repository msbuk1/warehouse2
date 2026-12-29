import { useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { formatMoneyGBP } from "@/features/ledger/format";
import { allAccountsQueryOptions } from "@/features/ledger/queries";
import { t } from "@/lib/labels";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { invoiceStatusLabel, invoiceStatusTone } from "./constants";
import { agingQueryOptions } from "./queries";

/**
 * AR aging (feature 17): open balances grouped server-side by the
 * snapshotted AR control account, then customer, then invoice.
 * VOID / WRITTEN_OFF / settled balances are already excluded by
 * the server; this screen only displays the payload.
 */
export function AgingPage() {
  const query = useQuery(agingQueryOptions());
  const accountsQuery = useQuery({ ...allAccountsQueryOptions({}), retry: false });
  const accountById = useMemo(
    () => new Map((accountsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [accountsQuery.data?.data],
  );

  return (
    <>
      <PageHeader
        title={t("sales-invoicing.ar-aging", "AR aging")}
        subtitle={t(
          "sales-invoicing.accounts-receivable-open-balances-by-control-account",
          "Accounts receivable · Open balances by control account",
        )}
        breadcrumbs={[{ label: t("common.sales", "Sales") }, { label: t("sales-invoicing.ar-aging", "AR aging") }]}
      />
      {query.isPending ? (
        <div className="empty-state">
          <strong>{t("sales-invoicing.loading-ar-aging", "Loading AR aging")}</strong>
          {t(
            "sales-invoicing.reading-open-invoice-balances-by-control-account",
            "Reading open invoice balances by control account.",
          )}
        </div>
      ) : query.isError ? (
        <Panel aria-labelledby="aging-load-error-title">
          <PanelHead title={t("sales-invoicing.ar-aging", "AR aging")} id="aging-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t(
                "sales-invoicing.the-ar-aging-report-could-not-be",
                "The AR aging report could not be loaded.",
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
        </Panel>
      ) : !query.data || query.data.groups.length === 0 ? (
        <div className="empty-state" data-testid="aging-empty">
          <strong>{t("sales-invoicing.no-open-balances", "No open balances")}</strong>
          {t(
            "sales-invoicing.there-are-no-open-sales-invoice-balances",
            "There are no open sales invoice balances to age.",
          )}
        </div>
      ) : (
        <>
          <p className="doc-summary-note" data-testid="aging-grand-total">
            {t(
              "sales-invoicing.grand-total-open-grand-total-open",
              "Grand total open {grandTotalOpen}",
              { grandTotalOpen: formatMoneyGBP(query.data.grand_total_open) },
            )}
          </p>
          {query.data.groups.map((group) => {
            const account = accountById.get(group.ar_control_account_id);
            const controlLabel = account
              ? `${account.code} · ${account.name}`
              : group.ar_control_account_code
                ? `${group.ar_control_account_code} · —`
                : "—";
            return (
              <Panel
                key={group.ar_control_account_id}
                aria-labelledby={`aging-${group.ar_control_account_id}`}
              >
                <PanelHead
                  title={t("sales-invoicing.ar-control-control-label", "AR control {controlLabel}", { controlLabel })}
                  id={`aging-${group.ar_control_account_id}`}
                  meta={t(
                    "sales-invoicing.open-total-open",
                    "Open {totalOpen}",
                    { totalOpen: formatMoneyGBP(group.total_open) },
                  )}
                />
                <PanelBody>
                  {group.customers.map((customer) => (
                    <div key={customer.customer_id} data-testid={`aging-customer-${customer.customer_id}`}>
                      <p className="doc-summary-note">
                        <strong>
                          {[customer.customer_code, customer.customer_name]
                            .filter(Boolean)
                            .join(" · ") || "—"}
                        </strong>{" "}
                        · {t(
                          "sales-invoicing.open-total-open",
                          "Open {totalOpen}",
                          { totalOpen: formatMoneyGBP(customer.total_open) },
                        )}
                      </p>
                      <div className="table-scroll">
                        <table className="data-table">
                          <caption className="sr-only">
                            {t(
                              "sales-invoicing.open-invoices-for-this-customer-in-aging",
                              "Open invoices for this customer in aging order.",
                            )}
                          </caption>
                          <thead>
                            <tr>
                              <th scope="col">{t("common.invoice", "Invoice #")}</th>
                              <th scope="col">{t("common.status", "Status")}</th>
                              <th scope="col">{t("common.due-date", "Due date")}</th>
                              <th scope="col" className="num">{t("common.open-balance", "Open balance")}</th>
                              <th scope="col">{t("sales-invoicing.aging", "Aging")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {customer.invoices.map((invoice) => (
                              <tr key={invoice.invoice_id}>
                                <td className="col-sku">
                                  <Link
                                    className="row-link"
                                    to="/sales/sales-invoices/$salesInvoiceId"
                                    params={{ salesInvoiceId: invoice.invoice_id }}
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
                                <td className="num">
                                  {formatMoneyGBP(invoice.open_balance)}
                                </td>
                                <td>
                                  {invoice.is_overdue ? (
                                    <StatusPill tone="warning">{t("common.overdue", "Overdue")}</StatusPill>
                                  ) : (
                                    <span className="field-hint">{t("common.current", "Current")}</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </PanelBody>
              </Panel>
            );
          })}
        </>
      )}
    </>
  );
}
