# Issue 19: LLM Tool Call Loops on Write Operations

**Severity:** 🟡 Medium
**Reported:** 2026-06-18
**Component:** AI Chatbot / ChatEngine

---

**STATUS: OPEN**

## Description
When the chatbot is asked to create a draft PO (or any write operation), the LLM enters a loop of repeated tool calls instead of proceeding directly. The model over-gathers information before writing, calling `get_product_info`, `search_suppliers`, etc. repeatedly even when it already has the required data.

## Reproduction Steps
1. Open chat panel
2. Ask: "Create a draft PO for ELEC-008-V1 qty 10"
3. Model searches for product → finds it (ID: 8)
4. Model calls `get_product_info(8)` → gets full details including supplier ID
5. Model calls `get_product_info(8)` again → same result
6. Loop detector fires after 3 identical calls

## Affected Models
- DeepSeek V4 Flash
- Google Gemini 2.5 Flash Lite
- Claude Sonnet 4

All models exhibit this behavior to varying degrees. GPT-4o not yet tested.

## Current Mitigations
1. **Loop detector** in `engine.py` — breaks after 3 consecutive identical tool calls
2. **System prompt rule 7** — tells model it does NOT need extra info before creating a PO
3. **Tool validation** — `create_draft_po` and `get_product_info` return errors when called with empty/missing args

## Root Cause
The LLM is overly cautious about gathering information before write operations. The system prompt's emphasis on "search FIRST" causes the model to over-search. Additionally, some models don't properly pass required arguments to tools (calling `get_product_info({})` instead of `get_product_info(product_id=8)`).

## Impact
- Write operations (create_draft_po) frequently fail or timeout
- User experience degraded — model appears stuck
- Read-only queries work fine

## Possible Solutions
1. Further simplify the system prompt to be more direct about the expected flow
2. Add a "tool budget" per conversation turn (e.g. max 3 read tool calls before requiring a write or text response)
3. Pre-populate tool arguments from search results in the confirmation step
4. Use models with stronger tool-calling discipline (GPT-4o, Claude Sonnet with structured outputs)
5. Cache search results and inject them into the tool call context for subsequent writes
