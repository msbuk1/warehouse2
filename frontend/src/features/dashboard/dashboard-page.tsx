import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { KpiStrip, type Kpi } from "@/components/ui/kpi";
import { PageHeader } from "@/components/layout/page-header";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { NewPoButton } from "@/features/purchasing/new-po-button";
import {
  PURCHASE_ORDERS,
  REORDER_ROWS,
  type PurchaseOrderRow,
  type ReorderRow,
} from "@/lib/sample-data";
import { useEffect } from "react";
import { GoodsReceiptsChart, StockValueChart } from "./charts";
import { SystemLinkPanel } from "./system-link-panel";

const KPIS: Kpi[] = [
  {
    index: "01",
    label: "OPEN POs",
    value: "07",
    meta: "3 WAREHOUSES · £37,842.05",
    tone: "primary",
  },
  {
    index: "02",
    label: "STOCK VALUE",
    value: "£185,058.80",
    meta: "AT WAC · 12 SKUs",
    tone: "info",
  },
  {
    index: "03",
    label: "DUE THIS WEEK",
    value: "03",
    meta: "2 POs · 1 SO",
    tone: "warn",
  },
  {
    index: "04",
    label: "RECEIVED THIS MONTH",
    value: "£12,760.20",
    meta: "02 ORDERS · 100%",
    tone: "success",
  },
];

const STATUS_TONE: Record<PurchaseOrderRow["statusTone"], StatusPillTone> = {
  default: "default",
  warning: "warning",
  muted: "muted",
};

export function DashboardPage() {
  const { showToast } = useToast();

  useEffect(() => {
    document.title = "Dashboard · Warehouse 2";
  }, []);

  const poColumns: DataTableColumn<PurchaseOrderRow>[] = [
    {
      key: "po",
      header: "PO",
      render: (row) => <span className="sku">{row.po}</span>,
    },
    {
      key: "supplier",
      header: "SUPPLIER",
      render: (row) => row.supplier,
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={STATUS_TONE[row.statusTone]}>{row.status}</StatusPill>
      ),
    },
    {
      key: "total",
      header: "TOTAL",
      numeric: true,
      render: (row) => row.total,
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => (
        <button
          type="button"
          className="row-action"
          onClick={() =>
            showToast(`${row.po} DOCUMENT LANDS IN SLICE 04.`)
          }
        >
          [ OPEN ]
        </button>
      ),
    },
  ];

  const reorderColumns: DataTableColumn<ReorderRow>[] = [
    {
      key: "product",
      header: "PRODUCT",
      render: (row) => (
        <>
          <span className="sku">{row.sku}</span>{" "}
          <span className="cell-sub">{row.name}</span>
        </>
      ),
    },
    {
      key: "stock",
      header: "STOCK (ON HAND / ROP)",
      numeric: true,
      render: (row) => row.stock,
    },
    {
      key: "suggest",
      header: "SUGGEST",
      numeric: true,
      render: (row) => row.suggest,
    },
    {
      key: "status",
      header: "STATUS",
      render: () => <StatusPill tone="warning">REORDER</StatusPill>,
    },
  ];

  return (
    <>
      <PageHeader
        title="DASHBOARD"
        subtitle="OPERATIONS OVERVIEW · 2026-12-05 15:42 · GBP"
        breadcrumbs={[{ label: "OVERVIEW", to: "/" }, { label: "DASHBOARD" }]}
        actions={
          <>
            <NewPoButton variant="primary" />
            <Button
              onClick={() =>
                showToast("SAMPLE SCREEN · ALL FIGURES ARE STATIC · NO BACKEND READS")
              }
            >
              [ SAMPLE DATA ]
            </Button>
          </>
        }
      />

      <KpiStrip items={KPIS} label="Operations summary" />

      <div className="dashboard-grid">
        <Panel aria-labelledby="po-worklist-title">
          <PanelHead title="PURCHASE ORDER WORKLIST" id="po-worklist-title" meta="07 OPEN" />
          <DataTable
            columns={poColumns}
            rows={PURCHASE_ORDERS}
            getRowKey={(row) => row.po}
            caption="Open purchase orders, seven of seven, with supplier, status, total and row action."
          />
          <PanelFoot>
            <span>SHOWING 07 OF 07 OPEN</span>
            <button
              type="button"
              className="text-action"
              onClick={() => showToast("PURCHASE ORDER LIST LANDS IN SLICE 04.")}
            >
              [ VIEW ALL POs ]
            </button>
          </PanelFoot>
        </Panel>

        <Panel aria-labelledby="stock-value-title">
          <PanelHead
            title="STOCK VALUE BY CATEGORY"
            id="stock-value-title"
            meta="AT WAC · 12 SKUs"
          />
          <div className="panel-body chart-body">
            <StockValueChart />
          </div>
          <PanelFoot>
            <span>VALUATION FROM POSTED RECEIPTS</span>
            <span>£185,058.80</span>
          </PanelFoot>
        </Panel>
      </div>

      <div className="dashboard-grid">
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
            <GoodsReceiptsChart />
          </div>
          <PanelFoot>
            <span>WEEK 46 · 2026-12-05</span>
            <span>+22.4% VS W45</span>
          </PanelFoot>
        </Panel>

        <Panel aria-labelledby="reorder-watch-title">
          <PanelHead title="REORDER WATCH" id="reorder-watch-title" meta="04 SUGGESTIONS" />
          <DataTable
            columns={reorderColumns}
            rows={REORDER_ROWS}
            getRowKey={(row) => row.sku}
            caption="Products below their reorder point with on-hand stock, reorder point, suggested quantity and status."
          />
          <PanelFoot>
            <span>BELOW REORDER POINT</span>
            <button
              type="button"
              className="text-action"
              onClick={() => showToast("PRODUCTS LAND IN SLICE 03.")}
            >
              [ VIEW PRODUCTS ]
            </button>
          </PanelFoot>
        </Panel>
      </div>

      <div className="dashboard-grid">
        <div className="dashboard-span">
          <SystemLinkPanel />
        </div>
      </div>
    </>
  );
}
