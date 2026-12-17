# Feature 30 — Bulk Sales-Chain Actions

**Depends on:** 03, 15, 16, 17
**Goal:** Let users process multiple selected sales-chain documents from the sales order list, allocation worklist and shipment list through the owning named commands, with per-document results and partial success.

**Rules:** X-36; X-07, X-10, X-12, X-19, X-25; O2C-16, O2C-17, O2C-24..30, O2C-38; R2R-10..12, R2R-14; GLD-05, GLD-08
**Gates:** none. X-36 records the policy; no migration is needed (no schema changes).

## Requirements

- **Worklists.** Multi-select bulk actions on the sales order list (acknowledge, allocate,
  create shipments), the allocation worklist (allocate/create shipments for selected orders)
  and the shipment list (dispatch, create invoice).
- **One named command per document (X-07/X-12).** Each selected document calls the same
  service use case as the single-document action:
  - acknowledge → `SalesOrderService.acknowledge` (no bulk credit override; credit-limit,
    customer-hold and wrong-status rows fail with the domain message);
  - allocate → `AllocationService.allocate_for_order` (shortfalls succeed with a summary
    message; wrong-status rows fail);
  - create shipments → `ShipmentService.create_shipments_for_order` (created shipment numbers
    returned; orders with no active allocations or wrong status fail);
  - dispatch → `ShipmentService.dispatch` with shared optional carrier, tracking number and
    dispatch date (defaults to today);
  - create invoice → `SalesInvoiceService.issue` once per dispatched shipment for all
    remaining invoiceable quantities, including non-stock order lines; nothing left is
    SKIPPED; non-dispatched shipments fail.
- **Partial success and isolation (X-36).** Every document runs in its own savepoint. Domain
  errors fail only that row with the domain message (no stack traces), roll back only its
  savepoint, and never block or roll back another document. Successful commands keep their
  existing per-document audit and outbox events; failed rows leave no partial rows.
- **Ordering and counts.** Results preserve input ID order and report
  `id`, `document_number` (null when the document was not found), `outcome`
  (`SUCCEEDED` / `FAILED` / `SKIPPED`), `message`, `created_document_numbers`; top-level
  `succeeded`, `failed`, `skipped` match the rows. Unknown IDs are row failures, not 404.
- **Validation.** Request bodies accept 1..100 unique UUIDs; empty lists, more than 100 IDs,
  duplicates and invalid UUIDs are 422. Carrier/tracking are optional, max 100 characters
  (trimmed; blank becomes null by the service). Dates are optional ISO dates defaulting to
  today where the command defaults.
- **Permissions.** Each endpoint declares its existing scope:
  `sales:order:acknowledge`, `sales:allocation:allocate`, `sales:shipment:create`,
  `warehouse:ship:dispatch`, `sales:invoice:issue`. Missing permission is 403.
- **Idempotency.** All endpoints are POST, require `Idempotency-Key` (422 when missing) and
  complete the key with the 200 response in the request transaction. Replay returns the
  original response body without re-running any command.
- **Create-invoice line building.** Mirrors the manual "new invoice from shipment" form:
  stock lines bill `quantity_shipped − live non-void invoiced stock quantity` per shipment
  line, converted back to sales UoM and floored to the line UoM precision so it can never
  over-invoice; the sales order's non-stock lines bill remaining
  `quantity − quantity_closed − quantity_invoiced` with `shipment_line_id = NULL`. Rows are
  processed sequentially so later shipments on the same order see updated invoice progress.
  Order-level charges copy once on the first invoice and shipment charges per shipment via
  the invoice service.
- **Out of scope.** Credit notes, receipts and credit control are not part of these bulk
  actions. No scheduled/bulk background jobs; actions are synchronous per request with the
  100-document cap.

## API contract

All endpoints are `POST`, return HTTP 200, require `Idempotency-Key`, and share the response:

```json
{
  "results": [
    {
      "id": "<uuid>",
      "document_number": "SO-..." ,
      "outcome": "SUCCEEDED",
      "message": null,
      "created_document_numbers": []
    }
  ],
  "succeeded": 0,
  "failed": 0,
  "skipped": 0
}
```

| Endpoint | Permission | Body |
|---|---|---|
| `POST /api/v1/sales-orders/bulk/acknowledge` | `sales:order:acknowledge` | `{"sales_order_ids": [uuid, ...]}` |
| `POST /api/v1/sales-orders/bulk/allocate` | `sales:allocation:allocate` | `{"sales_order_ids": [uuid, ...]}` |
| `POST /api/v1/sales-orders/bulk/create-shipments` | `sales:shipment:create` | `{"sales_order_ids": [uuid, ...]}` |
| `POST /api/v1/shipments/bulk/dispatch` | `warehouse:ship:dispatch` | `{"shipment_ids": [...], "dispatch_date": "YYYY-MM-DD" | null, "carrier": "...", "tracking_number": "..."}` |
| `POST /api/v1/shipments/bulk/create-invoices` | `sales:invoice:issue` | `{"shipment_ids": [...], "document_date": "YYYY-MM-DD" | null}` |

## UI flows

- Sales order list, allocation worklist and shipment list tables support multi-select
  checkboxes and a bulk action bar showing the selected count and available actions.
- Acknowledge, allocate and create-shipments run directly from the selected rows with a
  confirmation; dispatch opens a dialog with shared optional carrier, tracking number and
  dispatch date (default today); create invoice opens a dialog with shared document date
  (default today).
- After the request, a result panel/dialog lists each document in selection order with its
  outcome, document number, message and created shipment/invoice numbers; failed and skipped
  rows are visually distinct and the table refreshes so successful rows show their new state.
  Failed rows can be reviewed/retried without losing the rest of the batch.
- Bulk actions are hidden or disabled without the corresponding permission.

## Technical Implementation Steps

1. Add X-36 to the canonical model and this feature plan.
2. Backend: shared request/response schemas and `run_bulk_action` savepoint runner
   (`backend/app/domains/sales/bulk.py`); add the owning line-conflict/remaining-quantity
   method `remaining_invoiceable_lines_for_shipment` to `SalesInvoiceService`.
3. Backend: add `bulk_routes.py` with the five POST routes using existing permission
   constants, `require_idempotency`, `ActorContext` and `request_id`; include the bulk
   routers before the sales order/shipment routers so `/bulk/...` is never shadowed.
4. Frontend: multi-select, bulk action bar, shared dispatcher/invoice dialogs and per-row
   result reporting on the three worklists; use the generated client.
5. Tests: `test_X_36_*` backend coverage for partial success/isolation, shared dispatch
   values, sequential bulk invoicing including charges and non-stock lines, rerun SKIPPED,
   unknown IDs, validation, permissions, idempotency replay and savepoint rollback; Playwright
   coverage of selection, dialogs and result reporting.
6. Regenerate `frontend/openapi.json` and `frontend/src/lib/api/schema.d.ts` from the backend
   contract (runtime-only code change otherwise).

## Acceptance Criteria

- [x] X-36 is in the canonical model; feature plan added; no database migration needed.
- [x] Bulk endpoints return the fixed per-document response shape with counts and preserved
      order; unknown IDs are row failures.
- [x] Partial success works with per-row savepoints; failed rows leave no partial writes or
      audit/outbox rows and never block later rows.
- [x] Bulk dispatch applies shared carrier/tracking/date; bulk create-invoice creates one
      invoice per dispatched shipment of remaining quantities, skips nothing-left, fails
      non-dispatched, and respects sales UoM precision without over-invoicing.
- [x] Body validation (1..100 unique UUIDs, invalid UUIDs), permissions, missing idempotency
      key and idempotency replay are covered by `test_X_36_*` tests.
- [ ] Frontend multi-select/bulk action bar/dialogs/result panel wired on the sales order
      list, allocation worklist and shipment list with Playwright coverage (parallel UI
      slice).
- [x] OpenAPI client regenerated (`frontend/openapi.json` and `frontend/src/lib/api/schema.d.ts`).

## Implementation note (2026-12-17, backend)

Backend half implemented with no schema migration: `bulk.py` schemas/runner, `bulk_routes.py`
(registered before the existing sales routers), `SalesInvoiceService.remaining_invoiceable_lines_for_shipment`,
and `backend/app/tests/sales/test_sales_bulk_actions.py` (10 tests: acknowledge partial
success/no bulk credit override, allocate shortfall + unknown id, create-shipments,
dispatch shared values/partial failure, sequential create-invoices with charges/non-stock
and SKIPPED rerun, sales-UoM precision conversion, closed-period savepoint rollback + retry,
idempotency replay, payload validation/missing key, permission checks). Dev database head
stays `20261217_0047`; permission catalogue unchanged.
