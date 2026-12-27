"""Goods receipt API routes (feature 10, P2P-09..16).

Routes only translate HTTP into ``GoodsReceiptService`` calls — the service
is the sole write path. Every write requires an Idempotency-Key; there is
no DELETE or PATCH route, so a posted receipt cannot be edited or deleted
(P2P-15): corrections go through ``POST /{id}/reverse``. Detail reads
return an ETag header (X-11).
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
from app.domains.platform.money import ZERO, line_vat, round_line_money
from app.domains.purchasing.orders.models import PurchaseOrder
from app.domains.purchasing.receiving.models import (
    GoodsReceipt,
    GoodsReceiptCharge,
)
from app.domains.purchasing.receiving.schemas import (
    GoodsReceiptChargeOut,
    GoodsReceiptCreateRequest,
    GoodsReceiptLineOut,
    GoodsReceiptListOut,
    GoodsReceiptOut,
    GoodsReceiptPageOut,
    GoodsReceiptReverseRequest,
    ReceivingDiscrepancyOut,
    ReceivingDiscrepancyPageOut,
    status_label,
)
from app.domains.purchasing.receiving.services import (
    DiscrepancyRow,
    GoodsReceiptService,
    ReceiptLineInput,
)

router = APIRouter(prefix="/goods-receipts", tags=["purchasing"])
discrepancies_router = APIRouter(prefix="/receiving-discrepancies", tags=["purchasing"])

_VIEW = "purchasing:receipt:view"
_CREATE = "purchasing:receipt:create"
_REVERSE = "purchasing:receipt:reverse"


# -- presenters -----------------------------------------------------------------


def _charge_out(row: GoodsReceiptCharge) -> GoodsReceiptChargeOut:
    vat_amount = (
        line_vat(row.effective_amount, row.vat_rate_pct) if row.vat_rate_pct is not None else ZERO
    )
    return GoodsReceiptChargeOut(
        id=row.id,
        line_number=row.line_number,
        charge_definition_id=row.charge_definition_id,
        definition_code=row.definition_code,
        definition_name=row.definition_name,
        side=row.side,
        basis=row.basis,
        applies_per=row.applies_per,
        rate=row.rate,
        basis_quantity=row.basis_quantity,
        amount=row.amount,
        vat_code_id=row.vat_code_id,
        vat_rate_pct=row.vat_rate_pct,
        account_role=row.account_role,
        resolved_account_id=row.resolved_account_id,
        determination_rule_id=row.determination_rule_id,
        source_charge_id=row.source_charge_id,
        source_purchase_order_charge_id=row.source_purchase_order_charge_id,
        source_fulfilment_type=row.source_fulfilment_type,
        source_fulfilment_id=row.source_fulfilment_id,
        is_overridden=row.is_overridden,
        effective_amount=row.effective_amount,
        vat_amount=vat_amount,
        gross_amount=round_line_money(row.effective_amount + vat_amount),
    )


def _po_number(session: Session, purchase_order_id: uuid.UUID) -> str | None:
    order = session.get(PurchaseOrder, purchase_order_id)
    return order.document_number if order is not None else None


def _detail_out(receipt: GoodsReceipt, session: Session) -> GoodsReceiptOut:
    return GoodsReceiptOut(
        id=receipt.id,
        document_type=receipt.document_type,
        document_number=receipt.document_number,
        status=receipt.status,
        status_label=status_label(receipt.status),
        version=receipt.version,
        currency_code=receipt.currency_code,
        purchase_order_id=receipt.purchase_order_id,
        purchase_order_number=_po_number(session, receipt.purchase_order_id),
        supplier_id=receipt.supplier_id,
        warehouse_id=receipt.warehouse_id,
        receipt_date=receipt.receipt_date,
        reference=receipt.reference,
        stock_document_id=receipt.stock_document_id,
        journal_entry_id=receipt.journal_entry_id,
        reversal_stock_document_id=receipt.reversal_stock_document_id,
        reversal_journal_entry_id=receipt.reversal_journal_entry_id,
        reversed_by=receipt.reversed_by,
        reversed_at=receipt.reversed_at,
        total_quantity=receipt.total_quantity,
        receipt_net_total=receipt.receipt_net_total,
        exchange_rate=receipt.exchange_rate,
        rate_source=receipt.rate_source,
        forward_contract_ref=receipt.forward_contract_ref,
        rate_feed_variance_pct=DocumentCurrencyService(session).tolerance_variance_pct(
            currency_code=receipt.currency_code,
            document_date=receipt.receipt_date,
            rate=receipt.exchange_rate,
        ),
        receipt_net_total_base=receipt.receipt_net_total_base,
        base_currency_code=DocumentCurrencyService(session).base_currency_code(),
        created_by=receipt.created_by,
        created_at=receipt.created_at,
        updated_at=receipt.updated_at,
        lines=[GoodsReceiptLineOut.model_validate(line) for line in receipt.lines],
        charges=[_charge_out(charge) for charge in receipt.charges],
        discrepancies=[
            ReceivingDiscrepancyOut(
                id=row.id,
                goods_receipt_id=row.goods_receipt_id,
                goods_receipt_number=receipt.document_number,
                goods_receipt_status=receipt.status,
                goods_receipt_line_id=row.goods_receipt_line_id,
                purchase_order_id=row.purchase_order_id,
                purchase_order_number=_po_number(session, row.purchase_order_id),
                purchase_order_line_id=row.purchase_order_line_id,
                product_id=row.product_id,
                discrepancy_type=row.discrepancy_type,
                status=row.status,
                ordered_quantity=row.ordered_quantity,
                received_quantity=row.received_quantity,
                quantity_variance=row.quantity_variance,
                expected_unit_cost=row.expected_unit_cost,
                recorded_unit_cost=row.recorded_unit_cost,
                notes=row.notes,
                evidence_reference=row.evidence_reference,
                recorded_by=row.recorded_by,
                created_at=row.created_at,
            )
            for row in receipt.discrepancies
        ],
    )


def _list_out(receipt: GoodsReceipt, session: Session) -> GoodsReceiptListOut:
    return GoodsReceiptListOut(
        id=receipt.id,
        document_number=receipt.document_number,
        status=receipt.status,
        status_label=status_label(receipt.status),
        version=receipt.version,
        purchase_order_id=receipt.purchase_order_id,
        purchase_order_number=_po_number(session, receipt.purchase_order_id),
        supplier_id=receipt.supplier_id,
        warehouse_id=receipt.warehouse_id,
        receipt_date=receipt.receipt_date,
        reference=receipt.reference,
        stock_document_id=receipt.stock_document_id,
        journal_entry_id=receipt.journal_entry_id,
        total_quantity=receipt.total_quantity,
        receipt_net_total=receipt.receipt_net_total,
        created_at=receipt.created_at,
        updated_at=receipt.updated_at,
    )


def _discrepancy_out(row: DiscrepancyRow) -> ReceivingDiscrepancyOut:
    discrepancy = row.discrepancy
    return ReceivingDiscrepancyOut(
        id=discrepancy.id,
        goods_receipt_id=discrepancy.goods_receipt_id,
        goods_receipt_number=row.goods_receipt_number,
        goods_receipt_status=row.goods_receipt_status,
        goods_receipt_line_id=discrepancy.goods_receipt_line_id,
        purchase_order_id=discrepancy.purchase_order_id,
        purchase_order_number=row.purchase_order_number,
        purchase_order_line_id=discrepancy.purchase_order_line_id,
        product_id=discrepancy.product_id,
        discrepancy_type=discrepancy.discrepancy_type,
        status=discrepancy.status,
        ordered_quantity=discrepancy.ordered_quantity,
        received_quantity=discrepancy.received_quantity,
        quantity_variance=discrepancy.quantity_variance,
        expected_unit_cost=discrepancy.expected_unit_cost,
        recorded_unit_cost=discrepancy.recorded_unit_cost,
        notes=discrepancy.notes,
        evidence_reference=discrepancy.evidence_reference,
        recorded_by=discrepancy.recorded_by,
        created_at=discrepancy.created_at,
    )


def _complete(
    idempotency: IdempotencyContext,
    session: Session,
    response: Response,
    result: GoodsReceiptOut,
    status_code: int,
) -> GoodsReceiptOut:
    headers = etag_headers(result.version)
    idempotency.complete(
        status_code=status_code, body=result.model_dump(mode="json"), headers=headers
    )
    session.commit()
    response.headers.update(headers)
    return result


# -- goods receipts ----------------------------------------------------------------


@router.post(
    "",
    response_model=GoodsReceiptOut,
    status_code=201,
    summary="Post a goods receipt",
)
def create_goods_receipt(
    payload: GoodsReceiptCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CREATE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> GoodsReceiptOut:
    receipt = GoodsReceiptService(session).post(
        actor,
        purchase_order_id=payload.purchase_order_id,
        receipt_date=payload.receipt_date,
        reference=payload.reference,
        lines=[
            ReceiptLineInput(
                purchase_order_line_id=line.purchase_order_line_id,
                quantity=line.quantity,
                location_id=line.location_id,
                unit_cost=line.unit_cost,
                lot_number=line.lot_number,
                expiry_date=line.expiry_date,
                serial_number=line.serial_number,
                discrepancy_type=line.discrepancy_type,
                discrepancy_notes=line.discrepancy_notes,
                evidence_reference=line.evidence_reference,
            )
            for line in payload.lines
        ],
        currency_code=payload.currency_code,
        exchange_rate=payload.exchange_rate,
        rate_source=payload.rate_source,
        forward_contract_ref=payload.forward_contract_ref,
        request_id=request_id(request),
    )
    return _complete(idempotency, session, response, _detail_out(receipt, session), 201)


@router.get("", response_model=GoodsReceiptPageOut, summary="List goods receipts")
def list_goods_receipts(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    purchase_order_id: Annotated[uuid.UUID | None, Query()] = None,
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[int | None, Query()] = None,
    search: Annotated[str | None, Query(max_length=100)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
) -> GoodsReceiptPageOut:
    rows, total = GoodsReceiptService(session).list_receipts(
        offset=paging.offset,
        limit=paging.limit,
        purchase_order_id=purchase_order_id,
        supplier_id=supplier_id,
        warehouse_id=warehouse_id,
        status=status,
        search=search,
        date_from=date_from,
        date_to=date_to,
        sort=paging.sort,
        filter=paging.filter,
    )
    return GoodsReceiptPageOut(
        data=[_list_out(row, session) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.get(
    "/{goods_receipt_id}",
    response_model=GoodsReceiptOut,
    summary="Get one goods receipt",
    responses={404: {"description": "Goods receipt not found."}},
)
def get_goods_receipt(
    goods_receipt_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> GoodsReceiptOut:
    receipt = GoodsReceiptService(session).get(goods_receipt_id)
    result = _detail_out(receipt, session)
    response.headers.update(etag_headers(receipt.version))
    return result


@router.post(
    "/{goods_receipt_id}/reverse",
    response_model=GoodsReceiptOut,
    summary="Reverse a posted goods receipt",
    responses={404: {"description": "Goods receipt not found."}},
)
def reverse_goods_receipt(
    goods_receipt_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_REVERSE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[GoodsReceiptReverseRequest | None, Body()] = None,
) -> GoodsReceiptOut:
    _ = payload
    receipt = GoodsReceiptService(session).reverse(
        actor,
        goods_receipt_id,
        request_id=request_id(request),
    )
    return _complete(idempotency, session, response, _detail_out(receipt, session), 200)


# -- receiving discrepancies ----------------------------------------------------------


@discrepancies_router.get(
    "", response_model=ReceivingDiscrepancyPageOut, summary="List receiving discrepancies"
)
def list_receiving_discrepancies(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    status: Annotated[str | None, Query()] = None,
    discrepancy_type: Annotated[str | None, Query()] = None,
    purchase_order_id: Annotated[uuid.UUID | None, Query()] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
) -> ReceivingDiscrepancyPageOut:
    rows, total = GoodsReceiptService(session).list_discrepancies(
        offset=paging.offset,
        limit=paging.limit,
        status=status,
        discrepancy_type=discrepancy_type,
        purchase_order_id=purchase_order_id,
        date_from=date_from,
        date_to=date_to,
        sort=paging.sort,
        filter=paging.filter,
    )
    return ReceivingDiscrepancyPageOut(
        data=[_discrepancy_out(row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


__all__ = ["discrepancies_router", "router"]
