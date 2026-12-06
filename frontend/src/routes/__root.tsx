import {
  createRootRouteWithContext,
  Link,
  Outlet,
  type ErrorComponentProps,
} from "@tanstack/react-router";

import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import type { RouterContext } from "@/app/router-context";

function RootComponent() {
  return <Outlet />;
}

function NotFoundComponent() {
  return (
    <div className="auth-frame">
      <div className="auth-frame-inner">
        <Panel aria-labelledby="not-found-title">
          <PanelHead title="ROUTE NOT FOUND" id="not-found-title" meta="404" />
          <PanelBody>
            <div className="empty-state">
              <strong>NO MATCH</strong>
              THE ADDRESS DOES NOT MATCH A SCREEN IN THIS BUILD.
            </div>
          </PanelBody>
          <div className="dialog-foot">
            <Link to="/" className="btn">
              [ DASHBOARD ]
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
          <PanelHead title="SCREEN ERROR" id="route-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!] THE SCREEN FAILED TO RENDER
              <br />
              {message}
            </div>
            <Button className="btn-block" onClick={() => window.location.reload()}>
              [ RELOAD ]
            </Button>
          </PanelBody>
        </Panel>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: RootErrorComponent,
});
