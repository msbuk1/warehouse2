"""Save each user's record inspector setting (feature 40, INS-02).

Revision ID: 20261228_0064
Revises: 20261228_0063
Create Date: 2026-12-28

Adds ``app_user.inspector_enabled``, false for everyone. Downgrade drops it.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261228_0064"
down_revision: str | None = "20261228_0063"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "app_user",
        sa.Column(
            "inspector_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")
        ),
    )


def downgrade() -> None:
    op.drop_column("app_user", "inspector_enabled")
