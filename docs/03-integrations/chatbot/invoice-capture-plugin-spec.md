# Plugin Spec — AI Invoice Capture

Drafted 2026-12-25. Flagship plugin for the assistant plugin host
(assistant-redesign-spec v6); reuses BYO provider layer, permission
scopes, audit and pending-action confirmation gate.

## Decision: LLM vision extraction, not traditional OCR

Traditional OCR returns text, not meaning; structured extraction then
needs per-supplier templates that break on layout change — the legacy
capture-vendor model (£0.30–£1.00/document). LLM vision extraction via
the configured BYO model is layout-independent, handles credit notes,
multi-page and FC invoices in one pass, costs pennies per document on
a Flash-class model or zero locally. Tesseract retained only as an
attachment full-text indexing sidecar.

## Flow

1. **Intake:** email-in address, drag-drop upload, watched folder.
   Original document stored as attachment (feature 27), content-hashed
   for duplicate detection.
2. **Extraction:** document image/PDF to configured vision model;
   structured JSON out — supplier name/VAT number, invoice number,
   date, due date, PO reference, lines (description, qty, unit price,
   VAT code), net/VAT/gross, currency, bank details. Per-field
   confidence.
3. **Validation (deterministic, before any draft):**
   - Totals foot: net + VAT = gross; line sums = header.
   - VAT rates map to valid VAT codes; sterling VAT on FC invoices.
   - Supplier matched by VAT number, then bank details, then name.
   - Duplicate check: supplier + invoice number + amount.
   - PO reference matched to open PO if present.
   - **Bank-detail fraud guard:** extracted bank details vs supplier
     master; mismatch blocks draft creation and warns. Never updates
     master bank details from extraction.
   - Failed fields flagged individually; document not rejected whole.
4. **Draft + confirm:** draft AP invoice created via pending-action
   gate; confirmer sees document image beside extracted fields,
   low-confidence fields highlighted. Confirm posts through normal
   three-way match (feature 11). Nothing posts unconfirmed.
5. **Learning:** corrections recorded; supplier prompt hints
   accumulate as data ("PO number in footer"), no templates, no code.

## Permissions and audit

- Scope `plugin:invoice-capture:create-draft`; confirm requires AP
  posting permission. Extraction model, prompt version, confidence
  and corrections audit-logged per document.
- Egress honesty: documents go to the configured provider only;
  local vision model keeps them on-box. Stated in plugin manifest.

## Out of scope

Auto-posting without confirmation; payment initiation; sales-invoice
capture; handwriting. Peppol e-invoices (2029) arrive structured and
bypass extraction into the same draft/confirm flow.
