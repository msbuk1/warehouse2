import { ApiError, apiMutation, apiRequest } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

/** Data load centre (feature 23, stage 1; DL-01..DL-06).
 *
 * One shared engine: definitions arrive from the API in dependency order
 * and are never hard-coded here. Every write carries an Idempotency-Key;
 * callers pass one fresh UUID per click and reuse it for a retry of that
 * click, matching the assistant feature (X-10).
 */

export type ImportDefinition = components["schemas"]["ImportDefinitionResponse"];
export type ImportColumn = components["schemas"]["ImportColumnResponse"];
export type LoadSession = components["schemas"]["LoadSessionResponse"];
export type LoadSessionFile = components["schemas"]["LoadSessionFileResponse"];
export type ImportBatch = components["schemas"]["ImportBatchResponse"];
export type ImportBatchPage = components["schemas"]["Page_ImportBatchResponse_"];
export type MappingProfile = components["schemas"]["MappingProfileResponse"];
export type MappingProfileRequest = components["schemas"]["MappingProfileRequest"];
export type CommitResponse = components["schemas"]["CommitResponse"];
export type ReversalResponse = components["schemas"]["ReversalResponse"];
export type ImportDocumentResult =
  components["schemas"]["ImportDocumentResultResponse"];
export type ImportRowResult = components["schemas"]["ImportRowResultResponse"];
export type ProfileResponse = components["schemas"]["ProfileResponse"];
export type ImportMode = components["schemas"]["ImportMode"];
export type JobResponse = components["schemas"]["JobResponse"];

/** One recipe step pinned on a file (backend loads/recipes.py shape). */
export interface RecipeStep {
  op: string;
  fields?: string[];
  mode?: string;
  find?: string;
  replace?: string;
  domain?: string;
}

/** One issue as the API returns it; severity comes from the server. */
export interface LoadIssueView {
  kind?: string;
  severity?: string;
  stage?: string;
  source_row?: number | null;
  field?: string;
  before?: unknown;
  after?: unknown;
  message?: string;
  target_entity?: string;
}

/** Pre-mapping profile for one source column (no cleanliness score). */
export interface ColumnProfileEntry {
  missing_percent?: string | number;
  unique_count?: number;
  whitespace_issues?: number;
  samples?: string[];
}

/** Post-mapping cleanliness baseline (DL-04); score is a decimal string. */
export interface Cleanliness {
  missing?: number;
  invalid?: number;
  inconsistent?: number;
  scored_cell_count?: number;
  score?: string | null;
}

export interface PlanOperation {
  source_row?: number;
  operation?: string;
  natural_key?: unknown[];
  values?: Record<string, unknown>;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  references?: Record<string, unknown>;
}

/** One transactional document group in a validated execution plan (DL-07). */
export interface PlanDocument {
  group_key?: string;
  source_rows?: number[];
  operations?: Record<string, unknown>[];
}

export interface ExecutionPlan {
  definition_key?: string;
  mode?: string;
  operations?: PlanOperation[];
  documents?: PlanDocument[];
}

export interface MappingPayload {
  mapping: Record<string, string>;
  recipes: RecipeStep[];
  profile_id?: string | null;
  resolved_aliases?: Record<string, unknown>;
}

export interface BatchListParams {
  page: number;
  pageSize: number;
  status?: string;
  definition?: string;
}

const BASE = "/api/v1/imports";

export function templateUrl(definitionKey: string): string {
  return `${BASE}/definitions/${encodeURIComponent(definitionKey)}/template.csv`;
}

export function issuesCsvUrl(batchId: string): string {
  return `${BASE}/${batchId}/issues.csv`;
}

export function errorsCsvUrl(batchId: string): string {
  return `${BASE}/${batchId}/errors.csv`;
}

export function listDefinitions(signal?: AbortSignal): Promise<ImportDefinition[]> {
  return apiRequest<ImportDefinition[]>(`${BASE}/definitions`, { signal });
}

export function createSession(idempotencyKey: string): Promise<LoadSession> {
  return apiMutation<LoadSession>(`${BASE}/sessions`, { idempotencyKey });
}

export function listSessions(signal?: AbortSignal): Promise<LoadSession[]> {
  return apiRequest<LoadSession[]>(`${BASE}/sessions`, { signal });
}

export function getSession(
  sessionId: string,
  signal?: AbortSignal,
): Promise<LoadSession> {
  return apiRequest<LoadSession>(`${BASE}/sessions/${sessionId}`, { signal });
}

export function addSessionFile(
  sessionId: string,
  args: {
    definition: string;
    mode: ImportMode;
    file: File;
    idempotencyKey: string;
    allOrNothing?: boolean;
  },
): Promise<LoadSessionFile> {
  const query = new URLSearchParams({
    definition: args.definition,
    mode: args.mode,
    file_name: args.file.name || "upload.csv",
  });
  if (args.allOrNothing) query.set("all_or_nothing", "true");
  // The raw CSV body is sent as-is; typing the blob keeps the bytes intact.
  const body = new Blob([args.file], { type: "text/csv;charset=utf-8" });
  return apiMutation<LoadSessionFile>(
    `${BASE}/sessions/${sessionId}/files?${query}`,
    { body, idempotencyKey: args.idempotencyKey },
  );
}

export function discardSessionFile(
  sessionId: string,
  fileId: string,
  idempotencyKey: string,
): Promise<LoadSessionFile> {
  return apiMutation<LoadSessionFile>(
    `${BASE}/sessions/${sessionId}/files/${fileId}`,
    { method: "DELETE", idempotencyKey },
  );
}

export function profileSessionFile(
  sessionId: string,
  fileId: string,
  idempotencyKey: string,
): Promise<ProfileResponse> {
  return apiMutation<ProfileResponse>(
    `${BASE}/sessions/${sessionId}/files/${fileId}/profile`,
    { idempotencyKey },
  );
}

export function putSessionMapping(
  sessionId: string,
  fileId: string,
  payload: MappingPayload,
  idempotencyKey: string,
): Promise<LoadSessionFile> {
  return apiMutation<LoadSessionFile>(
    `${BASE}/sessions/${sessionId}/files/${fileId}/mapping`,
    { method: "PUT", body: payload, idempotencyKey },
  );
}

/** Synchronous validation returns the file; over the sync row limit the
 * API answers 202 with a job and the session query carries progress. */
export function validateSessionFile(
  sessionId: string,
  fileId: string,
  idempotencyKey: string,
): Promise<LoadSessionFile | JobResponse> {
  return apiMutation<LoadSessionFile | JobResponse>(
    `${BASE}/sessions/${sessionId}/files/${fileId}/validate`,
    { idempotencyKey },
  );
}

export function commitSession(
  sessionId: string,
  idempotencyKey: string,
): Promise<CommitResponse> {
  return apiMutation<CommitResponse>(
    `${BASE}/sessions/${sessionId}/commit`,
    { idempotencyKey },
  );
}

export function discardSession(
  sessionId: string,
  idempotencyKey: string,
): Promise<LoadSession> {
  return apiMutation<LoadSession>(`${BASE}/sessions/${sessionId}/discard`, {
    idempotencyKey,
  });
}

export function listMappingProfiles(
  definitionKey?: string,
  signal?: AbortSignal,
): Promise<MappingProfile[]> {
  const query = definitionKey ? `?definition_key=${encodeURIComponent(definitionKey)}` : "";
  return apiRequest<MappingProfile[]>(`${BASE}/mapping-profiles${query}`, { signal });
}

export function createMappingProfile(
  payload: MappingProfileRequest,
  idempotencyKey: string,
): Promise<MappingProfile> {
  return apiMutation<MappingProfile>(`${BASE}/mapping-profiles`, {
    body: payload,
    idempotencyKey,
  });
}

export function listBatches(
  params: BatchListParams,
  signal?: AbortSignal,
): Promise<ImportBatchPage> {
  const query = new URLSearchParams({
    page: String(params.page),
    page_size: String(params.pageSize),
  });
  const filters: string[] = [];
  if (params.status) filters.push(`status:${params.status}`);
  if (params.definition) filters.push(`definition:${params.definition}`);
  if (filters.length > 0) query.set("filter", filters.join(","));
  return apiRequest<ImportBatchPage>(`${BASE}?${query}`, { signal });
}

export function getBatch(batchId: string, signal?: AbortSignal): Promise<ImportBatch> {
  return apiRequest<ImportBatch>(`${BASE}/${batchId}`, { signal });
}

export function listBatchDocuments(
  batchId: string,
  signal?: AbortSignal,
): Promise<ImportDocumentResult[]> {
  return apiRequest<ImportDocumentResult[]>(`${BASE}/${batchId}/documents`, { signal });
}

export function reverseBatch(
  batchId: string,
  idempotencyKey: string,
): Promise<ReversalResponse> {
  return apiMutation<ReversalResponse>(`${BASE}/${batchId}/reverse`, {
    idempotencyKey,
  });
}

// --- Narrowing the free-form maps the API returns ---------------------------

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function asList(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> =>
          item !== null && typeof item === "object",
      )
    : [];
}

export function cleanlinessOf(file: LoadSessionFile): Cleanliness {
  return asRecord(file.cleanliness) as Cleanliness;
}

export function columnProfileOf(
  file: LoadSessionFile,
): Record<string, ColumnProfileEntry> {
  return asRecord(file.column_profile) as Record<string, ColumnProfileEntry>;
}

export function issuesOf(file: LoadSessionFile): LoadIssueView[] {
  return (file.issues ?? []) as LoadIssueView[];
}

export function planOf(value: unknown): ExecutionPlan | null {
  const record = asRecord(value);
  return Object.keys(record).length > 0 ? (record as ExecutionPlan) : null;
}

export function planCounts(plan: ExecutionPlan | null): {
  create: number;
  update: number;
  skip: number;
} {
  const counts = { create: 0, update: 0, skip: 0 };
  if (!plan) return counts;
  for (const operation of plan.operations ?? []) {
    const name = operation.operation ?? "";
    if (name === "create" || name === "update" || name === "skip") {
      counts[name] += 1;
    }
  }
  return counts;
}

export function isTransactionalDefinition(
  definition: ImportDefinition | undefined | null,
): boolean {
  return definition?.kind === "TRANSACTIONAL";
}

/** Per-document entries in a transactional batch summary (DL-07). */
export function summaryDocuments(batch: ImportBatch): Record<string, unknown>[] {
  return asList(asRecord(batch.summary).documents);
}

/** Eligibility comes from the approved plan (DL-06): updates only, with at
 * least one update, and no creates. Transactional batches (DL-07) reverse
 * per persisted document, so they are offered when a committed document
 * remains. Legacy batches without a plan are not offered reversal here;
 * the server still answers 409 if asked. */
export function batchIsReversible(batch: ImportBatch): boolean {
  const plan = planOf(batch.approved_plan ?? asRecord(batch.summary).approved_plan);
  const documents = summaryDocuments(batch);
  if (documents.length > 0) {
    return documents.some((document) => document.outcome === "COMMITTED");
  }
  if ((plan?.documents ?? []).length > 0) {
    return batch.status === "COMMITTED";
  }
  if (!plan) return false;
  const counts = planCounts(plan);
  return counts.create === 0 && counts.update > 0;
}

export function summaryCounts(batch: ImportBatch): {
  created: number | null;
  updated: number | null;
  skipped: number | null;
} {
  const summary = asRecord(batch.summary);
  const numberOrNull = (value: unknown): number | null =>
    typeof value === "number" ? value : null;
  return {
    created: numberOrNull(summary.created_rows),
    updated: numberOrNull(summary.updated_rows),
    skipped: numberOrNull(summary.skipped_rows),
  };
}

export function isBatchNotReversible(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  const details = asRecord(error.details);
  return (
    error.code === "BATCH_NOT_REVERSIBLE" ||
    details.error_code === "BATCH_NOT_REVERSIBLE"
  );
}

export interface ReversalConflict {
  natural_key?: unknown[];
  field?: string;
  expected?: unknown;
  current?: unknown;
  source_row?: number;
}

export function reversalConflicts(error: unknown): ReversalConflict[] {
  if (!(error instanceof ApiError)) return [];
  const details = asRecord(error.details);
  return asList(details.conflicts) as ReversalConflict[];
}

export function commitIssues(error: unknown): LoadIssueView[] {
  if (!(error instanceof ApiError)) return [];
  const details = asRecord(error.details);
  return asList(details.issues) as LoadIssueView[];
}

export function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function formatNaturalKey(key: unknown[] | undefined): string {
  return (key ?? []).map((part) => formatCellValue(part)).join(" · ");
}
