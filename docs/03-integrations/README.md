# Integrations

Feature 48 is the v1 specification for the BYO LLM plumbing and read-only chat assistant.
It is specified but not implemented. Sema4.ai RPA remains deferred. Implementations must
follow the rules below.

## Status

| Integration | Documents | Status | Notes |
|---|---|---|---|
| Sema4.ai RPA assistant | [`rpa/0001-warehouse-rpa-assistant.md`](rpa/0001-warehouse-rpa-assistant.md), [ADR-0002](../adr/0002-adopt-sema4ai-action-server-for-warehouse-rpa.md) | Deferred (v2 candidate) | ADR-0002 was proposed, never accepted. The specification targets the old Flask API. |
| AI chatbot | [Feature 48](<../../plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md>) is the build contract; [`chatbot/provider-setup.md`](chatbot/provider-setup.md) is the slice-1 provider setup guide; older material in [`chatbot/`](chatbot/) supplies supporting design | v1; specified, not implemented | Feature 48 wins every conflict with the older chatbot material. Draft writes and plugins are outside its scope. |

## What the RPA design proposed

- A customer PO file (PDF, Word or text) dropped on the assistant becomes a **draft** sales
  order for human approval.
- A typed stock adjustment (“adjust SKU to quantity at location”) becomes a **draft** stock
  document for human approval.
- Nothing posts without explicit approval; the wrappers call the application API rather than
  writing tables.

The human-in-the-loop and draft-only patterns remain valid. The transport, endpoint shapes
and Sema4 packaging are tied to the reference implementation and must be redesigned for
`/api/v1`.

## What the chatbot design proposed

- A slide-out assistant with pluggable LLM providers and structured tool access.
- Read queries over warehouse data; write operations limited to drafts.
- A warehouse glossary to ground the model's vocabulary.

Feature 48 starts read-only. Any later write tool must call a command endpoint with an
idempotency key and return a draft for approval.

## Integration rules

These rules are mandatory for external integrations. The in-process feature 48 assistant
follows AST-01…AST-13 instead:

1. **API-only.** External integrations consume `/api/v1` or domain events; they never connect
   to the database (X-22). The only assistant exception is the structured, permissioned
   reporting-role executor in AST-06, which never uses the application database role.
2. **Authenticated and scoped.** Every integration has its own service identity and the
   minimum permissions it needs (X-13, X-14). No shared administrator account.
3. **Idempotent.** Every write carries an idempotency key; retries return the original result
   (X-10).
4. **Draft-first.** Automated writes create drafts or proposals; a human with the right
   permission approves and posts (X-15).
5. **Audited.** The integration identity, source artefact, prompt/tool call and approval are
   recorded (X-19).
6. **No hidden side effects.** An assistant may not bypass credit checks, allocation,
   approval thresholds or period controls.

## Accounting integration

The recommended R2R approach is to integrate an established ledger rather than build one
(see [`../01-requirements/README.md`](../01-requirements/README.md)). If adopted, the
integration uses the same rules: events/outbox, idempotency, reconciliation and an explicit
mapping from Warehouse 2 accounts to the ledger's chart of accounts.
