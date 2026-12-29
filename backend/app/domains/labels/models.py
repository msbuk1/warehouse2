"""Company label text and the languages it can be written in (feature 38)."""

from __future__ import annotations

from sqlalchemy import CheckConstraint, ForeignKey, Integer, String, Text
from sqlalchemy import text as sql_text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, MasterDataMixin, TimestampMixin, master_data_table_args

DEFAULT_LANGUAGE = "en"
LANGUAGE_CODE_PATTERN = r"^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$"
MAX_KEY_LENGTH = 200


class LabelLanguage(Base, MasterDataMixin):
    """A language users can choose. English is always present and active."""

    __tablename__ = "label_language"

    code: Mapped[str] = mapped_column(String(12), primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)

    __table_args__ = master_data_table_args(
        CheckConstraint(f"code ~ '{LANGUAGE_CODE_PATTERN}'", name="code_format"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
        CheckConstraint(f"code <> '{DEFAULT_LANGUAGE}' OR is_active", name="english_active"),
    )


class LabelText(Base, TimestampMixin):
    """The company's own text for one label in one language.

    ``source_english`` is the English that users saw when this text was saved.
    When that English changes later, the text is marked for review.
    """

    __tablename__ = "label_text"

    language_code: Mapped[str] = mapped_column(
        String(12), ForeignKey("label_language.code", ondelete="RESTRICT"), primary_key=True
    )
    key: Mapped[str] = mapped_column(String(MAX_KEY_LENGTH), primary_key=True)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    source_english: Mapped[str] = mapped_column(Text, nullable=False)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=sql_text("1")
    )
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)

    __table_args__ = (
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        CheckConstraint("length(btrim(text)) > 0", name="text_present"),
    )
