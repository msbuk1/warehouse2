"""Link sales invoice lines to their order and shipment (feature 40, slice 6).

Revision ID: 20261228_0069
Revises: 20261228_0068
Create Date: 2026-12-28

Adds ``sales_order_id``, ``sales_order_number``, ``shipment_id`` and
``shipment_number`` to the end of ``reporting_sales_invoice_lines``. The
existing columns keep their order, names and types, so saved queries and the
grants on the reporting role survive the upgrade. Every added relation is a
LEFT JOIN on a primary key, so no row is dropped or repeated.

The shipment is the one each line or charge was billed from, because one
invoice can cover several shipments.

Downgrading drops the view and creates the 0046 definition again, which loses
its grants: rerun ``docs/reporting-role.sql`` afterwards.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261228_0069"
down_revision: str | None = "20261228_0068"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        CREATE OR REPLACE VIEW reporting_sales_invoice_lines AS
        SELECT
            'LINE'::text AS row_kind,
            si.id AS invoice_id,
            si.document_number,
            si.document_date,
            si.accounting_date,
            si.due_date,
            si.status,
            si.invoice_type,
            si.customer_id,
            si.ar_control_account_id,
            si.is_opening,
            si.original_invoice_id,
            sil.id AS line_id,
            sil.line_number,
            sil.product_id,
            sil.quantity,
            sil.quantity_stock_uom,
            sil.net_amount,
            sil.vat_amount,
            sil.gross_amount,
            sil.vat_code_id,
            sil.vat_rate_pct,
            NULL::text AS charge_description,
            sil.revenue_account_id AS posting_account_id,
            c.code::text AS customer_code,
            c.name::text AS customer_name,
            orig.document_number::text AS original_document_number,
            p.sku::text AS product_code,
            p.description::text AS product_name,
            vc.code::text AS vat_code,
            vc.name::text AS vat_code_name,
            pa.code::text AS posting_account_code,
            pa.name::text AS posting_account_name,
            ara.code::text AS ar_control_account_code,
            ara.name::text AS ar_control_account_name,
            si.sales_order_id,
            so.document_number::text AS sales_order_number,
            sl.shipment_id,
            sh.document_number::text AS shipment_number
        FROM sales_invoice si
        JOIN sales_invoice_line sil ON sil.sales_invoice_id = si.id
        LEFT JOIN customer c ON c.id = si.customer_id
        LEFT JOIN sales_invoice orig ON orig.id = si.original_invoice_id
        LEFT JOIN product p ON p.id = sil.product_id
        LEFT JOIN vat_code vc ON vc.id = sil.vat_code_id
        LEFT JOIN account pa ON pa.id = sil.revenue_account_id
        LEFT JOIN account ara ON ara.id = si.ar_control_account_id
        LEFT JOIN sales_order so ON so.id = si.sales_order_id
        LEFT JOIN shipment_line sl ON sl.id = sil.shipment_line_id
        LEFT JOIN shipment sh ON sh.id = sl.shipment_id
        WHERE si.status <> 'VOID'
        UNION ALL
        SELECT
            'CHARGE'::text,
            si.id,
            si.document_number,
            si.document_date,
            si.accounting_date,
            si.due_date,
            si.status,
            si.invoice_type,
            si.customer_id,
            si.ar_control_account_id,
            si.is_opening,
            si.original_invoice_id,
            sic.id,
            sic.line_number,
            NULL::uuid,
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            COALESCE(sic.override_amount, sic.amount),
            ROUND(
                COALESCE(sic.override_amount, sic.amount)
                * COALESCE(sic.vat_rate_pct, 0) / 100, 2),
            COALESCE(sic.override_amount, sic.amount)
                + ROUND(
                    COALESCE(sic.override_amount, sic.amount)
                    * COALESCE(sic.vat_rate_pct, 0) / 100, 2),
            sic.vat_code_id,
            sic.vat_rate_pct,
            COALESCE(sic.definition_name, sic.definition_code),
            sic.resolved_account_id,
            c.code::text,
            c.name::text,
            orig.document_number::text,
            NULL::text,
            NULL::text,
            vc.code::text,
            vc.name::text,
            pa.code::text,
            pa.name::text,
            ara.code::text,
            ara.name::text,
            si.sales_order_id,
            so.document_number::text,
            sc.shipment_id,
            sh.document_number::text
        FROM sales_invoice si
        JOIN sales_invoice_charge sic ON sic.sales_invoice_id = si.id
        LEFT JOIN customer c ON c.id = si.customer_id
        LEFT JOIN sales_invoice orig ON orig.id = si.original_invoice_id
        LEFT JOIN vat_code vc ON vc.id = sic.vat_code_id
        LEFT JOIN account pa ON pa.id = sic.resolved_account_id
        LEFT JOIN account ara ON ara.id = si.ar_control_account_id
        LEFT JOIN sales_order so ON so.id = si.sales_order_id
        LEFT JOIN shipment_charge sc ON sc.id = sic.source_shipment_charge_id
        LEFT JOIN shipment sh ON sh.id = sc.shipment_id
        WHERE si.status <> 'VOID'
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_sales_invoice_lines IS
        'Sales invoice and credit-note lines at line grain as a LINE/CHARGE
        union (row_kind). VOID invoices are excluded outright; status
        distinguishes ISSUED, PARTIALLY_PAID, PAID and WRITTEN_OFF. is_opening
        marks cutover items the VAT return excludes (R2R-62). Charge rows carry
        the effective amount (override else calculated) as net_amount, VAT
        recomputed at the snapshotted rate, and charge_description from the
        definition snapshot (definition_name else definition_code);
        posting_account_id is the revenue account on lines and the resolved
        charge account on charges. Business-readable companions: customer_code
        and customer_name from the customer master, original_document_number
        of the credited invoice on credit notes (NULL on invoices),
        product_code (SKU) and product_name (description) on lines (NULL on
        charges), vat_code and vat_code_name, posting_account_code and
        posting_account_name, and ar_control_account_code and
        ar_control_account_name. sales_order_id and
        sales_order_number link every row to its order; shipment_id and
        shipment_number are the shipment that line or charge was billed from (NULL
        when it did not come from one).'
        """
    )


def downgrade() -> None:
    op.execute("DROP VIEW IF EXISTS reporting_sales_invoice_lines")
    op.execute(
        """
        CREATE VIEW reporting_sales_invoice_lines AS
        SELECT
            'LINE'::text AS row_kind,
            si.id AS invoice_id,
            si.document_number,
            si.document_date,
            si.accounting_date,
            si.due_date,
            si.status,
            si.invoice_type,
            si.customer_id,
            si.ar_control_account_id,
            si.is_opening,
            si.original_invoice_id,
            sil.id AS line_id,
            sil.line_number,
            sil.product_id,
            sil.quantity,
            sil.quantity_stock_uom,
            sil.net_amount,
            sil.vat_amount,
            sil.gross_amount,
            sil.vat_code_id,
            sil.vat_rate_pct,
            NULL::text AS charge_description,
            sil.revenue_account_id AS posting_account_id,
            c.code::text AS customer_code,
            c.name::text AS customer_name,
            orig.document_number::text AS original_document_number,
            p.sku::text AS product_code,
            p.description::text AS product_name,
            vc.code::text AS vat_code,
            vc.name::text AS vat_code_name,
            pa.code::text AS posting_account_code,
            pa.name::text AS posting_account_name,
            ara.code::text AS ar_control_account_code,
            ara.name::text AS ar_control_account_name
        FROM sales_invoice si
        JOIN sales_invoice_line sil ON sil.sales_invoice_id = si.id
        LEFT JOIN customer c ON c.id = si.customer_id
        LEFT JOIN sales_invoice orig ON orig.id = si.original_invoice_id
        LEFT JOIN product p ON p.id = sil.product_id
        LEFT JOIN vat_code vc ON vc.id = sil.vat_code_id
        LEFT JOIN account pa ON pa.id = sil.revenue_account_id
        LEFT JOIN account ara ON ara.id = si.ar_control_account_id
        WHERE si.status <> 'VOID'
        UNION ALL
        SELECT
            'CHARGE'::text,
            si.id,
            si.document_number,
            si.document_date,
            si.accounting_date,
            si.due_date,
            si.status,
            si.invoice_type,
            si.customer_id,
            si.ar_control_account_id,
            si.is_opening,
            si.original_invoice_id,
            sic.id,
            sic.line_number,
            NULL::uuid,
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            COALESCE(sic.override_amount, sic.amount),
            ROUND(
                COALESCE(sic.override_amount, sic.amount)
                * COALESCE(sic.vat_rate_pct, 0) / 100, 2),
            COALESCE(sic.override_amount, sic.amount)
                + ROUND(
                    COALESCE(sic.override_amount, sic.amount)
                    * COALESCE(sic.vat_rate_pct, 0) / 100, 2),
            sic.vat_code_id,
            sic.vat_rate_pct,
            COALESCE(sic.definition_name, sic.definition_code),
            sic.resolved_account_id,
            c.code::text,
            c.name::text,
            orig.document_number::text,
            NULL::text,
            NULL::text,
            vc.code::text,
            vc.name::text,
            pa.code::text,
            pa.name::text,
            ara.code::text,
            ara.name::text
        FROM sales_invoice si
        JOIN sales_invoice_charge sic ON sic.sales_invoice_id = si.id
        LEFT JOIN customer c ON c.id = si.customer_id
        LEFT JOIN sales_invoice orig ON orig.id = si.original_invoice_id
        LEFT JOIN vat_code vc ON vc.id = sic.vat_code_id
        LEFT JOIN account pa ON pa.id = sic.resolved_account_id
        LEFT JOIN account ara ON ara.id = si.ar_control_account_id
        WHERE si.status <> 'VOID'
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_sales_invoice_lines IS
        'Sales invoice and credit-note lines at line grain as a LINE/CHARGE
        union (row_kind). VOID invoices are excluded outright; status
        distinguishes ISSUED, PARTIALLY_PAID, PAID and WRITTEN_OFF. is_opening
        marks cutover items the VAT return excludes (R2R-62). Charge rows carry
        the effective amount (override else calculated) as net_amount, VAT
        recomputed at the snapshotted rate, and charge_description from the
        definition snapshot (definition_name else definition_code);
        posting_account_id is the revenue account on lines and the resolved
        charge account on charges. Business-readable companions: customer_code
        and customer_name from the customer master, original_document_number
        of the credited invoice on credit notes (NULL on invoices),
        product_code (SKU) and product_name (description) on lines (NULL on
        charges), vat_code and vat_code_name, posting_account_code and
        posting_account_name, and ar_control_account_code and
        ar_control_account_name.'
        """
    )
