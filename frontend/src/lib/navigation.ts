import {
  ArrowRightLeft,
  BadgePercent,
  Banknote,
  BookOpen,
  Box,
  Boxes,
  Calendar,
  CalendarCheck,
  CalendarClock,
  ChartColumn,
  CheckCircle2,
  CircleDollarSign,
  ClipboardCheck,
  ClipboardList,
  Container,
  CreditCard,
  FileMinus2,
  FileText,
  FolderOpen,
  FolderTree,
  HandCoins,
  History,
  Hourglass,
  KeyRound,
  Landmark,
  Languages,
  Layers,
  LayoutTemplate,
  LayoutDashboard,
  Lightbulb,
  ListOrdered,
  MapPin,
  NotebookText,
  Package,
  PackageMinus,
  PackageOpen,
  PenTool,
  PiggyBank,
  Percent,
  Receipt,
  ReceiptText,
  Repeat,
  RotateCcw,
  Route,
  Ruler,
  Scale,
  ScanBarcode,
  ScrollText,
  Settings,
  Settings2,
  Shapes,
  ShieldAlert,
  ShoppingCart,
  Siren,
  Split,
  Target,
  Terminal,
  TrendingUp,
  TriangleAlert,
  Truck,
  Upload,
  Users,
  UsersRound,
  Warehouse,
  Wrench,
  type LucideIcon,
} from "lucide-react";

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
  /** Rail icon; shown in the collapsed sidebar in place of the label. */
  icon: LucideIcon;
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
 * deliberately inert until their slice lands. Every item carries an
 * icon for the collapsed rail; group icons live in sidebar.tsx.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    key: "overview",
    label: t("common.overview", "Overview"),
    items: [
      { label: t("common.dashboard", "Dashboard"), to: "/", icon: LayoutDashboard },
      { label: t("common.files", "Files"), to: "/files", icon: FolderOpen },
    ],
  },
  {
    key: "inventory",
    label: t("common.inventory", "Inventory"),
    items: [
      { label: t("common.stock", "Stock"), to: "/inventory/stock", icon: Boxes },
      { label: t("common.lots", "Lots"), to: "/inventory/lots", icon: Layers },
      { label: t("common.serial-lookup", "Serial Lookup"), to: "/inventory/serials", icon: ScanBarcode },
      { label: t("common.movements", "Movements"), to: "/inventory/movements", icon: ArrowRightLeft },
      { label: t("common.counts", "Counts"), to: "/inventory/counts", icon: ClipboardList },
      {
        label: t("common.transfers", "Transfers"),
        to: "/inventory/movements/new",
        search: { type: "TRANSFER" },
        icon: Truck,
      },
    ],
  },
  {
    key: "master-data",
    label: t("common.master-data", "Master Data"),
    items: [
      { label: t("common.products", "Products"), to: "/inventory/products", icon: Package },
      { label: t("common.units-of-measure", "Units of Measure"), to: "/master-data/uoms", icon: Ruler },
      { label: t("common.warehouses", "Warehouses"), to: "/master-data/warehouses", icon: Warehouse },
      { label: t("common.locations", "Locations"), to: "/master-data/locations", icon: MapPin },
      { label: t("common.product-categories", "Product Categories"), to: "/master-data/product-categories", icon: FolderTree },
      { label: t("common.product-types", "Product Types"), to: "/master-data/product-types", icon: Shapes },
      { label: t("common.suppliers", "Suppliers"), to: "/master-data/suppliers", icon: Truck },
      { label: t("common.supplier-items", "Supplier items"), to: "/master-data/supplier-items", icon: PackageOpen },
      { label: t("common.delivery-terms", "Delivery terms"), to: "/master-data/delivery-terms", icon: ScrollText },
      { label: t("common.customers", "Customers"), to: "/master-data/customers", icon: Users },
      { label: t("common.customer-groups", "Customer Groups"), to: "/master-data/customer-groups", icon: UsersRound },
      { label: t("common.payment-terms", "Payment Terms"), to: "/master-data/payment-terms", icon: CalendarClock },
      { label: t("common.payment-methods", "Payment Methods"), to: "/master-data/payment-methods", icon: CreditCard },
      { label: t("common.fulfilment-methods", "Fulfilment methods"), to: "/master-data/fulfilment-methods", icon: Route },
    ],
  },
  {
    key: "purchasing",
    label: t("common.purchasing", "Purchasing"),
    items: [
      { label: t("common.purchase-orders", "Purchase Orders"), to: "/purchasing/purchase-orders", icon: ShoppingCart },
      { label: t("common.goods-receipts", "Goods Receipts"), to: "/purchasing/goods-receipts", icon: ClipboardCheck },
      { label: t("common.discrepancies", "Discrepancies"), to: "/purchasing/receiving-discrepancies", icon: TriangleAlert },
      { label: t("common.purchase-invoices", "Purchase Invoices"), to: "/purchasing/purchase-invoices", icon: Receipt },
      { label: t("common.purchase-returns", "Purchase Returns"), to: "/purchasing/purchase-returns", icon: RotateCcw },
    ],
  },
  {
    key: "sales",
    label: t("common.sales", "Sales"),
    items: [
      { label: t("common.price-lists", "Price Lists"), to: "/sales/price-lists", icon: ListOrdered },
      { label: t("common.customer-prices", "Customer Prices"), to: "/sales/customer-prices", icon: BadgePercent },
      { label: t("common.discounts", "Discounts"), to: "/sales/discounts", icon: Percent },
      { label: t("common.sales-orders", "Sales Orders"), to: "/sales/sales-orders", icon: FileText },
      { label: t("common.allocations", "Allocations"), to: "/sales/allocations", icon: Split },
      { label: t("common.shipments", "Shipments"), to: "/sales/shipments", icon: Container },
      { label: t("common.sales-invoices", "Sales Invoices"), to: "/sales/sales-invoices", icon: ReceiptText },
      { label: t("common.credit-notes", "Credit Notes"), to: "/sales/credit-notes", icon: FileMinus2 },
      { label: t("common.sales-returns", "Sales Returns"), to: "/sales/sales-returns", icon: PackageMinus },
      { label: t("common.ar-aging", "AR Aging"), to: "/sales/ar-aging", icon: Hourglass },
      { label: t("common.statements", "Statements"), to: "/sales/statements", icon: NotebookText },
      { label: t("common.credit-control", "Credit Control"), to: "/sales/credit-control", icon: ShieldAlert },
    ],
  },
  {
    key: "banking",
    label: t("common.banking", "Banking"),
    items: [
      { label: t("common.bank-accounts", "Bank Accounts"), to: "/finance/bank-accounts", icon: Landmark },
      { label: t("common.bank-reconciliation", "Bank Reconciliation"), to: "/finance/reconciliation", icon: Scale },
      { label: t("common.customer-receipts", "Customer Receipts"), to: "/sales/customer-receipts", icon: HandCoins },
      { label: t("common.customer-cash-allocation", "Customer Cash Allocation"), to: "/sales/customer-credits", icon: Split },
      { label: t("common.supplier-payments", "Supplier Payments"), to: "/purchasing/supplier-payments", icon: CircleDollarSign },
      { label: t("common.supplier-cash-allocation", "Supplier Cash Allocation"), to: "/purchasing/supplier-credits", icon: Split },
      { label: t("common.payment-runs", "Payment Runs"), to: "/purchasing/payment-runs", icon: Banknote },
    ],
  },
  {
    key: "planning",
    label: t("common.planning", "Planning"),
    items: [
      { label: t("common.forecasts", "Forecasts"), to: "/planning/forecasts", icon: TrendingUp },
      { label: t("common.accuracy", "Accuracy"), to: "/planning/accuracy", icon: Target },
      { label: t("common.suggestions", "Suggestions"), to: "/planning/suggestions", icon: Lightbulb },
      { label: t("common.planned-pos", "Planned POs"), to: "/planning/planned-pos", icon: CalendarCheck },
    ],
  },
  {
    key: "finance",
    label: t("common.finance", "Finance"),
    items: [
      { label: t("common.journals", "Journals"), to: "/finance/journals", icon: BookOpen },
      { label: t("common.workbench", "Workbench"), to: "/finance/workbench", icon: Wrench },
      { label: t("common.recurring", "Recurring"), to: "/finance/recurring", icon: Repeat },
      { label: t("common.budgets", "Budgets"), to: "/finance/budgets", icon: PiggyBank },
      { label: t("common.reports", "Reports"), to: "/reports", icon: ChartColumn },
      { label: t("common.query-writer", "Query Writer"), to: "/query-writer", icon: Terminal },
    ],
  },
  {
    key: "ledger-setup",
    label: t("common.ledger-setup", "Ledger Setup"),
    items: [
      { label: t("common.accounts", "Accounts"), to: "/finance/accounts", icon: BookOpen },
      { label: t("common.vat-codes", "VAT Codes"), to: "/finance/vat-codes", icon: Percent },
      { label: t("common.account-determination", "Account Determination"), to: "/finance/determination", icon: Settings2 },
      { label: t("common.dimensions", "Dimensions"), to: "/finance/dimensions", icon: Box },
      { label: t("common.charges", "Charges"), to: "/finance/charges", icon: CircleDollarSign },
      { label: t("common.templates", "Templates"), to: "/finance/templates", icon: LayoutTemplate },
      { label: t("common.periods", "Periods"), to: "/finance/periods", icon: Calendar },
    ],
  },
  {
    key: "system",
    label: t("common.system", "System"),
    items: [
      { label: t("common.users", "Users"), to: "/admin/users", icon: Users },
      { label: t("common.roles", "Roles"), to: "/admin/roles", icon: KeyRound },
      { label: t("common.approvals", "Approvals"), to: "/admin/approvals", icon: CheckCircle2 },
      { label: t("common.break-glass", "Break Glass"), to: "/admin/break-glass", icon: Siren },
      { label: t("common.audit", "Audit"), to: "/audit", icon: History },
      { label: t("common.settings", "Settings"), to: "/system/settings", icon: Settings },
      {
        label: t("imports.load-centre-nav", "Data load"),
        to: "/system/data-load",
        permission: "imports:run",
        icon: Upload,
      },
      { label: t("common.document-designer", "Document Designer"), to: "/system/document-designer", icon: PenTool },
      { label: t("labels.custom-labels-nav", "Custom Labels"), to: "/system/labels", icon: Languages },
    ],
  },
];
