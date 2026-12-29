import {
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  ApiError,
  formatApiErrorMessage,
  type ApiResult,
} from "@/lib/api/client";
import { t } from "@/lib/labels";
import type {
  CompanyProfileOut,
  CompanyProfileUpdateInput,
  DocumentType,
  FieldCatalogueOut,
  ResolvedDocument,
  TemplateCreateInput,
  TemplateLayout,
  TemplateOut,
  TemplateUpdateInput,
} from "./schemas";

/**
 * Hand-written client for feature 28 (document designer). Endpoints mirror
 * `backend/app/domains/documents/routes.py`; decimal page sizes and spacer
 * heights cross the boundary as strings. Logo upload (multipart) and PDF
 * downloads (blobs) use fetch directly, like `features/attachments/api.ts`,
 * because the shared client JSON-stringifies bodies and parses JSON.
 */

const BASE = "/api/v1/documents";
const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "";

export function companyLogoUrl(sha256?: string | null): string {
  const query = sha256 ? `?sha=${encodeURIComponent(sha256)}` : "";
  return `${API_BASE_URL}${BASE}/company-profile/logo/content${query}`;
}

function queryString(
  params: Record<string, string | number | boolean | undefined | null>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

interface ErrorPayload {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown> | null;
    request_id?: string | null;
  };
}

async function toApiError(response: Response): Promise<ApiError> {
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  const candidate = payload as ErrorPayload | null;
  if (
    candidate &&
    typeof candidate === "object" &&
    "error" in candidate &&
    typeof candidate.error === "object" &&
    candidate.error !== null
  ) {
    return new ApiError(
      response.status,
      candidate.error.code ?? `http_${response.status}`,
      candidate.error.message ?? response.statusText,
      candidate.error.details ?? null,
      candidate.error.request_id ?? null,
    );
  }
  return new ApiError(
    response.status,
    `http_${response.status}`,
    response.statusText || t("common.the-request-failed", "The request failed."),
  );
}

async function throwIfError(response: Response): Promise<void> {
  if (!response.ok) {
    const error = await toApiError(response);
    if (error.code === "mfa_required" && typeof window !== "undefined") {
      window.location.assign("/mfa");
    }
    throw error;
  }
}

// -- company profile ----------------------------------------------------------

export function getCompanyProfile(
  signal?: AbortSignal,
): Promise<ApiResult<CompanyProfileOut>> {
  return apiRequestWithMeta<CompanyProfileOut>(`${BASE}/company-profile`, {
    signal,
  });
}

export function updateCompanyProfile(
  input: CompanyProfileUpdateInput,
  etag: string,
): Promise<ApiResult<CompanyProfileOut>> {
  return apiMutationWithMeta<CompanyProfileOut>(`${BASE}/company-profile`, {
    method: "PATCH",
    body: input,
    headers: { "If-Match": etag },
  });
}

export async function uploadCompanyLogo(
  file: File,
  idempotencyKey: string = crypto.randomUUID(),
): Promise<CompanyProfileOut> {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${API_BASE_URL}${BASE}/company-profile/logo`, {
    method: "POST",
    credentials: "include",
    headers: {
      Accept: "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: form,
  });
  await throwIfError(response);
  return (await response.json()) as CompanyProfileOut;
}

// -- templates ------------------------------------------------------------------

export interface TemplateListParams {
  documentType?: DocumentType;
  activeOnly?: boolean;
  supplierId?: string;
  customerId?: string;
}

function templateListQuery(params: TemplateListParams): string {
  return queryString({
    document_type: params.documentType,
    active_only: params.activeOnly,
    supplier_id: params.supplierId,
    customer_id: params.customerId,
  });
}

export function listTemplates(
  params: TemplateListParams = {},
  signal?: AbortSignal,
): Promise<TemplateOut[]> {
  return apiRequest<TemplateOut[]>(`${BASE}/templates${templateListQuery(params)}`, {
    signal,
  });
}

export function listActiveTemplates(
  params: Omit<TemplateListParams, "activeOnly"> = {},
  signal?: AbortSignal,
): Promise<TemplateOut[]> {
  const query = queryString({
    document_type: params.documentType,
    supplier_id: params.supplierId,
    customer_id: params.customerId,
  });
  return apiRequest<TemplateOut[]>(`${BASE}/templates/active${query}`, { signal });
}

export function getTemplate(
  templateId: string,
  signal?: AbortSignal,
): Promise<ApiResult<TemplateOut>> {
  return apiRequestWithMeta<TemplateOut>(`${BASE}/templates/${templateId}`, {
    signal,
  });
}

export function createTemplate(
  input: TemplateCreateInput,
): Promise<ApiResult<TemplateOut>> {
  return apiMutationWithMeta<TemplateOut>(`${BASE}/templates`, {
    method: "POST",
    body: input,
  });
}

export function updateTemplate(
  templateId: string,
  input: TemplateUpdateInput,
  etag: string,
): Promise<ApiResult<TemplateOut>> {
  return apiMutationWithMeta<TemplateOut>(`${BASE}/templates/${templateId}`, {
    method: "PATCH",
    body: input,
    headers: { "If-Match": etag },
  });
}

function templateCommand(
  templateId: string,
  command: "activate" | "deactivate" | "set-default",
): Promise<ApiResult<TemplateOut>> {
  return apiMutationWithMeta<TemplateOut>(
    `${BASE}/templates/${templateId}/${command}`,
    { method: "POST", body: {} },
  );
}

export function activateTemplate(templateId: string) {
  return templateCommand(templateId, "activate");
}

export function deactivateTemplate(templateId: string) {
  return templateCommand(templateId, "deactivate");
}

export function setDefaultTemplate(templateId: string) {
  return templateCommand(templateId, "set-default");
}

// -- catalogue, previews and resolved data --------------------------------------

export function getFieldCatalogue(
  documentType?: DocumentType,
  signal?: AbortSignal,
): Promise<FieldCatalogueOut> {
  const query = queryString({ document_type: documentType });
  return apiRequest<FieldCatalogueOut>(`${BASE}/field-catalogue${query}`, {
    signal,
  });
}

export function getTemplatePreviewData(
  templateId: string,
  recordId?: string,
  signal?: AbortSignal,
): Promise<ResolvedDocument> {
  const query = queryString({ record_id: recordId });
  return apiRequest<ResolvedDocument>(
    `${BASE}/templates/${templateId}/preview-data${query}`,
    { signal },
  );
}

export interface ResolveDraftPageOverride {
  width_mm: string;
  height_mm: string;
  margin_mm: string;
}

/**
 * Slice 1 WYSIWYG canvas: resolves an unsaved draft layout (and optional
 * page override) with sample data. Read-only resolve; no Idempotency-Key.
 */
export function resolveDraftPreview(
  templateId: string,
  layout: TemplateLayout,
  page?: ResolveDraftPageOverride,
  signal?: AbortSignal,
): Promise<ResolvedDocument> {
  return apiRequest<ResolvedDocument>(
    `${BASE}/templates/${templateId}/resolve-preview`,
    {
      method: "POST",
      body: page ? { layout, page } : { layout },
      signal,
    },
  );
}

export function getPurchaseOrderDocumentData(
  purchaseOrderId: string,
  templateId?: string,
  signal?: AbortSignal,
): Promise<ResolvedDocument> {
  const query = queryString({ template_id: templateId });
  return apiRequest<ResolvedDocument>(
    `${BASE}/purchase-orders/${purchaseOrderId}/document-data${query}`,
    { signal },
  );
}

// -- PDF generation (blob downloads) ----------------------------------------------

async function postPdfBlob(path: string, templateId?: string): Promise<Blob> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    credentials: "include",
    headers: {
      Accept: "application/pdf",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(templateId ? { template_id: templateId } : {}),
  });
  await throwIfError(response);
  return response.blob();
}

export function generatePurchaseOrderPdf(
  purchaseOrderId: string,
  templateId?: string,
): Promise<Blob> {
  return postPdfBlob(
    `${BASE}/purchase-orders/${purchaseOrderId}/document.pdf`,
    templateId,
  );
}

/** Stored on the sales order; the server picks the customer's template. */
export function generateSalesOrderAcknowledgementPdf(
  salesOrderId: string,
): Promise<Blob> {
  return postPdfBlob(
    `${BASE}/sales-orders/${salesOrderId}/acknowledgement.pdf`,
  );
}

export function generatePutawayLabelPdf(
  locationId: string,
  templateId?: string,
): Promise<Blob> {
  return postPdfBlob(
    `${BASE}/putaway-labels/${locationId}/document.pdf`,
    templateId,
  );
}

/** Feature 16: real package label for one shipment package. */
export function generatePackageLabelPdf(
  packageId: string,
  templateId?: string,
): Promise<Blob> {
  return postPdfBlob(
    `${BASE}/package-labels/${packageId}/document.pdf`,
    templateId,
  );
}

/** Stored on the invoice; the server picks the customer's template. */
export function generateSalesInvoicePdf(salesInvoiceId: string): Promise<Blob> {
  return postPdfBlob(`${BASE}/sales-invoices/${salesInvoiceId}/document.pdf`);
}

/** Downloads a blob to the user's disk (same helper shape as attachments). */
export function downloadPdfBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function apiErrorMessage(error: unknown, fallback: string): string {
  return formatApiErrorMessage(error, fallback);
}
