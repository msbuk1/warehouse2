import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatQuantity, formatTimestamp } from "@/features/inventory/format";
import { formatMoneyGBP } from "@/features/ledger/format";
import { locationsQueryOptions, warehousesQueryOptions } from "@/features/master-data/queries";
import { suppliersQueryOptions } from "@/features/partners/queries";
import type {
  GoodsReceiptChargeOut,
  GoodsReceiptLineOut,
  ReceivingDiscrepancyOut,
} from "./receiving-api";
import {
  discrepancyTypeLabel,
  discrepancyTypeTone,
  grnStatusLabel,
  grnStatusTone,
} from "./receiving-constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import {
  goodsReceiptQueryOptions,
  reverseGoodsReceiptAndInvalidate,
} from "./receiving-queries";

export interface GoodsReceiptDetailPageProps {
  goodsReceiptId: string;
  canReverse: boolean;
}

/**
 * Posted goods receipt (feature 10): immutable header, lines with
 * quantities/costs/lot data, recalculated receipt charges and any
 * discrepancies raised. Corrections use REVERSE (stock and GRNI
 * journals reverse with it); the API takes no reason for a reversal.
 */
export function GoodsReceiptDetailPage({
  goodsReceiptId,
  canReverse,
}: GoodsReceiptDetailPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reverseBusy, setReverseBusy] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);

  const detailQuery = useQuery(goodsReceiptQueryOptions(goodsReceiptId));
  const receipt = detailQuery.data?.data ?? null;

  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));
  const supplierById = useMemo(
    () => new Map((suppliersQuery.data?.data ?? []).map((row) => [row.id, row])),
    [suppliersQuery.data?.data],
  );
  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const warehouseById = useMemo(
    () => new Map((warehousesQuery.data?.data ?? []).map((row) => [row.id, row])),
    [warehousesQuery.data?.data],
  );
  const locationsQuery = useQuery(locationsQueryOptions({ pageSize: 100 }));
  const locationById = useMemo(
    () => new Map((locationsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [locationsQuery.data?.data],
  );

  const handleReverseConfirm = async () => {
    setReverseBusy(true);
    setReverseError(null);
    try {
      await reverseGoodsReceiptAndInvalidate(queryClient, goodsReceiptId);
      setReverseOpen(false);
      showToast("GOODS RECEIPT REVERSED.");
    } catch (error) {
      setReverseError(
        apiErrorMessage(error, "THE GOODS RECEIPT COULD NOT BE REVERSED."),
      );
    } finally {
      setReverseBusy(false);
    }
  };

  if (detailQuery.isPending) {
    return (
      <>
        <PageHeader
          title="GOODS RECEIPT"
          subtitle="LOADING GOODS RECEIPT"
          breadcrumbs={[
            { label: "PURCHASING" },
            { label: "GOODS RECEIPTS", to: "/purchasing/goods-receipts" },
            { label: "DOCUMENT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING GOODS RECEIPT</strong>
          READING THE RECEIPT.
        </div>
      </>
    );
  }

  if (detailQuery.isError || !receipt) {
    return (
      <>
        <PageHeader
          title="GOODS RECEIPT"
          subtitle="THE GOODS RECEIPT COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "PURCHASING" },
            { label: "GOODS RECEIPTS", to: "/purchasing/goods-receipts" },
            { label: "DOCUMENT" },
          ]}
        />
        <Panel aria-labelledby="grn-load-error-title">
          <PanelHead title="GOODS RECEIPT" id="grn-load-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                detailQuery.error,
                "THE GOODS RECEIPT COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/purchasing/goods-receipts">
                [ BACK TO GOODS RECEIPTS ]
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const supplier = receipt.supplier_id
    ? supplierById.get(receipt.supplier_id)
    : undefined;
  const warehouse = receipt.warehouse_id
    ? warehouseById.get(receipt.warehouse_id)
    : undefined;
  const reversed = receipt.status === 99;
  const discrepancyByLineId = new Map<string, ReceivingDiscrepancyOut[]>();
  for (const discrepancy of receipt.discrepancies) {
    if (discrepancy.goods_receipt_line_id) {
      const existing =
        discrepancyByLineId.get(discrepancy.goods_receipt_line_id) ?? [];
      existing.push(discrepancy);
      discrepancyByLineId.set(discrepancy.goods_receipt_line_id, existing);
    }
  }

  const lineColumns: DataTableColumn<GoodsReceiptLineOut>[] = [
    {
      key: "sku",
      header: "SKU",
      render: (row) => <span className="sku">{row.product_sku}</span>,
    },
    {
      key: "description",
      header: "DESCRIPTION",
      render: (row) => row.product_description,
    },
    {
      key: "type",
      header: "TYPE",
      render: (row) =>
        row.is_stock_line ? row.product_type_code : `${row.product_type_code} · NO STOCK`,
    },
    {
      key: "quantity",
      header: "RECEIVED QTY",
      numeric: true,
      render: (row) => `${formatQuantity(row.quantity)} ${row.uom_code}`,
    },
    {
      key: "unitCost",
      header: "UNIT COST",
      numeric: true,
      render: (row) => formatMoneyGBP(row.unit_cost),
    },
    {
      key: "lineNet",
      header: "LINE NET",
      numeric: true,
      render: (row) => formatMoneyGBP(row.line_net_amount),
    },
    {
      key: "ordered",
      header: "ORDERED",
      numeric: true,
      render: (row) => formatQuantity(row.ordered_quantity),
    },
    {
      key: "beforeAfter",
      header: "RECEIVED BEFORE → AFTER",
      numeric: true,
      render: (row) =>
        `${formatQuantity(row.quantity_received_before)} → ${formatQuantity(row.quantity_received_after)}`,
    },
    {
      key: "location",
      header: "LOCATION",
      render: (row) => {
        if (!row.is_stock_line) {
          return "— NO STOCK";
        }
        const location = row.location_id ? locationById.get(row.location_id) : undefined;
        return location
          ? `${location.code}${location.name ? ` · ${location.name}` : ""}`
          : "—";
      },
    },
    {
      key: "lot",
      header: "LOT / SERIAL",
      render: (row) =>
        row.serial_number ?? row.lot_number ?? "—",
    },
    {
      key: "expiry",
      header: "EXPIRY",
      render: (row) => row.expiry_date ?? "—",
    },
  ];

  const chargeColumns: DataTableColumn<GoodsReceiptChargeOut>[] = [
    {
      key: "definition",
      header: "CHARGE",
      render: (row) =>
        `${row.definition_code}${row.definition_name ? ` · ${row.definition_name}` : ""}`,
    },
    {
      key: "basis",
      header: "BASIS",
      render: (row) => `${row.basis} · ${row.applies_per}`,
    },
    {
      key: "rate",
      header: "RATE",
      numeric: true,
      render: (row) => formatQuantity(row.rate),
    },
    {
      key: "basisQuantity",
      header: "BASIS QTY",
      numeric: true,
      render: (row) => formatQuantity(row.basis_quantity),
    },
    {
      key: "amount",
      header: "AMOUNT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.effective_amount),
    },
    {
      key: "vat",
      header: "VAT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.vat_amount),
    },
    {
      key: "gross",
      header: "GROSS",
      numeric: true,
      render: (row) => formatMoneyGBP(row.gross_amount),
    },
  ];

  const discrepancyColumns: DataTableColumn<ReceivingDiscrepancyOut>[] = [
    {
      key: "type",
      header: "TYPE",
      render: (row) => (
        <StatusPill tone={discrepancyTypeTone(row.discrepancy_type)}>
          {discrepancyTypeLabel(row.discrepancy_type)}
        </StatusPill>
      ),
    },
    {
      key: "notes",
      header: "NOTES",
      render: (row) => row.notes,
    },
    {
      key: "quantities",
      header: "EXPECTED → RECEIVED",
      numeric: true,
      render: (row) =>
        row.ordered_quantity !== null && row.received_quantity !== null
          ? `${formatQuantity(row.ordered_quantity)} → ${formatQuantity(row.received_quantity)}`
          : "—",
    },
    {
      key: "costs",
      header: "EXPECTED COST → RECORDED",
      numeric: true,
      render: (row) =>
        row.expected_unit_cost !== null || row.recorded_unit_cost !== null
          ? `${formatMoneyGBP(row.expected_unit_cost)} → ${formatMoneyGBP(row.recorded_unit_cost)}`
          : "—",
    },
    {
      key: "user",
      header: "RECORDED BY",
      render: (row) => row.recorded_by,
    },
    {
      key: "date",
      header: "DATE",
      render: (row) => formatTimestamp(row.created_at),
    },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={receipt.document_number}
        subtitle={[
          "GOODS RECEIPT",
          grnStatusLabel(receipt.status),
          receipt.purchase_order_number ?? "—",
          receipt.receipt_date,
        ].join(" · ")}
        breadcrumbs={[
          { label: "PURCHASING" },
          { label: "GOODS RECEIPTS", to: "/purchasing/goods-receipts" },
          { label: receipt.document_number },
        ]}
        actions={
          <>
            <span className="doc-status-line">
              <StatusPill tone={grnStatusTone(receipt.status)} done={reversed}>
                {grnStatusLabel(receipt.status)}
              </StatusPill>
            </span>
            <Link className="btn" to="/purchasing/goods-receipts">
              [ BACK ]
            </Link>
            {!reversed && canReverse ? (
              <Button
                type="button"
                variant="danger"
                onClick={() => {
                  setReverseError(null);
                  setReverseOpen(true);
                }}
              >
                [ REVERSE ]
              </Button>
            ) : null}
          </>
        }
      />
      {reversed ? (
        <div className="error-state" role="alert" data-testid="grn-reversed-notice">
          [!] THIS GOODS RECEIPT HAS BEEN REVERSED
          {receipt.reversed_by ? ` BY ${receipt.reversed_by}` : ""}
          {receipt.reversed_at ? ` ON ${formatTimestamp(receipt.reversed_at)}` : "."}
          {" "}STOCK AND GRNI MOVEMENTS WERE REVERSED WITH IT.
        </div>
      ) : null}
      {receipt.discrepancies.length > 0 ? (
        <div className="error-state" role="alert" data-testid="grn-discrepancies-notice">
          [!] {receipt.discrepancies.length} RECEIVING DISCREPANCIES RAISED ON
          THIS RECEIPT — POSTING WAS NOT BLOCKED.{" "}
          <Link className="row-link" to="/purchasing/receiving-discrepancies">
            [ VIEW DISCREPANCIES ]
          </Link>
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="grn-detail-lines-title">
            <PanelHead
              title="RECEIPT LINES"
              id="grn-detail-lines-title"
              meta={`${String(receipt.lines.length).padStart(2, "0")} LINES`}
            />
            <DataTable
              columns={lineColumns}
              rows={receipt.lines}
              getRowKey={(row) => row.id}
              caption="Received lines with quantities, costs, locations and lot or serial numbers."
              emptyTitle="NO RECEIPT LINES"
              emptyMessage="THIS RECEIPT HAS NO LINES."
            />
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  {receipt.lines.filter((line) => discrepancyByLineId.has(line.id)).length > 0
                    ? `${receipt.lines.filter((line) => discrepancyByLineId.has(line.id)).length} LINES WITH DISCREPANCIES`
                    : "NO LINE DISCREPANCIES"}
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>TOTAL QTY</dt>
                    <dd>{formatQuantity(receipt.total_quantity)}</dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>RECEIPT NET</dt>
                    <dd data-testid="grn-net-total">
                      {formatMoneyGBP(receipt.receipt_net_total)}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          </Panel>

          {receipt.charges.length > 0 ? (
            <Panel aria-labelledby="grn-detail-charges-title">
              <PanelHead
                title="RECEIPT CHARGES"
                id="grn-detail-charges-title"
                meta="STORED · POSTED BY THE PURCHASE INVOICE"
              />
              <DataTable
                columns={chargeColumns}
                rows={receipt.charges}
                getRowKey={(row) => row.id}
                caption="Receipt-level charges recalculated on the received stock lines."
                emptyTitle="NO RECEIPT CHARGES"
                emptyMessage="NO RECEIPT CHARGES WERE RECALCULATED."
              />
            </Panel>
          ) : null}

          <Panel aria-labelledby="grn-detail-discrepancies-title">
            <PanelHead
              title="RECEIVING DISCREPANCIES"
              id="grn-detail-discrepancies-title"
              meta={
                receipt.discrepancies.length > 0
                  ? `${receipt.discrepancies.length} RAISED`
                  : "NONE RAISED"
              }
            />
            <DataTable
              columns={discrepancyColumns}
              rows={receipt.discrepancies}
              getRowKey={(row) => row.id}
              caption="Discrepancies raised by this receipt, with notes, quantities, costs, user and date."
              emptyTitle="NO DISCREPANCIES"
              emptyMessage="THIS RECEIPT RAISED NO DISCREPANCIES."
            />
          </Panel>
        </div>

        <aside className="rail" aria-label="Goods receipt rail">
          <Panel aria-labelledby="grn-detail-meta-title">
            <PanelHead title="RECEIPT" id="grn-detail-meta-title" meta="P2P" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>PURCHASE ORDER</dt>
                  <dd>
                    <Link
                      className="row-link"
                      to="/purchasing/purchase-orders/$purchaseOrderId"
                      params={{ purchaseOrderId: receipt.purchase_order_id }}
                    >
                      {receipt.purchase_order_number ?? "—"}
                    </Link>
                  </dd>
                </div>
                <div className="kv">
                  <dt>SUPPLIER</dt>
                  <dd>
                    {supplier
                      ? `${supplier.code} · ${supplier.name}`
                      : "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>WAREHOUSE</dt>
                  <dd>
                    {warehouse
                      ? `${warehouse.code}${warehouse.name ? ` · ${warehouse.name}` : ""}`
                      : "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>RECEIPT DATE</dt>
                  <dd>{receipt.receipt_date}</dd>
                </div>
                <div className="kv">
                  <dt>REFERENCE</dt>
                  <dd>{receipt.reference ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>CURRENCY</dt>
                  <dd>{receipt.currency_code}</dd>
                </div>
                <div className="kv">
                  <dt>STATUS</dt>
                  <dd>{grnStatusLabel(receipt.status)}</dd>
                </div>
              </dl>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="grn-detail-audit-title">
            <PanelHead title="AUDIT TRAIL" id="grn-detail-audit-title" meta="EVENTS" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>CREATED</dt>
                  <dd>
                    {formatTimestamp(receipt.created_at)} · {receipt.created_by}
                  </dd>
                </div>
                {reversed ? (
                  <div className="kv">
                    <dt>REVERSED</dt>
                    <dd>
                      {formatTimestamp(receipt.reversed_at)} ·{" "}
                      {receipt.reversed_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>UPDATED</dt>
                  <dd>{formatTimestamp(receipt.updated_at)}</dd>
                </div>
              </dl>
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={reverseOpen}
        title="REVERSE GOODS RECEIPT"
        description={`REVERSE ${receipt.document_number}? THE STOCK RECEIPT AND GRNI JOURNAL POSTED WITH IT WILL BE REVERSED AND THE PURCHASE ORDER RECEIVED QUANTITIES RESTORED. THIS CANNOT BE UNDONE HERE.`}
        confirmLabel="[ REVERSE RECEIPT ]"
        busyLabel="[ REVERSING ... ]"
        busy={reverseBusy}
        error={reverseError}
        onConfirm={() => void handleReverseConfirm()}
        onClose={() => {
          if (!reverseBusy) {
            setReverseOpen(false);
            setReverseError(null);
          }
        }}
      />
    </>
  );
}
