"""Save spacing and accept the feature 38 theme names (UI-01).

Revision ID: 20261226_0060
Revises: 20261225_0052
Create Date: 2026-12-26

Adds the nullable ``app_user.density`` (``comfy`` or ``compact``) and allows
``standard`` and ``colour-blind`` beside ``cobalt`` and ``petrol`` in
``app_user.theme``. No saved preference changes.

Downgrade drops ``density`` and maps the two new themes to ``cobalt``.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261226_0060"
down_revision: str | None = "20261225_0052"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint("ck_app_user_theme_allowed", "app_user", type_="check")
    op.create_check_constraint(
        "ck_app_user_theme_allowed",
        "app_user",
        "theme IS NULL OR theme IN ('cobalt', 'petrol', 'standard', 'colour-blind')",
    )
    op.add_column("app_user", sa.Column("density", sa.String(length=10), nullable=True))
    op.create_check_constraint(
        "ck_app_user_density_allowed",
        "app_user",
        "density IS NULL OR density IN ('comfy', 'compact')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_app_user_density_allowed", "app_user", type_="check")
    op.drop_column("app_user", "density")
    op.drop_constraint("ck_app_user_theme_allowed", "app_user", type_="check")
    op.execute("UPDATE app_user SET theme = 'cobalt' WHERE theme IN ('standard', 'colour-blind')")
    op.create_check_constraint(
        "ck_app_user_theme_allowed",
        "app_user",
        "theme IS NULL OR theme IN ('cobalt', 'petrol')",
    )
