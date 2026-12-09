# ADR 0026: Pricing Group Default List

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` O2C-07, O2C-08 and §8 (DEC-07); `plans/warehouse2-erp-core/features/14 - customer pricing.md`

## Context

DEC-07 sat open in model §11 and blocked feature 14. The pricing plan allowed a customer group to have multiple price lists, with the shortest validity window winning when more than one applied. `CONTEXT.md` and the model instead described one default price list for the group. Until one account was chosen, feature 14 could not say how a group's default list is stored, or how it relates to a price list named on the order header.

## Decision

- **DEC-07 — one default price list per customer group in v1.** A customer group has exactly one default price list in v1. An order-header price list replaces that group default for that order only; it does not change the group's default.

- **The O2C-08 resolution chain is unchanged.** Price resolution stays strict, first match wins: (1) line override, (2) customer price, (3) order-header price list, (4) customer group default price list, (5) product retail price. A customer price beats any price list, and a header price list replaces the group default for that order (O2C-08). Pricing remains one domain service used by every order-entry path (O2C-15); no caller re-implements the chain.

- **Multiple lists are deferred, not designed in.** Multiple price lists per group and any shortest-window-wins selection between them are out of v1. Validity (`active`, `valid_from`/`valid_to`, interpreted against the document date) continues to apply to whichever single default and any header list.

## Consequences

- The DEC-07 block is removed for feature 14: the group default is a single list reference, and the header override is the only per-order substitution the pricing service must resolve.
- If overlapping group lists with a shortest-window rule are ever required, this ADR must be superseded: the group-to-list relationship, its validity-window selection rule and its tests would all change, and existing orders' snapshotted prices must not move.
- Tests named for the rules still apply, for example `test_O2C_07_resolution_order_is_strict`, `test_O2C_08_customer_price_beats_price_list` and `test_O2C_11_header_list_change_reprices_only_non_overrides` in feature 14.

## Alternatives considered

- **Multiple lists per group, shortest window wins** — rejected for v1: it was the pricing-plan account, but it adds window-selection and tie-breaking rules before any proven need, and it contradicts the `CONTEXT.md` account of one group default. Deferred rather than built speculatively.
- **No header override** — rejected: a header list replacing the group default for one order is part of the accepted O2C-08 chain and serves orders priced off-list without changing the group's standing default.
- **Customer group default beats a customer price** — rejected: O2C-08 is explicit that a negotiated customer price beats any price list.
