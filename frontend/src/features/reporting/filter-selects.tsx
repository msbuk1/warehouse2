import { useQuery } from "@tanstack/react-query";

import { Select } from "@/components/ui/select";
import {
  productCategoriesQueryOptions,
  productsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import {
  customersQueryOptions,
  suppliersQueryOptions,
} from "@/features/partners/queries";
import { t } from "@/lib/labels";

/**
 * Filter-bar selects shared by the operational reports. Each loads its
 * master list (page size 100) and renders an ALL option with an empty
 * value; the empty string is the unset filter everywhere.
 */

export interface FilterSelectProps {
  id: string;
  label: string;
  value: string;
  allLabel?: string;
  onChange: (value: string) => void;
}

export function WarehouseSelect({
  id,
  label,
  value,
  allLabel = t("reporting.all-warehouses", "All warehouses"),
  onChange,
}: FilterSelectProps) {
  const query = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  return (
    <div className="filter-field">
      <label htmlFor={id}>{label}</label>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{allLabel}</option>
        {(query.data?.data ?? []).map((row) => (
          <option key={row.id} value={row.id}>
            {row.code} · {row.name}
          </option>
        ))}
      </Select>
    </div>
  );
}

export function CategorySelect({
  id,
  label,
  value,
  allLabel = t("reporting.all-categories", "All categories"),
  onChange,
}: FilterSelectProps) {
  const query = useQuery(productCategoriesQueryOptions({ pageSize: 100 }));
  return (
    <div className="filter-field">
      <label htmlFor={id}>{label}</label>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{allLabel}</option>
        {(query.data?.data ?? []).map((row) => (
          <option key={row.code} value={row.code}>
            {row.name}
          </option>
        ))}
      </Select>
    </div>
  );
}

export function ProductSelect({
  id,
  label,
  value,
  allLabel = t("common.all-products", "All products"),
  onChange,
}: FilterSelectProps) {
  const query = useQuery(productsQueryOptions({ pageSize: 100 }));
  return (
    <div className="filter-field">
      <label htmlFor={id}>{label}</label>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{allLabel}</option>
        {(query.data?.data ?? []).map((row) => (
          <option key={row.id} value={row.id}>
            {row.sku} · {row.description}
          </option>
        ))}
      </Select>
    </div>
  );
}

export function SupplierSelect({
  id,
  label,
  value,
  allLabel = t("common.all-suppliers", "All suppliers"),
  onChange,
}: FilterSelectProps) {
  const query = useQuery(suppliersQueryOptions({ pageSize: 100 }));
  return (
    <div className="filter-field">
      <label htmlFor={id}>{label}</label>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{allLabel}</option>
        {(query.data?.data ?? []).map((row) => (
          <option key={row.id} value={row.id}>
            {row.code} · {row.name}
          </option>
        ))}
      </Select>
    </div>
  );
}

export function CustomerSelect({
  id,
  label,
  value,
  allLabel = t("common.all-customers", "All customers"),
  onChange,
}: FilterSelectProps) {
  const query = useQuery(customersQueryOptions({ pageSize: 100 }));
  return (
    <div className="filter-field">
      <label htmlFor={id}>{label}</label>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{allLabel}</option>
        {(query.data?.data ?? []).map((row) => (
          <option key={row.id} value={row.id}>
            {row.code} · {row.name}
          </option>
        ))}
      </Select>
    </div>
  );
}
