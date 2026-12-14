import { createFileRoute } from "@tanstack/react-router";

import { CreditNoteFormPage } from "@/features/sales-invoicing/credit-note-form-page";

export const Route = createFileRoute("/_app/sales/credit-notes/new")({
  validateSearch: (search: Record<string, unknown>) => ({
    originalInvoiceId:
      typeof search.originalInvoiceId === "string" && search.originalInvoiceId !== ""
        ? search.originalInvoiceId
        : undefined,
  }),
  component: CreditNoteNewRoute,
});

function CreditNoteNewRoute() {
  const { originalInvoiceId } = Route.useSearch();
  const { auth, session } = Route.useRouteContext();
  return (
    <CreditNoteFormPage
      canIssue={auth.hasPermission(session, "sales:creditnote:issue")}
      presetOriginalInvoiceId={originalInvoiceId}
    />
  );
}
