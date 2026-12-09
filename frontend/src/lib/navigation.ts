export type NavPath =
  | "/"
  | "/inventory/products"
  | "/master-data/uoms"
  | "/master-data/warehouses"
  | "/master-data/locations"
  | "/master-data/product-categories"
  | "/master-data/product-types"
  | "/master-data/suppliers"
  | "/master-data/customers"
  | "/master-data/customer-groups"
  | "/master-data/payment-terms"
  | "/master-data/payment-methods"
  | "/admin/users"
  | "/admin/roles"
  | "/admin/approvals"
  | "/admin/break-glass"
  | "/audit"
  | "/files"
  | "/finance/accounts"
  | "/finance/journals"
  | "/finance/periods"
  | "/finance/vat-codes"
  | "/finance/charges"
  | "/finance/determination"
  | "/finance/dimensions"
  | "/finance/templates"
  | "/finance/recurring"
  | "/finance/workbench";

export interface NavItem {
  label: string;
  to?: NavPath;
  count?: string;
  stub?: boolean;
}

export interface NavGroup {
  key: string;
  label: string;
  items: NavItem[];
}

/**
 * Sidebar navigation. Stubbed links are deliberately inert until their slice
 * lands. Counts are static sample data used to prove density.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    key: "overview",
    label: "Overview",
    items: [{ label: "Dashboard", to: "/" }],
  },
  {
    key: "inventory",
    label: "Inventory",
    items: [
      { label: "Products", to: "/inventory/products" },
      { label: "Stock", stub: true },
      { label: "Movements", stub: true },
      { label: "Counts", stub: true },
      { label: "Transfers", stub: true },
    ],
  },
  {
    key: "master-data",
    label: "Master Data",
    items: [
      { label: "Units of Measure", to: "/master-data/uoms" },
      { label: "Warehouses", to: "/master-data/warehouses" },
      { label: "Locations", to: "/master-data/locations" },
      { label: "Product Categories", to: "/master-data/product-categories" },
      { label: "Product Types", to: "/master-data/product-types" },
      { label: "Suppliers", to: "/master-data/suppliers" },
      { label: "Customers", to: "/master-data/customers" },
      { label: "Customer Groups", to: "/master-data/customer-groups" },
      { label: "Payment Terms", to: "/master-data/payment-terms" },
      { label: "Payment Methods", to: "/master-data/payment-methods" },
    ],
  },
  {
    key: "purchasing",
    label: "Purchasing",
    items: [
      { label: "Purchase Orders", count: "10", stub: true },
      { label: "Receipts", stub: true },
      { label: "Invoices", stub: true },
    ],
  },
  {
    key: "sales",
    label: "Sales",
    items: [
      { label: "Sales Orders", stub: true },
      { label: "Shipments", stub: true },
      { label: "Invoices", stub: true },
    ],
  },
  {
    key: "finance",
    label: "Finance",
    items: [
      { label: "Accounts", to: "/finance/accounts" },
      { label: "Journals", to: "/finance/journals" },
      { label: "Periods", to: "/finance/periods" },
      { label: "VAT Codes", to: "/finance/vat-codes" },
      { label: "Charges", to: "/finance/charges" },
      { label: "Account Determination", to: "/finance/determination" },
      { label: "Dimensions", to: "/finance/dimensions" },
      { label: "Templates", to: "/finance/templates" },
      { label: "Recurring", to: "/finance/recurring" },
      { label: "Workbench", to: "/finance/workbench" },
      { label: "Reports", count: "4", stub: true },
    ],
  },
  {
    key: "system",
    label: "System",
    items: [
      { label: "Users", to: "/admin/users" },
      { label: "Roles", to: "/admin/roles" },
      { label: "Approvals", to: "/admin/approvals" },
      { label: "Break Glass", to: "/admin/break-glass" },
      { label: "Audit", to: "/audit" },
      { label: "Files", to: "/files" },
      { label: "Settings", stub: true },
    ],
  },
];
