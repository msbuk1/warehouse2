
import type { components } from "./schema";

import { t } from "@/lib/labels";

export type HealthResponse = components["schemas"]["HealthResponse"];
export type ReadyResponse = components["schemas"]["ReadyResponse"];
export type ErrorResponse = components["schemas"]["ErrorResponse"];

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown> | null;
  readonly requestId: string | null;

  constructor(
    status: number,
    code: string,
    message: string,
    details: Record<string, unknown> | null = null,
    requestId: string | null = null,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

const STALE_VERSION_MESSAGE = /If-Match does not match the current version \((\d+)\)/;

/**
 * The version an If-Match refusal reported, or null for any other error.
 * The server message is the only place the current version is sent back;
 * forms keep the user's edits and need it for a deliberate second save.
 */
export function staleVersionConflict(error: unknown): number | null {
  if (!(error instanceof ApiError)) {
    return null;
  }
  const match = STALE_VERSION_MESSAGE.exec(error.message);
  return match ? Number(match[1]) : null;
}

/**
 * Translate an If-Match refusal into a plain-English recovery message.
 * Every versioned form uses this so a stale save never exposes the raw
 * header wording or leaves the user with only a discard button.
 */
export function formatApiErrorMessage(error: unknown, fallback: string): string {
  const version = staleVersionConflict(error);
  if (version !== null) {
    return t(
      "common.fallback-it-is-now-at-version-version",
      "{fallback} It is now at version {version}. Your edits are still here. Press Save again to save them over the current version, or reload the record to discard them.",
      { fallback, version },
    );
  }
  return error instanceof ApiError ? error.message : fallback;
}

const adoptedIfMatchVersions = new Map<string, number>();

function versionKey(path: string): string {
  return path.split("?")[0] ?? path;
}

export interface ApiRequestOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  idempotencyKey?: string;
}

type MfaRequiredHandler = () => void | Promise<void>;

let mfaRequiredHandler: MfaRequiredHandler | null = null;

/**
 * Register the SPA navigation used when the API rejects a request because the
 * active session must complete an MFA challenge. The composition root wires
 * this to the router; the client stays framework-independent.
 */
export function setMfaRequiredHandler(handler: MfaRequiredHandler | null): void {
  mfaRequiredHandler = handler;
}

async function notifyMfaRequired(): Promise<void> {
  if (mfaRequiredHandler) {
    try {
      await mfaRequiredHandler();
      return;
    } catch {
      // Fall through to a hard navigation rather than swallowing the error.
    }
  }
  if (typeof window !== "undefined") {
    window.location.assign("/mfa");
  }
}

export const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "";

function isErrorResponse(value: unknown): value is ErrorResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof (value as { error?: unknown }).error === "object"
  );
}

export async function parseError(response: Response): Promise<ApiError> {
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (isErrorResponse(payload)) {
    return new ApiError(
      response.status,
      payload.error.code,
      payload.error.message,
      payload.error.details ?? null,
      payload.error.request_id ?? null,
    );
  }

  return new ApiError(
    response.status,
    `http_${response.status}`,
    response.statusText || t("common.the-request-failed", "The request failed."),
  );
}

export interface ApiResult<T> {
  data: T;
  etag: string | null;
}

const ETAG_ENCODING_SUFFIX = /-(?:gzip|zstd|br|deflate|identity)$/i;

/**
 * Normalise an ETag received through a compressing reverse proxy.
 *
 * Proxies such as Caddy rewrite `"2"` to `"2-gzip"` or `W/"2-zstd"` when they
 * encode a response. The API versions aggregates with a strong quoted number
 * and expects that form back in `If-Match`, so strip the weak prefix, quotes
 * and encoding suffix once for every caller.
 */
export function normaliseEtag(raw: string | null): string | null {
  if (raw === null) {
    return null;
  }
  let tag = raw.trim();
  if (tag.slice(0, 2).toLowerCase() === "w/") {
    tag = tag.slice(2).trim();
  }
  tag = tag
    .replace(/^"+|"+$/g, "")
    .trim()
    .replace(ETAG_ENCODING_SUFFIX, "")
    .trim();
  return tag ? `"${tag}"` : null;
}

async function performRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<ApiResult<T>> {
  const { body, idempotencyKey, headers: inputHeaders, ...init } = options;
  const headers = new Headers(inputHeaders);
  const method = (init.method ?? "GET").toUpperCase();
  const key = versionKey(path);
  const sentIfMatch = headers.get("If-Match");
  if (sentIfMatch !== null && method !== "GET") {
    const adopted = adoptedIfMatchVersions.get(key);
    if (adopted !== undefined) {
      headers.set("If-Match", `"${adopted}"`);
    }
  }
  headers.set("Accept", "application/json");
  // A file is sent as it is; anything else is sent as JSON.
  const isFile = body instanceof Blob;
  if (body !== undefined && !isFile) {
    headers.set("Content-Type", "application/json");
  }
  if (idempotencyKey) {
    headers.set("Idempotency-Key", idempotencyKey);
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    credentials: "include",
    ...init,
    headers,
    body: body === undefined || isFile ? body : JSON.stringify(body),
  });

  if (!response.ok) {
    const error = await parseError(response);
    if (sentIfMatch !== null) {
      const currentVersion = staleVersionConflict(error);
      if (currentVersion !== null) {
        adoptedIfMatchVersions.set(key, currentVersion);
      }
    }
    if (error.code === "mfa_required") {
      await notifyMfaRequired();
    }
    throw error;
  }

  adoptedIfMatchVersions.delete(key);
  const etag = normaliseEtag(response.headers.get("ETag"));
  if (response.status === 204) {
    return { data: undefined as T, etag };
  }

  return { data: (await response.json()) as T, etag };
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  return (await performRequest<T>(path, options)).data;
}

/**
 * Reads a record together with its ETag so an edit can send ``If-Match``.
 */
export function apiRequestWithMeta<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<ApiResult<T>> {
  return performRequest<T>(path, options);
}

export interface MutationOptions extends Omit<ApiRequestOptions, "method"> {
  method?: "POST" | "PUT" | "PATCH" | "DELETE";
  idempotencyKey?: string;
}

/**
 * Mutations send an Idempotency-Key by default. Callers may supply a stable
 * key when retrying a command that has already been sent once.
 */
export function apiMutation<T>(
  path: string,
  options: MutationOptions = {},
): Promise<T> {
  const key = options.idempotencyKey ?? crypto.randomUUID();
  return apiRequest<T>(path, { ...options, method: options.method ?? "POST", idempotencyKey: key });
}

/**
 * Mutation variant that also returns the new ETag, used by edit forms to keep
 * the optimistic-concurrency token current after a successful save.
 */
export function apiMutationWithMeta<T>(
  path: string,
  options: MutationOptions = {},
): Promise<ApiResult<T>> {
  const key = options.idempotencyKey ?? crypto.randomUUID();
  return apiRequestWithMeta<T>(path, {
    ...options,
    method: options.method ?? "POST",
    idempotencyKey: key,
  });
}

export function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return apiRequest<HealthResponse>("/api/v1/health", { signal });
}

export function getReady(signal?: AbortSignal): Promise<ReadyResponse> {
  return apiRequest<ReadyResponse>("/api/v1/ready", { signal });
}
