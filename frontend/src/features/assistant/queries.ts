import { infiniteQueryOptions, queryOptions, useQuery } from "@tanstack/react-query";

import {
  getAssistantCapabilities,
  getAssistantProvider,
  listAssistantConversations,
  listAssistantMessages,
} from "./api";

const assistantKeys = {
  provider: ["system", "assistant-provider"] as const,
  capabilities: ["assistant", "capabilities"] as const,
  conversations: ["assistant", "conversations"] as const,
  messages: (conversationId: string) =>
    ["assistant", "messages", conversationId] as const,
};

export function assistantProviderQueryOptions() {
  return queryOptions({
    queryKey: assistantKeys.provider,
    queryFn: ({ signal }) => getAssistantProvider(signal),
    retry: false,
  });
}

/** What the assistant offers right now: gates the panel's topbar button.
 *
 * `retry: false` matches the shell's defaults: a failed or unconfigured
 * answer settles at once so the button never flickers on. */
export function assistantCapabilitiesQueryOptions() {
  return queryOptions({
    queryKey: assistantKeys.capabilities,
    queryFn: ({ signal }) => getAssistantCapabilities(signal),
    retry: false,
    staleTime: 30_000,
  });
}

/** The owner's conversations in cursor pages of 20, latest first. */
export function assistantConversationsQueryOptions() {
  return infiniteQueryOptions({
    queryKey: assistantKeys.conversations,
    queryFn: ({ pageParam, signal }) =>
      listAssistantConversations(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.next_cursor,
    retry: false,
  });
}

/** One conversation's messages in cursor pages of up to 50, latest first:
 * `pages[0]` holds the newest rows and `next_cursor` walks older. */
export function assistantMessagesQueryOptions(conversationId: string) {
  return infiniteQueryOptions({
    queryKey: assistantKeys.messages(conversationId),
    queryFn: ({ pageParam, signal }) =>
      listAssistantMessages(conversationId, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.next_cursor,
    retry: false,
  });
}

/** Whether the assistant button may appear: the actor holds
 * `assistant:use` (checked by the shell) and the server reports the
 * feature configured. Unconfigured and failed answers keep it hidden —
 * the panel is absent, not broken (feature 48 acceptance). */
export function useAssistantAvailability(enabled: boolean) {
  const query = useQuery({
    ...assistantCapabilitiesQueryOptions(),
    enabled,
  });
  const configured = query.data?.configured === true;
  return { query, show: enabled && configured };
}

export { assistantKeys };
