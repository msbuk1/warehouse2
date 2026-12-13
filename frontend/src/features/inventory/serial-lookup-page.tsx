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
      header: "LOCATION",
      render: (row) => {
        const location = locationById.get(row.location_id);
        return location
          ? `${location.code}${location.name ? ` · ${location.name}` : ""}`
          : (row.location_code ?? "—");
      },
    },
    {
      key: "warehouse",
      header: "WAREHOUSE",
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "qty",
      header: "QUANTITY",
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
        title="SERIAL LOOKUP"
        subtitle="ONE SERIALISED UNIT · QUANTITY 0 OR 1"
        breadcrumbs={[{ label: "INVENTORY" }, { label: "SERIAL LOOKUP" }]}
        actions={
          <Link className="btn" to="/inventory/lots">
            [ LOTS ]
          </Link>
        }
      />
      <Panel aria-labelledby="serial-lookup-title">
        <PanelHead title="FIND A UNIT" id="serial-lookup-title" meta="BY NUMBER" />
        <form
          className="filter-bar"
          aria-label="Serial lookup"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="filter-field">
            <label htmlFor="serial-number">SERIAL NUMBER</label>
            <Input
              id="serial-number"
              value={serialInput}
              autoComplete="off"
              placeholder="ENTER SERIAL NUMBER"
              onChange={(event) => setSerialInput(event.target.value)}
            />
          </div>
          <LookupField
            id="serial-product"
            label="PRODUCT (OPTIONAL)"
            value={
              selectedProduct
                ? `${selectedProduct.sku} · ${selectedProduct.description}`
                : ""
            }
            placeholder="ONLY IF THE SERIAL IS AMBIGUOUS"
            onBrowse={() => setProductPickerOpen(true)}
            onClear={() => setProductInput("")}
            className="filter-field"
          />
          <div className="filter-actions">
            <Button type="submit" disabled={!serialInput.trim()}>
              [ LOOKUP ]
            </Button>
          </div>
        </form>
        <PanelBody>
          {submitted === null ? (
            <p className="cell-sub">
              ENTER A SERIAL NUMBER TO SEE ITS PRODUCT, STATUS AND CURRENT
              LOCATION BALANCE.
            </p>
          ) : query.isPending ? (
            <p className="cell-sub">LOOKING UP THE SERIAL NUMBER.</p>
          ) : query.isError ? (
            <div data-testid="serial-lookup-error">
              {candidates.length > 0 ? (
                <>
                  <div className="error-state" role="alert">
                    [!] THIS SERIAL NUMBER EXISTS FOR MORE THAN ONE PRODUCT.
                    PICK THE PRODUCT TO CONTINUE:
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
                          [ {product ? `${product.sku} · ${product.description}` : "UNKNOWN PRODUCT"} ]
                        </Button>
                      );
                    })}
                  </div>
                </>
              ) : query.error instanceof ApiError && query.error.status === 404 ? (
                <div className="error-state" role="alert">
                  [!] SERIAL NUMBER NOT FOUND.
                </div>
              ) : (
                <>
                  <div className="error-state" role="alert">
                    [!]{" "}
                    {apiErrorMessage(
                      query.error,
                      "THE SERIAL NUMBER COULD NOT BE LOOKED UP.",
                    )}
                  </div>
                  <div className="form-actions">
                    <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
                    {isUnauthenticated(query.error) ? (
                      <Link className="btn" to="/login">
                        [ SIGN IN ]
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
                  <span className="doc-meta-label">PRODUCT</span>
                  <span className="doc-meta-value">
                    {foundProduct
                      ? `${foundProduct.sku} · ${foundProduct.description}`
                      : "UNKNOWN PRODUCT"}
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">SERIAL</span>
                  <span className="doc-meta-value">
                    {serial.serial_number ?? "—"}
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">STATUS</span>
                  <span className="doc-meta-value">
                    <StatusPill tone={lotStatusTone(serial.status)}>
                      {lotStatusLabel(serial.status)}
                    </StatusPill>
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">RECEIVED</span>
                  <span className="doc-meta-value">
                    {formatDate(serial.received_date)}
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">EXPIRY</span>
                  <span className="doc-meta-value">
                    {formatDate(serial.expiry_date)}
                  </span>
                </div>
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">UPDATED</span>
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
                emptyTitle="NO CURRENT BALANCE"
                emptyMessage="THIS UNIT IS NOT AT ANY LOCATION (QUANTITY 0 EVERYWHERE)."
              />
              <div className="form-actions">
                <Link
                  className="btn btn-primary"
                  to="/inventory/lots/$lotId"
                  params={{ lotId: serial.id }}
                  hash="lot-trace"
                >
                  [ VIEW LOT AND TRACE ]
                </Link>
              </div>
            </div>
          ) : null}
        </PanelBody>
      </Panel>

      <EntityPicker
        open={productPickerOpen}
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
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
            header: "DESCRIPTION",
            render: (row: ProductRecord) => row.description,
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError ? "THE PRODUCT LIST COULD NOT BE LOADED." : undefined
        }
        addedKeys={productInput ? [productInput] : []}
        emptyMessage="NO PRODUCTS"
        onSelect={(row) => setProductInput(row.id)}
        onClose={() => setProductPickerOpen(false)}
      />
    </>
  );
}
