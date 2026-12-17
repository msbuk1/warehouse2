"""Unified price-list hierarchy (feature 31, O2C-07..10, ADR-0026).

Revision ID: 20261217_0048
Revises: 20261217_0047
Create Date: 2026-12-17

Replaces the flat ``price_list``/``price_list_line`` and separate
``customer_price`` tables with one hierarchy:

- ``price_list`` gains nullable ``customer_id`` (FK customer, RESTRICT,
  indexed); ``valid_from``/``valid_to`` move off the root. Name is unique
  among general lists (partial unique index where ``customer_id IS NULL``)
  and a customer has at most one customer-scoped structure (partial unique
  index where ``customer_id IS NOT NULL``).
- ``price_list_range`` (effective dates per list, non-overlapping validated by
  the service), ``price_list_product`` (product plus base unit price for
  min_qty 1, unique per range/product), ``price_list_break`` (optional
  min_qty > 1 breaks, unique per product/min_qty).

Legacy data mapping (deterministic, lossy only where the old shape cannot be
represented):

- ``price_list_line`` rows become ``price_list_product`` rows grouped by
  effective date pair ``(price_list_id, effective valid_from, effective
  valid_to)``. A line uses its own validity dates; when both are null and the
  list header has dates, the header dates are inherited. One range is created
  per distinct pair; lists with no lines keep no ranges. Per-line
  ``is_active`` has no equivalent in the hierarchy and is not carried.
- Within a range/product, a ``min_qty = 1`` line becomes the base price and
  ``min_qty > 1`` lines become breaks. If no ``min_qty = 1`` line exists, the
  lowest ``min_qty`` line is promoted to the base price and loses its break
  ``min_qty`` semantics (documented lossy rule); any further non-positive or
  <= 1 duplicate rows are dropped because breaks require ``min_qty > 1``.
- ``customer_price`` rows become one customer-scoped ``price_list`` root per
  customer named ``"{customer.code} customer prices"`` (root active when any
  of its rows were active; audit stamps from the aggregate row range). Its
  ranges group rows by exact ``(valid_from, valid_to)`` and apply the same
  base/break promotion rule as general lists.

Downgrade is deterministic and lossy where the flat shape has smaller keys:
base prices become ``min_qty = 1`` lines/rows and breaks become ``min_qty > 1``
lines/rows carrying the range dates; general list header dates become the
earliest/latest range bounds (null when any range bound is unbounded); each
customer structure becomes ``customer_price`` rows (its root name is lost).
Rows that collide on the old unique key (same list/customer + product +
min_qty across different ranges) keep the earliest range's row only, and
per-row version/active/timestamps come from the root. Empty schema round trips
cleanly.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261217_0048"
down_revision: str | None = "20261217_0047"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_VALIDITY_SQL = "valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from"
_TIMESTAMPS = ("created_at", "updated_at")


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


def _master_checks(table: str) -> list[sa.CheckConstraint]:
    return [
        sa.CheckConstraint("version >= 1", name=f"ck_{table}_version_positive"),
        sa.CheckConstraint("length(btrim(created_by)) > 0", name=f"ck_{table}_created_by_present"),
        sa.CheckConstraint("length(btrim(updated_by)) > 0", name=f"ck_{table}_updated_by_present"),
    ]


def _timestamp_columns() -> list[sa.Column]:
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


def _legacy_master_columns() -> list[sa.Column]:
    return _master_columns()


def _create_new_tables() -> None:
    op.create_table(
        "price_list_range",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("price_list_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=True),
        sa.Column("valid_to", sa.Date(), nullable=True),
        *_timestamp_columns(),
        sa.CheckConstraint(_VALIDITY_SQL, name="ck_price_list_range_validity_range_consistent"),
        sa.ForeignKeyConstraint(
            ["price_list_id"],
            ["price_list.id"],
            name="fk_price_list_range_price_list_id_price_list",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_price_list_range"),
    )
    op.create_index("ix_price_list_range_price_list_id", "price_list_range", ["price_list_id"])

    op.create_table(
        "price_list_product",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("range_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("unit_price", sa.Numeric(precision=18, scale=4), nullable=False),
        *_timestamp_columns(),
        sa.CheckConstraint("unit_price >= 0", name="ck_price_list_product_unit_price_non_negative"),
        sa.ForeignKeyConstraint(
            ["range_id"],
            ["price_list_range.id"],
            name="fk_price_list_product_range_id_price_list_range",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_price_list_product_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_price_list_product"),
        sa.UniqueConstraint("range_id", "product_id", name="uq_price_list_product_range_product"),
    )
    op.create_index("ix_price_list_product_range_id", "price_list_product", ["range_id"])
    op.create_index("ix_price_list_product_product_id", "price_list_product", ["product_id"])

    op.create_table(
        "price_list_break",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("price_list_product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("min_qty", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("unit_price", sa.Numeric(precision=18, scale=4), nullable=False),
        *_timestamp_columns(),
        sa.CheckConstraint("min_qty > 1", name="ck_price_list_break_min_qty_above_one"),
        sa.CheckConstraint("unit_price >= 0", name="ck_price_list_break_unit_price_non_negative"),
        sa.ForeignKeyConstraint(
            ["price_list_product_id"],
            ["price_list_product.id"],
            name="fk_price_list_break_price_list_product_id_price_list_product",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_price_list_break"),
        sa.UniqueConstraint(
            "price_list_product_id", "min_qty", name="uq_price_list_break_product_min_qty"
        ),
    )
    op.create_index(
        "ix_price_list_break_price_list_product_id",
        "price_list_break",
        ["price_list_product_id"],
    )


def _create_legacy_tables() -> None:
    op.create_table(
        "price_list_line",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("price_list_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("line_number", sa.Integer(), nullable=False),
        sa.Column("min_qty", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("unit_price", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=True),
        sa.Column("valid_to", sa.Date(), nullable=True),
        *_legacy_master_columns(),
        *_master_checks("price_list_line"),
        sa.CheckConstraint("line_number >= 1", name="ck_price_list_line_line_number_positive"),
        sa.CheckConstraint("min_qty > 0", name="ck_price_list_line_min_qty_positive"),
        sa.CheckConstraint("unit_price >= 0", name="ck_price_list_line_unit_price_non_negative"),
        sa.CheckConstraint(_VALIDITY_SQL, name="ck_price_list_line_validity_range_consistent"),
        sa.ForeignKeyConstraint(
            ["price_list_id"],
            ["price_list.id"],
            name="fk_price_list_line_price_list_id_price_list",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_price_list_line_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_price_list_line"),
        sa.UniqueConstraint(
            "price_list_id", "product_id", "min_qty", name="uq_price_list_line_break"
        ),
    )
    op.create_index("ix_price_list_line_price_list_id", "price_list_line", ["price_list_id"])
    op.create_index("ix_price_list_line_product_id", "price_list_line", ["product_id"])

    op.create_table(
        "customer_price",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("customer_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("min_qty", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("unit_price", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=True),
        sa.Column("valid_to", sa.Date(), nullable=True),
        *_legacy_master_columns(),
        *_master_checks("customer_price"),
        sa.CheckConstraint("min_qty > 0", name="ck_customer_price_min_qty_positive"),
        sa.CheckConstraint("unit_price >= 0", name="ck_customer_price_unit_price_non_negative"),
        sa.CheckConstraint(_VALIDITY_SQL, name="ck_customer_price_validity_range_consistent"),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customer.id"],
            name="fk_customer_price_customer_id_customer",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["product.id"],
            name="fk_customer_price_product_id_product",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_customer_price"),
        sa.UniqueConstraint("customer_id", "product_id", "min_qty", name="uq_customer_price_break"),
    )
    op.create_index("ix_customer_price_customer_id", "customer_price", ["customer_id"])
    op.create_index("ix_customer_price_product_id", "customer_price", ["product_id"])


def upgrade() -> None:
    op.add_column(
        "price_list", sa.Column("customer_id", postgresql.UUID(as_uuid=True), nullable=True)
    )
    op.create_foreign_key(
        "fk_price_list_customer_id_customer",
        "price_list",
        "customer",
        ["customer_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index("ix_price_list_customer_id", "price_list", ["customer_id"])
    # Dropped before inserting customer roots, whose generated names may equal
    # an existing general list name under the old table-wide unique constraint.
    op.drop_constraint("uq_price_list_name", "price_list", type_="unique")

    _create_new_tables()

    # -- legacy general price_list_line -> ranges/products/breaks ------------
    op.execute(
        """
        INSERT INTO price_list_range
            (id, price_list_id, valid_from, valid_to, created_at, updated_at)
        SELECT gen_random_uuid(), grouped.price_list_id, grouped.eff_from,
               grouped.eff_to, now(), now()
        FROM (
            SELECT DISTINCT
                pl.id AS price_list_id,
                CASE WHEN l.valid_from IS NULL AND l.valid_to IS NULL
                     THEN pl.valid_from ELSE l.valid_from END AS eff_from,
                CASE WHEN l.valid_from IS NULL AND l.valid_to IS NULL
                     THEN pl.valid_to ELSE l.valid_to END AS eff_to
            FROM price_list_line l
            JOIN price_list pl ON pl.id = l.price_list_id
        ) grouped
        """
    )
    op.execute(
        """
        WITH ranked AS (
            SELECT
                l.price_list_id, l.product_id, l.min_qty, l.unit_price, l.line_number,
                CASE WHEN l.valid_from IS NULL AND l.valid_to IS NULL
                     THEN pl.valid_from ELSE l.valid_from END AS eff_from,
                CASE WHEN l.valid_from IS NULL AND l.valid_to IS NULL
                     THEN pl.valid_to ELSE l.valid_to END AS eff_to,
                ROW_NUMBER() OVER (
                    PARTITION BY
                        l.price_list_id, l.product_id,
                        CASE WHEN l.valid_from IS NULL AND l.valid_to IS NULL
                             THEN pl.valid_from ELSE l.valid_from END,
                        CASE WHEN l.valid_from IS NULL AND l.valid_to IS NULL
                             THEN pl.valid_to ELSE l.valid_to END
                    ORDER BY CASE WHEN l.min_qty = 1 THEN 0 ELSE 1 END,
                             l.min_qty, l.line_number, l.id
                ) AS rn
            FROM price_list_line l
            JOIN price_list pl ON pl.id = l.price_list_id
        )
        INSERT INTO price_list_product
            (id, range_id, product_id, unit_price, created_at, updated_at)
        SELECT gen_random_uuid(), r.id, ranked.product_id, ranked.unit_price, now(), now()
        FROM ranked
        JOIN price_list_range r
          ON r.price_list_id = ranked.price_list_id
         AND r.valid_from IS NOT DISTINCT FROM ranked.eff_from
         AND r.valid_to IS NOT DISTINCT FROM ranked.eff_to
        WHERE ranked.rn = 1
        """
    )
    op.execute(
        """
        WITH ranked AS (
            SELECT
                l.price_list_id, l.product_id, l.min_qty, l.unit_price, l.line_number,
                CASE WHEN l.valid_from IS NULL AND l.valid_to IS NULL
                     THEN pl.valid_from ELSE l.valid_from END AS eff_from,
                CASE WHEN l.valid_from IS NULL AND l.valid_to IS NULL
                     THEN pl.valid_to ELSE l.valid_to END AS eff_to,
                ROW_NUMBER() OVER (
                    PARTITION BY
                        l.price_list_id, l.product_id,
                        CASE WHEN l.valid_from IS NULL AND l.valid_to IS NULL
                             THEN pl.valid_from ELSE l.valid_from END,
                        CASE WHEN l.valid_from IS NULL AND l.valid_to IS NULL
                             THEN pl.valid_to ELSE l.valid_to END
                    ORDER BY CASE WHEN l.min_qty = 1 THEN 0 ELSE 1 END,
                             l.min_qty, l.line_number, l.id
                ) AS rn
            FROM price_list_line l
            JOIN price_list pl ON pl.id = l.price_list_id
        )
        INSERT INTO price_list_break
            (id, price_list_product_id, min_qty, unit_price, created_at, updated_at)
        SELECT gen_random_uuid(), pp.id, ranked.min_qty, ranked.unit_price, now(), now()
        FROM ranked
        JOIN price_list_range r
          ON r.price_list_id = ranked.price_list_id
         AND r.valid_from IS NOT DISTINCT FROM ranked.eff_from
         AND r.valid_to IS NOT DISTINCT FROM ranked.eff_to
        JOIN price_list_product pp
          ON pp.range_id = r.id
         AND pp.product_id = ranked.product_id
        WHERE ranked.rn > 1 AND ranked.min_qty > 1
        """
    )

    # -- legacy customer_price -> one customer-scoped root per customer ------
    op.execute(
        """
        INSERT INTO price_list
            (id, customer_id, name, version, is_active, created_by, updated_by,
             created_at, updated_at)
        SELECT gen_random_uuid(), cp.customer_id, c.code || ' customer prices', 1,
               bool_or(cp.is_active), min(cp.created_by), max(cp.updated_by),
               min(cp.created_at), max(cp.updated_at)
        FROM customer_price cp
        JOIN customer c ON c.id = cp.customer_id
        GROUP BY cp.customer_id, c.code
        """
    )
    op.execute(
        """
        INSERT INTO price_list_range
            (id, price_list_id, valid_from, valid_to, created_at, updated_at)
        SELECT gen_random_uuid(), pl.id, grouped.valid_from, grouped.valid_to,
               now(), now()
        FROM (
            SELECT DISTINCT customer_id, valid_from, valid_to
            FROM customer_price
        ) grouped
        JOIN price_list pl ON pl.customer_id = grouped.customer_id
        """
    )
    op.execute(
        """
        WITH ranked AS (
            SELECT
                cp.customer_id, cp.product_id, cp.min_qty, cp.unit_price,
                cp.valid_from, cp.valid_to,
                ROW_NUMBER() OVER (
                    PARTITION BY cp.customer_id, cp.product_id,
                                 cp.valid_from, cp.valid_to
                    ORDER BY CASE WHEN cp.min_qty = 1 THEN 0 ELSE 1 END,
                             cp.min_qty, cp.id
                ) AS rn
            FROM customer_price cp
        )
        INSERT INTO price_list_product
            (id, range_id, product_id, unit_price, created_at, updated_at)
        SELECT gen_random_uuid(), r.id, ranked.product_id, ranked.unit_price,
               now(), now()
        FROM ranked
        JOIN price_list pl ON pl.customer_id = ranked.customer_id
        JOIN price_list_range r
          ON r.price_list_id = pl.id
         AND r.valid_from IS NOT DISTINCT FROM ranked.valid_from
         AND r.valid_to IS NOT DISTINCT FROM ranked.valid_to
        WHERE ranked.rn = 1
        """
    )
    op.execute(
        """
        WITH ranked AS (
            SELECT
                cp.customer_id, cp.product_id, cp.min_qty, cp.unit_price,
                cp.valid_from, cp.valid_to,
                ROW_NUMBER() OVER (
                    PARTITION BY cp.customer_id, cp.product_id,
                                 cp.valid_from, cp.valid_to
                    ORDER BY CASE WHEN cp.min_qty = 1 THEN 0 ELSE 1 END,
                             cp.min_qty, cp.id
                ) AS rn
            FROM customer_price cp
        )
        INSERT INTO price_list_break
            (id, price_list_product_id, min_qty, unit_price, created_at, updated_at)
        SELECT gen_random_uuid(), pp.id, ranked.min_qty, ranked.unit_price,
               now(), now()
        FROM ranked
        JOIN price_list pl ON pl.customer_id = ranked.customer_id
        JOIN price_list_range r
          ON r.price_list_id = pl.id
         AND r.valid_from IS NOT DISTINCT FROM ranked.valid_from
         AND r.valid_to IS NOT DISTINCT FROM ranked.valid_to
        JOIN price_list_product pp
          ON pp.range_id = r.id
         AND pp.product_id = ranked.product_id
        WHERE ranked.rn > 1 AND ranked.min_qty > 1
        """
    )

    # -- retire legacy tables and columns ------------------------------------
    op.drop_index("ix_price_list_line_product_id", table_name="price_list_line")
    op.drop_index("ix_price_list_line_price_list_id", table_name="price_list_line")
    op.drop_table("price_list_line")
    op.drop_index("ix_customer_price_product_id", table_name="customer_price")
    op.drop_index("ix_customer_price_customer_id", table_name="customer_price")
    op.drop_table("customer_price")

    op.drop_constraint("ck_price_list_validity_range_consistent", "price_list", type_="check")
    op.drop_column("price_list", "valid_to")
    op.drop_column("price_list", "valid_from")
    op.create_index(
        "uq_price_list_general_name",
        "price_list",
        ["name"],
        unique=True,
        postgresql_where=sa.text("customer_id IS NULL"),
    )
    op.create_index(
        "uq_price_list_customer",
        "price_list",
        ["customer_id"],
        unique=True,
        postgresql_where=sa.text("customer_id IS NOT NULL"),
    )


def downgrade() -> None:
    _create_legacy_tables()
    op.add_column("price_list", sa.Column("valid_from", sa.Date(), nullable=True))
    op.add_column("price_list", sa.Column("valid_to", sa.Date(), nullable=True))

    # General list header dates: earliest/latest range bounds; null when any
    # bound is unbounded (or when the list has no ranges).
    op.execute(
        """
        UPDATE price_list pl
        SET valid_from = bounds.header_from, valid_to = bounds.header_to
        FROM (
            SELECT price_list_id,
                   CASE WHEN bool_or(valid_from IS NULL) THEN NULL
                        ELSE min(valid_from) END AS header_from,
                   CASE WHEN bool_or(valid_to IS NULL) THEN NULL
                        ELSE max(valid_to) END AS header_to
            FROM price_list_range
            GROUP BY price_list_id
        ) bounds
        WHERE bounds.price_list_id = pl.id
          AND pl.customer_id IS NULL
        """
    )

    # General list hierarchy -> flat price_list_line rows (min_qty 1 base plus
    # breaks; collisions across ranges keep the earliest range's row).
    op.execute(
        """
        WITH candidates AS (
            SELECT pl.id AS price_list_id, pp.product_id,
                   1::numeric(18,4) AS min_qty, pp.unit_price,
                   r.valid_from, r.valid_to, r.id AS range_id
            FROM price_list_product pp
            JOIN price_list_range r ON r.id = pp.range_id
            JOIN price_list pl ON pl.id = r.price_list_id
            WHERE pl.customer_id IS NULL
            UNION ALL
            SELECT pl.id, pp.product_id, pb.min_qty, pb.unit_price,
                   r.valid_from, r.valid_to, r.id
            FROM price_list_break pb
            JOIN price_list_product pp ON pp.id = pb.price_list_product_id
            JOIN price_list_range r ON r.id = pp.range_id
            JOIN price_list pl ON pl.id = r.price_list_id
            WHERE pl.customer_id IS NULL
        ),
        ranked AS (
            SELECT candidates.*,
                   ROW_NUMBER() OVER (
                       PARTITION BY price_list_id, product_id, min_qty
                       ORDER BY valid_from ASC NULLS FIRST,
                                valid_to ASC NULLS FIRST, range_id, unit_price
                   ) AS dedupe_rn
            FROM candidates
        ),
        numbered AS (
            SELECT ranked.*,
                   ROW_NUMBER() OVER (
                       PARTITION BY price_list_id
                       ORDER BY product_id, min_qty,
                                valid_from ASC NULLS FIRST,
                                valid_to ASC NULLS FIRST, range_id
                   ) AS line_number
            FROM ranked
            WHERE dedupe_rn = 1
        )
        INSERT INTO price_list_line
            (id, price_list_id, product_id, line_number, min_qty, unit_price,
             valid_from, valid_to, version, is_active, created_by, updated_by,
             created_at, updated_at)
        SELECT gen_random_uuid(), numbered.price_list_id, numbered.product_id,
               numbered.line_number, numbered.min_qty, numbered.unit_price,
               numbered.valid_from, numbered.valid_to, 1, true,
               pl.created_by, pl.updated_by, pl.created_at, pl.updated_at
        FROM numbered
        JOIN price_list pl ON pl.id = numbered.price_list_id
        """
    )

    # Customer structures -> flat customer_price rows.
    op.execute(
        """
        WITH candidates AS (
            SELECT pl.customer_id, pp.product_id,
                   1::numeric(18,4) AS min_qty, pp.unit_price,
                   r.valid_from, r.valid_to, r.id AS range_id
            FROM price_list_product pp
            JOIN price_list_range r ON r.id = pp.range_id
            JOIN price_list pl ON pl.id = r.price_list_id
            WHERE pl.customer_id IS NOT NULL
            UNION ALL
            SELECT pl.customer_id, pp.product_id, pb.min_qty, pb.unit_price,
                   r.valid_from, r.valid_to, r.id
            FROM price_list_break pb
            JOIN price_list_product pp ON pp.id = pb.price_list_product_id
            JOIN price_list_range r ON r.id = pp.range_id
            JOIN price_list pl ON pl.id = r.price_list_id
            WHERE pl.customer_id IS NOT NULL
        ),
        ranked AS (
            SELECT candidates.*,
                   ROW_NUMBER() OVER (
                       PARTITION BY customer_id, product_id, min_qty
                       ORDER BY valid_from ASC NULLS FIRST,
                                valid_to ASC NULLS FIRST, range_id, unit_price
                   ) AS dedupe_rn
            FROM candidates
        )
        INSERT INTO customer_price
            (id, customer_id, product_id, min_qty, unit_price, valid_from,
             valid_to, version, is_active, created_by, updated_by, created_at,
             updated_at)
        SELECT gen_random_uuid(), ranked.customer_id, ranked.product_id,
               ranked.min_qty, ranked.unit_price, ranked.valid_from,
               ranked.valid_to, 1, pl.is_active, pl.created_by, pl.updated_by,
               pl.created_at, pl.updated_at
        FROM ranked
        JOIN price_list pl ON pl.customer_id = ranked.customer_id
        WHERE ranked.dedupe_rn = 1
        """
    )

    # Customer roots are represented in customer_price on the legacy shape.
    op.execute("DELETE FROM price_list WHERE customer_id IS NOT NULL")

    op.drop_index("ix_price_list_break_price_list_product_id", table_name="price_list_break")
    op.drop_table("price_list_break")
    op.drop_index("ix_price_list_product_product_id", table_name="price_list_product")
    op.drop_index("ix_price_list_product_range_id", table_name="price_list_product")
    op.drop_table("price_list_product")
    op.drop_index("ix_price_list_range_price_list_id", table_name="price_list_range")
    op.drop_table("price_list_range")

    op.drop_index("uq_price_list_customer", table_name="price_list")
    op.drop_index("uq_price_list_general_name", table_name="price_list")
    op.drop_index("ix_price_list_customer_id", table_name="price_list")
    op.drop_constraint("fk_price_list_customer_id_customer", "price_list", type_="foreignkey")
    op.drop_column("price_list", "customer_id")
    op.create_unique_constraint("uq_price_list_name", "price_list", ["name"])
    op.create_check_constraint(
        "ck_price_list_validity_range_consistent", "price_list", _VALIDITY_SQL
    )
