import { Link } from "@tanstack/react-router";

import { PageHeader } from "@/components/layout/page-header";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { t } from "@/lib/labels";

export interface ReportLauncherProps {
  canFinancial: boolean;
  canBudget: boolean;
  canOperational: boolean;
}

interface LauncherItem {
  key: string;
  label: string;
  detail: string;
  to:
    | "/reports/trial-balance"
    | "/reports/profit-loss"
    | "/reports/budget-vs-actual"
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
  { key: "trial_balance", label: t("reporting.trial-balance", "Trial balance"), detail: t(
    "reporting.debit-credit-by-account-post-closing-option",
    "Debit / credit by account · Post-closing option",
  ), to: "/reports/trial-balance" },
  { key: "profit_loss", label: t("reporting.profit-and-loss", "Profit and loss"), detail: t("reporting.income-and-expenses-for-a-period", "Income and expenses for a period"), to: "/reports/profit-loss" },
  { key: "budget_vs_actual", label: t("reporting.budget-vs-actual", "Budget vs actual"), detail: t(
    "reporting.budget-actual-and-variance-by-period",
    "Budget, actual and variance by period and year to date",
  ), to: "/reports/budget-vs-actual" },
  { key: "balance_sheet", label: t("reporting.balance-sheet", "Balance sheet"), detail: t(
    "reporting.assets-liabilities-and-equity-at-a-date",
    "Assets, liabilities and equity at a date",
  ), to: "/reports/balance-sheet" },
  { key: "aged_receivables", label: t("reporting.aged-receivables", "Aged receivables"), detail: t("reporting.customer-debt-by-due-date-bucket", "Customer debt by due-date bucket"), to: "/reports/aged-receivables" },
  { key: "aged_payables", label: t("reporting.aged-payables", "Aged payables"), detail: t("reporting.supplier-credit-by-due-date-bucket", "Supplier credit by due-date bucket"), to: "/reports/aged-payables" },
  { key: "vat_return", label: t("reporting.vat-return", "VAT return"), detail: t("reporting.boxes-1-9-csv-for-the-accountant", "Boxes 1–9 · CSV for the accountant"), to: "/reports/vat-return" },
];

const OPERATIONAL_ITEMS: LauncherItem[] = [
  { key: "inventory_valuation", label: t("reporting.inventory-valuation", "Inventory valuation"), detail: t("reporting.on-hand-wac-by-location", "On hand × WAC by location"), to: "/reports/inventory-valuation" },
  { key: "stock_position", label: t("reporting.stock-position", "Stock position"), detail: t(
    "reporting.allocated-available-on-order-projected",
    "Allocated, available, on order, projected",
  ), to: "/reports/stock-position" },
  { key: "dormant_stock", label: t("reporting.dormant-stock", "Dormant stock"), detail: t("reporting.no-movement-inside-the-window", "No movement inside the window"), to: "/reports/dormant-stock" },
  { key: "purchase_order_status", label: t("reporting.purchase-order-status", "Purchase order status"), detail: t("reporting.open-quantities-and-received", "Open quantities and received %"), to: "/reports/purchase-order-status" },
  { key: "sales_order_fulfilment", label: t("reporting.sales-order-fulfilment", "Sales order fulfilment"), detail: t("reporting.allocated-fulfilled-and-backordered", "Allocated, fulfilled and backordered"), to: "/reports/sales-order-fulfilment" },
  { key: "supplier_performance", label: t("reporting.supplier-performance", "Supplier performance"), detail: t("reporting.fill-on-time-variance-returns", "Fill, on-time, variance, returns"), to: "/reports/supplier-performance" },
  { key: "sales_analysis", label: t("reporting.sales-analysis", "Sales analysis"), detail: t("reporting.net-revenue-by-customer-or-product", "Net revenue by customer or product"), to: "/reports/sales-analysis" },
  { key: "purchase_analysis", label: t("reporting.purchase-analysis", "Purchase analysis"), detail: t("reporting.net-amount-by-supplier-or-product", "Net amount by supplier or product"), to: "/reports/purchase-analysis" },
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
export function ReportLauncher({ canFinancial, canBudget, canOperational }: ReportLauncherProps) {
  return (
    <>
      <PageHeader
        title={t("reporting.reports", "Reports")}
        subtitle={t(
          "reporting.financial-and-operational-reports-from-posted-records",
          "Financial and operational reports from posted records",
        )}
        breadcrumbs={[{ label: t("reporting.reports", "Reports") }]}
      />
      {canFinancial ? (
        <ReportGroupPanel
          title={t("reporting.financial-reports", "Financial reports")}
          meta={t("reporting.audited-runs", "Audited runs")}
          items={
            canBudget
              ? FINANCIAL_ITEMS
              : FINANCIAL_ITEMS.filter((item) => item.key !== "budget_vs_actual")
          }
          testIdPrefix="financial"
        />
      ) : null}
      {canOperational ? (
        <ReportGroupPanel
          title={t("reporting.operational-reports", "Operational reports")}
          meta={t("common.read-only", "Read only")}
          items={OPERATIONAL_ITEMS}
          testIdPrefix="operational"
        />
      ) : null}
      {!canFinancial && !canOperational ? (
        <div className="empty-state" data-testid="reports-launcher-hint">
          <strong>{t("reporting.no-report-groups-permitted", "No report groups permitted")}</strong>
          {t(
            "reporting.ask-for-reports-financial-view-or-reports",
            "Ask for reports:financial:view or reports:operational:view to open the report pages. reports:view alone opens this launcher.",
          )}
        </div>
      ) : null}
    </>
  );
}
