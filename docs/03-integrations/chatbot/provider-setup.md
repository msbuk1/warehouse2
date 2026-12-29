# BYO LLM provider setup

**Status:** Active guide for feature 48 slice 1 (2026-12-29).
[Feature 48](<../../../plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md>)
and the [canonical AST rules](../../00-domain/ERP_DOMAIN_MODEL.md#27-read-only-ai-assistant)
win every conflict with this file.

Warehouse 2 ships no model, no weights and no subscription. The installation owner
connects a model they choose and pay for. One OpenAI-compatible client covers both
cloud and local models ([ADR-0055](../../adr/0055-read-only-assistant-and-provider-boundary.md)):
Warehouse 2 builds `POST {base_url}/chat/completions` from the base URL you configure.

The assistant is off by default. Until you set the environment variables below and
enable it, the panel is hidden, endpoints return `NOT_CONFIGURED` and nothing is sent
to any provider (AST-01). All provider settings are environment variables for v1.
Put them in the server environment or the untracked `.env` file, never in the
repository.

## Cloud setup: OpenRouter and OpenCode

Start here. Both gateways are documented cloud routes, and both speak the API
Warehouse 2 uses. They differ only in where you get the key and the model ID.

### OpenRouter

1. Create an account at `openrouter.ai`, open the Keys page and create an API key.
   Set a spend limit on the key.
2. Use base URL `https://openrouter.ai/api/v1`.
3. Set `WAREHOUSE2_ASSISTANT_MODEL` to the model's catalogue ID exactly as OpenRouter
   shows it. IDs look like `vendor/model-name`.
4. Put the key in `WAREHOUSE2_ASSISTANT_API_KEY`, enable the assistant and run Test
   connection in Settings.

### OpenCode

1. Sign in to the OpenCode console, add billing and create an API key.
2. Use base URL `https://opencode.ai/zen/v1`. The gateway's own docs page lists the
   current base URL if that call fails.
3. Set `WAREHOUSE2_ASSISTANT_MODEL` to the model's catalogue ID from the gateway
   catalogue.
4. Put the key in `WAREHOUSE2_ASSISTANT_API_KEY`, enable the assistant and run Test
   connection in Settings.

The key lives only in the environment. Settings shows a masked key, and the key never
appears in responses, logs or audit records. For either gateway, pick one of the
recommended models below rather than whatever is cheapest that day.

## Local setup: Ollama on loopback

For owners who want nothing to leave the machine or who have no connectivity.

1. Install Ollama and pull a documented model at or above the local floor, for
   example Qwen3.5 9B. Use the tag the Ollama library shows for the model you chose.
2. Use base URL `http://localhost:11434/v1`. No key is needed. Keyless HTTP is
   accepted on loopback and private-network endpoints (AST-02).
3. Set `WAREHOUSE2_ASSISTANT_TOOL_CHOICE=unsupported`. Ollama's OpenAI-compatible
   endpoint lists `tool_choice` as unsupported, so Warehouse 2 omits the field
   entirely. Forced-summary turns omit both `tools` and `tool_choice` and instruct
   the model to answer without tools.
4. Enable the assistant and run Test connection. It proves the chosen `tool_choice`
   path as well as reachability and authentication.

If Ollama runs on another machine, use its private-network address. Keyless HTTP is
only accepted for loopback and private networks. Anything public needs HTTPS and a
key, same as a cloud endpoint. Settings labels this configuration
`Local/private endpoint`.

## Documented models

A cheap cloud model is still the recommended route.

| Route | Recommendation |
|---|---|
| Cloud (recommended) | DeepSeek V4.1 Flash or Muse Ember 1.1, through OpenCode or OpenRouter |
| Local minimum | Qwen3.5 9B |
| Local alternative | Gemma 4 12B |
| Local recommended, needs a ~24GB card | LFM2.5-24B-A2B or Qwen 35B-A3B class |
| Not recommended | Anything under 9B dense-equivalent, including 1–2B-class models |

Small models should not be used. A model that needs the recovery ladder to answer a
stock question is the wrong model. The ladder stays as belt-and-braces for occasional
non-compliance from a capable model. Only documented models are recommended;
other models may work but carry no promise. A model joins this list only after the
feature's offline golden run passes against it, so treat the list as maintained, not
as marketing.

The table carries caveats. The LFM benchmarks are largely Liquid AI's own,
and LFM models carry a custom licence rather than Apache 2.0, so check the terms
before any redistribution. Warehouse 2 itself ships no weights. At the 9B floor,
single-turn tool calls are solid and multi-step chains wobble compared with the
recommended cloud models. The benchmark evidence behind every row is in
[`assistant-redesign-spec.md`](assistant-redesign-spec.md) §4.

## What leaves the installation

With a cloud provider, these leave the installation and go to the configured
provider:

- prompts, meaning the questions users type;
- the per-user assistant context saved on the profile;
- page context for the page the user is on;
- permitted history, meaning past user messages and final assistant answers only.
  Old tool calls and their results are omitted together (AST-08);
- ERP tool arguments and tool results from the current turn, capped and
  permission-filtered before they are sent.

The provider processes that content under its own terms. With a local or
private-network endpoint, the same content stays on that network.

Settings shows the endpoint label derived from the validated server configuration and
real routing: `Local/private endpoint` or `Cloud endpoint`. HTTPS alone, a private
tenancy or a UK sales entity does not make an endpoint local. When the assistant is
disabled or unconfigured, no provider call happens and no data transfers at all
(AST-01). Administrators and users see a plain notice naming the categories above and
the recipient.

Before enabling or materially changing a cloud provider, copy the
[cloud egress and privacy release checklist](../../../.agents/skills/ai-data-protection-uk/references/cloud-egress-checklist.md)
into the release evidence pack and complete every applicable row with evidence or an
owned open blocker. A `Fail` or open blocker keeps the cloud provider disabled. The
checklist supports an engineering review. It is not legal advice, and nothing here
claims data-protection compliance. Contract, transfer and DPIA decisions belong to
the accountable legal or DPO reviewer. Changing provider or model is a new recipient
and needs another review.

## Backups exclude assistant transcripts

Backups keep the assistant table definitions and audit metadata but exclude
conversation and message content, and a restore starts with no assistant history
(AST-13). Losing that history after a restore is deliberate.

The concrete mechanism is the local refresh snapshot:
[`scripts/refresh-local-db.ps1`](../../../scripts/refresh-local-db.ps1) passes
`--exclude-table-data=public.assistant_conversation` and
`--exclude-table-data=public.assistant_message` to both of its `pg_dump` argument
lists, with the flags documented beside the snapshot command. This covers that local
snapshot only. There is no general backup runbook and none is promised. Any other
snapshot or provider-held copy needs separate handling; record it in the evidence
pack instead of assuming a delete removed it.

## Configuration reference

Every provider setting is a `WAREHOUSE2_ASSISTANT_*` environment variable. There is
no database override in v1, so switching providers is a configuration change.

| Variable | Purpose | Default |
|---|---|---|
| `WAREHOUSE2_ASSISTANT_ENABLED` | Master switch. Off means no provider call and no panel | `false` |
| `WAREHOUSE2_ASSISTANT_BASE_URL` | OpenAI-compatible base URL. Warehouse 2 appends `/chat/completions` | unset, required when enabled |
| `WAREHOUSE2_ASSISTANT_API_KEY` | Provider key, held as a secret and never returned or logged. Required for public and other non-private endpoints | unset |
| `WAREHOUSE2_ASSISTANT_MODEL` | Model ID exactly as the provider's catalogue shows it | unset, required when enabled |
| `WAREHOUSE2_ASSISTANT_TOOL_CHOICE` | Whether the `tool_choice` field is sent, and with what value: `auto`, `none` or `unsupported`. Ollama needs `unsupported` | `auto` |
| `WAREHOUSE2_ASSISTANT_MAX_TOOL_ITERATIONS` | Loop bound for tool calls in one turn. Validator range 1–20 | `8` |
| `WAREHOUSE2_ASSISTANT_REQUEST_TIMEOUT_SECONDS` | Whole-turn deadline in seconds. Validator range 10–600 | `120` |
| `WAREHOUSE2_ASSISTANT_RATE_LIMIT_PER_MINUTE` | Per-user provider calls per minute, including internal retries. Breaches return `RATE_LIMITED` | `15` |
| `WAREHOUSE2_ASSISTANT_DAILY_TOKEN_BUDGET` | Per-user daily token cap. `0` means unlimited | `0` |
| `WAREHOUSE2_ASSISTANT_COMPANY_DAILY_TOKEN_BUDGET` | Company-wide daily token cap. `0` means unlimited | `0` |
| `WAREHOUSE2_ASSISTANT_CONVERSATION_RETENTION_DAYS` | Age expiry for conversations. `0` disables age expiry only; the last-50-conversations limit per user always applies | `90` |

Every provider call, Test connection included, reserves rate and token capacity
against both budgets before it runs (AST-11). Retention applies both limits together:
the last 50 conversations per user and the age limit (AST-08).

AST-02 sets the safety rule for the URL and key. Public and other non-private
endpoints require HTTPS and a key. Keyless HTTP is accepted only on loopback or
private networks. The provider URL comes only from this environment configuration.
Warehouse 2 never accepts a provider URL from the client, a page or a tool argument.
It disables redirects and bounds response sizes.

## Check the setup

Settings shows the active source (env), the masked key, the model, the endpoint label
and a Test connection button. Test connection and the provider view need
`assistant:admin`, an administrator account and verified MFA. Test connection checks
reachability, authentication, tool calling and the forced-summary path, and proves
whichever `tool_choice` path you configured. Unconfigured returns `NOT_CONFIGURED`.
