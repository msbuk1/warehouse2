"""Delivery terms and goods-in instructions (feature 41, slices 2 and 3, SIT-06).

Revision ID: 20261228_0070
Revises: 20261228_0069
Create Date: 2026-12-28

Adds the ``incoterm`` table with the 11 rules of Incoterms 2020, and the three
delivery term columns to ``supplier`` and ``item_supplier``. The supplier's
terms also go at the end of ``reporting_suppliers``, written by
``python -m app.domains.reporting.view_builder``. ``warehouse`` gains
``goods_in_instructions``.

The downgrade removes the terms held on suppliers and supplier items, and the
instructions held on warehouses. It drops
and creates the view again, so re-run ``docs/reporting-role.sql`` afterwards.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261228_0070"
down_revision: str | None = "20261228_0069"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_VERSION = "2020"
# (code, name, transport mode, seller unloads), in the order the ICC lists them.
_RULES = (
    ("EXW", "Ex Works", "ANY", False),
    ("FCA", "Free Carrier", "ANY", False),
    ("CPT", "Carriage Paid To", "ANY", False),
    ("CIP", "Carriage and Insurance Paid To", "ANY", False),
    ("DAP", "Delivered at Place", "ANY", False),
    ("DPU", "Delivered at Place Unloaded", "ANY", True),
    ("DDP", "Delivered Duty Paid", "ANY", False),
    ("FAS", "Free Alongside Ship", "SEA", False),
    ("FOB", "Free On Board", "SEA", False),
    ("CFR", "Cost and Freight", "SEA", False),
    ("CIF", "Cost, Insurance and Freight", "SEA", False),
)
_TABLES = ("supplier", "item_supplier")
_CHECKS = {
    "incoterm_complete": "(incoterm_code IS NULL) = (incoterm_version IS NULL)",
    "incoterm_location_present": (
        "incoterm_location IS NULL OR (incoterm_code IS NOT NULL "
        "AND length(btrim(incoterm_location)) > 0)"
    ),
}


def upgrade() -> None:
    incoterm = op.create_table(
        "incoterm",
        sa.Column("code", sa.String(3), nullable=False),
        sa.Column("version", sa.String(4), nullable=False),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("transport_mode", sa.String(3), nullable=False),
        sa.Column("seller_unloads", sa.Boolean(), nullable=False),
        sa.Column("requires_named_place", sa.Boolean(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("row_version", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.PrimaryKeyConstraint("code", "version", name=op.f("pk_incoterm")),
        sa.CheckConstraint("code ~ '^[A-Z]{3}$'", name=op.f("ck_incoterm_code_format")),
        sa.CheckConstraint("version ~ '^[0-9]{4}$'", name=op.f("ck_incoterm_version_format")),
        sa.CheckConstraint(
            "transport_mode IN ('ANY', 'SEA')", name=op.f("ck_incoterm_transport_mode_allowed")
        ),
    )
    op.bulk_insert(
        incoterm,
        [
            {
                "code": code,
                "version": _VERSION,
                "name": name,
                "transport_mode": mode,
                "seller_unloads": unloads,
                "requires_named_place": True,
                "sort_order": position,
            }
            for position, (code, name, mode, unloads) in enumerate(_RULES, start=1)
        ],
    )
    for table in _TABLES:
        op.add_column(table, sa.Column("incoterm_code", sa.String(3), nullable=True))
        op.add_column(table, sa.Column("incoterm_version", sa.String(4), nullable=True))
        op.add_column(table, sa.Column("incoterm_location", sa.String(100), nullable=True))
        op.create_foreign_key(
            op.f(f"fk_{table}_incoterm"),
            table,
            "incoterm",
            ["incoterm_code", "incoterm_version"],
            ["code", "version"],
            ondelete="RESTRICT",
        )
        for check, condition in _CHECKS.items():
            op.create_check_constraint(op.f(f"ck_{table}_{check}"), table, condition)
    op.execute(
        """
        CREATE OR REPLACE VIEW reporting_suppliers AS
        SELECT
            r.id AS supplier_id,
            r.code::text AS supplier_code,
            r.name::text AS supplier_name,
            r.payment_term_id AS payment_term_id,
            payment_term_ref.code::text AS payment_term_code,
            payment_term_ref.name::text AS payment_term_name,
            r.lead_time_days AS lead_time_days,
            r.currency::text AS currency,
            r.vat_registration_number::text AS vat_registration_number,
            r.tax_status::text AS tax_status,
            r.vat_code_id AS vat_code_id,
            vat_code_ref.code::text AS vat_code,
            vat_code_ref.name::text AS vat_code_name,
            r.city::text AS city,
            r.county::text AS county,
            r.postcode::text AS postcode,
            r.country_code::text AS country_code,
            r.is_active AS is_active,
            r.version AS version,
            r.created_at AS created_at,
            r.updated_at AS updated_at,
            r.incoterm_code::text AS incoterm_code,
            r.incoterm_version::text AS incoterm_version,
            r.incoterm_location::text AS incoterm_location
        FROM supplier r
        LEFT JOIN payment_term payment_term_ref ON payment_term_ref.id = r.payment_term_id
        LEFT JOIN vat_code vat_code_ref ON vat_code_ref.id = r.vat_code_id
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_suppliers IS
        'One row per supplier, active or not. Open fields only (INS-07). Generated from '
        'the field catalogue; do not edit by hand.'
        """
    )
    op.add_column("warehouse", sa.Column("goods_in_instructions", sa.String(500), nullable=True))
    op.create_check_constraint(
        op.f("ck_warehouse_goods_in_instructions_present"),
        "warehouse",
        "goods_in_instructions IS NULL OR length(btrim(goods_in_instructions)) >= 1",
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("ck_warehouse_goods_in_instructions_present"), "warehouse", type_="check"
    )
    op.drop_column("warehouse", "goods_in_instructions")
    op.execute("DROP VIEW IF EXISTS reporting_suppliers")
    op.execute(
        """
        CREATE VIEW reporting_suppliers AS
        SELECT r.id AS supplier_id,
            (r.code)::text AS supplier_code,
            (r.name)::text AS supplier_name,
            r.payment_term_id,
            (payment_term_ref.code)::text AS payment_term_code,
            (payment_term_ref.name)::text AS payment_term_name,
            r.lead_time_days,
            (r.currency)::text AS currency,
            (r.vat_registration_number)::text AS vat_registration_number,
            (r.tax_status)::text AS tax_status,
            r.vat_code_id,
            (vat_code_ref.code)::text AS vat_code,
            (vat_code_ref.name)::text AS vat_code_name,
            (r.city)::text AS city,
            (r.county)::text AS county,
            (r.postcode)::text AS postcode,
            (r.country_code)::text AS country_code,
            r.is_active,
            r.version,
            r.created_at,
            r.updated_at
           FROM ((supplier r
             LEFT JOIN payment_term payment_term_ref ON ((payment_term_ref.id = r.payment_term_id)))
             LEFT JOIN vat_code vat_code_ref ON ((vat_code_ref.id = r.vat_code_id)))
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_suppliers IS
        'One row per supplier, active or not. Open fields only (INS-07). Generated from '
        'the field catalogue; do not edit by hand.'
        """
    )
    for table in reversed(_TABLES):
        for check in _CHECKS:
            op.drop_constraint(op.f(f"ck_{table}_{check}"), table, type_="check")
        op.drop_constraint(op.f(f"fk_{table}_incoterm"), table, type_="foreignkey")
        for column in ("incoterm_location", "incoterm_version", "incoterm_code"):
            op.drop_column(table, column)
    op.drop_table("incoterm")
