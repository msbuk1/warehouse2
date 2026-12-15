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
 * (Classic hues / AS/400 ink levels come from the tokens).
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
    document.title = "Dashboard · Warehouse 2";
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
      "CASH AT BANK",
      formatMoneyGBP(sections.cash_at_bank.total),
      `${sections.cash_at_bank.per_account.length} GL ACCOUNTS · PER GL ACCOUNT`,
    );
  }
  if (sections.ar_overdue) {
    pushKpi(
      "AR OVERDUE",
      formatMoneyGBP(sections.ar_overdue.total_overdue),
      "PAST DUE · 1–120+ DAYS",
    );
  }
  if (sections.ap_due_30d) {
    pushKpi(
      "AP DUE IN 30D",
      formatMoneyGBP(sections.ap_due_30d.amount),
      `CURRENT ${formatMoneyGBP(sections.ap_due_30d.current)}`,
    );
  }
  if (sections.stock_valuation) {
    pushKpi(
      "STOCK VALUE",
      formatMoneyGBP(sections.stock_valuation.total),
      isZeroDecimal(sections.stock_valuation.negative_total)
        ? "AT WAC"
        : `INCLUDES NEGATIVE ${formatMoneyGBP(sections.stock_valuation.negative_total)}`,
    );
  }

  const agedRows: AgedBucketRow[] = sections.aged_summary
    ? [
        { key: "current", label: "CURRENT", amount: sections.aged_summary.current },
        { key: "1_30", label: "1–30 DAYS", amount: sections.aged_summary.days_1_30 },
        { key: "31_60", label: "31–60 DAYS", amount: sections.aged_summary.days_31_60 },
        { key: "61_90", label: "61–90 DAYS", amount: sections.aged_summary.days_61_90 },
        { key: "91_120", label: "91–120 DAYS", amount: sections.aged_summary.days_91_120 },
        { key: "over_120", label: "120+ DAYS", amount: sections.aged_summary.over_120 },
        { key: "total", label: "TOTAL", amount: sections.aged_summary.total },
        ...(sections.ar_overdue
          ? [
              {
                key: "overdue",
                label: "OVERDUE",
                amount: sections.ar_overdue.total_overdue,
              },
            ]
          : []),
      ]
    : [];

  const agedColumns: DataTableColumn<AgedBucketRow>[] = [
    { key: "bucket", header: "BUCKET", render: (row) => row.label },
    {
      key: "amount",
      header: "AMOUNT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.amount),
    },
  ];

  const reorderColumns: DataTableColumn<ReorderWatchRowOut>[] = [
    {
      key: "product",
      header: "PRODUCT",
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
      header: "WAREHOUSE",
      render: (row) => `${row.warehouse_code} · ${row.warehouse_name}`,
    },
    {
      key: "position",
      header: "POSITION",
      numeric: true,
      render: (row) => formatQuantity(row.inventory_position),
    },
    {
      key: "rop",
      header: "EFFECTIVE ROP",
      numeric: true,
      render: (row) => formatQuantity(row.effective_rop),
    },
    {
      key: "gap",
      header: "GAP",
      numeric: true,
      render: (row) => formatQuantity(row.gap),
    },
  ];

  const cashColumns: DataTableColumn<
    NonNullable<typeof sections.cash_at_bank>["per_account"][number]
  >[] = [
    {
      key: "account",
      header: "BANK ACCOUNT",
      render: (row) => row.bank_account_name,
    },
    {
      key: "gl",
      header: "GL ACCOUNT",
      render: (row) =>
        `${row.gl_account_code ?? "—"} · ${row.gl_account_name ?? "—"}`,
    },
    {
      key: "balance",
      header: "BALANCE",
      numeric: true,
      render: (row) => formatMoneyGBP(row.balance),
    },
  ];

  return (
    <>
      <PageHeader
        title="DASHBOARD"
        subtitle={
          meta
            ? `OPERATIONS OVERVIEW · AS OF ${meta.as_of} · GBP`
            : "OPERATIONS OVERVIEW · GBP"
        }
        breadcrumbs={[{ label: "OVERVIEW", to: "/" }, { label: "DASHBOARD" }]}
      />

      {query.isPending ? (
        <div className="loading-line" role="status" data-testid="dashboard-loading">
          LOADING DASHBOARD
        </div>
      ) : query.isError ? (
        <Panel aria-labelledby="dashboard-error-title">
          <PanelHead title="DASHBOARD" id="dashboard-error-title" meta="ERROR" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE DASHBOARD COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
            </div>
          </PanelBody>
        </Panel>
      ) : (
        <>
          {!hasAnySection ? (
            <div className="empty-state" data-testid="dashboard-empty">
              <strong>NO DASHBOARD SECTIONS PERMITTED</strong>
              YOUR SESSION HOLDS NEITHER reports:financial:view NOR
              reports:operational:view, SO NO FINANCIAL OR OPERATIONAL
              FIGURES ARE SHOWN.
            </div>
          ) : (
            <>
              {kpis.length > 0 ? (
                <KpiStrip items={kpis} label="Operations summary" />
              ) : null}

              <div className="dashboard-grid">
                {sections.aged_summary ? (
                  <Panel aria-labelledby="aged-summary-title">
                    <PanelHead
                      title="AGED DEBTORS SUMMARY"
                      id="aged-summary-title"
                      meta={meta ? `AS OF ${meta.as_of}` : "DUE-DATE BUCKETS"}
                    />
                    <DataTable
                      columns={agedColumns}
                      rows={agedRows}
                      getRowKey={(row) => row.key}
                      caption="Aged receivables and payables summary by due-date bucket."
                      emptyTitle="NO OPEN BALANCES"
                      emptyMessage="NO OPEN DEBTOR OR CREDITOR BALANCES."
                    />
                    <PanelFoot>
                      <span>BUCKETS BY DUE DATE</span>
                      <span>
                        TOTAL {formatMoneyGBP(sections.aged_summary.total)}
                      </span>
                    </PanelFoot>
                  </Panel>
                ) : null}

                {sections.stock_by_category ? (
                  <Panel aria-labelledby="stock-value-title">
                    <PanelHead
                      title="STOCK VALUE BY CATEGORY"
                      id="stock-value-title"
                      meta={
                        sections.stock_valuation
                          ? `TOTAL ${formatMoneyGBP(sections.stock_valuation.total)}`
                          : "AT WAC"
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
                      <span>ON HAND × WAC</span>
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
                      title="GOODS RECEIPTS · 6 WEEKS"
                      id="goods-receipts-title"
                      meta="UNITS RECEIVED"
                    />
                    <div className="panel-body chart-body">
                      <div className="chart-legend">
                        <span>
                          <span className="swatch" aria-hidden="true" />
                          UNITS RECEIVED
                        </span>
                        <span>
                          <span className="swatch is-accent" aria-hidden="true" />
                          CURRENT WEEK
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
                      <span>UNITS RECEIVED PER WEEK</span>
                      <span>
                        {sections.receipts_by_week.length > 0
                          ? `WEEK OF ${sections.receipts_by_week[sections.receipts_by_week.length - 1]?.week_start ?? ""}`
                          : ""}
                      </span>
                    </PanelFoot>
                  </Panel>
                ) : null}

                {sections.reorder_watch ? (
                  <Panel aria-labelledby="reorder-watch-title">
                    <PanelHead
                      title="REORDER WATCH"
                      id="reorder-watch-title"
                      meta={`${sections.reorder_watch.length} BELOW ROP`}
                    />
                    <DataTable
                      columns={reorderColumns}
                      rows={sections.reorder_watch}
                      getRowKey={(row) =>
                        `${row.product_id}:${row.warehouse_id}`
                      }
                      caption="Products at or below their effective reorder point with warehouse, inventory position, reorder point and gap."
                      emptyTitle="NOTHING BELOW ROP"
                      emptyMessage="NO PRODUCT-WAREHOUSE ROWS BELOW THE REORDER POINT."
                    />
                    <PanelFoot>
                      <span>BELOW REORDER POINT</span>
                      <Link className="text-action" to="/planning/suggestions">
                        [ VIEW SUGGESTIONS ]
                      </Link>
                    </PanelFoot>
                  </Panel>
                ) : null}
              </div>

              <div className="dashboard-grid">
                {sections.cash_at_bank ? (
                  <Panel aria-labelledby="cash-at-bank-title">
                    <PanelHead
                      title="CASH AT BANK BY ACCOUNT"
                      id="cash-at-bank-title"
                      meta={`TOTAL ${formatMoneyGBP(sections.cash_at_bank.total)}`}
                    />
                    <DataTable
                      columns={cashColumns}
                      rows={sections.cash_at_bank.per_account}
                      getRowKey={(row) => row.bank_account_id}
                      caption="Cash at bank per GL account with bank account name, GL account and balance."
                      emptyTitle="NO BANK ACCOUNTS"
                      emptyMessage="NO BANK ACCOUNTS MAPPED TO A GL ACCOUNT."
                    />
                    <PanelFoot>
                      <span>{sections.cash_at_bank.note}</span>
                    </PanelFoot>
                  </Panel>
                ) : null}

                {sections.open_orders ? (
                  <Panel aria-labelledby="open-orders-title">
                    <PanelHead
                      title="OPEN ORDERS"
                      id="open-orders-title"
                      meta="COUNTS"
                    />
                    <PanelBody>
                      <div className="doc-meta-grid" data-testid="open-orders-counts">
                        <div className="doc-meta-cell">
                          <span className="doc-meta-label">
                            PURCHASE ORDERS OPEN
                          </span>
                          <span className="doc-meta-value">
                            {sections.open_orders.purchase_orders_open}
                          </span>
                        </div>
                        <div className="doc-meta-cell">
                          <span className="doc-meta-label">
                            SALES ORDERS OPEN
                          </span>
                          <span className="doc-meta-value">
                            {sections.open_orders.sales_orders_open}
                          </span>
                        </div>
                      </div>
                    </PanelBody>
                    <PanelFoot>
                      <Link className="text-action" to="/reports/purchase-order-status">
                        [ PO STATUS ]
                      </Link>
                      <Link className="text-action" to="/reports/sales-order-fulfilment">
                        [ SO FULFILMENT ]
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
