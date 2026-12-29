import { useId, useState } from "react";
import { X } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Pagination } from "@/components/ui/pagination";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";

import { apiErrorMessage } from "@/features/master-data/errors";
import { t } from "@/lib/labels";

import {
  downloadAttachment,
  RECORD_TYPES,
  type AttachmentOut,
  type AttachmentStatus,
  type RecordType,
} from "./api";
import { AttachmentsPanel } from "./attachments-panel";
import {
  formatByteSize,
  formatStamp,
  recordLabel,
  recordTypeLabel,
} from "./format";
import { useAttachmentSearch } from "./queries";

export interface FilesSearchPageProps {
  /** documents:attachment:upload. The server also requires the record's edit permission. */
  canUpload: boolean;
}

const PAGE_SIZE = 20;

type StatusFilter = "ALL" | AttachmentStatus;

interface AppliedFilters {
  filename: string;
  recordType: RecordType | "";
  uploader: string;
  from: string;
  to: string;
  status: StatusFilter;
}

const EMPTY_FILTERS: AppliedFilters = {
  filename: "",
  recordType: "",
  uploader: "",
  from: "",
  to: "",
  status: "ALL",
};

interface SelectedRecord {
  recordType: RecordType;
  recordId: string;
}

export function FilesSearchPage({ canUpload }: FilesSearchPageProps) {
  const titleId = useId();
  const [filenameInput, setFilenameInput] = useState("");
  const [recordTypeInput, setRecordTypeInput] = useState<"" | RecordType>("");
  const [uploaderInput, setUploaderInput] = useState("");
  const [fromInput, setFromInput] = useState("");
  const [toInput, setToInput] = useState("");
  const [statusInput, setStatusInput] = useState<StatusFilter>("ALL");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<SelectedRecord | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const query = useAttachmentSearch({
    filename: applied.filename || undefined,
    recordType: applied.recordType || undefined,
    uploader: applied.uploader || undefined,
    from: applied.from || undefined,
    to: applied.to || undefined,
    status: applied.status === "ALL" ? undefined : applied.status,
    page,
    pageSize: PAGE_SIZE,
  });

  const handleDownload = (attachment: AttachmentOut) => {
    setDownloadError(null);
    setBusyId(attachment.id);
    void downloadAttachment(attachment)
      .catch((error: unknown) =>
        setDownloadError(
          apiErrorMessage(error, t("attachments.the-file-could-not-be-downloaded", "The file could not be downloaded.")),
        ),
      )
      .finally(() => setBusyId(null));
  };

  const columns: DataTableColumn<AttachmentOut>[] = [
    {
      key: "filename",
      header: t("attachments.filename", "Filename"),
      render: (row) => (
        <span
          style={
            row.status === "SUPERSEDED" ? { color: "var(--ink-dim)" } : undefined
          }
        >
          {row.status === "ACTIVE" ? `${t("attachments.attached", "Attached ·")} ` : null}
          {row.original_filename}
        </span>
      ),
    },
    {
      key: "record",
      header: t("attachments.record", "Record"),
      render: (row) => recordLabel(row.record_type, row.record_id),
    },
    { key: "uploader", header: t("attachments.uploader", "Uploader"), render: (row) => row.uploader },
    {
      key: "date",
      header: t("common.date", "Date"),
      render: (row) => formatStamp(row.created_at),
    },
    {
      key: "size",
      header: t("attachments.size", "Size"),
      numeric: true,
      render: (row) => formatByteSize(row.byte_size),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={row.status === "SUPERSEDED" ? "muted" : "default"}>
          {row.status}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          <button
            type="button"
            className="row-action"
            disabled={busyId === row.id}
            onClick={(event) => {
              event.stopPropagation();
              handleDownload(row);
            }}
          >
            {t("common.action-download", "Download")}
          </button>
          <button
            type="button"
            className="row-action"
            onClick={(event) => {
              event.stopPropagation();
              setSelected({ recordType: row.record_type, recordId: row.record_id });
            }}
          >
            {t("attachments.action-open", "Open")}
          </button>
        </span>
      ),
    },
  ];

  const filterActive =
    applied.filename !== "" ||
    applied.recordType !== "" ||
    applied.uploader !== "" ||
    applied.from !== "" ||
    applied.to !== "" ||
    applied.status !== "ALL";

  const closeRecord = () => setSelected(null);

  return (
    <>
      <PageHeader
        title={t("attachments.files", "Files")}
        subtitle={t(
          "attachments.attachment-search-filename-record-uploader-date",
          "Attachment search · Filename · Record · Uploader · Date",
        )}
        breadcrumbs={[{ label: t("common.system", "System") }, { label: t("attachments.files", "Files") }]}
      />
      <Panel aria-labelledby="files-title">
        <PanelHead
          title={t("attachments.document-files", "Document files")}
          id="files-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("attachments.attachment-filters", "Attachment filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({
              filename: filenameInput.trim(),
              recordType: recordTypeInput,
              uploader: uploaderInput.trim(),
              from: fromInput,
              to: toInput,
              status: statusInput,
            });
          }}
        >
          <div className="filter-field filter-search">
            <label htmlFor="files-filename">{t("attachments.filename", "Filename")}</label>
            <Input
              id="files-filename"
              type="search"
              value={filenameInput}
              onChange={(event) => setFilenameInput(event.target.value)}
              placeholder={t("attachments.search-filename", "Search filename")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="files-record-type">{t("attachments.record-type", "Record type")}</label>
            <Select
              id="files-record-type"
              value={recordTypeInput}
              onChange={(event) =>
                setRecordTypeInput(event.target.value as "" | RecordType)
              }
            >
              <option value="">{t("common.all", "All")}</option>
              {RECORD_TYPES.map((recordType) => (
                <option key={recordType} value={recordType}>
                  {recordTypeLabel(recordType)}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="files-uploader">{t("attachments.uploader", "Uploader")}</label>
            <Input
              id="files-uploader"
              type="search"
              value={uploaderInput}
              onChange={(event) => setUploaderInput(event.target.value)}
              placeholder={t("attachments.search-uploader", "Search uploader")}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="files-from">{t("common.from", "From")}</label>
            <Input
              id="files-from"
              type="date"
              value={fromInput}
              onChange={(event) => setFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="files-to">{t("common.to", "To")}</label>
            <Input
              id="files-to"
              type="date"
              value={toInput}
              onChange={(event) => setToInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="files-status">{t("common.status", "Status")}</label>
            <Select
              id="files-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as StatusFilter)
              }
            >
              <option value="ALL">{t("common.all", "All")}</option>
              <option value="ACTIVE">{t("common.active", "Active")}</option>
              <option value="SUPERSEDED">{t("attachments.superseded", "Superseded")}</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setFilenameInput("");
                setRecordTypeInput("");
                setUploaderInput("");
                setFromInput("");
                setToInput("");
                setStatusInput("ALL");
                setApplied(EMPTY_FILTERS);
                setPage(1);
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {downloadError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {downloadError}
            </div>
          </PanelBody>
        ) : null}
        {query.isPending ? (
            <div className="empty-state">
              <strong>{t("attachments.loading-files", "Loading files")}</strong>
              {t("attachments.reading-the-document-file-index", "Reading the document file index.")}
            </div>
          ) : query.isError ? (
            <PanelBody>
              <div className="error-state" role="alert">
                {apiErrorMessage(query.error, t("attachments.the-files-could-not-be-loaded", "The files could not be loaded."))}
              </div>
              <div className="form-actions">
                <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              </div>
            </PanelBody>
          ) : (
            <DataTable
              columns={columns}
              rows={query.data.data}
              getRowKey={(row) => row.id}
              caption={t(
                "attachments.attachment-metadata-search-results-with-filename-owning",
                "Attachment metadata search results with filename, owning record, uploader, date, size and status.",
              )}
              emptyTitle={filterActive ? t("attachments.no-matching-files", "No matching files") : t("attachments.no-files", "No files")}
              emptyMessage={
                filterActive
                  ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                  : t("attachments.no-files-have-been-attached-yet", "No files have been attached yet.")
              }
              onRowClick={(row) =>
                setSelected({ recordType: row.record_type, recordId: row.record_id })
              }
            />
          )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit={t("attachments.files-2", "files")}
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <Dialog open={selected !== null} onClose={closeRecord} aria-labelledby={titleId}>
        {selected ? (
          <>
            <div className="dialog-head">
              <div className="dialog-head-main">
                <span className="dialog-eyebrow">{t("attachments.record-files", "Record files")}</span>
                <h2 id={titleId} className="dialog-title">
                  {t("attachments.attachments", "Attachments")}
                </h2>
                <p className="dialog-sub">
                  {recordLabel(selected.recordType, selected.recordId)}
                </p>
              </div>
              <IconButton label={t("attachments.close-attachments", "Close attachments")} size="sm" onClick={closeRecord}>
                <X aria-hidden="true" />
              </IconButton>
            </div>
            <div className="dialog-body">
              <AttachmentsPanel
                recordType={selected.recordType}
                recordId={selected.recordId}
                canUpload={canUpload}
              />
            </div>
          </>
        ) : null}
      </Dialog>
    </>
  );
}
