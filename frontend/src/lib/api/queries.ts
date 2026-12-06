import { queryOptions } from "@tanstack/react-query";

import { getHealth, getReady } from "./client";

export const systemQueryKeys = {
  health: ["system", "health"] as const,
  ready: ["system", "ready"] as const,
};

export const healthQueryOptions = queryOptions({
  queryKey: systemQueryKeys.health,
  queryFn: ({ signal }) => getHealth(signal),
  retry: false,
  staleTime: 30_000,
});

export const readyQueryOptions = queryOptions({
  queryKey: systemQueryKeys.ready,
  queryFn: ({ signal }) => getReady(signal),
  retry: false,
  staleTime: 30_000,
});
