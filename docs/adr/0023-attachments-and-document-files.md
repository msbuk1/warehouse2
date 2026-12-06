# ADR 0023: Attachments and Document Files

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` X-31, X-32; `plans/warehouse2-erp-core/features/01 - domain foundation and api conventions.md`, `02 - frontend shell and generated client.md`, `03 - identity permissions and approvals.md`, `27 - attachments and document files.md`

## Context

Supplier invoices arrive as PDFs, deliveries come with signed notes, and customers ask for proof of delivery. `DESIGN.md` already shows an `[ ATTACHED ]` marker, and documents carry notes, but nothing stores the files. They live in a folder outside the system, outside its permissions and outside its backup.

The storage choices are a database blob, the local filesystem, or an object store. The project runs PostgreSQL natively on Windows with no Docker and no external services, so the local filesystem is the simplest durable option. The database should hold metadata, not file bytes.

## Decision

- **New slice 27 — attachments and document files**, depending on features 01, 02 and 03. It is built early so every document screen uses the same store and panel.
- **Content-addressed storage.** Files live under a configured attachment root, addressed by their SHA-256 hash (`ab/cd/<hash>`). The root may be a local volume or a mounted network share (UNC); the default is a local folder, and the restore runbook documents the choice. PostgreSQL stores the metadata: hash, original filename, MIME type, byte size, uploader, timestamp, record type, record ID and supersede state. The same file uploaded twice is stored once and linked twice.
- **One hash tree, not a business hierarchy.** Files are not segregated by document type, customer or supplier. The hash tree is the physical layout; the database is the index. Human-readable grouping is an export or reporting concern, not a storage concern.
- **Link at header level.** An attachment belongs to one allowlisted record type and record ID: purchase order, goods receipt, purchase invoice, supplier, sales order, shipment, sales invoice, credit note, receipt/payment, journal, stock count, customer. Line-level attachments are deferred. A single attachment table carries `record_type` and `record_id`, validated by the service against the allowlist; attachments are not financial lineage, so this is an accepted exception to the typed-link rule.
- **Append-only.** An attachment is never deleted. A wrong or outdated file is superseded by a replacement with a reason and audit; the old file remains retrievable for audit. Uploads and supersedes are audited.
- **Limits.** Maximum 20 MB per file by default (configurable), an allowlist of types (PDF, PNG, JPEG, TIFF, CSV, XLSX, DOCX), a configurable count per record, and sanitised filenames. Executable and archive types are rejected.
- **Permissions.** Downloads require the owning record's view permission plus `documents:attachment:view`. Upload and supersede require `documents:attachment:upload` and the owning record's edit permission where it is still editable. Files stream through the API; there are no public URLs and no unsigned links.
- **Metadata search.** A Files screen searches attachment metadata: filename contains, record type, uploader, uploaded date range and status. Results are paginated and filtered by the same ownership registry, so a user sees only files on records they may view. Content and OCR search are out of scope.
- **Integrity.** Write to a temporary file, hash it, move it into place, then insert the metadata row. A failed insert leaves an orphan file that a cleanup job removes. A duplicate hash reuses the existing file.
- **No virus scanning in v1.** Type allowlisting and no execution are the mitigation; a scanning hook can be added later without changing the store.
- **Backup.** The attachment root is part of the backup set and is documented next to the database backup. A restore without it loses the files.
- **Out of scope for v1:** OCR and invoice data extraction, email ingestion, line-level attachments, product images, document preview beyond browser-native PDF and image rendering, and external object storage.

## Consequences

- New rules X-31 and X-32 are added to the canonical model.
- New slice 27 owns the `Attachment` model, the store, the upload/download/supersede API, the shared panel and the cleanup job.
- Features 09–13, 15–17, 20 and 25 mount the shared panel on their document screens; they do not build their own uploads.
- New settings: `WAREHOUSE2_ATTACHMENT_ROOT`, `WAREHOUSE2_ATTACHMENT_MAX_BYTES`, `WAREHOUSE2_ATTACHMENT_MAX_PER_RECORD`.
- The ownership registry maps each record type to its view permission, so a user who cannot see an invoice cannot download its files or find them in search.
- Tests are named for the rules, for example `test_X_31_duplicate_file_is_stored_once` and `test_X_32_supersede_requires_reason`.

## Alternatives considered

- **Store files as database blobs** — rejected: backup and restore size, memory use on download and no benefit at this scale.
- **Object storage (S3 or compatible)** — deferred: adds an external dependency that the no-Docker, native setup does not need for v1.
- **Link to files on a network share** — rejected: broken links, no permission check, no backup guarantee.
- **Per-feature upload widgets** — rejected: five storage paths, five permission models and five audit behaviours.
- **Hard delete attachments** — rejected: an audit trail that can lose evidence is not an audit trail.
- **Typed link tables per document** — rejected: twelve join tables for a non-financial link; the allowlist and service check are sufficient.
- **Segregate files by customer, supplier or document type** — rejected: it duplicates shared files, couples paths to business data, creates long Windows paths and breaks cross-record deduplication. A per-customer export is a query plus a zip, not a storage layout.
- **Full-text content search** — deferred: text extraction and indexing overlap the deferred OCR scope, and metadata search answers the practical question of where a file is.
