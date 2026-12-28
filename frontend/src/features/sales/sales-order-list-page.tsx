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
import {
  customersQueryOptions,
  paymentTermsQueryOptions,
} from "@/features/partners/queries";
import type { SalesOrderListOut } from "./api";
import { SalesOrderBulkActions } from "./bulk-actions";
import {
  SALES_ORDER_PAGE_SIZE,
  STATUS_FILTER_OPTIONS,
  statusLabel,
  statusTone,
} from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { customerLabel, salesCustomerPickerColumns } from "./picker-columns";
import { copySalesOrderAndInvalidate, salesOrdersQueryOptions } from "./queries";

export interface SalesOrderListPageProps {
  canCreate: boolean;
  canAcknowledge: boolean;
  canAllocate: boolean;
  canCreateShipments: boolean;
}

interface AppliedFilters {
  search: string;
  customerId: string;
  warehouseId: string;
  status: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  search: "",
  customerId: "",
  warehouseId: "",
  status: "",
};

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Transactional sales-order worklist (feature 15): server-computed
 * KPI summary over every order, applied-vs-input filters and the
 * paged table (page size 8, prototype parity with purchase orders).
 * Status cells show the label text, never the numeric code. The list
 * payload carries no per-row credit/hold flags, so those indicators
 * live on the order form where the customer record is loaded.
 */
export function SalesOrderListPage({
  canCreate,
  canAcknowledge,
  canAllocate,
  canCreateShipments,
}: SalesOrderListPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const copyOrder = useMutation({
    mutationFn: (salesOrderId: string) =>
      copySalesOrderAndInvalidate(queryClient, salesOrderId),
    onSuccess: (copied) => {
      showToast(
        `Order copied. New draft ${copied.data.document_number} opened.`,
      );
      void navigate({
        to: "/sales/sales-orders/$salesOrderId",
        params: { salesOrderId: copied.data.id },
      });
    },
    onError: (error) => {
      showToast(
        apiErrorMessage(error, "The sales order could not be copied."),
      );
    },
  });
  const [searchInput, setSearchInput] = useState("");
  const [customerInput, setCustomerInput] = useState("");
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [warehouseInput, setWarehouseInput] = useState("");
  const [statusInput, setStatusInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const query = useQuery(
    salesOrdersQueryOptions({
      page,
      pageSize: SALES_ORDER_PAGE_SIZE,
      status: applied.status ? Number(applied.status) : undefined,
      customerId: applied.customerId || undefined,
      warehouseId: applied.warehouseId || undefined,
      search: applied.search || undefined,
    }),
  );

  const customersQuery = useQuery(
    customersQueryOptions({ isActive: true, pageSize: 100 }),
  );
  const customers = useMemo(
    () => customersQuery.data?.data ?? [],
    [customersQuery.data?.data],
  );
  const customerById = useMemo(
    () => new Map(customers.map((row) => [row.id, row])),
    [customers],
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
      label: "Open SOs",
      value: pad2(summary?.open_so_count ?? 0),
      meta: `Across ${pad2(summary?.open_customer_count ?? 0)} customers`,
      tone: "primary" as const,
    },
    {
      index: "02",
      label: "Value on order",
      value: formatMoneyGBP(summary?.value_on_order ?? "0"),
      meta: "Open order value",
      tone: "info" as const,
    },
    {
      index: "03",
      label: "Overdue",
      value: pad2(summary?.overdue_count ?? 0),
      meta:
        (summary?.overdue_count ?? 0) === 0
          ? "None overdue"
          : `${summary?.overdue_count} past required date`,
      tone: "warn" as const,
    },
    {
      index: "04",
      label: "Open customers",
      value: pad2(summary?.open_customer_count ?? 0),
      meta: "With open orders",
      tone: "success" as const,
    },
  ];

  const columns: DataTableColumn<SalesOrderListOut>[] = [
    {
      key: "documentNumber",
      header: "SO #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "customer",
      header: "Customer",
      render: (row) =>
        row.customer_name ? (
          <span>
            {row.customer_name}
            {row.customer_code ? (
              <span className="cell-sub"> · {row.customer_code}</span>
            ) : null}
          </span>
        ) : (
          "—"
        ),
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
      key: "required",
      header: "Required",
      render: (row) => row.required_date ?? "—",
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={statusTone(row.status)} done={row.status === 70}>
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
      key: "actions",
      header: "Actions",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/sales/sales-orders/$salesOrderId"
            params={{ salesOrderId: row.id }}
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
    applied.customerId !== "" ||
    applied.warehouseId !== "" ||
    applied.status !== "";

  const selectedCustomer = customerInput
    ? customerById.get(customerInput)
    : undefined;

  return (
    <>
      <PageHeader
        title="Sales orders"
        subtitle="Order to cash · Open worklist"
        breadcrumbs={[{ label: "Sales" }, { label: "Sales orders" }]}
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/sales/sales-orders/new">
              New SO
            </Link>
          ) : null
        }
      />
      <KpiStrip items={kpis} label="Sales order summary" />
      <Panel aria-labelledby="so-worklist-title">
        <PanelHead
          title="Sales order worklist"
          id="so-worklist-title"
          meta={
            query.data
              ? `${query.data.pagination.total} records`
              : "Loading"
          }
        />
        <form
          className="filter-bar"
          aria-label="Sales order filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              customerId: customerInput,
              warehouseId: warehouseInput,
              status: statusInput,
            });
            setSelectedIds([]);
          }}
        >
          <div className="filter-field filter-search">
            <label className="sr-only" htmlFor="so-list-search">
              Search sales orders
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="so-list-search"
                type="search"
                placeholder="Search SO / customer / reference"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <LookupField
            id="so-list-customer"
            label="Customer"
            value={
              selectedCustomer
                ? customerLabel(selectedCustomer)
                : customerInput && customersQuery.isPending
                  ? "LOADING ..."
                  : ""
            }
            placeholder="All customers"
            onBrowse={() => setCustomerPickerOpen(true)}
            onClear={() => setCustomerInput("")}
            className="filter-field"
          />
          <div className="filter-field">
            <label htmlFor="so-list-warehouse">Warehouse</label>
            <Select
              id="so-list-warehouse"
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
            <span className="mini-label" id="so-list-status-label">
              Status
            </span>
            <SegmentedControl
              label="Sales order status"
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
                setCustomerInput("");
                setWarehouseInput("");
                setStatusInput("");
                setApplied(EMPTY_FILTERS);
                setPage(1);
                setSelectedIds([]);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        <SalesOrderBulkActions
          selectedIds={selectedIds}
          onClearSelection={() => setSelectedIds([])}
          canAcknowledge={canAcknowledge}
          canAllocate={canAllocate}
          canCreateShipments={canCreateShipments}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading sales orders</strong>
            Reading the open worklist.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {" "}
              {apiErrorMessage(
                query.error,
                "The sales order list could not be loaded.",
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
            caption="Sales orders with customer, warehouse, order date, required date, status and total."
            emptyTitle={filterActive ? "No matching sales orders" : "No sales orders"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No sales orders have been raised yet."
            }
            selectable={
              canAcknowledge || canAllocate || canCreateShipments
            }
            selectedKeys={selectedIds}
            onSelectionChange={setSelectedIds}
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
                setSelectedIds([]);
              }}
              unit="sales orders"
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <EntityPicker
        open={customerPickerOpen}
        title="Select customer"
        searchLabel="Search customers"
        searchPlaceholder="Search code or name"
        caption="Active customers that sales orders can be raised against."
        records={customers}
        getKey={(row) => row.id}
        getSearchText={(row) =>
          `${row.code} ${row.name} ${row.city ?? ""} ${row.postcode ?? ""}`
        }
        columns={salesCustomerPickerColumns(termLabel)}
        loading={customersQuery.isPending}
        error={
          customersQuery.isError
            ? "The customer list could not be loaded."
            : undefined
        }
        addedKeys={customerInput ? [customerInput] : []}
        emptyMessage="No active customers"
        onSelect={(row) => setCustomerInput(row.id)}
        onClose={() => setCustomerPickerOpen(false)}
      />
    </>
  );
}
