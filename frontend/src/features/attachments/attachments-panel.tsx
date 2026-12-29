import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";

import {
  downloadAttachment,
  downloadAttachmentContent,
  type AttachmentOut,
  type RecordType,
} from "./api";
import { fileTypeLabel, formatByteSize, formatStamp } from "./format";
import {
  useRecordAttachments,
  useSupersedeAttachment,
  useUploadAttachment,
} from "./queries";
import { apiErrorMessage } from "@/features/master-data/errors";
import { t } from "@/lib/labels";

export const ATTACHMENT_ACCEPT =
  ".pdf,.png,.jpg,.jpeg,.tif,.tiff,.csv,.xlsx,.docx";

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const PREVIEW_MIME_TYPES = new Set(["application/pdf", "image/png", "image/jpeg"]);

export interface AttachmentsPanelProps {
  recordType: RecordType;
  recordId: string;
  canUpload: boolean;
}

interface PreviewState {
  attachment: AttachmentOut;
  url: string;
}

function isPreviewable(attachment: AttachmentOut): boolean {
  return PREVIEW_MIME_TYPES.has(attachment.mime_type);
}

export function AttachmentsPanel({
  recordType,
  recordId,
  canUpload,
}: AttachmentsPanelProps) {
  const { showToast } = useToast();
  const query = useRecordAttachments(recordType, recordId);
  const upload = useUploadAttachment();
  const supersede = useSupersedeAttachment();

  const [isDragOver, setIsDragOver] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [supersedeTarget, setSupersedeTarget] = useState<AttachmentOut | null>(null);
  const [supersedeFile, setSupersedeFile] = useState<File | null>(null);
  const [supersedeReason, setSupersedeReason] = useState("");
  const [supersedeError, setSupersedeError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      if (preview) {
        URL.revokeObjectURL(preview.url);
      }
    };
  }, [preview]);

  const closePreview = () => {
    setPreview((current) => {
      if (current) {
        URL.revokeObjectURL(current.url);
      }
      return null;
    });
  };

  const handleFile = (file: File | undefined) => {
    setUploadError(null);
    if (!file) {
      return;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setUploadError(t("attachments.file-exceeds-the-20-mb-limit", "File exceeds the 20 MB limit."));
      return;
    }
    upload.mutate(
      { file, recordType, recordId },
      {
        onSuccess: () => showToast(t("attachments.file-attached", "File attached.")),
        onError: (error) =>
          setUploadError(
            apiErrorMessage(error, t("attachments.the-file-could-not-be-attached", "The file could not be attached.")),
          ),
      },
    );
  };

  const handleDownload = (attachment: AttachmentOut) => {
    setActionError(null);
    setBusyId(attachment.id);
    void downloadAttachment(attachment)
      .catch((error: unknown) =>
        setActionError(
          apiErrorMessage(error, t("attachments.the-file-could-not-be-downloaded", "The file could not be downloaded.")),
        ),
      )
      .finally(() => setBusyId(null));
  };

  const handlePreview = (attachment: AttachmentOut) => {
    setActionError(null);
    setBusyId(attachment.id);
    void downloadAttachmentContent(attachment.id)
      .then((blob) =>
        setPreview({ attachment, url: URL.createObjectURL(blob) }),
      )
      .catch((error: unknown) =>
        setActionError(apiErrorMessage(error, t("attachments.the-file-could-not-be-opened", "The file could not be opened."))),
      )
      .finally(() => setBusyId(null));
  };

  const closeSupersede = () => {
    if (supersede.isPending) {
      return;
    }
    setSupersedeTarget(null);
    setSupersedeFile(null);
    setSupersedeReason("");
    setSupersedeError(null);
  };

  const submitSupersede = () => {
    if (!supersedeTarget || !supersedeFile || !supersedeReason.trim()) {
      return;
    }
    supersede.mutate(
      {
        attachmentId: supersedeTarget.id,
        file: supersedeFile,
        reason: supersedeReason.trim(),
      },
      {
        onSuccess: () => {
          showToast(t("attachments.file-superseded", "File superseded."));
          setSupersedeTarget(null);
          setSupersedeFile(null);
          setSupersedeReason("");
          setSupersedeError(null);
        },
        onError: (error) =>
          setSupersedeError(
            apiErrorMessage(error, t("attachments.the-file-could-not-be-superseded", "The file could not be superseded.")),
          ),
      },
    );
  };

  const superseded = (row: AttachmentOut) => row.status === "SUPERSEDED";

  const columns: DataTableColumn<AttachmentOut>[] = [
    {
      key: "filename",
      header: t("attachments.filename", "Filename"),
      render: (row) => (
        <span style={superseded(row) ? { color: "var(--ink-dim)" } : undefined}>
          {row.status === "ACTIVE" ? `${t("attachments.attached", "Attached ·")} ` : null}
          {row.original_filename}
          {superseded(row) && row.supersede_reason ? (
            <span className="cell-sub">{t(
              "attachments.superseded-supersede-reason",
              "Superseded · {supersedeReason}",
              { supersedeReason: row.supersede_reason },
            )}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: "type",
      header: t("common.type", "Type"),
      render: (row) => fileTypeLabel(row.mime_type, row.original_filename),
    },
    {
      key: "size",
      header: t("attachments.size", "Size"),
      numeric: true,
      render: (row) => formatByteSize(row.byte_size),
    },
    { key: "uploader", header: t("attachments.uploader", "Uploader"), render: (row) => row.uploader },
    {
      key: "date",
      header: t("common.date", "Date"),
      render: (row) => formatStamp(row.created_at),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={superseded(row) ? "muted" : "default"}>
          {row.status}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          {isPreviewable(row) ? (
            <button
              type="button"
              className="row-action"
              disabled={busyId === row.id}
              onClick={() => handlePreview(row)}
            >
              {t("attachments.action-preview", "Preview")}
            </button>
          ) : null}
          <button
            type="button"
            className="row-action"
            disabled={busyId === row.id}
            onClick={() => handleDownload(row)}
          >
            {t("common.action-download", "Download")}
          </button>
          {canUpload && row.status === "ACTIVE" ? (
            <button
              type="button"
              className="row-action"
              onClick={() => {
                setSupersedeError(null);
                setSupersedeTarget(row);
              }}
            >
              {t("attachments.action-supersede", "Supersede")}
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  const rows = query.data?.data ?? [];

  return (
    <>
      <Panel aria-label={t("attachments.attachments", "Attachments")}>
        <PanelHead
          title={t("attachments.attachments", "Attachments")}
          meta={query.data ? t("attachments.total-files", "{total} files", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <PanelBody>
          {canUpload ? (
            <>
              <label
                htmlFor="attachment-file-input"
                className="empty-state"
                style={{
                  display: "block",
                  cursor: "grab",
                  textAlign: "center",
                  ...(isDragOver
                    ? {
                        outline: "2px solid var(--ink-bright)",
                        outlineOffset: "-2px",
                      }
                    : {}),
                }}
                onDragEnter={(event) => {
                  event.preventDefault();
                  setIsDragOver(true);
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  setIsDragOver(true);
                }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setIsDragOver(false);
                  handleFile(event.dataTransfer.files?.[0]);
                }}
              >
                <strong>
                  {isDragOver ? t("attachments.release-to-upload", "Release to upload") : t("attachments.drag-and-drop-a-file-here", "Drag and drop a file here")}
                </strong>
                {t(
                  "attachments.or-browse-pdf-png-jpeg-tiff-csv",
                  "or browse — PDF, PNG, JPEG, TIFF, CSV, XLSX, DOCX · Up to 20 MB",
                )}
              </label>
              <input
                ref={fileInputRef}
                id="attachment-file-input"
                type="file"
                accept={ATTACHMENT_ACCEPT}
                className="sr-only"
                aria-label={t("attachments.choose-a-file-to-attach", "Choose a file to attach")}
                onChange={(event) => {
                  handleFile(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
            </>
          ) : null}
          {uploadError ? (
            <div className="error-state" role="alert">
              {uploadError}
            </div>
          ) : null}
          {actionError ? (
            <div className="error-state" role="alert">
              {actionError}
            </div>
          ) : null}
          {query.isPending ? (
            <div className="empty-state">
              <strong>{t("attachments.loading-attachments", "Loading attachments")}</strong>
              {t(
                "attachments.reading-the-files-attached-to-this-record",
                "Reading the files attached to this record.",
              )}
            </div>
          ) : query.isError ? (
            <>
              <div className="error-state" role="alert">
                {apiErrorMessage(
                  query.error,
                  t("attachments.the-attachments-could-not-be-loaded", "The attachments could not be loaded."),
                )}
              </div>
              <div className="form-actions">
                <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              </div>
            </>
          ) : rows.length === 0 ? (
            <EmptyState title={t("attachments.no-files-attached", "No files attached")}>
              {canUpload
                ? t(
                  "attachments.drop-a-file-above-or-browse-to",
                  "Drop a file above or browse to attach the first file.",
                )
                : t(
                  "attachments.no-files-have-been-attached-to-this",
                  "No files have been attached to this record.",
                )}
            </EmptyState>
          ) : (
            <DataTable
              columns={columns}
              rows={rows}
              getRowKey={(row) => row.id}
              caption={t(
                "attachments.files-attached-to-this-record-with-type",
                "Files attached to this record, with type, size, uploader, date and status.",
              )}
              emptyTitle={t("attachments.no-files-attached", "No files attached")}
              emptyMessage={t(
                "attachments.no-files-have-been-attached-to-this",
                "No files have been attached to this record.",
              )}
            />
          )}
        </PanelBody>
      </Panel>

      <Dialog
        open={preview !== null}
        onClose={closePreview}
        aria-label={
          preview ? t(
            "attachments.preview-original-filename",
            "Preview {originalFilename}",
            { originalFilename: preview.attachment.original_filename },
          ) : t("attachments.preview", "Preview")
        }
      >
        {preview ? (
          <>
            <div className="dialog-head">
              <div className="dialog-head-main">
                <span className="dialog-eyebrow">{t("attachments.preview", "Preview")}</span>
                <h2 className="dialog-title">{preview.attachment.original_filename}</h2>
              </div>
              <IconButton label={t("attachments.close-preview", "Close preview")} size="sm" onClick={closePreview}>
                <X aria-hidden="true" />
              </IconButton>
            </div>
            <div className="dialog-body">
              {preview.attachment.mime_type === "application/pdf" ? (
                <iframe
                  title={preview.attachment.original_filename}
                  src={preview.url}
                  style={{ width: "100%", height: "60vh", border: 0 }}
                />
              ) : (
                <img
                  src={preview.url}
                  alt={preview.attachment.original_filename}
                  style={{ maxWidth: "100%", height: "auto" }}
                />
              )}
            </div>
            <div className="dialog-foot">
              <Button onClick={closePreview}>{t("common.action-close", "Close")}</Button>
            </div>
          </>
        ) : null}
      </Dialog>

      <Dialog
        open={supersedeTarget !== null}
        onClose={closeSupersede}
        aria-label={t("attachments.supersede-attachment", "Supersede attachment")}
      >
        {supersedeTarget ? (
          <>
            <div className="dialog-head">
              <div className="dialog-head-main">
                <span className="dialog-eyebrow">{t("attachments.supersede", "Supersede")}</span>
                <h2 className="dialog-title">{t("attachments.supersede-file", "Supersede file")}</h2>
                <p className="dialog-sub">
                  {t(
                    "attachments.original-filename-stays-retrievable-the-replacement-and-reas",
                    "{originalFilename} stays retrievable. The replacement and reason are audited.",
                    { originalFilename: supersedeTarget.original_filename },
                  )}
                </p>
              </div>
              <IconButton label={t("attachments.close-supersede", "Close supersede")} size="sm" onClick={closeSupersede}>
                <X aria-hidden="true" />
              </IconButton>
            </div>
            <div className="dialog-body">
              {supersedeError ? (
                <div className="error-state" role="alert">
                  {supersedeError}
                </div>
              ) : null}
              <Field label={t("attachments.replacement-file", "Replacement file")} htmlFor="supersede-file-input" required>
                <Input
                  id="supersede-file-input"
                  type="file"
                  accept={ATTACHMENT_ACCEPT}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file && file.size > MAX_ATTACHMENT_BYTES) {
                      setSupersedeError(t("attachments.file-exceeds-the-20-mb-limit", "File exceeds the 20 MB limit."));
                      setSupersedeFile(null);
                      return;
                    }
                    setSupersedeError(null);
                    setSupersedeFile(file ?? null);
                  }}
                />
              </Field>
              <Field label={t("common.reason", "Reason")} htmlFor="supersede-reason" required>
                <Textarea
                  id="supersede-reason"
                  value={supersedeReason}
                  onChange={(event) => setSupersedeReason(event.target.value)}
                  placeholder={t("attachments.why-is-this-file-being-replaced", "Why is this file being replaced?")}
                />
              </Field>
            </div>
            <div className="dialog-foot">
              <Button onClick={closeSupersede} disabled={supersede.isPending}>
                {t("common.action-cancel", "Cancel")}
              </Button>
              <Button
                variant="primary"
                onClick={submitSupersede}
                disabled={
                  supersede.isPending ||
                  !supersedeFile ||
                  !supersedeReason.trim()
                }
              >
                {supersede.isPending ? t("common.action-working", "Working…") : t("attachments.action-supersede", "Supersede")}
              </Button>
            </div>
          </>
        ) : null}
      </Dialog>
    </>
  );
}
