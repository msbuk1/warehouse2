# Reference Material

These documents are input, not policy. They may inform a design, but they do not define
behaviour and cannot override the canonical model or an accepted decision.

| Document | What it contains | How to use it |
|---|---|---|
| [`DESIGN.md`](DESIGN.md) | Historical UI patterns from the Flask application: master-data grids, select-then-act toolbars, document screens, analytics definitions | Mine for interaction patterns. Verify every pattern against the UI/UX section of the whole-system review and the new API model. |
| [`query-builder-research.md`](query-builder-research.md) | Research on a visual ad-hoc query builder and safe SQL generation | Starting point if self-service reporting is prioritised. It is not a v1 commitment. |

## Related records outside this folder

- [`../adr/`](../adr/) — Architecture Decision Records. These are decisions with context and
  consequences, not general reference.
- [`../99-archive/`](../99-archive/) — superseded material. Use it for provenance only.

## Rules for reference material

1. Do not implement from a reference document alone. Port the requirement into the canonical
   model or an ADR first.
2. If a reference conflicts with the model, the model wins.
3. If a reference contains a useful idea that is not yet a requirement, record it as a
   proposal. Do not treat it as agreed scope.
