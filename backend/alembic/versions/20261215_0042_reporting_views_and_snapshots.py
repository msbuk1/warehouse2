"""Reporting views, export records and AP snapshots (feature 21, chunk 0).

Revision ID: 20261215_0042
Revises: 20261215_0041
Create Date: 2026-12-15

Schema groundwork for reporting and dashboard (feature 21): the seven
approved reporting views later chunks (and feature 22) read, the
``report_export`` record for asynchronous CSV exports, and the purchase
invoice snapshots aged AP needs (due date and AP control account, mirroring
the snapshotted AR control on sales invoices). ``is_opening`` lands on both
invoice tables so the VAT return can exclude cutover items (R2R-62); no
write path sets it yet.

Backfill (SQL only, no application imports): existing purchase invoices get
``ap_control_account_id`` from the single distinct LIABILITY control account
credited on their ``PURCHASE_INVOICE`` journal (multiple distinct accounts,
or no journal at all for zero-total invoices, leave it NULL), and
``due_date`` from document date plus the supplier payment-term days
(fallback 0). Downgrade drops the columns, so the backfilled values are
lossy by nature — re-upgrading recomputes them from the same sources.

View conventions (one, applied consistently):

- Journal views (``reporting_journal_lines``,
  ``reporting_account_daily_balances``) keep POSTED and REVERSED entries
  with a ``status`` column: reversal pairs net to zero and consumers decide
  whether to net or filter.
- Document views (``reporting_sales_invoice_lines``,
  ``reporting_purchase_invoice_lines``) exclude VOID invoices outright;
  the ``status`` column still distinguishes the live states. Consumers
  never re-include a voided document.
- ``reporting_allocations`` and ``reporting_stock_movements`` keep reversed
  rows with a status column (``status`` / ``document_status``); open-balance
  consumers filter to ACTIVE / POSTED respectively.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261215_0042"
down_revision: str | None = "20261215_0041"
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
    # -- is_opening markers (R2R-62) -------------------------------------------
    op.add_column(
        "sales_invoice",
        sa.Column(
            "is_opening",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
    )
    op.create_index(
        "ix_sales_invoice_is_opening",
        "sales_invoice",
        ["is_opening"],
        unique=False,
        postgresql_where=sa.text("is_opening"),
    )
    op.add_column(
        "purchase_invoice",
        sa.Column(
            "is_opening",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
    )
    op.create_index(
        "ix_purchase_invoice_is_opening",
        "purchase_invoice",
        ["is_opening"],
        unique=False,
        postgresql_where=sa.text("is_opening"),
    )

    # -- purchase invoice AP snapshots (feature 21 aged AP) --------------------
    op.add_column(
        "purchase_invoice",
        sa.Column("due_date", sa.Date(), nullable=True),
    )
    op.add_column(
        "purchase_invoice",
        sa.Column("ap_control_account_id", sa.UUID(), nullable=True),
    )
    op.create_foreign_key(
        op.f("fk_purchase_invoice_ap_control_account_id_account"),
        "purchase_invoice",
        "account",
        ["ap_control_account_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_check_constraint(
        op.f("ck_purchase_invoice_due_date_consistent"),
        "purchase_invoice",
        "due_date IS NULL OR due_date >= document_date",
    )
    op.create_index(
        "ix_purchase_invoice_ap_control_account_id",
        "purchase_invoice",
        ["ap_control_account_id"],
        unique=False,
    )
    op.create_index(
        "ix_purchase_invoice_due_date",
        "purchase_invoice",
        ["due_date"],
        unique=False,
    )

    # Backfill AP control: the one distinct LIABILITY control account credited
    # on the invoice journal; zero or several distinct accounts stay NULL
    # (zero-total invoices have no journal and are correct at NULL).
    op.execute(
        """
        UPDATE purchase_invoice pi
        SET ap_control_account_id = (
            SELECT CASE WHEN COUNT(DISTINCT jl.account_id) = 1
                        THEN MIN(jl.account_id::text)::uuid END
            FROM journal_entry je
            JOIN journal_line jl ON jl.journal_entry_id = je.id
            JOIN account a ON a.id = jl.account_id
            WHERE je.source_type = 'PURCHASE_INVOICE'
              AND je.source_id = pi.id::text
              AND jl.credit > 0
              AND a.account_type = 'LIABILITY'
              AND a.is_control
        )
        WHERE pi.ap_control_account_id IS NULL
        """
    )
    # Backfill due dates: document date plus supplier payment-term days
    # (fallback 0 days when the supplier carries no term).
    op.execute(
        """
        UPDATE purchase_invoice pi
        SET due_date = CASE WHEN pi.document_date IS NULL THEN NULL
                            ELSE pi.document_date + COALESCE(pt.days, 0) END
        FROM supplier s
        LEFT JOIN payment_term pt ON pt.id = s.payment_term_id
        WHERE s.id = pi.supplier_id
          AND pi.due_date IS NULL
        """
    )

    # -- report_export (feature 21 async exports, X-23) ------------------------
    op.create_table(
        "report_export",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "job_id",
            sa.UUID(),
            nullable=False,
        ),
        sa.Column("report_key", sa.Text(), nullable=False),
        sa.Column(
            "params",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "columns",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("requested_by", sa.Text(), nullable=True),
        sa.Column("requested_by_user_id", sa.UUID(), nullable=True),
        sa.Column("sha256", sa.Text(), nullable=True),
        sa.Column("byte_size", sa.BigInteger(), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "byte_size IS NULL OR byte_size >= 0",
            name=op.f("ck_report_export_byte_size_non_negative"),
        ),
        sa.CheckConstraint(
            "jsonb_typeof(columns) = 'array'",
            name=op.f("ck_report_export_columns_array"),
        ),
        sa.CheckConstraint(
            "jsonb_typeof(params) = 'object'",
            name=op.f("ck_report_export_params_object"),
        ),
        sa.CheckConstraint(
            "length(btrim(report_key)) BETWEEN 1 AND 100",
            name=op.f("ck_report_export_report_key_present"),
        ),
        sa.CheckConstraint(
            "requested_by IS NULL OR length(btrim(requested_by)) BETWEEN 1 AND 100",
            name=op.f("ck_report_export_requested_by_present"),
        ),
        sa.CheckConstraint(
            "sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'",
            name=op.f("ck_report_export_sha256_format"),
        ),
        sa.ForeignKeyConstraint(
            ["job_id"],
            ["job.id"],
            name=op.f("fk_report_export_job_id_job"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["requested_by_user_id"],
            ["app_user.id"],
            name=op.f("fk_report_export_requested_by_user_id_app_user"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_report_export")),
        sa.UniqueConstraint("job_id", name="uq_report_export_job_id"),
    )
    op.create_index("ix_report_export_expires_at", "report_export", ["expires_at"], unique=False)
    op.create_index(
        "ix_report_export_requested_by", "report_export", ["requested_by"], unique=False
    )
    op.create_index(
        "ix_report_export_requested_by_user_id",
        "report_export",
        ["requested_by_user_id"],
        unique=False,
    )

    # -- reporting views (approved list for feature 22) -------------------------
    _create_views()


def _create_views() -> None:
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


def downgrade() -> None:
    for view_name in reversed(_VIEW_NAMES):
        op.execute(f"DROP VIEW IF EXISTS {view_name}")
    op.drop_index("ix_report_export_requested_by_user_id", table_name="report_export")
    op.drop_index("ix_report_export_requested_by", table_name="report_export")
    op.drop_index("ix_report_export_expires_at", table_name="report_export")
    op.drop_table("report_export")
    op.drop_index("ix_purchase_invoice_due_date", table_name="purchase_invoice")
    op.drop_index("ix_purchase_invoice_ap_control_account_id", table_name="purchase_invoice")
    op.drop_constraint(
        op.f("ck_purchase_invoice_due_date_consistent"),
        "purchase_invoice",
        type_="check",
    )
    op.drop_constraint(
        op.f("fk_purchase_invoice_ap_control_account_id_account"),
        "purchase_invoice",
        type_="foreignkey",
    )
    op.drop_column("purchase_invoice", "ap_control_account_id")
    op.drop_column("purchase_invoice", "due_date")
    op.drop_index("ix_purchase_invoice_is_opening", table_name="purchase_invoice")
    op.drop_column("purchase_invoice", "is_opening")
    op.drop_index("ix_sales_invoice_is_opening", table_name="sales_invoice")
    op.drop_column("sales_invoice", "is_opening")
