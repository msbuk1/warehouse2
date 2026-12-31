# ADR 0056: Natural keys for product category and type

- **Status:** Accepted (2026-12-31)
- **Date:** 2026-12-31
- **Deciders:** Product owner (decision on dimension defaults, 2026-12-30)
- **Related:** issue #179, ADR-0016 (bulk master data import), ADR-0019
  (accounting dimensions), ADR-0024 (product master), ADR-0051 (field
  catalogue and generated reporting views)

## Context

`product_category` and `product_type` each have a UUID `id` primary key plus
a unique, uppercase `code` (10 characters for category, 20 for type) and a
unique `name`. `code` is already immutable once a record is referenced, and
the data-load engine already resolves these records by code; `currency.code`
already works as a primary key in the same database.

Product queries join both lookup tables, so every product list, export and
assistant answer carries the UUIDs. That is what makes product queries
unintelligible: the reader sees `0f3a…` where the category name belongs. The
`reporting_products` view exposes `category_code`, `category_name`,
`type_code` and `type_name`, but also the raw `category_id` and `type_id`
UUID columns, and the assistant registry exposes that view to the model.

References to the UUIDs:

- `product.category_id` and `product.type_id` (both required, foreign keys)
- `discount.category_id` and `discount.product_type_id` (nullable, foreign
  keys, scope-dependent)
- `account_determination_rule.product_category_id` (nullable foreign key,
  with a coalesce-based unique index using a null-UUID sentinel)
- `dimension_default.owner_id` (polymorphic UUID column with no foreign key;
  category dimension defaults store the category UUID there)
- audit log `entity_id` (stores the UUID as text for create/update events)

Order and invoice lines already snapshot `product_type_code` as text and need
no change. Matt reported the problem on 30 December 2026 and asked for these
two lookup tables to move to their natural keys.

## Decision

1. **Category and type only, for now.** `code` becomes the primary key of
   `product_category` and `product_type`, and the UUID `id` columns go. No
   other lookup table converts in this pass; units of measure, VAT codes and
   the rest keep their UUIDs until a later, separate decision.

2. **Referencing columns carry codes.** `product.category_code`
   (varchar 10) and `product.type_code` (varchar 20) replace
   `category_id`/`type_id`; `discount.category_code` and
   `discount.product_type_code` replace their UUID columns, keeping the scope
   check constraint; `account_determination_rule.product_category_code`
   replaces `product_category_id`, and its coalesce unique index sentinel
   becomes the empty string instead of the null UUID. Category and type
   endpoints address records by code, and product, discount, determination
   and reporting payloads carry codes instead of UUIDs.

3. **`dimension_default.owner_id` becomes text for all owner types.**
   Product owner's decision, 30 December 2026: change the shared column to
   text rather than add a contained `owner_code` column. Category defaults
   store the category code; every other owner type stores its existing
   identifier as text. One column keeps one representation, at the cost of
   widening the blast radius of the migration to all dimension defaults.

4. **`reporting_products` drops the raw UUID columns.** The view keeps
   `category_code`/`category_name`/`type_code`/`type_name`, so product
   queries — including assistant answers built on them — show codes and
   names, not UUIDs. Saved Query Writer queries that select `category_id` or
   `type_id` break; the view builder refuses column removal, so the change is
   a hand-written migration.

5. **Audit history keeps its UUIDs as historical text.** Old `entity_id`
   values are left exactly as written; new events record the code. History is
   not rewritten, so a pre-migration category event still displays a UUID.

6. **The breaking API change is accepted, pre-1.0.** Addressing categories
   and types by UUID stops working, and affected payloads change shape. The
   frontend pickers (about 240 references) and the data-load definitions
   move to codes in later slices.

7. **Migration sequence, in outline.** One Alembic migration: drop the
   dependent reporting views; add the code columns; backfill them from the
   lookup tables; swap the foreign keys and indexes, including the
   determination coalesce unique index sentinel; convert
   `dimension_default.owner_id` to text; make `code` the primary key; drop
   the UUID columns; recreate the views and reapply the reporting grants.
   Rollback limits: the migration is treated as one-way. A downgrade would
   regenerate UUIDs and remap audit and dimension references, which is
   lossy, so it cannot restore the original values. Back up the database
   first, and regenerate the sandbox template after the migration.

## Consequences

- Product, category and type reads, exports and assistant answers become
  intelligible: codes and names everywhere, no UUIDs in product queries.
- Every client addressing categories or types by UUID breaks. Accepted
  pre-1.0, but it lands across backend routes, frontend pickers and the
  data-load definitions over several slices.
- Determination rules keep their uniqueness through the empty-string
  sentinel; tests must cover rules with and without a product category.
- Audit rows written before the migration keep UUID text, so audit views for
  category and type events show a UUID until the reader falls back to name.
- The migration is one-way: backup first, sandbox template regenerated
  afterwards, and no reliance on `downgrade`.

## Slices

- **179b** — backend schema and migration, including the `owner_id`
  conversion, with the catalog, pricing discount, determination and
  dimension services and routes moving to codes in the same slice.
- **179c** — the reporting view without the raw UUID columns, the assistant
  registry metadata and the golden question set.
- **179d** — the frontend pickers and payloads.
- **179e** — the sandbox reseed and template refresh, plus manual and wiki
  wording.

## Alternatives considered

- **A contained `owner_code` column on `dimension_default`.** Smaller blast
  radius, but splits one polymorphic reference across two columns with a
  per-owner-type rule for which one is live. Rejected by the product owner on
  30 December 2026.
- **Keep the UUIDs and add a generated code alias.** Queries would carry both
  columns, the UUIDs would stay visible to the assistant, and callers would
  have to guess which one is authoritative.
- **Convert every natural-key candidate (UoM, VAT codes, payment methods) in
  one pass.** One migration instead of several, but it multiplies the
  blast radius of an already one-way migration; category and type prove the
  pattern first.
- **A reversible downgrade.** Regenerating UUIDs cannot reproduce the values
  already written into audit history and dimension defaults; claiming
  reversibility would hide a lossy path behind a working `downgrade()`.
