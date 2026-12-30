"""Expose available and reorder_point on reporting_stock_balances (feature 48).

Revision ID: 20261229_0076
Revises: 20261229_0075
Create Date: 2026-12-29

Reviewed slice-2 reporting-view change (feature 48, maintainer decision 21):
low stock means ``available = on_hand - allocated`` below the
product/warehouse ``reorder_point``, so the view now exposes both.

- ``available`` is derived in the view; ``on_hand`` and ``allocated`` stay
  as they are, so every existing consumer keeps working.
- ``reorder_point`` is nullable and comes from ``product_warehouse``,
  left-joined on product **and** the location's warehouse: a product with
  no planning row (or no row for that warehouse) keeps its stock row with a
  NULL reorder point, and the unique ``(product_id, warehouse_id)`` index
  guarantees the join cannot duplicate a stock row.
- Existing rows, column order and column types are unchanged; the two new
  columns are appended, which is what ``CREATE OR REPLACE VIEW`` allows.

The upgrade therefore uses ``CREATE OR REPLACE VIEW`` (the 0046 precedent),
so the reporting-role SELECT grants survive. The downgrade has to drop and
recreate the view because a view cannot lose trailing columns in place;
that loses the grants, exactly as 0047, 0069 and 0070 do — rerun
``docs/reporting-role.sql`` after downgrading.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261229_0076"
down_revision: str | None = "20261229_0075"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_VIEW_COLUMNS = """\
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
    l.name AS location_name"""

_COMMENT = (
    "Current stock positions at product x location grain with product\n"
    "        SKU/description/WAC/category and location code/warehouse/type/virtual\n"
    "        flag. on_hand and allocated are stored separately and available is\n"
    "        on_hand minus allocated. reorder_point is the nullable product x\n"
    "        warehouse planning row (left joined), so low-stock filters exclude\n"
    "        rows without one. Valuation is on_hand x wac (R2R-43).\n"
    "        Business-readable companions: category_code and category_name\n"
    "        from the product category master, warehouse_code and warehouse_name\n"
    "        from the location warehouse, and location_name from the location\n"
    "        master."
)


def upgrade() -> None:
    op.execute(
        f"""
        CREATE OR REPLACE VIEW reporting_stock_balances AS
        SELECT
{_VIEW_COLUMNS},
            (ib.on_hand - ib.allocated) AS available,
            pw.reorder_point
        FROM inventory_balance ib
        JOIN product p ON p.id = ib.product_id
        JOIN location l ON l.id = ib.location_id
        LEFT JOIN product_category pc ON pc.id = p.category_id
        LEFT JOIN warehouse wh ON wh.id = l.warehouse_id
        LEFT JOIN product_warehouse pw
            ON pw.product_id = ib.product_id AND pw.warehouse_id = l.warehouse_id
        """
    )
    op.execute(f"COMMENT ON VIEW reporting_stock_balances IS '{_COMMENT}'")


def downgrade() -> None:
    op.execute("DROP VIEW IF EXISTS reporting_stock_balances")
    op.execute(
        f"""
        CREATE VIEW reporting_stock_balances AS
        SELECT
{_VIEW_COLUMNS}
        FROM inventory_balance ib
        JOIN product p ON p.id = ib.product_id
        JOIN location l ON l.id = ib.location_id
        LEFT JOIN product_category pc ON pc.id = p.category_id
        LEFT JOIN warehouse wh ON wh.id = l.warehouse_id
        """
    )
    op.execute(
        "COMMENT ON VIEW reporting_stock_balances IS "
        "'Current stock positions at product x location grain with product "
        "SKU/description/WAC/category and location code/warehouse/type/virtual "
        "flag. on_hand and allocated are stored separately; available (on_hand "
        "minus allocated) is derived by consumers. Valuation is on_hand x wac "
        "(R2R-43). Business-readable companions: category_code and category_name "
        "from the product category master, warehouse_code and warehouse_name "
        "from the location warehouse, and location_name from the location "
        "master.'"
    )
