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
import { t } from "@/lib/labels";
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
    return product ? `${product.sku} · ${product.description}` : t("inventory.unknown-product", "Unknown product");
  };

  const changeStatus = useMutation({
    mutationFn: async () => {
      if (!statusInput) {
        throw new Error(t("inventory.select-a-status-first", "Select a status first."));
      }
      return updateLotStatusAndInvalidate(
        queryClient,
        lotId,
        statusInput,
        etag,
      );
    },
    onSuccess: () => {
      showToast(t("inventory.lot-status-updated", "Lot status updated."));
      setConfirmOpen(false);
      setStatusInput("");
      setStatusError(null);
    },
    onError: (error) => {
      setStatusError(
        apiErrorMessage(error, t("inventory.the-lot-status-could-not-be-updated", "The lot status could not be updated.")),
      );
    },
  });

  const balanceColumns: DataTableColumn<LotBalanceRecord>[] = [
    {
      key: "warehouse",
      header: t("common.warehouse", "Warehouse"),
      render: (row) =>
        row.warehouse_id
          ? (warehouseById.get(row.warehouse_id) ?? row.warehouse_code ?? "—")
          : (row.warehouse_code ?? "—"),
    },
    {
      key: "location",
      header: t("common.location", "Location"),
      render: (row) => {
        const location = locationById.get(row.location_id);
        return location
          ? `${location.code}${location.name ? ` · ${location.name}` : ""}`
          : (row.location_code ?? "—");
      },
    },
    {
      key: "qty",
      header: t("common.quantity", "Quantity"),
      numeric: true,
      render: (row) => formatQuantity(row.qty),
    },
  ];

  const documentColumns: DataTableColumn<TraceDocumentRecord>[] = [
    {
      key: "number",
      header: t("common.document", "Document"),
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
      header: t("common.type", "Type"),
      render: (row) => sentenceCase(row.document_type),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => sentenceCase(row.status),
    },
    {
      key: "source",
      header: t("common.source", "Source"),
      render: (row) => sentenceCase(row.source_type) ?? "—",
    },
    {
      key: "created",
      header: t("common.created", "Created"),
      render: (row) => formatTimestamp(row.created_at),
    },
  ];

  const movementColumns: DataTableColumn<TraceMovementRecord>[] = [
    {
      key: "created",
      header: t("inventory.timestamp", "Timestamp"),
      render: (row) => formatTimestamp(row.created_at),
    },
    {
      key: "type",
      header: t("common.type", "Type"),
      render: (row) => sentenceCase(row.movement_type),
    },
    {
      key: "document",
      header: t("common.document", "Document"),
      render: (row) => row.document_number ?? "—",
    },
    {
      key: "location",
      header: t("common.location", "Location"),
      render: (row) => row.location_code ?? "—",
    },
    {
      key: "delta",
      header: t("inventory.delta", "Delta"),
      numeric: true,
      render: (row) => formatSignedQuantity(row.quantity_delta),
    },
    {
      key: "source",
      header: t("common.source", "Source"),
      render: (row) => sentenceCase(row.source_type) ?? "—",
    },
  ];

  if (query.isPending) {
    return (
      <>
        <PageHeader
          title={t("common.lot", "Lot")}
          subtitle={t("inventory.loading-lot", "Loading lot")}
          breadcrumbs={[
            { label: t("common.inventory", "Inventory") },
            { label: t("inventory.lots", "Lots"), to: "/inventory/lots" },
            { label: t("common.lot", "Lot") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("inventory.loading-lot", "Loading lot")}</strong>
          {t(
            "inventory.reading-the-lot-and-its-location-balances",
            "Reading the lot and its location balances.",
          )}
        </div>
      </>
    );
  }

  if (query.isError || !lot) {
    return (
      <>
        <PageHeader
          title={t("common.lot", "Lot")}
          subtitle={t("inventory.the-lot-could-not-be-loaded", "The lot could not be loaded")}
          breadcrumbs={[
            { label: t("common.inventory", "Inventory") },
            { label: t("inventory.lots", "Lots"), to: "/inventory/lots" },
            { label: t("common.lot", "Lot") },
          ]}
        />
        <Panel aria-labelledby="lot-load-error">
          <PanelHead title={t("common.lot", "Lot")} id="lot-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t("inventory.the-lot-could-not-be-loaded-2", "The lot could not be loaded."))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/inventory/lots">
                {t("inventory.back-to-lots", "Back to lots")}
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
      ? t("inventory.expired-mark", "Expired")
      : isExpiringSoon(lot)
        ? t("inventory.expiring-soon", "Expiring soon")
        : null;

  const metaCells: { label: string; value: string }[] = [
    { label: t("common.product", "Product"), value: productLabel(lot.product_id) },
    { label: isSerial ? t("common.serial", "Serial") : t("common.lot-number", "Lot number"), value: displayNumber },
    {
      label: t("common.expiry", "Expiry"),
      value: lot.expiry_date
        ? `${formatDate(lot.expiry_date)}${expiryMarker ? ` · ${expiryMarker}` : ""}`
        : "—",
    },
    {
      label: t("common.supplier", "Supplier"),
      value: lot.supplier_id
        ? (supplierById.get(lot.supplier_id) ?? t("inventory.unknown-supplier", "Unknown supplier"))
        : "—",
    },
    { label: t("common.received", "Received"), value: formatDate(lot.received_date) },
    { label: t("common.status", "Status"), value: lotStatusLabel(lot.status) },
    { label: t("inventory.total-qty", "Total qty"), value: formatQuantity(totalQty) },
    { label: t("common.updated", "Updated"), value: formatTimestamp(lot.updated_at) },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={displayNumber}
        subtitle={`${isSerial ? t("common.serial", "Serial") : t("common.lot", "Lot")} · ${productLabel(lot.product_id)}`}
        breadcrumbs={[
          { label: t("common.inventory", "Inventory") },
          { label: t("inventory.lots", "Lots"), to: "/inventory/lots" },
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
              title={isSerial ? t("common.serial", "Serial") : t("common.lot", "Lot")}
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
              title={t("inventory.balances-by-location", "Balances by location")}
              id="lot-balances-title"
              meta={t("inventory.balances-locations", "{balances} locations", { balances: balances.length })}
            />
            <DataTable
              columns={balanceColumns}
              rows={balances}
              getRowKey={(row) => row.id}
              caption={t(
                "inventory.quantity-of-this-lot-at-each-warehouse",
                "Quantity of this lot at each warehouse location.",
              )}
              emptyTitle={t("inventory.no-balance", "No balance")}
              emptyMessage={t("inventory.this-lot-has-no-quantity-at-any", "This lot has no quantity at any location.")}
            />
          </Panel>

          <Panel aria-labelledby="lot-trace-title">
            <PanelHead
              title={t("inventory.traceability", "Traceability")}
              id="lot-trace-title"
              meta={t("inventory.receipt-to-current-location", "Receipt to current location")}
            />
            <PanelBody>
              <p className="cell-sub" id="lot-trace">
                {t(
                  "inventory.origin-documents-first-movements-in-posting-order",
                  "Origin documents first · Movements in posting order. Out and move movements carry their source (for example a shipment).",
                )}
              </p>
            </PanelBody>
            {traceQuery.isPending ? (
              <div className="empty-state">
                <strong>{t("inventory.loading-trace", "Loading trace")}</strong>
                {t(
                  "inventory.reading-the-documents-and-movements-for-this",
                  "Reading the documents and movements for this lot.",
                )}
              </div>
            ) : traceQuery.isError ? (
              <PanelBody>
                <div className="error-state" role="alert">
                  {apiErrorMessage(
                    traceQuery.error,
                    t("inventory.the-trace-could-not-be-loaded", "The trace could not be loaded."),
                  )}
                </div>
                <div className="form-actions">
                  <Button onClick={() => void traceQuery.refetch()}>
                    {t("common.action-retry", "Retry")}
                  </Button>
                </div>
              </PanelBody>
            ) : (
              <>
                <DataTable
                  columns={documentColumns}
                  rows={traceQuery.data.documents}
                  getRowKey={(row) => row.id}
                  caption={t(
                    "inventory.stock-documents-that-moved-this-lot-oldest",
                    "Stock documents that moved this lot, oldest first. IN documents are the receipt origin.",
                  )}
                  emptyTitle={t("inventory.no-documents", "No documents")}
                  emptyMessage={t("inventory.no-stock-document-has-moved-this-lot", "No stock document has moved this lot yet.")}
                />
                <DataTable
                  columns={movementColumns}
                  rows={traceQuery.data.movements}
                  getRowKey={(row) => row.id}
                  caption={t(
                    "inventory.stock-log-movements-for-this-lot-in",
                    "Stock log movements for this lot in posting order, with signed quantity deltas and sources.",
                  )}
                  emptyTitle={t("inventory.no-movements", "No movements")}
                  emptyMessage={t("inventory.no-movements-recorded-for-this-lot-yet", "No movements recorded for this lot yet.")}
                />
              </>
            )}
          </Panel>
        </div>

        <aside className="rail" aria-label={t("inventory.lot-status", "Lot status")}>
          <Panel aria-labelledby="lot-status-title">
            <PanelHead title={t("common.status", "Status")} id="lot-status-title" meta={t("common.lot", "Lot")} />
            <PanelBody>
              <p className="rail-status">
                <StatusPill tone={lotStatusTone(lot.status)}>
                  {lotStatusLabel(lot.status)}
                </StatusPill>
              </p>
              <dl>
                <div className="kv">
                  <dt>{t("inventory.created-by", "Created by")}</dt>
                  <dd>{lot.created_by}</dd>
                </div>
                <div className="kv">
                  <dt>{t("inventory.updated-by", "Updated by")}</dt>
                  <dd>{lot.updated_by}</dd>
                </div>
              </dl>
              {canEdit ? (
                <div className="stack">
                  <div className="field">
                    <label htmlFor="lot-new-status">{t("inventory.new-status", "New status")}</label>
                    <div className="field-control">
                      <Select
                        id="lot-new-status"
                        aria-label={t("inventory.new-lot-status", "New lot status")}
                        value={statusInput}
                        onChange={(event) =>
                          setStatusInput(event.target.value as LotStatus)
                        }
                      >
                        <option value="">{t("inventory.select-status", "Select status")}</option>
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
                    {t("inventory.change-status", "Change status")}
                  </Button>
                </div>
              ) : (
                <p className="cell-sub" data-testid="lot-status-read-only">
                  {t(
                    "inventory.inventory-lot-edit-is-required-to-change",
                    "inventory:lot:edit is required to change this status.",
                  )}
                </p>
              )}
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title={t("inventory.change-lot-status", "Change lot status")}
        description={t(
          "inventory.display-number-plain-case-to-plain-case2-expired-and-qc",
          "{displayNumber}: {plainCase} to {plainCase2}. Expired and QC-held lots are not sellable.",
          { displayNumber, plainCase: plainCase(lot.status.replaceAll("_", " "), false), plainCase2: statusInput ? plainCase(statusInput.replaceAll("_", " "), false) : "—" },
        )}
        confirmLabel={t("inventory.change-status", "Change status")}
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
