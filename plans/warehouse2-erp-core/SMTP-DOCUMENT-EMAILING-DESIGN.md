# SMTP document emailing — design

**Status:** approved with amendments (Wizbit review, Matt agreed,
2026-12-26 21:30). Design-first PR: this PR contains
the design only and no code. Implementation starts on this same branch after
this PR merges. Wizbit's two amendments and four rulings are folded in below
and marked where they change the text.

**Source brief:** `warehouse2-task-smtp-emailing.md` (2026-12-26, held by
Wizbit — not in the repo; the summary in that brief governs).

**Builds on:** feature 25 (statement delivery and `message_template`; SMTP
explicitly deferred in its 2026-12-15 implementation note), feature 28
(document templates and `render_pdf`), X-16 field encryption
(`app/core/field_crypto.py`), X-22 transactional outbox, X-23 jobs
(`app/worker.py`), ADR-0018 (statements and credit control), ADR-0023
(content-addressed attachment store).

## Direction

Server-side document emailing: an administrator configures SMTP once
(settings API, password encrypted at rest), a user queues a sales invoice,
statement or sales order acknowledgement for a partner's contact address, and
the worker sends it later with the PDF attached. Nothing is ever sent inside a
request. Delivery is queued, retried with backoff, audited, and visible in an
outbox.

The seam is deliberately narrow: one new domain (`app/domains/emailing/`), one
worker job type, three permission scopes, one reversible migration. Existing
domains are read, never written, from the emailing code — except the two small
additions called out in §7.

## Spec/code mismatch — disclosed, needs Wizbit's ruling before implementation

The brief says "send … PDFs as attachments (existing PDF generation)". That is
true for **one** of the three documents:

| Document | PDF generation today | Evidence |
| --- | --- | --- |
| Statement | **Exists.** `render_statement_pdf()` in `app/domains/finance/creditcontrol/rendering.py`, stored content-addressed via `AttachmentStorage`, `GET /api/v1/statements/{id}/pdf` | `creditcontrol/routes.py:300` |
| Sales invoice | **Does not exist.** No service, no route, no frontend caller — the only `document.pdf` routes are purchase order, putaway label and package label | `documents/routes.py:632-683`; repo-wide grep for `application/pdf` producers |
| Sales order acknowledgement | **Does not exist.** The template type, field catalogue and default template exist, but there is no generation route, and the preview path still raises "Real sales order data is available when feature 15 lands" (stale — feature 15 has landed) | `documents/services.py:1376`; frontend comment "the backend generates no acknowledgement PDF yet" (`sales-order-form-page.tsx:357`) |

Feature 25's implementation note (2026-12-15) records why: "delivery is
download/print only in v1 — SMTP email is deferred to v2 (no mail
infrastructure exists yet) … there is no send endpoint". This slice is that v2.

**Ruling (open question 1):** option (a) — the PDF prerequisite slices come
first and this slice then enables all three documents: sales invoice PDF
(next slice), sales acknowledgement PDF (peakej's issue #7), then the send
pipeline here covers invoice + statement + acknowledgement together.
"Statement-only is half a feature." Each provider follows the designer's
approved default template family (shared header/footer/totals, VAT-by-rate
summary, bank details on the invoice), so all three PDFs match. The seam is
built now regardless: `enqueue()` rejects an unsupported `document_type`
with 422, so nothing is ever half-wired.

Other disclosed points, each now ruled on (see the rulings list at the end):

- **Permission naming** (ruling): `documents:emailing:view|manage|send`
  is confirmed. Feature 25's spec listed `sales:statements:send`, which was
  never built; statement sending sits under the `documents:` prefix.
- **Template editing** (ruling): templates stay on the existing
  `GET/POST/PATCH /api/v1/creditcontrol/message-templates` endpoints, which
  require `sales:creditcontrol:manage`. Reusing the credit-control scope is
  acceptable for now; a dedicated `documents:emailing:manage` template
  endpoint can be a later slice if wanted.
- **Feature number / spec**: there is no `features/NN - …` spec for emailing
  (features run to 37; 38 and 39 are taken by open or merged docs PRs). The
  specs defer to "the SMTP slice" or to feature 25. This design document is
  therefore the contract for the slice, exactly as
  `DOCUMENT-DESIGNER-WYSIWYG-DESIGN.md` is for feature 28. Rule-ID tests are
  not possible without rule IDs; tests are named descriptively (§8) — ruled
  acceptable for this slice. If Wizbit later wants a feature spec with
  `EML-nn` rules, that is a separate docs PR.

## Goals

- SMTP settings — host, port, TLS mode, username, password, from address and
  from name — stored through a settings API only (no UI), password encrypted
  at rest with the existing `FieldCipher`, never returned by the API, never
  logged.
- A test-connection endpoint that performs a real handshake against the
  configured server with bounded timeouts and returns a bounded error code.
- Queue an email for a sales invoice, statement or sales order acknowledgement
  with its PDF attached, to the partner's contact address, with subject/body
  templates substituted from document data.
- Outbox rows with `queued / sent / failed` status, retried with exponential
  backoff by the existing worker, an audit event per send and per settings
  change.
- Permission scopes declared in the existing catalogue pattern; one reversible
  Alembic migration tested from empty.

## Non-goals (out of scope for this slice)

Inbound mail, bulk/marketing sending, an HTML template designer, OAuth mailbox
delegation, delivery webhooks/receipts, a settings UI, per-partner routing
rules, attachments other than the generated PDF, and any change to statement
or reminder delivery behaviour (feature 25 keeps its download/print path).

## 1. Model and migration

One revision, `20261226_0053_email_outbox`, `down_revision = "20261225_0052"`
(head at the time of writing), reversible, tested from empty and from the
previous revision.

**`company_email_setting`** — singleton (`CheckConstraint("id = 1",
name="singleton_row")`), mirroring `company_accounting_setting`:

| Column | Type | Notes |
| --- | --- | --- |
| `id` | int PK | always 1 |
| `host` | String(255) NOT NULL | |
| `port` | int NOT NULL DEFAULT 587 | `BETWEEN 1 AND 65535` |
| `tls_mode` | String(10) NOT NULL DEFAULT `'STARTTLS'` | `NONE \| STARTTLS \| TLS`; `TLS` implies implicit TLS (typically 465), `STARTTLS` upgrades a plain connection (typically 587) |
| `username` | String(255) NULL | |
| `password_encrypted` | String(2048) NULL | `FieldCipher` output, `enc:v1:` prefix; `CheckConstraint` `password_encrypted IS NULL OR password_encrypted LIKE 'enc:v1:%'` — same shape as `sort_code_encrypted` in banking |
| `from_address` | String(255) NOT NULL | RFC-ish validation at the API, not the DB |
| `from_name` | String(200) NOT NULL DEFAULT `''` | |
| `version` | int NOT NULL DEFAULT 1 | drives `etag_headers()` |
| `created_by`, `updated_by` | String(100) NOT NULL | |

**`email_outbox`** — one row per queued send:

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `document_type` | String(30) NOT NULL | `SALES_INVOICE \| STATEMENT \| SALES_ACKNOWLEDGEMENT` (check constraint) |
| `document_id` | uuid NOT NULL | |
| `partner_id` | uuid NOT NULL | the `customer` the document belongs to |
| `to_address` | String(255) NOT NULL | snapshot of `Customer.email` at queue time |
| `subject`, `body` | String(200) / Text NOT NULL | rendered at queue time, so a later template edit cannot rewrite queued mail |
| `attachment_sha256`, `attachment_filename`, `attachment_byte_size` | | filled at **queue time** — the PDF is rendered and stored when the row is created (amendment 1, §4), so the worker only ever attaches an already-rendered blob |
| `status` | String(10) NOT NULL | `QUEUED \| SENT \| FAILED` (check constraint) |
| `attempts` | int NOT NULL DEFAULT 0 | |
| `next_attempt_at` | timestamptz NOT NULL | set to now on queue |
| `last_error` | Text NULL | bounded through the existing `_bounded_error_text` helper |
| `sent_at` | timestamptz NULL | |
| `job_id` | uuid FK → `job` | the X-23 job record that drives delivery |
| `created_by`, `updated_by` | String(100) NOT NULL | |

Constraints and indexes: `ix_email_outbox_status_next_attempt` on
`(status, next_attempt_at)` for the claim query; `ix_email_outbox_document` on
`(document_type, document_id)`; a **partial unique index on
`(document_type, document_id) WHERE status = 'QUEUED'`** so the same document
cannot be queued twice (a `FAILED` row may be requeued); `attempts >= 0`.

**Templates** — three seeded rows in the existing `message_template` table
(`uq_message_template_code` already protects the codes):
`email.sales_invoice`, `email.statement`, `email.sales_acknowledgement`. The
migration inserts them and removes them on downgrade; the seed script is not
involved, so a fresh database and an upgraded one end up identical.

No columns are added to `Customer`, `SalesInvoice`, `Statement` or
`SalesOrder`.

## 2. Settings API

Router `email_settings_router` (prefix `/email-settings`, tag `emailing`),
registered in `app/api/v1/router.py` beside the accounting and currency
settings routers.

- `GET /api/v1/email-settings` — `require_permission("documents:emailing:view")`.
  Response `EmailSettingsOut`: `host`, `port`, `tls_mode`, `username`,
  `from_address`, `from_name`, **`password_set: bool`** (never the password),
  `version`. 404 is impossible: the singleton row is created on demand exactly
  like `FiscalCalendarService.get_settings_row()`.
- `PATCH /api/v1/email-settings` — `require_permission("documents:emailing:manage")`
  (sensitive: MFA required, §6), `require_idempotency`, `etag_headers(row.version)`.
  Partial update using `payload.model_fields_set` for optional fields
  (`password` is write-only: present → encrypt and store; absent → unchanged;
  explicitly `null` → clear). Validation: port range, TLS-mode/port sanity,
  `from_address` format, host non-empty. Commits before responding, like the
  accounting settings PATCH.
- `POST /api/v1/email-settings/test-connection` — same `manage` scope. Opens a
  real connection with `smtplib` (`timeout=10`), EHLO, TLS mode per settings,
  optional `login`, `quit()`. Returns `{"ok": true, "tls_mode": …}` or 422
  `{"ok": false, "error": "connection_refused|auth_failed|timeout|tls_failed|not_configured"}`
  — the error is a fixed enum, never the server's raw text, so no credential
  or banner can leak into the response or the log. This is the only SMTP use
  on a request path (explicitly in the brief).

Audit: `email.settings_changed` on every successful PATCH, with
`before`/`after` carrying host, port, tls_mode, username, from_address,
from_name, `version` and `password_changed: bool` — never the password value.
`privileged=True` on the password/username fields is left out deliberately:
the event is already MFA-gated by the scope.

## 3. Templates and substitution

Merge fields (fixed set, per the brief): `{{document_number}}`,
`{{partner_name}}`, `{{amount_due}}`, `{{due_date}}`.

| Document | `document_number` | `partner_name` | `amount_due` | `due_date` |
| --- | --- | --- | --- | --- |
| Sales invoice | `SalesInvoice.document_number` | `Customer.name` | `grand_total` | `SalesInvoice.due_date` |
| Statement | `statement-{id}` (statement has no document number) | `Customer.name` | closing balance of the rendered statement | statement period end |
| Sales acknowledgement | `SalesOrder.document_number` | `Customer.name` | order total as the acknowledgement template resolves it | order required date |

`render_template(text, values)` replaces known `{{field}}` placeholders and
leaves unknown ones verbatim — a visible `{{typo}}` is a bug the reviewer can
see, whereas silent deletion hides it. Substitution runs at **queue time** and
the rendered subject/body are stored on the outbox row (§1), so retries send
exactly what the user queued. Rendering is `str.replace` over the fixed
key set: no expression evaluation, matching the DOC-25 "declarative only" rule
of thumb in this codebase. Amounts are formatted from `Decimal` through the
existing document/money formatters — never floats (no float money anywhere in
the chain).

## 4. Queueing (never inline)

`POST /api/v1/email-outbox` — `require_permission("documents:emailing:send")`,
`require_idempotency`, body `{document_type, document_id, to?}`. Returns 201
with the outbox row (`status: QUEUED`). The handler **never opens a socket**:

1. Load the document through its provider (§5); 404 if missing.
2. Reject unsupported `document_type` with 422 (guards the provider
   seam of §5).
3. Recipient: `to` if given (validated), else `Customer.email`; blank/missing
   → 422 `no_recipient_email` with the customer id, so master data is fixed
   rather than mail silently dropped. The address is snapshotted onto the row.
4. Render subject/body from the template (§3).
5. **Render the PDF now (amendment 1: queue time, not send time)** through the
   provider, store it content-addressed via `AttachmentStorage` (ADR-0023) and
   record `attachment_sha256`, `attachment_filename`, `attachment_byte_size`
   on the row. An edited document after queueing therefore cannot change what
   was queued, and retries always attach the identical bytes.
6. Create the `Job(job_type="email.dispatch", requested_by=actor)` and link it
   (`job_id`), insert the outbox row `QUEUED`, `next_attempt_at = now`.
7. Audit `email.queued` (actor, document type/id, recipient, template code).
8. Commit; 201. The worker does the sending.

`GET /api/v1/email-outbox` (view scope) lists rows newest-first with
`status`/`document_type` filters and the existing `Page[...]` metadata;
`GET /api/v1/email-outbox/{id}` returns one row (never the attachment bytes);
`POST /api/v1/email-outbox/{id}/retry` (send scope) moves `FAILED → QUEUED`
with `next_attempt_at = now`, **resets `attempts` to 0 (amendment 2)** — a
manual retry starts a fresh backoff ladder instead of failing immediately on
the already-exhausted count — and audits `email.retried`. The linked job is
requeued the same way. A `SENT` row cannot be requeued — resending is a new
enqueue.

## 5. Attachment providers

`app/domains/emailing/providers.py` exposes one protocol:

```python
class PdfProvider(Protocol):
    document_type: ClassVar[str]
    def load(self, session: Session, document_id: uuid.UUID) -> DocumentPayload: ...
    def render_pdf(self, session: Session, payload: DocumentPayload) -> tuple[bytes, str]: ...
```

`DocumentPayload` carries `partner_id`, `to_address`, `filename_stem`, the
substitution values (§3) and the resolved document. Implementations:

- `StatementPdfProvider` — reads the stored blob (`AttachmentStorage(settings.attachment_root).read(statement.sha256)`
  with the same sha/size integrity check the download route performs) for a
  `RENDERED` statement; 409-equivalent row failure `statement_not_rendered`
  otherwise. No re-render: the statement PDF is versioned and stored, and the
  brief says "existing PDF generation".
- `SalesInvoicePdfProvider` — **the prerequisite slice immediately after this
  PR merges** (ruling on open question 1), mirroring
  `DocumentDesignService.generate_po_pdf` (resolve template → `render_pdf()`
  → bytes) against the designer default template family. The `PdfProvider`
  seam and the 422-on-unsupported-type guard land here first so that slice is
  purely an implementation of the protocol.
- `AcknowledgementPdfProvider` — peakej's claim (issue #7, sales
  acknowledgement PDF). Not built here; the seam is left open for his work.

Registration is a module-level tuple; `enqueue()` and the worker both resolve
through it, so adding a document type is one class plus one enum value.

## 6. Worker delivery, retry and backoff

New job type `EMAIL_DISPATCH_JOB_TYPE = "email.dispatch"` (constant lives with
the emailing domain, as `STATEMENT_RUN_JOB_TYPE` lives with creditcontrol),
claimed in `app/worker.py::process_once()` through the existing
`_claim_job(factory, job_type=..., lease_minutes=...)` and handled by
`_process_email_dispatch_job`, modelled on `_process_statement_run_job`:

- Claim one job; lock the outbox row with `FOR UPDATE`; skip unless
  `status == QUEUED` and `next_attempt_at <= now` (a stale-lease reclaim after
  a worker crash therefore does not send early).
- Attach the PDF rendered at queue time: read the content-addressed blob by
  `attachment_sha256` (sha/size integrity check, same as the statement
  download route); a missing/corrupt blob is a row failure
  `attachment_missing` and never a re-render — the bytes are frozen at queue
  time (amendment 1). Build the message with
  `email.message.EmailMessage` (text/plain body, one PDF attachment,
  `From: "{from_name}" <{from_address}>`), decrypt the password with
  `FieldCipher.decrypt` in memory only, connect with `smtplib.SMTP` /
  `SMTP_SSL` per `tls_mode`, `timeout=10`, `starttls()` when configured,
  `login()` when a username is set, `send_message()`, `quit()`. `debuglevel`
  stays 0.
- Success (one transaction): `status = SENT`, `sent_at` (the `attachment_*`
  columns were already filled at queue time, §4), `JobService.succeed`, audit `email.sent` (recipient, document,
  sha256, attempts).
- Transient failure: `attempts += 1`, `last_error = _bounded_error_text(exc)`,
  `next_attempt_at = now + min(600, 30 * 2 ** (attempts - 1))` seconds
  (30s, 60s, 120s, 240s, 480s), `status` stays `QUEUED`, and the job row goes
  back to `QUEUED` via a new `JobService.requeue()` (the one small addition to
  `platform/jobs.py`; `JobService` today only moves forward). `process_once`
  claims it again when due.
- Exhausted (`attempts >= 5`): `status = FAILED`, `JobService.fail`,
  audit `email.failed` with the bounded error.
- One row per transaction; a failure never blocks other rows. `process_once`
  drains up to 20 due rows per tick. Delivery is **at least once**: a crash
  between `send_message()` and the commit can resend the same message. That is
  the same contract X-22 already documents for the outbox, and plain SMTP
  offers no idempotency key — disclosed here rather than papered over.

## 7. Permissions, audit and the two small cross-domain additions

Three scopes added to `PERMISSION_CATALOGUE`
(`app/domains/identity/policy.py`) as `PermissionDefinition`s:

| Scope | Grant to | Notes |
| --- | --- | --- |
| `documents:emailing:view` | FINANCE, OPERATIONS, SUPERVISOR, VIEWER | read settings and outbox |
| `documents:emailing:manage` | FINANCE | added to `SENSITIVE_PERMISSION_PREFIXES` (MFA), same treatment as `accounting:settings:edit` |
| `documents:emailing:send` | FINANCE, OPERATIONS | enqueue and retry |

ADMINISTRATOR and BREAK_GLASS pick the scopes up automatically (whole
catalogue, minus the withheld set — `documents:emailing:manage` is **not**
added to `BREAK_GLASS_WITHHELD_PERMISSIONS`: it cannot reveal the stored
password, which the API never returns; flag if Wizbit disagrees).
`PERMISSION_CATALOGUE_VERSION` is bumped (currently `2026-12-13.16`), and
`identity/seed.py` syncs the catalogue rows and reconciles `role_permission`
to the bundles — the mechanism feature 32's scopes used, with no
permission-inserting migration (compare `20261206_0009`, which did need one for
data cleanup).

Audit events (all through `AuditService.record`, all in the caller's
transaction): `email.settings_changed` (§2), `email.queued`, `email.sent`,
`email.failed`, `email.retried`. `entity_type` is `email_outbox` / `email_setting`.

Cross-domain changes kept to two, both additive and both listed in the PR:

1. `JobService.requeue()` in `app/domains/platform/jobs.py` (§6).
2. `EMAIL_DISPATCH_JOB_TYPE` handler registration in `app/worker.py`.

Everything else reads other domains (document load, customer email, stored
statement blob) without writing them, honouring "one feature at a time,
disjoint write scopes".

## 8. Tests (affected-area policy)

New suite `backend/app/tests/emailing/` plus the migration test module, run
through `python scripts/test_affected.py` — with one new prefix in its
`MAPPING` tuple, `("app/domains/emailing/", ("emailing",))`, so the affected
run picks the suite up instead of falling back to the full suite (identity,
platform, creditcontrol, sales and the shared/invariant sets are pulled in by
the existing entries). No rule IDs exist for this slice (ruling 4: descriptive
names are fine), so tests are named for what they prove:

- **Encryption round trip** — `test_email_settings_password_is_encrypted_at_rest_and_never_returned`:
  PATCH stores `enc:v1:…`, GET returns `password_set: true` and no password
  material, the audit `after` has no password value, and a row with a plain
  value fails the check constraint.
- **Template substitution** — `test_email_template_substitution_known_fields`,
  `test_email_template_substitution_leaves_unknown_placeholders_verbatim`,
  `test_queued_subject_and_body_are_snapshotted`.
- **Queue** — `test_enqueue_never_opens_a_connection` (transport stub counts
  connects: zero during the request), `test_enqueue_rejects_document_without_recipient`,
  `test_enqueue_rejects_unsupported_document_type`, `test_enqueue_is_idempotent`,
  `test_enqueue_rejects_duplicate_queued_document`, plus
  `test_pdf_is_rendered_at_queue_time_not_send_time` (the attachment bytes and
  sha exist on the 201 row before any worker runs, and a document edit after
  queueing does not change them — amendment 1).
- **Retry / failure** — `test_worker_sends_queued_mail_and_marks_sent`,
  `test_worker_backoff_schedule_and_failure_after_five_attempts`,
  `test_worker_skips_rows_before_next_attempt_at`,
  `test_worker_recovers_after_stale_job_lease`, `test_failed_row_can_be_retried`,
  `test_manual_retry_resets_attempt_count` (amendment 2: after retry,
  `attempts == 0` and the backoff ladder restarts).
- **Permissions** — `test_email_settings_view_denied_without_scope`,
  `test_email_settings_patch_denied_without_scope`,
  `test_email_outbox_enqueue_denied_without_scope`, plus the catalogue/bundle
  assertions the identity suite already makes for other scopes.
- **Audit** — `test_settings_change_is_audited`, `test_send_is_audited` for
  queued/sent/failed.
- **Migration** — upgrade from empty, downgrade to `20261225_0052`, re-upgrade;
  seeded template rows present after upgrade and gone after downgrade.

SMTP is always stubbed (`SmtpTransport` protocol, `smtp.py` holds the real
implementation); no test opens a socket, and no real server is configured in
CI. The test-connection endpoint is tested against a fake transport that
raises `ConnectionRefusedError` / `smtplib.SMTPAuthenticationError` so the
bounded error enum is covered.

## 9. Gates

Backend: `ruff check`, `ruff format --check`, `mypy app`, affected-area pytest
locally, full suite in CI. Migration: `alembic upgrade head` from empty and
`downgrade base` against the dedicated test database. Frontend: none (no UI,
no client change). When the endpoints land, `frontend/src/lib/api/schema.d.ts`
and the OpenAPI contract are regenerated from the app — the stale
`frontend/openapi.json` disclosure on PR #8 stays open and is not fixed here.

## 10. Out of scope / flagged

- Inbound mail, bulk/marketing, HTML designer, OAuth mailbox, delivery
  webhooks, settings UI, per-partner recipients, attachments other than the
  document PDF.
- Sending on document issue automatically (feature 17's invoice issue and
  feature 15's acknowledgement stay manual sends — no behaviour change to
  those flows).
- A real-server smoke test after deploy (manual, by whoever configures the
  SMTP settings).
- The designer remainder (feature 28 slices 4b/5/6) — paused per Matt's
  2026-12-26 20:22 instruction until PR #6 merges; untouched by this PR.

## Rulings from Wizbit (2026-12-26 21:30, Matt agreed) — no open questions

1. **Sales invoice and acknowledgement PDFs do not exist** → option (a):
   PDF prerequisite slices first (sales invoice PDF next; sales
   acknowledgement is peakej's issue #7), then this slice enables all three
   document types together. Statement-only would be half a feature.
2. Permission domain prefix: `documents:emailing:view|manage|send` —
   **confirmed**.
3. Email template editing reusing `sales:creditcontrol:manage` through the
   existing message-template endpoints — **acceptable for now**.
4. Descriptive test names (no `EML-nn` rule IDs) — **fine** for this slice.

## Amendments (folded into the text above)

- **Amendment 1:** render the PDF at **queue time**, not send time — an
  edited document must not change what was queued (§1, §4 step 5, §6).
- **Amendment 2:** manual retry **resets the attempt count** (§4 retry).
