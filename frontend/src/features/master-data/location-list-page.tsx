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
import { t } from "@/lib/labels";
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
      showToast(t(
        "master-data.location-deactivated-stock-and-history-remain",
        "Location deactivated. Stock and history remain.",
      ));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t("master-data.the-location-could-not-be-deactivated", "The location could not be deactivated.")),
      );
    },
  });

  const columns: DataTableColumn<LocationRecord>[] = [
    {
      key: "warehouse",
      header: t("common.warehouse", "Warehouse"),
      render: (row) => warehouseNames.get(row.warehouse_id) ?? "—",
    },
    {
      key: "code",
      header: t("common.code", "Code"),
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: t("common.name", "Name"),
      render: (row) => row.name ?? "—",
    },
    {
      key: "zone",
      header: t("master-data.zone", "Zone"),
      render: (row) => row.zone ?? "—",
    },
    {
      key: "rack",
      header: t("master-data.rack", "Rack"),
      render: (row) => row.rack ?? "—",
    },
    {
      key: "shelf",
      header: t("master-data.shelf", "Shelf"),
      render: (row) => row.shelf ?? "—",
    },
    {
      key: "capacity",
      header: t("master-data.capacity", "Capacity"),
      render: (row) => capacityLabel(row),
    },
    {
      key: "type",
      header: t("common.type", "Type"),
      render: (row) => {
        const virtual = row.location_type
          ? isVirtualLocationType(row.location_type)
          : row.is_virtual;
        const label = row.location_type
          ? sentenceCase(row.location_type)
          : row.is_virtual
            ? t("master-data.virtual", "Virtual")
            : t("master-data.sellable", "Sellable");
        return (
          <StatusPill tone={virtual ? "warning" : "default"}>{label}</StatusPill>
        );
      },
    },
    {
      key: "active",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/master-data/locations/$locationId"
            params={{ locationId: row.id }}
          >
            {canEdit ? t("common.edit", "Edit") : t("common.view", "View")}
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
              {t("common.action-deactivate", "Deactivate")}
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
        title={t("master-data.locations", "Locations")}
        subtitle={t(
          "master-data.warehouse-zone-rack-shelf-virtual-and-sellable",
          "Warehouse · Zone / rack / shelf · Virtual and sellable",
        )}
        breadcrumbs={[{ label: t("common.master-data-2", "Master data") }, { label: t("master-data.locations", "Locations") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/master-data/locations/new">
              {t("master-data.new-location", "New location")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="location-list-read-only">
              {t(
                "master-data.read-only-warehouse-location-edit-required",
                "Read only · warehouse:location:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="locations-title">
        <PanelHead
          title={t("master-data.location-master", "Location master")}
          id="locations-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("master-data.location-filters", "Location filters")}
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
            <label htmlFor="location-search">{t("common.search", "Search")}</label>
            <Input
              id="location-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t("common.search-code-or-name", "Search code or name")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="location-warehouse">{t("common.warehouse", "Warehouse")}</label>
            <Select
              id="location-warehouse"
              value={warehouseInput}
              onChange={(event) => setWarehouseInput(event.target.value)}
            >
              <option value="">{t("common.all", "All")}</option>
              {(warehousesQuery.data?.data ?? []).map((warehouse) => (
                <option key={warehouse.id} value={warehouse.id}>
                  {warehouse.code} · {warehouse.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="location-type">{t("common.type", "Type")}</label>
            <Select
              id="location-type"
              value={typeInput}
              onChange={(event) =>
                setTypeInput(event.target.value as TypeFilter)
              }
            >
              <option value="all">{t("common.all", "All")}</option>
              <option value="sellable">{t("master-data.sellable-only", "Sellable only")}</option>
              <option value="virtual">{t("master-data.virtual-only", "Virtual only")}</option>
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="location-status">{t("common.status", "Status")}</label>
            <Select
              id="location-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(
                  event.target.value as "all" | "active" | "inactive",
                )
              }
            >
              <option value="all">{t("common.all", "All")}</option>
              <option value="active">{t("common.active", "Active")}</option>
              <option value="inactive">{t("common.inactive", "Inactive")}</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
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
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("master-data.loading-locations", "Loading locations")}</strong>
            {t("master-data.reading-the-location-master", "Reading the location master.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("master-data.the-location-list-could-not-be-loaded", "The location list could not be loaded."),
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
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption={t(
              "master-data.locations-with-warehouse-code-name-zone-rack",
              "Locations with warehouse, code, name, zone, rack, shelf, capacity, virtual flag and active status. Virtual locations are excluded from sellable picking.",
            )}
            emptyTitle={filterActive ? t("master-data.no-matching-locations", "No matching locations") : t("master-data.no-locations", "No locations")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t("master-data.no-locations-have-been-created-yet", "No locations have been created yet.")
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
              unit={t("master-data.locations-2", "locations")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("master-data.deactivate-location", "Deactivate location")}
        description={
          pendingDeactivate
            ? t("master-data.confirm-deactivate-location-in-list", "{code}. Stock and history remain; picking excludes inactive locations.", { code: pendingDeactivate.code })
            : undefined
        }
        confirmLabel={t("common.action-deactivate", "Deactivate")}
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
