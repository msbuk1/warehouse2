"""Sales invoice / credit note / return / write-off API routes (feature 17).

Routes only translate HTTP into service calls — the services are the sole
write paths. Every write requires an Idempotency-Key; there is no DELETE
or PATCH route, so issued documents cannot be edited (corrections are
void, credit notes, reversals). Detail reads return an ETag (X-11).
``GET /sales-invoices/aging`` is declared before ``/{id}`` so the literal
segment wins.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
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
from app.domains.sales.invoices.balances import open_balance as sales_open_balance
from app.domains.sales.invoices.models import (
    RETURN_STATUS_LABELS,
    SalesInvoice,
    SalesInvoiceCharge,
    SalesReturn,
    WriteOffAllocation,
)
from app.domains.sales.invoices.returns import (
    ReceiptLineInput,
    ReturnLineInput,
    SalesReturnService,
)
from app.domains.sales.invoices.schemas import (
    AgingControlGroupOut,
    AgingCustomerOut,
    AgingInvoiceOut,
    AgingOut,
    CreditNoteCreateRequest,
    SalesInvoiceChargeOut,
    SalesInvoiceCreateRequest,
    SalesInvoiceLineOut,
    SalesInvoiceListOut,
    SalesInvoiceOut,
    SalesInvoicePageOut,
    SalesInvoiceReceiptAllocationOut,
    SalesInvoiceVoidRequest,
    SalesReturnCreateRequest,
    SalesReturnCreditRequest,
    SalesReturnLineOut,
    SalesReturnListOut,
    SalesReturnOut,
    SalesReturnPageOut,
    SalesReturnReceiptRequest,
    WriteOffAllocationOut,
    WriteOffCreateRequest,
    WriteOffReverseRequest,
    status_label,
)
from app.domains.sales.invoices.services import (
    CreditNoteLineInput,
    CreditNoteService,
    SalesInvoiceLineInput,
    SalesInvoiceService,
)
from app.domains.sales.invoices.writeoffs import WriteOffService

router = APIRouter(prefix="/sales-invoices", tags=["sales"])
credit_notes_router = APIRouter(prefix="/sales-credit-notes", tags=["sales"])
returns_router = APIRouter(prefix="/sales-returns", tags=["sales"])
writeoffs_router = APIRouter(prefix="/write-offs", tags=["sales"])

_VIEW = "sales:invoice:view"
_ISSUE = "sales:invoice:issue"
_VOID = "sales:invoice:void"
_WRITEOFF = "sales:invoice:writeoff"
_CREDIT_ISSUE = "sales:creditnote:issue"
_RETURN_VIEW = "sales:return:view"
_RETURN_PROCESS = "sales:return:process"


# -- presenters -----------------------------------------------------------------


def _charge_out(row: SalesInvoiceCharge) -> SalesInvoiceChargeOut:
    vat_amount = (
        line_vat(row.effective_amount, row.vat_rate_pct) if row.vat_rate_pct is not None else ZERO
    )
    return SalesInvoiceChargeOut(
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
        source_sales_order_charge_id=row.source_sales_order_charge_id,
        source_shipment_charge_id=row.source_shipment_charge_id,
        source_fulfilment_type=row.source_fulfilment_type,
        source_fulfilment_id=row.source_fulfilment_id,
        is_overridden=row.is_overridden,
        effective_amount=row.effective_amount,
        vat_amount=vat_amount,
        gross_amount=round_line_money(row.effective_amount + vat_amount),
    )


def _shipment_ids(invoice: SalesInvoice, session: Session) -> list[uuid.UUID]:
    from sqlalchemy import select

    from app.domains.sales.fulfilment.models import ShipmentLine

    line_ids = [line.shipment_line_id for line in invoice.lines if line.shipment_line_id]
    ids: set[uuid.UUID] = set()
    if line_ids:
        ids = {
            row[0]
            for row in session.execute(
                select(ShipmentLine.shipment_id).where(ShipmentLine.id.in_(line_ids))
            ).all()
            if row[0] is not None
        }
    if invoice.shipment_id is not None:
        ids.add(invoice.shipment_id)
    return sorted(ids, key=str)


def _receipt_allocations(
    invoice: SalesInvoice, session: Session
) -> list[SalesInvoiceReceiptAllocationOut]:
    """Every receipt-funded allocation against this invoice, live or reversed.

    Reads the allocation rows directly instead of joining through payments:
    a credit-funded allocation has no ``payment_id``; its funding receipt is
    the payment that created the customer credit. ``source_payment_id``
    resolves that receipt for both CASH and PARTY_CREDIT rows.
    """
    from sqlalchemy import select

    from app.domains.finance.payments.models import PartyCredit, Payment, PaymentAllocation

    allocations = list(
        session.execute(
            select(PaymentAllocation)
            .where(PaymentAllocation.sales_invoice_id == invoice.id)
            .order_by(PaymentAllocation.created_at, PaymentAllocation.id)
        )
        .scalars()
        .all()
    )
    if not allocations:
        return []
    credit_ids = {row.party_credit_id for row in allocations if row.party_credit_id is not None}
    credits = (
        {
            credit.id: credit
            for credit in session.execute(select(PartyCredit).where(PartyCredit.id.in_(credit_ids)))
            .scalars()
            .all()
        }
        if credit_ids
        else {}
    )
    payment_ids: set[uuid.UUID] = {
        row.payment_id for row in allocations if row.payment_id is not None
    }
    payment_ids.update(
        credit.source_payment_id
        for credit in credits.values()
        if credit.source_payment_id is not None
    )
    payments = (
        {
            payment.id: payment
            for payment in session.execute(select(Payment).where(Payment.id.in_(payment_ids)))
            .scalars()
            .all()
        }
        if payment_ids
        else {}
    )
    origin_credits = (
        {
            credit.source_payment_id: credit
            for credit in session.execute(
                select(PartyCredit).where(PartyCredit.source_payment_id.in_(payment_ids))
            )
            .scalars()
            .all()
            if credit.source_payment_id is not None
        }
        if payment_ids
        else {}
    )
    rows: list[SalesInvoiceReceiptAllocationOut] = []
    for allocation in allocations:
        credit = credits.get(allocation.party_credit_id) if allocation.party_credit_id else None
        source_payment_id = (
            credit.source_payment_id if credit is not None else allocation.payment_id
        )
        source_payment = payments.get(source_payment_id) if source_payment_id else None
        receipt_unallocated = None
        if source_payment is not None:
            funding_credit = origin_credits.get(source_payment.id)
            receipt_unallocated = (
                funding_credit.remaining_amount
                if funding_credit is not None
                else source_payment.unallocated_amount
            )
        rows.append(
            SalesInvoiceReceiptAllocationOut(
                id=allocation.id,
                source_payment_id=source_payment.id if source_payment is not None else None,
                source_document_number=(
                    source_payment.document_number if source_payment is not None else None
                ),
                party_credit_id=allocation.party_credit_id,
                source_type=allocation.source_type,
                amount=allocation.amount,
                status=allocation.status,
                receipt_amount=source_payment.amount if source_payment is not None else None,
                receipt_unallocated_amount=receipt_unallocated,
            )
        )
    return rows


def _detail_out(invoice: SalesInvoice, session: Session) -> SalesInvoiceOut:
    balance = (
        sales_open_balance(session, invoice) if invoice.invoice_type == "INVOICE" else Decimal("0")
    )
    return SalesInvoiceOut(
        id=invoice.id,
        document_type=invoice.document_type,
        document_number=invoice.document_number,
        invoice_type=invoice.invoice_type,
        status=invoice.status,
        status_label=status_label(invoice.status),
        version=invoice.version,
        currency_code=invoice.currency_code,
        sales_order_id=invoice.sales_order_id,
        customer_id=invoice.customer_id,
        warehouse_id=invoice.warehouse_id,
        customer_code=invoice.customer_code,
        customer_name=invoice.customer_name,
        shipment_id=invoice.shipment_id,
        shipment_ids=_shipment_ids(invoice, session),
        original_invoice_id=invoice.original_invoice_id,
        ar_control_account_id=invoice.ar_control_account_id,
        document_date=invoice.document_date,
        accounting_date=invoice.accounting_date,
        due_date=invoice.due_date,
        is_opening=invoice.is_opening,
        line_net_total=invoice.line_net_total,
        line_vat_total=invoice.line_vat_total,
        charge_net_total=invoice.charge_net_total,
        charge_vat_total=invoice.charge_vat_total,
        grand_total=invoice.grand_total,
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
        open_balance=balance,
        applied_amount=invoice.applied_amount,
        unapplied_amount=invoice.unapplied_amount,
        party_credit_id=invoice.party_credit_id,
        journal_entry_id=invoice.journal_entry_id,
        reversal_journal_entry_id=invoice.reversal_journal_entry_id,
        voided_by=invoice.voided_by,
        voided_at=invoice.voided_at,
        void_reason=invoice.void_reason,
        created_by=invoice.created_by,
        created_at=invoice.created_at,
        updated_at=invoice.updated_at,
        lines=[SalesInvoiceLineOut.model_validate(line) for line in invoice.lines],
        charges=[_charge_out(charge) for charge in invoice.charges],
        receipt_allocations=_receipt_allocations(invoice, session),
    )


def _list_out(invoice: SalesInvoice, session: Session) -> SalesInvoiceListOut:
    balance = (
        sales_open_balance(session, invoice) if invoice.invoice_type == "INVOICE" else Decimal("0")
    )
    return SalesInvoiceListOut(
        id=invoice.id,
        document_type=invoice.document_type,
        document_number=invoice.document_number,
        invoice_type=invoice.invoice_type,
        status=invoice.status,
        status_label=status_label(invoice.status),
        version=invoice.version,
        sales_order_id=invoice.sales_order_id,
        customer_id=invoice.customer_id,
        customer_code=invoice.customer_code,
        customer_name=invoice.customer_name,
        shipment_id=invoice.shipment_id,
        original_invoice_id=invoice.original_invoice_id,
        ar_control_account_id=invoice.ar_control_account_id,
        document_date=invoice.document_date,
        accounting_date=invoice.accounting_date,
        due_date=invoice.due_date,
        grand_total=invoice.grand_total,
        open_balance=balance,
        applied_amount=invoice.applied_amount,
        unapplied_amount=invoice.unapplied_amount,
        journal_entry_id=invoice.journal_entry_id,
        created_at=invoice.created_at,
        updated_at=invoice.updated_at,
    )


def _return_detail_out(row: SalesReturn, session: Session) -> SalesReturnOut:
    return SalesReturnOut(
        id=row.id,
        document_type=row.document_type,
        document_number=row.document_number,
        status=row.status,
        status_label=RETURN_STATUS_LABELS.get(row.status, row.status),
        version=row.version,
        currency_code=row.currency_code,
        sales_order_id=row.sales_order_id,
        sales_invoice_id=row.sales_invoice_id,
        customer_id=row.customer_id,
        warehouse_id=row.warehouse_id,
        rma_reference=row.rma_reference,
        reason_code=row.reason_code,
        reason_text=row.reason_text,
        requires_stock_receipt=row.requires_stock_receipt,
        is_complete=row.is_complete,
        stock_document_id=row.stock_document_id,
        stock_journal_entry_id=row.stock_journal_entry_id,
        credit_note_id=row.credit_note_id,
        received_by=row.received_by,
        received_at=row.received_at,
        credited_by=row.credited_by,
        credited_at=row.credited_at,
        created_by=row.created_by,
        created_at=row.created_at,
        updated_at=row.updated_at,
        exchange_rate=row.exchange_rate,
        rate_source=row.rate_source,
        forward_contract_ref=row.forward_contract_ref,
        base_currency_code=DocumentCurrencyService(session).base_currency_code(),
        lines=[SalesReturnLineOut.model_validate(line) for line in row.lines],
    )


def _return_list_out(row: SalesReturn) -> SalesReturnListOut:
    return SalesReturnListOut(
        id=row.id,
        document_number=row.document_number,
        status=row.status,
        status_label=RETURN_STATUS_LABELS.get(row.status, row.status),
        version=row.version,
        sales_order_id=row.sales_order_id,
        sales_invoice_id=row.sales_invoice_id,
        customer_id=row.customer_id,
        rma_reference=row.rma_reference,
        reason_code=row.reason_code,
        stock_document_id=row.stock_document_id,
        credit_note_id=row.credit_note_id,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _writeoff_out(row: WriteOffAllocation) -> WriteOffAllocationOut:
    return WriteOffAllocationOut.model_validate(row)


def _complete(
    idempotency: IdempotencyContext,
    session: Session,
    response: Response,
    result: SalesInvoiceOut,
    status_code: int,
) -> SalesInvoiceOut:
    headers = etag_headers(result.version)
    idempotency.complete(
        status_code=status_code, body=result.model_dump(mode="json"), headers=headers
    )
    session.commit()
    response.headers.update(headers)
    return result


# -- sales invoices ---------------------------------------------------------------


@router.get("/aging", response_model=AgingOut, summary="AR aging by control account")
def get_aging(
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    as_of: Annotated[date | None, Query()] = None,
) -> AgingOut:
    groups = SalesInvoiceService(session).aging(as_of=as_of)
    return AgingOut(
        groups=[
            AgingControlGroupOut(
                ar_control_account_id=group.ar_control_account_id,
                ar_control_account_code=group.ar_control_account_code,
                total_open=group.total_open,
                customers=[
                    AgingCustomerOut(
                        customer_id=customer.customer_id,
                        customer_code=customer.customer_code,
                        customer_name=customer.customer_name,
                        total_open=customer.total_open,
                        invoices=[
                            AgingInvoiceOut(
                                invoice_id=row.invoice_id,
                                document_number=row.document_number,
                                status=row.status,
                                due_date=row.due_date,
                                open_balance=row.open_balance,
                                is_overdue=row.is_overdue,
                            )
                            for row in customer.invoices
                        ],
                    )
                    for customer in group.customers
                ],
            )
            for group in groups
        ],
        grand_total_open=sum((group.total_open for group in groups), ZERO),
    )


@router.post("", response_model=SalesInvoiceOut, status_code=201, summary="Issue a sales invoice")
def create_sales_invoice(
    payload: SalesInvoiceCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_ISSUE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SalesInvoiceOut:
    invoice = SalesInvoiceService(session).issue(
        actor,
        sales_order_id=payload.sales_order_id,
        document_date=payload.document_date,
        lines=[
            SalesInvoiceLineInput(
                sales_order_line_id=line.sales_order_line_id,
                quantity=line.quantity,
                shipment_line_id=line.shipment_line_id,
                vat_code_id=line.vat_code_id,
            )
            for line in payload.lines
        ],
        currency_code=payload.currency_code,
        exchange_rate=payload.exchange_rate,
        rate_source=payload.rate_source,
        forward_contract_ref=payload.forward_contract_ref,
        request_id=request_id(request),
    )
    result = _detail_out(invoice, session)
    return _complete(idempotency, session, response, result, 201)


@router.get("", response_model=SalesInvoicePageOut, summary="List sales invoices")
def list_sales_invoices(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    sales_order_id: Annotated[uuid.UUID | None, Query()] = None,
    customer_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
    invoice_type: Annotated[str | None, Query()] = None,
    search: Annotated[str | None, Query(max_length=100)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
) -> SalesInvoicePageOut:
    rows, total = SalesInvoiceService(session).list_invoices(
        offset=paging.offset,
        limit=paging.limit,
        sales_order_id=sales_order_id,
        customer_id=customer_id,
        status=status,
        invoice_type=invoice_type,
        search=search,
        date_from=date_from,
        date_to=date_to,
        sort=paging.sort,
        filter=paging.filter,
    )
    return SalesInvoicePageOut(
        data=[_list_out(row, session) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.get(
    "/{sales_invoice_id}",
    response_model=SalesInvoiceOut,
    summary="Get one sales invoice",
    responses={404: {"description": "Sales invoice not found."}},
)
def get_sales_invoice(
    sales_invoice_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> SalesInvoiceOut:
    invoice = SalesInvoiceService(session).get(sales_invoice_id)
    result = _detail_out(invoice, session)
    response.headers.update(etag_headers(invoice.version))
    return result


@router.post(
    "/{sales_invoice_id}/void",
    response_model=SalesInvoiceOut,
    summary="Void a sales invoice",
    responses={404: {"description": "Sales invoice not found."}},
)
def void_sales_invoice(
    sales_invoice_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VOID))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[SalesInvoiceVoidRequest | None, Body()] = None,
) -> SalesInvoiceOut:
    invoice = SalesInvoiceService(session).void(
        actor,
        sales_invoice_id,
        reason=payload.reason if payload is not None else None,
        request_id=request_id(request),
    )
    result = _detail_out(invoice, session)
    return _complete(idempotency, session, response, result, 200)


# -- credit notes -------------------------------------------------------------------


@credit_notes_router.post(
    "", response_model=SalesInvoiceOut, status_code=201, summary="Issue a sales credit note"
)
def create_credit_note(
    payload: CreditNoteCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_CREDIT_ISSUE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SalesInvoiceOut:
    invoice = CreditNoteService(session).issue(
        actor,
        original_invoice_id=payload.original_invoice_id,
        document_date=payload.document_date,
        lines=[
            CreditNoteLineInput(
                sales_invoice_line_id=line.sales_invoice_line_id,
                quantity=line.quantity,
            )
            for line in payload.lines
        ],
        currency_code=payload.currency_code,
        exchange_rate=payload.exchange_rate,
        rate_source=payload.rate_source,
        forward_contract_ref=payload.forward_contract_ref,
        request_id=request_id(request),
    )
    result = _detail_out(invoice, session)
    return _complete(idempotency, session, response, result, 201)


# -- write-offs -----------------------------------------------------------------------


@router.post(
    "/{sales_invoice_id}/write-offs",
    response_model=WriteOffAllocationOut,
    status_code=201,
    summary="Write off part or all of a sales invoice",
    responses={404: {"description": "Sales invoice not found."}},
)
def create_write_off(
    sales_invoice_id: uuid.UUID,
    payload: WriteOffCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_WRITEOFF))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> WriteOffAllocationOut:
    allocation = WriteOffService(session).post(
        actor,
        sales_invoice_id=sales_invoice_id,
        amount=payload.amount,
        reason_code=payload.reason_code,
        reason_text=payload.reason_text,
        document_date=payload.document_date,
        request_id=request_id(request),
    )
    result = _writeoff_out(allocation)
    headers = etag_headers(1)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.get(
    "/{sales_invoice_id}/write-offs",
    summary="List write-offs for a sales invoice",
    responses={404: {"description": "Sales invoice not found."}},
)
def list_write_offs(
    sales_invoice_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> list[WriteOffAllocationOut]:
    SalesInvoiceService(session).get(sales_invoice_id)
    return [
        _writeoff_out(row) for row in WriteOffService(session).list_for_invoice(sales_invoice_id)
    ]


@writeoffs_router.post(
    "/{allocation_id}/reverse",
    response_model=WriteOffAllocationOut,
    summary="Reverse a write-off allocation",
    responses={404: {"description": "Write-off allocation not found."}},
)
def reverse_write_off(
    allocation_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_WRITEOFF))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[WriteOffReverseRequest | None, Body()] = None,
) -> WriteOffAllocationOut:
    allocation = WriteOffService(session).reverse(
        actor,
        allocation_id,
        reason=payload.reason if payload is not None else None,
        request_id=request_id(request),
    )
    result = _writeoff_out(allocation)
    headers = etag_headers(1)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# -- sales returns ----------------------------------------------------------------------


@returns_router.post("", response_model=SalesReturnOut, status_code=201, summary="Open an RMA")
def create_sales_return(
    payload: SalesReturnCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RETURN_PROCESS))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SalesReturnOut:
    row = SalesReturnService(session).create(
        actor,
        sales_order_id=payload.sales_order_id,
        rma_reference=payload.rma_reference,
        reason_code=payload.reason_code,
        reason_text=payload.reason_text,
        sales_invoice_id=payload.sales_invoice_id,
        lines=[
            ReturnLineInput(
                sales_order_line_id=line.sales_order_line_id,
                quantity=line.quantity,
                is_stocked=line.is_stocked,
                disposition=line.disposition,
                sales_invoice_line_id=line.sales_invoice_line_id,
                shipment_line_id=line.shipment_line_id,
                location_id=line.location_id,
                lot_id=line.lot_id,
                lot_number=line.lot_number,
                serial_number=line.serial_number,
                untraceable_reason=line.untraceable_reason,
            )
            for line in payload.lines
        ],
        request_id=request_id(request),
    )
    result = _return_detail_out(row, session)
    headers = etag_headers(result.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@returns_router.get("", response_model=SalesReturnPageOut, summary="List sales returns")
def list_sales_returns(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RETURN_VIEW))],
    sales_order_id: Annotated[uuid.UUID | None, Query()] = None,
    customer_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
    search: Annotated[str | None, Query(max_length=100)] = None,
) -> SalesReturnPageOut:
    rows, total = SalesReturnService(session).list_returns(
        offset=paging.offset,
        limit=paging.limit,
        sales_order_id=sales_order_id,
        customer_id=customer_id,
        status=status,
        search=search,
    )
    return SalesReturnPageOut(
        data=[_return_list_out(row) for row in rows],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@returns_router.get(
    "/{sales_return_id}",
    response_model=SalesReturnOut,
    summary="Get one sales return",
    responses={404: {"description": "Sales return not found."}},
)
def get_sales_return(
    sales_return_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RETURN_VIEW))],
) -> SalesReturnOut:
    row = SalesReturnService(session).get(sales_return_id)
    result = _return_detail_out(row, session)
    response.headers.update(etag_headers(row.version))
    return result


@returns_router.post(
    "/{sales_return_id}/record-receipt",
    response_model=SalesReturnOut,
    summary="Record the stock receipt for a return",
    responses={404: {"description": "Sales return not found."}},
)
def record_return_receipt(
    sales_return_id: uuid.UUID,
    payload: SalesReturnReceiptRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RETURN_PROCESS))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SalesReturnOut:
    row = SalesReturnService(session).record_receipt(
        actor,
        sales_return_id,
        document_date=payload.document_date,
        lines=[
            ReceiptLineInput(
                sales_return_line_id=line.sales_return_line_id,
                location_id=line.location_id,
                lot_id=line.lot_id,
                lot_number=line.lot_number,
                serial_number=line.serial_number,
            )
            for line in payload.lines
        ],
        request_id=request_id(request),
    )
    result = _return_detail_out(row, session)
    headers = etag_headers(result.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@returns_router.post(
    "/{sales_return_id}/issue-credit",
    response_model=SalesReturnOut,
    summary="Issue the linked credit note for a return",
    responses={404: {"description": "Sales return not found."}},
)
def issue_return_credit(
    sales_return_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RETURN_PROCESS))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: Annotated[SalesReturnCreditRequest | None, Body()] = None,
) -> SalesReturnOut:
    row = SalesReturnService(session).issue_credit(
        actor,
        sales_return_id,
        document_date=payload.document_date if payload is not None else None,
        request_id=request_id(request),
    )
    result = _return_detail_out(row, session)
    headers = etag_headers(result.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


__all__ = ["credit_notes_router", "returns_router", "router", "writeoffs_router"]
