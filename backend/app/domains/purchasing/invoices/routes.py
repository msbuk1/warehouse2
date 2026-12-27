"""Purchase invoice API routes (feature 11, P2P-17..20, P2P-25).

Routes only translate HTTP into ``PurchaseInvoiceService`` calls — the
service is the sole write path. Every write requires an Idempotency-Key;
there is no DELETE or PATCH route, so a recorded invoice cannot be edited
or deleted (R2R-23): corrections go through ``POST /{id}/void``. Detail
reads return an ETag header (X-11).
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
from app.domains.purchasing.invoices.models import (
    PurchaseInvoice,
    PurchaseInvoiceCharge,
)
from app.domains.purchasing.invoices.schemas import (
    PurchaseInvoiceChargeOut,
    PurchaseInvoiceCreateRequest,
    PurchaseInvoiceLineOut,
    PurchaseInvoiceListOut,
    PurchaseInvoiceMatchLineOut,
    PurchaseInvoiceMatchOut,
    PurchaseInvoiceOut,
    PurchaseInvoicePageOut,
    PurchaseInvoiceVoidRequest,
    status_label,
)
from app.domains.purchasing.invoices.services import (
    ChargeOverrideInput,
    InvoiceLineInput,
    PurchaseInvoiceService,
)
from app.domains.purchasing.orders.models import PurchaseOrder

router = APIRouter(prefix="/purchase-invoices", tags=["purchasing"])

_VIEW = "purchasing:invoice:view"
_CREATE = "purchasing:invoice:create"
_VOID = "purchasing:invoice:void"


# -- presenters -----------------------------------------------------------------


def _charge_out(row: PurchaseInvoiceCharge) -> PurchaseInvoiceChargeOut:
    vat_amount = (
        line_vat(row.effective_amount, row.vat_rate_pct) if row.vat_rate_pct is not None else ZERO
    )
    return PurchaseInvoiceChargeOut(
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
        source_receipt_charge_id=row.source_receipt_charge_id,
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


def _detail_out(invoice: PurchaseInvoice, session: Session) -> PurchaseInvoiceOut:
    return PurchaseInvoiceOut(
        id=invoice.id,
        document_type=invoice.document_type,
        document_number=invoice.document_number,
        status=invoice.status,
        status_label=status_label(invoice.status),
        version=invoice.version,
        currency_code=invoice.currency_code,
        purchase_order_id=invoice.purchase_order_id,
        purchase_order_number=_po_number(session, invoice.purchase_order_id),
        supplier_id=invoice.supplier_id,
        warehouse_id=invoice.warehouse_id,
        invoice_reference=invoice.invoice_reference,
        document_date=invoice.document_date,
        due_date=invoice.due_date,
        ap_control_account_id=invoice.ap_control_account_id,
        is_opening=invoice.is_opening,
        accounting_date=invoice.accounting_date,
        is_late=invoice.is_late,
        match_result=invoice.match_result,
        line_net_total=invoice.line_net_total,
        line_vat_total=invoice.line_vat_total,
        charge_net_total=invoice.charge_net_total,
        charge_vat_total=invoice.charge_vat_total,
        grand_total=invoice.grand_total,
        # Feature 32 slice 2 (FX-02/FX-04): snapshotted rate plus the
        # base-currency twins frozen on the header (32B D-B6).
        exchange_rate=invoice.exchange_rate,
        rate_source=invoice.rate_source,
        forward_contract_ref=invoice.forward_contract_ref,
        rate_feed_variance_pct=DocumentCurrencyService(session).tolerance_variance_pct(
            currency_code=invoice.currency_code,
            document_date=invoice.document_date,
            rate=invoice.exchange_rate,
        ),
        line_net_total_base=invoice.line_net_total_base,
        line_vat_total_base=invoice.line_vat_total_base,
        charge_net_total_base=invoice.charge_net_total_base,
        charge_vat_total_base=invoice.charge_vat_total_base,
        grand_total_base=invoice.grand_total_base,
        base_currency_code=DocumentCurrencyService(session).base_currency_code(),
        journal_entry_id=invoice.journal_entry_id,
        reversal_journal_entry_id=invoice.reversal_journal_entry_id,
        voided_by=invoice.voided_by,
        voided_at=invoice.voided_at,
        void_reason=invoice.void_reason,
        created_by=invoice.created_by,
        created_at=invoice.created_at,
        updated_at=invoice.updated_at,
        lines=[PurchaseInvoiceLineOut.model_validate(line) for line in invoice.lines],
        charges=[_charge_out(charge) for charge in invoice.charges],
    )


def _list_out(invoice: PurchaseInvoice, session: Session) -> PurchaseInvoiceListOut:
    return PurchaseInvoiceListOut(
        id=invoice.id,
        document_number=invoice.document_number,
        status=invoice.status,
        status_label=status_label(invoice.status),
        version=invoice.version,
        purchase_order_id=invoice.purchase_order_id,
        purchase_order_number=_po_number(session, invoice.purchase_order_id),
        supplier_id=invoice.supplier_id,
        warehouse_id=invoice.warehouse_id,
        invoice_reference=invoice.invoice_reference,
        document_date=invoice.document_date,
        accounting_date=invoice.accounting_date,
        is_late=invoice.is_late,
        match_result=invoice.match_result,
        grand_total=invoice.grand_total,
        journal_entry_id=invoice.journal_entry_id,
        created_at=invoice.created_at,
        updated_at=invoice.updated_at,
    )


def _complete(
    idempotency: IdempotencyContext,
    session: Session,
    response: Response,
    result: PurchaseInvoiceOut,
    status_code: int,
) -> PurchaseInvoiceOut:
    headers = etag_headers(result.version)
    idempotency.complete(
        status_code=status_code, body=result.model_dump(mode="json"), headers=headers
    )
    session.commit()
    response.headers.update(headers)
    return result


# -- purchase invoices ----------------------------------------------------------


@router.post(
    "",
    response_model=PurchaseInvoiceOut,
    status_code=201,
    summary="Record a purchase invoice",
)
def create_purchase_invoice(
    payload: PurchaseInvoiceCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CREATE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PurchaseInvoiceOut:
    invoice = PurchaseInvoiceService(session).record(
        actor,
        purchase_order_id=payload.purchase_order_id,
        invoice_reference=payload.invoice_reference,
        document_date=payload.document_date,
        lines=[
            InvoiceLineInput(
                purchase_order_line_id=line.purchase_order_line_id,
                goods_receipt_line_id=line.goods_receipt_line_id,
                quantity=line.quantity,
                unit_cost=line.unit_cost,
                vat_code_id=line.vat_code_id,
            )
            for line in payload.lines
        ],
        charge_overrides=[
            ChargeOverrideInput(
                source_charge_id=override.source_charge_id,
                source_receipt_charge_id=override.source_receipt_charge_id,
                override_amount=override.override_amount,
                override_reason=override.override_reason,
            )
            for override in payload.charge_overrides
        ],
        currency_code=payload.currency_code,
        exchange_rate=payload.exchange_rate,
        rate_source=payload.rate_source,
        forward_contract_ref=payload.forward_contract_ref,
        request_id=request_id(request),
    )
    result = _detail_out(invoice, session)
    return _complete(idempotency, session, response, result, 201)


@router.get("", response_model=PurchaseInvoicePageOut, summary="List purchase invoices")
def list_purchase_invoices(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    purchase_order_id: Annotated[uuid.UUID | None, Query()] = None,
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
    match_result: Annotated[str | None, Query()] = None,
    is_late: Annotated[bool | None, Query()] = None,
    search: Annotated[str | None, Query(max_length=100)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
) -> PurchaseInvoicePageOut:
    rows, total = PurchaseInvoiceService(session).list_invoices(
        offset=paging.offset,
        limit=paging.limit,
        purchase_order_id=purchase_order_id,
        supplier_id=supplier_id,
        status=status,
        match_result=match_result,
        is_late=is_late,
        search=search,
        date_from=date_from,
        date_to=date_to,
        sort=paging.sort,
        filter=paging.filter,
    )
    return PurchaseInvoicePageOut(
        data=[_list_out(row, session) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.get(
    "/{purchase_invoice_id}",
    response_model=PurchaseInvoiceOut,
    summary="Get one purchase invoice",
    responses={404: {"description": "Purchase invoice not found."}},
)
def get_purchase_invoice(
    purchase_invoice_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> PurchaseInvoiceOut:
    invoice = PurchaseInvoiceService(session).get(purchase_invoice_id)
    result = _detail_out(invoice, session)
    response.headers.update(etag_headers(invoice.version))
    return result


@router.get(
    "/{purchase_invoice_id}/match",
    response_model=PurchaseInvoiceMatchOut,
    summary="Get the three-way match result",
    responses={404: {"description": "Purchase invoice not found."}},
)
def get_purchase_invoice_match(
    purchase_invoice_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> PurchaseInvoiceMatchOut:
    invoice = PurchaseInvoiceService(session).get_match(purchase_invoice_id)
    return PurchaseInvoiceMatchOut(
        purchase_invoice_id=invoice.id,
        document_number=invoice.document_number,
        status=invoice.status,
        match_result=invoice.match_result,
        lines=[PurchaseInvoiceMatchLineOut.model_validate(line) for line in invoice.lines],
    )


@router.post(
    "/{purchase_invoice_id}/void",
    response_model=PurchaseInvoiceOut,
    summary="Void a recorded purchase invoice",
    responses={404: {"description": "Purchase invoice not found."}},
)
def void_purchase_invoice(
    purchase_invoice_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VOID))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[PurchaseInvoiceVoidRequest | None, Body()] = None,
) -> PurchaseInvoiceOut:
    invoice = PurchaseInvoiceService(session).void(
        actor,
        purchase_invoice_id,
        reason=payload.reason if payload is not None else None,
        request_id=request_id(request),
    )
    result = _detail_out(invoice, session)
    return _complete(idempotency, session, response, result, 200)


__all__ = ["router"]
