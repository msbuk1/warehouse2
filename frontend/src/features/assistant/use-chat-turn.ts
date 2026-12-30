import { useCallback, useEffect, useReducer, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError, apiMutation } from "@/lib/api/client";
import { t } from "@/lib/labels";

import type { AssistantChatRequest } from "./api";
import { assistantErrorMessage, streamErrorMessage } from "./errors";
import type { PageContext } from "./page-context";
import { assistantKeys } from "./queries";
import { streamChatTurn, type AssistantStreamEvent } from "./sse";

/** One server-labelled tool step shown while the answer streams. */
export interface LiveActivity {
  kind: "tool_call" | "tool_result";
  text: string;
}

interface LiveBase {
  /** The X-10 Idempotency-Key of this send; a retry reuses it. */
  key: string;
  body: AssistantChatRequest;
  conversationId: string | null;
  turnId: string | null;
  content: string;
  activities: LiveActivity[];
  recovery: string | null;
  model: string | null;
}

/** The turn being rendered live in the panel: idle, streaming, or one of
 * the three terminal states — exactly one terminal state ever applies. */
export type LiveTurn =
  | { status: "idle" }
  | ({ status: "streaming" } & LiveBase)
  | ({ status: "complete"; messageId: string | null } & LiveBase)
  | ({ status: "error"; errorText: string; retryable: boolean } & LiveBase)
  | ({ status: "cancelled" } & LiveBase);

type Action =
  | { type: "send"; key: string; body: AssistantChatRequest }
  | { type: "retry" }
  | { type: "event"; event: AssistantStreamEvent }
  | { type: "api-error"; error: unknown }
  | { type: "connection-error" }
  | { type: "clear" };

function isStreaming(state: LiveTurn): state is { status: "streaming" } & LiveBase {
  return state.status === "streaming";
}

function turnReducer(state: LiveTurn, action: Action): LiveTurn {
  switch (action.type) {
    case "send":
      return {
        status: "streaming",
        key: action.key,
        body: action.body,
        conversationId: action.body.conversation_id ?? null,
        turnId: null,
        content: "",
        activities: [],
        recovery: null,
        model: null,
      };
    case "retry": {
      if (state.status !== "error") return state;
      // Same key, same body: the server replays the original outcome or
      // answers 409 TURN_IN_PROGRESS while it still runs — never a second
      // charge (AST-12).
      return {
        status: "streaming",
        key: state.key,
        body: state.body,
        conversationId: state.conversationId,
        turnId: null,
        content: "",
        activities: [],
        recovery: null,
        model: state.model,
      };
    }
    case "event": {
      if (state.status === "idle") return state;
      const event = action.event;
      // A terminal event is applied only while still streaming, so the
      // bubble can never hold two terminal states.
      switch (event.event) {
        case "turn_started":
          if (!isStreaming(state)) return state;
          return {
            ...state,
            turnId: event.data.turn_id,
            conversationId: event.data.conversation_id,
            model: event.data.model,
          };
        case "replay":
          return {
            ...state,
            content: event.data.answer ?? "",
            turnId: event.data.turn_id,
            conversationId: event.data.conversation_id,
            activities: [],
            recovery: null,
          };
        case "token":
          if (!isStreaming(state)) return state;
          return { ...state, content: state.content + event.data.text };
        case "tool_call":
          if (!isStreaming(state)) return state;
          return {
            ...state,
            activities: [
              ...state.activities,
              { kind: "tool_call", text: event.data.label || event.data.tool },
            ],
          };
        case "tool_result":
          if (!isStreaming(state)) return state;
          return {
            ...state,
            activities: [
              ...state.activities,
              { kind: "tool_result", text: event.data.summary },
            ],
          };
        case "recovery":
          if (!isStreaming(state)) return state;
          return { ...state, recovery: event.data.kind };
        case "heartbeat":
          return state;
        case "message_complete":
          if (!isStreaming(state)) return state;
          return { ...state, status: "complete", messageId: event.data.message_id };
        case "error":
          if (!isStreaming(state)) return state;
          return {
            ...state,
            status: "error",
            errorText: streamErrorMessage(event.data.code, event.data.message),
            retryable: event.data.retryable,
          };
        case "cancelled":
          if (!isStreaming(state)) return state;
          return { ...state, status: "cancelled" };
        default:
          // Unknown events are ignored (forward compatibility).
          return state;
      }
    }
    case "api-error": {
      if (!isStreaming(state)) return state;
      return {
        ...state,
        status: "error",
        errorText: assistantErrorMessage(
          action.error,
          t(
            "assistant.the-message-could-not-be-sent",
            "The message could not be sent. Try again.",
          ),
        ),
        retryable: true,
      };
    }
    case "connection-error": {
      if (!isStreaming(state)) return state;
      return {
        ...state,
        status: "error",
        errorText: t(
          "assistant.the-connection-was-lost",
          "The connection was lost before the reply finished. Retry the message.",
        ),
        retryable: true,
      };
    }
    case "clear":
      return { status: "idle" };
    default:
      return state;
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

/**
 * The panel's turn state machine: sends a turn over the SSE route, folds
 * its events into exactly one live bubble, wires Stop to the cancel route,
 * and reconciles a completed turn back into the stored history.
 *
 * Closing the panel (or switching conversation) aborts the fetch, which
 * the server treats as a client disconnect and cancels the turn — the
 * disconnect-cancels rule, recorded as a deliberate choice.
 */
export function useChatTurn({
  conversationId,
  onConversation,
}: {
  conversationId: string | null;
  onConversation: (conversationId: string) => void;
}) {
  const [live, dispatch] = useReducer(turnReducer, { status: "idle" });
  const liveRef = useRef<LiveTurn>(live);
  const conversationRef = useRef<string | null>(conversationId);
  const abortRef = useRef<AbortController | null>(null);
  const queryClient = useQueryClient();

  useEffect(() => {
    liveRef.current = live;
  });
  useEffect(() => {
    conversationRef.current = conversationId;
  }, [conversationId]);

  // Unmount (panel close) aborts the stream: a client disconnect cancels
  // the turn server-side.
  useEffect(() => () => abortRef.current?.abort(), []);

  const run = useCallback(
    async (key: string, body: AssistantChatRequest) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        await streamChatTurn({
          body,
          idempotencyKey: key,
          signal: controller.signal,
          onEvent: (event) => {
            if (
              event.event === "turn_started" &&
              event.data.conversation_id !== conversationRef.current
            ) {
              onConversation(event.data.conversation_id);
            }
            dispatch({ type: "event", event });
          },
        });
        // The stream closed. If no terminal event arrived this is the
        // connection-failure state; the reducer ignores it when the turn
        // already finished.
        dispatch({ type: "connection-error" });
      } catch (error) {
        if (isAbortError(error)) return;
        if (error instanceof ApiError) {
          dispatch({ type: "api-error", error });
        } else {
          dispatch({ type: "connection-error" });
        }
      }
    },
    [onConversation],
  );

  /** Sends a new message. The key is fresh per send and reused verbatim
   * by `retry` for that message, never auto-resubmitted. */
  const send = useCallback(
    (text: string, page: PageContext | null) => {
      const key = crypto.randomUUID();
      const body: AssistantChatRequest = {
        conversation_id: conversationRef.current,
        message: text,
        ...(page ? { page } : {}),
      };
      dispatch({ type: "send", key, body });
      void run(key, body);
    },
    [run],
  );

  /** Retries the failed message with its original key (replay path). */
  const retry = useCallback(() => {
    const current = liveRef.current;
    if (current.status !== "error") return;
    dispatch({ type: "retry" });
    void run(current.key, current.body);
  }, [run]);

  /** Stop: asks the server to cancel the running turn; the stream then
   * ends with the `cancelled` terminal event. Before `turn_started` there
   * is no turn id, so the local fetch is aborted instead (which the server
   * treats as a disconnect-cancel). */
  const stop = useCallback(() => {
    const current = liveRef.current;
    if (current.status !== "streaming") return;
    if (current.turnId) {
      void apiMutation(
        `/api/v1/assistant/chat/${current.turnId}/cancel`,
      ).catch(() => undefined);
      return;
    }
    abortRef.current?.abort();
    dispatch({ type: "event", event: { event: "cancelled", data: {} } });
  }, []);

  /** Drops the live bubble and stops its stream (conversation switch or a
   * deliberate new conversation). */
  const abandon = useCallback(() => {
    abortRef.current?.abort();
    dispatch({ type: "clear" });
  }, []);

  // Terminal bookkeeping: refresh the stored history after any terminal
  // state (the claim-time user row exists for every outcome; the final
  // answer row only for a completion). The live bubble is not cleared
  // here — it stays until the next deliberate action (a new send, a
  // conversation switch, New conversation) — and MessageList hides a
  // stored row matching the completed bubble's message id, so the answer
  // renders exactly once no matter when the refetch lands.
  const terminalStatus = live.status;
  const terminalConversationId =
    "conversationId" in live ? live.conversationId : null;
  useEffect(() => {
    if (terminalStatus === "streaming" || terminalStatus === "idle") return;
    if (terminalConversationId) {
      void queryClient.invalidateQueries({
        queryKey: assistantKeys.messages(terminalConversationId),
      });
    }
    void queryClient.invalidateQueries({
      queryKey: assistantKeys.conversations,
    });
  }, [terminalStatus, terminalConversationId, queryClient]);

  return { live, send, retry, stop, abandon };
}
