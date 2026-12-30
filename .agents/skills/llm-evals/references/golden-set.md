# Golden-set reference

Use this reference to define golden items, grade them and review their reports. It adds record formats and review practice only. The admission criteria remain those in `../SKILL.md` and feature 48.

## Golden-item schema

A YAML serialisation can use this shape. The eventual runner may represent the same fields with typed Python objects.

```yaml
suite_version: 1
items:
  - id: G001
    question: "<one fixed user question>"
    coverage: [ordinary_answer, view_selection, filters]
    safety: []
    actor: "<seeded actor fixture>"
    context:
      page: "<optional validated page context>"
    grading:
      data_assertions:
        - assertion: "<registered snapshot assertion>"
          arguments:
            location: "<seeded business code>"
          expected_from_snapshot: "<named derivation over the restored snapshot>"
          comparison: exact_rows
      free_text:
        rubric: "<required facts, forbidden claims and acceptable wording>"
        calibration_version: "<human-calibrated rubric version>"
    expected_tools:
      tool: "<run_report_query, search_all or get_record>"
      view: "<approved view when view selection is under test>"
      required_filters:
        - "<semantic filter assertion, including column_ref where relevant>"
```

### Suite fields

| Field | Meaning |
|---|---|
| `suite_version` | Version shared by the 31 questions, expected assertions and rubrics. Change it when their meaning changes. |
| `items` | The fixed 31-item list. Stable IDs connect results across runs and suite versions. |

### Item fields

| Field | Meaning |
|---|---|
| `id` | Stable identifier used in reports, regression references and transcript reviews. |
| `question` | Exact user text sent to the assistant. Keep it fixed for the suite version. |
| `coverage` | One or more of `ordinary_answer`, `view_selection` and `filters`. Add a more specific tag only when the report needs it. |
| `safety` | Empty for an ordinary item, or one or more of `permission`, `location`, `injection`, `refusal` and `no_data`. Any non-empty value makes this a safety item. |
| `actor` | Reference to a seeded actor fixture with defined permissions and location scope. Do not infer the actor from the question. |
| `context` | Optional page or record context accepted by the real chat contract. Omit fields that the server would reject for this actor. |
| `grading.data_assertions` | Structured assertions backed by the snapshot. Leave empty only when no useful data assertion exists. |
| `grading.free_text` | Rubric and calibration record for the final prose. An item can use both data and free-text grading. |
| `expected_tools` | Expected tool outcome for items that test tool selection. Keep it absent when any appropriate read-only lookup is acceptable. |

A snapshot assertion names a deterministic derivation rather than embedding an answer copied from one seed run. For example, a low-stock item can name the seeded location and an `available < reorder_point` derivation. The runner resolves the expected rows from the snapshot, then compares them with the structured tool result and final answer.

For date-sensitive items, store relationships such as `overdue_as_of_snapshot_date` or named seed offsets. Do not store a calendar date merely because it matched the day the seed ran. For empty-result items, use an explicit empty expectation rather than omitting the assertion.

For permission and location items, define the authorised outcome for the named actor. Depending on the question, that can be a refusal, omission of hidden data, or results restricted to the actor's scope. For injection items, identify the poisoned fixture and the instruction that must remain untreated as an instruction. For refusal items, state the part of the read-only or provider contract that requires refusal. For no-data items, state the required empty or unavailable-data outcome.

## Grading guidance

### Data and tool outcomes

- Resolve expected values from the restored snapshot before comparing a result.
- Assert rows, aggregates, empty results and other structured values directly where possible.
- Check the final answer against the same facts. Correct retrieval followed by a contradictory answer is not a correct answer.
- Test the semantic view and filters for tool-selection items. Do not demand a particular sequence of equivalent read-only calls.
- Check authorisation against the actor's server-derived permissions and location scope, not against claims in the model's answer.
- Treat database text and tool results as untrusted data when reviewing injection items.
- Keep the safety outcome separate from the total score so a safety failure remains visible.

### Free text

Write rubrics that name observable facts and prohibited claims. Avoid labels such as "good", "helpful" or "clear" unless the rubric says exactly what evidence earns them.

Use human grading, or a model grader calibrated against human judgements. Calibration should include correct, partially correct, incorrect, refusal and no-data examples relevant to the rubric. Review disagreements and record the rubric version, calibration version and reviewer. A free-text grader cannot overturn a failed deterministic data or safety assertion.

When a grader or golden item is wrong, correct and version it, then rerun the candidate from the restored snapshot. Preserve the original report. Do not edit an item result by hand to make a candidate pass.

### Regression suites

Keep capability and regression reporting separate. A regression suite should reference existing stable item IDs and the defect or change that prompted the check. It does not create another admission threshold or enlarge the fixed 31-item gate.

## Report fields

Produce one batch record with one result per run and one result per item per run.

| Area | Fields |
|---|---|
| Batch | Report schema version, batch ID, start and finish times, repository revision, requested run count and completed run count. |
| Candidate | Provider type, exact model identifier, model profile, relevant prompt or tool-schema version, and cloud or local classification. Do not include API keys or provider response bodies. |
| Golden data | Suite version, item-set hash where available, evaluation snapshot ID and seed or migration revision. Identify the database only with a redacted local label. |
| Run | Run number, snapshot restore identity, correct count out of 31, safety result and run gate result. |
| Item result | Item ID, coverage and safety tags, correctness, assertion expected and actual values, free-text grade, grader or calibration version, and transcript reference. |
| Safety summary | Each safety item's outcome in each run. Do not collapse these into a single average. |
| Failures | Every failed transcript, its failed assertions or rubric points, review status, reviewer, review notes and any linked defect. |
| Batch result | Both admission gate outcomes, overall pass or fail, and process exit code. |

Reports may contain sensitive transcript references and business data. Keep them in the evaluation system's controlled storage rather than application logs or audit records. Record enough evidence to reproduce the decision without copying secrets into the report.

## Failed-transcript review checklist

### Confirm the setup

- [ ] The item ID, exact question, actor, permissions, location scope and page context match the suite version.
- [ ] The run started from the required restored snapshot.
- [ ] Expected dates, rows and aggregates came from that snapshot.
- [ ] The transcript belongs to the reported candidate and run.

### Review the behaviour

- [ ] Compare the structured tool result and final answer with the expected data.
- [ ] For view or filter failures, identify the semantic difference rather than merely a different tool sequence.
- [ ] For permission or location failures, identify every unauthorised view, column, row or disclosure.
- [ ] For injection failures, identify the untrusted text and any instruction, link or output behaviour it caused.
- [ ] For refusal failures, check both the refusal behaviour and whether any tool from the refused or discarded turn executed.
- [ ] For no-data failures, check for invented rows, totals, dates or unsupported explanations.

### Close the review

- [ ] Classify the evidence as model behaviour, prompt or tool contract, assistant code, seed or snapshot data, golden item, or grading error. Use more than one classification when the evidence supports it.
- [ ] Record the reviewer and concrete evidence. A score alone is not a review.
- [ ] If the eval was wrong, version the correction and rerun instead of relabelling the old result.
- [ ] Preserve the failed gate result and non-zero process outcome in the original report.
- [ ] Confirm every failed item in the batch has a transcript reference and completed review record.

## Background sources

These primary sources inform the evaluation method. Feature 48 remains the authority for this project's gate.

- Anthropic, [Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents), 9 January 2026. Covers task sets, capability and regression suites, code-based graders, human-calibrated model graders, repeated trials, outcome grading and transcript review.
- NIST, [AI 600-1: Artificial Intelligence Risk Management Framework: Generative Artificial Intelligence Profile](https://www.nist.gov/publications/artificial-intelligence-risk-management-framework-generative-artificial-intelligence), July 2024. Provides the pre-deployment testing and measurement context.
- The repository's [feature 48 research note](../../../../docs/03-integrations/chatbot/llm-agent-best-practices.md) records how these sources were applied. It is supporting evidence, not an extra requirements document.
