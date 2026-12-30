"""Add company settings with the help address.

Revision ID: 20261230_0077
Revises: 20261229_0076
Create Date: 2026-12-30

``company_setting`` holds one row of company-wide settings. Its first setting is
``help_url`` (UI-08): NULL means no help site, so the help icon stays hidden.

Downgrade drops the table, including any saved address.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261230_0077"
down_revision: str | None = "20261229_0076"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _timestamps() -> list[sa.Column[object]]:
    return [
        sa.Column(name, sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False)
        for name in ("created_at", "updated_at")
    ]


def _actor(name: str) -> sa.Column[object]:
    return sa.Column(
        name, sa.String(length=100), server_default=sa.text("'system'"), nullable=False
    )


def upgrade() -> None:
    setting = op.create_table(
        "company_setting",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("help_url", sa.Text(), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        _actor("created_by"),
        _actor("updated_by"),
        *_timestamps(),
        sa.CheckConstraint("id = 1", name=op.f("ck_company_setting_singleton_row")),
        sa.CheckConstraint(
            "help_url ~ '^https://' AND length(help_url) <= 2000",
            name=op.f("ck_company_setting_help_url_https"),
        ),
        sa.CheckConstraint("version >= 1", name=op.f("ck_company_setting_version_positive")),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0", name=op.f("ck_company_setting_created_by_present")
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0", name=op.f("ck_company_setting_updated_by_present")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_company_setting")),
    )
    op.bulk_insert(setting, [{"id": 1}])


def downgrade() -> None:
    op.drop_table("company_setting")
