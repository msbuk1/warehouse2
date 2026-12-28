# Feature 40 — Record Inspector and Field Catalogue

**Status:** IN PROGRESS. Spec merged 2026-12-26 (PR 16). Slices 1 to 6 are
built: the field catalogue, the three generated views, the saved setting, the
inspector endpoints, the panel with a record's fields and related records, the
Query popup with export, and the first three documents. Customers, suppliers,
products, sales orders, purchase orders and sales invoices are covered. The
remaining record types follow, a few at a time.

**Release:** v1, confirmed by the maintainer 2026-12-27 (issue 33).

**Maintainer decisions (2026-12-26, pull request 16):**

1. Queries keep reading reporting views, never the tables.
2. Contact details stay out of the bulk reporting views.
3. The page-edge tab is accepted: opt-in, and only for reporting users.
4. Each record type declares its fields once. The reporting view and the
   inspector are both built from that declaration. Documents have no generated
   view, so theirs builds the inspector only (ADR-0052).

**Mock-up:** [the four main screens](../../../docs/02-reviews/images/feature-40-mock-up.png),
in the feature 38 look, with sample data. There is also a
[clickable version](https://claude.ai/artifact/DiKzV21NZFbnnfPvCvScLk).

**Depends on:** 03 (identity, permissions and audit), 21 (reporting views),
22 (query report writer), and 38 stage 1 (saved preferences, new look and User
profile page).

**Goal:** Describe each record type's fields in one place, and build two things
from it: the reporting view used for queries and exports, and a small panel that
shows a reporting user every permitted field of the record on the page.

**Why:** Screens show the fields needed for the task, not everything stored.
Checking a hidden value or writing a query today means leaving the record,
opening Query Writer and finding the record's ID by hand. The idea comes from
the Salesforce Inspector Reloaded browser extension.

The views have a second problem: they are written by hand, so a field added to a
screen can be missing from its view without anyone noticing.

**Decision record:** ADR-0051 (field catalogue and generated views) and
ADR-0052 (documents have no generated view). ADR-0009 stands unchanged: user SQL still reads
approved reporting views only, through the read-only database role.

**Rules:** QRY-01…QRY-09; X-13, X-14, X-16, X-19, X-23; UI-01 (feature 38)

**Candidate rules (provisional IDs — confirm against canonical model):**
- **INS-01:** The inspector is only for users who hold the Reporting
  permissions. Everyone else sees no setting, no icon and no panel, and the
  server refuses their requests.
- **INS-02:** Each reporting user turns the inspector on or off for themselves
  in their User profile. It is off until they turn it on.
- **INS-03:** The panel shows a record only if the user may open that record's
  own page. The Reporting role alone does not open any record.
- **INS-04:** The panel is read-only. It cannot change a record.
- **INS-05:** Every field of a declared record type has one sensitivity: Open,
  Restricted or Hidden. A new column that nobody has declared fails the tests and
  is never shown.
- **INS-06:** Queries and exports from the panel use the Query Writer's
  validation, read-only role, limits, history and audit. There is no second way
  to run SQL.
- **INS-07:** A generated reporting view holds the Open fields of its record type
  and nothing else. It is created only by a reviewed migration; the running
  application never changes a view.

## Requirements

### Field catalogue

- **One declaration per record type**, in code beside its model: the record's own
  view permission and, for each field, its key, label, type, sensitivity,
  permission and linked record type.
- **Sensitivity** decides where a field appears:

  | Sensitivity | Reporting view and export | Inspector |
  |---|---|---|
  | Open | Yes, except as below for documents | Yes |
  | Restricted | No | Only with the permission named on the field |
  | Hidden | No | Named as "Hidden", with no value |

  An Open field of a sales order, purchase order or sales invoice is in a view
  only if the hand-written line view holds it. Others, such as the payment terms
  and price list, show in the inspector but cannot be queried or exported.

- **Customers and suppliers:** email, phone and street address lines are
  Restricted. Code, name, town, county, postcode, country, terms, credit and VAT
  fields are Open.
- **Login names** in `created_by` and `updated_by` are Restricted, behind the
  record's own view permission.
- **The default company bank account** on a customer or supplier is Restricted,
  behind `accounting:bank:view`.
- **Documents:** street address lines, and the names of users who created or
  changed a document, are Restricted in the same way, behind the document's own
  view permission.
- **Values the API works out**, such as a product's default supplier, are not
  stored on the record, so they are listed with a reason and not declared.
- **Bank details** are held in separate tables, which are not declared in v1. If
  they ever are, they use `partners:banking:view` and the existing masked,
  audited gate (X-16).
- **Labels** are the built-in English text. Once feature 38 stage 2 lands, the
  declaration holds the label key instead, so a renamed label changes in both
  places (UI-04). View column names never change with a label (UI-06).
- The catalogue describes fields. It does not draw or replace any data entry
  screen.

### Generated reporting views

- A developer command builds the view from the declaration and writes it as an
  Alembic migration, with the SQL written out in full. The migration is reviewed
  and shipped like any other.
- A linked record brings its code and name beside its ID (QRY-09).
- **Drift check:** the tests fail when a model has an undeclared column, when a
  record's API returns a field that is not declared, or when a view in the
  database does not match its declaration.
- **Saved queries are protected:** new columns are added at the end. Renaming or
  removing one needs a migration written by hand.
- **First three:** `reporting_customers`, `reporting_suppliers` and
  `reporting_products`, one row per record.
- **Documents have no generated view.** Sales orders, purchase orders and sales
  invoices declare their fields for the inspector only (ADR-0052). Their
  hand-written line views carry part of the document's header on every row, and
  are what the Query popup starts on.
- **The 11 existing views stay hand-written.** They join several tables and hold
  calculations at line level. The inspector links to them as they are.

### Turning it on

- **Setting:** a **Record inspector** switch on the User profile page, with one
  line saying what it does. It is shown only to users who hold
  `reports:query:view`, which the seeded Reporting role carries.
- **Off means absent:** when it is off, the icon is not on the page at all, and
  the panel's code is not loaded. Changing the switch takes effect at once.
- **Role removed:** the setting and icon disappear when the user loses the
  permission, whatever they had saved.
- **Administrators:** an administrator does not hold these permissions by
  default (QRY-01), so needs the Reporting role as well. Its MFA requirement is
  unchanged.
- The switch controls display only. The permission checks on the server are what
  protect the data.

### Icon and panel

- **Icon:** one small tab on the right-hand edge of the page, on every
  signed-in screen, with a label for screen readers. It must not cover page
  buttons, the document rail or the status bar, and it does not print.
- **Panel:** opens from the right over the page without leaving it, so unsaved
  edits stay as they are. It closes with **Close**, `Escape` or the icon, and
  works from the keyboard.
- **On a record page:** the heading names the record type and number. Under it a
  switch changes between **Fields** and **Related records**, which together are
  All data. Each has its own list, so the counts do not sit below every field.
  A **Query** button beside the switch opens the query popup.
- **On a list or other page:** the icon opens the query popup directly, with
  every approved view listed and no record filled in.
- The panel shows saved values. It says so if the page has unsaved changes.

### All data

- Every permitted stored field of the record: label, field name, type and value,
  including empty fields and those not on the screen, such as IDs, source
  document and created and updated details.
- A filter that searches field names and values, including "Hidden" and "No
  permission", a choice to hide empty fields, and copy buttons for a value and
  for the record ID. Copying gives the text shown.
- Fields that point to another record show its code or name, with a link when
  the user may open it.
- **Related records:** each related type with its count, such as lines,
  shipments, invoices and returns for a sales order. Types the user may not view
  are left out, not shown as zero. Opening one lists its records in pages.
- Fields the user may not see are named as "Hidden" or "No permission", without
  their values.

### Query and export

- The **Query** button opens a larger popup with the existing SQL editor, results
  grid, bound parameters, row limit and truncation notice.
- **Starting query:** the approved view that best matches the record, filtered
  to it. On a sales order:

  ```sql
  SELECT * FROM reporting_sales_order_lines
  WHERE sales_order_id = :record_id
  ```

- **Related data:** a list of the other approved views that hold this record's
  ID. Choosing one writes a new starting query. Views are not joined
  automatically, because joining lines to shipments or payments can repeat rows
  and overstate totals. Users can still write their own joins.
- **Autocomplete** for approved view and column names.
- **Export to CSV** through the existing audited export job. **Save** and
  **Open in Query Writer** carry the current query across.
- Running needs `reports:query:run` and saving needs `reports:query:save`, as
  now. If the reporting database login is not set up, the tab says so and All
  data still works.

### Link from invoices to orders

Add `sales_order_id`, `sales_order_number`, `shipment_id` and `shipment_number` to
the hand-written `reporting_sales_invoice_lines`, so an invoice can be linked to
its order. The order is the invoice's. The shipment is the one each line or charge
was invoiced from, because one invoice can cover several shipments.

## Technical Implementation Steps

1. Add the confirmed INS rules to `docs/00-domain/ERP_DOMAIN_MODEL.md`, feature 40
   to `REQUIREMENTS.md`, and the field catalogue ADR.
2. Add the declaration types under `backend/app/domains/reporting/`, following
   the `FieldDef` pattern in `backend/app/domains/documents/fields.py`. Declare
   customers, suppliers and products.
3. Add the view builder command, and the first generated migration. Take the
   approved view list from the catalogue plus the 11 existing names, and update
   `docs/reporting-views.md` and `docs/reporting-role.sql`. Existing
   installations must run the role script again.
4. Add a non-null `inspector_enabled` column to `app_user`, default false, in
   one reversible Alembic revision. Extend `PATCH /api/v1/auth/preferences` and
   the session response. Refuse to turn it on without `reports:query:view`.
   Audit the change with the other display preferences.
5. Add `GET /api/v1/inspector/{record_type}/{record_id}` and a paged
   `GET /api/v1/inspector/{record_type}/{record_id}/related/{relation}`, both
   read from the catalogue. Both need `reports:query:view` and the record's own
   view permission, and apply the same access checks as the record's own page.
   Restricted values are removed on the server, never in the browser.
6. Add the switch to `frontend/src/features/profile/`. Add
   `frontend/src/features/inspector/` with the icon and panel, mounted once in
   `app-shell.tsx`. Find the current record from the route, so record screens
   need no changes. Load the panel only when the inspector is on.
7. Move the editor, results grid and export status out of
   `query-writer-page.tsx` so both places share them. Reuse the existing
   `/api/v1/reports/query` endpoints unchanged.
8. Append the invoice link columns with `CREATE OR REPLACE VIEW`, which keeps
   existing grants, in one reversible Alembic revision.
9. Add the edge tab, side panel and larger dialog to `DESIGN.md`.
10. Add tests:
    - `test_INS_01_inspector_requires_reporting_permission`
    - `test_INS_01_administrator_without_reporting_role_is_refused`
    - `test_INS_02_inspector_is_off_by_default`
    - `test_INS_02_setting_affects_only_the_current_user`
    - `test_INS_02_cannot_enable_without_reporting_permission`
    - `test_INS_03_record_view_permission_is_also_required`
    - `test_INS_03_related_types_without_permission_are_omitted`
    - `test_INS_04_inspector_has_no_write_endpoints`
    - `test_INS_05_every_column_is_declared`
    - `test_INS_05_every_api_field_is_declared`
    - `test_INS_05_restricted_value_needs_the_named_permission`
    - `test_INS_05_hidden_fields_never_return_values`
    - `test_INS_06_panel_query_is_validated_and_audited`
    - `test_INS_07_generated_view_holds_only_open_fields`
    - `test_INS_07_database_view_matches_declaration`
    - browser tests for the switch, the absent icon, the panel, the keyboard and
      unsaved edits, and the migration round trips.

## Build order

1. The field catalogue, ADR and drift check for customers, suppliers and
   products. No screen or database changes.
2. The view builder and the three generated views, which Query Writer can use
   straight away. No screen changes.
3. The saved setting and the inspector endpoints. No screen changes.
4. The profile switch, icon, panel and All data tab. After feature 38 slice 3,
   which brings the User profile page.
5. The Query popup and export.
6. Sales orders, purchase orders and sales invoices, with the invoice link
   columns; then the remaining record types, a few at a time.

## Acceptance Criteria

- [ ] A user without the Reporting permissions sees no setting or icon, and the
  server refuses the inspector endpoints.
- [ ] A reporting user finds the switch off, and turning it on shows the icon
  without signing in again.
- [ ] Turning it off removes the icon from every page.
- [ ] Removing the Reporting role removes the switch and icon.
- [ ] Adding a column to a declared model without declaring it fails the tests.
- [ ] Each generated view holds exactly the Open fields of its record type, and
  contact details appear in no generated view, query or export.
- [ ] Contact details show in the panel only to users with the permission named
  on the field.
- [ ] The running application has no way to create or change a view.
- [ ] On each supported record, All data shows every permitted field, including
  those not on the screen, and names the hidden ones.
- [ ] A reporting user who cannot open a record's page cannot inspect it.
- [ ] Opening and closing the panel loses no unsaved edits.
- [ ] The Query popup opens with a working query for the current record, offers
  related views, and exports to CSV.
- [ ] Raw tables stay unreachable, and every run appears in run history and the
  audit log.
- [ ] UI matches `DESIGN.md`; backend and frontend quality gates pass, including
  the migration round trips.

## Questions for the maintainer

1. Which permission should show contact details in the panel? The customer and
   supplier pages already show them to anyone with `partners:customer:view` or
   `partners:supplier:view`, so this draft uses those. A tighter one would hide
   in the panel what the page shows.
2. Location scope is not applied by the reporting views or Query Writer today:
   `location_scope` is used only in identity and stock counts. A reporting user
   limited to one location can query every location. Should that be fixed as its
   own change? The three generated views hold no location data, so this feature
   does not depend on it.

## Out of scope

Editing from the panel, drawing data entry screens from the catalogue, changing
views from inside the application, rewriting the 11 existing views, SQL against
raw tables, data import, inspecting users, roles, sessions or company bank
accounts, Excel or JSON export, scheduled queries, and a separate browser
extension.
