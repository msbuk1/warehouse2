import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { LookupField } from "@/components/ui/lookup-field";
import type { VatCodeOut } from "./api";
import { vatCodesQueryOptions } from "./queries";

const vatCodePickerColumns: EntityPickerColumn<VatCodeOut>[] = [
  {
    key: "code",
    header: "CODE",
    render: (row) => <span className="sku">{row.code}</span>,
  },
  {
    key: "name",
    header: "VAT CODE",
    render: (row) => row.name,
  },
  {
    key: "category",
    header: "CATEGORY",
    render: (row) => row.category,
  },
  {
    key: "appliesTo",
    header: "APPLIES TO",
    render: (row) => row.applies_to ?? "BOTH",
  },
  {
    key: "status",
    header: "STATUS",
    render: (row) => (row.is_active ? "ACTIVE" : "INACTIVE"),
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
  placeholder = "NO VAT CODE",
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
        ? "LOADING ..."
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
            ? "OPTIONAL · CODE ONLY, NEVER A RATE."
            : "THE VAT CODE CATALOGUE REQUIRES accounting:vat:view.")
        }
        error={
          error ??
          (canViewVatCodes && vatCodesQuery.isError
            ? "THE VAT CODE CATALOGUE COULD NOT BE LOADED."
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
        title="SELECT VAT CODE"
        searchLabel="Search VAT codes"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="VAT codes with code, name, category, applies-to and status."
        records={vatCodesQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name} ${row.category}`}
        columns={vatCodePickerColumns}
        loading={vatCodesQuery.isPending}
        error={
          vatCodesQuery.isError
            ? "THE VAT CODE CATALOGUE COULD NOT BE LOADED."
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
