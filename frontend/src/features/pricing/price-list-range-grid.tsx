import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { useToast } from "@/components/ui/toast";
import {
  decimalEquals,
  formatMoneyGBP,
  normalizeDecimalText,
} from "@/features/ledger/format";
import {
  priceListRangeBreakCount,
  priceListRangeProductCount,
  removePriceListRangeProduct,
  updatePriceListRangeProduct,
  updatePriceListRangeProductBreaks,
  type PageEnvelope,
  type PriceListBreakInput,
  type PriceListProductOut,
} from "./api";
import { apiErrorMessage } from "./errors";
import { PriceListBreaksDialog } from "./price-list-breaks-dialog";
import {
  adoptPriceListVersion,
  currentPriceListEtag,
  patchCachedRange,
  pricingKeys,
  rangeProductsQueryOptions,
  updateCachedProductRow,
} from "./queries";
import { nonNegativeDecimalField } from "./schemas";

const PAGE_SIZE = 20;
const validateBasePrice = nonNegativeDecimalField("Base price");

interface BasePriceCellProps {
  row: PriceListProductOut;
  canEdit: boolean;
  saving: boolean;
  error?: string;
  onSave: (unitPrice: string) => void;
}

function BasePriceCell({
  row,
  canEdit,
  saving,
  error,
  onSave,
}: BasePriceCellProps) {
  const sku = row.product_code ?? "product";
  const [value, setValue] = useState(row.unit_price);
  const [localError, setLocalError] = useState<string | null>(null);
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) {
      setValue(row.unit_price);
    }
  }, [row.unit_price]);

  if (!canEdit) {
    return (
      <span className="price-grid-value">{formatMoneyGBP(row.unit_price)}</span>
    );
  }

  const commit = () => {
    focusedRef.current = false;
    const text = value.trim();
    const parsed = validateBasePrice.safeParse(text);
    if (!parsed.success) {
      setLocalError(parsed.error.issues[0]?.message ?? "Base price is invalid.");
      return;
    }
    setLocalError(null);
    const normalized = normalizeDecimalText(text);
    if (decimalEquals(normalized, row.unit_price)) {
      setValue(row.unit_price);
      return;
    }
    onSave(normalized);
  };

  return (
    <span className="price-grid-base-cell">
      <Input
        className="price-grid-input"
        aria-label={`Base price for ${sku}`}
        inputMode="decimal"
        autoComplete="off"
        style={{ textAlign: "right" }}
        data-testid={`price-list-product-${row.id}-base-price`}
        value={value}
        disabled={saving}
        aria-invalid={localError || error ? true : undefined}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onChange={(event) => {
          setValue(event.target.value);
          setLocalError(null);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      />
      {saving ? <span className="cell-sub">Saving…</span> : null}
      {localError || error ? (
        <span className="field-error" role="alert">
          {localError ?? error}
        </span>
      ) : null}
    </span>
  );
}

export interface PriceListRangeGridProps {
  priceListId: string;
  rangeId: string;
  rangeIndex: number;
  rangeLabel: string;
  canEdit: boolean;
}

/**
 * Workable range grid (issue #50): server-paged and server-searched product
 * rows for one effective range, with inline cell editing for the base price
 * and quantity breaks in a pop-out modal.
 */
export function PriceListRangeGrid({
  priceListId,
  rangeId,
  rangeIndex,
  rangeLabel,
  canEdit,
}: PriceListRangeGridProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const searchId = useId();
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [priceErrors, setPriceErrors] = useState<Record<string, string>>({});
  const [breaksProduct, setBreaksProduct] =
    useState<PriceListProductOut | null>(null);
  const [breaksError, setBreaksError] = useState<string | null>(null);
  const [removingRow, setRemovingRow] = useState<PriceListProductOut | null>(
    null,
  );
  const [removeError, setRemoveError] = useState<string | null>(null);

  const query = useQuery(
    rangeProductsQueryOptions(priceListId, rangeId, {
      page,
      pageSize: PAGE_SIZE,
      search: appliedSearch || undefined,
    }),
  );

  const savePrice = useMutation({
    mutationFn: ({
      row,
      unitPrice,
    }: {
      row: PriceListProductOut;
      unitPrice: string;
    }) =>
      updatePriceListRangeProduct(
        priceListId,
        rangeId,
        row.id,
        { unit_price: unitPrice },
        currentPriceListEtag(queryClient, priceListId),
      ),
    onSuccess: (result, variables) => {
      adoptPriceListVersion(queryClient, priceListId, result.etag);
      updateCachedProductRow(queryClient, priceListId, rangeId, result.data);
      setPriceErrors((previous) => {
        if (!previous[variables.row.id]) {
          return previous;
        }
        const next = { ...previous };
        delete next[variables.row.id];
        return next;
      });
    },
    onError: (error, variables) => {
      setPriceErrors((previous) => ({
        ...previous,
        [variables.row.id]: apiErrorMessage(
          error,
          "The base price could not be saved.",
        ),
      }));
    },
  });

  const saveBreaks = useMutation({
    mutationFn: ({
      product,
      breaks,
    }: {
      product: PriceListProductOut;
      breaks: PriceListBreakInput[];
    }) =>
      updatePriceListRangeProductBreaks(
        priceListId,
        rangeId,
        product.id,
        { breaks },
        currentPriceListEtag(queryClient, priceListId),
      ),
    onSuccess: (result, variables) => {
      adoptPriceListVersion(queryClient, priceListId, result.etag);
      const updated = result.data;
      updateCachedProductRow(queryClient, priceListId, rangeId, updated);
      const breakDelta = updated.breaks.length - variables.product.breaks.length;
      patchCachedRange(queryClient, priceListId, rangeId, (range) => ({
        ...range,
        break_count: Math.max(0, priceListRangeBreakCount(range) + breakDelta),
      }));
      setBreaksError(null);
      setBreaksProduct(null);
      showToast("Quantity breaks saved.");
    },
    onError: (error) => {
      setBreaksError(
        apiErrorMessage(error, "The quantity breaks could not be saved."),
      );
    },
  });

  const removeProduct = useMutation({
    mutationFn: (row: PriceListProductOut) =>
      removePriceListRangeProduct(
        priceListId,
        rangeId,
        row.id,
        currentPriceListEtag(queryClient, priceListId),
      ),
    onSuccess: (result, row) => {
      adoptPriceListVersion(queryClient, priceListId, result.etag);
      patchCachedRange(queryClient, priceListId, rangeId, (range) => ({
        ...range,
        product_count: Math.max(
          0,
          priceListRangeProductCount(range) - 1,
        ),
        break_count: Math.max(
          0,
          priceListRangeBreakCount(range) - row.breaks.length,
        ),
      }));
      queryClient.setQueriesData<PageEnvelope<PriceListProductOut>>(
        { queryKey: pricingKeys.rangeProductsPrefix(priceListId, rangeId) },
        (old) => {
          if (!old) {
            return old;
          }
          return {
            ...old,
            data: old.data.filter((item) => item.id !== row.id),
            pagination: {
              ...old.pagination,
              total: Math.max(0, old.pagination.total - 1),
            },
          };
        },
      );
      void queryClient.invalidateQueries({
        queryKey: pricingKeys.rangeProductsPrefix(priceListId, rangeId),
      });
      if (page > 1 && (query.data?.data.length ?? 0) <= 1) {
        setPage(page - 1);
      }
      setRemovingRow(null);
      setRemoveError(null);
      showToast(`${row.product_code ?? "Product"} removed from ${rangeLabel}.`);
    },
    onError: (error) => {
      setRemoveError(
        apiErrorMessage(error, "The product could not be removed."),
      );
    },
  });

  const savingPriceRowId = savePrice.isPending
    ? savePrice.variables?.row.id
    : undefined;

  const columns: DataTableColumn<PriceListProductOut>[] = [
    {
      key: "sku",
      header: "SKU",
      render: (row) => (
        <span className="sku">{row.product_code ?? "—"}</span>
      ),
    },
    {
      key: "product",
      header: "Product",
      render: (row) => (
        <span className="price-list-product-name">
          {row.product_name ?? "Product"}
        </span>
      ),
    },
    {
      key: "rrp",
      header: "RRP",
      numeric: true,
      render: (row) =>
        row.product_rrp?.trim() ? formatMoneyGBP(row.product_rrp) : "—",
    },
    {
      key: "base",
      header: "Base price, min qty 1",
      numeric: true,
      render: (row) => (
        <BasePriceCell
          row={row}
          canEdit={canEdit}
          saving={savingPriceRowId === row.id}
          error={priceErrors[row.id]}
          onSave={(unitPrice) => {
            setPriceErrors((previous) => {
              if (!previous[row.id]) {
                return previous;
              }
              const next = { ...previous };
              delete next[row.id];
              return next;
            });
            savePrice.mutate({ row, unitPrice });
          }}
        />
      ),
    },
    {
      key: "breaks",
      header: "Quantity breaks",
      render: (row) => {
        const count = row.breaks.length;
        const summary =
          count === 0 ? "No breaks" : `${count} break${count === 1 ? "" : "s"}`;
        if (!canEdit) {
          return (
            <span
              className="cell-sub"
              data-testid={`price-list-product-${row.id}-break-summary`}
            >
              {summary}
            </span>
          );
        }
        const sku = row.product_code ?? "product";
        return (
          <Button
            size="sm"
            aria-label={`Edit quantity breaks for ${sku} (${summary})`}
            data-testid={`price-list-product-${row.id}-breaks`}
            onClick={() => {
              setBreaksError(null);
              setBreaksProduct(row);
            }}
          >
            {summary}
          </Button>
        );
      },
    },
    {
      key: "actions",
      header: "Action",
      render: (row) =>
        canEdit ? (
          <Button
            size="sm"
            aria-label={`Remove ${row.product_code ?? "product"} from ${rangeLabel}`}
            data-testid={`price-list-product-${row.id}-remove`}
            onClick={() => {
              setRemoveError(null);
              setRemovingRow(row);
            }}
          >
            Remove
          </Button>
        ) : null,
    },
  ];

  return (
    <div
      className="price-list-range-grid"
      data-testid={`price-list-range-${rangeIndex}-grid`}
    >
      <form
        className="filter-bar price-list-grid-filter"
        aria-label={`Search products in ${rangeLabel}`}
        onSubmit={(event) => {
          event.preventDefault();
          setAppliedSearch(searchInput.trim());
          setPage(1);
        }}
      >
        <div className="filter-field filter-search">
          <label htmlFor={searchId}>Search products</label>
          <Input
            id={searchId}
            type="search"
            value={searchInput}
            placeholder="Search SKU or description"
            data-testid={`price-list-range-${rangeIndex}-search`}
            onChange={(event) => setSearchInput(event.target.value)}
          />
        </div>
        <div className="filter-actions">
          <Button
            type="submit"
            data-testid={`price-list-range-${rangeIndex}-search-apply`}
          >
            Apply
          </Button>
          <Button
            type="button"
            data-testid={`price-list-range-${rangeIndex}-search-reset`}
            onClick={() => {
              setSearchInput("");
              setAppliedSearch("");
              setPage(1);
            }}
          >
            Reset
          </Button>
        </div>
      </form>

      {query.isPending ? (
        <div className="empty-state">
          <strong>Loading products</strong>
          Reading the product rows in this range.
        </div>
      ) : query.isError ? (
        <div className="panel-body">
          <div className="error-state" role="alert">
            {apiErrorMessage(
              query.error,
              "The products in this range could not be loaded.",
            )}
          </div>
          <div className="form-actions">
            <Button onClick={() => void query.refetch()}>Retry</Button>
          </div>
        </div>
      ) : (
        <DataTable
          columns={columns}
          rows={query.data.data}
          getRowKey={(row) => row.id}
          caption={`Products in ${rangeLabel} with SKU, product, RRP, base price and quantity breaks.`}
          tableClassName="price-list-grid-table"
          emptyTitle={
            appliedSearch ? "No matching products" : "No products in this range"
          }
          emptyMessage={
            appliedSearch
              ? "No products in this range match your search."
              : "Use Add products to add them from the product master."
          }
        />
      )}

      {query.data ? (
        <div className="panel-foot price-list-grid-foot">
          <Pagination
            page={query.data.pagination.page}
            pageSize={query.data.pagination.page_size}
            total={query.data.pagination.total}
            onPageChange={setPage}
            unit="products"
          />
        </div>
      ) : null}

      {breaksProduct && canEdit ? (
        <PriceListBreaksDialog
          key={breaksProduct.id}
          product={breaksProduct}
          saving={saveBreaks.isPending}
          error={breaksError}
          onClose={() => {
            if (!saveBreaks.isPending) {
              setBreaksProduct(null);
              setBreaksError(null);
            }
          }}
          onSave={(breaks) =>
            saveBreaks.mutate({ product: breaksProduct, breaks })
          }
        />
      ) : null}

      <ConfirmDialog
        open={removingRow !== null}
        title="Remove product"
        description={
          removingRow
            ? `${removingRow.product_code ?? "Product"} · ${
                removingRow.product_name ?? "Product"
              } will be removed from ${rangeLabel} along with ${
                removingRow.breaks.length
              } quantity break${
                removingRow.breaks.length === 1 ? "" : "s"
              }.`
            : undefined
        }
        confirmLabel="Remove product"
        busy={removeProduct.isPending}
        error={removeError}
        onConfirm={() => {
          if (removingRow) {
            removeProduct.mutate(removingRow);
          }
        }}
        onClose={() => {
          if (!removeProduct.isPending) {
            setRemovingRow(null);
            setRemoveError(null);
          }
        }}
      />
    </div>
  );
}
