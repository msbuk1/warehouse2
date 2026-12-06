import { createRouter } from "@tanstack/react-router";

import { auth } from "@/features/auth";
import { routeTree } from "@/routeTree.gen";
import type { RouterContext } from "./router-context";

export const router = createRouter({
  routeTree,
  context: { auth } satisfies RouterContext,
  defaultPreload: "intent",
  scrollRestoration: true,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
