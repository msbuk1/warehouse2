import type {
  AccountOut,
  AccountType,
  DimensionRequiredFor,
} from "./api";
import { sentenceCase } from "@/lib/wording";

export const ACCOUNT_TYPES: { value: AccountType; label: string }[] = [
  { value: "ASSET", label: "Asset" },
  { value: "LIABILITY", label: "Liability" },
  { value: "EQUITY", label: "Equity" },
  { value: "REVENUE", label: "Revenue" },
  { value: "EXPENSE", label: "Expense" },
];

export const JOURNAL_STATUSES = ["POSTED", "REVERSED"] as const;

export const VAT_APPLIES_TO = [
  { value: "SALES", label: "Sales" },
  { value: "PURCHASE", label: "Purchase" },
  { value: "BOTH", label: "Both" },
] as const;

export const VAT_CATEGORIES = [
  "standard",
  "reduced",
  "zero",
  "exempt",
  "outside-scope",
] as const;

/**
 * GL account determination (feature 06A, ADR-0010). Role metadata mirrors
 * the backend table in `determination.ROLE_METADATA` exactly: allowed
 * account types, the control-account flag and the dimension columns a rule
 * may scope on. `supplier_group` is deliberately absent (no such master).
 */
export type AccountRole =
  | "INVENTORY"
  | "COGS"
  | "SALES_REVENUE"
  | "SALES_RETURNS"
  | "PURCHASE_EXPENSE"
  | "PURCHASE_RETURNS"
  | "GRNI"
  | "PURCHASE_PRICE_VARIANCE"
  | "STOCK_ADJUSTMENT_EXPENSE"
  | "AR_CONTROL"
  | "AP_CONTROL"
  | "VAT_OUTPUT"
  | "VAT_INPUT"
  | "VAT_CLEARING"
  | "YEAR_END_CLEARING"
  | "BANK_CHARGES"
  | "INTEREST"
  | "WRITE_OFF"
  | "FREIGHT_IN"
  | "FREIGHT_OUT";

export const ACCOUNT_ROLES: AccountRole[] = [
  "INVENTORY",
  "COGS",
  "SALES_REVENUE",
  "SALES_RETURNS",
  "PURCHASE_EXPENSE",
  "PURCHASE_RETURNS",
  "GRNI",
  "PURCHASE_PRICE_VARIANCE",
  "STOCK_ADJUSTMENT_EXPENSE",
  "AR_CONTROL",
  "AP_CONTROL",
  "VAT_OUTPUT",
  "VAT_INPUT",
  "VAT_CLEARING",
  "YEAR_END_CLEARING",
  "BANK_CHARGES",
  "INTEREST",
  "WRITE_OFF",
  "FREIGHT_IN",
  "FREIGHT_OUT",
];

export type DeterminationTransactionType =
  | "GENERIC"
  | "GOODS_RECEIPT"
  | "SHIPMENT"
  | "STOCK_ADJUSTMENT"
  | "PURCHASE_INVOICE"
  | "SALES_INVOICE"
  | "PAYMENT"
  | "MANUAL_JOURNAL";

export const DETERMINATION_TRANSACTION_TYPES: DeterminationTransactionType[] = [
  "GENERIC",
  "GOODS_RECEIPT",
  "SHIPMENT",
  "STOCK_ADJUSTMENT",
  "PURCHASE_INVOICE",
  "SALES_INVOICE",
  "PAYMENT",
  "MANUAL_JOURNAL",
];

export interface RoleMetadata {
  accountTypes: AccountType[];
  requiresControl: boolean;
  dimensions: string[];
}

export const ROLE_METADATA: Record<AccountRole, RoleMetadata> = {
  INVENTORY: {
    accountTypes: ["ASSET"],
    requiresControl: true,
    dimensions: ["product_id", "product_category_id", "warehouse_id"],
  },
  COGS: {
    accountTypes: ["EXPENSE"],
    requiresControl: false,
    dimensions: ["product_id", "product_category_id", "warehouse_id"],
  },
  SALES_REVENUE: {
    accountTypes: ["REVENUE"],
    requiresControl: false,
    dimensions: [
      "product_id",
      "product_category_id",
      "warehouse_id",
      "customer_id",
      "customer_group_id",
      "country",
    ],
  },
  SALES_RETURNS: {
    accountTypes: ["REVENUE"],
    requiresControl: false,
    dimensions: [
      "product_id",
      "product_category_id",
      "warehouse_id",
      "customer_id",
      "customer_group_id",
      "country",
    ],
  },
  PURCHASE_EXPENSE: {
    accountTypes: ["EXPENSE"],
    requiresControl: false,
    dimensions: [
      "product_id",
      "product_category_id",
      "warehouse_id",
      "supplier_id",
      "country",
    ],
  },
  PURCHASE_RETURNS: {
    accountTypes: ["EXPENSE"],
    requiresControl: false,
    dimensions: ["product_id", "product_category_id", "warehouse_id", "supplier_id"],
  },
  GRNI: { accountTypes: ["LIABILITY"], requiresControl: true, dimensions: [] },
  PURCHASE_PRICE_VARIANCE: {
    accountTypes: ["EXPENSE"],
    requiresControl: false,
    dimensions: ["product_id", "product_category_id", "warehouse_id", "supplier_id"],
  },
  STOCK_ADJUSTMENT_EXPENSE: {
    accountTypes: ["EXPENSE"],
    requiresControl: false,
    dimensions: ["product_id", "product_category_id", "warehouse_id"],
  },
  AR_CONTROL: {
    accountTypes: ["ASSET"],
    requiresControl: true,
    dimensions: ["customer_id", "customer_group_id", "country"],
  },
  AP_CONTROL: {
    accountTypes: ["LIABILITY"],
    requiresControl: true,
    dimensions: ["supplier_id", "country"],
  },
  VAT_OUTPUT: { accountTypes: ["LIABILITY"], requiresControl: false, dimensions: [] },
  VAT_INPUT: { accountTypes: ["ASSET"], requiresControl: false, dimensions: [] },
  VAT_CLEARING: {
    accountTypes: ["LIABILITY", "ASSET"],
    requiresControl: false,
    dimensions: [],
  },
  YEAR_END_CLEARING: {
    accountTypes: ["EQUITY"],
    requiresControl: false,
    dimensions: [],
  },
  BANK_CHARGES: { accountTypes: ["EXPENSE"], requiresControl: false, dimensions: [] },
  INTEREST: { accountTypes: ["EXPENSE"], requiresControl: false, dimensions: [] },
  WRITE_OFF: { accountTypes: ["EXPENSE"], requiresControl: false, dimensions: [] },
  FREIGHT_IN: {
    accountTypes: ["EXPENSE"],
    requiresControl: false,
    dimensions: ["product_id", "product_category_id", "warehouse_id", "supplier_id"],
  },
  FREIGHT_OUT: {
    accountTypes: ["EXPENSE"],
    requiresControl: false,
    dimensions: ["product_id", "product_category_id", "warehouse_id", "customer_id"],
  },
};

/** Roles shown on each master-record posting-accounts panel (GLD-03). */
export const POSTING_ACCOUNT_ROLES: Record<string, AccountRole[]> = {
  product: ["INVENTORY", "COGS", "PURCHASE_PRICE_VARIANCE", "STOCK_ADJUSTMENT_EXPENSE"],
  category: ["INVENTORY", "COGS", "PURCHASE_PRICE_VARIANCE", "STOCK_ADJUSTMENT_EXPENSE"],
  warehouse: ["INVENTORY", "COGS", "PURCHASE_PRICE_VARIANCE", "STOCK_ADJUSTMENT_EXPENSE"],
  supplier: [
    "AP_CONTROL",
    "PURCHASE_EXPENSE",
    "PURCHASE_RETURNS",
    "FREIGHT_IN",
    "PURCHASE_PRICE_VARIANCE",
  ],
  customer: ["AR_CONTROL", "SALES_REVENUE", "SALES_RETURNS", "FREIGHT_OUT"],
  vatCode: ["VAT_OUTPUT", "VAT_INPUT"],
};

/** Display phrases for the backend's machine-readable source labels. */
const SOURCE_LABELS: Record<string, string> = {
  RULE: "Set here",
  RULE_PRODUCT: "Set here",
  RULE_CUSTOMER: "Set here",
  RULE_SUPPLIER: "Set here",
  RULE_CATEGORY: "Inherited from category",
  RULE_WAREHOUSE: "Inherited from warehouse",
  RULE_GROUP: "Inherited from group",
  RULE_COUNTRY: "Country rule",
  COMPANY_DEFAULT: "Company default",
  COMPANY_SETTING: "Company setting",
  VAT_CODE: "From VAT code",
  UNRESOLVED: "Not set",
};

/**
 * Accounts a role may point at (GLD-11): active, non-header, of an allowed
 * type and with the role's control flag. Without a role, any active
 * non-header account is eligible (the server still validates the pairing).
 */
export function eligibleAccounts(
  accounts: AccountOut[],
  role?: AccountRole | string | null,
): AccountOut[] {
  const metadata = role ? ROLE_METADATA[role as AccountRole] : undefined;
  return accounts.filter(
    (account) =>
      account.is_active &&
      !account.is_header &&
      (!metadata ||
        (metadata.accountTypes.includes(account.account_type) &&
          account.is_control === metadata.requiresControl)),
  );
}

export interface DeterminationDimensionValues {
  warehouseId: string;
  productCategoryId: string;
  productId: string;
  supplierId: string;
  customerId: string;
  customerGroupId: string;
  country: string;
}

export const EMPTY_DIMENSIONS: DeterminationDimensionValues = {
  warehouseId: "",
  productCategoryId: "",
  productId: "",
  supplierId: "",
  customerId: "",
  customerGroupId: "",
  country: "",
};

export function sourceLabel(source: string | null | undefined): string {
  if (!source) {
    return "Not set";
  }
  return SOURCE_LABELS[source] ?? sentenceCase(source);
}

/** Feature 06D: when a dimension must be captured (DIM-03). */
export const DIMENSION_REQUIRED_FOR: {
  value: DimensionRequiredFor;
  label: string;
}[] = [
  { value: "NONE", label: "None" },
  { value: "PL_ONLY", label: "Revenue and expense lines" },
  { value: "ALL", label: "All lines" },
];

export function requiredForLabel(value: string | null | undefined): string {
  return (
    DIMENSION_REQUIRED_FOR.find((entry) => entry.value === value)?.label ??
    "None"
  );
}

/** Display phrases for the 06D resolution sources stored on journal lines. */
const DIMENSION_SOURCE_LABELS: Record<string, string> = {
  LINE: "Line",
  SOURCE_LINE: "Source line",
  SOURCE_HEADER: "Source header",
  MASTER: "Master default",
  DEFAULT: "Dimension default",
  NONE: "None",
};

export function dimensionSourceLabel(source: string | null | undefined): string {
  if (!source) {
    return "None";
  }
  return DIMENSION_SOURCE_LABELS[source] ?? sentenceCase(source);
}

export const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
