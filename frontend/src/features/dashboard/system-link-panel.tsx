import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { ApiError } from "@/lib/api/client";
import { healthQueryOptions } from "@/lib/api/queries";

export function SystemLinkPanel() {
  const [enabled, setEnabled] = useState(false);
  const query = useQuery({ ...healthQueryOptions, enabled });

  const notChecked = !enabled && query.fetchStatus === "idle";

  return (
    <Panel aria-labelledby="system-link-title">
      <PanelHead
        title="SYSTEM LINK"
        id="system-link-title"
        meta="GET /api/v1/health"
        actions={
          <StatusPill
            tone={
              notChecked ? "muted" : query.isError ? "danger" : query.isSuccess ? "success" : "warning"
            }
            done={query.isSuccess}
          >
            {notChecked
              ? "NOT CHECKED"
              : query.isError
                ? "API ERROR"
                : query.isSuccess
                  ? "API OK"
                  : "CHECKING"}
          </StatusPill>
        }
      />
      <PanelBody>
        {notChecked ? (
          <div className="system-link">
            <div className="empty-state">
              <strong>NO CALL MADE</strong>
              THE DASHBOARD IS STATIC. CHECK THE API TO EXERCISE THE GENERATED CLIENT.
            </div>
            <Button onClick={() => setEnabled(true)}>[ CHECK API ]</Button>
          </div>
        ) : query.isPending ? (
          <div className="loading-line" role="status">
            CHECKING API
          </div>
        ) : query.isError ? (
          <div className="system-link">
            <div className="error-state" role="alert">
              [!] API UNREACHABLE
              <br />
              {query.error instanceof ApiError
                ? `${query.error.status} ${query.error.code.toUpperCase()} · ${query.error.message}`
                : "THE REQUEST FAILED."}
            </div>
            <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
          </div>
        ) : (
          <div className="system-link">
            <dl className="system-facts">
              <div className="system-fact">
                <dt>STATUS</dt>
                <dd>{query.data.status.toUpperCase()}</dd>
              </div>
              <div className="system-fact">
                <dt>SERVICE</dt>
                <dd>{query.data.service}</dd>
              </div>
              <div className="system-fact">
                <dt>VERSION</dt>
                <dd>{query.data.version}</dd>
              </div>
              <div className="system-fact">
                <dt>ENVIRONMENT</dt>
                <dd>{query.data.environment.toUpperCase()}</dd>
              </div>
            </dl>
            <Button onClick={() => void query.refetch()}>[ CHECK AGAIN ]</Button>
          </div>
        )}
      </PanelBody>
      <PanelFoot>
        <span>GENERATED FROM /openapi.json</span>
        <span>CREDENTIALS INCLUDE</span>
      </PanelFoot>
    </Panel>
  );
}
