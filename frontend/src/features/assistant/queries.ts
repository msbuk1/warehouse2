import { queryOptions } from "@tanstack/react-query";

import { getAssistantProvider } from "./api";

const assistantKeys = {
  provider: ["system", "assistant-provider"] as const,
};

export function assistantProviderQueryOptions() {
  return queryOptions({
    queryKey: assistantKeys.provider,
    queryFn: ({ signal }) => getAssistantProvider(signal),
    retry: false,
  });
}
