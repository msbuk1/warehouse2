"""Restrict theme preference to MERIDIAN only (X-17, feature 03 post-build).

Revision ID: 20261217_0050
Revises: 20261217_0049
Create Date: 2026-12-17

Removes the AS/400, Classic, Nord, Gruvbox and Solarized theme keys. Existing
non-null theme preferences are mapped to the sole remaining theme,
``meridian``, so a stored preference is preserved rather than cleared; NULL
rows stay NULL (default theme). Replaces the six-value
``app_user.theme`` check constraint with the meridian-only constraint. No
column change: ``theme`` remains a nullable ``String(20)``.

Downgrade restores the previous six-value constraint without touching data:
the stored ``meridian`` values are valid under it.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261217_0050"
down_revision: str | None = "20261217_0049"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_THEMES = "('as400', 'classic', 'nord', 'gruvbox', 'solarized', 'meridian')"
_MERIDIAN_ONLY = "('meridian')"


def upgrade() -> None:
    op.execute(
        "UPDATE app_user SET theme = 'meridian' WHERE theme IS NOT NULL AND theme <> 'meridian'"
    )
    op.drop_constraint("ck_app_user_theme_allowed", "app_user", type_="check")
    op.create_check_constraint(
        "ck_app_user_theme_allowed",
        "app_user",
        f"theme IS NULL OR theme IN {_MERIDIAN_ONLY}",
    )


def downgrade() -> None:
    op.drop_constraint("ck_app_user_theme_allowed", "app_user", type_="check")
    op.create_check_constraint(
        "ck_app_user_theme_allowed",
        "app_user",
        f"theme IS NULL OR theme IN {_THEMES}",
    )
