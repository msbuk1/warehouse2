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
import { t } from "@/lib/labels";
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
        t(
          "sales.order-copied-new-draft-document-number-opened",
          "Order copied. New draft {documentNumber} opened.",
          { documentNumber: copied.data.document_number },
        ),
      );
      void navigate({
        to: "/sales/sales-orders/$salesOrderId",
        params: { salesOrderId: copied.data.id },
      });
    },
    onError: (error) => {
      showToast(
        apiErrorMessage(error, t("sales.the-sales-order-could-not-be-copied", "The sales order could not be copied.")),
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
      label: t("sales.open-sos", "Open SOs"),
      value: pad2(summary?.open_so_count ?? 0),
      meta: t(
        "sales.across-open-customer-count-customers",
        "Across {openCustomerCount} customers",
        { openCustomerCount: pad2(summary?.open_customer_count ?? 0) },
      ),
      tone: "primary" as const,
    },
    {
      index: "02",
      label: t("sales.value-on-order", "Value on order"),
      value: formatMoneyGBP(summary?.value_on_order ?? "0"),
      meta: t("sales.open-order-value", "Open order value"),
      tone: "info" as const,
    },
    {
      index: "03",
      label: t("common.overdue", "Overdue"),
      value: pad2(summary?.overdue_count ?? 0),
      meta:
        (summary?.overdue_count ?? 0) === 0
          ? t("sales.none-overdue", "None overdue")
          : t(
            "sales.overdue-count-past-required-date",
            "{overdueCount} past required date",
            { overdueCount: summary?.overdue_count },
          ),
      tone: "warn" as const,
    },
    {
      index: "04",
      label: t("sales.open-customers", "Open customers"),
      value: pad2(summary?.open_customer_count ?? 0),
      meta: t("sales.with-open-orders", "With open orders"),
      tone: "success" as const,
    },
  ];

  const columns: DataTableColumn<SalesOrderListOut>[] = [
    {
      key: "documentNumber",
      header: t("sales.so", "SO #"),
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "customer",
      header: t("common.customer", "Customer"),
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
      header: t("common.warehouse", "Warehouse"),
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "orderDate",
      header: t("common.order-date", "Order date"),
      render: (row) => row.order_date,
    },
    {
      key: "required",
      header: t("common.required", "Required"),
      render: (row) => row.required_date ?? "—",
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={statusTone(row.status)} done={row.status === 70}>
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
      key: "actions",
      header: t("common.actions", "Actions"),
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/sales/sales-orders/$salesOrderId"
            params={{ salesOrderId: row.id }}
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
                "sales.copy-document-number",
                "Copy {documentNumber}",
                { documentNumber: row.document_number },
              )}
              onClick={() => copyOrder.mutate(row.id)}
            >
              {copyOrder.isPending && copyOrder.variables === row.id
                ? t("sales.action-copying", "Copying…")
                : t("common.action-copy", "Copy")}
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
        title={t("sales.sales-orders", "Sales orders")}
        subtitle={t("sales.order-to-cash-open-worklist", "Order to cash · Open worklist")}
        breadcrumbs={[{ label: t("common.sales", "Sales") }, { label: t("sales.sales-orders", "Sales orders") }]}
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/sales/sales-orders/new">
              {t("sales.new-so", "New SO")}
            </Link>
          ) : null
        }
      />
      <KpiStrip items={kpis} label={t("sales.sales-order-summary", "Sales order summary")} />
      <Panel aria-labelledby="so-worklist-title">
        <PanelHead
          title={t("sales.sales-order-worklist", "Sales order worklist")}
          id="so-worklist-title"
          meta={
            query.data
              ? t("common.total-records", "{total} records", { total: query.data.pagination.total })
              : t("common.loading", "Loading")
          }
        />
        <form
          className="filter-bar"
          aria-label={t("sales.sales-order-filters", "Sales order filters")}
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
              {t("sales.search-sales-orders", "Search sales orders")}
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                <Search />
              </span>
              <Input
                id="so-list-search"
                type="search"
                placeholder={t("sales.search-so-customer-reference", "Search SO / customer / reference")}
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <LookupField
            id="so-list-customer"
            label={t("common.customer", "Customer")}
            value={
              selectedCustomer
                ? customerLabel(selectedCustomer)
                : customerInput && customersQuery.isPending
                  ? "LOADING ..."
                  : ""
            }
            placeholder={t("common.all-customers", "All customers")}
            onBrowse={() => setCustomerPickerOpen(true)}
            onClear={() => setCustomerInput("")}
            className="filter-field"
          />
          <div className="filter-field">
            <label htmlFor="so-list-warehouse">{t("common.warehouse", "Warehouse")}</label>
            <Select
              id="so-list-warehouse"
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
            <span className="mini-label" id="so-list-status-label">
              {t("common.status", "Status")}
            </span>
            <SegmentedControl
              label={t("sales.sales-order-status", "Sales order status")}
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
                setCustomerInput("");
                setWarehouseInput("");
                setStatusInput("");
                setApplied(EMPTY_FILTERS);
                setPage(1);
                setSelectedIds([]);
              }}
            >
              {t("common.action-reset", "Reset")}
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
            <strong>{t("sales.loading-sales-orders", "Loading sales orders")}</strong>
            {t("sales.reading-the-open-worklist", "Reading the open worklist.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {" "}
              {apiErrorMessage(
                query.error,
                t("sales.the-sales-order-list-could-not-be", "The sales order list could not be loaded."),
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
              "sales.sales-orders-with-customer-warehouse-order-date",
              "Sales orders with customer, warehouse, order date, required date, status and total.",
            )}
            emptyTitle={filterActive ? t("sales.no-matching-sales-orders", "No matching sales orders") : t("sales.no-sales-orders", "No sales orders")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("sales.no-sales-orders-have-been-raised-yet", "No sales orders have been raised yet.")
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
              unit={t("sales.sales-orders-2", "sales orders")}
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <EntityPicker
        open={customerPickerOpen}
        title={t("common.select-customer", "Select customer")}
        searchLabel={t("common.search-customers", "Search customers")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "sales.active-customers-that-sales-orders-can-be",
          "Active customers that sales orders can be raised against.",
        )}
        records={customers}
        getKey={(row) => row.id}
        getSearchText={(row) =>
          `${row.code} ${row.name} ${row.city ?? ""} ${row.postcode ?? ""}`
        }
        columns={salesCustomerPickerColumns(termLabel)}
        loading={customersQuery.isPending}
        error={
          customersQuery.isError
            ? t("common.the-customer-list-could-not-be-loaded", "The customer list could not be loaded.")
            : undefined
        }
        addedKeys={customerInput ? [customerInput] : []}
        emptyMessage={t("sales.no-active-customers", "No active customers")}
        onSelect={(row) => setCustomerInput(row.id)}
        onClose={() => setCustomerPickerOpen(false)}
      />
    </>
  );
}
