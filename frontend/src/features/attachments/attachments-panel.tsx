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
      setUploadError("FILE EXCEEDS THE 20 MB LIMIT.");
      return;
    }
    upload.mutate(
      { file, recordType, recordId },
      {
        onSuccess: () => showToast("FILE ATTACHED."),
        onError: (error) =>
          setUploadError(
            apiErrorMessage(error, "THE FILE COULD NOT BE ATTACHED."),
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
          apiErrorMessage(error, "THE FILE COULD NOT BE DOWNLOADED."),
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
        setActionError(apiErrorMessage(error, "THE FILE COULD NOT BE OPENED.")),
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
          showToast("FILE SUPERSEDED.");
          setSupersedeTarget(null);
          setSupersedeFile(null);
          setSupersedeReason("");
          setSupersedeError(null);
        },
        onError: (error) =>
          setSupersedeError(
            apiErrorMessage(error, "THE FILE COULD NOT BE SUPERSEDED."),
          ),
      },
    );
  };

  const superseded = (row: AttachmentOut) => row.status === "SUPERSEDED";

  const columns: DataTableColumn<AttachmentOut>[] = [
    {
      key: "filename",
      header: "FILENAME",
      render: (row) => (
        <span style={superseded(row) ? { color: "var(--ink-dim)" } : undefined}>
          {row.status === "ACTIVE" ? "[ ATTACHED ] " : null}
          {row.original_filename}
          {superseded(row) && row.supersede_reason ? (
            <span className="cell-sub">SUPERSEDED · {row.supersede_reason}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: "type",
      header: "TYPE",
      render: (row) => fileTypeLabel(row.mime_type, row.original_filename),
    },
    {
      key: "size",
      header: "SIZE",
      numeric: true,
      render: (row) => formatByteSize(row.byte_size),
    },
    { key: "uploader", header: "UPLOADER", render: (row) => row.uploader },
    {
      key: "date",
      header: "DATE",
      render: (row) => formatStamp(row.created_at),
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={superseded(row) ? "muted" : "default"}>
          {row.status}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          {isPreviewable(row) ? (
            <button
              type="button"
              className="row-action"
              disabled={busyId === row.id}
              onClick={() => handlePreview(row)}
            >
              [ PREVIEW ]
            </button>
          ) : null}
          <button
            type="button"
            className="row-action"
            disabled={busyId === row.id}
            onClick={() => handleDownload(row)}
          >
            [ DOWNLOAD ]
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
              [ SUPERSEDE ]
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  const rows = query.data?.data ?? [];

  return (
    <>
      <Panel aria-label="Attachments">
        <PanelHead
          title="ATTACHMENTS"
          meta={query.data ? `${query.data.pagination.total} FILES` : "LOADING"}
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
                  {isDragOver ? "RELEASE TO UPLOAD" : "DRAG AND DROP A FILE HERE"}
                </strong>
                OR BROWSE — PDF, PNG, JPEG, TIFF, CSV, XLSX, DOCX · UP TO 20 MB
              </label>
              <input
                ref={fileInputRef}
                id="attachment-file-input"
                type="file"
                accept={ATTACHMENT_ACCEPT}
                className="sr-only"
                aria-label="Choose a file to attach"
                onChange={(event) => {
                  handleFile(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
            </>
          ) : null}
          {uploadError ? (
            <div className="error-state" role="alert">
              [!] {uploadError}
            </div>
          ) : null}
          {actionError ? (
            <div className="error-state" role="alert">
              [!] {actionError}
            </div>
          ) : null}
          {query.isPending ? (
            <div className="empty-state">
              <strong>LOADING ATTACHMENTS</strong>
              READING THE FILES ATTACHED TO THIS RECORD.
            </div>
          ) : query.isError ? (
            <>
              <div className="error-state" role="alert">
                [!]{" "}
                {apiErrorMessage(
                  query.error,
                  "THE ATTACHMENTS COULD NOT BE LOADED.",
                )}
              </div>
              <div className="form-actions">
                <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              </div>
            </>
          ) : rows.length === 0 ? (
            <EmptyState title="NO FILES ATTACHED">
              {canUpload
                ? "DROP A FILE ABOVE OR BROWSE TO ATTACH THE FIRST FILE."
                : "NO FILES HAVE BEEN ATTACHED TO THIS RECORD."}
            </EmptyState>
          ) : (
            <DataTable
              columns={columns}
              rows={rows}
              getRowKey={(row) => row.id}
              caption="Files attached to this record, with type, size, uploader, date and status."
              emptyTitle="NO FILES ATTACHED"
              emptyMessage="NO FILES HAVE BEEN ATTACHED TO THIS RECORD."
            />
          )}
        </PanelBody>
      </Panel>

      <Dialog
        open={preview !== null}
        onClose={closePreview}
        aria-label={
          preview ? `Preview ${preview.attachment.original_filename}` : "Preview"
        }
      >
        {preview ? (
          <>
            <div className="dialog-head">
              <div className="dialog-head-main">
                <span className="dialog-eyebrow">PREVIEW</span>
                <h2 className="dialog-title">{preview.attachment.original_filename}</h2>
              </div>
              <IconButton label="Close preview" size="sm" onClick={closePreview}>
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
              <Button onClick={closePreview}>[ CLOSE ]</Button>
            </div>
          </>
        ) : null}
      </Dialog>

      <Dialog
        open={supersedeTarget !== null}
        onClose={closeSupersede}
        aria-label="Supersede attachment"
      >
        {supersedeTarget ? (
          <>
            <div className="dialog-head">
              <div className="dialog-head-main">
                <span className="dialog-eyebrow">SUPERSEDE</span>
                <h2 className="dialog-title">SUPERSEDE FILE</h2>
                <p className="dialog-sub">
                  {supersedeTarget.original_filename} STAYS RETRIEVABLE. THE
                  REPLACEMENT AND REASON ARE AUDITED.
                </p>
              </div>
              <IconButton label="Close supersede" size="sm" onClick={closeSupersede}>
                <X aria-hidden="true" />
              </IconButton>
            </div>
            <div className="dialog-body">
              {supersedeError ? (
                <div className="error-state" role="alert">
                  [!] {supersedeError}
                </div>
              ) : null}
              <Field label="REPLACEMENT FILE" htmlFor="supersede-file-input" required>
                <Input
                  id="supersede-file-input"
                  type="file"
                  accept={ATTACHMENT_ACCEPT}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file && file.size > MAX_ATTACHMENT_BYTES) {
                      setSupersedeError("FILE EXCEEDS THE 20 MB LIMIT.");
                      setSupersedeFile(null);
                      return;
                    }
                    setSupersedeError(null);
                    setSupersedeFile(file ?? null);
                  }}
                />
              </Field>
              <Field label="REASON" htmlFor="supersede-reason" required>
                <Textarea
                  id="supersede-reason"
                  value={supersedeReason}
                  onChange={(event) => setSupersedeReason(event.target.value)}
                  placeholder="WHY IS THIS FILE BEING REPLACED?"
                />
              </Field>
            </div>
            <div className="dialog-foot">
              <Button onClick={closeSupersede} disabled={supersede.isPending}>
                [ CANCEL ]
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
                {supersede.isPending ? "[ WORKING ... ]" : "[ SUPERSEDE ]"}
              </Button>
            </div>
          </>
        ) : null}
      </Dialog>
    </>
  );
}
