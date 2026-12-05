# Handoff — Wayfinder RPA (resume tomorrow)

- **Date:** 2026-09-03 → resume 2026-09-04
- **Map:** [#39 Wayfinder Map — Warehouse Assistant → Sema4.ai RPA](https://github.com/msbuk1/warehouse/issues/39) (`wayfinder:map`) — Destination: Approved spec (wrapper + topology + HITL loop) ready for `implement`.
- **ADR:** `docs/adr/0002-adopt-sema4ai-action-server-for-warehouse-rpa.md` (Proposed, not accepted until map closes)

## Where we left off

- **#40 Scope — CLOSED.** Slice 1 = **PO file (PDF/Word/text dropped on assistant) → DRAFT SalesOrder** + **Stock ADJUST (mostly typed `adjust SKU to Qty at Loc`, sometimes spreadsheet) → DRAFT `WhsTransHead ADJUST`**. Both via thin Sema4 `@action` wrappers over existing Flask APIs, draft-only — nothing posts without approval. Supplier IN / auto reorder parked. *Decisions so far* on #39 updated.
- **#41 Sema4 viability — CLOSED.** Verdict **VIABLE**: `sema4ai-action-server 3.2.0` (2026-04-10, `Requires Python >=3.12,<3.14`), `sema4ai-actions 1.3.15`, `package.yaml` v2 + RCC. Only blocker = bump host `.venv`/`Dockerfile` to 3.12+ if still on 3.11. Wrapper fits `app/chat/provider.py:76` / `engine.py:73` tool/write-gate. Artifact: `research/sema4-viability.md` on branch `research/sema4-viability` @ `7771d71` (pushed). Map updated.
- **#42 Trigger contract — IN PROGRESS (assigned `msbuk1`, grilling).** Q1 HTTP = yes (chat fetches `openapi.json` → calls Sema4 over internal HTTP, not in-process import). Q2 File flow = Flask reads → passes clean text to Sema4. Q3 Separate approve screen (not chat `confirmation_required`). Q4 (where approve screen lives + what chat shows) **parked** → graduates to #43/#45 for tomorrow.
- **Still open / blocked:** #42 (grilling, frontier), #43 HITL loop (blocked by #42), #44 wrapper prototype (blocked by #40+#41 — **now frontier** since #41 closed: `gh issue edit 44 --remove-assignee msbuk1`), #45 notification prototype (blocked by #43).

## Frontier tomorrow (what to take next)

1. **Close or keep #42:** If Q4 park is sufficient, post resolution comment summarizing HTTP + Flask-reads + separate-screen and close #42 (then #43 unlocks). If you want Q4 grilled now, answer: “Chat shows summary + View in approvals link” vs “Chat silent, inbox only”.
2. **#43 HITL approval loop** — decide: bell dropdown + `/approvals` page vs chat thread, `recipient_user_id` / `failure_reason` / `drillbackUrl`, idempotency, who can approve (RBAC `stock:adjust` / `sales:orders` / manager).
3. **#44 API wrapper shape + security boundary (prototype, HITL)** — now unblocked. Build cheap `actions/rpa_wrapper.py` stub (proxy vs in-process decision already HTTP-proxy) + `package.yaml` + `devdata/input_*.json`. Decide VPC, env/Vault, `/runs` logging, no LLM leak.
4. **#45 Notification delivery prototype** — stub `app/templates/includes/notification_card.html` for #43’s decision.

## Fog (Not yet specified on #39 — don’t ticket yet)

- PDF/Word extraction vendor (LLM multimodal vs `pypdf 4.1.0` + extraction)
- Validation rules: SKU cross-ref table, credit/margin, price variance, batch/warehouse (`batch_tracking.md`, `ProductBatch.warehouse_id` #37)
- Idempotency extension (`@idempotency_required` `business_logic.md:10`), retry/dead-letter
- Audit: Action Server logs vs `StockLog`/`JournalEntry`/`/runs` `log.html`
- Multi-worker `pending.py` in-memory vs Redis/DB
- Pricing `CONTEXT.md:117` rerun or defer

## Out of scope

- Legacy UiPath screen-scrape, K8s autoscaling (prototype on `pip`/`venv`), email IMAP as GA

## Resume commands

```bash
gh issue view 39 --json title,body --jq .body | head -n 60
gh issue list --state open --json number,title,labels --jq '.[] | select(.labels[].name|startswith("wayfinder"))'
# then:
gh issue edit 42 --add-assignee msbuk1   # continue grilling
# or close:
gh issue close 42 --comment "..."
```

## Files written this session

- `docs/adr/0002-...` (new)
- `research/sema4-viability.md` on `research/sema4-viability`
- `docs/handoff/2026-09-04-rpa-wayfinder.md` (this file)
