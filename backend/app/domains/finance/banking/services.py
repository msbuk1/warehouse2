"""Bank account service: the only write path for company bank accounts.

Chunk 1 surface (feature 13): ``BankAccountService`` owns create / list /
get / update / reveal for ``bank_account`` rows. The GL account is
validated through ``AccountDeterminationService.validate_account_for_role``
(role ``BANK``: active, non-header, ASSET, non-control) and is immutable
once set. Account number and sort code are encrypted with the shared
field cipher before they reach the database (X-16, mirroring partner
bank details) and are returned masked (``••••`` plus last four) unless
the caller holds ``accounting:bank:reveal``; ``reveal`` is audited
privileged with masked values only in the audit payload and flushes
without committing, so the route completes the idempotency record in
the same transaction — ``SensitiveFieldGate`` is deliberately not reused
it commits mid-transaction and hardcodes the partner scopes).

Statement import and reconciliation matching land in chunk 2 as
``BankStatementService`` / ``ReconciliationService`` in this package;
this chunk freezes their tables only.

Services flush without committing so routes complete the idempotency
record in the same transaction (X-10).
"""

from __future__ import annotations

import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, PermissionDeniedError, UnprocessableError
from app.core.field_crypto import FieldCipher
from app.domains.finance.banking.models import BankAccount
from app.domains.finance.banking.reconciliation import ReconciliationService
from app.domains.finance.banking.statements import BankStatementService
from app.domains.finance.ledger.determination import (
    UNSET,
    AccountDeterminationService,
    _Unset,
)
from app.domains.finance.ledger.models import Account
from app.domains.identity.context import ActorContext
from app.domains.partners.service import mask_account_number
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_bool, parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import MoneyError, as_decimal

REVEAL_SCOPE = "accounting:bank:reveal"

_SORT_COLUMNS: dict[str, Any] = {
    "name": BankAccount.name,
    "currency_code": BankAccount.currency_code,
    "opening_balance": BankAccount.opening_balance,
    "created_at": BankAccount.created_at,
}
_FILTER_FIELDS = frozenset({"name", "is_active", "gl_account_id", "currency_code"})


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
    if currency != "GBP":
        raise UnprocessableError(
            "currency_code must be GBP (v1 is GBP only).", details={"field": "currency_code"}
        )
    return currency


def _opening_balance(value: Decimal | int | str) -> Decimal:
    try:
        amount = as_decimal(value)
    except (MoneyError, InvalidOperation) as exc:
        raise UnprocessableError(
            f"opening_balance: {exc}", details={"field": "opening_balance"}
        ) from exc
    exponent = amount.as_tuple().exponent
    places = -exponent if isinstance(exponent, int) and exponent < 0 else 0
    if places > 4:
        raise UnprocessableError(
            "opening_balance must have at most 4 decimal places.",
            details={"field": "opening_balance"},
        )
    return amount


def _check_opening_consistent(balance: Decimal, balance_date: date | None) -> None:
    if balance != 0 and balance_date is None:
        raise UnprocessableError(
            "opening_balance_date is required when opening_balance is not zero.",
            details={"field": "opening_balance_date"},
        )


def _flush(session: Session, message: str, *, field: str) -> None:
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise ConflictError(message, details={"field": field}) from exc


@dataclass(frozen=True)
class BankAccountView:
    """One bank account as read through a caller's scopes (masked or full)."""

    account: BankAccount
    account_number: str | None
    sort_code: str | None
    has_full_details: bool
    gl_account_code: str | None
    gl_account_name: str | None


class BankAccountService:
    """Company bank accounts (feature 13 chunk 1); see the module docstring."""

    def __init__(self, session: Session, cipher: FieldCipher | None = None) -> None:
        self._session = session
        self._cipher = cipher
        self._audit = AuditService(session)

    # -- reads --------------------------------------------------------------

    def get(self, bank_account_id: uuid.UUID) -> BankAccount:
        account = self._session.get(BankAccount, bank_account_id)
        if account is None:
            raise NotFoundError("Bank account not found.")
        return account

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[BankAccount], int]:
        filters: list[Any] = []
        if search:
            filters.append(BankAccount.name.ilike(f"%{search.strip()}%"))
        if is_active is not None:
            filters.append(BankAccount.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, _FILTER_FIELDS):
            if field == "name":
                filters.append(BankAccount.name == value.strip())
            elif field == "is_active":
                filters.append(BankAccount.is_active.is_(parse_bool(value, field="is_active")))
            elif field == "gl_account_id":
                filters.append(
                    BankAccount.gl_account_id == parse_uuid(value, field="gl_account_id")
                )
            elif field == "currency_code":
                filters.append(BankAccount.currency_code == _currency(value))
        total = self._session.execute(
            select(func.count()).select_from(BankAccount).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _SORT_COLUMNS, default=[BankAccount.name.asc()])
        accounts = (
            self._session.execute(
                select(BankAccount)
                .where(*filters)
                .order_by(*ordering, BankAccount.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(accounts), int(total)

    def plain_numbers(self, account: BankAccount) -> dict[str, str | None]:
        """Decrypted account number / sort code for one row (never audited here)."""
        plain: dict[str, str | None] = {"account_number": None, "sort_code": None}
        for field in plain:
            stored = getattr(account, field)
            if stored is not None:
                if self._cipher is None:
                    raise UnprocessableError(
                        "Field encryption is unavailable for this request.",
                        details={"field": field},
                    )
                plain[field] = self._cipher.decrypt(stored)
        return plain

    def view(
        self,
        account: BankAccount,
        *,
        permissions: Collection[str] = (),
    ) -> BankAccountView:
        """Scope-aware read view: full numbers only with the reveal scope."""
        has_full = REVEAL_SCOPE in permissions
        plain = self.plain_numbers(account)
        gl_account = self._session.get(Account, account.gl_account_id)
        if has_full:
            number, sort_code = plain["account_number"], plain["sort_code"]
        else:
            number = mask_account_number(plain["account_number"])
            sort_code = mask_account_number(plain["sort_code"])
        return BankAccountView(
            account=account,
            account_number=number,
            sort_code=sort_code,
            has_full_details=has_full,
            gl_account_code=gl_account.code if gl_account is not None else None,
            gl_account_name=gl_account.name if gl_account is not None else None,
        )

    # -- writes -------------------------------------------------------------

    def create(
        self,
        *,
        actor: str,
        name: str,
        gl_account_id: uuid.UUID,
        account_number: str | None = None,
        sort_code: str | None = None,
        currency_code: str = "GBP",
        opening_balance: Decimal | int | str = Decimal("0"),
        opening_balance_date: date | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> BankAccount:
        clean_name = _text(name, field="name", max_length=100)
        # The GL account must be a usable BANK-role account (active,
        # non-header, ASSET, non-control) — the one determination path.
        AccountDeterminationService(self._session).validate_account_for_role(
            gl_account_id, role="BANK"
        )
        clean_currency = _currency(currency_code)
        clean_balance = _opening_balance(opening_balance)
        _check_opening_consistent(clean_balance, opening_balance_date)
        clean_number = _optional_text(account_number, field="account_number", max_length=50)
        clean_sort = _optional_text(sort_code, field="sort_code", max_length=20)
        if self._by_gl_account_id(gl_account_id) is not None:
            raise ConflictError(
                "That GL account is already linked to a bank account.",
                details={"field": "gl_account_id"},
            )
        account = BankAccount(
            name=clean_name,
            gl_account_id=gl_account_id,
            account_number=self._encrypt(clean_number, field="account_number"),
            sort_code=self._encrypt(clean_sort, field="sort_code"),
            currency_code=clean_currency,
            opening_balance=clean_balance,
            opening_balance_date=opening_balance_date,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(account)
        _flush(
            self._session,
            "That GL account is already linked to a bank account.",
            field="gl_account_id",
        )
        self._audit.record(
            actor=actor,
            action="finance.bank_account_created",
            entity_type="bank_account",
            entity_id=str(account.id),
            after=self._snapshot(
                account, plain={"account_number": clean_number, "sort_code": clean_sort}
            ),
            request_id=request_id,
        )
        self._session.flush()
        return account

    def update(
        self,
        *,
        actor: str,
        bank_account_id: uuid.UUID,
        name: str | None = None,
        gl_account_id: uuid.UUID | None = None,
        account_number: str | _Unset | None = UNSET,
        sort_code: str | _Unset | None = UNSET,
        currency_code: str | None = None,
        opening_balance: Decimal | int | str | None = None,
        opening_balance_date: date | _Unset | None = UNSET,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> BankAccount:
        account = self.get(bank_account_id)
        if gl_account_id is not None and gl_account_id != account.gl_account_id:
            raise UnprocessableError(
                "gl_account_id is immutable and cannot be changed.",
                details={"field": "gl_account_id"},
            )
        before = self._snapshot(account)
        plain_before = self.plain_numbers(account)
        if name is not None:
            account.name = _text(name, field="name", max_length=100)
        if currency_code is not None:
            account.currency_code = _currency(currency_code)
        clean_balance = (
            _opening_balance(opening_balance)
            if opening_balance is not None
            else account.opening_balance
        )
        clean_date = (
            account.opening_balance_date
            if isinstance(opening_balance_date, _Unset)
            else opening_balance_date
        )
        _check_opening_consistent(Decimal(clean_balance), clean_date)
        account.opening_balance = clean_balance
        account.opening_balance_date = clean_date
        plain_after: dict[str, str | None] = dict(plain_before)
        if not isinstance(account_number, _Unset):
            clean = _optional_text(account_number, field="account_number", max_length=50)
            account.account_number = self._encrypt(clean, field="account_number")
            plain_after["account_number"] = clean
        if not isinstance(sort_code, _Unset):
            clean = _optional_text(sort_code, field="sort_code", max_length=20)
            account.sort_code = self._encrypt(clean, field="sort_code")
            plain_after["sort_code"] = clean
        if is_active is not None:
            account.is_active = is_active
        account.version += 1
        account.updated_by = actor
        _flush(
            self._session,
            "That GL account is already linked to a bank account.",
            field="gl_account_id",
        )
        self._audit.record(
            actor=actor,
            action="finance.bank_account_updated",
            entity_type="bank_account",
            entity_id=str(account.id),
            before=before,
            after=self._snapshot(account, plain=plain_after),
            request_id=request_id,
        )
        self._session.flush()
        return account

    def reveal(
        self,
        actor: str | ActorContext,
        bank_account_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> tuple[BankAccount, dict[str, str | None]]:
        """Return full account number/sort code with a privileged audit row.

        Flush-only: the caller (route) commits with the idempotency
        record. The audit payload carries masked values only.
        """
        if isinstance(actor, ActorContext):
            if not actor.has_permission(REVEAL_SCOPE):
                raise PermissionDeniedError(
                    "You do not have permission to perform this action.",
                    details={"required_scope": REVEAL_SCOPE},
                )
            login = actor.login
        else:
            login = actor
        account = self.get(bank_account_id)
        plain = self.plain_numbers(account)
        self._audit.record(
            actor=login,
            action="finance.bank_account_details_revealed",
            entity_type="bank_account",
            entity_id=str(account.id),
            after={
                "account_number": mask_account_number(plain["account_number"]),
                "sort_code": mask_account_number(plain["sort_code"]),
                "has_full_details": True,
            },
            request_id=request_id,
            privileged=True,
        )
        self._session.flush()
        return account, plain

    # -- internals ----------------------------------------------------------

    def _by_gl_account_id(self, gl_account_id: uuid.UUID) -> BankAccount | None:
        return self._session.execute(
            select(BankAccount).where(BankAccount.gl_account_id == gl_account_id)
        ).scalar_one_or_none()

    def _encrypt(self, plaintext: str | None, *, field: str) -> str | None:
        if plaintext is None:
            return None
        if self._cipher is None:
            raise UnprocessableError(
                "Field encryption is unavailable for this request.",
                details={"field": field},
            )
        return self._cipher.encrypt(plaintext)

    def _snapshot(
        self,
        account: BankAccount,
        *,
        plain: dict[str, str | None] | None = None,
    ) -> dict[str, object]:
        numbers = plain if plain is not None else self.plain_numbers(account)
        return {
            "name": account.name,
            "gl_account_id": account.gl_account_id,
            "account_number": mask_account_number(numbers["account_number"]),
            "sort_code": mask_account_number(numbers["sort_code"]),
            "currency_code": account.currency_code,
            "opening_balance": account.opening_balance,
            "opening_balance_date": account.opening_balance_date,
            "is_active": account.is_active,
            "version": account.version,
        }


def seed_banking_defaults(session: Session) -> None:
    """Create the default "Main Bank Account" -> 1100 if absent.

    Mirrors the migration 0038 seed in SQL; this helper is the
    test-fixture mirror after a truncate (called from the finance
    conftest). It lives here, not in the ledger seed, to keep the import
    direction ledger -> banking impossible. Takes no audit side effects.
    """

    cash_at_bank = session.execute(
        select(Account).where(Account.code == "1100")
    ).scalar_one_or_none()
    if cash_at_bank is None:
        return
    existing = session.execute(
        select(BankAccount).where(BankAccount.gl_account_id == cash_at_bank.id)
    ).scalar_one_or_none()
    if existing is not None:
        return
    session.add(
        BankAccount(
            name="Main Bank Account",
            gl_account_id=cash_at_bank.id,
            account_number=None,
            sort_code=None,
            currency_code="GBP",
            opening_balance=Decimal("0"),
            opening_balance_date=None,
            is_active=True,
            created_by="system",
            updated_by="system",
        )
    )
    session.flush()


__all__ = [
    "REVEAL_SCOPE",
    "BankAccountService",
    "BankAccountView",
    "BankStatementService",
    "ReconciliationService",
    "seed_banking_defaults",
]
