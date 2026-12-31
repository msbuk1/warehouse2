import { apiMutation, apiRequest, parseError } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

export type LabelRecord = components["schemas"]["LabelOut"];
export type LabelPage = components["schemas"]["Page_LabelOut_"];
export type LabelFilters = components["schemas"]["LabelFiltersOut"];
export type LanguageRecord = components["schemas"]["LanguageOut"];
export type TranslationImport = components["schemas"]["TranslationImportOut"];
export type TranslationEntry = components["schemas"]["TranslationEntryOut"];
export type TranslationScope = "missing" | "all";
export type LabelState = "all" | "changed" | "untranslated" | "review";

const BASE = "/api/v1/labels";

export interface LabelListParams {
  language: string;
  state: LabelState;
  search: string;
  /** Empty means every screen, area or type. */
  screen: string;
  area: string;
  kind: string;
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
  for (const name of ["search", "screen", "area", "kind"] as const) {
    if (params[name]) query.set(name, params[name]);
  }
  return apiRequest<LabelPage>(`${BASE}?${query}`, { signal });
}

/** The screens, areas and types that labels can be filtered by. */
export function listLabelFilters(signal?: AbortSignal): Promise<LabelFilters> {
  return apiRequest<LabelFilters>(`${BASE}/filters`, { signal });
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

const XLIFF_HEADERS = { "Content-Type": "application/x-xliff+xml" };

/** Download the labels of one language as an XLIFF file for a translator. */
export async function downloadTranslations(
  language: string,
  scope: TranslationScope,
): Promise<void> {
  const response = await fetch(`${BASE}/translations/${language}?scope=${scope}`, {
    credentials: "include",
  });
  if (!response.ok) throw await parseError(response);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = `warehouse2-labels-${language}.xlf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Say what an import would do. Nothing is saved. */
export function checkTranslations(language: string, file: File): Promise<TranslationImport> {
  return apiRequest<TranslationImport>(`${BASE}/translations/${language}/check`, {
    method: "POST",
    headers: XLIFF_HEADERS,
    body: file,
  });
}

export function importTranslations(
  language: string,
  file: File,
  replaceExisting: boolean,
): Promise<TranslationImport> {
  return apiMutation<TranslationImport>(
    `${BASE}/translations/${language}?replace_existing=${replaceExisting}`,
    { headers: XLIFF_HEADERS, body: file },
  );
}
