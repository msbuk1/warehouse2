import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatApiErrorMessage } from "@/lib/api/client";
import {
  deactivateFulfilmentMethod,
  setCompanyDefaultFulfilmentMethod,
  type FulfilmentMethodOut,
} from "./api";
import { fulfilmentMethodSummary } from "./labels";
import {
  companyDefaultFulfilmentMethodQueryOptions,
  fulfilmentMethodsQueryOptions,
} from "./queries";

export interface FulfilmentMethodListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

export function FulfilmentMethodListPage({
  canEdit,
}: FulfilmentMethodListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [searchInput, setSearchInput] = useState("");
  const [statusInput, setStatusInput] = useState<"all" | "active" | "inactive">(
    "all",
  );
  const [applied, setApplied] = useState<{
    search: string;
    isActive: boolean | undefined;
  }>({ search: "", isActive: undefined });
  const [page, setPage] = useState(1);
  const [pendingDeactivate, setPendingDeactivate] =
    useState<FulfilmentMethodOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const [defaultPickerOpen, setDefaultPickerOpen] = useState(false);

  const query = useQuery(
    fulfilmentMethodsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      isActive: applied.isActive,
    }),
  );
  const activeQuery = useQuery(
    fulfilmentMethodsQueryOptions({ pageSize: 100, isActive: true }),
  );
  const activeMethods = useMemo(
    () => activeQuery.data?.data ?? [],
    [activeQuery.data?.data],
  );
  const defaultQuery = useQuery(companyDefaultFulfilmentMethodQueryOptions());
  const defaultMethod = defaultQuery.data;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["sales", "fulfilment-method"] });
    void queryClient.invalidateQueries({ queryKey: ["sales", "fulfilment-methods"] });
  };

  const deactivate = useMutation({
    mutationFn: (method: FulfilmentMethodOut) =>
      deactivateFulfilmentMethod(method.id),
    onSuccess: () => {
      invalidate();
      showToast("Fulfilment method deactivated. Existing orders keep their route.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        formatApiErrorMessage(error, "The fulfilment method could not be deactivated."),
      );
    },
  });

  const setDefault = useMutation({
    mutationFn: (methodId: string) => setCompanyDefaultFulfilmentMethod(methodId),
    onSuccess: () => {
      invalidate();
      showToast("Company default fulfilment method saved.");
    },
    onError: (error) => {
      showToast(
        formatApiErrorMessage(
          error,
          "The company default fulfilment method could not be saved.",
        ),
      );
    },
  });

  const columns: DataTableColumn<FulfilmentMethodOut>[] = [
    {
      key: "code",
      header: "Code",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "Name",
      render: (row) => (
        <Link
          className="row-link"
          to="/master-data/fulfilment-methods/$fulfilmentMethodId"
          params={{ fulfilmentMethodId: row.id }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "summary",
      header: "Settings",
      render: (row) => fulfilmentMethodSummary(row),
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
            to="/master-data/fulfilment-methods/$fulfilmentMethodId"
            params={{ fulfilmentMethodId: row.id }}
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

  const filterActive = applied.search !== "" || applied.isActive !== undefined;

  return (
    <>
      <PageHeader
        title="Fulfilment methods"
        subtitle="Named sales order routing settings · Inherited by customers and orders"
        breadcrumbs={[
          { label: "Master data" },
          { label: "Fulfilment methods" },
        ]}
        actions={
          canEdit ? (
            <Link
              className="btn btn-primary"
              to="/master-data/fulfilment-methods/new"
            >
              New fulfilment method
            </Link>
          ) : (
            <span className="cell-sub" data-testid="fulfilment-method-list-read-only">
              Read only · sales:fulfilment-method:edit required
            </span>
          )
        }
      />

      <Panel aria-labelledby="company-default-title">
        <PanelHead
          title="Company default"
          id="company-default-title"
          meta={defaultMethod ? defaultMethod.code : "Loading"}
        />
        <div className="panel-body">
          <div className="form-grid">
            <LookupField
              id="company-default-fulfilment-method"
              label="Default fulfilment method"
              value={
                defaultMethod
                  ? defaultMethod.name
                  : defaultQuery.isPending
                    ? "Loading…"
                    : ""
              }
              placeholder="Choose a default method"
              disabled={!canEdit || !defaultMethod}
              hint="New sales orders for customers with no method assigned start on this one."
              onBrowse={() => setDefaultPickerOpen(true)}
              browseLabel="Browse default fulfilment method"
              testId="company-default-fulfilment-method"
            />
            {defaultMethod ? (
              <p className="field-hint" data-testid="company-default-summary">
                {fulfilmentMethodSummary(defaultMethod)}
              </p>
            ) : null}
          </div>
        </div>
      </Panel>

      <Panel aria-labelledby="fulfilment-methods-title">
        <PanelHead
          title="Fulfilment methods"
          id="fulfilment-methods-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Fulfilment method filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              isActive:
                statusInput === "active"
                  ? true
                  : statusInput === "inactive"
                    ? false
                    : undefined,
            });
          }}
        >
          <div className="filter-field filter-search">
            <label htmlFor="fulfilment-method-search">Search</label>
            <Input
              id="fulfilment-method-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search code or name"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="fulfilment-method-status">Status</label>
            <Select
              id="fulfilment-method-status"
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
              type="button"
              onClick={() => {
                setSearchInput("");
                setStatusInput("all");
                setApplied({ search: "", isActive: undefined });
                setPage(1);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading fulfilment methods</strong>
            Reading the fulfilment method settings.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {formatApiErrorMessage(
                query.error,
                "The fulfilment methods could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Fulfilment methods with code, name, settings and active status."
            emptyTitle={filterActive ? "No matching methods" : "No fulfilment methods"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No fulfilment methods have been created yet."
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
              unit="methods"
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <EntityPicker
        open={defaultPickerOpen}
        title="Select company default fulfilment method"
        searchLabel="Search fulfilment methods"
        searchPlaceholder="Search code or name"
        caption="Active fulfilment methods. New orders for customers with no method start on this one."
        records={activeMethods}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={[
          {
            key: "code",
            header: "Code",
            render: (row) => <span className="sku">{row.code}</span>,
          },
          {
            key: "name",
            header: "Name",
            render: (row) => row.name,
          },
          {
            key: "summary",
            header: "Settings",
            render: (row) => fulfilmentMethodSummary(row),
          },
        ]}
        loading={activeQuery.isPending}
        error={
          activeQuery.isError
            ? "The fulfilment methods could not be loaded."
            : undefined
        }
        addedKeys={defaultMethod ? [defaultMethod.id] : []}
        emptyMessage="No active fulfilment methods"
        onSelect={(row) => {
          setDefaultPickerOpen(false);
          setDefault.mutate(row.id);
        }}
        onClose={() => setDefaultPickerOpen(false)}
      />

      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="Deactivate fulfilment method"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.code} · ${pendingDeactivate.name}. Existing orders keep their route; new orders cannot pick it.`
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
