# ADR 0046: Dimension `required_for` Is Applicability Scope, Not a Posting Gate

- **Status:** Accepted
- **Date:** 2026-12-14
- **Deciders:** Product owner
- **Supersedes:** DIM-03 reject-on-missing sentence in `docs/00-domain/ERP_DOMAIN_MODEL.md` §4 (amended in place)
- **Related:** DIM-02, DIM-04, DIM-05, DIM-07; ADR-0019 (dimension registry)

## Context

DIM-03 as originally modelled made `required_for` a hard posting gate: `ALL`
meant every journal line must carry the dimension, `PL_ONLY` meant every P&L
line must, and posting rejected a line missing one. In live use this surprised
the product owner: setting Project to `ALL` was intended to say "projects span
the whole chart of accounts" (just as cost centres are P&L-only), not "block
every posting that has no project value sourced". A goods receipt failed to
post because the GRNI journal carried no dimension values, even though the
source PO line did.

## Decision

- **`required_for` is applicability scope.** `ALL` = the dimension applies to
  all account types; `PL_ONLY` = it applies to revenue/expense lines only.
  Applicability controls capture prompts and default-filling by account type.
- **Missing never blocks.** If no value resolves (explicit line, source
  document line/header, master-record default, dimension default — DIM-04
  order), the line posts without that dimension. Unassigned amounts report in
  their own bucket (DIM-07), which already anticipated this.
- **Copying stays mandatory where a value exists.** Subledger journals copy
  dimension maps from source document lines (DIM-05) so reporting keeps the
  values the business actually supplied; defaults fill gaps only within the
  applicable scope.
- **Misplaced explicit values reject.** Supplying a dimension value on a line
  whose account type is outside its applicability (a `PL_ONLY` cost-centre
  dimension on a balance-sheet line) is a 422 naming the line and dimension.
  System-generated journals filter copied maps per line by applicability, so
  they never trip this. (`NONE` dimensions are optional capture-anywhere.)

## Consequences

- Journals, documents and manual postings no longer reject for a missing
  applicable dimension; enforcement-style tests are rewritten to assert
  capture/default behaviour instead.
- Data quality shifts from a posting gate to reporting visibility: unassigned
  buckets in dimension analysis show where values are being missed.
- Reintroducing a hard requirement for a specific dimension would need a new
  superseding ADR (and a per-dimension mandatory flag distinct from scope),
  not a reinterpretation of `required_for`.
