"""Post-build amendments to features 03/04/05/06 (X-33/34, R2R-84..87, O2C-38, P2I-36..40).

Revision ID: 20261209_0018
Revises: 20261208_0017
Create Date: 2026-12-09

Adds: ``app_user.email`` (nullable, functional unique index on lower(email));
product ``sales_uom_id``/``sales_uom_conversion``/``vat_code_id``/``expiry_tracked``;
``warehouse.address``; ``location.location_type`` with a backfill (legacy
virtual rows map to IN_TRANSIT because the true kind is unknowable — dev-DB
virtual rows were RECV/DISP/STAGING zones, so this is approximate and flagged
for coordinator review); ``product_warehouse.allow_negative_stock`` /
``default_location_id`` / ``version``; the supplier/customer structured postal
address block and nullable ``vat_code_id`` defaults; ``customer_bank_details``
(encrypted 1:1 mirror of supplier bank details); ``payment_method`` seeded with
BACS/CHEQUE/CARD/TRANSFER (R2R-84); ``product_barcode`` (P2I-37);
``item_supplier`` (P2I-36); ``account.description``; and
``vat_code.applies_to`` defaulting to BOTH (R2R-87).

Quantities stored here (sales conversion, MOQ, order multiple) are
NUMERIC(18,4), mirroring ``uom.conversion_factor`` (the shared ``Quantity``
type); unit cost is money NUMERIC(18,4). The downgrade drops everything added
here in reverse dependency order; the location_type backfill is lossy by
design (type information did not exist before this revision).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261209_0018"
down_revision: str | None = "20261208_0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _id_column() -> sa.Column:
    return sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False)


def _timestamps() -> list[sa.Column]:
    return [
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
    ]


def _master_columns() -> list[sa.Column]:
    return [
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column(
            "created_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        sa.Column(
            "updated_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        *_timestamps(),
    ]


def _master_checks(table: str) -> list[sa.CheckConstraint]:
    return [
        sa.CheckConstraint("version >= 1", name=f"ck_{table}_version_positive"),
        sa.CheckConstraint("length(btrim(created_by)) > 0", name=f"ck_{table}_created_by_present"),
        sa.CheckConstraint("length(btrim(updated_by)) > 0", name=f"ck_{table}_updated_by_present"),
    ]


def _address_columns() -> list[sa.Column]:
    return [
        sa.Column("address_line1", sa.String(length=200), nullable=True),
        sa.Column("address_line2", sa.String(length=200), nullable=True),
        sa.Column("city", sa.String(length=100), nullable=True),
        sa.Column("county", sa.String(length=100), nullable=True),
        sa.Column("postcode", sa.String(length=20), nullable=True),
        sa.Column("country_code", sa.String(length=3), nullable=True),
        sa.Column("vat_code_id", postgresql.UUID(as_uuid=True), nullable=True),
    ]


def _address_checks(table: str) -> list[tuple[str, str]]:
    return [
        (
            f"ck_{table}_address_line1_present",
            "address_line1 IS NULL OR length(btrim(address_line1)) BETWEEN 1 AND 200",
        ),
        (
            f"ck_{table}_address_line2_present",
            "address_line2 IS NULL OR length(btrim(address_line2)) BETWEEN 1 AND 200",
        ),
        (f"ck_{table}_city_present", "city IS NULL OR length(btrim(city)) BETWEEN 1 AND 100"),
        (
            f"ck_{table}_county_present",
            "county IS NULL OR length(btrim(county)) BETWEEN 1 AND 100",
        ),
        (
            f"ck_{table}_postcode_present",
            "postcode IS NULL OR length(btrim(postcode)) BETWEEN 1 AND 20",
        ),
        (
            f"ck_{table}_country_code_format",
            "country_code IS NULL "
            "OR (length(country_code) BETWEEN 2 AND 3 AND country_code = upper(country_code))",
        ),
    ]


def upgrade() -> None:
    # Feature 03 (X-34): optional contact email, unique case-insensitively.
    op.add_column("app_user", sa.Column("email", sa.String(length=255), nullable=True))
    op.create_check_constraint(
        "ck_app_user_email_present",
        "app_user",
        "email IS NULL OR length(btrim(email)) BETWEEN 1 AND 255",
    )
    op.create_index(
        "uq_app_user_email_lower",
        "app_user",
        [sa.text("lower(email)")],
        unique=True,
        postgresql_where=sa.text("email IS NOT NULL"),
    )

    # Feature 04: product sales UoM / VAT default / expiry flag (O2C-38, R2R-85).
    op.add_column(
        "product",
        sa.Column("expiry_tracked", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.add_column(
        "product", sa.Column("sales_uom_id", postgresql.UUID(as_uuid=True), nullable=True)
    )
    op.add_column(
        "product",
        sa.Column("sales_uom_conversion", sa.Numeric(precision=18, scale=4), nullable=True),
    )
    op.add_column("product", sa.Column("vat_code_id", postgresql.UUID(as_uuid=True), nullable=True))
    op.create_foreign_key(
        "fk_product_sales_uom_id_uom",
        "product",
        "uom",
        ["sales_uom_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_foreign_key(
        "fk_product_vat_code_id_vat_code",
        "product",
        "vat_code",
        ["vat_code_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_check_constraint(
        "ck_product_expiry_requires_lot",
        "product",
        "NOT (expiry_tracked AND NOT lot_tracked)",
    )
    op.create_check_constraint(
        "ck_product_sales_uom_consistent",
        "product",
        "(sales_uom_id IS NULL AND sales_uom_conversion IS NULL) OR "
        "(sales_uom_id IS NOT NULL AND sales_uom_conversion > 0)",
    )
    op.create_index("ix_product_sales_uom_id", "product", ["sales_uom_id"])
    op.create_index("ix_product_vat_code_id", "product", ["vat_code_id"])

    # Feature 04: warehouse postal address (X-33).
    op.add_column("warehouse", sa.Column("address", sa.Text(), nullable=True))

    # Feature 04: location type (P2I-40). Backfill: legacy virtual rows become
    # IN_TRANSIT because their true kind is unknowable from the old flag alone
    # (dev-DB virtual rows were RECV/DISP/STAGING zones) — approximate, flagged
    # for coordinator review. is_virtual stays as the derived cache.
    op.add_column(
        "location",
        sa.Column(
            "location_type",
            sa.String(length=20),
            server_default=sa.text("'STANDARD'"),
            nullable=False,
        ),
    )
    op.create_check_constraint(
        "ck_location_location_type_allowed",
        "location",
        "location_type IN ('STANDARD', 'BULK', 'PICKING', 'STAGING', "
        "'DAMAGED', 'QC_HOLD', 'IN_TRANSIT')",
    )
    op.execute(
        "UPDATE location SET location_type = "
        "CASE WHEN is_virtual THEN 'IN_TRANSIT' ELSE 'STANDARD' END"
    )
    op.create_index("ix_location_location_type", "location", ["location_type"])

    # Feature 04: product/warehouse planning flags (P2I-38, P2I-39).
    op.add_column(
        "product_warehouse",
        sa.Column(
            "allow_negative_stock", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
    )
    op.add_column(
        "product_warehouse",
        sa.Column("default_location_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.add_column(
        "product_warehouse",
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
    )
    op.create_foreign_key(
        "fk_product_warehouse_default_location_id_location",
        "product_warehouse",
        "location",
        ["default_location_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_check_constraint(
        "ck_product_warehouse_version_positive", "product_warehouse", "version >= 1"
    )
    op.create_index(
        "ix_product_warehouse_default_location_id",
        "product_warehouse",
        ["default_location_id"],
    )

    # Feature 05: supplier/customer postal address + VAT default (X-33, R2R-85).
    for table in ("supplier", "customer"):
        for column in _address_columns():
            op.add_column(table, column)
        for constraint_name, sqltext in _address_checks(table):
            op.create_check_constraint(constraint_name, table, sqltext)
        op.create_foreign_key(
            f"fk_{table}_vat_code_id_vat_code",
            table,
            "vat_code",
            ["vat_code_id"],
            ["id"],
            ondelete="RESTRICT",
        )
        op.create_index(f"ix_{table}_vat_code_id", table, ["vat_code_id"])

    # Feature 05: encrypted customer bank details, 1:1 mirror (R2R-28).
    op.create_table(
        "customer_bank_details",
        _id_column(),
        sa.Column("customer_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("account_name", sa.Text(), nullable=True),
        sa.Column("account_number", sa.Text(), nullable=True),
        sa.Column("sort_code", sa.Text(), nullable=True),
        sa.Column("iban", sa.Text(), nullable=True),
        sa.Column("swift_bic", sa.Text(), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        sa.Column(
            "updated_by", sa.String(length=100), server_default=sa.text("'system'"), nullable=False
        ),
        *_timestamps(),
        sa.CheckConstraint("version >= 1", name="ck_customer_bank_details_version_positive"),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0", name="ck_customer_bank_details_created_by_present"
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0", name="ck_customer_bank_details_updated_by_present"
        ),
        sa.CheckConstraint(
            "account_name IS NULL OR account_name LIKE 'enc:v1:%'",
            name="ck_customer_bank_details_account_name_encrypted",
        ),
        sa.CheckConstraint(
            "account_number IS NULL OR account_number LIKE 'enc:v1:%'",
            name="ck_customer_bank_details_account_number_encrypted",
        ),
        sa.CheckConstraint(
            "sort_code IS NULL OR sort_code LIKE 'enc:v1:%'",
            name="ck_customer_bank_details_sort_code_encrypted",
        ),
        sa.CheckConstraint(
            "iban IS NULL OR iban LIKE 'enc:v1:%'", name="ck_customer_bank_details_iban_encrypted"
        ),
        sa.CheckConstraint(
            "swift_bic IS NULL OR swift_bic LIKE 'enc:v1:%'",
            name="ck_customer_bank_details_swift_bic_encrypted",
        ),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customer.id"],
            name="fk_customer_bank_details_customer_id_customer",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_customer_bank_details"),
        sa.UniqueConstraint("customer_id", name="uq_customer_bank_details_customer_id"),
    )

    # Feature 05: payment methods (R2R-84), seeded bank-settled only.
    op.create_table(
        "payment_method",
        _id_column(),
        sa.Column("code", sa.String(length=30), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        *_master_columns(),
        *_master_checks("payment_method"),
        sa.CheckConstraint(
            "length(btrim(code)) BETWEEN 1 AND 30", name="ck_payment_method_code_present"
        ),
        sa.CheckConstraint("code = upper(code)", name="ck_payment_method_code_uppercase"),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 200", name="ck_payment_method_name_present"
        ),
        sa.PrimaryKeyConstraint("id", name="pk_payment_method"),
        sa.UniqueConstraint("code", name="uq_payment_method_code"),
    )
    op.execute(
        """
        INSERT INTO payment_method (id, code, name, is_active, version, created_by, updated_by)
        VALUES
            (gen_random_uuid(), 'BACS', 'Bank Transfer (BACS)', true, 1, 'system', 'system'),
            (gen_random_uuid(), 'CHEQUE', 'Cheque', true, 1, 'system', 'system'),
            (gen_random_uuid(), 'CARD', 'Card', true, 1, 'system', 'system'),
            (gen_random_uuid(), 'TRANSFER', 'Transfer', true, 1, 'system', 'system')
        """
    )

    # Feature 04: product barcodes (P2I-37).
    op.create_table(
        "product_barcode",
        _id_column(),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("barcode", sa.String(length=100), nullable=False),
        sa.Column("uom_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("is_primary", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        *_master_columns(),
        *_master_checks("product_barcode"),
        sa.CheckConstraint(
            "length(btrim(barcode)) BETWEEN 1 AND 100", name="ck_product_barcode_barcode_present"
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_product_barcode_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["uom_id"],
            ["uom.id"],
            name="fk_product_barcode_uom_id_uom",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_product_barcode"),
        sa.UniqueConstraint("barcode", name="uq_product_barcode_barcode"),
    )
    op.create_index("ix_product_barcode_product_id", "product_barcode", ["product_id"])
    op.create_index("ix_product_barcode_uom_id", "product_barcode", ["uom_id"])

    # Feature 04: item suppliers (P2I-36).
    op.create_table(
        "item_supplier",
        _id_column(),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("supplier_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("lead_time_days", sa.Integer(), nullable=True),
        sa.Column("unit_cost", sa.Numeric(precision=18, scale=4), nullable=True),
        sa.Column("moq", sa.Numeric(precision=18, scale=4), nullable=True),
        sa.Column("order_multiple", sa.Numeric(precision=18, scale=4), nullable=True),
        sa.Column("is_default", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        *_master_columns(),
        *_master_checks("item_supplier"),
        sa.CheckConstraint(
            "lead_time_days IS NULL OR lead_time_days >= 0",
            name="ck_item_supplier_lead_time_non_negative",
        ),
        sa.CheckConstraint(
            "unit_cost IS NULL OR unit_cost >= 0", name="ck_item_supplier_unit_cost_non_negative"
        ),
        sa.CheckConstraint("moq IS NULL OR moq >= 0", name="ck_item_supplier_moq_non_negative"),
        sa.CheckConstraint(
            "order_multiple IS NULL OR order_multiple > 0",
            name="ck_item_supplier_order_multiple_positive",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_item_supplier_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["supplier.id"],
            name="fk_item_supplier_supplier_id_supplier",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_item_supplier"),
        sa.UniqueConstraint(
            "product_id", "supplier_id", name="uq_item_supplier_product_id_supplier_id"
        ),
    )
    op.create_index("ix_item_supplier_product_id", "item_supplier", ["product_id"])
    op.create_index("ix_item_supplier_supplier_id", "item_supplier", ["supplier_id"])

    # Feature 06: account description + VAT applies_to (R2R-02, R2R-87).
    op.add_column("account", sa.Column("description", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_account_description_present",
        "account",
        "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 500",
    )
    op.add_column(
        "vat_code",
        sa.Column(
            "applies_to", sa.String(length=10), server_default=sa.text("'BOTH'"), nullable=False
        ),
    )
    op.create_check_constraint(
        "ck_vat_code_applies_to_allowed",
        "vat_code",
        "applies_to IN ('SALES', 'PURCHASE', 'BOTH')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_vat_code_applies_to_allowed", "vat_code", type_="check")
    op.drop_column("vat_code", "applies_to")
    op.drop_constraint("ck_account_description_present", "account", type_="check")
    op.drop_column("account", "description")

    op.drop_table("item_supplier")
    op.drop_table("product_barcode")
    op.drop_table("payment_method")
    op.drop_table("customer_bank_details")

    for table in ("customer", "supplier"):
        op.drop_index(f"ix_{table}_vat_code_id", table_name=table)
        op.drop_constraint(f"fk_{table}_vat_code_id_vat_code", table, type_="foreignkey")
        for constraint_name in (
            "country_code_format",
            "postcode_present",
            "county_present",
            "city_present",
            "address_line2_present",
            "address_line1_present",
        ):
            op.drop_constraint(f"ck_{table}_{constraint_name}", table, type_="check")
        for column_name in (
            "vat_code_id",
            "country_code",
            "postcode",
            "county",
            "city",
            "address_line2",
            "address_line1",
        ):
            op.drop_column(table, column_name)

    op.drop_index("ix_product_warehouse_default_location_id", table_name="product_warehouse")
    op.drop_constraint("ck_product_warehouse_version_positive", "product_warehouse", type_="check")
    op.drop_constraint(
        "fk_product_warehouse_default_location_id_location",
        "product_warehouse",
        type_="foreignkey",
    )
    op.drop_column("product_warehouse", "version")
    op.drop_column("product_warehouse", "default_location_id")
    op.drop_column("product_warehouse", "allow_negative_stock")

    op.drop_index("ix_location_location_type", table_name="location")
    op.drop_constraint("ck_location_location_type_allowed", "location", type_="check")
    op.drop_column("location", "location_type")

    op.drop_column("warehouse", "address")

    op.drop_index("ix_product_vat_code_id", table_name="product")
    op.drop_index("ix_product_sales_uom_id", table_name="product")
    op.drop_constraint("ck_product_sales_uom_consistent", "product", type_="check")
    op.drop_constraint("ck_product_expiry_requires_lot", "product", type_="check")
    op.drop_constraint("fk_product_vat_code_id_vat_code", "product", type_="foreignkey")
    op.drop_constraint("fk_product_sales_uom_id_uom", "product", type_="foreignkey")
    op.drop_column("product", "vat_code_id")
    op.drop_column("product", "sales_uom_conversion")
    op.drop_column("product", "sales_uom_id")
    op.drop_column("product", "expiry_tracked")

    op.drop_index("uq_app_user_email_lower", table_name="app_user")
    op.drop_constraint("ck_app_user_email_present", "app_user", type_="check")
    op.drop_column("app_user", "email")
