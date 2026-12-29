import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { formatQuantity, formatTimestamp } from "@/features/inventory/format";
import { formatMoneyGBP } from "@/features/ledger/format";
import { productsQueryOptions } from "@/features/master-data/queries";
import { t } from "@/lib/labels";
import type { ReceivingDiscrepancyOut } from "./receiving-api";
import {
  DISCREPANCY_STATUS_FILTER_OPTIONS,
  DISCREPANCY_TYPE_FILTER_OPTIONS,
  GOODS_RECEIPT_PAGE_SIZE,
  discrepancyTypeLabel,
  discrepancyTypeTone,
} from "./receiving-constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { receivingDiscrepanciesQueryOptions } from "./receiving-queries";
import { purchaseOrdersQueryOptions } from "./queries";

interface AppliedFilters {
  status: string;
  discrepancyType: string;
  purchaseOrderId: string;
  dateFrom: string;
  dateTo: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  status: "",
  discrepancyType: "",
  purchaseOrderId: "",
  dateFrom: "",
  dateTo: "",
};

function recordDate(value: string): string {
  return value.slice(0, 10);
}

/**
 * Receiving-discrepancy list (feature 10, P2P-14): informational rows
 * raised at receipt (quantity outside tolerance, price differences,
 * condition/wrong-item flags). Read-only — discrepancies never block
 * posting or invoicing, and there is no resolve action in v1.
 */
export function ReceivingDiscrepancyListPage() {
  const [statusInput, setStatusInput] = useState("");
  const [typeInput, setTypeInput] = useState("");
  const [poInput, setPoInput] = useState("");
  const [dateFromInput, setDateFromInput] = useState("");
  const [dateToInput, setDateToInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);

  const query = useQuery(
    receivingDiscrepanciesQueryOptions({
      page,
      pageSize: GOODS_RECEIPT_PAGE_SIZE,
      status: applied.status || undefined,
      discrepancyType: applied.discrepancyType || undefined,
      purchaseOrderId: applied.purchaseOrderId || undefined,
      dateFrom: applied.dateFrom || undefined,
      dateTo: applied.dateTo || undefined,
    }),
  );
  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const productById = useMemo(
    () => new Map((productsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [productsQuery.data?.data],
  );
  const purchaseOrdersQuery = useQuery(
    purchaseOrdersQueryOptions({ pageSize: 100 }),
  );

  const columns: DataTableColumn<ReceivingDiscrepancyOut>[] = [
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
      key: "purchaseOrder",
      header: t("purchasing.po", "PO #"),
      render: (row) =>
        row.purchase_order_number ? (
          <Link
            className="row-link"
            to="/purchasing/purchase-orders/$purchaseOrderId"
            params={{ purchaseOrderId: row.purchase_order_id }}
          >
            {row.purchase_order_number}
          </Link>
        ) : (
          "—"
        ),
    },
    {
      key: "goodsReceipt",
      header: t("purchasing.grn", "GRN #"),
      render: (row) =>
        row.goods_receipt_number ? (
          <Link
            className="row-link"
            to="/purchasing/goods-receipts/$goodsReceiptId"
            params={{ goodsReceiptId: row.goods_receipt_id }}
          >
            {row.goods_receipt_number}
          </Link>
        ) : (
          "—"
        ),
    },
    {
      key: "product",
      header: t("common.product", "Product"),
      render: (row) => {
        const product = row.product_id ? productById.get(row.product_id) : undefined;
        return product ? `${product.sku} · ${product.description}` : "—";
      },
    },
    {
      key: "expectedQty",
      header: t("purchasing.expected-qty", "Expected qty"),
      numeric: true,
      render: (row) =>
        row.ordered_quantity !== null ? formatQuantity(row.ordered_quantity) : "—",
    },
    {
      key: "receivedQty",
      header: t("purchasing.received-qty", "Received qty"),
      numeric: true,
      render: (row) =>
        row.received_quantity !== null ? formatQuantity(row.received_quantity) : "—",
    },
    {
      key: "variance",
      header: t("purchasing.qty-variance", "Qty variance"),
      numeric: true,
      render: (row) =>
        row.quantity_variance !== null ? formatQuantity(row.quantity_variance) : "—",
    },
    {
      key: "expectedCost",
      header: t("purchasing.expected-cost", "Expected cost"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.expected_unit_cost),
    },
    {
      key: "recordedCost",
      header: t("purchasing.recorded-cost", "Recorded cost"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.recorded_unit_cost),
    },
    {
      key: "notes",
      header: t("common.notes", "Notes"),
      render: (row) => (
        <span title={row.notes}>
          {row.notes}
          {row.evidence_reference ? (
            <span className="cell-sub">{t(
              "purchasing.evidence-evidence-reference",
              "Evidence: {evidenceReference}",
              { evidenceReference: row.evidence_reference },
            )}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: "user",
      header: t("purchasing.user", "User"),
      render: (row) => row.recorded_by,
    },
    {
      key: "date",
      header: t("common.date", "Date"),
      render: (row) => formatTimestamp(row.created_at),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone="warning">{row.status}</StatusPill>
      ),
    },
  ];

  const filterActive =
    applied.status !== "" ||
    applied.discrepancyType !== "" ||
    applied.purchaseOrderId !== "" ||
    applied.dateFrom !== "" ||
    applied.dateTo !== "";

  return (
    <>
      <PageHeader
        title={t("purchasing.receiving-discrepancies", "Receiving discrepancies")}
        subtitle={t(
          "purchasing.purchase-to-pay-informational-never-blocks-posting",
          "Purchase to pay · Informational · Never blocks posting",
        )}
        breadcrumbs={[{ label: t("purchasing.purchasing", "Purchasing") }, { label: t("purchasing.discrepancies", "Discrepancies") }]}
      />
      <Panel aria-labelledby="discrepancy-list-title">
        <PanelHead
          title={t("purchasing.discrepancy-worklist", "Discrepancy worklist")}
          id="discrepancy-list-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("purchasing.receiving-discrepancy-filters", "Receiving discrepancy filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              status: statusInput,
              discrepancyType: typeInput,
              purchaseOrderId: poInput,
              dateFrom: dateFromInput,
              dateTo: dateToInput,
            });
          }}
        >
          <div className="filter-field">
            <span className="mini-label" id="discrepancy-type-label">
              {t("common.type", "Type")}
            </span>
            <SegmentedControl
              label={t("purchasing.discrepancy-type", "Discrepancy type")}
              options={DISCREPANCY_TYPE_FILTER_OPTIONS}
              value={typeInput}
              onChange={setTypeInput}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="discrepancy-po">{t("common.purchase-order", "Purchase order")}</label>
            <Select
              id="discrepancy-po"
              aria-label={t("common.purchase-order", "Purchase order")}
              value={poInput}
              onChange={(event) => setPoInput(event.target.value)}
            >
              <option value="">{t("purchasing.all-pos", "All POs")}</option>
              {(purchaseOrdersQuery.data?.data ?? []).map((po) => (
                <option key={po.id} value={po.id}>
                  {po.document_number} · {po.supplier_name ?? po.supplier_code ?? "—"}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <span className="mini-label" id="discrepancy-status-label">
              {t("common.status", "Status")}
            </span>
            <SegmentedControl
              label={t("purchasing.discrepancy-status", "Discrepancy status")}
              options={DISCREPANCY_STATUS_FILTER_OPTIONS}
              value={statusInput}
              onChange={setStatusInput}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="discrepancy-date-from">{t("common.from", "From")}</label>
            <Input
              id="discrepancy-date-from"
              aria-label={t("purchasing.recorded-from-date", "Recorded from date")}
              type="date"
              value={dateFromInput}
              onChange={(event) => setDateFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="discrepancy-date-to">{t("common.to", "To")}</label>
            <Input
              id="discrepancy-date-to"
              aria-label={t("purchasing.recorded-to-date", "Recorded to date")}
              type="date"
              value={dateToInput}
              onChange={(event) => setDateToInput(event.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setStatusInput("");
                setTypeInput("");
                setPoInput("");
                setDateFromInput("");
                setDateToInput("");
                setApplied(EMPTY_FILTERS);
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("purchasing.loading-discrepancies", "Loading discrepancies")}</strong>
            {t(
              "purchasing.reading-the-receiving-discrepancy-list",
              "Reading the receiving discrepancy list.",
            )}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t(
                  "purchasing.the-discrepancy-list-could-not-be-loaded",
                  "The discrepancy list could not be loaded.",
                ),
              )}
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
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption={t(
              "purchasing.receiving-discrepancies-with-type-purchase-order-and",
              "Receiving discrepancies with type, purchase order and goods receipt references, expected and received quantities and costs, notes, user, date and status.",
            )}
            emptyTitle={filterActive ? t("purchasing.no-matching-discrepancies", "No matching discrepancies") : t("purchasing.no-discrepancies", "No discrepancies")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "purchasing.no-receiving-discrepancies-recorded-up-to-date",
                  "No receiving discrepancies recorded up to {Date}.",
                  { Date: recordDate(new Date().toISOString()) },
                )
            }
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit={t("purchasing.discrepancies-2", "discrepancies")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
    </>
  );
}
