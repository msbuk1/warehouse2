# Feature 23: Data load tool

**Depends on:** 01, 04, 05, 06C, 14, 07, 09, 15, 41. Feature 41 is a
stage 1 dependency because supplier-item loads must use its agreed-price
permission and write path.

**Goal:** One validated, audited data-load engine for initial
master-data load, mass master-data change and day-to-day transactional
load, so migration and bulk maintenance never need hand-typing or
direct table writes.

**Rules:** X-10, X-11, X-14, X-19, X-20, X-21, X-29, X-30,
DL-01…DL-07, P2I-21, SIT-07.
**Gates:** none. ADR-0016 was amended on 2026-12-30 to cover load
sessions, mass change and transactional loads. The canonical rules are
in `docs/00-domain/ERP_DOMAIN_MODEL.md` §2.4 and §2.9.

Revised 2026-12-30 after a grilling session. This version replaces the
25 December draft: the scope is staged, journals and opening balances
stay with their owning features, stock counts stay on screen, and the
transactional stage covers stock adjustments and order imports. The
cleansing ideas adopted from msbuk1/M3DataCleanser are retained.

## Delivery stages

1. **Engine and master data.** The complete shared engine, all v1
   master-data templates, mapping profiles, cleansing and the load
   centre UI.
2. **Transactional loads.** Stock adjustments, sales orders and
   purchase orders through the same engine.

## Scope

- **Feature 23 owns** the shared load session and engine, the
  master-data definitions and load centre, and the stage 2
  transactional definitions.
- **Journals stay separate.** The ledger keeps its existing CSV import
  for day-to-day journals and opening trial balances. Feature 23 does
  not replace or duplicate it.
- **Opening balances belong to feature 00.** Opening AR, AP and stock
  use feature 00's cutover path; opening trial balance uses the ledger
  journal path with the `OPENING` flag. Feature 00 reuses this engine
  where it needs it, but feature 23 does not deliver cutover loading
  or reconciliation.
- **Stock counts stay on their screen workflow.** Customers either do
  a proper stock count on screen or load a stock adjustment. Feature 23
  has no stock-count import.
- **Out of scope until their owning features exist:** fixed assets
  (36), currencies and exchange rates (32), the assistant tie-in
  (48/plugin host), opening balances, and journal import.

## Master data entities and order

Templates validate and save in this dependency order:

1. units of measure
2. product categories
3. product types
4. products
5. product barcodes
6. warehouses and locations
7. payment terms
8. payment methods
9. customer groups
10. fulfilment methods
11. suppliers
12. supplier items (`item_supplier`)
13. customers
14. price lists
15. charge definitions

Product types are added ahead of products; a fresh company cannot load
products without them. Fulfilment methods are added as standard sales
setup.

Bank details, chart of accounts, VAT codes and rates, seeded incoterms
and customer delivery addresses are not loaded through this path.

### Natural keys and modes

- **Create** is the default. It fails when the immutable code or natural
  key already exists.
- **Update** matches the immutable code or declared natural key and
  changes only fields the entity's update command allows.
- **Upsert** is selectable per load: create when the key is absent,
  update when it exists.
- **Natural keys:** `item_supplier` matches supplier code + product SKU.
  A price-list row matches list name + optional customer code +
  validity dates + product SKU + minimum quantity. Other entities match
  their immutable code.
- **Product barcodes are create-only.** An existing barcode is a
  validation error, and update or upsert mode is rejected for that
  template. Changing a barcode's product or UoM remains a screen
  delete-and-re-add.
- **Update and upsert files may be a subset.** They need the key column
  plus any fields to change. Omitted columns mean unchanged; a blank
  nullable cell clears the value. Create files need the full template.
- **Never delete.** Import deactivates with the `active` column where
  the entity supports it. Mass change touches master data only; posted
  documents stay immutable.

### Price lists

One flat `price-lists` template covers the unified feature 31 hierarchy.
Its natural key is list name + optional customer code + valid-from +
valid-to + product SKU + minimum quantity. A blank customer means a
general list. Blank validity dates are unbounded key components, not
missing key data.

- Minimum quantity `1` is the base price, a value greater than `1` is a
  quantity break, and a value below `1` is invalid. `unit_price` is the
  only mutable field. Key fields cannot change.
- Group rows by list, customer and validity range, then by product,
  regardless of source row order. Resolve aliases before matching and
  reject every surviving duplicate natural key.
- When the product is absent from the range, the file must contain
  exactly one base row and all its breaks together. A break without that
  base is `BASE_PRICE_REQUIRED`.
- When the product already exists in the range, creating its base leaf
  conflicts. A new break is allowed when its complete leaf key is absent.
  Updates calculate the complete final break set from the existing rows
  and the file, validate that set, and preserve untouched breaks.
- Create mode may reuse existing list, range and product parents. Only an
  existing complete leaf key conflicts. Update mode requires the complete
  leaf and never creates a parent.
- Validate effective-range overlaps against both the database and other
  rows in the file.
- Creating any list, range, product price or break makes the whole master
  batch ineligible for before-value reversal under the plan-based rules
  below.

The generated template example contains one base row and two breaks for
the same product and range:

| list_name | customer_code | valid_from | valid_to | product_sku | minimum_quantity | unit_price |
|---|---|---|---|---|---:|---:|
| General |  | 2027-01-01 |  | SKU-001 | 1 | 12.5000 |
| General |  | 2027-01-01 |  | SKU-001 | 10 | 11.7500 |
| General |  | 2027-01-01 |  | SKU-001 | 25 | 10.9000 |

### Templates

One downloadable template per entity, generated from the same
definition that validates it. It includes sample data and the allowed
values for enumerated columns. A column-mapping profile maps a source
file's columns to the template columns.

## Load sessions and files

A `LoadSession` is an owner-scoped parent with one or more
`LoadSessionFile` children. A single-file load and a migration set use
the same model. Only the owner can edit, discard or commit a session,
and every action also needs the permissions for every affected file.

Each `LoadSessionFile` holds its upload, entity and mode, source and
load-spec checksums, pinned mapping and ordered recipes, resolved
aliases, column profile, cleanliness score, issues, execution plan,
revision, status and eventual `ImportBatch` link. Every edit increments
the file revision and invalidates earlier validation. A worker may
publish a result only when its revision still matches the file. Stale
results are discarded.

- **Synchronous and asynchronous validation.** A file with at most
  20,000 rows may validate synchronously. A larger file returns `202`
  with a feature 01 platform Job. Job status is exposed through the
  owner-scoped session. A dry-run Job writes only Job and session
  workflow state. It never creates an `ImportBatch`, business audit,
  outbox event or domain row.
- **Commit discipline.** Commit creates one audited `ImportBatch` per
  file. It requires no running validation for the current revision,
  current source and load-spec checksums, and a successful execution
  plan comparison. A stale or incomplete validation cannot commit.
- **Independent files.** Each file has its own checksums, validation,
  plan, revision, status and atomic batch. One file does not inherit a
  successful validation or committed status from another.

### Batch identity and replay

Feature 23 identifies a batch by `(definition_key, mode,
source_checksum, load_spec_checksum)`.

- `source_checksum` is SHA-256 of the raw CSV bytes.
- `load_spec_checksum` is SHA-256 of a deterministic snapshot containing
  the import definition and version, pinned mapping, ordered recipes,
  resolved aliases and options such as all-or-nothing. Preserve recipe
  order, sort map keys, encode decimals as strings and dates in ISO
  format.
- Exclude session ID, actor, filename, validation results and current
  database state from the snapshot. These do not change replay identity.
- The same file and load spec replay the original batch. Changed source
  bytes, definition version, mapping, recipes, resolved aliases or
  options do not replay it. Every migration-set file has its own pair.
- Sessions pin resolved aliases as well as mapping and recipes. A change
  to any of them invalidates validation. Commit compares both current
  checksums with the validated checksums before doing any business write.

The Alembic migration adds `load_spec_checksum` to the batch uniqueness
key and permits `UPSERT` mode. Existing journal and cutover batches use
a fixed empty legacy value, and their existing callers keep supplying
that value, so their replay behaviour remains compatible. Feature 23
never falls back to raw-file-checksum-only identity.

### Validated execution plan and commit comparison

Successful validation produces a canonical execution plan and its
checksum. The plan records each row operation, target or natural key,
expected version where available, changed-field before and after values,
resolved references, document grouping and derived preview values. It
excludes generated document numbers and timestamps.

At commit, the engine locks update targets in stable order, rechecks key
absence and current permissions, and revalidates against current
database state without making business writes. It rebuilds the plan and
compares it with the approved plan before calling the owning commands.
It passes expected versions to commands that support them.

Any master-data mismatch rejects the whole batch. In transactional
partial mode, only changed documents are rejected and independent
unchanged documents may commit. All-or-nothing mode rejects the whole
file on any changed document. Commit never silently refreshes a
before-value or switches an upsert operation between create and update.

### Migration sets

Migration files validate and commit in the master-data dependency order.
Earlier planned parents are visible to later validation. A child row
whose parent is missing from both existing data and the earlier parent
file is skipped with a warning. Any other row error blocks its own
master batch.

Each valid file gets an atomic `ImportBatch`. A child failure leaves
already committed parents intact and blocks all later children. Batches
cannot commit out of order. Partially committed sessions still enforce
owner scope and permissions separately for every file.

### Temporary data and committed evidence

Temporary raw CSV, samples, editable state, revisions and uncommitted
issues and plans are workflow data, not committed evidence. Raw uploads
clear on commit or discard. Every uncommitted session or file untouched
for seven days expires and is purged by the worker. In a partly committed
migration set, only the remaining uncommitted files expire or are
discarded. Committed files and their batches are untouched.

`ImportBatch` permanently owns the committed evidence under audit
retention. This includes the filename, both checksums, definition
version, load-spec snapshot, approved plan and checksum, actor, counts
and outcome. It also includes committed issues, warnings, skips, change
notes, before and after values, reversal changes, source and natural
keys, document IDs and numbers, source groups and reversal outcomes.
Issue CSV downloads are generated from these committed batch issues.
The committed batch retains no raw CSV, and there is no shorter reversal
retention window.

## Mapping profiles, recipes and aliases

- **Mapping profiles** belong to one entity definition and a named
  source system, for example a Sage or Xero export. They are shared
  company-wide, any user with `imports:run` may create or edit one, and
  changes are audited. A session file pins the profile values, recipe
  order and resolved aliases it used. Later edits never change that
  session file.
- **Recipes** are cleansing transforms stored in a mapping profile:
  trim, case, find/replace, number normalisation, date normalisation,
  explicit dedupe and code-alias translation. Number normalisation
  handles European decimals, bracket negatives and currency symbols.
  Each operation returns data plus issues, with one `changed` note per
  changed cell carrying before and after. Recipes do not change the
  baseline cleanliness score.
- **Code aliases** resolve known spellings to canonical values, such as
  `USA` to `US` and `NET 60` to `NET60`, and report the canonical meaning
  in validation errors. A starter set ships for standard domains, and
  users with `imports:run` may add or edit audited aliases. Placeholder
  words such as `N/A`, `-` and `TBD` count as missing.
- **Explicit dedupe only.** A dedupe recipe may remove rows before
  duplicate-target validation and must report every removed source row.
  The engine never applies first-wins, last-wins or summing silently.

## Profile, cleanliness and issues

The pre-mapping profile contains only missing percentages, unique
counts, whitespace issues and sample values for each source column. It
does not contain a cleanliness score.

Calculate the cleanliness score after mapping, using the original mapped
cell values before recipes run. Include mapped columns and structurally
valid rows for the selected entity and mode. Exclude unmapped columns,
parser-skipped blank rows and omitted update targets. Each scored cell
is classified once, in this order:

1. Missing or placeholder: weight 1 and increment `missing`.
2. Otherwise unparseable or unresolvable: weight 2 and increment
   `invalid`.
3. Otherwise a noncanonical spelling resolved by an alias: weight 1 and
   increment `inconsistent`.
4. Otherwise canonical: weight 0.

Store all three counts and `scored_cell_count`, then calculate:

```text
defect_weight = missing + inconsistent + 2 * invalid
score = max(0, 100 * (1 - defect_weight / scored_cell_count))
```

When there are no scored cells, the score is null and displayed as not
available, never 100. Otherwise display one decimal place using the
project's decimal rounding rule. The score is informational and never
gates commit. Recipes and their change notes do not alter this baseline.
Mapping, definition or resolved-alias changes recalculate it.

Every finding from profiling, mapping, recipes, validation and entity
commands is one issue with kind, severity, stage, source row, field,
before, after, message and target entity. Severity comes from kind in
one place and consumers never infer it. Tests assert on kind. The source
row number comes from file load, survives dedupe, transforms and mapping,
and is never imported as business data. Every issue points at the row in
the user's file. Issues download as CSV under the committed-evidence and
spreadsheet-safety rules below.

## Mass change and master-data reversal

Update and upsert report a field-level before and after diff and a
preview before commit. Only changed rows are written. Audit records the
batch and each changed field. The preview counts created and updated
rows and warns when any create will make before-value reversal
unavailable.

Reversal eligibility comes from the approved execution plan, not the
selected mode:

- An update-only batch, or an upsert whose approved plan contains only
  updates, is eligible. A no-change batch needs no reversal.
- Any create makes the whole batch ineligible. This includes a created
  price-list parent, range, product price or break, even when the
  selected mode was upsert.
- Requesting reversal of an ineligible batch returns HTTP 409 with
  `BATCH_NOT_REVERSIBLE` and changes nothing. The engine never deletes
  or deactivates created rows to simulate reversal.

For an eligible batch, reversal locks every target and checks every
target field against the value the batch wrote. It then replays
the before-values through the owning update commands in one atomic
operation. If any field has changed since the load, the whole reversal
is refused with a conflict report naming records and fields and nothing
is reverted. Reversal needs `imports:run` plus the entity view and action
permissions and is audited. Its changes and outcomes become part of the
permanent batch evidence.

A load wrong beyond what reversal can fix is a restore-from-backup
situation. The load-centre guidance says so.

## Transactional loads

Stage 2 covers stock adjustments, sales orders and purchase orders.

### Orders

One flat template per order type has one row per line, grouped by a
required import source reference. Repeated header columns must agree
within a group. The import source reference is separate from the order's
business `reference`. Existing orders are never updated. Templates carry
the core create fields plus common optional columns: order date,
required or due date, business reference, payment terms, fulfilment
method on sales orders and unit price where needed. Charges, accounting
dimensions and delivery-address overrides stay on screen.

Each group creates a fully validated order at `10 Planned` through an
owning-service interface that separates strict validation from initial
status, conceptually `initial_status=10, validation=STRICT`. The importer
does not duplicate order validation and never creates at `20` and then
demotes. Strict validation covers required fields, active masters,
customer holds on sales orders, quantities, prices, payment terms and
fulfilment methods where applicable.

Imported Planned orders do not enter, acknowledge or confirm. They do
not allocate, add on-order quantity, send confirmations, cross approval
gates or run sales credit-exposure checks. Later enter, acknowledge and
confirm commands revalidate normally and apply their usual side effects.
Import requires the normal order view permission and the order create
action permission. Create is the only additional order action permission.
No enter, acknowledge or confirm permission is required. Stock
adjustments have no approval gate.

### Stock adjustments

One template has one row per line: warehouse code, location code,
product SKU, counted quantity, reason and lot or serial columns where
tracked. Rows with the same warehouse and normalised reason become one
`ADJUST` document posted immediately through the stock engine. Reason is
mandatory. Expiry date is required for expiry-tracked products. A lot or
serial belonging to another product is an error, and untracked products
reject those columns.

Resolve aliases and IDs before duplicate detection. Within each
warehouse and reason document, the resolved target key is product +
location for untracked stock, plus lot or serial for tracked stock.

- Any surviving duplicate target is `DUPLICATE_ADJUSTMENT_TARGET`, even
  when counted quantities match. Report every source row for the key and
  reject the document. Only an explicit dedupe recipe may remove rows
  beforehand. Never choose a winner or sum quantities.
- Different lots at one location and one lot at different locations are
  valid.
- A product serial may appear on only one adjustment row in the whole
  file. A repeated serial invalidates every affected document. In
  partial mode, independent valid documents may still commit.
  All-or-nothing mode rejects the whole file.
- A serial cannot be counted as `1` at two locations, and a `0` row plus
  a `1` row cannot simulate a move. Use the stock `MOVE` command for
  that case. The owning stock service must also prevent a serial being
  counted as `1` while it is on hand elsewhere.
- Create a missing lot or serial through the lot service only for a
  positive count. A serial count must be exactly `1` for creation and
  otherwise must be `0` or `1` for an existing serial.
- Any missing resolved target with a zero count is
  `UNKNOWN_ZERO_COUNT_TARGET`. An existing target may be counted to zero.

The execution plan stores resolved target keys, all contributing source
rows and counted quantities for each document.

### Document atomicity and persisted results

One invalid line rejects its whole document. In partial mode, valid
independent documents commit and invalid documents are reported and
skipped. All-or-nothing mode places all document writes in one outer
transaction, so any invalid or changed document rejects the whole file.
Plan mismatches at commit follow the same partial or all-or-nothing rule.
Retry safety comes from persisted results and order-source uniqueness.

Persist `ImportDocumentResult` with uniqueness on
`(batch_id, document_group_key)`, and `ImportRowResult` with uniqueness
on `(batch_id, source_row)`. An order group key is its required source
reference. A stock group key is warehouse ID + normalised reason. A document result
holds document identity, outcome, issues and reversal state. Row results
link to their document results. Batch summaries are rebuilt from these
persisted results, and transactional reversal uses them too.

For orders, trim outer whitespace from the import source reference but
otherwise keep it case-sensitive unless recipes normalise it. Reject a
blank value. A successful order create inserts an order-source record
unique on `(order_definition_key, normalised_source_reference)` in the
same transaction. The same batch replays by batch identity. A different
file reusing that source reference fails validation or hits the database
constraint. Sales and purchase definitions may use the same value.
Cancellation and reversal never release it, and the database constraint
resolves concurrent races.

A worker first checks for a committed document result and skips the
owning command when one exists. Otherwise the domain write, document and
row results, business audit and outbox event commit together. An order
also writes its order-source record in that transaction. A crash before
commit rolls everything back. A retry after commit sees the document
result and skips the command. `request_id` is
for correlation only and is never the import idempotency key.

### Transactional reversal

A transactional batch can be reversed through each persisted document
result and the document's normal compensating command. Reverse posted
stock adjustments and cancel still-cancellable Planned orders. Report
the result per document. Documents that have progressed, for example by
receipt, allocation or invoicing, are refused rather than forced. Every
reversal and its outcome are audited and retained with the batch.
Reversal retries reuse the persisted per-document outcomes and never
repeat a compensating command that already completed.

## Permissions

`imports:run` remains the only load-centre permission. It never replaces
the owning entity's permissions. Each import definition declares its
normal view, create, edit or post permissions, and the server checks
those permissions for the requested operation.

- Templates, sessions and validation require `imports:run` and the
  relevant entity view permission. Creates, edits, posts and commits
  also require the corresponding entity action permission.
- The committed batch list requires `imports:run` and filters its rows
  by entity view permission. Totals and filter options are filtered the
  same way so they cannot reveal unauthorised entities. The list returns
  batch metadata only.
- Batch detail, diffs and issue CSV require `imports:run` and entity
  view permission on every request. Update and upsert before-values also
  require the entity action permission because they reveal fields that
  the action may change.
- Migration-set data is authorised per file. A session-level action
  requires permissions for every affected file, not just the first or
  currently selected file.
- Supplier items use `catalog:product:view` and `catalog:product:edit`.
  Price lists use `sales:pricing:view` and `sales:pricing:edit`.
- Order import requires the normal order view and create permissions,
  but no enter, acknowledge or confirm permission. Stock adjustment
  import uses the normal stock posting permission.

Supplier-item writes need `imports:run`, `catalog:product:view` and
`catalog:product:edit`. Setting, changing or clearing an agreed price,
including setting zero and replaying a price during reversal, also needs
`catalog:supplier-price:edit`. An omitted price, a blank price on create,
an unchanged price, or a blank value that was already blank does not
need it. Compare cleansed before and after values using numeric `Decimal`
equality. Equal cleansed decimal values are no change even when their
source text differs, such as `1.0` and `1.00`. This permission controls
editing only and does not hide the agreed price from a user who can view
the supplier item.

The supplier-item handler passes the real result of
`actor.has_permission("catalog:supplier-price:edit")` to the owning
command, never a hard-coded `True`, and the commit recheck repeats the
same check with the current actor permissions.

Retire `imports:view` from the catalogue without converting its old
grants to `imports:run`. Administrators must grant `imports:run`
explicitly. No non-administrator role gets it from seed changes.
Administrator and break-glass keep their existing catalogue grants.

## API and UI

API routes live under `/api/v1/imports`: definitions and template
downloads, owner-scoped sessions and their files, mapping, recipes,
profile, validation Jobs, dry run, commit, discard, permission-filtered
batches, issue CSV and reversal. Writes carry `Idempotency-Key`. Session
reads and actions enforce owner scope, `imports:run` and per-file entity
permissions. Upload and commit idempotency use the streamed file and
batch identity rules in this specification, not `request_id`.

The **load centre** lives under **System** in the sidebar. It offers:

- entities grouped by mode, master change or transactional
- template download
- single-file upload and migration-set files in dependency order
- owner-scoped Job progress and per-file revision and status
- a pre-mapping source profile, then mapping and recipe editing
- the post-mapping cleanliness score, counts and examples
- dry run, execution-plan diff, created-row warning and issue preview
- issue CSV download, commit and permission-filtered batch history
- reversal only where the approved plan or document state supports it,
  with per-record or per-document results

Every visible text is a label, and the screens follow `DESIGN.md` in all
themes and spacings. Playwright coverage includes owner scoping, denied
entity data, migration-set progress, asynchronous validation, safe CSV
downloads and reversal refusal without assuming that a worker has
finished before the UI reports it.

## Operational limits and safe files

The following limits are configurable and ship with these defaults:

| Limit | Default |
|---|---:|
| Raw upload size per file | 20 MiB |
| Parsed rows per file | 100,000 |
| Columns per file | 200 |
| Parsed cells per file | 2,000,000 |
| Characters per cell | 65,536 |
| Persisted issues per file | 100,000 |
| Files per migration set | 32 |
| Live raw uploads per user | 100 MiB |
| Live raw uploads per company | 1 GiB |

Files above 20,000 rows validate asynchronously. Files above 100,000
rows are rejected rather than queued.

Stream uploads and downloads. Count received bytes rather than trusting
`Content-Length`, enforce byte and storage quotas while streaming, and
delete a partial upload when it exceeds a limit. Enforce row, column,
cell-count and cell-length limits during parsing, not after loading the
whole file. Upload idempotency must use this streaming path and must not
reintroduce whole-body buffering.

Exceeding the persisted-issue cap fails validation or commit. The engine
never silently truncates findings. Workers have deadlines and support
cancellation. Revision checks prevent cancelled, timed-out or superseded
workers from publishing stale results.

Issue CSV is safe to open in spreadsheet software. For every
user-controlled text cell, including before and after values, samples,
messages and source values, inspect the value after leading spaces, tabs
and line breaks. If the first meaningful character is `=`, `+`, `-` or
`@`, prefix the original value with an apostrophe before normal CSV
quoting. Apart from that prefix, do not trim or alter the value. Keep
genuine numeric fields numeric. Use a generated safe filename,
`Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.

## Out of scope

Native XLSX parsing, scheduled imports, deleting records, matching
updates on anything other than the declared keys, journals, opening
balances, stock counts, fixed assets, currencies and exchange rates,
the assistant tie-in, bank details, chart of accounts and VAT setup,
and direct table writes under any mode.

## Implementation notes

1. Extend `backend/app/domains/platform/imports/` with the
   `LoadSession` and `LoadSessionFile` module, profiles, recipes, pinned
   aliases, issues, canonical plans and natural-key matching. Reuse the
   existing CSV reader, `ImportBatch`, platform Jobs, audit and outbox.
   Do not add a second parser. Keep one deep import-definition interface
   whose implementation validates, plans and calls the owning commands.
   Keep the pre-mapping profile separate from the post-mapping baseline
   score and store the score counts and denominator.
2. Register the master definitions in dependency order against the
   owning services (`UomService`, `ProductCategoryService`,
   `ProductTypeService`, `ProductService`, `ProductBarcodeService`,
   `WarehouseService`, `LocationService`, `PaymentTermService`,
   `PaymentMethodService`, `CustomerGroupService`,
   `FulfilmentMethodService`, `SupplierService`, `ItemSupplierService`,
   `CustomerService`, `PriceListService`, `ChargeDefinitionService`).
   Every handler calls the owning create or update command and never
   writes its tables directly. The price-list handler groups parent and
   product rows independent of file order, applies leaf-only conflicts
   and validates the complete final break set. The supplier-item handler
   passes the actual `actor.has_permission("catalog:supplier-price:edit")`
   result and rechecks it at commit.
3. Add reversible Alembic migrations for session parents and children,
   mapping profiles, recipes, aliases, issues, revisions, plans,
   committed row changes, `ImportDocumentResult`, `ImportRowResult` and
   order-source records. Add the specified unique constraints and
   indexes for their lookup and foreign-key paths.
4. Change `ImportBatch` replay identity in the same schema work.
   Backfill existing rows with the fixed empty legacy
   `load_spec_checksum`, make it non-null, include it in the new
   uniqueness key, allow `UPSERT` in the mode constraint and keep legacy
   journal and cutover callers on the legacy value. Do not weaken
   feature 23 replay to the source checksum alone. Review generated SQL,
   use safe concurrent index creation where needed, and test from empty and from
   the previous revision.
5. Implement deterministic load-spec and execution-plan snapshots with
   sorted map keys, ordered recipes, decimal strings and ISO dates.
   Commit must lock targets in stable order, compare rebuilt plans,
   recheck key absence and permissions, and pass expected versions where
   the owning command supports them. Derive master reversal eligibility
   from approved plan operations. Reversal must lock and check every
   target field atomically and must never delete or deactivate a create.
6. Add the transactional definitions in stage 2 through
   `StockPostingService.post_adjust`, the lot service's lot and serial
   creation commands, and the owning sales and purchase order interfaces
   with `initial_status=10, validation=STRICT`. Resolve stock targets before
   duplicate detection and enforce the file-wide serial rules in the
   definition and the on-hand-elsewhere guard in the stock service. Put
   each domain write, document and row result, audit and outbox event in
   the specified transaction, with an order-source row for order creates.
   Commit only the initial Planned creation and its normal audit. Use
   persisted results for transactional retry safety.
7. Add worker processing for asynchronous validation, cancellation,
   deadlines, stale revisions and expiry. Dry-run Jobs write only Job
   and session workflow state. Implement streamed upload idempotency,
   parser limits, quotas and issue-cap failures without whole-body
   buffering or silent truncation.
8. Separate temporary session storage from permanent batch evidence.
   Generate issue CSV from committed issues with spreadsheet-safe text,
   streamed output and safe download headers. Do not store raw CSV on a
   committed batch or add a shorter reversal retention period.
9. Extend the import API with session-file, Job and template routes,
   regenerate the typed client from OpenAPI, then build the System load
   centre screens. Enforce owner scope and entity permissions on every
   request, including batch-list totals and filters.
10. Add the rule-named backend, property, migration and Playwright tests
    below, then run the normal migration and quality gates when this
    specification is implemented.

## Tests

Each rule ID gets a test named for it. Parameterise tests where several
values exercise the same rule. At minimum:

### Engine, identity and sessions

- `test_X_29_import_validates_whole_file_before_writing`
- `test_X_29_import_dry_run_writes_no_business_records`
- `test_X_29_source_checksum_uses_raw_csv_bytes`
- `test_X_29_batch_identity_includes_definition_mode_source_and_load_spec`
- `test_X_29_load_spec_checksum_is_deterministic`
- `test_X_29_load_spec_preserves_recipe_order_and_sorts_map_keys`
- `test_X_29_load_spec_uses_decimal_strings_and_iso_dates`
- `test_X_29_load_spec_excludes_session_actor_filename_validation_and_db_state`
- `test_X_29_same_file_and_load_spec_replays_original_batch`
- `test_X_29_changed_load_spec_does_not_replay_original_batch`
- `test_X_29_batch_mode_constraint_allows_upsert`
- `test_X_29_legacy_journal_and_cutover_replay_is_preserved`
- `test_X_29_import_schema_migration_round_trip_preserves_legacy_batches`
- `test_X_29_committed_batch_retains_evidence_without_raw_csv`
- `test_X_30_import_definitions_run_in_dependency_order`
- `test_X_20_import_never_deletes_master_records`
- `test_X_19_commit_and_reversal_record_required_audit_evidence`
- `test_DL_01_session_contains_independent_file_children`
- `test_DL_01_session_change_invalidates_validation`
- `test_DL_01_resolved_alias_change_invalidates_validation`
- `test_DL_01_commit_requires_current_validated_session`
- `test_DL_01_commit_rejects_changed_source_or_load_spec_checksums`
- `test_DL_01_commit_rejects_running_or_stale_validation`
- `test_DL_01_migration_files_have_independent_batch_identities`
- `test_DL_01_dry_run_writes_only_session_state`
- `test_DL_01_large_dry_run_job_writes_only_job_and_session_state`
- `test_DL_01_session_and_job_status_are_owner_only`
- `test_DL_01_worker_rejects_stale_revision_results`
- `test_DL_01_worker_deadline_and_cancellation_prevent_stale_publication`
- `test_DL_01_raw_upload_clears_on_commit_and_discard`
- `test_DL_01_uncommitted_session_or_file_expires_and_is_purged_after_seven_days`
- `test_DL_01_partly_committed_set_expiry_and_discard_spare_committed_files`
- `test_DL_01_migration_set_file_cap_is_enforced`

### Issues, recipes and cleanliness

- `test_DL_02_issue_severity_comes_from_kind`
- `test_DL_02_source_row_survives_recipes_and_mapping`
- `test_DL_02_issues_download_as_csv`
- `test_DL_02_committed_issue_csv_uses_batch_issues`
- `test_DL_02_issue_cap_fails_validation_and_commit_without_truncation`
- `test_DL_02_issue_csv_neutralises_spreadsheet_formulas_property`
- `test_DL_02_issue_csv_preserves_genuine_numeric_fields`
- `test_DL_02_issue_csv_uses_safe_filename_headers_and_streaming`
- `test_DL_03_recipe_reports_each_changed_cell`
- `test_DL_03_mapping_profiles_are_shared_company_wide_and_audited`
- `test_DL_03_session_pins_profile_values_recipe_order_and_resolved_aliases`
- `test_DL_03_later_profile_edits_do_not_change_session_snapshot`
- `test_DL_03_user_alias_edits_are_audited`
- `test_DL_03_alias_error_names_canonical_meaning`
- `test_DL_03_placeholders_count_as_missing`
- `test_DL_03_explicit_dedupe_reports_removed_source_rows`
- `test_DL_03_mapping_and_recipe_round_trip_preserves_source_rows`
- `test_DL_04_pre_mapping_profile_has_no_cleanliness_score`
- `test_DL_04_cleanliness_uses_original_mapped_cells_before_recipes`
- `test_DL_04_cleanliness_excludes_unmapped_blank_and_omitted_cells`
- `test_DL_04_cleanliness_classifies_each_cell_once_property`
- `test_DL_04_cleanliness_score_weights_defects`
- `test_DL_04_cleanliness_score_stays_within_range_property`
- `test_DL_04_no_scored_cells_returns_null_not_available`
- `test_DL_04_cleanliness_displays_one_decimal_with_project_rounding`
- `test_DL_04_change_notes_do_not_lower_cleanliness`
- `test_DL_04_recipes_do_not_change_baseline_cleanliness`
- `test_DL_04_mapping_definition_or_alias_change_recalculates_score`
- `test_DL_04_cleanliness_never_blocks_commit`

### Migration sets, mass change and price lists

- `test_DL_05_missing_parent_is_skipped_warning`
- `test_DL_05_other_master_error_blocks_batch`
- `test_DL_05_earlier_planned_parents_are_visible_to_child_validation`
- `test_DL_05_child_failure_preserves_parents_and_blocks_later_files`
- `test_DL_05_each_master_file_batch_is_atomic`
- `test_DL_06_update_accepts_subset_columns`
- `test_DL_06_omitted_column_is_unchanged_blank_clears`
- `test_DL_06_natural_key_matching_for_item_supplier_and_prices`
- `test_DL_06_barcodes_are_create_only`
- `test_DL_06_validation_plan_contains_expected_changes_and_references`
- `test_DL_06_commit_revalidates_without_business_writes`
- `test_DL_06_commit_rechecks_create_key_absence`
- `test_DL_06_commit_rejects_master_execution_plan_mismatch`
- `test_DL_06_upsert_never_switches_create_and_update_at_commit`
- `test_X_11_commit_locks_targets_in_stable_order_and_uses_versions`
- `test_DL_06_preview_counts_and_warns_about_created_rows`
- `test_DL_06_update_only_batch_is_reversible`
- `test_DL_06_update_only_upsert_plan_is_reversible`
- `test_DL_06_any_create_makes_batch_not_reversible`
- `test_DL_06_price_parent_or_break_create_makes_batch_not_reversible`
- `test_DL_06_not_reversible_returns_409_and_changes_nothing`
- `test_DL_06_no_change_batch_needs_no_reversal`
- `test_DL_06_reversal_locks_and_checks_every_target_field`
- `test_DL_06_reversal_refuses_later_edit_conflict_atomically`
- `test_DL_06_reversal_never_deletes_or_deactivates_created_rows`
- `test_DL_06_reversal_uses_normal_audit_retention`
- `test_DL_06_price_key_supports_blank_customer_and_unbounded_dates`
- `test_DL_06_price_minimum_quantity_defines_base_break_or_error`
- `test_DL_06_price_key_fields_are_immutable_and_price_is_mutable`
- `test_DL_06_price_grouping_ignores_row_order_and_rejects_duplicates`
- `test_DL_06_new_range_product_requires_exactly_one_base_and_all_breaks`
- `test_DL_06_break_without_base_is_base_price_required`
- `test_DL_06_existing_base_create_conflicts_but_new_break_is_allowed`
- `test_DL_06_price_update_merges_final_break_set_and_preserves_untouched`
- `test_DL_06_price_create_reuses_parents_and_only_leaf_conflicts`
- `test_DL_06_price_update_requires_leaf_and_never_creates_parents`
- `test_DL_06_price_ranges_cannot_overlap_in_db_or_file`
- `test_X_21_price_validation_uses_effective_dated_ranges`

### Transactional loads and retry safety

- `test_DL_07_order_template_creates_strict_validated_planned_order`
- `test_DL_07_order_import_uses_owning_strict_planned_interface`
- `test_DL_07_order_strict_validation_checks_required_order_data`
- `test_DL_07_planned_order_import_has_no_later_command_side_effects`
- `test_DL_07_planned_sales_order_skips_credit_exposure_until_acknowledgement`
- `test_DL_07_execution_plan_excludes_generated_numbers_and_timestamps`
- `test_DL_07_order_import_requires_view_and_create_but_no_later_command_permissions`
- `test_DL_07_later_order_commands_revalidate_normally`
- `test_DL_07_order_import_does_not_cross_approval_gates`
- `test_DL_07_order_grouping_is_independent_of_row_order`
- `test_DL_07_order_source_reference_is_trimmed_case_sensitive_and_not_blank`
- `test_DL_07_reused_order_source_reference_is_rejected`
- `test_DL_07_replayed_order_batch_does_not_create_another_order`
- `test_DL_07_sales_and_purchase_may_share_source_reference`
- `test_DL_07_cancel_and_reversal_do_not_release_source_reference`
- `test_DL_07_order_source_unique_constraint_resolves_races`
- `test_DL_07_stock_adjustment_groups_by_warehouse_and_normalised_reason`
- `test_DL_07_adjustment_duplicate_resolution_precedes_duplicate_detection`
- `test_DL_07_duplicate_adjustment_target_rejects_document_and_reports_rows`
- `test_DL_07_duplicate_adjustment_quantities_are_never_summed_or_overwritten`
- `test_DL_07_lots_may_span_locations_and_share_a_location`
- `test_DL_07_repeated_serial_invalidates_every_affected_document`
- `test_DL_07_repeated_serial_partial_mode_commits_independent_documents`
- `test_DL_07_repeated_serial_all_or_nothing_rejects_file`
- `test_DL_07_serial_cannot_simulate_move_with_zero_and_one_counts`
- `test_DL_07_stock_service_blocks_serial_on_hand_elsewhere`
- `test_DL_07_adjustment_creates_missing_lot_or_serial_for_positive_count`
- `test_DL_07_missing_zero_count_target_is_unknown_zero_count_target`
- `test_DL_07_existing_target_may_count_to_zero`
- `test_DL_07_serial_count_is_zero_or_one`
- `test_DL_07_adjustment_plan_stores_resolved_keys_rows_and_counts`
- `test_DL_07_transactional_document_is_atomic`
- `test_DL_07_transactional_partial_commit_and_all_or_nothing`
- `test_DL_07_partial_commit_rejects_only_changed_documents`
- `test_DL_07_all_or_nothing_shares_one_outer_transaction`
- `test_DL_07_document_and_row_result_keys_are_unique_and_linked`
- `test_DL_07_domain_write_results_source_and_events_commit_together`
- `test_DL_07_worker_crash_before_commit_rolls_back_everything`
- `test_DL_07_worker_retry_after_commit_skips_domain_command`
- `test_DL_07_batch_summary_rebuilds_from_persisted_results`
- `test_DL_07_batch_reversal_uses_persisted_document_results`
- `test_DL_07_reversal_retry_skips_completed_compensating_commands`
- `test_DL_07_batch_reversal_refuses_progressed_document`
- `test_DL_07_other_domain_rules_still_apply`
- `test_P2I_21_stock_adjustment_has_no_approval_gate`
- `test_X_10_request_id_is_correlation_not_import_idempotency`

### Permissions and operational safeguards

- `test_X_14_batch_list_filters_rows_totals_and_filters_by_entity_view`
- `test_X_14_batch_list_returns_metadata_only`
- `test_X_14_detail_diff_and_issue_csv_recheck_entity_view`
- `test_X_14_before_values_require_entity_view_and_action_permission`
- `test_X_14_migration_session_action_requires_every_file_permission`
- `test_X_14_commit_rechecks_current_entity_permissions`
- `test_X_14_legacy_imports_view_is_not_converted_to_imports_run`
- `test_DL_06_supplier_item_requires_catalog_product_view_and_edit`
- `test_DL_06_price_list_requires_sales_pricing_view_and_edit`
- `test_SIT_07_agreed_price_set_change_clear_zero_and_reversal_need_permission`
- `test_SIT_07_omitted_blank_and_unchanged_agreed_price_need_no_permission`
- `test_SIT_07_equal_cleansed_decimal_values_with_different_text_are_no_change`
- `test_SIT_07_supplier_item_handler_uses_actual_permission_and_rechecks`
- `test_SIT_07_agreed_price_visibility_does_not_require_edit_permission`
- `test_X_29_upload_idempotency_streams_without_whole_body_buffering`
- `test_X_29_streamed_upload_enforces_byte_limit_without_content_length`
- `test_X_29_oversize_partial_upload_is_deleted`
- `test_X_29_parser_enforces_row_column_cell_and_character_limits`
- `test_X_29_live_upload_user_and_company_quotas_are_enforced`
- `test_X_29_rows_over_20000_are_async_and_over_100000_are_rejected`

Implement the tests ending in `_property` as property tests. In
particular, generate cell classifications and defect combinations to
prove single classification, the score range and the formula boundary
cases. Generate spreadsheet inputs with leading spaces, tabs and line
breaks before each formula character.

Add Playwright scenarios named for DL-01, DL-04, DL-05, DL-06, DL-07,
DL-02 and X-14. Cover the load centre in all themes and spacings, session
file progress, asynchronous Jobs, post-mapping scoring, migration-set
failure, plan diffs, create warnings, permission-filtered history,
transactional results, safe issue downloads and both reversal refusal
paths. Wait on visible Job or session state rather than fixed delays.

## Acceptance criteria

- [ ] The staged scope and master-data dependency order are unchanged.
      Every loadable entity has a template generated from its validator.
      Feature 41 supplier items are included in stage 1, product barcodes
      remain create-only, and import never deletes records.
- [ ] A load session is owner-scoped with one child per file. Single
      loads and migration sets share the model, each file has independent
      state and an atomic batch, and every edit increments its revision.
- [ ] Batch replay uses definition, mode, raw-source checksum and
      deterministic load-spec checksum. Mapping, recipe, alias and option
      changes invalidate validation. The migration allows upsert and
      preserves legacy journal and cutover replay with the legacy value.
- [ ] Mapping profiles are shared company-wide and audited. Sessions pin
      profile values, recipe order and resolved aliases. Later profile
      edits do not alter an existing session snapshot, and user alias
      edits are audited.
- [ ] Successful validation produces a canonical plan and checksum.
      Commit locks targets, rechecks keys and permissions, rebuilds and
      compares the plan, and never silently refreshes values or switches
      an upsert between create and update.
- [ ] Synchronous and asynchronous dry runs write no business records,
      ImportBatch, business audit, outbox event or domain row. Large-file
      Jobs write only Job and session workflow state, and stale workers
      cannot publish results.
- [ ] Migration files validate and commit in dependency order with
      earlier planned parents visible. Missing-parent children are
      skipped warnings. A child failure preserves committed parents and
      blocks later children.
- [ ] Every uncommitted session or file untouched for seven days expires
      and is purged. In a partly committed set, only remaining uncommitted
      files expire or are discarded, and committed batches are untouched.
      Permanent batch evidence supports issues, diffs and reversal without
      retaining raw CSV or shortening reversal retention.
- [ ] Master reversal eligibility comes from the approved plan. Updates
      and update-only upserts can reverse atomically, any create returns
      `409 BATCH_NOT_REVERSIBLE` without changes, no-change batches need
      no reversal, and created rows are never deleted or deactivated.
- [ ] Price lists use one flat template with the declared leaf key,
      base and break rules, duplicate rejection, complete final break-set
      validation, parent reuse rules and database plus file range-overlap
      checks. The example shows quantities 1, 10 and 25.
- [ ] Orders are created as fully validated `10 Planned` through the
      owning strict interface. Import runs no later-command side effects,
      approval gate or sales credit-exposure check. It requires normal
      order view and create permissions, but no enter, acknowledge or
      confirm permission. Later commands revalidate normally.
- [ ] Stock adjustments group by warehouse and normalised reason, reject
      resolved duplicate targets, enforce file-wide serial rules, create
      missing tracked targets only for positive counts and reject unknown
      zero-count targets. Partial mode commits independent valid
      documents when another document fails. All-or-nothing rejects the
      whole file on any failure.
- [ ] Document and row results, order-source records, domain writes,
      audit and outbox events commit together. Worker retries cannot
      duplicate documents, source references survive cancellation and
      reversal, summaries come from persisted results, and `request_id`
      remains correlation only.
- [ ] Transactional reversal retries reuse persisted per-document
      outcomes and never repeat completed compensating commands.
- [ ] The pre-mapping profile has no score. Post-mapping cleanliness uses
      original mapped cells before recipes, the specified single-pass
      weights and denominator, null for no scored cells and one-decimal
      display. It is informational and recalculates after mapping,
      definition or alias changes.
- [ ] Every finding remains a kind-based issue tied to its source row.
      The issue cap fails rather than truncating, committed issue CSV
      comes from batch issues, user-controlled text is spreadsheet-safe,
      numeric fields remain numeric and downloads use safe headers.
- [ ] `imports:run` is the only load-centre permission, with entity
      permissions enforced per definition and per file. Batch lists hide
      unauthorised rows, totals and filters. Detail, diffs, before-values
      and issue CSV recheck their required permissions on every request.
      Old `imports:view` grants do not become `imports:run`.
- [ ] Supplier-item writes use catalogue product permissions. Actual
      agreed-price changes, including zero and reversal, also use
      `catalog:supplier-price:edit`; omitted, blank-on-create and unchanged
      prices do not. The handler passes the real permission result and
      rechecks it at commit without restricting price visibility.
- [ ] Uploads and downloads stream within the configurable byte, row,
      column, cell, issue, migration-set and live-storage limits. Oversize
      partial uploads are deleted, large files use Jobs, excessive rows
      are rejected, and workers have deadlines and cancellation.
- [ ] Journals, opening balances and stock counts stay outside this
      feature, along with the other listed exclusions and all direct
      table writes.
- [ ] The load centre is under System, follows `DESIGN.md`, labels all
      visible text and works in every theme and spacing. Playwright
      scenarios cover asynchronous state, permissions, errors and safe
      downloads without fixed-delay waits.
- [ ] All rule-named tests and normal quality gates pass during
      implementation, including migration tests from empty and the
      previous revision and the destructive round trip on the dedicated
      test database.
