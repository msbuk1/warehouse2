"""Use cases for suppliers, customers, customer groups and payment terms.

Routes call these services; nothing else writes the partner tables. The
services own duplicate-code checks, code immutability, credit-limit and
payment-term validation, FK existence checks, deactivation and the audit
record, and they flush without committing so the route can complete the
idempotency record in the same transaction. Bank details have their own
service: values are encrypted with the shared field cipher before they
reach the database and every read or write passes the sensitive-field
gate so it is permission-checked and audited (X-16, R2R-28).
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import and_, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.core.field_crypto import FieldCipher
from app.domains.finance.banking.models import BankAccount
from app.domains.finance.ledger.determination import UNSET, _Unset
from app.domains.finance.ledger.models import VatCode
from app.domains.identity.context import ActorContext
from app.domains.identity.sensitive import (
    BANK_ACCOUNT_NUMBER,
    BANK_BIC,
    BANK_IBAN,
    BANK_SORT_CODE,
    SensitiveFieldGate,
    mask_value,
)
from app.domains.partners.incoterms import (
    NO_INCOTERM,
    IncotermChoice,
    IncotermService,
    incoterm_snapshot,
)
from app.domains.partners.models import (
    Customer,
    CustomerBankDetails,
    CustomerDeliveryAddress,
    CustomerGroup,
    PaymentMethod,
    PaymentTerm,
    Supplier,
    SupplierBankDetails,
)
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_bool, parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import MoneyError, to_money
from app.domains.platform.outbox import OutboxService

BANK_FIELDS = ("account_name", "account_number", "sort_code", "iban", "swift_bic")

_SENSITIVE_BANK_FIELDS: dict[str, str] = {
    "account_number": BANK_ACCOUNT_NUMBER,
    "sort_code": BANK_SORT_CODE,
    "iban": BANK_IBAN,
    "swift_bic": BANK_BIC,
}

_PAYMENT_TERM_SORT_COLUMNS: dict[str, Any] = {
    "code": PaymentTerm.code,
    "name": PaymentTerm.name,
    "days": PaymentTerm.days,
    "created_at": PaymentTerm.created_at,
}
_PAYMENT_TERM_FILTER_FIELDS = frozenset({"code", "name", "is_active", "days"})

_CUSTOMER_GROUP_SORT_COLUMNS: dict[str, Any] = {
    "code": CustomerGroup.code,
    "name": CustomerGroup.name,
    "created_at": CustomerGroup.created_at,
}
_CUSTOMER_GROUP_FILTER_FIELDS = frozenset({"code", "name", "is_active"})

_SUPPLIER_SORT_COLUMNS: dict[str, Any] = {
    "code": Supplier.code,
    "name": Supplier.name,
    "currency": Supplier.currency,
    "lead_time_days": Supplier.lead_time_days,
    "created_at": Supplier.created_at,
}
_SUPPLIER_FILTER_FIELDS = frozenset(
    {"code", "name", "is_active", "payment_term_id", "currency", "email"}
)

_CUSTOMER_SORT_COLUMNS: dict[str, Any] = {
    "code": Customer.code,
    "name": Customer.name,
    "credit_limit": Customer.credit_limit,
    "currency": Customer.currency,
    "created_at": Customer.created_at,
}
_CUSTOMER_FILTER_FIELDS = frozenset(
    {
        "code",
        "name",
        "is_active",
        "payment_term_id",
        "customer_group_id",
        "credit_hold",
        "currency",
        "email",
    }
)

_DELIVERY_ADDRESS_SORT_COLUMNS: dict[str, Any] = {
    "code": CustomerDeliveryAddress.code,
    "name": CustomerDeliveryAddress.name,
    "created_at": CustomerDeliveryAddress.created_at,
}
_DELIVERY_ADDRESS_FILTER_FIELDS = frozenset({"code", "is_active"})

# Structured address block fields and their lengths (X-33).
ADDRESS_FIELDS: dict[str, int] = {
    "address_line1": 200,
    "address_line2": 200,
    "city": 100,
    "county": 100,
    "postcode": 20,
    "country_code": 2,
}

# The delivery address every customer starts with (CDA-02).
MAIN_ADDRESS_CODE = "MAIN"
MAIN_ADDRESS_NAME = "Main address"


def _normalise_code(value: str, *, field: str, max_length: int = 30) -> str:
    code = value.strip().upper()
    if not code:
        raise UnprocessableError(f"{field} must not be blank.")
    if len(code) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return code


def _check_code_immutable(current: str, provided: str | None, *, label: str) -> None:
    """Reject a code change on PATCH; codes never change once issued (X-20)."""

    if provided is None:
        return
    normalised = _normalise_code(provided, field="code")
    if normalised != current:
        raise UnprocessableError(
            f"{label} code is immutable and cannot be changed.",
            details={"field": "code"},
        )


def _text(value: str, *, field: str, max_length: int) -> str:
    text = value.strip()
    if not text:
        raise UnprocessableError(f"{field} must not be blank.", details={"field": field})
    if len(text) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return text


def _optional_text(value: str | None, *, field: str, max_length: int) -> str | None:
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    if len(text) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return text


def _currency(value: str) -> str:
    currency = value.strip().upper()
    if len(currency) != 3:
        raise UnprocessableError(
            "currency must be a three-letter code.", details={"field": "currency"}
        )
    return currency


def _country_code(value: str) -> str:
    code = value.strip().upper()
    if len(code) != 2 or not code.isalpha() or not code.isascii():
        raise UnprocessableError(
            "country_code must be a two-letter ISO country code.",
            details={"field": "country_code"},
        )
    return code


def _require_vat_code(session: Session, vat_code_id: uuid.UUID | None) -> None:
    if vat_code_id is not None and session.get(VatCode, vat_code_id) is None:
        raise UnprocessableError("VAT code does not exist.", details={"field": "vat_code_id"})


def _require_default_bank_account(session: Session, bank_account_id: uuid.UUID | None) -> None:
    """Validate a party's default company bank account at set time (R2R-30).

    The row must exist and be active; the GL re-validation happens again
    at posting time in the payment service.
    """

    if bank_account_id is None:
        return
    account = session.get(BankAccount, bank_account_id)
    if account is None:
        raise UnprocessableError(
            "Default company bank account does not exist.",
            details={"field": "default_bank_account_id"},
        )
    if not account.is_active:
        raise UnprocessableError(
            "Default company bank account is inactive.",
            details={"field": "default_bank_account_id"},
        )


def _credit_limit(value: Decimal | int | str, *, field: str = "credit_limit") -> Decimal:
    try:
        amount = to_money(value)
    except MoneyError as exc:
        raise UnprocessableError(f"{field}: {exc}", details={"field": field}) from exc
    if amount < 0:
        raise UnprocessableError(f"{field} must not be negative.", details={"field": field})
    return amount


def _flush(session: Session, message: str, *, field: str = "code") -> None:
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise ConflictError(message, details={"field": field}) from exc


def mask_account_number(plaintext: str | None) -> str | None:
    """Return the list-safe account-number mask: bullets plus the last four."""

    if plaintext is None:
        return None
    cleaned = plaintext.strip()
    if len(cleaned) <= 4:
        return "••••"
    return f"••••{cleaned[-4:]}"


def row_has_bank_details(row: SupplierBankDetails | CustomerBankDetails | None) -> bool:
    """Whether a bank-details row holds any value at all."""

    if row is None:
        return False
    return any(getattr(row, field) is not None for field in BANK_FIELDS)


class PaymentTermService:
    """Payment terms shared by purchase and sales documents."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, term_id: uuid.UUID) -> PaymentTerm:
        term = self._session.get(PaymentTerm, term_id)
        if term is None:
            raise NotFoundError("Payment term not found.")
        return term

    def get_by_code(self, code: str) -> PaymentTerm | None:
        return self._session.execute(
            select(PaymentTerm).where(PaymentTerm.code == code.strip().upper())
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[PaymentTerm], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(or_(PaymentTerm.code.ilike(pattern), PaymentTerm.name.ilike(pattern)))
        if is_active is not None:
            filters.append(PaymentTerm.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, _PAYMENT_TERM_FILTER_FIELDS):
            if field == "code":
                filters.append(PaymentTerm.code == _normalise_code(value, field="code"))
            elif field == "name":
                filters.append(PaymentTerm.name == value.strip())
            elif field == "is_active":
                filters.append(PaymentTerm.is_active.is_(parse_bool(value, field="is_active")))
            elif field == "days":
                try:
                    filters.append(PaymentTerm.days == int(value))
                except ValueError as exc:
                    raise UnprocessableError("days must be an integer.") from exc
        total = self._session.execute(
            select(func.count()).select_from(PaymentTerm).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _PAYMENT_TERM_SORT_COLUMNS, default=[PaymentTerm.code.asc()])
        terms = (
            self._session.execute(
                select(PaymentTerm)
                .where(*filters)
                .order_by(*ordering, PaymentTerm.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(terms), int(total)

    def create(
        self,
        *,
        actor: str,
        code: str,
        name: str,
        days: int,
        valid_from: date | None = None,
        valid_to: date | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> PaymentTerm:
        normalised = _normalise_code(code, field="code")
        clean_name = _text(name, field="name", max_length=200)
        self._validate_days(days)
        self._validate_validity(valid_from, valid_to)
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"Payment term code {normalised!r} already exists.", details={"field": "code"}
            )
        term = PaymentTerm(
            code=normalised,
            name=clean_name,
            days=days,
            valid_from=valid_from,
            valid_to=valid_to,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(term)
        _flush(self._session, "Payment term code already exists.")
        self._audit.record(
            actor=actor,
            action="partners.payment_term_created",
            entity_type="payment_term",
            entity_id=str(term.id),
            after=self._snapshot(term),
            request_id=request_id,
        )
        self._session.flush()
        return term

    def update(
        self,
        *,
        actor: str,
        term_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        days: int | None = None,
        valid_from: date | None = None,
        valid_to: date | None = None,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> PaymentTerm:
        term = self.get(term_id)
        before = self._snapshot(term)
        _check_code_immutable(term.code, code, label="Payment term")
        if name is not None:
            term.name = _text(name, field="name", max_length=200)
        if days is not None:
            self._validate_days(days)
            term.days = days
        result_from = valid_from if valid_from is not None else term.valid_from
        result_to = valid_to if valid_to is not None else term.valid_to
        self._validate_validity(result_from, result_to)
        if valid_from is not None:
            term.valid_from = valid_from
        if valid_to is not None:
            term.valid_to = valid_to
        if is_active is not None:
            term.is_active = is_active
        term.version += 1
        term.updated_by = actor
        self._audit.record(
            actor=actor,
            action="partners.payment_term_updated",
            entity_type="payment_term",
            entity_id=str(term.id),
            before=before,
            after=self._snapshot(term),
            request_id=request_id,
        )
        self._session.flush()
        return term

    def deactivate(
        self, *, actor: str, term_id: uuid.UUID, request_id: str | None = None
    ) -> PaymentTerm:
        term = self.get(term_id)
        before = self._snapshot(term)
        term.is_active = False
        term.version += 1
        term.updated_by = actor
        self._audit.record(
            actor=actor,
            action="partners.payment_term_deactivated",
            entity_type="payment_term",
            entity_id=str(term.id),
            before=before,
            after=self._snapshot(term),
            request_id=request_id,
        )
        self._session.flush()
        return term

    @staticmethod
    def _validate_days(days: int) -> None:
        if days <= 0:
            raise UnprocessableError("days must be greater than zero.", details={"field": "days"})

    @staticmethod
    def _validate_validity(valid_from: date | None, valid_to: date | None) -> None:
        if valid_from is not None and valid_to is not None and valid_to < valid_from:
            raise UnprocessableError(
                "valid_to must not be before valid_from.", details={"field": "valid_to"}
            )

    @staticmethod
    def _snapshot(term: PaymentTerm) -> dict[str, object]:
        return {
            "code": term.code,
            "name": term.name,
            "days": term.days,
            "valid_from": term.valid_from,
            "valid_to": term.valid_to,
            "is_active": term.is_active,
            "version": term.version,
        }


class PaymentMethodService:
    """Payment methods shared by purchase and sales documents (R2R-84)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, method_id: uuid.UUID) -> PaymentMethod:
        method = self._session.get(PaymentMethod, method_id)
        if method is None:
            raise NotFoundError("Payment method not found.")
        return method

    def get_by_code(self, code: str) -> PaymentMethod | None:
        return self._session.execute(
            select(PaymentMethod).where(PaymentMethod.code == code.strip().upper())
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[PaymentMethod], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(PaymentMethod.code.ilike(pattern), PaymentMethod.name.ilike(pattern))
            )
        if is_active is not None:
            filters.append(PaymentMethod.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, frozenset({"code", "name", "is_active"})):
            if field == "code":
                filters.append(PaymentMethod.code == _normalise_code(value, field="code"))
            elif field == "name":
                filters.append(PaymentMethod.name == value.strip())
            elif field == "is_active":
                filters.append(PaymentMethod.is_active.is_(parse_bool(value, field="is_active")))
        total = self._session.execute(
            select(func.count()).select_from(PaymentMethod).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            {
                "code": PaymentMethod.code,
                "name": PaymentMethod.name,
                "created_at": PaymentMethod.created_at,
            },
            default=[PaymentMethod.code.asc()],
        )
        methods = (
            self._session.execute(
                select(PaymentMethod)
                .where(*filters)
                .order_by(*ordering, PaymentMethod.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(methods), int(total)

    def create(
        self,
        *,
        actor: str,
        code: str,
        name: str,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> PaymentMethod:
        normalised = _normalise_code(code, field="code")
        clean_name = _text(name, field="name", max_length=200)
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"Payment method code {normalised!r} already exists.", details={"field": "code"}
            )
        method = PaymentMethod(
            code=normalised,
            name=clean_name,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(method)
        _flush(self._session, "Payment method code already exists.")
        self._audit.record(
            actor=actor,
            action="partners.payment_method_created",
            entity_type="payment_method",
            entity_id=str(method.id),
            after=self._snapshot(method),
            request_id=request_id,
        )
        self._session.flush()
        return method

    def update(
        self,
        *,
        actor: str,
        method_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> PaymentMethod:
        method = self.get(method_id)
        before = self._snapshot(method)
        _check_code_immutable(method.code, code, label="Payment method")
        if name is not None:
            method.name = _text(name, field="name", max_length=200)
        if is_active is not None:
            method.is_active = is_active
        method.version += 1
        method.updated_by = actor
        self._audit.record(
            actor=actor,
            action="partners.payment_method_updated",
            entity_type="payment_method",
            entity_id=str(method.id),
            before=before,
            after=self._snapshot(method),
            request_id=request_id,
        )
        self._session.flush()
        return method

    def deactivate(
        self, *, actor: str, method_id: uuid.UUID, request_id: str | None = None
    ) -> PaymentMethod:
        method = self.get(method_id)
        before = self._snapshot(method)
        method.is_active = False
        method.version += 1
        method.updated_by = actor
        self._audit.record(
            actor=actor,
            action="partners.payment_method_deactivated",
            entity_type="payment_method",
            entity_id=str(method.id),
            before=before,
            after=self._snapshot(method),
            request_id=request_id,
        )
        self._session.flush()
        return method

    @staticmethod
    def _snapshot(method: PaymentMethod) -> dict[str, object]:
        return {
            "code": method.code,
            "name": method.name,
            "is_active": method.is_active,
            "version": method.version,
        }


def _require_default_price_list(session: Session, price_list_id: uuid.UUID | None) -> None:
    """Validate the group default price list exists (feature 14, ADR-0026).

    Imported lazily: ``pricing.models`` imports partner models, and the FK
    itself is a string reference, so this module stays free of the cycle.
    """

    if price_list_id is None:
        return
    from app.domains.sales.pricing.models import PriceList

    price_list = session.get(PriceList, price_list_id)
    if price_list is None:
        raise UnprocessableError(
            "Default price list does not exist.", details={"field": "default_price_list_id"}
        )
    if price_list.customer_id is not None:
        raise UnprocessableError(
            "A customer-specific price structure cannot be selected as a group default price list.",
            details={
                "field": "default_price_list_id",
                "reason": "customer_price_list_not_selectable",
            },
        )


class CustomerGroupService:
    """Customer groups and their one default price list (O2C-07, ADR-0026)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, group_id: uuid.UUID) -> CustomerGroup:
        group = self._session.get(CustomerGroup, group_id)
        if group is None:
            raise NotFoundError("Customer group not found.")
        return group

    def get_by_code(self, code: str) -> CustomerGroup | None:
        return self._session.execute(
            select(CustomerGroup).where(CustomerGroup.code == code.strip().upper())
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[CustomerGroup], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(CustomerGroup.code.ilike(pattern), CustomerGroup.name.ilike(pattern))
            )
        if is_active is not None:
            filters.append(CustomerGroup.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, _CUSTOMER_GROUP_FILTER_FIELDS):
            if field == "code":
                filters.append(CustomerGroup.code == _normalise_code(value, field="code"))
            elif field == "name":
                filters.append(CustomerGroup.name == value.strip())
            elif field == "is_active":
                filters.append(CustomerGroup.is_active.is_(parse_bool(value, field="is_active")))
        total = self._session.execute(
            select(func.count()).select_from(CustomerGroup).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort, _CUSTOMER_GROUP_SORT_COLUMNS, default=[CustomerGroup.code.asc()]
        )
        groups = (
            self._session.execute(
                select(CustomerGroup)
                .where(*filters)
                .order_by(*ordering, CustomerGroup.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(groups), int(total)

    def create(
        self,
        *,
        actor: str,
        code: str,
        name: str,
        default_price_list_id: uuid.UUID | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> CustomerGroup:
        normalised = _normalise_code(code, field="code")
        clean_name = _text(name, field="name", max_length=200)
        _require_default_price_list(self._session, default_price_list_id)
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"Customer group code {normalised!r} already exists.",
                details={"field": "code"},
            )
        group = CustomerGroup(
            code=normalised,
            name=clean_name,
            default_price_list_id=default_price_list_id,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(group)
        _flush(self._session, "Customer group code already exists.")
        self._audit.record(
            actor=actor,
            action="partners.customer_group_created",
            entity_type="customer_group",
            entity_id=str(group.id),
            after=self._snapshot(group),
            request_id=request_id,
        )
        self._session.flush()
        return group

    def update(
        self,
        *,
        actor: str,
        group_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        default_price_list_id: uuid.UUID | _Unset | None = UNSET,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> CustomerGroup:
        group = self.get(group_id)
        before = self._snapshot(group)
        _check_code_immutable(group.code, code, label="Customer group")
        if name is not None:
            group.name = _text(name, field="name", max_length=200)
        if not isinstance(default_price_list_id, _Unset):
            _require_default_price_list(self._session, default_price_list_id)
            group.default_price_list_id = default_price_list_id
        if is_active is not None:
            group.is_active = is_active
        group.version += 1
        group.updated_by = actor
        self._audit.record(
            actor=actor,
            action="partners.customer_group_updated",
            entity_type="customer_group",
            entity_id=str(group.id),
            before=before,
            after=self._snapshot(group),
            request_id=request_id,
        )
        self._session.flush()
        return group

    def deactivate(
        self, *, actor: str, group_id: uuid.UUID, request_id: str | None = None
    ) -> CustomerGroup:
        group = self.get(group_id)
        before = self._snapshot(group)
        group.is_active = False
        group.version += 1
        group.updated_by = actor
        self._audit.record(
            actor=actor,
            action="partners.customer_group_deactivated",
            entity_type="customer_group",
            entity_id=str(group.id),
            before=before,
            after=self._snapshot(group),
            request_id=request_id,
        )
        self._session.flush()
        return group

    @staticmethod
    def _snapshot(group: CustomerGroup) -> dict[str, object]:
        return {
            "code": group.code,
            "name": group.name,
            "default_price_list_id": group.default_price_list_id,
            "is_active": group.is_active,
            "version": group.version,
        }


class SupplierService:
    """Suppliers and the predicate purchase orders will consume (P2P-01)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    @staticmethod
    def is_orderable(supplier: Supplier) -> bool:
        """Whether a purchase order may be placed with this supplier (P2P-01)."""

        return supplier.is_active

    def get(self, supplier_id: uuid.UUID) -> Supplier:
        supplier = self._session.get(Supplier, supplier_id)
        if supplier is None:
            raise NotFoundError("Supplier not found.")
        return supplier

    def get_by_code(self, code: str) -> Supplier | None:
        return self._session.execute(
            select(Supplier).where(Supplier.code == code.strip().upper())
        ).scalar_one_or_none()

    def get_bank_details_row(self, supplier_id: uuid.UUID) -> SupplierBankDetails | None:
        return self._session.execute(
            select(SupplierBankDetails).where(SupplierBankDetails.supplier_id == supplier_id)
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[Supplier], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(or_(Supplier.code.ilike(pattern), Supplier.name.ilike(pattern)))
        if is_active is not None:
            filters.append(Supplier.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, _SUPPLIER_FILTER_FIELDS):
            if field == "code":
                filters.append(Supplier.code == _normalise_code(value, field="code"))
            elif field == "name":
                filters.append(Supplier.name == value.strip())
            elif field == "is_active":
                filters.append(Supplier.is_active.is_(parse_bool(value, field="is_active")))
            elif field == "payment_term_id":
                filters.append(
                    Supplier.payment_term_id == parse_uuid(value, field="payment_term_id")
                )
            elif field == "currency":
                filters.append(Supplier.currency == _currency(value))
            elif field == "email":
                filters.append(Supplier.email == value.strip())
        total = self._session.execute(
            select(func.count()).select_from(Supplier).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _SUPPLIER_SORT_COLUMNS, default=[Supplier.code.asc()])
        suppliers = (
            self._session.execute(
                select(Supplier)
                .where(*filters)
                .order_by(*ordering, Supplier.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(suppliers), int(total)

    def create(
        self,
        *,
        actor: str,
        code: str,
        name: str,
        payment_term_id: uuid.UUID | None = None,
        vat_registration_number: str | None = None,
        tax_status: str | None = None,
        currency: str = "GBP",
        email: str | None = None,
        phone: str | None = None,
        lead_time_days: int | None = None,
        incoterm: IncotermChoice = NO_INCOTERM,
        address_line1: str | None = None,
        address_line2: str | None = None,
        city: str | None = None,
        county: str | None = None,
        postcode: str | None = None,
        country_code: str | None = None,
        vat_code_id: uuid.UUID | None = None,
        default_bank_account_id: uuid.UUID | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> Supplier:
        normalised = _normalise_code(code, field="code")
        clean_name = _text(name, field="name", max_length=200)
        self._require_payment_term(payment_term_id)
        _require_vat_code(self._session, vat_code_id)
        _require_default_bank_account(self._session, default_bank_account_id)
        clean_lead = self._validate_lead_time(lead_time_days)
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"Supplier code {normalised!r} already exists.", details={"field": "code"}
            )
        supplier = Supplier(
            code=normalised,
            name=clean_name,
            payment_term_id=payment_term_id,
            vat_registration_number=_optional_text(
                vat_registration_number, field="vat_registration_number", max_length=50
            ),
            tax_status=_optional_text(tax_status, field="tax_status", max_length=50),
            currency=_currency(currency),
            email=_optional_text(email, field="email", max_length=255),
            phone=_optional_text(phone, field="phone", max_length=50),
            lead_time_days=clean_lead,
            address_line1=_optional_text(address_line1, field="address_line1", max_length=200),
            address_line2=_optional_text(address_line2, field="address_line2", max_length=200),
            city=_optional_text(city, field="city", max_length=100),
            county=_optional_text(county, field="county", max_length=100),
            postcode=_optional_text(postcode, field="postcode", max_length=20),
            country_code=_country_code(country_code) if country_code is not None else None,
            vat_code_id=vat_code_id,
            default_bank_account_id=default_bank_account_id,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        IncotermService(self._session).apply(supplier, incoterm)
        self._session.add(supplier)
        _flush(self._session, "Supplier code already exists.")
        self._audit.record(
            actor=actor,
            action="partners.supplier_created",
            entity_type="supplier",
            entity_id=str(supplier.id),
            after=self._snapshot(supplier),
            request_id=request_id,
        )
        self._session.flush()
        return supplier

    def update(
        self,
        *,
        actor: str,
        supplier_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        payment_term_id: uuid.UUID | None = None,
        vat_registration_number: str | None = None,
        tax_status: str | None = None,
        currency: str | None = None,
        email: str | None = None,
        phone: str | None = None,
        lead_time_days: int | None = None,
        incoterm: IncotermChoice | _Unset = UNSET,
        address_line1: str | None = None,
        address_line2: str | None = None,
        city: str | None = None,
        county: str | None = None,
        postcode: str | None = None,
        country_code: str | None = None,
        vat_code_id: uuid.UUID | None = None,
        default_bank_account_id: uuid.UUID | _Unset | None = UNSET,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> Supplier:
        supplier = self.get(supplier_id)
        before = self._snapshot(supplier)
        _check_code_immutable(supplier.code, code, label="Supplier")
        if name is not None:
            supplier.name = _text(name, field="name", max_length=200)
        if payment_term_id is not None:
            self._require_payment_term(payment_term_id)
            supplier.payment_term_id = payment_term_id
        if vat_registration_number is not None:
            supplier.vat_registration_number = _optional_text(
                vat_registration_number, field="vat_registration_number", max_length=50
            )
        if tax_status is not None:
            supplier.tax_status = _optional_text(tax_status, field="tax_status", max_length=50)
        if currency is not None:
            supplier.currency = _currency(currency)
        if email is not None:
            supplier.email = _optional_text(email, field="email", max_length=255)
        if phone is not None:
            supplier.phone = _optional_text(phone, field="phone", max_length=50)
        if lead_time_days is not None:
            supplier.lead_time_days = self._validate_lead_time(lead_time_days)
        if not isinstance(incoterm, _Unset):
            IncotermService(self._session).apply(supplier, incoterm)
        if address_line1 is not None:
            supplier.address_line1 = _optional_text(
                address_line1, field="address_line1", max_length=200
            )
        if address_line2 is not None:
            supplier.address_line2 = _optional_text(
                address_line2, field="address_line2", max_length=200
            )
        if city is not None:
            supplier.city = _optional_text(city, field="city", max_length=100)
        if county is not None:
            supplier.county = _optional_text(county, field="county", max_length=100)
        if postcode is not None:
            supplier.postcode = _optional_text(postcode, field="postcode", max_length=20)
        if country_code is not None:
            supplier.country_code = _country_code(country_code)
        if vat_code_id is not None:
            _require_vat_code(self._session, vat_code_id)
            supplier.vat_code_id = vat_code_id
        if not isinstance(default_bank_account_id, _Unset):
            _require_default_bank_account(self._session, default_bank_account_id)
            supplier.default_bank_account_id = default_bank_account_id
        if is_active is not None:
            supplier.is_active = is_active
        supplier.version += 1
        supplier.updated_by = actor
        self._audit.record(
            actor=actor,
            action="partners.supplier_updated",
            entity_type="supplier",
            entity_id=str(supplier.id),
            before=before,
            after=self._snapshot(supplier),
            request_id=request_id,
        )
        self._session.flush()
        return supplier

    def deactivate(
        self, *, actor: str, supplier_id: uuid.UUID, request_id: str | None = None
    ) -> Supplier:
        supplier = self.get(supplier_id)
        before = self._snapshot(supplier)
        supplier.is_active = False
        supplier.version += 1
        supplier.updated_by = actor
        self._audit.record(
            actor=actor,
            action="partners.supplier_deactivated",
            entity_type="supplier",
            entity_id=str(supplier.id),
            before=before,
            after=self._snapshot(supplier),
            request_id=request_id,
        )
        self._session.flush()
        return supplier

    def _require_payment_term(self, payment_term_id: uuid.UUID | None) -> None:
        if payment_term_id is not None and self._session.get(PaymentTerm, payment_term_id) is None:
            raise UnprocessableError(
                "Payment term does not exist.", details={"field": "payment_term_id"}
            )

    @staticmethod
    def _validate_lead_time(lead_time_days: int | None) -> int | None:
        if lead_time_days is not None and lead_time_days < 0:
            raise UnprocessableError(
                "lead_time_days must not be negative.", details={"field": "lead_time_days"}
            )
        return lead_time_days

    @staticmethod
    def _snapshot(supplier: Supplier) -> dict[str, object]:
        return {
            "code": supplier.code,
            "name": supplier.name,
            "payment_term_id": supplier.payment_term_id,
            "vat_registration_number": supplier.vat_registration_number,
            "tax_status": supplier.tax_status,
            "currency": supplier.currency,
            "email": supplier.email,
            "phone": supplier.phone,
            "lead_time_days": supplier.lead_time_days,
            **incoterm_snapshot(supplier),
            "address_line1": supplier.address_line1,
            "address_line2": supplier.address_line2,
            "city": supplier.city,
            "county": supplier.county,
            "postcode": supplier.postcode,
            "country_code": supplier.country_code,
            "vat_code_id": supplier.vat_code_id,
            "default_bank_account_id": supplier.default_bank_account_id,
            "is_active": supplier.is_active,
            "version": supplier.version,
        }


class CustomerService:
    """Customers and the predicate sales orders will consume (O2C-02)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    @staticmethod
    def is_orderable(customer: Customer) -> bool:
        """Whether a new order may be received from this customer (O2C-02)."""

        return customer.is_active and not customer.credit_hold

    def get(self, customer_id: uuid.UUID) -> Customer:
        customer = self._session.get(Customer, customer_id)
        if customer is None:
            raise NotFoundError("Customer not found.")
        return customer

    def get_by_code(self, code: str) -> Customer | None:
        return self._session.execute(
            select(Customer).where(Customer.code == code.strip().upper())
        ).scalar_one_or_none()

    def get_bank_details_row(self, customer_id: uuid.UUID) -> CustomerBankDetails | None:
        return self._session.execute(
            select(CustomerBankDetails).where(CustomerBankDetails.customer_id == customer_id)
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        credit_hold: bool | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[Customer], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(or_(Customer.code.ilike(pattern), Customer.name.ilike(pattern)))
        if is_active is not None:
            filters.append(Customer.is_active.is_(is_active))
        if credit_hold is not None:
            filters.append(Customer.credit_hold.is_(credit_hold))
        for field, value in parse_filter_terms(filter, _CUSTOMER_FILTER_FIELDS):
            if field == "code":
                filters.append(Customer.code == _normalise_code(value, field="code"))
            elif field == "name":
                filters.append(Customer.name == value.strip())
            elif field == "is_active":
                filters.append(Customer.is_active.is_(parse_bool(value, field="is_active")))
            elif field == "credit_hold":
                filters.append(Customer.credit_hold.is_(parse_bool(value, field="credit_hold")))
            elif field == "payment_term_id":
                filters.append(
                    Customer.payment_term_id == parse_uuid(value, field="payment_term_id")
                )
            elif field == "customer_group_id":
                filters.append(
                    Customer.customer_group_id == parse_uuid(value, field="customer_group_id")
                )
            elif field == "currency":
                filters.append(Customer.currency == _currency(value))
            elif field == "email":
                filters.append(Customer.email == value.strip())
        total = self._session.execute(
            select(func.count()).select_from(Customer).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _CUSTOMER_SORT_COLUMNS, default=[Customer.code.asc()])
        customers = (
            self._session.execute(
                select(Customer)
                .where(*filters)
                .order_by(*ordering, Customer.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(customers), int(total)

    def create(
        self,
        *,
        actor: str,
        code: str,
        name: str,
        payment_term_id: uuid.UUID | None = None,
        credit_limit: Decimal | int | str = Decimal("0"),
        currency: str = "GBP",
        vat_registration_number: str | None = None,
        tax_status: str | None = None,
        customer_group_id: uuid.UUID | None = None,
        fulfilment_method_id: uuid.UUID | None = None,
        credit_hold: bool = False,
        credit_warn_only: bool = False,
        email: str | None = None,
        phone: str | None = None,
        address_line1: str | None = None,
        address_line2: str | None = None,
        city: str | None = None,
        county: str | None = None,
        postcode: str | None = None,
        country_code: str | None = None,
        vat_code_id: uuid.UUID | None = None,
        default_bank_account_id: uuid.UUID | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> Customer:
        if credit_hold:
            raise UnprocessableError(
                "Credit hold cannot be set when creating a customer; "
                "use POST /api/v1/customers/{id}/hold with a reason.",
                details={"field": "credit_hold"},
            )
        normalised = _normalise_code(code, field="code")
        clean_name = _text(name, field="name", max_length=200)
        self._require_payment_term(payment_term_id)
        self._require_customer_group(customer_group_id)
        self._require_fulfilment_method(fulfilment_method_id)
        _require_vat_code(self._session, vat_code_id)
        _require_default_bank_account(self._session, default_bank_account_id)
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"Customer code {normalised!r} already exists.", details={"field": "code"}
            )
        customer = Customer(
            code=normalised,
            name=clean_name,
            payment_term_id=payment_term_id,
            credit_limit=_credit_limit(credit_limit),
            currency=_currency(currency),
            vat_registration_number=_optional_text(
                vat_registration_number, field="vat_registration_number", max_length=50
            ),
            tax_status=_optional_text(tax_status, field="tax_status", max_length=50),
            customer_group_id=customer_group_id,
            fulfilment_method_id=fulfilment_method_id,
            credit_hold=credit_hold,
            credit_warn_only=credit_warn_only,
            email=_optional_text(email, field="email", max_length=255),
            phone=_optional_text(phone, field="phone", max_length=50),
            address_line1=_optional_text(address_line1, field="address_line1", max_length=200),
            address_line2=_optional_text(address_line2, field="address_line2", max_length=200),
            city=_optional_text(city, field="city", max_length=100),
            county=_optional_text(county, field="county", max_length=100),
            postcode=_optional_text(postcode, field="postcode", max_length=20),
            country_code=_country_code(country_code) if country_code is not None else None,
            vat_code_id=vat_code_id,
            default_bank_account_id=default_bank_account_id,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(customer)
        _flush(self._session, "Customer code already exists.")
        self._audit.record(
            actor=actor,
            action="partners.customer_created",
            entity_type="customer",
            entity_id=str(customer.id),
            after=self._snapshot(customer),
            request_id=request_id,
        )
        CustomerDeliveryAddressService(self._session).create_main(
            actor=actor, customer=customer, request_id=request_id
        )
        return customer

    def update(
        self,
        *,
        actor: str,
        customer_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        payment_term_id: uuid.UUID | None = None,
        credit_limit: Decimal | int | str | None = None,
        currency: str | None = None,
        vat_registration_number: str | None = None,
        tax_status: str | None = None,
        customer_group_id: uuid.UUID | None = None,
        fulfilment_method_id: uuid.UUID | _Unset | None = UNSET,
        credit_hold: bool | None = None,
        credit_warn_only: bool | None = None,
        email: str | None = None,
        phone: str | None = None,
        address_line1: str | None = None,
        address_line2: str | None = None,
        city: str | None = None,
        county: str | None = None,
        postcode: str | None = None,
        country_code: str | None = None,
        vat_code_id: uuid.UUID | None = None,
        default_bank_account_id: uuid.UUID | _Unset | None = UNSET,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> Customer:
        customer = self.get(customer_id)
        if credit_hold is not None and credit_hold != customer.credit_hold:
            raise UnprocessableError(
                "Credit hold cannot be changed via customer update; "
                "use POST /api/v1/customers/{id}/hold or "
                "POST /api/v1/customers/{id}/unhold with a reason.",
                details={"field": "credit_hold"},
            )
        before = self._snapshot(customer)
        _check_code_immutable(customer.code, code, label="Customer")
        if name is not None:
            customer.name = _text(name, field="name", max_length=200)
        if payment_term_id is not None:
            self._require_payment_term(payment_term_id)
            customer.payment_term_id = payment_term_id
        if credit_limit is not None:
            customer.credit_limit = _credit_limit(credit_limit)
        if currency is not None:
            customer.currency = _currency(currency)
        if vat_registration_number is not None:
            customer.vat_registration_number = _optional_text(
                vat_registration_number, field="vat_registration_number", max_length=50
            )
        if tax_status is not None:
            customer.tax_status = _optional_text(tax_status, field="tax_status", max_length=50)
        if customer_group_id is not None:
            self._require_customer_group(customer_group_id)
            customer.customer_group_id = customer_group_id
        if not isinstance(fulfilment_method_id, _Unset):
            self._require_fulfilment_method(fulfilment_method_id)
            customer.fulfilment_method_id = fulfilment_method_id
        if credit_hold is not None:
            customer.credit_hold = credit_hold
        if credit_warn_only is not None:
            customer.credit_warn_only = credit_warn_only
        if email is not None:
            customer.email = _optional_text(email, field="email", max_length=255)
        if phone is not None:
            customer.phone = _optional_text(phone, field="phone", max_length=50)
        if address_line1 is not None:
            customer.address_line1 = _optional_text(
                address_line1, field="address_line1", max_length=200
            )
        if address_line2 is not None:
            customer.address_line2 = _optional_text(
                address_line2, field="address_line2", max_length=200
            )
        if city is not None:
            customer.city = _optional_text(city, field="city", max_length=100)
        if county is not None:
            customer.county = _optional_text(county, field="county", max_length=100)
        if postcode is not None:
            customer.postcode = _optional_text(postcode, field="postcode", max_length=20)
        if country_code is not None:
            customer.country_code = _country_code(country_code)
        if vat_code_id is not None:
            _require_vat_code(self._session, vat_code_id)
            customer.vat_code_id = vat_code_id
        if not isinstance(default_bank_account_id, _Unset):
            _require_default_bank_account(self._session, default_bank_account_id)
            customer.default_bank_account_id = default_bank_account_id
        if is_active is not None:
            customer.is_active = is_active
        customer.version += 1
        customer.updated_by = actor
        self._audit.record(
            actor=actor,
            action="partners.customer_updated",
            entity_type="customer",
            entity_id=str(customer.id),
            before=before,
            after=self._snapshot(customer),
            request_id=request_id,
        )
        self._session.flush()
        return customer

    def deactivate(
        self, *, actor: str, customer_id: uuid.UUID, request_id: str | None = None
    ) -> Customer:
        customer = self.get(customer_id)
        before = self._snapshot(customer)
        customer.is_active = False
        customer.version += 1
        customer.updated_by = actor
        self._audit.record(
            actor=actor,
            action="partners.customer_deactivated",
            entity_type="customer",
            entity_id=str(customer.id),
            before=before,
            after=self._snapshot(customer),
            request_id=request_id,
        )
        self._session.flush()
        return customer

    def set_credit_hold(
        self,
        *,
        actor: str,
        customer_id: uuid.UUID,
        hold: bool,
        reason: str,
        request_id: str | None = None,
    ) -> Customer:
        """Place or release a credit hold (O2C-24, R2R-74; feature 15).

        A reason is mandatory and audited; the change blocks new sales-order
        acknowledgments (and, from feature 16, shipments) without touching
        historical documents. Setting the state the customer is already in
        is a conflict.
        """

        cleaned_reason = reason.strip() if isinstance(reason, str) else ""
        if not cleaned_reason:
            raise UnprocessableError("A reason is required.", details={"field": "reason"})
        if len(cleaned_reason) > 500:
            raise UnprocessableError(
                "reason must be at most 500 characters.", details={"field": "reason"}
            )
        customer = self.get(customer_id)
        if customer.credit_hold == hold:
            state = "already on credit hold" if hold else "not on credit hold"
            raise ConflictError(
                f"Customer {customer.code!r} is {state}.",
                details={"field": "credit_hold", "reason": "hold_state_unchanged"},
            )
        before = self._snapshot(customer)
        customer.credit_hold = hold
        customer.version += 1
        customer.updated_by = actor
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="partners.customer_credit_hold_set"
            if hold
            else "partners.customer_credit_hold_cleared",
            entity_type="customer",
            entity_id=str(customer.id),
            before=before,
            after=self._snapshot(customer),
            reason=cleaned_reason,
            request_id=request_id,
        )
        OutboxService(self._session).add(
            event_type="CustomerCreditHoldChanged",
            aggregate_type="customer",
            aggregate_id=str(customer.id),
            payload={
                "customer_code": customer.code,
                "credit_hold": hold,
                "reason": cleaned_reason,
                "changed_by": actor,
            },
            deduplication_key=f"customer-credit-hold:{customer.id}:{customer.version}",
        )
        self._session.flush()
        return customer

    def _require_payment_term(self, payment_term_id: uuid.UUID | None) -> None:
        if payment_term_id is not None and self._session.get(PaymentTerm, payment_term_id) is None:
            raise UnprocessableError(
                "Payment term does not exist.", details={"field": "payment_term_id"}
            )

    def _require_customer_group(self, customer_group_id: uuid.UUID | None) -> None:
        if (
            customer_group_id is not None
            and self._session.get(CustomerGroup, customer_group_id) is None
        ):
            raise UnprocessableError(
                "Customer group does not exist.", details={"field": "customer_group_id"}
            )

    def _require_fulfilment_method(self, fulfilment_method_id: uuid.UUID | None) -> None:
        if fulfilment_method_id is None:
            return
        from app.domains.sales.fulfilment_methods.service import FulfilmentMethodService

        FulfilmentMethodService(self._session).require_assignable(
            fulfilment_method_id, field="fulfilment_method_id"
        )

    @staticmethod
    def _snapshot(customer: Customer) -> dict[str, object]:
        return {
            "code": customer.code,
            "name": customer.name,
            "payment_term_id": customer.payment_term_id,
            "credit_limit": customer.credit_limit,
            "currency": customer.currency,
            "vat_registration_number": customer.vat_registration_number,
            "tax_status": customer.tax_status,
            "customer_group_id": customer.customer_group_id,
            "fulfilment_method_id": customer.fulfilment_method_id,
            "credit_hold": customer.credit_hold,
            "credit_warn_only": customer.credit_warn_only,
            "email": customer.email,
            "phone": customer.phone,
            "address_line1": customer.address_line1,
            "address_line2": customer.address_line2,
            "city": customer.city,
            "county": customer.county,
            "postcode": customer.postcode,
            "country_code": customer.country_code,
            "vat_code_id": customer.vat_code_id,
            "default_bank_account_id": customer.default_bank_account_id,
            "is_active": customer.is_active,
            "version": customer.version,
        }


class CustomerDeliveryAddressService:
    """A customer's saved delivery addresses (CDA-02, CDA-03).

    Writes lock the customer row, so two users changing the default at the
    same time are applied one after the other.
    """

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    @staticmethod
    def address_values(address: CustomerDeliveryAddress, customer: Customer) -> dict[str, Any]:
        """Return the effective address: the billing one when so marked (CDA-03)."""

        source = customer if address.same_as_billing else address
        return {field: getattr(source, field) for field in ADDRESS_FIELDS}

    def get(self, customer_id: uuid.UUID, address_id: uuid.UUID) -> CustomerDeliveryAddress:
        address = self._session.get(CustomerDeliveryAddress, address_id)
        if address is None or address.customer_id != customer_id:
            raise NotFoundError("Delivery address not found.")
        return address

    def get_default(self, customer_id: uuid.UUID) -> CustomerDeliveryAddress | None:
        return self._session.execute(
            select(CustomerDeliveryAddress).where(
                CustomerDeliveryAddress.customer_id == customer_id,
                CustomerDeliveryAddress.is_default.is_(True),
            )
        ).scalar_one_or_none()

    def list(
        self,
        customer_id: uuid.UUID,
        *,
        offset: int = 0,
        limit: int = 50,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[CustomerDeliveryAddress], int]:
        """List one customer's addresses, the default first.

        A search covers the effective town and postcode, so an address that is
        the same as billing is found by the customer's own values (CDA-03).
        """

        filters: list[Any] = [CustomerDeliveryAddress.customer_id == customer_id]
        if search:
            pattern = f"%{search.strip()}%"
            billing_match = select(Customer.id).where(
                Customer.id == customer_id,
                or_(Customer.city.ilike(pattern), Customer.postcode.ilike(pattern)),
            )
            filters.append(
                or_(
                    CustomerDeliveryAddress.code.ilike(pattern),
                    CustomerDeliveryAddress.name.ilike(pattern),
                    CustomerDeliveryAddress.city.ilike(pattern),
                    CustomerDeliveryAddress.postcode.ilike(pattern),
                    and_(
                        CustomerDeliveryAddress.same_as_billing.is_(True),
                        billing_match.exists(),
                    ),
                )
            )
        if is_active is not None:
            filters.append(CustomerDeliveryAddress.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, _DELIVERY_ADDRESS_FILTER_FIELDS):
            if field == "code":
                filters.append(CustomerDeliveryAddress.code == _normalise_code(value, field="code"))
            else:
                filters.append(
                    CustomerDeliveryAddress.is_active.is_(parse_bool(value, field="is_active"))
                )
        total = self._session.execute(
            select(func.count()).select_from(CustomerDeliveryAddress).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _DELIVERY_ADDRESS_SORT_COLUMNS,
            default=[CustomerDeliveryAddress.is_default.desc(), CustomerDeliveryAddress.name.asc()],
        )
        rows = (
            self._session.execute(
                select(CustomerDeliveryAddress)
                .where(*filters)
                .order_by(*ordering, CustomerDeliveryAddress.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return [*rows], int(total)

    def create_main(
        self, *, actor: str, customer: Customer, request_id: str | None = None
    ) -> CustomerDeliveryAddress:
        """Give a new customer its default address, the same as billing (CDA-02)."""

        return self._add(
            actor=actor,
            customer=customer,
            address=CustomerDeliveryAddress(
                customer_id=customer.id,
                code=MAIN_ADDRESS_CODE,
                name=MAIN_ADDRESS_NAME,
                same_as_billing=True,
                is_default=True,
            ),
            request_id=request_id,
        )

    def create(
        self,
        *,
        actor: str,
        customer_id: uuid.UUID,
        code: str,
        name: str,
        same_as_billing: bool = False,
        is_default: bool = False,
        address: dict[str, str | None] | None = None,
        request_id: str | None = None,
    ) -> CustomerDeliveryAddress:
        customer = self._lock_customer(customer_id)
        row = CustomerDeliveryAddress(
            customer_id=customer.id,
            code=_normalise_code(code, field="code"),
            name=_text(name, field="name", max_length=200),
            same_as_billing=same_as_billing,
            is_default=is_default,
        )
        self._set_address(row, customer, address or {}, was_same_as_billing=False)
        duplicate = self._session.execute(
            select(CustomerDeliveryAddress.id).where(
                CustomerDeliveryAddress.customer_id == customer.id,
                CustomerDeliveryAddress.code == row.code,
            )
        ).scalar_one_or_none()
        if duplicate is not None:
            raise ConflictError(
                f"Delivery address code {row.code!r} already exists for this customer.",
                details={"field": "code"},
            )
        if is_default:
            self._clear_default(actor=actor, customer=customer, request_id=request_id)
        return self._add(actor=actor, customer=customer, address=row, request_id=request_id)

    def update(
        self,
        *,
        actor: str,
        customer_id: uuid.UUID,
        address_id: uuid.UUID,
        expected_version: int | None = None,
        code: str | None = None,
        name: str | None = None,
        same_as_billing: bool | None = None,
        is_default: bool | None = None,
        is_active: bool | None = None,
        address: dict[str, str | None] | None = None,
        request_id: str | None = None,
    ) -> CustomerDeliveryAddress:
        """Change an address; ``address`` holds only the supplied fields."""

        customer = self._lock_customer(customer_id)
        row = self.get(customer_id, address_id)
        self._session.refresh(row)
        if expected_version is not None and expected_version != row.version:
            raise ConflictError(
                f"If-Match does not match the current version ({row.version}).",
                details={"field": "If-Match", "reason": "stale_version"},
            )
        _check_code_immutable(row.code, code, label="Delivery address")
        if is_default is False and row.is_default:
            raise ConflictError(
                "A customer needs a default delivery address. Make another address the default.",
                details={"field": "is_default", "reason": "default_required"},
            )
        if is_active is False and (row.is_default or is_default):
            raise ConflictError(
                "The default delivery address cannot be deactivated. "
                "Make another address the default first.",
                details={"field": "is_active", "reason": "default_must_be_active"},
            )
        if is_default and not (row.is_active if is_active is None else is_active):
            raise ConflictError(
                "An inactive delivery address cannot be the default.",
                details={"field": "is_default", "reason": "default_must_be_active"},
            )
        clean_name = _text(name, field="name", max_length=200) if name is not None else row.name
        before = self._snapshot(row, customer)
        if is_default and not row.is_default:
            self._clear_default(actor=actor, customer=customer, request_id=request_id)
            row.is_default = True
        row.name = clean_name
        was_same_as_billing = row.same_as_billing
        if same_as_billing is not None:
            row.same_as_billing = same_as_billing
        self._set_address(row, customer, address or {}, was_same_as_billing=was_same_as_billing)
        if is_active is not None:
            row.is_active = is_active
        row.version += 1
        row.updated_by = actor
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="partners.customer_delivery_address_updated",
            entity_type="customer_delivery_address",
            entity_id=str(row.id),
            before=before,
            after=self._snapshot(row, customer),
            request_id=request_id,
        )
        self._session.flush()
        return row

    def _lock_customer(self, customer_id: uuid.UUID) -> Customer:
        customer = self._session.execute(
            select(Customer)
            .where(Customer.id == customer_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if customer is None:
            raise NotFoundError("Customer not found.")
        return customer

    @staticmethod
    def _set_address(
        row: CustomerDeliveryAddress,
        customer: Customer,
        supplied: dict[str, str | None],
        *,
        was_same_as_billing: bool,
    ) -> None:
        """Apply supplied address fields, or drop them all when same as billing."""

        if row.same_as_billing:
            if any(value is not None and value.strip() for value in supplied.values()):
                raise UnprocessableError(
                    "An address that is the same as billing cannot have its own address fields.",
                    details={"field": "same_as_billing", "reason": "address_not_allowed"},
                )
            for field in ADDRESS_FIELDS:
                setattr(row, field, None)
            return
        for field, max_length in ADDRESS_FIELDS.items():
            if field in supplied:
                value = _optional_text(supplied[field], field=field, max_length=max_length)
                if value is not None and field == "country_code":
                    value = _country_code(value)
                setattr(row, field, value)
            elif was_same_as_billing:
                setattr(row, field, getattr(customer, field))
        if row.address_line1 is None:
            raise UnprocessableError(
                "Address line 1 is required unless the address is the same as billing.",
                details={"field": "address_line1", "reason": "address_required"},
            )

    def _clear_default(self, *, actor: str, customer: Customer, request_id: str | None) -> None:
        current = self.get_default(customer.id)
        if current is None:
            return
        before = self._snapshot(current, customer)
        current.is_default = False
        current.version += 1
        current.updated_by = actor
        # Flushed before the new default is written: only one may exist.
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="partners.customer_delivery_address_updated",
            entity_type="customer_delivery_address",
            entity_id=str(current.id),
            before=before,
            after=self._snapshot(current, customer),
            request_id=request_id,
        )

    def _add(
        self,
        *,
        actor: str,
        customer: Customer,
        address: CustomerDeliveryAddress,
        request_id: str | None,
    ) -> CustomerDeliveryAddress:
        address.created_by = actor
        address.updated_by = actor
        self._session.add(address)
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="partners.customer_delivery_address_created",
            entity_type="customer_delivery_address",
            entity_id=str(address.id),
            after=self._snapshot(address, customer),
            request_id=request_id,
        )
        self._session.flush()
        return address

    def _snapshot(self, address: CustomerDeliveryAddress, customer: Customer) -> dict[str, object]:
        return {
            "customer_id": address.customer_id,
            "code": address.code,
            "name": address.name,
            "same_as_billing": address.same_as_billing,
            "is_default": address.is_default,
            **self.address_values(address, customer),
            "is_active": address.is_active,
            "version": address.version,
        }


class SupplierBankDetailsService:
    """Encrypted supplier bank details behind the sensitive-field gate (X-16)."""

    def __init__(self, session: Session, cipher: FieldCipher) -> None:
        self._session = session
        self._cipher = cipher
        self._audit = AuditService(session)

    def get_row(self, supplier_id: uuid.UUID) -> SupplierBankDetails | None:
        return SupplierService(self._session).get_bank_details_row(supplier_id)

    def decrypt_row(self, row: SupplierBankDetails | None) -> dict[str, str | None]:
        plain: dict[str, str | None] = {field: None for field in BANK_FIELDS}
        if row is None:
            return plain
        for field in BANK_FIELDS:
            stored = getattr(row, field)
            if stored is not None:
                plain[field] = self._cipher.decrypt(stored)
        return plain

    def read(
        self,
        *,
        actor: ActorContext,
        supplier_id: uuid.UUID,
        request_id: str | None = None,
    ) -> dict[str, str | None]:
        """Return decrypted bank details; every read is audited by the gate."""

        SupplierService(self._session).get(supplier_id)
        plain = self.decrypt_row(self.get_row(supplier_id))
        gate = SensitiveFieldGate(self._session, actor, request_id)
        present = [field for field in _SENSITIVE_BANK_FIELDS if plain[field] is not None]
        if present:
            for field in present:
                gate.read_bank_detail(
                    entity_type="supplier",
                    entity_id=str(supplier_id),
                    field=_SENSITIVE_BANK_FIELDS[field],
                    value=plain[field],
                )
        else:
            # A read of an empty record is still a privileged read attempt.
            gate.read_bank_detail(
                entity_type="supplier",
                entity_id=str(supplier_id),
                field=BANK_ACCOUNT_NUMBER,
                value=None,
            )
        return plain

    def upsert(
        self,
        *,
        actor: ActorContext,
        supplier_id: uuid.UUID,
        changes: Mapping[str, str | None],
        request_id: str | None = None,
    ) -> tuple[SupplierBankDetails, dict[str, str | None]]:
        """Encrypt and store the changed fields; every write is gate-audited."""

        unknown = set(changes) - set(BANK_FIELDS)
        if unknown:
            raise UnprocessableError(f"Unknown bank-detail fields: {', '.join(sorted(unknown))}.")
        SupplierService(self._session).get(supplier_id)
        row = self.get_row(supplier_id)
        before = self.decrypt_row(row)
        after: dict[str, str | None] = dict(before)
        cleaned: dict[str, str | None] = {}
        for field, value in changes.items():
            text = value.strip() if value is not None else None
            cleaned[field] = text or None
            after[field] = cleaned[field]

        if row is None:
            row = SupplierBankDetails(
                id=uuid.uuid4(),
                supplier_id=supplier_id,
                created_by=actor.login,
                updated_by=actor.login,
            )
            self._session.add(row)
        else:
            row.version += 1
        for field, text in cleaned.items():
            setattr(row, field, self._cipher.encrypt(text) if text is not None else None)
        row.updated_by = actor.login
        _flush(self._session, "Supplier bank details already exist.", field="supplier_id")

        if "account_name" in cleaned and before["account_name"] != after["account_name"]:
            self._audit.record(
                actor=actor.login,
                action="partners.supplier_bank_details_updated",
                entity_type="supplier_bank_details",
                entity_id=str(row.id),
                before={"field": "account_name", "value": mask_value(before["account_name"])},
                after={"field": "account_name", "value": mask_value(after["account_name"])},
                request_id=request_id,
                privileged=True,
            )
            self._session.flush()

        gate = SensitiveFieldGate(self._session, actor, request_id)
        for field, gate_field in _SENSITIVE_BANK_FIELDS.items():
            if field in cleaned and before[field] != after[field]:
                gate.write_bank_detail(
                    entity_type="supplier",
                    entity_id=str(supplier_id),
                    field=gate_field,
                    before=before[field],
                    after=after[field],
                )
        self._session.flush()
        return row, after


class CustomerBankDetailsService:
    """Encrypted customer bank details behind the sensitive-field gate (X-16).

    Mirrors ``SupplierBankDetailsService`` field for field; the customer row
    is dormant master data until a refund path exists (feature 17).
    """

    def __init__(self, session: Session, cipher: FieldCipher) -> None:
        self._session = session
        self._cipher = cipher
        self._audit = AuditService(session)

    def get_row(self, customer_id: uuid.UUID) -> CustomerBankDetails | None:
        return CustomerService(self._session).get_bank_details_row(customer_id)

    def decrypt_row(self, row: CustomerBankDetails | None) -> dict[str, str | None]:
        plain: dict[str, str | None] = {field: None for field in BANK_FIELDS}
        if row is None:
            return plain
        for field in BANK_FIELDS:
            stored = getattr(row, field)
            if stored is not None:
                plain[field] = self._cipher.decrypt(stored)
        return plain

    def read(
        self,
        *,
        actor: ActorContext,
        customer_id: uuid.UUID,
        request_id: str | None = None,
    ) -> dict[str, str | None]:
        """Return decrypted bank details; every read is audited by the gate."""

        CustomerService(self._session).get(customer_id)
        plain = self.decrypt_row(self.get_row(customer_id))
        gate = SensitiveFieldGate(self._session, actor, request_id)
        present = [field for field in _SENSITIVE_BANK_FIELDS if plain[field] is not None]
        if present:
            for field in present:
                gate.read_bank_detail(
                    entity_type="customer",
                    entity_id=str(customer_id),
                    field=_SENSITIVE_BANK_FIELDS[field],
                    value=plain[field],
                )
        else:
            # A read of an empty record is still a privileged read attempt.
            gate.read_bank_detail(
                entity_type="customer",
                entity_id=str(customer_id),
                field=BANK_ACCOUNT_NUMBER,
                value=None,
            )
        return plain

    def upsert(
        self,
        *,
        actor: ActorContext,
        customer_id: uuid.UUID,
        changes: Mapping[str, str | None],
        request_id: str | None = None,
    ) -> tuple[CustomerBankDetails, dict[str, str | None]]:
        """Encrypt and store the changed fields; every write is gate-audited."""

        unknown = set(changes) - set(BANK_FIELDS)
        if unknown:
            raise UnprocessableError(f"Unknown bank-detail fields: {', '.join(sorted(unknown))}.")
        CustomerService(self._session).get(customer_id)
        row = self.get_row(customer_id)
        before = self.decrypt_row(row)
        after: dict[str, str | None] = dict(before)
        cleaned: dict[str, str | None] = {}
        for field, value in changes.items():
            text = value.strip() if value is not None else None
            cleaned[field] = text or None
            after[field] = cleaned[field]

        if row is None:
            row = CustomerBankDetails(
                id=uuid.uuid4(),
                customer_id=customer_id,
                created_by=actor.login,
                updated_by=actor.login,
            )
            self._session.add(row)
        else:
            row.version += 1
        for field, text in cleaned.items():
            setattr(row, field, self._cipher.encrypt(text) if text is not None else None)
        row.updated_by = actor.login
        _flush(self._session, "Customer bank details already exist.", field="customer_id")

        if "account_name" in cleaned and before["account_name"] != after["account_name"]:
            self._audit.record(
                actor=actor.login,
                action="partners.customer_bank_details_updated",
                entity_type="customer_bank_details",
                entity_id=str(row.id),
                before={"field": "account_name", "value": mask_value(before["account_name"])},
                after={"field": "account_name", "value": mask_value(after["account_name"])},
                request_id=request_id,
                privileged=True,
            )
            self._session.flush()

        gate = SensitiveFieldGate(self._session, actor, request_id)
        for field, gate_field in _SENSITIVE_BANK_FIELDS.items():
            if field in cleaned and before[field] != after[field]:
                gate.write_bank_detail(
                    entity_type="customer",
                    entity_id=str(customer_id),
                    field=gate_field,
                    before=before[field],
                    after=after[field],
                )
        self._session.flush()
        return row, after
