import { useMemo, useState } from "react";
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
import { apiErrorMessage, isUnauthenticated } from "@/features/ledger/errors";
import { formatDate } from "@/features/ledger/format";
import { vatCodesQueryOptions } from "@/features/ledger/queries";
import type { ChargeDefinitionOut } from "./api";
import { CHARGE_BASES, CHARGE_SIDES, trimDecimalZeros } from "./constants";
import {
  chargeDefinitionsQueryOptions,
  deactivateChargeDefinitionAndInvalidate,
} from "./queries";

export interface ChargeListPageProps {
  canEdit: boolean;
}

const PAGE_SIZE = 20;

type StatusFilter = "all" | "active" | "inactive";

export function ChargeListPage({ canEdit }: ChargeListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [searchInput, setSearchInput] = useState("");
  const [sideInput, setSideInput] = useState("");
  const [basisInput, setBasisInput] = useState("");
  const [statusInput, setStatusInput] = useState<StatusFilter>("all");
  const [applied, setApplied] = useState<{
    search: string;
    side: string;
    basis: string;
    isActive: boolean | undefined;
  }>({ search: "", side: "", basis: "", isActive: undefined });
  const [page, setPage] = useState(1);
  const [pendingDeactivate, setPendingDeactivate] =
    useState<ChargeDefinitionOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    chargeDefinitionsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      side: applied.side || undefined,
      basis: applied.basis || undefined,
      isActive: applied.isActive,
    }),
  );
  const vatCodesQuery = useQuery(vatCodesQueryOptions());
  const vatCodeById = useMemo(
    () =>
      new Map(
        (vatCodesQuery.data?.data ?? []).map((row) => [row.id, row.code]),
      ),
    [vatCodesQuery.data?.data],
  );

  const deactivate = useMutation({
    mutationFn: (definition: ChargeDefinitionOut) =>
      deactivateChargeDefinitionAndInvalidate(queryClient, definition.id),
    onSuccess: () => {
      showToast("CHARGE DEFINITION DEACTIVATED. HISTORY REMAINS.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE CHARGE DEFINITION COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const columns: DataTableColumn<ChargeDefinitionOut>[] = [
    {
      key: "code",
      header: "CODE",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "description",
      header: "DESCRIPTION",
      render: (row) => (
        <Link
          className="row-link"
          to="/finance/charges/$chargeId"
          params={{ chargeId: row.id }}
        >
          {row.description ?? row.code}
        </Link>
      ),
    },
    { key: "side", header: "SIDE", render: (row) => row.side },
    { key: "basis", header: "BASIS", render: (row) => row.basis },
    {
      key: "appliesPer",
      header: "APPLIES PER",
      render: (row) => row.applies_per,
    },
    {
      key: "rate",
      header: "RATE",
      numeric: true,
      render: (row) => trimDecimalZeros(row.rate),
    },
    {
      key: "vatCode",
      header: "VAT CODE",
      render: (row) =>
        row.vat_code_id ? (vatCodeById.get(row.vat_code_id) ?? "—") : "—",
    },
    { key: "role", header: "ACCOUNT ROLE", render: (row) => row.account_role },
    {
      key: "validFrom",
      header: "VALID FROM",
      render: (row) => formatDate(row.valid_from),
    },
    {
      key: "validTo",
      header: "VALID TO",
      render: (row) => (row.valid_to ? formatDate(row.valid_to) : "OPEN"),
    },
    {
      key: "active",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "ACTIVE" : "INACTIVE"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/finance/charges/$chargeId"
            params={{ chargeId: row.id }}
          >
            {canEdit ? "[ EDIT ]" : "[ VIEW ]"}
          </Link>
          {canEdit && row.is_active ? (
            <button
              type="button"
              className="row-action"
              data-testid={`charge-deactivate-${row.code}`}
              onClick={() => {
                setDeactivateError(null);
                setPendingDeactivate(row);
              }}
            >
              [ DEACTIVATE ]
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  const filterActive =
    applied.search !== "" ||
    applied.side !== "" ||
    applied.basis !== "" ||
    applied.isActive !== undefined;

  return (
    <>
      <PageHeader
        title="CHARGES"
        subtitle="DEFINITIONS · FLAT · WEIGHT · VOLUME"
        breadcrumbs={[{ label: "FINANCE" }, { label: "CHARGES" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/charges/new">
              [ NEW CHARGE ]
            </Link>
          ) : (
            <span className="cell-sub" data-testid="charge-list-read-only">
              READ ONLY · charges:definition:edit REQUIRED
            </span>
          )
        }
      />
      <Panel aria-labelledby="charges-title">
        <PanelHead
          title="CHARGE DEFINITION MASTER"
          id="charges-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
        />
        <form
          className="filter-bar"
          aria-label="Charge definition filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              search: searchInput.trim(),
              side: sideInput,
              basis: basisInput,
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
            <label htmlFor="charge-search">SEARCH</label>
            <Input
              id="charge-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="SEARCH CODE OR DESCRIPTION"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="charge-side-filter">SIDE</label>
            <Select
              id="charge-side-filter"
              value={sideInput}
              onChange={(event) => setSideInput(event.target.value)}
            >
              <option value="">ALL</option>
              {CHARGE_SIDES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="charge-basis-filter">BASIS</label>
            <Select
              id="charge-basis-filter"
              value={basisInput}
              onChange={(event) => setBasisInput(event.target.value)}
            >
              <option value="">ALL</option>
              {CHARGE_BASES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="charge-status-filter">STATUS</label>
            <Select
              id="charge-status-filter"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as StatusFilter)
              }
            >
              <option value="all">ALL</option>
              <option value="active">ACTIVE</option>
              <option value="inactive">INACTIVE</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setSideInput("");
                setBasisInput("");
                setStatusInput("all");
                setApplied({ search: "", side: "", basis: "", isActive: undefined });
                setPage(1);
              }}
            >
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING CHARGES</strong>
            READING THE CHARGE DEFINITION MASTER.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(query.error, "THE CHARGE LIST COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Charge definitions with side, basis, applies-per, rate, VAT code, account role, effective dates and active status."
            emptyTitle={filterActive ? "NO MATCHING CHARGES" : "NO CHARGES"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO CHARGE DEFINITIONS HAVE BEEN CREATED YET."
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
              unit="CHARGES"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="DEACTIVATE CHARGE DEFINITION"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.code} · ${pendingDeactivate.description ?? ""}. IT CAN NO LONGER BE ADDED TO DOCUMENTS. HISTORY REMAINS.`
            : undefined
        }
        confirmLabel="[ DEACTIVATE ]"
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
