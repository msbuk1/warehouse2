# LLM agent best practices: research note for feature 48

Date: 2026-12-29. Scope: research input for [feature 48](<../../../plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md>) (BYO LLM plumbing and read-only assistant) and `assistant-redesign-spec.md` v6. All sources are primary and accessed 2026-12-29; `[S1]` markers point to the source list with title, URL and version or date. It does not amend feature 48 or the spec. The gap list in §6 is dated research input, not current requirements. Feature 48 records the resolutions.

## 1. LLM application security

The current OWASP list is the **2026 edition**, not 2025: LLM01 Prompt Injection; LLM02 Sensitive Information Disclosure; LLM03 Excessive Agency; LLM04 Supply Chain; LLM05 Data and Model Poisoning; LLM06 Unbounded Consumption; LLM07 Misinformation; LLM08 Hidden Context Exposure; LLM09 Vector and Embedding Weaknesses; LLM10 Improper Output Handling [S1]. The 2025 "System Prompt Leakage" entry was replaced by Hidden Context Exposure [S4]. OWASP's separate Top 10 for Agentic Applications 2026 covers Agent Goal Hijack, Tool Misuse, Identity and Privilege Abuse, Memory and Context Poisoning and Cascading Failures [S5].

Prompt injection is treated as unsolvable at the model layer: models do not separate instructions from data, and indirect injection arrives through tool output, database rows or retrieved content. Defence is architectural: least privilege per operation, policy checks in code, no credentials or state-change capability in the model, human confirmation for privileged actions, strict output schemas validated in code, stripping invisible Unicode, and adaptive red-teaming [S2]. Read-only allowlisted tools remove the state-change leg here. Two channels remain: exfiltration through rendered output (Markdown image URLs, invisible characters) [S2], and injection text stored in database fields or history, which the Agentic list calls memory and context poisoning [S2][S5].

Excessive Agency calls for minimising tools and their functionality, avoiding open-ended tools, strict input schemas validated before use, minimum permissions on the downstream identity, executing tools in the user's security context, mediation in application code, and rate limits or circuit breakers [S3]. Hidden Context Exposure says to assume the system prompt and tool schemas can be extracted: never put secrets or access-control decisions there, and enforce authorisation outside the model [S4]. The per-actor schema summary is a usability aid, not an access control; hidden view or column requests must be refused in code.

Sending business data to a cloud endpoint makes the provider a processor. UK GDPR Article 28 requires a written contract covering documented instructions, confidentiality, security, sub-processors, data-subject rights, assistance, deletion or return, and audits [S10]. Transfers outside the UK need adequacy or safeguards such as the IDTA or Addendum, plus a transfer risk assessment [S11]. ICO AI guidance (updated 15 March 2023, under review after the Data (Use and Access) Act) expects data minimisation at inference, security assessment and retention limits [S9]. NIST AI 600-1 lists data privacy and information security among generative-AI risks and expects pre-deployment testing [S8]. Practical controls are narrow tool results, aggregate-first queries, egress notice and a defined retention period.

## 2. Tool calling and the agent loop

**Schemas.** OpenAI strict mode needs `strict: true`, `additionalProperties: false` and every property in `required`; Chat Completions defaults to non-strict [S12]. Anthropic supports strict tool use, `tool_choice` (auto, any, tool, none) and `disable_parallel_tool_use` [S16]. Vertex AI adds a `VALIDATED` tool mode alongside AUTO, ANY and NONE [S17]. Ollama's OpenAI-compatible `/v1/chat/completions` supports `tools` and streaming but lists `tool_choice` as unsupported [S18]. Feature 48 relies on `tool_choice: auto` and `none` for the forced summary. Implement the summary by omitting `tools` and `tool_choice`; treat Pydantic validation as the real schema gate because strict mode is not portable.

**Streaming.** OpenAI streams tool calls in `choices[].delta.tool_calls[]` with `index`, `id`, `function.name` and `function.arguments` fragments. Assemble by index, execute after the stream finishes, and note that `stream_options.include_usage` adds a final usage chunk that an interrupted stream may omit [S12]. Anthropic sends `input_json_delta` and runs tools only when `stop_reason` is `tool_use`; `max_tokens` means truncation and `schema_enforcement_failed` means discard the calls [S15]. The spec's finish-then-execute loop matches; keep usage optional.

**Parallel and serial calls.** OpenAI `parallel_tool_calls` defaults to true [S12]. Anthropic advises parallel reads and sequential side-effecting calls [S15]. Google requires all function responses together in the original order [S17]. Parallel reads are safe here, yet the spec's loop runs serially and `dedupe_batch` drops duplicate calls. Every assistant tool-call id still needs a result or providers reject the history, so return a duplicate-suppressed result or keep the call. Decide concurrency and a per-batch cap.

**Errors and bounds.** Return every failure as a tool result with an actionable next step and cap retries [S15]. OpenAI says to count each call before running it, set a deadline and maximum call count, stop on limits, refusal or incomplete responses, and tell the caller why [S12]. The status envelope and forced summary fit. Refusal and content-filter finishes need non-retryable handling, and calls from a refused turn must not execute.

**Tool design and untrusted results.** Anthropic's guidance is evaluation-driven development, few consolidated tools, namespacing, token-efficient results and actionable errors [S14]. The five-tool collapse matches this. OpenAI and Anthropic treat tool results as untrusted; Anthropic says to keep them in `tool_result` content, never system prompts or plain user text, with third-party strings JSON-encoded [S13][S15]. In Chat Completions that means role `tool` messages. Replayed history makes a poisoned result persistent across turns.

## 3. Enterprise assistant architecture

**Authorisation.** OWASP says to execute tools in the user's context, enforce policy in code, and keep authorisation independent of hidden context [S3][S4]. Feature 48's permission and location checks belong in query compilation. The built reporting code (`backend/app/domains/reporting/`) has no location-scope handling or per-view/column registry, so spec §5.0 is new work on feature 22's path. The query writer also records statement text and filter values on every run; AST-06 forbids raw tool arguments in logs, so assistant queries need a redacted audit path.

**Read-only database role.** The existing checks for `default_transaction_read_only = on`, `statement_timeout` and a row cap are the right pattern [S28]. PostgreSQL `statement_timeout` aborts slow statements and belongs per session, not globally, and `GRANT SELECT` can cover tables, views or individual columns; owners and superusers bypass these controls [S29]. Use a dedicated role with CONNECT and SELECT on approved reporting views only, a per-session timeout and bounded `work_mem`. Row-level security adds pooled-connection complexity, so view-layer filtering stays the main control.

**Caching.** OWASP treats cache keys as authorisation: do not share authenticated responses by default, include every authorisation dimension, and cache authorisation decisions only with a short TTL and policy version [S7]. A 30-second per-process cache keyed by actor, location scope, permission fingerprint, tool and argument hash works if the fingerprint changes on role or permission edits, nothing crosses workers, and a test covers revocation.

**Logs and audit.** OWASP Logging says never log secrets, tokens or personal data; mask, hash or remove them, and protect log access and retention [S6]. OpenTelemetry security guidance keeps credentials, personal data and request or response bodies out of spans, logs and baggage, with allowlists and redaction before export [S20]. Stored transcripts are a personal-data store, so they need a retention period and a deletion answer that covers backups.

## 4. Reliability, cost and operations

**Retries.** HTTP 429 is defined in RFC 6585 and may carry `Retry-After`, either delay-seconds or an HTTP-date; do not auto-retry non-idempotent methods unless retrying is safe [S21][S22]. Provider calls are safe to retry before any output. Add jitter to backoff [S23], wait at least the `Retry-After` value, cap total wait against the turn deadline, use a circuit breaker for repeated failures, and never retry 400, 401, 403, 404 or 422.

**Budgets.** OWASP LLM06 recommends rate limits, input-size validation, hard non-overridable spending caps and circuit breakers for steps, time and cost [S1]. Feature 48 defaults the daily token budget to 0 (unlimited) and sums provider usage, absent on interrupted streams [S12]. Use a finite default or explicit opt-in, count input tokens, estimate missing usage, and make the counter atomic across concurrent turns.

**Pinning and fallback.** OpenAI gives at least six months' notice for general-availability model retirements [S24]; Anthropic gives at least 60 days [S25]. Pin exact model versions and keep the model snapshot per conversation. Cross-provider fallback changes where business data is sent, so it must be configured and disclosed, never automatic. OpenAI's failover guidance allows failover only when retrying within the deadline is safe, never on 400, 401 or 403, refusals or exhausted quota [S26].

**Observability.** OpenTelemetry GenAI semantic conventions are at Development status in a separate repository, v0.1.0 (21 November 2026). The client inference span uses `gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.request.model` and `gen_ai.usage.input_tokens`/`output_tokens`. Content capture is off by default (`OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT=NO_CONTENT`); message, instruction and tool-call content attributes are sensitive [S19]. Emit counts and timings with matching names, do not bind storage to a Development specification, and never export prompts, tool results or bodies.

**Evals.** Anthropic's guide recommends 20 to 50 real tasks, separate capability and regression suites, code-based graders where possible, human-calibrated model graders, multiple trials (pass@k versus pass^k), grading outcomes rather than tool paths, and reading transcripts [S27]. NIST AI 600-1 expects documented pre-deployment testing and metrics [S8]. Recorded SSE fixtures test plumbing, not answer quality or tool selection. Add a golden question set over seeded data for manual checks of candidate models and prompt changes, and keep prompts and model profiles in git.

## 5. Skills needed

No repo skill covers these areas yet. Recommend five:

1. `llm-agent-security`: OWASP LLM 2026 and Agentic 2026, indirect injection through tool results and database text, output handling (Markdown images, links, invisible Unicode), excessive agency, secrets, redaction and per-tool authorisation review.
2. `llm-provider-sse`: OpenAI-compatible streaming, tool-call delta assembly, usage chunks, `tool_choice` portability across OpenAI, Anthropic, Google and Ollama, retries, jitter, cancellation, typed errors, FastAPI streaming heartbeats, fetch and ReadableStream client, recorded fixtures.
3. `llm-evals`: golden tasks, capability and regression suites, grading, trials, transcript review and model-floor checks. Scope it to offline development checks, not a shipped compare feature.
4. `llm-observability-cost`: OpenTelemetry GenAI naming, token accounting from streams, budget and rate-limit tests, redaction allowlists.
5. `ai-data-protection-uk`: ICO and UK GDPR checklist for cloud egress, Article 28 processor terms, transfer screening, retention and deletion, DPIA screening questions.

A standalone `prompt-injection-defence` skill is worth splitting out of `llm-agent-security` if every prompt or tool pull request should load it.

Roles, likely shared hats in a small team: a security and DPIA reviewer with legal or DPO advice on processor terms and transfers; a backend engineer for the provider client and loop; an evaluation owner (QA or product) for tasks and transcripts; an operations owner for budgets, retention, observability and incidents. Order: security and provider skills before slice 1, evals before documenting a model, data protection review before enabling cloud endpoints.

## 6. Gaps and recommendations for feature 48

1. **`tool_choice` portability.** Ollama lists `tool_choice` as unsupported while §4 relies on `auto` and §5.5 on `none`. Omit `tools` and `tool_choice` on the summary turn and test a server that rejects the field.
2. **Duplicate and parallel tool calls.** OpenAI defaults to parallel calls, and §5.5 dedupes calls while keeping one result, leaving call ids without results. Return a duplicate-suppressed result for dropped calls and decide whether batch reads run concurrently.
3. **Query-writer gap.** Location-scope injection and the per-view and per-column registry do not exist in the built reporting code. Query runs also store statement text and filter values, which AST-06 says must not be logged; choose a redacted audit path.
4. **Refusals and content filters.** §9.3 has no code for provider refusals, content-filter finishes or calls discarded after schema-enforcement failure. Add them as non-retryable and never execute calls from a refused response.
5. **Retry details.** Add jitter, parse `Retry-After` as seconds or HTTP-date, skip retries on 400, 401, 403, 404 and 422, and count retry wait against the turn timeout.
6. **Budget defaults and accounting.** `ASSISTANT_DAILY_TOKEN_BUDGET=0` is unlimited and usage is missing on interrupted streams. Choose a finite default, count input tokens, estimate missing usage, and make the counter atomic.
7. **Egress and provider terms.** Document that business data leaves the box, provider no-training and no-retention terms, an Article 28 processor contract, transfer screening for non-UK endpoints, and DPIA screening. Keep cross-provider fallback out of scope because it changes the recipient.
8. **Retention.** The last-50 rule has no time expiry, and tool content is stored by default. §9 mentions a metadata-only admin setting that slice 2 requirements omit. Decide the retention period, whether metadata-only ships in slice 2, and how backups treat hard deletes.
9. **Injection persistence and rendering.** Replayed conversations carry old tool results and database text. Decide whether old tool results are replayed whole, reduced or excluded. Strip invisible Unicode from tool results at ingest and render, and block remote Markdown images as well as links.
10. **Cache invalidation.** Define the permission fingerprint, test that revocation invalidates cached results, and keep the cache per process and per actor.
11. **Evals versus fixtures.** Recorded fixtures do not cover answer quality or tool selection, and the documented model floor is hand-maintained. Add a 20 to 50 question golden set over seeded data as an offline check.
12. **Observability hygiene.** Keep prompts, tool results and provider bodies out of logs, audit and step traces beyond hashes and counts. Align metric names with OpenTelemetry GenAI but do not depend on its Development schema.

## Sources

- **[S1]** OWASP GenAI Security Project, *OWASP Top 10 for LLM Applications 2026*. 2026. https://genai.owasp.org/top-10-for-llm-applications-2026/
- **[S2]** OWASP, *LLM01:2026 Prompt Injection*. 2026. https://genai.owasp.org/llm2026/llm012026-prompt-injection/
- **[S3]** OWASP, *LLM03:2026 Excessive Agency*. 2026. https://genai.owasp.org/llm2026/llm032026-excessive-agency/
- **[S4]** OWASP, *LLM08:2026 Hidden Context Exposure*. 2026. https://genai.owasp.org/llm2026/llm082026-hidden-context-exposure/
- **[S5]** OWASP, *Top 10 for Agentic Applications 2026*. 2026. https://genai.owasp.org/top-10-for-agentic-applications-2026/
- **[S6]** OWASP Cheat Sheet Series, *Logging Cheat Sheet*. Current. https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html
- **[S7]** OWASP Cheat Sheet Series, *Web Cache Security Cheat Sheet*. Current. https://cheatsheetseries.owasp.org/cheatsheets/Web_Cache_Security_Cheat_Sheet.html
- **[S8]** NIST, *AI 600-1: Artificial Intelligence Risk Management Framework: Generative Artificial Intelligence Profile*. July 2024, page updated 8 April 2026. https://www.nist.gov/publications/artificial-intelligence-risk-management-framework-generative-artificial-intelligence
- **[S9]** Information Commissioner's Office, *Guidance on AI and data protection*. Updated 15 March 2023, under review. https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/artificial-intelligence/guidance-on-ai-and-data-protection/
- **[S10]** Information Commissioner's Office, *What needs to be included in the contract?* Current. https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/accountability-and-governance/contracts-and-liabilities-between-controllers-and-processors-multi/what-needs-to-be-included-in-the-contract/
- **[S11]** Information Commissioner's Office, *International transfers*. Current. https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/international-transfers/
- **[S12]** OpenAI, *Function calling*. Current, accessed 2026-12-29. https://platform.openai.com/docs/guides/function-calling
- **[S13]** OpenAI, *Guardrails and approvals* (agent guide). Current. https://developers.openai.com/api/docs/guides/agents/guardrails-approvals
- **[S14]** Anthropic, *Writing effective tools for agents*, Engineering. 11 September 2025. https://www.anthropic.com/engineering/writing-tools-for-agents
- **[S15]** Anthropic, *Handle tool calls*. Current. https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls
- **[S16]** Anthropic, *Define tools*. Current. https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools
- **[S17]** Google Cloud, *Function calling with Gemini and Vertex AI* (function calling reference). Current. https://cloud.google.com/vertex-ai/generative-ai/docs/model-reference/function-calling
- **[S18]** Ollama, *OpenAI compatibility*. Current. https://docs.ollama.com/api/openai-compatibility
- **[S19]** OpenTelemetry, *GenAI semantic conventions* README. Status Development; release v0.1.0, 21 November 2026. https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/README.md
- **[S20]** OpenTelemetry, *Handling sensitive data*. Current. https://opentelemetry.io/docs/security/handling-sensitive-data
- **[S21]** IETF, *RFC 6585: Additional HTTP Status Codes*, section 4. April 2012. https://www.rfc-editor.org/rfc/rfc6585.html#section-4
- **[S22]** IETF, *RFC 9110: HTTP Semantics*, section 10.2.3. June 2022. https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3
- **[S23]** AWS Architecture Blog, *Exponential Backoff and Jitter*. 4 March 2015, updated May 2023. https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/
- **[S24]** OpenAI, *Deprecations*. Current. https://developers.openai.com/api/docs/deprecations
- **[S25]** Anthropic, *Model deprecations*. Current. https://platform.claude.com/docs/en/about-claude/model-deprecations
- **[S26]** OpenAI, *Designing failover across OpenAI model providers*. 10 November 2026. https://developers.openai.com/blog/designing-failover-across-openai-model-providers
- **[S27]** Anthropic, *Demystifying evals for AI agents*, Engineering. 9 January 2026. https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
- **[S28]** PostgreSQL 19 Documentation, *19.11 Client Connection Defaults*. PostgreSQL 19, 2026. https://www.postgresql.org/docs/current/runtime-config-client.html
- **[S29]** PostgreSQL 19 Documentation, *GRANT*. PostgreSQL 19, 2026. https://www.postgresql.org/docs/current/sql-grant.html
