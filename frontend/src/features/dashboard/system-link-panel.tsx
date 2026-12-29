import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { ApiError } from "@/lib/api/client";
import { healthQueryOptions } from "@/lib/api/queries";
import { t } from "@/lib/labels";
import { codeLabel } from "@/lib/wording";

export function SystemLinkPanel() {
  const [enabled, setEnabled] = useState(false);
  const query = useQuery({ ...healthQueryOptions, enabled });

  const notChecked = !enabled && query.fetchStatus === "idle";

  return (
    <Panel aria-labelledby="system-link-title">
      <PanelHead
        title={t("dashboard.system-link", "System link")}
        id="system-link-title"
        meta={t("dashboard.get-api-v1-health", "GET /api/v1/health")}
        actions={
          <StatusPill
            tone={
              notChecked ? "muted" : query.isError ? "danger" : query.isSuccess ? "success" : "warning"
            }
            done={query.isSuccess}
          >
            {notChecked
              ? t("dashboard.not-checked", "Not checked")
              : query.isError
                ? t("dashboard.api-error", "API error")
                : query.isSuccess
                  ? t("dashboard.api-ok", "API OK")
                  : t("dashboard.checking", "Checking")}
          </StatusPill>
        }
      />
      <PanelBody>
        {notChecked ? (
          <div className="system-link">
            <div className="empty-state">
              <strong>{t("dashboard.no-call-made", "No call made")}</strong>
              {t(
                "dashboard.check-the-api-to-exercise-the-generated",
                "Check the API to exercise the generated client.",
              )}
            </div>
            <Button onClick={() => setEnabled(true)}>{t("dashboard.check-api", "Check API")}</Button>
          </div>
        ) : query.isPending ? (
          <div className="loading-line" role="status">
            {t("dashboard.checking-api", "Checking API")}
          </div>
        ) : query.isError ? (
          <div className="system-link">
            <div className="error-state" role="alert">
              {t("dashboard.api-unreachable", "API unreachable")}
              <br />
              {query.error instanceof ApiError
                ? `${query.error.status} ${query.error.code} · ${query.error.message}`
                : t("common.the-request-failed", "The request failed.")}
            </div>
            <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
          </div>
        ) : (
          <div className="system-link">
            <dl className="system-facts">
              <div className="system-fact">
                <dt>{t("common.status", "Status")}</dt>
                <dd>{codeLabel(query.data.status)}</dd>
              </div>
              <div className="system-fact">
                <dt>{t("dashboard.service", "Service")}</dt>
                <dd>{query.data.service}</dd>
              </div>
              <div className="system-fact">
                <dt>{t("common.version", "Version")}</dt>
                <dd>{query.data.version}</dd>
              </div>
              <div className="system-fact">
                <dt>{t("dashboard.environment", "Environment")}</dt>
                <dd>{codeLabel(query.data.environment)}</dd>
              </div>
            </dl>
            <Button onClick={() => void query.refetch()}>{t("dashboard.check-again", "Check again")}</Button>
          </div>
        )}
      </PanelBody>
      <PanelFoot>
        <span>{t("dashboard.generated-from-openapi-json", "Generated from /openapi.json")}</span>
        <span>{t("dashboard.credentials-include", "Credentials include")}</span>
      </PanelFoot>
    </Panel>
  );
}
