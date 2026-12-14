"""Real ``CreditExposurePort`` adapter (feature 17, O2C-17).

Supplies the invoice/payment side of feature 15's single credit
calculation: unpaid sales-invoice balances (live open balances net of
receipts, credit applications and write-offs) and unapplied customer
credit. The acknowledged-not-yet-invoiced order value stays in
``CreditService`` — there is still one calculation, not one per caller.
Feature 15's ``StubCreditExposurePort`` remains for injected tests.
"""

from __future__ import annotations

import uuid
from decimal import Decimal

from sqlalchemy.orm import Session

from app.domains.sales.invoices.balances import (
    customer_unapplied_credit_total,
    customer_unpaid_total,
)


class SalesInvoiceCreditExposurePort:
    """Live AR balances behind feature 15's credit port."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def balances_for(self, customer_id: uuid.UUID) -> tuple[Decimal, Decimal]:
        """Return ``(unpaid invoice balances, unapplied customer credit)``."""
        return (
            customer_unpaid_total(self._session, customer_id),
            customer_unapplied_credit_total(self._session, customer_id),
        )


__all__ = ["SalesInvoiceCreditExposurePort"]
