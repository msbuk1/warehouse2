import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { IconButton } from "@/components/ui/icon-button";
import { t } from "@/lib/labels";

import { Composer } from "./composer";
import { ConversationList } from "./conversation-list";
import { isNotConfigured } from "./errors";
import { MessageList } from "./message-list";
import { usePageContext } from "./page-context";
import { assistantCapabilitiesQueryOptions, assistantKeys } from "./queries";
import { useChatTurn } from "./use-chat-turn";

/**
 * The slide-out assistant panel: the shell side of feature 48 slice 2c.
 *
 * Non-modal like the record inspector — the page keeps its edits and scroll
 * (DESIGN.md side panel). Focus moves to the heading on open; Escape or
 * Close returns it to the topbar button. What shows inside follows the
 * server: not-configured in plain words, then conversations and history.
 */
export function AssistantPanel({ onClose }: { onClose: () => void }) {
  const titleId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<"thread" | "history">("thread");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const page = usePageContext();

  // A turn started in a new conversation tells us its id: select it and
  // refresh the lists so the claim-time rows show up.
  const onConversation = useCallback(
    (conversationId: string) => {
      setSelectedId(conversationId);
      void queryClient.invalidateQueries({
        queryKey: assistantKeys.conversations,
      });
      void queryClient.invalidateQueries({
        queryKey: assistantKeys.messages(conversationId),
      });
    },
    [queryClient],
  );
  const chat = useChatTurn({ conversationId: selectedId, onConversation });

  // Re-checked every time the panel opens: a feature switched off while
  // the page was open moves to the plain not-configured state.
  const capabilities = useQuery({
    ...assistantCapabilitiesQueryOptions(),
    staleTime: 0,
    refetchOnMount: true,
  });

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A dialog or the sidebar drawer on top closes first.
      const covered =
        document.querySelector("dialog[open], .nav-open") !== null;
      if (event.key === "Escape" && !event.defaultPrevented && !covered) {
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const notConfigured =
    (capabilities.isError && isNotConfigured(capabilities.error)) ||
    capabilities.data?.configured === false;

  const selectConversation = (conversationId: string) => {
    chat.abandon();
    setSelectedId(conversationId);
    setView("thread");
  };

  const startNewConversation = () => {
    chat.abandon();
    setSelectedId(null);
    setView("thread");
  };

  return (
    <aside
      id="assistant-panel"
      className="assistant-panel"
      aria-labelledby={titleId}
    >
      <div className="assistant-panel-head">
        <div className="assistant-panel-head-main">
          <h2 id={titleId} tabIndex={-1} ref={headingRef}>
            {t("assistant.ai-assistant", "AI assistant")}
          </h2>
          {capabilities.data?.configured && !notConfigured ? (
            <span className="assistant-panel-model">
              {t("assistant.model-name", "Model: {model}", {
                model: capabilities.data.model,
              })}
            </span>
          ) : null}
        </div>
        <div className="assistant-panel-head-actions">
          {view === "thread" ? (
            <button
              type="button"
              className="text-action"
              onClick={() => setView("history")}
            >
              {t("assistant.conversations", "Conversations")}
            </button>
          ) : (
            <button
              type="button"
              className="text-action"
              onClick={() => setView("thread")}
            >
              {t("common.action-back", "Back")}
            </button>
          )}
          {view === "thread" && selectedId !== null ? (
            <button
              type="button"
              className="text-action"
              onClick={startNewConversation}
            >
              {t("assistant.new-conversation", "New conversation")}
            </button>
          ) : null}
          <IconButton label={t("common.close", "Close")} size="sm" onClick={onClose}>
            <X aria-hidden="true" />
          </IconButton>
        </div>
      </div>

      <div className="assistant-panel-body">
        {notConfigured ? (
          <div className="assistant-panel-state">
            <p>
              {t(
                "assistant.the-assistant-isnt-set-up-yet",
                "The assistant isn't set up yet. An admin can configure it in Settings.",
              )}
            </p>
          </div>
        ) : capabilities.isError ? (
          <div className="assistant-panel-state">
            <div className="error-state" role="alert">
              {t(
                "assistant.the-assistant-could-not-be-loaded",
                "The assistant could not be loaded. Check your connection and try again.",
              )}
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void capabilities.refetch()}
            >
              {t("common.retry", "Retry")}
            </button>
          </div>
        ) : capabilities.isPending ? (
          <div className="assistant-panel-state" role="status">
            {t("common.loading-2", "Loading…")}
          </div>
        ) : view === "history" ? (
          <ConversationList
            onSelect={selectConversation}
            selectedId={selectedId}
          />
        ) : (
          <>
            <MessageList conversationId={selectedId} live={chat.live} />
            <Composer
              live={chat.live}
              disabled={false}
              onSend={(text) => chat.send(text, page)}
              onStop={chat.stop}
              onRetry={chat.retry}
            />
          </>
        )}
      </div>
    </aside>
  );
}

/** Default export so the shell can lazy-load the panel bundle. */
export default AssistantPanel;
