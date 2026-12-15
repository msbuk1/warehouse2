"""Payment run API routes (feature 24: propose/adjust/cancel/confirm).

Routes only translate HTTP into ``PaymentRunService`` calls — the service is
the sole write path. Every write requires an Idempotency-Key and commits
through the idempotency record in one transaction (X-10). Detail reads
return an ETag header (X-11). Confirmation requires recent re-authentication
(the stock-count precedent: the re-authentication dependency runs before
the permission scope) and its downloads audit before the response is sent.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import Response as FileResponse
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    PageMeta,
    PaginationParams,
    PermissionScope,
    etag_headers,
    pagination,
    request_id,
    require_authenticated,
    require_idempotency,
    require_permission,
    require_reauthentication,
)
from app.core.db import get_db
from app.core.errors import NotFoundError
from app.core.field_crypto import FieldCipher
from app.domains.finance.paymentruns.models import (
    STATUS_LABELS,
    PaymentRun,
    PaymentRunLine,
    PaymentRunSupplier,
)
from app.domains.finance.paymentruns.schemas import (
    PaymentRunCancelRequest,
    PaymentRunExceptionOut,
    PaymentRunLineAdjustRequest,
    PaymentRunLineAllocationOut,
    PaymentRunLineOut,
    PaymentRunListOut,
    PaymentRunOut,
    PaymentRunPageOut,
    PaymentRunProposeRequest,
    PaymentRunStandaloneReverseRequest,
    PaymentRunSupplierAdjustRequest,
    PaymentRunSupplierOut,
)
from app.domains.finance.paymentruns.services import PaymentRunService, line_order_key
from app.domains.platform.attachments.storage import AttachmentStorage

router = APIRouter(prefix="/payment-runs", tags=["payment-runs"])

_VIEW = "accounting:payment:view"
_RUN = "accounting:payment:run"
_PAY = "accounting:payment:pay"
_CANCEL = "accounting:payment:cancel"
_REVERSE = "purchasing:payment:reverse"


def _service(session: Session, request: Request) -> PaymentRunService:
    settings = request.app.state.settings
    return PaymentRunService(
        session,
        cipher=FieldCipher.from_settings(settings),
        storage=AttachmentStorage(settings.attachment_root),
    )


def _attachment_response(content: bytes, *, media_type: str, filename: str) -> FileResponse:
    safe_name = filename.replace('"', "_").replace("\\", "_")
    return FileResponse(
        content=content,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{safe_name}"'},
    )


def _status_label(status: str) -> str:
    return STATUS_LABELS.get(status, str(status))


def _line_out(line: PaymentRunLine) -> PaymentRunLineOut:
    base = PaymentRunLineOut.model_validate(line)
    base.allocations = [
        PaymentRunLineAllocationOut.model_validate(link) for link in line.line_allocations
    ]
    return base


def _supplier_out(row: PaymentRunSupplier) -> PaymentRunSupplierOut:
    lines = sorted(
        row.lines,
        key=lambda line: line_order_key(
            line.due_date, line.document_date, line.purchase_invoice_id
        ),
    )
    return PaymentRunSupplierOut(
        id=row.id,
        run_id=row.run_id,
        supplier_id=row.supplier_id,
        total_invoice_amount=row.total_invoice_amount,
        total_debit_note_amount=row.total_debit_note_amount,
        total_credit_amount=row.total_credit_amount,
        total_cash_amount=row.total_cash_amount,
        resulting_payment_id=row.resulting_payment_id,
        remittance_sha256=row.remittance_sha256,
        remittance_byte_size=row.remittance_byte_size,
        remittance_file_name=row.remittance_file_name,
        version=row.version,
        lines=[_line_out(line) for line in lines],
    )


def _detail_out(run: PaymentRun) -> PaymentRunOut:
    return PaymentRunOut(
        id=run.id,
        document_type=run.document_type,
        document_number=run.document_number,
        status=run.status,
        status_label=_status_label(run.status),
        version=run.version,
        currency_code=run.currency_code,
        bank_account_id=run.bank_account_id,
        supplier_filter_id=run.supplier_filter_id,
        run_date=run.run_date,
        total_invoice_amount=run.total_invoice_amount,
        total_debit_note_amount=run.total_debit_note_amount,
        total_credit_amount=run.total_credit_amount,
        total_cash_amount=run.total_cash_amount,
        payment_count=run.payment_count,
        file_name=run.file_name,
        file_sha256=run.file_sha256,
        file_byte_size=run.file_byte_size,
        confirmed_at=run.confirmed_at,
        confirmed_by=run.confirmed_by,
        cancelled_at=run.cancelled_at,
        cancelled_by=run.cancelled_by,
        cancelled_reason=run.cancelled_reason,
        created_by=run.created_by,
        created_at=run.created_at,
        updated_at=run.updated_at,
        suppliers=[_supplier_out(row) for row in run.suppliers],
        exceptions=[PaymentRunExceptionOut.model_validate(row) for row in run.exceptions],
    )


def _list_out(run: PaymentRun) -> PaymentRunListOut:
    return PaymentRunListOut(
        id=run.id,
        document_number=run.document_number,
        status=run.status,
        status_label=_status_label(run.status),
        version=run.version,
        bank_account_id=run.bank_account_id,
        supplier_filter_id=run.supplier_filter_id,
        run_date=run.run_date,
        total_invoice_amount=run.total_invoice_amount,
        total_debit_note_amount=run.total_debit_note_amount,
        total_credit_amount=run.total_credit_amount,
        total_cash_amount=run.total_cash_amount,
        payment_count=run.payment_count,
        created_at=run.created_at,
        updated_at=run.updated_at,
    )


def _complete(
    idempotency: IdempotencyContext,
    session: Session,
    response: Response,
    result: PaymentRunOut,
    status_code: int,
) -> PaymentRunOut:
    headers = etag_headers(result.version)
    idempotency.complete(
        status_code=status_code, body=result.model_dump(mode="json"), headers=headers
    )
    session.commit()
    response.headers.update(headers)
    return result


@router.get("", response_model=PaymentRunPageOut, summary="List payment runs")
def list_payment_runs(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    status: Annotated[str | None, Query()] = None,
    bank_account_id: Annotated[uuid.UUID | None, Query()] = None,
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
) -> PaymentRunPageOut:
    rows, total = PaymentRunService(session).list_runs(
        offset=paging.offset,
        limit=paging.limit,
        status=status,
        bank_account_id=bank_account_id,
        supplier_id=supplier_id,
        sort=paging.sort,
    )
    return PaymentRunPageOut(
        data=[_list_out(row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.post("", response_model=PaymentRunOut, status_code=201, summary="Propose a payment run")
def propose_payment_run(
    payload: PaymentRunProposeRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RUN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentRunOut:
    run = PaymentRunService(session).propose(
        actor,
        bank_account_id=payload.bank_account_id,
        run_date=payload.run_date,
        supplier_id=payload.supplier_id,
        request_id=request_id(request),
    )
    result = _detail_out(run)
    return _complete(idempotency, session, response, result, 201)


@router.get(
    "/{run_id}",
    response_model=PaymentRunOut,
    summary="Get one payment run",
    responses={404: {"description": "Payment run not found."}},
)
def get_payment_run(
    run_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> PaymentRunOut:
    run = PaymentRunService(session).get(run_id)
    result = _detail_out(run)
    response.headers.update(etag_headers(run.version))
    return result


@router.patch(
    "/{run_id}/lines/{line_id}",
    response_model=PaymentRunOut,
    summary="Adjust one proposed line",
    responses={404: {"description": "Payment run or line not found."}},
)
def adjust_payment_run_line(
    run_id: uuid.UUID,
    line_id: uuid.UUID,
    payload: PaymentRunLineAdjustRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RUN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentRunOut:
    peek_line = session.get(PaymentRunLine, line_id)
    if peek_line is not None:
        peek_supplier = session.get(PaymentRunSupplier, peek_line.supplier_row_id)
        if peek_supplier is None or peek_supplier.run_id != run_id:
            raise NotFoundError("Payment run line not found.")
    run = PaymentRunService(session).adjust_line(
        actor,
        line_id,
        included=payload.included,
        adjusted_amount=payload.adjusted_amount,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = _detail_out(run)
    return _complete(idempotency, session, response, result, 200)


@router.patch(
    "/{run_id}/suppliers/{supplier_id}",
    response_model=PaymentRunOut,
    summary="Include or exclude one supplier in a run",
    responses={404: {"description": "Payment run supplier not found."}},
)
def adjust_payment_run_supplier(
    run_id: uuid.UUID,
    supplier_id: uuid.UUID,
    payload: PaymentRunSupplierAdjustRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RUN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentRunOut:
    run = PaymentRunService(session).adjust_supplier(
        actor,
        run_id,
        supplier_id,
        included=payload.included,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = _detail_out(run)
    return _complete(idempotency, session, response, result, 200)


@router.post(
    "/{run_id}/cancel",
    response_model=PaymentRunOut,
    summary="Cancel a proposed payment run",
    responses={404: {"description": "Payment run not found."}},
)
def cancel_payment_run(
    run_id: uuid.UUID,
    payload: PaymentRunCancelRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CANCEL))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentRunOut:
    run = PaymentRunService(session).cancel(
        actor,
        run_id,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = _detail_out(run)
    return _complete(idempotency, session, response, result, 200)


@router.post(
    "/{run_id}/confirm",
    response_model=PaymentRunOut,
    summary="Confirm a payment run (re-authenticated)",
    responses={404: {"description": "Payment run not found."}},
)
def confirm_payment_run(
    run_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_reauthentication)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_PAY))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentRunOut:
    run = _service(session, request).confirm(actor, run_id, request_id=request_id(request))
    result = _detail_out(run)
    return _complete(idempotency, session, response, result, 200)


@router.get(
    "/{run_id}/file",
    summary="Download the confirmed run's BACS file",
    responses={404: {"description": "Payment run not found."}},
)
def download_payment_run_file(
    run_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_PAY))],
) -> FileResponse:
    content, filename = _service(session, request).download_file(
        actor, run_id, request_id=request_id(request)
    )
    session.commit()
    return _attachment_response(content, media_type="text/plain", filename=filename)


@router.get(
    "/{run_id}/remittances/{supplier_id}",
    summary="Download one supplier's remittance advice",
    responses={404: {"description": "Payment run or supplier not found."}},
)
def download_payment_run_remittance(
    run_id: uuid.UUID,
    supplier_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_PAY))],
) -> FileResponse:
    content, filename = _service(session, request).download_remittance(
        actor, run_id, supplier_id, request_id=request_id(request)
    )
    session.commit()
    return _attachment_response(content, media_type="application/pdf", filename=filename)


@router.post(
    "/{run_id}/lines/{line_id}/allocations/{allocation_id}/reverse",
    response_model=PaymentRunOut,
    summary="Reverse a stand-alone allocation created by confirmation",
    responses={404: {"description": "Payment run, line or allocation not found."}},
)
def reverse_standalone_allocation(
    run_id: uuid.UUID,
    line_id: uuid.UUID,
    allocation_id: uuid.UUID,
    payload: PaymentRunStandaloneReverseRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_REVERSE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentRunOut:
    run = _service(session, request).reverse_standalone(
        actor,
        run_id,
        line_id,
        allocation_id,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = _detail_out(run)
    return _complete(idempotency, session, response, result, 200)


__all__ = ["router"]
