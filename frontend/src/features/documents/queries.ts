import { queryOptions, type QueryClient } from "@tanstack/react-query";

import {
  getCompanyProfile,
  getFieldCatalogue,
  getPurchaseOrderDocumentData,
  getTemplate,
  getTemplatePreviewData,
  listActiveTemplates,
  listTemplates,
  resolveDraftPreview,
  type ResolveDraftPageOverride,
  type TemplateListParams,
} from "./api";
import type { DocumentType, TemplateLayout } from "./schemas";

import { t } from "@/lib/labels";

export const documentKeys = {
  companyProfile: ["documents", "company-profile"] as const,
  templates: (params: TemplateListParams) =>
    ["documents", "templates", params] as const,
  activeTemplates: (params: Omit<TemplateListParams, "activeOnly">) =>
    ["documents", "templates", "active", params] as const,
  template: (templateId: string) =>
    ["documents", "template", templateId] as const,
  fieldCatalogue: (documentType?: DocumentType) =>
    ["documents", "field-catalogue", documentType ?? "all"] as const,
  previewData: (templateId: string, recordId?: string) =>
    ["documents", "preview", templateId, recordId ?? "sample"] as const,
  canvasResolve: (templateId: string) =>
    ["documents", "canvas-resolve", templateId] as const,
  poDocumentData: (purchaseOrderId: string, templateId?: string) =>
    ["documents", "po-document-data", purchaseOrderId, templateId ?? "default"] as const,
};

export interface CanvasResolvePayload {
  layout: TemplateLayout;
  page?: ResolveDraftPageOverride;
}

export function companyProfileQueryOptions() {
  return queryOptions({
    queryKey: documentKeys.companyProfile,
    queryFn: ({ signal }) => getCompanyProfile(signal),
  });
}

export function templatesQueryOptions(params: TemplateListParams = {}) {
  return queryOptions({
    queryKey: documentKeys.templates(params),
    queryFn: ({ signal }) => listTemplates(params, signal),
  });
}

export function activeTemplatesQueryOptions(
  params: Omit<TemplateListParams, "activeOnly"> = {},
) {
  return queryOptions({
    queryKey: documentKeys.activeTemplates(params),
    queryFn: ({ signal }) => listActiveTemplates(params, signal),
  });
}

export function templateQueryOptions(templateId: string) {
  return queryOptions({
    queryKey: documentKeys.template(templateId),
    queryFn: ({ signal }) => getTemplate(templateId, signal),
    enabled: Boolean(templateId),
  });
}

export function fieldCatalogueQueryOptions(documentType: DocumentType) {
  return queryOptions({
    queryKey: documentKeys.fieldCatalogue(documentType),
    queryFn: ({ signal }) => getFieldCatalogue(documentType, signal),
  });
}

export function previewDataQueryOptions(templateId: string, recordId?: string) {
  return queryOptions({
    queryKey: documentKeys.previewData(templateId, recordId),
    queryFn: ({ signal }) => getTemplatePreviewData(templateId, recordId, signal),
    enabled: Boolean(templateId),
  });
}

/**
 * Slice 1 draft canvas resolve, cached under the stable
 * ["documents", "canvas-resolve", templateId] key. The stable key means the
 * query keeps its last successful ResolvedDocument while a newer draft is
 * pending or fails (TanStack retains `data` across refetch errors), so the
 * canvas keeps its last valid render instead of flashing. The designer
 * triggers fetches imperatively (debounced) with `queryClient.fetchQuery`.
 */
export function canvasResolveQueryOptions(
  templateId: string,
  payload: CanvasResolvePayload | null,
) {
  return queryOptions({
    queryKey: documentKeys.canvasResolve(templateId),
    queryFn: ({ signal }) => {
      if (!payload) {
        return Promise.reject(new Error(t("documents.no-draft-layout-to-resolve", "No draft layout to resolve.")));
      }
      return resolveDraftPreview(templateId, payload.layout, payload.page, signal);
    },
    enabled: false,
    retry: false,
    staleTime: 0,
    // Slice 2 pairs each resolved document with its draft snapshot by object
    // identity; structural sharing would replace the returned object with a
    // copy and break that pairing after the first resolve.
    structuralSharing: false,
  });
}

export function poDocumentDataQueryOptions(
  purchaseOrderId: string,
  templateId?: string,
) {
  return queryOptions({
    queryKey: documentKeys.poDocumentData(purchaseOrderId, templateId),
    queryFn: ({ signal }) =>
      getPurchaseOrderDocumentData(purchaseOrderId, templateId, signal),
    enabled: Boolean(purchaseOrderId),
  });
}

export function invalidateDocumentQueries(
  queryClient: QueryClient,
  templateId?: string,
): void {
  void queryClient.invalidateQueries({ queryKey: ["documents", "templates"] });
  void queryClient.invalidateQueries({ queryKey: ["documents", "company-profile"] });
  if (templateId) {
    void queryClient.invalidateQueries({
      queryKey: documentKeys.template(templateId),
    });
    void queryClient.invalidateQueries({
      queryKey: ["documents", "preview", templateId],
    });
  }
}

export function invalidateTemplateQueries(
  queryClient: QueryClient,
  templateId?: string,
): void {
  invalidateDocumentQueries(queryClient, templateId);
}
