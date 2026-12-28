# Feature 39 — Customer Billing and Delivery Addresses

**Status:** ACCEPTED by the maintainer 2026-12-26 (PR 9). Slices 1 and 2 (server)
built; the screens (slices 3 and 4) are not started.

**Release:** v1, confirmed by the maintainer 2026-12-27 (issue 33).

**Depends on:** 05 (customer master), 15 (sales orders), 16 (shipping).
All built.

**Goal:** Give each customer one billing address and any number of saved
delivery (shipping) addresses with one default, so a sales order starts
with the right address and the user can pick another without retyping it.

**Why:** A customer holds one postal address today. An order for any other
site has its delivery address typed by hand, and the typed address is not
saved for the next order.

**Rules:** X-33 (amended by this feature); X-06, X-12, X-20, O2C-23, O2C-27

**Rules CDA-01 to CDA-06 (now in the canonical model):**
- **CDA-01:** A customer has one billing address. It is the existing postal
  address, renamed on screen. Invoices, credit notes and statements use it,
  never a delivery address.
- **CDA-02:** A customer has one or more delivery addresses. Exactly one is
  the default, and the default is always active.
- **CDA-03:** A delivery address marked **Same as billing** always takes its
  values from the billing address, including after the billing address
  changes.
- **CDA-04:** A new sales order takes the customer's default delivery
  address. The user can pick any other active address of that customer, or
  type a one-off address for that order only.
- **CDA-05:** The order stores the address values as well as the address
  chosen. Later changes to the customer never alter an existing order or
  shipment (X-06, X-33).
- **CDA-06:** An invoice uses the billing address saved on the order when it
  was created. If the customer has moved, a user can update the order to the
  current billing address before invoicing. Issued invoices never change.

## Requirements

- **Billing address.** The customer's current address fields become the
  billing address. Values, field names and API names do not change; only the
  screen wording does.
- **Delivery address.** Short code and name (for example `LEEDS`, "Leeds
  depot"), the same structured address block as the billing address (X-33),
  **Same as billing**, default and active flags. The code is unique per
  customer and immutable after use (X-20).
- **Same as billing.** One tick on the delivery address. The address fields
  show the billing values and are read-only. Clearing the tick keeps those
  values as a starting point and makes them editable.
- **Default.** Setting a new default clears the old one in the same
  transaction. The default cannot be deactivated until another address is
  made the default.
- **New customers.** Created with one delivery address, `MAIN`, marked Same as
  billing and default. A customer with one site needs no extra work.
- **Existing customers.** The migration gives each one the same `MAIN`
  address, so new orders default exactly as they do today.
- **Sales order.** Choosing a customer fills in the default address. A picker
  lists the customer's active addresses by name, town and postcode, default
  first. Picking one replaces the delivery fields. Changing the customer
  resets the choice to the new customer's default.
- **One-off address.** Typing over the delivery fields still works, as now.
  The order then shows "One-off address", and nothing is saved to the customer.
- **Editing.** The delivery address can change while the order is editable
  (O2C-23). Shipments already created keep the address they were created with.
- **Update billing address.** An order action that copies the customer's current
  billing address onto the order. It is needed because an order's billing
  address cannot be edited today. It works until the order is fully invoiced,
  including at `60 Shipped`, which O2C-23 otherwise locks; it changes nothing
  else on the order and is audited.
- **Copied orders.** A copied order keeps the source order's address values. If
  the saved address is no longer active, the copy treats it as a one-off.
- **Lifecycle.** Deactivate, never hard-delete, once referenced (X-20). An
  inactive address leaves the picker but stays on past orders.
- **Permissions and audit.** Uses `partners:customer:view` and
  `partners:customer:edit`; no new scope. Every address change is audited
  with before and after values.
- **UI:** customer form with a **Billing address** section and a **Delivery
  addresses** list (add, edit, set default, deactivate); address picker on the
  sales-order form. Use the master-data and entered-order patterns from
  `DESIGN.md`.

## Technical Implementation Steps

1. Amend X-33 in `docs/00-domain/ERP_DOMAIN_MODEL.md`, add the confirmed rules,
   and add feature 39 to the tables in `REQUIREMENTS.md`.
2. Add a `CustomerDeliveryAddress` model to `backend/app/domains/partners/`,
   reusing the address length and country-code checks from `Customer`. Add a
   unique constraint on customer and code, and a partial unique index allowing
   one default per customer.
3. Add a nullable `delivery_address_id` to `SalesOrder` (`ON DELETE RESTRICT`).
   Null means a one-off address or an order from before this feature. Keep the
   existing `delivery_*` snapshot columns.
4. Add one reversible Alembic revision that also creates the `MAIN` address for
   every existing customer. Leave existing orders unchanged.
5. Extend the customer service as the only write path (X-12): create, update,
   set default, deactivate, and resolve Same as billing. Creating a customer
   creates `MAIN` in the same transaction.
6. Add endpoints: `GET/POST /api/v1/customers/{id}/delivery-addresses` and
   `PATCH /api/v1/customers/{id}/delivery-addresses/{address_id}`, with `ETag`
   and `Idempotency-Key`. Add
   `POST /api/v1/sales-orders/{id}/update-billing-address` under
   `sales:order:edit`, and record the exception in O2C-23.
7. Change `_snapshot_delivery` in `backend/app/domains/sales/orders/services.py`
   to use the chosen or default address. Refuse an address that is inactive or
   belongs to another customer. Typed values without an address ID remain a
   one-off. Update order copy to match.
8. Update `customer-form-page.tsx` and `sales-order-form-page.tsx`, and
   regenerate the API client.
9. Add tests: `test_CDA_01_invoice_uses_billing_address`,
   `test_CDA_02_exactly_one_active_default`,
   `test_CDA_03_same_as_billing_follows_billing_change`,
   `test_CDA_04_order_uses_default_delivery_address`,
   `test_CDA_04_other_customers_address_is_refused`,
   `test_CDA_04_one_off_address_is_not_saved_to_customer`,
   `test_CDA_05_order_address_survives_master_data_edit`,
   `test_CDA_06_invoice_uses_billing_address_saved_on_order`,
   `test_CDA_06_billing_address_can_be_updated_before_invoicing`, and the
   migration round trip.

## Build order

1. Rules, model, migration and customer endpoints. No screen changes.
2. Sales-order service: default, chosen and one-off addresses, and Update
   billing address. No screen changes.
3. Customer form.
4. Sales-order form: address picker and Update billing address.

Slices 3 and 4 wait until feature 38 stage 1 has finished with the customer and
sales-order screens, so the same screens are never changed by both at once.
Release slices 3 and 4 together: today's sales-order form fills in the billing
address itself, so it would ignore a different default.

The generated client (`frontend/openapi.json`) is refreshed with slice 3, the
first to use it.

## Acceptance Criteria

- [ ] The customer screen shows one billing address and a list of delivery
  addresses with one default.
- [ ] Ticking Same as billing fills in the billing values, and they follow later
  changes to the billing address.
- [ ] A customer cannot have two defaults, no default or an inactive default.
- [ ] A new order takes the default address, and the picker offers only that
  customer's active addresses.
- [ ] A one-off address can still be typed and is not saved to the customer.
- [ ] Invoices, credit notes and statements show the billing address whichever
  delivery address is used.
- [ ] Editing or deactivating an address changes no existing order or shipment.
- [ ] An order's billing address can be updated until it is fully invoiced, and
  issued invoices do not change.
- [ ] After the migration, new orders for existing customers default to the same
  address as before.
- [ ] Address changes are permission-checked and audited.
- [ ] UI matches `DESIGN.md`; backend and frontend quality gates pass, including
  the migration round trip.

## Out of scope

Several delivery addresses on one order, more than one billing address, supplier
addresses, contacts and delivery instructions per address, address lookup or
validation services, carriage or VAT rules based on the delivery address, and
loading addresses from a file (feature 23 can add this as a new entity).
