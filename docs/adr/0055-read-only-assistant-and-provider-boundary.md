# ADR 0055: Read-only assistant and provider boundary

- **Status:** Accepted (2026-12-29)
- **Date:** 2026-12-29
- **Deciders:** Product owner
- **Related:** ADR-0009, rules X-23, QRY-01…09 and AST-01…13,
  `plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md`

## Context

Feature 48 adds an optional assistant that uses an installation owner's cloud or
local model to answer questions over approved reporting data. It has no business
write tools. The owner supplies and pays for the model service.

Query Writer already provides approved views and a read-only database role, but
it is a specialist tool. Its users need `reports:query:run`, and its history
stores SQL statements and bound parameters. Assistant users need domain and
location scopes instead, and assistant audit must not store those query details.

Chat requests can span worker and restart boundaries. Rate limits, token
budgets and request retries cannot rely on one process's memory. Conversations
contain user questions, answers and database results, so their storage and
backup policy needs an explicit privacy trade-off.

The feature 48 specification is the full provider, tool, SSE and UI contract.
This ADR records the architectural choices that are costly to reverse.

## Decision

1. **One environment-only provider client.** Every v1 provider uses one
   OpenAI-compatible Chat Completions client with tools and streaming. Public
   and other non-private endpoints require a key and HTTPS. Keyless HTTP is
   limited to loopback and private networks. The server owns the URL, disables
   redirects and bounds responses. Environment configuration keeps provider
   secrets out of the database, at the cost of requiring a configuration change
   rather than a database edit to switch providers. Provider-specific adapters
   and a plugin provider API are not built.

2. **A separate assistant query path.** The assistant accepts the shared
   `BuilderDefinition` shape and reuses Query Writer's `compile_builder`,
   approved views and reporting read-only role. Its executor is separate. It
   does not broaden Query Writer access or turn an assistant call into
   a Query Writer run. It requires neither `reports:query:run` nor a `QueryRun`
   row. Query Writer keeps its statement and parameter history under QRY-05.
   The assistant has its own authorisation, execution and redacted metadata/hash
   audit path. This preserves the specialist Query Writer boundary, at the cost
   of maintaining a second narrow execution and audit wrapper.

3. **Domain scopes plus one finance scope.** `assistant:use` grants access to
   the assistant, not to all its data. Existing domain view scopes govern
   ordinary views and columns. Financial columns also require the single
   `assistant:finance:view` scope. The server injects location scope and hides
   unauthorised views and columns from the model's schema. `ADMINISTRATOR` is
   seeded with assistant use, administration and finance access. Only
   administrators may hold `assistant:admin`, and every use of it requires
   verified MFA. A registry must keep these rules attached to each exposed view
   and column.

4. **Content-free database usage reservations.** PostgreSQL holds rate and
   token counters and reservations in `assistant_usage_counter`. The server
   reserves estimated tokens and rate capacity before every provider call, then
   reconciles actual usage or a conservative estimate after completion or
   failure. These rows contain no prompts, answers or tool
   data. Database transactions make the checks atomic across workers and
   restarts. This adds database writes and reconciliation work, but concurrent
   calls cannot each spend the same remaining budget.

5. **Idempotent SSE turns.** `POST /api/v1/assistant/chat` requires an
   actor-scoped `Idempotency-Key`. The same actor, key and request returns the
   original outcome without another tool or provider call, a duplicated stream
   or a second usage charge. A different request with
   that key is rejected. A retry while the original turn is running returns
   `409 TURN_IN_PROGRESS` and the `turn_id`. Turn and outcome state must
   therefore survive the HTTP stream and process boundaries. Platform
   idempotency storage holds turn metadata only; replay reads any final answer
   from the owner-scoped conversation tables. Other assistant writes follow X-10.

6. **Full transcripts, but no transcript content in backups.** The server
   stores full owner-scoped transcripts so users can resume conversations and
   the system can apply retention and deletion. Model history contains user
   messages and final assistant answers, with old tool calls and results
   omitted together. Retention keeps the last 50 conversations and applies the
   age limit, 90 days by default. There is no metadata-only mode. Deletion
   hard-deletes transcript content and leaves audit metadata. Backups include
   assistant table definitions and audit metadata but exclude conversation and
   message content. A restore starts without assistant history. Losing that
   history after a restore is deliberate; it avoids carrying user questions
   and retrieved business data into every backup copy.

## Consequences

- Query Writer remains specialist-only. Its inspector integration, permissions
  and QRY-05 history do not change for the assistant.
- The assistant view registry, domain scopes, finance classification and
  location predicates become security controls that need review with every
  exposed view or column.
- Provider calls need durable reservation and turn records. Tests must cover
  concurrent workers, retries, restarts and reconciliation when a provider does
  not return usage.
- Backup requirements and any restore procedure must omit transcript rows
  without omitting the table definitions. A restored installation starts with
  no conversation history.
- This decision does not approve provider plugins, assistant write tools, RPA
  or the ADR-0002/Sema4 design. They remain deferred and need their own decisions.

## Alternatives considered

- **Several native provider clients or database-managed provider settings.**
  These would support more provider features and runtime changes, but would add
  protocol variants and another secret store before the first assistant ships.
- **Broaden Query Writer to assistant users.** This would reuse one executor,
  but it would mix specialist SQL history with redacted assistant calls and
  weaken the Query Writer role boundary.
- **Process-local rate, budget and idempotency state.** This is simpler, but
  another worker or a restart could repeat provider calls or exceed a budget.
- **Metadata-only conversations.** This reduces stored content, but users
  cannot resume a full transcript and the system cannot replay the permitted
  user and final-answer history.
- **Include transcripts in normal backups.** This preserves history after a
  restore, but creates more copies of sensitive user and business content and
  makes erasure harder to honour.
