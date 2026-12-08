"""Record-type registry for attachments (X-32).

Each allowlisted record type maps to the permission that lets an actor view
the record and the permission that lets an actor edit it (and therefore
upload or supersede its attachments). Attachment access always needs the
``documents:attachment:*`` scope on top of the record permission.

Existence checkers are ``None`` in v1: none of the twelve record tables
exists yet. Each entry names the owning feature in ``owner_feature``; that
feature must wire an existence checker (a callable taking the session and
the record id and returning whether the record exists) when it creates its
table, so uploads to a missing record can be rejected with 404. Until then
record ids are accepted unchecked.

TODO: wire existence checkers per ``owner_feature`` when the owning
feature's table lands (09 purchase orders, 10 goods receipts, 11 purchase
invoices, 05 supplier/customer master, 15 sales orders, 16 shipments, 17
sales invoices/credit notes/receipts, 12 supplier payments, 06 journals,
20 stock counts).
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING

from app.core.errors import UnprocessableError

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

ATTACHMENT_VIEW_PERMISSION = "documents:attachment:view"
ATTACHMENT_UPLOAD_PERMISSION = "documents:attachment:upload"

ExistenceChecker = Callable[["Session", object], bool]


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
        ),
        RecordTypeDefinition(
            "supplier",
            "Supplier",
            "partners:supplier:view",
            "partners:supplier:edit",
            "05 - supplier and customer master",
        ),
        RecordTypeDefinition(
            "sales_order",
            "Sales order",
            "sales:order:view",
            "sales:order:edit",
            "15 - sales orders credit and acknowledgment",
        ),
        RecordTypeDefinition(
            "shipment",
            "Shipment",
            "sales:shipment:view",
            "sales:shipment:edit",
            "16 - allocation picking packing and shipping",
        ),
        RecordTypeDefinition(
            "sales_invoice",
            "Sales invoice",
            "sales:invoice:view",
            "sales:invoice:edit",
            "17 - sales invoices receipts credit notes and returns",
        ),
        RecordTypeDefinition(
            # Credit notes are the same aggregate as sales invoices (R2R-17),
            # so they share its view/edit permissions.
            "credit_note",
            "Credit note",
            "sales:invoice:view",
            "sales:invoice:edit",
            "17 - sales invoices receipts credit notes and returns",
        ),
        RecordTypeDefinition(
            "payment",
            "Payment",
            "accounting:payment:view",
            "accounting:payment:edit",
            "12 - supplier payments returns and performance / "
            "17 - sales invoices receipts credit notes and returns",
        ),
        RecordTypeDefinition(
            # A journal's edit scope is its create scope (R2R-09).
            "journal",
            "Journal",
            "accounting:journal:view",
            "accounting:journal:create",
            "06 - ledger core",
        ),
        RecordTypeDefinition(
            "stock_count",
            "Stock count",
            "inventory:count:view",
            "inventory:count:edit",
            "20 - stock counts",
        ),
        RecordTypeDefinition(
            "customer",
            "Customer",
            "partners:customer:view",
            "partners:customer:edit",
            "05 - supplier and customer master",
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
