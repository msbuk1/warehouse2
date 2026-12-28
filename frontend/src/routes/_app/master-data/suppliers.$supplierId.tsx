import { createFileRoute } from "@tanstack/react-router";

import { SupplierFormPage } from "@/features/partners/supplier-form-page";

export const Route = createFileRoute(
  "/_app/master-data/suppliers/$supplierId",
)({
  component: EditSupplierRoute,
});

function EditSupplierRoute() {
  const { supplierId } = Route.useParams();
  const { auth, session } = Route.useRouteContext();
  return (
    <SupplierFormPage
      supplierId={supplierId}
      canEdit={auth.hasPermission(session, "partners:supplier:edit")}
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
      canViewProducts={auth.hasPermission(session, "catalog:product:view")}
      canEditProducts={auth.hasPermission(session, "catalog:product:edit")}
      canViewVatCodes={auth.hasPermission(session, "accounting:vat:view")}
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
      canViewPerformance={auth.hasPermission(
        session,
        "purchasing:performance:view",
      )}
    />
  );
}
