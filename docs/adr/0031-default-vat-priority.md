# ADR 0031: Default VAT Priority

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` R2R-38, R2R-85, R2R-87, X-21 and §8 (DEC-33); `plans/warehouse2-erp-core/features/09 - purchase orders.md`; `plans/warehouse2-erp-core/features/15 - sales orders credit and acknowledgment.md`

## Context

DEC-33 (VAT default priority: product default VAT code vs partner default VAT code) blocked features 09 and 15. R2R-85 proposed an order — product default before partner default — but whether the product beats the partner is tax policy, and the model left it needing sign-off before build. Purchase-order and sales-order line entry both resolve a VAT code this way, so neither feature could finish its line rules until the priority was fixed.

## Decision

- **DEC-33 — the R2R-85 order is accepted as tax policy.** Default VAT resolution for a document line is: (1) explicit line override, (2) product default VAT code, (3) partner default VAT code, (4) reject with a clear error — no silent fallback to any other code.

- **Masters store the code only.** Product and partner masters store a VAT code, never a rate. The rate is derived effective-dated at the document date (X-21) and snapshotted on the line with the code, net, VAT and gross (R2R-38), so later master or rate changes never rewrite a posted line. A partner's `tax_status` is registration information and does not determine VAT treatment.

- **`applies_to` is respected throughout.** The resolved code must satisfy R2R-87 (`SALES`, `PURCHASE` or `BOTH` for the side being entered); a code whose side mismatches is rejected at line entry, including when it arrived via a product or partner default.

## Consequences

- The DEC-33 block is removed for features 09 and 15: purchase-order and sales-order lines resolve VAT by the one R2R-85 order, reject rather than guess when no tier supplies a code, and snapshot code and rate at the document date.
- Reversing the product/partner priority later would supersede this ADR and change resolved codes on unposted lines; already-posted lines keep their snapshots and are unaffected.
- This priority was recorded by the product owner. Confirmation by the accountant that product-before-partner is the right standing policy remains recommended practice; it is not a blocker for build, and any later correction follows the supersede-and-snapshot rule above.

## Alternatives considered

- **Partner default before product default** — rejected: the product is what is being sold or bought, so its default VAT code is the more specific statement of the line's tax treatment; the partner default is the fallback when the product carries none. This is the side of DEC-33 not taken.
- **A silent company or system fallback code** — rejected: R2R-85 step (4) rejects with a clear error. Guessing a code would post VAT nobody chose.
- **Storing the VAT rate on the product or partner master** — rejected: masters store the code only (R2R-85); rates are effective-dated children of the code (R2R-38), and storing a rate on the master would freeze it against rate changes and break the document-date snapshot.
- **Letting `tax_status` decide the treatment** — rejected: R2R-85 records it as registration information only; the VAT code resolution above, checked against `applies_to` (R2R-87), determines treatment.
