import { ApiError, formatApiErrorMessage } from "@/lib/api/client";
import { t } from "@/lib/labels";

/** Typed assistant outcomes shown as plain wording (feature 48, AST-03).
 *
 * Every code carries a message written by us on the server; these labels keep
 * the same plain wording under the client's own text control. Nothing here
 * ever shows raw provider text: an unknown code falls back to the server's own
 * plain message, never a provider body. */

/** The house NOT_CONFIGURED envelope: 503 with `details.error_code` set. */
export function isNotConfigured(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    typeof error.details?.error_code === "string" &&
    error.details.error_code === "NOT_CONFIGURED"
  );
}

/** A sensitive action needs a fresh password and MFA code first. */
export function isReauthenticationRequired(error: unknown): boolean {
  return error instanceof ApiError && error.code === "reauthentication_required";
}

/**
 * A failure worth exactly one more try with the same Idempotency-Key (X-10):
 * the request never got an answer, or the server failed before it could give
 * a typed outcome. Not configured, rate limited, budget exhausted and denied
 * are final answers and are never retried.
 */
export function isTransientTestFailure(error: unknown): boolean {
  if (!(error instanceof ApiError)) {
    return true;
  }
  return error.status >= 500 && !isNotConfigured(error);
}

function codeMessage(code: string): string | null {
  switch (code) {
    case "NOT_CONFIGURED":
      return t(
        "assistant.the-assistant-is-not-configured-set-the",
        "The assistant is not configured. Set the WAREHOUSE2_ASSISTANT_* environment variables on the server, then try again.",
      );
    case "RATE_LIMITED":
      return t(
        "assistant.too-many-requests-just-now-try-again",
        "Too many requests just now. Try again in a moment.",
      );
    case "BUDGET_EXHAUSTED":
      return t(
        "assistant.the-daily-ai-budget-is-used-up",
        "The daily AI budget is used up. Try again tomorrow.",
      );
    case "PROVIDER_UNREACHABLE":
      return t(
        "assistant.cant-reach-the-model-service-check-it",
        "Can't reach the model service. Check it is running and that the connection details are right.",
      );
    case "PROVIDER_AUTH":
      return t(
        "assistant.the-model-service-rejected-the-api-key",
        "The model service rejected the API key.",
      );
    case "PROVIDER_MODEL_NOT_FOUND":
      return t(
        "assistant.that-model-is-not-available-on-the",
        "That model is not available on the configured service.",
      );
    case "PROVIDER_REQUEST":
      return t(
        "assistant.the-model-service-rejected-the-request",
        "The model service rejected the request.",
      );
    case "PROVIDER_RATE_LIMITED":
      return t(
        "assistant.the-model-service-is-busy-try-again",
        "The model service is busy. Try again in a moment.",
      );
    case "PROVIDER_STREAM_DROPPED":
      return t(
        "assistant.the-reply-was-cut-off-before-it",
        "The reply was cut off before it finished.",
      );
    case "PROVIDER_REFUSED":
      return t(
        "assistant.the-model-declined-to-answer-that",
        "The model declined to answer that.",
      );
    case "PROVIDER_CONTENT_FILTER":
      return t(
        "assistant.the-model-service-filtered-that-response",
        "The model service filtered that response.",
      );
    case "MALFORMED_RESPONSE":
      return t(
        "assistant.the-model-service-returned-a-response-that",
        "The model service returned a response that could not be read.",
      );
    case "SCHEMA_DISCARDED":
      return t(
        "assistant.the-model-returned-tool-calls-that-could",
        "The model returned tool calls that could not be used.",
      );
    case "TOOL_CALL_MISSING":
      return t(
        "assistant.the-model-did-not-use-the-tool",
        "The model did not use the tool as asked.",
      );
    case "OUTPUT_TRUNCATED":
      return t(
        "assistant.the-reply-hit-the-length-limit-before",
        "The reply hit the length limit before it finished.",
      );
    case "BLANK_ANSWER":
      return t(
        "assistant.the-model-returned-an-empty-reply",
        "The model returned an empty reply.",
      );
    case "INVALID_ARGUMENTS":
      return t(
        "assistant.the-tool-arguments-could-not-be",
        "The tool arguments could not be read.",
      );
    case "UNKNOWN_TOOL":
      return t(
        "assistant.the-model-asked-for-a-tool-that",
        "The model asked for a tool that does not exist.",
      );
    case "TOOL_ERROR":
      return t("assistant.the-tool-call-failed", "The tool call failed.");
    case "TURN_TIMEOUT":
      return t(
        "assistant.that-took-too-long-and-was",
        "That took too long and was stopped.",
      );
    case "TURN_IN_PROGRESS":
      return t(
        "assistant.that-question-is-already-being",
        "That question is already being answered. Give it a moment.",
      );
    case "rate_limited":
      return codeMessage("RATE_LIMITED");
    case "budget_exhausted":
      return codeMessage("BUDGET_EXHAUSTED");
    default:
      return null;
  }
}

/** A typed code as plain words, or the server's own plain message as fallback.
 *
 * The house envelopes carry the code in `error.code` (lowercase) or, for the
 * assistant, in `details.error_code` (the normalised uppercase codes). */
export function assistantErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    const detailCode =
      error.details && typeof error.details.error_code === "string"
        ? error.details.error_code
        : null;
    return (
      codeMessage(detailCode ?? "") ??
      codeMessage(error.code) ??
      formatApiErrorMessage(error, fallback)
    );
  }
  return fallback;
}

/** An SSE `error` event as plain words: our label for the code when we
 * have one, otherwise the server's own plain-language message (which the
 * taxonomy guarantees is plain wording, never a provider body). */
export function streamErrorMessage(code: string, serverMessage: string): string {
  return codeMessage(code) ?? serverMessage;
}

/** One failed Test connection check as plain words.
 *
 * A failure without a code carries the server's own reason text (our wording,
 * never a provider body), so it is shown as sent. */
export function checkFailureMessage(failure: {
  error_code: string | null;
  detail: string;
}): string {
  return (failure.error_code ? codeMessage(failure.error_code) : null) ?? failure.detail;
}
