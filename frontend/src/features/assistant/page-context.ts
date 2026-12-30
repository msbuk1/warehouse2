import { useParams } from "@tanstack/react-router";

import { RECORD_TYPES } from "@/features/inspector/record-types";
import type { components } from "@/lib/api/schema";

/** The `page` reference sent with each message (feature 48, design §8 /
 * DD-008): only the type and id, derived from the address. The server
 * validates both against the actor's permissions and location scope and
 * derives every prompt detail itself (AST-09) — anything it cannot see is
 * omitted server-side, so sending a reference is always safe. */
export type PageContext = components["schemas"]["PageContext"];

/** The record on the current page, or null when the route declares none
 * (or declares an id the assistant does not support — the server would
 * omit it anyway, so we only send the six inspector record types, the
 * same mapping the record inspector uses). */
export function usePageContext(): PageContext | null {
  const params = useParams({ strict: false });
  for (const type of Object.keys(RECORD_TYPES) as (keyof typeof RECORD_TYPES)[]) {
    const id = params[RECORD_TYPES[type].param];
    if (typeof id === "string" && id.length > 0) {
      return { entity_type: type, entity_id: id };
    }
  }
  return null;
}
