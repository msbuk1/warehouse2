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
    return product ? `${product.sku} · ${product.description}` : "UNKNOWN PRODUCT";
  };

  const changeStatus = useMutation({
    mutationFn: async () => {
      if (!statusInput) {
        throw new Error("SELECT A STATUS FIRST.");
      }
      return updateLotStatusAndInvalidate(
        queryClient,
        lotId,
        statusInput,
        etag,
      );
    },
    onSuccess: () => {
      showToast("LOT STATUS UPDATED.");
      setConfirmOpen(false);
      setStatusInput("");
      setStatusError(null);
    },
    onError: (error) => {
      setStatusError(
        apiErrorMessage(error, "THE LOT STATUS COULD NOT BE UPDATED."),
      );
    },
  });

  const balanceColumns: DataTableColumn<LotBalanceRecord>[] = [
    {
      key: "warehouse",
      header: "WAREHOUSE",
      render: (row) =>
        row.warehouse_id
          ? (warehouseById.get(row.warehouse_id) ?? row.warehouse_code ?? "—")
          : (row.warehouse_code ?? "—"),
    },
    {
      key: "location",
      header: "LOCATION",
      render: (row) => {
        const location = locationById.get(row.location_id);
        return location
          ? `${location.code}${location.name ? ` · ${location.name}` : ""}`
          : (row.location_code ?? "—");
      },
    },
    {
      key: "qty",
      header: "QUANTITY",
      numeric: true,
      render: (row) => formatQuantity(row.qty),
    },
  ];

  const documentColumns: DataTableColumn<TraceDocumentRecord>[] = [
    {
      key: "number",
      header: "DOCUMENT",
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
      header: "TYPE",
      render: (row) => row.document_type,
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => row.status,
    },
    {
      key: "source",
      header: "SOURCE",
      render: (row) =>
        row.source_type ? `${row.source_type} · ${row.source_id ?? "—"}` : "—",
    },
    {
      key: "created",
      header: "CREATED",
      render: (row) => formatTimestamp(row.created_at),
    },
  ];

  const movementColumns: DataTableColumn<TraceMovementRecord>[] = [
    {
      key: "created",
      header: "TIMESTAMP",
      render: (row) => formatTimestamp(row.created_at),
    },
    {
      key: "type",
      header: "TYPE",
      render: (row) => row.movement_type,
    },
    {
      key: "document",
      header: "DOCUMENT",
      render: (row) => row.document_number ?? "—",
    },
    {
      key: "location",
      header: "LOCATION",
      render: (row) => row.location_code ?? "—",
    },
    {
      key: "delta",
      header: "DELTA",
      numeric: true,
      render: (row) => formatSignedQuantity(row.quantity_delta),
    },
    {
      key: "source",
      header: "SOURCE",
      render: (row) =>
        row.source_type ? `${row.source_type} · ${row.source_id ?? "—"}` : "—",
    },
  ];

  if (query.isPending) {
    return (
      <>
        <PageHeader
          title="LOT"
          subtitle="LOADING LOT"
          breadcrumbs={[
            { label: "INVENTORY" },
            { label: "LOTS", to: "/inventory/lots" },
            { label: "LOT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING LOT</strong>
          READING THE LOT AND ITS LOCATION BALANCES.
        </div>
      </>
    );
  }

  if (query.isError || !lot) {
    return (
      <>
        <PageHeader
          title="LOT"
          subtitle="THE LOT COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "INVENTORY" },
            { label: "LOTS", to: "/inventory/lots" },
            { label: "LOT" },
          ]}
        />
        <Panel aria-labelledby="lot-load-error">
          <PanelHead title="LOT" id="lot-load-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!] {apiErrorMessage(query.error, "THE LOT COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/inventory/lots">
                [ BACK TO LOTS ]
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
      ? "EXPIRED"
      : isExpiringSoon(lot)
        ? "EXPIRING SOON"
        : null;

  const metaCells: { label: string; value: string }[] = [
    { label: "PRODUCT", value: productLabel(lot.product_id) },
    { label: isSerial ? "SERIAL" : "LOT NUMBER", value: displayNumber },
    {
      label: "EXPIRY",
      value: lot.expiry_date
        ? `${formatDate(lot.expiry_date)}${expiryMarker ? ` · ${expiryMarker}` : ""}`
        : "—",
    },
    {
      label: "SUPPLIER",
      value: lot.supplier_id
        ? (supplierById.get(lot.supplier_id) ?? "UNKNOWN SUPPLIER")
        : "—",
    },
    { label: "RECEIVED", value: formatDate(lot.received_date) },
    { label: "STATUS", value: lotStatusLabel(lot.status) },
    { label: "TOTAL QTY", value: formatQuantity(totalQty) },
    { label: "UPDATED", value: formatTimestamp(lot.updated_at) },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={displayNumber}
        subtitle={`${isSerial ? "SERIAL" : "LOT"} · ${productLabel(lot.product_id)}`}
        breadcrumbs={[
          { label: "INVENTORY" },
          { label: "LOTS", to: "/inventory/lots" },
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
              title={isSerial ? "SERIAL" : "LOT"}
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
              title="BALANCES BY LOCATION"
              id="lot-balances-title"
              meta={`${balances.length} LOCATIONS`}
            />
            <DataTable
              columns={balanceColumns}
              rows={balances}
              getRowKey={(row) => row.id}
              caption="Quantity of this lot at each warehouse location."
              emptyTitle="NO BALANCE"
              emptyMessage="THIS LOT HAS NO QUANTITY AT ANY LOCATION."
            />
          </Panel>

          <Panel aria-labelledby="lot-trace-title">
            <PanelHead
              title="TRACEABILITY"
              id="lot-trace-title"
              meta="RECEIPT TO CURRENT LOCATION"
            />
            <PanelBody>
              <p className="cell-sub" id="lot-trace">
                ORIGIN DOCUMENTS FIRST · MOVEMENTS IN POSTING ORDER. OUT AND
                MOVE MOVEMENTS CARRY THEIR SOURCE (FOR EXAMPLE A SHIPMENT).
              </p>
            </PanelBody>
            {traceQuery.isPending ? (
              <div className="empty-state">
                <strong>LOADING TRACE</strong>
                READING THE DOCUMENTS AND MOVEMENTS FOR THIS LOT.
              </div>
            ) : traceQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  [!]{" "}
                  {apiErrorMessage(
                    traceQuery.error,
                    "THE TRACE COULD NOT BE LOADED.",
                  )}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void traceQuery.refetch()}>
                    [ RETRY ]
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
                  emptyTitle="NO DOCUMENTS"
                  emptyMessage="NO STOCK DOCUMENT HAS MOVED THIS LOT YET."
                />
                <DataTable
                  columns={movementColumns}
                  rows={traceQuery.data.movements}
                  getRowKey={(row) => row.id}
                  caption="Stock log movements for this lot in posting order, with signed quantity deltas and sources."
                  emptyTitle="NO MOVEMENTS"
                  emptyMessage="NO MOVEMENTS RECORDED FOR THIS LOT YET."
                />
              </>
            )}
          </Panel>
        </div>

        <aside className="rail" aria-label="Lot status">
          <Panel aria-labelledby="lot-status-title">
            <PanelHead title="STATUS" id="lot-status-title" meta="LOT" />
            <PanelBody>
              <p className="rail-status">
                <StatusPill tone={lotStatusTone(lot.status)}>
                  {lotStatusLabel(lot.status)}
                </StatusPill>
              </p>
              <dl>
                <div className="kv">
                  <dt>CREATED BY</dt>
                  <dd>{lot.created_by}</dd>
                </div>
                <div className="kv">
                  <dt>UPDATED BY</dt>
                  <dd>{lot.updated_by}</dd>
                </div>
              </dl>
              {canEdit ? (
                <div className="stack">
                  <div className="field">
                    <label htmlFor="lot-new-status">NEW STATUS</label>
                    <div className="field-control">
                      <Select
                        id="lot-new-status"
                        aria-label="New lot status"
                        value={statusInput}
                        onChange={(event) =>
                          setStatusInput(event.target.value as LotStatus)
                        }
                      >
                        <option value="">SELECT STATUS</option>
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
                    [ CHANGE STATUS ]
                  </Button>
                </div>
              ) : (
                <p className="cell-sub" data-testid="lot-status-read-only">
                  inventory:lot:edit IS REQUIRED TO CHANGE THIS STATUS.
                </p>
              )}
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title="CHANGE LOT STATUS"
        description={`${displayNumber}: ${lotStatusLabel(lot.status)} TO ${statusInput ? lotStatusLabel(statusInput) : "—"}. EXPIRED AND QC-HELD LOTS ARE NOT SELLABLE.`}
        confirmLabel="[ CHANGE STATUS ]"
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
