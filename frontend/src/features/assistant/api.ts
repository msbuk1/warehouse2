import { apiMutation, apiRequest } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

/** Assistant provider settings (feature 48, slice 1; AST-01, AST-02).
 *
 * Read-only provider view and Test connection for `assistant:admin` holders.
 * The API key never reaches the client: the server sends a masked view only
 * (`api_key_masked`), and nothing here ever asks for more. */

export type AssistantCapabilities = components["schemas"]["Capabilities"];
export type AssistantProviderSettings = components["schemas"]["ProviderSettings"];
export type AssistantTestConnectionResult =
  components["schemas"]["TestConnectionResult"];
export type AssistantTestConnectionFailure =
  components["schemas"]["TestConnectionFailure"];
export type AssistantTestConnectionCheck =
  AssistantTestConnectionFailure["check"];

const BASE = "/api/v1/assistant";

/** What the assistant offers right now (`assistant:use`). */
export function getAssistantCapabilities(
  signal?: AbortSignal,
): Promise<AssistantCapabilities> {
  return apiRequest<AssistantCapabilities>(`${BASE}/capabilities`, { signal });
}

/** The active env provider settings with the masked key (`assistant:admin`). */
export function getAssistantProvider(
  signal?: AbortSignal,
): Promise<AssistantProviderSettings> {
  return apiRequest<AssistantProviderSettings>(`${BASE}/admin/provider`, {
    signal,
  });
}

/** Runs the four connection checks (`assistant:admin`, verified MFA).
 *
 * House X-10: the POST requires an `Idempotency-Key`. The caller generates one
 * fresh key per click of Test connection and passes the same key again for any
 * retry of that click, so a retry replays the original result instead of
 * running the provider checks twice. */
export function testAssistantConnection(
  idempotencyKey: string,
): Promise<AssistantTestConnectionResult> {
  return apiMutation<AssistantTestConnectionResult>(
    `${BASE}/admin/test-connection`,
    { idempotencyKey },
  );
}
