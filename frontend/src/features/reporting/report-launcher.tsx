import { Link } from "@tanstack/react-router";

import { PageHeader } from "@/components/layout/page-header";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";

export interface ReportLauncherProps {
  canFinancial: boolean;
  canOperational: boolean;
}

interface LauncherItem {
  key: string;
  label: string;
  detail: string;
  to:
    | "/reports/trial-balance"
    | "/reports/profit-loss"
    | "/reports/balance-sheet"
    | "/reports/aged-receivables"
    | "/reports/aged-payables"
    | "/reports/vat-return"
    | "/reports/inventory-valuation"
    | "/reports/stock-position"
    | "/reports/dormant-stock"
    | "/reports/purchase-order-status"
    | "/reports/sales-order-fulfilment"
    | "/reports/supplier-performance"
    | "/reports/sales-analysis"
    | "/reports/purchase-analysis";
}

const FINANCIAL_ITEMS: LauncherItem[] = [
  { key: "trial_balance", label: "TRIAL BALANCE", detail: "DEBIT / CREDIT BY ACCOUNT · POST-CLOSING OPTION", to: "/reports/trial-balance" },
  { key: "profit_loss", label: "PROFIT AND LOSS", detail: "INCOME AND EXPENSES FOR A PERIOD", to: "/reports/profit-loss" },
  { key: "balance_sheet", label: "BALANCE SHEET", detail: "ASSETS, LIABILITIES AND EQUITY AT A DATE", to: "/reports/balance-sheet" },
  { key: "aged_receivables", label: "AGED RECEIVABLES", detail: "CUSTOMER DEBT BY DUE-DATE BUCKET", to: "/reports/aged-receivables" },
  { key: "aged_payables", label: "AGED PAYABLES", detail: "SUPPLIER CREDIT BY DUE-DATE BUCKET", to: "/reports/aged-payables" },
  { key: "vat_return", label: "VAT RETURN", detail: "BOXES 1–9 · CSV FOR THE ACCOUNTANT", to: "/reports/vat-return" },
];

const OPERATIONAL_ITEMS: LauncherItem[] = [
  { key: "inventory_valuation", label: "INVENTORY VALUATION", detail: "ON HAND × WAC BY LOCATION", to: "/reports/inventory-valuation" },
  { key: "stock_position", label: "STOCK POSITION", detail: "ALLOCATED, AVAILABLE, ON ORDER, PROJECTED", to: "/reports/stock-position" },
  { key: "dormant_stock", label: "DORMANT STOCK", detail: "NO MOVEMENT INSIDE THE WINDOW", to: "/reports/dormant-stock" },
  { key: "purchase_order_status", label: "PURCHASE ORDER STATUS", detail: "OPEN QUANTITIES AND RECEIVED %", to: "/reports/purchase-order-status" },
  { key: "sales_order_fulfilment", label: "SALES ORDER FULFILMENT", detail: "ALLOCATED, FULFILLED AND BACKORDERED", to: "/reports/sales-order-fulfilment" },
  { key: "supplier_performance", label: "SUPPLIER PERFORMANCE", detail: "FILL, ON-TIME, VARIANCE, RETURNS", to: "/reports/supplier-performance" },
  { key: "sales_analysis", label: "SALES ANALYSIS", detail: "NET REVENUE BY CUSTOMER OR PRODUCT", to: "/reports/sales-analysis" },
  { key: "purchase_analysis", label: "PURCHASE ANALYSIS", detail: "NET AMOUNT BY SUPPLIER OR PRODUCT", to: "/reports/purchase-analysis" },
];

function ReportGroupPanel({
  title,
  meta,
  items,
  testIdPrefix,
}: {
  title: string;
  meta: string;
  items: LauncherItem[];
  testIdPrefix: string;
}) {
  return (
    <Panel aria-labelledby={`${testIdPrefix}-title`}>
      <PanelHead title={title} id={`${testIdPrefix}-title`} meta={meta} />
      <PanelBody>
        <ul className="report-launch-list">
          {items.map((item) => (
            <li key={item.key}>
              <Link
                className="report-launch-link"
                to={item.to}
                data-testid={`${testIdPrefix}-link-${item.key}`}
              >
                <span className="report-launch-label">{item.label}</span>
                <span className="cell-sub">{item.detail}</span>
              </Link>
            </li>
          ))}
        </ul>
      </PanelBody>
    </Panel>
  );
}

/**
 * Report launcher. Groups the session cannot view are hidden entirely;
 * a session with reports:view alone sees the hint instead of links.
 */
export function ReportLauncher({ canFinancial, canOperational }: ReportLauncherProps) {
  return (
    <>
      <PageHeader
        title="REPORTS"
        subtitle="FINANCIAL AND OPERATIONAL REPORTS FROM POSTED RECORDS"
        breadcrumbs={[{ label: "REPORTS" }]}
      />
      {canFinancial ? (
        <ReportGroupPanel
          title="FINANCIAL REPORTS"
          meta="AUDITED RUNS"
          items={FINANCIAL_ITEMS}
          testIdPrefix="financial"
        />
      ) : null}
      {canOperational ? (
        <ReportGroupPanel
          title="OPERATIONAL REPORTS"
          meta="READ ONLY"
          items={OPERATIONAL_ITEMS}
          testIdPrefix="operational"
        />
      ) : null}
      {!canFinancial && !canOperational ? (
        <div className="empty-state" data-testid="reports-launcher-hint">
          <strong>NO REPORT GROUPS PERMITTED</strong>
          ASK FOR reports:financial:view OR reports:operational:view TO OPEN
          THE REPORT PAGES. reports:view ALONE OPENS THIS LAUNCHER.
        </div>
      ) : null}
    </>
  );
}
