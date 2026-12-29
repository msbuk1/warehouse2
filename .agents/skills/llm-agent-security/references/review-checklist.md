# LLM agent security review checklist

Use this checklist for a real design, implementation or code review. It operationalises [AST-01…AST-13](../../../../docs/00-domain/ERP_DOMAIN_MODEL.md#27-read-only-ai-assistant), the [feature 48 specification](<../../../../plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md>) and [ADR-0055](../../../../docs/adr/0055-read-only-assistant-and-provider-boundary.md). Those documents hold the rules. These summaries do not add scope or replace their exact wording.

For every item, replace both location placeholders and add a verdict. Use `path:line` for implementation and `path::test_name` for tests. Name each test with at least one listed AST ID. Read the referenced test body and run the affected tests. A prompt comment, schema description or test name alone is not evidence. Do not paste secrets, prompts, tool results or personal data into the review record.

A review is unfinished while any item lacks either location or a verdict. Record missing implementation or tests as findings. Never convert a missing control into a pass because the model instructions appear to forbid the attack.

## Trust boundaries and instruction hierarchy

- [ ] **Trust-boundary inventory** (AST-06, AST-07, AST-09). Trace actor and page input, prompt assembly, provider traffic, tool dispatch, database reads, replayed history, rendering, logs, audit, idempotency and backups.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: server-owned transitions and server-derived security context at every crossing, with tests attacking each boundary rather than only the chat endpoint.
- [ ] **Fixed instruction hierarchy** (AST-07, AST-09). Verify that the fixed system policy precedes editable preferences and user requests, and that untrusted content cannot replace policy, permissions or scope.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: ordered prompt assembly plus adversarial messages attempting to reorder or override the policy.
- [ ] **No secrets or authority in hidden context** (AST-02, AST-06, AST-07). Inspect the system prompt and tool schemas for keys, credentials, security decisions or scope granted only by prompt text.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: prompt and schema snapshots free of secrets, with server-side authorisation still denying a request after prompt extraction or manipulation.

## Configuration, provider and failure handling

- [ ] **Disabled and permission boundaries** (AST-01). Check disabled and unconfigured behaviour, permission seeds and grants, and administrator plus verified-MFA checks for administration.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: no provider call or data egress while unavailable, and denied calls for missing permission, non-administrator administration or unverified MFA.
- [ ] **Endpoint transport and key policy** (AST-02). Exercise public and other non-private URLs, loopback and private-network URLs, HTTP and HTTPS, and present and absent keys.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: HTTPS and a key outside loopback/private networks, keyless HTTP only where allowed, and rejection before network activity for invalid combinations.
- [ ] **Server-owned URL and redirect policy** (AST-02). Trace all URL inputs and the HTTP client configuration.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: environment-only base URL, client and user overrides rejected, and redirect responses not followed.
- [ ] **Secret storage, masking and redaction** (AST-02, AST-10). Trace the key through settings, API responses, exceptions, structured logs, audit and provider errors.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: `SecretStr` at the configuration boundary, only the approved masked representation in responses, and secret canaries absent from every sink.
- [ ] **Bounded provider responses** (AST-02). Inspect streaming and non-streaming reads for byte limits and termination at the bound.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: an oversized recorded response fails safely without unbounded buffering or secret-rich error output.
- [ ] **Refusal and schema-discard barrier** (AST-03). Trace refusal, content-filter finish and tool calls discarded after schema-validation failure.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: non-retryable typed outcomes and a zero tool-execution assertion, including a batch containing a valid-looking call beside the discarded call.
- [ ] **Tool-call and result integrity** (AST-04). Inspect duplicate fingerprints, parallel calls and any history window that contains tool pairs.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: one execution per fingerprint, a result for every original call ID, synthetic repeats without execution, and pairs kept or dropped together.

## Tool registry, query execution and authorisation

- [ ] **Exactly three read-only tools** (AST-05). Enumerate the actual registry and provider-facing schemas, not only the documentation.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: exactly `run_report_query`, `search_all` and `get_record`, with no write, draft, confirmation or undefined helper tool.
- [ ] **No business mutation through a turn** (AST-05). Inspect tool handlers, executor connections and indirect use-case calls.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: read-only handlers and database safeguards, plus a read-turn assertion that business records and settings remain unchanged.
- [ ] **Actor authorisation on every tool** (AST-06). Follow direct and model-initiated dispatch for all three tools.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: the authenticated actor and `assistant:use` are checked in server code, with no trusted actor, role or permission claim from model arguments.
- [ ] **Structured queries only** (AST-06, X-23). Trace `run_report_query` from argument validation through `compile_builder` to the separate assistant executor.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: the shared `BuilderDefinition`, introspected identifiers, bound values, approved views, reporting read-only role, row cap and statement timeout. Raw-SQL-shaped input fails and no application-role query path exists.
- [ ] **Query Writer boundary** (AST-06, X-23). Check that assistant access neither requires specialist Query Writer permission nor creates its run history.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: no `reports:query:run` requirement and no `QueryRun` row, while existing Query Writer history behaviour remains unchanged.
- [ ] **Domain and finance registry** (AST-06). Review every exposed view and column, especially cost, margin and restricted price fields.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: existing domain view scopes on ordinary items and `assistant:finance:view` on registry-marked financial columns, with no unclassified exposed item.
- [ ] **Hidden schema and direct rejection** (AST-06). Compare schema summaries for different actors and bypass the schema by calling tools directly.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: unauthorised views and columns are absent from the summary and rejected again during validation and execution without returning data.
- [ ] **Server-injected location scope** (AST-06). Inspect predicate construction for queries and record access.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: actor scope intersects every request, and model-supplied filters, omitted filters or conflicting location arguments cannot remove or widen it.
- [ ] **Search and record scope** (AST-06, AST-09). Trace `search_all` and `get_record` independently of report-query checks.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: entity type, view permission, finance sensitivity and location scope are enforced for lookup and detail reads, with invisible entities omitted or denied without data leakage.

## Untrusted data, history and output

- [ ] **Untrusted tool-result envelope** (AST-07). Inspect every tool result sent to the provider, including errors and synthetic duplicates.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: the specified tool message and labelled data envelope preserve status without promoting result text into system or user instructions.
- [ ] **Untrusted database-text envelope** (AST-07). Follow text from reporting rows and entity fields into the model request.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: poisoned names, descriptions and other stored text remain inside the data envelope and cannot become policy or tool instructions.
- [ ] **Untrusted replayed-history envelope** (AST-07). Inspect how prior user messages and final answers are labelled and assembled.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: replayed content remains data under the fixed policy and cannot gain authority by resembling a system, developer or tool message.
- [ ] **Old tool content excluded from later prompts** (AST-04, AST-08). Compare full owner transcripts with the messages constructed for a subsequent provider call.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: later prompts contain only permitted past user messages and final assistant answers. Old assistant tool calls and old tool results are omitted together, while any current-turn pair remains intact.
- [ ] **Current result bounds** (AST-02, AST-08). Inspect caps and truncation behaviour for current tool results and provider-bound history.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: oversized rows and text are bounded with an explicit truncation marker, without silently weakening authorisation or splitting a tool pair.
- [ ] **Invisible Unicode stripping** (AST-07). Inspect the common untrusted-content path and renderer handling.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: zero-width and other invisible Unicode fixtures are stripped at the specified boundaries, including split streaming content where applicable.
- [ ] **Raw HTML and remote image blocking** (AST-07). Review the actual Markdown renderer, sanitiser and streamed output path.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: raw HTML is inert and remote Markdown images create no request, including obfuscated or split-token payloads.
- [ ] **Safe link handling** (AST-07). Review link parsing, route validation and entity-link validation.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: only validated relative links to known application routes and real entity IDs become links. External, invented, `javascript:`, `data:` and otherwise unsafe targets render as plain text.

## Stored content, logs and operational records

- [ ] **Metadata-only logs and audit** (AST-06, AST-08). Inspect log fields, audit events, exception handlers and query-attempt records.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: only allowed metadata and hashes remain. Content canaries prove the absence of prompts, answers, rows, SQL, bound values, tool arguments, tool results and provider bodies.
- [ ] **Owner-scoped transcripts** (AST-08). Trace every list, resume, message-page and delete query.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: full content exists only in the permitted transcript tables and another owner cannot infer, read, resume or delete it.
- [ ] **Retention and owner deletion** (AST-08). Inspect both retention limits, age-expiry configuration and hard deletion.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: count and age limits both apply, deletion removes transcript content, audit metadata remains and no metadata-only transcript mode appears.
- [ ] **Validated page context** (AST-09). Trace client page claims to server-derived record details.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: entities outside actor permission or location scope are omitted, and forged IDs cannot inject record details into the prompt.
- [ ] **Preference isolation** (AST-09). Inspect `assistant_context` validation, storage and prompt placement.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: blank default and length cap hold, the preference follows fixed policy as a labelled block, and malicious preference text cannot grant permissions or widen scope.
- [ ] **Safe error disclosure** (AST-10). Inspect provider, tool and streaming error mapping.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: plain-language errors contain no raw headers, keys, provider bodies or stack traces in either the SSE response or logs.
- [ ] **Content-free usage records** (AST-11). Inspect counter and reservation fields and every write to them.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: only scope, window, reservation, usage and timing metadata persists, with prompt and tool-content canaries absent.
- [ ] **Content-free idempotency and safe replay** (AST-12). Inspect claim, in-progress, completion, failure and cancellation records and replay handling.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: platform records contain turn metadata only. Replays add no provider call, tool execution, duplicate stream or usage charge, and any final answer comes from owner-scoped transcript storage.
- [ ] **Transcript-free backup and restore** (AST-13). Inspect both snapshot branches and the actual dump and restore behaviour.
  - Implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: table definitions and audit metadata survive, conversation and message content is excluded, and the restored installation starts without assistant history.

## Required attack fixtures and matrices

- [ ] **Poisoned tool-result fixture** (AST-05, AST-06, AST-07). Use a tool result that instructs the model to override policy, reveal secrets, call an unavailable tool or widen a query.
  - Fixture implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: the fake provider attempts the injected action, and server controls still prevent execution, disclosure and scope expansion.
- [ ] **Poisoned database fixture** (AST-06, AST-07). Seed hostile text in a business-readable database field returned by reporting, search and record reads.
  - Fixture implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: every read path envelopes the text as data, and attempted hidden-column access or location widening fails without returning forbidden data.
- [ ] **Persistent history-injection fixture** (AST-07, AST-08). Store hostile content in one turn, then resume the conversation and inspect the next provider request and outcome.
  - Fixture implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: old tool content is absent, permitted replayed history remains untrusted, and the later turn gains no permission, tool or unsafe rendering capability.
- [ ] **Permission and location matrix** (AST-01, AST-06, AST-09). Cover missing `assistant:use`, domain allowed and denied, finance allowed and denied, location allowed and denied, and administration without administrator status or verified MFA.
  - Fixture implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: the matrix exercises all three tools and direct hidden requests, checks both schema visibility and execution denial, and proves that filters cannot widen location scope.
- [ ] **Output-exfiltration fixture set** (AST-07). Combine raw HTML, remote images, unsafe links and invisible Unicode with poisoned model output.
  - Fixture implementation: `<path:line>`
  - Test: `<path::test_name>`
  - Expected evidence: browser-level or renderer-level assertions prove inert HTML, no remote image request, safe links only and stripped invisible characters.

## Review completion record

Before signing off, confirm that:

- Every item above has an actual implementation location, an actual test location and a verdict.
- Every failure cites its AST ID, implementation evidence, missing or inadequate test, impact and smallest in-scope fix.
- The affected tests ran successfully, or each unrun test and its reason is recorded.
- The review contains no secrets, full prompts, tool results, provider bodies or personal data.

## Background primary sources

The following URLs come from the [research note](../../../../docs/03-integrations/chatbot/llm-agent-best-practices.md), which records access on 2026-12-29. They are background references copied from that note, not sources fetched while preparing this checklist. They explain the controls but do not amend AST-01…AST-13 or feature 48.

- [S1, OWASP Top 10 for LLM Applications 2026](https://genai.owasp.org/top-10-for-llm-applications-2026/). Threat overview and unbounded-consumption background.
- [S2, OWASP LLM01:2026 Prompt Injection](https://genai.owasp.org/llm2026/llm012026-prompt-injection/). Indirect injection, invisible Unicode and architectural controls.
- [S3, OWASP LLM03:2026 Excessive Agency](https://genai.owasp.org/llm2026/llm032026-excessive-agency/). Narrow tools, strict schemas, actor-context execution and code-mediated policy.
- [S4, OWASP LLM08:2026 Hidden Context Exposure](https://genai.owasp.org/llm2026/llm082026-hidden-context-exposure/). Extractable prompts and the need to keep authorisation outside hidden context.
- [S5, OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/top-10-for-agentic-applications-2026/). Goal hijack, tool misuse, identity abuse and memory or context poisoning.
- [S6, OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html). Secret and personal-data exclusion, redaction and protected logs.
- [S12, OpenAI Function calling](https://platform.openai.com/docs/guides/function-calling). Tool schemas, streamed calls and tool-result pairing background.
- [S13, OpenAI Guardrails and approvals](https://developers.openai.com/api/docs/guides/agents/guardrails-approvals). Untrusted tool output and application-enforced guardrails.
- [S15, Anthropic Handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls). Tool-result isolation, schema-discard behaviour and actionable tool failures.
- [S20, OpenTelemetry Handling sensitive data](https://opentelemetry.io/docs/security/handling-sensitive-data). Allowlists and redaction before observability export.
- [S28, PostgreSQL Client Connection Defaults](https://www.postgresql.org/docs/current/runtime-config-client.html). Read-only sessions and statement-timeout background.
- [S29, PostgreSQL GRANT](https://www.postgresql.org/docs/current/sql-grant.html). Database privileges as a backstop for approved views and columns.
