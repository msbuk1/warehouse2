import { ApiError } from "@/lib/api/client";
import { t } from "@/lib/labels";

/**
 * Hand-written client for feature 27. The generated schema is stale until the
 * coordinator regenerates it, so the attachment contract from ADR-0023 / the
 * feature spec is modelled here instead of imported from schema.d.ts.
 *
 * The shared fetch client JSON-stringifies bodies, so multipart uploads and
 * binary downloads use fetch directly with the same credentials, error shape
 * and Idempotency-Key handling as lib/api/client.ts.
 */
export type RecordType =
  | "purchase_order"
  | "goods_receipt"
  | "purchase_invoice"
  | "supplier"
  | "sales_order"
  | "shipment"
  | "sales_invoice"
  | "credit_note"
  | "payment"
  | "journal"
  | "stock_count"
  | "customer";

export const RECORD_TYPES: RecordType[] = [
  "purchase_order",
  "goods_receipt",
  "purchase_invoice",
  "supplier",
  "sales_order",
  "shipment",
  "sales_invoice",
  "credit_note",
  "payment",
  "journal",
  "stock_count",
  "customer",
];

export type AttachmentStatus = "ACTIVE" | "SUPERSEDED";

export interface AttachmentOut {
  id: string;
  sha256: string;
  original_filename: string;
  mime_type: string;
  byte_size: number;
  record_type: RecordType;
  record_id: string;
  status: AttachmentStatus;
  supersedes_id: string | null;
  supersede_reason: string | null;
  uploader_id: string;
  uploader: string;
  created_at: string;
  updated_at: string;
}

export interface AttachmentListEnvelope {
  data: AttachmentOut[];
  pagination: { page: number; page_size: number; total: number; pages: number };
}

export interface AttachmentListParams {
  filename?: string;
  recordType?: string;
  uploader?: string;
  from?: string;
  to?: string;
  status?: AttachmentStatus;
  page?: number;
  pageSize?: number;
  sort?: string;
}

export interface UploadAttachmentInput {
  file: File;
  recordType: RecordType;
  recordId: string;
}

export interface SupersedeAttachmentInput {
  file: File;
  reason: string;
}

const BASE = "/api/v1";
const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "";

function queryString(
  params: Record<string, string | number | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") {
      search.set(key, String(value));
    }
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

function listQuery(params: AttachmentListParams): string {
  return queryString({
    filename: params.filename,
    record_type: params.recordType,
    uploader: params.uploader,
    from: params.from,
    to: params.to,
    status: params.status,
    page: params.page,
    page_size: params.pageSize,
    sort: params.sort,
  });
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
  if (
    typeof payload === "object" &&
    payload !== null &&
    "error" in payload &&
    typeof (payload as ErrorPayload).error === "object"
  ) {
    const error = (payload as ErrorPayload).error;
    return new ApiError(
      response.status,
      error.code,
      error.message,
      error.details ?? null,
      error.request_id ?? null,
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

async function multipartRequest<T>(
  path: string,
  form: FormData,
  idempotencyKey: string,
): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    credentials: "include",
    headers: {
      Accept: "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: form,
  });
  await throwIfError(response);
  return (await response.json()) as T;
}

export function listAttachments(
  params: AttachmentListParams = {},
  signal?: AbortSignal,
): Promise<AttachmentListEnvelope> {
  return fetch(`${API_BASE_URL}${BASE}/attachments${listQuery(params)}`, {
    credentials: "include",
    headers: { Accept: "application/json" },
    signal,
  }).then(async (response) => {
    await throwIfError(response);
    return (await response.json()) as AttachmentListEnvelope;
  });
}

export function listRecordAttachments(
  recordType: RecordType,
  recordId: string,
  params: AttachmentListParams = {},
  signal?: AbortSignal,
): Promise<AttachmentListEnvelope> {
  const path = `${BASE}/records/${recordType}/${recordId}/attachments${listQuery(params)}`;
  return fetch(`${API_BASE_URL}${path}`, {
    credentials: "include",
    headers: { Accept: "application/json" },
    signal,
  }).then(async (response) => {
    await throwIfError(response);
    return (await response.json()) as AttachmentListEnvelope;
  });
}

export function getAttachment(
  attachmentId: string,
  signal?: AbortSignal,
): Promise<AttachmentOut> {
  return fetch(`${API_BASE_URL}${BASE}/attachments/${attachmentId}`, {
    credentials: "include",
    headers: { Accept: "application/json" },
    signal,
  }).then(async (response) => {
    await throwIfError(response);
    return (await response.json()) as AttachmentOut;
  });
}

export function uploadAttachment(
  input: UploadAttachmentInput,
  idempotencyKey: string = crypto.randomUUID(),
): Promise<AttachmentOut> {
  const form = new FormData();
  form.append("file", input.file);
  form.append("record_type", input.recordType);
  form.append("record_id", input.recordId);
  return multipartRequest<AttachmentOut>(
    `${BASE}/attachments`,
    form,
    idempotencyKey,
  );
}

export function supersedeAttachment(
  attachmentId: string,
  input: SupersedeAttachmentInput,
  idempotencyKey: string = crypto.randomUUID(),
): Promise<AttachmentOut> {
  const form = new FormData();
  form.append("file", input.file);
  form.append("reason", input.reason);
  return multipartRequest<AttachmentOut>(
    `${BASE}/attachments/${attachmentId}/supersede`,
    form,
    idempotencyKey,
  );
}

export async function downloadAttachmentContent(
  attachmentId: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const response = await fetch(
    `${API_BASE_URL}${BASE}/attachments/${attachmentId}/content`,
    { credentials: "include", signal },
  );
  await throwIfError(response);
  return response.blob();
}

/** Downloads a blob to the user's disk with its original filename. */
export async function downloadAttachment(
  attachment: AttachmentOut,
): Promise<void> {
  const blob = await downloadAttachmentContent(attachment.id);
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = attachment.original_filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}
