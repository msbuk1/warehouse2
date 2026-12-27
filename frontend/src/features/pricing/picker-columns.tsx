import type { EntityPickerColumn } from "@/components/ui/entity-picker";
import type {
  ProductCategoryRecord,
  ProductRecord,
  ProductTypeRecord,
} from "@/lib/api/catalog";
import type { CustomerOut } from "@/features/partners/api";
import type { PriceListOut } from "./api";

/** Shared EntityPicker columns/labels for pricing screens (feature 14). */

export const productPickerColumns: EntityPickerColumn<ProductRecord>[] = [
  {
    key: "sku",
    header: "SKU",
    render: (row) => <span className="sku">{row.sku}</span>,
  },
  { key: "description", header: "Product", render: (row) => row.description },
  {
    key: "status",
    header: "Status",
    render: (row) => (row.is_active ? "Active" : "Inactive"),
  },
];

export function productLabel(product: ProductRecord): string {
  return `${product.sku} · ${product.description}`;
}

export const customerPickerColumns: EntityPickerColumn<CustomerOut>[] = [
  {
    key: "code",
    header: "Code",
    render: (row) => <span className="sku">{row.code}</span>,
  },
  { key: "name", header: "Customer", render: (row) => row.name },
  {
    key: "status",
    header: "Status",
    render: (row) => (row.is_active ? "Active" : "Inactive"),
  },
];

export function customerLabel(customer: CustomerOut): string {
  return `${customer.code} · ${customer.name}`;
}

export const categoryPickerColumns: EntityPickerColumn<ProductCategoryRecord>[] =
  [
    {
      key: "code",
      header: "Code",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "name", header: "Category", render: (row) => row.name },
    {
      key: "description",
      header: "Description",
      secondary: true,
      render: (row) => row.description ?? "—",
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (row.is_active ? "Active" : "Inactive"),
    },
  ];

export function categoryLabel(category: ProductCategoryRecord): string {
  return `${category.code} · ${category.name}`;
}

export const productTypePickerColumns: EntityPickerColumn<ProductTypeRecord>[] =
  [
    {
      key: "code",
      header: "Code",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "name", header: "Type", render: (row) => row.name },
    {
      key: "status",
      header: "Status",
      render: (row) => (row.is_active ? "Active" : "Inactive"),
    },
  ];

export function productTypeLabel(productType: ProductTypeRecord): string {
  return `${productType.code} · ${productType.name}`;
}

export const priceListPickerColumns: EntityPickerColumn<PriceListOut>[] = [
  { key: "name", header: "Price list", render: (row) => row.name },
  {
    key: "ranges",
    header: "Ranges",
    numeric: true,
    render: (row) => row.ranges.length,
  },
  {
    key: "products",
    header: "Products",
    numeric: true,
    render: (row) =>
      row.ranges.reduce(
        (total, range) => total + range.products.length,
        0,
      ),
  },
  {
    key: "status",
    header: "Status",
    render: (row) => (row.is_active ? "Active" : "Inactive"),
  },
];
