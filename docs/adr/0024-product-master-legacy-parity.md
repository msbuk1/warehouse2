# ADR 0024: Product Master Legacy Parity

- **Status:** Accepted
- **Date:** 2026-12-07
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` P2I-35; `plans/warehouse2-erp-core/features/04 - product uom and warehouse master.md`; `docs/adr/0005-rebuild-database-from-canonical-model.md`

## Context

The legacy item master carries a category and a product type, and records both a net and a gross weight per item. Slice 04 of the rebuild stored a free-text category, no product type, one unit weight and a unit volume, all at four decimal places. Stock, purchasing, pricing and reporting already depend on the category and type for grouping, discount resolution and refrigeration rules, so free text cannot carry the legacy data reliably.

The real legacy masters are small and stable: eight categories (`Chemicals/CHM`, `Electrical/ELC`, `Fasteners/FAS`, `Packaging/PKG`, `Plumbing/PLB`, `Raw Materials/RM`, `Safety Equipment/SAF`, `Tools/TL`) and five product types (`Standard`, `Consignment`, `Hazardous`, `Oversized`, `Temperature Controlled`). The legacy database also contains `Test ...` rows; these are excluded from the seed.

## Decision

- **Two masters, two required foreign keys.** `ProductCategory` stores a unique code (the legacy prefix, at most ten characters), a unique name, an optional description and the standard active/audit/version columns. `ProductType` stores a unique code, a unique name, `requires_refrigeration` and the same standard columns. `Product` carries required `category_id` and `type_id` foreign keys with `ON DELETE RESTRICT`; the free-text `category` column is removed.
- **Category codes are the legacy prefixes.** Type codes are new because the legacy type table had no code: `STANDARD`, `CONSIGNMENT`, `HAZARDOUS`, `OVERSIZED`, `TEMPCONTROL`. Names match the legacy rows. Products cannot be assigned an inactive category or type.
- **Net and gross weight.** `unit_weight_kg` becomes `net_weight_kg` and `gross_weight_kg`; `unit_volume_m3` is kept. All three are `NUMERIC(18,3)`, non-negative, and `gross_weight_kg >= net_weight_kg`. Values with more than three decimal places are rejected at the API boundary and in the service rather than silently rounded. P2I-35 is updated accordingly.
- **Master lifecycle.** Category and type codes are immutable after a product references them; names remain editable. Referenced masters are deactivated, never deleted. There is no DELETE endpoint. ETag, `Idempotency-Key`, audit records and optimistic versioning match the other master-data endpoints.
- **Reuse the product scopes.** The new endpoints use `catalog:product:view` and `catalog:product:edit` rather than inventing `catalog:category:*` and `catalog:type:*`. Categories and types only exist to describe a product, the same users maintain all three, and reusing the scopes avoids expanding every role bundle and the permission catalogue for two small lookup tables. A future split can add narrower scopes without changing the data model.
- **Migration 0014.** The migration creates and seeds the masters idempotently, maps every existing product category by name, generates a category for an unknown existing string, maps products without a category to an `UNCAT` row created only when needed, and assigns `STANDARD` to existing products. It copies `unit_weight_kg` into both new weight columns, rounds volume to three decimal places, then drops the old column and enforces `NOT NULL`. Foreign keys and checks are added `NOT VALID` and validated separately; new FK indexes are built concurrently.
- **Deferred legacy fields.** The following item-master fields are not in this slice: barcode, default VAT code, sales UoM and conversion, default supplier, procurement method, parent/version policy, auto-inactive policy, batch template, default location and allow-negative-stock policy. They need their own write paths and validation and will be added by the slices that consume them.

## Consequences

- Products always resolve a category and type through a master, so lists can filter by category or type code/ID and responses expose both the code and the name.
- Existing product `A1000` keeps its data after migration: category `ELC`, type `STANDARD`, net weight `1.000`, gross weight `1.000` and volume `1.000`.
- The frontend contract changes: `category` and `unit_weight_kg` disappear, `net_weight_kg`, `gross_weight_kg`, `category_id`, `type_id`, `category_code`, `category_name`, `type_code` and `type_name` appear, and two list endpoints are added. The frontend regenerates its client from the dumped OpenAPI contract; no frontend files are edited by this slice.
- Weight and volume values sent by older clients with four decimal places are rejected instead of rounded. The migration itself rounds existing stored values so no legacy data is lost.
- Tests are named for the rules, for example `test_P2I_35_weights_and_volume_are_stored_to_three_places`, `test_product_requires_an_active_category_and_type` and `test_0014_migrates_legacy_product`.

## Alternatives considered

- **Keep the free-text category and add a type lookup only** — rejected: the legacy category master already has stable prefixes and descriptions, and free text is what caused the mismatch.
- **One generic `product_master` table with a kind column** — rejected: category and type have different attributes and different uniqueness rules; a shared table would need a discriminator plus nullable columns.
- **Store only gross weight** — rejected: freight and weight charges use gross weight, while net weight is the product's own mass (for example for yield or labelling); deriving one from the other requires a packaging factor that the legacy data does not have.
- **Round four-decimal inputs silently** — rejected: hidden rounding makes stock and charge calculations irreproducible. Rejecting at the boundary keeps the contract explicit.
- **Create separate `catalog:category:*` and `catalog:type:*` scopes** — deferred: it would add four permissions and role-bundle changes for lookup data that only product maintainers touch. Reusing the product scopes keeps the permission model small.
- **Delete unused categories and types** — rejected: referenced masters need the same deactivate-not-delete lifecycle as every other master.
