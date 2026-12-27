"""Purchase return API routes (feature 12, P2P-23/24).

Routes only translate HTTP into ``PurchaseReturnService`` /
``SupplierPerformanceService`` calls — the services are the sole write
path. Every write requires an Idempotency-Key; there is no DELETE or
PATCH route, so a posted return cannot be edited or deleted: corrections
go through ``POST /{id}/reverse``. Detail reads return an ETag header
(X-11). Supplier performance is a derived read-only view (P2P-24).
"""

from __future__ import annotations

import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Body, Depends, Query, Request, Response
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
)
from app.core.db import get_db
from app.domains.finance.currency.conversion import DocumentCurrencyService
from app.domains.purchasing.returns.models import (
    STATUS_LABELS,
    DebitNote,
    PurchaseReturn,
)
from app.domains.purchasing.returns.schemas import (
    DebitNoteLineOut,
    DebitNoteOut,
    PurchaseReturnCreateRequest,
    PurchaseReturnLineOut,
    PurchaseReturnListOut,
    PurchaseReturnOut,
    PurchaseReturnPageOut,
    PurchaseReturnReverseRequest,
    SupplierPerformanceOut,
)
from app.domains.purchasing.returns.services import (
    PurchaseReturnService,
    ReturnLineInput,
    SupplierPerformanceService,
)

router = APIRouter(prefix="/purchase-returns", tags=["purchasing"])
performance_router = APIRouter(prefix="/suppliers", tags=["purchasing"])

_VIEW = "purchasing:return:view"
_CREATE = "purchasing:return:create"
_REVERSE = "purchasing:return:reverse"
_PERFORMANCE_VIEW = "purchasing:performance:view"


def _status_label(status: str) -> str:
    return STATUS_LABELS.get(status, str(status))


def _debit_note_out(debit: DebitNote, session: Session) -> DebitNoteOut:
    return DebitNoteOut(
        id=debit.id,
        document_type=debit.document_type,
        document_number=debit.document_number,
        status=debit.status,
        status_label=_status_label(debit.status),
        version=debit.version,
        currency_code=debit.currency_code,
        purchase_return_id=debit.purchase_return_id,
        purchase_invoice_id=debit.purchase_invoice_id,
        supplier_id=debit.supplier_id,
        document_date=debit.document_date,
        accounting_date=debit.accounting_date,
        is_late=debit.is_late,
        net_total=debit.net_total,
        vat_total=debit.vat_total,
        grand_total=debit.grand_total,
        inventory_total=debit.inventory_total,
        ppv_total=debit.ppv_total,
        # Feature 32 slice 2 (FX-02/FX-04): rate fields plus the frozen
        # base-currency twins (32B D-B6/section 4.2).
        exchange_rate=debit.exchange_rate,
        rate_source=debit.rate_source,
        forward_contract_ref=debit.forward_contract_ref,
        rate_feed_variance_pct=DocumentCurrencyService(session).tolerance_variance_pct(
            currency_code=debit.currency_code,
            document_date=debit.document_date,
            rate=debit.exchange_rate,
        ),
        net_total_base=debit.net_total_base,
        vat_total_base=debit.vat_total_base,
        grand_total_base=debit.grand_total_base,
        inventory_total_base=debit.inventory_total_base,
        ppv_total_base=debit.ppv_total_base,
        base_currency_code=DocumentCurrencyService(session).base_currency_code(),
        journal_entry_id=debit.journal_entry_id,
        reversal_journal_entry_id=debit.reversal_journal_entry_id,
        created_at=debit.created_at,
        updated_at=debit.updated_at,
        lines=[DebitNoteLineOut.model_validate(line) for line in debit.lines],
    )


def _detail_out(ret: PurchaseReturn, session: Session) -> PurchaseReturnOut:
    return PurchaseReturnOut(
        id=ret.id,
        document_type=ret.document_type,
        document_number=ret.document_number,
        status=ret.status,
        status_label=_status_label(ret.status),
        version=ret.version,
        currency_code=ret.currency_code,
        purchase_order_id=ret.purchase_order_id,
        purchase_invoice_id=ret.purchase_invoice_id,
        supplier_id=ret.supplier_id,
        warehouse_id=ret.warehouse_id,
        reference=ret.reference,
        document_date=ret.document_date,
        accounting_date=ret.accounting_date,
        is_late=ret.is_late,
        total_quantity=ret.total_quantity,
        net_total=ret.net_total,
        vat_total=ret.vat_total,
        grand_total=ret.grand_total,
        inventory_total=ret.inventory_total,
        ppv_total=ret.ppv_total,
        # Feature 32 slice 2 (FX-02/FX-04): rate fields plus the frozen
        # base-currency twins; inventory and PPV convert at the receipt rate
        # (32B D-B7 rule B), the rest at the return's own header rate.
        exchange_rate=ret.exchange_rate,
        rate_source=ret.rate_source,
        forward_contract_ref=ret.forward_contract_ref,
        rate_feed_variance_pct=DocumentCurrencyService(session).tolerance_variance_pct(
            currency_code=ret.currency_code,
            document_date=ret.document_date,
            rate=ret.exchange_rate,
        ),
        net_total_base=ret.net_total_base,
        vat_total_base=ret.vat_total_base,
        grand_total_base=ret.grand_total_base,
        inventory_total_base=ret.inventory_total_base,
        ppv_total_base=ret.ppv_total_base,
        base_currency_code=DocumentCurrencyService(session).base_currency_code(),
        stock_document_id=ret.stock_document_id,
        journal_entry_id=ret.journal_entry_id,
        reversal_stock_document_id=ret.reversal_stock_document_id,
        reversal_journal_entry_id=ret.reversal_journal_entry_id,
        reversed_by=ret.reversed_by,
        reversed_at=ret.reversed_at,
        reversal_reason=ret.reversal_reason,
        created_by=ret.created_by,
        created_at=ret.created_at,
        updated_at=ret.updated_at,
        lines=[PurchaseReturnLineOut.model_validate(line) for line in ret.lines],
        debit_note=_debit_note_out(ret.debit_note, session) if ret.debit_note is not None else None,
    )


def _list_out(ret: PurchaseReturn) -> PurchaseReturnListOut:
    debit = ret.debit_note
    return PurchaseReturnListOut(
        id=ret.id,
        document_number=ret.document_number,
        status=ret.status,
        status_label=_status_label(ret.status),
        version=ret.version,
        purchase_order_id=ret.purchase_order_id,
        purchase_invoice_id=ret.purchase_invoice_id,
        supplier_id=ret.supplier_id,
        document_date=ret.document_date,
        accounting_date=ret.accounting_date,
        is_late=ret.is_late,
        total_quantity=ret.total_quantity,
        grand_total=ret.grand_total,
        ppv_total=ret.ppv_total,
        journal_entry_id=ret.journal_entry_id,
        debit_note_id=debit.id if debit is not None else None,
        debit_note_number=debit.document_number if debit is not None else None,
        created_at=ret.created_at,
        updated_at=ret.updated_at,
    )


def _complete(
    idempotency: IdempotencyContext,
    session: Session,
    response: Response,
    result: PurchaseReturnOut,
    status_code: int,
) -> PurchaseReturnOut:
    headers = etag_headers(result.version)
    idempotency.complete(
        status_code=status_code, body=result.model_dump(mode="json"), headers=headers
    )
    session.commit()
    response.headers.update(headers)
    return result


# -- purchase returns -----------------------------------------------------------------


@router.post(
    "",
    response_model=PurchaseReturnOut,
    status_code=201,
    summary="Post a purchase return",
)
def create_purchase_return(
    payload: PurchaseReturnCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CREATE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PurchaseReturnOut:
    ret = PurchaseReturnService(session).post(
        actor,
        document_date=payload.document_date,
        reference=payload.reference,
        lines=[
            ReturnLineInput(
                goods_receipt_line_id=line.goods_receipt_line_id,
                purchase_invoice_line_id=line.purchase_invoice_line_id,
                quantity=line.quantity,
                location_id=line.location_id,
                lot_id=line.lot_id,
            )
            for line in payload.lines
        ],
        currency_code=payload.currency_code,
        exchange_rate=payload.exchange_rate,
        rate_source=payload.rate_source,
        forward_contract_ref=payload.forward_contract_ref,
        request_id=request_id(request),
    )
    result = _detail_out(ret, session)
    return _complete(idempotency, session, response, result, 201)


@router.get("", response_model=PurchaseReturnPageOut, summary="List purchase returns")
def list_purchase_returns(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    purchase_order_id: Annotated[uuid.UUID | None, Query()] = None,
    purchase_invoice_id: Annotated[uuid.UUID | None, Query()] = None,
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
    is_late: Annotated[bool | None, Query()] = None,
    search: Annotated[str | None, Query(max_length=100)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
) -> PurchaseReturnPageOut:
    rows, total = PurchaseReturnService(session).list_returns(
        offset=paging.offset,
        limit=paging.limit,
        purchase_order_id=purchase_order_id,
        purchase_invoice_id=purchase_invoice_id,
        supplier_id=supplier_id,
        status=status,
        is_late=is_late,
        search=search,
        date_from=date_from,
        date_to=date_to,
        sort=paging.sort,
        filter=paging.filter,
    )
    return PurchaseReturnPageOut(
        data=[_list_out(row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.get(
    "/{purchase_return_id}",
    response_model=PurchaseReturnOut,
    summary="Get one purchase return",
    responses={404: {"description": "Purchase return not found."}},
)
def get_purchase_return(
    purchase_return_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> PurchaseReturnOut:
    ret = PurchaseReturnService(session).get(purchase_return_id)
    result = _detail_out(ret, session)
    response.headers.update(etag_headers(ret.version))
    return result


@router.post(
    "/{purchase_return_id}/reverse",
    response_model=PurchaseReturnOut,
    summary="Reverse a posted purchase return",
    responses={404: {"description": "Purchase return not found."}},
)
def reverse_purchase_return(
    purchase_return_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_REVERSE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[PurchaseReturnReverseRequest | None, Body()] = None,
) -> PurchaseReturnOut:
    ret = PurchaseReturnService(session).reverse(
        actor,
        purchase_return_id,
        reason=payload.reason if payload is not None else None,
        request_id=request_id(request),
    )
    result = _detail_out(ret, session)
    return _complete(idempotency, session, response, result, 200)


# -- supplier performance ------------------------------------------------------------


@performance_router.get(
    "/{supplier_id}/performance",
    response_model=SupplierPerformanceOut,
    summary="Derived supplier performance",
    responses={404: {"description": "Supplier not found."}},
)
def get_supplier_performance(
    supplier_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_PERFORMANCE_VIEW))],
) -> SupplierPerformanceOut:
    performance = SupplierPerformanceService(session).get_performance(supplier_id)
    return SupplierPerformanceOut.model_validate(performance)


__all__ = ["performance_router", "router"]
