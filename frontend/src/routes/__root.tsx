import {
  createRootRouteWithContext,
  Link,
  Outlet,
  redirect,
  type ErrorComponentProps,
} from "@tanstack/react-router";

import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import type { RouterContext } from "@/app/router-context";

/**
 * The only screens reachable without a session. Anything not listed here is
 * denied by default at the root route, so a new route cannot become public by
 * being placed outside the `_app` layout.
 */
export const PUBLIC_ROUTE_PATHS = ["/login", "/mfa", "/session-expired"] as const;

function isPublicPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  return (PUBLIC_ROUTE_PATHS as readonly string[]).includes(normalized);
}

function RootComponent() {
  return <Outlet />;
}

function NotFoundComponent() {
  return (
    <div className="auth-frame">
      <div className="auth-frame-inner">
        <Panel aria-labelledby="not-found-title">
          <PanelHead title="Route not found" id="not-found-title" meta="404" />
          <PanelBody>
            <div className="empty-state">
              <strong>No match</strong>
              The address does not match a screen in this build.
            </div>
          </PanelBody>
          <div className="dialog-foot">
            <Link to="/" className="btn">
              Dashboard
            </Link>
          </div>
        </Panel>
      </div>
    </div>
  );
}

function RootErrorComponent({ error }: ErrorComponentProps) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div className="auth-frame">
      <div className="auth-frame-inner">
        <Panel aria-labelledby="route-error-title">
          <PanelHead title="Screen error" id="route-error-title" />
          <PanelBody>
            <div className="error-state" role="alert">
              The screen failed to render
              <br />
              {message}
            </div>
            <Button className="btn-block" onClick={() => window.location.reload()}>
              Reload
            </Button>
          </PanelBody>
        </Panel>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<RouterContext>()({
  beforeLoad: async ({ context, location }) => {
    const session = await context.auth.getSession();

    if (isPublicPath(location.pathname)) {
      return { session };
    }
    if (!session) {
      throw redirect({ to: "/login" });
    }
    if (session.status === "mfa_required") {
      throw redirect({ to: "/mfa" });
    }
    if (session.status === "expired") {
      throw redirect({ to: "/session-expired" });
    }
    return { session };
  },
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: RootErrorComponent,
});
