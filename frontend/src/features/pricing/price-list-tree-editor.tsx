import { useMemo, useRef, useState } from "react";
import type { FieldErrors } from "react-hook-form";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatMoneyGBP } from "@/features/ledger/format";
import type {
  ProductCategoryRecord,
  ProductRecord,
  ProductTypeRecord,
} from "@/lib/api/catalog";
import { PriceListAddProductsDialog } from "./price-list-add-products-dialog";
import type {
  PriceListBreakFormValue,
  PriceListFormValues,
  PriceListProductFormValue,
  PriceListRangeFormValue,
} from "./schemas";

interface BreakFieldError {
  minQty?: { message?: string };
  unitPrice?: { message?: string };
}

interface ProductFieldError {
  productId?: { message?: string };
  unitPrice?: { message?: string };
  breaks?: BreakFieldError[];
}

interface RangeFieldError {
  validFrom?: { message?: string };
  validTo?: { message?: string };
  products?: ProductFieldError[];
}

export interface PriceListTreeEditorProps {
  value: PriceListRangeFormValue[];
  onChange: (next: PriceListRangeFormValue[]) => void;
  errors?: FieldErrors<PriceListFormValues>;
  disabled?: boolean;
  idPrefix: string;
  products: ProductRecord[];
  categories: ProductCategoryRecord[];
  productTypes: ProductTypeRecord[];
  catalogsLoading?: boolean;
  catalogsError?: string | null;
}

/**
 * Shared hierarchy editor for general price lists and customer price
 * structures: effective ranges -> products (base price min qty 1) ->
 * optional quantity breaks. Dates live only on the range.
 */
export function PriceListTreeEditor({
  value,
  onChange,
  errors,
  disabled = false,
  idPrefix,
  products,
  categories,
  productTypes,
  catalogsLoading = false,
  catalogsError = null,
}: PriceListTreeEditorProps) {
  const keyRef = useRef(0);
  const [pickerRangeKey, setPickerRangeKey] = useState<string | null>(null);
  const makeKey = (prefix: string) => {
    keyRef.current += 1;
    return `${prefix}-${keyRef.current}`;
  };
  const productById = useMemo(
    () => new Map(products.map((product) => [product.id, product])),
    [products],
  );
  const rangeErrors =
    (errors?.ranges as unknown as RangeFieldError[] | undefined) ?? [];

  const addRange = () => {
    onChange([
      ...value,
      { key: makeKey("range"), validFrom: "", validTo: "", products: [] },
    ]);
  };

  const updateRange = (
    rangeIndex: number,
    patch: Partial<PriceListRangeFormValue>,
  ) => {
    onChange(
      value.map((range, index) =>
        index === rangeIndex ? { ...range, ...patch } : range,
      ),
    );
  };

  const removeRange = (rangeIndex: number) => {
    onChange(value.filter((_, index) => index !== rangeIndex));
  };

  const updateProduct = (
    rangeIndex: number,
    productIndex: number,
    patch: Partial<PriceListProductFormValue>,
  ) => {
    onChange(
      value.map((range, rIndex) =>
        rIndex !== rangeIndex
          ? range
          : {
              ...range,
              products: range.products.map((product, pIndex) =>
                pIndex === productIndex ? { ...product, ...patch } : product,
              ),
            },
      ),
    );
  };

  const removeProduct = (rangeIndex: number, productIndex: number) => {
    onChange(
      value.map((range, rIndex) =>
        rIndex !== rangeIndex
          ? range
          : {
              ...range,
              products: range.products.filter(
                (_, pIndex) => pIndex !== productIndex,
              ),
            },
      ),
    );
  };

  const addBreak = (rangeIndex: number, productIndex: number) => {
    onChange(
      value.map((range, rIndex) =>
        rIndex !== rangeIndex
          ? range
          : {
              ...range,
              products: range.products.map((product, pIndex) =>
                pIndex === productIndex
                  ? {
                      ...product,
                      breaks: [
                        ...product.breaks,
                        {
                          key: makeKey("break"),
                          minQty: "",
                          unitPrice: "",
                        },
                      ],
                    }
                  : product,
              ),
            },
      ),
    );
  };

  const updateBreak = (
    rangeIndex: number,
    productIndex: number,
    breakIndex: number,
    patch: Partial<PriceListBreakFormValue>,
  ) => {
    onChange(
      value.map((range, rIndex) =>
        rIndex !== rangeIndex
          ? range
          : {
              ...range,
              products: range.products.map((product, pIndex) =>
                pIndex !== productIndex
                  ? product
                  : {
                      ...product,
                      breaks: product.breaks.map((breakRow, bIndex) =>
                        bIndex === breakIndex
                          ? { ...breakRow, ...patch }
                          : breakRow,
                      ),
                    },
              ),
            },
      ),
    );
  };

  const removeBreak = (
    rangeIndex: number,
    productIndex: number,
    breakIndex: number,
  ) => {
    onChange(
      value.map((range, rIndex) =>
        rIndex !== rangeIndex
          ? range
          : {
              ...range,
              products: range.products.map((product, pIndex) =>
                pIndex !== productIndex
                  ? product
                  : {
                      ...product,
                      breaks: product.breaks.filter(
                        (_, bIndex) => bIndex !== breakIndex,
                      ),
                    },
              ),
            },
      ),
    );
  };

  const addProductsToRange = (
    rangeKey: string,
    selected: ProductRecord[],
  ) => {
    onChange(
      value.map((range) => {
        if (range.key !== rangeKey) {
          return range;
        }
        const existing = new Set(
          range.products.map((product) => product.productId),
        );
        const newRows: PriceListProductFormValue[] = selected
          .filter((product) => product.is_active && !existing.has(product.id))
          .map((product) => {
            const rrp = product.retail_price ?? "";
            return {
              key: makeKey("product"),
              productId: product.id,
              productCode: product.sku,
              productName: product.description,
              productRrp: rrp,
              unitPrice: rrp.trim() || "0.0000",
              breaks: [],
            };
          });
        return { ...range, products: [...range.products, ...newRows] };
      }),
    );
    setPickerRangeKey(null);
  };

  const pickerRange = pickerRangeKey
    ? (value.find((range) => range.key === pickerRangeKey) ?? null)
    : null;

  return (
    <div className="price-list-tree" data-testid="price-list-tree">
      <div className="price-list-tree-head">
        <p className="cell-sub">
          EFFECTIVE DATES LIVE ON EACH RANGE; PRODUCTS AND QUANTITY BREAKS
          INHERIT THE RANGE DATES. BASE PRICE APPLIES AT MIN QTY 1.
        </p>
        <Button
          type="button"
          data-testid="price-list-add-range"
          disabled={disabled}
          onClick={addRange}
        >
          [ ADD RANGE ]
        </Button>
      </div>

      {value.length === 0 ? (
        <div className="empty-state" data-testid="price-list-tree-empty">
          <strong>NO EFFECTIVE RANGES</strong>
          ADD A RANGE TO PRICE PRODUCTS. SAVING WITH NO RANGES KEEPS THE PRICE
          LIST EMPTY.
        </div>
      ) : (
        value.map((range, rangeIndex) => {
          const rangeError = rangeErrors[rangeIndex];
          return (
            <section
              key={range.key}
              className="price-list-range"
              data-testid={`price-list-range-${rangeIndex}`}
              aria-labelledby={`${idPrefix}-range-${rangeIndex}-title`}
            >
              <div className="price-list-range-head">
                <div className="price-list-range-title">
                  <span className="ordinal">
                    {String(rangeIndex + 1).padStart(2, "0")}
                  </span>
                  <h3 id={`${idPrefix}-range-${rangeIndex}-title`}>
                    RANGE {rangeIndex + 1}
                  </h3>
                  <span className="panel-meta">
                    {range.products.length} PRODUCT
                    {range.products.length === 1 ? "" : "S"}
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={disabled}
                  aria-label={`Remove range ${rangeIndex + 1}`}
                  data-testid={`price-list-range-${rangeIndex}-remove`}
                  onClick={() => removeRange(rangeIndex)}
                >
                  [ REMOVE RANGE ]
                </Button>
              </div>

              <div className="price-list-range-meta">
                <div className="price-list-range-dates">
                  <div className="price-list-inline-field">
                    <label
                      className="mini-label"
                      htmlFor={`${idPrefix}-range-${rangeIndex}-valid-from`}
                    >
                      VALID FROM
                    </label>
                    <Input
                      id={`${idPrefix}-range-${rangeIndex}-valid-from`}
                      type="date"
                      aria-label={`Valid from for range ${rangeIndex + 1}`}
                      data-testid={`price-list-range-${rangeIndex}-valid-from`}
                      value={range.validFrom}
                      disabled={disabled}
                      aria-invalid={
                        rangeError?.validFrom?.message ? true : undefined
                      }
                      onChange={(event) =>
                        updateRange(rangeIndex, {
                          validFrom: event.target.value,
                        })
                      }
                    />
                    {rangeError?.validFrom?.message ? (
                      <p className="field-error">
                        [!] {rangeError.validFrom.message}
                      </p>
                    ) : null}
                  </div>
                  <div className="price-list-inline-field">
                    <label
                      className="mini-label"
                      htmlFor={`${idPrefix}-range-${rangeIndex}-valid-to`}
                    >
                      VALID TO
                    </label>
                    <Input
                      id={`${idPrefix}-range-${rangeIndex}-valid-to`}
                      type="date"
                      aria-label={`Valid to for range ${rangeIndex + 1}`}
                      data-testid={`price-list-range-${rangeIndex}-valid-to`}
                      value={range.validTo}
                      disabled={disabled}
                      aria-invalid={
                        rangeError?.validTo?.message ? true : undefined
                      }
                      onChange={(event) =>
                        updateRange(rangeIndex, {
                          validTo: event.target.value,
                        })
                      }
                    />
                    {rangeError?.validTo?.message ? (
                      <p className="field-error">
                        [!] {rangeError.validTo.message}
                      </p>
                    ) : null}
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={disabled}
                  aria-label={`Add products to range ${rangeIndex + 1}`}
                  data-testid={`price-list-range-${rangeIndex}-add-products`}
                  onClick={() => setPickerRangeKey(range.key)}
                >
                  [ ADD PRODUCTS ]
                </Button>
              </div>

              {range.products.length === 0 ? (
                <div
                  className="empty-state price-list-range-empty"
                  data-testid={`price-list-range-${rangeIndex}-empty`}
                >
                  NO PRODUCTS IN THIS RANGE. USE [ ADD PRODUCTS ] TO ADD THEM
                  FROM THE PRODUCT MASTER.
                </div>
              ) : (
                <div className="price-list-products">
                  <div className="price-list-products-head" aria-hidden="true">
                    <span>SKU</span>
                    <span>PRODUCT</span>
                    <span>RRP</span>
                    <span>BASE (MIN QTY 1)</span>
                    <span>ACTION</span>
                  </div>
                  {range.products.map((product, productIndex) => {
                    const productError = rangeError?.products?.[productIndex];
                    const master = productById.get(product.productId);
                    const sku =
                      master?.sku || product.productCode || "—";
                    const name =
                      master?.description || product.productName || "PRODUCT";
                    const rrp =
                      master?.retail_price ?? product.productRrp;
                    return (
                      <div
                        key={product.key}
                        className="price-list-product"
                        data-testid={`price-list-product-${rangeIndex}-${productIndex}`}
                      >
                        <div className="price-list-product-row">
                          <span className="sku price-list-sku">{sku}</span>
                          <span className="price-list-product-name">{name}</span>
                          <span className="price-list-rrp">
                            {rrp && rrp.trim() ? formatMoneyGBP(rrp) : "—"}
                          </span>
                          <div className="price-list-base">
                            <label
                              className="mini-label"
                              htmlFor={`${idPrefix}-range-${rangeIndex}-product-${productIndex}-base`}
                            >
                              BASE (MIN QTY 1)
                            </label>
                            <Input
                              id={`${idPrefix}-range-${rangeIndex}-product-${productIndex}-base`}
                              inputMode="decimal"
                              autoComplete="off"
                              style={{ textAlign: "right" }}
                              aria-label={`Base price for ${sku}`}
                              data-testid={`price-list-product-${rangeIndex}-${productIndex}-base-price`}
                              value={product.unitPrice}
                              disabled={disabled}
                              aria-invalid={
                                productError?.unitPrice?.message
                                  ? true
                                  : undefined
                              }
                              onChange={(event) =>
                                updateProduct(rangeIndex, productIndex, {
                                  unitPrice: event.target.value,
                                })
                              }
                            />
                            {productError?.unitPrice?.message ? (
                              <p className="field-error">
                                [!] {productError.unitPrice.message}
                              </p>
                            ) : productError?.productId?.message ? (
                              <p className="field-error">
                                [!] {productError.productId.message}
                              </p>
                            ) : null}
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            className="price-list-product-remove"
                            disabled={disabled}
                            aria-label={`Remove ${sku} from range ${rangeIndex + 1}`}
                            data-testid={`price-list-product-${rangeIndex}-${productIndex}-remove`}
                            onClick={() =>
                              removeProduct(rangeIndex, productIndex)
                            }
                          >
                            [ REMOVE ]
                          </Button>
                        </div>

                        <div className="price-list-breaks">
                          <div className="price-list-breaks-head">
                            <span className="mini-label">QUANTITY BREAKS</span>
                            <Button
                              type="button"
                              size="sm"
                              disabled={disabled}
                              aria-label={`Add break for ${sku}`}
                              data-testid={`price-list-product-${rangeIndex}-${productIndex}-add-break`}
                              onClick={() =>
                                addBreak(rangeIndex, productIndex)
                              }
                            >
                              [ ADD BREAK ]
                            </Button>
                          </div>
                          {product.breaks.length === 0 ? (
                            <p className="cell-sub">
                              NO QUANTITY BREAKS · THE BASE PRICE APPLIES FOR
                              ALL QUANTITIES.
                            </p>
                          ) : (
                            <div className="price-list-break-list">
                              {product.breaks.map((breakRow, breakIndex) => {
                                const breakError =
                                  productError?.breaks?.[breakIndex];
                                return (
                                  <div
                                    key={breakRow.key}
                                    className="price-list-break-row"
                                    data-testid={`price-list-product-${rangeIndex}-${productIndex}-break-${breakIndex}`}
                                  >
                                    <div className="price-list-break-field">
                                      <label
                                        className="mini-label"
                                        htmlFor={`${idPrefix}-range-${rangeIndex}-product-${productIndex}-break-${breakIndex}-min-qty`}
                                      >
                                        MIN QTY (&gt;1)
                                      </label>
                                      <Input
                                        id={`${idPrefix}-range-${rangeIndex}-product-${productIndex}-break-${breakIndex}-min-qty`}
                                        inputMode="decimal"
                                        autoComplete="off"
                                        aria-label={`Minimum quantity for ${sku} break ${breakIndex + 1}`}
                                        data-testid={`price-list-product-${rangeIndex}-${productIndex}-break-${breakIndex}-min-qty`}
                                        value={breakRow.minQty}
                                        disabled={disabled}
                                        aria-invalid={
                                          breakError?.minQty?.message
                                            ? true
                                            : undefined
                                        }
                                        onChange={(event) =>
                                          updateBreak(
                                            rangeIndex,
                                            productIndex,
                                            breakIndex,
                                            { minQty: event.target.value },
                                          )
                                        }
                                      />
                                      {breakError?.minQty?.message ? (
                                        <p className="field-error">
                                          [!] {breakError.minQty.message}
                                        </p>
                                      ) : null}
                                    </div>
                                    <div className="price-list-break-field">
                                      <label
                                        className="mini-label"
                                        htmlFor={`${idPrefix}-range-${rangeIndex}-product-${productIndex}-break-${breakIndex}-unit-price`}
                                      >
                                        UNIT PRICE
                                      </label>
                                      <Input
                                        id={`${idPrefix}-range-${rangeIndex}-product-${productIndex}-break-${breakIndex}-unit-price`}
                                        inputMode="decimal"
                                        autoComplete="off"
                                        style={{ textAlign: "right" }}
                                        aria-label={`Unit price for ${sku} break ${breakIndex + 1}`}
                                        data-testid={`price-list-product-${rangeIndex}-${productIndex}-break-${breakIndex}-unit-price`}
                                        value={breakRow.unitPrice}
                                        disabled={disabled}
                                        aria-invalid={
                                          breakError?.unitPrice?.message
                                            ? true
                                            : undefined
                                        }
                                        onChange={(event) =>
                                          updateBreak(
                                            rangeIndex,
                                            productIndex,
                                            breakIndex,
                                            { unitPrice: event.target.value },
                                          )
                                        }
                                      />
                                      {breakError?.unitPrice?.message ? (
                                        <p className="field-error">
                                          [!] {breakError.unitPrice.message}
                                        </p>
                                      ) : null}
                                    </div>
                                    <Button
                                      type="button"
                                      size="sm"
                                      disabled={disabled}
                                      aria-label={`Remove break ${breakIndex + 1} for ${sku}`}
                                      data-testid={`price-list-product-${rangeIndex}-${productIndex}-break-${breakIndex}-remove`}
                                      onClick={() =>
                                        removeBreak(
                                          rangeIndex,
                                          productIndex,
                                          breakIndex,
                                        )
                                      }
                                    >
                                      [ REMOVE ]
                                    </Button>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })
      )}

      {pickerRange ? (
        <PriceListAddProductsDialog
          key={pickerRange.key}
          open
          onClose={() => setPickerRangeKey(null)}
          onConfirm={(selected) =>
            addProductsToRange(pickerRange.key, selected)
          }
          products={products}
          categories={categories}
          productTypes={productTypes}
          existingProductIds={pickerRange.products.map(
            (product) => product.productId,
          )}
          loading={catalogsLoading}
          error={catalogsError}
        />
      ) : null}
    </div>
  );
}
