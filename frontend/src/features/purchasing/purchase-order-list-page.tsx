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
        `Order copied. New draft ${copied.data.document_number} opened.`,
      );
      void navigate({
        to: "/purchasing/purchase-orders/$purchaseOrderId",
        params: { purchaseOrderId: copied.data.id },
      });
    },
    onError: (error) => {
      showToast(
        apiErrorMessage(error, "The purchase order could not be copied."),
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
      label: "Open POs",
      value: pad2(summary?.open_po_count ?? 0),
      meta: `Across ${pad2(summary?.open_warehouse_count ?? 0)} warehouses`,
      tone: "primary" as const,
    },
    {
      index: "02",
      label: "Value on order",
      value: formatMoneyGBP(summary?.value_on_order ?? "0"),
      meta: "Unreceived value",
      tone: "info" as const,
    },
    {
      index: "03",
      label: "Late",
      value: pad2(summary?.late_count ?? 0),
      meta:
        (summary?.late_count ?? 0) === 0
          ? "None overdue"
          : `${summary?.late_count} overdue`,
      tone: "warn" as const,
    },
    {
      index: "04",
      label: "Received this month",
      value: formatMoneyGBP(summary?.received_this_month_total ?? "0"),
      meta: `${pad2(summary?.received_this_month_count ?? 0)} orders`,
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
      showToast("Purchase orders exported.");
    } catch (error) {
      showToast(apiErrorMessage(error, "The export could not be downloaded."));
    } finally {
      setExporting(false);
    }
  };

  const columns: DataTableColumn<PurchaseOrderListOut>[] = [
    {
      key: "documentNumber",
      header: "PO #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "supplier",
      header: "Supplier",
      render: (row) => row.supplier_name ?? "—",
    },
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "orderDate",
      header: "Order date",
      render: (row) => row.order_date,
    },
    {
      key: "expected",
      header: "Expected",
      render: (row) => row.earliest_expected_date ?? "—",
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={statusTone(row.status)} done={row.status === 50}>
          {statusLabel(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "total",
      header: "Total",
      numeric: true,
      render: (row) => formatMoneyGBP(row.grand_total),
    },
    {
      key: "receivedPct",
      header: "Received %",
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
      header: "Actions",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/purchasing/purchase-orders/$purchaseOrderId"
            params={{ purchaseOrderId: row.id }}
            aria-label={`Open ${row.document_number}`}
          >
            Open
          </Link>
          {canCreate ? (
            <button
              type="button"
              className="row-action"
              disabled={copyOrder.isPending}
              aria-label={`Copy ${row.document_number}`}
              onClick={() => copyOrder.mutate(row.id)}
            >
              {copyOrder.isPending && copyOrder.variables === row.id
                ? "Copying…"
                : "Copy"}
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
        title="Purchase orders"
        subtitle="Procure to pay · Open worklist"
        breadcrumbs={[{ label: "Purchasing" }, { label: "Purchase orders" }]}
        actions={
          <>
            {canCreate ? (
              <Link className="btn btn-primary" to="/purchasing/purchase-orders/new">
                New PO
              </Link>
            ) : null}
            <Button
              type="button"
              disabled={exporting}
              onClick={() => void runExport(null)}
            >
              {exporting ? "Exporting…" : "Export"}
            </Button>
          </>
        }
      />
      <KpiStrip items={kpis} label="Purchase order summary" />
      <Panel aria-labelledby="po-worklist-title">
        <PanelHead
          title="Purchase order worklist"
          id="po-worklist-title"
          meta={
            query.data
              ? `${query.data.pagination.total} records`
              : "Loading"
          }
        />
        <form
          className="filter-bar"
          aria-label="Purchase order filters"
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
              Search purchase orders
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="po-list-search"
                type="search"
                placeholder="Search PO / supplier / reference"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <LookupField
            id="po-list-supplier"
            label="Supplier"
            value={
              selectedSupplier
                ? supplierLabel(selectedSupplier)
                : supplierInput && suppliersQuery.isPending
                  ? "LOADING ..."
                  : ""
            }
            placeholder="All suppliers"
            onBrowse={() => setSupplierPickerOpen(true)}
            onClear={() => setSupplierInput("")}
            className="filter-field"
          />
          <div className="filter-field">
            <label htmlFor="po-list-warehouse">Warehouse</label>
            <Select
              id="po-list-warehouse"
              value={warehouseInput}
              onChange={(event) => setWarehouseInput(event.target.value)}
            >
              <option value="">All</option>
              {warehouses.map((warehouse) => (
                <option key={warehouse.id} value={warehouse.id}>
                  {warehouse.code} · {warehouse.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <span className="mini-label" id="po-list-status-label">
              Status
            </span>
            <SegmentedControl
              label="Purchase order status"
              options={STATUS_FILTER_OPTIONS}
              value={statusInput}
              onChange={setStatusInput}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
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
              Reset
            </Button>
          </div>
        </form>
        <div className="bulk-bar" data-testid="po-bulk-bar">
          <span className="bulk-count" aria-live="polite" aria-atomic="true">
            Selected {selectedKeys.length}
          </span>
          <div className="bulk-actions" role="group" aria-label="Bulk actions">
            <Button
              size="sm"
              disabled={selectedKeys.length === 0 || exporting}
              onClick={() => void runExport(selectedKeys)}
            >
              Export selected
            </Button>
          </div>
        </div>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading purchase orders</strong>
            Reading the open worklist.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The purchase order list could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Purchase orders with supplier, warehouse, order date, expected date, status, total and received percentage."
            emptyTitle={filterActive ? "No matching purchase orders" : "No purchase orders"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No purchase orders have been raised yet."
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
              unit="Purchase orders"
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <EntityPicker
        open={supplierPickerOpen}
        title="Select supplier"
        searchLabel="Search suppliers"
        searchPlaceholder="Search code or name"
        caption="Active suppliers that purchase orders can be raised against."
        records={suppliers}
        getKey={(row) => row.id}
        getSearchText={(row) =>
          `${row.code} ${row.name} ${row.city ?? ""} ${row.postcode ?? ""}`
        }
        columns={supplierPickerColumns(termLabel)}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError
            ? "The supplier list could not be loaded."
            : undefined
        }
        addedKeys={supplierInput ? [supplierInput] : []}
        emptyMessage="No active suppliers"
        onSelect={(row) => setSupplierInput(row.id)}
        onClose={() => setSupplierPickerOpen(false)}
      />
    </>
  );
}
