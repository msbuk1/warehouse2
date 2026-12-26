# Feature 40 — Record Inspector

**Status:** PROPOSED to the maintainer, 2026-12-26. Not started; no code. The
number is provisional.

**Mock-up:** [the four main screens](../../../docs/02-reviews/images/feature-40-mock-up.png),
in the feature 38 look, with sample data. There is also a
[clickable version](https://claude.ai/artifact/DiKzV21NZFbnnfPvCvScLk).

**Depends on:** 03 (identity, permissions and audit), 21 (reporting views),
22 (query report writer), and 38 stage 1 (saved preferences, new look and User
profile page).

**Goal:** Let a reporting user open a small panel on any record, see every
stored field and related record, and query or export that data without leaving
the page.

**Why:** Screens show the fields needed for the task, not everything stored.
Checking a hidden value or writing a query today means leaving the record,
opening Query Writer and finding the record's ID by hand. The idea comes from
the Salesforce Inspector Reloaded browser extension.

**Decision record:** none needed. ADR-0009 stands unchanged: user SQL still
reads approved reporting views only, through the read-only database role.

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
- **INS-05:** Bank details, sign-in data, secrets, sessions and audit records
  are never shown. A record type appears only after it is added to an approved
  list, and a new column on it stays hidden until someone has classified it.
- **INS-06:** Queries and exports from the panel use the Query Writer's
  validation, read-only role, limits, history and audit. There is no second way
  to run SQL.

## Requirements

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
- **On a record page:** the heading names the record type and number, with
  **All data** and **Query** tabs.
- **On a list or other page:** the icon opens the query popup directly, with
  every approved view listed and no record filled in.
- The panel shows saved values. It says so if the page has unsaved changes.

### All data

- Every permitted stored field of the record: field name, type and value,
  including empty fields and those not on the screen, such as IDs, source
  document and created and updated details.
- A filter that searches field names and values, a choice to hide empty fields,
  and copy buttons for a value and for the record ID.
- Fields that point to another record show its code or name, with a link when
  the user may open it.
- **Related records:** each related type with its count, such as lines,
  shipments, invoices and returns for a sales order. Types the user may not view
  are left out, not shown as zero. Opening one lists its records in pages.
- Fields left out for safety are named as "Hidden", without their values.

### Query and export

- The **Query** tab opens a larger popup with the existing SQL editor, results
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

### Extra reporting views

The 11 approved views cover transactions only. Add:

- `reporting_customers`, `reporting_suppliers` and `reporting_products`, one row
  per record, with codes and names beside each ID (QRY-09) and no bank details.
- `sales_order_id`, `sales_order_number` and `shipment_id` on
  `reporting_sales_invoice_lines`, so an invoice can be linked to its order.

## Technical Implementation Steps

1. Add the confirmed INS rules to `docs/00-domain/ERP_DOMAIN_MODEL.md` and
   feature 40 to `REQUIREMENTS.md`.
2. Add a non-null `inspector_enabled` column to `app_user`, default false, in
   one reversible Alembic revision. Extend `PATCH /api/v1/auth/preferences` and
   the session response. Refuse to turn it on without `reports:query:view`.
   Audit the change with the other display preferences.
3. Add a read-only inspector module under `backend/app/domains/reporting/` with
   an explicit list of record types. Each entry holds the model, the record's
   own view permission, its shown and hidden columns, its related types and its
   matching reporting views.
4. Add `GET /api/v1/inspector/{record_type}/{record_id}` and a paged
   `GET /api/v1/inspector/{record_type}/{record_id}/related/{relation}`. Both
   need `reports:query:view` and the record's own view permission, and apply
   the same access checks as the record's own page.
5. Add a test that fails when a listed model gains a column that is neither
   shown nor hidden on the list.
6. Add the switch to `frontend/src/features/profile/`. Add
   `frontend/src/features/inspector/` with the icon and panel, mounted once in
   `app-shell.tsx`. Find the current record from the route, so record screens
   need no changes. Load the panel only when the inspector is on.
7. Move the editor, results grid and export status out of
   `query-writer-page.tsx` so both places share them. Reuse the existing
   `/api/v1/reports/query` endpoints unchanged.
8. Add the views in one reversible Alembic revision, append columns with
   `CREATE OR REPLACE VIEW` to keep existing grants, and update
   `APPROVED_VIEWS`, `docs/reporting-views.md` and `docs/reporting-role.sql`.
   Existing installations must run the role script again.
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
    - `test_INS_05_hidden_fields_never_return_values`
    - `test_INS_05_every_column_is_classified`
    - `test_INS_06_panel_query_is_validated_and_audited`
    - browser tests for the switch, the absent icon, the panel, the keyboard and
      unsaved edits, and the migration round trips.

## Build order

1. The saved setting. No screen changes. After feature 38 slice 1 merges.
2. The inspector endpoints, starting with sales orders, purchase orders, sales
   invoices, customers, suppliers and products. No screen changes.
3. The profile switch, icon, panel and All data tab. After feature 38 slice 3,
   which brings the User profile page.
4. The Query tab and export.
5. The extra reporting views. No screen changes, so this can move earlier.
6. The remaining record types, a few at a time.

## Acceptance Criteria

- [ ] A user without the Reporting permissions sees no setting or icon, and the
  server refuses the inspector endpoints.
- [ ] A reporting user finds the switch off, and turning it on shows the icon
  without signing in again.
- [ ] Turning it off removes the icon from every page.
- [ ] Removing the Reporting role removes the switch and icon.
- [ ] On each supported record, All data shows every permitted field, including
  those not on the screen, and names the hidden ones.
- [ ] A reporting user who cannot open a record's page cannot inspect it.
- [ ] Opening and closing the panel loses no unsaved edits.
- [ ] The Query tab opens with a working query for the current record, offers
  related views, and exports to CSV.
- [ ] Raw tables stay unreachable, and every run appears in run history and the
  audit log.
- [ ] UI matches `DESIGN.md`; backend and frontend quality gates pass, including
  the migration round trips.

## Questions for the maintainer

1. Is feature number 40 free?
2. May the customer and supplier views include contact names, email addresses and
   phone numbers? They are personal data, and every reporting user could export
   them in bulk. This draft suggests leaving them out.
3. Is a small tab on the page edge acceptable under the new design rules?

## Out of scope

Editing from the panel, SQL against raw tables, data import, inspecting users,
roles, sessions or company bank accounts, Excel or JSON export, scheduled
queries, and a separate browser extension.
