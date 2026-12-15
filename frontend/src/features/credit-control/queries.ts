import { keepPreviousData, queryOptions } from "@tanstack/react-query";

import {
  getReminder,
  getStatement,
  getStatementRun,
  listAccountHistory,
  listDisputesForInvoice,
  listMessageTemplates,
  listPromisesForCustomer,
  listReminderPolicies,
  listReminders,
  listStatements,
  type AccountHistoryParams,
  type ReminderListParams,
  type StatementListParams,
} from "./api";
import { isJobActive } from "./constants";

export const creditControlKeys = {
  statements: (params: StatementListParams = {}) =>
    ["credit-control", "statements", params] as const,
  statement: (statementId: string) =>
    ["credit-control", "statement", statementId] as const,
  statementRun: (runId: string) =>
    ["credit-control", "statement-run", runId] as const,
  reminders: (params: ReminderListParams = {}) =>
    ["credit-control", "reminders", params] as const,
  reminder: (reminderId: string) =>
    ["credit-control", "reminder", reminderId] as const,
  policies: () => ["credit-control", "reminder-policies"] as const,
  templates: () => ["credit-control", "message-templates"] as const,
  disputes: (invoiceId: string) =>
    ["credit-control", "disputes", invoiceId] as const,
  promises: (customerId: string) =>
    ["credit-control", "promises", customerId] as const,
  accountHistory: (customerId: string, params: AccountHistoryParams = {}) =>
    ["credit-control", "account-history", customerId, params] as const,
};

export function statementsQueryOptions(params: StatementListParams = {}) {
  return queryOptions({
    queryKey: creditControlKeys.statements(params),
    queryFn: ({ signal }) => listStatements(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function statementQueryOptions(statementId: string) {
  return queryOptions({
    queryKey: creditControlKeys.statement(statementId),
    queryFn: ({ signal }) => getStatement(statementId, signal),
    enabled: Boolean(statementId),
  });
}

/**
 * Run detail polls while its job is QUEUED/RUNNING (refetchInterval on
 * the query, per the TanStack Query house pattern) and stops once the
 * job reaches a terminal state.
 */
export function statementRunQueryOptions(runId: string) {
  return queryOptions({
    queryKey: creditControlKeys.statementRun(runId),
    queryFn: ({ signal }) => getStatementRun(runId, signal),
    enabled: Boolean(runId),
    refetchInterval: (query) =>
      isJobActive(query.state.data?.job_status) ? 1500 : false,
  });
}

export function remindersQueryOptions(params: ReminderListParams = {}) {
  return queryOptions({
    queryKey: creditControlKeys.reminders(params),
    queryFn: ({ signal }) => listReminders(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function reminderQueryOptions(reminderId: string) {
  return queryOptions({
    queryKey: creditControlKeys.reminder(reminderId),
    queryFn: ({ signal }) => getReminder(reminderId, signal),
    enabled: Boolean(reminderId),
  });
}

export function reminderPoliciesQueryOptions() {
  return queryOptions({
    queryKey: creditControlKeys.policies(),
    queryFn: ({ signal }) => listReminderPolicies({ pageSize: 100 }, signal),
  });
}

export function messageTemplatesQueryOptions() {
  return queryOptions({
    queryKey: creditControlKeys.templates(),
    queryFn: ({ signal }) => listMessageTemplates({ pageSize: 100 }, signal),
  });
}

export function disputesQueryOptions(invoiceId: string) {
  return queryOptions({
    queryKey: creditControlKeys.disputes(invoiceId),
    queryFn: ({ signal }) =>
      listDisputesForInvoice(invoiceId, { pageSize: 100 }, signal),
    enabled: Boolean(invoiceId),
  });
}

export function promisesQueryOptions(customerId: string) {
  return queryOptions({
    queryKey: creditControlKeys.promises(customerId),
    queryFn: ({ signal }) =>
      listPromisesForCustomer(customerId, { pageSize: 100 }, signal),
    enabled: Boolean(customerId),
  });
}

export function accountHistoryQueryOptions(
  customerId: string,
  params: AccountHistoryParams = {},
) {
  return queryOptions({
    queryKey: creditControlKeys.accountHistory(customerId, params),
    queryFn: ({ signal }) => listAccountHistory(customerId, params, signal),
    enabled: Boolean(customerId),
    placeholderData: keepPreviousData,
  });
}
