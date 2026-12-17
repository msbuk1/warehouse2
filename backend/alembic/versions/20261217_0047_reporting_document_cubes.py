"""Reporting document cubes: order, receipt and shipment lines (QRY-09).

Revision ID: 20261217_0047
Revises: 20261217_0046
Create Date: 2026-12-17

Creates four new approved reporting views at document-line grain:

- ``reporting_sales_order_lines`` (sales order line UNION charge),
- ``reporting_purchase_order_lines`` (purchase order line UNION charge),
- ``reporting_goods_receipt_lines`` (goods receipt line UNION charge),
- ``reporting_shipment_lines`` (shipment line UNION charge).

Each view duplicates its document header on every line/charge row and exposes
business-readable companion columns alongside the UUID keys (QRY-09). All
document statuses (including cancelled, reversed and packed states) stay
visible with an explicit status/status_label rather than being silently
filtered; charge rows use the effective amount (override else calculated) and
recompute VAT at the snapshotted rate, mirroring ``reporting_sales_invoice_lines``
and ``reporting_purchase_invoice_lines``.

These are brand-new views (``CREATE VIEW``): no existing view or grant is
touched by the upgrade, but the existing ``warehouse2_reporting`` role does
NOT automatically receive SELECT on them. Re-run ``docs/reporting-role.sql``
(or its GRANT SELECT block) after deploying this migration to grant the new
views. Downgrade drops only the four new views, which also drops any grants on
them; re-run ``docs/reporting-role.sql`` after a downgrade/upgrade deployment
sequence so the role regains SELECT on the four cubes.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261217_0047"
down_revision: str | None = "20261217_0046"
branch_labels: str | Sequence[str] | None = None
depends_on: str | None = None

_NEW_VIEWS = (
    "reporting_sales_order_lines",
    "reporting_purchase_order_lines",
    "reporting_goods_receipt_lines",
    "reporting_shipment_lines",
)


def upgrade() -> None:
    op.execute(
        """
        CREATE VIEW reporting_sales_order_lines AS
        SELECT
            'LINE'::text AS row_kind,
            so.id AS sales_order_id,
            so.document_number::text AS document_number,
            so.status AS status,
            CASE so.status
                WHEN 10 THEN 'Planned'
                WHEN 20 THEN 'Entered'
                WHEN 30 THEN 'Acknowledged'
                WHEN 40 THEN 'Allocated'
                WHEN 50 THEN 'Packing'
                WHEN 60 THEN 'Shipped'
                WHEN 70 THEN 'Invoiced'
                WHEN 90 THEN 'Closed'
                WHEN 99 THEN 'Cancelled'
                ELSE so.status::text
            END AS status_label,
            so.order_date,
            so.required_date,
            so.due_date,
            so.reference::text AS reference,
            so.customer_id,
            c.code::text AS customer_code,
            c.name::text AS customer_name,
            so.warehouse_id,
            wh.code::text AS warehouse_code,
            wh.name::text AS warehouse_name,
            so.currency_code::text AS currency_code,
            so.line_net_total,
            so.line_vat_total,
            so.charge_net_total,
            so.charge_vat_total,
            so.grand_total,
            so.acknowledged_at,
            sol.id AS line_id,
            sol.line_number,
            sol.product_id,
            sol.product_sku::text AS product_code,
            sol.product_description::text AS product_name,
            sol.product_type_code::text AS product_type_code,
            sol.uom_code::text AS uom_code,
            sol.stock_uom_code::text AS stock_uom_code,
            sol.quantity,
            sol.unit_price,
            sol.discount_percent,
            sol.price_source::text AS price_source,
            sol.is_price_override,
            sol.vat_code_id,
            vc.code::text AS vat_code,
            vc.name::text AS vat_code_name,
            sol.vat_rate_pct,
            sol.net_amount,
            sol.vat_amount,
            sol.gross_amount,
            sol.fulfilment_status::text AS fulfilment_status,
            sol.quantity_allocated,
            sol.quantity_fulfilled,
            sol.quantity_invoiced,
            sol.quantity_invoiced_stock_uom,
            sol.quantity_closed,
            sol.dimensions,
            NULL::text AS charge_description,
            NULL::text AS definition_code,
            NULL::text AS definition_name,
            NULL::text AS basis,
            NULL::text AS applies_per,
            NULL::numeric(18, 4) AS rate,
            NULL::numeric(18, 4) AS basis_quantity,
            NULL::text AS account_role,
            NULL::uuid AS posting_account_id,
            NULL::text AS posting_account_code,
            NULL::text AS posting_account_name
        FROM sales_order so
        JOIN sales_order_line sol ON sol.sales_order_id = so.id
        LEFT JOIN customer c ON c.id = so.customer_id
        LEFT JOIN warehouse wh ON wh.id = so.warehouse_id
        LEFT JOIN vat_code vc ON vc.id = sol.vat_code_id
        UNION ALL
        SELECT
            'CHARGE'::text,
            so.id,
            so.document_number::text,
            so.status,
            CASE so.status
                WHEN 10 THEN 'Planned'
                WHEN 20 THEN 'Entered'
                WHEN 30 THEN 'Acknowledged'
                WHEN 40 THEN 'Allocated'
                WHEN 50 THEN 'Packing'
                WHEN 60 THEN 'Shipped'
                WHEN 70 THEN 'Invoiced'
                WHEN 90 THEN 'Closed'
                WHEN 99 THEN 'Cancelled'
                ELSE so.status::text
            END,
            so.order_date,
            so.required_date,
            so.due_date,
            so.reference::text,
            so.customer_id,
            c.code::text,
            c.name::text,
            so.warehouse_id,
            wh.code::text,
            wh.name::text,
            so.currency_code::text,
            so.line_net_total,
            so.line_vat_total,
            so.charge_net_total,
            so.charge_vat_total,
            so.grand_total,
            so.acknowledged_at,
            soc.id,
            soc.line_number,
            NULL::uuid,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::text,
            NULL::boolean,
            soc.vat_code_id,
            vc.code::text,
            vc.name::text,
            soc.vat_rate_pct,
            COALESCE(soc.override_amount, soc.amount),
            ROUND(
                COALESCE(soc.override_amount, soc.amount)
                * COALESCE(soc.vat_rate_pct, 0) / 100, 2),
            COALESCE(soc.override_amount, soc.amount)
                + ROUND(
                    COALESCE(soc.override_amount, soc.amount)
                    * COALESCE(soc.vat_rate_pct, 0) / 100, 2),
            NULL::text,
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::jsonb,
            COALESCE(soc.definition_name, soc.definition_code)::text,
            soc.definition_code::text,
            soc.definition_name::text,
            soc.basis::text,
            soc.applies_per::text,
            soc.rate,
            soc.basis_quantity,
            soc.account_role::text,
            soc.resolved_account_id,
            pa.code::text,
            pa.name::text
        FROM sales_order so
        JOIN sales_order_charge soc ON soc.sales_order_id = so.id
        LEFT JOIN customer c ON c.id = so.customer_id
        LEFT JOIN warehouse wh ON wh.id = so.warehouse_id
        LEFT JOIN vat_code vc ON vc.id = soc.vat_code_id
        LEFT JOIN account pa ON pa.id = soc.resolved_account_id
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_sales_order_lines IS
        'Sales orders at line/charge grain as a LINE/CHARGE union (row_kind);
        the order header (including status integer and readable status_label,
        dates, reference, customer/warehouse codes and names, currency and
        header totals) is repeated on every row. All order statuses are kept,
        including 10 Planned and 99 Cancelled (consumers filter status when a
        specific lifecycle view is needed); orders with no lines or charges
        produce no rows. LINE rows carry the entry-time product snapshot
        (product_sku/product_description), UoM, quantity/price/discount,
        price_source/is_price_override, VAT snapshot, amounts, fulfilment
        status/counters and the dimensions JSONB snapshot. CHARGE rows are
        header charges with product/quantity columns NULL, charge_description
        (definition_name else definition_code), definition code/name,
        basis/applies_per/rate/basis_quantity, account_role, effective
        net_amount (override else calculated), VAT recomputed at the
        snapshotted rate and gross_amount; posting_account_* is the resolved
        charge account on CHARGE rows (NULL on LINE rows). Header totals must
        not be summed across rows without first taking one row per order.'
        """
    )
    op.execute(
        """
        CREATE VIEW reporting_purchase_order_lines AS
        SELECT
            'LINE'::text AS row_kind,
            po.id AS purchase_order_id,
            po.document_number::text AS document_number,
            po.status AS status,
            CASE po.status
                WHEN 10 THEN 'Planned'
                WHEN 20 THEN 'Entered'
                WHEN 30 THEN 'Confirmed'
                WHEN 40 THEN 'Partially Received'
                WHEN 50 THEN 'Received'
                WHEN 90 THEN 'Closed'
                WHEN 99 THEN 'Cancelled'
                ELSE po.status::text
            END AS status_label,
            po.order_date,
            po.reference::text AS reference,
            po.supplier_id,
            sup.code::text AS supplier_code,
            sup.name::text AS supplier_name,
            po.warehouse_id,
            wh.code::text AS warehouse_code,
            wh.name::text AS warehouse_name,
            po.planned_po_id,
            ppo.document_number::text AS planned_po_number,
            po.currency_code::text AS currency_code,
            po.line_net_total,
            po.line_vat_total,
            po.charge_net_total,
            po.charge_vat_total,
            po.grand_total,
            pol.id AS line_id,
            pol.line_number,
            pol.product_id,
            pol.product_sku::text AS product_code,
            pol.product_description::text AS product_name,
            pol.product_type_code::text AS product_type_code,
            pol.uom_code::text AS uom_code,
            pol.quantity,
            pol.unit_cost,
            pol.discount_percent,
            pol.expected_date,
            pol.vat_code_id,
            vc.code::text AS vat_code,
            vc.name::text AS vat_code_name,
            pol.vat_rate_pct,
            pol.net_amount,
            pol.vat_amount,
            pol.gross_amount,
            pol.quantity_received,
            pol.quantity_invoiced,
            pol.quantity_closed,
            pol.dimensions,
            NULL::text AS charge_description,
            NULL::text AS definition_code,
            NULL::text AS definition_name,
            NULL::text AS basis,
            NULL::text AS applies_per,
            NULL::numeric(18, 4) AS rate,
            NULL::numeric(18, 4) AS basis_quantity,
            NULL::text AS account_role,
            NULL::uuid AS posting_account_id,
            NULL::text AS posting_account_code,
            NULL::text AS posting_account_name
        FROM purchase_order po
        JOIN purchase_order_line pol ON pol.purchase_order_id = po.id
        LEFT JOIN supplier sup ON sup.id = po.supplier_id
        LEFT JOIN warehouse wh ON wh.id = po.warehouse_id
        LEFT JOIN planned_purchase_order ppo ON ppo.id = po.planned_po_id
        LEFT JOIN vat_code vc ON vc.id = pol.vat_code_id
        UNION ALL
        SELECT
            'CHARGE'::text,
            po.id,
            po.document_number::text,
            po.status,
            CASE po.status
                WHEN 10 THEN 'Planned'
                WHEN 20 THEN 'Entered'
                WHEN 30 THEN 'Confirmed'
                WHEN 40 THEN 'Partially Received'
                WHEN 50 THEN 'Received'
                WHEN 90 THEN 'Closed'
                WHEN 99 THEN 'Cancelled'
                ELSE po.status::text
            END,
            po.order_date,
            po.reference::text,
            po.supplier_id,
            sup.code::text,
            sup.name::text,
            po.warehouse_id,
            wh.code::text,
            wh.name::text,
            po.planned_po_id,
            ppo.document_number::text,
            po.currency_code::text,
            po.line_net_total,
            po.line_vat_total,
            po.charge_net_total,
            po.charge_vat_total,
            po.grand_total,
            poc.id,
            poc.line_number,
            NULL::uuid,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::date,
            poc.vat_code_id,
            vc.code::text,
            vc.name::text,
            poc.vat_rate_pct,
            COALESCE(poc.override_amount, poc.amount),
            ROUND(
                COALESCE(poc.override_amount, poc.amount)
                * COALESCE(poc.vat_rate_pct, 0) / 100, 2),
            COALESCE(poc.override_amount, poc.amount)
                + ROUND(
                    COALESCE(poc.override_amount, poc.amount)
                    * COALESCE(poc.vat_rate_pct, 0) / 100, 2),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::jsonb,
            COALESCE(poc.definition_name, poc.definition_code)::text,
            poc.definition_code::text,
            poc.definition_name::text,
            poc.basis::text,
            poc.applies_per::text,
            poc.rate,
            poc.basis_quantity,
            poc.account_role::text,
            poc.resolved_account_id,
            pa.code::text,
            pa.name::text
        FROM purchase_order po
        JOIN purchase_order_charge poc ON poc.purchase_order_id = po.id
        LEFT JOIN supplier sup ON sup.id = po.supplier_id
        LEFT JOIN warehouse wh ON wh.id = po.warehouse_id
        LEFT JOIN planned_purchase_order ppo ON ppo.id = po.planned_po_id
        LEFT JOIN vat_code vc ON vc.id = poc.vat_code_id
        LEFT JOIN account pa ON pa.id = poc.resolved_account_id
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_purchase_order_lines IS
        'Purchase orders at line/charge grain as a LINE/CHARGE union (row_kind),
        mirroring reporting_sales_order_lines. Header columns repeat on every
        row: purchase_order_id, document_number, status integer and readable
        status_label, order_date, reference, supplier and warehouse codes/names,
        planned_po_id plus planned_po_number when released from a planned PO,
        currency_code and header totals. All statuses are kept, including 10
        Planned and 99 Cancelled; orders with no lines or charges produce no
        rows. LINE rows carry the frozen product snapshot
        (product_sku/product_description), UoM, quantity/unit_cost/discount,
        expected_date, VAT snapshot, amounts, received/invoiced/closed counters
        and the dimensions JSONB snapshot. CHARGE rows hold header charges with
        product/quantity columns NULL, charge_description, definition
        code/name, basis/applies_per/rate/basis_quantity, account_role,
        effective net_amount (override else calculated), VAT recomputed at the
        snapshotted rate, gross_amount and posting_account_* resolved from
        resolved_account_id. Header totals must not be summed across rows
        without first taking one row per order.'
        """
    )
    op.execute(
        """
        CREATE VIEW reporting_goods_receipt_lines AS
        SELECT
            'LINE'::text AS row_kind,
            gr.id AS goods_receipt_id,
            gr.document_number::text AS document_number,
            gr.status AS status,
            CASE gr.status
                WHEN 30 THEN 'Posted'
                WHEN 99 THEN 'Reversed'
                ELSE gr.status::text
            END AS status_label,
            gr.receipt_date,
            gr.reference::text AS reference,
            gr.purchase_order_id,
            po.document_number::text AS purchase_order_number,
            gr.supplier_id,
            sup.code::text AS supplier_code,
            sup.name::text AS supplier_name,
            gr.warehouse_id,
            wh.code::text AS warehouse_code,
            wh.name::text AS warehouse_name,
            gr.stock_document_id,
            sd.document_number::text AS stock_document_number,
            gr.total_quantity,
            gr.receipt_net_total,
            (gr.status = 99 OR gr.reversed_at IS NOT NULL) AS is_reversed,
            gr.reversed_at,
            grl.id AS line_id,
            grl.line_number,
            grl.purchase_order_line_id,
            grl.product_id,
            grl.product_sku::text AS product_code,
            grl.product_description::text AS product_name,
            grl.product_type_code::text AS product_type_code,
            grl.uom_code::text AS uom_code,
            grl.quantity,
            grl.unit_cost,
            grl.line_net_amount,
            grl.ordered_quantity,
            grl.quantity_received_before,
            grl.quantity_received_after,
            grl.is_stock_line,
            grl.location_id,
            l.code::text AS location_code,
            l.name::text AS location_name,
            grl.lot_id,
            grl.lot_number::text AS lot_number,
            grl.serial_number::text AS serial_number,
            grl.expiry_date,
            grl.stock_document_line_id,
            grl.line_net_amount AS net_amount,
            NULL::numeric AS vat_amount,
            NULL::numeric AS gross_amount,
            NULL::uuid AS vat_code_id,
            NULL::text AS vat_code,
            NULL::text AS vat_code_name,
            NULL::numeric AS vat_rate_pct,
            NULL::text AS charge_description,
            NULL::text AS definition_code,
            NULL::text AS definition_name,
            NULL::text AS basis,
            NULL::text AS applies_per,
            NULL::numeric(18, 4) AS rate,
            NULL::numeric(18, 4) AS basis_quantity,
            NULL::text AS account_role,
            NULL::uuid AS posting_account_id,
            NULL::text AS posting_account_code,
            NULL::text AS posting_account_name
        FROM goods_receipt gr
        JOIN goods_receipt_line grl ON grl.goods_receipt_id = gr.id
        LEFT JOIN purchase_order po ON po.id = gr.purchase_order_id
        LEFT JOIN supplier sup ON sup.id = gr.supplier_id
        LEFT JOIN warehouse wh ON wh.id = gr.warehouse_id
        LEFT JOIN stock_document sd ON sd.id = gr.stock_document_id
        LEFT JOIN location l ON l.id = grl.location_id
        UNION ALL
        SELECT
            'CHARGE'::text,
            gr.id,
            gr.document_number::text,
            gr.status,
            CASE gr.status
                WHEN 30 THEN 'Posted'
                WHEN 99 THEN 'Reversed'
                ELSE gr.status::text
            END,
            gr.receipt_date,
            gr.reference::text,
            gr.purchase_order_id,
            po.document_number::text,
            gr.supplier_id,
            sup.code::text,
            sup.name::text,
            gr.warehouse_id,
            wh.code::text,
            wh.name::text,
            gr.stock_document_id,
            sd.document_number::text,
            gr.total_quantity,
            gr.receipt_net_total,
            (gr.status = 99 OR gr.reversed_at IS NOT NULL),
            gr.reversed_at,
            grc.id,
            grc.line_number,
            NULL::uuid,
            NULL::uuid,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::boolean,
            NULL::uuid,
            NULL::text,
            NULL::text,
            NULL::uuid,
            NULL::text,
            NULL::text,
            NULL::date,
            NULL::uuid,
            COALESCE(grc.override_amount, grc.amount),
            ROUND(
                COALESCE(grc.override_amount, grc.amount)
                * COALESCE(grc.vat_rate_pct, 0) / 100, 2),
            COALESCE(grc.override_amount, grc.amount)
                + ROUND(
                    COALESCE(grc.override_amount, grc.amount)
                    * COALESCE(grc.vat_rate_pct, 0) / 100, 2),
            grc.vat_code_id,
            vc.code::text,
            vc.name::text,
            grc.vat_rate_pct,
            COALESCE(grc.definition_name, grc.definition_code)::text,
            grc.definition_code::text,
            grc.definition_name::text,
            grc.basis::text,
            grc.applies_per::text,
            grc.rate,
            grc.basis_quantity,
            grc.account_role::text,
            grc.resolved_account_id,
            pa.code::text,
            pa.name::text
        FROM goods_receipt gr
        JOIN goods_receipt_charge grc ON grc.goods_receipt_id = gr.id
        LEFT JOIN purchase_order po ON po.id = gr.purchase_order_id
        LEFT JOIN supplier sup ON sup.id = gr.supplier_id
        LEFT JOIN warehouse wh ON wh.id = gr.warehouse_id
        LEFT JOIN stock_document sd ON sd.id = gr.stock_document_id
        LEFT JOIN vat_code vc ON vc.id = grc.vat_code_id
        LEFT JOIN account pa ON pa.id = grc.resolved_account_id
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_goods_receipt_lines IS
        'Goods receipts at line/charge grain as a LINE/CHARGE union (row_kind);
        the receipt header (goods_receipt_id, document_number, status 30 Posted
        or 99 Reversed plus readable status_label, receipt_date, reference,
        purchase_order_id/number, supplier and warehouse codes/names,
        stock_document_id/number, total_quantity, receipt_net_total, is_reversed
        and reversed_at) repeats on every row. Reversed receipts stay visible
        with status 99 and is_reversed rather than being dropped. LINE rows
        carry the PO-line link, frozen product snapshot, UoM, quantity,
        unit_cost, line_net_amount (mirrored as net_amount), ordered/received
        before/after quantities, is_stock_line, location code/name, lot/serial/
        expiry snapshots from the receipt line and stock_document_line_id.
        Receipt lines carry no VAT snapshot (VAT posts at purchase invoice), so
        vat_code/vat_rate_pct/vat_amount and gross_amount are NULL on LINE rows.
        CHARGE rows are receipt-level charges stored at receipt (never posted at
        receipt): product/quantity/location/lot columns are NULL, net_amount is
        the effective charge amount (override else calculated), VAT is
        recomputed at the snapshotted rate, gross_amount adds it, and
        posting_account_* is the resolved charge account. Header totals must not
        be summed across rows without first taking one row per receipt.'
        """
    )
    op.execute(
        """
        CREATE VIEW reporting_shipment_lines AS
        SELECT
            'LINE'::text AS row_kind,
            sh.id AS shipment_id,
            sh.document_number::text AS document_number,
            sh.status::text AS status,
            CASE sh.status
                WHEN 'PACKED' THEN 'Packed'
                WHEN 'DISPATCHED' THEN 'Dispatched'
                ELSE sh.status::text
            END AS status_label,
            sh.dispatch_date,
            sh.dispatched_at,
            sh.carrier::text AS carrier,
            sh.tracking_number::text AS tracking_number,
            sh.sales_order_id,
            so.document_number::text AS sales_order_number,
            sh.customer_id,
            c.code::text AS customer_code,
            c.name::text AS customer_name,
            sh.warehouse_id,
            wh.code::text AS warehouse_code,
            wh.name::text AS warehouse_name,
            sh.stock_document_id,
            sd.document_number::text AS stock_document_number,
            sh.journal_entry_id,
            je.journal_number::text AS journal_number,
            sl.id AS line_id,
            sl.line_number,
            sl.sales_order_line_id,
            sl.sales_order_allocation_id,
            sl.product_id,
            sl.product_sku::text AS product_code,
            p.description::text AS product_name,
            sl.product_type_code::text AS product_type_code,
            sl.quantity_allocated,
            sl.quantity_picked,
            sl.quantity_shipped,
            sl.short_pick_reason::text AS short_pick_reason,
            sl.scanned_barcode::text AS scanned_barcode,
            sl.cogs_unit_cost,
            sl.stock_document_line_id,
            NULL::numeric AS net_amount,
            NULL::numeric AS vat_amount,
            NULL::numeric AS gross_amount,
            NULL::uuid AS vat_code_id,
            NULL::text AS vat_code,
            NULL::text AS vat_code_name,
            NULL::numeric AS vat_rate_pct,
            NULL::text AS charge_description,
            NULL::text AS definition_code,
            NULL::text AS definition_name,
            NULL::text AS basis,
            NULL::text AS applies_per,
            NULL::numeric(18, 4) AS rate,
            NULL::numeric(18, 4) AS basis_quantity,
            NULL::text AS account_role,
            NULL::uuid AS posting_account_id,
            NULL::text AS posting_account_code,
            NULL::text AS posting_account_name
        FROM shipment sh
        JOIN shipment_line sl ON sl.shipment_id = sh.id
        LEFT JOIN sales_order so ON so.id = sh.sales_order_id
        LEFT JOIN customer c ON c.id = sh.customer_id
        LEFT JOIN warehouse wh ON wh.id = sh.warehouse_id
        LEFT JOIN stock_document sd ON sd.id = sh.stock_document_id
        LEFT JOIN journal_entry je ON je.id = sh.journal_entry_id
        LEFT JOIN product p ON p.id = sl.product_id
        UNION ALL
        SELECT
            'CHARGE'::text,
            sh.id,
            sh.document_number::text,
            sh.status::text,
            CASE sh.status
                WHEN 'PACKED' THEN 'Packed'
                WHEN 'DISPATCHED' THEN 'Dispatched'
                ELSE sh.status::text
            END,
            sh.dispatch_date,
            sh.dispatched_at,
            sh.carrier::text,
            sh.tracking_number::text,
            sh.sales_order_id,
            so.document_number::text,
            sh.customer_id,
            c.code::text,
            c.name::text,
            sh.warehouse_id,
            wh.code::text,
            wh.name::text,
            sh.stock_document_id,
            sd.document_number::text,
            sh.journal_entry_id,
            je.journal_number::text,
            shc.id,
            shc.line_number,
            NULL::uuid,
            NULL::uuid,
            NULL::uuid,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::text,
            NULL::text,
            NULL::numeric(18, 4),
            NULL::uuid,
            COALESCE(shc.override_amount, shc.amount),
            ROUND(
                COALESCE(shc.override_amount, shc.amount)
                * COALESCE(shc.vat_rate_pct, 0) / 100, 2),
            COALESCE(shc.override_amount, shc.amount)
                + ROUND(
                    COALESCE(shc.override_amount, shc.amount)
                    * COALESCE(shc.vat_rate_pct, 0) / 100, 2),
            shc.vat_code_id,
            vc.code::text,
            vc.name::text,
            shc.vat_rate_pct,
            COALESCE(shc.definition_name, shc.definition_code)::text,
            shc.definition_code::text,
            shc.definition_name::text,
            shc.basis::text,
            shc.applies_per::text,
            shc.rate,
            shc.basis_quantity,
            shc.account_role::text,
            shc.resolved_account_id,
            pa.code::text,
            pa.name::text
        FROM shipment sh
        JOIN shipment_charge shc ON shc.shipment_id = sh.id
        LEFT JOIN sales_order so ON so.id = sh.sales_order_id
        LEFT JOIN customer c ON c.id = sh.customer_id
        LEFT JOIN warehouse wh ON wh.id = sh.warehouse_id
        LEFT JOIN stock_document sd ON sd.id = sh.stock_document_id
        LEFT JOIN journal_entry je ON je.id = sh.journal_entry_id
        LEFT JOIN vat_code vc ON vc.id = shc.vat_code_id
        LEFT JOIN account pa ON pa.id = shc.resolved_account_id
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_shipment_lines IS
        'Shipments at line/charge grain as a LINE/CHARGE union (row_kind); the
        shipment header (shipment_id, document_number, status PACKED/DISPATCHED
        with readable status_label Packed/Dispatched, dispatch_date,
        dispatched_at, carrier, tracking_number, sales_order_id/number,
        customer_id/code/name, warehouse_id/code/name, stock_document_id/number
        and COGS journal_entry_id/journal_number) repeats on every row. Packed
        shipments stay visible before dispatch (dispatch_date/dispatched_at/
        stock_document/journal columns NULL until dispatch); dispatched
        shipments carry the dispatch timestamp, Stock OUT document and COGS
        journal. LINE rows carry the SO line/allocation links, product_code
        from the shipment line product_sku snapshot and product_name joined from
        the product master (shipment lines snapshot no description), product
        type, allocated/picked/shipped quantities, short_pick_reason,
        scanned_barcode, cogs_unit_cost and stock_document_line_id. Shipment
        lines carry no monetary snapshot, so net/vat/gross and VAT columns are
        NULL on LINE rows. CHARGE rows are shipment-level charges recalculated
        at dispatch and stored unposted (no GL): product/quantity columns NULL,
        effective net_amount (override else calculated), VAT recomputed at the
        snapshotted rate, gross_amount and posting_account_* resolved from the
        charge resolved account. Header values must not be summed across rows
        without first taking one row per shipment.'
        """
    )


def downgrade() -> None:
    for view_name in reversed(_NEW_VIEWS):
        op.execute(f"DROP VIEW IF EXISTS {view_name}")
