import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatDate, sumDecimalStrings } from "@/features/ledger/format";
import { suppliersQueryOptions } from "@/features/partners/queries";
import {
  locationsQueryOptions,
  productsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import type {
  LotBalanceRecord,
  LotStatus,
  TraceDocumentRecord,
  TraceMovementRecord,
} from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import {
  LOT_STATUSES,
  formatQuantity,
  formatSignedQuantity,
  formatTimestamp,
  isExpiredLot,
  isExpiringSoon,
  lotDisplayNumber,
  lotStatusLabel,
  lotStatusTone,
} from "./format";
import {
  lotQueryOptions,
  lotTraceQueryOptions,
  updateLotStatusAndInvalidate,
} from "./queries";
import { plainCase, sentenceCase } from "@/lib/wording";

export interface LotDetailPageProps {
  lotId: string;
  canEdit: boolean;
}

export function LotDetailPage({ lotId, canEdit }: LotDetailPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [statusInput, setStatusInput] = useState<LotStatus | "">("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const query = useQuery(lotQueryOptions(lotId));
  const lot = query.data?.data;
  const etag = query.data?.etag ?? null;
  const traceQuery = useQuery(lotTraceQueryOptions(lotId));

  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const productById = useMemo(
    () => new Map((productsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [productsQuery.data?.data],
  );
  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));
  const supplierById = useMemo(
    () =>
      new Map(
        (suppliersQuery.data?.data ?? []).map((row) => [
          row.id,
          `${row.code} · ${row.name}`,
        ]),
      ),
    [suppliersQuery.data?.data],
  );
  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const warehouseById = useMemo(
    () =>
      new Map(
        (warehousesQuery.data?.data ?? []).map((row) => [
          row.id,
          `${row.code} · ${row.name}`,
        ]),
      ),
    [warehousesQuery.data?.data],
  );
  const locationsQuery = useQuery(locationsQueryOptions({ pageSize: 100 }));
  const locationById = useMemo(
    () =>
      new Map((locationsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [locationsQuery.data?.data],
  );

  const productLabel = (productId: string): string => {
    const product = productById.get(productId);
    return product ? `${product.sku} · ${product.description}` : "Unknown product";
  };

  const changeStatus = useMutation({
    mutationFn: async () => {
      if (!statusInput) {
        throw new Error("Select a status first.");
      }
      return updateLotStatusAndInvalidate(
        queryClient,
        lotId,
        statusInput,
        etag,
      );
    },
    onSuccess: () => {
      showToast("Lot status updated.");
      setConfirmOpen(false);
      setStatusInput("");
      setStatusError(null);
    },
    onError: (error) => {
      setStatusError(
        apiErrorMessage(error, "The lot status could not be updated."),
      );
    },
  });

  const balanceColumns: DataTableColumn<LotBalanceRecord>[] = [
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) =>
        row.warehouse_id
          ? (warehouseById.get(row.warehouse_id) ?? row.warehouse_code ?? "—")
          : (row.warehouse_code ?? "—"),
    },
    {
      key: "location",
      header: "Location",
      render: (row) => {
        const location = locationById.get(row.location_id);
        return location
          ? `${location.code}${location.name ? ` · ${location.name}` : ""}`
          : (row.location_code ?? "—");
      },
    },
    {
      key: "qty",
      header: "Quantity",
      numeric: true,
      render: (row) => formatQuantity(row.qty),
    },
  ];

  const documentColumns: DataTableColumn<TraceDocumentRecord>[] = [
    {
      key: "number",
      header: "Document",
      render: (row) => (
        <Link
          className="row-link"
          to="/inventory/documents/$documentId"
          params={{ documentId: row.id }}
        >
          {row.document_number}
        </Link>
      ),
    },
    {
      key: "type",
      header: "Type",
      render: (row) => sentenceCase(row.document_type),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => sentenceCase(row.status),
    },
    {
      key: "source",
      header: "Source",
      render: (row) => sentenceCase(row.source_type) ?? "—",
    },
    {
      key: "created",
      header: "Created",
      render: (row) => formatTimestamp(row.created_at),
    },
  ];

  const movementColumns: DataTableColumn<TraceMovementRecord>[] = [
    {
      key: "created",
      header: "Timestamp",
      render: (row) => formatTimestamp(row.created_at),
    },
    {
      key: "type",
      header: "Type",
      render: (row) => sentenceCase(row.movement_type),
    },
    {
      key: "document",
      header: "Document",
      render: (row) => row.document_number ?? "—",
    },
    {
      key: "location",
      header: "Location",
      render: (row) => row.location_code ?? "—",
    },
    {
      key: "delta",
      header: "Delta",
      numeric: true,
      render: (row) => formatSignedQuantity(row.quantity_delta),
    },
    {
      key: "source",
      header: "Source",
      render: (row) => sentenceCase(row.source_type) ?? "—",
    },
  ];

  if (query.isPending) {
    return (
      <>
        <PageHeader
          title="Lot"
          subtitle="Loading lot"
          breadcrumbs={[
            { label: "Inventory" },
            { label: "Lots", to: "/inventory/lots" },
            { label: "Lot" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading lot</strong>
          Reading the lot and its location balances.
        </div>
      </>
    );
  }

  if (query.isError || !lot) {
    return (
      <>
        <PageHeader
          title="Lot"
          subtitle="The lot could not be loaded"
          breadcrumbs={[
            { label: "Inventory" },
            { label: "Lots", to: "/inventory/lots" },
            { label: "Lot" },
          ]}
        />
        <Panel aria-labelledby="lot-load-error">
          <PanelHead title="Lot" id="lot-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, "The lot could not be loaded.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
              <Link className="btn" to="/inventory/lots">
                Back to lots
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const displayNumber = lotDisplayNumber(lot);
  const balances = lot.balances ?? [];
  const totalQty = sumDecimalStrings(balances.map((balance) => balance.qty));
  const isSerial = lot.serial_number !== null;
  const expiryMarker = !lot.expiry_date
    ? null
    : isExpiredLot(lot)
      ? "Expired"
      : isExpiringSoon(lot)
        ? "Expiring soon"
        : null;

  const metaCells: { label: string; value: string }[] = [
    { label: "Product", value: productLabel(lot.product_id) },
    { label: isSerial ? "Serial" : "Lot number", value: displayNumber },
    {
      label: "Expiry",
      value: lot.expiry_date
        ? `${formatDate(lot.expiry_date)}${expiryMarker ? ` · ${expiryMarker}` : ""}`
        : "—",
    },
    {
      label: "Supplier",
      value: lot.supplier_id
        ? (supplierById.get(lot.supplier_id) ?? "Unknown supplier")
        : "—",
    },
    { label: "Received", value: formatDate(lot.received_date) },
    { label: "Status", value: lotStatusLabel(lot.status) },
    { label: "Total qty", value: formatQuantity(totalQty) },
    { label: "Updated", value: formatTimestamp(lot.updated_at) },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={displayNumber}
        subtitle={`${isSerial ? "Serial" : "Lot"} · ${productLabel(lot.product_id)}`}
        breadcrumbs={[
          { label: "Inventory" },
          { label: "Lots", to: "/inventory/lots" },
          { label: displayNumber },
        ]}
        actions={
          <span className="doc-status-line">
            <StatusPill tone={lotStatusTone(lot.status)}>
              {lotStatusLabel(lot.status)}
            </StatusPill>
          </span>
        }
      />
      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="lot-facts-title">
            <PanelHead
              title={isSerial ? "Serial" : "Lot"}
              id="lot-facts-title"
              meta={lotStatusLabel(lot.status)}
            />
            <div className="doc-meta-grid">
              {metaCells.map((cell) => (
                <div className="doc-meta-cell" key={cell.label}>
                  <span className="doc-meta-label">{cell.label}</span>
                  <span className="doc-meta-value">{cell.value}</span>
                </div>
              ))}
            </div>
          </Panel>

          <Panel aria-labelledby="lot-balances-title">
            <PanelHead
              title="Balances by location"
              id="lot-balances-title"
              meta={`${balances.length} locations`}
            />
            <DataTable
              columns={balanceColumns}
              rows={balances}
              getRowKey={(row) => row.id}
              caption="Quantity of this lot at each warehouse location."
              emptyTitle="No balance"
              emptyMessage="This lot has no quantity at any location."
            />
          </Panel>

          <Panel aria-labelledby="lot-trace-title">
            <PanelHead
              title="Traceability"
              id="lot-trace-title"
              meta="Receipt to current location"
            />
            <PanelBody>
              <p className="cell-sub" id="lot-trace">
                Origin documents first · Movements in posting order. Out and
                move movements carry their source (for example a shipment).
              </p>
            </PanelBody>
            {traceQuery.isPending ? (
              <div className="empty-state">
                <strong>Loading trace</strong>
                Reading the documents and movements for this lot.
              </div>
            ) : traceQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  {apiErrorMessage(
                    traceQuery.error,
                    "The trace could not be loaded.",
                  )}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void traceQuery.refetch()}>
                    Retry
                  </Button>
                </div>
              </PanelBody>
            ) : (
              <>
                <DataTable
                  columns={documentColumns}
                  rows={traceQuery.data.documents}
                  getRowKey={(row) => row.id}
                  caption="Stock documents that moved this lot, oldest first. IN documents are the receipt origin."
                  emptyTitle="No documents"
                  emptyMessage="No stock document has moved this lot yet."
                />
                <DataTable
                  columns={movementColumns}
                  rows={traceQuery.data.movements}
                  getRowKey={(row) => row.id}
                  caption="Stock log movements for this lot in posting order, with signed quantity deltas and sources."
                  emptyTitle="No movements"
                  emptyMessage="No movements recorded for this lot yet."
                />
              </>
            )}
          </Panel>
        </div>

        <aside className="rail" aria-label="Lot status">
          <Panel aria-labelledby="lot-status-title">
            <PanelHead title="Status" id="lot-status-title" meta="Lot" />
            <PanelBody>
              <p className="rail-status">
                <StatusPill tone={lotStatusTone(lot.status)}>
                  {lotStatusLabel(lot.status)}
                </StatusPill>
              </p>
              <dl>
                <div className="kv">
                  <dt>Created by</dt>
                  <dd>{lot.created_by}</dd>
                </div>
                <div className="kv">
                  <dt>Updated by</dt>
                  <dd>{lot.updated_by}</dd>
                </div>
              </dl>
              {canEdit ? (
                <div className="stack">
                  <div className="field">
                    <label htmlFor="lot-new-status">New status</label>
                    <div className="field-control">
                      <Select
                        id="lot-new-status"
                        aria-label="New lot status"
                        value={statusInput}
                        onChange={(event) =>
                          setStatusInput(event.target.value as LotStatus)
                        }
                      >
                        <option value="">Select status</option>
                        {LOT_STATUSES.filter(
                          (status) => status.value !== lot.status,
                        ).map((status) => (
                          <option key={status.value} value={status.value}>
                            {status.label}
                          </option>
                        ))}
                      </Select>
                    </div>
                  </div>
                  <Button
                    variant="primary"
                    className="btn-block"
                    disabled={!statusInput || changeStatus.isPending}
                    onClick={() => {
                      setStatusError(null);
                      setConfirmOpen(true);
                    }}
                  >
                    Change status
                  </Button>
                </div>
              ) : (
                <p className="cell-sub" data-testid="lot-status-read-only">
                  inventory:lot:edit is required to change this status.
                </p>
              )}
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title="Change lot status"
        description={`${displayNumber}: ${plainCase(lot.status.replaceAll("_", " "), false)} to ${statusInput ? plainCase(statusInput.replaceAll("_", " "), false) : "—"}. Expired and QC-held lots are not sellable.`}
        confirmLabel="Change status"
        busy={changeStatus.isPending}
        error={statusError}
        onConfirm={() => changeStatus.mutate()}
        onClose={() => {
          if (!changeStatus.isPending) {
            setConfirmOpen(false);
            setStatusError(null);
          }
        }}
      />
    </>
  );
}
