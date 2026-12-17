"""Add MERIDIAN theme preference (X-17, feature 03 post-build).

Revision ID: 20261217_0049
Revises: 20261217_0048
Create Date: 2026-12-17

Replaces the ``app_user.theme`` check constraint with the same six allowed
values, adding ``meridian`` (frontend display label MERIDIAN). No column
change: ``theme`` remains a nullable ``String(20)``.

Downgrade clears any ``theme = 'meridian'`` preference to NULL first, so the
preference falls back to the default AS/400 theme, then restores the previous
five-value constraint.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261217_0049"
down_revision: str | None = "20261217_0048"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD_THEMES = "('as400', 'classic', 'nord', 'gruvbox', 'solarized')"
_THEMES = "('as400', 'classic', 'nord', 'gruvbox', 'solarized', 'meridian')"


def upgrade() -> None:
    op.drop_constraint("ck_app_user_theme_allowed", "app_user", type_="check")
    op.create_check_constraint(
        "ck_app_user_theme_allowed",
        "app_user",
        f"theme IS NULL OR theme IN {_THEMES}",
    )


def downgrade() -> None:
    op.execute("UPDATE app_user SET theme = NULL WHERE theme = 'meridian'")
    op.drop_constraint("ck_app_user_theme_allowed", "app_user", type_="check")
    op.create_check_constraint(
        "ck_app_user_theme_allowed",
        "app_user",
        f"theme IS NULL OR theme IN {_OLD_THEMES}",
    )
