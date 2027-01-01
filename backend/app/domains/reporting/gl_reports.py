"""GL financial report services (feature 21, R2R-41/44/59, DIM-07).

Read-only reports over posted journal lines only (``POSTED``/``REVERSED``
via :class:`DimensionReportingService`): the trial balance, profit and
loss and the balance sheet. A shared tree engine renders the chart of
accounts (a header/subtotal row rolls up its own lines plus every
descendant; section totals are summed from each account's *own* lines
once — never from rolled-up header rows, so a header-flipped account's
own postings still count exactly once).

Presented amounts follow the ledger's normal-balance convention
(``ledger.service._normal_balance``): ASSET/EXPENSE are debit-normal
(Dr-Cr), LIABILITY/EQUITY/REVENUE credit-normal (Cr-Dr); an opposite-side
balance stays signed-negative.

Dimension handling (DIM-07): undimensioned (one implicit bucket), group
(every ``(account, value)`` bucket including UNASSIGNED for lines lacking
the dimension) or filter (one chosen value). Bucket totals always
reconcile to the undimensioned totals over the same lines.

Closing entries (``is_closing``) are excluded everywhere except the
trial balance when ``include_closing=True`` (the post-closing trial
balance, R2R-59); the P&L and balance sheet always exclude them.

Services never commit (and never audit): routes record the audit event
and commit afterwards so the audit row persists on a GET.
"""

from __future__ import annotations

import builtins
import uuid
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from typing import Any, Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.finance.dimensions.models import Dimension, DimensionValue
from app.domains.finance.dimensions.services import (
    AccountDimensionTotal,
    DimensionReportingService,
)
from app.domains.finance.ledger.models import Account

ZERO = Decimal("0")
_DEBIT_NORMAL = frozenset({"ASSET", "EXPENSE"})


def _normal_balance(account_type: str, total_debit: Decimal, total_credit: Decimal) -> Decimal:
    """Signed balance on the account type's normal side (mirrors the ledger)."""
    if account_type in _DEBIT_NORMAL:
        return total_debit - total_credit
    return total_credit - total_debit


def shift_year_back(day: date) -> date:
    """Same month/day one year earlier; Feb 29 lands on Feb 28."""
    try:
        return day.replace(year=day.year - 1)
    except ValueError:
        return day.replace(year=day.year - 1, day=28)


@dataclass(frozen=True)
class DimensionSelection:
    """Resolved dimension mode for one report run."""

    dimension_id: uuid.UUID | None
    dimension_mode: str | None  # "group" | "filter" | None (undimensioned)
    dimension_value_id: uuid.UUID | None
    dimension_code: str | None
    dimension_value_code: str | None
    dimension_value_name: str | None


@dataclass(frozen=True)
class DimensionBucket:
    """One dimension bucket rows/totals are labelled with."""

    dimension_value_id: uuid.UUID | None
    dimension_value_code: str | None
    dimension_value_name: str | None
    bucket_label: str | None


@dataclass(frozen=True)
class GlReportRow:
    """One rendered report row (account, section total or computed line)."""

    account_id: uuid.UUID | None
    account_code: str | None
    account_name: str
    account_type: str | None
    row_kind: str  # DETAIL | SUBTOTAL | SECTION_TOTAL | COMPUTED
    section: str | None
    depth: int
    debit: Decimal
    credit: Decimal
    amount: Decimal
    comparative_debit: Decimal | None
    comparative_credit: Decimal | None
    comparative_amount: Decimal | None
    dimension_value_id: uuid.UUID | None
    dimension_value_code: str | None
    dimension_value_name: str | None
    dimension_bucket_label: str | None


@dataclass(frozen=True)
class TrialBalanceBucketTotal:
    dimension_value_id: uuid.UUID | None
    dimension_value_code: str | None
    dimension_bucket_label: str | None
    total_debit: Decimal
    total_credit: Decimal


@dataclass(frozen=True)
class TrialBalanceTotals:
    total_debit: Decimal
    total_credit: Decimal
    per_bucket_totals: builtins.list[TrialBalanceBucketTotal] = field(default_factory=list)


@dataclass(frozen=True)
class TrialBalanceResult:
    rows: builtins.list[GlReportRow]
    totals: TrialBalanceTotals
    meta: dict[str, Any]


@dataclass(frozen=True)
class ProfitLossBucketTotal:
    dimension_value_id: uuid.UUID | None
    dimension_value_code: str | None
    dimension_bucket_label: str | None
    income_total: Decimal
    expenses_total: Decimal
    profit_for_period: Decimal
    turnover_total: Decimal
    cost_of_sales_total: Decimal
    gross_profit: Decimal
    comparative_income_total: Decimal | None
    comparative_expenses_total: Decimal | None
    comparative_profit_for_period: Decimal | None
    comparative_turnover_total: Decimal | None = None
    comparative_cost_of_sales_total: Decimal | None = None
    comparative_gross_profit: Decimal | None = None


@dataclass(frozen=True)
class ProfitLossTotals:
    income_total: Decimal
    expenses_total: Decimal
    profit_for_period: Decimal
    turnover_total: Decimal
    cost_of_sales_total: Decimal
    gross_profit: Decimal
    comparative_income_total: Decimal | None
    comparative_expenses_total: Decimal | None
    comparative_profit_for_period: Decimal | None
    comparative_turnover_total: Decimal | None = None
    comparative_cost_of_sales_total: Decimal | None = None
    comparative_gross_profit: Decimal | None = None
    per_bucket_totals: builtins.list[ProfitLossBucketTotal] = field(default_factory=list)


@dataclass(frozen=True)
class ProfitLossResult:
    rows: builtins.list[GlReportRow]
    totals: ProfitLossTotals
    meta: dict[str, Any]


@dataclass(frozen=True)
class BalanceSheetBucketTotal:
    dimension_value_id: uuid.UUID | None
    dimension_value_code: str | None
    dimension_bucket_label: str | None
    total_assets: Decimal
    total_liabilities: Decimal
    total_equity: Decimal
    profit_for_period_to_date: Decimal
    total_equity_including_profit: Decimal
    total_liabilities_and_equity: Decimal
    comparative_total_assets: Decimal | None
    comparative_total_liabilities: Decimal | None
    comparative_total_equity: Decimal | None
    comparative_profit_for_period_to_date: Decimal | None
    comparative_total_equity_including_profit: Decimal | None
    comparative_total_liabilities_and_equity: Decimal | None
    total_current_assets: Decimal = ZERO
    total_fixed_assets: Decimal = ZERO
    total_current_liabilities: Decimal = ZERO
    total_long_term_liabilities: Decimal = ZERO
    comparative_total_current_assets: Decimal | None = None
    comparative_total_fixed_assets: Decimal | None = None
    comparative_total_current_liabilities: Decimal | None = None
    comparative_total_long_term_liabilities: Decimal | None = None


@dataclass(frozen=True)
class BalanceSheetTotals:
    total_assets: Decimal
    total_liabilities: Decimal
    total_equity: Decimal
    profit_for_period_to_date: Decimal
    total_equity_including_profit: Decimal
    total_liabilities_and_equity: Decimal
    comparative_total_assets: Decimal | None
    comparative_total_liabilities: Decimal | None
    comparative_total_equity: Decimal | None
    comparative_profit_for_period_to_date: Decimal | None
    comparative_total_equity_including_profit: Decimal | None
    comparative_total_liabilities_and_equity: Decimal | None
    total_current_assets: Decimal = ZERO
    total_fixed_assets: Decimal = ZERO
    total_current_liabilities: Decimal = ZERO
    total_long_term_liabilities: Decimal = ZERO
    comparative_total_current_assets: Decimal | None = None
    comparative_total_fixed_assets: Decimal | None = None
    comparative_total_current_liabilities: Decimal | None = None
    comparative_total_long_term_liabilities: Decimal | None = None
    per_bucket_totals: builtins.list[BalanceSheetBucketTotal] = field(default_factory=list)


@dataclass(frozen=True)
class BalanceSheetResult:
    rows: builtins.list[GlReportRow]
    totals: BalanceSheetTotals
    meta: dict[str, Any]


_OwnMap = dict[uuid.UUID, tuple[Decimal, Decimal]]


class GlFinancialReportService:
    """Trial balance, profit and loss and balance sheet over posted lines."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._reporting = DimensionReportingService(session)

    # -- dimension resolution ------------------------------------------------

    def resolve_dimension(
        self,
        *,
        dimension_id: uuid.UUID | None = None,
        dimension_mode: str | None = None,
        dimension_value_id: uuid.UUID | None = None,
    ) -> DimensionSelection:
        """Validate dimension params; unknown/mismatched ids are 422s."""
        mode = dimension_mode.strip().lower() if dimension_mode else None
        if mode is not None and mode not in {"group", "filter"}:
            raise UnprocessableError(
                "dimension_mode must be 'group' or 'filter'.",
                details={"field": "dimension_mode"},
            )
        if dimension_value_id is not None:
            if mode == "group":
                raise UnprocessableError(
                    "dimension_mode 'group' cannot be combined with "
                    "dimension_value_id; use 'filter' to select one value.",
                    details={"field": "dimension_mode"},
                )
            value = self._session.get(DimensionValue, dimension_value_id)
            if value is None:
                raise UnprocessableError(
                    "dimension_value_id does not exist.",
                    details={"field": "dimension_value_id"},
                )
            if dimension_id is not None and dimension_id != value.dimension_id:
                raise UnprocessableError(
                    "dimension_value_id does not belong to dimension_id.",
                    details={"field": "dimension_value_id"},
                )
            dimension = self._session.get(Dimension, value.dimension_id)
            if dimension is None:  # pragma: no cover - FK guarantees the row
                raise UnprocessableError(
                    "dimension_id does not exist.", details={"field": "dimension_id"}
                )
            return DimensionSelection(
                dimension_id=dimension.id,
                dimension_mode="filter",
                dimension_value_id=value.id,
                dimension_code=dimension.code,
                dimension_value_code=value.code,
                dimension_value_name=value.name,
            )
        if dimension_id is not None:
            if mode == "filter":
                raise UnprocessableError(
                    "dimension_mode 'filter' requires dimension_value_id.",
                    details={"field": "dimension_value_id"},
                )
            dimension = self._session.get(Dimension, dimension_id)
            if dimension is None:
                raise UnprocessableError(
                    "dimension_id does not exist.", details={"field": "dimension_id"}
                )
            return DimensionSelection(
                dimension_id=dimension.id,
                dimension_mode="group",
                dimension_value_id=None,
                dimension_code=dimension.code,
                dimension_value_code=None,
                dimension_value_name=None,
            )
        if mode is not None:
            raise UnprocessableError(
                "dimension_mode requires dimension_id or dimension_value_id.",
                details={"field": "dimension_mode"},
            )
        return DimensionSelection(None, None, None, None, None, None)

    def _matrix(
        self,
        selection: DimensionSelection,
        *,
        account_ids: builtins.list[uuid.UUID],
        from_date: date | None = None,
        to_date: date | None = None,
        as_at: date | None = None,
        include_closing: bool = False,
    ) -> builtins.list[AccountDimensionTotal]:
        if selection.dimension_mode == "filter":
            return self._reporting.account_dimension_matrix(
                dimension_id=selection.dimension_id,
                dimension_value_id=selection.dimension_value_id,
                account_ids=account_ids,
                from_date=from_date,
                to_date=to_date,
                as_at=as_at,
                include_closing=include_closing,
            )
        if selection.dimension_mode == "group":
            return self._reporting.account_dimension_matrix(
                dimension_id=selection.dimension_id,
                account_ids=account_ids,
                from_date=from_date,
                to_date=to_date,
                as_at=as_at,
                include_closing=include_closing,
            )
        return self._reporting.account_dimension_matrix(
            account_ids=account_ids,
            from_date=from_date,
            to_date=to_date,
            as_at=as_at,
            include_closing=include_closing,
        )

    # -- accounts / buckets ----------------------------------------------------

    def _load_accounts(self) -> builtins.list[Account]:
        """Every chart account (inactive included: balances still report)."""
        return list(
            self._session.execute(select(Account).order_by(Account.code, Account.id))
            .scalars()
            .all()
        )

    def _bucket(self, selection: DimensionSelection, value_id: uuid.UUID | None) -> DimensionBucket:
        if selection.dimension_mode is None:
            return DimensionBucket(None, None, None, None)
        if selection.dimension_mode == "filter":
            return DimensionBucket(
                selection.dimension_value_id,
                selection.dimension_value_code,
                selection.dimension_value_name,
                selection.dimension_value_code,
            )
        if value_id is None:
            return DimensionBucket(None, None, None, "UNASSIGNED")
        value = self._session.get(DimensionValue, value_id)
        if value is None:  # pragma: no cover - FK guarantees the row
            return DimensionBucket(value_id, None, None, str(value_id))
        return DimensionBucket(value.id, value.code, value.name, value.code)

    def _buckets(
        self, selection: DimensionSelection, value_ids: builtins.set[uuid.UUID | None]
    ) -> builtins.list[DimensionBucket]:
        if selection.dimension_mode is None:
            return [DimensionBucket(None, None, None, None)]
        if selection.dimension_mode == "filter":
            return [self._bucket(selection, selection.dimension_value_id)]
        present = [v for v in value_ids if v is not None]
        buckets = [self._bucket(selection, v) for v in present]
        buckets.sort(key=lambda b: (b.dimension_value_code or "", str(b.dimension_value_id)))
        if None in value_ids:
            buckets.append(self._bucket(selection, None))
        return buckets

    @staticmethod
    def _own_map(
        rows: builtins.list[AccountDimensionTotal], bucket_value_id: uuid.UUID | None
    ) -> _OwnMap:
        own: _OwnMap = {}
        for row in rows:
            if row.dimension_value_id == bucket_value_id:
                own[row.account_id] = (row.debit, row.credit)
        return own

    @staticmethod
    def _presented(account: Account, own: _OwnMap) -> Decimal:
        debit, credit = own.get(account.id, (ZERO, ZERO))
        return _normal_balance(account.account_type, debit, credit)

    def _section_total(self, accounts: builtins.list[Account], own: _OwnMap) -> Decimal:
        """Section total: each account's own lines once (never header rows)."""
        return sum((self._presented(account, own) for account in accounts), ZERO)

    @staticmethod
    def _effective_category(account: Account) -> str:
        """Stored report category, or the type fallback for unset accounts.

        Fallbacks keep every account in exactly one balance-sheet split
        and legacy revenue in turnover: ASSET->CURRENT_ASSET,
        LIABILITY->CURRENT_LIABILITY, EQUITY->EQUITY, REVENUE->TURNOVER,
        EXPENSE->OVERHEAD (issue 112).
        """
        if account.report_category:
            return account.report_category
        return {
            "ASSET": "CURRENT_ASSET",
            "LIABILITY": "CURRENT_LIABILITY",
            "EQUITY": "EQUITY",
            "REVENUE": "TURNOVER",
            "EXPENSE": "OVERHEAD",
        }.get(account.account_type, "OVERHEAD")

    def _category_total(
        self, accounts: builtins.list[Account], own: _OwnMap, category: str
    ) -> Decimal:
        """Own-lines total for one report category (headers never double-count)."""
        return self._section_total(
            [a for a in accounts if self._effective_category(a) == category], own
        )

    def _in_category(
        self, accounts: builtins.list[Account], category: str
    ) -> builtins.list[Account]:
        return [a for a in accounts if self._effective_category(a) == category]

    @staticmethod
    def _section_debit_credit(
        accounts: builtins.list[Account], own: _OwnMap
    ) -> tuple[Decimal, Decimal]:
        debit = sum((own.get(a.id, (ZERO, ZERO))[0] for a in accounts), ZERO)
        credit = sum((own.get(a.id, (ZERO, ZERO))[1] for a in accounts), ZERO)
        return debit, credit

    # -- shared tree engine ------------------------------------------------------

    def _render_accounts(
        self,
        *,
        accounts: builtins.list[Account],
        own: _OwnMap,
        comparative_own: _OwnMap | None,
        show_zeros: bool,
        bucket: DimensionBucket,
        section: str | None,
        visibility: Literal["ACTIVITY", "AMOUNT"],
    ) -> builtins.list[GlReportRow]:
        """Depth-first account rows for one section (and one bucket).

        A leaf row shows iff its own amount/activity is non-zero (or the
        comparative is); a header/subtotal shows iff any descendant shows,
        its own lines are non-zero, or ``show_zeros``. Inactive accounts
        are never filtered out of the chart, so an inactive account with a
        balance always shows.
        """
        by_id = {account.id: account for account in accounts}
        children: dict[uuid.UUID, builtins.list[Account]] = {a.id: [] for a in accounts}
        roots: builtins.list[Account] = []
        for account in accounts:  # code order keeps children/roots sorted
            if account.parent_id is not None and account.parent_id in by_id:
                children[account.parent_id].append(account)
            else:
                roots.append(account)

        subtree_cache: dict[uuid.UUID, builtins.list[uuid.UUID]] = {}

        def subtree(account_id: uuid.UUID, seen: frozenset[uuid.UUID]) -> builtins.list[uuid.UUID]:
            if account_id in subtree_cache and not seen:
                return subtree_cache[account_id]
            ids = [account_id]
            for child in children.get(account_id, []):
                if child.id not in seen:
                    ids.extend(subtree(child.id, seen | {child.id}))
            if not seen:
                subtree_cache[account_id] = ids
            return ids

        def own_active(account: Account, own_map: _OwnMap) -> bool:
            debit, credit = own_map.get(account.id, (ZERO, ZERO))
            if visibility == "ACTIVITY":
                return debit != ZERO or credit != ZERO
            return _normal_balance(account.account_type, debit, credit) != ZERO

        shown_cache: dict[uuid.UUID, bool] = {}

        def is_shown(account: Account, stack: frozenset[uuid.UUID]) -> bool:
            if account.id in shown_cache:
                return shown_cache[account.id]
            if show_zeros:
                shown_cache[account.id] = True
                return True
            own_shown = own_active(account, own)
            if comparative_own is not None:
                own_shown = own_shown or own_active(account, comparative_own)
            if not children[account.id]:
                shown_cache[account.id] = own_shown
                return own_shown
            descendant_shown = any(
                is_shown(child, stack | {account.id})
                for child in children[account.id]
                if child.id not in stack
            )
            shown_cache[account.id] = descendant_shown or own_shown
            return descendant_shown or own_shown

        def depth_of(account: Account) -> int:
            depth = 0
            seen: builtins.set[uuid.UUID] = {account.id}
            parent_id = account.parent_id
            while parent_id is not None and parent_id in by_id and parent_id not in seen:
                depth += 1
                seen.add(parent_id)
                parent_id = by_id[parent_id].parent_id
            return depth

        def rolled(account: Account, own_map: _OwnMap) -> tuple[Decimal, Decimal, Decimal]:
            debit = ZERO
            credit = ZERO
            amount = ZERO
            for account_id in subtree(account.id, frozenset()):
                member = by_id[account_id]
                member_debit, member_credit = own_map.get(account_id, (ZERO, ZERO))
                debit += member_debit
                credit += member_credit
                amount += _normal_balance(member.account_type, member_debit, member_credit)
            return debit, credit, amount

        rows: builtins.list[GlReportRow] = []

        def visit(account: Account) -> None:
            if is_shown(account, frozenset()):
                debit, credit, amount = rolled(account, own)
                comp_debit: Decimal | None = None
                comp_credit: Decimal | None = None
                comp_amount: Decimal | None = None
                if comparative_own is not None:
                    comp_debit, comp_credit, comp_amount = rolled(account, comparative_own)
                rows.append(
                    GlReportRow(
                        account_id=account.id,
                        account_code=account.code,
                        account_name=account.name,
                        account_type=account.account_type,
                        row_kind=(
                            "SUBTOTAL" if account.is_header or children[account.id] else "DETAIL"
                        ),
                        section=account.account_type if section is None else section,
                        depth=depth_of(account),
                        debit=debit,
                        credit=credit,
                        amount=amount,
                        comparative_debit=comp_debit,
                        comparative_credit=comp_credit,
                        comparative_amount=comp_amount,
                        dimension_value_id=bucket.dimension_value_id,
                        dimension_value_code=bucket.dimension_value_code,
                        dimension_value_name=bucket.dimension_value_name,
                        dimension_bucket_label=bucket.bucket_label,
                    )
                )
            for child in children[account.id]:
                visit(child)

        for root in roots:
            visit(root)
        return rows

    @staticmethod
    def _section_row(
        *,
        name: str,
        account_type: str | None,
        row_kind: str,
        section: str | None,
        amount: Decimal,
        comparative_amount: Decimal | None,
        debit: Decimal = ZERO,
        credit: Decimal = ZERO,
        comparative_debit: Decimal | None = None,
        comparative_credit: Decimal | None = None,
        bucket: DimensionBucket,
    ) -> GlReportRow:
        return GlReportRow(
            account_id=None,
            account_code=None,
            account_name=name,
            account_type=account_type,
            row_kind=row_kind,
            section=section,
            depth=0,
            debit=debit,
            credit=credit,
            amount=amount,
            comparative_debit=comparative_debit,
            comparative_credit=comparative_credit,
            comparative_amount=comparative_amount,
            dimension_value_id=bucket.dimension_value_id,
            dimension_value_code=bucket.dimension_value_code,
            dimension_value_name=bucket.dimension_value_name,
            dimension_bucket_label=bucket.bucket_label,
        )

    def _meta_base(
        self, report_key: str, selection: DimensionSelection, show_zeros: bool
    ) -> dict[str, Any]:
        return {
            "report_key": report_key,
            "show_zeros": show_zeros,
            "dimension_id": selection.dimension_id,
            "dimension_mode": selection.dimension_mode,
            "dimension_value_id": selection.dimension_value_id,
            "dimension_code": selection.dimension_code,
            "dimension_value_code": selection.dimension_value_code,
        }

    # -- trial balance (R2R-41/44/59) --------------------------------------------

    def trial_balance(
        self,
        *,
        as_at: date,
        include_closing: bool = False,
        show_zeros: bool = False,
        dimension_id: uuid.UUID | None = None,
        dimension_mode: str | None = None,
        dimension_value_id: uuid.UUID | None = None,
    ) -> TrialBalanceResult:
        """All account types, cumulative to ``as_at``; must balance."""
        selection = self.resolve_dimension(
            dimension_id=dimension_id,
            dimension_mode=dimension_mode,
            dimension_value_id=dimension_value_id,
        )
        accounts = self._load_accounts()
        matrix = self._matrix(
            selection,
            account_ids=[a.id for a in accounts],
            as_at=as_at,
            include_closing=include_closing,
        )
        buckets = self._buckets(selection, {row.dimension_value_id for row in matrix})
        rows: builtins.list[GlReportRow] = []
        per_bucket: builtins.list[TrialBalanceBucketTotal] = []
        grand_debit = ZERO
        grand_credit = ZERO
        for bucket in buckets:
            own = self._own_map(matrix, bucket.dimension_value_id)
            bucket_debit, bucket_credit = self._section_debit_credit(accounts, own)
            grand_debit += bucket_debit
            grand_credit += bucket_credit
            per_bucket.append(
                TrialBalanceBucketTotal(
                    dimension_value_id=bucket.dimension_value_id,
                    dimension_value_code=bucket.dimension_value_code,
                    dimension_bucket_label=bucket.bucket_label,
                    total_debit=bucket_debit,
                    total_credit=bucket_credit,
                )
            )
            rows.extend(
                self._render_accounts(
                    accounts=accounts,
                    own=own,
                    comparative_own=None,
                    show_zeros=show_zeros,
                    bucket=bucket,
                    section=None,
                    visibility="ACTIVITY",
                )
            )
        meta = self._meta_base("trial_balance", selection, show_zeros)
        meta.update({"as_at": as_at, "include_closing": include_closing})
        return TrialBalanceResult(
            rows=rows,
            totals=TrialBalanceTotals(
                total_debit=grand_debit, total_credit=grand_credit, per_bucket_totals=per_bucket
            ),
            meta=meta,
        )

    # -- profit and loss (R2R-41/44) ----------------------------------------------

    def profit_loss(
        self,
        *,
        from_date: date,
        to_date: date,
        show_comparatives: bool = False,
        show_zeros: bool = False,
        dimension_id: uuid.UUID | None = None,
        dimension_mode: str | None = None,
        dimension_value_id: uuid.UUID | None = None,
    ) -> ProfitLossResult:
        """REVENUE/EXPENSE accounts for a period; closing always excluded."""
        if from_date > to_date:
            raise UnprocessableError(
                "from_date must be on or before to_date.", details={"field": "from_date"}
            )
        selection = self.resolve_dimension(
            dimension_id=dimension_id,
            dimension_mode=dimension_mode,
            dimension_value_id=dimension_value_id,
        )
        accounts = self._load_accounts()
        revenue = [a for a in accounts if a.account_type == "REVENUE"]
        expenses = [a for a in accounts if a.account_type == "EXPENSE"]
        pl_ids = [a.id for a in revenue + expenses]
        comparative_from = shift_year_back(from_date) if show_comparatives else None
        comparative_to = shift_year_back(to_date) if show_comparatives else None
        matrix = self._matrix(selection, account_ids=pl_ids, from_date=from_date, to_date=to_date)
        comp_matrix = (
            self._matrix(
                selection,
                account_ids=pl_ids,
                from_date=comparative_from,
                to_date=comparative_to,
            )
            if show_comparatives
            else None
        )
        bucket_values = {row.dimension_value_id for row in matrix}
        if comp_matrix is not None:
            bucket_values |= {row.dimension_value_id for row in comp_matrix}
        buckets = self._buckets(selection, bucket_values)
        rows: builtins.list[GlReportRow] = []
        per_bucket: builtins.list[ProfitLossBucketTotal] = []
        grand_income = ZERO
        grand_expenses = ZERO
        grand_turnover = ZERO
        grand_cos = ZERO
        grand_comp_income: Decimal | None = None
        grand_comp_expenses: Decimal | None = None
        grand_comp_turnover: Decimal | None = None
        grand_comp_cos: Decimal | None = None
        cos_accounts = self._in_category(expenses, "COST_OF_SALES")
        cos_ids = {a.id for a in cos_accounts}
        other_expenses = [a for a in expenses if a.id not in cos_ids]
        for bucket in buckets:
            own = self._own_map(matrix, bucket.dimension_value_id)
            comp_own = (
                self._own_map(comp_matrix, bucket.dimension_value_id)
                if comp_matrix is not None
                else None
            )
            income = self._section_total(revenue, own)
            expense_total = self._section_total(expenses, own)
            turnover = self._category_total(revenue, own, "TURNOVER")
            cos_total = self._category_total(expenses, own, "COST_OF_SALES")
            comp_income = self._section_total(revenue, comp_own) if comp_own is not None else None
            comp_expenses = (
                self._section_total(expenses, comp_own) if comp_own is not None else None
            )
            comp_turnover = (
                self._category_total(revenue, comp_own, "TURNOVER")
                if comp_own is not None
                else None
            )
            comp_cos = (
                self._category_total(expenses, comp_own, "COST_OF_SALES")
                if comp_own is not None
                else None
            )
            grand_income += income
            grand_expenses += expense_total
            grand_turnover += turnover
            grand_cos += cos_total
            if comp_income is not None and comp_expenses is not None:
                grand_comp_income = (grand_comp_income or ZERO) + comp_income
                grand_comp_expenses = (grand_comp_expenses or ZERO) + comp_expenses
            if comp_turnover is not None and comp_cos is not None:
                grand_comp_turnover = (grand_comp_turnover or ZERO) + comp_turnover
                grand_comp_cos = (grand_comp_cos or ZERO) + comp_cos
            per_bucket.append(
                ProfitLossBucketTotal(
                    dimension_value_id=bucket.dimension_value_id,
                    dimension_value_code=bucket.dimension_value_code,
                    dimension_bucket_label=bucket.bucket_label,
                    income_total=income,
                    expenses_total=expense_total,
                    profit_for_period=income - expense_total,
                    turnover_total=turnover,
                    cost_of_sales_total=cos_total,
                    gross_profit=turnover - cos_total,
                    comparative_income_total=comp_income,
                    comparative_expenses_total=comp_expenses,
                    comparative_profit_for_period=(
                        comp_income - comp_expenses
                        if comp_income is not None and comp_expenses is not None
                        else None
                    ),
                    comparative_turnover_total=comp_turnover,
                    comparative_cost_of_sales_total=comp_cos,
                    comparative_gross_profit=(
                        comp_turnover - comp_cos
                        if comp_turnover is not None and comp_cos is not None
                        else None
                    ),
                )
            )
            income_debit, income_credit = self._section_debit_credit(revenue, own)
            expense_debit, expense_credit = self._section_debit_credit(expenses, own)
            comp_income_dc = (
                self._section_debit_credit(revenue, comp_own) if comp_own is not None else None
            )
            comp_expense_dc = (
                self._section_debit_credit(expenses, comp_own) if comp_own is not None else None
            )
            rows.extend(
                self._render_accounts(
                    accounts=revenue,
                    own=own,
                    comparative_own=comp_own,
                    show_zeros=show_zeros,
                    bucket=bucket,
                    section="INCOME",
                    visibility="AMOUNT",
                )
            )
            rows.append(
                self._section_row(
                    name="Total income",
                    account_type="REVENUE",
                    row_kind="SECTION_TOTAL",
                    section="INCOME",
                    amount=income,
                    comparative_amount=comp_income,
                    debit=income_debit,
                    credit=income_credit,
                    comparative_debit=comp_income_dc[0] if comp_income_dc else None,
                    comparative_credit=comp_income_dc[1] if comp_income_dc else None,
                    bucket=bucket,
                )
            )
            rows.extend(
                self._render_accounts(
                    accounts=cos_accounts,
                    own=own,
                    comparative_own=comp_own,
                    show_zeros=show_zeros,
                    bucket=bucket,
                    section="COST_OF_SALES",
                    visibility="AMOUNT",
                )
            )
            rows.append(
                self._section_row(
                    name="Gross profit",
                    account_type=None,
                    row_kind="COMPUTED",
                    section="GROSS_PROFIT",
                    amount=turnover - cos_total,
                    comparative_amount=(
                        comp_turnover - comp_cos
                        if comp_turnover is not None and comp_cos is not None
                        else None
                    ),
                    bucket=bucket,
                )
            )
            rows.extend(
                self._render_accounts(
                    accounts=other_expenses,
                    own=own,
                    comparative_own=comp_own,
                    show_zeros=show_zeros,
                    bucket=bucket,
                    section="EXPENSES",
                    visibility="AMOUNT",
                )
            )
            rows.append(
                self._section_row(
                    name="Total expenses",
                    account_type="EXPENSE",
                    row_kind="SECTION_TOTAL",
                    section="EXPENSES",
                    amount=expense_total,
                    comparative_amount=comp_expenses,
                    debit=expense_debit,
                    credit=expense_credit,
                    comparative_debit=comp_expense_dc[0] if comp_expense_dc else None,
                    comparative_credit=comp_expense_dc[1] if comp_expense_dc else None,
                    bucket=bucket,
                )
            )
            rows.append(
                self._section_row(
                    name="Profit for the period",
                    account_type=None,
                    row_kind="COMPUTED",
                    section="PROFIT",
                    amount=income - expense_total,
                    comparative_amount=(
                        comp_income - comp_expenses
                        if comp_income is not None and comp_expenses is not None
                        else None
                    ),
                    bucket=bucket,
                )
            )
        meta = self._meta_base("profit_loss", selection, show_zeros)
        meta.update(
            {
                "from_date": from_date,
                "to_date": to_date,
                "show_comparatives": show_comparatives,
                "comparative_from_date": comparative_from,
                "comparative_to_date": comparative_to,
            }
        )
        return ProfitLossResult(
            rows=rows,
            totals=ProfitLossTotals(
                income_total=grand_income,
                expenses_total=grand_expenses,
                profit_for_period=grand_income - grand_expenses,
                turnover_total=grand_turnover,
                cost_of_sales_total=grand_cos,
                gross_profit=grand_turnover - grand_cos,
                comparative_income_total=grand_comp_income,
                comparative_expenses_total=grand_comp_expenses,
                comparative_profit_for_period=(
                    grand_comp_income - grand_comp_expenses
                    if grand_comp_income is not None and grand_comp_expenses is not None
                    else None
                ),
                comparative_turnover_total=grand_comp_turnover,
                comparative_cost_of_sales_total=grand_comp_cos,
                comparative_gross_profit=(
                    grand_comp_turnover - grand_comp_cos
                    if grand_comp_turnover is not None and grand_comp_cos is not None
                    else None
                ),
                per_bucket_totals=per_bucket,
            ),
            meta=meta,
        )

    # -- balance sheet (R2R-44) -----------------------------------------------------

    def _profit_per_bucket(
        self, revenue: builtins.list[Account], expenses: builtins.list[Account], own: _OwnMap
    ) -> Decimal:
        return self._section_total(revenue, own) - self._section_total(expenses, own)

    def _bs_total_row(
        self,
        *,
        name: str,
        account_type: str,
        section: str,
        amount: Decimal,
        comparative_amount: Decimal | None,
        section_accounts: builtins.list[Account],
        own: _OwnMap,
        comparative_own: _OwnMap | None,
        bucket: DimensionBucket,
    ) -> GlReportRow:
        debit, credit = self._section_debit_credit(section_accounts, own)
        comp_dc = (
            self._section_debit_credit(section_accounts, comparative_own)
            if comparative_own is not None
            else None
        )
        return self._section_row(
            name=name,
            account_type=account_type,
            row_kind="SECTION_TOTAL",
            section=section,
            amount=amount,
            comparative_amount=comparative_amount,
            debit=debit,
            credit=credit,
            comparative_debit=comp_dc[0] if comp_dc else None,
            comparative_credit=comp_dc[1] if comp_dc else None,
            bucket=bucket,
        )

    def balance_sheet(
        self,
        *,
        as_at: date,
        show_comparatives: bool = False,
        show_zeros: bool = False,
        dimension_id: uuid.UUID | None = None,
        dimension_mode: str | None = None,
        dimension_value_id: uuid.UUID | None = None,
    ) -> BalanceSheetResult:
        """ASSET/LIABILITY/EQUITY cumulative to ``as_at`` plus CYE equity line.

        ``Profit for the period to date`` is cumulative REVENUE minus
        EXPENSE (closing excluded) to ``as_at`` — per bucket in dimension
        modes, UNASSIGNED earnings included in that bucket. Undimensioned
        totals balance: assets == liabilities + equity + CYE.
        """
        selection = self.resolve_dimension(
            dimension_id=dimension_id,
            dimension_mode=dimension_mode,
            dimension_value_id=dimension_value_id,
        )
        accounts = self._load_accounts()
        assets = [a for a in accounts if a.account_type == "ASSET"]
        liabilities = [a for a in accounts if a.account_type == "LIABILITY"]
        equity = [a for a in accounts if a.account_type == "EQUITY"]
        revenue = [a for a in accounts if a.account_type == "REVENUE"]
        expenses = [a for a in accounts if a.account_type == "EXPENSE"]
        fixed_assets = self._in_category(assets, "FIXED_ASSET")
        current_assets = self._in_category(assets, "CURRENT_ASSET")
        current_liabilities = self._in_category(liabilities, "CURRENT_LIABILITY")
        long_term_liabilities = self._in_category(liabilities, "LONG_TERM_LIABILITY")
        bs_ids = [a.id for a in assets + liabilities + equity]
        pl_ids = [a.id for a in revenue + expenses]
        comparative_as_at = shift_year_back(as_at) if show_comparatives else None
        bs_matrix = self._matrix(selection, account_ids=bs_ids, as_at=as_at)
        pl_matrix = self._matrix(selection, account_ids=pl_ids, as_at=as_at)
        bs_comp_matrix = (
            self._matrix(selection, account_ids=bs_ids, as_at=comparative_as_at)
            if show_comparatives
            else None
        )
        pl_comp_matrix = (
            self._matrix(selection, account_ids=pl_ids, as_at=comparative_as_at)
            if show_comparatives
            else None
        )
        bucket_values = {row.dimension_value_id for row in bs_matrix} | {
            row.dimension_value_id for row in pl_matrix
        }
        if bs_comp_matrix is not None and pl_comp_matrix is not None:
            bucket_values |= {row.dimension_value_id for row in bs_comp_matrix}
            bucket_values |= {row.dimension_value_id for row in pl_comp_matrix}
        buckets = self._buckets(selection, bucket_values)
        rows: builtins.list[GlReportRow] = []
        per_bucket: builtins.list[BalanceSheetBucketTotal] = []
        grand_assets = ZERO
        grand_liabilities = ZERO
        grand_equity = ZERO
        grand_cye = ZERO
        grand_comp_assets: Decimal | None = None
        grand_comp_liabilities: Decimal | None = None
        grand_comp_equity: Decimal | None = None
        grand_comp_cye: Decimal | None = None
        grand_current_assets = ZERO
        grand_fixed_assets = ZERO
        grand_current_liabilities = ZERO
        grand_long_term_liabilities = ZERO
        grand_comp_current_assets: Decimal | None = None
        grand_comp_fixed_assets: Decimal | None = None
        grand_comp_current_liabilities: Decimal | None = None
        grand_comp_long_term_liabilities: Decimal | None = None
        for bucket in buckets:
            own = self._own_map(bs_matrix, bucket.dimension_value_id)
            pl_own = self._own_map(pl_matrix, bucket.dimension_value_id)
            comp_own = (
                self._own_map(bs_comp_matrix, bucket.dimension_value_id)
                if bs_comp_matrix is not None
                else None
            )
            pl_comp_own = (
                self._own_map(pl_comp_matrix, bucket.dimension_value_id)
                if pl_comp_matrix is not None
                else None
            )
            total_assets = self._section_total(assets, own)
            total_liabilities = self._section_total(liabilities, own)
            total_equity = self._section_total(equity, own)
            cye = self._profit_per_bucket(revenue, expenses, pl_own)
            comp_assets = self._section_total(assets, comp_own) if comp_own is not None else None
            comp_liabilities = (
                self._section_total(liabilities, comp_own) if comp_own is not None else None
            )
            comp_equity = self._section_total(equity, comp_own) if comp_own is not None else None
            comp_cye = (
                self._profit_per_bucket(revenue, expenses, pl_comp_own)
                if pl_comp_own is not None
                else None
            )
            bucket_current_assets = self._section_total(current_assets, own)
            bucket_fixed_assets = self._section_total(fixed_assets, own)
            bucket_current_liabilities = self._section_total(current_liabilities, own)
            bucket_long_term_liabilities = self._section_total(long_term_liabilities, own)
            comp_current_assets = (
                self._section_total(current_assets, comp_own) if comp_own is not None else None
            )
            comp_fixed_assets = (
                self._section_total(fixed_assets, comp_own) if comp_own is not None else None
            )
            comp_current_liabilities = (
                self._section_total(current_liabilities, comp_own) if comp_own is not None else None
            )
            comp_long_term_liabilities = (
                self._section_total(long_term_liabilities, comp_own)
                if comp_own is not None
                else None
            )
            grand_assets += total_assets
            grand_liabilities += total_liabilities
            grand_equity += total_equity
            grand_cye += cye
            grand_current_assets += bucket_current_assets
            grand_fixed_assets += bucket_fixed_assets
            grand_current_liabilities += bucket_current_liabilities
            grand_long_term_liabilities += bucket_long_term_liabilities
            if comp_assets is not None:
                grand_comp_assets = (grand_comp_assets or ZERO) + comp_assets
            if comp_liabilities is not None:
                grand_comp_liabilities = (grand_comp_liabilities or ZERO) + comp_liabilities
            if comp_equity is not None:
                grand_comp_equity = (grand_comp_equity or ZERO) + comp_equity
            if comp_cye is not None:
                grand_comp_cye = (grand_comp_cye or ZERO) + comp_cye
            if comp_current_assets is not None:
                grand_comp_current_assets = (
                    grand_comp_current_assets or ZERO
                ) + comp_current_assets
            if comp_fixed_assets is not None:
                grand_comp_fixed_assets = (grand_comp_fixed_assets or ZERO) + comp_fixed_assets
            if comp_current_liabilities is not None:
                grand_comp_current_liabilities = (
                    grand_comp_current_liabilities or ZERO
                ) + comp_current_liabilities
            if comp_long_term_liabilities is not None:
                grand_comp_long_term_liabilities = (
                    grand_comp_long_term_liabilities or ZERO
                ) + comp_long_term_liabilities
            per_bucket.append(
                BalanceSheetBucketTotal(
                    dimension_value_id=bucket.dimension_value_id,
                    dimension_value_code=bucket.dimension_value_code,
                    dimension_bucket_label=bucket.bucket_label,
                    total_assets=total_assets,
                    total_liabilities=total_liabilities,
                    total_equity=total_equity,
                    profit_for_period_to_date=cye,
                    total_equity_including_profit=total_equity + cye,
                    total_liabilities_and_equity=total_liabilities + total_equity + cye,
                    comparative_total_assets=comp_assets,
                    comparative_total_liabilities=comp_liabilities,
                    comparative_total_equity=comp_equity,
                    comparative_profit_for_period_to_date=comp_cye,
                    comparative_total_equity_including_profit=(
                        comp_equity + comp_cye
                        if comp_equity is not None and comp_cye is not None
                        else None
                    ),
                    comparative_total_liabilities_and_equity=(
                        comp_liabilities + comp_equity + comp_cye
                        if comp_liabilities is not None
                        and comp_equity is not None
                        and comp_cye is not None
                        else None
                    ),
                    total_current_assets=bucket_current_assets,
                    total_fixed_assets=bucket_fixed_assets,
                    total_current_liabilities=bucket_current_liabilities,
                    total_long_term_liabilities=bucket_long_term_liabilities,
                    comparative_total_current_assets=comp_current_assets,
                    comparative_total_fixed_assets=comp_fixed_assets,
                    comparative_total_current_liabilities=comp_current_liabilities,
                    comparative_total_long_term_liabilities=comp_long_term_liabilities,
                )
            )

            rows.extend(
                self._render_accounts(
                    accounts=current_assets,
                    own=own,
                    comparative_own=comp_own,
                    show_zeros=show_zeros,
                    bucket=bucket,
                    section="CURRENT_ASSETS",
                    visibility="AMOUNT",
                )
            )
            rows.append(
                self._bs_total_row(
                    name="Total current assets",
                    account_type="ASSET",
                    section="CURRENT_ASSETS",
                    amount=bucket_current_assets,
                    comparative_amount=comp_current_assets,
                    section_accounts=current_assets,
                    own=own,
                    comparative_own=comp_own,
                    bucket=bucket,
                )
            )
            rows.extend(
                self._render_accounts(
                    accounts=fixed_assets,
                    own=own,
                    comparative_own=comp_own,
                    show_zeros=show_zeros,
                    bucket=bucket,
                    section="FIXED_ASSETS",
                    visibility="AMOUNT",
                )
            )
            rows.append(
                self._bs_total_row(
                    name="Total fixed assets",
                    account_type="ASSET",
                    section="FIXED_ASSETS",
                    amount=bucket_fixed_assets,
                    comparative_amount=comp_fixed_assets,
                    section_accounts=fixed_assets,
                    own=own,
                    comparative_own=comp_own,
                    bucket=bucket,
                )
            )
            rows.append(
                self._bs_total_row(
                    name="Total assets",
                    account_type="ASSET",
                    section="ASSETS",
                    amount=total_assets,
                    comparative_amount=comp_assets,
                    section_accounts=assets,
                    own=own,
                    comparative_own=comp_own,
                    bucket=bucket,
                )
            )
            rows.extend(
                self._render_accounts(
                    accounts=current_liabilities,
                    own=own,
                    comparative_own=comp_own,
                    show_zeros=show_zeros,
                    bucket=bucket,
                    section="CURRENT_LIABILITIES",
                    visibility="AMOUNT",
                )
            )
            rows.append(
                self._bs_total_row(
                    name="Total current liabilities",
                    account_type="LIABILITY",
                    section="CURRENT_LIABILITIES",
                    amount=bucket_current_liabilities,
                    comparative_amount=comp_current_liabilities,
                    section_accounts=current_liabilities,
                    own=own,
                    comparative_own=comp_own,
                    bucket=bucket,
                )
            )
            rows.extend(
                self._render_accounts(
                    accounts=long_term_liabilities,
                    own=own,
                    comparative_own=comp_own,
                    show_zeros=show_zeros,
                    bucket=bucket,
                    section="LONG_TERM_LIABILITIES",
                    visibility="AMOUNT",
                )
            )
            rows.append(
                self._bs_total_row(
                    name="Total long-term liabilities",
                    account_type="LIABILITY",
                    section="LONG_TERM_LIABILITIES",
                    amount=bucket_long_term_liabilities,
                    comparative_amount=comp_long_term_liabilities,
                    section_accounts=long_term_liabilities,
                    own=own,
                    comparative_own=comp_own,
                    bucket=bucket,
                )
            )
            rows.append(
                self._bs_total_row(
                    name="Total liabilities",
                    account_type="LIABILITY",
                    section="LIABILITIES",
                    amount=total_liabilities,
                    comparative_amount=comp_liabilities,
                    section_accounts=liabilities,
                    own=own,
                    comparative_own=comp_own,
                    bucket=bucket,
                )
            )
            rows.extend(
                self._render_accounts(
                    accounts=equity,
                    own=own,
                    comparative_own=comp_own,
                    show_zeros=show_zeros,
                    bucket=bucket,
                    section="EQUITY",
                    visibility="AMOUNT",
                )
            )
            rows.append(
                self._section_row(
                    name="Profit for the period to date",
                    account_type="EQUITY",
                    row_kind="COMPUTED",
                    section="EQUITY",
                    amount=cye,
                    comparative_amount=comp_cye,
                    bucket=bucket,
                )
            )
            rows.append(
                self._bs_total_row(
                    name="Total equity including profit for the period to date",
                    account_type="EQUITY",
                    section="EQUITY",
                    amount=total_equity + cye,
                    comparative_amount=(
                        comp_equity + comp_cye
                        if comp_equity is not None and comp_cye is not None
                        else None
                    ),
                    section_accounts=equity,
                    own=own,
                    comparative_own=comp_own,
                    bucket=bucket,
                )
            )
            rows.append(
                self._section_row(
                    name="Total liabilities and equity",
                    account_type=None,
                    row_kind="SECTION_TOTAL",
                    section="LIABILITIES_AND_EQUITY",
                    amount=total_liabilities + total_equity + cye,
                    comparative_amount=(
                        comp_liabilities + comp_equity + comp_cye
                        if comp_liabilities is not None
                        and comp_equity is not None
                        and comp_cye is not None
                        else None
                    ),
                    bucket=bucket,
                )
            )
        meta = self._meta_base("balance_sheet", selection, show_zeros)
        meta.update(
            {
                "as_at": as_at,
                "show_comparatives": show_comparatives,
                "comparative_as_at": comparative_as_at,
            }
        )
        return BalanceSheetResult(
            rows=rows,
            totals=BalanceSheetTotals(
                total_assets=grand_assets,
                total_liabilities=grand_liabilities,
                total_equity=grand_equity,
                profit_for_period_to_date=grand_cye,
                total_equity_including_profit=grand_equity + grand_cye,
                total_liabilities_and_equity=grand_liabilities + grand_equity + grand_cye,
                comparative_total_assets=grand_comp_assets,
                comparative_total_liabilities=grand_comp_liabilities,
                comparative_total_equity=grand_comp_equity,
                comparative_profit_for_period_to_date=grand_comp_cye,
                comparative_total_equity_including_profit=(
                    grand_comp_equity + grand_comp_cye
                    if grand_comp_equity is not None and grand_comp_cye is not None
                    else None
                ),
                comparative_total_liabilities_and_equity=(
                    grand_comp_liabilities + grand_comp_equity + grand_comp_cye
                    if grand_comp_liabilities is not None
                    and grand_comp_equity is not None
                    and grand_comp_cye is not None
                    else None
                ),
                total_current_assets=grand_current_assets,
                total_fixed_assets=grand_fixed_assets,
                total_current_liabilities=grand_current_liabilities,
                total_long_term_liabilities=grand_long_term_liabilities,
                comparative_total_current_assets=grand_comp_current_assets,
                comparative_total_fixed_assets=grand_comp_fixed_assets,
                comparative_total_current_liabilities=grand_comp_current_liabilities,
                comparative_total_long_term_liabilities=grand_comp_long_term_liabilities,
                per_bucket_totals=per_bucket,
            ),
            meta=meta,
        )


__all__ = [
    "BalanceSheetBucketTotal",
    "BalanceSheetResult",
    "BalanceSheetTotals",
    "DimensionBucket",
    "DimensionSelection",
    "GlFinancialReportService",
    "GlReportRow",
    "ProfitLossBucketTotal",
    "ProfitLossResult",
    "ProfitLossTotals",
    "TrialBalanceBucketTotal",
    "TrialBalanceResult",
    "TrialBalanceTotals",
    "shift_year_back",
]
