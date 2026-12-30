import { queryOptions } from "@tanstack/react-query";

import {
  getBatch,
  getSession,
  listBatchDocuments,
  listBatches,
  listDefinitions,
  listMappingProfiles,
  listSessions,
  type BatchListParams,
  type LoadSessionFile,
} from "./api";

export const importKeys = {
  all: ["imports"] as const,
  definitions: ["imports", "definitions"] as const,
  sessions: ["imports", "sessions"] as const,
  session: (sessionId: string) => ["imports", "sessions", sessionId] as const,
  mappingProfiles: (definitionKey?: string) =>
    ["imports", "mapping-profiles", definitionKey ?? ""] as const,
  batches: (params: BatchListParams) => ["imports", "batches", params] as const,
  batch: (batchId: string) => ["imports", "batches", batchId] as const,
  batchDocuments: (batchId: string) =>
    ["imports", "batches", batchId, "documents"] as const,
};

export function definitionsQueryOptions() {
  return queryOptions({
    queryKey: importKeys.definitions,
    queryFn: ({ signal }) => listDefinitions(signal),
    retry: false,
  });
}

export function sessionsQueryOptions() {
  return queryOptions({
    queryKey: importKeys.sessions,
    queryFn: ({ signal }) => listSessions(signal),
    retry: false,
  });
}

const RUNNING_JOB_STATUSES = new Set(["QUEUED", "RUNNING", "VALIDATING", "PENDING"]);

function fileIsRunning(file: LoadSessionFile): boolean {
  return (
    file.status === "VALIDATING" ||
    (file.job_status !== null &&
      file.job_status !== undefined &&
      RUNNING_JOB_STATUSES.has(file.job_status))
  );
}

/** Polls while an asynchronous validation job runs (owner-scoped session). */
export function sessionQueryOptions(sessionId: string | null) {
  return queryOptions({
    queryKey: importKeys.session(sessionId ?? ""),
    queryFn: ({ signal }) => getSession(sessionId as string, signal),
    enabled: sessionId !== null && sessionId !== "",
    retry: false,
    refetchInterval: (query) => {
      const files = query.state.data?.files ?? [];
      return files.some(fileIsRunning) ? 2000 : false;
    },
  });
}

export function mappingProfilesQueryOptions(definitionKey: string | undefined) {
  return queryOptions({
    queryKey: importKeys.mappingProfiles(definitionKey),
    queryFn: ({ signal }) => listMappingProfiles(definitionKey, signal),
    retry: false,
  });
}

export function batchesQueryOptions(params: BatchListParams) {
  return queryOptions({
    queryKey: importKeys.batches(params),
    queryFn: ({ signal }) => listBatches(params, signal),
    retry: false,
  });
}

export function batchQueryOptions(batchId: string | null) {
  return queryOptions({
    queryKey: importKeys.batch(batchId ?? ""),
    queryFn: ({ signal }) => getBatch(batchId as string, signal),
    enabled: batchId !== null && batchId !== "",
    retry: false,
  });
}

export function batchDocumentsQueryOptions(batchId: string | null, enabled: boolean) {
  return queryOptions({
    queryKey: importKeys.batchDocuments(batchId ?? ""),
    queryFn: ({ signal }) => listBatchDocuments(batchId as string, signal),
    enabled: enabled && batchId !== null && batchId !== "",
    retry: false,
  });
}
