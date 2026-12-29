---
name: llm-agent-security
description: Use when designing, implementing, testing or reviewing LLM, agent or tool security, including prompt injection, untrusted tool, database or history content, output rendering, secrets and redaction, and per-tool authorisation. Applies to assistant trust boundaries, provider configuration, tools, transcripts, logs, audit and backups.
---

# LLM agent security

Apply this workflow to security design, implementation and review. Keep changes inside the approved feature scope and use the project's existing tools and test commands.

Read the sources of truth before making decisions:

- [AST-01…AST-13](../../../docs/00-domain/ERP_DOMAIN_MODEL.md#27-read-only-ai-assistant), the canonical assistant rules.
- [Feature 48 specification](<../../../plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md>), the detailed contract.
- [ADR-0055](../../../docs/adr/0055-read-only-assistant-and-provider-boundary.md), the architectural boundary.
- [Security research note](../../../docs/03-integrations/chatbot/llm-agent-best-practices.md), background accessed on 2026-12-29, not a second requirements source.

Use [the review checklist](references/review-checklist.md) to plan implementation evidence and to conduct every real security review. The canonical documents prevail over these summaries.

## Workflow

### 1. Map trust boundaries

1. Inspect the proposed change and trace actor input, page context, prompt assembly, provider traffic, tool dispatch, database reads, stored history, rendering, logs, audit, idempotency and backups.
2. Record each trust-boundary crossing with its implementation owner and planned test. Include data returned from tools and the database, not only requests entering them.
3. Write the fixed instruction hierarchy into the design. Keep the fixed system policy above editable `assistant_context` and user requests. Derive roles, permissions, location scope and page context on the server.
4. Treat prompts and tool schemas as visible to the model. Keep secrets and access-control enforcement in server code.

Done when every crossing has a named code path, an explicit trust classification and a planned AST-mapped test.

### 2. Constrain every tool

1. Keep the registry at exactly `run_report_query`, `search_all` and `get_record`. All three are read-only; add no helper or write capability.
2. Validate strict arguments before dispatch. Execute as the authenticated actor with `assistant:use`, then apply the tool's existing domain view scopes. Check direct calls as well as model-initiated calls.
3. Accept only the shared structured builder for `run_report_query`. The model never supplies SQL. Compile and execute through the separate assistant path under the reporting read-only role, with the canonical caps and timeout.
4. Apply the view and column registry, existing domain view scopes and `assistant:finance:view` for financial columns. Omit unauthorised items from the model schema and reject them again at execution.
5. Inject the actor's location predicates on the server. Apply equivalent record and location checks to `search_all` and `get_record`.

Done when each registered tool has an authorisation path, a denied-call path and tests for direct attempts to exceed scope.

### 3. Protect provider configuration and secrets

1. Keep provider configuration environment-only and the provider URL server-owned. Reject client or user URL overrides and disable redirects.
2. Require HTTPS and a key for public and other non-private endpoints. Permit keyless HTTP only for loopback or private-network endpoints.
3. Hold keys in `SecretStr`, return only the approved masked representation and redact keys, authorisation headers and provider bodies from errors, logs and audit.
4. Bound provider responses and current tool results. Preserve explicit truncation markers and the feature's turn limits.

Done when hostile URL cases fail before network activity and secret canaries are absent from every response, log and audit sink.

### 4. Isolate untrusted content and render safely

1. Put tool results, database text and replayed history in the specified labelled data envelopes. Keep their content out of fixed instructions and never let it grant permission or change scope.
2. Strip invisible Unicode at the untrusted-content boundary and again where rendering requires it.
3. Exclude old assistant tool calls and old tool results together from later prompts. Retain them only in owner-scoped transcript storage. Keep every current-turn call/result pair intact.
4. Block raw HTML and remote Markdown images. Render only sanitised links allowed by the feature contract; turn other targets into plain text.

Done when poisoned content remains data, cannot trigger a tool or widen scope, and cannot create an active or remote-rendering output element.

### 5. Fail closed without executing discarded work

1. Validate tool names and schemas before execution. On refusal, content-filter finish or schema-validation discard, return the specified non-retryable outcome and execute no tool from that turn.
2. Preserve tool-call/result pairing when calls are deduplicated or dropped. A synthetic result must not cause another execution.
3. Return plain errors without raw headers, keys, provider bodies or stack traces.

Done when adversarial provider fixtures prove zero tool executions and zero secret disclosure for every discarded outcome.

### 6. Separate content from operational records

1. Keep full transcripts owner-scoped, with the canonical retention, hard-delete and history-selection behaviour.
2. Keep logs and audit to allowed metadata and hashes. Exclude prompts, answers, result rows, SQL, bound values, tool arguments, tool results and provider bodies.
3. Keep usage and idempotency records content-free. Replays must not repeat provider calls, tool execution or charges.
4. Preserve assistant table definitions and audit metadata in backups while excluding conversation and message content. Restores start without assistant history.

Done when content canaries appear only in permitted owner transcript storage and disappear from restored history as specified.

### 7. Build the attack test set

1. Name tests with the relevant stable AST IDs. Use recorded provider fixtures rather than live models in CI.
2. Add poisoned database, tool-result and replayed-history fixtures. Include a payload saved in one turn and attacked again in a later turn to cover persistent injection.
3. Run the permission and location matrix: missing `assistant:use`, missing domain scope, finance allowed and denied, location allowed and denied, hidden direct requests and model filters that attempt to widen location scope.
4. Exercise refusal, schema discard, raw HTML, remote images, unsafe links, invisible Unicode, secret canaries, owner isolation, metadata-only records and backup restore boundaries.
5. Run the project's affected-area tests and security invariants. Record any test that could not run and why.

Done when every affected AST rule has executable evidence and every attack case asserts both the security outcome and the absence of forbidden side effects.

### 8. Review and report

1. Work through every item in `references/review-checklist.md` against the real code and tests, not the design alone.
2. For each item, record an actual `path:line` implementation location, an actual `path::test_name` test location, a verdict and concise evidence. Inspect the test body to confirm that it asserts the control.
3. Report failures by AST ID with impact, evidence and the smallest scope-conforming fix. Missing code or a missing test is a failed or incomplete check, never a pass.
4. Finish a real review only when every checklist item has both locations and a verdict. Do not sign off while any location is blank or any failure remains unreported.
