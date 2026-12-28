import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { ApiError } from "@/lib/api/client";
import type { ProductRecord } from "@/lib/api/catalog";
import { formatDate } from "@/features/ledger/format";
import {
  locationsQueryOptions,
  productsQueryOptions,
} from "@/features/master-data/queries";
import type { LotBalanceRecord } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import {
  formatQuantity,
  formatTimestamp,
  lotStatusLabel,
  lotStatusTone,
} from "./format";
import { serialQueryOptions } from "./queries";

interface SubmittedLookup {
  serial: string;
  productId: string;
}

function ambiguousProductIds(error: unknown): string[] {
  if (!(error instanceof ApiError) || error.status !== 409) {
    return [];
  }
  const ids = error.details?.product_ids;
  return Array.isArray(ids)
    ? ids.filter((id): id is string => typeof id === "string")
    : [];
}

export function SerialLookupPage() {
  const [serialInput, setSerialInput] = useState("");
  const [productInput, setProductInput] = useState("");
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [submitted, setSubmitted] = useState<SubmittedLookup | null>(null);

  const query = useQuery(
    serialQueryOptions(submitted?.serial ?? "", submitted?.productId ?? ""),
  );
  const serial = query.data;

  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const products = useMemo(
    () => productsQuery.data?.data ?? [],
    [productsQuery.data?.data],
  );
  const productById = useMemo(
    () => new Map(products.map((row) => [row.id, row])),
    [products],
  );
  const locationsQuery = useQuery(locationsQueryOptions({ pageSize: 100 }));
  const locationById = useMemo(
    () =>
      new Map((locationsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [locationsQuery.data?.data],
  );

  const candidates = ambiguousProductIds(query.error);
  const selectedProduct = productInput
    ? productById.get(productInput)
    : undefined;
  const foundProduct = serial ? productById.get(serial.product_id) : undefined;

  const balanceColumns: DataTableColumn<LotBalanceRecord>[] = [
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
      key: "warehouse",
      header: "Warehouse",
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "qty",
      header: "Quantity",
      numeric: true,
      render: (row) => formatQuantity(row.qty),
    },
  ];

  const submit = () => {
    const serialText = serialInput.trim();
    if (!serialText) {
      return;
    }
    setSubmitted({ serial: serialText, productId: productInput });
  };

  return (
    <>
      <PageHeader
        title="Serial lookup"
        subtitle="One serialised unit · Quantity 0 or 1"
        breadcrumbs={[{ label: "Inventory" }, { label: "Serial lookup" }]}
        actions={
          <Link className="btn" to="/inventory/lots">
            Lots
          </Link>
        }
      />
      <Panel aria-labelledby="serial-lookup-title">
        <PanelHead title="Find a unit" id="serial-lookup-title" meta="By number" />
        <form
          className="filter-bar"
          aria-label="Serial lookup"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="filter-field">
            <label htmlFor="serial-number">Serial number</label>
            <Input
              id="serial-number"
              value={serialInput}
              autoComplete="off"
              placeholder="Enter serial number"
              onChange={(event) => setSerialInput(event.target.value)}
            />
          </div>
          <LookupField
            id="serial-product"
            label="Product, optional"
            value={
              selectedProduct
                ? `${selectedProduct.sku} · ${selectedProduct.description}`
                : ""
            }
            placeholder="Only if the serial is ambiguous"
            onBrowse={() => setProductPickerOpen(true)}
            onClear={() => setProductInput("")}
            className="filter-field"
          />
          <div className="filter-actions">
            <Button type="submit" disabled={!serialInput.trim()}>
              Lookup
            </Button>
          </div>
        </form>
        <PanelBody>
          {submitted === null ? (
            <p className="cell-sub">
              Enter a serial number to see its product, status and current
              location balance.
            </p>
          ) : query.isPending ? (
            <p className="cell-sub">Looking up the serial number.</p>
          ) : query.isError ? (
            <div data-testid="serial-lookup-error">
              {candidates.length > 0 ? (
                <>
                  <div className="error-state" role="alert">
                    This serial number exists for more than one product.
                    pick the product to continue:
                  </div>
                  <div className="form-actions">
                    {candidates.map((productId, index) => {
                      const product = productById.get(productId);
                      return (
                        <Button
                          key={productId}
                          data-testid={`serial-ambiguous-product-${index}`}
                          onClick={() =>
                            setSubmitted({
                              serial: submitted.serial,
                              productId,
                            })
                          }
                        >
                          {product ? `${product.sku} · ${product.description}` : "Unknown product"}
                        </Button>
                      );
                    })}
                  </div>
                </>
              ) : query.error instanceof ApiError && query.error.status === 404 ? (
                <div className="error-state" role="alert">
                  Serial number not found.
                </div>
              ) : (
                <>
                  <div className="error-state" role="alert">
                    {apiErrorMessage(
                      query.error,
                      "The serial number could not be looked up.",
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
                </>
              )}
            </div>
          ) : serial ? (
            <div data-testid="serial-result">
              <div className="doc-meta-grid">
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">Product</span>
                  <span className="doc-meta-value">
                    {foundProduct
                      ? `${foundProduct.sku} · ${foundProduct.description}`
                      : "Unknown product"}
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">Serial</span>
                  <span className="doc-meta-value">
                    {serial.serial_number ?? "—"}
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">Status</span>
                  <span className="doc-meta-value">
                    <StatusPill tone={lotStatusTone(serial.status)}>
                      {lotStatusLabel(serial.status)}
                    </StatusPill>
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">Received</span>
                  <span className="doc-meta-value">
                    {formatDate(serial.received_date)}
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">Expiry</span>
                  <span className="doc-meta-value">
                    {formatDate(serial.expiry_date)}
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">Updated</span>
                  <span className="doc-meta-value">
                    {formatTimestamp(serial.updated_at)}
                  </span>
                </div>
              </div>
              <DataTable
                columns={balanceColumns}
                rows={serial.balances ?? []}
                getRowKey={(row) => row.id}
                caption="Current location balance of this serialised unit; quantity is 0 or 1."
                emptyTitle="No current balance"
                emptyMessage="This unit is not at any location (quantity 0 everywhere)."
              />
              <div className="form-actions">
                <Link
                  className="btn btn-primary"
                  to="/inventory/lots/$lotId"
                  params={{ lotId: serial.id }}
                  hash="lot-trace"
                >
                  View lot and trace
                </Link>
              </div>
            </div>
          ) : null}
        </PanelBody>
      </Panel>

      <EntityPicker
        open={productPickerOpen}
        title="Select product"
        searchLabel="Search products"
        searchPlaceholder="Search SKU or description"
        caption="Only needed when a serial number exists for more than one product."
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={[
          {
            key: "sku",
            header: "SKU",
            render: (row: ProductRecord) => <span className="sku">{row.sku}</span>,
          },
          {
            key: "description",
            header: "Description",
            render: (row: ProductRecord) => row.description,
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError ? "The product list could not be loaded." : undefined
        }
        addedKeys={productInput ? [productInput] : []}
        emptyMessage="No products"
        onSelect={(row) => setProductInput(row.id)}
        onClose={() => setProductPickerOpen(false)}
      />
    </>
  );
}
