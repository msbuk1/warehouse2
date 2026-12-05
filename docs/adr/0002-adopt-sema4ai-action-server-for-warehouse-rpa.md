# ADR 0002: Adopt Sema4.ai Action Server for Warehouse RPA

- **Status:** Accepted (Wayfinder Map clear, spec docs/specs/0001-warehouse-rpa-assistant.md)
- **Date:** 2026-09-03
- **Deciders:** Warehouse Assistant / RPA effort owners
- **Related:** `docs/chatbot/DESIGN.md`, `docs/business_logic.md`, `docs/CONTEXT.md`, `app/chat/engine.py`, `app/chat/tools/__init__.py`, Research PDF `ARCH-RPA-AI-2026-09`

## Context

The Warehouse Flask app exposes inventory workflows (Stock IN/OUT/MOVE/ADJUST via `WhsTransHead`/`WhsTransLine`, `SalesOrder`, `PlannedPurchaseOrder`, `InventoryBalance`, `StockLog` — see `docs/business_logic.md:2` draft→posted) and a chatbot ("Warehouse Assistant") that today uses structured Python tools (`app/chat/tools/__init__.py:13` `register_all_tools`, `app/chat/engine.py:75` `register_tool`) with a `pending.py` 30-min TTL confirmation gate for draft-only writes (`docs/chatbot/DESIGN.md:DD-003`).

A loosely-scoped goal is **robotic process automation (RPA) instigated from the chatbot in natural language** — user kicks off a workflow (e.g. "ingest this PO PDF") → API wrapper executes transactional steps → user receives an actionable alert and can reply to approve/reject, staying inside the app. Initial research (`ARCH-RPA-AI-2026-09`, 7pp) proposes a Code-First & API-Driven architecture using Python + Sema4.ai (formerly Robocorp) + Action Server (`@action`, `package.yaml`/`conda.yaml` via RCC, MCP/OpenAPI, headless envs, HITL via native ERP inbox like Infor OS Ming.le `IONAPI/social/v1/alerts`).

The destination for the wayfinding effort is an **approved spec** (Destination A — planning by default): API wrapper contract, deployment topology, and HITL notification/approval loop ready for an `implement` phase. If the map later overrides Notes to carry execution into the map, the same decisions plus a vertical slice apply.

## Decision (Proposed)

Adopt **Sema4.ai Action Server** as the RPA execution surface for the Warehouse app, on the following basis:

1. **Code-First Python `@action` / `@tool` wrappers** over existing Flask APIs and/or direct `app.models`/`StockProcessor` calls. An action is any Python function with type hints + Google-style docstring (`from sema4ai.actions import action` or `from sema4ai.mcp import tool` — interchangeable). The server auto-generates `openapi.json`, `/docs`, and `/mcp` for LLM tool consumption.
2. **Environment isolation via `package.yaml` v2 + RCC** (`conda-forge` + `pypi` deps, `pythonpath`, `packaging.exclude`) rather than manual venv/requirements sprawl — deterministic, portable across bare-metal, venv, and container (Docker/K8s/Cloud Run).
3. **Headless, API-driven execution** — no UI screen-scraping / DOM selectors. Action Server runs inside the private VPC/subnet alongside the Flask ERP backend; only lightweight JSON/OpenAPI propagates upstream. Credentials (`ERP_API_TOKEN`, `INFOR_ION_TOKEN`, `DATABASE_URL`) stay in host env / secret store, never in LLM context.
4. **MCP + OpenAPI as the chatbot integration surface** — the Warehouse Assistant's `LLMProvider` (`app/chat/provider.py:90`) and `ChatEngine` (`app/chat/engine.py:190`) already consume OpenAPI tools and gate writes via `_write_tools`/`confirmation_required`. Action Server actions register as additional tools in `register_all_tools` or via fetched `openapi.json`.
5. **HITL via native app inbox** (warehouse analogue to PDF §4.1 Infor/SAP): a new `notifications` table + bell dropdown / dashboard card + chat-thread reply, with `severity`, `category: ORDER_INGESTION_EXCEPTION`, `drillbackUrl`, and structured `VALIDATION_FAILED`/`ALERT_DELIVERED` semantics rather than external email chains.

## Consequences

- Chatbot remains decoupled from transactional execution (intent parsing vs. deterministically-executed `@action`).
- Actions gain tracing (`/runs`, `log.html`), versioned envs, and auditability (inputs, timestamps, latency, return values) for SOD/IT controls.
- Adds a second runtime (Action Server Go binary or `pip install sema4ai-action-server`) and a `package.yaml` ownership surface; deployment must be documented (stand-alone binary, pip `VirtualEnv`, or container).
- Python floor rises to `>=3.12,<3.14` for `sema4ai-action-server 3.2.0` (Apr 2026) — warehouse host must be validated/bumped if still on 3.11.

## Alternatives Considered

- Direct Flask-only tools (no Action Server) — fewer moving parts but loses `package.yaml` isolation, `/runs` observability, and MCP portability.
- n8n / Temporal / legacy visual RPA (UiPath) — heavier or screen-scrape-oriented; rejected per PDF §1 comparison (fragile UI, `.xaml`, orchestrator consoles).
- Pure LangChain toolkit without Action Server — would still require bespoke OpenAPI scaffolding that Action Server provides out-of-the-box.

## Validation / Wayfinder Tickets

This ADR is intentionally **proposed, not accepted** until the wayfinder map clears its fog. Open decision tickets (to be published as child issues of the `wayfinder:map`):

- T1 Scope — which warehouse process is first slice (PO PDF → SalesOrder vs. other `WhsTransHead` flows)
- T2 Trigger contract — natural language → Action Server call shape
- T3 HITL approval loop — inbox channel + reply mechanics
- T4 Sema4 viability (AFK research — verifies 3.2.0, Python floor, deployment matrix for this stack)
- T5 Wrapper shape + security boundary (prototype: proxy vs. in-process)
- T6 Notification delivery prototype

Fog (not yet ticketed): PDF extraction LLM/OCR choice, cross-reference/credit-margin validation rules, idempotency extension beyond `docs/business_logic.md:10`, audit log placement, multi-worker `pending.py` persistence.

## References

- `Sema4AI/actions` (github.com/Sema4AI/actions) — README Quickstart, `package.yaml` v2, `/mcp`, `--expose` bearer URL, RCC.
- `sema4ai-actions 1.3.15`, `sema4ai-action-server 3.2.0` on PyPI (Apr 2026, Python >=3.12).
- Research PDF `ARCH-RPA-AI-2026-09` — pipeline `Ingestion → Parsing → Business Logic/Validation → {4A ERP Transaction | 4B HITL Escalation}`, `actions.py: create_erp_sales_order`, `package.yaml` spec, `push_erp_user_alert`.
