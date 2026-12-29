import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { LookupField } from "@/components/ui/lookup-field";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";
import type { VatCodeOut } from "./api";
import { vatCodesQueryOptions } from "./queries";

const vatCodePickerColumns: EntityPickerColumn<VatCodeOut>[] = [
  {
    key: "code",
    header: t("common.code", "Code"),
    render: (row) => <span className="sku">{row.code}</span>,
  },
  {
    key: "name",
    header: t("common.vat-code", "VAT code"),
    render: (row) => row.name,
  },
  {
    key: "category",
    header: t("common.category", "Category"),
    render: (row) => row.category,
  },
  {
    key: "appliesTo",
    header: t("ledger.applies-to", "Applies to"),
    render: (row) => sentenceCase(row.applies_to) ?? t("ledger.both", "Both"),
  },
  {
    key: "status",
    header: t("common.status", "Status"),
    render: (row) => (row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")),
  },
];

export interface VatCodePickerProps {
  id: string;
  label: string;
  value: string;
  onChange: (vatCodeId: string) => void;
  canViewVatCodes: boolean;
  disabled?: boolean;
  required?: boolean;
  hint?: string;
  error?: string;
  placeholder?: string;
  browseLabel?: string;
  testId?: string;
  /** Shown when the selected code is not in the loaded list (e.g. view denied). */
  fallbackLabel?: string;
}

/**
 * Nullable VAT-code picker (amendment): foreign keys are picked, never
 * typed. The code itself is stored; rates are never copied onto the record.
 */
export function VatCodePicker({
  id,
  label,
  value,
  onChange,
  canViewVatCodes,
  disabled = false,
  required = false,
  hint,
  error,
  placeholder = t("common.no-vat-code", "No VAT code"),
  browseLabel,
  testId,
  fallbackLabel,
}: VatCodePickerProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const vatCodesQuery = useQuery({
    ...vatCodesQueryOptions(),
    enabled: canViewVatCodes,
  });

  const selected = (vatCodesQuery.data?.data ?? []).find(
    (row) => row.id === value,
  );
  const display = selected
    ? `${selected.code} · ${selected.name}`
    : value && fallbackLabel
      ? fallbackLabel
      : value && vatCodesQuery.isPending && canViewVatCodes
        ? t("common.loading-2", "Loading…")
        : "";

  return (
    <>
      <LookupField
        id={id}
        label={label}
        required={required}
        value={display}
        placeholder={placeholder}
        disabled={disabled || !canViewVatCodes}
        hint={
          hint ??
          (canViewVatCodes
            ? t("ledger.optional-code-only-never-a-rate", "Optional · Code only, never a rate.")
            : t(
              "ledger.the-vat-code-catalogue-requires-accounting-vat",
              "The VAT code catalogue requires accounting:vat:view.",
            ))
        }
        error={
          error ??
          (canViewVatCodes && vatCodesQuery.isError
            ? t("ledger.the-vat-code-catalogue-could-not-be", "The VAT code catalogue could not be loaded.")
            : undefined)
        }
        onBrowse={() => setPickerOpen(true)}
        onClear={
          value
            ? () => onChange("")
            : undefined
        }
        browseLabel={browseLabel ?? t("common.browse-vat-codes", "Browse VAT codes")}
        testId={testId}
      />
      <EntityPicker
        open={pickerOpen}
        title={t("ledger.select-vat-code", "Select VAT code")}
        searchLabel={t("ledger.search-vat-codes", "Search VAT codes")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "ledger.vat-codes-with-code-name-category-applies",
          "VAT codes with code, name, category, applies-to and status.",
        )}
        records={vatCodesQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name} ${row.category}`}
        columns={vatCodePickerColumns}
        loading={vatCodesQuery.isPending}
        error={
          vatCodesQuery.isError
            ? t("ledger.the-vat-code-catalogue-could-not-be", "The VAT code catalogue could not be loaded.")
            : undefined
        }
        addedKeys={value ? [value] : []}
        onSelect={(row) => {
          onChange(row.id);
          setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
}
