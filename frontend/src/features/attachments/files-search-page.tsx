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
          apiErrorMessage(error, "The file could not be downloaded."),
        ),
      )
      .finally(() => setBusyId(null));
  };

  const columns: DataTableColumn<AttachmentOut>[] = [
    {
      key: "filename",
      header: "Filename",
      render: (row) => (
        <span
          style={
            row.status === "SUPERSEDED" ? { color: "var(--ink-dim)" } : undefined
          }
        >
          {row.status === "ACTIVE" ? "Attached · " : null}
          {row.original_filename}
        </span>
      ),
    },
    {
      key: "record",
      header: "Record",
      render: (row) => recordLabel(row.record_type, row.record_id),
    },
    { key: "uploader", header: "Uploader", render: (row) => row.uploader },
    {
      key: "date",
      header: "Date",
      render: (row) => formatStamp(row.created_at),
    },
    {
      key: "size",
      header: "Size",
      numeric: true,
      render: (row) => formatByteSize(row.byte_size),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={row.status === "SUPERSEDED" ? "muted" : "default"}>
          {row.status}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "Action",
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
            Download
          </button>
          <button
            type="button"
            className="row-action"
            onClick={(event) => {
              event.stopPropagation();
              setSelected({ recordType: row.record_type, recordId: row.record_id });
            }}
          >
            Open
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
        title="Files"
        subtitle="Attachment search · Filename · Record · Uploader · Date"
        breadcrumbs={[{ label: "System" }, { label: "Files" }]}
      />
      <Panel aria-labelledby="files-title">
        <PanelHead
          title="Document files"
          id="files-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Attachment filters"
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
            <label htmlFor="files-filename">Filename</label>
            <Input
              id="files-filename"
              type="search"
              value={filenameInput}
              onChange={(event) => setFilenameInput(event.target.value)}
              placeholder="Search filename"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="files-record-type">Record type</label>
            <Select
              id="files-record-type"
              value={recordTypeInput}
              onChange={(event) =>
                setRecordTypeInput(event.target.value as "" | RecordType)
              }
            >
              <option value="">All</option>
              {RECORD_TYPES.map((recordType) => (
                <option key={recordType} value={recordType}>
                  {recordTypeLabel(recordType)}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="files-uploader">Uploader</label>
            <Input
              id="files-uploader"
              type="search"
              value={uploaderInput}
              onChange={(event) => setUploaderInput(event.target.value)}
              placeholder="Search uploader"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="files-from">From</label>
            <Input
              id="files-from"
              type="date"
              value={fromInput}
              onChange={(event) => setFromInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="files-to">To</label>
            <Input
              id="files-to"
              type="date"
              value={toInput}
              onChange={(event) => setToInput(event.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="files-status">Status</label>
            <Select
              id="files-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as StatusFilter)
              }
            >
              <option value="ALL">All</option>
              <option value="ACTIVE">Active</option>
              <option value="SUPERSEDED">Superseded</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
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
              Reset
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
              <strong>Loading files</strong>
              Reading the document file index.
            </div>
          ) : query.isError ? (
            <PanelBody>
              <div className="error-state" role="alert">
                {apiErrorMessage(query.error, "The files could not be loaded.")}
              </div>
              <div className="form-actions">
                <Button onClick={() => void query.refetch()}>Retry</Button>
              </div>
            </PanelBody>
          ) : (
            <DataTable
              columns={columns}
              rows={query.data.data}
              getRowKey={(row) => row.id}
              caption="Attachment metadata search results with filename, owning record, uploader, date, size and status."
              emptyTitle={filterActive ? "No matching files" : "No files"}
              emptyMessage={
                filterActive
                  ? "No matches for the current filters."
                  : "No files have been attached yet."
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
              unit="files"
            />
          </PanelFoot>
        ) : null}
      </Panel>

      <Dialog open={selected !== null} onClose={closeRecord} aria-labelledby={titleId}>
        {selected ? (
          <>
            <div className="dialog-head">
              <div className="dialog-head-main">
                <span className="dialog-eyebrow">Record files</span>
                <h2 id={titleId} className="dialog-title">
                  Attachments
                </h2>
                <p className="dialog-sub">
                  {recordLabel(selected.recordType, selected.recordId)}
                </p>
              </div>
              <IconButton label="Close attachments" size="sm" onClick={closeRecord}>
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
