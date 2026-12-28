"""Document designer API routes (DOC-01..07; feature 28).

Routes only translate HTTP into ``DocumentDesignService`` calls (X-12).
Template/profile writes require Idempotency-Key and If-Match where the
aggregate is editable. PDF generation deliberately takes no idempotency key:
each call is a deliberate generation whose stored snapshot is the point.
There is no DELETE route anywhere (templates are deactivated).
"""

from __future__ import annotations

import hashlib
import uuid
from typing import Annotated, Any

from fastapi import (
    APIRouter,
    Body,
    Depends,
    File,
    Query,
    Request,
    Response,
    UploadFile,
)
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    PermissionScope,
    etag_headers,
    request_id,
    require_any_permission,
    require_authenticated,
    require_idempotency,
    require_if_match,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import UnprocessableError
from app.core.field_crypto import FieldCipher
from app.domains.documents.models import (
    DOCUMENT_TYPES,
    CompanyDocumentProfile,
    DocumentTemplate,
)
from app.domains.documents.schemas import (
    CompanyProfileOut,
    CompanyProfileUpdateRequest,
    FieldCatalogueOut,
    GeneratePdfRequest,
    LogoMetaOut,
    ResolvePreviewRequest,
    TemplateCreateRequest,
    TemplateOut,
    TemplateUpdateRequest,
)
from app.domains.documents.services import UNSET, DocumentDesignService
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.idempotency import (
    IdempotencyConflict,
    IdempotencyInProgress,
    IdempotencyReplay,
    IdempotencyService,
)

router = APIRouter(prefix="/documents", tags=["documents"])

_DESIGN = "documents:design:edit"
_PO_VIEW = "purchasing:order:view"
_SALES_INVOICE_VIEW = "sales:invoice:view"
_SO_VIEW = "sales:order:view"
_LOCATION_VIEW = "warehouse:location:view"
_SHIPMENT_VIEW = "sales:shipment:view"
_ACTIVE_PICKER_SCOPES = (
    "documents:design:edit",
    "purchasing:order:view",
    "warehouse:warehouse:view",
    "warehouse:location:view",
)


def _service(request: Request, session: Session) -> DocumentDesignService:
    settings = request.app.state.settings
    return DocumentDesignService(
        session,
        AttachmentStorage(settings.attachment_root),
        max_bytes=settings.attachment_max_bytes,
        max_per_record=settings.attachment_max_per_record,
        cipher=FieldCipher.from_settings(settings),
    )


def _profile_out(profile: CompanyDocumentProfile) -> CompanyProfileOut:
    logo = profile.logo
    return CompanyProfileOut(
        id=profile.id,
        company_name=profile.company_name,
        address_line1=profile.address_line1,
        address_line2=profile.address_line2,
        city=profile.city,
        county=profile.county,
        postcode=profile.postcode,
        country_code=profile.country_code,
        company_registration_number=profile.company_registration_number,
        registered_in=profile.registered_in,
        registered_office=profile.registered_office,
        vat_registration_number=profile.vat_registration_number,
        phone=profile.phone,
        email=profile.email,
        accounts_payable_email=profile.accounts_payable_email,
        purchase_terms_location=profile.purchase_terms_location,
        invoice_terms=profile.invoice_terms,
        payment_note=profile.payment_note,
        invoice_bank_account_id=profile.invoice_bank_account_id,
        logo_id=profile.logo_id,
        has_logo=profile.logo_id is not None and logo is not None,
        logo=(
            LogoMetaOut(
                id=logo.id,
                sha256=logo.sha256,
                filename=logo.filename,
                mime_type=logo.mime_type,
                size_bytes=int(logo.size_bytes),
                uploaded_at=logo.uploaded_at,
            )
            if logo is not None
            else None
        ),
        version=profile.version,
        created_by=profile.created_by,
        updated_by=profile.updated_by,
        created_at=profile.created_at,
        updated_at=profile.updated_at,
    )


def _template_out(template: DocumentTemplate) -> TemplateOut:
    return TemplateOut.model_validate(template)


def _complete(
    idempotency: IdempotencyContext,
    session: Session,
    response: Response,
    body: dict[str, Any],
    status_code: int,
    *,
    etag_version: int | None = None,
) -> JSONResponse:
    headers = etag_headers(etag_version) if etag_version is not None else None
    idempotency.complete(status_code=status_code, body=body, headers=headers)
    session.commit()
    if headers:
        response.headers.update(headers)
    return JSONResponse(status_code=status_code, content=body, headers=headers)


def _reserve_multipart_idempotency(
    request: Request, session: Session, actor: ActorContext, fingerprint: bytes
) -> IdempotencyContext:
    """Multipart variant: fingerprint the parsed file hash, like attachments."""
    key = request.headers.get("Idempotency-Key")
    if key is None or not key.strip():
        raise UnprocessableError("The Idempotency-Key header is required for this write.")
    service = IdempotencyService(session)
    try:
        reservation = service.reserve(
            key=key,
            method=request.method,
            path=request.url.path,
            query=request.url.query,
            body=fingerprint,
            actor_id=actor.user_id,
        )
    except IdempotencyReplay:
        raise
    except IdempotencyConflict as exc:
        from app.core.errors import ConflictError

        raise ConflictError(str(exc)) from exc
    except IdempotencyInProgress as exc:
        from app.core.errors import ConflictError

        raise ConflictError(str(exc)) from exc
    return IdempotencyContext(service=service, record=reservation.record)


# -- company profile -----------------------------------------------------------


@router.get(
    "/company-profile", response_model=CompanyProfileOut, summary="Get the company document profile"
)
def get_company_profile(
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DESIGN))],
) -> CompanyProfileOut:
    profile = _service(request, session).get_profile()
    result = _profile_out(profile)
    session.commit()
    response.headers.update(etag_headers(profile.version))
    return result


@router.patch(
    "/company-profile",
    response_model=CompanyProfileOut,
    summary="Update the company document profile",
)
def patch_company_profile(
    payload: CompanyProfileUpdateRequest,
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DESIGN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    service = _service(request, session)
    current = service.get_profile()
    require_if_match(request, current.version)
    fields = {
        name: getattr(payload, name)
        for name in payload.model_fields_set
        if name in CompanyProfileUpdateRequest.model_fields
    }
    profile = service.update_profile(
        actor, fields, expected_version=current.version, request_id=request_id(request)
    )
    result = _profile_out(profile)
    return _complete(
        idempotency,
        session,
        response,
        result.model_dump(mode="json"),
        200,
        etag_version=profile.version,
    )


@router.post(
    "/company-profile/logo",
    response_model=CompanyProfileOut,
    summary="Upload or replace the company logo",
)
def upload_company_logo(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DESIGN))],
    file: Annotated[UploadFile, File()],
) -> Response:
    stream = file.file
    stream.seek(0)
    digest = hashlib.sha256()
    total = 0
    while True:
        chunk = stream.read(64 * 1024)
        if not chunk:
            break
        total += len(chunk)
        digest.update(chunk)
    stream.seek(0)
    idempotency = _reserve_multipart_idempotency(
        request,
        session,
        actor,
        b"\x00".join(
            [
                b"documents.logo_upload",
                (file.filename or "").encode("utf-8"),
                (file.content_type or "").encode("utf-8"),
                digest.hexdigest().encode("ascii"),
                str(total).encode("ascii"),
            ]
        ),
    )
    profile = _service(request, session).upload_logo(
        actor,
        filename=file.filename,
        content_type=file.content_type,
        stream=stream,
        request_id=request_id(request),
    )
    result = _profile_out(profile)
    payload = result.model_dump(mode="json")
    headers = etag_headers(profile.version)
    idempotency.complete(status_code=200, body=payload, headers=headers)
    session.commit()
    return JSONResponse(status_code=200, content=payload, headers=headers)


@router.get("/company-profile/logo/content", summary="Get the company logo content")
def get_company_logo_content(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    # identity:self is the baseline scope of every authenticated user, so any
    # logged-in user may fetch the logo for rendering (DOC-02).
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:self"))],
) -> Response:
    logo, data = _service(request, session).logo_content()
    session.commit()
    safe_name = (
        logo.filename.replace("\\", "_").replace('"', "_").replace("\r", "_").replace("\n", "_")
    )
    return Response(
        content=data,
        media_type=logo.mime_type,
        headers={
            "Content-Disposition": f'inline; filename="{safe_name}"',
            "Cache-Control": "private, max-age=31536000, immutable",
            "ETag": f'"{logo.sha256}"',
        },
    )


# -- templates -------------------------------------------------------------------


@router.get("/templates/active", summary="List active templates for pickers")
def list_active_templates(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_any_permission(*_ACTIVE_PICKER_SCOPES))
    ],
    document_type: Annotated[str | None, Query()] = None,
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    customer_id: Annotated[uuid.UUID | None, Query()] = None,
) -> list[dict[str, Any]]:
    """Global templates plus (optionally) one party's templates."""
    rows = _service(request, session).list_templates(
        document_type=document_type,
        active_only=True,
        supplier_id=supplier_id,
        customer_id=customer_id,
        party_fallback=True,
    )
    session.commit()
    return [_template_out(row).model_dump(mode="json") for row in rows]


@router.get("/templates", summary="List document templates")
def list_templates(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DESIGN))],
    document_type: Annotated[str | None, Query()] = None,
    active_only: Annotated[bool, Query()] = False,
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    customer_id: Annotated[uuid.UUID | None, Query()] = None,
) -> list[dict[str, Any]]:
    rows = _service(request, session).list_templates(
        document_type=document_type,
        active_only=active_only,
        supplier_id=supplier_id,
        customer_id=customer_id,
    )
    session.commit()
    return [_template_out(row).model_dump(mode="json") for row in rows]


@router.get(
    "/templates/{template_id}",
    response_model=TemplateOut,
    summary="Get one document template",
)
def get_template(
    template_id: uuid.UUID,
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DESIGN))],
) -> TemplateOut:
    template = _service(request, session).get_template(template_id)
    result = _template_out(template)
    session.commit()
    response.headers.update(etag_headers(template.version))
    return result


@router.post(
    "/templates", response_model=TemplateOut, status_code=201, summary="Create a document template"
)
def create_template(
    payload: TemplateCreateRequest,
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DESIGN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    template = _service(request, session).create_template(
        actor,
        document_type=payload.document_type,
        name=payload.name,
        supplier_id=payload.supplier_id,
        customer_id=payload.customer_id,
        page_width_mm=payload.page_width_mm,
        page_height_mm=payload.page_height_mm,
        margin_mm=payload.margin_mm,
        layout=payload.layout,
        is_default=payload.is_default,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = _template_out(template)
    return _complete(
        idempotency,
        session,
        response,
        result.model_dump(mode="json"),
        201,
        etag_version=template.version,
    )


@router.patch(
    "/templates/{template_id}",
    response_model=TemplateOut,
    summary="Update a document template",
)
def patch_template(
    template_id: uuid.UUID,
    payload: TemplateUpdateRequest,
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DESIGN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    service = _service(request, session)
    current = service.get_template(template_id)
    require_if_match(request, current.version)
    fields_set = payload.model_fields_set
    template = service.update_template(
        actor,
        template_id,
        expected_version=current.version,
        name=payload.name if "name" in fields_set else UNSET,
        supplier_id=payload.supplier_id if "supplier_id" in fields_set else UNSET,
        customer_id=payload.customer_id if "customer_id" in fields_set else UNSET,
        page_width_mm=payload.page_width_mm if "page_width_mm" in fields_set else UNSET,
        page_height_mm=payload.page_height_mm if "page_height_mm" in fields_set else UNSET,
        margin_mm=payload.margin_mm if "margin_mm" in fields_set else UNSET,
        layout=payload.layout if "layout" in fields_set else UNSET,
        request_id=request_id(request),
    )
    result = _template_out(template)
    return _complete(
        idempotency,
        session,
        response,
        result.model_dump(mode="json"),
        200,
        etag_version=template.version,
    )


def _template_command(
    template_id: uuid.UUID,
    command: str,
    request: Request,
    response: Response,
    session: Session,
    actor: ActorContext,
    idempotency: IdempotencyContext,
) -> Response:
    service = _service(request, session)
    if command == "activate":
        template = service.activate_template(actor, template_id, request_id=request_id(request))
    elif command == "deactivate":
        template = service.deactivate_template(actor, template_id, request_id=request_id(request))
    else:
        template = service.set_default_template(actor, template_id, request_id=request_id(request))
    result = _template_out(template)
    return _complete(
        idempotency,
        session,
        response,
        result.model_dump(mode="json"),
        200,
        etag_version=template.version,
    )


@router.post(
    "/templates/{template_id}/activate",
    response_model=TemplateOut,
    summary="Activate a document template",
)
def activate_template(
    template_id: uuid.UUID,
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DESIGN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[dict[str, Any] | None, Body()] = None,
) -> Response:
    _ = payload
    return _template_command(
        template_id, "activate", request, response, session, actor, idempotency
    )


@router.post(
    "/templates/{template_id}/deactivate",
    response_model=TemplateOut,
    summary="Deactivate a document template",
)
def deactivate_template(
    template_id: uuid.UUID,
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DESIGN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[dict[str, Any] | None, Body()] = None,
) -> Response:
    _ = payload
    return _template_command(
        template_id, "deactivate", request, response, session, actor, idempotency
    )


@router.post(
    "/templates/{template_id}/set-default",
    response_model=TemplateOut,
    summary="Set a document template as its scope default",
)
def set_default_template(
    template_id: uuid.UUID,
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DESIGN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[dict[str, Any] | None, Body()] = None,
) -> Response:
    _ = payload
    return _template_command(
        template_id, "set-default", request, response, session, actor, idempotency
    )


# -- catalogue and previews ---------------------------------------------------------


@router.get(
    "/field-catalogue",
    response_model=FieldCatalogueOut,
    summary="Get the field catalogue",
)
def get_field_catalogue(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DESIGN))],
    document_type: Annotated[str | None, Query()] = None,
) -> dict[str, Any]:
    from app.core.errors import UnprocessableError as _UE

    if document_type is not None and document_type not in DOCUMENT_TYPES:
        raise _UE(
            f"Unknown document_type {document_type!r}.",
            details={"document_type": document_type},
        )
    return _service(request, session).catalogue(document_type)


@router.get(
    "/templates/{template_id}/preview-data",
    summary="Resolve designer preview data for a template",
)
def get_template_preview_data(
    template_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DESIGN))],
    record_id: Annotated[uuid.UUID | None, Query()] = None,
) -> dict[str, Any]:
    service = _service(request, session)
    template = service.get_template(template_id)
    result = service.preview_data(template, record_id=record_id)
    session.commit()
    return result


@router.post(
    "/templates/{template_id}/resolve-preview",
    summary="Resolve a draft layout for the designer canvas",
)
def resolve_template_preview(
    template_id: uuid.UUID,
    payload: ResolvePreviewRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_DESIGN))],
) -> dict[str, Any]:
    service = _service(request, session)
    template = service.get_template(template_id)
    page_override = (
        {
            "width_mm": payload.page.width_mm,
            "height_mm": payload.page.height_mm,
            "margin_mm": payload.page.margin_mm,
        }
        if payload.page is not None
        else None
    )
    return service.resolve_draft_preview(template, payload.layout, page_override=page_override)


# -- purchase orders -------------------------------------------------------------------


@router.get(
    "/purchase-orders/{po_id}/document-data",
    summary="Resolved purchase order document data",
)
def get_po_document_data(
    po_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_PO_VIEW))],
    template_id: Annotated[uuid.UUID | None, Query()] = None,
) -> dict[str, Any]:
    result = _service(request, session).po_document_data(po_id, template_id=template_id)
    session.commit()
    return result


@router.post("/purchase-orders/{po_id}/document.pdf", summary="Generate a purchase order PDF")
def generate_po_pdf(
    po_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_PO_VIEW))],
    payload: Annotated[GeneratePdfRequest | None, Body()] = None,
) -> Response:
    template_id = payload.template_id if payload is not None else None
    pdf_bytes, order, _template = _service(request, session).generate_po_pdf(
        actor, po_id, template_id=template_id, request_id=request_id(request)
    )
    session.commit()
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{order.document_number}.pdf"'},
    )


# -- sales orders (feature 28) --------------------------------------------------------


@router.post(
    "/sales-orders/{order_id}/acknowledgement.pdf",
    summary="Generate a sales order acknowledgement PDF",
)
def generate_sales_order_acknowledgement_pdf(
    order_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_SO_VIEW))],
    payload: Annotated[GeneratePdfRequest | None, Body()] = None,
) -> Response:
    template_id = payload.template_id if payload is not None else None
    pdf_bytes, order, _template = _service(
        request, session
    ).generate_sales_order_acknowledgement_pdf(
        actor, order_id, template_id=template_id, request_id=request_id(request)
    )
    session.commit()
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{order.document_number}.pdf"'},
    )


# -- sales invoices (feature 17) ------------------------------------------------------


@router.get(
    "/sales-invoices/{invoice_id}/document-data",
    summary="Resolved sales invoice document data",
)
def get_sales_invoice_document_data(
    invoice_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_SALES_INVOICE_VIEW))],
    template_id: Annotated[uuid.UUID | None, Query()] = None,
) -> dict[str, Any]:
    result = _service(request, session).invoice_document_data(invoice_id, template_id=template_id)
    session.commit()
    return result


@router.post("/sales-invoices/{invoice_id}/document.pdf", summary="Generate a sales invoice PDF")
def generate_sales_invoice_pdf(
    invoice_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_SALES_INVOICE_VIEW))],
    payload: Annotated[GeneratePdfRequest | None, Body()] = None,
) -> Response:
    template_id = payload.template_id if payload is not None else None
    pdf_bytes, invoice, _template = _service(request, session).generate_sales_invoice_pdf(
        actor, invoice_id, template_id=template_id, request_id=request_id(request)
    )
    session.commit()
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{invoice.document_number}.pdf"'},
    )


# -- putaway labels ---------------------------------------------------------------------


@router.post("/putaway-labels/{location_id}/document.pdf", summary="Download a putaway label PDF")
def generate_putaway_pdf(
    location_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_LOCATION_VIEW))],
    payload: Annotated[GeneratePdfRequest | None, Body()] = None,
) -> Response:
    template_id = payload.template_id if payload is not None else None
    pdf_bytes, location, _template = _service(request, session).generate_putaway_pdf(
        location_id, template_id=template_id
    )
    session.commit()
    filename = (
        f"putaway-{location.code}.pdf".replace('"', "_").replace("\r", "_").replace("\n", "_")
    )
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


# -- package labels (feature 16) ------------------------------------------------------


@router.post("/package-labels/{package_id}/document.pdf", summary="Download a package label PDF")
def generate_package_pdf(
    package_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_SHIPMENT_VIEW))],
    payload: Annotated[GeneratePdfRequest | None, Body()] = None,
) -> Response:
    pdf_bytes, package, _template = _service(request, session).generate_package_pdf(
        package_id, template_id=payload.template_id if payload is not None else None
    )
    session.commit()
    filename = (
        f"package-{package.package_index}.pdf".replace('"', "_")
        .replace("\r", "_")
        .replace("\n", "_")
    )
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


__all__ = ["router"]
