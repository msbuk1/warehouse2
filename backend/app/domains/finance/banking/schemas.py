"""Pydantic request/response models for company bank accounts (feature 13).

A company bank account is not a party's bank details: it is the company's
own account that payments settle through (R2R-30), linked 1:1 to a
cash-at-bank GL account. Default reads expose the account number and sort
code masked (``••••`` plus last four) with ``has_full_details`` false,
unless the caller holds ``accounting:bank:reveal``; the reveal endpoint
returns the full values and is audited. A party's
``default_bank_account_id`` (on the supplier/customer schemas) names the
default company bank account for that party's payments — it is not the
party's own bank_details.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class BankAccountCreateRequest(_StrictModel):
    """Create a company bank account linked to a cash-at-bank GL account."""

    name: str = Field(min_length=1, max_length=100)
    gl_account_id: uuid.UUID
    account_number: str | None = Field(default=None, max_length=50)
    sort_code: str | None = Field(default=None, max_length=20)
    currency_code: str = Field(default="GBP", min_length=3, max_length=3)
    opening_balance: Decimal = Field(default=Decimal("0"))
    opening_balance_date: date | None = None
    is_active: bool = True


class BankAccountUpdateRequest(_StrictModel):
    """Change an editable bank-account field; omitted fields are unchanged.

    ``gl_account_id`` is immutable: supplying a different one is rejected.
    ``account_number``/``sort_code``/``opening_balance_date`` supplied as
    explicit null clear the stored value.
    """

    name: str | None = Field(default=None, min_length=1, max_length=100)
    gl_account_id: uuid.UUID | None = None
    account_number: str | None = Field(default=None, max_length=50)
    sort_code: str | None = Field(default=None, max_length=20)
    currency_code: str | None = Field(default=None, min_length=3, max_length=3)
    opening_balance: Decimal | None = None
    opening_balance_date: date | None = None
    is_active: bool | None = None


class BankAccountOut(BaseModel):
    """A company bank account; account number/sort code masked by default."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    gl_account_id: uuid.UUID
    gl_account_code: str | None = None
    gl_account_name: str | None = None
    account_number: str | None
    sort_code: str | None
    currency_code: str
    opening_balance: Decimal
    opening_balance_date: date | None
    is_active: bool
    has_full_details: bool = False
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


__all__ = [
    "BankAccountCreateRequest",
    "BankAccountOut",
    "BankAccountUpdateRequest",
]
