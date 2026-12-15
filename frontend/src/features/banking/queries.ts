import { keepPreviousData, queryOptions } from "@tanstack/react-query";

import {
  getBankAccount,
  getReconciliation,
  getSuggestions,
  listBankAccounts,
  listBankTransactions,
  listCandidates,
  listReconciliations,
  type BankAccountListParams,
  type BankTransactionListParams,
  type CandidateListParams,
  type ReconciliationListParams,
} from "./api";

export const bankingKeys = {
  bankAccounts: (params: BankAccountListParams = {}) =>
    ["banking", "bank-accounts", params] as const,
  bankAccount: (bankAccountId: string) =>
    ["banking", "bank-account", bankAccountId] as const,
  reconciliations: (params: ReconciliationListParams = {}) =>
    ["banking", "reconciliations", params] as const,
  reconciliation: (reconciliationId: string) =>
    ["banking", "reconciliation", reconciliationId] as const,
  suggestions: (reconciliationId: string, bankTransactionId: string) =>
    ["banking", "suggestions", reconciliationId, bankTransactionId] as const,
  candidates: (reconciliationId: string, params: CandidateListParams = {}) =>
    ["banking", "candidates", reconciliationId, params] as const,
  bankTransactions: (params: BankTransactionListParams = {}) =>
    ["banking", "bank-transactions", params] as const,
};

export function bankAccountsQueryOptions(params: BankAccountListParams = {}) {
  return queryOptions({
    queryKey: bankingKeys.bankAccounts(params),
    queryFn: ({ signal }) => listBankAccounts(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function bankAccountQueryOptions(bankAccountId: string) {
  return queryOptions({
    queryKey: bankingKeys.bankAccount(bankAccountId),
    queryFn: ({ signal }) => getBankAccount(bankAccountId, signal),
    enabled: Boolean(bankAccountId),
  });
}

export function reconciliationsQueryOptions(params: ReconciliationListParams = {}) {
  return queryOptions({
    queryKey: bankingKeys.reconciliations(params),
    queryFn: ({ signal }) => listReconciliations(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function reconciliationQueryOptions(reconciliationId: string) {
  return queryOptions({
    queryKey: bankingKeys.reconciliation(reconciliationId),
    queryFn: ({ signal }) => getReconciliation(reconciliationId, signal),
    enabled: Boolean(reconciliationId),
  });
}

export function suggestionsQueryOptions(
  reconciliationId: string,
  bankTransactionId: string,
) {
  return queryOptions({
    queryKey: bankingKeys.suggestions(reconciliationId, bankTransactionId),
    queryFn: ({ signal }) =>
      getSuggestions(reconciliationId, bankTransactionId, signal),
    enabled: Boolean(reconciliationId && bankTransactionId),
  });
}

export function candidatesQueryOptions(
  reconciliationId: string,
  params: CandidateListParams = {},
) {
  return queryOptions({
    queryKey: bankingKeys.candidates(reconciliationId, params),
    queryFn: ({ signal }) => listCandidates(reconciliationId, params, signal),
    enabled: Boolean(reconciliationId),
    placeholderData: keepPreviousData,
  });
}

export function bankTransactionsQueryOptions(params: BankTransactionListParams = {}) {
  return queryOptions({
    queryKey: bankingKeys.bankTransactions(params),
    queryFn: ({ signal }) => listBankTransactions(params, signal),
    placeholderData: keepPreviousData,
  });
}
