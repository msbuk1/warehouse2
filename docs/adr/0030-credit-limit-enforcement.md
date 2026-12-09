# ADR 0030: Credit Limit Enforcement

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` O2C-17, O2C-24 and §8 (DEC-31); `plans/warehouse2-erp-core/features/15 - sales orders credit and acknowledgment.md`

## Context

DEC-31 (credit-limit enforcement policy: block vs warn vs override) blocked feature 15. The requirements demanded a credit check at confirmation, but the credit-limit field was unimplemented and the model had not said whether exceeding a limit blocks the order, merely warns, or can be overridden. O2C-17 already defined the exposure calculation and named the override permission, but tagged the rule `DECISION` pending this sign-off.

## Decision

- **DEC-31 — block by default at confirmation.** When credit exposure would exceed the customer's credit limit, order acknowledgment is blocked by default. Exposure is the O2C-17 figure: unpaid invoice balances + acknowledged or partially fulfilled order value not yet invoiced − unapplied customer credit. There is one credit calculation, not one per caller.

- **A permissioned override may proceed.** A user holding `sales:credit:override` may approve past the limit, with a reason recorded and the override audited. The override belongs to the acknowledgment command; it does not raise the customer's limit and does not carry to later orders.

- **Warn-only remains available configuration.** A customer may be configured warn-only, in which case exceeding the limit warns but does not block. That is a per-customer setting exercised at configuration time, not the default behaviour and not a per-order choice left to the acknowledging user. A customer hold (O2C-24) is separate and still blocks acknowledgment regardless of this setting.

## Consequences

- The DEC-31 block is removed for feature 15: acknowledgment checks the one exposure calculation, blocks over-limit orders by default, and records any `sales:credit:override` with its reason in the same transaction. Allocation shortfalls still never block acknowledgment (O2C-16); credit is the gate, allocation is not.
- Tests named for the rule apply, for example `test_O2C_17_credit_limit_blocks_confirmation` and `test_O2C_17_override_requires_permission_and_reason` in feature 15, with the invoice/credit side supplied behind the feature 15 exposure port and completed by feature 17.
- Making warn-only the default, or removing the override, would supersede this ADR. Tuning an individual customer's limit or warn-only setting would not; both are configuration under this policy.

## Alternatives considered

- **Warn-only by default** — rejected as the default: an over-limit order would proceed on a warning nobody is obliged to act on. It remains available per customer where that risk is accepted deliberately.
- **Hard block with no override** — rejected: legitimate orders (a payment in transit, a key customer mid-dispute) need a controlled, audited way through, which the `sales:credit:override` permission with reason provides.
- **Override without a dedicated permission or reason** — rejected: DEC-31's account and O2C-17 both make the override permissioned and reasoned; an unrecorded pass would leave no audit trail for the exposure accepted.
- **Block at shipment or invoicing instead of acknowledgment** — rejected: DEC-31 and O2C-17 place the check at confirmation, before allocation and fulfilment commit further cost against an customer already over limit.
