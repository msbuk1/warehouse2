"""Pydantic request and response models for the currency endpoints (feature 32)."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field


class CurrencyOut(BaseModel):
    """A currency reference row as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    code: str
    name: str
    symbol: str
    minor_units: int | None
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class ExchangeRateOut(BaseModel):
    """An exchange rate: units of foreign currency per £1 (FX-02)."""

    model_config = ConfigDict(from_attributes=True)

    currency_code: str
    rate_date: date
    rate: Decimal
    source: str
    entered_by: str
    entered_at: datetime


class ExchangeRateCreateRequest(BaseModel):
    """Manual exchange-rate entry for one currency and value date."""

    model_config = ConfigDict(extra="forbid")

    currency_code: str = Field(min_length=3, max_length=3, pattern=r"^[A-Za-z]{3}$")
    rate_date: date
    rate: Decimal = Field(gt=0, decimal_places=12)


class CurrencySettingOut(BaseModel):
    """The company base-currency setting."""

    model_config = ConfigDict(from_attributes=True)

    base_currency_code: str
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class CurrencySettingUpdateRequest(BaseModel):
    """Change the company base currency (blocked once transactions exist)."""

    model_config = ConfigDict(extra="forbid")

    base_currency_code: str = Field(min_length=3, max_length=3, pattern=r"^[A-Za-z]{3}$")
