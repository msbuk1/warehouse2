import { t } from "@/lib/labels";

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
  | "/system/data-load"
  | "/system/labels"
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
  | "/finance/budgets"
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
  /** When set, the entry is shown only to users holding this permission. */
  permission?: string;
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
    label: t("common.overview", "Overview"),
    items: [
      { label: t("common.dashboard", "Dashboard"), to: "/" },
      { label: t("common.files", "Files"), to: "/files" },
    ],
  },
  {
    key: "inventory",
    label: t("common.inventory", "Inventory"),
    items: [
      { label: t("common.stock", "Stock"), to: "/inventory/stock" },
      { label: t("common.lots", "Lots"), to: "/inventory/lots" },
      { label: t("common.serial-lookup", "Serial Lookup"), to: "/inventory/serials" },
      { label: t("common.movements", "Movements"), to: "/inventory/movements" },
      { label: t("common.counts", "Counts"), to: "/inventory/counts" },
      {
        label: t("common.transfers", "Transfers"),
        to: "/inventory/movements/new",
        search: { type: "TRANSFER" },
      },
    ],
  },
  {
    key: "master-data",
    label: t("common.master-data", "Master Data"),
    items: [
      { label: t("common.products", "Products"), to: "/inventory/products" },
      { label: t("common.units-of-measure", "Units of Measure"), to: "/master-data/uoms" },
      { label: t("common.warehouses", "Warehouses"), to: "/master-data/warehouses" },
      { label: t("common.locations", "Locations"), to: "/master-data/locations" },
      { label: t("common.product-categories", "Product Categories"), to: "/master-data/product-categories" },
      { label: t("common.product-types", "Product Types"), to: "/master-data/product-types" },
      { label: t("common.suppliers", "Suppliers"), to: "/master-data/suppliers" },
      { label: t("common.supplier-items", "Supplier items"), to: "/master-data/supplier-items" },
      { label: t("common.delivery-terms", "Delivery terms"), to: "/master-data/delivery-terms" },
      { label: t("common.customers", "Customers"), to: "/master-data/customers" },
      { label: t("common.customer-groups", "Customer Groups"), to: "/master-data/customer-groups" },
      { label: t("common.payment-terms", "Payment Terms"), to: "/master-data/payment-terms" },
      { label: t("common.payment-methods", "Payment Methods"), to: "/master-data/payment-methods" },
      { label: t("common.fulfilment-methods", "Fulfilment methods"), to: "/master-data/fulfilment-methods" },
    ],
  },
  {
    key: "purchasing",
    label: t("common.purchasing", "Purchasing"),
    items: [
      { label: t("common.purchase-orders", "Purchase Orders"), to: "/purchasing/purchase-orders" },
      { label: t("common.goods-receipts", "Goods Receipts"), to: "/purchasing/goods-receipts" },
      { label: t("common.discrepancies", "Discrepancies"), to: "/purchasing/receiving-discrepancies" },
      { label: t("common.purchase-invoices", "Purchase Invoices"), to: "/purchasing/purchase-invoices" },
      { label: t("common.purchase-returns", "Purchase Returns"), to: "/purchasing/purchase-returns" },
    ],
  },
  {
    key: "sales",
    label: t("common.sales", "Sales"),
    items: [
      { label: t("common.price-lists", "Price Lists"), to: "/sales/price-lists" },
      { label: t("common.customer-prices", "Customer Prices"), to: "/sales/customer-prices" },
      { label: t("common.discounts", "Discounts"), to: "/sales/discounts" },
      { label: t("common.sales-orders", "Sales Orders"), to: "/sales/sales-orders" },
      { label: t("common.allocations", "Allocations"), to: "/sales/allocations" },
      { label: t("common.shipments", "Shipments"), to: "/sales/shipments" },
      { label: t("common.sales-invoices", "Sales Invoices"), to: "/sales/sales-invoices" },
      { label: t("common.credit-notes", "Credit Notes"), to: "/sales/credit-notes" },
      { label: t("common.sales-returns", "Sales Returns"), to: "/sales/sales-returns" },
      { label: t("common.ar-aging", "AR Aging"), to: "/sales/ar-aging" },
      { label: t("common.statements", "Statements"), to: "/sales/statements" },
      { label: t("common.credit-control", "Credit Control"), to: "/sales/credit-control" },
    ],
  },
  {
    key: "banking",
    label: t("common.banking", "Banking"),
    items: [
      { label: t("common.bank-accounts", "Bank Accounts"), to: "/finance/bank-accounts" },
      { label: t("common.bank-reconciliation", "Bank Reconciliation"), to: "/finance/reconciliation" },
      { label: t("common.customer-receipts", "Customer Receipts"), to: "/sales/customer-receipts" },
      { label: t("common.customer-cash-allocation", "Customer Cash Allocation"), to: "/sales/customer-credits" },
      { label: t("common.supplier-payments", "Supplier Payments"), to: "/purchasing/supplier-payments" },
      { label: t("common.supplier-cash-allocation", "Supplier Cash Allocation"), to: "/purchasing/supplier-credits" },
      { label: t("common.payment-runs", "Payment Runs"), to: "/purchasing/payment-runs" },
    ],
  },
  {
    key: "planning",
    label: t("common.planning", "Planning"),
    items: [
      { label: t("common.forecasts", "Forecasts"), to: "/planning/forecasts" },
      { label: t("common.accuracy", "Accuracy"), to: "/planning/accuracy" },
      { label: t("common.suggestions", "Suggestions"), to: "/planning/suggestions" },
      { label: t("common.planned-pos", "Planned POs"), to: "/planning/planned-pos" },
    ],
  },
  {
    key: "finance",
    label: t("common.finance", "Finance"),
    items: [
      { label: t("common.journals", "Journals"), to: "/finance/journals" },
      { label: t("common.workbench", "Workbench"), to: "/finance/workbench" },
      { label: t("common.recurring", "Recurring"), to: "/finance/recurring" },
      { label: t("common.budgets", "Budgets"), to: "/finance/budgets" },
      { label: t("common.reports", "Reports"), to: "/reports" },
      { label: t("common.query-writer", "Query Writer"), to: "/query-writer" },
    ],
  },
  {
    key: "ledger-setup",
    label: t("common.ledger-setup", "Ledger Setup"),
    items: [
      { label: t("common.accounts", "Accounts"), to: "/finance/accounts" },
      { label: t("common.vat-codes", "VAT Codes"), to: "/finance/vat-codes" },
      { label: t("common.account-determination", "Account Determination"), to: "/finance/determination" },
      { label: t("common.dimensions", "Dimensions"), to: "/finance/dimensions" },
      { label: t("common.charges", "Charges"), to: "/finance/charges" },
      { label: t("common.templates", "Templates"), to: "/finance/templates" },
      { label: t("common.periods", "Periods"), to: "/finance/periods" },
    ],
  },
  {
    key: "system",
    label: t("common.system", "System"),
    items: [
      { label: t("common.users", "Users"), to: "/admin/users" },
      { label: t("common.roles", "Roles"), to: "/admin/roles" },
      { label: t("common.approvals", "Approvals"), to: "/admin/approvals" },
      { label: t("common.break-glass", "Break Glass"), to: "/admin/break-glass" },
      { label: t("common.audit", "Audit"), to: "/audit" },
      { label: t("common.settings", "Settings"), to: "/system/settings" },
      {
        label: t("imports.load-centre-nav", "Data load"),
        to: "/system/data-load",
        permission: "imports:run",
      },
      { label: t("common.document-designer", "Document Designer"), to: "/system/document-designer" },
      { label: t("labels.custom-labels-nav", "Custom Labels"), to: "/system/labels" },
    ],
  },
];
