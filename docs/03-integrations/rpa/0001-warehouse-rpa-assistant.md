# Spec 0001: warehouse assistant RPA, slice 1

Status: ready for implement
Map: Wayfinder Map, Warehouse Assistant to Sema4.ai RPA (issue 39)
ADR: docs/adr/0002-adopt-sema4ai-action-server-for-warehouse-rpa.md
Date: 2026-09-04

## Goal

Let the warehouse assistant start two jobs from chat, with a human approving each one in a side panel.

Job 1: a customer PO file dropped on the assistant becomes a posted sales order.
Job 2: a typed adjust or a stocktake file becomes a posted stock adjust.

Nothing posts without a press on Approve. Failures stay visible with a reason and a Retry.

## Scope

In scope:
- PO file in PDF, Word, or text dropped on the assistant, plus typed PO details.
- Typed adjust such as "SKU-101 to 50 at A-01-01", plus spreadsheet or text file with one line per adjust.
- Two Sema4 actions behind internal HTTP, Flask reads files and Sema4 parses text.
- Bell plus side panel like chat (variant A from prototype/notification-45), permission based approve, Approve posts, Fix in panel with Retry, idempotent create and post.
- Python floor at 3.12 or higher for the Action Server.

Out of scope:
- Supplier receipt to Stock IN, auto reorder to Planned PO, email polling, screen scraping, K8s autoscale. These stay parked.

## Architecture

Two processes. Flask serves the app and chat. Sema4 Action Server runs next to it in the private network and serves openapi.json, docs, mcp, and runs.

Chat fetches openapi.json on a timer and registers each action as a tool. Flask handles the upload as multipart, saves to temp, pulls plain text, and calls Sema4 with JSON. Sema4 returns DRAFT_READY or VALIDATION_FAILED. Flask creates a notification row and the panel shows the card. Chat shows a short summary with a link that opens the panel.

Secrets stay in env or Vault on the Sema4 host and the Flask host. The prompt never sees them. Logs stay in Action Server runs with log.html plus JSON lines.

Prototypes, throwaway and not merged:
- prototype/wrapper-44, folder actions-PROTOTYPE, run with python actions-PROTOTYPE/run_prototype.py
- prototype/notification-45, folder prototype-notification-45, run with python3 -m http.server 8099 --directory prototype-notification-45, open approvals_PROTOTYPE.html with ?variant=A

## Sema4 actions

Package file actions/package.yaml, spec-version v2:

spec-version: v2
name: warehouse-rpa
dependencies:
  conda-forge:
    - python=3.12.10
  pypi:
    - sema4ai-actions=1.3.15
    - requests=2.31.0
pythonpath:
  - .

Action 1: create_sales_order_from_po_text(po_text: str, customer_code: str) -> str
- Docstring in Google style, display name "Create sales order from PO text", consequential true.
- Parse lines such as "SKU-101 x10" from po_text. Resolve product_id through existing helpers (SKU lookup, then customer cross reference when present).
- Return DRAFT_READY plus JSON with customer_code, warehouse hint when known, and lines with product_id and quantity. Or return VALIDATION_FAILED plus reason when no lines parse, SKU unknown, or customer missing.
- Never call the Flask create itself. It only parses and validates.

Action 2: create_stock_adjust_from_text(adjust_text: str, warehouse_code: str) -> str
- Display name "Create stock adjust from text", consequential true.
- Parse lines such as "SKU-101 to 50 at A-01-01" or "SKU-101 x50". Resolve product_id and location_id.
- Return DRAFT_READY plus JSON with warehouse_code, doc_type ADJUST, and lines with product_id, location_id, new_qty. Or VALIDATION_FAILED plus reason.
- Never posts. It only parses and validates.

Type hints plus docstrings shape the OpenAPI spec. The chat uses that spec, no hand written schema.

## Chat trigger flow

1. User types or drops a file in the assistant panel. New file input accepts .pdf, .docx, .txt, .csv. Max 10 MB per file.
2. Flask endpoint POST /api/chat/rpa/upload saves to temp, pulls text with pypdf for PDF, python-docx for Word, plain read for text and csv, and returns text plus file id.
3. Chat sends po_text or adjust_text plus customer_code or warehouse_code to Sema4 over internal HTTP with the service token.
4. Sema4 returns DRAFT_READY or VALIDATION_FAILED.
5. Flask inserts a row in notifications and returns the card id. Chat replies with one line plus "View in approvals" link using a relative URL only.

Poll openapi.json every 60 seconds with a manual refresh in Admin Settings. Keep the 15 requests per 60 seconds chat limit. Keep the tool loop and write gate as is.

## Approvals panel, variant A

Bell in the top bar with a count of pending cards. Click opens a right side panel, same pattern as app/templates/includes/chat_panel.html. No new page.

Card for a ready PO shows customer, PO reference, lines table with SKU, name, qty, price hint, plus Approve and post, Fix, Cancel. Card for a failed parse shows severity HIGH, category ORDER_INGESTION_EXCEPTION, reason such as unknown SKU, plus editable SKU and qty fields with Retry, plus Cancel. Same shape for adjust cards with location column and link to /stock/adjust. Ready PO cards link to /sales/orders.

Approve: permission sales:orders clears PO cards, permission stock:adjust clears adjust cards. No new permission. Approve calls Flask create then post with the same Idempotency-Key, then links to the posted doc. Fix keeps the card open with a note and Retry re-runs validation. Cancel marks the card cancelled. Double clicks reuse the key so no dupes.

State per card: pending, approved, failed, cancelled. Count equals pending rows for the current user scope.

## Data model

Table notifications:
- id, created_at, created_by user id
- kind: po_to_so or stock_adjust
- status: pending, approved, failed, cancelled
- severity: HIGH for failed, NORMAL for ready
- category: ORDER_INGESTION_EXCEPTION for PO failures, STOCK_ADJUST_EXCEPTION for adjust failures
- title, body reason, payload JSON (parsed lines), file ref, result doc type plus doc id, drillback_url relative only
- idempotency_key uuid per card, unique

Index on status plus created_by. Rows never delete, Cancel marks cancelled.

## Flask endpoints used

Sales:
- POST /api/sales/orders with customer_id, warehouse_id, lines with product_id, quantity, unit_price, discount_pct. Needs sales:orders permission and Idempotency-Key. Creates DRAFT.
- POST /api/sales/orders/<oid>/confirm moves DRAFT to CONFIRMED with auto allocate. Then existing allocate, fulfill, ship flow stays manual.
- GET /api/sales/orders/drafts backs the drillback link.

Stock adjust:
- POST /api/stock/adjust with warehouse and lines through StockProcessor.create_draft. Needs stock:adjust permission and Idempotency-Key. ADJUST docs cannot update through PUT, so Fix edits the notification payload and revalidates, then create runs once.
- POST /api/stock/adjust/<head_id>/post runs StockProcessor.post_adjust with absolute new_qty and variance logging. Needs stock:adjust permission and Idempotency-Key.
- GET /api/stock/adjust/drafts backs the drillback link.

New endpoints for this spec:
- POST /api/chat/rpa/upload, login plus chatbot:use, multipart file, returns file id plus pulled text.
- GET /api/approvals, login, returns pending cards for the user scope.
- POST /api/approvals/<id>/approve, POST /api/approvals/<id>/retry, POST /api/approvals/<id>/cancel, each checks the doc permission above plus Idempotency-Key.

## Security

Service token between Flask and Sema4 in env WAREHOUSE_API_TOKEN on both hosts, or Vault. Browser never sees it. Action Server binds to internal host only, behind the same reverse proxy rules as Flask. File temp dir with no execute, wiped after parse. Log token length only, never the value. Keep _sanitize_urls behavior for all chat links.

## Acceptance

- Drop PO-881 text file, get a card with 2 lines, press Approve and post, sales order posts and links work, bell count drops by one.
- Drop file with unknown SKU, card shows VALIDATION_FAILED with reason, edit SKU in panel, Retry passes, Approve posts.
- Type "SKU-101 to 50 at A-01-01", card appears, Approve posts adjust, on hand reads 50.
- Press Approve twice fast, one doc results (idempotency).
- User without sales:orders sees PO cards but Approve returns 403.
- Upload .pdf, .docx, .txt, .csv up to 10 MB passes, larger fails with a clear message.
- Host python is 3.12 or higher, action-server start serves openapi.json with the two actions.

## Build order

1. notifications table plus GET and approve, retry, cancel endpoints with permission checks.
2. Bell plus side panel variant A wired to those endpoints, chat summary link.
3. Upload endpoint plus text pull for pdf, docx, txt, csv.
4. Sema4 package with the two actions plus package.yaml, internal HTTP wiring and openapi poll.
5. End to end idempotency, 403 cases, and acceptance run.

## Open fog for later

Extraction vendor choice for messy scans, SKU cross reference backfill, credit and margin rules, price variance limits, audit placement across StockLog and runs log, pending.py move to Redis or DB for multi worker, pricing chain rerun from CONTEXT. None blocks slice 1.
