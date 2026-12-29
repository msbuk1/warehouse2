import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import type {
  ProductCategoryRecord,
  ProductRecord,
  ProductTypeRecord,
} from "@/lib/api/catalog";
import { t, tn } from "@/lib/labels";
import {
  addPriceListRange,
  addPriceListRangeProducts,
  priceListRangeBreakCount,
  priceListRangeProductCount,
  rangePeriodLabel,
  removePriceListRange,
  updatePriceListRange,
  type PriceListRangeOut,
} from "./api";
import { apiErrorMessage } from "./errors";
import { PriceListAddProductsDialog } from "./price-list-add-products-dialog";
import { PriceListRangeGrid } from "./price-list-range-grid";
import {
  adoptPriceListVersion,
  appendCachedRange,
  currentPriceListEtag,
  patchCachedRange,
  pricingKeys,
  removeCachedRange,
} from "./queries";

export interface PriceListRangesSectionProps {
  priceListId: string;
  ranges: PriceListRangeOut[];
  canEdit: boolean;
  idPrefix: string;
  products: ProductRecord[];
  categories: ProductCategoryRecord[];
  productTypes: ProductTypeRecord[];
  catalogsLoading: boolean;
  catalogsError: string | null;
}

interface RangeCardProps {
  priceListId: string;
  range: PriceListRangeOut;
  index: number;
  idPrefix: string;
  open: boolean;
  canEdit: boolean;
  onToggle: () => void;
  onRequestRemove: () => void;
  onAddProducts: () => void;
}

function RangeCard({
  priceListId,
  range,
  index,
  idPrefix,
  open,
  canEdit,
  onToggle,
  onRequestRemove,
  onAddProducts,
}: RangeCardProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const remoteFrom = range.valid_from ?? "";
  const remoteTo = range.valid_to ?? "";
  const [validFrom, setValidFrom] = useState(remoteFrom);
  const [validTo, setValidTo] = useState(remoteTo);
  const [syncedDates, setSyncedDates] = useState({
    from: remoteFrom,
    to: remoteTo,
  });
  const [dateError, setDateError] = useState<string | null>(null);

  if (remoteFrom !== syncedDates.from || remoteTo !== syncedDates.to) {
    setSyncedDates({ from: remoteFrom, to: remoteTo });
    setValidFrom(remoteFrom);
    setValidTo(remoteTo);
  }

  const saveDates = useMutation({
    mutationFn: () =>
      updatePriceListRange(
        priceListId,
        range.id,
        {
          valid_from: validFrom.trim() || null,
          valid_to: validTo.trim() || null,
        },
        currentPriceListEtag(queryClient, priceListId),
      ),
    onSuccess: (result) => {
      adoptPriceListVersion(queryClient, priceListId, result.etag);
      patchCachedRange(queryClient, priceListId, range.id, (current) => ({
        ...current,
        valid_from: result.data.valid_from,
        valid_to: result.data.valid_to,
      }));
      setDateError(null);
      showToast(t("pricing.range-dates-updated", "Range dates updated."));
    },
    onError: (error) => {
      setDateError(
        apiErrorMessage(error, t("pricing.the-range-dates-could-not-be-updated", "The range dates could not be updated.")),
      );
    },
  });

  const datesDirty =
    validFrom !== (range.valid_from ?? "") ||
    validTo !== (range.valid_to ?? "");
  const bodyId = `${idPrefix}-range-${index}-body`;
  const productCount = priceListRangeProductCount(range);
  const breakCount = priceListRangeBreakCount(range);

  const handleSaveDates = () => {
    setDateError(null);
    if (validFrom && validTo && validTo < validFrom) {
      setDateError(t("pricing.valid-to-must-be-on-or-after", "Valid to must be on or after valid from."));
      return;
    }
    saveDates.mutate();
  };

  return (
    <section
      className="price-list-range"
      data-testid={`price-list-range-${index}`}
      aria-labelledby={`${idPrefix}-range-${index}-title`}
    >
      <div className="price-list-range-head">
        <div className="price-list-range-title">
          <span className="ordinal">{String(index + 1).padStart(2, "0")}</span>
          <h3 id={`${idPrefix}-range-${index}-title`}>
            <button
              type="button"
              className="price-list-range-toggle"
              aria-expanded={open}
              aria-controls={bodyId}
              data-testid={`price-list-range-${index}-toggle`}
              onClick={onToggle}
            >
              {open ? (
                <ChevronDown aria-hidden="true" />
              ) : (
                <ChevronRight aria-hidden="true" />
              )}
              <span>{t("pricing.range-index", "Range {index}", { index: index + 1 })}</span>
            </button>
          </h3>
          <span className="panel-meta">
            {rangePeriodLabel(range.valid_from, range.valid_to)}
          </span>
          <span className="panel-meta">
            {[
              tn("pricing.product-count", productCount, { one: "{count} product", other: "{count} products" }),
              tn("pricing.break-count", breakCount, { one: "{count} break", other: "{count} breaks" }),
            ].join(" · ")}
          </span>
        </div>
        {canEdit ? (
          <Button
            size="sm"
            aria-label={t("pricing.remove-range-index", "Remove range {index}", { index: index + 1 })}
            data-testid={`price-list-range-${index}-remove`}
            onClick={onRequestRemove}
          >
            {t("pricing.remove-range", "Remove range")}
          </Button>
        ) : null}
      </div>

      {open ? (
        <div id={bodyId} className="price-list-range-body">
          <div className="price-list-range-meta">
            <div className="price-list-range-dates">
              <div className="price-list-inline-field">
                <label
                  className="mini-label"
                  htmlFor={`${idPrefix}-range-${index}-valid-from`}
                >
                  {t("common.valid-from", "Valid from")}
                </label>
                <Input
                  id={`${idPrefix}-range-${index}-valid-from`}
                  type="date"
                  aria-label={t("pricing.valid-from-for-range-index", "Valid from for range {index}", { index: index + 1 })}
                  data-testid={`price-list-range-${index}-valid-from`}
                  value={validFrom}
                  disabled={!canEdit || saveDates.isPending}
                  onChange={(event) => setValidFrom(event.target.value)}
                />
              </div>
              <div className="price-list-inline-field">
                <label
                  className="mini-label"
                  htmlFor={`${idPrefix}-range-${index}-valid-to`}
                >
                  {t("common.valid-to", "Valid to")}
                </label>
                <Input
                  id={`${idPrefix}-range-${index}-valid-to`}
                  type="date"
                  aria-label={t("pricing.valid-to-for-range-index", "Valid to for range {index}", { index: index + 1 })}
                  data-testid={`price-list-range-${index}-valid-to`}
                  value={validTo}
                  disabled={!canEdit || saveDates.isPending}
                  onChange={(event) => setValidTo(event.target.value)}
                />
              </div>
            </div>
            {canEdit ? (
              <div className="form-actions-inline">
                <Button
                  size="sm"
                  disabled={!datesDirty || saveDates.isPending}
                  data-testid={`price-list-range-${index}-save-dates`}
                  onClick={handleSaveDates}
                >
                  {saveDates.isPending ? t("common.action-saving", "Saving…") : t("pricing.save-dates", "Save dates")}
                </Button>
                <Button
                  size="sm"
                  data-testid={`price-list-range-${index}-add-products`}
                  onClick={onAddProducts}
                >
                  {t("pricing.add-products", "Add products")}
                </Button>
              </div>
            ) : null}
          </div>
          {dateError ? (
            <div
              className="error-state"
              role="alert"
              data-testid={`price-list-range-${index}-date-error`}
            >
              {dateError}
            </div>
          ) : null}
          <PriceListRangeGrid
            priceListId={priceListId}
            rangeId={range.id}
            rangeIndex={index}
            rangeLabel={t("pricing.range-index-2", "range {index}", { index: index + 1 })}
            canEdit={canEdit}
          />
        </div>
      ) : null}
    </section>
  );
}

export function PriceListRangesSection({
  priceListId,
  ranges,
  canEdit,
  idPrefix,
  products,
  categories,
  productTypes,
  catalogsLoading,
  catalogsError,
}: PriceListRangesSectionProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const initializedRef = useRef(false);
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});
  const [newRange, setNewRange] = useState<{
    validFrom: string;
    validTo: string;
  } | null>(null);
  const [newRangeError, setNewRangeError] = useState<string | null>(null);
  const [productsRangeId, setProductsRangeId] = useState<string | null>(null);
  const [productsError, setProductsError] = useState<string | null>(null);
  const [rangeToRemove, setRangeToRemove] = useState<PriceListRangeOut | null>(
    null,
  );
  const [removeError, setRemoveError] = useState<string | null>(null);

  useEffect(() => {
    if (initializedRef.current || ranges.length === 0) {
      return;
    }
    initializedRef.current = true;
    setOpenIds({ [ranges[0].id]: true });
  }, [ranges]);

  const addRange = useMutation({
    mutationFn: (input: { valid_from: string | null; valid_to: string | null }) =>
      addPriceListRange(
        priceListId,
        input,
        currentPriceListEtag(queryClient, priceListId),
      ),
    onSuccess: (result) => {
      adoptPriceListVersion(queryClient, priceListId, result.etag);
      appendCachedRange(queryClient, priceListId, result.data);
      setOpenIds((previous) => ({ ...previous, [result.data.id]: true }));
      setNewRange(null);
      setNewRangeError(null);
      showToast(t("pricing.range-added", "Range added."));
    },
    onError: (error) => {
      setNewRangeError(apiErrorMessage(error, t("pricing.the-range-could-not-be-added", "The range could not be added.")));
    },
  });

  const removeRange = useMutation({
    mutationFn: (range: PriceListRangeOut) =>
      removePriceListRange(
        priceListId,
        range.id,
        currentPriceListEtag(queryClient, priceListId),
      ),
    onSuccess: (result, range) => {
      adoptPriceListVersion(queryClient, priceListId, result.etag);
      removeCachedRange(queryClient, priceListId, range.id);
      queryClient.removeQueries({
        queryKey: pricingKeys.rangeProductsPrefix(priceListId, range.id),
      });
      setRangeToRemove(null);
      setRemoveError(null);
      showToast(t("pricing.range-removed", "Range removed."));
    },
    onError: (error) => {
      setRemoveError(
        apiErrorMessage(error, t("pricing.the-range-could-not-be-removed", "The range could not be removed.")),
      );
    },
  });

  const addProducts = useMutation({
    mutationFn: ({
      rangeId,
      selected,
    }: {
      rangeId: string;
      selected: ProductRecord[];
    }) =>
      addPriceListRangeProducts(
        priceListId,
        rangeId,
        {
          products: selected.map((product) => ({
            product_id: product.id,
            unit_price: product.retail_price?.trim() || "0.0000",
            breaks: [],
          })),
        },
        currentPriceListEtag(queryClient, priceListId),
      ),
    onSuccess: (result, variables) => {
      adoptPriceListVersion(queryClient, priceListId, result.etag);
      const added = result.data.added;
      const skipped = result.data.skipped_product_ids;
      patchCachedRange(queryClient, priceListId, variables.rangeId, (range) => ({
        ...range,
        product_count: priceListRangeProductCount(range) + added.length,
        break_count:
          priceListRangeBreakCount(range) +
          added.reduce((total, product) => total + product.breaks.length, 0),
      }));
      void queryClient.invalidateQueries({
        queryKey: pricingKeys.rangeProductsPrefix(
          priceListId,
          variables.rangeId,
        ),
      });
      setProductsRangeId(null);
      setProductsError(null);
      const addedLabel = tn("pricing.count-products", added.length, { one: "{count} product", other: "{count} products" });
      if (added.length === 0) {
        showToast(
          t(
            "pricing.no-products-added-skipped-already-in-this",
            "No products added. {skipped} already in this range.",
            { skipped: skipped.length },
          ),
        );
      } else if (skipped.length > 0) {
        showToast(
          t(
            "pricing.added-added-label-skipped-skipped-already-in-this",
            "Added {addedLabel}. Skipped {skipped} already in this range.",
            { addedLabel, skipped: skipped.length },
          ),
        );
      } else {
        showToast(t("pricing.added-added-label", "Added {addedLabel}.", { addedLabel }));
      }
    },
    onError: (error) => {
      setProductsError(
        apiErrorMessage(error, t("pricing.the-products-could-not-be-added", "The products could not be added.")),
      );
    },
  });

  const productsRange =
    productsRangeId === null
      ? null
      : (ranges.find((range) => range.id === productsRangeId) ?? null);

  const handleAddRange = () => {
    if (!newRange) {
      return;
    }
    const validFrom = newRange.validFrom.trim();
    const validTo = newRange.validTo.trim();
    setNewRangeError(null);
    if (validFrom && validTo && validTo < validFrom) {
      setNewRangeError(t("pricing.valid-to-must-be-on-or-after", "Valid to must be on or after valid from."));
      return;
    }
    addRange.mutate({
      valid_from: validFrom || null,
      valid_to: validTo || null,
    });
  };

  return (
    <div className="price-list-tree" data-testid="price-list-tree">
      <div className="price-list-tree-head">
        <p className="cell-sub">
          {t(
            "pricing.effective-dates-live-on-each-range-open",
            "Effective dates live on each range. Open a range to search, page and edit products; base price applies at min qty 1.",
          )}
        </p>
        {canEdit ? (
          <Button
            type="button"
            data-testid="price-list-add-range"
            disabled={newRange !== null}
            onClick={() => {
              setNewRangeError(null);
              setNewRange({ validFrom: "", validTo: "" });
            }}
          >
            {t("pricing.add-range", "Add range")}
          </Button>
        ) : null}
      </div>

      {newRange ? (
        <form
          className="price-list-new-range"
          data-testid="price-list-new-range-form"
          onSubmit={(event) => {
            event.preventDefault();
            handleAddRange();
          }}
        >
          <h3>{t("pricing.new-range", "New range")}</h3>
          <div className="price-list-range-dates">
            <div className="price-list-inline-field">
              <label
                className="mini-label"
                htmlFor={`${idPrefix}-new-range-valid-from`}
              >
                {t("common.valid-from", "Valid from")}
              </label>
              <Input
                id={`${idPrefix}-new-range-valid-from`}
                type="date"
                aria-label={t("pricing.valid-from-for-new-range", "Valid from for new range")}
                data-testid="price-list-new-range-valid-from"
                value={newRange.validFrom}
                disabled={addRange.isPending}
                onChange={(event) =>
                  setNewRange({ ...newRange, validFrom: event.target.value })
                }
              />
            </div>
            <div className="price-list-inline-field">
              <label
                className="mini-label"
                htmlFor={`${idPrefix}-new-range-valid-to`}
              >
                {t("common.valid-to", "Valid to")}
              </label>
              <Input
                id={`${idPrefix}-new-range-valid-to`}
                type="date"
                aria-label={t("pricing.valid-to-for-new-range", "Valid to for new range")}
                data-testid="price-list-new-range-valid-to"
                value={newRange.validTo}
                disabled={addRange.isPending}
                onChange={(event) =>
                  setNewRange({ ...newRange, validTo: event.target.value })
                }
              />
            </div>
          </div>
          <div className="form-actions-inline">
            <Button type="submit" disabled={addRange.isPending}>
              {addRange.isPending ? t("common.action-adding", "Adding…") : t("pricing.add-range", "Add range")}
            </Button>
            <Button
              type="button"
              disabled={addRange.isPending}
              onClick={() => {
                setNewRange(null);
                setNewRangeError(null);
              }}
            >
              {t("common.action-cancel", "Cancel")}
            </Button>
          </div>
          {newRangeError ? (
            <div
              className="error-state"
              role="alert"
              data-testid="price-list-new-range-error"
            >
              {newRangeError}
            </div>
          ) : null}
        </form>
      ) : null}

      {ranges.length === 0 ? (
        <div className="empty-state" data-testid="price-list-tree-empty">
          <strong>{t("pricing.no-effective-ranges", "No effective ranges")}</strong>
          {t(
            "pricing.add-a-range-to-price-products-saving",
            "Add a range to price products. Saving with no ranges keeps the price list empty.",
          )}
        </div>
      ) : (
        ranges.map((range, index) => (
          <RangeCard
            key={range.id}
            priceListId={priceListId}
            range={range}
            index={index}
            idPrefix={idPrefix}
            open={Boolean(openIds[range.id])}
            canEdit={canEdit}
            onToggle={() =>
              setOpenIds((previous) => ({
                ...previous,
                [range.id]: !previous[range.id],
              }))
            }
            onRequestRemove={() => {
              setRemoveError(null);
              setRangeToRemove(range);
            }}
            onAddProducts={() => {
              setProductsError(null);
              setProductsRangeId(range.id);
            }}
          />
        ))
      )}

      {productsRange && canEdit ? (
        <PriceListAddProductsDialog
          key={productsRange.id}
          open
          busy={addProducts.isPending}
          submitError={productsError}
          onClose={() => {
            if (!addProducts.isPending) {
              setProductsRangeId(null);
              setProductsError(null);
            }
          }}
          onConfirm={(selected) =>
            addProducts.mutate({ rangeId: productsRange.id, selected })
          }
          products={products}
          categories={categories}
          productTypes={productTypes}
          loading={catalogsLoading}
          error={catalogsError}
        />
      ) : null}

      <ConfirmDialog
        open={rangeToRemove !== null}
        title={t("pricing.remove-range", "Remove range")}
        description={
          rangeToRemove
            ? t(
              "pricing.range-will-be-removed",
              "{range} · {products} · {breaks} will be removed from this price list.",
              {
                range: rangePeriodLabel(rangeToRemove.valid_from, rangeToRemove.valid_to),
                products: tn("pricing.product-count", priceListRangeProductCount(rangeToRemove), { one: "{count} product", other: "{count} products" }),
                breaks: tn("pricing.quantity-break-count", priceListRangeBreakCount(rangeToRemove), { one: "{count} quantity break", other: "{count} quantity breaks" }),
              },
            )
            : undefined
        }
        confirmLabel={t("pricing.remove-range", "Remove range")}
        busy={removeRange.isPending}
        error={removeError}
        onConfirm={() => {
          if (rangeToRemove) {
            removeRange.mutate(rangeToRemove);
          }
        }}
        onClose={() => {
          if (!removeRange.isPending) {
            setRangeToRemove(null);
            setRemoveError(null);
          }
        }}
      />
    </div>
  );
}
