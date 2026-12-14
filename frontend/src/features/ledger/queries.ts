import {
  keepPreviousData,
  queryOptions,
  type QueryClient,
} from "@tanstack/react-query";

import {
  cancelScheduledReversal,
  createDeterminationRule,
  createDimension,
  createDimensionValue,
  createJournalTemplate,
  createRecurringJournal,
  deactivateDeterminationRule,
  deactivateDimension,
  deactivateDimensionValue,
  deactivateJournalTemplate,
  deactivateRecurringJournal,
  getAccount,
  getAccountingSettings,
  getDeterminationRule,
  getDimension,
  getDimensionDefaults,
  getAccountBalance,
  getEffectiveAccount,
  getJournal,
  getJournalScheduledReversal,
  getJournalTemplate,
  getRecurringJournal,
  getVatCode,
  listAccountMovements,
  listAccounts,
  listAllAccounts,
  listDeterminationRules,
  listDimensionValues,
  listDimensions,
  listFiscalYears,
  listJournalTemplates,
  listJournals,
  listPeriods,
  listRecurringJournalRuns,
  listRecurringJournals,
  listScheduledReversals,
  listVatCodes,
  postRecurringJournalRun,
  putDimensionDefaults,
  skipRecurringJournalRun,
  updateDeterminationRule,
  updateDimension,
  updateDimensionValue,
  updateJournalTemplate,
  updateRecurringJournal,
  updateRecurringJournalRunLines,
  type AccountListParams,
  type AccountMovementsParams,
  type DeterminationListParams,
  type DeterminationRuleCreateInput,
  type DeterminationRuleUpdateInput,
  type DimensionCreateInput,
  type DimensionDefaultEntry,
  type DimensionDefaultsPutInput,
  type DimensionListParams,
  type DimensionOwnerType,
  type DimensionUpdateInput,
  type DimensionValueCreateInput,
  type DimensionValueUpdateInput,
  type EffectiveAccountParams,
  type JournalListParams,
  type JournalTemplateCreateInput,
  type JournalTemplateUpdateInput,
  type RecurringJournalCreateInput,
  type RecurringJournalUpdateInput,
  type RecurringListParams,
  type RecurringRunListParams,
  type RecurringRunStatus,
  type ScheduledReversalListParams,
  type ScheduledReversalStatus,
  type TemplateLineInput,
  type TemplateListParams,
} from "./api";

export const ledgerKeys = {
  accounts: (params: AccountListParams) =>
    ["ledger", "accounts", params] as const,
  account: (accountId: string) => ["ledger", "account", accountId] as const,
  accountBalance: (accountId: string, asAt: string) =>
    ["ledger", "account-balance", accountId, asAt] as const,
  accountMovements: (accountId: string, params: AccountMovementsParams) =>
    ["ledger", "account-movements", accountId, params] as const,
  journals: (params: JournalListParams) =>
    ["ledger", "journals", params] as const,
  journal: (journalId: string) => ["ledger", "journal", journalId] as const,
  fiscalYears: () => ["ledger", "fiscal-years"] as const,
  periods: () => ["ledger", "periods"] as const,
  settings: () => ["ledger", "accounting-settings"] as const,
  vatCodes: () => ["ledger", "vat-codes"] as const,
  vatCode: (vatCodeId: string) => ["ledger", "vat-code", vatCodeId] as const,
  templates: (params: TemplateListParams = {}) =>
    ["ledger", "journal-templates", params] as const,
  template: (templateId: string) =>
    ["ledger", "journal-template", templateId] as const,
  recurringJournals: (params: RecurringListParams = {}) =>
    ["ledger", "recurring-journals", params] as const,
  recurringJournal: (recurringId: string) =>
    ["ledger", "recurring-journal", recurringId] as const,
  recurringRuns: (params: RecurringRunListParams = {}) =>
    ["ledger", "recurring-runs", params] as const,
  scheduledReversals: (params: ScheduledReversalListParams = {}) =>
    ["ledger", "scheduled-reversals", params] as const,
  journalScheduledReversal: (journalId: string) =>
    ["ledger", "journal-scheduled-reversal", journalId] as const,
  determinationRules: (params: DeterminationListParams = {}) =>
    ["ledger", "determination-rules", params] as const,
  determinationRule: (ruleId: string) =>
    ["ledger", "determination-rule", ruleId] as const,
  determinationEffective: (params: EffectiveAccountParams) =>
    ["ledger", "determination-effective", params] as const,
  dimensions: (params: DimensionListParams = {}) =>
    ["ledger", "dimensions", params] as const,
  dimension: (dimensionId: string) =>
    ["ledger", "dimension", dimensionId] as const,
  dimensionValues: (dimensionId: string) =>
    ["ledger", "dimension-values", dimensionId] as const,
  dimensionDefaults: (ownerType: DimensionOwnerType, ownerId: string) =>
    ["ledger", "dimension-defaults", ownerType, ownerId] as const,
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

export function accountBalanceQueryOptions(accountId: string, asAt?: string) {
  return queryOptions({
    queryKey: ledgerKeys.accountBalance(accountId, asAt ?? ""),
    queryFn: ({ signal }) => getAccountBalance(accountId, asAt, signal),
    enabled: Boolean(accountId),
  });
}

export function accountMovementsQueryOptions(
  accountId: string,
  params: AccountMovementsParams = {},
) {
  return queryOptions({
    queryKey: ledgerKeys.accountMovements(accountId, params),
    queryFn: ({ signal }) => listAccountMovements(accountId, params, signal),
    enabled: Boolean(accountId),
    // Keep the previous page/filter result visible while the next loads so
    // paging the movements table does not flash the loading state.
    placeholderData: keepPreviousData,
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

// ---------------------------------------------------------------------------
// Feature 06B: templates, recurring journals, runs, scheduled reversals
// ---------------------------------------------------------------------------

export function journalTemplatesQueryOptions(params: TemplateListParams = {}) {
  return queryOptions({
    queryKey: ledgerKeys.templates(params),
    queryFn: ({ signal }) => listJournalTemplates(params, signal),
  });
}

export function journalTemplateQueryOptions(templateId: string) {
  return queryOptions({
    queryKey: ledgerKeys.template(templateId),
    queryFn: ({ signal }) => getJournalTemplate(templateId, signal),
    enabled: Boolean(templateId),
  });
}

export function recurringJournalsQueryOptions(
  params: RecurringListParams = {},
) {
  return queryOptions({
    queryKey: ledgerKeys.recurringJournals(params),
    queryFn: ({ signal }) => listRecurringJournals(params, signal),
  });
}

export function recurringJournalQueryOptions(recurringId: string) {
  return queryOptions({
    queryKey: ledgerKeys.recurringJournal(recurringId),
    queryFn: ({ signal }) => getRecurringJournal(recurringId, signal),
    enabled: Boolean(recurringId),
  });
}

export function recurringRunsQueryOptions(
  params: RecurringRunListParams = {},
) {
  return queryOptions({
    queryKey: ledgerKeys.recurringRuns(params),
    queryFn: ({ signal }) => listRecurringJournalRuns(params, signal),
  });
}

export function scheduledReversalsQueryOptions(
  params: ScheduledReversalListParams = {},
) {
  return queryOptions({
    queryKey: ledgerKeys.scheduledReversals(params),
    queryFn: ({ signal }) => listScheduledReversals(params, signal),
  });
}

export function journalScheduledReversalQueryOptions(journalId: string) {
  return queryOptions({
    queryKey: ledgerKeys.journalScheduledReversal(journalId),
    queryFn: ({ signal }) => getJournalScheduledReversal(journalId, signal),
    enabled: Boolean(journalId),
    // A missing scheduled reversal (404 -> null) is a normal outcome.
    retry: false,
  });
}

// ---------------------------------------------------------------------------
// Feature 06A: GL account determination rules, effective accounts, simulate
// ---------------------------------------------------------------------------

export function determinationRulesQueryOptions(
  params: DeterminationListParams = {},
) {
  return queryOptions({
    queryKey: ledgerKeys.determinationRules(params),
    queryFn: ({ signal }) => listDeterminationRules(params, signal),
  });
}

export function determinationRuleQueryOptions(ruleId: string) {
  return queryOptions({
    queryKey: ledgerKeys.determinationRule(ruleId),
    queryFn: ({ signal }) => getDeterminationRule(ruleId, signal),
    enabled: Boolean(ruleId),
  });
}

export function effectiveAccountQueryOptions(
  params: EffectiveAccountParams,
  enabled = true,
) {
  return queryOptions({
    queryKey: ledgerKeys.determinationEffective(params),
    queryFn: ({ signal }) => getEffectiveAccount(params, signal),
    enabled,
  });
}

function invalidateDetermination(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "determination-rules"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "determination-rule"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "determination-effective"],
  });
}

export async function createDeterminationRuleAndInvalidate(
  queryClient: QueryClient,
  input: DeterminationRuleCreateInput,
) {
  const created = await createDeterminationRule(input);
  invalidateDetermination(queryClient);
  return created;
}

export async function updateDeterminationRuleAndInvalidate(
  queryClient: QueryClient,
  ruleId: string,
  input: DeterminationRuleUpdateInput,
  etag: string | null,
) {
  const updated = await updateDeterminationRule(ruleId, input, etag);
  invalidateDetermination(queryClient);
  return updated;
}

export async function deactivateDeterminationRuleAndInvalidate(
  queryClient: QueryClient,
  ruleId: string,
) {
  const updated = await deactivateDeterminationRule(ruleId);
  invalidateDetermination(queryClient);
  return updated;
}

// Mutation helpers: call the API, then invalidate the ["ledger", ...] keys
// the action can affect. Pages wire these into useMutation.

function invalidateTemplates(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "journal-templates"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "journal-template"],
  });
}

function invalidateRecurring(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "recurring-journals"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "recurring-journal"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "recurring-runs"],
  });
}

function invalidateWorkbench(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "recurring-runs"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "scheduled-reversals"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "journal-scheduled-reversal"],
  });
  void queryClient.invalidateQueries({ queryKey: ["ledger", "journals"] });
  void queryClient.invalidateQueries({ queryKey: ["ledger", "journal"] });
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "recurring-journals"],
  });
}

export async function createJournalTemplateAndInvalidate(
  queryClient: QueryClient,
  input: JournalTemplateCreateInput,
) {
  const created = await createJournalTemplate(input);
  invalidateTemplates(queryClient);
  return created;
}

export async function updateJournalTemplateAndInvalidate(
  queryClient: QueryClient,
  templateId: string,
  input: JournalTemplateUpdateInput,
) {
  const updated = await updateJournalTemplate(templateId, input);
  invalidateTemplates(queryClient);
  return updated;
}

export async function deactivateJournalTemplateAndInvalidate(
  queryClient: QueryClient,
  templateId: string,
) {
  const updated = await deactivateJournalTemplate(templateId);
  invalidateTemplates(queryClient);
  return updated;
}

export async function createRecurringJournalAndInvalidate(
  queryClient: QueryClient,
  input: RecurringJournalCreateInput,
) {
  const created = await createRecurringJournal(input);
  invalidateRecurring(queryClient);
  return created;
}

export async function updateRecurringJournalAndInvalidate(
  queryClient: QueryClient,
  recurringId: string,
  input: RecurringJournalUpdateInput,
) {
  const updated = await updateRecurringJournal(recurringId, input);
  invalidateRecurring(queryClient);
  return updated;
}

export async function deactivateRecurringJournalAndInvalidate(
  queryClient: QueryClient,
  recurringId: string,
) {
  const updated = await deactivateRecurringJournal(recurringId);
  invalidateRecurring(queryClient);
  return updated;
}

export async function updateRecurringRunLinesAndInvalidate(
  queryClient: QueryClient,
  runId: string,
  lines: TemplateLineInput[],
) {
  const updated = await updateRecurringJournalRunLines(runId, lines);
  invalidateWorkbench(queryClient);
  return updated;
}

export async function postRecurringRunAndInvalidate(
  queryClient: QueryClient,
  runId: string,
) {
  const journal = await postRecurringJournalRun(runId);
  invalidateWorkbench(queryClient);
  return journal;
}

export async function skipRecurringRunAndInvalidate(
  queryClient: QueryClient,
  runId: string,
  reason: string,
) {
  const updated = await skipRecurringJournalRun(runId, reason);
  invalidateWorkbench(queryClient);
  return updated;
}

export async function cancelScheduledReversalAndInvalidate(
  queryClient: QueryClient,
  reversalId: string,
  reason: string,
) {
  const updated = await cancelScheduledReversal(reversalId, reason);
  invalidateWorkbench(queryClient);
  return updated;
}

export type { RecurringRunStatus, ScheduledReversalStatus };

// ---------------------------------------------------------------------------
// Feature 06D: accounting-dimension registry, values and master defaults
// ---------------------------------------------------------------------------

export function dimensionsQueryOptions(params: DimensionListParams = {}) {
  return queryOptions({
    queryKey: ledgerKeys.dimensions(params),
    queryFn: ({ signal }) => listDimensions(params, signal),
  });
}

export function dimensionQueryOptions(dimensionId: string) {
  return queryOptions({
    queryKey: ledgerKeys.dimension(dimensionId),
    queryFn: ({ signal }) => getDimension(dimensionId, signal),
    enabled: Boolean(dimensionId),
  });
}

export function dimensionValuesQueryOptions(dimensionId: string) {
  return queryOptions({
    queryKey: ledgerKeys.dimensionValues(dimensionId),
    queryFn: ({ signal }) => listDimensionValues(dimensionId, signal),
    enabled: Boolean(dimensionId),
  });
}

export function dimensionDefaultsQueryOptions(
  ownerType: DimensionOwnerType,
  ownerId: string,
) {
  return queryOptions({
    queryKey: ledgerKeys.dimensionDefaults(ownerType, ownerId),
    queryFn: ({ signal }) => getDimensionDefaults(ownerType, ownerId, signal),
    enabled: Boolean(ownerType && ownerId),
  });
}

function invalidateDimensions(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ["ledger", "dimensions"] });
  void queryClient.invalidateQueries({ queryKey: ["ledger", "dimension"] });
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "dimension-values"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["ledger", "dimension-defaults"],
  });
}

export async function createDimensionAndInvalidate(
  queryClient: QueryClient,
  input: DimensionCreateInput,
) {
  const created = await createDimension(input);
  invalidateDimensions(queryClient);
  return created;
}

export async function updateDimensionAndInvalidate(
  queryClient: QueryClient,
  dimensionId: string,
  input: DimensionUpdateInput,
  etag: string | null,
) {
  const updated = await updateDimension(dimensionId, input, etag);
  invalidateDimensions(queryClient);
  return updated;
}

export async function deactivateDimensionAndInvalidate(
  queryClient: QueryClient,
  dimensionId: string,
) {
  const updated = await deactivateDimension(dimensionId);
  invalidateDimensions(queryClient);
  return updated;
}

export async function createDimensionValueAndInvalidate(
  queryClient: QueryClient,
  dimensionId: string,
  input: DimensionValueCreateInput,
) {
  const created = await createDimensionValue(dimensionId, input);
  invalidateDimensions(queryClient);
  return created;
}

export async function updateDimensionValueAndInvalidate(
  queryClient: QueryClient,
  dimensionId: string,
  valueId: string,
  input: DimensionValueUpdateInput,
) {
  const updated = await updateDimensionValue(dimensionId, valueId, input);
  invalidateDimensions(queryClient);
  return updated;
}

export async function deactivateDimensionValueAndInvalidate(
  queryClient: QueryClient,
  dimensionId: string,
  valueId: string,
) {
  const updated = await deactivateDimensionValue(dimensionId, valueId);
  invalidateDimensions(queryClient);
  return updated;
}

export async function saveDimensionDefaultsAndInvalidate(
  queryClient: QueryClient,
  input: DimensionDefaultsPutInput,
) {
  const saved = await putDimensionDefaults(input);
  void queryClient.invalidateQueries({
    queryKey: ledgerKeys.dimensionDefaults(input.owner_type, input.owner_id),
  });
  return saved;
}

export type { DimensionDefaultEntry };
