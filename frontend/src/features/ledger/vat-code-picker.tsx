import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { LookupField } from "@/components/ui/lookup-field";
import { sentenceCase } from "@/lib/wording";
import type { VatCodeOut } from "./api";
import { vatCodesQueryOptions } from "./queries";

const vatCodePickerColumns: EntityPickerColumn<VatCodeOut>[] = [
  {
    key: "code",
    header: "Code",
    render: (row) => <span className="sku">{row.code}</span>,
  },
  {
    key: "name",
    header: "VAT code",
    render: (row) => row.name,
  },
  {
    key: "category",
    header: "Category",
    render: (row) => row.category,
  },
  {
    key: "appliesTo",
    header: "Applies to",
    render: (row) => sentenceCase(row.applies_to) ?? "Both",
  },
  {
    key: "status",
    header: "Status",
    render: (row) => (row.is_active ? "Active" : "Inactive"),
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
  placeholder = "No VAT code",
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
        ? "Loading…"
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
            ? "Optional · Code only, never a rate."
            : "The VAT code catalogue requires accounting:vat:view.")
        }
        error={
          error ??
          (canViewVatCodes && vatCodesQuery.isError
            ? "The VAT code catalogue could not be loaded."
            : undefined)
        }
        onBrowse={() => setPickerOpen(true)}
        onClear={
          value
            ? () => onChange("")
            : undefined
        }
        browseLabel={browseLabel ?? "Browse VAT codes"}
        testId={testId}
      />
      <EntityPicker
        open={pickerOpen}
        title="Select VAT code"
        searchLabel="Search VAT codes"
        searchPlaceholder="Search code or name"
        caption="VAT codes with code, name, category, applies-to and status."
        records={vatCodesQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name} ${row.category}`}
        columns={vatCodePickerColumns}
        loading={vatCodesQuery.isPending}
        error={
          vatCodesQuery.isError
            ? "The VAT code catalogue could not be loaded."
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
