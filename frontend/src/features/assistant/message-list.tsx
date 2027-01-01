import { useCallback, useEffect, useMemo, useRef } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { t } from "@/lib/labels";
import { AssistantMarkdown } from "./assistant-markdown";
import { assistantErrorMessage } from "./errors";
import type { AssistantMessage } from "./api";
import { assistantMessagesQueryOptions } from "./queries";
import type { LiveTurn } from "./use-chat-turn";

/** One recovery kind as plain words for the badge under a saved answer.
 * The kinds come from the engine's recovery ladder; the wording is ours. */
function recoveryLabel(kind: string): string | null {
  switch (kind) {
    case "salvage":
      return t("assistant.recovered-answer", "Recovered answer");
    case "hinted_retry":
      return t("assistant.answered-after-a-retry", "Answered after a retry");
    case "summary_turn":
      return t("assistant.answered-with-a-summary", "Answered with a summary");
    default:
      return null;
  }
}

function roleLabel(role: string): string {
  return role === "user"
    ? t("assistant.you", "You")
    : t("assistant.assistant", "Assistant");
}

/**
 * The conversation's messages: a virtualised list of the stored history
 * (latest-first cursor fetches with older pages on request) plus, while a
 * turn runs or rests in a terminal state, its live bubble — streamed
 * tokens, server-labelled tool steps, recovery badge and exactly one
 * terminal outcome (feature 48 decision 14; design §8.1 event catalogue).
 *
 * Assistant answers render as Markdown (AST-07; see assistant-markdown);
 * user messages stay plain text exactly as typed. When a completed
 * turn's stored row lands, the live bubble is dropped; until then the
 * stored row with the same id is hidden, so nothing ever renders twice.
 */
export function MessageList({
  conversationId,
  live,
}: {
  conversationId: string | null;
  live: LiveTurn;
}) {
  const query = useInfiniteQuery({
    ...assistantMessagesQueryOptions(conversationId ?? "__none__"),
    enabled: conversationId !== null,
  });

  // pages[0] is the newest page; chat order is oldest first.
  const messages = useMemo(() => {
    const rows = (query.data?.pages ?? []).flatMap((page) => page.data);
    const chronological = [...rows].reverse();
    if (live.status === "complete" && live.messageId) {
      return chronological.filter((row) => row.id !== live.messageId);
    }
    return chronological;
  }, [query.data, live]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const liveActive = live.status !== "idle";
  const virtualCount = messages.length + (liveActive ? 1 : 0);

  // TanStack Virtual's instance is intentionally unstable per render.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: virtualCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 80,
    overscan: 8,
  });

  const items = virtualizer.getVirtualItems();

  // Follow the newest content unless the reader has scrolled up.
  useEffect(() => {
    if (stickToBottom.current && virtualCount > 0) {
      virtualizer.scrollToIndex(virtualCount - 1, { align: "end" });
    }
  }, [virtualCount, virtualizer]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottom.current = distanceFromBottom < 80;
  }, []);

  // Older rows prepend above the viewport: keep the reader's place by
  // shifting the scroll position by how much the content grew.
  const loadOlder = useCallback(async () => {
    const el = scrollRef.current;
    const beforeHeight = el?.scrollHeight ?? 0;
    const beforeTop = el?.scrollTop ?? 0;
    stickToBottom.current = false;
    await query.fetchNextPage();
    if (el) {
      el.scrollTop = el.scrollHeight - beforeHeight + beforeTop;
    }
  }, [query]);

  // Idle with nothing stored: the panel's own starting point.
  if (!liveActive && conversationId === null) {
    return (
      <div className="assistant-panel-state">
        <p>
          {t(
            "assistant.ask-a-question-to-start-a",
            "Ask a question to start a new conversation.",
          )}
        </p>
        <p className="assistant-panel-hint">
          {t(
            "assistant.the-assistant-reads-your-data",
            "The assistant only reads data you are allowed to see. It cannot change anything.",
          )}
        </p>
      </div>
    );
  }

  if (!liveActive && query.isPending) {
    return (
      <div className="assistant-thread-status" role="status">
        {t("common.loading-2", "Loading…")}
      </div>
    );
  }

  if (!liveActive && query.isError) {
    return (
      <div className="assistant-thread-status">
        <div className="error-state" role="alert">
          {assistantErrorMessage(
            query.error,
            t(
              "assistant.the-conversation-could-not-be-loaded",
              "This conversation could not be loaded.",
            ),
          )}
        </div>
        <Button variant="secondary" onClick={() => void query.refetch()}>
          {t("common.retry", "Retry")}
        </Button>
      </div>
    );
  }

  if (!liveActive && messages.length === 0) {
    return (
      <div className="assistant-thread-status">
        <EmptyState
          title={t(
            "assistant.no-messages-in-this-conversation",
            "No messages in this conversation yet.",
          )}
        />
      </div>
    );
  }

  const older =
    !query.isPending && query.hasNextPage && !query.isFetchingNextPage;

  return (
    <div className="assistant-thread">
      {older ? (
        <div className="assistant-thread-older">
          <Button variant="text" size="sm" onClick={() => void loadOlder()}>
            {query.isFetchingNextPage
              ? t("assistant.loading-older-messages", "Loading older messages…")
              : t("assistant.load-older-messages", "Load older messages")}
          </Button>
        </div>
      ) : null}
      <div
        ref={scrollRef}
        className="assistant-thread-scroll"
        onScroll={onScroll}
      >
        <div
          className="assistant-thread-inner"
          style={{ height: `${virtualizer.getTotalSize()}px` }}
        >
          {items.map((item) => {
            if (liveActive && item.index === messages.length) {
              return (
                <div
                  key="__live_turn__"
                  ref={virtualizer.measureElement}
                  data-index={item.index}
                  className="assistant-message assistant-message-assistant assistant-message-live"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  <span className="assistant-message-role">
                    {/* not a label: roleLabel picks its own wording */}
                    {roleLabel("assistant")}
                  </span>
                  {live.status === "streaming" && live.model ? (
                    <span className="assistant-live-model">
                      {t("assistant.model-name", "Model: {model}", {
                        model: live.model,
                      })}
                    </span>
                  ) : null}
                  {live.activities.length > 0 ? (
                    <ul className="assistant-activity">
                      {live.activities.map((activity, index) => (
                        <li
                          key={`${activity.kind}-${index}`}
                          className={`assistant-activity-step assistant-activity-${activity.kind}`}
                        >
                          {activity.text}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {live.content ? (
                    <AssistantMarkdown content={live.content} />
                  ) : null}
                  {!live.content &&
                  live.activities.length === 0 &&
                  live.status === "streaming" ? (
                    <span className="assistant-turn-waiting" role="status">
                      {t("assistant.thinking", "Thinking…")}
                    </span>
                  ) : null}
                  {live.recovery ? (
                    <span className="assistant-badge">
                      {recoveryLabel(live.recovery) ?? live.recovery}
                    </span>
                  ) : null}
                  {live.status === "error" ? (
                    <p className="assistant-turn-error" role="alert">
                      {live.errorText}
                    </p>
                  ) : null}
                  {live.status === "cancelled" ? (
                    <p className="assistant-turn-stopped">
                      {t("assistant.stopped", "Stopped")}
                    </p>
                  ) : null}
                </div>
              );
            }
            const message: AssistantMessage | undefined = messages[item.index];
            if (!message) return null;
            const badge = message.recovery
              ? recoveryLabel(message.recovery)
              : null;
            return (
              <div
                key={message.id}
                ref={virtualizer.measureElement}
                data-index={item.index}
                className={`assistant-message assistant-message-${message.role}`}
                style={{
                  transform: `translateY(${item.start}px)`,
                }}
              >
                <span className="assistant-message-role">
                  {roleLabel(message.role)}
                </span>
                {message.role === "user" ? (
                  <div className="assistant-message-body">{message.content}</div>
                ) : (
                  <AssistantMarkdown content={message.content} />
                )}
                {badge ? (
                  <span className="assistant-badge">{badge}</span>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
