# Feature 41 — Supplier Items, Delivery Terms and Goods-in Instructions

**Status:** APPROVED 2026-12-27 on pull request 32, with the amendments below
included. Built, server and screens: slice 1
(supplier item record), slice 2 (delivery terms), slice 3 (goods-in
instructions), slice 4 (prices, ADR-0053) and slice 5 (copying to purchase
orders). Slice 6 follows.

**Release:** v1, confirmed by the maintainer 2026-12-27 (issue 33).

**Maintainer decisions (2026-12-26, issue 18):**

1. This is one feature, built in slices. Master data comes first, then printing
   and copying onto purchase order lines.
2. The supplier item is a master data record of its own. It ties together
   supplier, product and the supplier's part number, and holds whatever differs
   by supplier.
3. Delivery terms come from a fixed list based on Incoterms, held as master data.
   The supplier has a default, which can be changed on each purchase order.
4. A price agreed on the supplier item is used ahead of more general prices.

**Maintainer decisions (2026-12-27, pull request 32):**

5. Last purchase price is a step. It is the last confirmed purchase order line from
   the same supplier, leaving out cancelled orders and zero prices.
6. The supplier price list stays a reserved step, and the named place is free text
   in v1.
7. A typed price beats an agreement's price, and typing over one warns once
   feature 42 lands.
8. Goods-in instructions are frozen onto the purchase order.
9. The supplier item reserves a currency code now.
10. Editing a purchase price has its own permission.

**Depends on:** 04 (products and warehouses), 05 (suppliers), 09 (purchase
orders), 28 (document designer). Feature 19 (planned purchase orders) uses the
same prices. All built.

**Goal:** Record once what each supplier calls a product, what they charge, how
long they take and on what terms, and have every purchase order pick it up.

**Why:** A supplier reads our SKU and has to look up their own part number. The
price and lead time we agreed are only partly used today, and there is nowhere to
keep delivery terms or a warehouse's delivery instructions.

**Rules:** P2I-36 (amended by this feature); P2P-01, P2P-02, P2P-06, P2P-07,
X-06, X-13, X-20

**Candidate rules (provisional IDs — confirm against canonical model):**
- **SIT-01:** There is one supplier item for each supplier and product. It is the
  only place that holds what differs by supplier.
- **SIT-02:** A blank field on a supplier item means "use the general value". It
  never means zero.
- **SIT-03:** A purchase order line's price is found in one fixed order, by one
  service. The first step that has a price wins.
- **SIT-04:** Each purchase order line records where its price came from.
- **SIT-05:** A purchase order keeps the part number, price, terms, dates and
  goods-in instructions it was saved with. Later changes to master data never alter
  it (P2P-07).
- **SIT-06:** Delivery terms are picked from the list, never typed.
- **SIT-07:** Changing an agreed purchase price needs its own permission. Permission
  to edit products is not enough.

## What exists today

The `item_supplier` table (P2I-36) already links a product to its suppliers. It
holds a unit cost, lead time, minimum order quantity, order multiple and a default
flag. **This feature grows that table into the supplier item. It does not add a
second table beside it**, because two records for the same supplier and product
would sooner or later disagree.

Four gaps to close:

- It can only be seen and edited inside the product form. There is no list, and
  no way to see everything one supplier sells us.
- Its price is filled in by the browser only. The server has no price lookup for
  purchases, so any other caller must supply a cost.
- Releasing a planned purchase order whose line has no estimated cost creates a
  purchase order line at £0.00.
- A saved cost, lead time, minimum quantity or multiple cannot be cleared, because
  the server reads an empty value as "no change".

## Requirements

### Supplier item

- **Fields**

  | Field | Notes |
  |---|---|
  | Supplier, product | Fixed once saved. One record per pair |
  | Supplier part number | New. Optional, up to 50 characters |
  | Agreed price | The existing unit cost |
  | Currency code | New. Reserved for feature 32: always GBP in v1, shown but not editable |
  | Lead time (days) | Existing |
  | Minimum order quantity, order multiple | Existing |
  | Incoterm code, version and location | New. Only when they differ from the supplier's own |
  | Default supplier for this product | Existing. At most one per product |
  | Active | Existing. An inactive record is ignored everywhere |

- **Repeated part numbers:** one supplier part number on two of our products is
  allowed with a warning, because a supplier may sell one part that we stock in
  two ways.
- **Clearing:** any optional field can be emptied.
- **Screens:** a **Supplier items** list under Master data, searchable by
  supplier, SKU, description and supplier part number, with a form for one record.
  The product form keeps its suppliers section and the supplier form gains a
  matching products section. All of them save through the same service.
- **Permissions:** `catalog:product:view` to see and `catalog:product:edit` to
  change a supplier item, as now. Setting, changing or clearing the agreed price
  also needs a new permission, `catalog:supplier-price:edit`. Without it the price
  shows read-only and the server refuses a change to it (SIT-07). A migration
  gives it to every role that can edit products today, so nobody loses access, and
  an administrator can then take it away. Typing a price on a purchase order line still
  needs only the purchase order's own permission.
- **Audit:** create, change and deactivate are audited, as now.

### Delivery terms

- **List:** an `incoterm` master table, seeded with the 11 rules of
  [Incoterms 2020](https://iccwbo.org/rules-for-trade/incoterms-2020/). A rule is
  identified by its code and version together, so FOB 2020 and a later FOB are two
  rows.

  | Code | Name | Transport | Seller unloads |
  |---|---|---|---|
  | EXW | Ex Works | Any | No |
  | FCA | Free Carrier | Any | No |
  | CPT | Carriage Paid To | Any | No |
  | CIP | Carriage and Insurance Paid To | Any | No |
  | DAP | Delivered at Place | Any | No |
  | DPU | Delivered at Place Unloaded | Any | Yes |
  | DDP | Delivered Duty Paid | Any | No |
  | FAS | Free Alongside Ship | Sea | No |
  | FOB | Free On Board | Sea | No |
  | CFR | Cost and Freight | Sea | No |
  | CIF | Cost, Insurance and Freight | Sea | No |

  Every rule also has a "requires a named place" flag (yes for all 11) and an
  active flag. The codes are the ICC's, so users cannot add or rename them. A new
  edition is added by a migration. Unused rules can be deactivated on a
  **Delivery terms** master data screen, and a rule is never deleted (X-20).
- **Three stored values** wherever terms are held, never one combined text:

  | Field | Holds |
  |---|---|
  | `incoterm_code` | The three-letter code, picked from a drop-down of active rules |
  | `incoterm_version` | The edition, such as 2020, set by the rule picked. It keeps old orders unambiguous when a new edition arrives |
  | `incoterm_location` | The named place, such as Port of Felixstowe, up to 100 characters |

  Code and version are a foreign key to the master table, so the database itself
  refuses anything else. The named place is free text in v1, because there is no
  port table to point to. It is required when the rule requires one.
- **Deactivated rules:** they cannot be newly picked. A record that already has one
  keeps it.
- **Supplier:** a default term and place.
- **Purchase order:** starts with the supplier's default. The buyer can change or
  remove it on that order.
- **Purchase order line:** carries its own term only when the supplier item has
  one that differs from the order's. Otherwise the order's term applies.
- The terms are information for the supplier and the buyer. They do not change
  charges, VAT, stock ownership or posting dates in v1.

### Goods-in instructions

- Free text on the warehouse (up to 500 characters), such as opening hours,
  booking a slot or pallet limits.
- A purchase order copies them when its warehouse is chosen, and copies them again
  only if the warehouse on that order changes. Later changes to the warehouse do not
  alter it, so a reprint matches what the supplier was sent (SIT-05).
- They print on the purchase order.

### Finding a purchase order line's price

One server-side service answers every purchase price question: the purchase order
screen, the API and planned purchase orders. The first step with a price wins.

| Order | Step | Applies when | State |
|---|---|---|---|
| 1 | **Typed price** | The buyer enters a price on the line | Exists |
| 2 | **Agreement** | The line is linked to an approved agreement | Reserved for feature 42. Not built here |
| 3 | **Supplier item** | An active supplier item has an agreed price | Exists |
| 4 | **Supplier price list** | The supplier has a list covering the date and quantity | Reserved. Feature 31 price lists are for sales only |
| 5 | **Last purchase price** | A confirmed order with this supplier has the product, at more than £0.00. Cancelled orders do not count | Exists |
| 6 | **No price** | Nothing above has one | The buyer must type one |

- **When two steps have a price:** the higher step wins outright. Prices are never
  compared, averaged or added together, and a lower price further down does not
  win. Example: a supplier item says £4.10 and the last order was at £3.95. The
  line gets £4.10, because that is what was agreed.
- **Typed price first:** this matches the sales side, where a line override beats
  every list (O2C-07). When feature 42 lands, typing over an agreement's price
  gives a warning.
- **Zero is a price when it is agreed or typed.** An agreed price of £0.00 (free
  samples) wins at its step, and a blank price falls through to the next step. A past
  line at £0.00 is skipped by the last purchase price step.
- **Average cost and retail price are never used.** Average cost mixes suppliers
  and receipts, and retail price is what customers pay.
- **Source shown:** each line stores and shows its source: Typed, Supplier item or
  Last purchase. Agreement and Supplier price list are added with their features.
- **Changing the order:** changing the supplier or product looks the price up
  again, except on lines with a typed price. Changing the quantity does not, until
  a step depends on quantity. An unchanged line keeps its price and source.
- **No price:** an Entered or Confirmed order is refused with the line number, as
  now. Releasing a planned purchase order with an unpriced line is refused too,
  instead of creating a £0.00 line.

### What a purchase order picks up

When a line is saved, it takes from the active supplier item for that supplier and
product, and keeps what it took:

- the supplier part number
- the price and its source, by the steps above
- the delivery term and place, when they differ from the order's
- the expected date, when the buyer leaves it blank: order date plus lead time.
  The lead time comes from the supplier item, then the warehouse's own setting for
  that product, as planned purchase orders do now, then the supplier's general
  lead time. Linking a product to a warehouse sets that warehouse's lead time from
  the product's own, so the supplier's general one is reached only when it is blank

The order itself keeps its own delivery term and place, and the warehouse's goods-in
instructions.

The line warns, but does not stop the order, when the quantity is below the
minimum or is not a multiple.

### Printing

The default purchase order template prints, only when there is something to print:

- the supplier part number under the product description
- the order's delivery term and place, written "DAP Crewe (Incoterms 2020)"
- a line's own delivery term under its description
- the order's goods-in instructions

A template that someone has edited is left alone, and the new fields are offered
in the designer.

## Technical Implementation Steps

1. Amend P2I-36 and add the confirmed SIT rules to
   `docs/00-domain/ERP_DOMAIN_MODEL.md`. Record the price order in an ADR, taking
   the next free number, and mark step 2 as feature 42's.
2. Add nullable columns to `item_supplier`: `supplier_part_number`, `incoterm_code`,
   `incoterm_version` and `incoterm_location`. Add `currency_code`, not null, GBP by
   default and limited to GBP by a check until feature 32. Add `incoterm`, keyed on
   code and version and seeded with the 11 rules. Add the same three incoterm
   columns to `supplier`, and `goods_in_instructions` to `warehouse`.
3. Add `GET/POST/PATCH /api/v1/supplier-items` and `GET/PATCH
   /api/v1/incoterms` (PATCH changes the active flag only), with `ETag` and
   `Idempotency-Key`. Keep `/products/{id}/suppliers` working through the same
   service, with the same price permission. A field sent as null is cleared, and a
   field left out is unchanged.
4. Add `PurchasePricingService` with one `resolve` method that returns the price and
   its source. Add `POST /api/v1/purchase-pricing/preview` so that the screen shows
   the same answer before saving.
5. Make `unit_cost` optional on purchase order lines. When it is left out, the
   service finds the price. When it is sent, the line is Typed.
6. Add the copied values to `purchase_order` (the three incoterm values and
   `goods_in_instructions`) and `purchase_order_line` (part number, price source and
   the three incoterm values).
7. Use the same service when planned purchase orders are created and released.
8. Add the designer fields and update the default template only if it is unedited.
9. Each migration takes the next number after `main` when its pull request is
   opened, and is reversible.
10. Tests: `test_P2I_36_one_supplier_item_per_supplier_and_product`,
    `test_SIT_02_blank_fields_fall_back_and_can_be_cleared`,
    `test_SIT_03_supplier_item_price_beats_last_purchase_price`,
    `test_SIT_03_typed_price_beats_supplier_item`,
    `test_SIT_03_zero_is_a_price_and_blank_is_not`,
    `test_SIT_03_inactive_supplier_item_is_ignored`,
    `test_SIT_03_last_purchase_price_skips_cancelled_orders_and_zero_prices`,
    `test_SIT_03_release_without_a_price_is_refused`,
    `test_SIT_04_line_records_its_price_source`,
    `test_SIT_05_order_survives_supplier_item_changes`,
    `test_SIT_05_order_keeps_its_goods_in_instructions`,
    `test_SIT_06_only_listed_active_incoterms_can_be_chosen`,
    `test_SIT_06_named_place_is_required_when_the_rule_needs_one`,
    `test_SIT_07_agreed_price_needs_its_own_permission`, print tests and the
    migration round trips.

## Build order

Each slice is its own pull request.

1. **Supplier item record:** part number, currency code, price permission, clearing,
   API, list and form, and the sections on the product and supplier forms. No
   purchase order changes. Sent as two pull requests: server, then screens.
2. **Delivery terms:** the list, its screen, and defaults on the supplier and
   supplier item. No purchase order changes.
3. **Goods-in instructions** on the warehouse. No purchase order changes.
4. **Prices:** the purchase price service, price source, preview, and planned
   purchase orders.
5. **Copying to purchase orders:** part number, terms, goods-in instructions,
   expected date and quantity warnings.
6. **Printing**, after the shared document layout from issue 7 is on `main`.

## Existing data

- **On `main`:** nothing is lost. Existing `item_supplier` records become supplier
  items with a blank part number and terms. Existing purchase orders keep their
  prices, and their source shows as "Not recorded".
- **On the contributor's test branch:** an earlier version already has a supplier
  part number, delivery terms from the list and goods-in instructions, which that
  version does not freeze onto the order. Its databases are converted by the branch's
  own migrations, and none of those belong in the pull requests to `main`.

## Acceptance Criteria

- [ ] A user can find a supplier item by the supplier's own part number, and see
  every product a supplier sells us.
- [ ] One supplier and product cannot have two records.
- [ ] Every optional field can be cleared.
- [ ] Delivery terms are stored as code, version and location. The code and version
  can only be picked from the list, and start from the
  supplier's default on a new order.
- [ ] The purchase order screen, the API and planned purchase orders give the same
  price for the same supplier and product, and show where it came from.
- [ ] A typed price is never overwritten by a lookup.
- [ ] No purchase order line is created at £0.00 because a price was missing.
- [ ] Changing a supplier item, or a warehouse's goods-in instructions, changes no
  existing purchase order.
- [ ] A user who can edit products but not purchase prices cannot change an agreed
  price, on screen or through the API.
- [ ] The purchase order prints the part number, delivery terms and goods-in
  instructions when they exist, and no empty headings when they do not.
- [ ] Changes are permission-checked and audited.
- [ ] UI matches `DESIGN.md`. Backend and frontend quality gates pass, including the
  migration round trips.

## Out of scope

Agreements and call-off (feature 42), rebates (feature 43), supplier price lists and
quantity breaks, dated prices, prices in other currencies (feature 32), landed cost,
supplier barcodes, choosing the cheapest supplier automatically, and loading
supplier items from a file (feature 23 already lists `item_supplier`).
