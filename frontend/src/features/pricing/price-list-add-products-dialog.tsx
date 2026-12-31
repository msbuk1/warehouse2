import { useId, useMemo, useState } from "react";
import { Search, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { formatMoneyGBP } from "@/features/ledger/format";
import type {
  ProductCategoryRecord,
  ProductRecord,
  ProductTypeRecord,
} from "@/lib/api/catalog";
import { t, tn } from "@/lib/labels";

type SelectionMode = "INDIVIDUAL" | "CATEGORY" | "PRODUCT_TYPE";

export interface PriceListAddProductsDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (products: ProductRecord[]) => void;
  products: ProductRecord[];
  categories: ProductCategoryRecord[];
  productTypes: ProductTypeRecord[];
  loading?: boolean;
  error?: string | null;
  busy?: boolean;
  submitError?: string | null;
}

/**
 * Bulk product picker for one effective range: individual searchable
 * multi-select, multi-select categories, or multi-select product types.
 * Existing range products are skipped and counted in the preview.
 */
export function PriceListAddProductsDialog({
  open,
  onClose,
  onConfirm,
  products,
  categories,
  productTypes,
  loading = false,
  error = null,
  busy = false,
  submitError = null,
}: PriceListAddProductsDialogProps) {
  const titleId = useId();
  const searchId = useId();
  const [mode, setMode] = useState<SelectionMode>("INDIVIDUAL");
  const [query, setQuery] = useState("");
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [selectedCategoryCodes, setSelectedCategoryCodes] = useState<string[]>([]);
  const [selectedTypeCodes, setSelectedTypeCodes] = useState<string[]>([]);

  const close = () => {
    if (!busy) {
      onClose();
    }
  };

  const activeProducts = useMemo(
    () => products.filter((product) => product.is_active),
    [products],
  );
  const activeCategories = useMemo(
    () => categories.filter((category) => category.is_active),
    [categories],
  );
  const activeProductTypes = useMemo(
    () => productTypes.filter((productType) => productType.is_active),
    [productTypes],
  );

  const candidateProducts = useMemo(() => {
    if (mode === "INDIVIDUAL") {
      const selected = new Set(selectedProductIds);
      return activeProducts.filter((product) => selected.has(product.id));
    }
    if (mode === "CATEGORY") {
      const selected = new Set(selectedCategoryCodes);
      return activeProducts.filter((product) =>
        selected.has(product.category_code),
      );
    }
    const selected = new Set(selectedTypeCodes);
    return activeProducts.filter((product) => selected.has(product.type_code));
  }, [
    activeProducts,
    mode,
    selectedCategoryCodes,
    selectedProductIds,
    selectedTypeCodes,
  ]);

  const uniqueCandidates = useMemo(() => {
    const byId = new Map<string, ProductRecord>();
    for (const product of candidateProducts) {
      if (!byId.has(product.id)) {
        byId.set(product.id, product);
      }
    }
    return [...byId.values()];
  }, [candidateProducts]);
  const addableProducts = uniqueCandidates;

  const needle = query.trim().toLowerCase();
  const filteredProducts = useMemo(() => {
    if (!needle) {
      return activeProducts;
    }
    return activeProducts.filter((product) =>
      [
        product.sku,
        product.description,
        product.category_code,
        product.category_name,
        product.type_code,
        product.type_name,
      ]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    );
  }, [activeProducts, needle]);

  const categoryRows = useMemo(
    () =>
      activeCategories
        .map((category) => ({
          category,
          productCount: activeProducts.filter(
            (product) => product.category_code === category.code,
          ).length,
        }))
        .filter(({ category }) =>
          !needle
            ? true
            : `${category.code} ${category.name} ${category.description ?? ""}`
                .toLowerCase()
                .includes(needle),
        ),
    [activeCategories, activeProducts, needle],
  );

  const productTypeRows = useMemo(
    () =>
      activeProductTypes
        .map((productType) => ({
          productType,
          productCount: activeProducts.filter(
            (product) => product.type_code === productType.code,
          ).length,
        }))
        .filter(({ productType }) =>
          !needle
            ? true
            : `${productType.code} ${productType.name}`
                .toLowerCase()
                .includes(needle),
        ),
    [activeProductTypes, activeProducts, needle],
  );

  const searchLabel =
    mode === "INDIVIDUAL"
      ? t("pricing.filter-products", "Filter products")
      : mode === "CATEGORY"
        ? t("pricing.filter-categories", "Filter categories")
        : t("pricing.filter-product-types", "Filter product types");
  const searchPlaceholder =
    mode === "INDIVIDUAL"
      ? t(
        "pricing.search-sku-description-category-or-type",
        "Search SKU, description, category or type",
      )
      : t("common.search-code-or-name", "Search code or name");

  const toggleInList = (
    values: string[],
    value: string,
    checked: boolean,
    setter: (next: string[]) => void,
  ) => {
    if (checked) {
      if (!values.includes(value)) {
        setter([...values, value]);
      }
      return;
    }
    setter(values.filter((item) => item !== value));
  };

  const canConfirm =
    !loading && !error && !busy && addableProducts.length > 0 && open;

  return (
    <Dialog
      open={open}
      onClose={close}
      aria-labelledby={titleId}
      className="picker price-list-add-dialog"
    >
      <div className="picker-head">
        <h2 id={titleId}>{t("pricing.add-products-to-range", "Add products to range")}</h2>
        <span className="panel-meta">
          {t(
            "pricing.count-to-add",
            "{count} to add",
            { count: String(addableProducts.length).padStart(2, "0") },
          )}
        </span>
        <IconButton
          label={t("pricing.close-add-products-dialog", "Close add products dialog")}
          size="sm"
          disabled={busy}
          onClick={close}
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>

      <div className="price-list-add-toolbar">
        <SegmentedControl
          label={t("pricing.product-selection-mode", "Product selection mode")}
          options={[
            { value: "INDIVIDUAL", label: t("pricing.individual", "Individual") },
            { value: "CATEGORY", label: t("common.category", "Category") },
            { value: "PRODUCT_TYPE", label: t("pricing.product-type", "Product type") },
          ]}
          value={mode}
          onChange={(value) => {
            setMode(value as SelectionMode);
            setQuery("");
          }}
        />
        <div className="price-list-add-preview" data-testid="price-list-add-preview">
          <span data-testid="price-list-add-count">
            {t(
              "pricing.will-add-addable-products-products",
              "Will add {addableProducts} products",
              { addableProducts: addableProducts.length },
            )}
          </span>
        </div>
      </div>

      {submitError ? (
        <div className="price-list-add-error">
          <div
            className="error-state"
            role="alert"
            data-testid="price-list-add-error"
          >
            {submitError}
          </div>
        </div>
      ) : null}

      <div className="picker-search">
        <label className="sr-only" htmlFor={searchId}>
          {searchLabel}
        </label>
        <span className="search-lead" aria-hidden="true">
          <Search />
        </span>
        <Input
          id={searchId}
          type="search"
          aria-label={searchLabel}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={searchPlaceholder}
          autoComplete="off"
          autoFocus
        />
      </div>

      <div className="picker-scroll">
        {loading ? (
          <div className="empty-state">{t("pricing.loading-product-catalogue", "Loading product catalogue…")}</div>
        ) : error ? (
          <div className="empty-state error-state" role="alert">
            {error}
          </div>
        ) : mode === "INDIVIDUAL" ? (
          filteredProducts.length === 0 ? (
            <div className="empty-state">{t("pricing.no-matching-products", "No matching products")}</div>
          ) : (
            <table className="data-table picker-table price-list-add-table">
              <caption className="sr-only">
                {t(
                  "pricing.active-products-with-sku-description-rrp-and",
                  "Active products with SKU, description, RRP and whether already in this range.",
                )}
              </caption>
              <thead>
                <tr>
                  <th scope="col">{t("pricing.add", "Add")}</th>
                  <th scope="col">{t("common.sku", "SKU")}</th>
                  <th scope="col">{t("common.product", "Product")}</th>
                  <th scope="col" className="num">
                    {t("pricing.rrp", "RRP")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredProducts.map((product) => (
                  <tr key={product.id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selectedProductIds.includes(product.id)}
                        aria-label={t(
                          "pricing.select-sku-description",
                          "Select {sku} {description}",
                          { sku: product.sku, description: product.description },
                        )}
                        onChange={(event) =>
                          toggleInList(
                            selectedProductIds,
                            product.id,
                            event.target.checked,
                            setSelectedProductIds,
                          )
                        }
                      />
                    </td>
                    <td>
                      <span className="sku">{product.sku}</span>
                    </td>
                    <td className="price-list-add-product">
                      <span>{product.description}</span>
                      <span className="cell-sub">
                        {" "}
                        {product.category_code} · {product.type_code}
                      </span>
                    </td>
                    <td className="num">
                      {formatMoneyGBP(product.retail_price)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : mode === "CATEGORY" ? (
          categoryRows.length === 0 ? (
            <div className="empty-state">{t("pricing.no-matching-categories", "No matching categories")}</div>
          ) : (
            <div className="price-list-choice-list">
              {categoryRows.map(({ category, productCount }) => (
                <label key={category.code} className="price-list-choice-row">
                  <input
                    type="checkbox"
                    checked={selectedCategoryCodes.includes(category.code)}
                    aria-label={t(
                      "pricing.select-category-category-category2",
                      "Select category {category} {category2}",
                      { category: category.code, category2: category.name },
                    )}
                    onChange={(event) =>
                      toggleInList(
                        selectedCategoryCodes,
                        category.code,
                        event.target.checked,
                        setSelectedCategoryCodes,
                      )
                    }
                  />
                  <span className="price-list-choice-text">
                    <span>
                      {category.code} · {category.name}
                    </span>
                    <span className="cell-sub">
                      {tn("pricing.count-active-products", productCount, { one: "{count} active product", other: "{count} active products" })}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )
        ) : productTypeRows.length === 0 ? (
          <div className="empty-state">{t("pricing.no-matching-product-types", "No matching product types")}</div>
        ) : (
          <div className="price-list-choice-list">
            {productTypeRows.map(({ productType, productCount }) => (
              <label key={productType.code} className="price-list-choice-row">
                <input
                  type="checkbox"
                  checked={selectedTypeCodes.includes(productType.code)}
                  aria-label={t(
                    "pricing.select-product-type-product-type-product-type2",
                    "Select product type {productType} {productType2}",
                    { productType: productType.code, productType2: productType.name },
                  )}
                  onChange={(event) =>
                    toggleInList(
                      selectedTypeCodes,
                      productType.code,
                      event.target.checked,
                      setSelectedTypeCodes,
                    )
                  }
                />
                <span className="price-list-choice-text">
                  <span>
                    {productType.code} · {productType.name}
                  </span>
                  <span className="cell-sub">
                    {tn("pricing.count-active-products", productCount, { one: "{count} active product", other: "{count} active products" })}
                  </span>
                </span>
              </label>
            ))}
          </div>
        )}
      </div>

      <div className="dialog-foot">
        <Button onClick={close} disabled={busy}>
          {t("common.action-cancel", "Cancel")}
        </Button>
        <Button
          variant="primary"
          data-testid="price-list-add-confirm"
          disabled={!canConfirm}
          onClick={() => onConfirm(addableProducts)}
        >
          {busy ? t("common.action-adding", "Adding…") : t(
            "pricing.add-addable-products-products",
            "Add {addableProducts} products",
            { addableProducts: addableProducts.length },
          )}
        </Button>
      </div>
    </Dialog>
  );
}
