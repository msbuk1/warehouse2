import { ApiError, formatApiErrorMessage } from "@/lib/api/client";

export function apiErrorMessage(error: unknown, fallback: string): string {
  return formatApiErrorMessage(error, fallback);
}

export function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}

export function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

export function conflictField(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status !== 409) {
    return null;
  }
  const field = error.details?.field;
  return typeof field === "string" ? field : null;
}
