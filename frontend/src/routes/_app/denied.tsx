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
        title="Access denied"
        subtitle="Deny by default · Missing permission scope"
        breadcrumbs={[{ label: "System" }, { label: "Access denied" }]}
      />
      <Panel aria-labelledby="denied-title">
        <PanelHead title="No permission" id="denied-title" meta="403" />
        <PanelBody>
          <div className="error-state" role="alert">
            Your session does not hold the scope required for this screen.
          </div>
          <dl className="kv">
            <dt>Required scope</dt>
            <dd>
              <strong>{scope}</strong>
            </dd>
          </dl>
          <dl className="kv">
            <dt>Login</dt>
            <dd>{session.user.login}</dd>
          </dl>
          <dl className="kv">
            <dt>Roles</dt>
            <dd>{session.user.roles.join(" · ") || "None"}</dd>
          </dl>
          <dl className="kv">
            <dt>Held scopes</dt>
            <dd>{session.user.permissions.length}</dd>
          </dl>
          <p className="auth-hint">
            The server enforces the scope on every request. The UI never assumes access.
          </p>
        </PanelBody>
        <PanelFoot>
          <span>Screen held by the auth shell</span>
          {canReturn ? (
            <Button onClick={() => void router.navigate({ to: "/" })}>
              Back to dashboard
            </Button>
          ) : (
            <Button onClick={() => void signOut()}>Sign out</Button>
          )}
        </PanelFoot>
      </Panel>
    </>
  );
}
