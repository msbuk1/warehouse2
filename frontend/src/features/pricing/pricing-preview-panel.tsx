import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { formatMoneyGBP, todayISODate } from "@/features/ledger/format";
import { customersQueryOptions } from "@/features/partners/queries";
import {
  previewPricing,
  pricingSourceLabel,
  type PricingPreviewOut,
} from "./api";
import { apiErrorMessage } from "./errors";
import {
  customerLabel,
  customerPickerColumns,
  priceListPickerColumns,
  productLabel,
  productPickerColumns,
} from "./picker-columns";
import {
  priceListsQueryOptions,
  pricingProductsQueryOptions,
} from "./queries";
import { pricingPreviewSchema } from "./schemas";

export interface PricingPreviewPanelProps {
  /** Prefill from the host form (e.g. customer-price picking); standalone otherwise. */
  initialProductId?: string;
  initialCustomerId?: string;
  ordinal?: string;
}

type PickerKind = "product" | "customer" | "priceList" | null;

/**
 * Price preview (feature 14): resolves one line through the single server
 * pricing entry point and shows the resolved source and quantity break.
 * Mounted on the customer-price form as its own section; feature 15
 * (sales orders) mounts the same panel on order lines. The quantity basis
 * is the sales-UoM quantity (O2C-38).
 */
export function PricingPreviewPanel({
  initialProductId = "",
  initialCustomerId = "",
  ordinal = "03",
}: PricingPreviewPanelProps) {
  const [productId, setProductId] = useState(initialProductId);
  const [customerId, setCustomerId] = useState(initialCustomerId);
  const [headerPriceListId, setHeaderPriceListId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [documentDate, setDocumentDate] = useState(todayISODate());
  const [useOverride, setUseOverride] = useState(false);
  const [overridePrice, setOverridePrice] = useState("");
  const [overrideDiscountPct, setOverrideDiscountPct] = useState("");
  const [picker, setPicker] = useState<PickerKind>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<PricingPreviewOut | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);

  // Host-form prefills (customer-price form picks) sync into the panel;
  // panel-local picks are only replaced when the host pick changes.
  const [prevInitialProductId, setPrevInitialProductId] =
    useState(initialProductId);
  if (initialProductId !== prevInitialProductId) {
    setPrevInitialProductId(initialProductId);
    if (initialProductId) {
      setProductId(initialProductId);
    }
  }
  const [prevInitialCustomerId, setPrevInitialCustomerId] =
    useState(initialCustomerId);
  if (initialCustomerId !== prevInitialCustomerId) {
    setPrevInitialCustomerId(initialCustomerId);
    if (initialCustomerId) {
      setCustomerId(initialCustomerId);
    }
  }

  const productsQuery = useQuery(pricingProductsQueryOptions());
  const customersQuery = useQuery(customersQueryOptions({ pageSize: 100 }));
  const priceListsQuery = useQuery(priceListsQueryOptions({ pageSize: 100 }));
  const products = productsQuery.data ?? [];

  const selectedProduct = products.find((row) => row.id === productId);
  const productDisplay = selectedProduct
    ? productLabel(selectedProduct)
    : productId && productsQuery.isPending
      ? "LOADING ..."
      : "";
  const selectedCustomer = (customersQuery.data?.data ?? []).find(
    (row) => row.id === customerId,
  );
  const customerDisplay = selectedCustomer
    ? customerLabel(selectedCustomer)
    : customerId && customersQuery.isPending
      ? "LOADING ..."
      : "";
  const selectedPriceList = (priceListsQuery.data?.data ?? []).find(
    (row) => row.id === headerPriceListId,
  );
  const priceListDisplay = selectedPriceList
    ? selectedPriceList.name
    : headerPriceListId && priceListsQuery.isPending
      ? "LOADING ..."
      : "";

  const resolve = useMutation({
    mutationFn: previewPricing,
    onSuccess: (data) => {
      setResult(data);
      setResolveError(null);
    },
    onError: (error) => {
      setResult(null);
      setResolveError(
        apiErrorMessage(error, "THE PRICE COULD NOT BE RESOLVED."),
      );
    },
  });

  const onResolve = (event: React.FormEvent) => {
    event.preventDefault();
    setResolveError(null);
    const parsed = pricingPreviewSchema.safeParse({
      productId,
      customerId,
      headerPriceListId,
      quantity,
      documentDate,
      useOverride,
      overridePrice: useOverride ? overridePrice : "",
      overrideDiscountPct: useOverride ? overrideDiscountPct : "",
    });
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? "form");
        if (!errors[key]) {
          errors[key] = issue.message;
        }
      }
      setFieldErrors(errors);
      setResult(null);
      return;
    }
    setFieldErrors({});
    resolve.mutate({
      product_id: parsed.data.productId,
      customer_id: parsed.data.customerId || null,
      quantity: parsed.data.quantity.trim(),
      header_price_list_id: parsed.data.headerPriceListId || null,
      document_date: parsed.data.documentDate,
      line_override_price:
        parsed.data.useOverride && parsed.data.overridePrice.trim()
          ? parsed.data.overridePrice.trim()
          : null,
      line_override_discount_pct:
        parsed.data.useOverride && parsed.data.overrideDiscountPct.trim()
          ? parsed.data.overrideDiscountPct.trim()
          : null,
    });
  };

  return (
    <section className="form-section" aria-labelledby="pricing-preview-title">
      <div className="form-section-head">
        <span className="ordinal">{ordinal}</span>
        <h2 id="pricing-preview-title">PRICE PREVIEW</h2>
        <span className="panel-meta">NOT SAVED</span>
      </div>
      <form onSubmit={onResolve} noValidate>
        <div className="panel-body">
          <p className="cell-sub">
            RESOLVES ONE LINE THROUGH THE PRICING SERVICE: LINE OVERRIDE,
            CUSTOMER PRICE, HEADER PRICE LIST, GROUP DEFAULT LIST, THEN
            RETAIL PRICE.
          </p>
        </div>
        <div className="form-grid">
          <LookupField
            id="pricing-preview-product"
            label="PRODUCT"
            required
            value={productDisplay}
            placeholder="OPEN THE RECORD PICKER"
            hint="FOREIGN KEYS ARE PICKED, NEVER TYPED."
            error={fieldErrors.productId}
            onBrowse={() => setPicker("product")}
            onClear={
              productId
                ? () => {
                    setProductId("");
                    setResult(null);
                  }
                : undefined
            }
            browseLabel="Browse preview product"
            testId="pricing-preview-product-display"
          />
          <LookupField
            id="pricing-preview-customer"
            label="CUSTOMER"
            value={customerDisplay}
            placeholder="OPEN THE RECORD PICKER"
            hint="OPTIONAL · LEAVE CLEAR FOR A RETAIL / GROUP PRICE CHECK."
            onBrowse={() => setPicker("customer")}
            onClear={
              customerId
                ? () => {
                    setCustomerId("");
                    setResult(null);
                  }
                : undefined
            }
            browseLabel="Browse preview customer"
            testId="pricing-preview-customer-display"
          />
          <Field
            label="QUANTITY"
            htmlFor="pricing-preview-quantity"
            required
            hint="SALES UOM QTY"
            error={fieldErrors.quantity}
          >
            <Input
              id="pricing-preview-quantity"
              inputMode="decimal"
              autoComplete="off"
              value={quantity}
              data-testid="pricing-preview-quantity"
              onChange={(event) => setQuantity(event.target.value)}
            />
          </Field>
          <LookupField
            id="pricing-preview-price-list"
            label="HEADER PRICE LIST"
            value={priceListDisplay}
            placeholder="OPEN THE RECORD PICKER"
            hint="OPTIONAL · ORDER-HEADER OVERRIDE OF THE GROUP DEFAULT LIST."
            onBrowse={() => setPicker("priceList")}
            onClear={
              headerPriceListId
                ? () => {
                    setHeaderPriceListId("");
                    setResult(null);
                  }
                : undefined
            }
            browseLabel="Browse header price list"
            testId="pricing-preview-price-list-display"
          />
          <Field
            label="DOCUMENT DATE"
            htmlFor="pricing-preview-document-date"
            required
            hint="VALIDITY IS READ AGAINST THIS DATE, NOT TODAY."
            error={fieldErrors.documentDate}
          >
            <Input
              id="pricing-preview-document-date"
              type="date"
              value={documentDate}
              data-testid="pricing-preview-document-date"
              onChange={(event) => setDocumentDate(event.target.value)}
            />
          </Field>
          <Field
            label="MANUAL OVERRIDE"
            htmlFor="pricing-preview-override"
            hint="A MANUAL LINE PRICE OR DISCOUNT WINS AND IS STICKY."
          >
            <label
              className="check-control"
              htmlFor="pricing-preview-override"
            >
              <input
                id="pricing-preview-override"
                type="checkbox"
                checked={useOverride}
                data-testid="pricing-preview-override-toggle"
                onChange={(event) => setUseOverride(event.target.checked)}
              />
              <span>{useOverride ? "ON" : "OFF"}</span>
            </label>
          </Field>
          {useOverride ? (
            <>
              <Field
                label="OVERRIDE PRICE"
                htmlFor="pricing-preview-override-price"
                hint="DECIMAL STRING · 0 OR MORE · BLANK USES THE RESOLVED PRICE"
                error={fieldErrors.overridePrice}
              >
                <Input
                  id="pricing-preview-override-price"
                  inputMode="decimal"
                  autoComplete="off"
                  value={overridePrice}
                  data-testid="pricing-preview-override-price"
                  onChange={(event) => setOverridePrice(event.target.value)}
                />
              </Field>
              <Field
                label="OVERRIDE DISCOUNT %"
                htmlFor="pricing-preview-override-discount"
                hint={
                  overrideDiscountPct.trim()
                    ? `${overrideDiscountPct.trim()}% · BETWEEN 0 AND 100`
                    : "BETWEEN 0 AND 100 · BLANK APPLIES NO OVERRIDE DISCOUNT"
                }
                error={fieldErrors.overrideDiscountPct}
              >
                <Input
                  id="pricing-preview-override-discount"
                  inputMode="decimal"
                  autoComplete="off"
                  value={overrideDiscountPct}
                  data-testid="pricing-preview-override-discount"
                  onChange={(event) =>
                    setOverrideDiscountPct(event.target.value)
                  }
                />
              </Field>
            </>
          ) : null}
        </div>
        <div className="panel-body">
          <div className="form-actions">
            <Button
              variant="primary"
              type="submit"
              disabled={resolve.isPending}
            >
              {resolve.isPending ? "[ RESOLVING ... ]" : "[ RESOLVE ]"}
            </Button>
          </div>
          {resolveError ? (
            <div className="error-state" role="alert">
              [!] {resolveError}
            </div>
          ) : null}
          {result ? (
            <div data-testid="pricing-preview-result">
              <dl>
                <div className="kv">
                  <dt>SOURCE</dt>
                  <dd data-testid="pricing-preview-source">
                    {pricingSourceLabel(result.source)}
                  </dd>
                </div>
                {result.price_list_name ? (
                  <div className="kv">
                    <dt>PRICE LIST</dt>
                    <dd data-testid="pricing-preview-list-name">
                      {result.price_list_name}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>UNIT PRICE</dt>
                  <dd>{formatMoneyGBP(result.unit_price)}</dd>
                </div>
                <div className="kv">
                  <dt>DISCOUNT</dt>
                  <dd>{`${result.discount_pct}%`}</dd>
                </div>
                <div className="kv">
                  <dt>LINE TOTAL</dt>
                  <dd data-testid="pricing-preview-line-total">
                    {formatMoneyGBP(result.line_total)}
                  </dd>
                </div>
                {result.matched_min_qty ? (
                  <div className="kv">
                    <dt>MATCHED BREAK (MIN QTY)</dt>
                    <dd data-testid="pricing-preview-matched-break">
                      {result.matched_min_qty}
                    </dd>
                  </div>
                ) : null}
              </dl>
              {result.price_list_name ? (
                <p className="cell-sub" data-testid="pricing-preview-resolved-list">
                  PRICE LIST · {result.price_list_name}
                  {result.matched_min_qty
                    ? ` · BREAK MIN QTY ${result.matched_min_qty}`
                    : ""}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </form>

      <EntityPicker
        open={picker === "product"}
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
        caption="Products that can be priced."
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={productPickerColumns}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? "THE PRODUCT CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={productId ? [productId] : []}
        onSelect={(row) => {
          setProductId(row.id);
          setResult(null);
          setPicker(null);
        }}
        onClose={() => setPicker(null)}
      />
      <EntityPicker
        open={picker === "customer"}
        title="SELECT CUSTOMER"
        searchLabel="Search customers"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Customers with negotiated prices."
        records={customersQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={customerPickerColumns}
        loading={customersQuery.isPending}
        error={
          customersQuery.isError
            ? "THE CUSTOMER CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={customerId ? [customerId] : []}
        onSelect={(row) => {
          setCustomerId(row.id);
          setResult(null);
          setPicker(null);
        }}
        onClose={() => setPicker(null)}
      />
      <EntityPicker
        open={picker === "priceList"}
        title="SELECT HEADER PRICE LIST"
        searchLabel="Search price lists"
        searchPlaceholder="SEARCH NAME"
        caption="Price lists that can headline an order."
        records={priceListsQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => row.name}
        columns={priceListPickerColumns}
        loading={priceListsQuery.isPending}
        error={
          priceListsQuery.isError
            ? "THE PRICE LIST CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={headerPriceListId ? [headerPriceListId] : []}
        onSelect={(row) => {
          setHeaderPriceListId(row.id);
          setResult(null);
          setPicker(null);
        }}
        onClose={() => setPicker(null)}
      />
    </section>
  );
}
