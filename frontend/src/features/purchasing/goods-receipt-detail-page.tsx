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
import { t } from "@/lib/labels";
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
      showToast(t("purchasing.goods-receipt-reversed", "Goods receipt reversed."));
    } catch (error) {
      setReverseError(
        apiErrorMessage(error, t(
          "purchasing.the-goods-receipt-could-not-be-reversed",
          "The goods receipt could not be reversed.",
        )),
      );
    } finally {
      setReverseBusy(false);
    }
  };

  if (detailQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("purchasing.goods-receipt", "Goods receipt")}
          subtitle={t("purchasing.loading-goods-receipt", "Loading goods receipt")}
          breadcrumbs={[
            { label: t("purchasing.purchasing", "Purchasing") },
            { label: t("purchasing.goods-receipts", "Goods receipts"), to: "/purchasing/goods-receipts" },
            { label: t("common.document", "Document") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("purchasing.loading-goods-receipt", "Loading goods receipt")}</strong>
          {t("purchasing.reading-the-receipt", "Reading the receipt.")}
        </div>
      </>
    );
  }

  if (detailQuery.isError || !receipt) {
    return (
      <>
        <PageHeader
          title={t("purchasing.goods-receipt", "Goods receipt")}
          subtitle={t("purchasing.the-goods-receipt-could-not-be-loaded", "The goods receipt could not be loaded")}
          breadcrumbs={[
            { label: t("purchasing.purchasing", "Purchasing") },
            { label: t("purchasing.goods-receipts", "Goods receipts"), to: "/purchasing/goods-receipts" },
            { label: t("common.document", "Document") },
          ]}
        />
        <Panel aria-labelledby="grn-load-error-title">
          <PanelHead title={t("purchasing.goods-receipt", "Goods receipt")} id="grn-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                detailQuery.error,
                t(
                  "purchasing.the-goods-receipt-could-not-be-loaded-2",
                  "The goods receipt could not be loaded.",
                ),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/purchasing/goods-receipts">
                {t("purchasing.back-to-goods-receipts", "Back to goods receipts")}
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
      header: t("common.sku", "SKU"),
      render: (row) => <span className="sku">{row.product_sku}</span>,
    },
    {
      key: "description",
      header: t("common.description", "Description"),
      render: (row) => row.product_description,
    },
    {
      key: "type",
      header: t("common.type", "Type"),
      render: (row) =>
        row.is_stock_line ? row.product_type_code : t(
          "purchasing.product-type-code-no-stock",
          "{productTypeCode} · No stock",
          { productTypeCode: row.product_type_code },
        ),
    },
    {
      key: "quantity",
      header: t("purchasing.received-qty", "Received qty"),
      numeric: true,
      render: (row) => `${formatQuantity(row.quantity)} ${row.uom_code}`,
    },
    {
      key: "unitCost",
      header: t("common.unit-cost", "Unit cost"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.unit_cost),
    },
    {
      key: "lineNet",
      header: t("purchasing.line-net", "Line net"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.line_net_amount),
    },
    {
      key: "ordered",
      header: t("common.ordered", "Ordered"),
      numeric: true,
      render: (row) => formatQuantity(row.ordered_quantity),
    },
    {
      key: "beforeAfter",
      header: t("purchasing.received-before-after", "Received before → after"),
      numeric: true,
      render: (row) =>
        `${formatQuantity(row.quantity_received_before)} → ${formatQuantity(row.quantity_received_after)}`,
    },
    {
      key: "location",
      header: t("common.location", "Location"),
      render: (row) => {
        if (!row.is_stock_line) {
          return "— no stock";
        }
        const location = row.location_id ? locationById.get(row.location_id) : undefined;
        return location
          ? `${location.code}${location.name ? ` · ${location.name}` : ""}`
          : "—";
      },
    },
    {
      key: "lot",
      header: t("common.lot-serial", "Lot / serial"),
      render: (row) =>
        row.serial_number ?? row.lot_number ?? "—",
    },
    {
      key: "expiry",
      header: t("common.expiry", "Expiry"),
      render: (row) => row.expiry_date ?? "—",
    },
  ];

  const chargeColumns: DataTableColumn<GoodsReceiptChargeOut>[] = [
    {
      key: "definition",
      header: t("common.charge", "Charge"),
      render: (row) =>
        `${row.definition_code}${row.definition_name ? ` · ${row.definition_name}` : ""}`,
    },
    {
      key: "basis",
      header: t("common.basis", "Basis"),
      render: (row) => `${row.basis} · ${row.applies_per}`,
    },
    {
      key: "rate",
      header: t("common.rate", "Rate"),
      numeric: true,
      render: (row) => formatQuantity(row.rate),
    },
    {
      key: "basisQuantity",
      header: t("common.basis-qty", "Basis qty"),
      numeric: true,
      render: (row) => formatQuantity(row.basis_quantity),
    },
    {
      key: "amount",
      header: t("common.amount", "Amount"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.effective_amount),
    },
    {
      key: "vat",
      header: t("common.vat", "VAT"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.vat_amount),
    },
    {
      key: "gross",
      header: t("purchasing.gross", "Gross"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.gross_amount),
    },
  ];

  const discrepancyColumns: DataTableColumn<ReceivingDiscrepancyOut>[] = [
    {
      key: "type",
      header: t("common.type", "Type"),
      render: (row) => (
        <StatusPill tone={discrepancyTypeTone(row.discrepancy_type)}>
          {discrepancyTypeLabel(row.discrepancy_type)}
        </StatusPill>
      ),
    },
    {
      key: "notes",
      header: t("common.notes", "Notes"),
      render: (row) => row.notes,
    },
    {
      key: "quantities",
      header: t("purchasing.expected-received", "Expected → received"),
      numeric: true,
      render: (row) =>
        row.ordered_quantity !== null && row.received_quantity !== null
          ? `${formatQuantity(row.ordered_quantity)} → ${formatQuantity(row.received_quantity)}`
          : "—",
    },
    {
      key: "costs",
      header: t("purchasing.expected-cost-recorded", "Expected cost → recorded"),
      numeric: true,
      render: (row) =>
        row.expected_unit_cost !== null || row.recorded_unit_cost !== null
          ? `${formatMoneyGBP(row.expected_unit_cost)} → ${formatMoneyGBP(row.recorded_unit_cost)}`
          : "—",
    },
    {
      key: "user",
      header: t("purchasing.recorded-by", "Recorded by"),
      render: (row) => row.recorded_by,
    },
    {
      key: "date",
      header: t("common.date", "Date"),
      render: (row) => formatTimestamp(row.created_at),
    },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={receipt.document_number}
        subtitle={[
          t("purchasing.goods-receipt", "Goods receipt"),
          grnStatusLabel(receipt.status),
          receipt.purchase_order_number ?? "—",
          receipt.receipt_date,
        ].join(" · ")}
        breadcrumbs={[
          { label: t("purchasing.purchasing", "Purchasing") },
          { label: t("purchasing.goods-receipts", "Goods receipts"), to: "/purchasing/goods-receipts" },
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
              {t("common.back", "Back")}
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
                {t("common.action-reverse", "Reverse")}
              </Button>
            ) : null}
          </>
        }
      />
      {reversed ? (
        <div className="error-state" role="alert" data-testid="grn-reversed-notice">
          {t("purchasing.this-goods-receipt-has-been-reversed-reversed-by", "This goods receipt has been reversed{reversedBy}{reversedAt} Stock and GRNI movements were reversed with it.", { reversedBy: receipt.reversed_by ? ` ${t("purchasing.by-reversed-by", "by {reversedBy}", { reversedBy: receipt.reversed_by })}` : "", reversedAt: receipt.reversed_at ? ` ${t(
            "purchasing.on-reversed-at",
            "on {reversedAt}.",
            { reversedAt: formatTimestamp(receipt.reversed_at) },
          )}` : "." })}
        </div>
      ) : null}
      {receipt.discrepancies.length > 0 ? (
        <div className="error-state" role="alert" data-testid="grn-discrepancies-notice">
          {t(
            "purchasing.discrepancies-receiving-discrepancies-raised-on-this-receipt",
            "{discrepancies} receiving discrepancies raised on this receipt — posting was not blocked.",
            { discrepancies: receipt.discrepancies.length },
          )}{" "}
          <Link className="row-link" to="/purchasing/receiving-discrepancies">
            {t("purchasing.view-discrepancies", "View discrepancies")}
          </Link>
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="grn-detail-lines-title">
            <PanelHead
              title={t("purchasing.receipt-lines", "Receipt lines")}
              id="grn-detail-lines-title"
              meta={t(
                "common.count-lines",
                "{count} lines",
                { count: String(receipt.lines.length).padStart(2, "0") },
              )}
            />
            <DataTable
              columns={lineColumns}
              rows={receipt.lines}
              getRowKey={(row) => row.id}
              caption={t(
                "purchasing.received-lines-with-quantities-costs-locations-and",
                "Received lines with quantities, costs, locations and lot or serial numbers.",
              )}
              emptyTitle={t("purchasing.no-receipt-lines", "No receipt lines")}
              emptyMessage={t("purchasing.this-receipt-has-no-lines", "This receipt has no lines.")}
            />
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  {receipt.lines.filter((line) => discrepancyByLineId.has(line.id)).length > 0
                    ? t(
                      "purchasing.count-lines-with-discrepancies",
                      "{count} lines with discrepancies",
                      { count: receipt.lines.filter((line) => discrepancyByLineId.has(line.id)).length },
                    )
                    : t("purchasing.no-line-discrepancies", "No line discrepancies")}
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>{t("purchasing.total-qty", "Total qty")}</dt>
                    <dd>{formatQuantity(receipt.total_quantity)}</dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>{t("purchasing.receipt-net", "Receipt net")}</dt>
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
                title={t("purchasing.receipt-charges", "Receipt charges")}
                id="grn-detail-charges-title"
                meta={t("purchasing.stored-posted-by-the-purchase-invoice", "Stored · Posted by the purchase invoice")}
              />
              <DataTable
                columns={chargeColumns}
                rows={receipt.charges}
                getRowKey={(row) => row.id}
                caption={t(
                  "purchasing.receipt-level-charges-recalculated-on-the-received",
                  "Receipt-level charges recalculated on the received stock lines.",
                )}
                emptyTitle={t("purchasing.no-receipt-charges", "No receipt charges")}
                emptyMessage={t("purchasing.no-receipt-charges-were-recalculated", "No receipt charges were recalculated.")}
              />
            </Panel>
          ) : null}

          <Panel aria-labelledby="grn-detail-discrepancies-title">
            <PanelHead
              title={t("purchasing.receiving-discrepancies", "Receiving discrepancies")}
              id="grn-detail-discrepancies-title"
              meta={
                receipt.discrepancies.length > 0
                  ? t(
                    "purchasing.discrepancies-raised",
                    "{discrepancies} raised",
                    { discrepancies: receipt.discrepancies.length },
                  )
                  : t("purchasing.none-raised", "None raised")
              }
            />
            <DataTable
              columns={discrepancyColumns}
              rows={receipt.discrepancies}
              getRowKey={(row) => row.id}
              caption={t(
                "purchasing.discrepancies-raised-by-this-receipt-with-notes",
                "Discrepancies raised by this receipt, with notes, quantities, costs, user and date.",
              )}
              emptyTitle={t("purchasing.no-discrepancies", "No discrepancies")}
              emptyMessage={t("purchasing.this-receipt-raised-no-discrepancies", "This receipt raised no discrepancies.")}
            />
          </Panel>
        </div>

        <aside className="rail" aria-label={t("purchasing.goods-receipt-rail", "Goods receipt rail")}>
          <Panel aria-labelledby="grn-detail-meta-title">
            <PanelHead title={t("purchasing.receipt", "Receipt")} id="grn-detail-meta-title" meta="P2P" />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>{t("common.purchase-order", "Purchase order")}</dt>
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
                  <dt>{t("common.supplier", "Supplier")}</dt>
                  <dd>
                    {supplier
                      ? `${supplier.code} · ${supplier.name}`
                      : "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("common.warehouse", "Warehouse")}</dt>
                  <dd>
                    {warehouse
                      ? `${warehouse.code}${warehouse.name ? ` · ${warehouse.name}` : ""}`
                      : "—"}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("purchasing.receipt-date", "Receipt date")}</dt>
                  <dd>{receipt.receipt_date}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.reference", "Reference")}</dt>
                  <dd>{receipt.reference ?? "—"}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.currency", "Currency")}</dt>
                  <dd>{receipt.currency_code}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.status", "Status")}</dt>
                  <dd>{grnStatusLabel(receipt.status)}</dd>
                </div>
              </dl>
            </PanelBody>
          </Panel>
          <Panel aria-labelledby="grn-detail-audit-title">
            <PanelHead title={t("common.audit-trail", "Audit trail")} id="grn-detail-audit-title" meta={t("common.events", "Events")} />
            <PanelBody>
              <dl>
                <div className="kv">
                  <dt>{t("common.created", "Created")}</dt>
                  <dd>
                    {formatTimestamp(receipt.created_at)} · {receipt.created_by}
                  </dd>
                </div>
                {reversed ? (
                  <div className="kv">
                    <dt>{t("common.reversed", "Reversed")}</dt>
                    <dd>
                      {formatTimestamp(receipt.reversed_at)} ·{" "}
                      {receipt.reversed_by ?? "—"}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>{t("common.updated", "Updated")}</dt>
                  <dd>{formatTimestamp(receipt.updated_at)}</dd>
                </div>
              </dl>
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={reverseOpen}
        title={t("purchasing.reverse-goods-receipt", "Reverse goods receipt")}
        description={t(
          "purchasing.reverse-document-number-the-stock-receipt-and-grni",
          "Reverse {documentNumber}? The stock receipt and GRNI journal posted with it will be reversed and the purchase order received quantities restored. This cannot be undone here.",
          { documentNumber: receipt.document_number },
        )}
        confirmLabel={t("purchasing.reverse-receipt", "Reverse receipt")}
        busyLabel={t("purchasing.action-reversing", "Reversing…")}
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
