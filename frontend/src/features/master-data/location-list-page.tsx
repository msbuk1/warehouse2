import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import type { LocationRecord } from "@/lib/api/warehouse";
import {
  deactivateLocation,
  isVirtualLocationType,
} from "@/lib/api/warehouse";
import {
  apiErrorMessage,
  isUnauthenticated,
} from "@/features/master-data/errors";
import {
  locationsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import { sentenceCase } from "@/lib/wording";

export interface LocationListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

type TypeFilter = "all" | "sellable" | "virtual";

function capacityLabel(location: LocationRecord): string {
  const parts: string[] = [];
  if (location.capacity_weight_kg !== null) {
    parts.push(`${location.capacity_weight_kg} kg`);
  }
  if (location.capacity_volume_m3 !== null) {
    parts.push(`${location.capacity_volume_m3} M³`);
  }
  return parts.length > 0 ? parts.join(" · ") : "—";
}

export function LocationListPage({ canEdit }: LocationListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [searchInput, setSearchInput] = useState("");
  const [warehouseInput, setWarehouseInput] = useState("");
  const [statusInput, setStatusInput] = useState<"all" | "active" | "inactive">(
    "all",
  );
  const [typeInput, setTypeInput] = useState<TypeFilter>("all");
  const [applied, setApplied] = useState<{
    search: string;
    warehouseId: string;
    isActive: boolean | undefined;
    sellableOnly: boolean;
    virtualOnly: boolean;
  }>({
    search: "",
    warehouseId: "",
    isActive: undefined,
    sellableOnly: false,
    virtualOnly: false,
  });
  const [page, setPage] = useState(1);
  const [pendingDeactivate, setPendingDeactivate] =
    useState<LocationRecord | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    locationsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      warehouseId: applied.warehouseId || undefined,
      isActive: applied.isActive,
      sellableOnly: applied.sellableOnly || undefined,
      virtualOnly: applied.virtualOnly || undefined,
    }),
  );

  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));

  const warehouseNames = new Map(
    (warehousesQuery.data?.data ?? []).map((warehouse) => [
      warehouse.id,
      `${warehouse.code} · ${warehouse.name}`,
    ]),
  );

  const deactivate = useMutation({
    mutationFn: (location: LocationRecord) => deactivateLocation(location.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "locations"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "location"],
      });
      showToast("Location deactivated. Stock and history remain.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The location could not be deactivated."),
      );
    },
  });

  const columns: DataTableColumn<LocationRecord>[] = [
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) => warehouseNames.get(row.warehouse_id) ?? "—",
    },
    {
      key: "code",
      header: "Code",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "Name",
      render: (row) => row.name ?? "—",
    },
    {
      key: "zone",
      header: "Zone",
      render: (row) => row.zone ?? "—",
    },
    {
      key: "rack",
      header: "Rack",
      render: (row) => row.rack ?? "—",
    },
    {
      key: "shelf",
      header: "Shelf",
      render: (row) => row.shelf ?? "—",
    },
    {
      key: "capacity",
      header: "Capacity",
      render: (row) => capacityLabel(row),
    },
    {
      key: "type",
      header: "Type",
      render: (row) => {
        const virtual = row.location_type
          ? isVirtualLocationType(row.location_type)
          : row.is_virtual;
        const label = row.location_type
          ? sentenceCase(row.location_type)
          : row.is_virtual
            ? "Virtual"
            : "Sellable";
        return (
          <StatusPill tone={virtual ? "warning" : "default"}>{label}</StatusPill>
        );
      },
    },
    {
      key: "active",
      header: "Status",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "Active" : "Inactive"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "Action",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/master-data/locations/$locationId"
            params={{ locationId: row.id }}
          >
            {canEdit ? "Edit" : "View"}
          </Link>
          {canEdit && row.is_active ? (
            <button
              type="button"
              className="row-action"
              onClick={() => {
                setDeactivateError(null);
                setPendingDeactivate(row);
              }}
            >
              Deactivate
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  const filterActive =
    applied.search !== "" ||
    applied.warehouseId !== "" ||
    applied.isActive !== undefined ||
    applied.sellableOnly ||
    applied.virtualOnly;

  return (
    <>
      <PageHeader
        title="Locations"
        subtitle="Warehouse · Zone / rack / shelf · Virtual and sellable"
        breadcrumbs={[{ label: "Master data" }, { label: "Locations" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/locations/new">
              New location
            </Link>
          ) : (
            <span className="cell-sub" data-testid="location-list-read-only">
              Read only · warehouse:location:edit required
            </span>
          )
        }
      />
      <Panel aria-labelledby="locations-title">
        <PanelHead
          title="Location master"
          id="locations-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Location filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              warehouseId: warehouseInput,
              isActive:
                statusInput === "active"
                  ? true
                  : statusInput === "inactive"
                    ? false
                    : undefined,
              sellableOnly: typeInput === "sellable",
              virtualOnly: typeInput === "virtual",
            });
          }}
        >
          <div className="filter-field filter-search">
            <label htmlFor="location-search">Search</label>
            <Input
              id="location-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search code or name"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="location-warehouse">Warehouse</label>
            <Select
              id="location-warehouse"
              value={warehouseInput}
              onChange={(event) => setWarehouseInput(event.target.value)}
            >
              <option value="">All</option>
              {(warehousesQuery.data?.data ?? []).map((warehouse) => (
                <option key={warehouse.id} value={warehouse.id}>
                  {warehouse.code} · {warehouse.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="location-type">Type</label>
            <Select
              id="location-type"
              value={typeInput}
              onChange={(event) =>
                setTypeInput(event.target.value as TypeFilter)
              }
            >
              <option value="all">All</option>
              <option value="sellable">Sellable only</option>
              <option value="virtual">Virtual only</option>
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="location-status">Status</label>
            <Select
              id="location-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(
                  event.target.value as "all" | "active" | "inactive",
                )
              }
            >
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setWarehouseInput("");
                setStatusInput("all");
                setTypeInput("all");
                setApplied({
                  search: "",
                  warehouseId: "",
                  isActive: undefined,
                  sellableOnly: false,
                  virtualOnly: false,
                });
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading locations</strong>
            Reading the location master.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The location list could not be loaded.",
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
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Locations with warehouse, code, name, zone, rack, shelf, capacity, virtual flag and active status. Virtual locations are excluded from sellable picking."
            emptyTitle={filterActive ? "No matching locations" : "No locations"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No locations have been created yet."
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
              unit="locations"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="Deactivate location"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.code}. Stock and history remain; picking excludes inactive locations.`
            : undefined
        }
        confirmLabel="Deactivate"
        busy={deactivate.isPending}
        error={deactivateError}
        onConfirm={() => {
          if (pendingDeactivate) {
            deactivate.mutate(pendingDeactivate);
          }
        }}
        onClose={() => {
          if (!deactivate.isPending) {
            setPendingDeactivate(null);
            setDeactivateError(null);
          }
        }}
      />
    </>
  );
}
