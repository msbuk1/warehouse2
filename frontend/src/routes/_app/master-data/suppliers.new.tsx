import { createFileRoute, redirect } from "@tanstack/react-router";

import { SupplierFormPage } from "@/features/partners/supplier-form-page";

export const Route = createFileRoute("/_app/master-data/suppliers/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "partners:supplier:edit")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "partners:supplier:edit" },
      });
    }
  },
  component: NewSupplierRoute,
});

function NewSupplierRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <SupplierFormPage
      canEdit
      canViewPaymentTerms={auth.hasPermission(
        session,
        "partners:payment-term:view",
      )}
      canViewBankDetails={auth.hasPermission(
        session,
        "partners:banking:view",
      )}
      canEditBankDetails={auth.hasPermission(
        session,
        "partners:banking:edit",
      )}
      canViewVatCodes={auth.hasPermission(session, "accounting:vat:view")}
      canViewPostingAccounts={auth.hasPermission(
        session,
        "accounting:determination:view",
      )}
      canEditPostingAccounts={auth.hasPermission(
        session,
        "accounting:determination:edit",
      )}
    />
  );
}
