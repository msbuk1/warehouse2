"""Sales invoice document type and seeded default template.

Revision ID: 20261226_0053
Revises: 20261225_0052
Create Date: 2026-12-26

Adds ``sales_invoice`` to the ``document_template.document_type`` check
constraint (value-list change only; no new tables or columns) and seeds the
default ``Default sales invoice`` template from
``app.domains.documents.fields.SEED_TEMPLATES``, keeping a fresh migrated
database identical to one seeded from the test fixture. Downgrade deletes the
seeded row and restores the previous constraint value list.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from app.domains.documents.fields import SEED_TEMPLATES, SeedTemplate

# revision identifiers, used by Alembic.
revision: str = "20261226_0053"
down_revision: str | None = "20261225_0052"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_DOCUMENT_TYPE_CONSTRAINT = "ck_document_template_document_type_allowed"
_OLD_TYPES = "'purchase_order', 'sales_order_acknowledgement', 'putaway_label', 'package_label'"
_NEW_TYPES = (
    "'purchase_order', 'sales_order_acknowledgement', 'sales_invoice', "
    "'putaway_label', 'package_label'"
)


def _sales_invoice_seed() -> SeedTemplate:
    for seed in SEED_TEMPLATES:
        if seed.document_type == "sales_invoice":
            return seed
    raise RuntimeError("sales_invoice seed template missing from SEED_TEMPLATES")


def upgrade() -> None:
    name = op.f(_DOCUMENT_TYPE_CONSTRAINT)
    op.drop_constraint(name, "document_template", type_="check")
    op.create_check_constraint(name, "document_template", f"document_type IN ({_NEW_TYPES})")
    seed = _sales_invoice_seed()
    op.bulk_insert(
        sa.table(
            "document_template",
            sa.column("id", postgresql.UUID(as_uuid=True)),
            sa.column("document_type", sa.String),
            sa.column("name", sa.String),
            sa.column("supplier_id", postgresql.UUID(as_uuid=True)),
            sa.column("customer_id", postgresql.UUID(as_uuid=True)),
            sa.column("is_default", sa.Boolean),
            sa.column("is_active", sa.Boolean),
            sa.column("page_width_mm", sa.Numeric(precision=10, scale=2)),
            sa.column("page_height_mm", sa.Numeric(precision=10, scale=2)),
            sa.column("margin_mm", sa.Numeric(precision=10, scale=2)),
            sa.column("layout", postgresql.JSONB),
            sa.column("version", sa.Integer),
            sa.column("created_by", sa.String),
            sa.column("updated_by", sa.String),
        ),
        [
            {
                "id": seed.id,
                "document_type": seed.document_type,
                "name": seed.name,
                "supplier_id": None,
                "customer_id": None,
                "is_default": True,
                "is_active": True,
                "page_width_mm": seed.page_width_mm,
                "page_height_mm": seed.page_height_mm,
                "margin_mm": seed.margin_mm,
                "layout": seed.layout,
                "version": 1,
                "created_by": "system",
                "updated_by": "system",
            }
        ],
    )


def downgrade() -> None:
    seed = _sales_invoice_seed()
    op.execute(
        sa.text(
            "DELETE FROM document_template WHERE id = :id AND document_type = 'sales_invoice'"
        ).bindparams(id=seed.id)
    )
    name = op.f(_DOCUMENT_TYPE_CONSTRAINT)
    op.drop_constraint(name, "document_template", type_="check")
    op.create_check_constraint(name, "document_template", f"document_type IN ({_OLD_TYPES})")
