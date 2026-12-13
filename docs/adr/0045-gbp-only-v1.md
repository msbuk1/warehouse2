# ADR 0045: GBP Only in V1, Currency Fields Reserved

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-18), X-01; `CONTEXT.md` (v1 scope)

## Context

DEC-18 was the last entry on the model's open-gates list. The accounting plan carried currency fields while the v1 scope has always been single-company and GBP-only; without a recorded decision, every money-bearing feature risked relitigating FX.

## Decision

- **DEC-18 — v1 is GBP only.** No foreign-currency documents, no conversion, no exchange gains/losses in v1.
- **Currency fields stay reserved.** Schemas keep their currency slots (defaulting to GBP) so multi-currency can be introduced later under a superseding ADR, without restructuring stored money.

## Consequences

- With this recording, **no DECISION gates remain open**: DEC-01…DEC-33 are all recorded in §8 of the model and in `docs/adr/`. Feature sequencing is now governed purely by dependencies.
- Any future multi-currency requirement supersedes this ADR and adds FX as its own designed slice.

## Alternatives considered

- **Build multi-currency into v1** — rejected: it would touch every price, balance, payment and report in the plan for a requirement the business does not currently have.
