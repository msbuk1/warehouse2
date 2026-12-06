import { createFileRoute, useRouter } from "@tanstack/react-router";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";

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
        title="ACCESS DENIED"
        subtitle="DENY BY DEFAULT · MISSING PERMISSION SCOPE"
        breadcrumbs={[{ label: "SYSTEM" }, { label: "ACCESS DENIED" }]}
      />
      <Panel aria-labelledby="denied-title">
        <PanelHead title="NO PERMISSION" id="denied-title" meta="403" />
        <PanelBody>
          <div className="error-state" role="alert">
            [!] YOUR SESSION DOES NOT HOLD THE SCOPE REQUIRED FOR THIS SCREEN.
          </div>
          <dl className="kv">
            <dt>REQUIRED SCOPE</dt>
            <dd>
              <strong>{scope}</strong>
            </dd>
          </dl>
          <dl className="kv">
            <dt>LOGIN</dt>
            <dd>{session.user.login}</dd>
          </dl>
          <dl className="kv">
            <dt>ROLE</dt>
            <dd>{session.user.role}</dd>
          </dl>
          <dl className="kv">
            <dt>HELD SCOPES</dt>
            <dd>{session.user.permissions.length}</dd>
          </dl>
          <p className="auth-hint">
            FEATURE 03 REPLACES THE STUB GUARD WITH SERVER-SIDE PERMISSION ENFORCEMENT. THE UI
            NEVER ASSUMES ACCESS.
          </p>
        </PanelBody>
        <PanelFoot>
          <span>SCREEN HELD BY THE AUTH SHELL</span>
          {canReturn ? (
            <Button onClick={() => void router.navigate({ to: "/" })}>
              [ BACK TO DASHBOARD ]
            </Button>
          ) : (
            <Button onClick={() => void signOut()}>[ SIGN OUT ]</Button>
          )}
        </PanelFoot>
      </Panel>
    </>
  );
}
