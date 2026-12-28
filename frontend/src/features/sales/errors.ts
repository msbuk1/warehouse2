import { ApiError, formatApiErrorMessage } from "@/lib/api/client";

export function apiErrorMessage(error: unknown, fallback: string): string {
  return formatApiErrorMessage(error, fallback);
}

export function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}

/** Backend error `details` payload (e.g. credit exposure/limit on a 409). */
export function apiErrorDetails(error: unknown): Record<string, unknown> | null {
  return error instanceof ApiError ? error.details : null;
}

export function detailString(
  error: unknown,
  key: string,
): string | null {
  const details = apiErrorDetails(error);
  const value = details?.[key];
  return typeof value === "string" && value.trim() !== "" ? value : null;
}
