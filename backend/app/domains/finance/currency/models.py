"""Currency reference data, exchange rates and the company base-currency setting.

Feature 32 slice 1 (ADR-0048): the ISO 4217 currency list with a per-company
activation flag, exchange rates keyed by currency and value date in units of
foreign currency per £1, and the company's base-currency setting.
"""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    SmallInteger,
    String,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.domains.platform.money import RATE_PRECISION, RATE_SCALE
from app.models.base import Base, MasterDataMixin, TimestampMixin, master_data_table_args

# Full-precision exchange rates (28, 12) live in platform.money so the
# document-header rate columns share one definition; re-exported here for
# the currency domain's existing imports.


class Currency(Base, MasterDataMixin):
    """An ISO 4217 currency; the activation flag is the company's own."""

    __tablename__ = "currency"

    code: Mapped[str] = mapped_column(String(3), primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    symbol: Mapped[str] = mapped_column(String(10), nullable=False)
    minor_units: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)

    __table_args__ = master_data_table_args(
        CheckConstraint("code ~ '^[A-Z]{3}$'", name="code_format"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
        CheckConstraint("length(btrim(symbol)) BETWEEN 1 AND 10", name="symbol_present"),
        CheckConstraint(
            "minor_units IS NULL OR minor_units BETWEEN 0 AND 4",
            name="minor_units_range",
        ),
    )


class ExchangeRate(Base):
    """One rate per currency and value date: units of FC per £1 (FX-02, FX-03)."""

    __tablename__ = "exchange_rate"

    currency_code: Mapped[str] = mapped_column(
        String(3),
        ForeignKey("currency.code", ondelete="RESTRICT"),
        primary_key=True,
    )
    rate_date: Mapped[date] = mapped_column(Date, primary_key=True)
    rate: Mapped[Decimal] = mapped_column(Numeric(RATE_PRECISION, RATE_SCALE), nullable=False)
    source: Mapped[str] = mapped_column(String(10), nullable=False)
    entered_by: Mapped[str] = mapped_column(String(100), nullable=False)
    entered_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (
        CheckConstraint("currency_code ~ '^[A-Z]{3}$'", name="currency_code_format"),
        CheckConstraint("rate > 0", name="rate_positive"),
        CheckConstraint("source IN ('FEED', 'MANUAL')", name="source_allowed"),
        CheckConstraint("length(btrim(entered_by)) > 0", name="entered_by_present"),
        Index("ix_exchange_rate_rate_date", "rate_date"),
    )


class CompanyCurrencySetting(Base, TimestampMixin):
    """Company base-currency setting (single row, id = 1; default GBP)."""

    __tablename__ = "company_currency_setting"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    base_currency_code: Mapped[str] = mapped_column(
        String(3),
        ForeignKey("currency.code", ondelete="RESTRICT"),
        nullable=False,
        default="GBP",
        server_default=text("'GBP'"),
    )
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
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(base_currency_code)) = 3", name="base_currency_code_present"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
    )
