"""Add custom labels, languages and each user's language.

Revision ID: 20261229_0074
Revises: 20261228_0073
Create Date: 2026-12-29

``label_language`` holds the languages users can choose; English is inserted
and cannot be switched off. ``label_text`` holds the company's own text for one
label in one language. Built-in English stays in the code. ``app_user.language``
is nullable; NULL means English.

Downgrade drops the column and both tables, including any company text.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261229_0074"
down_revision: str | None = "20261228_0073"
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
    language = op.create_table(
        "label_language",
        sa.Column("code", sa.String(length=12), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        _actor("created_by"),
        _actor("updated_by"),
        *_timestamps(),
        sa.CheckConstraint(
            "code ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$'",
            name=op.f("ck_label_language_code_format"),
        ),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 100", name=op.f("ck_label_language_name_present")
        ),
        sa.CheckConstraint(
            "code <> 'en' OR is_active", name=op.f("ck_label_language_english_active")
        ),
        sa.CheckConstraint("version >= 1", name=op.f("ck_label_language_version_positive")),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0", name=op.f("ck_label_language_created_by_present")
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0", name=op.f("ck_label_language_updated_by_present")
        ),
        sa.PrimaryKeyConstraint("code", name=op.f("pk_label_language")),
    )
    op.bulk_insert(language, [{"code": "en", "name": "English"}])

    op.create_table(
        "label_text",
        sa.Column("language_code", sa.String(length=12), nullable=False),
        sa.Column("key", sa.String(length=200), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("source_english", sa.Text(), nullable=False),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("updated_by", sa.String(length=100), nullable=False),
        *_timestamps(),
        sa.CheckConstraint("version >= 1", name=op.f("ck_label_text_version_positive")),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0", name=op.f("ck_label_text_updated_by_present")
        ),
        sa.CheckConstraint("length(btrim(text)) > 0", name=op.f("ck_label_text_text_present")),
        sa.ForeignKeyConstraint(
            ["language_code"],
            ["label_language.code"],
            name=op.f("fk_label_text_language_code_label_language"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("language_code", "key", name=op.f("pk_label_text")),
    )

    op.add_column("app_user", sa.Column("language", sa.String(length=12), nullable=True))
    op.create_foreign_key(
        op.f("fk_app_user_language_label_language"),
        "app_user",
        "label_language",
        ["language"],
        ["code"],
        ondelete="RESTRICT",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("fk_app_user_language_label_language"), "app_user", type_="foreignkey")
    op.drop_column("app_user", "language")
    op.drop_table("label_text")
    op.drop_table("label_language")
