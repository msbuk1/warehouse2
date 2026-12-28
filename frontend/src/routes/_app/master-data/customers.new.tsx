import { createFileRoute, redirect } from "@tanstack/react-router";

import { CustomerFormPage } from "@/features/partners/customer-form-page";

export const Route = createFileRoute("/_app/master-data/customers/new")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(context.session, "partners:customer:edit")
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "partners:customer:edit" },
      });
    }
  },
  component: NewCustomerRoute,
});

function NewCustomerRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <CustomerFormPage
      canEdit
      canViewPaymentTerms={auth.hasPermission(
        session,
        "partners:payment-term:view",
      )}
      canViewCustomerGroups={auth.hasPermission(
        session,
        "partners:customer-group:view",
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
      canViewFulfilmentMethods={auth.hasPermission(
        session,
        "sales:fulfilment-method:view",
      )}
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
