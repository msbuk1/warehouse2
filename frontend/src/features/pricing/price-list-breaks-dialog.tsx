import { useId, useRef, useState } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { formatMoneyGBP, compareDecimalStrings } from "@/features/ledger/format";
import { t } from "@/lib/labels";
import type { PriceListBreakInput, PriceListProductOut } from "./api";
import { breakMinQtyField, nonNegativeDecimalField } from "./schemas";

interface BreakRow {
  key: string;
  minQty: string;
  unitPrice: string;
}

interface BreakRowError {
  minQty?: string;
  unitPrice?: string;
}

const validateMinQty = breakMinQtyField();
const validateUnitPrice = nonNegativeDecimalField(t("common.unit-price", "Unit price"));
const UNSIGNED_DECIMAL_PATTERN = /^\d+(\.\d+)?$/;

export interface PriceListBreaksDialogProps {
  product: PriceListProductOut;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (breaks: PriceListBreakInput[]) => void;
}

/**
 * Pop-out quantity-break editor for one product row (issue #50). Breaks can
 * be listed, added, edited and removed here; Save sends the whole list for
 * the product row as one unit so the server replaces it atomically.
 */
export function PriceListBreaksDialog({
  product,
  saving,
  error,
  onClose,
  onSave,
}: PriceListBreaksDialogProps) {
  const titleId = useId();
  const fieldPrefix = useId();
  const keyRef = useRef(0);
  const [rows, setRows] = useState<BreakRow[]>(() =>
    product.breaks.map((breakRow, index) => ({
      key: breakRow.id || `existing-${index}`,
      minQty: breakRow.min_qty,
      unitPrice: breakRow.unit_price,
    })),
  );
  const [rowErrors, setRowErrors] = useState<Record<string, BreakRowError>>({});

  const close = () => {
    if (!saving) {
      onClose();
    }
  };

  const nextKey = () => {
    keyRef.current += 1;
    return `break-${keyRef.current}`;
  };

  const addRow = () => {
    setRows((previous) => [
      ...previous,
      { key: nextKey(), minQty: "", unitPrice: "" },
    ]);
  };

  const updateRow = (
    key: string,
    patch: Partial<Pick<BreakRow, "minQty" | "unitPrice">>,
  ) => {
    setRows((previous) =>
      previous.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    );
    setRowErrors((previous) => {
      if (!previous[key]) {
        return previous;
      }
      const next = { ...previous };
      delete next[key];
      return next;
    });
  };

  const removeRow = (key: string) => {
    setRows((previous) => previous.filter((row) => row.key !== key));
    setRowErrors((previous) => {
      if (!previous[key]) {
        return previous;
      }
      const next = { ...previous };
      delete next[key];
      return next;
    });
  };

  const handleSave = () => {
    const errors: Record<string, BreakRowError> = {};
    const breaks: PriceListBreakInput[] = [];
    rows.forEach((row, index) => {
      const rowError: BreakRowError = {};
      const minQtyResult = validateMinQty.safeParse(row.minQty);
      if (!minQtyResult.success) {
        rowError.minQty =
          minQtyResult.error.issues[0]?.message ?? t("pricing.min-qty-is-invalid", "Min qty is invalid.");
      } else {
        const text = row.minQty.trim();
        const duplicate = rows.slice(0, index).some((previous) => {
          const previousText = previous.minQty.trim();
          return (
            UNSIGNED_DECIMAL_PATTERN.test(previousText) &&
            compareDecimalStrings(previousText, text) === 0
          );
        });
        if (duplicate) {
          rowError.minQty = t("pricing.duplicate-min-qty-break", "Duplicate min qty break.");
        }
      }
      const unitPriceResult = validateUnitPrice.safeParse(row.unitPrice);
      if (!unitPriceResult.success) {
        rowError.unitPrice =
          unitPriceResult.error.issues[0]?.message ??
          t("pricing.unit-price-is-invalid", "Unit price is invalid.");
      }
      if (rowError.minQty || rowError.unitPrice) {
        errors[row.key] = rowError;
      } else {
        breaks.push({
          min_qty: row.minQty.trim(),
          unit_price: row.unitPrice.trim(),
        });
      }
    });
    setRowErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }
    onSave(breaks);
  };

  const sku = product.product_code ?? t("common.product", "Product");

  return (
    <Dialog
      open
      onClose={close}
      aria-labelledby={titleId}
      className="price-list-breaks-dialog"
    >
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{sku}</span>
          <h2 id={titleId} className="dialog-title">
            {t("pricing.quantity-breaks", "Quantity breaks")}
          </h2>
          <p className="dialog-sub">
            {product.product_name ?? t("common.product", "Product")} · {t(
              "pricing.base-price-unit-price-applies-at-min-qty",
              "Base price {unitPrice} applies at min qty 1.",
              { unitPrice: formatMoneyGBP(product.unit_price) },
            )}
          </p>
        </div>
        <IconButton
          label={t("pricing.close-quantity-breaks", "Close quantity breaks")}
          size="sm"
          disabled={saving}
          onClick={close}
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {error ? (
          <div
            className="error-state"
            role="alert"
            data-testid="price-list-breaks-error"
          >
            {error}
          </div>
        ) : null}
        {rows.length === 0 ? (
          <div
            className="empty-state"
            data-testid="price-list-breaks-empty"
          >
            <strong>{t("pricing.no-quantity-breaks", "No quantity breaks")}</strong>
            {t(
              "pricing.the-base-price-applies-at-every-quantity",
              "The base price applies at every quantity. Add a break to set a lower unit price from a minimum quantity.",
            )}
          </div>
        ) : (
          <table className="data-table price-list-breaks-table">
            <caption className="sr-only">
              {t(
                "pricing.quantity-breaks-for-sku-with-minimum-quantity",
                "Quantity breaks for {sku}, with minimum quantity and unit price.",
                { sku },
              )}
            </caption>
            <thead>
              <tr>
                <th scope="col">{t("pricing.min-qty", "Min qty")}</th>
                <th scope="col" className="num">
                  {t("common.unit-price", "Unit price")}
                </th>
                <th scope="col" className="col-actions">
                  {t("common.action", "Action")}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const error = rowErrors[row.key];
                const minQtyId = `${fieldPrefix}-break-${row.key}-min-qty`;
                const unitPriceId = `${fieldPrefix}-break-${row.key}-unit-price`;
                return (
                  <tr key={row.key} data-testid={`price-list-break-row-${index}`}>
                    <td>
                      <label className="sr-only" htmlFor={minQtyId}>
                        {t(
                          "pricing.minimum-quantity-for-break-index",
                          "Minimum quantity for break {index}",
                          { index: index + 1 },
                        )}
                      </label>
                      <Input
                        id={minQtyId}
                        inputMode="decimal"
                        autoComplete="off"
                        aria-label={t(
                          "pricing.minimum-quantity-for-break-index",
                          "Minimum quantity for break {index}",
                          { index: index + 1 },
                        )}
                        data-testid={`price-list-break-${index}-min-qty`}
                        value={row.minQty}
                        disabled={saving}
                        aria-invalid={error?.minQty ? true : undefined}
                        onChange={(event) =>
                          updateRow(row.key, { minQty: event.target.value })
                        }
                      />
                      {error?.minQty ? (
                        <p className="field-error" role="alert">
                          {error.minQty}
                        </p>
                      ) : null}
                    </td>
                    <td className="num">
                      <label className="sr-only" htmlFor={unitPriceId}>
                        {t("pricing.unit-price-for-break-index", "Unit price for break {index}", { index: index + 1 })}
                      </label>
                      <Input
                        id={unitPriceId}
                        inputMode="decimal"
                        autoComplete="off"
                        style={{ textAlign: "right" }}
                        aria-label={t("pricing.unit-price-for-break-index", "Unit price for break {index}", { index: index + 1 })}
                        data-testid={`price-list-break-${index}-unit-price`}
                        value={row.unitPrice}
                        disabled={saving}
                        aria-invalid={error?.unitPrice ? true : undefined}
                        onChange={(event) =>
                          updateRow(row.key, {
                            unitPrice: event.target.value,
                          })
                        }
                      />
                      {error?.unitPrice ? (
                        <p className="field-error" role="alert">
                          {error.unitPrice}
                        </p>
                      ) : null}
                    </td>
                    <td className="col-actions">
                      <Button
                        size="sm"
                        disabled={saving}
                        aria-label={t("pricing.remove-break-index", "Remove break {index}", { index: index + 1 })}
                        data-testid={`price-list-break-${index}-remove`}
                        onClick={() => removeRow(row.key)}
                      >
                        {t("common.action-remove", "Remove")}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="form-actions price-list-breaks-actions">
          <Button
            disabled={saving}
            data-testid="price-list-breaks-add"
            onClick={addRow}
          >
            {t("pricing.add-break", "Add break")}
          </Button>
        </div>
      </div>
      <div className="dialog-foot">
        <Button onClick={close} disabled={saving}>
          {t("common.action-cancel", "Cancel")}
        </Button>
        <Button
          variant="primary"
          data-testid="price-list-breaks-save"
          disabled={saving}
          onClick={handleSave}
        >
          {saving ? t("common.action-saving", "Saving…") : t("pricing.save-breaks", "Save breaks")}
        </Button>
      </div>
    </Dialog>
  );
}
