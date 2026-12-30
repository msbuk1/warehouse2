import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bot, X } from "lucide-react";

import { IconButton } from "@/components/ui/icon-button";
import { t } from "@/lib/labels";

import { ConversationList } from "./conversation-list";
import { isNotConfigured } from "./errors";
import { MessageList } from "./message-list";
import { assistantCapabilitiesQueryOptions } from "./queries";

/** The topbar control that opens the panel. Hidden until the capabilities
 * answer says the feature is configured. */
export const AssistantPanelButton = ({
  open,
  onToggle,
  buttonRef,
}: {
  open: boolean;
  onToggle: () => void;
  buttonRef: React.RefObject<HTMLButtonElement | null>;
}) => {
  const label = open
    ? t("assistant.close-assistant", "Close assistant")
    : t("assistant.open-assistant", "Open assistant");
  return (
    <button
      ref={buttonRef}
      type="button"
      className="assistant-panel-toggle"
      aria-label={label}
      title={label}
      aria-expanded={open}
      aria-controls={open ? "assistant-panel" : undefined}
      onClick={onToggle}
    >
      <Bot aria-hidden="true" />
    </button>
  );
};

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
    setSelectedId(conversationId);
    setView("thread");
  };

  const startNewConversation = () => {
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
        ) : selectedId !== null ? (
          <MessageList conversationId={selectedId} />
        ) : (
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
        )}
      </div>
    </aside>
  );
}
