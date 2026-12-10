import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { MovementEntryPage } from "@/features/inventory/movement-entry-page";

const PRESET_TYPES = ["IN", "OUT", "MOVE", "ADJUST", "TRANSFER"] as const;
type PresetType = (typeof PRESET_TYPES)[number];

// Deep links arrive in either case (?type=transfer); unknown values fall
// back to a plain receipt instead of failing the screen.
const searchSchema = z.object({
  type: z
    .string()
    .transform((value): PresetType => {
      const upper = value.toUpperCase();
      return (PRESET_TYPES as readonly string[]).includes(upper)
        ? (upper as PresetType)
        : "IN";
    })
    .optional(),
});

export const Route = createFileRoute("/_app/inventory/movements/new")({
  validateSearch: searchSchema,
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "inventory:stock:post") &&
      !context.auth.hasPermission(context.session, "inventory:stock:adjust")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "inventory:stock:post" },
      });
    }
  },
  component: NewMovementRoute,
});

function NewMovementRoute() {
  const { auth, session } = Route.useRouteContext();
  const { type } = Route.useSearch();
  return (
    <MovementEntryPage
      presetType={type}
      canPost={auth.hasPermission(session, "inventory:stock:post")}
      canAdjust={auth.hasPermission(session, "inventory:stock:adjust")}
      canCapacityOverride={auth.hasPermission(
        session,
        "inventory:stock:capacity_override",
      )}
    />
  );
}
