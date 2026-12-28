import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { ApiError } from "@/lib/api/client";
import { healthQueryOptions } from "@/lib/api/queries";
import { sentenceCase } from "@/lib/wording";

export function SystemLinkPanel() {
  const [enabled, setEnabled] = useState(false);
  const query = useQuery({ ...healthQueryOptions, enabled });

  const notChecked = !enabled && query.fetchStatus === "idle";

  return (
    <Panel aria-labelledby="system-link-title">
      <PanelHead
        title="System link"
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
              ? "Not checked"
              : query.isError
                ? "API error"
                : query.isSuccess
                  ? "API OK"
                  : "Checking"}
          </StatusPill>
        }
      />
      <PanelBody>
        {notChecked ? (
          <div className="system-link">
            <div className="empty-state">
              <strong>No call made</strong>
              Check the API to exercise the generated client.
            </div>
            <Button onClick={() => setEnabled(true)}>Check API</Button>
          </div>
        ) : query.isPending ? (
          <div className="loading-line" role="status">
            Checking API
          </div>
        ) : query.isError ? (
          <div className="system-link">
            <div className="error-state" role="alert">
              API unreachable
              <br />
              {query.error instanceof ApiError
                ? `${query.error.status} ${query.error.code} · ${query.error.message}`
                : "The request failed."}
            </div>
            <Button onClick={() => void query.refetch()}>Retry</Button>
          </div>
        ) : (
          <div className="system-link">
            <dl className="system-facts">
              <div className="system-fact">
                <dt>Status</dt>
                <dd>{sentenceCase(query.data.status.toUpperCase())}</dd>
              </div>
              <div className="system-fact">
                <dt>Service</dt>
                <dd>{query.data.service}</dd>
              </div>
              <div className="system-fact">
                <dt>Version</dt>
                <dd>{query.data.version}</dd>
              </div>
              <div className="system-fact">
                <dt>Environment</dt>
                <dd>{sentenceCase(query.data.environment.toUpperCase())}</dd>
              </div>
            </dl>
            <Button onClick={() => void query.refetch()}>Check again</Button>
          </div>
        )}
      </PanelBody>
      <PanelFoot>
        <span>Generated from /openapi.json</span>
        <span>Credentials include</span>
      </PanelFoot>
    </Panel>
  );
}
