"""Supplier and customer master data (P2P-01, O2C-02, X-16, X-20, R2R-28).

Codes are unique and immutable once a record exists (X-20); records are
deactivated, never hard-deleted, and every edit increments ``version`` so the
API can enforce ``If-Match``. Supplier bank details live in a separate
one-to-one table and are only ever stored encrypted with the shared field
cipher (X-16); the database check on every bank column refuses plaintext, so
an unencrypted write cannot land by accident. A customer group's default
price list (feature 14, ADR-0026) is ``customer_group.default_price_list_id``,
a nullable FK to ``price_list.id`` by string reference so this module needs
no import of the pricing models.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.platform.money import Money
from app.models.base import Base, MasterDataMixin, TimestampMixin, master_data_table_args

_BANK_TEXT_COLUMNS = ("account_name", "account_number", "sort_code", "iban", "swift_bic")


def _encrypted_checks() -> tuple[CheckConstraint, ...]:
    return tuple(
        CheckConstraint(f"{column} IS NULL OR {column} LIKE 'enc:v1:%'", name=f"{column}_encrypted")
        for column in _BANK_TEXT_COLUMNS
    )


class PaymentTerm(Base, MasterDataMixin):
    """Named payment terms (days) shared by purchase and sales documents."""

    __tablename__ = "payment_term"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(30), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    days: Mapped[int] = mapped_column(Integer, nullable=False)
    valid_from: Mapped[date | None] = mapped_column(Date, nullable=True)
    valid_to: Mapped[date | None] = mapped_column(Date, nullable=True)

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_payment_term_code"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 200", name="name_present"),
        CheckConstraint("days > 0", name="days_positive"),
        CheckConstraint(
            "valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from",
            name="validity_range_consistent",
        ),
    )


class PaymentMethod(Base, MasterDataMixin):
    """A named way a payment or receipt settles (R2R-84).

    Reference data only (code, name, active); v1 seeds the four bank-settled
    methods BACS, CHEQUE, CARD and TRANSFER in migration 0018. CASH is
    deferred until a cash-in-hand GL account role exists.
    """

    __tablename__ = "payment_method"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(30), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_payment_method_code"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 200", name="name_present"),
    )


class CustomerGroup(Base, MasterDataMixin):
    """A customer group with one default price list in v1 (ADR-0026)."""

    __tablename__ = "customer_group"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(30), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    default_price_list_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("price_list.id", ondelete="RESTRICT"),
        nullable=True,
    )

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_customer_group_code"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 200", name="name_present"),
        Index("ix_customer_group_default_price_list_id", "default_price_list_id"),
    )


INCOTERM_LOCATION_MAX_LENGTH = 100


class Incoterm(Base):
    """One ICC delivery rule in one edition (SIT-06).

    Reference data seeded by migration: the codes are the ICC's, so there is no
    create, rename or delete, only the active flag. ``version`` is the edition
    and part of the key, so an order placed under the 2020 rules stays
    unambiguous when a later edition is added. ``row_version`` is the counter
    that other tables call ``version``.
    """

    __tablename__ = "incoterm"

    code: Mapped[str] = mapped_column(String(3), primary_key=True)
    version: Mapped[str] = mapped_column(String(4), primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    # SEA covers sea and inland waterway.
    transport_mode: Mapped[str] = mapped_column(String(3), nullable=False)
    seller_unloads: Mapped[bool] = mapped_column(Boolean, nullable=False)
    requires_named_place: Mapped[bool] = mapped_column(Boolean, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False)
    row_version: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("1"))

    __table_args__ = (
        CheckConstraint("code ~ '^[A-Z]{3}$'", name="code_format"),
        CheckConstraint("version ~ '^[0-9]{4}$'", name="version_format"),
        CheckConstraint("transport_mode IN ('ANY', 'SEA')", name="transport_mode_allowed"),
    )


class IncotermMixin:
    """The three columns of a record that holds delivery terms (SIT-06)."""

    incoterm_code: Mapped[str | None] = mapped_column(String(3), nullable=True)
    incoterm_version: Mapped[str | None] = mapped_column(String(4), nullable=True)
    incoterm_location: Mapped[str | None] = mapped_column(
        String(INCOTERM_LOCATION_MAX_LENGTH), nullable=True
    )


def incoterm_table_args(table: str) -> tuple[ForeignKeyConstraint | CheckConstraint, ...]:
    """Constraints for a table that uses ``IncotermMixin``."""

    return (
        ForeignKeyConstraint(
            ["incoterm_code", "incoterm_version"],
            ["incoterm.code", "incoterm.version"],
            name=f"fk_{table}_incoterm",
            ondelete="RESTRICT",
        ),
        CheckConstraint(
            "(incoterm_code IS NULL) = (incoterm_version IS NULL)", name="incoterm_complete"
        ),
        CheckConstraint(
            "incoterm_location IS NULL OR (incoterm_code IS NOT NULL "
            "AND length(btrim(incoterm_location)) > 0)",
            name="incoterm_location_present",
        ),
    )


class Supplier(Base, MasterDataMixin, IncotermMixin):
    """A supplier that purchase orders may be placed with (P2P-01)."""

    __tablename__ = "supplier"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(30), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    payment_term_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment_term.id", ondelete="RESTRICT"),
        nullable=True,
    )
    vat_registration_number: Mapped[str | None] = mapped_column(String(50), nullable=True)
    tax_status: Mapped[str | None] = mapped_column(String(50), nullable=True)
    currency: Mapped[str] = mapped_column(
        String(3), nullable=False, default="GBP", server_default=text("'GBP'")
    )
    email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(50), nullable=True)
    lead_time_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    address_line1: Mapped[str | None] = mapped_column(String(200), nullable=True)
    address_line2: Mapped[str | None] = mapped_column(String(200), nullable=True)
    city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    county: Mapped[str | None] = mapped_column(String(100), nullable=True)
    postcode: Mapped[str | None] = mapped_column(String(20), nullable=True)
    country_code: Mapped[str | None] = mapped_column(String(2), nullable=True)
    vat_code_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("vat_code.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # The default company bank account supplier payments settle through
    # (feature 13, R2R-30) — NOT this supplier's own bank_details above.
    default_bank_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("bank_account.id", ondelete="RESTRICT"),
        nullable=True,
    )

    bank_details: Mapped[SupplierBankDetails | None] = relationship(
        back_populates="supplier", uselist=False
    )

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_supplier_code"),
        *incoterm_table_args("supplier"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 200", name="name_present"),
        CheckConstraint(
            "vat_registration_number IS NULL "
            "OR length(btrim(vat_registration_number)) BETWEEN 1 AND 50",
            name="vat_registration_number_present",
        ),
        CheckConstraint(
            "tax_status IS NULL OR length(btrim(tax_status)) BETWEEN 1 AND 50",
            name="tax_status_present",
        ),
        CheckConstraint(
            "length(currency) = 3 AND currency = upper(currency)", name="currency_code"
        ),
        CheckConstraint(
            "email IS NULL OR length(btrim(email)) BETWEEN 1 AND 255", name="email_present"
        ),
        CheckConstraint(
            "phone IS NULL OR length(btrim(phone)) BETWEEN 1 AND 50", name="phone_present"
        ),
        CheckConstraint(
            "lead_time_days IS NULL OR lead_time_days >= 0", name="lead_time_non_negative"
        ),
        CheckConstraint(
            "address_line1 IS NULL OR length(btrim(address_line1)) BETWEEN 1 AND 200",
            name="address_line1_present",
        ),
        CheckConstraint(
            "address_line2 IS NULL OR length(btrim(address_line2)) BETWEEN 1 AND 200",
            name="address_line2_present",
        ),
        CheckConstraint(
            "city IS NULL OR length(btrim(city)) BETWEEN 1 AND 100", name="city_present"
        ),
        CheckConstraint(
            "county IS NULL OR length(btrim(county)) BETWEEN 1 AND 100", name="county_present"
        ),
        CheckConstraint(
            "postcode IS NULL OR length(btrim(postcode)) BETWEEN 1 AND 20",
            name="postcode_present",
        ),
        CheckConstraint(
            "country_code IS NULL OR (length(country_code) = 2 "
            "AND country_code = upper(country_code))",
            name="country_code_format",
        ),
        Index("ix_supplier_payment_term_id", "payment_term_id"),
        Index("ix_supplier_vat_code_id", "vat_code_id"),
        Index("ix_supplier_default_bank_account_id", "default_bank_account_id"),
    )


class SupplierBankDetails(Base, TimestampMixin):
    """Encrypted supplier bank details, one row per supplier (X-16, R2R-28).

    Every column holds a field-cipher token (``enc:v1:...``) or NULL; the
    database checks refuse plaintext. ``version`` is the ETag source for the
    bank-details endpoint the same way master-data rows version their edits.
    """

    __tablename__ = "supplier_bank_details"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    supplier_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT"),
        nullable=False,
    )
    account_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    account_number: Mapped[str | None] = mapped_column(Text, nullable=True)
    sort_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    iban: Mapped[str | None] = mapped_column(Text, nullable=True)
    swift_bic: Mapped[str | None] = mapped_column(Text, nullable=True)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )

    supplier: Mapped[Supplier] = relationship(back_populates="bank_details")

    __table_args__ = (
        UniqueConstraint("supplier_id", name="uq_supplier_bank_details_supplier_id"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        *_encrypted_checks(),
    )


class Customer(Base, MasterDataMixin):
    """A customer that sales orders may be received from (O2C-02).

    ``credit_hold`` blocks new orders and acknowledgments without changing
    historical documents; an inactive customer is blocked the same way. The
    group link is existence-checked only here; the group's default price
    list is feature 14.
    """

    __tablename__ = "customer"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(30), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    payment_term_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment_term.id", ondelete="RESTRICT"),
        nullable=True,
    )
    credit_limit: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    currency: Mapped[str] = mapped_column(
        String(3), nullable=False, default="GBP", server_default=text("'GBP'")
    )
    vat_registration_number: Mapped[str | None] = mapped_column(String(50), nullable=True)
    tax_status: Mapped[str | None] = mapped_column(String(50), nullable=True)
    customer_group_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer_group.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # Feature 47: optional default fulfilment method; new orders inherit it
    # or the company default when blank.
    fulfilment_method_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("fulfilment_method.id", ondelete="RESTRICT"),
        nullable=True,
    )
    credit_hold: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    # Warn-only credit configuration (O2C-17, ADR-0030 DEC-31; feature 15):
    # exceeding the credit limit warns at acknowledgment instead of blocking.
    # A credit hold above still blocks regardless of this setting.
    credit_warn_only: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(50), nullable=True)
    address_line1: Mapped[str | None] = mapped_column(String(200), nullable=True)
    address_line2: Mapped[str | None] = mapped_column(String(200), nullable=True)
    city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    county: Mapped[str | None] = mapped_column(String(100), nullable=True)
    postcode: Mapped[str | None] = mapped_column(String(20), nullable=True)
    country_code: Mapped[str | None] = mapped_column(String(2), nullable=True)
    vat_code_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("vat_code.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # The default company bank account customer receipts settle through
    # (feature 13, R2R-30) — NOT this customer's own bank_details above.
    default_bank_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("bank_account.id", ondelete="RESTRICT"),
        nullable=True,
    )

    bank_details: Mapped[CustomerBankDetails | None] = relationship(
        back_populates="customer", uselist=False
    )

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_customer_code"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 200", name="name_present"),
        CheckConstraint("credit_limit >= 0", name="credit_limit_non_negative"),
        CheckConstraint(
            "length(currency) = 3 AND currency = upper(currency)", name="currency_code"
        ),
        CheckConstraint(
            "vat_registration_number IS NULL "
            "OR length(btrim(vat_registration_number)) BETWEEN 1 AND 50",
            name="vat_registration_number_present",
        ),
        CheckConstraint(
            "tax_status IS NULL OR length(btrim(tax_status)) BETWEEN 1 AND 50",
            name="tax_status_present",
        ),
        CheckConstraint(
            "email IS NULL OR length(btrim(email)) BETWEEN 1 AND 255", name="email_present"
        ),
        CheckConstraint(
            "phone IS NULL OR length(btrim(phone)) BETWEEN 1 AND 50", name="phone_present"
        ),
        CheckConstraint(
            "address_line1 IS NULL OR length(btrim(address_line1)) BETWEEN 1 AND 200",
            name="address_line1_present",
        ),
        CheckConstraint(
            "address_line2 IS NULL OR length(btrim(address_line2)) BETWEEN 1 AND 200",
            name="address_line2_present",
        ),
        CheckConstraint(
            "city IS NULL OR length(btrim(city)) BETWEEN 1 AND 100", name="city_present"
        ),
        CheckConstraint(
            "county IS NULL OR length(btrim(county)) BETWEEN 1 AND 100", name="county_present"
        ),
        CheckConstraint(
            "postcode IS NULL OR length(btrim(postcode)) BETWEEN 1 AND 20",
            name="postcode_present",
        ),
        CheckConstraint(
            "country_code IS NULL OR (length(country_code) = 2 "
            "AND country_code = upper(country_code))",
            name="country_code_format",
        ),
        Index("ix_customer_payment_term_id", "payment_term_id"),
        Index("ix_customer_vat_code_id", "vat_code_id"),
        Index("ix_customer_default_bank_account_id", "default_bank_account_id"),
        Index("ix_customer_customer_group_id", "customer_group_id"),
        Index("ix_customer_fulfilment_method_id", "fulfilment_method_id"),
        Index("ix_customer_credit_hold", "credit_hold", postgresql_where=text("credit_hold")),
    )


class CustomerDeliveryAddress(Base, MasterDataMixin):
    """A saved delivery address of a customer (X-33, CDA-02, CDA-03).

    Every customer has exactly one default, which is always active. A row
    marked ``same_as_billing`` stores no address of its own: its values are
    read from the customer's billing address, so the two cannot drift apart.
    """

    __tablename__ = "customer_delivery_address"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT"),
        nullable=False,
    )
    code: Mapped[str] = mapped_column(String(30), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    same_as_billing: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    is_default: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    address_line1: Mapped[str | None] = mapped_column(String(200), nullable=True)
    address_line2: Mapped[str | None] = mapped_column(String(200), nullable=True)
    city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    county: Mapped[str | None] = mapped_column(String(100), nullable=True)
    postcode: Mapped[str | None] = mapped_column(String(20), nullable=True)
    country_code: Mapped[str | None] = mapped_column(String(2), nullable=True)

    customer: Mapped[Customer] = relationship()

    __table_args__ = master_data_table_args(
        UniqueConstraint("customer_id", "code", name="uq_customer_delivery_address_customer_code"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 200", name="name_present"),
        CheckConstraint("is_active OR NOT is_default", name="default_is_active"),
        CheckConstraint(
            "NOT same_as_billing OR (address_line1 IS NULL AND address_line2 IS NULL "
            "AND city IS NULL AND county IS NULL AND postcode IS NULL "
            "AND country_code IS NULL)",
            name="same_as_billing_has_no_address",
        ),
        CheckConstraint(
            "same_as_billing OR address_line1 IS NOT NULL", name="own_address_has_line1"
        ),
        CheckConstraint(
            "address_line1 IS NULL OR length(btrim(address_line1)) BETWEEN 1 AND 200",
            name="address_line1_present",
        ),
        CheckConstraint(
            "address_line2 IS NULL OR length(btrim(address_line2)) BETWEEN 1 AND 200",
            name="address_line2_present",
        ),
        CheckConstraint(
            "city IS NULL OR length(btrim(city)) BETWEEN 1 AND 100", name="city_present"
        ),
        CheckConstraint(
            "county IS NULL OR length(btrim(county)) BETWEEN 1 AND 100", name="county_present"
        ),
        CheckConstraint(
            "postcode IS NULL OR length(btrim(postcode)) BETWEEN 1 AND 20",
            name="postcode_present",
        ),
        CheckConstraint(
            "country_code IS NULL OR (length(country_code) = 2 "
            "AND country_code = upper(country_code))",
            name="country_code_format",
        ),
        Index(
            "uq_customer_delivery_address_default",
            "customer_id",
            unique=True,
            postgresql_where=text("is_default"),
        ),
    )


class CustomerBankDetails(Base, TimestampMixin):
    """Encrypted customer bank details, one row per customer (X-16, R2R-28).

    Mirrors ``SupplierBankDetails`` exactly: every column holds a field-cipher
    token (``enc:v1:...``) or NULL and the database checks refuse plaintext.
    Dormant master data until a refund path exists (feature 17).
    """

    __tablename__ = "customer_bank_details"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT"),
        nullable=False,
    )
    account_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    account_number: Mapped[str | None] = mapped_column(Text, nullable=True)
    sort_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    iban: Mapped[str | None] = mapped_column(Text, nullable=True)
    swift_bic: Mapped[str | None] = mapped_column(Text, nullable=True)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )

    customer: Mapped[Customer] = relationship(back_populates="bank_details")

    __table_args__ = (
        UniqueConstraint("customer_id", name="uq_customer_bank_details_customer_id"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        *_encrypted_checks(),
    )


__all__ = [
    "Customer",
    "CustomerBankDetails",
    "CustomerDeliveryAddress",
    "CustomerGroup",
    "PaymentMethod",
    "PaymentTerm",
    "Supplier",
    "SupplierBankDetails",
]
