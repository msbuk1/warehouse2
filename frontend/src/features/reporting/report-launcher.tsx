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
  { key: "trial_balance", label: "Trial balance", detail: "Debit / credit by account · Post-closing option", to: "/reports/trial-balance" },
  { key: "profit_loss", label: "Profit and loss", detail: "Income and expenses for a period", to: "/reports/profit-loss" },
  { key: "balance_sheet", label: "Balance sheet", detail: "Assets, liabilities and equity at a date", to: "/reports/balance-sheet" },
  { key: "aged_receivables", label: "Aged receivables", detail: "Customer debt by due-date bucket", to: "/reports/aged-receivables" },
  { key: "aged_payables", label: "Aged payables", detail: "Supplier credit by due-date bucket", to: "/reports/aged-payables" },
  { key: "vat_return", label: "VAT return", detail: "Boxes 1–9 · CSV for the accountant", to: "/reports/vat-return" },
];

const OPERATIONAL_ITEMS: LauncherItem[] = [
  { key: "inventory_valuation", label: "Inventory valuation", detail: "On hand × WAC by location", to: "/reports/inventory-valuation" },
  { key: "stock_position", label: "Stock position", detail: "Allocated, available, on order, projected", to: "/reports/stock-position" },
  { key: "dormant_stock", label: "Dormant stock", detail: "No movement inside the window", to: "/reports/dormant-stock" },
  { key: "purchase_order_status", label: "Purchase order status", detail: "Open quantities and received %", to: "/reports/purchase-order-status" },
  { key: "sales_order_fulfilment", label: "Sales order fulfilment", detail: "Allocated, fulfilled and backordered", to: "/reports/sales-order-fulfilment" },
  { key: "supplier_performance", label: "Supplier performance", detail: "Fill, on-time, variance, returns", to: "/reports/supplier-performance" },
  { key: "sales_analysis", label: "Sales analysis", detail: "Net revenue by customer or product", to: "/reports/sales-analysis" },
  { key: "purchase_analysis", label: "Purchase analysis", detail: "Net amount by supplier or product", to: "/reports/purchase-analysis" },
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
        title="Reports"
        subtitle="Financial and operational reports from posted records"
        breadcrumbs={[{ label: "Reports" }]}
      />
      {canFinancial ? (
        <ReportGroupPanel
          title="Financial reports"
          meta="Audited runs"
          items={FINANCIAL_ITEMS}
          testIdPrefix="financial"
        />
      ) : null}
      {canOperational ? (
        <ReportGroupPanel
          title="Operational reports"
          meta="Read only"
          items={OPERATIONAL_ITEMS}
          testIdPrefix="operational"
        />
      ) : null}
      {!canFinancial && !canOperational ? (
        <div className="empty-state" data-testid="reports-launcher-hint">
          <strong>No report groups permitted</strong>
          Ask for reports:financial:view or reports:operational:view to open
          the report pages. reports:view alone opens this launcher.
        </div>
      ) : null}
    </>
  );
}
