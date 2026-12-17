"""Enrich reporting views with business-readable columns (QRY-09).

Revision ID: 20261217_0046
Revises: 20261215_0045
Create Date: 2026-12-17

Appends human-readable business columns (codes, names, document numbers,
lot/serial details, dimension value names and debit-note numbers) to the
seven approved ``reporting_*`` views published by migration 0042. The existing
columns keep their exact order, names and types, so every view is updated with
``CREATE OR REPLACE VIEW`` — quoted GUID keys stay available for joins and
dimension grouping (QRY-08), while business users can filter and display names
without decoding UUIDs. All added relations are LEFT JOINs (or scalar
subqueries), so no existing row is dropped or duplicated and the existing view
grants on the read-only reporting role survive the upgrade untouched.

Downgrade note: PostgreSQL cannot remove columns with ``CREATE OR REPLACE
VIEW``, so downgrade DROPs the views and recreates the exact original 0042
definitions and comments. Dropping a view discards its grants; the deployment
must rerun ``docs/reporting-role.sql`` afterwards to restore the
``warehouse2_reporting`` SELECT grants (the upgrade preserves them).
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261217_0046"
down_revision: str | None = "20261215_0045"
branch_labels: str | Sequence[str] | None = None
depends_on: str | None = None

_VIEW_NAMES = (
    "reporting_journal_lines",
    "reporting_account_daily_balances",
    "reporting_sales_invoice_lines",
    "reporting_purchase_invoice_lines",
    "reporting_allocations",
    "reporting_stock_balances",
    "reporting_stock_movements",
)


def upgrade() -> None:
    op.execute(
        """
        CREATE OR REPLACE VIEW reporting_journal_lines AS
        SELECT
            je.id AS journal_entry_id,
            je.journal_number,
            je.accounting_date,
            je.document_date,
            je.status,
            je.is_closing,
            je.reverses_id,
            je.reversed_by_id,
            je.source_type,
            je.source_id,
            je.description AS entry_description,
            jl.id AS journal_line_id,
            jl.line_number,
            jl.account_id,
            jl.debit,
            jl.credit,
            jl.description AS line_description,
            a.code AS account_code,
            a.name AS account_name,
            a.account_type,
            a.is_header,
            a.is_control,
            COALESCE(dims.dimensions, '{}'::jsonb) AS dimensions,
            COALESCE(dims.dimension_value_ids, '{}'::jsonb) AS dimension_value_ids,
            rev.journal_number::text AS reverses_journal_number,
            revby.journal_number::text AS reversed_by_journal_number,
            COALESCE(dims.dimension_value_names, '{}'::jsonb)
                AS dimension_value_names
        FROM journal_entry je
        JOIN journal_line jl ON jl.journal_entry_id = je.id
        JOIN account a ON a.id = jl.account_id
        LEFT JOIN journal_entry rev ON rev.id = je.reverses_id
        LEFT JOIN journal_entry revby ON revby.id = je.reversed_by_id
        LEFT JOIN LATERAL (
            SELECT
                jsonb_object_agg(jld.dimension_code, jld.value_code)
                    AS dimensions,
                jsonb_object_agg(jld.dimension_code, jld.value_id::text)
                    AS dimension_value_ids,
                jsonb_object_agg(jld.dimension_code, dv.name)
                    AS dimension_value_names
            FROM journal_line_dimension jld
            LEFT JOIN dimension_value dv ON dv.id = jld.value_id
            WHERE jld.journal_line_id = jl.id
        ) dims ON true
        WHERE je.status IN ('POSTED', 'REVERSED')
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_journal_lines IS
        'Posted journal lines at line grain with account snapshot and the
        DIM-02 dimension maps aggregated per line. dimensions is a JSONB object
        {dimension_code: value_code}; dimension_value_ids is
        {dimension_code: value_id text}; dimension_value_names is
        {dimension_code: dimension_value.name}; all are {} when the line
        carries no dimensions. reverses_journal_number and
        reversed_by_journal_number expose the linked reversal entry numbers
        (NULL when unlinked). Includes POSTED and REVERSED entries (status
        column) so reversal pairs net to zero; closing entries carry
        is_closing.'
        """
    )
    op.execute(
        """
        CREATE OR REPLACE VIEW reporting_account_daily_balances AS
        SELECT
            jl.account_id,
            a.code AS account_code,
            a.account_type,
            je.accounting_date,
            SUM(jl.debit) AS total_debit,
            SUM(jl.credit) AS total_credit,
            COUNT(*) AS line_count,
            a.name AS account_name
        FROM journal_entry je
        JOIN journal_line jl ON jl.journal_entry_id = je.id
        JOIN account a ON a.id = jl.account_id
        WHERE je.status IN ('POSTED', 'REVERSED')
        GROUP BY jl.account_id, a.code, a.name, a.account_type,
            je.accounting_date
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_account_daily_balances IS
        'Daily debit/credit totals per account over POSTED and REVERSED journal
        entries, with the account name (account_name) alongside the account
        code and type. Reversal pairs net to zero per day; closing entries are
        included in their accounting date (filter via reporting_journal_lines
        is_closing when a closing-free view is required).'
        """
    )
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
    op.execute(
        """
        CREATE OR REPLACE VIEW reporting_purchase_invoice_lines AS
        SELECT
            'LINE'::text AS row_kind,
            pi.id AS invoice_id,
            pi.document_number,
            pi.invoice_reference,
            pi.document_date,
            pi.accounting_date,
            pi.due_date,
            pi.status,
            pi.purchase_order_id,
            pi.supplier_id,
            pi.warehouse_id,
            pi.ap_control_account_id,
            pi.is_opening,
            (
                SELECT COALESCE(jsonb_agg(dn.id), '[]'::jsonb)
                FROM debit_note dn
                WHERE dn.purchase_invoice_id = pi.id
            ) AS debit_note_ids,
            pil.id AS line_id,
            pil.line_number,
            pil.product_id,
            pil.quantity,
            pil.unit_cost,
            pil.expected_unit_cost,
            pil.price_variance_amount,
            pil.is_stock_line,
            pil.net_amount,
            pil.vat_amount,
            pil.gross_amount,
            pil.vat_code_id,
            pil.vat_rate_pct,
            NULL::text AS charge_description,
            pil.purchase_expense_account_id AS posting_account_id,
            sup.code::text AS supplier_code,
            sup.name::text AS supplier_name,
            po.document_number::text AS purchase_order_number,
            wh.code::text AS warehouse_code,
            wh.name::text AS warehouse_name,
            p.sku::text AS product_code,
            p.description::text AS product_name,
            vc.code::text AS vat_code,
            vc.name::text AS vat_code_name,
            pa.code::text AS posting_account_code,
            pa.name::text AS posting_account_name,
            apa.code::text AS ap_control_account_code,
            apa.name::text AS ap_control_account_name,
            (
                SELECT COALESCE(
                    jsonb_agg(dn.document_number ORDER BY dn.document_number),
                    '[]'::jsonb)
                FROM debit_note dn
                WHERE dn.purchase_invoice_id = pi.id
            ) AS debit_note_numbers
        FROM purchase_invoice pi
        JOIN purchase_invoice_line pil ON pil.purchase_invoice_id = pi.id
        LEFT JOIN supplier sup ON sup.id = pi.supplier_id
        LEFT JOIN purchase_order po ON po.id = pi.purchase_order_id
        LEFT JOIN warehouse wh ON wh.id = pi.warehouse_id
        LEFT JOIN product p ON p.id = pil.product_id
        LEFT JOIN vat_code vc ON vc.id = pil.vat_code_id
        LEFT JOIN account pa ON pa.id = pil.purchase_expense_account_id
        LEFT JOIN account apa ON apa.id = pi.ap_control_account_id
        WHERE pi.status <> 'VOID'
        UNION ALL
        SELECT
            'CHARGE'::text,
            pi.id,
            pi.document_number,
            pi.invoice_reference,
            pi.document_date,
            pi.accounting_date,
            pi.due_date,
            pi.status,
            pi.purchase_order_id,
            pi.supplier_id,
            pi.warehouse_id,
            pi.ap_control_account_id,
            pi.is_opening,
            (
                SELECT COALESCE(jsonb_agg(dn.id), '[]'::jsonb)
                FROM debit_note dn
                WHERE dn.purchase_invoice_id = pi.id
            ),
            pic.id,
            pic.line_number,
            NULL::uuid,
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::boolean,
            COALESCE(pic.override_amount, pic.amount),
            ROUND(
                COALESCE(pic.override_amount, pic.amount)
                * COALESCE(pic.vat_rate_pct, 0) / 100, 2),
            COALESCE(pic.override_amount, pic.amount)
                + ROUND(
                    COALESCE(pic.override_amount, pic.amount)
                    * COALESCE(pic.vat_rate_pct, 0) / 100, 2),
            pic.vat_code_id,
            pic.vat_rate_pct,
            COALESCE(pic.definition_name, pic.definition_code),
            pic.resolved_account_id,
            sup.code::text,
            sup.name::text,
            po.document_number::text,
            wh.code::text,
            wh.name::text,
            NULL::text,
            NULL::text,
            vc.code::text,
            vc.name::text,
            pa.code::text,
            pa.name::text,
            apa.code::text,
            apa.name::text,
            (
                SELECT COALESCE(
                    jsonb_agg(dn.document_number ORDER BY dn.document_number),
                    '[]'::jsonb)
                FROM debit_note dn
                WHERE dn.purchase_invoice_id = pi.id
            )
        FROM purchase_invoice pi
        JOIN purchase_invoice_charge pic ON pic.purchase_invoice_id = pi.id
        LEFT JOIN supplier sup ON sup.id = pi.supplier_id
        LEFT JOIN purchase_order po ON po.id = pi.purchase_order_id
        LEFT JOIN warehouse wh ON wh.id = pi.warehouse_id
        LEFT JOIN vat_code vc ON vc.id = pic.vat_code_id
        LEFT JOIN account pa ON pa.id = pic.resolved_account_id
        LEFT JOIN account apa ON apa.id = pi.ap_control_account_id
        WHERE pi.status <> 'VOID'
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_purchase_invoice_lines IS
        'Purchase invoice lines at line grain as a LINE/CHARGE union (row_kind),
        mirroring reporting_sales_invoice_lines. VOID invoices are excluded
        outright. ap_control_account_id and due_date are the snapshots stamped
        at recording (migration 0042 backfills both; ap_control_account_id is
        NULL when the journal credited several control accounts or none).
        debit_note_ids lists the debit notes raised against this invoice
        (purchase returns); debit_note_numbers carries the same debit notes as
        document numbers ordered by document_number ([] when none). Charge rows
        carry the effective amount as net_amount with VAT recomputed at the
        snapshotted rate; posting_account_id is the purchase-expense account on
        non-stock lines (NULL on stock lines, which clear GRNI) and the
        resolved charge account on charges. Business-readable companions:
        supplier_code and supplier_name, purchase_order_number, warehouse_code
        and warehouse_name, product_code (SKU) and product_name (description)
        on lines (NULL on charges), vat_code and vat_code_name,
        posting_account_code and posting_account_name, ap_control_account_code
        and ap_control_account_name.'
        """
    )
    op.execute(
        """
        CREATE OR REPLACE VIEW reporting_allocations AS
        SELECT
            base.*,
            COALESCE(c.code, s.code) AS party_code,
            COALESCE(c.name, s.name) AS party_name,
            ca.code AS control_account_code,
            ca.name AS control_account_name,
            cn.document_number AS credit_note_number
        FROM (
            SELECT
                'PAYMENT_ALLOCATION'::text AS kind,
                pa.id AS allocation_id,
                pa.status,
                pa.source_type,
                pa.payment_id,
                p.payment_type,
                COALESCE(p.party_type, pc.party_type) AS party_type,
                COALESCE(p.supplier_id, pc.supplier_id, p.customer_id, pc.customer_id)
                    AS party_id,
                pa.purchase_invoice_id,
                pa.sales_invoice_id,
                COALESCE(pi.document_number, si.document_number)
                    AS invoice_document_number,
                COALESCE(pi.document_date, si.document_date) AS invoice_document_date,
                COALESCE(si.due_date, pi.due_date) AS invoice_due_date,
                COALESCE(pi.status, si.status) AS invoice_status,
                COALESCE(
                    si.ar_control_account_id,
                    pi.ap_control_account_id,
                    p.ar_gl_account_id,
                    p.ap_gl_account_id) AS control_account_id,
                p.document_number AS payment_document_number,
                p.document_date AS settlement_document_date,
                p.accounting_date AS settlement_accounting_date,
                p.status AS payment_status,
                p.journal_entry_id,
                pa.amount,
                pa.created_at AS allocation_created_at
            FROM payment_allocation pa
            LEFT JOIN payment p ON p.id = pa.payment_id
            LEFT JOIN party_credit pc ON pc.id = pa.party_credit_id
            LEFT JOIN purchase_invoice pi ON pi.id = pa.purchase_invoice_id
            LEFT JOIN sales_invoice si ON si.id = pa.sales_invoice_id
            UNION ALL
            SELECT
                'CREDIT_NOTE_APPLICATION'::text,
                cn.id,
                cn.status,
                NULL::varchar(20),
                NULL::uuid,
                NULL::varchar(20),
                'CUSTOMER'::varchar(20),
                cn.customer_id,
                NULL::uuid,
                cn.original_invoice_id,
                orig.document_number,
                orig.document_date,
                orig.due_date,
                orig.status,
                cn.ar_control_account_id,
                NULL::varchar(40),
                cn.document_date,
                cn.accounting_date,
                NULL::varchar(20),
                cn.journal_entry_id,
                cn.applied_amount,
                cn.created_at
            FROM sales_invoice cn
            JOIN sales_invoice orig ON orig.id = cn.original_invoice_id
            WHERE cn.invoice_type = 'CREDIT_NOTE'
              AND cn.status <> 'VOID'
              AND cn.applied_amount > 0
            UNION ALL
            SELECT
                'WRITE_OFF'::text,
                wo.id,
                wo.status,
                NULL::varchar(20),
                NULL::uuid,
                NULL::varchar(20),
                'CUSTOMER'::varchar(20),
                si.customer_id,
                NULL::uuid,
                wo.sales_invoice_id,
                si.document_number,
                si.document_date,
                si.due_date,
                si.status,
                COALESCE(wo.ar_control_account_id, si.ar_control_account_id),
                NULL::varchar(40),
                je.document_date,
                je.accounting_date,
                NULL::varchar(20),
                wo.journal_entry_id,
                wo.amount,
                wo.created_at
            FROM write_off_allocation wo
            JOIN sales_invoice si ON si.id = wo.sales_invoice_id
            LEFT JOIN journal_entry je ON je.id = wo.journal_entry_id
        ) base
        LEFT JOIN customer c
            ON base.party_type = 'CUSTOMER' AND c.id = base.party_id
        LEFT JOIN supplier s
            ON base.party_type = 'SUPPLIER' AND s.id = base.party_id
        LEFT JOIN account ca ON ca.id = base.control_account_id
        LEFT JOIN sales_invoice cn
            ON base.kind = 'CREDIT_NOTE_APPLICATION' AND cn.id = base.allocation_id
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_allocations IS
        'How invoices were settled, as a three-way union (kind):
        PAYMENT_ALLOCATION rows from the shared payment aggregate (CASH or
        PARTY_CREDIT sourced; payment columns are NULL for stand-alone credit
        applications), CREDIT_NOTE_APPLICATION rows for the applied portion of
        non-VOID sales credit notes against their original invoice, and
        WRITE_OFF rows from write-off allocations (settlement dates are the
        write-off journal dates). Reversed allocations stay visible with
        status REVERSED: open-balance consumers filter status ACTIVE.
        control_account_id derivation: the invoice snapshotted control (sales
        AR always, purchase AP from migration 0042), falling back to the
        payment snapshotted GL control; credit-note rows use the credit note
        own AR snapshot (the account its journal credited). Business-readable
        companions: party_code and party_name resolved from the customer or
        supplier master via party_type and party_id, control_account_code and
        control_account_name from the account master, and credit_note_number
        (the credit note document number on CREDIT_NOTE_APPLICATION rows, NULL
        otherwise).'
        """
    )
    op.execute(
        """
        CREATE OR REPLACE VIEW reporting_stock_balances AS
        SELECT
            ib.id AS balance_id,
            ib.product_id,
            p.sku AS product_code,
            p.description AS product_name,
            p.wac,
            p.category_id,
            ib.location_id,
            l.code AS location_code,
            l.warehouse_id,
            l.location_type,
            l.is_virtual,
            ib.on_hand,
            ib.allocated,
            pc.code AS category_code,
            pc.name AS category_name,
            wh.code AS warehouse_code,
            wh.name AS warehouse_name,
            l.name AS location_name
        FROM inventory_balance ib
        JOIN product p ON p.id = ib.product_id
        JOIN location l ON l.id = ib.location_id
        LEFT JOIN product_category pc ON pc.id = p.category_id
        LEFT JOIN warehouse wh ON wh.id = l.warehouse_id
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_stock_balances IS
        'Current stock positions at product x location grain with product
        SKU/description/WAC/category and location code/warehouse/type/virtual
        flag. on_hand and allocated are stored separately; available (on_hand
        minus allocated) is derived by consumers. Valuation is on_hand x wac
        (R2R-43). Business-readable companions: category_code and category_name
        from the product category master, warehouse_code and warehouse_name
        from the location warehouse, and location_name from the location
        master.'
        """
    )
    op.execute(
        """
        CREATE OR REPLACE VIEW reporting_stock_movements AS
        SELECT
            sl.id AS stock_log_id,
            sl.created_at,
            sl.product_id,
            sl.location_id,
            sl.lot_id,
            sl.quantity_delta,
            sl.movement_type,
            sl.unit_cost,
            sl.stock_document_id,
            sl.stock_document_line_id,
            sd.document_number,
            sd.document_type,
            sd.status AS document_status,
            sd.source_type AS document_source_type,
            sd.source_id AS document_source_id,
            sl.source_type AS log_source_type,
            sl.source_id AS log_source_id,
            sd.warehouse_id,
            p.sku AS product_code,
            p.description AS product_name,
            l.code AS location_code,
            l.name AS location_name,
            wh.code AS warehouse_code,
            wh.name AS warehouse_name,
            il.lot_number,
            il.serial_number,
            il.expiry_date AS lot_expiry_date
        FROM stock_log sl
        JOIN stock_document sd ON sd.id = sl.stock_document_id
        LEFT JOIN product p ON p.id = sl.product_id
        LEFT JOIN location l ON l.id = sl.location_id
        LEFT JOIN warehouse wh ON wh.id = sd.warehouse_id
        LEFT JOIN inventory_lot il ON il.id = sl.lot_id
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_stock_movements IS
        'Append-only stock movements joined to their stock document header
        (document type, number, source lineage and warehouse). Reversed
        documents stay visible with document_status REVERSED alongside their
        POSTED reversal document; consumers net by movement_type or filter
        document_status. Business-readable companions: product_code (SKU) and
        product_name (description), location_code and location_name,
        warehouse_code and warehouse_name from the stock document warehouse,
        and lot_number, serial_number and lot_expiry_date from the lot master
        (NULL when the movement carries no lot).'
        """
    )


def downgrade() -> None:
    for view_name in reversed(_VIEW_NAMES):
        op.execute(f"DROP VIEW IF EXISTS {view_name}")
    _create_original_views()


def _create_original_views() -> None:
    op.execute(
        """
        CREATE VIEW reporting_journal_lines AS
        SELECT
            je.id AS journal_entry_id,
            je.journal_number,
            je.accounting_date,
            je.document_date,
            je.status,
            je.is_closing,
            je.reverses_id,
            je.reversed_by_id,
            je.source_type,
            je.source_id,
            je.description AS entry_description,
            jl.id AS journal_line_id,
            jl.line_number,
            jl.account_id,
            jl.debit,
            jl.credit,
            jl.description AS line_description,
            a.code AS account_code,
            a.name AS account_name,
            a.account_type,
            a.is_header,
            a.is_control,
            COALESCE(dims.dimensions, '{}'::jsonb) AS dimensions,
            COALESCE(dims.dimension_value_ids, '{}'::jsonb) AS dimension_value_ids
        FROM journal_entry je
        JOIN journal_line jl ON jl.journal_entry_id = je.id
        JOIN account a ON a.id = jl.account_id
        LEFT JOIN LATERAL (
            SELECT
                jsonb_object_agg(jld.dimension_code, jld.value_code) AS dimensions,
                jsonb_object_agg(jld.dimension_code, jld.value_id::text)
                    AS dimension_value_ids
            FROM journal_line_dimension jld
            WHERE jld.journal_line_id = jl.id
        ) dims ON true
        WHERE je.status IN ('POSTED', 'REVERSED')
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_journal_lines IS
        'Posted journal lines at line grain with account snapshot and the DIM-02
        dimension maps aggregated per line. dimensions is a JSONB object
        {dimension_code: value_code} and dimension_value_ids is
        {dimension_code: value_id text}; both are {} when the line carries no
        dimensions. Includes POSTED and REVERSED entries (status column) so
        reversal pairs net to zero; closing entries carry is_closing.'
        """
    )
    op.execute(
        """
        CREATE VIEW reporting_account_daily_balances AS
        SELECT
            jl.account_id,
            a.code AS account_code,
            a.account_type,
            je.accounting_date,
            SUM(jl.debit) AS total_debit,
            SUM(jl.credit) AS total_credit,
            COUNT(*) AS line_count
        FROM journal_entry je
        JOIN journal_line jl ON jl.journal_entry_id = je.id
        JOIN account a ON a.id = jl.account_id
        WHERE je.status IN ('POSTED', 'REVERSED')
        GROUP BY jl.account_id, a.code, a.account_type, je.accounting_date
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_account_daily_balances IS
        'Daily debit/credit totals per account over POSTED and REVERSED journal
        entries. Reversal pairs net to zero per day; closing entries are
        included in their accounting date (filter via reporting_journal_lines
        is_closing when a closing-free view is required).'
        """
    )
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
            sil.revenue_account_id AS posting_account_id
        FROM sales_invoice si
        JOIN sales_invoice_line sil ON sil.sales_invoice_id = si.id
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
            sic.resolved_account_id
        FROM sales_invoice si
        JOIN sales_invoice_charge sic ON sic.sales_invoice_id = si.id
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
        charge account on charges.'
        """
    )
    op.execute(
        """
        CREATE VIEW reporting_purchase_invoice_lines AS
        SELECT
            'LINE'::text AS row_kind,
            pi.id AS invoice_id,
            pi.document_number,
            pi.invoice_reference,
            pi.document_date,
            pi.accounting_date,
            pi.due_date,
            pi.status,
            pi.purchase_order_id,
            pi.supplier_id,
            pi.warehouse_id,
            pi.ap_control_account_id,
            pi.is_opening,
            (
                SELECT COALESCE(jsonb_agg(dn.id), '[]'::jsonb)
                FROM debit_note dn
                WHERE dn.purchase_invoice_id = pi.id
            ) AS debit_note_ids,
            pil.id AS line_id,
            pil.line_number,
            pil.product_id,
            pil.quantity,
            pil.unit_cost,
            pil.expected_unit_cost,
            pil.price_variance_amount,
            pil.is_stock_line,
            pil.net_amount,
            pil.vat_amount,
            pil.gross_amount,
            pil.vat_code_id,
            pil.vat_rate_pct,
            NULL::text AS charge_description,
            pil.purchase_expense_account_id AS posting_account_id
        FROM purchase_invoice pi
        JOIN purchase_invoice_line pil ON pil.purchase_invoice_id = pi.id
        WHERE pi.status <> 'VOID'
        UNION ALL
        SELECT
            'CHARGE'::text,
            pi.id,
            pi.document_number,
            pi.invoice_reference,
            pi.document_date,
            pi.accounting_date,
            pi.due_date,
            pi.status,
            pi.purchase_order_id,
            pi.supplier_id,
            pi.warehouse_id,
            pi.ap_control_account_id,
            pi.is_opening,
            (
                SELECT COALESCE(jsonb_agg(dn.id), '[]'::jsonb)
                FROM debit_note dn
                WHERE dn.purchase_invoice_id = pi.id
            ),
            pic.id,
            pic.line_number,
            NULL::uuid,
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::numeric(18, 4),
            NULL::boolean,
            COALESCE(pic.override_amount, pic.amount),
            ROUND(
                COALESCE(pic.override_amount, pic.amount)
                * COALESCE(pic.vat_rate_pct, 0) / 100, 2),
            COALESCE(pic.override_amount, pic.amount)
                + ROUND(
                    COALESCE(pic.override_amount, pic.amount)
                    * COALESCE(pic.vat_rate_pct, 0) / 100, 2),
            pic.vat_code_id,
            pic.vat_rate_pct,
            COALESCE(pic.definition_name, pic.definition_code),
            pic.resolved_account_id
        FROM purchase_invoice pi
        JOIN purchase_invoice_charge pic ON pic.purchase_invoice_id = pi.id
        WHERE pi.status <> 'VOID'
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_purchase_invoice_lines IS
        'Purchase invoice lines at line grain as a LINE/CHARGE union (row_kind),
        mirroring reporting_sales_invoice_lines. VOID invoices are excluded
        outright. ap_control_account_id and due_date are the snapshots stamped
        at recording (migration 0042 backfills both; ap_control_account_id is
        NULL when the journal credited several control accounts or none).
        debit_note_ids lists the debit notes raised against this invoice
        (purchase returns). Charge rows carry the effective amount as
        net_amount with VAT recomputed at the snapshotted rate;
        posting_account_id is the purchase-expense account on non-stock lines
        (NULL on stock lines, which clear GRNI) and the resolved charge
        account on charges.'
        """
    )
    op.execute(
        """
        CREATE VIEW reporting_allocations AS
        SELECT
            'PAYMENT_ALLOCATION'::text AS kind,
            pa.id AS allocation_id,
            pa.status,
            pa.source_type,
            pa.payment_id,
            p.payment_type,
            COALESCE(p.party_type, pc.party_type) AS party_type,
            COALESCE(p.supplier_id, pc.supplier_id, p.customer_id, pc.customer_id)
                AS party_id,
            pa.purchase_invoice_id,
            pa.sales_invoice_id,
            COALESCE(pi.document_number, si.document_number)
                AS invoice_document_number,
            COALESCE(pi.document_date, si.document_date) AS invoice_document_date,
            COALESCE(si.due_date, pi.due_date) AS invoice_due_date,
            COALESCE(pi.status, si.status) AS invoice_status,
            COALESCE(
                si.ar_control_account_id,
                pi.ap_control_account_id,
                p.ar_gl_account_id,
                p.ap_gl_account_id) AS control_account_id,
            p.document_number AS payment_document_number,
            p.document_date AS settlement_document_date,
            p.accounting_date AS settlement_accounting_date,
            p.status AS payment_status,
            p.journal_entry_id,
            pa.amount,
            pa.created_at AS allocation_created_at
        FROM payment_allocation pa
        LEFT JOIN payment p ON p.id = pa.payment_id
        LEFT JOIN party_credit pc ON pc.id = pa.party_credit_id
        LEFT JOIN purchase_invoice pi ON pi.id = pa.purchase_invoice_id
        LEFT JOIN sales_invoice si ON si.id = pa.sales_invoice_id
        UNION ALL
        SELECT
            'CREDIT_NOTE_APPLICATION'::text,
            cn.id,
            cn.status,
            NULL::varchar(20),
            NULL::uuid,
            NULL::varchar(20),
            'CUSTOMER'::varchar(20),
            cn.customer_id,
            NULL::uuid,
            cn.original_invoice_id,
            orig.document_number,
            orig.document_date,
            orig.due_date,
            orig.status,
            cn.ar_control_account_id,
            NULL::varchar(40),
            cn.document_date,
            cn.accounting_date,
            NULL::varchar(20),
            cn.journal_entry_id,
            cn.applied_amount,
            cn.created_at
        FROM sales_invoice cn
        JOIN sales_invoice orig ON orig.id = cn.original_invoice_id
        WHERE cn.invoice_type = 'CREDIT_NOTE'
          AND cn.status <> 'VOID'
          AND cn.applied_amount > 0
        UNION ALL
        SELECT
            'WRITE_OFF'::text,
            wo.id,
            wo.status,
            NULL::varchar(20),
            NULL::uuid,
            NULL::varchar(20),
            'CUSTOMER'::varchar(20),
            si.customer_id,
            NULL::uuid,
            wo.sales_invoice_id,
            si.document_number,
            si.document_date,
            si.due_date,
            si.status,
            COALESCE(wo.ar_control_account_id, si.ar_control_account_id),
            NULL::varchar(40),
            je.document_date,
            je.accounting_date,
            NULL::varchar(20),
            wo.journal_entry_id,
            wo.amount,
            wo.created_at
        FROM write_off_allocation wo
        JOIN sales_invoice si ON si.id = wo.sales_invoice_id
        LEFT JOIN journal_entry je ON je.id = wo.journal_entry_id
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_allocations IS
        'How invoices were settled, as a three-way union (kind):
        PAYMENT_ALLOCATION rows from the shared payment aggregate (CASH or
        PARTY_CREDIT sourced; payment columns are NULL for stand-alone credit
        applications), CREDIT_NOTE_APPLICATION rows for the applied portion of
        non-VOID sales credit notes against their original invoice, and
        WRITE_OFF rows from write-off allocations (settlement dates are the
        write-off journal dates). Reversed allocations stay visible with
        status REVERSED: open-balance consumers filter status ACTIVE.
        control_account_id derivation: the invoice snapshotted control (sales
        AR always, purchase AP from migration 0042), falling back to the
        payment snapshotted GL control; credit-note rows use the credit note
        own AR snapshot (the account its journal credited).'
        """
    )
    op.execute(
        """
        CREATE VIEW reporting_stock_balances AS
        SELECT
            ib.id AS balance_id,
            ib.product_id,
            p.sku AS product_code,
            p.description AS product_name,
            p.wac,
            p.category_id,
            ib.location_id,
            l.code AS location_code,
            l.warehouse_id,
            l.location_type,
            l.is_virtual,
            ib.on_hand,
            ib.allocated
        FROM inventory_balance ib
        JOIN product p ON p.id = ib.product_id
        JOIN location l ON l.id = ib.location_id
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_stock_balances IS
        'Current stock positions at product x location grain with product
        SKU/description/WAC/category and location code/warehouse/type/virtual
        flag. on_hand and allocated are stored separately; available (on_hand
        minus allocated) is derived by consumers. Valuation is on_hand x wac
        (R2R-43).'
        """
    )
    op.execute(
        """
        CREATE VIEW reporting_stock_movements AS
        SELECT
            sl.id AS stock_log_id,
            sl.created_at,
            sl.product_id,
            sl.location_id,
            sl.lot_id,
            sl.quantity_delta,
            sl.movement_type,
            sl.unit_cost,
            sl.stock_document_id,
            sl.stock_document_line_id,
            sd.document_number,
            sd.document_type,
            sd.status AS document_status,
            sd.source_type AS document_source_type,
            sd.source_id AS document_source_id,
            sl.source_type AS log_source_type,
            sl.source_id AS log_source_id,
            sd.warehouse_id
        FROM stock_log sl
        JOIN stock_document sd ON sd.id = sl.stock_document_id
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_stock_movements IS
        'Append-only stock movements joined to their stock document header
        (document type, number, source lineage and warehouse). Reversed
        documents stay visible with document_status REVERSED alongside their
        POSTED reversal document; consumers net by movement_type or filter
        document_status.'
        """
    )
