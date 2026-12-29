"""Document designer use cases (DOC-01..07; feature 28).

The single write path for company profiles, logos and templates, and the one
resolver both renderers consume. Template resolution is party-aware:
explicit ``template_id`` wins, then the party default (supplier for purchase
orders, customer for sales-order acknowledgements), then the doctype global
default.
"""

from __future__ import annotations

import io
import re
import uuid
from collections.abc import Sequence
from datetime import date
from decimal import Decimal
from typing import Any, BinaryIO

from reportlab.graphics.barcode.qr import qrencoder
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import ConflictError, NotFoundError, PermissionDeniedError, UnprocessableError
from app.core.field_crypto import FieldCipher
from app.domains.charges.models import DocumentChargeMixin
from app.domains.documents import fields as fields_mod
from app.domains.documents.models import (
    CompanyDocumentProfile,
    DocumentLogo,
    DocumentTemplate,
)
from app.domains.documents.printed_text import built_in_text
from app.domains.documents.render_pdf import render_pdf
from app.domains.documents.schemas import DEFAULT_COLOUR, TemplateLayout
from app.domains.finance.banking.models import BankAccount
from app.domains.finance.banking.services import REVEAL_SCOPE, BankAccountService
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.partners.incoterms import IncotermChoice
from app.domains.partners.models import Customer, PaymentTerm, Supplier
from app.domains.platform.attachments.service import AttachmentService
from app.domains.platform.attachments.storage import (
    AttachmentStorage,
    sanitise_filename,
    validate_file_type,
)
from app.domains.platform.audit import AuditService
from app.domains.platform.money import ZERO, line_vat, round_line_money
from app.domains.purchasing.orders.models import STATUS_LABELS, PurchaseOrder
from app.domains.sales.fulfilment.models import Shipment, ShipmentPackage
from app.domains.sales.invoices.models import (
    STATUS_LABELS as SALES_INVOICE_STATUS_LABELS,
)
from app.domains.sales.invoices.models import SalesInvoice
from app.domains.sales.orders.models import SalesOrder
from app.domains.warehouse.models import Location, Warehouse

UNSET: Any = object()

_INVOICE_TYPE_LABELS = {"INVOICE": "Invoice", "CREDIT_NOTE": "Credit note"}

_PROFILE_FIELDS = (
    "company_name",
    "address_line1",
    "address_line2",
    "city",
    "county",
    "postcode",
    "country_code",
    "company_registration_number",
    "registered_in",
    "registered_office",
    "vat_registration_number",
    "phone",
    "email",
    "accounts_payable_email",
    "purchase_terms_location",
    "invoice_terms",
    "payment_note",
)

_LOCATION_TYPE_LABELS = {
    "STANDARD": "Standard",
    "BULK": "Bulk",
    "PICKING": "Picking",
    "STAGING": "Staging",
    "DAMAGED": "Damaged",
    "QC_HOLD": "QC Hold",
    "IN_TRANSIT": "In Transit",
}

_LOGO_EXTENSIONS = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg"}


def _mm(value: Decimal) -> str:
    return format(value.normalize(), "f")


def _font_dict(block: Any) -> dict[str, Any]:
    resolved = {
        "font_family": block.font_family,
        "size_pt": block.size_pt,
        "bold": block.bold,
        "italic": block.italic,
        "align": block.align,
        "width_pct": block.width_pct,
    }
    colour = str(getattr(block, "colour", DEFAULT_COLOUR))
    if colour.lower() != DEFAULT_COLOUR:
        # Slice 4 (colour amendment): emitted only when non-default so an
        # unchanged template resolves byte-for-byte as before.
        resolved["colour"] = colour
    return resolved


def _qr_matrix(value: str) -> list[str]:
    """Encode ``value`` as a QR module matrix ("0"/"1" rows, EC level L).

    Computed once at resolve time so the browser and ReportLab draw the
    identical matrix — there is no second encoder anywhere. Empty or
    unencodable payloads yield an empty matrix (renderers show/draw nothing).
    """
    if not value:
        return []
    try:
        qr_code = qrencoder.QRCode(None, qrencoder.QRErrorCorrectLevel.L)
        qr_code.addData(value)
        qr_code.make()
        return ["".join("1" if cell else "0" for cell in row) for row in qr_code.modules]
    except Exception:
        return []


def _block_visible(block: Any, flat: dict[str, Any]) -> bool:
    """DOC-25: evaluate a block's pick-list visibility rule against flat data."""
    rule = getattr(block, "visible_when", None)
    if rule is None:
        return True
    raw = flat.get(rule.field)
    if rule.op == "is_set":
        return raw is not None and raw != ""
    if rule.op == "is_not_set":
        return raw is None or raw == ""
    text = "" if raw is None else str(raw)
    value = "" if rule.value is None else rule.value
    if rule.op == "equals":
        return text == value
    return text != value


def _position_of(block: Any) -> str:
    """Row position of a resolved block (``left`` when absent/legacy)."""
    return str(getattr(block, "position", "left") or "left")


def _vat_summary(
    lines: list[dict[str, Any]], charges: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Net and VAT per rate, highest rate first, only when the rates are mixed.

    It adds up the rounded line and charge amounts, so it agrees with the totals.
    """
    by_rate: dict[Decimal | None, list[Decimal]] = {}
    amounts = [(row["vat_rate_pct"], row["net_amount"], row["vat_amount"]) for row in lines]
    amounts += [
        (row["vat_rate_pct"], row["effective_amount"], row["vat_amount"]) for row in charges
    ]
    for rate, net, vat in amounts:
        entry = by_rate.setdefault(rate, [ZERO, ZERO])
        entry[0] += net
        entry[1] += vat
    if len(by_rate) < 2:
        return []
    return [
        {
            "vat_rate_label": "No VAT code"
            if rate is None
            else fields_mod.format_value("percent", "pct_trimmed", rate),
            "net_amount": net,
            "vat_amount": vat,
        }
        for rate, (net, vat) in sorted(
            by_rate.items(),
            key=lambda item: item[0] if item[0] is not None else Decimal(-1),
            reverse=True,
        )
    ]


def _with_combined_totals(totals: dict[str, Any]) -> dict[str, Any]:
    """Add the net and VAT of the lines and charges together."""

    def added(*keys: str) -> Decimal:
        return sum((totals.get(key) or ZERO for key in keys), ZERO)

    return {
        **totals,
        "total_net": added("line_net_total", "net_total", "charge_net_total"),
        "total_vat": added("line_vat_total", "vat_total", "charge_vat_total"),
    }


def _sort_code_text(value: str | None) -> str:
    """Six digits print as 12-34-56; anything else prints as it was entered."""
    digits = (value or "").replace("-", "").replace(" ", "")
    if len(digits) == 6 and digits.isdigit():
        return f"{digits[:2]}-{digits[2:4]}-{digits[4:]}"
    return value or ""


_POSTCODE_SPACE = re.compile(r"\b([A-Z]{1,2}\d[A-Z\d]?) (\d[A-Z]{2})\b")


def _address_text(*parts: str | None) -> str:
    """One address as text, a line per part, leaving out the empty ones.

    A UK postcode never breaks across two lines.
    """
    address = "\n".join(part.strip() for part in parts if part and part.strip())
    return _POSTCODE_SPACE.sub("\\1\u00a0\\2", address)


def _address_parts(address: str | None) -> list[str]:
    """The parts of an address typed as one text, so it prints like the others.

    An address typed on one line is split at its commas. One typed over several
    lines keeps them, without the comma at the end of each.
    """
    text = (address or "").strip()
    return [part.strip(" ,") for part in (text.splitlines() if "\n" in text else text.split(","))]


def _registration_line(profile: CompanyDocumentProfile) -> str:
    """Name, registration and VAT number as one line, from what is filled in."""
    registered = []
    if profile.registered_in:
        registered.append(f"Registered in {profile.registered_in}")
    if profile.company_registration_number:
        registered.append(f"company number {profile.company_registration_number}")
    sentence = ", ".join(registered)
    parts = (
        profile.company_name,
        sentence[:1].upper() + sentence[1:],
        f"VAT number {profile.vat_registration_number}" if profile.vat_registration_number else "",
    )
    return " ".join(f"{part}." for part in parts if part)


def _office_line(profile: CompanyDocumentProfile) -> str:
    """The registered office, or the postal address when none is recorded."""
    if profile.registered_office:
        return f"Registered office: {profile.registered_office}"
    return ", ".join(
        part
        for part in (
            profile.address_line1,
            profile.address_line2,
            profile.city,
            profile.county,
            profile.postcode,
        )
        if part
    )


class DocumentDesignService:
    """Owns every document-designer write/read path (DOC-01..07)."""

    def __init__(
        self,
        session: Session,
        storage: AttachmentStorage,
        *,
        max_bytes: int,
        max_per_record: int,
        cipher: FieldCipher | None = None,
    ) -> None:
        self._session = session
        self._storage = storage
        self._max_bytes = max_bytes
        self._max_per_record = max_per_record
        self._cipher = cipher

    # -- profile and logo ------------------------------------------------------

    def get_profile(self) -> CompanyDocumentProfile:
        """Return the singleton profile, creating the empty seed row if absent."""
        profile = self._session.get(CompanyDocumentProfile, 1)
        if profile is None:
            profile = CompanyDocumentProfile(id=1)
            self._session.add(profile)
            self._session.flush()
        return profile

    def update_profile(
        self,
        actor: ActorContext,
        fields: dict[str, Any],
        *,
        expected_version: int,
        request_id: str | None = None,
    ) -> CompanyDocumentProfile:
        profile = self.get_profile()
        if profile.version != expected_version:
            raise ConflictError(
                "The company profile has changed since it was loaded.",
                details={"expected_version": expected_version, "current_version": profile.version},
            )
        before: dict[str, Any] = {}
        after: dict[str, Any] = {}
        chosen = fields.get("invoice_bank_account_id", profile.invoice_bank_account_id)
        current = profile.invoice_bank_account_id
        note_changed = fields.get("payment_note", profile.payment_note) != profile.payment_note
        # Both tell customers where to send money, and the account's number prints.
        if (chosen != current or note_changed) and not actor.has_permission(REVEAL_SCOPE):
            raise PermissionDeniedError(
                "You need permission to reveal bank details to change the payment "
                "details printed on invoices.",
                details={"scope": REVEAL_SCOPE},
            )
        if chosen != current:
            self._validate_invoice_bank_account(chosen)
            profile.invoice_bank_account_id = chosen
            before["invoice_bank_account_id"] = str(current) if current else None
            after["invoice_bank_account_id"] = str(chosen) if chosen else None
        for name in _PROFILE_FIELDS:
            if name in fields and fields[name] is not UNSET:
                before[name] = getattr(profile, name)
                setattr(profile, name, fields[name])
                after[name] = fields[name]
        profile.version += 1
        profile.updated_by = actor.login
        self._session.flush()
        AuditService(self._session).record(
            actor=actor.login,
            action="document.profile_updated",
            entity_type="COMPANY_DOCUMENT_PROFILE",
            entity_id="1",
            before=before,
            after=after,
            request_id=request_id,
        )
        return profile

    def _validate_invoice_bank_account(self, bank_account_id: uuid.UUID | None) -> None:
        if bank_account_id is None:
            return
        account = self._session.get(BankAccount, bank_account_id)
        if account is None or not account.is_active:
            raise UnprocessableError(
                "Choose an active company bank account for invoices.",
                details={"field": "invoice_bank_account_id"},
            )
        if account.account_number is None or account.sort_code is None:
            raise UnprocessableError(
                "The bank account needs a sort code and an account number to print on invoices.",
                details={"field": "invoice_bank_account_id"},
            )

    def upload_logo(
        self,
        actor: ActorContext,
        *,
        filename: str | None,
        content_type: str | None,
        stream: BinaryIO,
        request_id: str | None = None,
    ) -> CompanyDocumentProfile:
        """Store a PNG/JPEG logo content-addressed and point the profile at it (DOC-02)."""
        safe_name = sanitise_filename(filename)
        suffix = "." + safe_name.rsplit(".", 1)[-1].lower() if "." in safe_name else ""
        if suffix not in _LOGO_EXTENSIONS:
            raise UnprocessableError(
                "Company logo must be a PNG or JPEG image "
                f"(extension {suffix or '(none)'!r} is not allowed)."
            )
        mime_type = validate_file_type(safe_name, content_type)
        stored = self._storage.store_stream(stream, max_bytes=self._max_bytes)
        logo = self._session.execute(
            select(DocumentLogo).where(DocumentLogo.sha256 == stored.sha256)
        ).scalar_one_or_none()
        if logo is None:
            logo = DocumentLogo(
                sha256=stored.sha256,
                filename=safe_name,
                mime_type=mime_type,
                size_bytes=stored.byte_size,
                uploaded_by=actor.user_id,
            )
            self._session.add(logo)
            self._session.flush()
        profile = self.get_profile()
        profile.logo_id = logo.id
        profile.version += 1
        profile.updated_by = actor.login
        self._session.flush()
        self._session.refresh(profile)
        AuditService(self._session).record(
            actor=actor.login,
            action="document.logo_uploaded",
            entity_type="COMPANY_DOCUMENT_PROFILE",
            entity_id="1",
            after={
                "logo_id": str(logo.id),
                "sha256": logo.sha256,
                "filename": logo.filename,
                "mime_type": logo.mime_type,
                "size_bytes": logo.size_bytes,
            },
            request_id=request_id,
        )
        return profile

    def logo_content(self) -> tuple[DocumentLogo, bytes]:
        """Return the current logo row and its stored bytes."""
        profile = self.get_profile()
        if profile.logo_id is None:
            raise NotFoundError("No company logo has been uploaded.")
        logo = self._session.get(DocumentLogo, profile.logo_id)
        if logo is None:
            raise NotFoundError("No company logo has been uploaded.")
        try:
            data = self._storage.read(logo.sha256)
        except FileNotFoundError as exc:
            raise NotFoundError("Company logo content is missing on disk.") from exc
        return logo, data

    def _logo_bytes(self, profile: CompanyDocumentProfile) -> bytes | None:
        if profile.logo_id is None:
            return None
        logo = self._session.get(DocumentLogo, profile.logo_id)
        if logo is None:
            return None
        try:
            return self._storage.read(logo.sha256)
        except FileNotFoundError:
            return None

    def _company_meta(self, profile: CompanyDocumentProfile) -> dict[str, Any]:
        logo = (
            self._session.get(DocumentLogo, profile.logo_id)
            if profile.logo_id is not None
            else None
        )
        return {
            "has_logo": logo is not None,
            "logo_sha256": logo.sha256 if logo is not None else None,
        }

    def _company_fields(self, profile: CompanyDocumentProfile) -> dict[str, Any]:
        return {
            "company_name": profile.company_name,
            "company_address_line1": profile.address_line1,
            "company_address_line2": profile.address_line2,
            "company_city": profile.city,
            "company_county": profile.county,
            "company_postcode": profile.postcode,
            "company_country_code": profile.country_code,
            "company_vat_registration_number": profile.vat_registration_number,
            "company_phone": profile.phone,
            "company_email": profile.email,
            "company_address": _address_text(
                profile.address_line1,
                profile.address_line2,
                profile.city,
                profile.county,
                profile.postcode,
            ),
            "company_registration_number": profile.company_registration_number,
            "company_registered_office": profile.registered_office,
            "company_registration_line": _registration_line(profile),
            "company_office_line": _office_line(profile),
        }

    @staticmethod
    def _contact_line(profile: CompanyDocumentProfile, wording: str) -> str:
        """Empty until the company has a phone number or an email address."""
        contact = " or ".join(part for part in (profile.phone, profile.email) if part)
        return wording.replace("{contact}", contact) if contact else ""

    def _printed_text(self, profile: CompanyDocumentProfile) -> dict[str, Any]:
        """The closing wording of the order documents."""
        texts = built_in_text()
        return {
            "next_steps_heading": texts["printed.next-steps-heading"],
            "next_steps": texts["printed.next-steps"],
            "closing_note": texts["printed.purchase-order-note"],
            "contact_line": self._contact_line(profile, texts["printed.contact"]),
        }

    @staticmethod
    def _payment_fields(
        profile: CompanyDocumentProfile,
        *,
        number: str,
        due_date: date,
        term_code: str | None,
        bank_details: str,
    ) -> dict[str, Any]:
        """Everything on an invoice that asks for payment."""
        request = (
            built_in_text()["printed.payment-request"]
            .replace("{due_date}", fields_mod.format_value("date", "uk_long", due_date))
            .replace("{invoice_number}", number)
        )
        return {
            "due_date": due_date,
            "payment_term_code": term_code,
            "payment_request": request,
            "invoice_terms": profile.invoice_terms,
            "payment_note": profile.payment_note,
            "bank_details": bank_details,
        }

    @staticmethod
    def _vat_by_rate_summary(invoice: SalesInvoice) -> str:
        """VAT-by-rate summary across lines and charges (mixed-rate invoice)."""
        buckets: dict[Decimal, tuple[Decimal, Decimal]] = {}

        def add(rate: Decimal, net: Decimal, vat: Decimal) -> None:
            current_net, current_vat = buckets.get(rate, (ZERO, ZERO))
            buckets[rate] = (current_net + net, current_vat + vat)

        for line in invoice.lines:
            add(line.vat_rate_pct, line.net_amount, line.vat_amount)
        for charge in invoice.charges:
            if charge.vat_rate_pct is None:
                add(ZERO, charge.effective_amount, ZERO)
            else:
                add(
                    charge.vat_rate_pct,
                    charge.effective_amount,
                    line_vat(charge.effective_amount, charge.vat_rate_pct),
                )
        rows: list[str] = []
        for rate in sorted(buckets, reverse=True):
            net, vat = buckets[rate]
            rate_text = fields_mod.format_value("quantity", "trimmed", rate)
            net_text = fields_mod.format_value("money", "plain_2dp", net)
            vat_text = fields_mod.format_value("money", "plain_2dp", vat)
            rows.append(f"{rate_text}%: net {net_text}, VAT {vat_text}")
        return "\n".join(rows)

    def _bank_details_text(self, profile: CompanyDocumentProfile) -> str:
        """The account chosen in the company profile; empty when none is chosen.

        The payer's bank checks the account holder's name, so the company name
        prints rather than our internal name for the account.
        """
        if profile.invoice_bank_account_id is None:
            return ""
        account = self._session.get(BankAccount, profile.invoice_bank_account_id)
        if account is None or not account.is_active:
            raise ConflictError(
                "The bank account chosen for invoices is no longer active. "
                "Choose another in the company document profile.",
                details={"field": "invoice_bank_account_id", "reason": "bank_account_inactive"},
            )
        cipher = self._cipher or FieldCipher.from_settings(get_settings())
        plain = BankAccountService(self._session, cipher).plain_numbers(account)
        lines = [
            profile.company_name,
            f"Sort code: {_sort_code_text(plain['sort_code'])}",
            f"Account: {plain['account_number'] or ''}",
        ]
        return "\n".join(line for line in lines if line)

    # -- template validation helpers --------------------------------------------

    @staticmethod
    def _validate_party_scope(
        document_type: str,
        supplier_id: uuid.UUID | None,
        customer_id: uuid.UUID | None,
    ) -> None:
        if supplier_id is not None and customer_id is not None:
            raise UnprocessableError(
                "A template can be scoped to a supplier or a customer, not both.",
                details={"supplier_id": str(supplier_id), "customer_id": str(customer_id)},
            )
        if document_type == "purchase_order" and customer_id is not None:
            raise UnprocessableError(
                "Purchase order templates cannot be customer-scoped.",
                details={"customer_id": str(customer_id)},
            )
        if document_type == "sales_order_acknowledgement" and supplier_id is not None:
            raise UnprocessableError(
                "Sales order acknowledgement templates cannot be supplier-scoped.",
                details={"supplier_id": str(supplier_id)},
            )
        if document_type == "sales_invoice" and supplier_id is not None:
            raise UnprocessableError(
                "Sales invoice templates cannot be supplier-scoped.",
                details={"supplier_id": str(supplier_id)},
            )
        if document_type in ("putaway_label", "package_label") and (
            supplier_id is not None or customer_id is not None
        ):
            raise UnprocessableError(
                "Label templates cannot be party-scoped.",
                details={
                    "supplier_id": str(supplier_id) if supplier_id is not None else None,
                    "customer_id": str(customer_id) if customer_id is not None else None,
                },
            )

    def _validate_party_exists(
        self, supplier_id: uuid.UUID | None, customer_id: uuid.UUID | None
    ) -> None:
        if supplier_id is not None and self._session.get(Supplier, supplier_id) is None:
            raise UnprocessableError(
                "Unknown supplier for template scope.",
                details={"supplier_id": str(supplier_id)},
            )
        if customer_id is not None and self._session.get(Customer, customer_id) is None:
            raise UnprocessableError(
                "Unknown customer for template scope.",
                details={"customer_id": str(customer_id)},
            )

    @staticmethod
    def _validate_layout_or_raise(document_type: str, layout: TemplateLayout) -> None:
        errors = fields_mod.validate_layout(document_type, layout.model_dump(mode="json"))
        if errors:
            raise UnprocessableError(
                "The document layout is invalid for this document type.",
                details={"errors": errors},
            )

    @staticmethod
    def _validate_page(width_mm: Decimal, height_mm: Decimal, margin_mm: Decimal) -> None:
        if margin_mm * 2 >= width_mm or margin_mm * 2 >= height_mm:
            raise UnprocessableError(
                "The page margin must leave room for content on the page.",
                details={
                    "page_width_mm": str(width_mm),
                    "page_height_mm": str(height_mm),
                    "margin_mm": str(margin_mm),
                },
            )

    def _scope_default(
        self,
        document_type: str,
        supplier_id: uuid.UUID | None,
        customer_id: uuid.UUID | None,
        *,
        active_only: bool = True,
    ) -> DocumentTemplate | None:
        stmt = select(DocumentTemplate).where(
            DocumentTemplate.document_type == document_type,
            DocumentTemplate.is_default.is_(True),
            DocumentTemplate.supplier_id.is_(supplier_id)
            if supplier_id is None
            else DocumentTemplate.supplier_id == supplier_id,
            DocumentTemplate.customer_id.is_(customer_id)
            if customer_id is None
            else DocumentTemplate.customer_id == customer_id,
        )
        if active_only:
            stmt = stmt.where(DocumentTemplate.is_active.is_(True))
        return self._session.execute(stmt).scalar_one_or_none()

    def _demote_scope_defaults(
        self,
        document_type: str,
        supplier_id: uuid.UUID | None,
        customer_id: uuid.UUID | None,
        *,
        actor_login: str,
        except_id: uuid.UUID | None = None,
    ) -> None:
        stmt = select(DocumentTemplate).where(
            DocumentTemplate.document_type == document_type,
            DocumentTemplate.is_default.is_(True),
        )
        if supplier_id is None:
            stmt = stmt.where(DocumentTemplate.supplier_id.is_(None))
        else:
            stmt = stmt.where(DocumentTemplate.supplier_id == supplier_id)
        if customer_id is None:
            stmt = stmt.where(DocumentTemplate.customer_id.is_(None))
        else:
            stmt = stmt.where(DocumentTemplate.customer_id == customer_id)
        rows = list(self._session.execute(stmt).scalars().all())
        for row in rows:
            if except_id is not None and row.id == except_id:
                continue
            row.is_default = False
            row.version += 1
            row.updated_by = actor_login
        if rows:
            self._session.flush()

    # -- template CRUD and commands ----------------------------------------------

    def get_template(self, template_id: uuid.UUID) -> DocumentTemplate:
        template = self._session.get(DocumentTemplate, template_id)
        if template is None:
            raise NotFoundError("Document template not found.")
        return template

    def list_templates(
        self,
        *,
        document_type: str | None = None,
        active_only: bool = False,
        supplier_id: uuid.UUID | None = None,
        customer_id: uuid.UUID | None = None,
        party_fallback: bool = False,
    ) -> list[DocumentTemplate]:
        stmt = select(DocumentTemplate)
        if document_type is not None:
            stmt = stmt.where(DocumentTemplate.document_type == document_type)
        if active_only:
            stmt = stmt.where(DocumentTemplate.is_active.is_(True))
        if party_fallback and supplier_id is not None:
            stmt = stmt.where(
                DocumentTemplate.customer_id.is_(None),
                or_(
                    DocumentTemplate.supplier_id.is_(None),
                    DocumentTemplate.supplier_id == supplier_id,
                ),
            )
        elif party_fallback and customer_id is not None:
            stmt = stmt.where(
                DocumentTemplate.supplier_id.is_(None),
                or_(
                    DocumentTemplate.customer_id.is_(None),
                    DocumentTemplate.customer_id == customer_id,
                ),
            )
        else:
            if supplier_id is not None:
                stmt = stmt.where(DocumentTemplate.supplier_id == supplier_id)
            if customer_id is not None:
                stmt = stmt.where(DocumentTemplate.customer_id == customer_id)
        stmt = stmt.order_by(DocumentTemplate.document_type, DocumentTemplate.name)
        return list(self._session.execute(stmt).scalars().all())

    def create_template(
        self,
        actor: ActorContext,
        *,
        document_type: str,
        name: str,
        supplier_id: uuid.UUID | None,
        customer_id: uuid.UUID | None,
        page_width_mm: Decimal,
        page_height_mm: Decimal,
        margin_mm: Decimal,
        layout: TemplateLayout,
        is_default: bool,
        is_active: bool,
        request_id: str | None = None,
    ) -> DocumentTemplate:
        self._validate_party_scope(document_type, supplier_id, customer_id)
        self._validate_party_exists(supplier_id, customer_id)
        self._validate_layout_or_raise(document_type, layout)
        self._validate_page(page_width_mm, page_height_mm, margin_mm)
        cleaned_name = name.strip()
        if not cleaned_name:
            raise UnprocessableError("Template name is required.")
        duplicate = self._session.execute(
            select(DocumentTemplate).where(
                DocumentTemplate.document_type == document_type,
                DocumentTemplate.name == cleaned_name,
            )
        ).scalar_one_or_none()
        if duplicate is not None:
            raise ConflictError(
                "A template with this name already exists for this document type.",
                details={"document_type": document_type, "name": cleaned_name},
            )
        effective_default = bool(is_default and is_active)
        # First active template in this scope becomes its default.
        if (
            not effective_default
            and is_active
            and self._scope_default(document_type, supplier_id, customer_id) is None
        ):
            effective_default = True
        if effective_default:
            self._demote_scope_defaults(
                document_type, supplier_id, customer_id, actor_login=actor.login
            )
        template = DocumentTemplate(
            document_type=document_type,
            name=cleaned_name,
            supplier_id=supplier_id,
            customer_id=customer_id,
            is_default=effective_default,
            is_active=is_active,
            page_width_mm=page_width_mm,
            page_height_mm=page_height_mm,
            margin_mm=margin_mm,
            layout=layout.model_dump(mode="json"),
            created_by=actor.login,
            updated_by=actor.login,
        )
        self._session.add(template)
        self._session.flush()
        AuditService(self._session).record(
            actor=actor.login,
            action="document.template_created",
            entity_type="DOCUMENT_TEMPLATE",
            entity_id=str(template.id),
            after={
                "document_type": document_type,
                "name": cleaned_name,
                "supplier_id": str(supplier_id) if supplier_id is not None else None,
                "customer_id": str(customer_id) if customer_id is not None else None,
                "is_default": effective_default,
                "is_active": is_active,
            },
            request_id=request_id,
        )
        return template

    def update_template(
        self,
        actor: ActorContext,
        template_id: uuid.UUID,
        *,
        expected_version: int,
        name: Any = UNSET,
        supplier_id: Any = UNSET,
        customer_id: Any = UNSET,
        page_width_mm: Any = UNSET,
        page_height_mm: Any = UNSET,
        margin_mm: Any = UNSET,
        layout: Any = UNSET,
        request_id: str | None = None,
    ) -> DocumentTemplate:
        template = self.get_template(template_id)
        if template.version != expected_version:
            raise ConflictError(
                "The template has changed since it was loaded.",
                details={"expected_version": expected_version, "current_version": template.version},
            )
        if supplier_id is not UNSET and supplier_id != template.supplier_id:
            raise UnprocessableError(
                "Template party scope is immutable after creation.",
                details={"field": "supplier_id"},
            )
        if customer_id is not UNSET and customer_id != template.customer_id:
            raise UnprocessableError(
                "Template party scope is immutable after creation.",
                details={"field": "customer_id"},
            )
        if name is not UNSET and name is not None:
            cleaned = str(name).strip()
            if not cleaned:
                raise UnprocessableError("Template name is required.")
            if cleaned != template.name:
                duplicate = self._session.execute(
                    select(DocumentTemplate).where(
                        DocumentTemplate.document_type == template.document_type,
                        DocumentTemplate.name == cleaned,
                        DocumentTemplate.id != template.id,
                    )
                ).scalar_one_or_none()
                if duplicate is not None:
                    raise ConflictError(
                        "A template with this name already exists for this document type.",
                        details={"name": cleaned},
                    )
                template.name = cleaned
        final_width = template.page_width_mm if page_width_mm is UNSET else page_width_mm
        final_height = template.page_height_mm if page_height_mm is UNSET else page_height_mm
        final_margin = template.margin_mm if margin_mm is UNSET else margin_mm
        self._validate_page(
            Decimal(str(final_width)), Decimal(str(final_height)), Decimal(str(final_margin))
        )
        if page_width_mm is not UNSET and page_width_mm is not None:
            template.page_width_mm = page_width_mm
        if page_height_mm is not UNSET and page_height_mm is not None:
            template.page_height_mm = page_height_mm
        if margin_mm is not UNSET and margin_mm is not None:
            template.margin_mm = margin_mm
        if layout is not UNSET and layout is not None:
            self._validate_layout_or_raise(template.document_type, layout)
            template.layout = layout.model_dump(mode="json")
        template.version += 1
        template.updated_by = actor.login
        self._session.flush()
        AuditService(self._session).record(
            actor=actor.login,
            action="document.template_updated",
            entity_type="DOCUMENT_TEMPLATE",
            entity_id=str(template.id),
            after={"name": template.name, "version": template.version},
            request_id=request_id,
        )
        return template

    def activate_template(
        self, actor: ActorContext, template_id: uuid.UUID, *, request_id: str | None = None
    ) -> DocumentTemplate:
        template = self.get_template(template_id)
        template.is_active = True
        template.version += 1
        template.updated_by = actor.login
        self._session.flush()
        AuditService(self._session).record(
            actor=actor.login,
            action="document.template_activated",
            entity_type="DOCUMENT_TEMPLATE",
            entity_id=str(template.id),
            after={"is_active": True},
            request_id=request_id,
        )
        return template

    def deactivate_template(
        self, actor: ActorContext, template_id: uuid.UUID, *, request_id: str | None = None
    ) -> DocumentTemplate:
        template = self.get_template(template_id)
        template.is_active = False
        template.is_default = False
        template.version += 1
        template.updated_by = actor.login
        self._session.flush()
        AuditService(self._session).record(
            actor=actor.login,
            action="document.template_deactivated",
            entity_type="DOCUMENT_TEMPLATE",
            entity_id=str(template.id),
            after={"is_active": False},
            request_id=request_id,
        )
        return template

    def set_default_template(
        self, actor: ActorContext, template_id: uuid.UUID, *, request_id: str | None = None
    ) -> DocumentTemplate:
        template = self.get_template(template_id)
        self._demote_scope_defaults(
            template.document_type,
            template.supplier_id,
            template.customer_id,
            actor_login=actor.login,
            except_id=template.id,
        )
        template.is_active = True
        template.is_default = True
        template.version += 1
        template.updated_by = actor.login
        self._session.flush()
        AuditService(self._session).record(
            actor=actor.login,
            action="document.template_default_set",
            entity_type="DOCUMENT_TEMPLATE",
            entity_id=str(template.id),
            after={
                "document_type": template.document_type,
                "supplier_id": str(template.supplier_id) if template.supplier_id else None,
                "customer_id": str(template.customer_id) if template.customer_id else None,
                "is_default": True,
            },
            request_id=request_id,
        )
        return template

    # -- catalogue -----------------------------------------------------------------

    def catalogue(self, document_type: str | None = None) -> dict[str, Any]:
        types = [document_type] if document_type is not None else list(fields_mod.CATALOGUES)
        out_types: list[dict[str, Any]] = []
        for dtype in types:
            entries = fields_mod.CATALOGUES[dtype]
            out_types.append(
                {
                    "document_type": dtype,
                    "fields": [
                        {
                            "key": f.key,
                            "label": f.label,
                            "kind": f.kind,
                            "group": f.group,
                            "scope": f.scope,
                            "barcode_capable": f.barcode_capable,
                            "formats": list(fields_mod.FORMATS_BY_KIND[f.kind]),
                            "default_format": fields_mod.DEFAULT_FORMAT_BY_KIND[f.kind],
                        }
                        for f in entries
                        if f.scope != "totals"
                    ],
                    "totals": [
                        {"key": f.key, "label": f.label} for f in fields_mod.totals_for(dtype)
                    ],
                    "allowed_table_sources": list(fields_mod.ALLOWED_TABLE_SOURCES[dtype]),
                    "sections": list(fields_mod.SECTION_NAMES),
                }
            )
        return {"document_types": out_types}

    # -- resolution ------------------------------------------------------------------

    def resolve_template(
        self,
        document_type: str,
        *,
        template_id: uuid.UUID | None = None,
        supplier_id: uuid.UUID | None = None,
        customer_id: uuid.UUID | None = None,
    ) -> DocumentTemplate:
        """Explicit template → party default → doctype global default → 422."""
        if template_id is not None:
            template = self.get_template(template_id)
            if template.document_type != document_type:
                raise UnprocessableError(
                    "The template is for a different document type.",
                    details={
                        "template_id": str(template.id),
                        "template_document_type": template.document_type,
                        "document_type": document_type,
                    },
                )
            if not template.is_active:
                raise UnprocessableError(
                    "The template is inactive.",
                    details={"template_id": str(template.id)},
                )
            if template.supplier_id is not None and template.supplier_id != supplier_id:
                raise UnprocessableError(
                    "The template is scoped to a different supplier.",
                    details={
                        "template_id": str(template.id),
                        "template_supplier_id": str(template.supplier_id),
                        "supplier_id": str(supplier_id) if supplier_id is not None else None,
                    },
                )
            if template.customer_id is not None and template.customer_id != customer_id:
                raise UnprocessableError(
                    "The template is scoped to a different customer.",
                    details={
                        "template_id": str(template.id),
                        "template_customer_id": str(template.customer_id),
                        "customer_id": str(customer_id) if customer_id is not None else None,
                    },
                )
            return template
        if supplier_id is not None:
            party_default = self._scope_default(document_type, supplier_id, None)
            if party_default is not None:
                return party_default
        if customer_id is not None:
            party_default = self._scope_default(document_type, None, customer_id)
            if party_default is not None:
                return party_default
        global_default = self._scope_default(document_type, None, None)
        if global_default is not None:
            return global_default
        raise UnprocessableError(
            f"No default document template is configured for {document_type}.",
            details={"document_type": document_type},
        )

    def resolve(
        self,
        template: DocumentTemplate,
        data: dict[str, Any],
        *,
        sample: bool,
        layout_override: dict[str, Any] | None = None,
        page_override: dict[str, Decimal] | None = None,
    ) -> dict[str, Any]:
        """Resolve one template against one data assembly (DOC-01).

        Optional overrides let the designer resolve an unsaved draft without
        mutating the template row: ``layout_override`` replaces the stored
        layout and ``page_override`` (width_mm/height_mm/margin_mm) replaces
        the stored page setup.
        """
        profile = self.get_profile()
        layout = TemplateLayout.model_validate(
            template.layout if layout_override is None else layout_override
        )
        page_width_mm = template.page_width_mm
        page_height_mm = template.page_height_mm
        margin_mm = template.margin_mm
        if page_override is not None:
            page_width_mm = page_override["width_mm"]
            page_height_mm = page_override["height_mm"]
            margin_mm = page_override["margin_mm"]
        flat: dict[str, Any] = data.get("fields", {})
        header_map = fields_mod.field_map(template.document_type)
        resolved_sections: dict[str, list[dict[str, Any]]] = {}
        for section_name in fields_mod.SECTION_NAMES:
            blocks = getattr(layout.sections, section_name)
            resolved_sections[section_name] = [
                self._resolve_block(template.document_type, block, data, flat, header_map)
                for block in blocks
            ]
        return {
            "document_type": template.document_type,
            "template_id": str(template.id),
            "template_version": template.version,
            "template_name": template.name,
            "page": {
                "width_mm": _mm(page_width_mm),
                "height_mm": _mm(page_height_mm),
                "margin_mm": _mm(margin_mm),
            },
            "sample": sample,
            "company": self._company_meta(profile),
            "sections": resolved_sections,
        }

    def resolve_draft_preview(
        self,
        template: DocumentTemplate,
        layout: TemplateLayout,
        *,
        page_override: dict[str, Decimal] | None = None,
    ) -> dict[str, Any]:
        """Resolve an unsaved draft layout for the designer canvas (slice 1).

        Read-only: sample data only, validated exactly like save, and the
        template row is never mutated.
        """
        self._validate_layout_or_raise(template.document_type, layout)
        if page_override is not None:
            self._validate_page(
                page_override["width_mm"],
                page_override["height_mm"],
                page_override["margin_mm"],
            )
        return self.resolve(
            template,
            self.sample_data(template.document_type),
            sample=True,
            layout_override=layout.model_dump(mode="json"),
            page_override=page_override,
        )

    def _resolve_block(
        self,
        document_type: str,
        block: Any,
        data: dict[str, Any],
        flat: dict[str, Any],
        header_map: dict[str, Any],
    ) -> dict[str, Any]:
        """Resolve one block, then attach DOC-25 visibility (only when hidden).

        The array position is never changed (resolve keeps the 1:1 path ->
        index identity the canvas selection mapping relies on); a failing rule
        only adds ``visible: false`` for the renderers to act on.
        """
        resolved = self._resolve_block_inner(document_type, block, data, flat, header_map)
        if not _block_visible(block, flat):
            resolved["visible"] = False
        return resolved

    def _resolve_block_inner(
        self,
        document_type: str,
        block: Any,
        data: dict[str, Any],
        flat: dict[str, Any],
        header_map: dict[str, Any],
    ) -> dict[str, Any]:
        kind = block.type
        currency = str(flat.get("currency_code") or "GBP")
        if kind == "column":
            return {
                "kind": "column",
                "width_pct": block.width_pct,
                "position": _position_of(block),
                "blocks": [
                    self._resolve_block(document_type, inner, data, flat, header_map)
                    for inner in block.blocks
                ],
            }
        if kind == "logo":
            profile = self.get_profile()
            meta = self._company_meta(profile)
            return {
                "kind": "logo",
                "width_pct": block.width_pct,
                "align": block.align,
                "position": _position_of(block),
                "has_logo": meta["has_logo"],
                "logo_sha256": meta["logo_sha256"],
            }
        if kind == "text":
            return {
                "kind": "text",
                "text": block.text,
                "position": _position_of(block),
                **_font_dict(block),
            }
        if kind == "field":
            key = block.field
            if key == "page_number":
                return {
                    "kind": "field",
                    "field": key,
                    "label": None,
                    "value": fields_mod.PAGE_NUMBER_MARKER,
                    "format": "plain",
                    "position": _position_of(block),
                    **_font_dict(block),
                }
            field_def = header_map.get(key)
            raw = flat.get(key)
            fmt = block.format or (
                fields_mod.default_format(field_def.kind) if field_def else "plain"
            )
            if field_def is None:
                field_def = fields_mod.scoped_field(document_type, "header", key)
            value_kind = field_def.kind if field_def is not None else "text"
            if field_def is None:
                fmt_value = "" if raw is None else str(raw)
            else:
                fmt_value = fields_mod.format_value(value_kind, fmt, raw, currency=currency)
            label = None
            if block.show_label:
                label = block.label or (field_def.label if field_def is not None else key)
            return {
                "kind": "field",
                "field": key,
                "label": label,
                "value": fmt_value,
                "format": fmt,
                "position": _position_of(block),
                **_font_dict(block),
            }
        if kind == "table":
            source = block.source
            rows_data: list[dict[str, Any]] = data.get(source, [])
            columns_out: list[dict[str, Any]] = []
            rows_out: list[list[str]] = []
            for column in block.columns:
                col_def = fields_mod.scoped_field(document_type, source, column.field)
                col_fmt = column.format or (
                    fields_mod.default_format(col_def.kind) if col_def else "plain"
                )
                columns_out.append(
                    {
                        "field": column.field,
                        "label": column.label
                        or (col_def.label if col_def is not None else column.field),
                        "format": col_fmt,
                        **_font_dict(column),
                    }
                )
            for row in rows_data:
                formatted_row: list[str] = []
                for column, col_out in zip(block.columns, columns_out, strict=True):
                    col_def = fields_mod.scoped_field(document_type, source, column.field)
                    raw = row.get(column.field)
                    if col_def is None:
                        formatted_row.append("" if raw is None else str(raw))
                    else:
                        formatted_row.append(
                            fields_mod.format_value(
                                col_def.kind, col_out["format"], raw, currency=currency
                            )
                        )
                rows_out.append(formatted_row)
            return {
                "kind": "table",
                "source": source,
                "width_pct": block.width_pct,
                "position": _position_of(block),
                "columns": columns_out,
                "rows": rows_out,
            }
        if kind == "totals":
            totals_map = {f.key: f for f in fields_mod.totals_for(document_type)}
            totals_data: dict[str, Any] = data.get("totals", {})
            rows_out_totals = []
            totals_data = _with_combined_totals(totals_data)
            has_charges = any(totals_data.get(key) for key in fields_mod.CHARGE_TOTALS)
            for key in block.rows:
                if key in fields_mod.TOTALS_WITH_CHARGES and not has_charges:
                    continue
                total_def = totals_map.get(key)
                label = total_def.label if total_def is not None else key
                if has_charges and total_def is not None and total_def.label_with_charges:
                    label = total_def.label_with_charges
                if key == "grand_total":
                    label = f"{label} ({currency})"
                value = fields_mod.format_value(
                    "money", "gbp_2dp", totals_data.get(key), currency=currency
                )
                rows_out_totals.append({"key": key, "label": label, "value": value})
            return {
                "kind": "totals",
                "width_pct": block.width_pct,
                "position": _position_of(block),
                "font_family": block.font_family,
                "size_pt": block.size_pt,
                "bold": block.bold,
                "italic": block.italic,
                "align": block.align,
                **({"colour": block.colour} if str(block.colour).lower() != DEFAULT_COLOUR else {}),
                "rows": rows_out_totals,
            }
        if kind == "barcode":
            raw = flat.get(block.field)
            return {
                "kind": "barcode",
                "field": block.field,
                "value": "" if raw is None else str(raw),
                "human_readable": block.human_readable,
                "position": _position_of(block),
                **_font_dict(block),
            }
        if kind == "qr":
            raw = flat.get(block.field)
            value = "" if raw is None else str(raw)
            return {
                "kind": "qr",
                "field": block.field,
                "value": value,
                "matrix": _qr_matrix(value),
                "position": _position_of(block),
                "width_pct": block.width_pct,
            }
        if kind == "rule":
            resolved_rule: dict[str, Any] = {
                "kind": "rule",
                "width_pct": block.width_pct,
                "position": _position_of(block),
            }
            if str(block.colour).lower() != DEFAULT_COLOUR:
                resolved_rule["colour"] = block.colour
            return resolved_rule
        if kind == "spacer":
            return {
                "kind": "spacer",
                "height_mm": _mm(Decimal(str(block.height_mm))),
                "width_pct": block.width_pct,
            }
        if kind == "page_break":
            return {"kind": "page_break"}
        return {"kind": str(kind)}

    # -- data assembly ---------------------------------------------------------------

    def _buyer_fields(self, order: PurchaseOrder) -> dict[str, Any]:
        """Who raised the order, and who confirmed it once it is confirmed."""

        def user(user_id: uuid.UUID | None) -> AppUser | None:
            return self._session.get(AppUser, user_id) if user_id is not None else None

        buyer = user(order.created_by_user_id)
        authorised = ""
        if order.confirmed_at is not None:
            confirmer = user(order.confirmed_by_user_id)
            authorised = (
                built_in_text()["printed.purchase-order-authorised"]
                .replace(
                    "{name}", confirmer.display_name if confirmer else order.confirmed_by or ""
                )
                .replace("{date}", fields_mod.format_value("date", "uk_long", order.confirmed_at))
            )
        return {
            "buyer_name": buyer.display_name if buyer else order.created_by,
            "buyer_email": buyer.email if buyer else None,
            "authorised_line": authorised,
        }

    @staticmethod
    def _terms_line(profile: CompanyDocumentProfile) -> str:
        if not profile.purchase_terms_location:
            return ""
        wording = built_in_text()["printed.purchase-order-terms"]
        return wording.replace("{location}", profile.purchase_terms_location)

    @staticmethod
    def _described(description: str, part_number: str | None, delivery_terms: str | None) -> str:
        """The description, with what was agreed with the supplier on lines below it."""

        wording = built_in_text()
        printed = [description]
        if part_number:
            printed.append(
                wording["printed.purchase-order-part-number"].replace("{part_number}", part_number)
            )
        if delivery_terms:
            printed.append(
                wording["printed.purchase-order-line-delivery"].replace("{terms}", delivery_terms)
            )
        return "\n".join(printed)

    def po_data(self, po_id: uuid.UUID) -> tuple[dict[str, Any], PurchaseOrder]:
        order = self._session.get(PurchaseOrder, po_id)
        if order is None:
            raise NotFoundError("Purchase order not found.")
        profile = self.get_profile()
        term_code: str | None = None
        if order.payment_term_id is not None:
            term = self._session.get(PaymentTerm, order.payment_term_id)
            term_code = term.code if term is not None else None
        # The warehouse keeps its address on its own record, not on the order.
        warehouse = (
            self._session.get(Warehouse, order.warehouse_id)
            if order.warehouse_id is not None
            else None
        )
        # A domestic address does not print its own country code; until the
        # company profile names a country, domestic means GB.
        domestic = profile.country_code or "GB"
        flat: dict[str, Any] = {
            **self._company_fields(profile),
            **self._printed_text(profile),
            "document_number": order.document_number,
            "order_date": order.order_date,
            "reference": order.reference,
            "currency_code": order.currency_code,
            "payment_term_code": term_code,
            "delivery_terms": IncotermChoice.of(order).label,
            "confirmed_by": order.confirmed_by,
            "confirmed_at": order.confirmed_at,
            "status_label": STATUS_LABELS.get(order.status, str(order.status)),
            **self._buyer_fields(order),
            "accounts_payable_email": profile.accounts_payable_email,
            "terms_line": self._terms_line(profile),
            "supplier_code": order.supplier_code,
            "supplier_name": order.supplier_name,
            "supplier_address": _address_text(
                order.supplier_address_line1,
                order.supplier_address_line2,
                order.supplier_city,
                order.supplier_county,
                order.supplier_postcode,
                order.supplier_country_code if order.supplier_country_code != domestic else None,
            ),
            "supplier_address_line1": order.supplier_address_line1,
            "supplier_address_line2": order.supplier_address_line2,
            "supplier_city": order.supplier_city,
            "supplier_county": order.supplier_county,
            "supplier_postcode": order.supplier_postcode,
            "supplier_country_code": order.supplier_country_code,
            "warehouse_code": order.warehouse_code,
            "warehouse_name": order.warehouse_name,
            "warehouse_address": _address_text(*_address_parts(warehouse.address))
            if warehouse is not None
            else None,
            "goods_in_instructions": order.goods_in_instructions,
        }
        lines = [
            {
                "line_number": Decimal(line.line_number),
                "product_sku": line.product_sku,
                "product_description": line.product_description,
                "quantity": line.quantity,
                "uom_code": line.uom_code,
                "unit_cost": line.unit_cost,
                "discount_percent": line.discount_percent,
                "net_amount": line.net_amount,
                "vat_amount": line.vat_amount,
                "gross_amount": line.gross_amount,
                "expected_date": line.expected_date,
                "vat_rate_pct": line.vat_rate_pct,
                "supplier_part_number": line.supplier_part_number,
                "line_delivery_terms": IncotermChoice.of(line).label,
                "description_and_supplier_details": self._described(
                    line.product_description,
                    line.supplier_part_number,
                    IncotermChoice.of(line).label,
                ),
            }
            for line in order.lines
        ]
        charges = self._charge_rows(order.charges)
        totals = {
            "line_net_total": order.line_net_total,
            "line_vat_total": order.line_vat_total,
            "charge_net_total": order.charge_net_total,
            "charge_vat_total": order.charge_vat_total,
            "grand_total": order.grand_total,
        }
        data = {
            "fields": flat,
            "lines": lines,
            "charges": charges,
            "vat_summary": _vat_summary(lines, charges),
            "totals": totals,
        }
        return data, order

    def sales_order_data(self, order_id: uuid.UUID) -> tuple[dict[str, Any], SalesOrder]:
        """Real acknowledgement data from one sales order's own snapshots.

        Mirrors ``po_data``. Lines show the ordered (sales UoM) quantity, not
        what has since been shipped or closed short.
        """
        order = self._session.get(SalesOrder, order_id)
        if order is None:
            raise NotFoundError("Sales order not found.")
        profile = self.get_profile()
        term_code: str | None = None
        if order.payment_term_id is not None:
            term = self._session.get(PaymentTerm, order.payment_term_id)
            term_code = term.code if term is not None else None
        # A domestic address does not print its own country code; until the
        # company profile names a country, domestic means GB.
        domestic = profile.country_code or "GB"
        flat: dict[str, Any] = {
            **self._company_fields(profile),
            **self._printed_text(profile),
            "document_number": order.document_number,
            "order_date": order.order_date,
            "required_date": order.required_date,
            "currency_code": order.currency_code,
            **self._order_details(order, domestic),
            "status_label": order.status_label,
            "payment_term_code": term_code,
            "acknowledged_by": order.acknowledged_by,
            "acknowledged_at": order.acknowledged_at,
            "customer_code": order.customer_code,
            "customer_name": order.customer_name,
            "customer_address_line1": order.customer_address_line1,
            "customer_address_line2": order.customer_address_line2,
            "customer_city": order.customer_city,
            "customer_county": order.customer_county,
            "customer_postcode": order.customer_postcode,
            "customer_country_code": order.customer_country_code,
            "customer_address": _address_text(
                order.customer_address_line1,
                order.customer_address_line2,
                order.customer_city,
                order.customer_county,
                order.customer_postcode,
                order.customer_country_code if order.customer_country_code != domestic else None,
            ),
            "warehouse_code": order.warehouse_code,
            "warehouse_name": order.warehouse_name,
        }
        lines = [
            {
                "line_number": Decimal(line.line_number),
                "product_sku": line.product_sku,
                "product_description": line.product_description,
                "quantity": line.quantity,
                "uom_code": line.uom_code,
                "unit_price": line.unit_price,
                "discount_percent": line.discount_percent,
                "vat_rate_pct": line.vat_rate_pct,
                "net_amount": line.net_amount,
                "vat_amount": line.vat_amount,
                "gross_amount": line.gross_amount,
            }
            for line in order.lines
        ]
        totals = {
            "net_total": order.line_net_total,
            "vat_total": order.line_vat_total,
            "charge_net_total": order.charge_net_total,
            "charge_vat_total": order.charge_vat_total,
            "grand_total": order.grand_total,
        }
        charges = self._charge_rows(order.charges)
        data = {
            "fields": flat,
            "lines": lines,
            "charges": charges,
            "vat_summary": _vat_summary(lines, charges),
            "totals": totals,
        }
        return data, order

    @staticmethod
    def _charge_rows(charges: Sequence[DocumentChargeMixin]) -> list[dict[str, Any]]:
        """Charge table rows shared by purchase and sales order documents."""
        rows: list[dict[str, Any]] = []
        for charge in charges:
            vat_amount = (
                line_vat(charge.effective_amount, charge.vat_rate_pct)
                if charge.vat_rate_pct is not None
                else ZERO
            )
            rows.append(
                {
                    "definition_code": charge.definition_code,
                    # The name is optional; a charge must still say what it is.
                    "definition_name": charge.definition_name or charge.definition_code,
                    "basis_quantity": charge.basis_quantity,
                    "rate": charge.rate,
                    "amount": charge.amount,
                    "effective_amount": charge.effective_amount,
                    "vat_rate_pct": charge.vat_rate_pct,
                    "vat_amount": vat_amount,
                    "gross_amount": round_line_money(charge.effective_amount + vat_amount),
                }
            )
        return rows

    @staticmethod
    def _order_details(order: SalesOrder | None, domestic: str) -> dict[str, Any]:
        """The reference and delivery address, which an invoice prints from its order too."""
        if order is None:
            return {}
        country = order.delivery_country_code
        return {
            "reference": order.reference,
            "delivery_address": _address_text(
                order.delivery_address_line1,
                order.delivery_address_line2,
                order.delivery_city,
                order.delivery_county,
                order.delivery_postcode,
                country if country != domestic else None,
            ),
            "delivery_address_line1": order.delivery_address_line1,
            "delivery_address_line2": order.delivery_address_line2,
            "delivery_city": order.delivery_city,
            "delivery_county": order.delivery_county,
            "delivery_postcode": order.delivery_postcode,
            "delivery_country_code": country,
        }

    def invoice_data(self, invoice_id: uuid.UUID) -> tuple[dict[str, Any], SalesInvoice]:
        invoice = self._session.get(SalesInvoice, invoice_id)
        if invoice is None:
            raise NotFoundError("Sales invoice not found.")
        profile = self.get_profile()
        is_invoice = invoice.invoice_type == "INVOICE"
        payment: dict[str, Any] = {}
        # DOC-39: a credit note or a settled invoice asks for no payment, so none
        # of these fields has a value, whichever template prints it.
        if is_invoice and invoice.status in ("ISSUED", "PARTIALLY_PAID"):
            term = (
                self._session.get(PaymentTerm, invoice.payment_term_id)
                if invoice.payment_term_id is not None
                else None
            )
            payment = self._payment_fields(
                profile,
                number=invoice.document_number,
                due_date=invoice.due_date,
                term_code=term.code if term is not None else None,
                bank_details=self._bank_details_text(profile),
            )
        warehouse = (
            self._session.get(Warehouse, invoice.warehouse_id)
            if invoice.warehouse_id is not None
            else None
        )
        sales_order = (
            self._session.get(SalesOrder, invoice.sales_order_id)
            if invoice.sales_order_id is not None
            else None
        )
        original = (
            self._session.get(SalesInvoice, invoice.original_invoice_id)
            if invoice.original_invoice_id is not None
            else None
        )
        customer = self._session.get(Customer, invoice.customer_id)
        contact = "printed.invoice-contact" if is_invoice else "printed.credit-note-contact"
        # A domestic address does not print its own country code; until the
        # company profile names a country, domestic means GB.
        domestic = profile.country_code or "GB"
        flat: dict[str, Any] = {
            **self._company_fields(profile),
            **payment,
            "contact_line": self._contact_line(profile, built_in_text()[contact]),
            "document_number": invoice.document_number,
            "document_date": invoice.document_date,
            "accounting_date": invoice.accounting_date,
            "currency_code": invoice.currency_code,
            "status_label": SALES_INVOICE_STATUS_LABELS.get(invoice.status, str(invoice.status)),
            "invoice_type_label": _INVOICE_TYPE_LABELS.get(
                invoice.invoice_type, invoice.invoice_type.title()
            ),
            "customer_code": invoice.customer_code,
            "customer_name": invoice.customer_name,
            "customer_address": _address_text(
                invoice.customer_address_line1,
                invoice.customer_address_line2,
                invoice.customer_city,
                invoice.customer_county,
                invoice.customer_postcode,
                invoice.customer_country_code
                if invoice.customer_country_code != domestic
                else None,
            ),
            "customer_address_line1": invoice.customer_address_line1,
            "customer_address_line2": invoice.customer_address_line2,
            "customer_city": invoice.customer_city,
            "customer_county": invoice.customer_county,
            "customer_postcode": invoice.customer_postcode,
            "customer_country_code": invoice.customer_country_code,
            "customer_vat_number": customer.vat_registration_number if customer else None,
            **self._order_details(sales_order, domestic),
            "original_invoice_number": original.document_number if original else None,
            "sales_order_number": sales_order.document_number if sales_order is not None else None,
            "warehouse_code": warehouse.code if warehouse is not None else None,
            "warehouse_name": warehouse.name if warehouse is not None else None,
            "vat_by_rate_summary": self._vat_by_rate_summary(invoice),
        }
        lines = [
            {
                "line_number": Decimal(line.line_number),
                "product_sku": line.product_sku,
                "product_description": line.product_description,
                "quantity": line.quantity,
                "uom_code": line.uom_code,
                "unit_price": line.unit_price,
                "discount_percent": line.discount_percent,
                "net_amount": line.net_amount,
                "vat_rate_pct": line.vat_rate_pct,
                "vat_amount": line.vat_amount,
                "gross_amount": line.gross_amount,
            }
            for line in invoice.lines
        ]
        charges = []
        for charge in invoice.charges:
            vat_amount = (
                line_vat(charge.effective_amount, charge.vat_rate_pct)
                if charge.vat_rate_pct is not None
                else ZERO
            )
            charges.append(
                {
                    "definition_code": charge.definition_code,
                    # The name is optional; a charge must still say what it is.
                    "definition_name": charge.definition_name or charge.definition_code,
                    "basis_quantity": charge.basis_quantity,
                    "rate": charge.rate,
                    "amount": charge.amount,
                    "effective_amount": charge.effective_amount,
                    "vat_rate_pct": charge.vat_rate_pct,
                    "vat_amount": vat_amount,
                    "gross_amount": round_line_money(charge.effective_amount + vat_amount),
                }
            )
        totals = {
            "line_net_total": invoice.line_net_total,
            "line_vat_total": invoice.line_vat_total,
            "charge_net_total": invoice.charge_net_total,
            "charge_vat_total": invoice.charge_vat_total,
            "grand_total": invoice.grand_total,
        }
        data = {
            "fields": flat,
            "lines": lines,
            "charges": charges,
            "vat_summary": _vat_summary(lines, charges),
            "totals": totals,
        }
        return data, invoice

    def putaway_data(self, location_id: uuid.UUID) -> tuple[dict[str, Any], Location, Warehouse]:
        location = self._session.get(Location, location_id)
        if location is None:
            raise NotFoundError("Location not found.")
        warehouse = self._session.get(Warehouse, location.warehouse_id)
        if warehouse is None:  # pragma: no cover - FK guarantees existence
            raise NotFoundError("Warehouse not found.")
        profile = self.get_profile()
        flat: dict[str, Any] = {
            **self._company_fields(profile),
            "location_code": location.code,
            "location_name": location.name,
            "warehouse_code": warehouse.code,
            "warehouse_name": warehouse.name,
            "location_type_code": location.location_type,
            "location_type_name": _LOCATION_TYPE_LABELS.get(
                location.location_type, location.location_type.title()
            ),
        }
        return {"fields": flat, "lines": [], "charges": [], "totals": {}}, location, warehouse

    def package_data(
        self, package_id: uuid.UUID
    ) -> tuple[dict[str, Any], ShipmentPackage, Shipment]:
        """Real package-label data for one registered package (feature 16).

        Mirrors ``putaway_data``: one flat field map built from the shipment
        and package rows, with delivery details from the shipment's X-33
        snapshot and the package's weight/dimensions as captured at packing.
        """

        package = self._session.get(ShipmentPackage, package_id)
        if package is None:
            raise NotFoundError("Shipment package not found.")
        shipment = self._session.get(Shipment, package.shipment_id)
        if shipment is None:  # pragma: no cover - FK guarantees existence
            raise NotFoundError("Shipment not found.")
        warehouse = self._session.get(Warehouse, shipment.warehouse_id)
        profile = self.get_profile()
        package_count = len(shipment.packages)
        if package.dimensions_text:
            dimensions_text = package.dimensions_text
        elif (
            package.length_m is not None
            and package.width_m is not None
            and package.height_m is not None
        ):
            dimensions_text = f"{package.length_m} x {package.width_m} x {package.height_m} m"
        else:
            dimensions_text = ""
        flat: dict[str, Any] = {
            **self._company_fields(profile),
            "shipment_number": shipment.document_number,
            "carrier_name": shipment.carrier,
            "tracking_number": shipment.tracking_number,
            "package_number": (f"PKG-{package.package_index:05d}-OF-{package_count:05d}"),
            "delivery_customer_name": shipment.customer_name,
            "delivery_address": _address_text(
                shipment.delivery_address_line1,
                shipment.delivery_address_line2,
                shipment.delivery_city,
                shipment.delivery_county,
                shipment.delivery_postcode,
                shipment.delivery_country_code
                if shipment.delivery_country_code != (profile.country_code or "GB")
                else None,
            ),
            "delivery_address_line1": shipment.delivery_address_line1,
            "delivery_address_line2": shipment.delivery_address_line2,
            "delivery_city": shipment.delivery_city,
            "delivery_county": shipment.delivery_county,
            "delivery_postcode": shipment.delivery_postcode,
            "delivery_country_code": shipment.delivery_country_code,
            "warehouse_code": warehouse.code if warehouse is not None else shipment.warehouse_code,
            "warehouse_name": warehouse.name if warehouse is not None else None,
            "weight_kg": package.weight_kg,
            "dimensions_text": dimensions_text,
            "number_of_packages": Decimal(package_count),
        }
        return {"fields": flat, "lines": [], "charges": [], "totals": {}}, package, shipment

    def sample_data(self, document_type: str) -> dict[str, Any]:
        """Worst-case sample assembly per type (real data is assembled elsewhere)."""
        profile = self.get_profile()
        company = self._company_fields(profile)
        sample_date = date(2026, 12, 11)
        if document_type == "purchase_order":
            flat = {
                **company,
                **self._printed_text(profile),
                "document_number": "PO-20261211-042",
                "order_date": sample_date,
                "reference": "REF-EXAMPLE-LONG-REFERENCE-001",
                "currency_code": "GBP",
                "payment_term_code": "30 DAYS FROM INVOICE",
                "confirmed_by": "example.buyer-with-a-long-login-name",
                "confirmed_at": sample_date,
                "status_label": "Confirmed",
                "buyer_name": "Example Buyer With A Long Name",
                "buyer_email": "buyer@example.com",
                "accounts_payable_email": profile.accounts_payable_email,
                "authorised_line": built_in_text()["printed.purchase-order-authorised"]
                .replace("{name}", "Example Buyer With A Long Name")
                .replace("{date}", "11 Dec 2026"),
                "terms_line": self._terms_line(profile),
                "supplier_code": "SUP-EXAMPLE-001",
                "supplier_name": "Example Supplier With A Particularly Long Trading Name Limited",
                "supplier_address": "Unit 12 Example Industrial Estate\nExample Road\n"
                "Exampleton\nExampleshire\nEX1 2AM",
                "supplier_address_line1": "Unit 12 Example Industrial Estate",
                "supplier_address_line2": "Example Road",
                "supplier_city": "Exampleton",
                "supplier_county": "Exampleshire",
                "supplier_postcode": "EX1 2AM",
                "supplier_country_code": "GB",
                "warehouse_code": "MAIN-WAREHOUSE-01",
                "warehouse_name": "Main Warehouse (Example) Limited",
                "warehouse_address": "Example Distribution Park\nExampleton\nEX1 3AA",
                "delivery_terms": "DAP Exampleton (Incoterms 2020)",
                "goods_in_instructions": "Example instructions for deliveries to this warehouse",
            }
            description = (
                "Example product with a deliberately long description for layout testing purposes"
            )
            part_number = "EXAMPLE-PART-001"
            line_terms = "FCA Example Port (Incoterms 2020)"
            lines = [
                {
                    "line_number": Decimal(1),
                    "product_sku": "EXAMPLE-SKU-WITH-A-VERY-LONG-CODE-001",
                    "product_description": description,
                    "supplier_part_number": part_number,
                    "line_delivery_terms": line_terms,
                    "description_and_supplier_details": self._described(
                        description, part_number, line_terms
                    ),
                    "quantity": Decimal("1234.500"),
                    "uom_code": "EA",
                    "unit_cost": Decimal("1234.5600"),
                    "discount_percent": Decimal("12.5"),
                    "net_amount": Decimal("1234567.89"),
                    "vat_amount": Decimal("246913.58"),
                    "gross_amount": Decimal("1481481.47"),
                    "expected_date": sample_date,
                    "vat_rate_pct": Decimal("20"),
                }
            ]
            charges = [
                {
                    "definition_code": "FRT-EX",
                    "definition_name": "Example freight charge with a long name",
                    "basis_quantity": Decimal("1234.500"),
                    "rate": Decimal("2.5000"),
                    "amount": Decimal("3086.25"),
                    "effective_amount": Decimal("3086.25"),
                    "vat_rate_pct": Decimal("20"),
                    "vat_amount": Decimal("617.25"),
                    "gross_amount": Decimal("3703.50"),
                }
            ]
            totals = {
                "line_net_total": Decimal("1234567.89"),
                "line_vat_total": Decimal("246913.58"),
                "charge_net_total": Decimal("3086.25"),
                "charge_vat_total": Decimal("617.25"),
                "grand_total": Decimal("1485184.72"),
            }
            return {
                "fields": flat,
                "lines": lines,
                "charges": charges,
                "vat_summary": _vat_summary(lines, charges),
                "totals": totals,
            }
        if document_type == "sales_invoice":
            flat = {
                **company,
                **self._payment_fields(
                    profile,
                    number="SI-20261211-042",
                    due_date=date(2027, 1, 10),
                    term_code="30 DAYS FROM INVOICE",
                    bank_details="Example Bank\nSort code: 12-34-56\nAccount: 12345678",
                ),
                "contact_line": self._contact_line(
                    profile, built_in_text()["printed.invoice-contact"]
                ),
                "document_number": "SI-20261211-042",
                "document_date": sample_date,
                "accounting_date": sample_date,
                "currency_code": "GBP",
                "status_label": "Issued",
                "invoice_type_label": "Invoice",
                "customer_code": "CUS-EXAMPLE-001",
                "customer_name": "Example Customer With A Particularly Long Trading Name Limited",
                "customer_vat_number": "GB 000 0000 00",
                "reference": "CUST-PO-EXAMPLE-0042",
                "customer_address": "1 Example Street\nExample District\nExampleton\n"
                "Exampleshire\nEX1 2AM",
                "delivery_address": "Unit 4 Example Trading Estate\nExampleton\nEX1 3AA",
                "customer_address_line1": "1 Example Street",
                "customer_address_line2": "Example District",
                "customer_city": "Exampleton",
                "customer_county": "Exampleshire",
                "customer_postcode": "EX1 2AM",
                "customer_country_code": "GB",
                "sales_order_number": "SO-20261211-042",
                "warehouse_code": "MAIN-WAREHOUSE-01",
                "warehouse_name": "Main Warehouse (Example) Limited",
                "vat_by_rate_summary": (
                    "20%: net 989,135.20, VAT 197,827.04\n5%: net 1,000.00, VAT 50.00"
                ),
            }
            lines = [
                {
                    "line_number": Decimal(1),
                    "product_sku": "EXAMPLE-SKU-WITH-A-VERY-LONG-CODE-001",
                    "product_description": "Example product with a deliberately long description "
                    "for layout testing purposes",
                    "quantity": Decimal("987.250"),
                    "uom_code": "EA",
                    "unit_price": Decimal("999.9900"),
                    "discount_percent": Decimal("7.5"),
                    "net_amount": Decimal("987654.32"),
                    "vat_rate_pct": Decimal("20"),
                    "vat_amount": Decimal("197530.86"),
                    "gross_amount": Decimal("1185185.18"),
                },
                {
                    "line_number": Decimal(2),
                    "product_sku": "EXAMPLE-REDUCED-RATE-002",
                    "product_description": "Example reduced-rate product line",
                    "quantity": Decimal("40.000"),
                    "uom_code": "EA",
                    "unit_price": Decimal("25.0000"),
                    "discount_percent": Decimal("0"),
                    "net_amount": Decimal("1000.00"),
                    "vat_rate_pct": Decimal("5"),
                    "vat_amount": Decimal("50.00"),
                    "gross_amount": Decimal("1050.00"),
                },
            ]
            charges = [
                {
                    "definition_code": "DEL-EX",
                    "definition_name": "Example delivery charge with a long name",
                    "basis_quantity": Decimal("987.250"),
                    "rate": Decimal("1.5000"),
                    "amount": Decimal("1480.88"),
                    "effective_amount": Decimal("1480.88"),
                    "vat_rate_pct": Decimal("20"),
                    "vat_amount": Decimal("296.18"),
                    "gross_amount": Decimal("1777.06"),
                }
            ]
            totals = {
                "line_net_total": Decimal("988654.32"),
                "line_vat_total": Decimal("197580.86"),
                "charge_net_total": Decimal("1480.88"),
                "charge_vat_total": Decimal("296.18"),
                "grand_total": Decimal("1188012.24"),
            }
            return {
                "fields": flat,
                "lines": lines,
                "charges": charges,
                "vat_summary": _vat_summary(lines, charges),
                "totals": totals,
            }
        if document_type == "sales_order_acknowledgement":
            flat = {
                **company,
                **self._printed_text(profile),
                "currency_code": "GBP",
                "document_number": "SO-20261211-042",
                "order_date": sample_date,
                "required_date": sample_date,
                "reference": "REF-EXAMPLE-LONG-REFERENCE-001",
                "status_label": "Acknowledged",
                "payment_term_code": "30 DAYS FROM INVOICE",
                "acknowledged_by": "example.seller-with-a-long-login-name",
                "acknowledged_at": sample_date,
                "customer_code": "CUS-EXAMPLE-001",
                "customer_name": "Example Customer With A Particularly Long Trading Name Limited",
                "customer_address": "1 Example Street\nExample District\nExampleton\n"
                "Exampleshire\nEX1 2AM",
                "customer_address_line1": "1 Example Street",
                "customer_address_line2": "Example District",
                "customer_city": "Exampleton",
                "customer_county": "Exampleshire",
                "customer_postcode": "EX1 2AM",
                "customer_country_code": "GB",
                "delivery_address": "Unit 9 Example Logistics Park\nExample Avenue\n"
                "Deliverton\nDeliveryshire\nDE2 3LI",
                "delivery_address_line1": "Unit 9 Example Logistics Park",
                "delivery_address_line2": "Example Avenue",
                "delivery_city": "Deliverton",
                "delivery_county": "Deliveryshire",
                "delivery_postcode": "DE2 3LI",
                "delivery_country_code": "GB",
                "warehouse_code": "MAIN-WAREHOUSE-01",
                "warehouse_name": "Main Warehouse (Example) Limited",
            }
            lines = [
                {
                    "line_number": Decimal(1),
                    "product_sku": "EXAMPLE-SKU-WITH-A-VERY-LONG-CODE-001",
                    "product_description": "Example product with a deliberately long description "
                    "for layout testing purposes",
                    "quantity": Decimal("987.250"),
                    "uom_code": "EA",
                    "unit_price": Decimal("999.9900"),
                    "discount_percent": Decimal("7.5"),
                    "vat_rate_pct": Decimal("20"),
                    "net_amount": Decimal("987654.32"),
                    "vat_amount": Decimal("197530.86"),
                    "gross_amount": Decimal("1185185.18"),
                }
            ]
            charges = [
                {
                    "definition_code": "DEL-EX",
                    "definition_name": "Example delivery charge with a long name",
                    "basis_quantity": Decimal("987.250"),
                    "rate": Decimal("1.5000"),
                    "amount": Decimal("1480.88"),
                    "effective_amount": Decimal("1480.88"),
                    "vat_rate_pct": Decimal("20"),
                    "vat_amount": Decimal("296.18"),
                    "gross_amount": Decimal("1777.06"),
                }
            ]
            totals = {
                "net_total": Decimal("987654.32"),
                "vat_total": Decimal("197530.86"),
                "charge_net_total": Decimal("1480.88"),
                "charge_vat_total": Decimal("296.18"),
                "grand_total": Decimal("1186962.24"),
            }
            return {
                "fields": flat,
                "lines": lines,
                "charges": charges,
                "vat_summary": _vat_summary(lines, charges),
                "totals": totals,
            }
        if document_type == "putaway_label":
            flat = {
                **company,
                "location_code": "MAIN-WH1-AISLE-07-BAY-023-SHELF-04",
                "location_name": "Aisle 7 Bay 23 Shelf 4 (overflow/example)",
                "warehouse_code": "MAIN-WAREHOUSE-01",
                "warehouse_name": "Main Warehouse (Example) Limited",
                "location_type_code": "STANDARD",
                "location_type_name": "Standard",
            }
            return {"fields": flat, "lines": [], "charges": [], "totals": {}}
        flat_package = {
            **company,
            "shipment_number": "SHP-20261211-042",
            "carrier_name": "Example Carrier With A Long Name Limited",
            "tracking_number": "1Z-EXAMPLE-TRACKING-NUMBER-00042",
            "package_number": "PKG-00042-OF-00012",
            "delivery_customer_name": "Example Customer With A Particularly Long Trading Name "
            "Limited",
            "delivery_address": "Unit 9 Example Logistics Park\nExample Avenue\n"
            "Deliverton\nDeliveryshire\nDE2 3LI",
            "delivery_address_line1": "Unit 9 Example Logistics Park",
            "delivery_address_line2": "Example Avenue",
            "delivery_city": "Deliverton",
            "delivery_county": "Deliveryshire",
            "delivery_postcode": "DE2 3LI",
            "delivery_country_code": "GB",
            "warehouse_code": "MAIN-WAREHOUSE-01",
            "warehouse_name": "Main Warehouse (Example) Limited",
            "weight_kg": Decimal("123.456"),
            "dimensions_text": "1200 x 1000 x 900 mm (example)",
            "number_of_packages": Decimal(12),
        }
        return {"fields": flat_package, "lines": [], "charges": [], "totals": {}}

    # -- previews and generation -------------------------------------------------------

    def preview_data(
        self, template: DocumentTemplate, *, record_id: uuid.UUID | None
    ) -> dict[str, Any]:
        """Designer preview: the real record when one is given, else sample data."""
        if record_id is None:
            return self.resolve(template, self.sample_data(template.document_type), sample=True)
        if template.document_type == "sales_order_acknowledgement":
            data, sales_order = self.sales_order_data(record_id)
            resolved_template = self.resolve_template(
                "sales_order_acknowledgement",
                template_id=template.id,
                customer_id=sales_order.customer_id,
            )
            return self.resolve(resolved_template, data, sample=False)
        if template.document_type == "package_label":
            data, _package, _shipment = self.package_data(record_id)
            resolved_template = self.resolve_template("package_label", template_id=template.id)
            return self.resolve(resolved_template, data, sample=False)
        if template.document_type == "sales_invoice":
            data, invoice = self.invoice_data(record_id)
            resolved_template = self.resolve_template(
                "sales_invoice", template_id=template.id, customer_id=invoice.customer_id
            )
            return self.resolve(resolved_template, data, sample=False)
        if template.document_type == "purchase_order":
            data, order = self.po_data(record_id)
            resolved_template = self.resolve_template(
                "purchase_order",
                template_id=template.id,
                supplier_id=order.supplier_id,
            )
            return self.resolve(resolved_template, data, sample=False)
        if template.document_type == "putaway_label":
            data, _location, _warehouse = self.putaway_data(record_id)
            resolved_template = self.resolve_template("putaway_label", template_id=template.id)
            return self.resolve(resolved_template, data, sample=False)
        raise UnprocessableError(
            f"Unsupported document type {template.document_type!r} for real-record preview.",
            details={"document_type": template.document_type},
        )

    def po_document_data(
        self, po_id: uuid.UUID, *, template_id: uuid.UUID | None = None
    ) -> dict[str, Any]:
        data, order = self.po_data(po_id)
        template = self.resolve_template(
            "purchase_order", template_id=template_id, supplier_id=order.supplier_id
        )
        return self.resolve(template, data, sample=False)

    def invoice_document_data(
        self, invoice_id: uuid.UUID, *, template_id: uuid.UUID | None = None
    ) -> dict[str, Any]:
        data, invoice = self.invoice_data(invoice_id)
        template = self.resolve_template(
            "sales_invoice", template_id=template_id, customer_id=invoice.customer_id
        )
        return self.resolve(template, data, sample=False)

    def generate_po_pdf(
        self,
        actor: ActorContext,
        po_id: uuid.UUID,
        *,
        template_id: uuid.UUID | None = None,
        request_id: str | None = None,
    ) -> tuple[bytes, PurchaseOrder, DocumentTemplate]:
        """Generate, store as a PO attachment, audit, then return bytes (DOC-06)."""
        data, order = self.po_data(po_id)
        template = self.resolve_template(
            "purchase_order", template_id=template_id, supplier_id=order.supplier_id
        )
        pdf_bytes = self._render_and_store(
            actor,
            template,
            data,
            record_type="purchase_order",
            entity_type="PURCHASE_ORDER",
            record_id=order.id,
            document_number=order.document_number,
            request_id=request_id,
        )
        return pdf_bytes, order, template

    def _render_and_store(
        self,
        actor: ActorContext,
        template: DocumentTemplate,
        data: dict[str, Any],
        *,
        record_type: str,
        entity_type: str,
        record_id: uuid.UUID,
        document_number: str,
        request_id: str | None,
    ) -> bytes:
        """Render an order PDF, store it as an attachment and audit it (DOC-06)."""
        resolved = self.resolve(template, data, sample=False)
        profile = self.get_profile()
        pdf_bytes = render_pdf(resolved, self._logo_bytes(profile))
        attachments = AttachmentService(
            self._session,
            self._storage,
            max_bytes=self._max_bytes,
            max_per_record=self._max_per_record,
        )
        result = attachments.upload(
            actor=actor,
            record_type=record_type,
            record_id=record_id,
            filename=f"{document_number}.pdf",
            content_type="application/pdf",
            stream=io.BytesIO(pdf_bytes),
            request_id=request_id,
            generated=True,
        )
        AuditService(self._session).record(
            actor=actor.login,
            action="document.pdf_generated",
            entity_type=entity_type,
            entity_id=str(record_id),
            source_document_type=entity_type,
            source_document_id=str(record_id),
            after={
                "template_id": str(template.id),
                "template_version": template.version,
                "template_name": template.name,
                "sha256": result.attachment.sha256,
                "attachment_id": str(result.attachment.id),
                "filename": result.attachment.original_filename,
            },
            request_id=request_id,
        )
        return pdf_bytes

    def acknowledgement_data(self, order_id: uuid.UUID) -> tuple[dict[str, Any], SalesOrder]:
        """Real acknowledgement data for an order that passes the ack-only rule.

        Shared by the acknowledgement PDF route (DOC-27) and the emailing
        provider (design section 5), so the acknowledged-only rule has exactly
        one implementation: an order that was never acknowledged, or has been
        cancelled, is refused here.
        """
        data, order = self.sales_order_data(order_id)
        if order.acknowledged_at is None or order.status == 99:
            raise ConflictError(
                "An acknowledgement can only be produced for an acknowledged sales order "
                f"that is not cancelled; this order is {order.status} ({order.status_label}).",
                details={"field": "status", "reason": "not_acknowledged"},
            )
        return data, order

    def generate_sales_order_acknowledgement_pdf(
        self,
        actor: ActorContext,
        order_id: uuid.UUID,
        *,
        template_id: uuid.UUID | None = None,
        request_id: str | None = None,
    ) -> tuple[bytes, SalesOrder, DocumentTemplate]:
        """Generate, store on the sales order, audit, then return bytes (DOC-06).

        An acknowledgement confirms an accepted order, so an order that was
        never acknowledged, or has been cancelled, is refused (see
        ``acknowledgement_data``).
        """
        data, order = self.acknowledgement_data(order_id)
        template = self.resolve_template(
            "sales_order_acknowledgement",
            template_id=template_id,
            customer_id=order.customer_id,
        )
        pdf_bytes = self._render_and_store(
            actor,
            template,
            data,
            record_type="sales_order",
            entity_type="SALES_ORDER",
            record_id=order.id,
            document_number=order.document_number,
            request_id=request_id,
        )
        return pdf_bytes, order, template

    def generate_sales_invoice_pdf(
        self,
        actor: ActorContext,
        invoice_id: uuid.UUID,
        *,
        template_id: uuid.UUID | None = None,
        request_id: str | None = None,
    ) -> tuple[bytes, SalesInvoice, DocumentTemplate]:
        """Generate, store as a sales invoice attachment, audit, return bytes (DOC-06)."""
        data, invoice = self.invoice_data(invoice_id)
        template = self.resolve_template(
            "sales_invoice", template_id=template_id, customer_id=invoice.customer_id
        )
        resolved = self.resolve(template, data, sample=False)
        profile = self.get_profile()
        pdf_bytes = render_pdf(resolved, self._logo_bytes(profile))
        attachments = AttachmentService(
            self._session,
            self._storage,
            max_bytes=self._max_bytes,
            max_per_record=self._max_per_record,
        )
        import io as _io

        result = attachments.upload(
            actor=actor,
            record_type="sales_invoice",
            record_id=invoice.id,
            filename=f"{invoice.document_number}.pdf",
            content_type="application/pdf",
            stream=_io.BytesIO(pdf_bytes),
            request_id=request_id,
            generated=True,
        )
        AuditService(self._session).record(
            actor=actor.login,
            action="document.pdf_generated",
            entity_type="SALES_INVOICE",
            entity_id=str(invoice.id),
            source_document_type="SALES_INVOICE",
            source_document_id=str(invoice.id),
            after={
                "template_id": str(template.id),
                "template_version": template.version,
                "template_name": template.name,
                "sha256": result.attachment.sha256,
                "attachment_id": str(result.attachment.id),
                "filename": result.attachment.original_filename,
            },
            request_id=request_id,
        )
        return pdf_bytes, invoice, template

    def generate_putaway_pdf(
        self, location_id: uuid.UUID, *, template_id: uuid.UUID | None = None
    ) -> tuple[bytes, Location, DocumentTemplate]:
        """Download-only putaway label PDF; never stored (DOC-06)."""
        data, location, _warehouse = self.putaway_data(location_id)
        template = self.resolve_template("putaway_label", template_id=template_id)
        resolved = self.resolve(template, data, sample=False)
        profile = self.get_profile()
        pdf_bytes = render_pdf(resolved, self._logo_bytes(profile))
        return pdf_bytes, location, template

    def generate_package_pdf(
        self, package_id: uuid.UUID, *, template_id: uuid.UUID | None = None
    ) -> tuple[bytes, ShipmentPackage, DocumentTemplate]:
        """Download-only package label PDF; never stored (DOC-06, feature 16)."""
        data, package, _shipment = self.package_data(package_id)
        template = self.resolve_template("package_label", template_id=template_id)
        resolved = self.resolve(template, data, sample=False)
        profile = self.get_profile()
        pdf_bytes = render_pdf(resolved, self._logo_bytes(profile))
        return pdf_bytes, package, template


__all__ = ["UNSET", "DocumentDesignService"]
