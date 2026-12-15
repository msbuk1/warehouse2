"""Dashboard composition service (feature 21, chunk 3).

Composes sections from the existing report services — no duplicate
calculations: cash-at-bank from ``AccountService.get_balance`` over the
distinct GL accounts linked from ``bank_account`` rows (active and
inactive alike), aged figures from ``AgedReportService``, stock figures
from ``OperationalReportService.inventory_valuation`` and the planning
position/ROP derivations.

Section gating is per-response in the route: financial sections only
when the actor holds ``reports:financial:view``, operational sections
only when the actor holds ``reports:operational:view``. The endpoint
itself requires the broad ``reports:view`` scope; an actor with neither
sub-scope gets an empty ``sections`` object (the page renders its
denied/empty state). No audit row is written for dashboard runs.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.domains.catalog.models import Product
from app.domains.finance.banking.models import BankAccount
from app.domains.finance.ledger.models import Account
from app.domains.finance.ledger.service import AccountService
from app.domains.planning.service import (
    InventoryPositionService,
    ProductWarehousePolicyService,
)
from app.domains.platform.money import ZERO, round_line_money
from app.domains.purchasing.orders.models import PurchaseOrder
from app.domains.purchasing.receiving.models import (
    STATUS_POSTED as RECEIPT_STATUS_POSTED,
)
from app.domains.purchasing.receiving.models import GoodsReceipt, GoodsReceiptLine
from app.domains.reporting.aged import AgedReportService
from app.domains.reporting.operational import OperationalReportService
from app.domains.sales.orders.models import SalesOrder
from app.domains.warehouse.models import ProductWarehouse, Warehouse

UNCATEGORISED_LABEL = "UNCATEGORISED"
RECEIPTS_WEEKS = 6
REORDER_WATCH_LIMIT = 20


@dataclass(frozen=True)
class CashAtBankAccount:
    bank_account_id: uuid.UUID
    bank_account_name: str
    gl_account_id: uuid.UUID
    gl_account_code: str | None
    gl_account_name: str | None
    balance: Decimal


@dataclass(frozen=True)
class CashAtBank:
    total: Decimal
    per_account: list[CashAtBankAccount]
    note: str


@dataclass(frozen=True)
class AgedBuckets:
    current: Decimal
    days_1_30: Decimal
    days_31_60: Decimal
    days_61_90: Decimal
    days_91_120: Decimal
    over_120: Decimal
    total: Decimal


@dataclass(frozen=True)
class ArOverdue(AgedBuckets):
    total_overdue: Decimal = ZERO


@dataclass(frozen=True)
class ApDue30d:
    amount: Decimal
    current: Decimal
    days_1_30: Decimal
    null_due_count: int


@dataclass(frozen=True)
class StockValuationSummary:
    total: Decimal
    negative_total: Decimal


@dataclass(frozen=True)
class StockByCategory:
    category_name: str
    value: Decimal


@dataclass(frozen=True)
class ReceiptsByWeek:
    week_start: date
    quantity: Decimal


@dataclass(frozen=True)
class ReorderWatchRow:
    product_id: uuid.UUID
    product_code: str
    product_name: str
    warehouse_id: uuid.UUID
    warehouse_code: str
    warehouse_name: str
    inventory_position: Decimal
    effective_rop: Decimal
    gap: Decimal


@dataclass(frozen=True)
class OpenOrders:
    purchase_orders_open: int
    sales_orders_open: int


@dataclass(frozen=True)
class DashboardResult:
    sections: dict[str, Any] = field(default_factory=dict)
    meta: dict[str, Any] = field(default_factory=dict)


class DashboardService:
    """Compose dashboard sections from the report services."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def build(
        self,
        *,
        financial: bool,
        operational: bool,
        today: date | None = None,
        now: datetime | None = None,
    ) -> DashboardResult:
        as_of = today or date.today()
        generated_at = now or datetime.now(UTC)
        sections: dict[str, Any] = {}
        if financial:
            sections["cash_at_bank"] = self._cash_at_bank(as_of)
            aged = AgedReportService(self._session)
            receivables = aged.aged_receivables(as_of=as_of)
            payables = aged.aged_payables(as_of=as_of)
            ar_buckets = receivables.grand_total_buckets
            overdue = (
                ar_buckets.days_1_30
                + ar_buckets.days_31_60
                + ar_buckets.days_61_90
                + ar_buckets.days_91_120
                + ar_buckets.over_120
            )
            sections["ar_overdue"] = ArOverdue(
                current=ar_buckets.current,
                days_1_30=ar_buckets.days_1_30,
                days_31_60=ar_buckets.days_31_60,
                days_61_90=ar_buckets.days_61_90,
                days_91_120=ar_buckets.days_91_120,
                over_120=ar_buckets.over_120,
                total=ar_buckets.total,
                total_overdue=round_line_money(overdue),
            )
            ap_buckets = payables.grand_total_buckets
            sections["ap_due_30d"] = ApDue30d(
                amount=round_line_money(ap_buckets.current + ap_buckets.days_1_30),
                current=ap_buckets.current,
                days_1_30=ap_buckets.days_1_30,
                null_due_count=int(payables.meta["null_due_count"]),
            )
            sections["aged_summary"] = AgedBuckets(
                current=ar_buckets.current,
                days_1_30=ar_buckets.days_1_30,
                days_31_60=ar_buckets.days_31_60,
                days_61_90=ar_buckets.days_61_90,
                days_91_120=ar_buckets.days_91_120,
                over_120=ar_buckets.over_120,
                total=ar_buckets.total,
            )
        if operational:
            valuation = OperationalReportService(self._session).inventory_valuation(today=as_of)
            sections["stock_valuation"] = StockValuationSummary(
                total=valuation.total_value,
                negative_total=valuation.negative_value_total,
            )
            by_category: dict[str, Decimal] = {}
            for row in valuation.rows:
                name = row.category_name or UNCATEGORISED_LABEL
                by_category[name] = by_category.get(name, ZERO) + row.value
            sections["stock_by_category"] = [
                StockByCategory(category_name=name, value=round_line_money(value))
                for name, value in sorted(by_category.items(), key=lambda item: (-item[1], item[0]))
            ]
            sections["receipts_by_week"] = self._receipts_by_week(as_of)
            sections["reorder_watch"] = self._reorder_watch(as_of)
            sections["open_orders"] = OpenOrders(
                purchase_orders_open=int(
                    self._session.execute(
                        select(func.count())
                        .select_from(PurchaseOrder)
                        .where(PurchaseOrder.status.in_((20, 30)))
                    ).scalar_one()
                ),
                sales_orders_open=int(
                    self._session.execute(
                        select(func.count())
                        .select_from(SalesOrder)
                        .where(SalesOrder.status.in_((30, 40)))
                    ).scalar_one()
                ),
            )
        return DashboardResult(
            sections=sections,
            meta={
                "financial_included": financial,
                "operational_included": operational,
                "generated_at": generated_at,
                "as_of": as_of,
            },
        )

    def _cash_at_bank(self, as_of: date) -> CashAtBank:
        """Normal balances of the distinct GL accounts behind bank rows."""
        bank_accounts = list(self._session.execute(select(BankAccount)).scalars().all())
        accounts = AccountService(self._session)
        gl_labels: dict[uuid.UUID, tuple[str | None, str | None]] = {}
        per_account: list[CashAtBankAccount] = []
        seen_gl: set[uuid.UUID] = set()
        total = ZERO
        for bank_account in bank_accounts:
            gl_id = bank_account.gl_account_id
            if gl_id in seen_gl:
                continue
            seen_gl.add(gl_id)
            if gl_id not in gl_labels:
                account = self._session.get(Account, gl_id)
                gl_labels[gl_id] = (
                    (account.code, account.name) if account is not None else (None, None)
                )
            code, name = gl_labels[gl_id]
            balance = accounts.get_balance(gl_id, as_at=as_of).balance
            total += balance
            per_account.append(
                CashAtBankAccount(
                    bank_account_id=bank_account.id,
                    bank_account_name=bank_account.name,
                    gl_account_id=gl_id,
                    gl_account_code=code,
                    gl_account_name=name,
                    balance=round_line_money(balance),
                )
            )
        per_account.sort(key=lambda r: (r.gl_account_code or "", str(r.gl_account_id)))
        return CashAtBank(
            total=round_line_money(total),
            per_account=per_account,
            note="per GL account balances",
        )

    def _receipts_by_week(self, as_of: date) -> list[ReceiptsByWeek]:
        current_monday = as_of - timedelta(days=as_of.weekday())
        week_starts = [
            current_monday - timedelta(weeks=offset) for offset in range(RECEIPTS_WEEKS - 1, -1, -1)
        ]
        quantities: dict[date, Decimal] = {week: ZERO for week in week_starts}
        window_start = week_starts[0]
        for receipt_date, quantity in self._session.execute(
            select(GoodsReceipt.receipt_date, GoodsReceiptLine.quantity)
            .join(
                GoodsReceiptLine,
                GoodsReceiptLine.goods_receipt_id == GoodsReceipt.id,
            )
            .where(
                GoodsReceipt.status == RECEIPT_STATUS_POSTED,
                GoodsReceipt.receipt_date >= window_start,
                GoodsReceipt.receipt_date < week_starts[-1] + timedelta(weeks=1),
            )
        ).all():
            if receipt_date > as_of:
                continue
            monday = receipt_date - timedelta(days=receipt_date.weekday())
            if monday in quantities:
                quantities[monday] += Decimal(str(quantity))
        return [ReceiptsByWeek(week_start=week, quantity=quantities[week]) for week in week_starts]

    def _reorder_watch(self, as_of: date) -> list[ReorderWatchRow]:
        links = list(self._session.execute(select(ProductWarehouse)).scalars().all())
        if not links:
            return []
        effective = ProductWarehousePolicyService(self._session).effective_for_links(
            links, today=as_of
        )
        positions = InventoryPositionService(self._session).bulk_for_links(links)
        product_labels: dict[uuid.UUID, tuple[str, str]] = {}
        warehouse_labels: dict[uuid.UUID, tuple[str, str]] = {}
        watch: list[ReorderWatchRow] = []
        for link in links:
            eff = effective.get(link.id)
            if eff is None or eff.effective_reorder_point is None:
                continue
            position = positions.get((link.product_id, link.warehouse_id))
            inventory_position = position.inventory_position if position else ZERO
            if inventory_position >= eff.effective_reorder_point:
                continue
            if link.product_id not in product_labels:
                product = self._session.get(Product, link.product_id)
                product_labels[link.product_id] = (
                    (product.sku, product.description) if product else ("", "")
                )
            if link.warehouse_id not in warehouse_labels:
                warehouse = self._session.get(Warehouse, link.warehouse_id)
                warehouse_labels[link.warehouse_id] = (
                    (warehouse.code, warehouse.name) if warehouse else ("", "")
                )
            product_code, product_name = product_labels[link.product_id]
            warehouse_code, warehouse_name = warehouse_labels[link.warehouse_id]
            watch.append(
                ReorderWatchRow(
                    product_id=link.product_id,
                    product_code=product_code,
                    product_name=product_name,
                    warehouse_id=link.warehouse_id,
                    warehouse_code=warehouse_code,
                    warehouse_name=warehouse_name,
                    inventory_position=inventory_position,
                    effective_rop=eff.effective_reorder_point,
                    gap=eff.effective_reorder_point - inventory_position,
                )
            )
        watch.sort(key=lambda r: (-r.gap, r.product_code, r.warehouse_code))
        return watch[:REORDER_WATCH_LIMIT]


__all__ = [
    "RECEIPTS_WEEKS",
    "REORDER_WATCH_LIMIT",
    "UNCATEGORISED_LABEL",
    "ApDue30d",
    "ArOverdue",
    "CashAtBank",
    "CashAtBankAccount",
    "DashboardResult",
    "DashboardService",
    "OpenOrders",
    "ReceiptsByWeek",
    "ReorderWatchRow",
    "StockByCategory",
    "StockValuationSummary",
]
