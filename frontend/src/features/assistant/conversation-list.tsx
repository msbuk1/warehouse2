import { useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { IconButton } from "@/components/ui/icon-button";
import { formatDate } from "@/features/ledger/format";
import { t } from "@/lib/labels";
import { Trash2 } from "lucide-react";

import { deleteAssistantConversation, type AssistantConversation } from "./api";
import { assistantErrorMessage } from "./errors";
import { assistantConversationsQueryOptions } from "./queries";

/** The list header shows a plain title. Server titles stay NULL until the
 * spec says how one is derived, so the fallback is the row's own date. */
function conversationTitle(conversation: AssistantConversation): string {
  if (conversation.title) return conversation.title;
  return t("assistant.conversation-dated", "Conversation from {date}", {
    date: formatDate(conversation.updated_at),
  });
}

/**
 * The owner's conversations: cursor pages of 20 with load-more, resume on
 * row click, and a confirmed hard delete (X-10 Idempotency-Key via
 * `apiMutation`) that leaves audit metadata behind (AST-07).
 */
export function ConversationList({
  onSelect,
  selectedId,
}: {
  onSelect: (conversationId: string) => void;
  selectedId: string | null;
}) {
  const queryClient = useQueryClient();
  const query = useInfiniteQuery(assistantConversationsQueryOptions());
  const [pendingDelete, setPendingDelete] =
    useState<AssistantConversation | null>(null);

  const remove = useMutation({
    mutationFn: deleteAssistantConversation,
    onSuccess: () => {
      setPendingDelete(null);
      void queryClient.invalidateQueries({
        queryKey: ["assistant", "conversations"],
      });
    },
  });

  const conversations = (query.data?.pages ?? []).flatMap(
    (page) => page.data,
  );

  if (query.isPending) {
    return (
      <div className="assistant-list-status" role="status">
        {t("common.loading-2", "Loading…")}
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="assistant-list-status">
        <div className="error-state" role="alert">
          {assistantErrorMessage(
            query.error,
            t(
              "assistant.the-conversations-could-not-be-loaded",
              "Your conversations could not be loaded.",
            ),
          )}
        </div>
        <Button variant="secondary" onClick={() => void query.refetch()}>
          {t("common.retry", "Retry")}
        </Button>
      </div>
    );
  }

  if (conversations.length === 0) {
    return (
      <div className="assistant-list-status">
        <EmptyState
          title={t(
            "assistant.no-conversations-yet",
            "No conversations yet. Ask your first question to start one.",
          )}
        />
      </div>
    );
  }

  return (
    <div className="assistant-conversations">
      <ul className="assistant-conversation-rows">
        {conversations.map((conversation) => (
          <li
            key={conversation.id}
            className={
              conversation.id === selectedId
                ? "assistant-conversation-row is-selected"
                : "assistant-conversation-row"
            }
          >
            <button
              type="button"
              className="assistant-conversation-open"
              onClick={() => onSelect(conversation.id)}
            >
              <span className="assistant-conversation-title">
                {conversationTitle(conversation)}
              </span>
              <span className="assistant-conversation-date">
                {formatDate(conversation.updated_at)}
              </span>
            </button>
            <IconButton
              label={t("assistant.delete-conversation", "Delete conversation")}
              size="sm"
              className="assistant-conversation-delete"
              onClick={() => setPendingDelete(conversation)}
            >
              <Trash2 aria-hidden="true" />
            </IconButton>
          </li>
        ))}
      </ul>
      {query.hasNextPage && !query.isFetchingNextPage ? (
        <div className="assistant-list-more">
          <Button variant="text" size="sm" onClick={() => void query.fetchNextPage()}>
            {t("common.load-more", "Load more")}
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={pendingDelete !== null}
        title={t(
          "assistant.delete-this-conversation",
          "Delete this conversation?",
        )}
        description={
          pendingDelete
            ? t(
                "assistant.the-messages-in-this-conversation-are",
                "The messages in this conversation are removed for good. This cannot be undone.",
              )
            : undefined
        }
        confirmLabel={t("common.action-delete", "Delete")}
        busy={remove.isPending}
        error={
          remove.isError
            ? assistantErrorMessage(
                remove.error,
                t(
                  "assistant.the-conversation-could-not-be-deleted",
                  "The conversation could not be deleted.",
                ),
              )
            : null
        }
        onConfirm={() => {
          if (pendingDelete) remove.mutate(pendingDelete.id);
        }}
        onClose={() => {
          remove.reset();
          setPendingDelete(null);
        }}
      />
    </div>
  );
}
