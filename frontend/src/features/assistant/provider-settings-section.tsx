import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { ReauthDialog } from "@/features/identity/reauth-dialog";
import { t } from "@/lib/labels";

import {
  testAssistantConnection,
  type AssistantProviderSettings,
  type AssistantTestConnectionCheck,
  type AssistantTestConnectionResult,
} from "./api";
import {
  assistantErrorMessage,
  checkFailureMessage,
  isNotConfigured,
  isReauthenticationRequired,
  isTransientTestFailure,
} from "./errors";
import { assistantProviderQueryOptions } from "./queries";

/** The assistant provider section on Settings (feature 48, slice 1).
 *
 * Read-only view of the active env configuration with a masked key (the key
 * itself never reaches the client), the honest local/private vs cloud endpoint
 * label, and Test connection for administrators with verified MFA. */

const CHECKS: readonly AssistantTestConnectionCheck[] = [
  "reachability",
  "authentication",
  "tool_calling",
  "forced_summary",
];

type CheckOutcome = "passed" | "failed" | "not-checked";

function checkLabel(check: AssistantTestConnectionCheck): string {
  switch (check) {
    case "reachability":
      return t("assistant.reachability", "Reachability");
    case "authentication":
      return t("assistant.authentication", "Authentication");
    case "tool_calling":
      return t("assistant.tool-calling", "Tool calling");
    case "forced_summary":
      return t("assistant.forced-summary", "Forced summary");
  }
}

function outcomeWord(outcome: CheckOutcome): string {
  switch (outcome) {
    case "passed":
      return t("assistant.passed", "Passed");
    case "failed":
      return t("assistant.failed", "Failed");
    case "not-checked":
      return t("assistant.not-checked", "Not checked");
  }
}

const OUTCOME_TONE: Record<CheckOutcome, StatusPillTone> = {
  passed: "success",
  failed: "danger",
  "not-checked": "muted",
};

/**
 * The wire model carries pass booleans plus failures (typed code and our own
 * reason text) but no per-check status. A failure without a code is a check
 * the server skipped after an earlier probe step failed — except for tool
 * calling, where the probe path also writes its own inline failure reason.
 */
function checkOutcome(
  result: AssistantTestConnectionResult,
  check: AssistantTestConnectionCheck,
): CheckOutcome {
  const passed: Record<AssistantTestConnectionCheck, boolean> = {
    reachability: result.reachable,
    authentication: result.auth_ok,
    tool_calling: result.tool_calling,
    forced_summary: result.forced_summary,
  };
  if (passed[check]) {
    return "passed";
  }
  const failure = result.failures.find((item) => item.check === check);
  if (failure?.error_code) {
    return "failed";
  }
  if (check === "tool_calling") {
    const probeBlocked = result.failures.some(
      (item) =>
        (item.check === "reachability" || item.check === "authentication") &&
        item.error_code !== null,
    );
    return probeBlocked ? "not-checked" : "failed";
  }
  if (check === "reachability") {
    return "failed";
  }
  return "not-checked";
}

function checkReason(
  result: AssistantTestConnectionResult,
  check: AssistantTestConnectionCheck,
): string | null {
  const outcome = checkOutcome(result, check);
  if (outcome === "passed") {
    return null;
  }
  const failure = result.failures.find((item) => item.check === check);
  return failure ? checkFailureMessage(failure) : null;
}

function sourceLabel(source: AssistantProviderSettings["source"]): string {
  return source === "env"
    ? t("assistant.environment-variables", "Environment variables")
    : source;
}

/** The endpoint wording comes from the server contract (provider-setup.md). */
function endpointLabel(label: string): string {
  if (label === "Local/private endpoint") {
    return t("assistant.local-private-endpoint", "Local/private endpoint");
  }
  if (label === "Cloud endpoint") {
    return t("assistant.cloud-endpoint", "Cloud endpoint");
  }
  return label;
}

export function AssistantProviderSection() {
  const { showToast } = useToast();
  const [reauthOpen, setReauthOpen] = useState(false);
  const [result, setResult] = useState<AssistantTestConnectionResult | null>(
    null,
  );
  const [runError, setRunError] = useState<string | null>(null);

  const providerQuery = useQuery(assistantProviderQueryOptions());
  const notConfigured =
    providerQuery.isError && isNotConfigured(providerQuery.error);
  const provider = providerQuery.data ?? null;

  const testConnection = useMutation({
    mutationFn: (idempotencyKey: string) =>
      testAssistantConnection(idempotencyKey),
    // One retry for a request that never got an answer. The key is fixed for
    // the click, so the retry replays the original outcome instead of running
    // the provider checks twice (X-10).
    retry: (failureCount, error) =>
      failureCount < 1 && isTransientTestFailure(error),
    onSuccess: (data) => {
      setResult(data);
      setRunError(null);
    },
    onError: (error) => {
      setResult(null);
      if (isReauthenticationRequired(error)) {
        setRunError(null);
        setReauthOpen(true);
        return;
      }
      setRunError(
        assistantErrorMessage(
          error,
          t(
            "assistant.the-connection-test-could-not-be-run",
            "The connection test could not be run.",
          ),
        ),
      );
    },
  });

  /** One fresh Idempotency-Key per click; retries of the click reuse it. */
  const runTestConnection = () => {
    setResult(null);
    setRunError(null);
    testConnection.mutate(crypto.randomUUID());
  };

  return (
    <>
      <Panel aria-labelledby="assistant-provider-title">
        <PanelHead
          title={t("assistant.ai-assistant-provider", "AI assistant provider")}
          id="assistant-provider-title"
        />
        <PanelBody>
          <p className="cell-sub">
            {t(
              "assistant.provider-settings-are-read-from-the-server",
              "Provider settings are read from the server environment. Only a masked view of the API key is ever shown.",
            )}
          </p>
          {providerQuery.isPending ? (
            <p className="cell-sub">
              {t(
                "assistant.loading-provider-settings",
                "Loading provider settings…",
              )}
            </p>
          ) : null}
          {providerQuery.isError && !notConfigured ? (
            <div className="error-state" role="alert">
              {assistantErrorMessage(
                providerQuery.error,
                t(
                  "assistant.the-provider-settings-could-not-be-loaded",
                  "The provider settings could not be loaded.",
                ),
              )}
            </div>
          ) : null}
          {notConfigured ? (
            <EmptyState
              title={t(
                "assistant.the-assistant-is-not-configured",
                "The assistant is not configured",
              )}
            >
              <p>
                {t(
                  "assistant.no-provider-call-is-made-and-nothing",
                  "No provider call is made and nothing is sent anywhere. An administrator turns the assistant on in the server environment.",
                )}
              </p>
            </EmptyState>
          ) : null}
          {provider ? (
            <>
              <dl className="kv">
                <dt>{t("assistant.source", "Source")}</dt>
                <dd data-testid="assistant-source">
                  {sourceLabel(provider.source)}
                </dd>
              </dl>
              <dl className="kv">
                <dt>{t("assistant.api-key", "API key")}</dt>
                <dd data-testid="assistant-api-key">
                  {provider.api_key_set && provider.api_key_masked
                    ? provider.api_key_masked
                    : t("assistant.not-set", "Not set")}
                </dd>
              </dl>
              <dl className="kv">
                <dt>{t("assistant.model", "Model")}</dt>
                <dd data-testid="assistant-model">{provider.model}</dd>
              </dl>
              <dl className="kv">
                <dt>{t("assistant.tool-choice", "Tool choice")}</dt>
                <dd data-testid="assistant-tool-choice">
                  {provider.tool_choice}
                </dd>
              </dl>
              <dl className="kv">
                <dt>{t("assistant.endpoint", "Endpoint")}</dt>
                <dd data-testid="assistant-endpoint">
                  <StatusPill>
                    {endpointLabel(provider.endpoint_label)}
                  </StatusPill>
                </dd>
              </dl>
              <p className="cell-sub">
                {provider.cloud_model
                  ? t(
                      "assistant.questions-saved-context-page-context-and-permitted",
                      "Questions, saved context, page context and permitted history are sent to the configured provider.",
                    )
                  : t(
                      "assistant.nothing-leaves-the-local-or-private",
                      "Nothing leaves the local or private network.",
                    )}
              </p>
            </>
          ) : null}
          {result ? (
            <>
              <p className="cell-sub">{result.detail}</p>
              {CHECKS.map((check) => {
                const outcome = checkOutcome(result, check);
                const reason = checkReason(result, check);
                return (
                  <dl className="kv" key={check}>
                    <dt>{checkLabel(check)}</dt>
                    <dd data-testid={`assistant-check-${check}`}>
                      <StatusPill tone={OUTCOME_TONE[outcome]}>
                        {outcomeWord(outcome)}
                      </StatusPill>
                      {reason ? <p className="cell-sub">{reason}</p> : null}
                    </dd>
                  </dl>
                );
              })}
            </>
          ) : null}
          {runError ? (
            <div className="error-state" role="alert">
              {runError}
            </div>
          ) : null}
        </PanelBody>
        <PanelFoot>
          <span className="cell-sub">
            {t(
              "assistant.test-connection-checks-reachability-authentication-tool",
              "Test connection checks reachability, authentication, tool calling and the forced-summary path.",
            )}
          </span>
          <Button
            disabled={testConnection.isPending || notConfigured}
            onClick={runTestConnection}
          >
            {testConnection.isPending
              ? t("assistant.testing-the-connection", "Testing the connection…")
              : t("assistant.test-connection", "Test connection")}
          </Button>
        </PanelFoot>
      </Panel>
      <ReauthDialog
        open={reauthOpen}
        onClose={() => setReauthOpen(false)}
        onAuthenticated={() =>
          showToast(
            t(
              "assistant.re-authenticated-run-test-connection-again",
              "Re-authenticated. Run Test connection again.",
            ),
          )
        }
      />
    </>
  );
}
