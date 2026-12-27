"""Attachment providers for SMTP document emailing (design section 5).

One :class:`PdfProvider` protocol, registered in a module-level tuple that
``enqueue()`` resolves through, so adding a document type is one class plus
one ``message_template`` code. Three document types are registered:

* ``StatementPdfProvider`` attaches the statement blob stored when the
  statement was rendered (same sha/size integrity check as the download
  route) — no re-render; the statement PDF is versioned and stored.
* ``SalesInvoicePdfProvider`` renders the designer default-template family
  sales invoice PDF, mirroring ``DocumentDesignService.generate_po_pdf``
  (resolve template -> ``render_pdf()`` -> bytes) without writing anything
  back to the invoice.
* ``AcknowledgementPdfProvider`` reuses the existing acknowledgement
  PDF path (``sales_order_acknowledgement`` template, one renderer shared
  with the PDF route) and enforces the route's acknowledged-only rule, so an
  order that was never acknowledged — or was cancelled — fails at enqueue
  with ``not_acknowledged`` instead of queueing a broken send.

All three render their PDF at queue time; the caller stores the returned
bytes content-addressed, and the worker only ever attaches an
already-rendered blob (amendment 1).
"""

from __future__ import annotations

import hashlib
import uuid
from dataclasses import dataclass
from typing import Any, ClassVar, Protocol

from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.documents.fields import format_value
from app.domains.documents.models import DocumentLogo
from app.domains.documents.render_pdf import render_pdf as render_design_pdf
from app.domains.documents.services import DocumentDesignService
from app.domains.finance.creditcontrol.models import Statement
from app.domains.partners.models import Customer
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.sales.invoices.models import SalesInvoice

STATEMENT_NOT_RENDERED = "statement_not_rendered"


@dataclass(frozen=True)
class DocumentPayload:
    """Everything ``enqueue()`` snapshots from one loaded document."""

    document_type: str
    document_id: uuid.UUID
    partner_id: uuid.UUID
    to_address: str | None
    filename_stem: str
    values: dict[str, str]
    document: Any


class PdfProvider(Protocol):
    """Load one document and produce its frozen PDF attachment bytes."""

    document_type: ClassVar[str]

    def load(self, session: Session, document_id: uuid.UUID) -> DocumentPayload: ...

    def render_pdf(self, session: Session, payload: DocumentPayload) -> tuple[bytes, str]: ...


def _money_text(value: Any) -> str:
    """Format a Decimal amount through the shared document formatter (no floats)."""

    return format_value("money", "gbp_2dp", value)


def _date_text(value: Any) -> str:
    """Format a date through the shared document formatter (ISO)."""

    return format_value("date", "iso", value)


def _logo_bytes(session: Session, storage: AttachmentStorage, profile: Any) -> bytes | None:
    """Company logo bytes from storage, ``None`` when absent or missing."""

    if profile.logo_id is None:
        return None
    logo = session.get(DocumentLogo, profile.logo_id)
    if logo is None:
        return None
    try:
        return storage.read(logo.sha256)
    except FileNotFoundError:
        return None


class SalesInvoicePdfProvider:
    """Render a sales invoice through the designer default-template family.

    Mirrors ``DocumentDesignService.generate_po_pdf`` (resolve template ->
    ``render_pdf()`` -> bytes) but stores nothing on the invoice: the
    emailing slice only reads the invoice. The caller stores the returned
    bytes content-addressed at queue time.
    """

    document_type: ClassVar[str] = "SALES_INVOICE"

    def __init__(self, *, settings: Settings) -> None:
        self._settings = settings
        self._storage = AttachmentStorage(settings.attachment_root)

    def _service(self, session: Session) -> DocumentDesignService:
        return DocumentDesignService(
            session,
            self._storage,
            max_bytes=self._settings.attachment_max_bytes,
            max_per_record=self._settings.attachment_max_per_record,
        )

    def load(self, session: Session, document_id: uuid.UUID) -> DocumentPayload:
        invoice = session.get(SalesInvoice, document_id)
        if invoice is None:
            raise NotFoundError("Sales invoice not found.")
        customer = session.get(Customer, invoice.customer_id)
        if customer is None:  # pragma: no cover - the invoice FK guarantees the customer
            raise NotFoundError("Customer not found.")
        return DocumentPayload(
            document_type=self.document_type,
            document_id=invoice.id,
            partner_id=invoice.customer_id,
            to_address=customer.email,
            filename_stem=invoice.document_number,
            values={
                "document_number": invoice.document_number,
                "partner_name": customer.name,
                "amount_due": _money_text(invoice.grand_total),
                "due_date": _date_text(invoice.due_date),
            },
            document=invoice,
        )

    def render_pdf(self, session: Session, payload: DocumentPayload) -> tuple[bytes, str]:
        service = self._service(session)
        data, invoice = service.invoice_data(payload.document_id)
        template = service.resolve_template("sales_invoice", customer_id=invoice.customer_id)
        resolved = service.resolve(template, data, sample=False)
        profile = service.get_profile()
        pdf_bytes = render_design_pdf(resolved, _logo_bytes(session, self._storage, profile))
        return pdf_bytes, f"{payload.filename_stem}.pdf"


class StatementPdfProvider:
    """Attach the stored statement blob; never re-render (versioned PDF)."""

    document_type: ClassVar[str] = "STATEMENT"

    def __init__(self, *, settings: Settings) -> None:
        self._settings = settings
        self._storage = AttachmentStorage(settings.attachment_root)

    def load(self, session: Session, document_id: uuid.UUID) -> DocumentPayload:
        statement = session.get(Statement, document_id)
        if statement is None:
            raise NotFoundError("Statement not found.")
        customer = session.get(Customer, statement.customer_id)
        if customer is None:  # pragma: no cover - the statement FK guarantees the customer
            raise NotFoundError("Customer not found.")
        return DocumentPayload(
            document_type=self.document_type,
            document_id=statement.id,
            partner_id=statement.customer_id,
            to_address=customer.email,
            filename_stem=f"statement-{statement.id}",
            values={
                "document_number": f"statement-{statement.id}",
                "partner_name": customer.name,
                "amount_due": _money_text(statement.closing_balance),
                "due_date": _date_text(statement.period_to),
            },
            document=statement,
        )

    def render_pdf(self, session: Session, payload: DocumentPayload) -> tuple[bytes, str]:
        statement: Statement = payload.document
        if statement.status != "RENDERED":
            raise ConflictError(
                "The statement has not been rendered yet.",
                details={
                    "reason": STATEMENT_NOT_RENDERED,
                    "statement_id": str(statement.id),
                    "status": statement.status,
                },
            )
        if not statement.sha256 or statement.byte_size is None:
            raise ConflictError(
                "The statement file is missing from storage.",
                details={
                    "reason": "statement_file_missing",
                    "statement_id": str(statement.id),
                },
            )
        try:
            data = self._storage.read(statement.sha256)
        except FileNotFoundError:
            raise ConflictError(
                "The statement file is missing from storage.",
                details={
                    "reason": "statement_file_missing",
                    "statement_id": str(statement.id),
                },
            ) from None
        if len(data) != statement.byte_size or hashlib.sha256(data).hexdigest() != statement.sha256:
            raise ConflictError(
                "Statement content failed integrity verification.",
                details={
                    "reason": "statement_integrity_failed",
                    "statement_id": str(statement.id),
                },
            )
        return data, f"{payload.filename_stem}.pdf"


class AcknowledgementPdfProvider:
    """Render a sales order acknowledgement through the existing PDF path.

    Data assembly and the acknowledged-only rule come from
    ``DocumentDesignService.acknowledgement_data`` and the template from
    ``resolve_template("sales_order_acknowledgement", ...)`` — the same calls
    the acknowledgement PDF route makes, so the email attachment and
    ``POST /documents/sales-orders/{id}/acknowledgement.pdf`` cannot drift
    apart and no second renderer exists. Nothing is written back to the
    order; the caller stores the returned bytes content-addressed at queue
    time.
    """

    document_type: ClassVar[str] = "SALES_ACKNOWLEDGEMENT"

    def __init__(self, *, settings: Settings) -> None:
        self._settings = settings
        self._storage = AttachmentStorage(settings.attachment_root)

    def _service(self, session: Session) -> DocumentDesignService:
        return DocumentDesignService(
            session,
            self._storage,
            max_bytes=self._settings.attachment_max_bytes,
            max_per_record=self._settings.attachment_max_per_record,
        )

    def load(self, session: Session, document_id: uuid.UUID) -> DocumentPayload:
        # 404 for an unknown order, 409 ``not_acknowledged`` for an order that
        # was never acknowledged or has been cancelled — the PDF route's rule.
        _data, order = self._service(session).acknowledgement_data(document_id)
        customer_id = order.customer_id
        if customer_id is None:
            raise UnprocessableError(
                "This sales order has no customer to email.",
                details={"reason": "no_customer_on_document", "order_id": str(order.id)},
            )
        customer = session.get(Customer, customer_id)
        if customer is None:  # pragma: no cover - the order FK guarantees the customer
            raise NotFoundError("Customer not found.")
        return DocumentPayload(
            document_type=self.document_type,
            document_id=order.id,
            partner_id=customer_id,
            to_address=customer.email,
            filename_stem=order.document_number,
            values={
                "document_number": order.document_number,
                "partner_name": customer.name,
                "amount_due": _money_text(order.grand_total),
                "due_date": _date_text(order.required_date),
            },
            document=order,
        )

    def render_pdf(self, session: Session, payload: DocumentPayload) -> tuple[bytes, str]:
        service = self._service(session)
        data, order = service.acknowledgement_data(payload.document_id)
        template = service.resolve_template(
            "sales_order_acknowledgement",
            customer_id=order.customer_id,
        )
        resolved = service.resolve(template, data, sample=False)
        profile = service.get_profile()
        pdf_bytes = render_design_pdf(resolved, _logo_bytes(session, self._storage, profile))
        return pdf_bytes, f"{payload.filename_stem}.pdf"


PROVIDER_CLASSES: tuple[
    type[SalesInvoicePdfProvider] | type[StatementPdfProvider] | type[AcknowledgementPdfProvider],
    ...,
] = (
    SalesInvoicePdfProvider,
    StatementPdfProvider,
    AcknowledgementPdfProvider,
)


def provider_for(document_type: str, *, settings: Settings) -> PdfProvider | None:
    """Resolve one registered provider by document type, or ``None`` when unsupported."""

    for provider_class in PROVIDER_CLASSES:
        if provider_class.document_type == document_type:
            return provider_class(settings=settings)
    return None


__all__ = [
    "PROVIDER_CLASSES",
    "STATEMENT_NOT_RENDERED",
    "AcknowledgementPdfProvider",
    "DocumentPayload",
    "PdfProvider",
    "SalesInvoicePdfProvider",
    "StatementPdfProvider",
    "provider_for",
]
