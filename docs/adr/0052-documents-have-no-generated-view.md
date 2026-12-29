# ADR 0052: Documents Have No Generated Reporting View

- **Status:** Proposed
- **Date:** 2026-12-28
- **Deciders:** Product owner
- **Related:** amends ADR-0051; ADR-0009, features 21, 22 and 40, rules INS-05
  and INS-07, `docs/reporting-views.md`

## Context

ADR-0051 builds a reporting view from each record type's declaration and says
that Open fields go in views, exports and the inspector. That holds for
customers, suppliers and products, which had no view.

Sales orders, purchase orders and sales invoices are different. Each already has
a hand-written view of its lines, which repeats part of the document's header on
every row. Saved queries use those views.

## Decision

- **A document declares its fields for the inspector only.** Its record type has
  no `view_name`, and the view builder refuses it.
- **Open means "may be shown in bulk", not "is in a view".** For a document, an
  Open field can be queried and exported only if a hand-written view holds it.
- **The line views stay the way to query a document.** Adding a header field to
  one is a migration written by hand, with the column added at the end.

## Consequences

- Some Open fields show in the inspector but cannot be queried or exported. They
  include payment terms, the price list and fulfilment settings, the town and
  postcode, the exchange rate and the GBP totals. The sales invoice view also
  leaves out the currency and the document's totals.
- The tests check that every document column is declared. They do not compare a
  document's declaration with its line view, so a missing column there is not
  reported.
- Restricted fields stay out of every view, as before.

## Alternatives considered

- **Generate a header view for each document.** Every Open field could be
  queried, and the tests would catch gaps. It would also add three more views,
  each repeating part of a line view, and users would have to choose between
  them. It can still be done later: give the record type a `view_name` and
  generate the migration.
- **Add every Open field to the line views now.** They would become much wider,
  with no request for most of the columns.
