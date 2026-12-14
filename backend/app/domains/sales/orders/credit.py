"""The one credit calculation for sales orders (O2C-17, ADR-0030 DEC-31).

``CreditService.exposure`` is the single implementation of the exposure
formula — unpaid invoice balances + acknowledged/partially-fulfilled order
value not yet invoiced - unapplied customer credit — and ``check`` turns it
into the acknowledgment decision: over the limit blocks by default, a
``sales:credit:override`` permission with a reason may proceed (audited by
the caller), and a warn-only customer warns but proceeds. The
invoice/payment side does not exist yet (feature 17), so it sits behind
``CreditExposurePort`` with a zero-returning stub adapter as the default;
the open-order side is read from the sales-order tables this feature owns.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from decimal import Decimal
from typing import Protocol

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import PermissionDeniedError, UnprocessableError
from app.domains.partners.models import Customer
from app.domains.platform.money import ZERO, round_line_money
from app.domains.sales.orders.models import SalesOrder

CREDIT_OVERRIDE_PERMISSION = "sales:credit:override"

# Statuses whose value is committed but not yet invoiced (feature 17 refines
# this with line-level uninvoiced values once invoicing exists).
_OPEN_ORDER_STATUSES = (30, 40, 60)


class CreditExposurePort(Protocol):
    """Invoice/payment-side balances for one customer (feature 17 supplies it)."""

    def balances_for(self, customer_id: uuid.UUID) -> tuple[Decimal, Decimal]:
        """Return ``(unpaid invoice balances, unapplied customer credit)``."""
        ...


class StubCreditExposurePort:
    """Zero adapter until feature 17; tests may inject fixed balances."""

    def __init__(
        self,
        *,
        unpaid_invoice_balances: Decimal = ZERO,
        unapplied_credit: Decimal = ZERO,
    ) -> None:
        self._unpaid = unpaid_invoice_balances
        self._unapplied = unapplied_credit

    def balances_for(self, customer_id: uuid.UUID) -> tuple[Decimal, Decimal]:
        _ = customer_id
        return self._unpaid, self._unapplied


@dataclass(frozen=True)
class CreditExposure:
    """The O2C-17 breakdown for one customer at one moment."""

    unpaid_invoices: Decimal
    open_order_value: Decimal
    unapplied_credit: Decimal
    exposure: Decimal
    credit_limit: Decimal
    warn_only: bool

    @property
    def over_limit(self) -> bool:
        return self.exposure > self.credit_limit

    @property
    def headroom(self) -> Decimal:
        return round_line_money(self.credit_limit - self.exposure)


@dataclass(frozen=True)
class CreditCheck:
    """The acknowledgment decision: proceed clean, warn, override, or block."""

    exposure: CreditExposure
    allowed: bool
    warning: str | None
    override_used: bool


class CreditService:
    """Computes exposure and decides acknowledgment credit clearance (O2C-17)."""

    def __init__(self, session: Session, port: CreditExposurePort | None = None) -> None:
        self._session = session
        self._port = port if port is not None else StubCreditExposurePort()

    def exposure(
        self,
        customer: Customer,
        *,
        candidate_order: SalesOrder | None = None,
    ) -> CreditExposure:
        """Exposure including the candidate order's would-be committed value."""

        unpaid, unapplied = self._port.balances_for(customer.id)
        open_value = self._open_order_value(customer.id, exclude_id=None)
        if candidate_order is not None:
            # The candidate itself is not yet in an acknowledged status, so
            # its grand total is added explicitly; already-acknowledged
            # candidates (never the case at acknowledge time) are excluded
            # from the table sum above to avoid double counting.
            open_value = self._open_order_value(customer.id, exclude_id=candidate_order.id)
            open_value += candidate_order.grand_total
        exposure = round_line_money(unpaid + open_value - unapplied)
        return CreditExposure(
            unpaid_invoices=round_line_money(unpaid),
            open_order_value=round_line_money(open_value),
            unapplied_credit=round_line_money(unapplied),
            exposure=exposure,
            credit_limit=round_line_money(customer.credit_limit),
            warn_only=customer.credit_warn_only,
        )

    def check(
        self,
        customer: Customer,
        *,
        candidate_order: SalesOrder | None = None,
        permissions: frozenset[str] = frozenset(),
        override_reason: str | None = None,
    ) -> CreditCheck:
        """Decide whether acknowledgment may proceed under the credit limit.

        Over-limit outcomes, in order: warn-only customers proceed with a
        warning; an override reason proceeds only with the
        ``sales:credit:override`` permission (audited by the caller);
        anything else is not allowed and the caller blocks the command.
        """

        breakdown = self.exposure(customer, candidate_order=candidate_order)
        if not breakdown.over_limit:
            return CreditCheck(exposure=breakdown, allowed=True, warning=None, override_used=False)
        if breakdown.warn_only:
            return CreditCheck(
                exposure=breakdown,
                allowed=True,
                warning=(
                    f"Credit exposure {breakdown.exposure} exceeds the customer's "
                    f"credit limit {breakdown.credit_limit} (warn-only); proceeding."
                ),
                override_used=False,
            )
        if override_reason is not None and not (
            isinstance(override_reason, str) and override_reason.strip()
        ):
            # An override was attempted (possibly with a blank reason): the
            # reason is mandatory, so this is a validation failure, not a
            # plain credit block.
            self.require_override_reason(override_reason)
        cleaned_reason = override_reason.strip() if isinstance(override_reason, str) else ""
        if cleaned_reason:
            if CREDIT_OVERRIDE_PERMISSION not in permissions:
                raise PermissionDeniedError(
                    "You do not have permission to override the credit limit.",
                    details={
                        "required_scope": CREDIT_OVERRIDE_PERMISSION,
                        "field": "credit_override_reason",
                    },
                )
            return CreditCheck(exposure=breakdown, allowed=True, warning=None, override_used=True)
        return CreditCheck(exposure=breakdown, allowed=False, warning=None, override_used=False)

    def require_override_reason(self, reason: str | None) -> str:
        """Validate an override reason supplied with a would-be override."""

        cleaned = reason.strip() if isinstance(reason, str) else ""
        if not cleaned:
            raise UnprocessableError(
                "A credit-limit override requires a reason.",
                details={"field": "credit_override_reason", "reason": "missing_reason"},
            )
        if len(cleaned) > 500:
            raise UnprocessableError(
                "credit_override_reason must be at most 500 characters.",
                details={"field": "credit_override_reason"},
            )
        return cleaned

    def _open_order_value(self, customer_id: uuid.UUID, *, exclude_id: uuid.UUID | None) -> Decimal:
        statement = select(func.coalesce(func.sum(SalesOrder.grand_total), ZERO)).where(
            SalesOrder.customer_id == customer_id,
            SalesOrder.status.in_(_OPEN_ORDER_STATUSES),
        )
        if exclude_id is not None:
            statement = statement.where(SalesOrder.id != exclude_id)
        total = self._session.execute(statement).scalar_one()
        return Decimal(str(total or ZERO))


__all__ = [
    "CREDIT_OVERRIDE_PERMISSION",
    "CreditCheck",
    "CreditExposure",
    "CreditExposurePort",
    "CreditService",
    "StubCreditExposurePort",
]
