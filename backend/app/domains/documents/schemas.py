"""Pydantic models for the document designer (DOC-01..07; feature 28).

Layouts are strict (``extra="forbid"``): a discriminated union of blocks and
all seven sections required. Semantic catalogue checks (unknown fields,
formats, table sources) live in ``fields.validate_layout`` and run at save
time in the service, so their 422s can name the dotted layout path.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.domains.documents.models import DOCUMENT_TYPES

FontFamily = Literal["sans", "serif", "mono"]
Align = Literal["left", "center", "right"]
# Block position places the block within its section row; it is distinct from
# ``align``, which aligns content *inside* the block. A non-left block is
# isolated in its own row by both renderers (see ``render_pdf``).
Position = Literal["left", "center", "right"]
DocumentType = Literal[
    "purchase_order",
    "sales_order_acknowledgement",
    "sales_invoice",
    "putaway_label",
    "package_label",
]

assert set(DOCUMENT_TYPES) == {
    "purchase_order",
    "sales_order_acknowledgement",
    "sales_invoice",
    "putaway_label",
    "package_label",
}


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


COLOUR_PATTERN = r"^#[0-9a-fA-F]{6}$"
DEFAULT_COLOUR = "#000000"


class VisibleWhen(_StrictModel):
    """Declarative conditional-visibility rule (DOC-25, slice 4).

    Pick-list only: a catalogue field (header/page scope, checked semantically
    in ``fields.validate_layout``), one of four fixed operators and an optional
    comparison value. No expression language exists anywhere in the model.
    """

    field: str = Field(max_length=100)
    op: Literal["is_set", "is_not_set", "equals", "not_equals"] = "is_set"
    value: str | None = Field(default=None, max_length=200)


class _BlockBase(_StrictModel):
    width_pct: int = Field(default=100, ge=5, le=100)


class _PositionedBlock(_BlockBase):
    """Blocks that carry a row ``position`` (all types except spacer/page_break)."""

    position: Position = "left"
    # Optional so stored layouts without the key stay valid; evaluated once in
    # resolve() and emitted on the resolved block only when the rule fails.
    visible_when: VisibleWhen | None = None


class _FontFields(_StrictModel):
    font_family: FontFamily = "sans"
    size_pt: int = Field(default=10, ge=6, le=36)
    bold: bool = False
    italic: bool = False
    align: Align = "left"
    # Element colour (Matt's 2026-12-26 amendment): default black; resolve()
    # omits the key when it is the default so unchanged templates resolve
    # byte-for-byte as before.
    colour: str = Field(default=DEFAULT_COLOUR, pattern=COLOUR_PATTERN)


class LogoBlock(_PositionedBlock):
    type: Literal["logo"] = "logo"
    align: Align = "left"


class TextBlock(_PositionedBlock, _FontFields):
    type: Literal["text"] = "text"
    text: str = Field(max_length=2000)


class FieldBlock(_PositionedBlock, _FontFields):
    type: Literal["field"] = "field"
    field: str = Field(max_length=100)
    label: str | None = Field(default=None, max_length=100)
    show_label: bool = True
    format: str | None = Field(default=None, max_length=30)


class TableColumn(_BlockBase, _FontFields):
    field: str = Field(max_length=100)
    label: str | None = Field(default=None, max_length=100)
    format: str | None = Field(default=None, max_length=30)


class TableBlock(_PositionedBlock):
    type: Literal["table"] = "table"
    source: Literal["lines", "charges", "vat_summary"]
    columns: list[TableColumn] = Field(min_length=1, max_length=30)


class TotalsBlock(_PositionedBlock, _FontFields):
    type: Literal["totals"] = "totals"
    rows: list[str] = Field(min_length=1, max_length=30)
    align: Align = "right"


class BarcodeBlock(_PositionedBlock, _FontFields):
    type: Literal["barcode"] = "barcode"
    field: str = Field(max_length=100)
    human_readable: bool = True


class QrBlock(_PositionedBlock):
    """QR code of a barcode-capable text field (slice 4).

    The module matrix is computed once in ``resolve()`` so both renderers draw
    identical codes; QR modules stay black regardless of element colour.
    """

    type: Literal["qr"] = "qr"
    field: str = Field(max_length=100)


class RuleBlock(_PositionedBlock):
    """Horizontal rule (divider line); fixed 0.5 mm, colour configurable."""

    type: Literal["rule"] = "rule"
    colour: str = Field(default=DEFAULT_COLOUR, pattern=COLOUR_PATTERN)


class SpacerBlock(_BlockBase):
    type: Literal["spacer"] = "spacer"
    height_mm: Decimal = Field(default=Decimal("5"), gt=0, le=500)
    visible_when: VisibleWhen | None = None


class PageBreakBlock(_StrictModel):
    type: Literal["page_break"] = "page_break"


# Blocks allowed inside a column: no nested column and no page_break (both are
# rejected structurally because the inner union excludes them).
InnerBlock = Annotated[
    LogoBlock
    | TextBlock
    | FieldBlock
    | TableBlock
    | TotalsBlock
    | BarcodeBlock
    | QrBlock
    | RuleBlock
    | SpacerBlock,
    Field(discriminator="type"),
]


class ColumnBlock(_PositionedBlock):
    """A column stack: takes ``width_pct`` of its section row like any other
    block, and stacks its inner blocks vertically inside it. Inner
    ``width_pct`` values are relative to the column width. A column carries
    no font/align of its own."""

    type: Literal["column"] = "column"
    width_pct: int = Field(default=50, ge=5, le=100)
    blocks: list[InnerBlock] = Field(default_factory=list)


Block = Annotated[
    LogoBlock
    | TextBlock
    | FieldBlock
    | TableBlock
    | TotalsBlock
    | BarcodeBlock
    | QrBlock
    | RuleBlock
    | SpacerBlock
    | PageBreakBlock
    | ColumnBlock,
    Field(discriminator="type"),
]


class LayoutSections(_StrictModel):
    """All seven sections, required on save (they may be empty lists)."""

    page_header: list[Block]
    document_header: list[Block]
    pre_grid: list[Block]
    grid: list[Block]
    post_grid: list[Block]
    document_footer: list[Block]
    page_footer: list[Block]


class TemplateLayout(_StrictModel):
    sections: LayoutSections


# -- company profile --------------------------------------------------------


class CompanyProfileUpdateRequest(_StrictModel):
    """PATCH body for the singleton profile; omitted fields are unchanged."""

    company_name: str | None = Field(default=None, max_length=200)
    address_line1: str | None = Field(default=None, max_length=200)
    address_line2: str | None = Field(default=None, max_length=200)
    city: str | None = Field(default=None, max_length=100)
    county: str | None = Field(default=None, max_length=100)
    postcode: str | None = Field(default=None, max_length=20)
    country_code: str | None = Field(default=None, max_length=2)
    company_registration_number: str | None = Field(default=None, max_length=20)
    registered_in: str | None = Field(default=None, max_length=50)
    registered_office: str | None = Field(default=None, max_length=300)
    vat_registration_number: str | None = Field(default=None, max_length=20)
    phone: str | None = Field(default=None, max_length=30)
    email: str | None = Field(default=None, max_length=255)
    accounts_payable_email: str | None = Field(default=None, max_length=255)
    purchase_terms_location: str | None = Field(default=None, max_length=300)
    invoice_terms: str | None = Field(default=None, max_length=500)
    # Needs accounting:bank:reveal, as the bank account does: both tell customers
    # where to send money.
    payment_note: str | None = Field(default=None, max_length=300)
    # Changing it needs accounting:bank:reveal: it publishes the full number.
    invoice_bank_account_id: uuid.UUID | None = None

    @field_validator("country_code", mode="before")
    @classmethod
    def _alpha2(cls, value: object) -> object:
        if value is None:
            return None
        text_value = str(value).strip().upper()
        if text_value == "":
            return ""
        if len(text_value) != 2 or not text_value.isalpha():
            raise ValueError("country_code must be an ISO alpha-2 code (or empty).")
        return text_value

    @field_validator("email", "accounts_payable_email", mode="before")
    @classmethod
    def _email_shape(cls, value: object) -> object:
        if value is None:
            return None
        text_value = str(value).strip()
        if text_value and "@" not in text_value:
            raise ValueError("An email address must contain '@' (or be empty).")
        return text_value


class LogoMetaOut(BaseModel):
    id: uuid.UUID
    sha256: str
    filename: str
    mime_type: str
    size_bytes: int
    uploaded_at: datetime


class CompanyProfileOut(BaseModel):
    id: int
    company_name: str
    address_line1: str
    address_line2: str
    city: str
    county: str
    postcode: str
    country_code: str
    company_registration_number: str
    registered_in: str
    registered_office: str
    vat_registration_number: str
    phone: str
    email: str
    accounts_payable_email: str
    purchase_terms_location: str
    invoice_terms: str
    payment_note: str
    invoice_bank_account_id: uuid.UUID | None
    logo_id: uuid.UUID | None
    has_logo: bool
    logo: LogoMetaOut | None
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


# -- templates ---------------------------------------------------------------


class TemplateCreateRequest(_StrictModel):
    document_type: DocumentType
    name: str = Field(max_length=100)
    # Party scope (optional, immutable after creation): supplier defaults for
    # purchase_order, customer defaults for sales_order_acknowledgement.
    supplier_id: uuid.UUID | None = None
    customer_id: uuid.UUID | None = None
    page_width_mm: Decimal = Field(gt=0, le=1000)
    page_height_mm: Decimal = Field(gt=0, le=1000)
    margin_mm: Decimal = Field(default=Decimal("10"), ge=0, le=200)
    layout: TemplateLayout
    is_default: bool = False
    is_active: bool = True


class TemplateUpdateRequest(_StrictModel):
    """PATCH body; party-scope fields are accepted only so changes can be rejected."""

    name: str | None = Field(default=None, max_length=100)
    supplier_id: uuid.UUID | None = None
    customer_id: uuid.UUID | None = None
    page_width_mm: Decimal | None = Field(default=None, gt=0, le=1000)
    page_height_mm: Decimal | None = Field(default=None, gt=0, le=1000)
    margin_mm: Decimal | None = Field(default=None, ge=0, le=200)
    layout: TemplateLayout | None = None

    @property
    def scope_fields_set(self) -> bool:
        """Whether the client attempted to set a party scope on PATCH."""
        return bool(self.model_fields_set & {"supplier_id", "customer_id"})


class TemplateOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    name: str
    supplier_id: uuid.UUID | None
    customer_id: uuid.UUID | None
    is_active: bool
    is_default: bool
    page_width_mm: Decimal
    page_height_mm: Decimal
    margin_mm: Decimal
    layout: dict[str, object]
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class GeneratePdfRequest(_StrictModel):
    """Optional body for PDF generation; empty means the resolved default."""

    template_id: uuid.UUID | None = None


class ResolvePreviewPage(_StrictModel):
    """Draft page setup override for the resolve-preview endpoint.

    Same constraints as template create; all three fields are required inside
    the override so a partial page cannot silently reset the saved margin.
    """

    width_mm: Decimal = Field(gt=0, le=1000)
    height_mm: Decimal = Field(gt=0, le=1000)
    margin_mm: Decimal = Field(ge=0, le=200)


class ResolvePreviewRequest(_StrictModel):
    """Body for ``POST /templates/{id}/resolve-preview``: draft layout + page."""

    layout: TemplateLayout
    page: ResolvePreviewPage | None = None


# -- field catalogue ----------------------------------------------------------


class FieldCatalogueEntryOut(BaseModel):
    key: str
    label: str
    kind: str
    group: str
    scope: str
    barcode_capable: bool
    formats: list[str]
    default_format: str


class TotalsEntryOut(BaseModel):
    key: str
    label: str


class DocumentTypeCatalogueOut(BaseModel):
    document_type: str
    fields: list[FieldCatalogueEntryOut]
    totals: list[TotalsEntryOut]
    allowed_table_sources: list[str]
    sections: list[str]


class FieldCatalogueOut(BaseModel):
    document_types: list[DocumentTypeCatalogueOut]


__all__ = [
    "BarcodeBlock",
    "Block",
    "ColumnBlock",
    "CompanyProfileOut",
    "CompanyProfileUpdateRequest",
    "DocumentTypeCatalogueOut",
    "FieldBlock",
    "FieldCatalogueEntryOut",
    "FieldCatalogueOut",
    "GeneratePdfRequest",
    "InnerBlock",
    "LayoutSections",
    "LogoBlock",
    "LogoMetaOut",
    "PageBreakBlock",
    "Position",
    "QrBlock",
    "ResolvePreviewPage",
    "ResolvePreviewRequest",
    "RuleBlock",
    "SpacerBlock",
    "TableBlock",
    "TableColumn",
    "TemplateCreateRequest",
    "TemplateLayout",
    "TemplateOut",
    "TemplateUpdateRequest",
    "TextBlock",
    "TotalsBlock",
    "TotalsEntryOut",
    "VisibleWhen",
]
