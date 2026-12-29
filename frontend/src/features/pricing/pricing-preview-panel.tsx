import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { formatMoneyGBP, todayISODate } from "@/features/ledger/format";
import { customersQueryOptions } from "@/features/partners/queries";
import { t } from "@/lib/labels";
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
      ? t("common.loading-2", "Loading…")
      : "";
  const selectedCustomer = (customersQuery.data?.data ?? []).find(
    (row) => row.id === customerId,
  );
  const customerDisplay = selectedCustomer
    ? customerLabel(selectedCustomer)
    : customerId && customersQuery.isPending
      ? t("common.loading-2", "Loading…")
      : "";
  const selectedPriceList = (priceListsQuery.data?.data ?? []).find(
    (row) => row.id === headerPriceListId,
  );
  const priceListDisplay = selectedPriceList
    ? selectedPriceList.name
    : headerPriceListId && priceListsQuery.isPending
      ? t("common.loading-2", "Loading…")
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
        apiErrorMessage(error, t("pricing.the-price-could-not-be-resolved", "The price could not be resolved.")),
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
        <h2 id="pricing-preview-title">{t("pricing.price-preview", "Price preview")}</h2>
        <span className="panel-meta">{t("pricing.not-saved", "Not saved")}</span>
      </div>
      <form onSubmit={onResolve} noValidate>
        <div className="panel-body">
          <p className="cell-sub">
            {t(
              "pricing.resolves-one-line-through-the-pricing-service",
              "Resolves one line through the pricing service: line override, customer price, header price list, group default list, then retail price.",
            )}
          </p>
        </div>
        <div className="form-grid">
          <LookupField
            id="pricing-preview-product"
            label={t("common.product", "Product")}
            required
            value={productDisplay}
            placeholder={t("common.open-the-record-picker", "Open the record picker")}
            hint={t("pricing.foreign-keys-are-picked-never-typed", "Foreign keys are picked, never typed.")}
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
            browseLabel={t("pricing.browse-preview-product", "Browse preview product")}
            testId="pricing-preview-product-display"
          />
          <LookupField
            id="pricing-preview-customer"
            label={t("common.customer", "Customer")}
            value={customerDisplay}
            placeholder={t("common.open-the-record-picker", "Open the record picker")}
            hint={t(
              "pricing.optional-leave-clear-for-a-retail-group",
              "Optional · Leave clear for a retail / group price check.",
            )}
            onBrowse={() => setPicker("customer")}
            onClear={
              customerId
                ? () => {
                    setCustomerId("");
                    setResult(null);
                  }
                : undefined
            }
            browseLabel={t("pricing.browse-preview-customer", "Browse preview customer")}
            testId="pricing-preview-customer-display"
          />
          <Field
            label={t("common.quantity", "Quantity")}
            htmlFor="pricing-preview-quantity"
            required
            hint={t("pricing.sales-uom-qty", "Sales UOM qty")}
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
            label={t("pricing.header-price-list", "Header price list")}
            value={priceListDisplay}
            placeholder={t("common.open-the-record-picker", "Open the record picker")}
            hint={t(
              "pricing.optional-order-header-override-of-the-group",
              "Optional · Order-header override of the group default list.",
            )}
            onBrowse={() => setPicker("priceList")}
            onClear={
              headerPriceListId
                ? () => {
                    setHeaderPriceListId("");
                    setResult(null);
                  }
                : undefined
            }
            browseLabel={t("pricing.browse-header-price-list", "Browse header price list")}
            testId="pricing-preview-price-list-display"
          />
          <Field
            label={t("common.document-date", "Document date")}
            htmlFor="pricing-preview-document-date"
            required
            hint={t(
              "pricing.validity-is-read-against-this-date-not",
              "Validity is read against this date, not today.",
            )}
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
            label={t("pricing.manual-override", "Manual override")}
            htmlFor="pricing-preview-override"
            hint={t(
              "pricing.a-manual-line-price-or-discount-wins",
              "A manual line price or discount wins and is sticky.",
            )}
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
              <span>{useOverride ? t("common.on", "On") : t("common.off", "Off")}</span>
            </label>
          </Field>
          {useOverride ? (
            <>
              <Field
                label={t("pricing.override-price", "Override price")}
                htmlFor="pricing-preview-override-price"
                hint={t(
                  "pricing.decimal-string-0-or-more-blank-uses",
                  "Decimal string · 0 or more · Blank uses the resolved price",
                )}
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
                label={t("pricing.override-discount", "Override discount %")}
                htmlFor="pricing-preview-override-discount"
                hint={
                  overrideDiscountPct.trim()
                    ? t(
                      "pricing.override-discount-pct-between-0-and-100",
                      "{overrideDiscountPct}% · Between 0 and 100",
                      { overrideDiscountPct: overrideDiscountPct.trim() },
                    )
                    : t(
                      "pricing.between-0-and-100-blank-applies-no",
                      "Between 0 and 100 · Blank applies no override discount",
                    )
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
              {resolve.isPending ? t("pricing.action-resolving", "Resolving…") : t("pricing.action-resolve", "Resolve")}
            </Button>
          </div>
          {resolveError ? (
            <div className="error-state" role="alert">
              {resolveError}
            </div>
          ) : null}
          {result ? (
            <div data-testid="pricing-preview-result">
              <dl>
                <div className="kv">
                  <dt>{t("common.source", "Source")}</dt>
                  <dd data-testid="pricing-preview-source">
                    {pricingSourceLabel(result.source)}
                  </dd>
                </div>
                {result.price_list_name ? (
                  <div className="kv">
                    <dt>{t("pricing.price-list", "Price list")}</dt>
                    <dd data-testid="pricing-preview-list-name">
                      {result.price_list_name}
                    </dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>{t("common.unit-price", "Unit price")}</dt>
                  <dd>{formatMoneyGBP(result.unit_price)}</dd>
                </div>
                <div className="kv">
                  <dt>{t("pricing.discount-2", "Discount")}</dt>
                  <dd>{`${result.discount_pct}%`}</dd>
                </div>
                <div className="kv">
                  <dt>{t("common.line-total", "Line total")}</dt>
                  <dd data-testid="pricing-preview-line-total">
                    {formatMoneyGBP(result.line_total)}
                  </dd>
                </div>
                {result.matched_min_qty ? (
                  <div className="kv">
                    <dt>{t("pricing.matched-break-min-qty", "Matched break (min qty)")}</dt>
                    <dd data-testid="pricing-preview-matched-break">
                      {result.matched_min_qty}
                    </dd>
                  </div>
                ) : null}
              </dl>
              {result.price_list_name ? (
                <p className="cell-sub" data-testid="pricing-preview-resolved-list">
                  {t("pricing.price-list-price-list-name-matched-min-qty", "Price list · {priceListName}{matchedMinQty}", { priceListName: result.price_list_name, matchedMinQty: result.matched_min_qty
                    ? ` · ${t(
                      "pricing.break-min-qty-matched-min-qty",
                      "Break min qty {matchedMinQty}",
                      { matchedMinQty: result.matched_min_qty },
                    )}`
                    : "" })}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </form>

      <EntityPicker
        open={picker === "product"}
        title={t("common.select-product", "Select product")}
        searchLabel={t("common.search-products", "Search products")}
        searchPlaceholder={t("common.search-sku-or-description", "Search SKU or description")}
        caption={t("pricing.products-that-can-be-priced", "Products that can be priced.")}
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={productPickerColumns}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? t(
              "pricing.the-product-catalogue-could-not-be-loaded",
              "The product catalogue could not be loaded.",
            )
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
        title={t("common.select-customer", "Select customer")}
        searchLabel={t("common.search-customers", "Search customers")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("pricing.customers-with-negotiated-prices", "Customers with negotiated prices.")}
        records={customersQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={customerPickerColumns}
        loading={customersQuery.isPending}
        error={
          customersQuery.isError
            ? t(
              "pricing.the-customer-catalogue-could-not-be-loaded",
              "The customer catalogue could not be loaded.",
            )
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
        title={t("pricing.select-header-price-list", "Select header price list")}
        searchLabel={t("pricing.search-price-lists", "Search price lists")}
        searchPlaceholder={t("common.search-name", "Search name")}
        caption={t("pricing.price-lists-that-can-headline-an-order", "Price lists that can headline an order.")}
        records={priceListsQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => row.name}
        columns={priceListPickerColumns}
        loading={priceListsQuery.isPending}
        error={
          priceListsQuery.isError
            ? t(
              "pricing.the-price-list-catalogue-could-not-be",
              "The price list catalogue could not be loaded.",
            )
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
