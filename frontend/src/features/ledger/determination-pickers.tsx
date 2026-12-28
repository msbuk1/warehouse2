import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import {
  productCategoriesQueryOptions,
  productsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import {
  customerGroupsQueryOptions,
  customersQueryOptions,
  suppliersQueryOptions,
} from "@/features/partners/queries";
import { sentenceCase } from "@/lib/wording";
import type { AccountOut } from "./api";
import {
  eligibleAccounts,
  type AccountRole,
  type DeterminationDimensionValues,
} from "./constants";
import { allAccountsQueryOptions } from "./queries";

const accountPickerColumns: EntityPickerColumn<AccountOut>[] = [
  {
    key: "code",
    header: "Code",
    render: (row) => <span className="sku">{row.code}</span>,
  },
  { key: "name", header: "Name", render: (row) => row.name },
  { key: "type", header: "Type", render: (row) => sentenceCase(row.account_type) },
  {
    key: "control",
    header: "Control",
    render: (row) => (row.is_control ? "Yes" : "No"),
  },
];

export interface AccountLookupFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (accountId: string) => void;
  /** When set, the picker only offers accounts eligible for this role. */
  role?: AccountRole | string | null;
  disabled?: boolean;
  required?: boolean;
  hint?: string;
  error?: string;
  placeholder?: string;
  browseLabel?: string;
  pickerTitle?: string;
  testId?: string;
}

/** Nullable account picker: foreign keys are picked, never typed. */
export function AccountLookupField({
  id,
  label,
  value,
  onChange,
  role,
  disabled = false,
  required = false,
  hint,
  error,
  placeholder = "No account",
  browseLabel,
  pickerTitle = "Select account",
  testId,
}: AccountLookupFieldProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const accountsQuery = useQuery(allAccountsQueryOptions({}));
  const accountsData = accountsQuery.data?.data;
  const accounts = useMemo(() => accountsData ?? [], [accountsData]);
  const eligible = useMemo(
    () => eligibleAccounts(accounts, role),
    [accounts, role],
  );
  const selected = accounts.find((row) => row.id === value);
  const display = selected
    ? `${selected.code} · ${selected.name}`
    : value
      ? accountsQuery.isPending
        ? "Loading…"
        : "Unknown account"
      : "";

  return (
    <>
      <LookupField
        id={id}
        label={label}
        required={required}
        value={display}
        placeholder={placeholder}
        disabled={disabled}
        hint={hint}
        error={
          error ??
          (accountsQuery.isError
            ? "The chart of accounts could not be loaded."
            : undefined)
        }
        onBrowse={() => setPickerOpen(true)}
        onClear={value ? () => onChange("") : undefined}
        browseLabel={browseLabel ?? `Browse ${label.toLowerCase()}`}
        testId={testId}
      />
      <EntityPicker
        open={pickerOpen}
        title={pickerTitle}
        searchLabel={`Search ${label.toLowerCase()} accounts`}
        searchPlaceholder="Search code or name"
        caption={`Active accounts that can be used as the ${label.toLowerCase()}.${
          role ? ` Only accounts eligible for role ${role} are listed.` : ""
        }`}
        records={eligible}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name} ${row.account_type}`}
        columns={accountPickerColumns}
        loading={accountsQuery.isPending}
        error={
          accountsQuery.isError
            ? "The chart of accounts could not be loaded."
            : undefined
        }
        addedKeys={value ? [value] : []}
        emptyMessage="No eligible accounts"
        onSelect={(row) => {
          onChange(row.id);
          setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
}

interface PickerRow {
  id: string;
  primary: string;
  secondary: string;
  status: string;
}

const pickerRowColumns: EntityPickerColumn<PickerRow>[] = [
  {
    key: "code",
    header: "Code",
    render: (row) => <span className="sku">{row.primary}</span>,
  },
  { key: "name", header: "Name", render: (row) => row.secondary },
  { key: "status", header: "Status", render: (row) => sentenceCase(row.status) },
];

type DimensionFieldKey =
  | "warehouseId"
  | "productCategoryId"
  | "productId"
  | "supplierId"
  | "customerId"
  | "customerGroupId";

interface DimensionFieldConfig {
  key: DimensionFieldKey;
  id: string;
  label: string;
  pickerTitle: string;
  browseLabel: string;
  searchPlaceholder: string;
}

export interface DeterminationDimensionFieldsProps {
  idPrefix: string;
  value: DeterminationDimensionValues;
  onChange: (field: keyof DeterminationDimensionValues, value: string) => void;
  disabled?: boolean;
  includeCustomerGroup?: boolean;
  includeCountry?: boolean;
}

/**
 * The rule-table dimension pickers (GLD-04). Every dimension is shown for
 * every role; the server rejects combinations a role does not allow. A rule
 * with every dimension blank is the company default for its role/type.
 */
export function DeterminationDimensionFields({
  idPrefix,
  value,
  onChange,
  disabled = false,
  includeCustomerGroup = true,
  includeCountry = true,
}: DeterminationDimensionFieldsProps) {
  const [openField, setOpenField] = useState<DimensionFieldKey | null>(null);

  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const categoriesQuery = useQuery(
    productCategoriesQueryOptions({ pageSize: 100 }),
  );
  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));
  const customersQuery = useQuery(customersQueryOptions({ pageSize: 100 }));
  const customerGroupsQuery = useQuery(
    customerGroupsQueryOptions({ pageSize: 100 }),
  );

  const rowsByField: Record<DimensionFieldKey, PickerRow[]> = {
    warehouseId: (warehousesQuery.data?.data ?? []).map((row) => ({
      id: row.id,
      primary: row.code,
      secondary: row.name,
      status: row.is_active ? "ACTIVE" : "INACTIVE",
    })),
    productCategoryId: (categoriesQuery.data?.data ?? []).map((row) => ({
      id: row.id,
      primary: row.code,
      secondary: row.name,
      status: row.is_active ? "ACTIVE" : "INACTIVE",
    })),
    productId: (productsQuery.data?.data ?? []).map((row) => ({
      id: row.id,
      primary: row.sku,
      secondary: row.description,
      status: row.is_active ? "ACTIVE" : "INACTIVE",
    })),
    supplierId: (suppliersQuery.data?.data ?? []).map((row) => ({
      id: row.id,
      primary: row.code,
      secondary: row.name,
      status: row.is_active ? "ACTIVE" : "INACTIVE",
    })),
    customerId: (customersQuery.data?.data ?? []).map((row) => ({
      id: row.id,
      primary: row.code,
      secondary: row.name,
      status: row.is_active ? "ACTIVE" : "INACTIVE",
    })),
    customerGroupId: (customerGroupsQuery.data?.data ?? []).map((row) => ({
      id: row.id,
      primary: row.code,
      secondary: row.name,
      status: row.is_active ? "ACTIVE" : "INACTIVE",
    })),
  };

  const pendingByField: Record<DimensionFieldKey, boolean> = {
    warehouseId: warehousesQuery.isPending,
    productCategoryId: categoriesQuery.isPending,
    productId: productsQuery.isPending,
    supplierId: suppliersQuery.isPending,
    customerId: customersQuery.isPending,
    customerGroupId: customerGroupsQuery.isPending,
  };

  const fields: DimensionFieldConfig[] = [
    {
      key: "warehouseId",
      id: `${idPrefix}-warehouse`,
      label: "Warehouse",
      pickerTitle: "Select warehouse",
      browseLabel: "Browse warehouses",
      searchPlaceholder: "Search code or name",
    },
    {
      key: "productCategoryId",
      id: `${idPrefix}-product-category`,
      label: "Product category",
      pickerTitle: "Select product category",
      browseLabel: "Browse product categories",
      searchPlaceholder: "Search code or name",
    },
    {
      key: "productId",
      id: `${idPrefix}-product`,
      label: "Product",
      pickerTitle: "Select product",
      browseLabel: "Browse products",
      searchPlaceholder: "Search SKU or description",
    },
    {
      key: "supplierId",
      id: `${idPrefix}-supplier`,
      label: "Supplier",
      pickerTitle: "Select supplier",
      browseLabel: "Browse suppliers",
      searchPlaceholder: "Search code or name",
    },
    {
      key: "customerId",
      id: `${idPrefix}-customer`,
      label: "Customer",
      pickerTitle: "Select customer",
      browseLabel: "Browse customers",
      searchPlaceholder: "Search code or name",
    },
  ];
  if (includeCustomerGroup) {
    fields.push({
      key: "customerGroupId",
      id: `${idPrefix}-customer-group`,
      label: "Customer group",
      pickerTitle: "Select customer group",
      browseLabel: "Browse customer groups",
      searchPlaceholder: "Search code or name",
    });
  }

  const displayFor = (field: DimensionFieldKey): string => {
    const selectedId = value[field];
    if (!selectedId) {
      return "";
    }
    const row = rowsByField[field].find((entry) => entry.id === selectedId);
    if (row) {
      return `${row.primary} · ${row.secondary}`;
    }
    return pendingByField[field] ? "Loading…" : "Unknown";
  };

  const openConfig = fields.find((field) => field.key === openField);

  return (
    <>
      {fields.map((field) => (
        <LookupField
          key={field.key}
          id={field.id}
          label={field.label}
          value={displayFor(field.key)}
          placeholder="No selection"
          disabled={disabled}
          hint="Optional · Leave blank to match any"
          onBrowse={() => setOpenField(field.key)}
          onClear={
            value[field.key]
              ? () => onChange(field.key, "")
              : undefined
          }
          browseLabel={field.browseLabel}
          testId={`${field.id}-display`}
        />
      ))}
      {includeCountry ? (
        <Field
          label="Country"
          htmlFor={`${idPrefix}-country`}
          hint="Optional · ISO alpha-2 code, e.g. GB"
        >
          <Input
            id={`${idPrefix}-country`}
            autoComplete="off"
            maxLength={2}
            disabled={disabled}
            value={value.country}
            onChange={(event) => onChange("country", event.target.value)}
          />
        </Field>
      ) : null}
      <EntityPicker
        open={openField !== null && openConfig !== undefined}
        title={openConfig?.pickerTitle ?? "Select record"}
        searchLabel={`Search ${openConfig?.label.toLowerCase() ?? "records"}`}
        searchPlaceholder={openConfig?.searchPlaceholder ?? "Search code or name"}
        caption={`${openConfig?.label ?? "Records"} that a determination rule can scope on.`}
        records={openField ? rowsByField[openField] : []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.primary} ${row.secondary}`}
        columns={pickerRowColumns}
        loading={openField ? pendingByField[openField] : false}
        emptyMessage="No matches"
        addedKeys={openField && value[openField] ? [value[openField]] : []}
        onSelect={(row) => {
          if (openField) {
            onChange(openField, row.id);
          }
          setOpenField(null);
        }}
        onClose={() => setOpenField(null)}
      />
    </>
  );
}
