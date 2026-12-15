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
      header: "PLANNED PO #",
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
      header: "SUPPLIER",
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
      header: "WAREHOUSE",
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
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={plannedPoStatusTone(row.status)}>
          <span data-testid={`planned-po-status-${row.id}`}>{row.status}</span>
        </StatusPill>
      ),
    },
    {
      key: "lines",
      header: "LINES",
      numeric: true,
      render: (row) => formatQuantity(`${row.lines.length}`),
    },
    {
      key: "estimate",
      header: "ESTIMATE",
      numeric: true,
      render: (row) => {
        const total = plannedPoEstimatedTotal(row.lines);
        return total === null ? "—" : formatMoneyGBP(total);
      },
    },
    {
      key: "requestedDate",
      header: "REQUESTED",
      render: (row) => row.requested_date ?? "—",
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title="PLANNED PURCHASE ORDERS"
        subtitle="DRAFT PROPOSALS AWAITING APPROVAL AND RELEASE"
        breadcrumbs={[{ label: "PLANNING" }, { label: "PLANNED POS" }]}
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/planning/planned-pos/new">
              [ NEW PLANNED PO ]
            </Link>
          ) : (
            <span className="cell-sub" data-testid="planned-po-list-read-only">
              READ ONLY · {PLANNED_PO_CREATE_PERMISSION} REQUIRED TO CREATE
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
            label: "DRAFT",
            value: draftCountQuery.data
              ? `${draftCountQuery.data.pagination.total}`
              : "—",
            meta: "EDITABLE PROPOSALS",
            tone: "primary",
          },
          {
            index: "02",
            label: "APPROVED",
            value: approvedCountQuery.data
              ? `${approvedCountQuery.data.pagination.total}`
              : "—",
            meta: "READY TO RELEASE",
            tone: "success",
          },
          {
            index: "03",
            label: "ORDERED",
            value: orderedCountQuery.data
              ? `${orderedCountQuery.data.pagination.total}`
              : "—",
            meta: "RELEASED ONTO A PO",
            tone: "info",
          },
        ]}
      />
      <Panel aria-labelledby="planned-pos-title">
        <PanelHead
          title="PLANNED PO WORKLIST"
          id="planned-pos-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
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
            label="SUPPLIER"
            value={selectedSupplier ? supplierLabel(selectedSupplier) : ""}
            placeholder="ALL SUPPLIERS"
            onBrowse={() => setSupplierPickerOpen(true)}
            onClear={supplierInput ? () => setSupplierInput("") : undefined}
            browseLabel="Browse planned PO filter suppliers"
            testId="planned-po-filter-supplier-display"
          />
          <LookupField
            id="planned-po-filter-warehouse"
            label="WAREHOUSE"
            value={selectedWarehouse ? warehouseLabel(selectedWarehouse) : ""}
            placeholder="ALL WAREHOUSES"
            onBrowse={() => setWarehousePickerOpen(true)}
            onClear={warehouseInput ? () => setWarehouseInput("") : undefined}
            browseLabel="Browse planned PO filter warehouses"
            testId="planned-po-filter-warehouse-display"
          />
          <div className="filter-field">
            <label htmlFor="planned-po-filter-status">STATUS</label>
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
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setStatusInput("");
                setWarehouseInput("");
                setSupplierInput("");
                setApplied(EMPTY_FILTERS);
                setPage(1);
              }}
            >
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING PLANNED POS</strong>
            READING THE PLANNED PO WORKLIST.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE PLANNED PO LIST COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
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
            emptyTitle={filterActive ? "NO MATCHING PLANNED POS" : "NO PLANNED POS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "CREATE A PLANNED PO OR CONVERT SUGGESTIONS TO FILL THIS WORKLIST."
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
              unit="PLANNED POS"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <EntityPicker
        open={warehousePickerOpen}
        title="SELECT WAREHOUSE"
        searchLabel="Search warehouses"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Warehouses for the planned PO filter."
        records={warehousesQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? apiErrorMessage(warehousesQuery.error, "THE WAREHOUSE LIST COULD NOT BE LOADED.")
            : undefined
        }
        onSelect={(row) => setWarehouseInput(row.id)}
        onClose={() => setWarehousePickerOpen(false)}
      />
      <EntityPicker
        open={supplierPickerOpen}
        title="SELECT SUPPLIER"
        searchLabel="Search suppliers"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Suppliers for the planned PO filter."
        records={suppliersQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={supplierPickerColumns}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError
            ? apiErrorMessage(suppliersQuery.error, "THE SUPPLIER LIST COULD NOT BE LOADED.")
            : undefined
        }
        onSelect={(row) => setSupplierInput(row.id)}
        onClose={() => setSupplierPickerOpen(false)}
      />
    </>
  );
}
