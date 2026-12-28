import { useRef } from "react";
import type { FieldErrors } from "react-hook-form";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  PriceListFormValues,
  PriceListRangeFormValue,
} from "./schemas";

interface RangeFieldError {
  validFrom?: { message?: string };
  validTo?: { message?: string };
}

export interface NewPriceListRangesEditorProps {
  value: PriceListRangeFormValue[];
  onChange: (next: PriceListRangeFormValue[]) => void;
  errors?: FieldErrors<PriceListFormValues>;
  disabled?: boolean;
  idPrefix: string;
}

/**
 * Effective-date editor for a new price list (issue #50). Products and
 * quantity breaks are managed on the saved list's server-paged range grid,
 * so a new list only sets its identity and effective date ranges before
 * Save creates it and moves to the grid editor.
 */
export function NewPriceListRangesEditor({
  value,
  onChange,
  errors,
  disabled = false,
  idPrefix,
}: NewPriceListRangesEditorProps) {
  const keyRef = useRef(0);
  const makeKey = () => {
    keyRef.current += 1;
    return `new-range-${keyRef.current}`;
  };
  const rangeErrors =
    (errors?.ranges as unknown as RangeFieldError[] | undefined) ?? [];

  const addRange = () => {
    onChange([
      ...value,
      { key: makeKey(), validFrom: "", validTo: "", products: [] },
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

  return (
    <div className="price-list-tree" data-testid="price-list-tree">
      <div className="price-list-tree-head">
        <p className="cell-sub">
          Effective dates live on each range. Save the price list first, then
          add products and quantity breaks in its range grid.
        </p>
        <Button
          type="button"
          data-testid="price-list-add-range"
          disabled={disabled}
          onClick={addRange}
        >
          Add range
        </Button>
      </div>

      {value.length === 0 ? (
        <div className="empty-state" data-testid="price-list-tree-empty">
          <strong>No effective ranges</strong>
          Add a range to set when these prices apply. You can add products and
          quantity breaks after saving.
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
                    Range {rangeIndex + 1}
                  </h3>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={disabled}
                  aria-label={`Remove range ${rangeIndex + 1}`}
                  data-testid={`price-list-range-${rangeIndex}-remove`}
                  onClick={() => removeRange(rangeIndex)}
                >
                  Remove range
                </Button>
              </div>

              <div className="price-list-range-meta">
                <div className="price-list-range-dates">
                  <div className="price-list-inline-field">
                    <label
                      className="mini-label"
                      htmlFor={`${idPrefix}-range-${rangeIndex}-valid-from`}
                    >
                      Valid from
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
                        {rangeError.validFrom.message}
                      </p>
                    ) : null}
                  </div>
                  <div className="price-list-inline-field">
                    <label
                      className="mini-label"
                      htmlFor={`${idPrefix}-range-${rangeIndex}-valid-to`}
                    >
                      Valid to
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
                        {rangeError.validTo.message}
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}
