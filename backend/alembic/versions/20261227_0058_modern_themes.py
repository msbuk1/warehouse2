"""Retire the COBALT and PETROL themes (feature 38, slice 2, UI-01).

Revision ID: 20261227_0058
Revises: 20261226_0057
Create Date: 2026-12-27

Moves every saved ``cobalt`` or ``petrol`` choice to ``standard`` and keeps its
light or dark mode. Dark was the default until now, so existing users who never
chose a mode are set to dark; new users start on light.

Downgrade allows the old names again and maps ``standard`` and ``colour-blind``
to ``cobalt``. An earlier ``petrol`` choice cannot be restored.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261227_0058"
down_revision: str | None = "20261226_0057"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint("ck_app_user_theme_allowed", "app_user", type_="check")
    op.execute("UPDATE app_user SET theme = 'standard' WHERE theme IN ('cobalt', 'petrol')")
    op.execute("UPDATE app_user SET theme_mode = 'dark' WHERE theme_mode IS NULL")
    op.create_check_constraint(
        "ck_app_user_theme_allowed",
        "app_user",
        "theme IS NULL OR theme IN ('standard', 'colour-blind')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_app_user_theme_allowed", "app_user", type_="check")
    op.execute("UPDATE app_user SET theme = 'cobalt' WHERE theme IS NOT NULL")
    op.create_check_constraint(
        "ck_app_user_theme_allowed",
        "app_user",
        "theme IS NULL OR theme IN ('cobalt', 'petrol', 'standard', 'colour-blind')",
    )
