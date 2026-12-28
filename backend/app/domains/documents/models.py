"""Document designer tables (DOC-01..07; feature 28).

``company_document_profile`` is the singleton company identity row (id = 1,
mirroring ``CompanyAccountingSetting``); ``document_logo`` holds logo
metadata for bytes stored through the shared content-addressed
``AttachmentStorage`` (deliberately not the feature-27 attachment aggregate,
so logos ignore the per-record attachment cap); ``document_template`` holds
structured print layouts per document type. Defaults are unique per scope:
one global default per type plus one default per (type, supplier) and per
(type, customer) party override — the three partial unique indexes below.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, MasterDataMixin, TimestampMixin, master_data_table_args

DOCUMENT_TYPES = (
    "purchase_order",
    "sales_order_acknowledgement",
    "sales_invoice",
    "putaway_label",
    "package_label",
)
_DOCUMENT_TYPE_SQL = ", ".join(f"'{value}'" for value in DOCUMENT_TYPES)

# Monetary-sized numeric for page geometry is unnecessary; mm dimensions use
# a modest NUMERIC(10, 2) instead of the money type.
Mm = Numeric(10, 2)


class DocumentLogo(Base):
    """One stored company logo (bytes in AttachmentStorage, DOC-02)."""

    __tablename__ = "document_logo"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(255), nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="RESTRICT", name="fk_document_logo_uploaded_by"),
        nullable=True,
    )
    uploaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (
        UniqueConstraint("sha256", name="uq_document_logo_sha256"),
        CheckConstraint("sha256 ~ '^[0-9a-f]{64}$'", name="sha256_format"),
        CheckConstraint("mime_type IN ('image/png', 'image/jpeg')", name="mime_type_allowed"),
        CheckConstraint("size_bytes > 0", name="size_bytes_positive"),
        CheckConstraint("length(btrim(filename)) BETWEEN 1 AND 255", name="filename_present"),
        Index("ix_document_logo_uploaded_by", "uploaded_by"),
    )

    @property
    def uploaded_by_id(self) -> uuid.UUID | None:
        """Sender id alias kept for presenters (uploaded_by is the FK column)."""
        return self.uploaded_by


class CompanyDocumentProfile(Base, TimestampMixin):
    """The single company document identity row (DOC-02); seeded id = 1."""

    __tablename__ = "company_document_profile"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    company_name: Mapped[str] = mapped_column(
        String(200), nullable=False, default="", server_default=text("''")
    )
    address_line1: Mapped[str] = mapped_column(
        String(200), nullable=False, default="", server_default=text("''")
    )
    address_line2: Mapped[str] = mapped_column(
        String(200), nullable=False, default="", server_default=text("''")
    )
    city: Mapped[str] = mapped_column(
        String(100), nullable=False, default="", server_default=text("''")
    )
    county: Mapped[str] = mapped_column(
        String(100), nullable=False, default="", server_default=text("''")
    )
    postcode: Mapped[str] = mapped_column(
        String(20), nullable=False, default="", server_default=text("''")
    )
    country_code: Mapped[str] = mapped_column(
        String(2), nullable=False, default="", server_default=text("''")
    )
    company_registration_number: Mapped[str] = mapped_column(
        String(20), nullable=False, default="", server_default=text("''")
    )
    registered_in: Mapped[str] = mapped_column(
        String(50), nullable=False, default="", server_default=text("''")
    )
    registered_office: Mapped[str] = mapped_column(
        String(300), nullable=False, default="", server_default=text("''")
    )
    vat_registration_number: Mapped[str] = mapped_column(
        String(20), nullable=False, default="", server_default=text("''")
    )
    phone: Mapped[str] = mapped_column(
        String(30), nullable=False, default="", server_default=text("''")
    )
    email: Mapped[str] = mapped_column(
        String(255), nullable=False, default="", server_default=text("''")
    )
    # Printed on purchase orders: where invoices go and where the terms are.
    accounts_payable_email: Mapped[str] = mapped_column(
        String(255), nullable=False, default="", server_default=text("''")
    )
    purchase_terms_location: Mapped[str] = mapped_column(
        String(300), nullable=False, default="", server_default=text("''")
    )
    # Printed on sales invoices: the company's own credit terms, and any other
    # way to pay (IBAN, payment link) below the bank details.
    invoice_terms: Mapped[str] = mapped_column(
        String(500), nullable=False, default="", server_default=text("''")
    )
    payment_note: Mapped[str] = mapped_column(
        String(300), nullable=False, default="", server_default=text("''")
    )
    logo_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("document_logo.id", ondelete="RESTRICT", name="fk_cdp_logo_id_document_logo"),
        nullable=True,
    )
    # The one company bank account whose details print on sales invoices.
    invoice_bank_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("bank_account.id", ondelete="RESTRICT", name="fk_cdp_invoice_bank_account_id"),
        nullable=True,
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

    logo: Mapped[DocumentLogo | None] = relationship(lazy="joined")

    @property
    def etag(self) -> str:
        """Return the HTTP entity tag for this profile version."""
        return f'"{self.version}"'

    __table_args__ = (
        CheckConstraint("id = 1", name="singleton_row"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint(
            "country_code = '' OR country_code ~ '^[A-Z]{2}$'", name="country_code_alpha2"
        ),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_company_document_profile_logo_id", "logo_id"),
        Index("ix_company_document_profile_invoice_bank_account_id", "invoice_bank_account_id"),
    )


class DocumentTemplate(Base, MasterDataMixin):
    """One structured print layout for a document type (DOC-03..05).

    Scope: global (both party FKs null) or a party override for one supplier
    (purchase orders) or one customer (sales-order acknowledgements). Scope
    is immutable after creation (enforced by the service). Default uniqueness
    is per scope via the three partial unique indexes in ``__table_args__``.
    """

    __tablename__ = "document_template"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    document_type: Mapped[str] = mapped_column(String(40), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    supplier_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT", name="fk_dt_supplier_id_supplier"),
        nullable=True,
    )
    customer_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT", name="fk_dt_customer_id_customer"),
        nullable=True,
    )
    is_default: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    page_width_mm: Mapped[Decimal] = mapped_column(Mm, nullable=False)
    page_height_mm: Mapped[Decimal] = mapped_column(Mm, nullable=False)
    margin_mm: Mapped[Decimal] = mapped_column(Mm, nullable=False, default=Decimal("10"))
    layout: Mapped[dict[str, object]] = mapped_column(JSONB, nullable=False)

    __table_args__ = master_data_table_args(
        UniqueConstraint("document_type", "name", name="uq_document_template_type_name"),
        CheckConstraint(f"document_type IN ({_DOCUMENT_TYPE_SQL})", name="document_type_allowed"),
        CheckConstraint(
            "NOT (supplier_id IS NOT NULL AND customer_id IS NOT NULL)",
            name="party_scope_single",
        ),
        CheckConstraint("page_width_mm > 0 AND page_width_mm <= 1000", name="page_width_range"),
        CheckConstraint("page_height_mm > 0 AND page_height_mm <= 1000", name="page_height_range"),
        CheckConstraint("margin_mm >= 0 AND margin_mm <= 200", name="margin_range"),
        CheckConstraint(
            "margin_mm * 2 < page_width_mm AND margin_mm * 2 < page_height_mm",
            name="margin_inside_page",
        ),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
        Index(
            "uq_document_template_global_default",
            "document_type",
            unique=True,
            postgresql_where=text(
                "is_default AND is_active AND supplier_id IS NULL AND customer_id IS NULL"
            ),
        ),
        Index(
            "uq_document_template_supplier_default",
            "document_type",
            "supplier_id",
            unique=True,
            postgresql_where=text("is_default AND is_active AND supplier_id IS NOT NULL"),
        ),
        Index(
            "uq_document_template_customer_default",
            "document_type",
            "customer_id",
            unique=True,
            postgresql_where=text("is_default AND is_active AND customer_id IS NOT NULL"),
        ),
        Index("ix_document_template_document_type", "document_type"),
        Index("ix_document_template_is_active", "is_active"),
        Index("ix_document_template_supplier_id", "supplier_id"),
        Index("ix_document_template_customer_id", "customer_id"),
    )


__all__ = [
    "DOCUMENT_TYPES",
    "CompanyDocumentProfile",
    "DocumentLogo",
    "DocumentTemplate",
]
