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

type SelectionMode = "INDIVIDUAL" | "CATEGORY" | "PRODUCT_TYPE";

export interface PriceListAddProductsDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (products: ProductRecord[]) => void;
  products: ProductRecord[];
  categories: ProductCategoryRecord[];
  productTypes: ProductTypeRecord[];
  existingProductIds: string[];
  loading?: boolean;
  error?: string | null;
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
  existingProductIds,
  loading = false,
  error = null,
}: PriceListAddProductsDialogProps) {
  const titleId = useId();
  const searchId = useId();
  const [mode, setMode] = useState<SelectionMode>("INDIVIDUAL");
  const [query, setQuery] = useState("");
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [selectedCategoryIds, setSelectedCategoryIds] = useState<string[]>([]);
  const [selectedTypeIds, setSelectedTypeIds] = useState<string[]>([]);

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
  const existingSet = useMemo(
    () => new Set(existingProductIds),
    [existingProductIds],
  );

  const candidateProducts = useMemo(() => {
    if (mode === "INDIVIDUAL") {
      const selected = new Set(selectedProductIds);
      return activeProducts.filter((product) => selected.has(product.id));
    }
    if (mode === "CATEGORY") {
      const selected = new Set(selectedCategoryIds);
      return activeProducts.filter((product) =>
        selected.has(product.category_id),
      );
    }
    const selected = new Set(selectedTypeIds);
    return activeProducts.filter((product) => selected.has(product.type_id));
  }, [
    activeProducts,
    mode,
    selectedCategoryIds,
    selectedProductIds,
    selectedTypeIds,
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
  const addableProducts = useMemo(
    () => uniqueCandidates.filter((product) => !existingSet.has(product.id)),
    [existingSet, uniqueCandidates],
  );
  const skippedProducts = useMemo(
    () => uniqueCandidates.filter((product) => existingSet.has(product.id)),
    [existingSet, uniqueCandidates],
  );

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
            (product) => product.category_id === category.id,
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
            (product) => product.type_id === productType.id,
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
      ? "Filter products"
      : mode === "CATEGORY"
        ? "Filter categories"
        : "Filter product types";
  const searchPlaceholder =
    mode === "INDIVIDUAL"
      ? "SEARCH SKU, DESCRIPTION, CATEGORY OR TYPE"
      : "SEARCH CODE OR NAME";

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
    !loading && !error && addableProducts.length > 0 && open;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby={titleId}
      className="picker price-list-add-dialog"
    >
      <div className="picker-head">
        <h2 id={titleId}>ADD PRODUCTS TO RANGE</h2>
        <span className="panel-meta">
          [ {String(addableProducts.length).padStart(2, "0")} TO ADD ]
        </span>
        <IconButton label="Close add products dialog" size="sm" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>

      <div className="price-list-add-toolbar">
        <SegmentedControl
          label="Product selection mode"
          options={[
            { value: "INDIVIDUAL", label: "INDIVIDUAL" },
            { value: "CATEGORY", label: "CATEGORY" },
            { value: "PRODUCT_TYPE", label: "PRODUCT TYPE" },
          ]}
          value={mode}
          onChange={(value) => {
            setMode(value as SelectionMode);
            setQuery("");
          }}
        />
        <div className="price-list-add-preview" data-testid="price-list-add-preview">
          <span data-testid="price-list-add-count">
            WILL ADD {addableProducts.length} PRODUCTS
          </span>
          <span data-testid="price-list-add-skipped">
            SKIPPED {skippedProducts.length} DUPLICATES
          </span>
        </div>
      </div>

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
          <div className="empty-state">LOADING PRODUCT CATALOGUE ...</div>
        ) : error ? (
          <div className="empty-state error-state" role="alert">
            [!] {error}
          </div>
        ) : mode === "INDIVIDUAL" ? (
          filteredProducts.length === 0 ? (
            <div className="empty-state">NO MATCHING PRODUCTS</div>
          ) : (
            <table className="data-table picker-table price-list-add-table">
              <caption className="sr-only">
                Active products with SKU, description, RRP and whether already
                in this range.
              </caption>
              <thead>
                <tr>
                  <th scope="col">ADD</th>
                  <th scope="col">SKU</th>
                  <th scope="col">PRODUCT</th>
                  <th scope="col" className="num">
                    RRP
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredProducts.map((product) => {
                  const alreadyInRange = existingSet.has(product.id);
                  return (
                    <tr key={product.id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selectedProductIds.includes(product.id)}
                          aria-label={`Select ${product.sku} ${product.description}`}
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
                        {alreadyInRange ? (
                          <span className="price-list-add-added">
                            {" "}
                            [ IN RANGE ]
                          </span>
                        ) : null}
                        <span className="cell-sub">
                          {" "}
                          {product.category_code} · {product.type_code}
                        </span>
                      </td>
                      <td className="num">
                        {formatMoneyGBP(product.retail_price)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )
        ) : mode === "CATEGORY" ? (
          categoryRows.length === 0 ? (
            <div className="empty-state">NO MATCHING CATEGORIES</div>
          ) : (
            <div className="price-list-choice-list">
              {categoryRows.map(({ category, productCount }) => (
                <label key={category.id} className="price-list-choice-row">
                  <input
                    type="checkbox"
                    checked={selectedCategoryIds.includes(category.id)}
                    aria-label={`Select category ${category.code} ${category.name}`}
                    onChange={(event) =>
                      toggleInList(
                        selectedCategoryIds,
                        category.id,
                        event.target.checked,
                        setSelectedCategoryIds,
                      )
                    }
                  />
                  <span className="price-list-choice-text">
                    <span>
                      {category.code} · {category.name}
                    </span>
                    <span className="cell-sub">
                      {productCount} ACTIVE PRODUCT
                      {productCount === 1 ? "" : "S"}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )
        ) : productTypeRows.length === 0 ? (
          <div className="empty-state">NO MATCHING PRODUCT TYPES</div>
        ) : (
          <div className="price-list-choice-list">
            {productTypeRows.map(({ productType, productCount }) => (
              <label key={productType.id} className="price-list-choice-row">
                <input
                  type="checkbox"
                  checked={selectedTypeIds.includes(productType.id)}
                  aria-label={`Select product type ${productType.code} ${productType.name}`}
                  onChange={(event) =>
                    toggleInList(
                      selectedTypeIds,
                      productType.id,
                      event.target.checked,
                      setSelectedTypeIds,
                    )
                  }
                />
                <span className="price-list-choice-text">
                  <span>
                    {productType.code} · {productType.name}
                  </span>
                  <span className="cell-sub">
                    {productCount} ACTIVE PRODUCT
                    {productCount === 1 ? "" : "S"}
                  </span>
                </span>
              </label>
            ))}
          </div>
        )}
      </div>

      <div className="dialog-foot">
        <Button onClick={onClose}>[ CANCEL ]</Button>
        <Button
          variant="primary"
          data-testid="price-list-add-confirm"
          disabled={!canConfirm}
          onClick={() => onConfirm(addableProducts)}
        >
          [ ADD {addableProducts.length} PRODUCTS ]
        </Button>
      </div>
    </Dialog>
  );
}
