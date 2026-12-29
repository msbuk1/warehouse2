import { createFileRoute, useRouter } from "@tanstack/react-router";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { t } from "@/lib/labels";

function deniedSearch(search: Record<string, unknown>): { scope: string } {
  return {
    scope: typeof search.scope === "string" ? search.scope : "dashboard:view",
  };
}

export const Route = createFileRoute("/_app/denied")({
  validateSearch: deniedSearch,
  component: DeniedPage,
});

function DeniedPage() {
  const { scope } = Route.useSearch();
  const { auth, session } = Route.useRouteContext();
  const router = useRouter();
  const canReturn = auth.hasPermission(session, "dashboard:view");

  const signOut = async () => {
    await auth.signOut();
    await router.navigate({ to: "/login" });
  };

  return (
    <>
      <PageHeader
        title={t("page-denied.access-denied", "Access denied")}
        subtitle={t(
          "page-denied.deny-by-default-missing-permission-scope",
          "Deny by default · Missing permission scope",
        )}
        breadcrumbs={[{ label: t("common.system", "System") }, { label: t("page-denied.access-denied", "Access denied") }]}
      />
      <Panel aria-labelledby="denied-title">
        <PanelHead title={t("page-denied.no-permission", "No permission")} id="denied-title" meta="403" />
        <PanelBody>
          <div className="error-state" role="alert">
            {t(
              "page-denied.your-session-does-not-hold-the-scope",
              "Your session does not hold the scope required for this screen.",
            )}
          </div>
          <dl className="kv">
            <dt>{t("page-denied.required-scope", "Required scope")}</dt>
            <dd>
              <strong>{scope}</strong>
            </dd>
          </dl>
          <dl className="kv">
            <dt>{t("common.login", "Login")}</dt>
            <dd>{session.user.login}</dd>
          </dl>
          <dl className="kv">
            <dt>{t("common.roles", "Roles")}</dt>
            <dd>{session.user.roles.join(" · ") || t("common.none", "None")}</dd>
          </dl>
          <dl className="kv">
            <dt>{t("page-denied.held-scopes", "Held scopes")}</dt>
            <dd>{session.user.permissions.length}</dd>
          </dl>
          <p className="auth-hint">
            {t(
              "page-denied.the-server-enforces-the-scope-on-every",
              "The server enforces the scope on every request. The UI never assumes access.",
            )}
          </p>
        </PanelBody>
        <PanelFoot>
          <span>{t("page-denied.screen-held-by-the-auth-shell", "Screen held by the auth shell")}</span>
          {canReturn ? (
            <Button onClick={() => void router.navigate({ to: "/" })}>
              {t("page-denied.back-to-dashboard", "Back to dashboard")}
            </Button>
          ) : (
            <Button onClick={() => void signOut()}>{t("page-denied.sign-out", "Sign out")}</Button>
          )}
        </PanelFoot>
      </Panel>
    </>
  );
}
