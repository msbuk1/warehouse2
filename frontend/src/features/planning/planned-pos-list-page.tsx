import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EntityPicker } from "@/components/ui/entity-picker";
import { KpiStrip } from "@/components/ui/kpi";
import { LookupField } from "@/components/ui/lookup-field";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { formatQuantity } from "@/features/inventory/format";
import { formatMoneyGBP } from "@/features/ledger/format";
import {
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import { suppliersQueryOptions } from "@/features/partners/queries";
import type { PlannedPoOut, PlannedPoStatus } from "./api";
import {
  PLANNED_PO_CREATE_PERMISSION,
  PLANNED_PO_PAGE_SIZE,
  PLANNED_PO_STATUS_FILTER_OPTIONS,
  plannedPoEstimatedTotal,
  plannedPoStatusTone,
} from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { HorizonBanner } from "./horizon-banner";
import {
  supplierLabel,
  supplierPickerColumns,
  warehouseLabel,
  warehousePickerColumns,
} from "./pickers";
import { plannedPosQueryOptions } from "./queries";
import { sentenceCase } from "@/lib/wording";

export interface PlannedPosListPageProps {
  canCreate: boolean;
}

interface AppliedFilters {
  status: PlannedPoStatus | "";
  warehouseId: string;
  supplierId: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  status: "",
  warehouseId: "",
  supplierId: "",
};

/**
 * Planned purchase order worklist (feature 19): DRAFT proposals awaiting
 * approval or release, with supplier/warehouse/status filters. The detail
 * payload carries no names or totals, so labels come from master-data
 * lookups and the estimate column is computed from the line estimates.
 */
export function PlannedPosListPage({ canCreate }: PlannedPosListPageProps) {
  const [statusInput, setStatusInput] = useState<PlannedPoStatus | "">("");
  const [warehouseInput, setWarehouseInput] = useState("");
  const [supplierInput, setSupplierInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [warehousePickerOpen, setWarehousePickerOpen] = useState(false);
  const [supplierPickerOpen, setSupplierPickerOpen] = useState(false);

  const query = useQuery(
    plannedPosQueryOptions({
      page,
      pageSize: PLANNED_PO_PAGE_SIZE,
      status: applied.status || undefined,
      warehouseId: applied.warehouseId || undefined,
      supplierId: applied.supplierId || undefined,
    }),
  );
  const draftCountQuery = useQuery(
    plannedPosQueryOptions({ page: 1, pageSize: 1, status: "DRAFT" }),
  );
  const approvedCountQuery = useQuery(
    plannedPosQueryOptions({ page: 1, pageSize: 1, status: "APPROVED" }),
  );
  const orderedCountQuery = useQuery(
    plannedPosQueryOptions({ page: 1, pageSize: 1, status: "ORDERED" }),
  );
  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));

  const warehouseById = useMemo(
    () =>
      new Map((warehousesQuery.data?.data ?? []).map((row) => [row.id, row])),
    [warehousesQuery.data?.data],
  );
  const supplierById = useMemo(
    () => new Map((suppliersQuery.data?.data ?? []).map((row) => [row.id, row])),
    [suppliersQuery.data?.data],
  );
  const selectedWarehouse = warehouseById.get(warehouseInput);
  const selectedSupplier = supplierById.get(supplierInput);

  const columns: DataTableColumn<PlannedPoOut>[] = [
    {
      key: "documentNumber",
      header: "Planned PO #",
      render: (row) => (
        <Link
          className="sku"
          to="/planning/planned-pos/$plannedPoId"
          params={{ plannedPoId: row.id }}
          aria-label={`Open ${row.document_number}`}
          data-testid={`planned-po-link-${row.id}`}
        >
          {row.document_number}
        </Link>
      ),
    },
    {
      key: "supplier",
      header: "Supplier",
      render: (row) => {
        const supplier = supplierById.get(row.supplier_id);
        return supplier ? (
          <span>
            <span className="sku">{supplier.code}</span> · {supplier.name}
          </span>
        ) : (
          "—"
        );
      },
    },
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) => {
        const warehouse = warehouseById.get(row.warehouse_id);
        return warehouse ? (
          <span>
            <span className="sku">{warehouse.code}</span> · {warehouse.name}
          </span>
        ) : (
          "—"
        );
      },
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={plannedPoStatusTone(row.status)}>
          <span data-testid={`planned-po-status-${row.id}`}>{sentenceCase(row.status)}</span>
        </StatusPill>
      ),
    },
    {
      key: "lines",
      header: "Lines",
      numeric: true,
      render: (row) => formatQuantity(`${row.lines.length}`),
    },
    {
      key: "estimate",
      header: "Estimate",
      numeric: true,
      render: (row) => {
        const total = plannedPoEstimatedTotal(row.lines);
        return total === null ? "—" : formatMoneyGBP(total);
      },
    },
    {
      key: "requestedDate",
      header: "Requested",
      render: (row) => row.requested_date ?? "—",
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title="Planned purchase orders"
        subtitle="Draft proposals awaiting approval and release"
        breadcrumbs={[{ label: "Planning" }, { label: "Planned POs" }]}
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/planning/planned-pos/new">
              New planned PO
            </Link>
          ) : (
            <span className="cell-sub" data-testid="planned-po-list-read-only">
              Read only · {PLANNED_PO_CREATE_PERMISSION} required to create
            </span>
          )
        }
      />
      <HorizonBanner />
      <KpiStrip
        label="Planned purchase order counts"
        items={[
          {
            index: "01",
            label: "Draft",
            value: draftCountQuery.data
              ? `${draftCountQuery.data.pagination.total}`
              : "—",
            meta: "Editable proposals",
            tone: "primary",
          },
          {
            index: "02",
            label: "Approved",
            value: approvedCountQuery.data
              ? `${approvedCountQuery.data.pagination.total}`
              : "—",
            meta: "Ready to release",
            tone: "success",
          },
          {
            index: "03",
            label: "Ordered",
            value: orderedCountQuery.data
              ? `${orderedCountQuery.data.pagination.total}`
              : "—",
            meta: "Released onto a PO",
            tone: "info",
          },
        ]}
      />
      <Panel aria-labelledby="planned-pos-title">
        <PanelHead
          title="Planned PO worklist"
          id="planned-pos-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Planned purchase order filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              status: statusInput,
              warehouseId: warehouseInput,
              supplierId: supplierInput,
            });
          }}
        >
          <LookupField
            id="planned-po-filter-supplier"
            label="Supplier"
            value={selectedSupplier ? supplierLabel(selectedSupplier) : ""}
            placeholder="All suppliers"
            onBrowse={() => setSupplierPickerOpen(true)}
            onClear={supplierInput ? () => setSupplierInput("") : undefined}
            browseLabel="Browse planned PO filter suppliers"
            testId="planned-po-filter-supplier-display"
          />
          <LookupField
            id="planned-po-filter-warehouse"
            label="Warehouse"
            value={selectedWarehouse ? warehouseLabel(selectedWarehouse) : ""}
            placeholder="All warehouses"
            onBrowse={() => setWarehousePickerOpen(true)}
            onClear={warehouseInput ? () => setWarehouseInput("") : undefined}
            browseLabel="Browse planned PO filter warehouses"
            testId="planned-po-filter-warehouse-display"
          />
          <div className="filter-field">
            <label htmlFor="planned-po-filter-status">Status</label>
            <Select
              id="planned-po-filter-status"
              aria-label="Planned PO status filter"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as PlannedPoStatus | "")
              }
            >
              {PLANNED_PO_STATUS_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setStatusInput("");
                setWarehouseInput("");
                setSupplierInput("");
                setApplied(EMPTY_FILTERS);
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading planned POs</strong>
            Reading the planned PO worklist.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The planned PO list could not be loaded.",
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
            caption="Planned purchase orders with number, supplier, warehouse, status, line count, estimated value and requested date."
            emptyTitle={filterActive ? "No matching planned POs" : "No planned POs"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "Create a planned PO or convert suggestions to fill this worklist."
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
              unit="planned POs"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <EntityPicker
        open={warehousePickerOpen}
        title="Select warehouse"
        searchLabel="Search warehouses"
        searchPlaceholder="Search code or name"
        caption="Warehouses for the planned PO filter."
        records={warehousesQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? apiErrorMessage(warehousesQuery.error, "The warehouse list could not be loaded.")
            : undefined
        }
        onSelect={(row) => setWarehouseInput(row.id)}
        onClose={() => setWarehousePickerOpen(false)}
      />
      <EntityPicker
        open={supplierPickerOpen}
        title="Select supplier"
        searchLabel="Search suppliers"
        searchPlaceholder="Search code or name"
        caption="Suppliers for the planned PO filter."
        records={suppliersQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={supplierPickerColumns}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError
            ? apiErrorMessage(suppliersQuery.error, "The supplier list could not be loaded.")
            : undefined
        }
        onSelect={(row) => setSupplierInput(row.id)}
        onClose={() => setSupplierPickerOpen(false)}
      />
    </>
  );
}
