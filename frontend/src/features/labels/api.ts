import { apiMutation, apiRequest } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

export type LabelRecord = components["schemas"]["LabelOut"];
export type LabelPage = components["schemas"]["Page_LabelOut_"];
export type LanguageRecord = components["schemas"]["LanguageOut"];
export type LabelState = "all" | "changed" | "untranslated" | "review";

const BASE = "/api/v1/labels";

export interface LabelListParams {
  language: string;
  state: LabelState;
  search: string;
  page: number;
  pageSize: number;
}

export function listLabels(params: LabelListParams, signal?: AbortSignal): Promise<LabelPage> {
  const query = new URLSearchParams({
    language: params.language,
    state: params.state,
    page: String(params.page),
    page_size: String(params.pageSize),
  });
  if (params.search) query.set("search", params.search);
  return apiRequest<LabelPage>(`${BASE}?${query}`, { signal });
}

export function listLanguages(signal?: AbortSignal): Promise<LanguageRecord[]> {
  return apiRequest<LanguageRecord[]>(`${BASE}/languages`, { signal });
}

export function addLanguage(body: { code: string; name: string }): Promise<LanguageRecord> {
  return apiMutation<LanguageRecord>(`${BASE}/languages`, { body });
}

export function setLanguageActive(
  language: LanguageRecord,
  isActive: boolean,
): Promise<LanguageRecord> {
  return apiRequest<LanguageRecord>(`${BASE}/languages/${language.code}`, {
    method: "PATCH",
    headers: { "If-Match": `"${language.version}"` },
    body: { is_active: isActive },
  });
}

function textRequest(label: LabelRecord, language: string) {
  return {
    path: `${BASE}/${encodeURIComponent(label.key)}/texts/${language}`,
    headers: label.version === null ? undefined : { "If-Match": `"${label.version}"` },
  };
}

export function saveLabelText(
  label: LabelRecord,
  language: string,
  text: string,
): Promise<LabelRecord> {
  const { path, headers } = textRequest(label, language);
  return apiRequest<LabelRecord>(path, { method: "PUT", headers, body: { text } });
}

export function resetLabelText(label: LabelRecord, language: string): Promise<LabelRecord> {
  const { path, headers } = textRequest(label, language);
  return apiRequest<LabelRecord>(path, { method: "DELETE", headers });
}
