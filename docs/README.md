# Warehouse 2 — Documentation

Warehouse 2 is a greenfield rebuild of the Warehouse ERP. The original Flask application
(`C:\Users\msbuk\Documents\warehouse`) is **reference material only**. Neither its
code nor its documentation is authoritative for the new build.

This folder is the complete documentation base. It has one canonical requirements model,
one review pack, and an explicit archive for everything the rebuild replaces.

## Read this first

| If you want to… | Read |
|---|---|
| Understand the business and the build rules | [`00-domain/ERP_DOMAIN_MODEL.md`](00-domain/ERP_DOMAIN_MODEL.md) |
| Navigate the four ERP domains and their rule IDs | [`00-domain/README.md`](00-domain/README.md) |
| Know exactly what is in v1 | [`01-requirements/README.md`](01-requirements/README.md) |
| Understand why the rebuild and stack were chosen | [`02-reviews/README.md`](02-reviews/README.md) |
| Design an integration (RPA, chatbot, accounting) | [`03-integrations/README.md`](03-integrations/README.md) |
| Use the system as an end user | [`manual/README.md`](manual/README.md) |
| See what was deliberately left behind | [`99-archive/README.md`](99-archive/README.md) |

If you read only one document, read the domain model. It is the requirements baseline for
schema, API, UI, tests and tickets.

## Authority and status

| Status | Meaning | Authority |
|---|---|---|
| **Canonical** | The single source of truth for the build | Wins every conflict |
| **Adopted** | A decision accepted for the new build | Binding unless the canonical model overrides it |
| **Active** | Current supporting material (indexes, scope, integration status) | Binding where it restates the model; otherwise guidance |
| **Reference** | Historical or research material that may inform design | No authority |
| **Deferred** | Designed but explicitly outside v1 | No authority until promoted by a decision |
| **Archived** | Superseded or point-in-time material kept for provenance | No authority; never implement from it |

When documents disagree, apply this order:

1. `00-domain/ERP_DOMAIN_MODEL.md` (canonical rules and §8 decisions).
2. Accepted ADRs in `adr/` and the adopted 2026-12-05 decisions in `02-reviews/`.
3. `01-requirements/README.md` (v1 boundary).
4. `01-requirements/brief.md` and `requirements.md` (legacy input, not current policy).
5. `90-reference/` (research only).
6. `99-archive/` (provenance only).

If the conflict is not covered by the model, record a new `DEC` in §8 and resolve it before
building the affected area. Do not silently pick a side.

## Layout

```text
docs/
├── README.md                          this index
├── adr/                               Architecture Decision Records (agent convention)
├── 00-domain/
│   ├── README.md                      domain index and rule-ID map
│   └── ERP_DOMAIN_MODEL.md            CANONICAL model and business rules
├── 01-requirements/
│   ├── README.md                      v1 scope and legacy-input status
│   ├── brief.md                       legacy Flask functional specification
│   └── requirements.md                early requirements and roles
├── 02-reviews/
│   ├── README.md                      review pack index
│   ├── 2026-09-07-architecture-review.html
│   ├── 2026-12-05-whole-system-review.md
│   ├── 2026-12-05-technology-decision.md
│   └── 2026-12-05-api-first-approach.md
├── 03-integrations/
│   ├── README.md                      integration status and rules
│   ├── rpa/                           Sema4.ai RPA specification (deferred)
│   └── chatbot/                       supporting assistant design; feature 48 is v1
├── manual/
│   └── README.md                      end-user manual index; chapters land with features
├── 90-reference/
│   ├── README.md                      what is here and why
│   ├── DESIGN.md                      historical UI patterns
│   └── query-builder-research.md      ad-hoc reporting research
└── 99-archive/
    ├── README.md                      archive rationale and path mapping
    ├── accounting/                    old accounting implementation plan
    ├── pricing/                       old pricing implementation plan
    ├── issues/                        old defect log (issue01–issue38)
    ├── handoff/                       point-in-time RPA handoff
    ├── inventory-planning/            old planning plans and dashboards
    └── *.md                           old context, logic, workflows and reviews
```

[Feature 48](<../plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md>)
is the v1 build contract for the BYO LLM plumbing and read-only assistant. It is specified
but not implemented. The older `03-integrations/chatbot/` material is supporting design and
is subordinate to feature 48.

`adr/` stays at the docs root because `AGENTS.md` and the agent skill convention expect
`docs/adr/`. It is a process record, not part of the numbered doc sets.

## Document map

| Path | What it is | Domain | Status |
|---|---|---|---|
| `00-domain/ERP_DOMAIN_MODEL.md` | Business rules, entities, state machines, calculations, decisions | All | **Canonical** |
| `00-domain/README.md` | Domain index, rule-ID ranges, reading paths | All | Active |
| `01-requirements/README.md` | v1 scope, non-functional baseline, open decisions | All | Active |
| `01-requirements/brief.md` | Legacy Flask functional specification | All | Reference (legacy input) |
| `01-requirements/requirements.md` | Early roles and high-level requirements | All | Reference (legacy input) |
| `02-reviews/README.md` | Review pack index and reading order | All | Active |
| `02-reviews/2026-12-05-whole-system-review.md` | ERDs, UI/UX, security, gaps, rebuild blueprint | All | Active |
| `02-reviews/2026-12-05-technology-decision.md` | Keep Python; replace Flask with FastAPI | Cross-cutting | **Adopted** |
| `02-reviews/2026-12-05-api-first-approach.md` | API contract, layering and migration path | Cross-cutting | **Adopted** |
| `02-reviews/2026-09-07-architecture-review.html` | Point-in-time RPA/sales duplication review | Cross-cutting | Reference |
| `03-integrations/README.md` | Integration status, rules and deferrals | Integrations | Active |
| `03-integrations/rpa/0001-warehouse-rpa-assistant.md` | RPA PO-ingestion and approval specification | O2C, P2P | Deferred |
| [Feature 48 specification](<../plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md>) | Build contract for the BYO LLM plumbing and read-only assistant | Integrations | Active; v1, specified and not implemented |
| `03-integrations/chatbot/provider-setup.md` | Slice-1 BYO LLM provider setup: cloud and local endpoints, documented models, data egress, transcript-free backups | Integrations | Active; feature 48 slice 1 |
| `03-integrations/chatbot/*` | Older assistant design, research, plans and glossary supporting feature 48 | Integrations | Reference; subordinate to feature 48 |
| `manual/README.md` | End-user manual index; chapters added as completed features land | All | Reference |
| `manual/*` | End-user manual chapters (concept → tasks → rules per object) | All | Reference |
| `90-reference/README.md` | Reference index | — | Active |
| `90-reference/DESIGN.md` | Historical UI/design patterns | UI | Reference |
| `90-reference/query-builder-research.md` | Query-builder technology research | Reporting | Reference |
| `99-archive/README.md` | Why each legacy document was archived | All | Active |
| `99-archive/**` | Superseded legacy documents (59 legacy documents + index) | All | Archived |
| `adr/0001-transactional-integrity-and-wac-valuation.md` | Cached WAC and atomic stock engine | R2R, P2I | Reference; reconciled by DEC-02 |
| `adr/0002-adopt-sema4ai-action-server-for-warehouse-rpa.md` | Sema4.ai RPA adoption (proposed) | Integrations | Deferred |
| `adr/0003-sales-order-allocation-policy.md` | One allocation path; lenient allocation | O2C | Reference; extended by §4.6 |
| `adr/0004-build-general-ledger-in-house.md` | GL built in-house; no external ledger | R2R | **Accepted** |
| `adr/0005-rebuild-database-from-canonical-model.md` | New database from the canonical model; existing `warehouse` DB reference only | All | **Accepted** |
| `adr/0006-shared-order-status-codes.md` | Shared PO/SO status codes; `30` means confirmation sent; approval separate | P2P, O2C, UI | **Accepted** |
| `adr/0007-commit-event-documents-on-entry.md` | GRNs, stock documents, journals, invoices and payments commit on entry; reversal is the correction | All | **Accepted** |
| `adr/0008-keep-planned-pos-separate.md` | Planned POs are separate P2I records; release creates a PO at `20 Entered` | P2I, P2P | **Accepted** |
| `adr/0009-query-builder-policy.md` | Permissioned read-only query builder for the reporting role | Reporting | **Accepted** |
| `adr/0010-gl-account-determination.md` | Central account-determination rules, visible accounts, control/VAT/GRNI placement, non-stock lines | R2R, P2P, O2C, P2I | **Accepted** |
| `adr/0011-fiscal-calendar-and-period-cutoffs.md` | 12 monthly periods per fiscal year; AR 0-day, AP grace and cash/GL period-open cutoffs; document vs accounting date; user-initiated year-end rollover with flagged closing entries | R2R, P2P, O2C | **Accepted** |
| `adr/0012-journal-templates-and-recurring-journals.md` | Reusable journal templates; calendar-driven recurring suggestions with scheduled automatic reversal | R2R | **Accepted** |
| `adr/0013-document-lineage.md` | Every generated line references its source line; derived `document_chain` view | All | **Accepted** |
| `adr/0014-document-charges.md` | Charge definitions with flat/weight/volume basis; purchase charges expensed, sales charges income; no landed cost in v1 | P2P, O2C, R2R | **Accepted** |
| `adr/0015-opening-balances-and-go-live-cutover.md` | Opening balances load through one cutover path; AR/AP items post gross with no VAT; reconciliations gate sign-off | R2R, P2P, O2C | **Accepted** |
| `adr/0016-bulk-master-data-import.md` | One CSV import engine: whole-file validation, dry run, atomic commit, checksum idempotency; create by default, update by immutable code | All | **Accepted** |
| `adr/0017-payment-runs.md` | Payment runs propose, review and confirm supplier payments through the feature-12 aggregate; bank file and remittances; no approval | R2R, P2P | **Accepted** |
| `adr/0018-customer-statements-and-credit-control.md` | Statements built from posted records and stored per version; reviewed reminder suggestions, disputes, promises and credit holds | R2R, O2C | **Accepted** |
| `adr/0019-accounting-dimensions.md` | Generic dimension registry captured on journal and document lines; fixed resolution order and required-dimension rules | All | **Accepted** |
| `adr/0020-budgets-and-budget-vs-actual.md` | Versioned fiscal-year budgets by account, period and dimension; active budgets read-only; variance reconciles to the P&L | R2R | **Accepted** |
| `adr/0021-vat-return-export.md` | VAT return exported with period, due date and boxes 1–9; no HMRC submission or credentials in v1 | R2R | **Accepted** |
| `adr/0022-sales-invoice-write-offs.md` | A write-off is a journal from AR to the company write-off account, reconciled to the invoice by an allocation | R2R, O2C | **Accepted** |
| `adr/0023-attachments-and-document-files.md` | Content-addressed file store, allowlisted document links, append-only attachments with supersede | All | **Accepted** |

## Rule IDs

The canonical model uses stable IDs in the form `PREFIX-NN`:

| Prefix | Scope | Count |
|---|---|---|
| `X` | Cross-cutting rules | 32 |
| `R2R` | Record to Report | 83 |
| `O2C` | Order to Cash | 37 |
| `P2P` | Procure to Pay | 25 |
| `P2I` | Plan to Inventory | 35 |
| `AST` | [Read-only AI assistant](00-domain/ERP_DOMAIN_MODEL.md#27-read-only-ai-assistant) | 13 |
| `DEC` | Canonical decisions and open sign-off items | 32 |

Use the IDs directly in tests, tickets, ADRs and commit messages, for example
`test_O2C_18_credit_limit_blocks_confirmation`. Each rule carries a tag: `INV` (invariant),
`PROC` (process), `CALC` (calculation), `POL` (policy) or `DECISION` (requires sign-off).

## Documentation rules

- **One canonical model.** Add or change a business rule in `00-domain/ERP_DOMAIN_MODEL.md`,
  not in a new file. Keep §8 decisions current.
- **One decision record.** Architectural choices go in `adr/`; cross-domain business choices
  go in model §8. Do not record the same decision in two places.
- **Reviews are immutable.** A review is a point-in-time artefact. When its recommendation is
  adopted, reference it from the model or an ADR; do not rewrite the review.
- **Supersede, never delete.** Move replaced documents to `99-archive/` and add a row to
  `99-archive/README.md` with the reason and replacement.
- **Repair links when moving.** Paths inside archived documents are intentionally historical;
  paths in active documents must resolve.
- **No implementation without a rule.** If a slice has no rule ID, write the rule first.

## Legacy material

The reference repository's documents are preserved, but several assert things that are no
longer true. The model's §7.3 records the known conflicts, including `business_logic.md`,
`CONTEXT.md`, the two batch documents, the accounting and pricing plans, the planning set,
and the old issue log. Paths quoted inside the model and the reviews refer to the
pre-consolidation layout; `99-archive/README.md` maps every old path to its new location.

## Open decisions

Sixteen items require business sign-off before the affected slice is built. They are listed
in model §11; the largest are valuation and revenue timing (DEC-02/03/15/25/29), lot policy
(DEC-04/05/06), pricing and credit (DEC-07/31), security and segregation (DEC-20/26/27) and
approval thresholds (DEC-30).
