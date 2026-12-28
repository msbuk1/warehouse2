# Feature 28 — Document Designer

**Depends on:** 01, 02, 03, 04, 05, 06C, 09, 27
**Goal:** Let a permitted designer maintain the company document profile and
structured print templates, resolve them against real or sample data, and
generate stored PDF snapshots for purchase orders and sales order
acknowledgements (plus download-only putaway and package labels).

**Rules:** DOC-01…DOC-07 (canonical model, "Document designer")
**Gates:** none. Cross-cutting infrastructure; built against purchase orders
and locations first. Real package data arrived with feature 16 and real
sales-order data with the acknowledgement PDF follow-up.

## Requirements

- **Company profile.** One singleton row (`company_document_profile`, id = 1,
  seeded with empty strings): company name, postal address, country code
  (alpha-2), company registration number, place of registration, registered
  office, VAT registration number, phone, email and an optional logo. Empty
  strings mean "unset". Only `documents:design:edit` may read or change the
  profile through the designer API; the logo bytes are served to any
  authenticated user so documents and previews can render them.
- **Logo.** PNG/JPEG only (extension and MIME type must agree, like
  attachments), at most the attachments size limit
  (`WAREHOUSE2_ATTACHMENT_MAX_BYTES`, default 20 MB). Bytes are stored through
  the shared content-addressed `AttachmentStorage`; metadata lives on a
  dedicated `document_logo` row (unique SHA-256), not in the feature-27
  attachment aggregate, so logos are exempt from the per-record attachment cap
  and registry. Replacing the logo points the profile at a new row; old rows
  and files remain (content-addressed).
- **Templates.** `document_template` rows per document type
  (`purchase_order`, `sales_order_acknowledgement`, `putaway_label`,
  `package_label`): page size and margin (mm), a structured JSONB layout,
  name unique per type, active flag, version/ETag. No DELETE: templates are
  deactivated; activate/deactivate/set-default are named commands.
- **Connection model (party overrides).** Templates connect at doctype level
  by default, with an OPTIONAL party override: a template may be assigned to
  one supplier (purchase orders) or one customer (sales-order
  acknowledgements) as that party's default for the type; labels are never
  party-scoped. Defaults are unique PER SCOPE (global, per supplier, per
  customer — three partial unique indexes) and global and party defaults
  coexist. Scope is immutable after creation (PATCH changing it → 422).
  Resolution at render/print time: explicit `template_id` → party default →
  doctype global default → 422 no usable template. An explicit template
  scoped to a different party than the document's party is a 422 naming the
  mismatch; a deactivated party default falls through to the global one.
  Creating the first active template in a scope makes it that scope's
  default; set-default swaps only within its own scope.
- **Layout is structured blocks only — never HTML.** All seven sections are
  required on save (they may be empty): `page_header`, `document_header`,
  `pre_grid`, `grid`, `post_grid`, `document_footer`, `page_footer`. Block
  types: `logo`, `text`, `field`, `table`, `totals`, `barcode` (Code128),
  `spacer`, `page_break`, discriminated by `type`, strict (extra keys
  rejected), `width_pct` 5–100, font sizes 6–36 pt, fonts mapped to the
  built-in Helvetica/Times/Courier families. Page header/footer sections
  accept simple blocks only (no `table`/`totals`/`page_break`) so both
  renderers can repeat them on every page. For purchase orders and sales-order
  acknowledgements the `grid` section must contain exactly one `table` block
  with `source: "lines"`; a second table may use `source: "charges"` in
  `post_grid`. Labels (`putaway_label`, `package_label`) have no tables or
  totals and may leave `grid` empty.
- **Field catalogue.** Every field a template can use comes from a per-type
  catalogue (`fields.py`): key, label, kind (`text`/`money`/`quantity`/
  `date`/`percent`), group, scope (header/lines/charges/totals/page) and
  barcode capability (text fields only). Formats per kind: money
  `gbp_2dp`/`plain_2dp`/`plain_0dp`; quantity `trimmed`/`fixed_0`–`fixed_3`;
  date `uk_short`/`uk_long`/`iso`; percent `pct_1dp`/`pct_2dp`; text `plain`.
  Line/charge fields are usable only inside tables of that source; totals
  blocks select catalogue total keys. Unknown fields, formats, barcode
  fields, table sources or totals keys are rejected at template save time
  with a 422 naming the dotted layout path. No catalogue field exists without
  a data source in the resolver (sample data counts for sales orders and
  packages in this slice). A `page_number` pseudo-field is available for
  page header/footer: the browser renderer composes "Page X of Y" itself and
  resolved data carries the marker value `Page — of —`; the PDF renderer
  draws real page numbers from those blocks (documented asymmetry).
- **Block position.** Logo, text, field, table, totals and barcode blocks
  carry `position: "left" | "center" | "right"` (default `"left"`; stored
  layouts without the key validate and render as left). Position places the
  block within its section row and is distinct from `align`, which aligns
  content inside the block. A non-left block is isolated in its own row in
  both renderers — center offsets by `(100 - width_pct) / 2 %`, right by
  `(100 - width_pct) %` — while left blocks keep the cumulative-width
  row grouping. Spacer and page-break blocks have no `position` key.
  Seeded order templates place their totals block at `position: "right"`.
- **Column groups.** A `column` block (`width_pct` 5–100, default 50,
  `position` left/center/right, no font/align of its own) is a normal block
  in its section row and stacks its inner blocks vertically inside it;
  inner `width_pct` is relative to the column and inner non-left positions
  isolate/offset within the column. Inner blocks may be logo/text/field/
  table/totals/barcode/spacer only — no nested column and no page break
  inside a column (422). Page header/footer restrictions apply inside
  columns too, and the required order grid lines table must be a top-level
  grid block (a lines table inside a column does not satisfy it). Existing
  layouts without columns remain valid (no schema change). Seeded purchase
  order and sales-order acknowledgement pre-grids are two 50% columns
  (left stack + right stack).
- **Resolve once, render twice.** `resolve()` turns a template plus a data
  assembler's flat fields/lines/charges/totals into one JSON structure:
  formatted field values, table columns/rows of formatted strings, totals
  rows, raw barcode values and style data. The browser designer renders that
  structure; the ReportLab PDF renderer consumes the same structure, using
  the same single formatter (`format_value`) for every value.
- **Real data.** Purchase orders and sales order acknowledgements assemble
  from the order's own snapshotted header, lines and charges; putaway labels
  from the real location/warehouse; package labels from the shipment and
  package. Acknowledgement lines show the ordered quantity in the sales UoM,
  not what has since shipped or been closed short. Designer previews without
  a record use sample data (worst-case long strings); an unknown record
  returns 404.
- **Sales order acknowledgement PDF.** `POST
  /documents/sales-orders/{order_id}/acknowledgement.pdf` renders the
  explicit template, else the customer's default, else the global default. It
  is allowed only once the order has been acknowledged and not after it is
  cancelled (409 `not_acknowledged`). An acknowledged order can still change,
  so each call stores a new copy and earlier copies stay as they were.
- **PDF generation.** ReportLab Platypus with built-in fonts only. Page
  header/footer repeat on every page; body blocks flow in order, consecutive
  blocks whose `width_pct` sums to at most 100 share a row. A generated
  purchase-order or acknowledgement PDF is stored through the attachments
  aggregate (filename `<document-number>.pdf`, so it appears in the order's
  attachments panel) and audited
  (`document.pdf_generated` with template id/version and SHA-256). Stored
  PDFs are snapshots: later template or document edits never change them.
  Generation is not blocked by the 20-attachment manual cap (internal bypass
  on the attachment write path). Putaway-label PDFs are download-only and
  are never stored.
- **Permissions.** `documents:design:edit` manages the profile, logo,
  templates, catalogue and designer previews. Pickers use
  `GET /documents/templates/active` (any of `documents:design:edit`,
  `purchasing:order:view`, `warehouse:warehouse:view`,
  `warehouse:location:view`). Purchase-order document data/PDF need
  `purchasing:order:view`; acknowledgement PDFs need `sales:order:view`;
  putaway-label PDFs need `warehouse:location:view`. Machine formats (BACS payment files, VAT CSV)
  are not designer-controlled and are unaffected.
- **Seeded defaults.** The migration seeds one active default template per
  document type (deterministic UUIDs): A4 purchase order (logo + company name
  in the page header, title/number header, supplier/warehouse/dates pre-grid,
  lines table, charges table + totals post-grid, footer with PO number and
  page numbers), a mirrored sales-order acknowledgement, a 50×30 mm putaway
  label with a Code128 barcode of the location code, and a 102×152 mm package
  label. The profile singleton is seeded empty.

## Deferred (explicitly not in 28)

- Emailing documents → feature 25 (statements/remittances plug their own
  templates in at features 24/25).
- QR codes → deferred (barcodes are Code128 only in v1). **Superseded for
  the designer canvas 2026-12-26:** the WYSIWYG build order schedules a `qr`
  block in designer slice 4 (one QR matrix computed at resolve time, drawn by
  both renderers); flagged for Wizbit's confirmation of the supersession.
- Template version history UI → deferred (the version counter and audit
  trail exist; there is no history screen).
- Multiple images per template → deferred (one company logo only).

## Technical Implementation Steps

1. Add `reportlab` to the backend runtime dependencies (built-in fonts only).
2. Create `backend/app/domains/documents/` (models, schemas, fields, services,
   render_pdf, routes). One write path: routes call services only; both
   renderers consume the resolved structure.
3. Add models `CompanyDocumentProfile` (singleton, `CHECK id = 1`, version),
   `DocumentLogo` (content-addressed via `AttachmentStorage`) and
   `DocumentTemplate` (JSONB layout, partial unique default index).
4. One reversible Alembic revision (`20261209_0028_document_designer`)
   seeding the profile row and the four default templates.
5. Implement the field catalogue and the single `format_value` formatter;
   validate layouts semantically (catalogue, sections, table sources) at
   save time with dotted paths in the 422 details.
6. Implement `DocumentDesignService`: profile/logo, template CRUD + commands,
   catalogue, resolve, real assemblers (purchase order, putaway label) and
   sample assemblers, PDF generation (purchase-order PDFs stored as
   attachments with an internal cap bypass; putaway PDFs download-only).
7. Add endpoints under `/api/v1/documents`: company profile + logo,
   template list/get/create/patch/activate/deactivate/set-default, active
   picker list, field catalogue, designer preview data, purchase-order
   document data + PDF, putaway-label PDF. No DELETE anywhere.
8. Add `documents:design:edit` to the permission catalogue (bump the
   catalogue version; the ADMINISTRATOR bundle picks it up automatically).
9. Add tests named for DOC-01…DOC-12 (profile/logo, template defaults and
   validation, seeded templates, render formatting, stored PO PDF,
   inactive/wrong-type rejection, download-only putaway PDF, sample-only
   previews, permissions, no DELETE).

## Acceptance Criteria

- [x] The company profile is a seeded singleton; PATCH enforces If-Match
      (409 when missing/stale) and alpha-2 country codes.
- [x] A PNG/JPEG logo uploads and replaces through the content-addressed
      store; SVG and mismatched MIME types are rejected; logo content is
      served to any authenticated user.
- [x] Exactly one active default template exists per document type; the
      first created becomes default, set-default demotes the previous one,
      and deactivating the default makes rendering that type fail with 422
      until another default is set.
- [x] Layouts with unknown fields/formats, tables in page header/footer, or
      a wrong grid table for orders/labels are rejected at save time (422).
- [x] The migration seeds non-empty defaults for all four document types.
- [x] Resolved purchase-order data formats money, dates, quantities and
      percents through the single formatter; lines, charges and totals rows
      carry the snapshotted values.
- [x] Generating a purchase-order PDF returns `%PDF` bytes, stores an
      attachment named `<PO-number>.pdf` on the order, and audits the
      template id/version and content hash; generation is not blocked by
      the manual attachment cap.
- [x] Inactive or wrong-type templates are rejected for render/PDF calls.
- [x] A putaway-label PDF renders the real location (barcode value equals
      the location code) and stores nothing.
- [x] Sales-order acknowledgement and package previews resolve sample data
      without a record and real data with one; an unknown record returns 404.
- [x] A sales order acknowledgement PDF carries the order's own lines,
      charges, totals and delivery address, is stored and audited like a
      purchase-order PDF, uses the customer's template when there is one, is
      refused before acknowledgement and after cancellation, and needs
      `sales:order:view` (tests DOC-26…DOC-29 and DOC-36).
- [x] A sales invoice PDF prints one company bank account, chosen in the
      company document profile, or no bank details until one is chosen. The
      company name prints as the account holder. Choosing it needs
      `accounting:bank:reveal`, a closed account is refused, and a credit note
      carries no bank details (tests DOC-40 and DOC-41).
- [x] Every document prints in one light style, in the PDF and on the print
      page: a shaded table header, fine row lines and the grand total on a
      shaded bar (DOC-38). A page number is level with the text beside it
      (DOC-45), a table cell can hold two lines (DOC-46), and columns narrower
      than the page start at the left (DOC-49).
- [x] Printed documents leave out a charges table that has no rows; the
      designer preview still shows it (DOC-31).
- [x] An acknowledgement template can print an address as one block, without
      empty lines, breaks inside a postcode or the domestic country code
      (DOC-30), next steps with a contact when the company has one (DOC-33),
      and a net and VAT summary by rate when the rates are mixed (DOC-37).
      Totals of charges print only when there are charges (DOC-34). The
      next-steps wording is held in `printed_text.json`, not in a template.
- [x] The default acknowledgement uses the shared document layout
      (`_family_layout` in `fields.py`): bill-to and delivery addresses side by
      side, the customer's reference, totals, VAT by rate, next steps and a
      seller footer with the company registration details, which the company
      document profile now holds. Missing details print nothing (DOC-35).
- [x] The default package label prints the delivery address as one block, with
      the county, without empty lines (DOC-51).
- [x] Migration `20261228_0063` updates these two defaults only where nobody has
      edited them (DOC-32).
- [x] The default purchase order uses the same layout: supplier, delivery and
      invoice addresses side by side, one address part per line, VAT by rate
      and the seller footer (DOC-52).
- [x] A purchase order names its buyer, who authorised it once it is confirmed,
      the email address for invoices, and where the purchase terms are when the
      company document profile says so (DOC-43).
- [x] Migration `20261228_0065` updates the purchase order default only where
      nobody has edited it (DOC-32).
- [x] The default sales invoice and credit note use the same layout: bill-to and
      delivery addresses, the customer's reference and VAT number, VAT by rate
      and the seller footer. A credit note names the invoice it credits. An
      invoice prints its status once it is paid, written off or void, and when
      it is part paid, because less than the printed total is then owed. Both
      end with whom to contact when the company has a phone number or email.
      A credit note and an invoice that is paid, written off or void ask for no
      payment: the due date, payment terms, payment request, invoice terms,
      other ways to pay and bank details have no value on any template (DOC-39).
- [x] An invoice prints when to pay it, then the terms and other ways to pay
      that the company document profile holds, then the bank details. Changing the other ways to
      pay needs `accounting:bank:reveal`, as choosing the bank account does
      (DOC-44).
- [x] Migration `20261228_0067` updates the sales invoice default only where
      nobody has edited it (DOC-32).
- [x] Amounts print in the document's own currency: a pound sign for GBP and the
      currency code for any other, and the grand total names it (DOC-50).
- [x] Design actions require `documents:design:edit`; a purchase-order
      viewer can read document data and generate PDFs but cannot design;
      without `purchasing:order:view` the PO PDF endpoints return 403.
- [x] There is no DELETE endpoint for templates or the profile.
- [x] Party-scoped defaults coexist with the global default: a supplier's
      purchase orders render with that supplier's template, other suppliers
      use the global one; explicit cross-party templates are rejected (422),
      label/party scope misuse is rejected, and scope is immutable on PATCH.
- [x] Quality gates pass, including the migration round trip from empty and
      from revision 0027.
- [x] Block `position` places a block in its row (distinct from content
      `align`): non-left blocks isolate in their own row and offset in both
      the browser and PDF renderers; spacer/page-break reject `position`,
      invalid values are rejected, legacy layouts without the key render as
      left, and migration 0029 sets seeded totals blocks to
      `position: "right"` reversibly (tests DOC-18…DOC-21).
- [x] Column groups stack inner blocks vertically within a `width_pct`
      column in both renderers: column-in-column and page-break-in-column
      are rejected, page header/footer table/totals bans apply inside
      columns, the order grid lines table must stay top-level, the designer
      can add/move blocks in and out of columns (drag or →COL/←OUT), and
      migration 0030 reseeds PO/SO templates with columns reversibly
      (tests DOC-22…DOC-24).
- [x] Designer slice 4 (palette + colour + conditional visibility): the
      DOCUMENT-canvas palette adds elements (field, text, image = the single
      company-logo block, table, totals, barcode, QR, rule) into a chosen
      section; the two new block types `qr` and `rule` validate, resolve and
      render in both renderers from one resolve-time QR matrix; element
      `colour` (default black, emitted only when non-default) is honoured by
      browser print and ReportLab with PDF content-stream golden tests; and
      conditional-visibility pick-list rules (DOC-25 — four fixed operators,
      no expressions) evaluate server-side in `resolve()`, so a failing rule
      removes the block from both renderers' flow while the canvas keeps a
      click-to-select hidden chip and STRUCTURE keeps editing it (tests
      DOC-25, colour, QR/rule).
- [x] Beside drops in the designer canvas fit the dragged block's
      `width_pct` to the destination row's remaining space (100 minus the
      row's widths after removal; only when at least 5 remains, integer
      result) and reset centre/right positions to left so the pair shares
      a row; edge-third and snapped-boundary drops onto cards/columns
      classify as beside-before/beside-after with a vertical insertion
      line, while every non-beside drop/move preserves `width_pct` and
      `position` exactly.
