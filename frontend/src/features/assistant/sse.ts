import { API_BASE_URL, parseError } from "@/lib/api/client";
import type { AssistantChatRequest } from "./api";

/** The SSE events of `POST /api/v1/assistant/chat`, hand-typed because
 * OpenAPI cannot express `text/event-stream` (feature 48, design §8.1).
 *
 * Exactly one terminal event — `message_complete`, `error` or `cancelled` —
 * ends every stream; `replay` only precedes the original terminal event
 * (AST-12). Unknown events are ignored by the parser for forward
 * compatibility. */
export type AssistantStreamEvent =
  | {
      event: "turn_started";
      data: {
        turn_id: string;
        conversation_id: string;
        model: string;
        cloud: boolean;
      };
    }
  | { event: "token"; data: { text: string } }
  | { event: "tool_call"; data: { tool: string; label: string } }
  | {
      event: "tool_result";
      data: { tool: string; retrieval_status: string; summary: string };
    }
  | {
      event: "recovery";
      data: { kind: "salvage" | "hinted_retry" | "summary_turn"; detail: string };
    }
  | { event: "heartbeat"; data: Record<string, never> }
  | {
      event: "message_complete";
      data: {
        message_id: string | null;
        stats: {
          ttft_ms: number | null;
          tokens_per_sec: number | null;
          llm_calls: number;
          prompt_tokens: number;
          completion_tokens: number;
        };
      };
    }
  | { event: "error"; data: { code: string; message: string; retryable: boolean } }
  | { event: "cancelled"; data: Record<string, never> }
  | {
      event: "replay";
      data: {
        turn_id: string;
        conversation_id: string;
        answer: string | null;
        outcome: string;
        stats: Record<string, unknown>;
      };
    };

type ParsedEvent = { event: string; data: unknown };

/** Splits one `event:`/`data:` frame; `data` must be a single JSON line
 * (the server's framing), anything unparseable is skipped as unknown. */
function parseFrame(frame: string): ParsedEvent | null {
  let name = "";
  let data = "";
  for (const line of frame.split("\n")) {
    if (line.startsWith("event:")) {
      name = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      data += line.slice(5).trim();
    }
  }
  if (!name || !data) return null;
  try {
    return { event: name, data: JSON.parse(data) };
  } catch {
    return { event: name, data: null };
  }
}

/**
 * Sends one chat turn and streams its events to `onEvent` (fetch +
 * ReadableStream: EventSource cannot POST or carry the idempotency header).
 *
 * Resolves when the server closes the stream. Throws the house `ApiError`
 * on a non-2xx answer (422, 409 TURN_IN_PROGRESS, NOT_CONFIGURED, …) and a
 * plain `Error` when the connection drops mid-stream — the caller decides
 * what to show; this function never retries (the write is never
 * auto-resubmitted).
 */
export async function streamChatTurn({
  body,
  idempotencyKey,
  signal,
  onEvent,
}: {
  body: AssistantChatRequest;
  idempotencyKey: string;
  signal: AbortSignal;
  onEvent: (event: AssistantStreamEvent) => void;
}): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/api/v1/assistant/chat`, {
    method: "POST",
    credentials: "include",
    headers: {
      Accept: "text/event-stream",
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    throw await parseError(response);
  }
  const reader = response.body?.getReader();
  if (!reader) {
    // not a label: an internal failure, surfaced to the caller only
    throw new Error("The reply stream could not be opened.");
  }
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const parsed = parseFrame(frame);
        if (parsed) {
          // Unknown event names pass through; the reducer ignores them.
          onEvent(parsed as unknown as AssistantStreamEvent);
        }
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}
