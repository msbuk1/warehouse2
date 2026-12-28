export type NavPath =
  | "/"
  | "/inventory/products"
  | "/inventory/stock"
  | "/inventory/lots"
  | "/inventory/serials"
  | "/inventory/movements"
  | "/inventory/movements/new"
  | "/inventory/counts"
  | "/master-data/uoms"
  | "/master-data/warehouses"
  | "/master-data/locations"
  | "/master-data/product-categories"
  | "/master-data/product-types"
  | "/master-data/suppliers"
  | "/master-data/supplier-items"
  | "/master-data/delivery-terms"
  | "/master-data/customers"
  | "/master-data/customer-groups"
  | "/master-data/payment-terms"
  | "/master-data/payment-methods"
  | "/master-data/fulfilment-methods"
  | "/admin/users"
  | "/admin/roles"
  | "/admin/approvals"
  | "/admin/break-glass"
  | "/audit"
  | "/files"
  | "/system/settings"
  | "/system/document-designer"
  | "/finance/accounts"
  | "/finance/bank-accounts"
  | "/finance/journals"
  | "/finance/reconciliation"
  | "/finance/periods"
  | "/finance/vat-codes"
  | "/finance/charges"
  | "/finance/determination"
  | "/finance/dimensions"
  | "/finance/templates"
  | "/finance/recurring"
  | "/finance/workbench"
  | "/sales/price-lists"
  | "/sales/customer-prices"
  | "/sales/discounts"
  | "/sales/sales-orders"
  | "/sales/allocations"
  | "/sales/shipments"
  | "/sales/sales-invoices"
  | "/sales/credit-notes"
  | "/sales/customer-receipts"
  | "/sales/customer-credits"
  | "/sales/sales-returns"
  | "/sales/ar-aging"
  | "/sales/statements"
  | "/sales/credit-control"
  | "/reports"
  | "/query-writer"
  | "/planning/forecasts"
  | "/planning/accuracy"
  | "/planning/suggestions"
  | "/planning/planned-pos"
  | "/purchasing/purchase-orders"
  | "/purchasing/goods-receipts"
  | "/purchasing/receiving-discrepancies"
  | "/purchasing/purchase-invoices"
  | "/purchasing/payment-runs"
  | "/purchasing/supplier-payments"
  | "/purchasing/supplier-credits"
  | "/purchasing/purchase-returns";

export interface NavItem {
  label: string;
  to?: NavPath;
  /** Optional search params for routes that preset from the query string. */
  search?: Record<string, string>;
  count?: string;
  stub?: boolean;
}

export interface NavGroup {
  key: string;
  label: string;
  items: NavItem[];
}

/**
 * Sidebar navigation, grouped as overview / transactional operations /
 * master data / ledger setup / system configuration. Stubbed links are
 * deliberately inert until their slice lands.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    key: "overview",
    label: "Overview",
    items: [
      { label: "Dashboard", to: "/" },
      { label: "Files", to: "/files" },
    ],
  },
  {
    key: "inventory",
    label: "Inventory",
    items: [
      { label: "Stock", to: "/inventory/stock" },
      { label: "Lots", to: "/inventory/lots" },
      { label: "Serial Lookup", to: "/inventory/serials" },
      { label: "Movements", to: "/inventory/movements" },
      { label: "Counts", to: "/inventory/counts" },
      {
        label: "Transfers",
        to: "/inventory/movements/new",
        search: { type: "TRANSFER" },
      },
    ],
  },
  {
    key: "master-data",
    label: "Master Data",
    items: [
      { label: "Products", to: "/inventory/products" },
      { label: "Units of Measure", to: "/master-data/uoms" },
      { label: "Warehouses", to: "/master-data/warehouses" },
      { label: "Locations", to: "/master-data/locations" },
      { label: "Product Categories", to: "/master-data/product-categories" },
      { label: "Product Types", to: "/master-data/product-types" },
      { label: "Suppliers", to: "/master-data/suppliers" },
      { label: "Supplier items", to: "/master-data/supplier-items" },
      { label: "Delivery terms", to: "/master-data/delivery-terms" },
      { label: "Customers", to: "/master-data/customers" },
      { label: "Customer Groups", to: "/master-data/customer-groups" },
      { label: "Payment Terms", to: "/master-data/payment-terms" },
      { label: "Payment Methods", to: "/master-data/payment-methods" },
      {
        label: "Fulfilment methods",
        to: "/master-data/fulfilment-methods",
      },
    ],
  },
  {
    key: "purchasing",
    label: "Purchasing",
    items: [
      { label: "Purchase Orders", to: "/purchasing/purchase-orders" },
      { label: "Goods Receipts", to: "/purchasing/goods-receipts" },
      { label: "Discrepancies", to: "/purchasing/receiving-discrepancies" },
      { label: "Purchase Invoices", to: "/purchasing/purchase-invoices" },
      { label: "Purchase Returns", to: "/purchasing/purchase-returns" },
    ],
  },
  {
    key: "sales",
    label: "Sales",
    items: [
      { label: "Price Lists", to: "/sales/price-lists" },
      { label: "Customer Prices", to: "/sales/customer-prices" },
      { label: "Discounts", to: "/sales/discounts" },
      { label: "Sales Orders", to: "/sales/sales-orders" },
      { label: "Allocations", to: "/sales/allocations" },
      { label: "Shipments", to: "/sales/shipments" },
      { label: "Sales Invoices", to: "/sales/sales-invoices" },
      { label: "Credit Notes", to: "/sales/credit-notes" },
      { label: "Sales Returns", to: "/sales/sales-returns" },
      { label: "AR Aging", to: "/sales/ar-aging" },
      { label: "Statements", to: "/sales/statements" },
      { label: "Credit Control", to: "/sales/credit-control" },
    ],
  },
  {
    key: "banking",
    label: "Banking",
    items: [
      { label: "Bank Accounts", to: "/finance/bank-accounts" },
      { label: "Bank Reconciliation", to: "/finance/reconciliation" },
      { label: "Customer Receipts", to: "/sales/customer-receipts" },
      { label: "Customer Cash Allocation", to: "/sales/customer-credits" },
      { label: "Supplier Payments", to: "/purchasing/supplier-payments" },
      { label: "Supplier Cash Allocation", to: "/purchasing/supplier-credits" },
      { label: "Payment Runs", to: "/purchasing/payment-runs" },
    ],
  },
  {
    key: "planning",
    label: "Planning",
    items: [
      { label: "Forecasts", to: "/planning/forecasts" },
      { label: "Accuracy", to: "/planning/accuracy" },
      { label: "Suggestions", to: "/planning/suggestions" },
      { label: "Planned POs", to: "/planning/planned-pos" },
    ],
  },
  {
    key: "finance",
    label: "Finance",
    items: [
      { label: "Journals", to: "/finance/journals" },
      { label: "Workbench", to: "/finance/workbench" },
      { label: "Recurring", to: "/finance/recurring" },
      { label: "Reports", to: "/reports" },
      { label: "Query Writer", to: "/query-writer" },
    ],
  },
  {
    key: "ledger-setup",
    label: "Ledger Setup",
    items: [
      { label: "Accounts", to: "/finance/accounts" },
      { label: "VAT Codes", to: "/finance/vat-codes" },
      { label: "Account Determination", to: "/finance/determination" },
      { label: "Dimensions", to: "/finance/dimensions" },
      { label: "Charges", to: "/finance/charges" },
      { label: "Templates", to: "/finance/templates" },
      { label: "Periods", to: "/finance/periods" },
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
      { label: "Settings", to: "/system/settings" },
      { label: "Document Designer", to: "/system/document-designer" },
    ],
  },
];
