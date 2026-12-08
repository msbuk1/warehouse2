# Feature 27 — Attachments and Document Files

**Depends on:** 01, 02, 03
**Goal:** Store, link, download and supersede document files through one permissioned, audited store used by every document screen.

**Rules:** X-31, X-32
**Gates:** none. ADR-0023 records the policy.

## Requirements

- **One store.** Files live under `WAREHOUSE2_ATTACHMENT_ROOT`, addressed by SHA-256 (`ab/cd/<hash>`). The root may be a local volume or a mounted UNC share; the default is local. PostgreSQL stores metadata: hash, original filename, MIME type, byte size, record type, record ID, uploader, timestamps, status (`ACTIVE`/`SUPERSEDED`), supersedes link and reason. The same file uploaded twice is stored once and linked twice. Files are not segregated by document type, customer or supplier; the database is the index and any human-readable grouping is a query or export.
- **Link types.** Header level only, from an allowlist: purchase order, goods receipt, purchase invoice, supplier, sales order, shipment, sales invoice, credit note, receipt/payment, journal, stock count, customer. Line-level attachments and product images are out of scope.
- **Search.** A Files screen and `GET /api/v1/attachments` support metadata search: filename contains, record type, uploader, uploaded date range and status, paginated and sorted. Results are filtered to record types the user may view and require `documents:attachment:view`, so a file on an invisible record never appears. A result links to the owning record and downloads through the same permissioned stream. Content, OCR and full-text search are out of scope.
- **Append-only.** Attachments are never deleted. A wrong or outdated file is superseded by a replacement with a mandatory reason and audit; the superseded row and file remain retrievable.
- **Limits.** Maximum 20 MB per file by default (`WAREHOUSE2_ATTACHMENT_MAX_BYTES`), maximum 20 attachments per record (`WAREHOUSE2_ATTACHMENT_MAX_PER_RECORD`), and an allowlist of types: PDF, PNG, JPEG, TIFF, CSV, XLSX, DOCX. Executable and archive types are rejected. Filenames are sanitised; the original name is kept for display and download.
- **Permissions.** Download requires the owning record's view permission plus `documents:attachment:view`. Upload requires `documents:attachment:upload` plus the owning record's edit permission. Supersede requires upload plus a reason. Files stream through the API; no public or unsigned URLs.
- **Integrity.** Stream to a temporary file, hash, move into place, insert metadata. A failed insert leaves an orphan that the cleanup job removes. A duplicate hash reuses the file and creates a new link. The download verifies the stored size and hash.
- **Cleanup job.** A scheduled job finds files with no attachment row and removes them, and reports files referenced by rows but missing on disk. Never deletes a file with a live row.
- **Backup.** The attachment root is part of the backup set; the restore runbook includes it next to the database.
- **UI:** a shared attachments panel on every document screen showing filename, type, size, uploader, date and status, with drag-and-drop upload, inline preview for PDF and images, download and supersede. Show the `[ ATTACHED ]` marker from `DESIGN.md` on records that have files.
- **Out of scope:** OCR and data extraction, email ingestion, line-level attachments, product images, preview of Office formats, external object storage, virus scanning (a scanning hook is left open).

## Technical Implementation Steps

1. Create `backend/app/domains/platform/attachments/` with models, schemas, services, storage adapter and routes.
2. Add the `Attachment` model: id, sha256, original filename, stored name, MIME type, byte size, record type, record ID, status, supersedes ID, supersede reason, uploader, timestamps. Add a unique key on `(record_type, record_id, sha256)` for active links and a check for the record-type allowlist. Add an index on `(record_type, record_id)`.
3. Add one Alembic revision; keep it reversible. The migration does not touch the filesystem. It enables `pg_trgm` and adds a GIN index on `lower(original_filename)` for filename search.
4. Implement `AttachmentStorage`: content-addressed paths, temp write, hash, atomic move, read, exists and delete-orphan. Implement `AttachmentService.upload()` with type, size and count validation; `supersede()` with a reason; and `content()` with record-permission and hash checks.
5. Implement the record-type registry mapping each allowed type to its owning view/edit permission and a record-existence check. Reject an unknown type or a missing record. The same registry filters search results to record types the user may view.
6. Add endpoints: `POST /api/v1/attachments` (multipart with record type and ID), `GET /api/v1/attachments` (metadata search with `filename`, `record_type`, `uploader`, `from`, `to`, `status`, `page`, `page_size` and `sort`, filtered to permitted record types), `GET /api/v1/attachments/{id}`, `GET /api/v1/attachments/{id}/content`, `POST /api/v1/attachments/{id}/supersede`, `GET /api/v1/records/{type}/{id}/attachments`. Use `Idempotency-Key` on upload.
7. Add the settings and document them in `.env.example`: root, max bytes, max per record.
8. Add the cleanup job and its status endpoint; audit uploads and supersedes.
9. Build the shared frontend attachments panel and mount it on the document screens of features 09–13, 15–17, 20 and 25. Do not build per-feature uploads. Build the Files search screen using the data-table pattern: filter bar, results with a record link and download, empty and no-permission states.
10. Add tests:
    - `test_X_31_duplicate_file_is_stored_once`
    - `test_X_31_attachment_is_content_addressed`
    - `test_X_31_file_size_limit_is_enforced`
    - `test_X_31_disallowed_type_is_rejected`
    - `test_X_31_attachment_count_limit_is_enforced`
    - `test_X_31_orphan_file_is_cleaned_up`
    - `test_X_31_download_verifies_hash`
    - `test_X_32_attachment_requires_record_view_permission`
    - `test_X_32_supersede_requires_reason`
    - `test_X_32_attachment_is_never_deleted`
    - `test_X_32_no_public_url_exists`
    - `test_X_32_unknown_record_type_is_rejected`
    - `test_X_32_attachment_search_excludes_unviewable_record_types`
    - `test_attachment_search_filters_by_filename_type_and_date`
11. Add a browser check of the panel: upload, preview, download and supersede, then find the file from the Files search screen.

## Acceptance Criteria

- [x] Files are content-addressed, stored once per hash and linked to allowlisted records at header level.
- [x] Files are not segregated by customer, supplier or document type; the database is the index.
- [x] Size, type and count limits are enforced; executable and archive types are rejected.
- [x] Downloads require the owning record permission plus the attachment permission and stream through the API.
- [x] Superseding requires a reason and audit; nothing is ever hard-deleted.
- [x] Orphan files are removed by the cleanup job; referenced files are never removed.
- [x] The same file uploaded twice is stored once and linked twice.
- [ ] The shared panel appears on every document screen with upload, preview, download and supersede. (Panel built and reachable via the Files screen; mounting on the feature 09–13, 15–17, 20 and 25 document screens happens when those screens exist.)
- [x] Attachment search filters by filename, record type, uploader, date and status.
- [x] Search never returns attachments on records the user cannot view.
- [ ] The attachment root is documented in the backup and restore runbook. (No runbook exists yet; `backend/.env.example` documents the root as part of the backup set.)
- [x] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration round trip.
