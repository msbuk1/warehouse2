# ADR 0025: Quantity Precision and Role Model

- **Status:** Accepted
- **Date:** 2026-12-08
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` X-04, X-15, X-26 and §11 (DEC-19, DEC-20); `plans/warehouse2-erp-core/features/01 - domain foundation and api conventions.md`; `plans/warehouse2-erp-core/features/03 - identity permissions and approvals.md`; `plans/warehouse2-erp-core/features/04 - product uom and warehouse master.md`

## Context

Two decisions sat open in model §11 and blocked the early slices. DEC-19 (quantity precision and UoM scope) blocked features 01, 04 and 07: stock, allocations, counts and conversions cannot be stored or validated until somebody says how many decimal places a quantity may carry, and whether that depends on the unit of measure. DEC-20 (role model and segregation of duties) blocked feature 03: every route must declare a permission scope, but the model had not said whether a user holds one role or many, whether explicit per-user grants exist, and how segregation of duties is enforced when they conflict.

## Decision

- **DEC-19 — decimal quantities, UoM precision governs.** Quantities are exact `Decimal` values, never floats. The `Uom.precision` value governs how many decimal places a quantity in that unit may carry (EA = 0, KG = 3); the same precision applies to stock, allocations, counts and conversions. Quantities are stored as `NUMERIC(18,4)`, so a UoM precision may not exceed 4. Converting a value to a UoM quantity rounds `ROUND_HALF_UP` to that precision; validating an entered quantity rejects a value with more decimal places than the UoM allows, in the service and at the API boundary, rather than silently rounding it. There is one quantity primitive (`backend/app/domains/platform/quantity.py`: `Quantity`, `validate_quantity_precision`, `validate_quantity`) and no per-domain re-implementation.
- **DEC-19 evidence.** Implemented in feature 01 (platform quantity primitive) and enforced against the `uom` master table in feature 04. Tests: `test_X_04_uom_precision_applies_to_stock` and `test_X_04_uom_precision_cannot_exceed_the_stored_scale` in `backend/app/tests/platform/test_quantity.py`, and `test_X_04_quantity_rejects_excess_precision` in `backend/app/tests/catalog/test_uom.py`.
- **DEC-20 — multiple roles, explicit grants, union of permissions.** A user may hold several roles and explicit permission grants. Roles are bundles of atomic permissions; effective permissions are the union of the user's roles and grants, checked on every request, with location scope where the user has one. There is no single-role-per-user restriction.
- **DEC-20 — segregation of duties is separate permissions, enforced in code.** Creating, approving, posting and paying are separate permissions. A user cannot both create and approve the same high-value document unless an administrator grants both explicitly, with a reason, and the action is audited. Approval remains its own aggregate record (X-26), not a document status. There is no implicit god mode (DEC-26); privileged access is the explicit, time-bound break-glass role.
- **DEC-20 evidence.** Implemented in feature 03 (`backend/app/domains/identity/`: roles, permissions, role/user assignments, explicit grants, approval records and thresholds). Tests: `backend/app/tests/identity/test_sod_approvals.py` (`test_X_15_creator_cannot_approve_without_explicit_override`, `test_X_26_approval_is_a_record_not_a_status` and the threshold/override cases) and `test_route_guards.py` (`test_X_14_effective_permissions_are_the_union_of_roles_and_grants`).

## Consequences

- The DEC-19 gate is removed for features 01 and 04, and for feature 07: stock quantities already have a storage scale and a validation rule. Feature 07 is still subject to DEC-22 (negative stock default and override) and DEC-29 (global product WAC in v1), which remain open.
- The DEC-20 gate is removed and feature 03 is complete on this point: deny-by-default route scopes, the union permission check and segregation of duties are built and tested, so later features declare scopes against this model instead of inventing their own.
- Later slices must use the platform quantity primitive and the identity permission model. A quantity path that rounds to a fixed scale, or a route that checks a single role instead of effective permissions, contradicts this ADR.
- Tests are named for the rules they cover, for example `test_X_04_uom_precision_applies_to_stock`, `test_X_04_quantity_rejects_excess_precision`, `test_X_15_create_and_approve_are_separate_permissions` and `test_X_26_approval_is_a_record_not_a_status`.

## Alternatives considered

- **One fixed scale for every quantity (for example always 3 dp)** — rejected: a count of eaches carrying fractional places, or grain rounded to whole kilos, corrupts stock. Precision belongs to the unit of measure, which is why EA is 0 and KG is 3.
- **Store quantities as floats, or round excess precision silently** — rejected: binary floats make stock arithmetic irreproducible, and silent rounding hides data-entry errors. Excess precision is rejected at the boundary (X-04).
- **One role per user** — rejected: real users cross functions (a warehouse user who also raises purchase orders), and forcing a single bundle either over-grants or blocks legitimate work. The union of roles and explicit grants states exactly what a user may do.
- **Segregation of duties by procedure only (guidance, not code)** — rejected: DEC-20 requires the conflict to be blocked in the service unless both permissions are granted explicitly and audited, so an accidental or unauthorised create-and-approve cannot happen.
- **An implicit administrator override** — rejected: DEC-26 forbids implicit god mode. Break-glass is explicit, time-bound, reasoned and audited instead.
