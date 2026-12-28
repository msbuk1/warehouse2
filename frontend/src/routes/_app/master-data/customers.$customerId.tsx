import { createFileRoute } from "@tanstack/react-router";

import { CustomerFormPage } from "@/features/partners/customer-form-page";

export const Route = createFileRoute(
  "/_app/master-data/customers/$customerId",
)({
  component: EditCustomerRoute,
});

function EditCustomerRoute() {
  const { customerId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <CustomerFormPage
      customerId={customerId}
      canEdit={auth.hasPermission(session, "partners:customer:edit")}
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
      canDesignDocuments={auth.hasPermission(
        session,
        "documents:design:edit",
      )}
      canHoldCustomer={auth.hasPermission(session, "partners:customer:hold")}
      canViewCreditControl={auth.hasPermission(
        session,
        "sales:creditcontrol:view",
      )}
      canManageCreditControl={auth.hasPermission(
        session,
        "sales:creditcontrol:manage",
      )}
    />
  );
}
