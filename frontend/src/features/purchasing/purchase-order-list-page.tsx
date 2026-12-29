import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import { KpiStrip } from "@/components/ui/kpi";
import { LookupField } from "@/components/ui/lookup-field";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatMoneyGBP } from "@/features/ledger/format";
import { warehousesQueryOptions } from "@/features/master-data/queries";
import { paymentTermsQueryOptions, suppliersQueryOptions } from "@/features/partners/queries";
import { t } from "@/lib/labels";
import { exportPurchaseOrders, type PurchaseOrderListOut } from "./api";
import { PURCHASE_ORDER_PAGE_SIZE, STATUS_FILTER_OPTIONS, statusLabel, statusTone } from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { supplierLabel, supplierPickerColumns } from "./picker-columns";
import { copyPurchaseOrderAndInvalidate, purchaseOrdersQueryOptions } from "./queries";
import { formatReceivedPercent } from "./schemas";

export interface PurchaseOrderListPageProps {
  canCreate: boolean;
}

interface AppliedFilters {
  search: string;
  supplierId: string;
  warehouseId: string;
  status: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  search: "",
  supplierId: "",
  warehouseId: "",
  status: "",
};

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

async function downloadCsv(blob: Blob): Promise<void> {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "purchase-orders.csv";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Transactional purchase-order worklist (feature 09): server-computed
 * KPI summary over every order, applied-vs-input filters, bulk export
 * of the selected rows and the paged table (page size 8, prototype
 * parity). Status cells show the label text, never the numeric code.
 */
export function PurchaseOrderListPage({ canCreate }: PurchaseOrderListPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const copyOrder = useMutation({
    mutationFn: (purchaseOrderId: string) =>
      copyPurchaseOrderAndInvalidate(queryClient, purchaseOrderId),
    onSuccess: (copied) => {
      showToast(
        t(
          "purchasing.order-copied-new-draft-document-number-opened",
          "Order copied. New draft {documentNumber} opened.",
          { documentNumber: copied.data.document_number },
        ),
      );
      void navigate({
        to: "/purchasing/purchase-orders/$purchaseOrderId",
        params: { purchaseOrderId: copied.data.id },
      });
    },
    onError: (error) => {
      showToast(
        apiErrorMessage(error, t(
          "purchasing.the-purchase-order-could-not-be-copied",
          "The purchase order could not be copied.",
        )),
      );
    },
  });
  const [searchInput, setSearchInput] = useState("");
  const [supplierInput, setSupplierInput] = useState("");
  const [supplierPickerOpen, setSupplierPickerOpen] = useState(false);
  const [warehouseInput, setWarehouseInput] = useState("");
  const [statusInput, setStatusInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);

  const query = useQuery(
    purchaseOrdersQueryOptions({
      page,
      pageSize: PURCHASE_ORDER_PAGE_SIZE,
      status: applied.status ? Number(applied.status) : undefined,
      supplierId: applied.supplierId || undefined,
      warehouseId: applied.warehouseId || undefined,
      search: applied.search || undefined,
    }),
  );

  const suppliersQuery = useQuery(
    suppliersQueryOptions({ isActive: true, pageSize: 100 }),
  );
  const suppliers = useMemo(
    () => suppliersQuery.data?.data ?? [],
    [suppliersQuery.data?.data],
  );
  const supplierById = useMemo(
    () => new Map(suppliers.map((row) => [row.id, row])),
    [suppliers],
  );
  const paymentTermsQuery = useQuery(
    paymentTermsQueryOptions({ isActive: true, pageSize: 100 }),
  );
  const termLabel = useMemo(() => {
    const byId = new Map(
      (paymentTermsQuery.data?.data ?? []).map((row) => [
        row.id,
        `${row.code} · ${row.name}`,
      ]),
    );
    return (paymentTermId: string | null) =>
      paymentTermId ? (byId.get(paymentTermId) ?? "—") : "—";
  }, [paymentTermsQuery.data?.data]);

  const warehousesQuery = useQuery(
    warehousesQueryOptions({ isActive: true, pageSize: 100 }),
  );
  const warehouses = useMemo(
    () => warehousesQuery.data?.data ?? [],
    [warehousesQuery.data?.data],
  );

  const summary = query.data?.summary;
  const kpis = [
    {
      index: "01",
      label: t("purchasing.open-pos", "Open POs"),
      value: pad2(summary?.open_po_count ?? 0),
      meta: t(
        "purchasing.across-open-warehouse-count-warehouses",
        "Across {openWarehouseCount} warehouses",
        { openWarehouseCount: pad2(summary?.open_warehouse_count ?? 0) },
      ),
      tone: "primary" as const,
    },
    {
      index: "02",
      label: t("purchasing.value-on-order", "Value on order"),
      value: formatMoneyGBP(summary?.value_on_order ?? "0"),
      meta: t("purchasing.unreceived-value", "Unreceived value"),
      tone: "info" as const,
    },
    {
      index: "03",
      label: t("purchasing.late", "Late"),
      value: pad2(summary?.late_count ?? 0),
      meta:
        (summary?.late_count ?? 0) === 0
          ? t("purchasing.none-overdue", "None overdue")
          : t("purchasing.late-count-overdue", "{lateCount} overdue", { lateCount: summary?.late_count }),
      tone: "warn" as const,
    },
    {
      index: "04",
      label: t("purchasing.received-this-month", "Received this month"),
      value: formatMoneyGBP(summary?.received_this_month_total ?? "0"),
      meta: t(
        "purchasing.received-this-month-count-orders",
        "{receivedThisMonthCount} orders",
        { receivedThisMonthCount: pad2(summary?.received_this_month_count ?? 0) },
      ),
      tone: "success" as const,
    },
  ];

  const runExport = async (ids: string[] | null) => {
    setExporting(true);
    try {
      const blob = await exportPurchaseOrders(
        ids
          ? { ids }
          : {
              status: applied.status ? Number(applied.status) : null,
              supplier_id: applied.supplierId || null,
              warehouse_id: applied.warehouseId || null,
              search: applied.search || null,
            },
      );
      await downloadCsv(blob);
      showToast(t("purchasing.purchase-orders-exported", "Purchase orders exported."));
    } catch (error) {
      showToast(apiErrorMessage(error, t("purchasing.the-export-could-not-be-downloaded", "The export could not be downloaded.")));
    } finally {
      setExporting(false);
    }
  };

  const columns: DataTableColumn<PurchaseOrderListOut>[] = [
    {
      key: "documentNumber",
      header: t("purchasing.po", "PO #"),
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "supplier",
      header: t("common.supplier", "Supplier"),
      render: (row) => row.supplier_name ?? "—",
    },
    {
      key: "warehouse",
      header: t("common.warehouse", "Warehouse"),
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "orderDate",
      header: t("common.order-date", "Order date"),
      render: (row) => row.order_date,
    },
    {
      key: "expected",
      header: t("purchasing.expected", "Expected"),
      render: (row) => row.earliest_expected_date ?? "—",
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={statusTone(row.status)} done={row.status === 50}>
          {statusLabel(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "total",
      header: t("common.total", "Total"),
      numeric: true,
      render: (row) => formatMoneyGBP(row.grand_total),
    },
    {
      key: "receivedPct",
      header: t("purchasing.received", "Received %"),
      render: (row) => {
        const pct = formatReceivedPercent(row.received_pct);
        return (
          <span className="received">
            <span className="bar" aria-hidden="true">
              <span className="bar-fill" style={{ width: `${pct.width}%` }} />
            </span>
            <span className="received-pct">{pct.label}</span>
          </span>
        );
      },
    },
    {
      key: "actions",
      header: t("common.actions", "Actions"),
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/purchasing/purchase-orders/$purchaseOrderId"
            params={{ purchaseOrderId: row.id }}
            aria-label={t(
              "common.open-document-number",
              "Open {documentNumber}",
              { documentNumber: row.document_number },
            )}
          >
            {t("common.open", "Open")}
          </Link>
          {canCreate ? (
            <button
              type="button"
              className="row-action"
              disabled={copyOrder.isPending}
              aria-label={t(
                "purchasing.copy-document-number",
                "Copy {documentNumber}",
                { documentNumber: row.document_number },
              )}
              onClick={() => copyOrder.mutate(row.id)}
            >
              {copyOrder.isPending && copyOrder.variables === row.id
                ? t("purchasing.action-copying", "Copying…")
                : t("common.action-copy", "Copy")}
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  const filterActive =
    applied.search !== "" ||
    applied.supplierId !== "" ||
    applied.warehouseId !== "" ||
    applied.status !== "";

  const selectedSupplier = supplierInput
    ? supplierById.get(supplierInput)
    : undefined;

  return (
    <>
      <PageHeader
        title={t("purchasing.purchase-orders", "Purchase orders")}
        subtitle={t("purchasing.procure-to-pay-open-worklist", "Procure to pay · Open worklist")}
        breadcrumbs={[{ label: t("purchasing.purchasing", "Purchasing") }, { label: t("purchasing.purchase-orders", "Purchase orders") }]}
        actions={
          <>
            {canCreate ? (
              <Link className="btn btn-primary" to="/purchasing/purchase-orders/new">
                {t("purchasing.new-po", "New PO")}
              </Link>
            ) : null}
            <Button
              type="button"
              disabled={exporting}
              onClick={() => void runExport(null)}
            >
              {exporting ? t("common.action-exporting", "Exporting…") : t("purchasing.action-export", "Export")}
            </Button>
          </>
        }
      />
      <KpiStrip items={kpis} label={t("purchasing.purchase-order-summary", "Purchase order summary")} />
      <Panel aria-labelledby="po-worklist-title">
        <PanelHead
          title={t("purchasing.purchase-order-worklist", "Purchase order worklist")}
          id="po-worklist-title"
          meta={
            query.data
              ? t("common.total-records", "{total} records", { total: query.data.pagination.total })
              : t("common.loading", "Loading")
          }
        />
        <form
          className="filter-bar"
          aria-label={t("purchasing.purchase-order-filters", "Purchase order filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setSelectedKeys([]);
            setApplied({
              search: searchInput.trim(),
              supplierId: supplierInput,
              warehouseId: warehouseInput,
              status: statusInput,
            });
          }}
        >
          <div className="filter-field filter-search">
            <label className="sr-only" htmlFor="po-list-search">
              {t("purchasing.search-purchase-orders", "Search purchase orders")}
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="po-list-search"
                type="search"
                placeholder={t("purchasing.search-po-supplier-reference", "Search PO / supplier / reference")}
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <LookupField
            id="po-list-supplier"
            label={t("common.supplier", "Supplier")}
            value={
              selectedSupplier
                ? supplierLabel(selectedSupplier)
                : supplierInput && suppliersQuery.isPending
                  ? "Loading…"
                  : ""
            }
            placeholder={t("common.all-suppliers", "All suppliers")}
            onBrowse={() => setSupplierPickerOpen(true)}
            onClear={() => setSupplierInput("")}
            className="filter-field"
          />
          <div className="filter-field">
            <label htmlFor="po-list-warehouse">{t("common.warehouse", "Warehouse")}</label>
            <Select
              id="po-list-warehouse"
              value={warehouseInput}
              onChange={(event) => setWarehouseInput(event.target.value)}
            >
              <option value="">{t("common.all", "All")}</option>
              {warehouses.map((warehouse) => (
                <option key={warehouse.id} value={warehouse.id}>
                  {warehouse.code} · {warehouse.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <span className="mini-label" id="po-list-status-label">
              {t("common.status", "Status")}
            </span>
            <SegmentedControl
              label={t("purchasing.purchase-order-status", "Purchase order status")}
              options={STATUS_FILTER_OPTIONS}
              value={statusInput}
              onChange={setStatusInput}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setSupplierInput("");
                setWarehouseInput("");
                setStatusInput("");
                setApplied(EMPTY_FILTERS);
                setPage(1);
                setSelectedKeys([]);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        <div className="bulk-bar" data-testid="po-bulk-bar">
          <span className="bulk-count" aria-live="polite" aria-atomic="true">
            {t(
              "purchasing.selected-selected-keys",
              "Selected {selectedKeys}",
              { selectedKeys: selectedKeys.length },
            )}
          </span>
          <div className="bulk-actions" role="group" aria-label={t("common.bulk-actions", "Bulk actions")}>
            <Button
              size="sm"
              disabled={selectedKeys.length === 0 || exporting}
              onClick={() => void runExport(selectedKeys)}
            >
              {t("purchasing.export-selected", "Export selected")}
            </Button>
          </div>
        </div>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("purchasing.loading-purchase-orders", "Loading purchase orders")}</strong>
            {t("purchasing.reading-the-open-worklist", "Reading the open worklist.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t(
                  "purchasing.the-purchase-order-list-could-not-be",
                  "The purchase order list could not be loaded.",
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
              "purchasing.purchase-orders-with-supplier-warehouse-order-date",
              "Purchase orders with supplier, warehouse, order date, expected date, status, total and received percentage.",
            )}
            emptyTitle={filterActive ? t("purchasing.no-matching-purchase-orders", "No matching purchase orders") : t("purchasing.no-purchase-orders", "No purchase orders")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "purchasing.no-purchase-orders-have-been-raised-yet",
                  "No purchase orders have been raised yet.",
                )
            }
            selectable
            selectedKeys={selectedKeys}
            onSelectionChange={setSelectedKeys}
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={(next) => {
                setPage(next);
                setSelectedKeys([]);
              }}
              unit={t("purchasing.purchase-orders-2", "purchase orders")}
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <EntityPicker
        open={supplierPickerOpen}
        title={t("common.select-supplier", "Select supplier")}
        searchLabel={t("common.search-suppliers", "Search suppliers")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "purchasing.active-suppliers-that-purchase-orders-can-be",
          "Active suppliers that purchase orders can be raised against.",
        )}
        records={suppliers}
        getKey={(row) => row.id}
        getSearchText={(row) =>
          `${row.code} ${row.name} ${row.city ?? ""} ${row.postcode ?? ""}`
        }
        columns={supplierPickerColumns(termLabel)}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError
            ? t("common.the-supplier-list-could-not-be-loaded", "The supplier list could not be loaded.")
            : undefined
        }
        addedKeys={supplierInput ? [supplierInput] : []}
        emptyMessage={t("purchasing.no-active-suppliers", "No active suppliers")}
        onSelect={(row) => setSupplierInput(row.id)}
        onClose={() => setSupplierPickerOpen(false)}
      />
    </>
  );
}
