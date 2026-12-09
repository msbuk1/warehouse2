import type { AccountType } from "./api";

export const ACCOUNT_TYPES: { value: AccountType; label: string }[] = [
  { value: "ASSET", label: "ASSET" },
  { value: "LIABILITY", label: "LIABILITY" },
  { value: "EQUITY", label: "EQUITY" },
  { value: "REVENUE", label: "REVENUE" },
  { value: "EXPENSE", label: "EXPENSE" },
];

export const JOURNAL_STATUSES = ["POSTED", "REVERSED"] as const;

export const VAT_APPLIES_TO = [
  { value: "SALES", label: "SALES" },
  { value: "PURCHASE", label: "PURCHASE" },
  { value: "BOTH", label: "BOTH" },
] as const;

export const VAT_CATEGORIES = [
  "standard",
  "reduced",
  "zero",
  "exempt",
  "outside-scope",
] as const;

export const MONTHS = [
  "JANUARY",
  "FEBRUARY",
  "MARCH",
  "APRIL",
  "MAY",
  "JUNE",
  "JULY",
  "AUGUST",
  "SEPTEMBER",
  "OCTOBER",
  "NOVEMBER",
  "DECEMBER",
];
