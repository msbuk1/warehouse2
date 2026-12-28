import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusPill } from "@/components/ui/status-pill";
import {
  BulkActionBar,
  BulkResultDialog,
  CreateInvoicesBulkDialog,
  DispatchBulkDialog,
  type BulkActionConfig,
} from "@/features/sales/bulk-actions";
import {
  bulkCreateInvoicesForShipments,
  bulkDispatchShipments,
  invalidateAfterSalesBulkAction,
  type BulkActionOut,
  type BulkCreateInvoicesInput,
  type BulkDispatchInput,
} from "@/features/sales/bulk-api";
import { isUnauthenticated } from "@/features/sales/errors";
import { salesOrderQueryOptions } from "@/features/sales/queries";
import type { ShipmentListOut } from "./api";
import {
  SHIPMENT_PAGE_SIZE,
  SHIPMENT_STATUS_FILTERS,
  shipmentStatusTone,
} from "./constants";
import { apiErrorMessage } from "./errors";
import { shipmentsQueryOptions } from "./queries";

/**
 * Shipments worklist (feature 16): packed and dispatched shipments
 * with carrier/tracking, dispatch date and the invoiceable state.
 * Sales-order numbers are resolved from the order records, never
 * shown as raw GUIDs.
 */
export interface ShipmentListPageProps {
  canDispatch: boolean;
  canInvoice: boolean;
}

export function ShipmentListPage({
  canDispatch,
  canInvoice,
}: ShipmentListPageProps) {
  const queryClient = useQueryClient();
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [statusInput, setStatusInput] = useState("");
  const [appliedStatus, setAppliedStatus] = useState("");
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [dialog, setDialog] = useState<"dispatch" | "create-invoices" | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    title: string;
    result: BulkActionOut;
  } | null>(null);

  const query = useQuery(
    shipmentsQueryOptions({
      page,
      pageSize: SHIPMENT_PAGE_SIZE,
      status: appliedStatus || undefined,
      search: appliedSearch || undefined,
    }),
  );

  const dispatch = useMutation({
    mutationFn: (input: BulkDispatchInput) => bulkDispatchShipments(input),
    onSuccess: (data) => {
      setDialog(null);
      setActionError(null);
      setSelectedIds([]);
      setResult({ title: "Dispatch result", result: data });
      invalidateAfterSalesBulkAction(queryClient);
    },
    onError: (error) => {
      setActionError(
        apiErrorMessage(error, "The shipments could not be dispatched."),
      );
    },
  });

  const createInvoices = useMutation({
    mutationFn: (input: BulkCreateInvoicesInput) =>
      bulkCreateInvoicesForShipments(input),
    onSuccess: (data) => {
      setDialog(null);
      setActionError(null);
      setSelectedIds([]);
      setResult({ title: "Create invoice result", result: data });
      invalidateAfterSalesBulkAction(queryClient);
    },
    onError: (error) => {
      setActionError(
        apiErrorMessage(error, "The invoices could not be created."),
      );
    },
  });

  const soIds = useMemo(() => {
    const ids = new Set<string>();
    for (const row of query.data?.data ?? []) {
      ids.add(row.sales_order_id);
    }
    return [...ids];
  }, [query.data?.data]);

  const soQueries = useQueries({
    queries: soIds.map((id) => ({
      ...salesOrderQueryOptions(id),
      retry: false,
    })),
  });

  const soNumberById = useMemo(() => {
    const map = new Map<string, string>();
    soIds.forEach((id, index) => {
      const number = soQueries[index]?.data?.data.document_number;
      if (number) map.set(id, number);
    });
    return map;
  }, [soIds, soQueries]);

  const columns: DataTableColumn<ShipmentListOut>[] = [
    {
      key: "documentNumber",
      header: "Shipment #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "salesOrder",
      header: "SO #",
      render: (row) =>
        soNumberById.get(row.sales_order_id) ? (
          <Link
            className="row-link"
            to="/sales/sales-orders/$salesOrderId"
            params={{ salesOrderId: row.sales_order_id }}
          >
            {soNumberById.get(row.sales_order_id)}
          </Link>
        ) : (
          "—"
        ),
    },
    {
      key: "customer",
      header: "Customer",
      render: (row) => row.customer_name ?? "—",
    },
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={shipmentStatusTone(row.status)} done={row.status === "DISPATCHED"}>
          {row.status}
        </StatusPill>
      ),
    },
    {
      key: "carrier",
      header: "Carrier / tracking",
      render: (row) =>
        [row.carrier, row.tracking_number].filter(Boolean).join(" · ") || "—",
    },
    {
      key: "dispatchDate",
      header: "Dispatch date",
      render: (row) => row.dispatch_date ?? "—",
    },
    {
      key: "invoiceable",
      header: "Invoiceable",
      render: (row) => (
        <span data-testid={`shipment-invoiceable-${row.id}`}>
          {row.is_invoiceable ? (
            <StatusPill tone="success">Invoiceable</StatusPill>
          ) : (
            <StatusPill tone="muted">Not invoiceable</StatusPill>
          )}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      render: (row) => (
        <Link
          className="row-action"
          to="/sales/shipments/$shipmentId"
          params={{ shipmentId: row.id }}
          aria-label={`Open shipment ${row.document_number}`}
        >
          Open
        </Link>
      ),
    },
  ];

  const filterActive = appliedSearch !== "" || appliedStatus !== "";

  const openBulkDialog = (next: "dispatch" | "create-invoices") => {
    setActionError(null);
    setDialog(next);
  };

  const bulkActions: BulkActionConfig[] = [];
  if (canDispatch) {
    bulkActions.push({
      key: "dispatch",
      label: "Dispatch",
      workingLabel: "Dispatching…",
      testId: "bulk-action-dispatch",
      onClick: () => openBulkDialog("dispatch"),
    });
  }
  if (canInvoice) {
    bulkActions.push({
      key: "create-invoices",
      label: "Create invoice",
      workingLabel: "Creating invoices…",
      testId: "bulk-action-create-invoice",
      onClick: () => openBulkDialog("create-invoices"),
    });
  }
  const busyAction = dispatch.isPending
    ? "dispatch"
    : createInvoices.isPending
      ? "create-invoices"
      : null;

  return (
    <>
      <PageHeader
        title="Shipments"
        subtitle="Picked, packed and dispatched · Invoiceable only when dispatched"
        breadcrumbs={[{ label: "Sales" }, { label: "Shipments" }]}
        actions={
          <Link className="btn" to="/sales/allocations">
            Allocations
          </Link>
        }
      />
      <Panel aria-labelledby="shipment-worklist-title">
        <PanelHead
          title="Shipment worklist"
          id="shipment-worklist-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Shipment filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setAppliedSearch(searchInput.trim());
            setAppliedStatus(statusInput);
            setSelectedIds([]);
          }}
        >
          <div className="filter-field filter-search">
            <label className="sr-only" htmlFor="shipment-list-search">
              Search shipments
            </label>
            <span className="search-combo">
              <span className="search-lead" aria-hidden="true">
                ==&gt;
              </span>
              <Input
                id="shipment-list-search"
                type="search"
                placeholder="Search shipment / carrier / tracking"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </span>
          </div>
          <div className="filter-field">
            <span className="mini-label" id="shipment-list-status-label">
              Status
            </span>
            <SegmentedControl
              label="Shipment status"
              options={SHIPMENT_STATUS_FILTERS}
              value={statusInput}
              onChange={setStatusInput}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setStatusInput("");
                setAppliedSearch("");
                setAppliedStatus("");
                setPage(1);
                setSelectedIds([]);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {selectedIds.length > 0 && bulkActions.length > 0 ? (
          <BulkActionBar
            selectedCount={selectedIds.length}
            actions={bulkActions}
            busyAction={busyAction}
            onClear={() => setSelectedIds([])}
          />
        ) : null}
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading shipments</strong>
            Reading the shipment worklist.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The shipment list could not be loaded.",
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
            caption="Shipments with sales order, customer, warehouse, status, carrier, tracking, dispatch date and invoiceable state."
            emptyTitle={filterActive ? "No matching shipments" : "No shipments"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No shipments have been created yet."
            }
            selectable={canDispatch || canInvoice}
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
              unit="shipments"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      {dialog === "dispatch" ? (
        <DispatchBulkDialog
          shipmentIds={selectedIds}
          busy={dispatch.isPending}
          error={actionError}
          onSubmit={(input) => dispatch.mutate(input)}
          onClose={() => {
            if (!dispatch.isPending) {
              setDialog(null);
              setActionError(null);
            }
          }}
        />
      ) : null}
      {dialog === "create-invoices" ? (
        <CreateInvoicesBulkDialog
          shipmentIds={selectedIds}
          busy={createInvoices.isPending}
          error={actionError}
          onSubmit={(input) => createInvoices.mutate(input)}
          onClose={() => {
            if (!createInvoices.isPending) {
              setDialog(null);
              setActionError(null);
            }
          }}
        />
      ) : null}
      <BulkResultDialog
        open={result !== null}
        title={result?.title ?? "Bulk result"}
        result={result?.result ?? null}
        onClose={() => setResult(null)}
      />
    </>
  );
}
