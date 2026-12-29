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
import { t } from "@/lib/labels";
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
      header: t("planning.planned-po", "Planned PO #"),
      render: (row) => (
        <Link
          className="sku"
          to="/planning/planned-pos/$plannedPoId"
          params={{ plannedPoId: row.id }}
          aria-label={t(
            "common.open-document-number",
            "Open {documentNumber}",
            { documentNumber: row.document_number },
          )}
          data-testid={`planned-po-link-${row.id}`}
        >
          {row.document_number}
        </Link>
      ),
    },
    {
      key: "supplier",
      header: t("common.supplier", "Supplier"),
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
      header: t("common.warehouse", "Warehouse"),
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
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={plannedPoStatusTone(row.status)}>
          <span data-testid={`planned-po-status-${row.id}`}>{sentenceCase(row.status)}</span>
        </StatusPill>
      ),
    },
    {
      key: "lines",
      header: t("common.lines", "Lines"),
      numeric: true,
      render: (row) => formatQuantity(`${row.lines.length}`),
    },
    {
      key: "estimate",
      header: t("planning.estimate", "Estimate"),
      numeric: true,
      render: (row) => {
        const total = plannedPoEstimatedTotal(row.lines);
        return total === null ? "—" : formatMoneyGBP(total);
      },
    },
    {
      key: "requestedDate",
      header: t("planning.requested", "Requested"),
      render: (row) => row.requested_date ?? "—",
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title={t("planning.planned-purchase-orders", "Planned purchase orders")}
        subtitle={t(
          "planning.draft-proposals-awaiting-approval-and-release",
          "Draft proposals awaiting approval and release",
        )}
        breadcrumbs={[{ label: t("planning.planning", "Planning") }, { label: t("planning.planned-pos", "Planned POs") }]}
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/planning/planned-pos/new">
              {t("planning.new-planned-po", "New planned PO")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="planned-po-list-read-only">
              {t(
                "planning.read-only-permission-required-to-create",
                "Read only · {permission} required to create",
                { permission: PLANNED_PO_CREATE_PERMISSION },
              )}
            </span>
          )
        }
      />
      <HorizonBanner />
      <KpiStrip
        label={t("planning.planned-purchase-order-counts", "Planned purchase order counts")}
        items={[
          {
            index: "01",
            label: t("planning.draft", "Draft"),
            value: draftCountQuery.data
              ? `${draftCountQuery.data.pagination.total}`
              : "—",
            meta: t("planning.editable-proposals", "Editable proposals"),
            tone: "primary",
          },
          {
            index: "02",
            label: t("common.approved", "Approved"),
            value: approvedCountQuery.data
              ? `${approvedCountQuery.data.pagination.total}`
              : "—",
            meta: t("planning.ready-to-release", "Ready to release"),
            tone: "success",
          },
          {
            index: "03",
            label: t("common.ordered", "Ordered"),
            value: orderedCountQuery.data
              ? `${orderedCountQuery.data.pagination.total}`
              : "—",
            meta: t("planning.released-onto-a-po", "Released onto a PO"),
            tone: "info",
          },
        ]}
      />
      <Panel aria-labelledby="planned-pos-title">
        <PanelHead
          title={t("planning.planned-po-worklist", "Planned PO worklist")}
          id="planned-pos-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("planning.planned-purchase-order-filters", "Planned purchase order filters")}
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
            label={t("common.supplier", "Supplier")}
            value={selectedSupplier ? supplierLabel(selectedSupplier) : ""}
            placeholder={t("common.all-suppliers", "All suppliers")}
            onBrowse={() => setSupplierPickerOpen(true)}
            onClear={supplierInput ? () => setSupplierInput("") : undefined}
            browseLabel={t("planning.browse-planned-po-filter-suppliers", "Browse planned PO filter suppliers")}
            testId="planned-po-filter-supplier-display"
          />
          <LookupField
            id="planned-po-filter-warehouse"
            label={t("common.warehouse", "Warehouse")}
            value={selectedWarehouse ? warehouseLabel(selectedWarehouse) : ""}
            placeholder={t("planning.all-warehouses", "All warehouses")}
            onBrowse={() => setWarehousePickerOpen(true)}
            onClear={warehouseInput ? () => setWarehouseInput("") : undefined}
            browseLabel={t("planning.browse-planned-po-filter-warehouses", "Browse planned PO filter warehouses")}
            testId="planned-po-filter-warehouse-display"
          />
          <div className="filter-field">
            <label htmlFor="planned-po-filter-status">{t("common.status", "Status")}</label>
            <Select
              id="planned-po-filter-status"
              aria-label={t("planning.planned-po-status-filter", "Planned PO status filter")}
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
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setStatusInput("");
                setWarehouseInput("");
                setSupplierInput("");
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
            <strong>{t("planning.loading-planned-pos", "Loading planned POs")}</strong>
            {t("planning.reading-the-planned-po-worklist", "Reading the planned PO worklist.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("planning.the-planned-po-list-could-not-be", "The planned PO list could not be loaded."),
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
              "planning.planned-purchase-orders-with-number-supplier-warehouse",
              "Planned purchase orders with number, supplier, warehouse, status, line count, estimated value and requested date.",
            )}
            emptyTitle={filterActive ? t("planning.no-matching-planned-pos", "No matching planned POs") : t("planning.no-planned-pos", "No planned POs")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "planning.create-a-planned-po-or-convert-suggestions",
                  "Create a planned PO or convert suggestions to fill this worklist.",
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
              unit={t("planning.planned-pos-2", "planned POs")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <EntityPicker
        open={warehousePickerOpen}
        title={t("common.select-warehouse", "Select warehouse")}
        searchLabel={t("planning.search-warehouses", "Search warehouses")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("planning.warehouses-for-the-planned-po-filter", "Warehouses for the planned PO filter.")}
        records={warehousesQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? apiErrorMessage(warehousesQuery.error, t("planning.the-warehouse-list-could-not-be-loaded", "The warehouse list could not be loaded."))
            : undefined
        }
        onSelect={(row) => setWarehouseInput(row.id)}
        onClose={() => setWarehousePickerOpen(false)}
      />
      <EntityPicker
        open={supplierPickerOpen}
        title={t("common.select-supplier", "Select supplier")}
        searchLabel={t("common.search-suppliers", "Search suppliers")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("planning.suppliers-for-the-planned-po-filter", "Suppliers for the planned PO filter.")}
        records={suppliersQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={supplierPickerColumns}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError
            ? apiErrorMessage(suppliersQuery.error, t("common.the-supplier-list-could-not-be-loaded", "The supplier list could not be loaded."))
            : undefined
        }
        onSelect={(row) => setSupplierInput(row.id)}
        onClose={() => setSupplierPickerOpen(false)}
      />
    </>
  );
}
