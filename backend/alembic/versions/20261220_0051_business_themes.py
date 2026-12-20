"""Replace MERIDIAN with COBALT and PETROL business themes (X-17, feature 03).

Revision ID: 20261220_0051
Revises: 20261217_0050
Create Date: 2026-12-20

Replaces the meridian-only theme preference with the two business themes,
``cobalt`` and ``petrol``. Existing non-null preferences not already using one
of those keys are mapped to the default ``cobalt`` theme; NULL rows stay NULL.
Replaces the ``app_user.theme`` check constraint with the two-value constraint.
No column change: ``theme`` remains a nullable ``String(20)``.

Downgrade maps both business themes to ``meridian`` and restores the previous
meridian-only constraint.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261220_0051"
down_revision: str | None = "20261217_0050"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_BUSINESS_THEMES = "('cobalt', 'petrol')"
_MERIDIAN_ONLY = "('meridian')"


def upgrade() -> None:
    op.drop_constraint("ck_app_user_theme_allowed", "app_user", type_="check")
    op.execute(
        "UPDATE app_user SET theme = 'cobalt' "
        "WHERE theme IS NOT NULL AND theme NOT IN ('cobalt', 'petrol')"
    )
    op.create_check_constraint(
        "ck_app_user_theme_allowed",
        "app_user",
        f"theme IS NULL OR theme IN {_BUSINESS_THEMES}",
    )


def downgrade() -> None:
    op.drop_constraint("ck_app_user_theme_allowed", "app_user", type_="check")
    op.execute("UPDATE app_user SET theme = 'meridian' WHERE theme IN ('cobalt', 'petrol')")
    op.create_check_constraint(
        "ck_app_user_theme_allowed",
        "app_user",
        f"theme IS NULL OR theme IN {_MERIDIAN_ONLY}",
    )
