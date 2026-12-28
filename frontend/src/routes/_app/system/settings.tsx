import { createFileRoute, redirect } from "@tanstack/react-router";

import { PageHeader } from "@/components/layout/page-header";
import { CompanyProfileSection } from "@/features/documents/company-profile-section";
import { AccountingSettingsForm } from "@/features/ledger/accounting-settings-form";

export const Route = createFileRoute("/_app/system/settings")({
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "accounting:settings:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "accounting:settings:view" },
      });
    }
  },
  component: SettingsRoute,
});

function SettingsRoute() {
  const { auth, session } = Route.useRouteContext();
  return (
    <>
      <PageHeader
        title="Settings"
        subtitle="Company accounting settings"
        breadcrumbs={[{ label: "System" }, { label: "Settings" }]}
      />
      <AccountingSettingsForm
        canEditSettings={auth.hasPermission(
          session,
          "accounting:settings:edit",
        )}
      />
      {auth.hasPermission(session, "documents:design:edit") ? (
        <CompanyProfileSection
          canChooseBankAccount={auth.hasPermission(session, "accounting:bank:reveal")}
        />
      ) : null}
    </>
  );
}
