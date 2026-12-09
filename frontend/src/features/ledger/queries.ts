import { queryOptions } from "@tanstack/react-query";

import {
  getAccount,
  getAccountingSettings,
  getJournal,
  getVatCode,
  listAccounts,
  listAllAccounts,
  listFiscalYears,
  listJournals,
  listPeriods,
  listVatCodes,
  type AccountListParams,
  type JournalListParams,
} from "./api";

export const ledgerKeys = {
  accounts: (params: AccountListParams) =>
    ["ledger", "accounts", params] as const,
  account: (accountId: string) => ["ledger", "account", accountId] as const,
  journals: (params: JournalListParams) =>
    ["ledger", "journals", params] as const,
  journal: (journalId: string) => ["ledger", "journal", journalId] as const,
  fiscalYears: () => ["ledger", "fiscal-years"] as const,
  periods: () => ["ledger", "periods"] as const,
  settings: () => ["ledger", "accounting-settings"] as const,
  vatCodes: () => ["ledger", "vat-codes"] as const,
  vatCode: (vatCodeId: string) => ["ledger", "vat-code", vatCodeId] as const,
};

export function accountsQueryOptions(params: AccountListParams = {}) {
  return queryOptions({
    queryKey: ledgerKeys.accounts(params),
    queryFn: ({ signal }) => listAccounts(params, signal),
  });
}

/**
 * The full filtered account set under one cache key (filters only, no page),
 * for screens that need the whole hierarchy rather than one server page.
 */
export function allAccountsQueryOptions(
  params: Omit<AccountListParams, "page" | "pageSize"> = {},
) {
  return queryOptions({
    queryKey: ledgerKeys.accounts(params),
    queryFn: ({ signal }) => listAllAccounts(params, signal),
  });
}

export function accountQueryOptions(accountId: string) {
  return queryOptions({
    queryKey: ledgerKeys.account(accountId),
    queryFn: ({ signal }) => getAccount(accountId, signal),
    enabled: Boolean(accountId),
  });
}

export function journalsQueryOptions(params: JournalListParams = {}) {
  return queryOptions({
    queryKey: ledgerKeys.journals(params),
    queryFn: ({ signal }) => listJournals(params, signal),
  });
}

export function journalQueryOptions(journalId: string) {
  return queryOptions({
    queryKey: ledgerKeys.journal(journalId),
    queryFn: ({ signal }) => getJournal(journalId, signal),
    enabled: Boolean(journalId),
  });
}

export function fiscalYearsQueryOptions() {
  return queryOptions({
    queryKey: ledgerKeys.fiscalYears(),
    queryFn: ({ signal }) => listFiscalYears(signal),
  });
}

export function periodsQueryOptions() {
  return queryOptions({
    queryKey: ledgerKeys.periods(),
    queryFn: ({ signal }) => listPeriods(signal),
  });
}

export function accountingSettingsQueryOptions() {
  return queryOptions({
    queryKey: ledgerKeys.settings(),
    queryFn: ({ signal }) => getAccountingSettings(signal),
  });
}

export function vatCodesQueryOptions() {
  return queryOptions({
    queryKey: ledgerKeys.vatCodes(),
    queryFn: ({ signal }) => listVatCodes(signal),
  });
}

export function vatCodeQueryOptions(vatCodeId: string) {
  return queryOptions({
    queryKey: ledgerKeys.vatCode(vatCodeId),
    queryFn: ({ signal }) => getVatCode(vatCodeId, signal),
    enabled: Boolean(vatCodeId),
  });
}
