import { useCallback, useEffect, useMemo, useRef } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { t } from "@/lib/labels";
import { assistantErrorMessage } from "./errors";
import type { AssistantMessage } from "./api";
import { assistantMessagesQueryOptions } from "./queries";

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
 * The stored history of one conversation: a virtualised list, latest-first
 * fetches with older pages loaded on request (feature 48, decision 14).
 *
 * Rows are plain text — there is no Markdown renderer in this app, so an
 * answer shows exactly the characters the server stored.
 */
export function MessageList({
  conversationId,
}: {
  conversationId: string;
}) {
  const query = useInfiniteQuery(
    assistantMessagesQueryOptions(conversationId),
  );

  // pages[0] is the newest page; chat order is oldest first.
  const messages = useMemo(() => {
    const rows = (query.data?.pages ?? []).flatMap((page) => page.data);
    return [...rows].reverse();
  }, [query.data]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  // TanStack Virtual's instance is intentionally unstable per render.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 80,
    overscan: 8,
  });

  const items = virtualizer.getVirtualItems();

  // Follow the newest message unless the reader has scrolled up.
  useEffect(() => {
    if (stickToBottom.current && messages.length > 0) {
      virtualizer.scrollToIndex(messages.length - 1, { align: "end" });
    }
  }, [messages.length, virtualizer]);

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

  if (query.isPending) {
    return (
      <div className="assistant-thread-status" role="status">
        {t("common.loading-2", "Loading…")}
      </div>
    );
  }

  if (query.isError) {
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

  if (messages.length === 0) {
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

  const older = query.hasNextPage && !query.isFetchingNextPage;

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
                <div className="assistant-message-body">
                  {message.content}
                </div>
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
