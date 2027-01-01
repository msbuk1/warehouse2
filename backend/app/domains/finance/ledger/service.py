"""Use cases for the ledger core (R2R-01..09, R2R-38, R2R-40, R2R-45, R2R-50..59, R2R-65).

One write path per aggregate (X-12): ``AccountService`` owns the chart,
``JournalPostingService`` is the only journal writer, ``FiscalCalendarService``
owns fiscal years, periods, cutoffs and the year-end close, and
``VatRateService`` owns VAT codes/rates. Services flush without committing so
routes complete the idempotency record in the same transaction (X-10).
"""

from __future__ import annotations

import builtins
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import TYPE_CHECKING, Any, Literal

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product
from app.domains.finance.dimensions.models import (
    Dimension,
    DimensionValue,
    JournalLineDimension,
)
from app.domains.finance.dimensions.services import DimensionValidationService
from app.domains.finance.ledger.determination import ROLE_METADATA, seed_determination_defaults
from app.domains.finance.ledger.models import (
    ACCOUNT_TYPES,
    JOURNAL_STATUSES,
    REPORT_CATEGORIES,
    VAT_APPLIES_TO,
    VAT_CATEGORIES,
    Account,
    AccountingPeriod,
    CompanyAccountingSetting,
    FiscalYear,
    JournalEntry,
    JournalLine,
    ScheduledReversal,
    VatCode,
    VatRate,
)
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.partners.models import Customer, Supplier
from app.domains.platform.audit import AuditService, json_safe
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.imports.errors import ImportRowError
from app.domains.platform.imports.reader import CsvReader
from app.domains.platform.listing import parse_bool, parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import MoneyError, as_decimal
from app.domains.platform.outbox import OutboxService
from app.domains.sales.fulfilment_methods.models import STANDARD_FULFILMENT_METHOD_ID

if TYPE_CHECKING:
    from app.domains.finance.ledger.determination import ResolvedAccount

register_document_prefix("JOURNAL", "JNL")


@dataclass(frozen=True)
class SeedAccount:
    """One row of the standard SMB chart seeded at go-live (issue 112).

    ``parent_code`` is None for the five band headers (1000/2000/3000/4000/
    5000). Headers and every account a determination default points at are
    system accounts; the remaining posting accounts seed as ordinary
    accounts the user may retype, deactivate or delete. ``report_category``
    follows the subtree purpose: 4010 Turnover (with 4200/4210 Other Income
    counted as turnover-adjacent, bank interest 4160 as FINANCE), 5010 Cost
    of Sales, 5020 Overheads, 5700 Finance Costs, 5800 Taxation, and the
    balance-sheet fixed/current splits under 1000/2000. The mixed band
    headers 1000/2000/4000/5000 carry no category (their children do).
    """

    code: str
    name: str
    account_type: str
    parent_code: str | None
    is_header: bool
    is_control: bool
    is_system: bool
    report_category: str | None


def _seed(
    code: str,
    name: str,
    account_type: str,
    parent_code: str | None,
    report_category: str | None,
    *,
    is_header: bool = False,
    is_control: bool = False,
    is_system: bool = False,
) -> SeedAccount:
    return SeedAccount(
        code=code,
        name=name,
        account_type=account_type,
        parent_code=parent_code,
        is_header=is_header,
        is_control=is_control,
        is_system=is_system,
        report_category=report_category,
    )


# The one standard chart (issue 112), parents before children so the seed
# can resolve parent ids in a single pass. Renumbered pre-v1 codes:
# VAT Input 2300->1420, Bank Interest Received 4110->4160, Bad Debt
# Write-Off 5160->5620, Bank Charges 5170->5720, Exchange Differences
# 5180/5185->5730/5735 (see migration 20261231_0084).
CHART_SEED: tuple[SeedAccount, ...] = (
    # 1000 Assets
    _seed("1000", "Assets", "ASSET", None, None, is_header=True, is_system=True),
    _seed(
        "1010", "Current Assets", "ASSET", "1000", "CURRENT_ASSET", is_header=True, is_system=True
    ),
    _seed("1100", "Cash at Bank", "ASSET", "1010", "CURRENT_ASSET", is_system=True),
    _seed("1110", "Petty Cash", "ASSET", "1010", "CURRENT_ASSET"),
    _seed("1120", "Bank Deposit Account", "ASSET", "1010", "CURRENT_ASSET"),
    _seed(
        "1200",
        "Accounts Receivable",
        "ASSET",
        "1010",
        "CURRENT_ASSET",
        is_control=True,
        is_system=True,
    ),
    _seed("1210", "Provision for Doubtful Debts", "ASSET", "1010", "CURRENT_ASSET"),
    _seed("1300", "Inventory", "ASSET", "1010", "CURRENT_ASSET", is_control=True, is_system=True),
    _seed("1310", "Work in Progress", "ASSET", "1010", "CURRENT_ASSET"),
    _seed("1320", "Goods in Transit", "ASSET", "1010", "CURRENT_ASSET"),
    _seed("1400", "Prepayments", "ASSET", "1010", "CURRENT_ASSET"),
    _seed("1410", "Other Debtors", "ASSET", "1010", "CURRENT_ASSET"),
    _seed("1420", "VAT Input", "ASSET", "1010", "CURRENT_ASSET", is_system=True),
    _seed("1500", "Fixed Assets", "ASSET", "1000", "FIXED_ASSET", is_header=True, is_system=True),
    _seed("1510", "Land and Buildings", "ASSET", "1500", "FIXED_ASSET"),
    _seed("1520", "Plant and Machinery", "ASSET", "1500", "FIXED_ASSET"),
    _seed("1530", "Motor Vehicles", "ASSET", "1500", "FIXED_ASSET"),
    _seed("1540", "Office Equipment", "ASSET", "1500", "FIXED_ASSET"),
    _seed("1550", "Computer Equipment", "ASSET", "1500", "FIXED_ASSET"),
    _seed("1560", "Fixtures and Fittings", "ASSET", "1500", "FIXED_ASSET"),
    _seed("1570", "Intangible Assets", "ASSET", "1500", "FIXED_ASSET"),
    _seed("1590", "Accumulated Depreciation", "ASSET", "1500", "FIXED_ASSET"),
    # 2000 Liabilities
    _seed("2000", "Liabilities", "LIABILITY", None, None, is_header=True, is_system=True),
    _seed(
        "2010",
        "Current Liabilities",
        "LIABILITY",
        "2000",
        "CURRENT_LIABILITY",
        is_header=True,
        is_system=True,
    ),
    _seed(
        "2100",
        "Accounts Payable",
        "LIABILITY",
        "2010",
        "CURRENT_LIABILITY",
        is_control=True,
        is_system=True,
    ),
    _seed("2110", "Other Creditors", "LIABILITY", "2010", "CURRENT_LIABILITY"),
    _seed("2120", "Credit Cards", "LIABILITY", "2010", "CURRENT_LIABILITY"),
    _seed(
        "2150", "GRNI", "LIABILITY", "2010", "CURRENT_LIABILITY", is_control=True, is_system=True
    ),
    _seed("2200", "VAT Output", "LIABILITY", "2010", "CURRENT_LIABILITY", is_system=True),
    _seed("2210", "VAT Clearing", "LIABILITY", "2010", "CURRENT_LIABILITY", is_system=True),
    _seed("2220", "Accruals", "LIABILITY", "2010", "CURRENT_LIABILITY"),
    _seed("2230", "Deferred Income", "LIABILITY", "2010", "CURRENT_LIABILITY"),
    _seed("2240", "PAYE and National Insurance", "LIABILITY", "2010", "CURRENT_LIABILITY"),
    _seed("2250", "Pension Contributions Payable", "LIABILITY", "2010", "CURRENT_LIABILITY"),
    _seed("2260", "Wages Payable", "LIABILITY", "2010", "CURRENT_LIABILITY"),
    _seed("2270", "Corporation Tax Payable", "LIABILITY", "2010", "CURRENT_LIABILITY"),
    _seed("2280", "Directors' Loan (current)", "LIABILITY", "2010", "CURRENT_LIABILITY"),
    _seed("2290", "Current Portion of Long-Term Debt", "LIABILITY", "2010", "CURRENT_LIABILITY"),
    _seed(
        "2400",
        "Long-Term Liabilities",
        "LIABILITY",
        "2000",
        "LONG_TERM_LIABILITY",
        is_header=True,
        is_system=True,
    ),
    _seed("2410", "Bank Loans", "LIABILITY", "2400", "LONG_TERM_LIABILITY"),
    _seed("2420", "Hire Purchase and Finance Leases", "LIABILITY", "2400", "LONG_TERM_LIABILITY"),
    _seed("2430", "Mortgages", "LIABILITY", "2400", "LONG_TERM_LIABILITY"),
    _seed("2440", "Directors' Loan (long-term)", "LIABILITY", "2400", "LONG_TERM_LIABILITY"),
    _seed("2450", "Deferred Tax", "LIABILITY", "2400", "LONG_TERM_LIABILITY"),
    _seed("2460", "Provisions", "LIABILITY", "2400", "LONG_TERM_LIABILITY"),
    # 3000 Capital and Reserves
    _seed("3000", "Capital and Reserves", "EQUITY", None, "EQUITY", is_header=True, is_system=True),
    _seed("3100", "Share Capital", "EQUITY", "3000", "EQUITY"),
    _seed("3110", "Share Premium", "EQUITY", "3000", "EQUITY"),
    _seed("3200", "Retained Earnings", "EQUITY", "3000", "EQUITY", is_system=True),
    _seed("3300", "Dividends Paid", "EQUITY", "3000", "EQUITY"),
    _seed("3400", "Revaluation Reserve", "EQUITY", "3000", "EQUITY"),
    _seed("3900", "Year-End Clearing", "EQUITY", "3000", "EQUITY", is_system=True),
    # 4000 Income
    _seed("4000", "Income", "REVENUE", None, None, is_header=True, is_system=True),
    _seed("4010", "Turnover", "REVENUE", "4000", "TURNOVER", is_header=True, is_system=True),
    _seed("4100", "Sales Revenue", "REVENUE", "4010", "TURNOVER", is_system=True),
    _seed("4120", "Sales Returns", "REVENUE", "4010", "TURNOVER", is_system=True),
    _seed("4130", "Delivery Income", "REVENUE", "4010", "TURNOVER"),
    _seed("4140", "Discounts Allowed", "REVENUE", "4010", "TURNOVER"),
    _seed("4150", "Other Income", "REVENUE", "4000", "TURNOVER", is_header=True, is_system=True),
    _seed("4160", "Bank Interest Received", "REVENUE", "4150", "FINANCE", is_system=True),
    _seed("4200", "Other Income", "REVENUE", "4150", "TURNOVER"),
    _seed("4210", "Profit on Disposal of Assets", "REVENUE", "4150", "TURNOVER"),
    # 5000 Expenses
    _seed("5000", "Expenses", "EXPENSE", None, None, is_header=True, is_system=True),
    _seed(
        "5010", "Cost of Sales", "EXPENSE", "5000", "COST_OF_SALES", is_header=True, is_system=True
    ),
    _seed("5100", "COGS", "EXPENSE", "5010", "COST_OF_SALES", is_system=True),
    _seed("5105", "Purchases", "EXPENSE", "5010", "COST_OF_SALES", is_system=True),
    _seed("5110", "Freight In", "EXPENSE", "5010", "COST_OF_SALES", is_system=True),
    _seed("5120", "Direct Wages", "EXPENSE", "5010", "COST_OF_SALES"),
    _seed("5130", "Subcontractors", "EXPENSE", "5010", "COST_OF_SALES"),
    _seed("5140", "Purchase Returns", "EXPENSE", "5010", "COST_OF_SALES", is_system=True),
    _seed("5150", "PPV", "EXPENSE", "5010", "COST_OF_SALES", is_system=True),
    _seed("5190", "Stock Adjustment Expense", "EXPENSE", "5010", "COST_OF_SALES", is_system=True),
    _seed("5020", "Overheads", "EXPENSE", "5000", "OVERHEAD", is_header=True, is_system=True),
    _seed("5200", "Gross Wages and Salaries", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5210", "Employer's National Insurance", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5220", "Pension Costs", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5230", "Staff Welfare and Training", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5300", "Rent", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5310", "Business Rates", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5320", "Light Heat and Power", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5330", "Insurance", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5340", "Repairs and Maintenance", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5400", "Motor Expenses", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5410", "Travel and Subsistence", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5420", "Entertainment", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5500", "Advertising and Marketing", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5510", "Professional Fees", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5520", "Software and IT", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5530", "Office Expenses", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5540", "Printing and Stationery", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5550", "Telephone and Internet", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5560", "Postage and Courier", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5570", "Freight Out", "EXPENSE", "5020", "OVERHEAD", is_system=True),
    _seed("5600", "Depreciation", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5620", "Bad Debt Write-Off", "EXPENSE", "5020", "OVERHEAD", is_system=True),
    _seed("5610", "Sundry Expenses", "EXPENSE", "5020", "OVERHEAD"),
    _seed("5700", "Finance Costs", "EXPENSE", "5000", "FINANCE", is_header=True, is_system=True),
    _seed("5720", "Bank Charges", "EXPENSE", "5700", "FINANCE", is_system=True),
    _seed("5710", "Interest Payable", "EXPENSE", "5700", "FINANCE", is_system=True),
    _seed("5730", "Exchange Differences", "EXPENSE", "5700", "FINANCE", is_system=True),
    _seed("5735", "Unrealised Exchange Differences", "EXPENSE", "5700", "FINANCE", is_system=True),
    _seed("5800", "Taxation", "EXPENSE", "5000", "TAX", is_header=True, is_system=True),
    _seed("5810", "Corporation Tax", "EXPENSE", "5800", "TAX"),
    _seed("5900", "Suspense", "EXPENSE", "5000", "OVERHEAD", is_header=True, is_system=True),
    _seed("5910", "Suspense Account", "EXPENSE", "5900", "OVERHEAD"),
)

# Back-compatible view of the system subset (code, name, type, is_control),
# kept for callers/tests written against the pre-112 flat seed.
SYSTEM_ACCOUNTS: tuple[tuple[str, str, str, bool], ...] = tuple(
    (seed.code, seed.name, seed.account_type, seed.is_control)
    for seed in CHART_SEED
    if seed.is_system and not seed.is_header
)

SEED_VAT_CODES: tuple[tuple[str, str, str], ...] = (
    ("STANDARD", "Standard", "standard"),
    ("REDUCED", "Reduced", "reduced"),
    ("ZERO", "Zero", "zero"),
    ("EXEMPT", "Exempt", "exempt"),
    ("OUTSIDE", "Outside Scope", "outside-scope"),
)

_ACCOUNT_SORT_COLUMNS: dict[str, Any] = {
    "code": Account.code,
    "name": Account.name,
    "account_type": Account.account_type,
    "created_at": Account.created_at,
}
_ACCOUNT_FILTER_FIELDS = frozenset(
    {
        "code",
        "name",
        "is_active",
        "account_type",
        "is_header",
        "is_control",
        "is_system",
        "parent_id",
        "report_category",
    }
)
_JOURNAL_SORT_COLUMNS: dict[str, Any] = {
    "journal_number": JournalEntry.journal_number,
    "document_date": JournalEntry.document_date,
    "accounting_date": JournalEntry.accounting_date,
    "created_at": JournalEntry.created_at,
}
_JOURNAL_FILTER_FIELDS = frozenset({"status", "is_closing", "source_type"})
_PERIOD_SORT_COLUMNS: dict[str, Any] = {
    "start_date": AccountingPeriod.start_date,
    "end_date": AccountingPeriod.end_date,
    "period_number": AccountingPeriod.period_number,
}
_VAT_SORT_COLUMNS: dict[str, Any] = {
    "code": VatCode.code,
    "name": VatCode.name,
    "category": VatCode.category,
    "created_at": VatCode.created_at,
}
_VAT_FILTER_FIELDS = frozenset({"code", "name", "is_active", "category", "applies_to"})


class _Unset:
    """Sentinel distinguishing an omitted PATCH field from an explicit null."""

    def __repr__(self) -> str:
        return "UNSET"


UNSET = _Unset()


def _normalise_code(value: str, *, field: str, max_length: int = 20) -> str:
    code = value.strip().upper()
    if not code:
        raise UnprocessableError(f"{field} must not be blank.", details={"field": field})
    if len(code) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return code


def _check_code_immutable(current: str, provided: str | None, *, label: str) -> None:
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


def _flush(session: Session, message: str, *, field: str = "code") -> None:
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise ConflictError(message, details={"field": field}) from exc


def _decimal_places(value: Decimal) -> int:
    exponent = value.as_tuple().exponent
    return -exponent if isinstance(exponent, int) and exponent < 0 else 0


def _amount(value: Decimal | int | str, *, field: str, max_places: int) -> Decimal:
    try:
        amount = as_decimal(value)
    except (MoneyError, InvalidOperation) as exc:
        raise UnprocessableError(f"{field}: {exc}", details={"field": field}) from exc
    if _decimal_places(amount) > max_places:
        raise UnprocessableError(
            f"{field} must have at most {max_places} decimal places.",
            details={"field": field},
        )
    if amount < 0:
        raise UnprocessableError(f"{field} must not be negative.", details={"field": field})
    return amount


def _actor_parts(
    session: Session, actor: str | ActorContext, actor_user_id: uuid.UUID | None
) -> tuple[str, uuid.UUID | None]:
    if isinstance(actor, ActorContext):
        return actor.login, actor_user_id or actor.user_id
    login = actor.strip()
    if actor_user_id is not None:
        return login, actor_user_id
    user = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one_or_none()
    if user is not None:
        user_id: uuid.UUID | None = user.id
    else:
        user_id = None
    return login, user_id


def seed_ledger_defaults(session: Session) -> None:
    """Insert the seeded system accounts, VAT codes and settings row if absent.

    The migration seeds the same rows in SQL; this helper is the test-fixture
    mirror after a truncate. It takes no audit side effects of its own.
    """

    # Insert-missing-only (issue 112): a code already held by any account —
    # system or user-created — is never overwritten. Existing system
    # accounts are reparented only where their parent is still empty, and
    # backfilled with a report category only where one is unset.
    seeded_by_code: dict[str, Account] = {}
    for seed in CHART_SEED:
        existing = session.execute(
            select(Account).where(Account.code == seed.code)
        ).scalar_one_or_none()
        if existing is not None:
            seeded_by_code[seed.code] = existing
            if seed.parent_code is not None and existing.parent_id is None:
                parent = seeded_by_code.get(seed.parent_code)
                if parent is not None and existing.is_system:
                    existing.parent_id = parent.id
            if (
                existing.is_system
                and existing.report_category is None
                and seed.report_category is not None
            ):
                existing.report_category = seed.report_category
            continue
        parent_id = None
        if seed.parent_code is not None:
            parent = seeded_by_code.get(seed.parent_code)
            parent_id = parent.id if parent is not None else None
        account = Account(
            code=seed.code,
            name=seed.name,
            account_type=seed.account_type,
            parent_id=parent_id,
            is_header=seed.is_header,
            is_control=seed.is_control,
            is_system=seed.is_system,
            is_active=True,
            report_category=seed.report_category,
            created_by="system",
            updated_by="system",
        )
        session.add(account)
        session.flush()
        seeded_by_code[seed.code] = account
    for code, name, category in SEED_VAT_CODES:
        existing_code = session.execute(
            select(VatCode).where(VatCode.code == code)
        ).scalar_one_or_none()
        if existing_code is None:
            session.add(
                VatCode(
                    code=code,
                    name=name,
                    category=category,
                    output_account_id=None,
                    input_account_id=None,
                    is_active=True,
                    created_by="system",
                    updated_by="system",
                )
            )
    if session.get(CompanyAccountingSetting, 1) is None:
        session.add(
            CompanyAccountingSetting(
                id=1,
                fiscal_year_start_month=4,
                ap_cutoff_days=5,
                default_fulfilment_method_id=STANDARD_FULFILMENT_METHOD_ID,
                created_by="system",
                updated_by="system",
            )
        )
    # GENERIC company-default determination rules + GRNI/year-end settings
    # accounts (GLD-04, GLD-07); migration 0019 seeds the same rows in SQL.
    seed_determination_defaults(session)
    session.flush()


# ---------------------------------------------------------------------------
# Accounts (R2R-01, R2R-02)
# ---------------------------------------------------------------------------

# Normal-balance sides per account type (ACCOUNT_TYPES in models.py):
# ASSET and EXPENSE are debit-normal (balance = Dr - Cr); LIABILITY, EQUITY
# and REVENUE are credit-normal (balance = Cr - Dr). A balance on the
# opposite side of normal is returned signed-negative, never clamped.
_DEBIT_NORMAL_ACCOUNT_TYPES = frozenset({"ASSET", "EXPENSE"})
_CREDIT_NORMAL_ACCOUNT_TYPES = frozenset({"LIABILITY", "EQUITY", "REVENUE"})


def _normal_side(account_type: str) -> Literal["DEBIT", "CREDIT"]:
    if account_type in _DEBIT_NORMAL_ACCOUNT_TYPES:
        return "DEBIT"
    if account_type in _CREDIT_NORMAL_ACCOUNT_TYPES:
        return "CREDIT"
    raise UnprocessableError(
        "account_type is not a recognised account type.", details={"field": "account_type"}
    )


def _normal_balance(account_type: str, total_debit: Decimal, total_credit: Decimal) -> Decimal:
    """Signed balance expressed on the account type's normal side."""
    if _normal_side(account_type) == "DEBIT":
        return total_debit - total_credit
    return total_credit - total_debit


# Balance/history inclusion rule: every journal status in JOURNAL_STATUSES
# (POSTED and REVERSED) counts; there is no draft journal state anywhere in
# the ledger (journals post at entry). Reversal does not delete or net the
# original entry: JournalPostingService.reverse() marks the original
# REVERSED and inserts the mirror image as a new POSTED entry linked via
# reverses_id / reversed_by_id, so counting both statuses nets a reversed
# posting to zero while both entries stay visible for audit -- the same
# pair FiscalCalendarService.close_fiscal_year aggregates. Closing
# entries (is_closing=True, status POSTED) are real postings and are
# included too; no is_closing filter is applied.
_BALANCE_INCLUDED_STATUSES: tuple[str, ...] = JOURNAL_STATUSES


@dataclass(frozen=True)
class AccountBalanceResult:
    """Current balance of one account (or header subtree) as at a date."""

    account: Account
    as_at: date
    normal_side: Literal["DEBIT", "CREDIT"]
    total_debit: Decimal
    total_credit: Decimal
    balance: Decimal


@dataclass(frozen=True)
class AccountMovementRow:
    """One journal line in an account's movement history, with running balance."""

    journal_line_id: uuid.UUID
    line_number: int
    account_id: uuid.UUID
    account_code: str
    account_name: str
    accounting_date: date
    document_date: date
    journal_id: uuid.UUID
    journal_number: str | None
    journal_description: str | None
    journal_status: str
    is_closing: bool
    source_type: str | None
    source_id: str | None
    reverses_id: uuid.UUID | None
    reversed_by_id: uuid.UUID | None
    description: str | None
    debit: Decimal
    credit: Decimal
    running_balance: Decimal
    dimensions: list[JournalLineDimension]


@dataclass(frozen=True)
class AccountMovementsResult:
    """A paged slice of movement history plus its header totals."""

    account: Account
    normal_side: Literal["DEBIT", "CREDIT"]
    from_date: date | None
    to_date: date | None
    opening_balance: Decimal
    closing_balance: Decimal
    total_debit: Decimal
    total_credit: Decimal
    rows: list[AccountMovementRow]
    total: int


class AccountService:
    """Chart of accounts; system accounts cannot be re-typed or deactivated."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, account_id: uuid.UUID) -> Account:
        account = self._session.get(Account, account_id)
        if account is None:
            raise NotFoundError("Account not found.")
        return account

    def get_by_code(self, code: str) -> Account | None:
        return self._session.execute(
            select(Account).where(Account.code == code.strip().upper())
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        account_type: str | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[Account], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(or_(Account.code.ilike(pattern), Account.name.ilike(pattern)))
        if is_active is not None:
            filters.append(Account.is_active.is_(is_active))
        if account_type:
            normalised = account_type.strip().upper()
            if normalised not in ACCOUNT_TYPES:
                raise UnprocessableError(
                    "account_type is not a recognised account type.",
                    details={"field": "account_type"},
                )
            filters.append(Account.account_type == normalised)
        for field, value in parse_filter_terms(filter, _ACCOUNT_FILTER_FIELDS):
            if field == "code":
                filters.append(Account.code == _normalise_code(value, field="code"))
            elif field == "name":
                filters.append(Account.name == value.strip())
            elif field == "account_type":
                filters.append(Account.account_type == value.strip().upper())
            elif field == "parent_id":
                filters.append(Account.parent_id == parse_uuid(value, field="parent_id"))
            elif field == "report_category":
                filters.append(Account.report_category == value.strip().upper())
            elif field in {"is_active", "is_header", "is_control", "is_system"}:
                column = getattr(Account, field)
                filters.append(column.is_(parse_bool(value, field=field)))
        total = self._session.execute(
            select(func.count()).select_from(Account).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _ACCOUNT_SORT_COLUMNS, default=[Account.code.asc()])
        accounts = (
            self._session.execute(
                select(Account)
                .where(*filters)
                .order_by(*ordering, Account.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(accounts), int(total)

    # -- balance and movement history (read-only) ---------------------------

    def get_balance(self, account_id: uuid.UUID, as_at: date | None = None) -> AccountBalanceResult:
        """Balance as at ``as_at`` (default today) on the normal side.

        Sums journal lines over the included statuses (see
        ``_BALANCE_INCLUDED_STATUSES``) for the account itself and, for a
        header account, every descendant in its ``parent_id`` subtree.
        """
        account = self.get(account_id)
        resolved_as_at = as_at or date.today()
        total_debit, total_credit = self._ledger_totals(
            self._balance_account_ids(account), on_or_before=resolved_as_at
        )
        return AccountBalanceResult(
            account=account,
            as_at=resolved_as_at,
            normal_side=_normal_side(account.account_type),
            total_debit=total_debit,
            total_credit=total_credit,
            balance=_normal_balance(account.account_type, total_debit, total_credit),
        )

    def list_movements(
        self,
        account_id: uuid.UUID,
        *,
        from_date: date | None = None,
        to_date: date | None = None,
        offset: int,
        limit: int,
    ) -> AccountMovementsResult:
        """Movement history ordered by accounting date, journal number, line.

        ``opening_balance`` is the normal-side balance before ``from_date``
        (zero when no ``from_date`` is given); each row's running balance
        starts from it, so filtered ranges and later pages stay correct.
        ``closing_balance`` is the balance after the whole requested range,
        independent of which page is returned.
        """
        if from_date is not None and to_date is not None and from_date > to_date:
            raise UnprocessableError(
                "from_date must be on or before to_date.", details={"field": "from_date"}
            )
        account = self.get(account_id)
        account_ids = self._balance_account_ids(account)
        if from_date is None:
            opening_balance = Decimal("0")
        else:
            opening_debit, opening_credit = self._ledger_totals(account_ids, before=from_date)
            opening_balance = _normal_balance(account.account_type, opening_debit, opening_credit)

        filters: list[Any] = [
            JournalLine.account_id.in_(account_ids),
            JournalEntry.status.in_(_BALANCE_INCLUDED_STATUSES),
        ]
        if from_date is not None:
            filters.append(JournalEntry.accounting_date >= from_date)
        if to_date is not None:
            filters.append(JournalEntry.accounting_date <= to_date)
        # The full in-range set is materialised (not merely the page) so
        # running balances and header totals are exact for any page.
        pairs = list(
            self._session.execute(
                select(JournalLine, JournalEntry)
                .join(JournalEntry, JournalLine.journal_entry_id == JournalEntry.id)
                .where(*filters)
                .order_by(
                    JournalEntry.accounting_date.asc(),
                    JournalEntry.journal_number.asc(),
                    JournalLine.line_number.asc(),
                    JournalEntry.id.asc(),
                    JournalLine.id.asc(),
                )
            ).all()
        )
        running = opening_balance
        total_debit = Decimal("0")
        total_credit = Decimal("0")
        with_running: list[tuple[JournalLine, JournalEntry, Decimal]] = []
        for line, entry in pairs:
            total_debit += line.debit
            total_credit += line.credit
            running += _normal_balance(account.account_type, line.debit, line.credit)
            with_running.append((line, entry, running))
        closing_balance = running

        paged = with_running[offset : offset + limit]
        dimensions_by_line: dict[uuid.UUID, list[JournalLineDimension]] = {}
        if paged:
            dimension_rows = (
                self._session.execute(
                    select(JournalLineDimension)
                    .where(
                        JournalLineDimension.journal_line_id.in_(
                            [line.id for line, _entry, _run in paged]
                        )
                    )
                    .order_by(
                        JournalLineDimension.journal_line_id,
                        JournalLineDimension.dimension_code,
                    )
                )
                .scalars()
                .all()
            )
            for dimension_row in dimension_rows:
                dimensions_by_line.setdefault(dimension_row.journal_line_id, []).append(
                    dimension_row
                )

        rows = [
            AccountMovementRow(
                journal_line_id=line.id,
                line_number=line.line_number,
                account_id=line.account_id,
                account_code=line.account_code,
                account_name=line.account_name,
                accounting_date=entry.accounting_date,
                document_date=entry.document_date,
                journal_id=entry.id,
                journal_number=entry.journal_number,
                journal_description=entry.description,
                journal_status=entry.status,
                is_closing=entry.is_closing,
                source_type=entry.source_type,
                source_id=entry.source_id,
                reverses_id=entry.reverses_id,
                reversed_by_id=entry.reversed_by_id,
                description=line.description,
                debit=line.debit,
                credit=line.credit,
                running_balance=running_balance,
                dimensions=dimensions_by_line.get(line.id, []),
            )
            for line, entry, running_balance in paged
        ]
        return AccountMovementsResult(
            account=account,
            normal_side=_normal_side(account.account_type),
            from_date=from_date,
            to_date=to_date,
            opening_balance=opening_balance,
            closing_balance=closing_balance,
            total_debit=total_debit,
            total_credit=total_credit,
            rows=rows,
            total=len(with_running),
        )

    def _balance_account_ids(self, account: Account) -> builtins.list[uuid.UUID]:
        """The account's own id, plus all descendants for a header account."""
        if not account.is_header:
            return [account.id]
        subtree = select(Account.id.label("id")).where(Account.id == account.id).cte(recursive=True)
        descendants = select(Account.id).join(subtree, Account.parent_id == subtree.c.id)
        subtree = subtree.union_all(descendants)
        return list(self._session.execute(select(subtree.c.id)).scalars().all())

    def _ledger_totals(
        self,
        account_ids: builtins.list[uuid.UUID],
        *,
        before: date | None = None,
        on_or_after: date | None = None,
        on_or_before: date | None = None,
    ) -> tuple[Decimal, Decimal]:
        """Debit/credit totals over the included statuses within date bounds."""
        filters: list[Any] = [
            JournalLine.account_id.in_(account_ids),
            JournalEntry.status.in_(_BALANCE_INCLUDED_STATUSES),
        ]
        if before is not None:
            filters.append(JournalEntry.accounting_date < before)
        if on_or_after is not None:
            filters.append(JournalEntry.accounting_date >= on_or_after)
        if on_or_before is not None:
            filters.append(JournalEntry.accounting_date <= on_or_before)
        debit_sum, credit_sum = self._session.execute(
            select(
                func.coalesce(func.sum(JournalLine.debit), Decimal("0")),
                func.coalesce(func.sum(JournalLine.credit), Decimal("0")),
            )
            .join(JournalEntry, JournalLine.journal_entry_id == JournalEntry.id)
            .where(*filters)
        ).one()
        return Decimal(str(debit_sum)), Decimal(str(credit_sum))

    def create(
        self,
        *,
        actor: str,
        code: str,
        name: str,
        account_type: str,
        description: str | None = None,
        parent_id: uuid.UUID | None = None,
        is_header: bool = False,
        is_control: bool = False,
        is_active: bool = True,
        report_category: str | None = None,
        request_id: str | None = None,
    ) -> Account:
        normalised = _normalise_code(code, field="code")
        clean_name = _text(name, field="name", max_length=100)
        clean_description = _optional_text(description, field="description", max_length=500)
        clean_type = self._validate_type(account_type)
        clean_category = self._validate_report_category(report_category, clean_type)
        self._require_parent(parent_id, exclude_id=None, account_type=clean_type)
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"Account code {normalised!r} already exists.", details={"field": "code"}
            )
        account = Account(
            code=normalised,
            name=clean_name,
            description=clean_description,
            account_type=clean_type,
            parent_id=parent_id,
            is_header=is_header,
            is_control=is_control,
            is_system=False,
            is_active=is_active,
            report_category=clean_category,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(account)
        _flush(self._session, "Account code already exists.")
        self._audit.record(
            actor=actor,
            action="finance.account_created",
            entity_type="account",
            entity_id=str(account.id),
            after=self._snapshot(account),
            request_id=request_id,
        )
        self._session.flush()
        return account

    def update(
        self,
        *,
        actor: str,
        account_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        description: str | _Unset | None = UNSET,
        account_type: str | None = None,
        parent_id: uuid.UUID | _Unset | None = UNSET,
        is_header: bool | None = None,
        is_control: bool | None = None,
        is_active: bool | None = None,
        report_category: str | _Unset | None = UNSET,
        request_id: str | None = None,
    ) -> Account:
        account = self.get(account_id)
        before = self._snapshot(account)
        _check_code_immutable(account.code, code, label="Account")
        if account.is_system:
            if account_type is not None and account_type.strip().upper() != account.account_type:
                raise UnprocessableError(
                    "System account type cannot be changed.", details={"field": "account_type"}
                )
            if is_active is not None and is_active != account.is_active:
                raise UnprocessableError(
                    "System account cannot be deactivated.", details={"field": "is_active"}
                )
            if is_header is not None and is_header != account.is_header:
                raise UnprocessableError(
                    "System account flags cannot be changed.", details={"field": "is_header"}
                )
            if is_control is not None and is_control != account.is_control:
                raise UnprocessableError(
                    "System account flags cannot be changed.", details={"field": "is_control"}
                )
        if name is not None:
            account.name = _text(name, field="name", max_length=100)
        if not isinstance(description, _Unset):
            account.description = _optional_text(description, field="description", max_length=500)
        effective_type = (
            self._validate_type(account_type) if account_type is not None else account.account_type
        )
        effective_parent_id = account.parent_id if isinstance(parent_id, _Unset) else parent_id
        if account_type is not None or not isinstance(parent_id, _Unset):
            self._require_parent(
                effective_parent_id, exclude_id=account.id, account_type=effective_type
            )
        # Retyping or un-headering an account that already has children
        # would strand them under a mismatched or non-header parent.
        effective_is_header = account.is_header if is_header is None else is_header
        has_children = (
            self._session.execute(
                select(Account.id).where(Account.parent_id == account.id).limit(1)
            ).scalar_one_or_none()
            is not None
        )
        if has_children and effective_type != account.account_type:
            raise UnprocessableError(
                "Account type cannot be changed while other accounts use it as their parent.",
                details={"field": "account_type"},
            )
        if has_children and not effective_is_header:
            raise UnprocessableError(
                "Header flag cannot be turned off while other accounts use it as their parent.",
                details={"field": "is_header"},
            )
        if account_type is not None:
            account.account_type = effective_type
        if not isinstance(parent_id, _Unset):
            account.parent_id = parent_id
        if not isinstance(report_category, _Unset):
            account.report_category = self._validate_report_category(
                report_category, effective_type
            )
        if is_header is not None:
            account.is_header = is_header
        if is_control is not None:
            account.is_control = is_control
        if is_active is not None:
            account.is_active = is_active
        account.version += 1
        account.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.account_updated",
            entity_type="account",
            entity_id=str(account.id),
            before=before,
            after=self._snapshot(account),
            request_id=request_id,
        )
        self._session.flush()
        return account

    def delete(self, *, actor: str, account_id: uuid.UUID, request_id: str | None = None) -> None:
        """Hard-delete an unused, non-system account (user requirement).

        System accounts can never be deleted (R2R-01). Any journal line
        (including closing-journal lines), child account or VAT-code account
        reference also blocks the delete with a 409, so an account that
        transactions or structure depend on cannot disappear.
        """

        account = self.get(account_id)
        if account.is_system:
            raise ConflictError(
                "System accounts cannot be deleted.",
                details={"field": "is_system", "reason": "system_account"},
            )
        if (
            self._session.execute(
                select(JournalLine.id).where(JournalLine.account_id == account_id).limit(1)
            ).scalar_one_or_none()
            is not None
        ):
            raise ConflictError(
                "Account cannot be deleted because journal lines reference it.",
                details={"field": "account_id", "reason": "journal_lines_exist"},
            )
        if (
            self._session.execute(
                select(Account.id).where(Account.parent_id == account_id).limit(1)
            ).scalar_one_or_none()
            is not None
        ):
            raise ConflictError(
                "Account cannot be deleted because other accounts use it as their parent.",
                details={"field": "parent_id", "reason": "child_accounts_exist"},
            )
        if (
            self._session.execute(
                select(VatCode.id)
                .where(
                    or_(
                        VatCode.output_account_id == account_id,
                        VatCode.input_account_id == account_id,
                    )
                )
                .limit(1)
            ).scalar_one_or_none()
            is not None
        ):
            raise ConflictError(
                "Account cannot be deleted because a VAT code references it.",
                details={"field": "account_id", "reason": "vat_code_reference"},
            )
        before = self._snapshot(account)
        self._session.delete(account)
        try:
            self._session.flush()
        except IntegrityError as exc:
            self._session.rollback()
            raise ConflictError(
                "Account cannot be deleted because other records reference it.",
                details={"field": "account_id", "reason": "referenced"},
            ) from exc
        self._audit.record(
            actor=actor,
            action="finance.account_deleted",
            entity_type="account",
            entity_id=str(account_id),
            before=before,
            request_id=request_id,
        )
        self._session.flush()

    def _require_parent(
        self,
        parent_id: uuid.UUID | None,
        *,
        exclude_id: uuid.UUID | None,
        account_type: str,
    ) -> None:
        """Parent must be a header of the same account type (issue 112).

        Reparenting also rejects cycles: walking up from the proposed
        parent must never come back to the account being saved.
        """
        if parent_id is None:
            return
        if exclude_id is not None and parent_id == exclude_id:
            raise UnprocessableError(
                "An account cannot be its own parent.", details={"field": "parent_id"}
            )
        parent = self._session.get(Account, parent_id)
        if parent is None:
            raise UnprocessableError(
                "Parent account does not exist.", details={"field": "parent_id"}
            )
        if not parent.is_header:
            raise UnprocessableError(
                "Parent account must be a header account.", details={"field": "parent_id"}
            )
        if parent.account_type != account_type:
            raise UnprocessableError(
                "Parent account must have the same account type as the account.",
                details={"field": "parent_id"},
            )
        if exclude_id is not None:
            seen: set[uuid.UUID] = set()
            cursor: Account | None = parent
            while cursor is not None:
                if cursor.id == exclude_id:
                    raise UnprocessableError(
                        "Parent account would create a cycle in the chart.",
                        details={"field": "parent_id"},
                    )
                if cursor.id in seen:  # pre-existing cycle elsewhere: stop walking
                    break
                seen.add(cursor.id)
                cursor = (
                    self._session.get(Account, cursor.parent_id)
                    if cursor.parent_id is not None
                    else None
                )

    @staticmethod
    def _validate_report_category(
        report_category: str | None, account_type: str | None = None
    ) -> str | None:
        if report_category is None:
            return None
        normalised = report_category.strip().upper()
        if normalised not in REPORT_CATEGORIES:
            raise UnprocessableError(
                "report_category is not a recognised report category.",
                details={"field": "report_category"},
            )
        if account_type is not None:
            allowed_types: dict[str, frozenset[str]] = {
                "FIXED_ASSET": frozenset({"ASSET"}),
                "CURRENT_ASSET": frozenset({"ASSET"}),
                "CURRENT_LIABILITY": frozenset({"LIABILITY"}),
                "LONG_TERM_LIABILITY": frozenset({"LIABILITY"}),
                "EQUITY": frozenset({"EQUITY"}),
                "TURNOVER": frozenset({"REVENUE"}),
                "COST_OF_SALES": frozenset({"EXPENSE"}),
                "OVERHEAD": frozenset({"EXPENSE"}),
                # FINANCE carries expense-side finance costs and the
                # revenue-side bank interest received account (4160).
                "FINANCE": frozenset({"EXPENSE", "REVENUE"}),
                "TAX": frozenset({"EXPENSE"}),
            }
            if account_type not in allowed_types[normalised]:
                raise UnprocessableError(
                    "report_category does not fit the account type.",
                    details={"field": "report_category"},
                )
        return normalised

    @staticmethod
    def _validate_type(account_type: str) -> str:
        normalised = account_type.strip().upper()
        if normalised not in ACCOUNT_TYPES:
            raise UnprocessableError(
                "account_type is not a recognised account type.", details={"field": "account_type"}
            )
        return normalised

    @staticmethod
    def _snapshot(account: Account) -> dict[str, object]:
        return {
            "code": account.code,
            "name": account.name,
            "description": account.description,
            "account_type": account.account_type,
            "parent_id": account.parent_id,
            "is_header": account.is_header,
            "is_control": account.is_control,
            "is_system": account.is_system,
            "is_active": account.is_active,
            "report_category": account.report_category,
            "version": account.version,
        }


# ---------------------------------------------------------------------------
# Fiscal calendar (R2R-50..54, R2R-59)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ResolvedAccountingDate:
    """The outcome of cutoff resolution for one posting family."""

    accounting_date: date
    period: AccountingPeriod
    is_late: bool


def _add_months(first_of_month: date, months: int) -> date:
    month_index = first_of_month.month - 1 + months
    year = first_of_month.year + month_index // 12
    month = month_index % 12 + 1
    return date(year, month, 1)


def _fiscal_year_containing(day: date, start_month: int) -> tuple[date, date]:
    start = date(day.year, start_month, 1)
    if day < start:
        start = date(day.year - 1, start_month, 1)
    end = _add_months(start, 12) - timedelta(days=1)
    return start, end


def _fiscal_year_name(start: date, end: date) -> str:
    if start.month == 1:
        return str(start.year)
    return f"{start.year}/{str(end.year)[2:]}"


@dataclass(frozen=True)
class _ClosingLine:
    account: Account
    debit: Decimal
    credit: Decimal
    description: str


def _insert_journal(
    session: Session,
    *,
    journal_number: str,
    document_date: date,
    accounting_date: date,
    description: str | None,
    status: str,
    is_closing: bool,
    closing_fiscal_year_id: uuid.UUID | None,
    reverses_id: uuid.UUID | None,
    source_type: str | None,
    source_id: str | None,
    created_by_id: uuid.UUID | None,
    line_rows: list[tuple[Account, Decimal, Decimal, str | None]],
    determination_rule_id: uuid.UUID | None = None,
    determination_trace: object | None = None,
) -> JournalEntry:
    entry = JournalEntry(
        journal_number=journal_number,
        document_date=document_date,
        accounting_date=accounting_date,
        description=description,
        status=status,
        is_closing=is_closing,
        closing_fiscal_year_id=closing_fiscal_year_id,
        reverses_id=reverses_id,
        reversed_by_id=None,
        source_type=source_type,
        source_id=source_id,
        determination_rule_id=determination_rule_id,
        determination_trace=determination_trace,
        created_by=created_by_id,
    )
    session.add(entry)
    session.flush()
    for number, (account, debit, credit, line_description) in enumerate(line_rows, start=1):
        session.add(
            JournalLine(
                journal_entry_id=entry.id,
                line_number=number,
                account_id=account.id,
                debit=debit,
                credit=credit,
                description=line_description,
            )
        )
    session.flush()
    entry.lines = list(entry.lines)
    return entry


class FiscalCalendarService:
    """Fiscal years, periods, cutoff resolution and the year-end close."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- settings -----------------------------------------------------------

    def get_settings_row(self) -> CompanyAccountingSetting:
        row = self._session.get(CompanyAccountingSetting, 1)
        if row is None:
            row = CompanyAccountingSetting(
                id=1,
                fiscal_year_start_month=4,
                ap_cutoff_days=5,
                default_fulfilment_method_id=STANDARD_FULFILMENT_METHOD_ID,
                created_by="system",
                updated_by="system",
            )
            self._session.add(row)
            self._session.flush()
        return row

    def get_settings(self) -> CompanyAccountingSetting:
        return self.get_settings_row()

    def update_settings(
        self,
        *,
        actor: str,
        fiscal_year_start_month: int | None = None,
        ap_cutoff_days: int | None = None,
        grni_account_id: uuid.UUID | _Unset | None = UNSET,
        vat_clearing_account_id: uuid.UUID | _Unset | None = UNSET,
        year_end_clearing_account_id: uuid.UUID | _Unset | None = UNSET,
        payment_run_sun: str | _Unset | None = UNSET,
        originating_sort_code: str | _Unset | None = UNSET,
        originating_account_number: str | _Unset | None = UNSET,
        over_receipt_tolerance_percent: Decimal | None = None,
        over_receipt_tolerance_quantity: Decimal | None = None,
        invoice_price_tolerance_percent: Decimal | None = None,
        sales_leadtime_days: int | None = None,
        request_id: str | None = None,
    ) -> CompanyAccountingSetting:
        row = self.get_settings_row()
        before = {
            "fiscal_year_start_month": row.fiscal_year_start_month,
            "ap_cutoff_days": row.ap_cutoff_days,
            "grni_account_id": row.grni_account_id,
            "vat_clearing_account_id": row.vat_clearing_account_id,
            "year_end_clearing_account_id": row.year_end_clearing_account_id,
            "payment_run_sun": row.payment_run_sun,
            "originating_sort_code": row.originating_sort_code,
            "originating_account_number": row.originating_account_number,
            "over_receipt_tolerance_percent": str(row.over_receipt_tolerance_percent),
            "over_receipt_tolerance_quantity": str(row.over_receipt_tolerance_quantity),
            "invoice_price_tolerance_percent": str(row.invoice_price_tolerance_percent),
            "sales_leadtime_days": row.sales_leadtime_days,
            "version": row.version,
        }
        if fiscal_year_start_month is not None:
            if not 1 <= fiscal_year_start_month <= 12:
                raise UnprocessableError(
                    "fiscal_year_start_month must be between 1 and 12.",
                    details={"field": "fiscal_year_start_month"},
                )
            row.fiscal_year_start_month = fiscal_year_start_month
        if ap_cutoff_days is not None:
            if ap_cutoff_days < 0:
                raise UnprocessableError(
                    "ap_cutoff_days must not be negative.", details={"field": "ap_cutoff_days"}
                )
            row.ap_cutoff_days = ap_cutoff_days
        # Company-level determination accounts (GLD-06, GLD-07) and payment-run
        # origin details (X-35). UNSET leaves the stored value; explicit null
        # clears it. Accounts are validated against their role metadata.
        if not isinstance(grni_account_id, _Unset):
            row.grni_account_id = self._validate_setting_account(grni_account_id, "GRNI")
        if not isinstance(vat_clearing_account_id, _Unset):
            row.vat_clearing_account_id = self._validate_setting_account(
                vat_clearing_account_id, "VAT_CLEARING"
            )
        if not isinstance(year_end_clearing_account_id, _Unset):
            row.year_end_clearing_account_id = self._validate_setting_account(
                year_end_clearing_account_id, "YEAR_END_CLEARING"
            )
        if not isinstance(payment_run_sun, _Unset):
            row.payment_run_sun = _optional_text(
                payment_run_sun, field="payment_run_sun", max_length=10
            )
        if not isinstance(originating_sort_code, _Unset):
            row.originating_sort_code = _optional_text(
                originating_sort_code, field="originating_sort_code", max_length=20
            )
        if not isinstance(originating_account_number, _Unset):
            row.originating_account_number = _optional_text(
                originating_account_number,
                field="originating_account_number",
                max_length=30,
            )
        # Goods-receipt over-receipt tolerance (P2P-11, ADR-0034). ``None``
        # leaves the stored value; zero means no tolerance beyond the ordered
        # quantity (any excess raises a discrepancy, but still posts).
        if over_receipt_tolerance_percent is not None:
            if over_receipt_tolerance_percent < 0:
                raise UnprocessableError(
                    "over_receipt_tolerance_percent must not be negative.",
                    details={"field": "over_receipt_tolerance_percent"},
                )
            row.over_receipt_tolerance_percent = over_receipt_tolerance_percent
        if over_receipt_tolerance_quantity is not None:
            if over_receipt_tolerance_quantity < 0:
                raise UnprocessableError(
                    "over_receipt_tolerance_quantity must not be negative.",
                    details={"field": "over_receipt_tolerance_quantity"},
                )
            row.over_receipt_tolerance_quantity = over_receipt_tolerance_quantity
        # Purchase-invoice price-match tolerance (R2R-24, feature 11). ``None``
        # leaves the stored value; zero means any price difference is flagged.
        if invoice_price_tolerance_percent is not None:
            if invoice_price_tolerance_percent < 0:
                raise UnprocessableError(
                    "invoice_price_tolerance_percent must not be negative.",
                    details={"field": "invoice_price_tolerance_percent"},
                )
            row.invoice_price_tolerance_percent = invoice_price_tolerance_percent
        # Sales required-date default (O2C-04). ``None`` leaves the stored value.
        if sales_leadtime_days is not None:
            if sales_leadtime_days < 0:
                raise UnprocessableError(
                    "sales_leadtime_days must not be negative.",
                    details={"field": "sales_leadtime_days"},
                )
            row.sales_leadtime_days = sales_leadtime_days
        row.version += 1
        row.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.accounting_settings_updated",
            entity_type="company_accounting_setting",
            entity_id=str(row.id),
            before=before,
            after={
                "fiscal_year_start_month": row.fiscal_year_start_month,
                "ap_cutoff_days": row.ap_cutoff_days,
                "grni_account_id": row.grni_account_id,
                "vat_clearing_account_id": row.vat_clearing_account_id,
                "year_end_clearing_account_id": row.year_end_clearing_account_id,
                "payment_run_sun": row.payment_run_sun,
                "originating_sort_code": row.originating_sort_code,
                "originating_account_number": row.originating_account_number,
                "over_receipt_tolerance_percent": str(row.over_receipt_tolerance_percent),
                "over_receipt_tolerance_quantity": str(row.over_receipt_tolerance_quantity),
                "invoice_price_tolerance_percent": str(row.invoice_price_tolerance_percent),
                "sales_leadtime_days": row.sales_leadtime_days,
                "version": row.version,
            },
            request_id=request_id,
        )
        self._session.flush()
        return row

    def set_default_fulfilment_method(
        self,
        *,
        actor: str,
        method_id: uuid.UUID,
        request_id: str | None = None,
    ) -> CompanyAccountingSetting:
        """Point new sales orders at this company default method (FFM-01)."""

        from app.domains.sales.fulfilment_methods.models import FulfilmentMethod

        method = self._session.get(FulfilmentMethod, method_id)
        if method is None:
            raise UnprocessableError(
                "Fulfilment method does not exist.", details={"field": "fulfilment_method_id"}
            )
        if not method.is_active:
            raise UnprocessableError(
                f"Fulfilment method {method.code!r} is inactive and cannot be the company default.",
                details={
                    "field": "fulfilment_method_id",
                    "reason": "inactive_fulfilment_method",
                },
            )
        row = self.get_settings_row()
        before = {
            "default_fulfilment_method_id": row.default_fulfilment_method_id,
            "version": row.version,
        }
        row.default_fulfilment_method_id = method_id
        row.version += 1
        row.updated_by = actor
        self._audit.record(
            actor=actor,
            action="sales.fulfilment_method_default_changed",
            entity_type="company_accounting_setting",
            entity_id=str(row.id),
            before=before,
            after={
                "default_fulfilment_method_id": row.default_fulfilment_method_id,
                "version": row.version,
            },
            request_id=request_id,
        )
        self._session.flush()
        return row

    def _validate_setting_account(
        self, account_id: uuid.UUID | None, role: str
    ) -> uuid.UUID | None:
        """Validate a company-setting account against its determination role."""
        if account_id is None:
            return None
        account = self._session.get(Account, account_id)
        field_name = {
            "GRNI": "grni_account_id",
            "VAT_CLEARING": "vat_clearing_account_id",
            "YEAR_END_CLEARING": "year_end_clearing_account_id",
        }[role]
        if account is None:
            raise UnprocessableError(
                "The setting account does not exist.", details={"field": field_name}
            )
        if not account.is_active:
            raise UnprocessableError(
                f"Account {account.code!r} is inactive and cannot be used for role {role}.",
                details={"field": field_name},
            )
        if account.is_header:
            raise UnprocessableError(
                f"Account {account.code!r} is a header account and cannot be used for role {role}.",
                details={"field": field_name},
            )
        metadata = ROLE_METADATA[role]
        if account.account_type not in metadata.account_types:
            raise UnprocessableError(
                f"Account {account.code!r} has type {account.account_type}, which is not "
                f"allowed for role {role}.",
                details={"field": field_name},
            )
        if account.is_control != metadata.requires_control:
            expected = "a control" if metadata.requires_control else "a non-control"
            raise UnprocessableError(
                f"Account {account.code!r} must be {expected} account for role {role}.",
                details={"field": field_name},
            )
        return account_id

    # -- period lookup ------------------------------------------------------

    def period_containing(self, day: date) -> AccountingPeriod | None:
        return self._session.execute(
            select(AccountingPeriod)
            .where(AccountingPeriod.start_date <= day, AccountingPeriod.end_date >= day)
            .order_by(AccountingPeriod.start_date)
        ).scalar_one_or_none()

    def _current_open_period(self, today: date) -> AccountingPeriod:
        period = self.period_containing(today)
        if period is None or period.status != "OPEN":
            raise UnprocessableError(
                "There is no current open accounting period for this date.",
                details={"field": "accounting_date"},
            )
        return period

    def resolve_accounting_date(
        self, family: str, document_date: date, today: date | None = None
    ) -> ResolvedAccountingDate:
        """Resolve the accounting date/period/is_late for one posting family.

        Families: ``AR`` (period end is the cutoff; later is rejected),
        ``AP`` (accepted until the period's AP cutoff, then it moves to the
        current open period flagged late) and ``CASH_GL`` (period containing
        the date must exist and be open).
        """

        resolved_today = today or date.today()
        normalised = family.strip().upper()
        if normalised in {"CASH", "GL"}:
            normalised = "CASH_GL"
        if normalised not in {"AR", "AP", "CASH_GL"}:
            raise UnprocessableError(
                f"Unknown document family {family!r}.", details={"field": "family"}
            )
        period = self.period_containing(document_date)
        if period is None:
            raise UnprocessableError(
                "No accounting period exists for this document date.",
                details={"field": "document_date"},
            )
        if normalised == "AR":
            if resolved_today > period.end_date or period.status != "OPEN":
                raise UnprocessableError(
                    "The AR cutoff for this period has passed; "
                    "the document is rejected from this period.",
                    details={"field": "document_date", "period_id": str(period.id)},
                )
            return ResolvedAccountingDate(
                accounting_date=document_date, period=period, is_late=False
            )
        if normalised == "AP":
            if resolved_today <= period.ap_cutoff_date and period.status == "OPEN":
                return ResolvedAccountingDate(
                    accounting_date=document_date, period=period, is_late=False
                )
            current = self._current_open_period(resolved_today)
            return ResolvedAccountingDate(
                accounting_date=resolved_today, period=current, is_late=True
            )
        # CASH_GL
        if period.status != "OPEN":
            raise UnprocessableError(
                "The accounting period for this date is closed.",
                details={"field": "accounting_date", "period_id": str(period.id)},
            )
        return ResolvedAccountingDate(accounting_date=document_date, period=period, is_late=False)

    # -- generation ---------------------------------------------------------

    def generate_fiscal_year(
        self,
        start_month: int | None = None,
        *,
        actor: str = "system",
        today: date | None = None,
        request_id: str | None = None,
    ) -> FiscalYear:
        settings = self.get_settings_row()
        month = start_month if start_month is not None else settings.fiscal_year_start_month
        if not 1 <= month <= 12:
            raise UnprocessableError(
                "start_month must be between 1 and 12.", details={"field": "start_month"}
            )
        latest = self._session.execute(
            select(FiscalYear).order_by(FiscalYear.end_date.desc()).limit(1)
        ).scalar_one_or_none()
        if latest is not None:
            start = latest.end_date + timedelta(days=1)
            if start_month is not None and start_month != start.month:
                raise UnprocessableError(
                    "start_month must match the next sequential fiscal year.",
                    details={"field": "start_month"},
                )
            month = start.month
        else:
            start, _end = _fiscal_year_containing(today or date.today(), month)
        end = _add_months(start, 12) - timedelta(days=1)
        overlap = self._session.execute(
            select(FiscalYear).where(FiscalYear.start_date <= end, FiscalYear.end_date >= start)
        ).scalar_one_or_none()
        if overlap is not None:
            raise UnprocessableError(
                "The generated fiscal year overlaps an existing fiscal year.",
                details={"field": "start_date"},
            )
        fiscal_year = FiscalYear(
            name=_fiscal_year_name(start, end),
            start_month=month,
            start_date=start,
            end_date=end,
            status="OPEN",
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(fiscal_year)
        self._session.flush()
        for number in range(1, 13):
            period_start = _add_months(start, number - 1)
            period_end = _add_months(start, number) - timedelta(days=1)
            self._session.add(
                AccountingPeriod(
                    fiscal_year_id=fiscal_year.id,
                    period_number=number,
                    start_date=period_start,
                    end_date=period_end,
                    status="OPEN",
                    ar_cutoff_date=period_end,
                    ap_cutoff_date=period_end + timedelta(days=settings.ap_cutoff_days),
                    created_by=actor,
                    updated_by=actor,
                )
            )
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="finance.fiscal_year_generated",
            entity_type="fiscal_year",
            entity_id=str(fiscal_year.id),
            after={
                "name": fiscal_year.name,
                "start_month": fiscal_year.start_month,
                "start_date": fiscal_year.start_date,
                "end_date": fiscal_year.end_date,
                "status": fiscal_year.status,
            },
            request_id=request_id,
        )
        self._session.flush()
        return fiscal_year

    # -- reads --------------------------------------------------------------

    def get_fiscal_year(self, fiscal_year_id: uuid.UUID) -> FiscalYear:
        year = self._session.get(FiscalYear, fiscal_year_id)
        if year is None:
            raise NotFoundError("Fiscal year not found.")
        return year

    def get_period(self, period_id: uuid.UUID) -> AccountingPeriod:
        period = self._session.get(AccountingPeriod, period_id)
        if period is None:
            raise NotFoundError("Accounting period not found.")
        return period

    def list_fiscal_years(
        self, *, offset: int, limit: int, sort: str | None = None
    ) -> tuple[list[FiscalYear], int]:
        total = self._session.execute(select(func.count()).select_from(FiscalYear)).scalar_one()
        ordering = parse_sort(
            sort,
            {"start_date": FiscalYear.start_date, "end_date": FiscalYear.end_date},
            default=[FiscalYear.start_date.asc()],
        )
        years = (
            self._session.execute(
                select(FiscalYear).order_by(*ordering, FiscalYear.id).offset(offset).limit(limit)
            )
            .scalars()
            .all()
        )
        return list(years), int(total)

    def list_periods(
        self,
        *,
        offset: int,
        limit: int,
        status: str | None = None,
        fiscal_year_id: uuid.UUID | None = None,
        sort: str | None = None,
    ) -> tuple[list[AccountingPeriod], int]:
        filters: list[Any] = []
        if status:
            filters.append(AccountingPeriod.status == status.strip().upper())
        if fiscal_year_id is not None:
            filters.append(AccountingPeriod.fiscal_year_id == fiscal_year_id)
        total = self._session.execute(
            select(func.count()).select_from(AccountingPeriod).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort, _PERIOD_SORT_COLUMNS, default=[AccountingPeriod.start_date.asc()]
        )
        periods = (
            self._session.execute(
                select(AccountingPeriod)
                .where(*filters)
                .order_by(*ordering, AccountingPeriod.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(periods), int(total)

    # -- close / reopen periods --------------------------------------------

    def close_period(
        self,
        *,
        actor: str,
        period_id: uuid.UUID,
        today: date | None = None,
        request_id: str | None = None,
    ) -> AccountingPeriod:
        period = self.get_period(period_id)
        if period.status == "CLOSED":
            raise UnprocessableError(
                "The accounting period is already closed.", details={"field": "status"}
            )
        earlier_open = self._session.execute(
            select(AccountingPeriod.id)
            .where(
                AccountingPeriod.fiscal_year_id == period.fiscal_year_id,
                AccountingPeriod.period_number < period.period_number,
                AccountingPeriod.status == "OPEN",
            )
            .limit(1)
        ).scalar_one_or_none()
        if earlier_open is not None:
            raise UnprocessableError(
                "Periods close in order; an earlier period is still open.",
                details={"field": "period_number"},
            )
        resolved_today = today or date.today()
        if resolved_today <= period.ap_cutoff_date:
            raise UnprocessableError(
                "A period cannot close before its AP cutoff date.",
                details={"field": "ap_cutoff_date"},
            )
        before = {"status": period.status}
        period.status = "CLOSED"
        period.closed_by = actor
        period.closed_at = datetime.now(UTC)
        period.version += 1
        period.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.period_closed",
            entity_type="accounting_period",
            entity_id=str(period.id),
            before=before,
            after={"status": period.status, "period_number": period.period_number},
            request_id=request_id,
        )
        self._session.flush()
        return period

    def reopen_period(
        self,
        *,
        actor: str,
        period_id: uuid.UUID,
        reason: str,
        request_id: str | None = None,
    ) -> AccountingPeriod:
        clean_reason = _text(reason, field="reason", max_length=255)
        period = self.get_period(period_id)
        if period.status == "OPEN":
            raise UnprocessableError(
                "The accounting period is already open.", details={"field": "status"}
            )
        fiscal_year = self.get_fiscal_year(period.fiscal_year_id)
        if fiscal_year.status == "CLOSED":
            raise UnprocessableError(
                "A period in a closed fiscal year cannot be reopened.",
                details={"field": "fiscal_year_id"},
            )
        before = {"status": period.status}
        period.status = "OPEN"
        period.reopened_by = actor
        period.reopened_at = datetime.now(UTC)
        period.reopen_reason = clean_reason
        period.version += 1
        period.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.period_reopened",
            entity_type="accounting_period",
            entity_id=str(period.id),
            before=before,
            after={"status": period.status, "period_number": period.period_number},
            reason=clean_reason,
            request_id=request_id,
        )
        self._session.flush()
        return period

    # -- year-end close ------------------------------------------------------

    def get_closing_journal(self, fiscal_year_id: uuid.UUID) -> JournalEntry | None:
        return self._session.execute(
            select(JournalEntry).where(
                JournalEntry.closing_fiscal_year_id == fiscal_year_id,
                JournalEntry.is_closing.is_(True),
            )
        ).scalar_one_or_none()

    def close_fiscal_year(
        self,
        actor: str | ActorContext,
        fiscal_year_id: uuid.UUID,
        *,
        today: date | None = None,
        request_id: str | None = None,
        actor_user_id: uuid.UUID | None = None,
    ) -> FiscalYear:
        """User-initiated, idempotent year-end close (R2R-59).

        Zeroes REVENUE/EXPENSE accounts through Year-End Clearing (3900) and
        moves the net profit/loss to Retained Earnings (3200) in one flagged
        closing journal posted into the final (closed) period. A retry on a
        CLOSED year returns the year unchanged; the single closing journal
        remains reachable via :meth:`get_closing_journal`.
        """

        fiscal_year = self.get_fiscal_year(fiscal_year_id)
        if fiscal_year.status == "CLOSED":
            return fiscal_year
        login, user_id = _actor_parts(self._session, actor, actor_user_id)
        periods = list(
            self._session.execute(
                select(AccountingPeriod)
                .where(AccountingPeriod.fiscal_year_id == fiscal_year.id)
                .order_by(AccountingPeriod.period_number)
            )
            .scalars()
            .all()
        )
        if len(periods) != 12 or any(period.status != "CLOSED" for period in periods):
            raise UnprocessableError(
                "Fiscal-year close requires all 12 periods to be closed.",
                details={"field": "status"},
            )
        account_service = AccountService(self._session)
        clearing = account_service.get_by_code("3900")
        retained = account_service.get_by_code("3200")
        if clearing is None or retained is None:
            raise UnprocessableError(
                "Year-End Clearing and Retained Earnings accounts must exist.",
                details={"field": "closing_account"},
            )
        # Net debit per P&L account over the year, closing entries excluded.
        rows = self._session.execute(
            select(
                JournalLine.account_id, func.sum(JournalLine.debit), func.sum(JournalLine.credit)
            )
            .join(JournalEntry, JournalLine.journal_entry_id == JournalEntry.id)
            .where(
                JournalEntry.accounting_date >= fiscal_year.start_date,
                JournalEntry.accounting_date <= fiscal_year.end_date,
                JournalEntry.is_closing.is_(False),
                JournalEntry.status.in_(("POSTED", "REVERSED")),
            )
            .group_by(JournalLine.account_id)
        ).all()
        closing_lines: list[_ClosingLine] = []
        total_net_debit = Decimal("0")
        for account_id, debit_sum, credit_sum in rows:
            account = self._session.get(Account, account_id)
            if account is None or account.is_header:
                continue
            if account.account_type not in {"REVENUE", "EXPENSE"}:
                continue
            net_debit = Decimal(str(debit_sum or 0)) - Decimal(str(credit_sum or 0))
            if net_debit == 0:
                continue
            total_net_debit += net_debit
            if net_debit > 0:
                closing_lines.append(
                    _ClosingLine(account, Decimal("0"), net_debit, "Year-end close")
                )
                closing_lines.append(
                    _ClosingLine(clearing, net_debit, Decimal("0"), "Year-end close")
                )
            else:
                closing_lines.append(
                    _ClosingLine(account, -net_debit, Decimal("0"), "Year-end close")
                )
                closing_lines.append(
                    _ClosingLine(clearing, Decimal("0"), -net_debit, "Year-end close")
                )
        profit = -total_net_debit
        if profit > 0 and closing_lines:
            closing_lines.append(_ClosingLine(clearing, profit, Decimal("0"), "Year-end close"))
            closing_lines.append(_ClosingLine(retained, Decimal("0"), profit, "Year-end close"))
        elif profit < 0 and closing_lines:
            closing_lines.append(_ClosingLine(clearing, Decimal("0"), -profit, "Year-end close"))
            closing_lines.append(_ClosingLine(retained, -profit, Decimal("0"), "Year-end close"))

        final_period = periods[-1]
        closing_entry: JournalEntry | None = None
        if closing_lines:
            journal_number = DocumentNumberService(self._session).next_number(
                "JOURNAL", final_period.end_date
            )
            closing_entry = _insert_journal(
                self._session,
                journal_number=journal_number,
                document_date=final_period.end_date,
                accounting_date=final_period.end_date,
                description=(
                    f"Year-end close {fiscal_year.name or fiscal_year.start_date.isoformat()}"
                ),
                status="POSTED",
                is_closing=True,
                closing_fiscal_year_id=fiscal_year.id,
                reverses_id=None,
                source_type=None,
                source_id=None,
                created_by_id=user_id,
                line_rows=[
                    (line.account, line.debit, line.credit, line.description)
                    for line in closing_lines
                ],
            )
            self._audit.record(
                actor=login,
                action="finance.year_end_closing_journal_posted",
                entity_type="journal_entry",
                entity_id=str(closing_entry.id),
                after={
                    "journal_number": closing_entry.journal_number,
                    "closing_fiscal_year_id": str(fiscal_year.id),
                    "total_debit": str(closing_entry.total_debit),
                    "total_credit": str(closing_entry.total_credit),
                },
                request_id=request_id,
                privileged=True,
            )
            self._outbox.add(
                event_type="YearEndRolloverPosted",
                aggregate_type="journal_entry",
                aggregate_id=str(closing_entry.id),
                payload={
                    "journal_number": closing_entry.journal_number,
                    "closing_fiscal_year_id": str(fiscal_year.id),
                },
                deduplication_key=f"year-end:{fiscal_year.id}",
            )
        before_status = fiscal_year.status
        fiscal_year.status = "CLOSED"
        fiscal_year.closed_by = login
        fiscal_year.closed_at = datetime.now(UTC)
        fiscal_year.version += 1
        fiscal_year.updated_by = login
        self._audit.record(
            actor=login,
            action="finance.fiscal_year_closed",
            entity_type="fiscal_year",
            entity_id=str(fiscal_year.id),
            before={"status": before_status},
            after={"status": fiscal_year.status},
            request_id=request_id,
            privileged=True,
        )
        self._outbox.add(
            event_type="FiscalYearClosed",
            aggregate_type="fiscal_year",
            aggregate_id=str(fiscal_year.id),
            payload={"status": fiscal_year.status},
            deduplication_key=f"fiscal-year-closed:{fiscal_year.id}",
        )
        next_start = fiscal_year.end_date + timedelta(days=1)
        next_exists = self._session.execute(
            select(FiscalYear.id).where(FiscalYear.start_date == next_start)
        ).scalar_one_or_none()
        if next_exists is None:
            self.generate_fiscal_year(
                start_month=fiscal_year.start_month,
                actor=login,
                today=today,
                request_id=request_id,
            )
        self._session.flush()
        return fiscal_year


# Spec step 6 names this command FiscalYearService.close(); it is the same
# calendar write path, exposed under that name for later features.
class FiscalYearService(FiscalCalendarService):
    """Alias of the fiscal-calendar service for the year-end close command."""

    def close(
        self,
        actor: str | ActorContext,
        fiscal_year_id: uuid.UUID,
        *,
        today: date | None = None,
        request_id: str | None = None,
        actor_user_id: uuid.UUID | None = None,
    ) -> FiscalYear:
        return self.close_fiscal_year(
            actor, fiscal_year_id, today=today, request_id=request_id, actor_user_id=actor_user_id
        )


# ---------------------------------------------------------------------------
# Journals (R2R-04..08, R2R-65)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class _ValidatedLine:
    account: Account
    debit: Decimal
    credit: Decimal
    description: str | None
    # Unvalidated explicit dimension map (feature 06D); validated and
    # required-default-filled in JournalPostingService.post before insert.
    raw_dimensions: Any = None


def _line_field(line: Any, name: str) -> Any:
    if isinstance(line, Mapping):
        mapping: Mapping[str, Any] = line
        return mapping.get(name)
    return getattr(line, name, None)


def _source_parts(source: Any) -> tuple[str, str] | None:
    if source is None:
        return None
    if isinstance(source, Mapping):
        mapping2: Mapping[str, Any] = source
        source_type = mapping2.get("source_type")
        source_id = mapping2.get("source_id")
    elif isinstance(source, (tuple, list)) and len(source) == 2:
        source_type, source_id = source[0], source[1]
    else:
        source_type = getattr(source, "source_type", None)
        source_id = getattr(source, "source_id", None)
    if source_type is None and source_id is None:
        return None
    if source_type is None or source_id is None:
        raise UnprocessableError(
            "source_type and source_id must be supplied together.",
            details={"field": "source"},
        )
    return str(source_type).strip(), str(source_id).strip()


class JournalPostingService:
    """The only journal write path: post, reverse and CSV import."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)
        self._calendar = FiscalCalendarService(session)

    def get(self, entry_id: uuid.UUID) -> JournalEntry:
        entry = self._session.execute(
            select(JournalEntry).where(JournalEntry.id == entry_id).options()
        ).scalar_one_or_none()
        if entry is None:
            raise NotFoundError("Journal entry not found.")
        # Touch lines so they load inside the caller's session.
        _ = list(entry.lines)
        return entry

    def get_by_source(self, source_type: str, source_id: str) -> JournalEntry | None:
        return self._session.execute(
            select(JournalEntry).where(
                JournalEntry.source_type == source_type,
                JournalEntry.source_id == source_id,
            )
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        status: str | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[JournalEntry], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(
                    JournalEntry.journal_number.ilike(pattern),
                    JournalEntry.description.ilike(pattern),
                )
            )
        if status:
            filters.append(JournalEntry.status == status.strip().upper())
        for field, value in parse_filter_terms(filter, _JOURNAL_FILTER_FIELDS):
            if field == "status":
                filters.append(JournalEntry.status == value.strip().upper())
            elif field == "is_closing":
                filters.append(JournalEntry.is_closing.is_(parse_bool(value, field=field)))
            elif field == "source_type":
                filters.append(JournalEntry.source_type == value.strip())
        total = self._session.execute(
            select(func.count()).select_from(JournalEntry).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _JOURNAL_SORT_COLUMNS, default=[JournalEntry.created_at.desc()])
        entries = (
            self._session.execute(
                select(JournalEntry)
                .where(*filters)
                .order_by(*ordering, JournalEntry.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(entries), int(total)

    def post(
        self,
        actor: str | ActorContext,
        lines: Iterable[Any],
        document_date: date,
        description: str | None = None,
        accounting_date: date | None = None,
        source: Any = None,
        *,
        today: date | None = None,
        request_id: str | None = None,
        actor_user_id: uuid.UUID | None = None,
        allow_control: bool = False,
        allow_system: bool = False,
        determination: ResolvedAccount | None = None,
    ) -> JournalEntry:
        """Post a balanced journal at entry (R2R-04..08).

        Manual postings resolve through the CASH_GL family: the accounting
        date (or the document date when none is given) must fall in an open
        period. Control accounts are refused here; only subledgers post to
        them (``allow_control`` is the internal subledger seam). System
        accounts are refused on the manual path too (R2R-86); only a
        privileged internal caller passes ``allow_system``. The year-end
        close and journal reversal write through ``_insert_journal``
        directly and never pass this validation. Re-posting a source event
        returns the existing journal (R2R-07).
        """

        source_parts = _source_parts(source)
        if source_parts is not None:
            existing = self.get_by_source(source_parts[0], source_parts[1])
            if existing is not None:
                return existing
        login, user_id = _actor_parts(self._session, actor, actor_user_id)
        effective_date = accounting_date or document_date
        resolved = self._calendar.resolve_accounting_date(
            "CASH_GL", effective_date, today=today or date.today()
        )
        validated = self._validate_lines(
            lines, allow_control=allow_control, allow_system=allow_system
        )
        # Feature 06D (DIM-03, DIM-05): validate the explicit dimension maps
        # and fill gaps for applicable dimensions from their dimension
        # defaults (source DEFAULT) before anything is inserted. A still
        # missing applicable dimension never blocks posting — it is simply
        # not captured on that line.
        resolved_dimensions = self._resolve_line_dimensions(validated)
        journal_number = DocumentNumberService(self._session).next_number("JOURNAL", document_date)
        entry = _insert_journal(
            self._session,
            journal_number=journal_number,
            document_date=document_date,
            accounting_date=resolved.accounting_date,
            description=_optional_text(description, field="description", max_length=255),
            status="POSTED",
            is_closing=False,
            closing_fiscal_year_id=None,
            reverses_id=None,
            source_type=source_parts[0] if source_parts else None,
            source_id=source_parts[1] if source_parts else None,
            created_by_id=user_id,
            line_rows=[
                (line.account, line.debit, line.credit, line.description) for line in validated
            ],
            # GLD-09: stamp the resolved rule + trace; later rule changes
            # never rewrite this stored snapshot. Manual postings pass no
            # determination and stay unchanged.
            determination_rule_id=(
                determination.rule.id
                if determination is not None and determination.rule is not None
                else None
            ),
            determination_trace=(
                json_safe(determination.trace) if determination is not None else None
            ),
        )
        # Snapshot the resolved dimension map onto the posted lines (DIM-05);
        # explicit values carry source LINE, required-default fills DEFAULT.
        for journal_line, line_dimensions in zip(entry.lines, resolved_dimensions, strict=True):
            for dimension, value, source in line_dimensions:
                # Assign through the relationship (not the raw FK) so the
                # already-loaded lines collection stays in sync for the
                # response serialisation in the same session.
                self._session.add(
                    JournalLineDimension(
                        journal_line=journal_line,
                        dimension_id=dimension.id,
                        value_id=value.id,
                        dimension_code=dimension.code,
                        value_code=value.code,
                        source=source,
                    )
                )
        self._session.flush()
        self._audit.record(
            actor=login,
            action="finance.journal_posted",
            entity_type="journal_entry",
            entity_id=str(entry.id),
            after={
                "journal_number": entry.journal_number,
                "status": entry.status,
                "total_debit": str(entry.total_debit),
                "total_credit": str(entry.total_credit),
                "source_type": entry.source_type,
                "source_id": entry.source_id,
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type="JournalPosted",
            aggregate_type="journal_entry",
            aggregate_id=str(entry.id),
            payload={"journal_number": entry.journal_number},
            deduplication_key=f"journal:{entry.journal_number}",
        )
        self._session.flush()
        return entry

    def reverse(
        self,
        actor: str | ActorContext,
        entry_id: uuid.UUID,
        accounting_date: date | None = None,
        description: str | None = None,
        *,
        today: date | None = None,
        request_id: str | None = None,
        actor_user_id: uuid.UUID | None = None,
        from_scheduled_reversal: bool = False,
    ) -> JournalEntry:
        """Post the linked mirror of a posted journal (R2R-06).

        A manual reversal also cancels any pending scheduled reversal for
        the original journal (R2R-58); the scheduler passes
        ``from_scheduled_reversal`` when it posts that reversal itself, so
        the row can move straight to ``POSTED``.
        """

        original = self.get(entry_id)
        if original.is_closing:
            # Coordinator decision: closing entries are never reversed here;
            # the year-end close is corrected only by reopening the year.
            raise UnprocessableError(
                "A closing journal entry cannot be reversed.", details={"field": "is_closing"}
            )
        if original.status != "POSTED" or original.reversed_by_id is not None:
            raise UnprocessableError(
                "This journal entry has already been reversed.", details={"field": "status"}
            )
        login, user_id = _actor_parts(self._session, actor, actor_user_id)
        resolved_today = today or date.today()
        effective_date = accounting_date or resolved_today
        resolved = self._calendar.resolve_accounting_date(
            "CASH_GL", effective_date, today=resolved_today
        )
        journal_number = DocumentNumberService(self._session).next_number("JOURNAL", effective_date)
        reversal_description = _optional_text(description, field="description", max_length=255) or (
            f"Reversal of {original.journal_number}"
        )
        entry = _insert_journal(
            self._session,
            journal_number=journal_number,
            document_date=effective_date,
            accounting_date=resolved.accounting_date,
            description=reversal_description,
            status="POSTED",
            is_closing=False,
            closing_fiscal_year_id=None,
            reverses_id=original.id,
            source_type=None,
            source_id=None,
            created_by_id=user_id,
            line_rows=[
                (line.account, line.credit, line.debit, line.description)
                for line in list(original.lines)
            ],
        )
        # Feature 06D (DIM-02): the reversal carries copies of the original
        # captured dimensions, source included, so the posted history of
        # both entries stays analysable and immutable.
        for new_line, old_line in zip(entry.lines, list(original.lines), strict=True):
            for old_dimension in list(old_line.dimensions):
                self._session.add(
                    JournalLineDimension(
                        journal_line=new_line,
                        dimension_id=old_dimension.dimension_id,
                        value_id=old_dimension.value_id,
                        dimension_code=old_dimension.dimension_code,
                        value_code=old_dimension.value_code,
                        source=old_dimension.source,
                    )
                )
        self._session.flush()
        original.status = "REVERSED"
        original.reversed_by_id = entry.id
        original.version += 1
        self._audit.record(
            actor=login,
            action="finance.journal_reversed",
            entity_type="journal_entry",
            entity_id=str(entry.id),
            after={
                "journal_number": entry.journal_number,
                "reverses_id": str(original.id),
                "status": entry.status,
            },
            request_id=request_id,
        )
        self._audit.record(
            actor=login,
            action="finance.journal_marked_reversed",
            entity_type="journal_entry",
            entity_id=str(original.id),
            before={"status": "POSTED"},
            after={"status": "REVERSED", "reversed_by_id": str(entry.id)},
            request_id=request_id,
        )
        if not from_scheduled_reversal:
            pending_reversals = list(
                self._session.execute(
                    select(ScheduledReversal)
                    .where(
                        ScheduledReversal.original_journal_id == original.id,
                        ScheduledReversal.status.in_(("SCHEDULED", "EXCEPTION")),
                    )
                    .with_for_update()
                )
                .scalars()
                .all()
            )
            for pending in pending_reversals:
                before_status = pending.status
                pending.status = "CANCELLED"
                pending.cancelled_reason = "ORIGINAL_REVERSED"
                pending.version += 1
                pending.updated_by = login
                self._audit.record(
                    actor=login,
                    action="finance.scheduled_reversal_cancelled",
                    entity_type="scheduled_reversal",
                    entity_id=str(pending.id),
                    before={"status": before_status},
                    after={
                        "status": "CANCELLED",
                        "cancelled_reason": "ORIGINAL_REVERSED",
                        "reversed_by_journal_id": str(entry.id),
                    },
                    reason="ORIGINAL_REVERSED",
                    request_id=request_id,
                )
        self._outbox.add(
            event_type="JournalReversed",
            aggregate_type="journal_entry",
            aggregate_id=str(entry.id),
            payload={
                "journal_number": entry.journal_number,
                "reverses_id": str(original.id),
            },
            deduplication_key=f"journal-reversal:{original.id}",
        )
        self._session.flush()
        return entry

    def import_csv(
        self,
        actor: str | ActorContext,
        content: bytes | str,
        *,
        today: date | None = None,
        request_id: str | None = None,
        actor_user_id: uuid.UUID | None = None,
    ) -> JournalEntry:
        """Validate a whole CSV file and post it as one journal (R2R-65)."""

        document = CsvReader().read(content)
        errors: list[dict[str, object]] = [error.as_dict() for error in document.errors]
        required = ("account_code", "debit", "credit")
        allowed = {"account_code", "debit", "credit", "description", "dimension"}
        for column in required:
            if column not in document.headers:
                errors.append(
                    ImportRowError(
                        row=1, column=column, message=f"Missing required column {column!r}."
                    ).as_dict()
                )
        for column in document.headers:
            if column not in allowed:
                errors.append(
                    ImportRowError(
                        row=1, column=column, message=f"Unknown column {column!r}."
                    ).as_dict()
                )
        if errors:
            raise UnprocessableError(
                "Journal import failed validation.",
                details={"rows": errors, "errors": errors},
            )
        account_service = AccountService(self._session)
        seen_codes: dict[str, Account | None] = {}
        dimension_cache: dict[str, Dimension | None] = {}
        value_cache: dict[tuple[uuid.UUID, str], DimensionValue | None] = {}
        parsed_lines: list[dict[str, Any]] = []
        total_debit = Decimal("0")
        total_credit = Decimal("0")
        for row in document.rows:
            row_number = row.row_number
            # Feature 06D: the optional ``dimension`` column carries
            # ``CODE=VALUE`` pairs separated by ``;`` (e.g. ``DEPT=OPS;PROJ=X1``).
            line_dimensions, dimension_errors = self._csv_dimensions(
                row.values.get("dimension", ""),
                row_number=row_number,
                dimension_cache=dimension_cache,
                value_cache=value_cache,
            )
            errors.extend(dimension_errors)
            code_raw = row.values.get("account_code", "")
            account: Account | None = None
            if not code_raw:
                errors.append(
                    ImportRowError(
                        row=row_number, column="account_code", message="account_code is required."
                    ).as_dict()
                )
            else:
                key = code_raw.strip().upper()
                if key not in seen_codes:
                    seen_codes[key] = account_service.get_by_code(key)
                account = seen_codes[key]
                if account is None:
                    errors.append(
                        ImportRowError(
                            row=row_number,
                            column="account_code",
                            message=f"Account {code_raw!r} does not exist.",
                            value=code_raw,
                        ).as_dict()
                    )
                elif not account.is_active:
                    errors.append(
                        ImportRowError(
                            row=row_number,
                            column="account_code",
                            message=f"Account {code_raw!r} is inactive.",
                            value=code_raw,
                        ).as_dict()
                    )
                elif account.is_header:
                    errors.append(
                        ImportRowError(
                            row=row_number,
                            column="account_code",
                            message=(
                                f"Account {code_raw!r} is a header account and cannot be posted to."
                            ),
                            value=code_raw,
                        ).as_dict()
                    )
                elif account.is_control:
                    errors.append(
                        ImportRowError(
                            row=row_number,
                            column="account_code",
                            message=(
                                f"Account {code_raw!r} is a control account "
                                "and can only be posted by its subledger."
                            ),
                            value=code_raw,
                        ).as_dict()
                    )
                elif account.is_system:
                    errors.append(
                        ImportRowError(
                            row=row_number,
                            column="account_code",
                            message=(
                                f"Account {code_raw!r} is a system account "
                                "and cannot be posted to manually (R2R-86)."
                            ),
                            value=code_raw,
                        ).as_dict()
                    )
            debit, debit_error = self._csv_amount(row.values.get("debit", ""))
            credit, credit_error = self._csv_amount(row.values.get("credit", ""))
            if debit_error:
                errors.append(
                    ImportRowError(row=row_number, column="debit", message=debit_error).as_dict()
                )
            if credit_error:
                errors.append(
                    ImportRowError(row=row_number, column="credit", message=credit_error).as_dict()
                )
            if debit is None or credit is None:
                continue
            if not ((debit > 0 and credit == 0) or (credit > 0 and debit == 0)):
                errors.append(
                    ImportRowError(
                        row=row_number,
                        column="debit",
                        message="Exactly one of debit or credit must be greater than zero.",
                    ).as_dict()
                )
                continue
            total_debit += debit
            total_credit += credit
            if account is not None:
                parsed_lines.append(
                    {
                        "account_id": account.id,
                        "debit": debit,
                        "credit": credit,
                        "description": _optional_text(
                            row.values.get("description") or None,
                            field="description",
                            max_length=255,
                        ),
                        "dimensions": line_dimensions,
                    }
                )
        if len(document.rows) < 2:
            errors.append(
                ImportRowError(
                    row=1, column="", message="A journal import needs at least two lines."
                ).as_dict()
            )
        elif not errors and total_debit != total_credit:
            errors.append(
                ImportRowError(
                    row=0,
                    column="",
                    message=(
                        f"Journal does not balance: total debits {total_debit} "
                        f"do not equal total credits {total_credit}."
                    ),
                ).as_dict()
            )
        if errors:
            raise UnprocessableError(
                "Journal import failed validation.",
                details={"rows": errors, "errors": errors},
            )
        import_date = today or date.today()
        return self.post(
            actor,
            parsed_lines,
            import_date,
            "CSV journal import",
            accounting_date=import_date,
            today=import_date,
            request_id=request_id,
            actor_user_id=actor_user_id,
        )

    def _csv_dimensions(
        self,
        raw: str,
        *,
        row_number: int,
        dimension_cache: dict[str, Dimension | None],
        value_cache: dict[tuple[uuid.UUID, str], DimensionValue | None],
    ) -> tuple[builtins.list[dict[str, str]], builtins.list[dict[str, object]]]:
        """Parse one CSV ``dimension`` cell into validated dimension entries.

        Format: ``CODE=VALUE`` pairs separated by ``;`` (e.g.
        ``DEPT=OPS;PROJ=X1``); codes are case-insensitive. Unknown
        dimension/value codes, malformed pairs and duplicate dimensions are
        row errors; surviving entries are correctness-validated through
        ``DimensionValidationService.validate_map`` (inactive/cross-dimension
        failures also become row errors). Returns ``(entries, errors)``;
        entries are the canonical ``[{dimension_id, value_id}]`` list.
        """

        text = raw.strip()
        if not text:
            return [], []
        row_errors: list[dict[str, object]] = []

        def row_error(message: str) -> None:
            row_errors.append(
                ImportRowError(
                    row=row_number, column="dimension", message=message, value=text
                ).as_dict()
            )

        entries: list[dict[str, str]] = []
        seen_dimensions: set[uuid.UUID] = set()
        for pair in text.split(";"):
            pair_text = pair.strip()
            if not pair_text:
                row_error("Dimension pairs must be CODE=VALUE separated by ';'.")
                continue
            code_raw, separator, value_raw = pair_text.partition("=")
            code = code_raw.strip().upper()
            value_code = value_raw.strip().upper()
            if not separator or not code or not value_code:
                row_error(f"Dimension pair {pair_text!r} must be in CODE=VALUE form.")
                continue
            if code not in dimension_cache:
                dimension_cache[code] = self._session.execute(
                    select(Dimension).where(Dimension.code == code)
                ).scalar_one_or_none()
            dimension = dimension_cache[code]
            if dimension is None:
                row_error(f"Dimension {code!r} does not exist.")
                continue
            if dimension.id in seen_dimensions:
                row_error(f"Dimension {code!r} appears more than once on this line.")
                continue
            seen_dimensions.add(dimension.id)
            cache_key = (dimension.id, value_code)
            if cache_key not in value_cache:
                value_cache[cache_key] = self._session.execute(
                    select(DimensionValue).where(
                        DimensionValue.dimension_id == dimension.id,
                        DimensionValue.code == value_code,
                    )
                ).scalar_one_or_none()
            value = value_cache[cache_key]
            if value is None:
                row_error(f"Value {value_code!r} does not exist for dimension {code!r}.")
                continue
            entries.append({"dimension_id": str(dimension.id), "value_id": str(value.id)})
        if row_errors:
            return entries, row_errors
        try:
            pairs = DimensionValidationService(self._session).validate_map(
                entries, line_label=f"Row {row_number}"
            )
        except UnprocessableError as exc:
            row_error(str(exc.message))
            return [], row_errors
        validated = [
            {"dimension_id": str(dimension.id), "value_id": str(value.id)}
            for dimension, value in sorted(pairs, key=lambda pair: str(pair[0].id))
        ]
        return validated, []

    @staticmethod
    def _csv_amount(raw: str) -> tuple[Decimal | None, str | None]:
        text = raw.strip()
        if not text:
            return Decimal("0"), None
        try:
            value = Decimal(text)
        except InvalidOperation:
            return None, f"{text!r} is not a decimal amount."
        if not value.is_finite():
            return None, f"{text!r} is not a finite amount."
        if value < 0:
            return None, "Amounts must not be negative."
        if _decimal_places(value) > 2:
            return None, "Amounts must have at most 2 decimal places."
        return value, None

    def _resolve_line_dimensions(
        self, validated: builtins.list[_ValidatedLine]
    ) -> builtins.list[builtins.list[tuple[Dimension, DimensionValue, str]]]:
        """Validate explicit maps and fill applicable defaults (06D).

        Explicit values keep source ``LINE`` and are never overwritten, but
        an explicit ``PL_ONLY`` value on a non-P&L line rejects (422 naming
        line and dimension); ``ALL``/``NONE`` explicit values capture on any
        account type. A dimension default fills a gap only when the
        dimension applies to that line's account type (``ALL``, or
        ``PL_ONLY`` on P&L accounts). A still-missing applicable dimension
        never rejects the posting — the line simply carries no row for it.
        """

        validation = DimensionValidationService(self._session)
        dimensions_by_id: dict[uuid.UUID, Dimension] = {}
        values_by_line: builtins.list[dict[uuid.UUID, DimensionValue]] = []
        sources_by_line: builtins.list[dict[uuid.UUID, str]] = []
        for index, line in enumerate(validated, start=1):
            pairs = validation.validate_map(line.raw_dimensions, line_label=f"Line {index}")
            # DIM-03: explicit values must sit inside their dimension's
            # applicability; system-generated copies filter upstream, so
            # this rejects only genuinely misplaced manual values.
            validation.check_applicable(pairs, account_type=line.account.account_type, line=index)
            values: dict[uuid.UUID, DimensionValue] = {}
            sources: dict[uuid.UUID, str] = {}
            for dimension, value in pairs:
                dimensions_by_id[dimension.id] = dimension
                values[dimension.id] = value
                sources[dimension.id] = "LINE"
            values_by_line.append(values)
            sources_by_line.append(sources)
        for index, line in enumerate(validated):
            for dimension in validation.required_dimensions_for(line.account.account_type):
                if dimension.id in values_by_line[index] or dimension.default_value_id is None:
                    continue
                default = self._session.get(DimensionValue, dimension.default_value_id)
                if default is None or not default.is_active or default.dimension_id != dimension.id:
                    continue
                dimensions_by_id[dimension.id] = dimension
                values_by_line[index][dimension.id] = default
                sources_by_line[index][dimension.id] = "DEFAULT"
        resolved: builtins.list[builtins.list[tuple[Dimension, DimensionValue, str]]] = []
        for index, values in enumerate(values_by_line):
            resolved.append(
                [
                    (dimensions_by_id[dim_id], value, sources_by_line[index][dim_id])
                    for dim_id, value in sorted(
                        values.items(), key=lambda item: dimensions_by_id[item[0]].code
                    )
                ]
            )
        return resolved

    def _validate_lines(
        self, lines: Iterable[Any], *, allow_control: bool, allow_system: bool = False
    ) -> builtins.list[_ValidatedLine]:
        raw_lines = list(lines)
        if len(raw_lines) < 2:
            raise UnprocessableError(
                "A journal entry needs at least two lines.", details={"field": "lines"}
            )
        validated: builtins.list[_ValidatedLine] = []
        total_debit = Decimal("0")
        total_credit = Decimal("0")
        for index, raw in enumerate(raw_lines, start=1):
            account_value = _line_field(raw, "account_id")
            try:
                account_id = (
                    account_value
                    if isinstance(account_value, uuid.UUID)
                    else uuid.UUID(str(account_value))
                )
            except (TypeError, ValueError) as exc:
                raise UnprocessableError(
                    f"Line {index}: account_id is not a valid UUID.",
                    details={"field": "account_id", "line": index},
                ) from exc
            account = self._session.get(Account, account_id)
            if account is None:
                raise UnprocessableError(
                    f"Line {index}: account does not exist.",
                    details={"field": "account_id", "line": index},
                )
            if not account.is_active:
                raise UnprocessableError(
                    f"Line {index}: account {account.code!r} is inactive.",
                    details={"field": "account_id", "line": index},
                )
            if account.is_header:
                raise UnprocessableError(
                    f"Line {index}: account {account.code!r} is a header account "
                    "and cannot be posted to.",
                    details={"field": "account_id", "line": index},
                )
            if account.is_control and not allow_control:
                raise UnprocessableError(
                    f"Line {index}: account {account.code!r} is a control account "
                    "and can only be posted by its subledger.",
                    details={"field": "account_id", "line": index},
                )
            if account.is_system and not allow_system:
                raise UnprocessableError(
                    f"Line {index}: account {account.code!r} is a system account "
                    "and cannot be posted to manually (R2R-86).",
                    details={"field": "account_id", "line": index},
                )
            debit_raw = _line_field(raw, "debit")
            credit_raw = _line_field(raw, "credit")
            debit = _amount(
                Decimal("0") if debit_raw is None else debit_raw,
                field=f"line {index} debit",
                max_places=2,
            )
            credit = _amount(
                Decimal("0") if credit_raw is None else credit_raw,
                field=f"line {index} credit",
                max_places=2,
            )
            if not ((debit > 0 and credit == 0) or (credit > 0 and debit == 0)):
                raise UnprocessableError(
                    f"Line {index}: exactly one of debit or credit must be greater than zero.",
                    details={"field": "debit", "line": index},
                )
            description_value = _line_field(raw, "description")
            validated.append(
                _ValidatedLine(
                    account=account,
                    debit=debit,
                    credit=credit,
                    description=(
                        _optional_text(str(description_value), field="description", max_length=255)
                        if description_value is not None
                        else None
                    ),
                    raw_dimensions=_line_field(raw, "dimensions"),
                )
            )
            total_debit += debit
            total_credit += credit
        if total_debit != total_credit:
            raise UnprocessableError(
                "Journal does not balance: total debits must equal total credits.",
                details={
                    "field": "lines",
                    "total_debit": str(total_debit),
                    "total_credit": str(total_credit),
                },
            )
        return validated


# ---------------------------------------------------------------------------
# VAT (R2R-38, R2R-40)
# ---------------------------------------------------------------------------


class VatRateService:
    """VAT codes and their effective-dated rates."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, vat_code_id: uuid.UUID) -> VatCode:
        code = self._session.get(VatCode, vat_code_id)
        if code is None:
            raise NotFoundError("VAT code not found.")
        return code

    def get_by_code(self, code: str) -> VatCode | None:
        return self._session.execute(
            select(VatCode).where(VatCode.code == code.strip().upper())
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
    ) -> tuple[list[VatCode], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(or_(VatCode.code.ilike(pattern), VatCode.name.ilike(pattern)))
        if is_active is not None:
            filters.append(VatCode.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, _VAT_FILTER_FIELDS):
            if field == "code":
                filters.append(VatCode.code == _normalise_code(value, field="code"))
            elif field == "name":
                filters.append(VatCode.name == value.strip())
            elif field == "category":
                filters.append(VatCode.category == value.strip())
            elif field == "applies_to":
                filters.append(VatCode.applies_to == self._validate_applies_to(value))
            elif field == "is_active":
                filters.append(VatCode.is_active.is_(parse_bool(value, field="is_active")))
        total = self._session.execute(
            select(func.count()).select_from(VatCode).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _VAT_SORT_COLUMNS, default=[VatCode.code.asc()])
        codes = (
            self._session.execute(
                select(VatCode)
                .where(*filters)
                .order_by(*ordering, VatCode.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(codes), int(total)

    @staticmethod
    def _validate_category(category: str) -> str:
        cleaned = category.strip()
        if cleaned not in VAT_CATEGORIES:
            raise UnprocessableError(
                "category is not a recognised VAT category.", details={"field": "category"}
            )
        return cleaned

    @staticmethod
    def _validate_applies_to(applies_to: str) -> str:
        normalised = applies_to.strip().upper()
        if normalised not in VAT_APPLIES_TO:
            raise UnprocessableError(
                "applies_to is not a recognised VAT application.",
                details={"field": "applies_to"},
            )
        return normalised

    def _require_account(self, account_id: uuid.UUID | None, *, field: str) -> None:
        if account_id is not None and self._session.get(Account, account_id) is None:
            raise UnprocessableError("VAT account does not exist.", details={"field": field})

    def create(
        self,
        *,
        actor: str,
        code: str,
        name: str,
        category: str,
        applies_to: str = "BOTH",
        output_account_id: uuid.UUID | None = None,
        input_account_id: uuid.UUID | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> VatCode:
        normalised = _normalise_code(code, field="code")
        clean_name = _text(name, field="name", max_length=100)
        clean_category = self._validate_category(category)
        clean_applies_to = self._validate_applies_to(applies_to)
        self._require_account(output_account_id, field="output_account_id")
        self._require_account(input_account_id, field="input_account_id")
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"VAT code {normalised!r} already exists.", details={"field": "code"}
            )
        vat_code = VatCode(
            code=normalised,
            name=clean_name,
            category=clean_category,
            applies_to=clean_applies_to,
            output_account_id=output_account_id,
            input_account_id=input_account_id,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(vat_code)
        _flush(self._session, "VAT code already exists.")
        self._audit.record(
            actor=actor,
            action="finance.vat_code_created",
            entity_type="vat_code",
            entity_id=str(vat_code.id),
            after=self._snapshot(vat_code),
            request_id=request_id,
        )
        self._session.flush()
        return vat_code

    def update(
        self,
        *,
        actor: str,
        vat_code_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        category: str | None = None,
        applies_to: str | None = None,
        output_account_id: uuid.UUID | _Unset | None = UNSET,
        input_account_id: uuid.UUID | _Unset | None = UNSET,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> VatCode:
        vat_code = self.get(vat_code_id)
        before = self._snapshot(vat_code)
        _check_code_immutable(vat_code.code, code, label="VAT")
        if name is not None:
            vat_code.name = _text(name, field="name", max_length=100)
        if category is not None:
            vat_code.category = self._validate_category(category)
        if applies_to is not None:
            vat_code.applies_to = self._validate_applies_to(applies_to)
        if not isinstance(output_account_id, _Unset):
            self._require_account(output_account_id, field="output_account_id")
            vat_code.output_account_id = output_account_id
        if not isinstance(input_account_id, _Unset):
            self._require_account(input_account_id, field="input_account_id")
            vat_code.input_account_id = input_account_id
        if is_active is not None:
            vat_code.is_active = is_active
        vat_code.version += 1
        vat_code.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.vat_code_updated",
            entity_type="vat_code",
            entity_id=str(vat_code.id),
            before=before,
            after=self._snapshot(vat_code),
            request_id=request_id,
        )
        self._session.flush()
        return vat_code

    def delete_vat_code(
        self, *, actor: str, vat_code_id: uuid.UUID, request_id: str | None = None
    ) -> None:
        """Hard-delete a VAT code together with all its rates (user requirement).

        Blocked with a 409 only when a master record (product, supplier,
        customer) still defaults to the code. Rates are children of the
        code, so they are deleted first in the same transaction (FK order).
        """

        vat_code = self.get(vat_code_id)

        def _referenced(column: Any) -> bool:
            return self._session.execute(select(column).limit(1)).scalar_one_or_none() is not None

        for column, label in (
            (Product.vat_code_id == vat_code_id, "a product"),
            (Supplier.vat_code_id == vat_code_id, "a supplier"),
            (Customer.vat_code_id == vat_code_id, "a customer"),
        ):
            if _referenced(column):
                raise ConflictError(
                    f"VAT code cannot be deleted because {label} references it.",
                    details={"field": "vat_code_id", "reason": "master_data_reference"},
                )
        before = self._snapshot(vat_code)
        rates = list(
            self._session.execute(select(VatRate).where(VatRate.vat_code_id == vat_code_id))
            .scalars()
            .all()
        )
        deleted_rate_count = len(rates)
        for rate in rates:
            self._session.delete(rate)
        self._session.flush()
        self._session.delete(vat_code)
        try:
            self._session.flush()
        except IntegrityError as exc:
            self._session.rollback()
            raise ConflictError(
                "VAT code cannot be deleted because other records reference it.",
                details={"field": "vat_code_id", "reason": "referenced"},
            ) from exc
        self._audit.record(
            actor=actor,
            action="finance.vat_code_deleted",
            entity_type="vat_code",
            entity_id=str(vat_code_id),
            before=before,
            after={"deleted_rate_count": deleted_rate_count},
            request_id=request_id,
        )
        self._session.flush()

    def create_rate(
        self,
        *,
        actor: str,
        vat_code_id: uuid.UUID,
        rate_pct: Decimal | int | str,
        valid_from: date | None = None,
        valid_to: date | None = None,
        request_id: str | None = None,
    ) -> VatRate:
        vat_code = self.get(vat_code_id)
        rate = _amount(rate_pct, field="rate_pct", max_places=4)
        if valid_from is not None and valid_to is not None and valid_to < valid_from:
            raise UnprocessableError(
                "valid_to must not be before valid_from.", details={"field": "valid_to"}
            )
        vat_rate = VatRate(
            vat_code_id=vat_code.id,
            rate_pct=rate,
            valid_from=valid_from,
            valid_to=valid_to,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(vat_rate)
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="finance.vat_rate_created",
            entity_type="vat_rate",
            entity_id=str(vat_rate.id),
            after={
                "vat_code_id": str(vat_rate.vat_code_id),
                "rate_pct": str(vat_rate.rate_pct),
                "valid_from": vat_rate.valid_from,
                "valid_to": vat_rate.valid_to,
            },
            request_id=request_id,
        )
        self._session.flush()
        return vat_rate

    def rate_on(self, vat_code: VatCode | uuid.UUID | str, on_date: date) -> Decimal | None:
        """Latest rate valid on ``on_date`` (valid_from <= date, open-ended ok)."""

        code_id: uuid.UUID
        if isinstance(vat_code, VatCode):
            code_id = vat_code.id
        elif isinstance(vat_code, uuid.UUID):
            code_id = vat_code
        else:
            try:
                code_id = uuid.UUID(str(vat_code))
            except ValueError:
                found = self.get_by_code(str(vat_code))
                if found is None:
                    raise NotFoundError("VAT code not found.") from None
                code_id = found.id
        candidates = list(
            self._session.execute(
                select(VatRate).where(
                    VatRate.vat_code_id == code_id,
                    or_(VatRate.valid_from.is_(None), VatRate.valid_from <= on_date),
                    or_(VatRate.valid_to.is_(None), VatRate.valid_to >= on_date),
                )
            )
            .scalars()
            .all()
        )
        if not candidates:
            return None

        def sort_key(rate: VatRate) -> tuple[date, datetime]:
            created = rate.created_at
            stamp = created if isinstance(created, datetime) else datetime.min.replace(tzinfo=UTC)
            return (rate.valid_from or date.min, stamp)

        candidates.sort(key=sort_key, reverse=True)
        return candidates[0].rate_pct

    @staticmethod
    def _snapshot(vat_code: VatCode) -> dict[str, object]:
        return {
            "code": vat_code.code,
            "name": vat_code.name,
            "category": vat_code.category,
            "applies_to": vat_code.applies_to,
            "output_account_id": vat_code.output_account_id,
            "input_account_id": vat_code.input_account_id,
            "is_active": vat_code.is_active,
            "version": vat_code.version,
        }
