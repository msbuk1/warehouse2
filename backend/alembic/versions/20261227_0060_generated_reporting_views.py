"""Generate reporting views from the field catalogue (feature 40, INS-07).

Revision ID: 20261227_0060
Revises: 20261227_0059
Create Date: 2026-12-27

Views: reporting_customers, reporting_suppliers, reporting_products.

Written by ``python -m app.domains.reporting.view_builder``. Re-run
``docs/reporting-role.sql`` after upgrading or downgrading: a view that is new
or has been dropped and created again has no grants.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261227_0060"
down_revision: str | None = "20261227_0059"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        CREATE VIEW reporting_customers AS
        SELECT
            r.id AS customer_id,
            r.code::text AS customer_code,
            r.name::text AS customer_name,
            r.customer_group_id AS customer_group_id,
            customer_group_ref.code::text AS customer_group_code,
            customer_group_ref.name::text AS customer_group_name,
            r.payment_term_id AS payment_term_id,
            payment_term_ref.code::text AS payment_term_code,
            payment_term_ref.name::text AS payment_term_name,
            r.credit_limit AS credit_limit,
            r.credit_hold AS credit_hold,
            r.credit_warn_only AS credit_warn_only,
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
            r.updated_at AS updated_at
        FROM customer r
        LEFT JOIN customer_group customer_group_ref ON customer_group_ref.id = r.customer_group_id
        LEFT JOIN payment_term payment_term_ref ON payment_term_ref.id = r.payment_term_id
        LEFT JOIN vat_code vat_code_ref ON vat_code_ref.id = r.vat_code_id
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_customers IS
        'One row per customer, active or not. Open fields only (INS-07). Generated from '
        'the field catalogue; do not edit by hand.'
        """
    )
    op.execute(
        """
        CREATE VIEW reporting_suppliers AS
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
            r.updated_at AS updated_at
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
    op.execute(
        """
        CREATE VIEW reporting_products AS
        SELECT
            r.id AS product_id,
            r.sku::text AS product_code,
            r.description::text AS product_name,
            r.category_id AS category_id,
            category_ref.code::text AS category_code,
            category_ref.name::text AS category_name,
            r.type_id AS type_id,
            type_ref.code::text AS type_code,
            type_ref.name::text AS type_name,
            r.uom_id AS uom_id,
            uom_ref.code::text AS uom_code,
            uom_ref.description::text AS uom_name,
            r.sales_uom_id AS sales_uom_id,
            sales_uom_ref.code::text AS sales_uom_code,
            sales_uom_ref.description::text AS sales_uom_name,
            r.sales_uom_conversion AS sales_uom_conversion,
            r.retail_price AS retail_price,
            r.wac AS wac,
            r.vat_code_id AS vat_code_id,
            vat_code_ref.code::text AS vat_code,
            vat_code_ref.name::text AS vat_code_name,
            r.lead_time_days AS lead_time_days,
            r.net_weight_kg AS net_weight_kg,
            r.gross_weight_kg AS gross_weight_kg,
            r.unit_volume_m3 AS unit_volume_m3,
            r.lot_tracked AS lot_tracked,
            r.lot_policy::text AS lot_policy,
            r.serial_tracked AS serial_tracked,
            r.expiry_tracked AS expiry_tracked,
            r.is_active AS is_active,
            r.version AS version,
            r.created_at AS created_at,
            r.updated_at AS updated_at
        FROM product r
        LEFT JOIN product_category category_ref ON category_ref.id = r.category_id
        LEFT JOIN product_type type_ref ON type_ref.id = r.type_id
        LEFT JOIN uom uom_ref ON uom_ref.id = r.uom_id
        LEFT JOIN uom sales_uom_ref ON sales_uom_ref.id = r.sales_uom_id
        LEFT JOIN vat_code vat_code_ref ON vat_code_ref.id = r.vat_code_id
        """
    )
    op.execute(
        """
        COMMENT ON VIEW reporting_products IS
        'One row per product, active or not. Open fields only (INS-07). Generated from '
        'the field catalogue; do not edit by hand.'
        """
    )


def downgrade() -> None:
    op.execute("DROP VIEW IF EXISTS reporting_customers")
    op.execute("DROP VIEW IF EXISTS reporting_suppliers")
    op.execute("DROP VIEW IF EXISTS reporting_products")
