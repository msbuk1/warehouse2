"""The single company settings row."""

from __future__ import annotations

from sqlalchemy import CheckConstraint, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin

MAX_HELP_URL_LENGTH = 2000


class CompanySetting(Base, TimestampMixin):
    """Company-wide settings; one row, id = 1, inserted by the migration."""

    __tablename__ = "company_setting"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # UI-08: NULL means this installation has no help site.
    help_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )

    __table_args__ = (
        CheckConstraint("id = 1", name="singleton_row"),
        CheckConstraint(
            f"help_url ~ '^https://' AND length(help_url) <= {MAX_HELP_URL_LENGTH}",
            name="help_url_https",
        ),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
    )
