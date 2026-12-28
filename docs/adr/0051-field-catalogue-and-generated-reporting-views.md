# ADR 0051: Field Catalogue and Generated Reporting Views

- **Status:** Accepted (2026-12-26, direction set by the maintainer on pull
  request 16)
- **Date:** 2026-12-27
- **Deciders:** Product owner
- **Related:** ADR-0009, features 21, 22 and 40, rules INS-05 and QRY-08 to
  QRY-09, `docs/reporting-views.md`

## Context

User SQL reads approved reporting views and never the tables (ADR-0009). The
views decide what a reporting user can see, but they are written by hand, so a
field added to a screen can be missing from its view without anyone noticing.
Customers, suppliers and products have no view of their own.

Feature 40 adds an inspector that shows every permitted field of one record. It
needs the same facts as a view: which fields exist, what they are called and who
may see them. Keeping that list twice would let the two drift apart.

## Decision

- **One declaration per record type**, in code beside its model. Each stored
  field has a key, label, kind, sensitivity and, where needed, a permission and
  the record it links to.
- **Three sensitivities.** Open fields go in views, exports and the inspector.
  Restricted fields show only in the inspector, to users with the permission
  named on the field. Hidden fields are named there without a value.
- **When in doubt, restrict.** Contact details, street lines and the login names
  in `created_by` and `updated_by` need the record's own view permission. The
  default company bank account needs `accounting:bank:view`. A field can be
  opened later, but a view column that saved queries use is hard to take away.
- **Tests enforce the list.** They fail when a declared model has a column that is
  not declared, or its API returns a field that is neither declared nor listed as
  worked out by the API. They are top-level tests, so every backend pull request
  runs them.
- **Views are generated during development**, not by the running application. A
  command writes the SQL into an Alembic migration, which is reviewed like any
  other.
- **The 11 existing views stay hand-written.** They join several tables and hold
  line-level calculations.

## Consequences

- Adding a column to a declared model means choosing its sensitivity in the same
  pull request. This is deliberate extra work.
- ADR-0009 is unchanged: the same views, database role, limits and audit apply.
- The catalogue describes fields. It does not draw data entry screens, and the
  models and API schemas remain the source for storage and validation.
- The domain modules that declare fields import small types from the reporting
  module. Those types depend on nothing in any domain.

## Alternatives considered

- **Read the fields from the database at run time.** No list to keep, but a new
  column would be visible before anyone had decided who may see it.
- **Let the application create views when a declaration changes.** The
  application role would need to change the schema, and nobody would review the
  result.
- **Put sensitivity on the model columns.** Fewer files, but labels, links and
  permissions would crowd the models, and every domain would change at once.

## Amendments

- **2026-12-28 — documents have no generated view.** ADR-0052 limits generated
  views to customers, suppliers and products. For a document, an Open field is in
  a view only if a hand-written view holds it.
