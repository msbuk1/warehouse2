# Purchase and sales agreements — research and recommendation

**For:** Warehouse², small UK distributors. Parity aim: SAP Business One features, Xero/Sage 50 ease.
**Context:** Feature 41 supplier-item cross-reference (supplier + product + supplier part number, with overriding delivery terms, pricing, lead time) is entering the purchase-order price retrieval hierarchy. Agreements are the natural next step: a price agreed for a quantity, over a period, called off in parts.
**Date:** 26 December 2026. Research only — nothing committed.

## Recommendation first

**Build one agreements engine used by both sides, as feature 42. Do not build two.**

Purchase agreements and sales agreements are the same shape wearing different clothes: one partner, a validity window, lines of product with an agreed price and (usually) an agreed quantity, and ordinary orders calling off against it until the quantity runs out or the date passes. SAP Business One runs both sides through one blanket-agreement object. Business Central mirrors blanket sales and purchase orders. Every system that split them ended up maintaining the same logic twice.

So: **feature 42 — Agreements (purchase and sales)**, one engine, direction flag, shared call-off tracking, shared price-retrieval step. Reserve **feature 43** for rebates, which are a different animal (see below) and should not be allowed to bloat 42.

The scope to build, in slices:

1. **Agreement header and lines.** Partner, direction (purchase/sales), validity from/to, currency, status (draft → approved → terminated/expired), their reference (customer framework PO number / supplier agreement number), lines: product, agreed quantity (optional), unit price, optional discount. Attach the signed document.
2. **Call-off.** From the agreement, raise an ordinary purchase or sales order pre-filled at agreed prices, linked line-by-line back to the agreement. Also allow linking an order raised the normal way. The call-off is a normal order from that moment: stock, allocation, credit checks, invoicing all behave as today.
3. **Remaining tracking.** Per line: agreed, called off, remaining — quantity and value, always visible, never a subtraction the user does in their head. Over-call-off: warn by default, block if the agreement says so.
4. **Price retrieval.** Agreement price sits at the top of both hierarchies when the order is linked to the agreement (see precedence below). Unlinked orders do not silently pick up agreement prices.
5. **Expiry and renewal alerts.** Reminder before end date; list of agreements expiring in the next 30/60/90 days with remaining value at risk.
6. **Reporting.** Agreement fulfilment: percentage called off, remaining commitment value (this is a real liability on the purchase side and a real pipeline number on the sales side), call-off history.

What **not** to build in feature 42:

- **Rebates / year-end bonuses.** Tracking fulfilment toward a bonus is B1's "general" agreement; calculating, accruing and settling the rebate is a finance feature with VAT and credit-note consequences. Feature 43, designed separately. Feature 42 should record the data rebates will need (fulfilment by partner/period) and stop there.
- **Delivery schedules / release calendars.** B1 specific agreements can define release intervals feeding MRP and forecasts. Small distributors call off when the customer rings. A schedule editor is complexity nobody asked for; recurring invoices (feature 37) already cover the timed pattern on the sales side.
- **Calls for tender.** Odoo bundles them with blanket orders. Tendering is procurement process, not distribution operations. Out.
- **Monetary-only agreements with discount-off-list** (B1 monetary method) in slice 1. It is a real pattern — "£50k of anything at list less 12%" — but it complicates price retrieval and remaining-value maths. Design the line model so it can be added; build items method first.
- **Automatic price application to unlinked orders.** Tempting, dangerous: two live agreements for one partner, or an agreement the buyer deliberately isn't using, and prices change with no visible reason. Link first, price follows.

## What the market does

### SAP Business One — the parity target

B1 blanket agreements (since 8.82) cover both purchasing and sales from the Business Partners module. Two methods crossed with two types:

- **Items method:** specific items, planned quantity, agreed price, validity window. Open quantity = planned − cumulative on linked documents; open amount likewise.
- **Monetary method:** planned amount, discount applied to the partner's price list when linked.
- **General type:** tracks fulfilment toward a year-end bonus or turnover target; prices on the agreement are ignored, documents price from price lists.
- **Specific type:** the agreement price is the transaction price; can also carry a delivery schedule (frequency, from/to, quantity, consume-forecast flag for MRP).
- Status must be **Approved** (or Terminated, within dates) before documents can link. Renewal reminder checkbox. Attachments for the signed agreement. By default one live agreement per partner per period; a setting allows multiples.
- Documents auto-link to a valid agreement in some flows; cumulative/open quantities update as documents post.

Verdict: B1 is the fullest model in our parity set and the one ex-B1 users will measure us against. Its weakness is the general/specific × items/monetary matrix — four combinations, two of which (general) exist mainly for rebates. We should take the items method + specific behaviour as the core, keep the monetary method as a designed-for extension, and push general/rebate tracking to feature 43.

### Sage 50 and Xero — the gap we exploit

Neither has an agreement object. Sage 50 (Professional) has sales/purchase orders, price lists, special prices, quantity breaks and recurring orders, but no blanket agreement, no call-off tracking, no remaining commitment. Xero has no blanket PO type at all: the workaround is one large PO billed in parts, which keeps remaining quantities on that PO but tracks no value ceiling across months of invoices, and the "agreement" is indistinguishable from a real order — it pollutes on-order stock and commitments reporting.

This is the same pattern as elsewhere in the parity matrix: the accounting-led tools leave the operational contract in a spreadsheet. A distributor on Sage/Xero who agrees 5,000 units over the year at a fixed price currently tracks the drawdown by hand. That is exactly the customer Warehouse² is for.

### Odoo — purchase agreements, enforcement left as an exercise

Odoo's purchase agreements (blanket orders + calls for tenders) are purchase-side only. Blanket order: vendor, validity window, lines with agreed quantity and price; confirming receives nothing; call-offs are RFQs/POs spawned from the agreement or linked afterwards, pre-filled at agreed prices. Confirming also writes a vendor price line onto the product, feeding replenishment.

The telling detail: **core Odoo does not enforce anything.** It will not stop ordering beyond the agreed quantity, after the end date, or at a different price on an unlinked RFQ. There is not even a Remaining column — quantity minus ordered is left to the reader. The app store fills the gap with paid modules adding remaining quantity/value, over-draw block-or-warn with tolerance, price locking, expiry reminders and auto-close. When the add-on market sells enforcement and a remaining column, the core has told you what users actually need. We build those in from slice 1; they are cheap and they are the point.

### Cin7 and Unleashed — supplier pricing, no agreements

Neither inventory-led competitor offers a true agreement/call-off object in its core purchasing. They have supplier price lists, purchase orders, partial receipts and landed costs; the negotiated-deal-over-time layer is absent. (Unleashed mentions blanket purchase orders in some listings, but as an order type, not tracked drawdown against agreed quantity and validity.) For our segment this confirms agreements are differentiator territory, not table stakes we are late to — except against B1, where they are expected.

### Business Central — the clean mirror

Worth noting as the design reference: blanket sales and purchase orders as framework contracts that move no stock and do not touch availability until a call-off creates a real order. Two line patterns (one total line drawn down, or one line per scheduled shipment); customer-led timing wants the former. Over-quantity call-offs cannot post; amend the blanket first. That is the behaviour to copy, minus the per-shipment lines.

## The design questions, answered

### Agreed quantity, agreed amount, or price only?

All three occur in the wild; they are not equal.

- **Quantity + price** is the distributor norm: "5,000 brackets over the year at £4.10, call off 400 at a time." Remaining quantity is the number everyone asks for.
- **Amount + discount** (B1 monetary) suits broad-range deals with one supplier. Real, but second.
- **Price only, no quantity** ("these prices hold until March") is really a dated price list wearing agreement clothes. Feature 31 price lists with validity, and the feature 41 cross-reference, already cover most of it. An agreement line with quantity left blank should still work — price held, drawdown tracked for information, nothing to run out of — but we should not market price-only as the feature.

Recommendation: quantity optional per line; when present it is tracked and enforced per the agreement's over-call-off rule; amount/discount method designed-for, built later if a design partner asks.

### Validity

From/to dates on the header, both optional (open-ended agreements exist), call-off outside the window refused or warned in line with the same rule as over-quantity. Termination date separate from end date: ending early is a decision, expiring is a calendar event, and the audit trail should say which happened. B1 gets this right; copy it.

### Call-off tracking and remaining

The agreement itself moves no stock, reserves nothing, creates no demand. Only call-offs do, because a call-off is an ordinary order. Track per line, derived from linked order lines, never stored as a number someone can edit:

- Agreed quantity/value, called-off quantity/value, remaining quantity/value, percentage fulfilled.
- Cancelled call-offs give quantity back. Part-received/part-shipped is the order's business, not the agreement's — the agreement tracks what was **ordered** against it. (Received/invoiced columns are a nice report later; ordered is the commitment.)
- Remaining must be a first-class column everywhere the agreement is shown. Odoo's omission is the cautionary tale.

### Over-call-off: block or warn?

Per-agreement setting, default **warn**. A customer wanting more than agreed is good news handled by amending the agreement; a buyer exceeding a supplier commitment at the agreed price may be spending money the supplier never agreed to honour. Sales side default warn, purchase side default warn too but easy to set to block — and a small tolerance percentage (the Odoo add-on market settled on this) avoids arguments over 5,001 versus 5,000. Amending agreed quantity upward is allowed any time; never below what is already called off.

### Price retrieval precedence

This is where feature 41 and feature 42 meet, and the order must be written down before either is built. Proposed purchase-side hierarchy, highest first:

1. **Agreement price** — only when the order line is linked to an approved agreement covering that product. A negotiated, quantity-backed, time-boxed price beats everything; that is what the commitment bought.
2. **Supplier-item cross-reference price** (feature 41) — the standing agreed price with that supplier for that product.
3. **Supplier price list / quantity breaks** (feature 31).
4. **Last purchase price / product cost defaults**, per existing rules.
5. Manual entry — always possible, always audited, and on an agreement-linked line a price change should warn that it breaks the agreement price.

Sales side mirrors it: agreement price (linked) → customer-specific price list → price list/quantity breaks → defaults. The rule that makes this safe: **agreement pricing only flows through an explicit link.** No link, no agreement price, no mystery. The order line should show where its price came from ("Agreement A-1042", "Supplier item", "Price list") — provenance display is cheap and ends arguments.

Two agreements live for one partner covering one product: allowed (B1 needed a setting for it; just allow it), but the link decides which applies, and the picker shows remaining quantity and end date so the choice is informed.

### Rebates: in or out?

Out of feature 42, into feature 43, but design 42 so 43 is possible. Rebates are where agreements stop being operations and become finance: tiered percentages, retrospective price adjustments, accruals, VAT treatment on rebate credit notes, customer rebates owed versus supplier rebates receivable. B1's general agreements only **track** fulfilment toward the bonus; settlement happens outside. Even B1 did not build the money side. We track fulfilment in 42 (partner, period, quantity/value — the rebate evidence), and design accrual/settlement properly in 43 with an accountant's eye on it. Anyone who needs rebate settlement on day one is not a small distributor; anyone who needs to know "are we going to hit the 10,000-unit tier" is, and 42 answers that.

### Approval

Reuse the existing approvals machinery, do not invent agreement-specific workflow. Draft agreements price nothing and accept no call-offs. Approving is a permission-gated status change, audited. Optional approval rule by value (commitment over £X needs a second person) can ride the general approvals feature when it exists; hard-coding it here would duplicate. Terminated/expired agreements accept no new call-offs; existing call-offs live on as ordinary orders.

### Expiry alerts

Cheap, high value, build in slice 1: renewal reminder flag with lead days (B1 has the checkbox; we can do better with an actual list), dashboard/report of agreements expiring within 90 days showing remaining quantity and value, and a warning at call-off when the agreement ends within the lead time or has little quantity left. The failure mode this prevents — agreed price silently lapsing, orders repricing from list, margin gone — is exactly the spreadsheet-tracking pain we are replacing.

### Multi-currency (feature 32)

Agreements are denominated: header currency, line prices in that currency, following feature 32 rules (ISO code key, FC subledgers, base-currency GL). Consequences to design in, not retrofit:

- Call-off order inherits agreement currency; price retrieval compares like with like — an agreement in EUR does not price a GBP order.
- Remaining **value** is shown in agreement currency, with base-currency equivalent at today's rate labelled as indicative. Commitment reporting in base currency moves with exchange rates; say so on the report rather than pretending otherwise.
- The cross-reference (feature 41) and price lists (feature 31) are already currency-denominated per feature 32 decisions, so precedence compares within one currency. If the agreement currency differs from the cross-reference currency, the agreement still wins on linked lines — the link was explicit — but show both prices so nobody is surprised.
- No forward-rate cleverness here: if a call-off order uses a forward-rate header override (feature 32), that is the order's business. The agreement holds price, not exchange rate.

### Forecasting and planning

B1 specific agreements can consume forecast and feed MRP. We have a reorder-point engine, not MRP, and Matt's position is that a good ROP engine beats rarely-used MRP. Remaining purchase commitment is useful context for reorder suggestions ("you already have 2,000 coming under agreement") — expose it to forecasting as information in a later slice; do not let agreements generate demand or supply. Sales agreements similarly inform, never allocate.

## Slices

1. **42A — Engine and purchase side.** Header/lines/status, validity, currency, call-off creation and linking, remaining tracking, over-call-off warn/block, price precedence step 1 on purchase orders with provenance display, expiry list. Tests: remaining maths under cancel/part-call-off, precedence against cross-reference and price list, validity enforcement, currency inheritance.
2. **42B — Sales side.** Same engine, direction flipped: customer agreements, sales call-offs, their framework PO number copied to call-off orders, sales price precedence, credit/commitment interaction (call-off orders count toward commitment limits per feature 32 decisions; the uncalled remainder is pipeline, not exposure — but show it).
3. **42C — Reporting and alerts.** Fulfilment report, expiring-agreements report, remaining commitment value by partner/currency, dashboard tile, renewal reminders.
4. **Later, only if asked:** monetary/discount method, received/invoiced tracking columns, forecast visibility, agreement document PDF in the designer template family.

Feature numbers: **42 agreements, 43 rebates** (reserved, not yet designed). Feature 41 cross-reference should state the precedence above so the two specs agree; whichever builds first leaves the agreement step as a named seam in the retrieval chain.

## Risks and honest limits

- **Price precedence disputes** are the main support burden in every system that has agreements. Provenance display and link-only pricing are the mitigations; both are in slice 1 for that reason.
- **Remaining-quantity truth** depends on linking discipline. Orders raised outside the agreement will not draw it down, and no software can fix that; the picker and the warning when an unlinked order matches a live agreement ("this supplier has an open agreement for this product — link it?") help. That prompt is worth building; silent auto-linking is not.
- **Commitment liability:** a purchase agreement with quantity remaining at expiry may mean taking stock nobody wants. The expiring report with remaining value is the early warning; contract law is beyond scope.
- This research is desk-based (vendor documentation and market sources, December 2026), not hands-on trials of Cin7/Unleashed agreement behaviour. B1 and Odoo behaviour is well documented; Sage 50/Xero absence is consistent across sources. Validate against Matt's B1 instance under the benchmark protocol before speccing 42 in detail.

## Sources

- SAP Business One blanket agreements: help.sap.com managing blanket agreements; SAP Community blanket agreement functionality; How to Work with Blanket Agreements guide (items/monetary methods, general/specific types, open quantity/amount, approval, renewal).
- Odoo purchase agreements: odoo.com documentation (blanket orders, calls for tenders); Odoo 19 blanket-order behaviour analyses (no enforcement, no remaining column); app-store blanket module (remaining, over-draw block/warn, tolerance, expiry reminder) as evidence of unmet need.
- Xero/Sage 50: blanket PO handling in Xero (no agreement type, PO billed in parts, no ceiling tracking); Sage 50 order processing and pricing (price lists, special prices, recurring orders; no agreements).
- Cin7/Unleashed purchasing coverage from vendor/help-centre comparisons, November–December 2026.
- Business Central blanket order behaviour (framework contract, no availability impact, call-off drawdown) as design reference.
