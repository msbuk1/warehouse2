import { ApiError, formatApiErrorMessage } from "@/lib/api/client";

export function apiErrorMessage(error: unknown, fallback: string): string {
  return formatApiErrorMessage(error, fallback);
}

export function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/** Mirrors `features/identity/errors.ts`: approve/reject need re-auth first. */
export function isReauthenticationRequired(error: unknown): boolean {
  return error instanceof ApiError && error.code === "reauthentication_required";
}
