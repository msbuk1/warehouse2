import { apiMutationWithMeta, apiRequestWithMeta, type ApiResult } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

export type CompanySettings = components["schemas"]["CompanySettingsOut"];

const BASE = "/api/v1/company-settings";

export function getCompanySettings(signal?: AbortSignal): Promise<ApiResult<CompanySettings>> {
  return apiRequestWithMeta<CompanySettings>(BASE, { signal });
}

export function updateHelpAddress(
  helpUrl: string,
  version: number,
): Promise<ApiResult<CompanySettings>> {
  return apiMutationWithMeta<CompanySettings>(BASE, {
    method: "PATCH",
    headers: { "If-Match": `"${version}"` },
    body: { help_url: helpUrl.trim() || null },
  });
}
