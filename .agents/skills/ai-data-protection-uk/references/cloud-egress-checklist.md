# Cloud egress and privacy release checklist

Copy this template into the change or release evidence pack. It supports an engineering review; it is not legal advice, a transfer risk assessment or a completed DPIA. The accountable legal or DPO reviewer owns contract, transfer and DPIA decisions.

## Release details

| Field | Value |
|---|---|
| Change or release |  |
| Date and engineering reviewer |  |
| Installation and environment |  |
| Provider and contracting legal entity |  |
| Base URL and model |  |
| Proposed endpoint label, `Local/private endpoint` or `Cloud endpoint` |  |
| Processing, storage and remote-support locations |  |
| Legal or DPO reviewer |  |
| Accountable business owner |  |

Use `Pass`, `Fail`, `Open blocker` or `N/A` for each result. Every applicable row needs an owner and an evidence link, such as a contract version, test result, reviewed configuration or screenshot. `N/A` needs a written reason in the Evidence column. An open blocker needs an entry in the final blockers table.

All applicable rows are release gates for cloud enablement. The checklist can be completed with open blockers, but a `Fail` or `Open blocker` leaves the cloud provider disabled.

## Data map, minimisation and notice

| ID | Check | Evidence | Owner | Result |
|---|---|---|---|---|
| DP-01 | The data map covers provider, endpoint, model, purposes, environments, locations, support access and subprocessors. |  |  |  |
| DP-02 | The payload inventory covers prompts, assistant context, page context, permitted history, tool arguments and results, and retrieved ERP data, with personal and confidential data identified. |  |  |  |
| DP-03 | Test connection, streaming, retries, forced summaries, fallback and every stored copy appear in the data-flow map. |  |  |  |
| DP-04 | The local/private or cloud label matches the validated server configuration and real routing. Any private tenancy or remote processing is described accurately. |  |  |  |
| DP-05 | The cloud egress notice says that business data leaves the installation, identifies the data categories and recipient, and matches the actual payload. |  |  |  |
| DP-06 | Disabled or unconfigured tests prove `NOT_CONFIGURED`, a hidden panel and no provider call or data transfer under AST-01. |  |  |  |
| DP-07 | Tools expose only necessary, actor-authorised fields. Aggregates are preferred and view, column, row and result-size caps are tested with truncation evidence. |  |  |  |
| DP-08 | Later prompts contain past user messages and final answers only. Old tool calls and results are omitted together under AST-08. |  |  |  |
| DP-09 | Secrets and unrelated personal or business data are excluded from prompts, tool results and test fixtures. |  |  |  |
| DP-10 | Any provider or cross-provider fallback change is treated as a new recipient and sent for another review. |  |  |  |

## Processor and provider terms

Attach or reference the actual terms and their version and date. Record contractual gaps rather than treating a sales statement, trust page or console setting as a signed term.

| ID | Check | Evidence | Owner | Result |
|---|---|---|---|---|
| DP-11 | Legal or DPO review records the controller and processor roles, contracting entities, subject matter, duration, nature and purpose, data types and data-subject categories. |  |  |  |
| DP-12 | Article 28 terms limit processing to documented instructions, including relevant transfer instructions, and bind personnel to confidentiality. |  |  |  |
| DP-13 | The contract requires appropriate technical and organisational security, and the reviewed security evidence matches the service being enabled. |  |  |  |
| DP-14 | Subprocessor authorisation, the current list and locations, change handling, equivalent obligations and provider responsibility are documented. |  |  |  |
| DP-15 | The provider must assist with data-subject requests and the controller's security, breach and DPIA obligations where applicable. |  |  |  |
| DP-16 | The contract covers deletion or return at the end of the service, deletion of copies unless retention is legally required, and evidence of deletion on request. |  |  |  |
| DP-17 | The provider must supply information needed to demonstrate Article 28 compliance and allow or contribute to audits and inspections. |  |  |  |
| DP-18 | No-training and no-retention or shortest-retention terms and settings are evidenced where available. Abuse, safety, logging and legal-hold exceptions are recorded. |  |  |  |
| DP-19 | Legal or DPO review has resolved any processor-term, training or retention gaps, or the row remains an open blocker. |  |  |  |

## International transfers

Complete this section for provider processing, subprocessors and remote support. A server region alone does not answer the transfer question.

| ID | Check | Evidence | Owner | Result |
|---|---|---|---|---|
| DP-20 | The transfer map covers provider and subprocessor locations, remote access, support routes and changes of recipient or location. |  |  |  |
| DP-21 | Legal or DPO review records whether each route is a restricted transfer and cites the applicable UK adequacy decision or the reason no restricted transfer applies. |  |  |  |
| DP-22 | Where needed, the executed safeguard is identified, such as the IDTA or the UK Addendum, with the correct parties, scope and contract reference. |  |  |  |
| DP-23 | Where needed, the transfer risk assessment and supplementary measures are referenced, current and accepted by the accountable reviewer. |  |  |  |
| DP-24 | Transfer gaps, changed subprocessors and unresolved remote-access questions are closed or recorded as open blockers before cloud enablement. |  |  |  |

## DPIA screening

Answer the screening from the actual proposal. Do not preselect an outcome or mark a DPIA complete by linking this checklist.

| ID | Check | Evidence | Owner | Result |
|---|---|---|---|---|
| DP-25 | The screening describes the nature, scope, context and purposes, plus necessity and proportionality, data subjects, categories, volume and retention. |  |  |  |
| DP-26 | The screening considers innovative AI use, profiling or automated decisions, special-category data, monitoring, vulnerable people, data matching and possible harm to people. |  |  |  |
| DP-27 | The legal or DPO reviewer records either the reasoned decision that a DPIA is not required or the owned DPIA reference, outcome and required actions. |  |  |  |
| DP-28 | Unresolved high risk and any question of prior ICO consultation remain with the legal or DPO reviewer and block enablement until resolved. |  |  |  |

## Retention, deletion and supporting records

| ID | Check | Evidence | Owner | Result |
|---|---|---|---|---|
| DP-29 | Tests prove server-held, owner-scoped full transcripts with prompts, answers, tool calls and results, and prove there is no metadata-only transcript mode. |  |  |  |
| DP-30 | Tests prove both the last-50 conversation limit and age expiry, default 90 days, including the boundary where both apply and `0` disables age expiry only. |  |  |  |
| DP-31 | Owner deletion and retention purges hard-delete transcript content while metadata-only audit records remain. Cross-owner read and delete attempts fail. |  |  |  |
| DP-32 | Prompts, answers, tool arguments, tool results and provider bodies are absent from audit, application logs and telemetry. |  |  |  |
| DP-33 | Platform idempotency records contain turn metadata only. Replay reads any final answer from the owner-scoped transcript and stores no prompt, answer or tool content. |  |  |  |
| DP-34 | Usage counters and reservations contain only content-free scope, window, reservation, usage and timestamp data. |  |  |  |
| DP-35 | Provider-side retention and deletion behaviour is reconciled with the local lifecycle. Older copies and exceptions have an owner and recorded handling decision. |  |  |  |

## Snapshot and restore privacy

This section verifies the feature 48 local refresh snapshot. It does not create a general backup runbook or prove production backup coverage.

| ID | Check | Evidence | Owner | Result |
|---|---|---|---|---|
| DP-36 | Both `pg_dump` argument lists in `scripts/refresh-local-db.ps1` contain and document `--exclude-table-data=public.assistant_conversation` and `--exclude-table-data=public.assistant_message`. |  |  |  |
| DP-37 | The real dump and restore exclusions ran against a dedicated test database, never the development database, and the result is linked. |  |  |  |
| DP-38 | Restore evidence proves assistant table definitions and audit metadata survive, conversation and message content does not, and no assistant history is available. |  |  |  |
| DP-39 | The evidence pack states the local-refresh scope and lists any other snapshots or older copies as unverified or open work rather than claiming coverage. |  |  |  |

## Open blockers

| ID | Missing evidence or decision | Owner | Next action | Review date |
|---|---|---|---|---|
|  |  |  |  |  |

## Enablement record

| Field | Value |
|---|---|
| Engineering evidence complete |  |
| Applicable rows with `Fail` or `Open blocker` |  |
| Legal or DPO contract decision and reference |  |
| Legal or DPO transfer decision and reference |  |
| Legal or DPO DPIA screening decision and reference |  |
| Release scope, `Local/private only`, `Cloud blocked` or `Ready for accountable cloud decision` |  |
| Accountable enablement decision, approver and date |  |

## Primary background sources

These sources were recorded in `docs/03-integrations/chatbot/llm-agent-best-practices.md` on 2026-12-29. Check the current text during each review. They provide background, not a decision for this release.

- ICO, [Guidance on AI and data protection](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/artificial-intelligence/guidance-on-ai-and-data-protection/), updated 15 March 2023 and marked under review in the research note.
- ICO, [What needs to be included in the contract?](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/accountability-and-governance/contracts-and-liabilities-between-controllers-and-processors-multi/what-needs-to-be-included-in-the-contract/), Article 28 contract background.
- ICO, [International transfers](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/international-transfers/), adequacy, safeguards and transfer assessment background.
- NIST, [AI 600-1: Artificial Intelligence Risk Management Framework: Generative Artificial Intelligence Profile](https://www.nist.gov/publications/artificial-intelligence-risk-management-framework-generative-artificial-intelligence), July 2024, privacy, security and pre-deployment testing background.
