import { useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { formatMoneyGBP } from "@/features/ledger/format";
import { allAccountsQueryOptions } from "@/features/ledger/queries";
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
        title="AR AGING"
        subtitle="ACCOUNTS RECEIVABLE · OPEN BALANCES BY CONTROL ACCOUNT"
        breadcrumbs={[{ label: "SALES" }, { label: "AR AGING" }]}
      />
      {query.isPending ? (
        <div className="empty-state">
          <strong>LOADING AR AGING</strong>
          READING OPEN INVOICE BALANCES BY CONTROL ACCOUNT.
        </div>
      ) : query.isError ? (
        <Panel aria-labelledby="aging-load-error-title">
          <PanelHead title="AR AGING" id="aging-load-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!] {apiErrorMessage(query.error, "THE AR AGING REPORT COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
            </div>
          </PanelBody>
        </Panel>
      ) : !query.data || query.data.groups.length === 0 ? (
        <div className="empty-state" data-testid="aging-empty">
          <strong>NO OPEN BALANCES</strong>
          THERE ARE NO OPEN SALES INVOICE BALANCES TO AGE.
        </div>
      ) : (
        <>
          <p className="doc-summary-note" data-testid="aging-grand-total">
            GRAND TOTAL OPEN {formatMoneyGBP(query.data.grand_total_open)}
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
                  title={`AR CONTROL ${controlLabel}`}
                  id={`aging-${group.ar_control_account_id}`}
                  meta={`OPEN ${formatMoneyGBP(group.total_open)}`}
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
                        · OPEN {formatMoneyGBP(customer.total_open)}
                      </p>
                      <div className="table-scroll">
                        <table className="data-table">
                          <caption className="sr-only">
                            Open invoices for this customer in aging order.
                          </caption>
                          <thead>
                            <tr>
                              <th scope="col">INVOICE #</th>
                              <th scope="col">STATUS</th>
                              <th scope="col">DUE DATE</th>
                              <th scope="col" className="num">OPEN BALANCE</th>
                              <th scope="col">AGING</th>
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
                                    <StatusPill tone="warning">OVERDUE</StatusPill>
                                  ) : (
                                    <span className="field-hint">CURRENT</span>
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
