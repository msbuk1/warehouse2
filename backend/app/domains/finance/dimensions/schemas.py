"""Pydantic request/response models for accounting-dimension endpoints (feature 06D).

Shapes match ``frontend/src/features/ledger/api.ts`` exactly (the fixed 06D
contract): dimension and value outputs expose only the fields the frontend
models, dimension defaults travel as ``{owner_type, owner_id, defaults}``
with a nullable ``value_id`` per entry (null deletes that default), and the
resolve preview returns the ``LINE|SOURCE_LINE|SOURCE_HEADER|MASTER|DEFAULT|NONE``
source union the frontend declares. ``code`` appears on the update models
only so the service can enforce the used-value code rule (DIM-08); the
frontend never sends it.
"""

from __future__ import annotations

import uuid
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

DimensionRequiredFor = Literal["NONE", "PL_ONLY", "ALL"]
DimensionOwnerType = Literal[
    "customer", "supplier", "product", "warehouse", "product_category", "customer_group"
]
DimensionResolutionSource = Literal[
    "LINE", "SOURCE_LINE", "SOURCE_HEADER", "MASTER", "DEFAULT", "NONE"
]


class _DeactivateBody(BaseModel):
    """Body accepted for symmetry; deactivation needs no payload."""


class DimensionOut(BaseModel):
    """A dimension in the registry as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    name: str
    required_for: DimensionRequiredFor
    default_value_id: uuid.UUID | None
    is_active: bool


class DimensionCreateRequest(BaseModel):
    """Create a dimension; its default value is set afterwards via PATCH."""

    code: str = Field(min_length=1, max_length=30)
    name: str = Field(min_length=1, max_length=100)
    required_for: DimensionRequiredFor
    default_value_id: uuid.UUID | None = None
    is_active: bool = True


class DimensionUpdateRequest(BaseModel):
    """Change editable dimension fields; ``code`` may only repeat the current code.

    ``default_value_id`` follows PATCH tri-state semantics: omitted leaves
    the stored default, explicit null clears it.
    """

    code: str | None = Field(default=None, min_length=1, max_length=30)
    name: str | None = Field(default=None, min_length=1, max_length=100)
    required_for: DimensionRequiredFor | None = None
    default_value_id: uuid.UUID | None = None
    is_active: bool | None = None


class DimensionValueOut(BaseModel):
    """One dimension value as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    dimension_id: uuid.UUID
    code: str
    name: str
    is_active: bool


class DimensionValueCreateRequest(BaseModel):
    """Create a value under one dimension."""

    code: str = Field(min_length=1, max_length=30)
    name: str = Field(min_length=1, max_length=100)
    is_active: bool = True


class DimensionValueUpdateRequest(BaseModel):
    """Change editable value fields.

    ``code`` is accepted so the service can reject a change on a used
    value with 422 (DIM-08); an unused value may be recoded.
    """

    code: str | None = Field(default=None, min_length=1, max_length=30)
    name: str | None = Field(default=None, min_length=1, max_length=100)
    is_active: bool | None = None


class DimensionDefaultEntry(BaseModel):
    """One dimension default for an owner; a null ``value_id`` deletes it."""

    dimension_id: uuid.UUID
    value_id: uuid.UUID | None = None


class DimensionDefaultsOut(BaseModel):
    """The dimension defaults currently stored for one master record."""

    owner_type: str
    owner_id: uuid.UUID
    defaults: list[DimensionDefaultEntry] = Field(default_factory=list)


class DimensionDefaultsPutRequest(BaseModel):
    """Replace the supplied dimension defaults for one master record."""

    owner_type: DimensionOwnerType
    owner_id: uuid.UUID
    defaults: list[DimensionDefaultEntry] = Field(default_factory=list)


class DimensionResolveRequest(BaseModel):
    """Resolution preview context for one dimension (DIM-04).

    When ``master_value_id`` is omitted, the optional owner ids enrich the
    MASTER tier (product->category and customer->group inheritance); an
    explicit ``master_value_id`` always beats that enrichment.
    """

    dimension_id: uuid.UUID
    explicit_value_id: uuid.UUID | None = None
    source_line_value_id: uuid.UUID | None = None
    source_header_value_id: uuid.UUID | None = None
    master_value_id: uuid.UUID | None = None
    product_id: uuid.UUID | None = None
    customer_id: uuid.UUID | None = None
    supplier_id: uuid.UUID | None = None
    warehouse_id: uuid.UUID | None = None


class DimensionResolveOut(BaseModel):
    """The resolved value and its source; ``NONE`` when nothing matched.

    ``master_owner_type`` names the owner that supplied an enriched MASTER
    value; it is null when no MASTER value won or ``master_value_id`` was
    passed directly.
    """

    value_id: uuid.UUID | None = None
    value_code: str | None = None
    source: DimensionResolutionSource
    master_owner_type: DimensionOwnerType | None = None
