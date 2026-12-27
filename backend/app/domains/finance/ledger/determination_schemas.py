"""Pydantic models for GL account determination endpoints (feature 06A).

Roles and transaction types are typed literals mirroring
``ledger.models.ACCOUNT_ROLES`` / ``DETERMINATION_TRANSACTION_TYPES``. The
effective-account source labels are machine-readable strings (``RULE_PRODUCT``,
``COMPANY_DEFAULT``, ``COMPANY_SETTING``, ``VAT_CODE``, ``UNRESOLVED`` …) that
the frontend maps to display phrases in its own round.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.domains.finance.ledger.models import ACCOUNT_ROLES, DETERMINATION_TRANSACTION_TYPES

AccountRole = Literal[
    "INVENTORY",
    "COGS",
    "SALES_REVENUE",
    "SALES_RETURNS",
    "PURCHASE_EXPENSE",
    "PURCHASE_RETURNS",
    "GRNI",
    "PURCHASE_PRICE_VARIANCE",
    "STOCK_ADJUSTMENT_EXPENSE",
    "AR_CONTROL",
    "AP_CONTROL",
    "VAT_OUTPUT",
    "VAT_INPUT",
    "VAT_CLEARING",
    "YEAR_END_CLEARING",
    "BANK_CHARGES",
    "BANK",
    "BANK_INTEREST_INCOME",
    "INTEREST",
    "WRITE_OFF",
    "FREIGHT_IN",
    "FREIGHT_OUT",
    # Feature 32 slice 2 (32B D-B8): rate element of the GRNI split, then the
    # slice 6 revaluation (FX-08). Both seeded with their accounts now.
    "FX_REALISED",
    "FX_UNREALISED",
]
TransactionType = Literal[
    "GENERIC",
    "GOODS_RECEIPT",
    "SHIPMENT",
    "STOCK_ADJUSTMENT",
    "PURCHASE_INVOICE",
    "SALES_INVOICE",
    "PAYMENT",
    "MANUAL_JOURNAL",
]

assert set(ACCOUNT_ROLES) == {
    "INVENTORY",
    "COGS",
    "SALES_REVENUE",
    "SALES_RETURNS",
    "PURCHASE_EXPENSE",
    "PURCHASE_RETURNS",
    "GRNI",
    "PURCHASE_PRICE_VARIANCE",
    "STOCK_ADJUSTMENT_EXPENSE",
    "AR_CONTROL",
    "AP_CONTROL",
    "VAT_OUTPUT",
    "VAT_INPUT",
    "VAT_CLEARING",
    "YEAR_END_CLEARING",
    "BANK_CHARGES",
    "BANK",
    "BANK_INTEREST_INCOME",
    "INTEREST",
    "WRITE_OFF",
    "FREIGHT_IN",
    "FREIGHT_OUT",
    "FX_REALISED",
    "FX_UNREALISED",
}
assert set(DETERMINATION_TRANSACTION_TYPES) == {
    "GENERIC",
    "GOODS_RECEIPT",
    "SHIPMENT",
    "STOCK_ADJUSTMENT",
    "PURCHASE_INVOICE",
    "SALES_INVOICE",
    "SALES_RETURN",
    "PAYMENT",
    "MANUAL_JOURNAL",
}


class DeterminationRuleOut(BaseModel):
    """One account-determination rule as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    transaction_type: str
    role: str
    warehouse_id: uuid.UUID | None
    product_category_id: uuid.UUID | None
    product_id: uuid.UUID | None
    supplier_id: uuid.UUID | None
    customer_id: uuid.UUID | None
    customer_group_id: uuid.UUID | None
    country: str | None
    charge_definition_id: uuid.UUID | None
    account_id: uuid.UUID
    account_code: str
    account_name: str
    priority: int
    valid_from: date | None
    valid_to: date | None
    notes: str | None
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class DeterminationRuleCreateRequest(BaseModel):
    """Create a determination rule (dimension must be allowed for the role)."""

    transaction_type: TransactionType
    role: AccountRole
    account_id: uuid.UUID
    warehouse_id: uuid.UUID | None = None
    product_category_id: uuid.UUID | None = None
    product_id: uuid.UUID | None = None
    supplier_id: uuid.UUID | None = None
    customer_id: uuid.UUID | None = None
    customer_group_id: uuid.UUID | None = None
    country: str | None = Field(default=None, min_length=2, max_length=2)
    charge_definition_id: uuid.UUID | None = None
    priority: int = 0
    valid_from: date | None = None
    valid_to: date | None = None
    notes: str | None = Field(default=None, max_length=500)
    is_active: bool = True


class DeterminationRuleUpdateRequest(BaseModel):
    """Change editable rule fields; omitted fields keep their stored value."""

    transaction_type: TransactionType | None = None
    role: AccountRole | None = None
    account_id: uuid.UUID | None = None
    warehouse_id: uuid.UUID | None = None
    product_category_id: uuid.UUID | None = None
    product_id: uuid.UUID | None = None
    supplier_id: uuid.UUID | None = None
    customer_id: uuid.UUID | None = None
    customer_group_id: uuid.UUID | None = None
    country: str | None = Field(default=None, min_length=2, max_length=2)
    charge_definition_id: uuid.UUID | None = None
    priority: int | None = None
    valid_from: date | None = None
    valid_to: date | None = None
    notes: str | None = Field(default=None, max_length=500)
    is_active: bool | None = None


class DeterminationTraceOut(BaseModel):
    """One considered rule in a resolution trace."""

    rule_id: uuid.UUID | None
    outcome: str
    source: str | None = None
    account_id: uuid.UUID | None = None
    specificity: int | None = None
    priority: int | None = None
    transaction_type: str | None = None
    vat_code_id: uuid.UUID | None = None


class EffectiveAccountOut(BaseModel):
    """The effective account for a role/dimension set (GLD-03)."""

    account_id: uuid.UUID | None
    code: str | None = None
    name: str | None = None
    source: str
    rule_id: uuid.UUID | None = None
    role: str
    transaction_type: str
    trace: list[dict[str, Any]] = Field(default_factory=list)


class SimulateRequest(BaseModel):
    """Simulate one resolution without writing a posting (GLD-10)."""

    transaction_type: TransactionType
    role: AccountRole
    warehouse_id: uuid.UUID | None = None
    product_category_id: uuid.UUID | None = None
    product_id: uuid.UUID | None = None
    supplier_id: uuid.UUID | None = None
    customer_id: uuid.UUID | None = None
    customer_group_id: uuid.UUID | None = None
    country: str | None = Field(default=None, min_length=2, max_length=2)
    charge_definition_id: uuid.UUID | None = None
    vat_code_id: uuid.UUID | None = None
    on_date: date | None = None
