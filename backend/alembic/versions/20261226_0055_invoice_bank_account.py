"""Choose the company bank account printed on sales invoices (DOC-40).

Revision ID: 20261226_0055
Revises: 20261226_0054
Create Date: 2026-12-26

No account is chosen at first, so invoices print no bank details until someone
who may reveal bank numbers picks one in the company document profile.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261226_0055"
down_revision: str | None = "20261226_0054"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "company_document_profile"
_COLUMN = "invoice_bank_account_id"
_FOREIGN_KEY = "fk_cdp_invoice_bank_account_id"
_INDEX = "ix_company_document_profile_invoice_bank_account_id"


def upgrade() -> None:
    op.add_column(_TABLE, sa.Column(_COLUMN, postgresql.UUID(as_uuid=True), nullable=True))
    op.create_foreign_key(
        _FOREIGN_KEY, _TABLE, "bank_account", [_COLUMN], ["id"], ondelete="RESTRICT"
    )
    op.create_index(_INDEX, _TABLE, [_COLUMN])


def downgrade() -> None:
    op.drop_index(_INDEX, table_name=_TABLE)
    op.drop_constraint(_FOREIGN_KEY, _TABLE, type_="foreignkey")
    op.drop_column(_TABLE, _COLUMN)
