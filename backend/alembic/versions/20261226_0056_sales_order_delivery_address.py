"""Feature 39 slice 2: link a sales order to its saved delivery address (CDA-04).

Revision ID: 20261226_0056
Revises: 20261226_0055
Create Date: 2026-12-26

Adds the nullable ``sales_order.delivery_address_id``. Existing orders keep
null and their own address values; nothing is back-filled.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261226_0056"
down_revision: str | None = "20261226_0055"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_FK = "fk_sales_order_delivery_address_id_customer_delivery_address"


def upgrade() -> None:
    op.add_column(
        "sales_order",
        sa.Column("delivery_address_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_foreign_key(
        op.f(_FK),
        "sales_order",
        "customer_delivery_address",
        ["delivery_address_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index("ix_sales_order_delivery_address_id", "sales_order", ["delivery_address_id"])


def downgrade() -> None:
    op.drop_index("ix_sales_order_delivery_address_id", table_name="sales_order")
    op.drop_constraint(op.f(_FK), "sales_order", type_="foreignkey")
    op.drop_column("sales_order", "delivery_address_id")
