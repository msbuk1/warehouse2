"""Product category/type masters, required FKs and net/gross weight (P2I-35).

Revision ID: 20261206_0014
Revises: 20261206_0013
Create Date: 2026-12-07

The legacy item master carries a category prefix (``CHM``, ``ELC`` ...) and a
product type, while slice 04 stored a free-text category and a single unit
weight. This revision introduces the two masters, seeds the real legacy rows
(``Test ...`` rows are deliberately excluded), and makes the product FKs
required.

Safe DDL follows the project's Alembic rules. The product table already holds
data, so new columns are added nullable, backfilled, and only then set
``NOT NULL``; foreign keys and checks are added ``NOT VALID`` and validated in a
separate statement; the new FK indexes are created concurrently in an
autocommit block. The old ``category`` index is dropped concurrently before the
column. The master tables are new, so their constraints and indexes are created
inline.

Data rules:

* every existing category string is mapped by name to its legacy category;
* a product category that does not match a seeded row gets a generated code
  from its name (case-insensitive, collision-safe, ten characters maximum);
* products created with no category map to an ``UNCAT`` row that is only
  created when needed;
* every existing product becomes ``STANDARD``, creating it if a database lacks
  the seed;
* ``unit_weight_kg`` is copied to both ``net_weight_kg`` and
  ``gross_weight_kg`` and volume is rounded to three decimal places, matching
  the new ``NUMERIC(18,3)`` contract.

The revision is reversible: the downgrade restores the free-text category,
the old four-decimal weight/volume columns, and their original checks and
index, then drops the two masters.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261206_0014"
down_revision: str | None = "20261206_0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CATEGORY_SEED = """
INSERT INTO product_category (id, code, name, description, created_by, updated_by)
VALUES
    (
        '00000000-0000-0000-0000-000000000101',
        'CHM',
        'Chemicals',
        'Adhesives, lubricants, cleaners',
        'system',
        'system'
    ),
    (
        '00000000-0000-0000-0000-000000000102',
        'ELC',
        'Electrical',
        'Cable, connectors, lighting',
        'system',
        'system'
    ),
    (
        '00000000-0000-0000-0000-000000000103',
        'FAS',
        'Fasteners',
        'Bolts, nuts, screws, washers, rivets',
        'system',
        'system'
    ),
    (
        '00000000-0000-0000-0000-000000000104',
        'PKG',
        'Packaging',
        'Boxes, wrap, tape, pallets',
        'system',
        'system'
    ),
    (
        '00000000-0000-0000-0000-000000000105',
        'PLB',
        'Plumbing',
        'Pipes, fittings, valves',
        'system',
        'system'
    ),
    (
        '00000000-0000-0000-0000-000000000106',
        'RM',
        'Raw Materials',
        'Steel, aluminium, timber, plastics',
        'system',
        'system'
    ),
    (
        '00000000-0000-0000-0000-000000000107',
        'SAF',
        'Safety Equipment',
        'PPE, signage, fire safety',
        'system',
        'system'
    ),
    (
        '00000000-0000-0000-0000-000000000108',
        'TL',
        'Tools',
        'Hand tools, power tools, consumables',
        'system',
        'system'
    )
ON CONFLICT (code) DO NOTHING
"""

_PRODUCT_TYPE_SEED = """
INSERT INTO product_type
    (id, code, name, requires_refrigeration, created_by, updated_by)
VALUES
    (
        '00000000-0000-0000-0000-000000000201',
        'STANDARD',
        'Standard',
        false,
        'system',
        'system'
    ),
    (
        '00000000-0000-0000-0000-000000000202',
        'CONSIGNMENT',
        'Consignment',
        false,
        'system',
        'system'
    ),
    (
        '00000000-0000-0000-0000-000000000203',
        'HAZARDOUS',
        'Hazardous',
        false,
        'system',
        'system'
    ),
    (
        '00000000-0000-0000-0000-000000000204',
        'OVERSIZED',
        'Oversized',
        false,
        'system',
        'system'
    ),
    (
        '00000000-0000-0000-0000-000000000205',
        'TEMPCONTROL',
        'Temperature Controlled',
        true,
        'system',
        'system'
    )
ON CONFLICT (code) DO NOTHING
"""

_UNKNOWN_CATEGORY_SQL = """
DO $$
DECLARE
    rec record;
    derived text;
    candidate text;
    suffix integer;
BEGIN
    FOR rec IN
        SELECT DISTINCT btrim(category) AS category_name
        FROM product
        WHERE category IS NOT NULL AND btrim(category) <> ''
    LOOP
        IF NOT EXISTS (
            SELECT 1
            FROM product_category
            WHERE lower(name) = lower(rec.category_name)
        ) THEN
            derived := upper(regexp_replace(rec.category_name, '[^A-Za-z0-9]', '', 'g'));
            IF derived = '' THEN
                derived := 'MISC';
            END IF;
            derived := left(derived, 10);
            candidate := derived;
            suffix := 1;
            WHILE EXISTS (SELECT 1 FROM product_category WHERE code = candidate) LOOP
                suffix := suffix + 1;
                candidate :=
                    left(derived, greatest(1, 10 - length(suffix::text)))
                    || suffix::text;
            END LOOP;
            INSERT INTO product_category (id, code, name, description, created_by, updated_by)
            VALUES (gen_random_uuid(), candidate, rec.category_name, NULL, 'system', 'system');
        END IF;
    END LOOP;

    IF EXISTS (SELECT 1 FROM product WHERE category IS NULL OR btrim(category) = '')
        AND NOT EXISTS (SELECT 1 FROM product_category WHERE code = 'UNCAT')
    THEN
        INSERT INTO product_category (id, code, name, description, created_by, updated_by)
        VALUES (
            gen_random_uuid(),
            'UNCAT',
            'Uncategorised',
            'Products with no legacy category',
            'system',
            'system'
        );
    END IF;
END $$;
"""


def _master_data_checks() -> list[sa.CheckConstraint]:
    """Return short names; the metadata naming convention adds the table prefix."""

    return [
        sa.CheckConstraint("version >= 1", name="version_positive"),
        sa.CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        sa.CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
    ]


def upgrade() -> None:
    op.create_table(
        "product_category",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.String(length=10), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("description", sa.String(length=200), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column(
            "created_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column(
            "updated_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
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
        *_master_data_checks(),
        sa.CheckConstraint("length(btrim(code)) BETWEEN 1 AND 10", name="code_present"),
        sa.CheckConstraint("code = upper(code)", name="code_uppercase"),
        sa.CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
        sa.CheckConstraint(
            "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 200",
            name="description_present",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_product_category"),
        sa.UniqueConstraint("code", name="uq_product_category_code"),
        sa.UniqueConstraint("name", name="uq_product_category_name"),
    )

    op.create_table(
        "product_type",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.String(length=20), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column(
            "requires_refrigeration",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column(
            "created_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column(
            "updated_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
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
        *_master_data_checks(),
        sa.CheckConstraint("length(btrim(code)) BETWEEN 1 AND 20", name="code_present"),
        sa.CheckConstraint("code = upper(code)", name="code_uppercase"),
        sa.CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
        sa.PrimaryKeyConstraint("id", name="pk_product_type"),
        sa.UniqueConstraint("code", name="uq_product_type_code"),
        sa.UniqueConstraint("name", name="uq_product_type_name"),
    )

    op.execute(_CATEGORY_SEED)
    op.execute(_PRODUCT_TYPE_SEED)

    op.add_column(
        "product",
        sa.Column("category_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.add_column(
        "product",
        sa.Column("type_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.add_column(
        "product",
        sa.Column("net_weight_kg", sa.Numeric(18, 3), nullable=True),
    )
    op.add_column(
        "product",
        sa.Column("gross_weight_kg", sa.Numeric(18, 3), nullable=True),
    )

    bind = op.get_bind()
    bind.exec_driver_sql(_UNKNOWN_CATEGORY_SQL)
    bind.exec_driver_sql(
        """
        UPDATE product AS p
        SET category_id = c.id
        FROM product_category AS c
        WHERE p.category_id IS NULL
          AND p.category IS NOT NULL
          AND lower(btrim(p.category)) = lower(c.name)
        """
    )
    bind.exec_driver_sql(
        """
        UPDATE product
        SET category_id = (SELECT id FROM product_category WHERE code = 'UNCAT')
        WHERE category_id IS NULL
        """
    )
    bind.exec_driver_sql(
        """
        UPDATE product
        SET type_id = (SELECT id FROM product_type WHERE code = 'STANDARD')
        WHERE type_id IS NULL
        """
    )
    bind.exec_driver_sql(
        """
        UPDATE product
        SET net_weight_kg = round(unit_weight_kg, 3),
            gross_weight_kg = round(unit_weight_kg, 3)
        """
    )

    op.alter_column("product", "category_id", nullable=False)
    op.alter_column("product", "type_id", nullable=False)

    op.execute(
        """
        ALTER TABLE product
        ADD CONSTRAINT fk_product_category_id_product_category
        FOREIGN KEY (category_id) REFERENCES product_category (id)
        ON DELETE RESTRICT NOT VALID
        """
    )
    op.execute(
        """
        ALTER TABLE product
        ADD CONSTRAINT fk_product_type_id_product_type
        FOREIGN KEY (type_id) REFERENCES product_type (id)
        ON DELETE RESTRICT NOT VALID
        """
    )
    op.execute("ALTER TABLE product VALIDATE CONSTRAINT fk_product_category_id_product_category")
    op.execute("ALTER TABLE product VALIDATE CONSTRAINT fk_product_type_id_product_type")

    op.alter_column(
        "product",
        "unit_volume_m3",
        type_=sa.Numeric(18, 3),
        existing_type=sa.Numeric(18, 4),
        existing_nullable=False,
        postgresql_using="round(unit_volume_m3, 3)",
    )
    op.alter_column(
        "product",
        "net_weight_kg",
        type_=sa.Numeric(18, 3),
        existing_type=sa.Numeric(18, 3),
        existing_nullable=True,
        nullable=False,
        server_default=sa.text("0"),
    )
    op.alter_column(
        "product",
        "gross_weight_kg",
        type_=sa.Numeric(18, 3),
        existing_type=sa.Numeric(18, 3),
        existing_nullable=True,
        nullable=False,
        server_default=sa.text("0"),
    )

    op.execute(
        """
        ALTER TABLE product
        ADD CONSTRAINT ck_product_net_weight_non_negative
        CHECK (net_weight_kg >= 0) NOT VALID
        """
    )
    op.execute(
        """
        ALTER TABLE product
        ADD CONSTRAINT ck_product_gross_weight_non_negative
        CHECK (gross_weight_kg >= 0) NOT VALID
        """
    )
    op.execute(
        """
        ALTER TABLE product
        ADD CONSTRAINT ck_product_gross_weight_at_least_net
        CHECK (gross_weight_kg >= net_weight_kg) NOT VALID
        """
    )
    op.execute("ALTER TABLE product VALIDATE CONSTRAINT ck_product_net_weight_non_negative")
    op.execute("ALTER TABLE product VALIDATE CONSTRAINT ck_product_gross_weight_non_negative")
    op.execute("ALTER TABLE product VALIDATE CONSTRAINT ck_product_gross_weight_at_least_net")

    with op.get_context().autocommit_block():
        op.create_index(
            "ix_product_category_id",
            "product",
            ["category_id"],
            postgresql_concurrently=True,
        )
        op.create_index(
            "ix_product_type_id",
            "product",
            ["type_id"],
            postgresql_concurrently=True,
        )
        op.drop_index(
            "ix_product_category",
            table_name="product",
            postgresql_concurrently=True,
        )

    op.execute("ALTER TABLE product DROP CONSTRAINT ck_product_ck_product_category_present")
    op.drop_column("product", "category")
    op.execute("ALTER TABLE product DROP CONSTRAINT ck_product_ck_product_weight_non_negative")
    op.drop_column("product", "unit_weight_kg")


def downgrade() -> None:
    op.add_column("product", sa.Column("category", sa.String(length=50), nullable=True))
    op.execute(
        """
        UPDATE product AS p
        SET category = left(c.name, 50)
        FROM product_category AS c
        WHERE c.id = p.category_id
        """
    )
    op.execute(
        """
        ALTER TABLE product
        ADD CONSTRAINT ck_product_ck_product_category_present
        CHECK (category IS NULL OR length(btrim(category)) BETWEEN 1 AND 50)
        """
    )

    op.add_column(
        "product",
        sa.Column(
            "unit_weight_kg",
            sa.Numeric(18, 4),
            server_default=sa.text("0"),
            nullable=True,
        ),
    )
    op.execute("UPDATE product SET unit_weight_kg = net_weight_kg")
    op.alter_column(
        "product",
        "unit_weight_kg",
        type_=sa.Numeric(18, 4),
        existing_type=sa.Numeric(18, 4),
        existing_nullable=True,
        nullable=False,
        server_default=sa.text("0"),
    )
    op.alter_column(
        "product",
        "unit_volume_m3",
        type_=sa.Numeric(18, 4),
        existing_type=sa.Numeric(18, 3),
        existing_nullable=False,
        postgresql_using="unit_volume_m3::numeric(18, 4)",
    )
    op.execute(
        """
        ALTER TABLE product
        ADD CONSTRAINT ck_product_ck_product_weight_non_negative
        CHECK (unit_weight_kg >= 0)
        """
    )

    op.execute("ALTER TABLE product DROP CONSTRAINT ck_product_net_weight_non_negative")
    op.execute("ALTER TABLE product DROP CONSTRAINT ck_product_gross_weight_non_negative")
    op.execute("ALTER TABLE product DROP CONSTRAINT ck_product_gross_weight_at_least_net")
    op.drop_column("product", "net_weight_kg")
    op.drop_column("product", "gross_weight_kg")

    with op.get_context().autocommit_block():
        op.create_index(
            "ix_product_category",
            "product",
            ["category"],
            postgresql_concurrently=True,
        )
        op.drop_index(
            "ix_product_category_id",
            table_name="product",
            postgresql_concurrently=True,
        )
        op.drop_index(
            "ix_product_type_id",
            table_name="product",
            postgresql_concurrently=True,
        )

    op.execute("ALTER TABLE product DROP CONSTRAINT fk_product_category_id_product_category")
    op.execute("ALTER TABLE product DROP CONSTRAINT fk_product_type_id_product_type")
    op.drop_column("product", "category_id")
    op.drop_column("product", "type_id")

    op.drop_table("product_type")
    op.drop_table("product_category")
