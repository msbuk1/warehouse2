"""Record-type registry for attachments (X-32).

Each allowlisted record type maps to the permission that lets an actor view
the record and the permission that lets an actor edit it (and therefore
upload or supersede its attachments). Attachment access always needs the
``documents:attachment:*`` scope on top of the record permission.

Existence checkers are wired per ``owner_feature`` when the owning
feature creates its table (a callable taking the session and the record id
and returning whether the record exists), so uploads to a missing record
can be rejected with 404. Supplier and customer checkers are wired by
feature 05 and the journal checker by feature 06; the remaining types
still carry ``None`` and accept record ids unchecked until their tables land.

TODO: wire the remaining existence checkers per ``owner_feature`` when the
owning feature's table lands (10 goods receipts,
17 sales invoices/credit notes/receipts).
The payment checker was wired by feature 12, the shipment checker by
feature 16, and the stock-count checker by feature 20.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING

from sqlalchemy import select

from app.core.errors import UnprocessableError

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

ATTACHMENT_VIEW_PERMISSION = "documents:attachment:view"
ATTACHMENT_UPLOAD_PERMISSION = "documents:attachment:upload"

ExistenceChecker = Callable[["Session", object], bool]


def _as_uuid(record_id: object) -> uuid.UUID | None:
    if isinstance(record_id, uuid.UUID):
        return record_id
    if isinstance(record_id, str):
        try:
            return uuid.UUID(record_id)
        except ValueError:
            return None
    return None


def _supplier_exists(session: Session, record_id: object) -> bool:
    """Whether a supplier row exists (feature 05)."""

    from app.domains.partners.models import Supplier

    supplier_id = _as_uuid(record_id)
    if supplier_id is None:
        return False
    return (
        session.execute(select(Supplier.id).where(Supplier.id == supplier_id)).scalar_one_or_none()
        is not None
    )


def _journal_exists(session: Session, record_id: object) -> bool:
    """Whether a journal entry row exists (feature 06)."""

    from app.domains.finance.ledger.models import JournalEntry

    journal_id = _as_uuid(record_id)
    if journal_id is None:
        return False
    return (
        session.execute(
            select(JournalEntry.id).where(JournalEntry.id == journal_id)
        ).scalar_one_or_none()
        is not None
    )


def _purchase_order_exists(session: Session, record_id: object) -> bool:
    """Whether a purchase order row exists (feature 09)."""

    from app.domains.purchasing.orders.models import PurchaseOrder

    order_id = _as_uuid(record_id)
    if order_id is None:
        return False
    return (
        session.execute(
            select(PurchaseOrder.id).where(PurchaseOrder.id == order_id)
        ).scalar_one_or_none()
        is not None
    )


def _purchase_invoice_exists(session: Session, record_id: object) -> bool:
    """Whether a purchase invoice row exists (feature 11)."""

    from app.domains.purchasing.invoices.models import PurchaseInvoice

    invoice_id = _as_uuid(record_id)
    if invoice_id is None:
        return False
    return (
        session.execute(
            select(PurchaseInvoice.id).where(PurchaseInvoice.id == invoice_id)
        ).scalar_one_or_none()
        is not None
    )


def _payment_exists(session: Session, record_id: object) -> bool:
    """Whether a payment row exists (feature 12)."""

    from app.domains.finance.payments.models import Payment

    payment_id = _as_uuid(record_id)
    if payment_id is None:
        return False
    return (
        session.execute(select(Payment.id).where(Payment.id == payment_id)).scalar_one_or_none()
        is not None
    )


def _sales_order_exists(session: Session, record_id: object) -> bool:
    """Whether a sales order row exists (feature 15)."""

    from app.domains.sales.orders.models import SalesOrder

    order_id = _as_uuid(record_id)
    if order_id is None:
        return False
    return (
        session.execute(select(SalesOrder.id).where(SalesOrder.id == order_id)).scalar_one_or_none()
        is not None
    )


def _shipment_exists(session: Session, record_id: object) -> bool:
    """Whether a shipment row exists (feature 16)."""

    from app.domains.sales.fulfilment.models import Shipment

    shipment_id = _as_uuid(record_id)
    if shipment_id is None:
        return False
    return (
        session.execute(select(Shipment.id).where(Shipment.id == shipment_id)).scalar_one_or_none()
        is not None
    )


def _sales_invoice_exists(session: Session, record_id: object) -> bool:
    """Whether a sales invoice / credit note row exists (feature 17)."""

    from app.domains.sales.invoices.models import SalesInvoice

    invoice_id = _as_uuid(record_id)
    if invoice_id is None:
        return False
    return (
        session.execute(
            select(SalesInvoice.id).where(SalesInvoice.id == invoice_id)
        ).scalar_one_or_none()
        is not None
    )


def _sales_return_exists(session: Session, record_id: object) -> bool:
    """Whether a sales return row exists (feature 17)."""

    from app.domains.sales.invoices.models import SalesReturn

    return_id = _as_uuid(record_id)
    if return_id is None:
        return False
    return (
        session.execute(
            select(SalesReturn.id).where(SalesReturn.id == return_id)
        ).scalar_one_or_none()
        is not None
    )


def _stock_count_exists(session: Session, record_id: object) -> bool:
    """Whether a stock-count row exists (feature 20)."""

    from app.domains.inventory.counts.models import StockCount

    count_id = _as_uuid(record_id)
    if count_id is None:
        return False
    return (
        session.execute(select(StockCount.id).where(StockCount.id == count_id)).scalar_one_or_none()
        is not None
    )


def _customer_exists(session: Session, record_id: object) -> bool:
    """Whether a customer row exists (feature 05)."""

    from app.domains.partners.models import Customer

    customer_id = _as_uuid(record_id)
    if customer_id is None:
        return False
    return (
        session.execute(select(Customer.id).where(Customer.id == customer_id)).scalar_one_or_none()
        is not None
    )


@dataclass(frozen=True)
class RecordTypeDefinition:
    """One allowlisted attachment target."""

    record_type: str
    label: str
    view_permission: str
    edit_permission: str
    owner_feature: str
    # TODO(owner_feature): wire when the owning feature creates its table.
    existence_checker: ExistenceChecker | None = None


RECORD_TYPES: dict[str, RecordTypeDefinition] = {
    definition.record_type: definition
    for definition in (
        RecordTypeDefinition(
            "purchase_order",
            "Purchase order",
            "purchasing:order:view",
            "purchasing:order:edit",
            "09 - purchase orders",
            existence_checker=_purchase_order_exists,
        ),
        RecordTypeDefinition(
            "goods_receipt",
            "Goods receipt",
            "purchasing:receipt:view",
            "purchasing:receipt:edit",
            "10 - goods receipt and discrepancies",
        ),
        RecordTypeDefinition(
            "purchase_invoice",
            "Purchase invoice",
            "purchasing:invoice:view",
            "purchasing:invoice:edit",
            "11 - purchase invoices and three-way match",
            existence_checker=_purchase_invoice_exists,
        ),
        RecordTypeDefinition(
            "supplier",
            "Supplier",
            "partners:supplier:view",
            "partners:supplier:edit",
            "05 - supplier and customer master",
            existence_checker=_supplier_exists,
        ),
        RecordTypeDefinition(
            "sales_order",
            "Sales order",
            "sales:order:view",
            "sales:order:edit",
            "15 - sales orders credit and acknowledgment",
            existence_checker=_sales_order_exists,
        ),
        RecordTypeDefinition(
            "shipment",
            "Shipment",
            "sales:shipment:view",
            "sales:shipment:edit",
            "16 - allocation picking packing and shipping",
            existence_checker=_shipment_exists,
        ),
        RecordTypeDefinition(
            "sales_invoice",
            "Sales invoice",
            "sales:invoice:view",
            "sales:invoice:edit",
            "17 - sales invoices receipts credit notes and returns",
            existence_checker=_sales_invoice_exists,
        ),
        RecordTypeDefinition(
            # Credit notes are the same aggregate as sales invoices (R2R-17),
            # so they share its view/edit permissions.
            "credit_note",
            "Credit note",
            "sales:invoice:view",
            "sales:invoice:edit",
            "17 - sales invoices receipts credit notes and returns",
            existence_checker=_sales_invoice_exists,
        ),
        RecordTypeDefinition(
            "sales_return",
            "Sales return",
            "sales:return:view",
            "sales:return:process",
            "17 - sales invoices receipts credit notes and returns",
            existence_checker=_sales_return_exists,
        ),
        RecordTypeDefinition(
            # A posted payment's edit scope is its create scope (like a
            # journal): attachments upload against the payment:create right.
            "payment",
            "Payment",
            "purchasing:payment:view",
            "purchasing:payment:create",
            "12 - supplier payments returns and performance / "
            "17 - sales invoices receipts credit notes and returns",
            existence_checker=_payment_exists,
        ),
        RecordTypeDefinition(
            # A journal's edit scope is its create scope (R2R-09).
            "journal",
            "Journal",
            "accounting:journal:view",
            "accounting:journal:create",
            "06 - ledger core",
            existence_checker=_journal_exists,
        ),
        RecordTypeDefinition(
            "stock_count",
            "Stock count",
            "inventory:count:view",
            "inventory:count:edit",
            "20 - stock counts",
            existence_checker=_stock_count_exists,
        ),
        RecordTypeDefinition(
            "customer",
            "Customer",
            "partners:customer:view",
            "partners:customer:edit",
            "05 - supplier and customer master",
            existence_checker=_customer_exists,
        ),
    )
}

RECORD_TYPE_NAMES: tuple[str, ...] = tuple(RECORD_TYPES)


def get_record_type(record_type: str) -> RecordTypeDefinition:
    """Return the registry entry or reject the type with 422 (X-32)."""

    definition = RECORD_TYPES.get(record_type)
    if definition is None:
        allowed = ", ".join(sorted(RECORD_TYPES))
        raise UnprocessableError(
            f"Unknown attachment record_type {record_type!r}. Allowed types: {allowed}."
        )
    return definition
