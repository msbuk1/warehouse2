import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { AccountFormPage } from "@/features/ledger/account-form-page";

// Optional prefill from report drills (trial balance / P&L / balance
// sheet): all unset keeps the panel's today behaviour unchanged.
const searchSchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  as_at: z.string().optional(),
});

export const Route = createFileRoute("/_app/finance/accounts/$accountId")({
  validateSearch: searchSchema,
  component: EditAccountRoute,
});

function EditAccountRoute() {
  const { accountId } = Route.useParams();
  const { from, to, as_at } = Route.useSearch();
  const { auth, session } = Route.useRouteContext();
  return (
    <AccountFormPage
      accountId={accountId}
      canEdit={auth.hasPermission(session, "accounting:account:edit")}
      canViewBalance={auth.hasPermission(
        session,
        "accounting:account:view",
      )}
      initialFromDate={from}
      initialToDate={to}
      initialAsAt={as_at}
    />
  );
}
