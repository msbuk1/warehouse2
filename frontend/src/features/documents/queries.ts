import { queryOptions, type QueryClient } from "@tanstack/react-query";

import {
  getCompanyProfile,
  getFieldCatalogue,
  getPurchaseOrderDocumentData,
  getTemplate,
  getTemplatePreviewData,
  listActiveTemplates,
  listTemplates,
  type TemplateListParams,
} from "./api";
import type { DocumentType } from "./schemas";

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
  poDocumentData: (purchaseOrderId: string, templateId?: string) =>
    ["documents", "po-document-data", purchaseOrderId, templateId ?? "default"] as const,
};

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
