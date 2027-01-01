import { useId, useRef, useState, type ReactNode } from "react";

import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Select } from "@/components/ui/select";
import { t } from "@/lib/labels";
import type { DimensionOut } from "./api";

/**
 * The value fields the modal actually reads. Callers keep their own
 * richer value types (the journal's carry `dimension_id` too); the modal
 * only needs identity, display text, and the active flag.
 */
export interface DimensionValueLike {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
}

export interface DimensionLineModalProps {
  open: boolean;
  /** Select-id prefix for the line, e.g. `so-line-0` -> `so-line-0-dimension-DEPT`. */
  idPrefix: string;
  /** 1-based line number, used in select labels. */
  lineNumber: number;
  /** Small heading above the title, e.g. "Line 1". */
  eyebrow: string;
  /** Context line under the title, e.g. the account or product. */
  subtitle?: string | null;
  /** Dimension rows to offer; the caller adds any already-valued extras. */
  dimensions: DimensionOut[];
  valuesById: ReadonlyMap<string, readonly DimensionValueLike[]>;
  /** The line's current choices; the modal edits a copy of this map. */
  value: Record<string, string>;
  disabled?: boolean;
  onClose: () => void;
  onConfirm: (next: Record<string, string>) => void;
  /** Marks applicable dimensions required (`*`); capture scope only (DIM-03/06). */
  isRequired?: (dimension: DimensionOut) => boolean;
  /** Hint under a field while its draft choice is still empty. */
  hintFor?: (dimension: DimensionOut, selectedId: string) => string | undefined;
  /** Shown instead of the fields when no dimension row applies. */
  emptyMessage?: string;
  confirmTestId?: string;
  /** Extra fields after the dimension fields; receives the draft map. */
  children?: (draft: Record<string, string>) => ReactNode;
}

/**
 * Pop-out dimension editor for one transaction line (issue 46). Dimensions
 * have no upper limit, so the line shows only a summary button and every
 * dimension lives here. The modal edits its own copy of the line's choices:
 * Confirm applies the copy, Cancel and Escape discard it, so the line (and
 * any unsaved-changes flag) is untouched until the user confirms.
 */
export function DimensionLineModal({
  open,
  idPrefix,
  lineNumber,
  eyebrow,
  subtitle,
  dimensions,
  valuesById,
  value,
  disabled = false,
  onClose,
  onConfirm,
  isRequired,
  hintFor,
  emptyMessage,
  confirmTestId,
  children,
}: DimensionLineModalProps) {
  const titleId = useId();
  const firstSelectRef = useRef<HTMLSelectElement | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>(value);
  const [wasOpen, setWasOpen] = useState(open);

  // Opening the modal snapshots a fresh copy of the line's choices; edits
  // stay in the copy until Confirm writes it back.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDraft({ ...value });
    }
  }

  const confirm = () => {
    onConfirm({ ...draft });
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby={titleId}
      initialFocusRef={firstSelectRef}
    >
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{eyebrow}</span>
          <h2 id={titleId} className="dialog-title">
            {t("common.dimensions", "Dimensions")}
          </h2>
          <p className="dialog-sub">
            {subtitle ? `${subtitle} · ` : ""}
            {t(
              "common.set-or-clear-the-dimensions-for-this-line-loop",
              "Set or clear the dimensions for this line. Confirm keeps your changes; Cancel leaves the line as it was.",
            )}
          </p>
        </div>
        <IconButton
          label={t("common.close-dimensions", "Close dimensions")}
          size="sm"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {dimensions.length === 0 ? (
          <p className="dialog-sub">
            {emptyMessage ??
              t(
                "common.no-dimensions-apply-to-this-line",
                "No dimensions apply to this line.",
              )}
          </p>
        ) : (
          dimensions.map((dimension, rowIndex) => {
            const values = valuesById.get(dimension.id) ?? [];
            const activeValues = values.filter((row) => row.is_active);
            const selectedId = draft[dimension.id] ?? "";
            const selectedValue = values.find((row) => row.id === selectedId);
            const selectId = `${idPrefix}-dimension-${dimension.code}`;
            return (
              <Field
                key={dimension.id}
                label={`${dimension.code} · ${dimension.name}`}
                htmlFor={selectId}
                required={isRequired?.(dimension)}
                hint={hintFor?.(dimension, selectedId)}
              >
                <Select
                  id={selectId}
                  ref={rowIndex === 0 ? firstSelectRef : undefined}
                  aria-label={t(
                    "common.dimension-dimension2-for-line-index",
                    "{dimension} ({dimension2}) for line {index}",
                    {
                      dimension: dimension.name,
                      dimension2: dimension.code,
                      index: lineNumber,
                    },
                  )}
                  disabled={disabled}
                  value={selectedId}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      [dimension.id]: event.target.value,
                    }))
                  }
                >
                  <option value="">{t("common.not-set", "Not set")}</option>
                  {selectedValue && !selectedValue.is_active ? (
                    <option value={selectedValue.id}>
                      {selectedValue.code} · {t(
                        "common.selected-value-inactive",
                        "{selectedValue} (inactive)",
                        { selectedValue: selectedValue.name },
                      )}
                    </option>
                  ) : null}
                  {activeValues.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.code} · {row.name}
                    </option>
                  ))}
                </Select>
              </Field>
            );
          })
        )}
        {children?.(draft)}
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose}>{t("common.action-cancel", "Cancel")}</Button>
        <Button
          variant="primary"
          data-testid={confirmTestId}
          onClick={confirm}
        >
          {t("common.action-confirm", "Confirm")}
        </Button>
      </div>
    </Dialog>
  );
}
