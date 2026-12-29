import { useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { KpiStrip, type Kpi, type KpiTone } from "@/components/ui/kpi";
import { PageHeader } from "@/components/layout/page-header";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { formatMoneyGBP, isZeroDecimal } from "@/features/ledger/format";
import { formatQuantity } from "@/features/inventory/format";
import { apiErrorMessage } from "@/features/ledger/errors";
import type { ReorderWatchRowOut } from "@/features/reporting/api";
import { dashboardQueryOptions } from "@/features/reporting/queries";
import { t } from "@/lib/labels";
import { GoodsReceiptsChart, StockValueChart } from "./charts";
import { SystemLinkPanel } from "./system-link-panel";

const KPI_TONES: KpiTone[] = ["primary", "info", "warn", "success"];

interface AgedBucketRow {
  key: string;
  label: string;
  amount: string;
}

/**
 * Dashboard (feature 21): KPI strip and panels read from
 * GET /reports/dashboard. Sections the session cannot see are omitted
 * server-side, so each panel renders only when its section is present;
 * KPI tones cycle primary/info/warn/success over the tiles that exist
 * (tone colours come from the tokens).
 */
export function DashboardPage() {
  const query = useQuery(dashboardQueryOptions());
  const data = query.data;
  const sections = data?.sections ?? {};
  const financial = sections.cash_at_bank ?? sections.ar_overdue ?? sections.ap_due_30d ?? sections.aged_summary;
  const operational =
    sections.stock_valuation ??
    sections.stock_by_category ??
    sections.receipts_by_week ??
    sections.reorder_watch ??
    sections.open_orders;
  const meta = data?.meta;
  const hasAnySection = Boolean(financial || operational);

  useEffect(() => {
    document.title = t("dashboard.dashboard-warehouse-2", "Dashboard · Warehouse 2");
  }, []);

  const kpis: Kpi[] = [];
  const pushKpi = (label: string, value: string, kpiMeta: string) => {
    const index = kpis.length;
    kpis.push({
      index: String(index + 1).padStart(2, "0"),
      label,
      value,
      meta: kpiMeta,
      tone: KPI_TONES[index % KPI_TONES.length] ?? "primary",
    });
  };
  if (sections.cash_at_bank) {
    pushKpi(
      t("dashboard.cash-at-bank", "Cash at bank"),
      formatMoneyGBP(sections.cash_at_bank.total),
      t(
        "dashboard.per-account-gl-accounts-per-gl-account",
        "{perAccount} GL accounts · Per GL account",
        { perAccount: sections.cash_at_bank.per_account.length },
      ),
    );
  }
  if (sections.ar_overdue) {
    pushKpi(
      t("dashboard.ar-overdue", "AR overdue"),
      formatMoneyGBP(sections.ar_overdue.total_overdue),
      t("dashboard.past-due-1-120-days", "Past due · 1–120+ days"),
    );
  }
  if (sections.ap_due_30d) {
    pushKpi(
      t("dashboard.ap-due-in-30-days", "AP due in 30 days"),
      formatMoneyGBP(sections.ap_due_30d.amount),
      t(
        "dashboard.current-current",
        "Current {current}",
        { current: formatMoneyGBP(sections.ap_due_30d.current) },
      ),
    );
  }
  if (sections.stock_valuation) {
    pushKpi(
      t("dashboard.stock-value", "Stock value"),
      formatMoneyGBP(sections.stock_valuation.total),
      isZeroDecimal(sections.stock_valuation.negative_total)
        ? t("dashboard.at-wac", "At WAC")
        : t(
          "dashboard.includes-negative-negative-total",
          "Includes negative {negativeTotal}",
          { negativeTotal: formatMoneyGBP(sections.stock_valuation.negative_total) },
        ),
    );
  }

  const agedRows: AgedBucketRow[] = sections.aged_summary
    ? [
        { key: "current", label: t("common.current", "Current"), amount: sections.aged_summary.current },
        { key: "1_30", label: t("dashboard.1-30-days", "1–30 days"), amount: sections.aged_summary.days_1_30 },
        { key: "31_60", label: t("dashboard.31-60-days", "31–60 days"), amount: sections.aged_summary.days_31_60 },
        { key: "61_90", label: t("dashboard.61-90-days", "61–90 days"), amount: sections.aged_summary.days_61_90 },
        { key: "91_120", label: t("dashboard.91-120-days", "91–120 days"), amount: sections.aged_summary.days_91_120 },
        { key: "over_120", label: t("dashboard.120-days", "120+ days"), amount: sections.aged_summary.over_120 },
        { key: "total", label: t("common.total", "Total"), amount: sections.aged_summary.total },
        ...(sections.ar_overdue
          ? [
              {
                key: "overdue",
                label: t("common.overdue", "Overdue"),
                amount: sections.ar_overdue.total_overdue,
              },
            ]
          : []),
      ]
    : [];

  const agedColumns: DataTableColumn<AgedBucketRow>[] = [
    { key: "bucket", header: t("dashboard.bucket", "Bucket"), render: (row) => row.label },
    {
      key: "amount",
      header: t("common.amount", "Amount"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
  ];

  const reorderColumns: DataTableColumn<ReorderWatchRowOut>[] = [
    {
      key: "product",
      header: t("common.product", "Product"),
      render: (row) => (
        <>
          <span className="sku">{row.product_code}</span>{" "}
          <Link
            className="row-link"
            to="/inventory/stock"
            search={{ product_id: row.product_id, warehouse_id: row.warehouse_id }}
          >
            {row.product_name}
          </Link>
        </>
      ),
    },
    {
      key: "warehouse",
      header: t("common.warehouse", "Warehouse"),
      render: (row) => `${row.warehouse_code} · ${row.warehouse_name}`,
    },
    {
      key: "position",
      header: t("common.position", "Position"),
      numeric: true,
      render: (row) => formatQuantity(row.inventory_position),
    },
    {
      key: "rop",
      header: t("dashboard.effective-rop", "Effective ROP"),
      numeric: true,
      render: (row) => formatQuantity(row.effective_rop),
    },
    {
      key: "gap",
      header: t("dashboard.gap", "Gap"),
      numeric: true,
      render: (row) => formatQuantity(row.gap),
    },
  ];

  const cashColumns: DataTableColumn<
    NonNullable<typeof sections.cash_at_bank>["per_account"][number]
  >[] = [
    {
      key: "account",
      header: t("common.bank-account", "Bank account"),
      render: (row) => row.bank_account_name,
    },
    {
      key: "gl",
      header: t("dashboard.gl-account", "GL account"),
      render: (row) =>
        `${row.gl_account_code ?? "—"} · ${row.gl_account_name ?? "—"}`,
    },
    {
      key: "balance",
      header: t("dashboard.balance", "Balance"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.balance),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("dashboard.dashboard", "Dashboard")}
        subtitle={
          meta
            ? t(
              "dashboard.operations-overview-as-of-as-of-gbp",
              "Operations overview · As of {asOf} · GBP",
              { asOf: meta.as_of },
            )
            : t("dashboard.operations-overview-gbp", "Operations overview · GBP")
        }
        breadcrumbs={[{ label: t("dashboard.overview", "Overview"), to: "/" }, { label: t("dashboard.dashboard", "Dashboard") }]}
      />

      {query.isPending ? (
        <div className="loading-line" role="status" data-testid="dashboard-loading">
          {t("dashboard.loading-dashboard", "Loading dashboard")}
        </div>
      ) : query.isError ? (
        <Panel aria-labelledby="dashboard-error-title">
          <PanelHead title={t("dashboard.dashboard", "Dashboard")} id="dashboard-error-title" meta={t("common.error", "Error")} />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("dashboard.the-dashboard-could-not-be-loaded", "The dashboard could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
            </div>
          </PanelBody>
        </Panel>
      ) : (
        <>
          {!hasAnySection ? (
            <div className="empty-state" data-testid="dashboard-empty">
              <strong>{t("dashboard.no-dashboard-sections-permitted", "No dashboard sections permitted")}</strong>
              {t(
                "dashboard.your-session-holds-neither-reports-financial-view",
                "Your session holds neither reports:financial:view nor reports:operational:view, so no financial or operational figures are shown.",
              )}
            </div>
          ) : (
            <>
              {kpis.length > 0 ? (
                <KpiStrip items={kpis} label={t("dashboard.operations-summary", "Operations summary")} />
              ) : null}

              <div className="dashboard-grid">
                {sections.aged_summary ? (
                  <Panel aria-labelledby="aged-summary-title">
                    <PanelHead
                      title={t("dashboard.aged-debtors-summary", "Aged debtors summary")}
                      id="aged-summary-title"
                      meta={meta ? t("dashboard.as-of-as-of", "As of {asOf}", { asOf: meta.as_of }) : t("dashboard.due-date-buckets", "Due-date buckets")}
                    />
                    <DataTable
                      columns={agedColumns}
                      rows={agedRows}
                      getRowKey={(row) => row.key}
                      caption={t(
                        "dashboard.aged-receivables-and-payables-summary-by-due",
                        "Aged receivables and payables summary by due-date bucket.",
                      )}
                      emptyTitle={t("dashboard.no-open-balances", "No open balances")}
                      emptyMessage={t("dashboard.no-open-debtor-or-creditor-balances", "No open debtor or creditor balances.")}
                    />
                    <PanelFoot>
                      <span>{t("dashboard.buckets-by-due-date", "Buckets by due date")}</span>
                      <span>
                        {t(
                          "dashboard.total-total",
                          "Total {total}",
                          { total: formatMoneyGBP(sections.aged_summary.total) },
                        )}
                      </span>
                    </PanelFoot>
                  </Panel>
                ) : null}

                {sections.stock_by_category ? (
                  <Panel aria-labelledby="stock-value-title">
                    <PanelHead
                      title={t("dashboard.stock-value-by-category", "Stock value by category")}
                      id="stock-value-title"
                      meta={
                        sections.stock_valuation
                          ? t(
                            "dashboard.total-total",
                            "Total {total}",
                            { total: formatMoneyGBP(sections.stock_valuation.total) },
                          )
                          : t("dashboard.at-wac", "At WAC")
                      }
                    />
                    <div className="panel-body chart-body">
                      <StockValueChart
                        categories={sections.stock_by_category.map((row) => ({
                          label: row.category_name,
                          value: row.value,
                        }))}
                      />
                    </div>
                    <PanelFoot>
                      <span>{t("dashboard.on-hand-wac", "On hand × WAC")}</span>
                      {sections.stock_valuation ? (
                        <span>
                          {formatMoneyGBP(sections.stock_valuation.total)}
                        </span>
                      ) : null}
                    </PanelFoot>
                  </Panel>
                ) : null}
              </div>

              <div className="dashboard-grid">
                {sections.receipts_by_week ? (
                  <Panel aria-labelledby="goods-receipts-title">
                    <PanelHead
                      title={t("dashboard.goods-receipts-6-weeks", "Goods receipts · 6 weeks")}
                      id="goods-receipts-title"
                      meta={t("dashboard.units-received", "Units received")}
                    />
                    <div className="panel-body chart-body">
                      <div className="chart-legend">
                        <span>
                          <span className="swatch" aria-hidden="true" />
                          {t("dashboard.units-received", "Units received")}
                        </span>
                        <span>
                          <span className="swatch is-accent" aria-hidden="true" />
                          {t("dashboard.current-week", "Current week")}
                        </span>
                      </div>
                      <GoodsReceiptsChart
                        weeks={sections.receipts_by_week.map((row) => ({
                          weekStart: row.week_start,
                          quantity: row.quantity,
                        }))}
                      />
                    </div>
                    <PanelFoot>
                      <span>{t("dashboard.units-received-per-week", "Units received per week")}</span>
                      <span>
                        {sections.receipts_by_week.length > 0
                          ? t(
                            "dashboard.week-of-week-start",
                            "Week of {weekStart}",
                            { weekStart: sections.receipts_by_week[sections.receipts_by_week.length - 1]?.week_start ?? "" },
                          )
                          : ""}
                      </span>
                    </PanelFoot>
                  </Panel>
                ) : null}

                {sections.reorder_watch ? (
                  <Panel aria-labelledby="reorder-watch-title">
                    <PanelHead
                      title={t("dashboard.reorder-watch", "Reorder watch")}
                      id="reorder-watch-title"
                      meta={t(
                        "dashboard.reorder-watch-below-rop",
                        "{reorderWatch} below ROP",
                        { reorderWatch: sections.reorder_watch.length },
                      )}
                    />
                    <DataTable
                      columns={reorderColumns}
                      rows={sections.reorder_watch}
                      getRowKey={(row) =>
                        `${row.product_id}:${row.warehouse_id}`
                      }
                      caption={t(
                        "dashboard.products-at-or-below-their-effective-reorder",
                        "Products at or below their effective reorder point with warehouse, inventory position, reorder point and gap.",
                      )}
                      emptyTitle={t("dashboard.nothing-below-rop", "Nothing below ROP")}
                      emptyMessage={t(
                        "dashboard.no-product-warehouse-rows-below-the-reorder",
                        "No product-warehouse rows below the reorder point.",
                      )}
                    />
                    <PanelFoot>
                      <span>{t("dashboard.below-reorder-point", "Below reorder point")}</span>
                      <Link className="text-action" to="/planning/suggestions">
                        {t("dashboard.view-suggestions", "View suggestions")}
                      </Link>
                    </PanelFoot>
                  </Panel>
                ) : null}
              </div>

              <div className="dashboard-grid">
                {sections.cash_at_bank ? (
                  <Panel aria-labelledby="cash-at-bank-title">
                    <PanelHead
                      title={t("dashboard.cash-at-bank-by-account", "Cash at bank by account")}
                      id="cash-at-bank-title"
                      meta={t(
                        "dashboard.total-total",
                        "Total {total}",
                        { total: formatMoneyGBP(sections.cash_at_bank.total) },
                      )}
                    />
                    <DataTable
                      columns={cashColumns}
                      rows={sections.cash_at_bank.per_account}
                      getRowKey={(row) => row.bank_account_id}
                      caption={t(
                        "dashboard.cash-at-bank-per-gl-account-with",
                        "Cash at bank per GL account with bank account name, GL account and balance.",
                      )}
                      emptyTitle={t("dashboard.no-bank-accounts", "No bank accounts")}
                      emptyMessage={t("dashboard.no-bank-accounts-mapped-to-a-gl", "No bank accounts mapped to a GL account.")}
                    />
                    <PanelFoot>
                      <span>{sections.cash_at_bank.note}</span>
                    </PanelFoot>
                  </Panel>
                ) : null}

                {sections.open_orders ? (
                  <Panel aria-labelledby="open-orders-title">
                    <PanelHead
                      title={t("dashboard.open-orders", "Open orders")}
                      id="open-orders-title"
                      meta={t("dashboard.counts", "Counts")}
                    />
                    <PanelBody>
                      <div className="doc-meta-grid" data-testid="open-orders-counts">
                        <div className="doc-meta-cell">
                          <span className="doc-meta-label">
                            {t("dashboard.purchase-orders-open", "Purchase orders open")}
                          </span>
                          <span className="doc-meta-value">
                            {sections.open_orders.purchase_orders_open}
                          </span>
                        </div>
                        <div className="doc-meta-cell">
                          <span className="doc-meta-label">
                            {t("dashboard.sales-orders-open", "Sales orders open")}
                          </span>
                          <span className="doc-meta-value">
                            {sections.open_orders.sales_orders_open}
                          </span>
                        </div>
                      </div>
                    </PanelBody>
                    <PanelFoot>
                      <Link className="text-action" to="/reports/purchase-order-status">
                        {t("dashboard.po-status", "PO status")}
                      </Link>
                      <Link className="text-action" to="/reports/sales-order-fulfilment">
                        {t("dashboard.so-fulfilment", "SO fulfilment")}
                      </Link>
                    </PanelFoot>
                  </Panel>
                ) : null}
              </div>
            </>
          )}
        </>
      )}

      <div className="dashboard-grid">
        <div className="dashboard-span">
          <SystemLinkPanel />
        </div>
      </div>
    </>
  );
}
