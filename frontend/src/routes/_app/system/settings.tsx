import { createFileRoute, redirect } from "@tanstack/react-router";

import { PageHeader } from "@/components/layout/page-header";
import { AssistantProviderSection } from "@/features/assistant/provider-settings-section";
import { HelpSettingsSection } from "@/features/company-settings/help-settings-section";
import { CompanyProfileSection } from "@/features/documents/company-profile-section";
import { AccountingSettingsForm } from "@/features/ledger/accounting-settings-form";
import { t } from "@/lib/labels";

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
        title={t("common.settings", "Settings")}
        subtitle={t("page-system.company-accounting-settings", "Company accounting settings")}
        breadcrumbs={[{ label: t("common.system", "System") }, { label: t("common.settings", "Settings") }]}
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
      {auth.hasPermission(session, "assistant:admin") ? (
        <AssistantProviderSection />
      ) : null}
      <HelpSettingsSection
        canEdit={auth.hasPermission(session, "accounting:settings:edit")}
      />
    </>
  );
}
