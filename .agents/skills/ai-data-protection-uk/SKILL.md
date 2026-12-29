---
name: ai-data-protection-uk
description: UK GDPR and data-protection engineering for AI and LLM features. Use for cloud data egress, processors and Article 28 contracts, international transfers and transfer risk assessments, DPIA screening, retention and deletion, or backup and restore privacy.
---

# AI data protection for UK features

Apply this skill when designing, building or reviewing an AI feature that processes business or personal data. It supports the controller's privacy process; it does not replace legal advice. A legal or DPO reviewer must decide controller and processor roles, contract sufficiency, transfer lawfulness and DPIA outcomes. Record their decisions rather than inferring them.

## Read the project contract

For Warehouse 2 feature 48, read these before proposing controls:

- `plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md`.
- `docs/00-domain/ERP_DOMAIN_MODEL.md`, especially AST-01, AST-02, AST-06 to AST-09, AST-11 to AST-13 and X-24.
- `docs/adr/0055-read-only-assistant-and-provider-boundary.md`.
- `docs/03-integrations/chatbot/llm-agent-best-practices.md` for background sources only. Feature 48 and the canonical rules decide the required behaviour.

Use `references/cloud-egress-checklist.md` for a provider launch or material change. Copy it into the change or release evidence pack so the template remains reusable.

## Release rule

A review is complete only when every applicable checklist row has a result and either evidence or an explicit open blocker with an owner and next action. An open blocker is a valid review outcome, not approval to enable.

Keep a cloud provider disabled until every applicable release gate passes and the accountable legal, DPO and business decisions are recorded. Local/private-only releases may mark cloud contract and transfer rows not applicable only after the data-flow evidence supports that scope. Never enable first and backfill the review.

## Engineering workflow

### 1. Map the processing

Record the provider legal entity, endpoint, model, purpose, environments, processing and storage locations, support access and subprocessors. Inventory prompts, `assistant_context`, page context, permitted history, tool arguments, current tool results and retrieved ERP data. Identify likely personal data and business-confidential data without assuming either is absent.

Trace Test connection, streaming, retries, forced summaries and any proposed fallback. Include provider-held copies, transcripts, audit, idempotency records, usage counters, logs and snapshots. The step is done when every provider call and stored copy has a destination, purpose and retention owner.

### 2. Minimise what leaves and what persists

Send only fields needed for the question. Prefer aggregates, apply existing domain, finance and location permissions, and keep view, column, row and result-size limits narrow. Return the smallest useful tool result with explicit truncation. Keep secrets and unrelated records out of prompts and tools.

Later model prompts contain past user messages and final assistant answers only. Omit old assistant tool calls and old tool results together. Minimising a result at source does not change AST-08's requirement to retain the authorised full transcript until deletion or expiry.

The step is done when schemas, code and tests demonstrate the field limits, permissions, result caps and history selection.

### 3. Label the endpoint and disclose egress

Derive the Settings label from the validated server configuration and real routing. Distinguish `Local/private endpoint` from `Cloud endpoint` honestly. HTTPS, a private tenancy or a UK sales entity does not by itself prove local processing or remove a transfer question.

For cloud use, give administrators and users a plain notice that prompts, assistant context, page context, permitted history and ERP tool results leave the installation for the configured provider. Identify the recipient or give a direct way to identify it. Keep the notice aligned with the actual request payload.

Test AST-01 as a privacy control: when disabled or unconfigured, the panel is hidden, endpoints return `NOT_CONFIGURED`, and no provider call or data transfer occurs. A new provider or cross-provider fallback is a new recipient and needs another review.

### 4. Review provider terms and transfers

Use the checklist's Article 28 rows to obtain and review the actual contract, documented instructions, confidentiality, security, subprocessor controls, data-subject assistance, deletion or return, and audit rights. Record the document version, date, legal entity and evidence location.

Where available, obtain no-training and no-retention or shortest-retention terms and settings. Record exclusions such as abuse monitoring or legal holds. A console toggle or marketing page alone is not contractual evidence. Legal or DPO review must resolve gaps before cloud enablement.

Map provider, subprocessor and remote-access locations. The legal or DPO reviewer records whether a restricted transfer occurs and the applicable UK adequacy route or safeguard, such as the IDTA or Addendum. Obtain the transfer risk assessment and any supplementary measures where required. Do not declare adequacy, select a safeguard or clear a transfer yourself.

### 5. Screen the DPIA question

Screen before cloud enablement and after material changes to provider, data, tools, scale or purpose. Cover the processing purpose and necessity, data subjects and categories, volume, retention, profiling or automated decisions, innovative AI use, special-category data, monitoring, vulnerable people, data matching and possible harm.

Give the legal or DPO reviewer the data map, provider evidence, risks and controls. Record either their reasoned decision that a DPIA is not required or the reference and outcome of the DPIA they own. Leave unresolved high risk as a blocker and escalate it; never invent a screening or DPIA outcome.

### 6. Implement retention, deletion and content-free records

AST-08 requires server-held, owner-scoped full transcripts containing prompts, answers, tool calls and tool results. There is no metadata-only transcript mode. Transcript content stays out of audit and application logs.

Apply both retention limits per user: keep the last 50 conversations and expire by age, with a default of 90 days. The environment setting `0` disables age expiry only; it does not disable the last-50 limit. Test the boundary where both limits apply.

Owner deletion and retention purges hard-delete transcript content while metadata-only audit records remain. Prove that one owner cannot read or delete another owner's transcript. Platform idempotency records contain turn metadata only, never prompt, answer or tool content. Usage counters and reservations contain no prompt, argument, result or provider-body content.

### 7. Prove snapshot and restore privacy

Inspect the real `scripts/refresh-local-db.ps1` snapshot function. Feature 48 requires both `pg_dump` argument lists to include and document:

```text
--exclude-table-data=public.assistant_conversation
--exclude-table-data=public.assistant_message
```

Run the feature's dump/restore test against a dedicated test database, never the development database. Evidence must show that assistant table definitions and audit metadata survive, assistant conversation and message rows do not, and the restored system has no assistant history.

This is evidence for the existing local refresh snapshot only. Feature 48 explicitly has no general backup runbook. Do not invent one or claim unverified production backup coverage. Record any older snapshots or provider-held copies that need separate erasure handling instead of claiming that a hard delete has removed them.

### 8. Close the evidence pack

Complete the checklist with source links, contract versions, test names and results, screenshots where useful, owners and review dates. Redact secrets and avoid placing live personal data in the evidence pack. List every unchecked item as an open blocker.

Re-run the relevant review when the provider, model endpoint, subprocessors, locations, payload fields, tools, permissions, retention or snapshot behaviour changes. Report the release as local/private-only, blocked, or ready for the accountable cloud-enablement decision. Do not report legal compliance as an engineering test result.
