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
import { t } from "@/lib/labels";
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
      header: t("common.location", "Location"),
      render: (row) => {
        const location = locationById.get(row.location_id);
        return location
          ? `${location.code}${location.name ? ` · ${location.name}` : ""}`
          : (row.location_code ?? "—");
      },
    },
    {
      key: "warehouse",
      header: t("common.warehouse", "Warehouse"),
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "qty",
      header: t("common.quantity", "Quantity"),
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
        title={t("inventory.serial-lookup", "Serial lookup")}
        subtitle={t("inventory.one-serialised-unit-quantity-0-or-1", "One serialised unit · Quantity 0 or 1")}
        breadcrumbs={[{ label: t("common.inventory", "Inventory") }, { label: t("inventory.serial-lookup", "Serial lookup") }]}
        actions={
          <Link className="btn" to="/inventory/lots">
            {t("inventory.lots", "Lots")}
          </Link>
        }
      />
      <Panel aria-labelledby="serial-lookup-title">
        <PanelHead title={t("inventory.find-a-unit", "Find a unit")} id="serial-lookup-title" meta={t("inventory.by-number", "By number")} />
        <form
          className="filter-bar"
          aria-label={t("inventory.serial-lookup", "Serial lookup")}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="filter-field">
            <label htmlFor="serial-number">{t("common.serial-number", "Serial number")}</label>
            <Input
              id="serial-number"
              value={serialInput}
              autoComplete="off"
              placeholder={t("inventory.enter-serial-number", "Enter serial number")}
              onChange={(event) => setSerialInput(event.target.value)}
            />
          </div>
          <LookupField
            id="serial-product"
            label={t("inventory.product-optional", "Product, optional")}
            value={
              selectedProduct
                ? `${selectedProduct.sku} · ${selectedProduct.description}`
                : ""
            }
            placeholder={t("inventory.only-if-the-serial-is-ambiguous", "Only if the serial is ambiguous")}
            onBrowse={() => setProductPickerOpen(true)}
            onClear={() => setProductInput("")}
            className="filter-field"
          />
          <div className="filter-actions">
            <Button type="submit" disabled={!serialInput.trim()}>
              {t("inventory.action-lookup", "Lookup")}
            </Button>
          </div>
        </form>
        <PanelBody>
          {submitted === null ? (
            <p className="cell-sub">
              {t(
                "inventory.enter-a-serial-number-to-see-its",
                "Enter a serial number to see its product, status and current location balance.",
              )}
            </p>
          ) : query.isPending ? (
            <p className="cell-sub">{t("inventory.looking-up-the-serial-number", "Looking up the serial number.")}</p>
          ) : query.isError ? (
            <div data-testid="serial-lookup-error">
              {candidates.length > 0 ? (
                <>
                  <div className="error-state" role="alert">
                    {t(
                      "inventory.this-serial-number-exists-for-more-than",
                      "This serial number exists for more than one product. pick the product to continue:",
                    )}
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
                          {product ? `${product.sku} · ${product.description}` : t("inventory.unknown-product", "Unknown product")}
                        </Button>
                      );
                    })}
                  </div>
                </>
              ) : query.error instanceof ApiError && query.error.status === 404 ? (
                <div className="error-state" role="alert">
                  {t("inventory.serial-number-not-found", "Serial number not found.")}
                </div>
              ) : (
                <>
                  <div className="error-state" role="alert">
                    {apiErrorMessage(
                      query.error,
                      t(
                        "inventory.the-serial-number-could-not-be-looked",
                        "The serial number could not be looked up.",
                      ),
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
                </>
              )}
            </div>
          ) : serial ? (
            <div data-testid="serial-result">
              <div className="doc-meta-grid">
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">{t("common.product", "Product")}</span>
                  <span className="doc-meta-value">
                    {foundProduct
                      ? `${foundProduct.sku} · ${foundProduct.description}`
                      : t("inventory.unknown-product", "Unknown product")}
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">{t("common.serial", "Serial")}</span>
                  <span className="doc-meta-value">
                    {serial.serial_number ?? "—"}
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">{t("common.status", "Status")}</span>
                  <span className="doc-meta-value">
                    <StatusPill tone={lotStatusTone(serial.status)}>
                      {lotStatusLabel(serial.status)}
                    </StatusPill>
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">{t("common.received", "Received")}</span>
                  <span className="doc-meta-value">
                    {formatDate(serial.received_date)}
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">{t("common.expiry", "Expiry")}</span>
                  <span className="doc-meta-value">
                    {formatDate(serial.expiry_date)}
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">{t("common.updated", "Updated")}</span>
                  <span className="doc-meta-value">
                    {formatTimestamp(serial.updated_at)}
                  </span>
                </div>
              </div>
              <DataTable
                columns={balanceColumns}
                rows={serial.balances ?? []}
                getRowKey={(row) => row.id}
                caption={t(
                  "inventory.current-location-balance-of-this-serialised-unit",
                  "Current location balance of this serialised unit; quantity is 0 or 1.",
                )}
                emptyTitle={t("inventory.no-current-balance", "No current balance")}
                emptyMessage={t(
                  "inventory.this-unit-is-not-at-any-location",
                  "This unit is not at any location (quantity 0 everywhere).",
                )}
              />
              <div className="form-actions">
                <Link
                  className="btn btn-primary"
                  to="/inventory/lots/$lotId"
                  params={{ lotId: serial.id }}
                  hash="lot-trace"
                >
                  {t("inventory.view-lot-and-trace", "View lot and trace")}
                </Link>
              </div>
            </div>
          ) : null}
        </PanelBody>
      </Panel>

      <EntityPicker
        open={productPickerOpen}
        title={t("common.select-product", "Select product")}
        searchLabel={t("common.search-products", "Search products")}
        searchPlaceholder={t("common.search-sku-or-description", "Search SKU or description")}
        caption={t(
          "inventory.only-needed-when-a-serial-number-exists",
          "Only needed when a serial number exists for more than one product.",
        )}
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={[
          {
            key: "sku",
            header: t("common.sku", "SKU"),
            render: (row: ProductRecord) => <span className="sku">{row.sku}</span>,
          },
          {
            key: "description",
            header: t("common.description", "Description"),
            render: (row: ProductRecord) => row.description,
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError ? t("common.the-product-list-could-not-be-loaded", "The product list could not be loaded.") : undefined
        }
        addedKeys={productInput ? [productInput] : []}
        emptyMessage={t("common.no-products", "No products")}
        onSelect={(row) => setProductInput(row.id)}
        onClose={() => setProductPickerOpen(false)}
      />
    </>
  );
}
