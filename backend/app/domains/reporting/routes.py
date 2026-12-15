"""GL financial report routes (feature 21, chunks 1-2).

All reports are scoped ``reports:financial:view``. They are
read-only except for the audit row: every run records
``report.financial_run`` and the **route commits the session afterwards**
(GET handlers must commit for the audit row to persist; the service
never commits). Pagination slices the rendered rows; totals in the
response always cover the full set.
"""

from __future__ import annotations

import uuid
from datetime import date
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    PageMeta,
    PaginationParams,
    PermissionScope,
    pagination,
    require_authenticated,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import UnprocessableError
from app.domains.finance.ledger.service import FiscalCalendarService
from app.domains.platform.audit import AuditService
from app.domains.reporting.aged import AgedReportService
from app.domains.reporting.gl_reports import GlFinancialReportService
from app.domains.reporting.schemas import (
    AgedControlTotalOut,
    AgedMetaOut,
    AgedPayablesOut,
    AgedReceivablesOut,
    AgedRowOut,
    BalanceSheetMetaOut,
    BalanceSheetOut,
    BalanceSheetRowOut,
    BalanceSheetTotalsOut,
    BucketTotalsOut,
    ProfitLossMetaOut,
    ProfitLossOut,
    ProfitLossRowOut,
    ProfitLossTotalsOut,
    ReconciliationOut,
    TrialBalanceMetaOut,
    TrialBalanceOut,
    TrialBalanceRowOut,
    TrialBalanceTotalsOut,
    VatReturnOut,
)
from app.domains.reporting.vat import compute_vat_return

router = APIRouter(prefix="/reports/financial", tags=["reports"])

_DimensionMode = Annotated[str | None, Query(pattern="^(group|filter)$")]


def _audit_and_commit(
    session: Session, actor: ActorContext, report_key: str, params: dict[str, Any]
) -> None:
    """Record the financial run, then commit so the audit row persists."""
    AuditService(session).record(
        actor=actor.login,
        action="report.financial_run",
        entity_type="report",
        entity_id=report_key,
        after=params,
    )
    session.commit()


def _page_meta(paging: PaginationParams, total: int) -> PageMeta:
    return PageMeta(page=paging.page, page_size=paging.page_size, total=total)


@router.get("/trial-balance", response_model=TrialBalanceOut, summary="Trial balance")
def trial_balance(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:financial:view"))],
    paging: Annotated[PaginationParams, Depends(pagination)],
    as_at: Annotated[date | None, Query()] = None,
    include_closing: Annotated[bool, Query()] = False,
    show_zeros: Annotated[bool, Query()] = False,
    dimension_id: Annotated[uuid.UUID | None, Query()] = None,
    dimension_mode: _DimensionMode = None,
    dimension_value_id: Annotated[uuid.UUID | None, Query()] = None,
) -> TrialBalanceOut:
    resolved_as_at = as_at or date.today()
    result = GlFinancialReportService(session).trial_balance(
        as_at=resolved_as_at,
        include_closing=include_closing,
        show_zeros=show_zeros,
        dimension_id=dimension_id,
        dimension_mode=dimension_mode,
        dimension_value_id=dimension_value_id,
    )
    page_rows = result.rows[paging.offset : paging.offset + paging.limit]
    response = TrialBalanceOut(
        data=[TrialBalanceRowOut.model_validate(row) for row in page_rows],
        pagination=_page_meta(paging, len(result.rows)),
        totals=TrialBalanceTotalsOut.model_validate(result.totals),
        meta=TrialBalanceMetaOut.model_validate(result.meta),
    )
    _audit_and_commit(
        session,
        actor,
        "trial_balance",
        {
            "as_at": resolved_as_at,
            "include_closing": include_closing,
            "show_zeros": show_zeros,
            "dimension_id": result.meta["dimension_id"],
            "dimension_mode": result.meta["dimension_mode"],
            "dimension_value_id": result.meta["dimension_value_id"],
            "page": paging.page,
            "page_size": paging.page_size,
        },
    )
    return response


@router.get("/profit-loss", response_model=ProfitLossOut, summary="Profit and loss")
def profit_loss(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:financial:view"))],
    paging: Annotated[PaginationParams, Depends(pagination)],
    from_date: Annotated[date | None, Query()] = None,
    to_date: Annotated[date | None, Query()] = None,
    show_comparatives: Annotated[bool, Query()] = False,
    show_zeros: Annotated[bool, Query()] = False,
    dimension_id: Annotated[uuid.UUID | None, Query()] = None,
    dimension_mode: _DimensionMode = None,
    dimension_value_id: Annotated[uuid.UUID | None, Query()] = None,
) -> ProfitLossOut:
    resolved_from = from_date
    resolved_to = to_date
    if resolved_from is None or resolved_to is None:
        today = date.today()
        period = FiscalCalendarService(session).period_containing(today)
        if period is None:
            raise UnprocessableError(
                "There is no current fiscal period for today; "
                "supply from_date and to_date explicitly.",
                details={"field": "from_date"},
            )
        resolved_from = resolved_from if resolved_from is not None else period.start_date
        resolved_to = resolved_to if resolved_to is not None else period.end_date
    result = GlFinancialReportService(session).profit_loss(
        from_date=resolved_from,
        to_date=resolved_to,
        show_comparatives=show_comparatives,
        show_zeros=show_zeros,
        dimension_id=dimension_id,
        dimension_mode=dimension_mode,
        dimension_value_id=dimension_value_id,
    )
    page_rows = result.rows[paging.offset : paging.offset + paging.limit]
    response = ProfitLossOut(
        data=[ProfitLossRowOut.model_validate(row) for row in page_rows],
        pagination=_page_meta(paging, len(result.rows)),
        totals=ProfitLossTotalsOut.model_validate(result.totals),
        meta=ProfitLossMetaOut.model_validate(result.meta),
    )
    _audit_and_commit(
        session,
        actor,
        "profit_loss",
        {
            "from_date": resolved_from,
            "to_date": resolved_to,
            "show_comparatives": show_comparatives,
            "show_zeros": show_zeros,
            "dimension_id": result.meta["dimension_id"],
            "dimension_mode": result.meta["dimension_mode"],
            "dimension_value_id": result.meta["dimension_value_id"],
            "page": paging.page,
            "page_size": paging.page_size,
        },
    )
    return response


@router.get("/balance-sheet", response_model=BalanceSheetOut, summary="Balance sheet")
def balance_sheet(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:financial:view"))],
    paging: Annotated[PaginationParams, Depends(pagination)],
    as_at: Annotated[date | None, Query()] = None,
    show_comparatives: Annotated[bool, Query()] = False,
    show_zeros: Annotated[bool, Query()] = False,
    dimension_id: Annotated[uuid.UUID | None, Query()] = None,
    dimension_mode: _DimensionMode = None,
    dimension_value_id: Annotated[uuid.UUID | None, Query()] = None,
) -> BalanceSheetOut:
    resolved_as_at = as_at or date.today()
    result = GlFinancialReportService(session).balance_sheet(
        as_at=resolved_as_at,
        show_comparatives=show_comparatives,
        show_zeros=show_zeros,
        dimension_id=dimension_id,
        dimension_mode=dimension_mode,
        dimension_value_id=dimension_value_id,
    )
    page_rows = result.rows[paging.offset : paging.offset + paging.limit]
    response = BalanceSheetOut(
        data=[BalanceSheetRowOut.model_validate(row) for row in page_rows],
        pagination=_page_meta(paging, len(result.rows)),
        totals=BalanceSheetTotalsOut.model_validate(result.totals),
        meta=BalanceSheetMetaOut.model_validate(result.meta),
    )
    _audit_and_commit(
        session,
        actor,
        "balance_sheet",
        {
            "as_at": resolved_as_at,
            "show_comparatives": show_comparatives,
            "show_zeros": show_zeros,
            "dimension_id": result.meta["dimension_id"],
            "dimension_mode": result.meta["dimension_mode"],
            "dimension_value_id": result.meta["dimension_value_id"],
            "page": paging.page,
            "page_size": paging.page_size,
        },
    )
    return response


# ---------------------------------------------------------------------------
# Aged AR/AP + VAT return (feature 21, chunk 2)
# ---------------------------------------------------------------------------


def _aged_response(
    session: Session,
    actor: ActorContext,
    *,
    report_key: str,
    as_of: date,
    paging: PaginationParams,
    receivables: bool,
) -> Any:
    service = AgedReportService(session)
    result = (
        service.aged_receivables(as_of=as_of) if receivables else service.aged_payables(as_of=as_of)
    )
    page_rows = result.rows[paging.offset : paging.offset + paging.limit]
    response_model = AgedReceivablesOut if receivables else AgedPayablesOut
    response = response_model(
        data=[AgedRowOut.model_validate(row) for row in page_rows],
        pagination=_page_meta(paging, len(result.rows)),
        control_totals=[AgedControlTotalOut.model_validate(c) for c in result.control_totals],
        grand_total_buckets=BucketTotalsOut.model_validate(result.grand_total_buckets),
        reconciliation=ReconciliationOut.model_validate(result.reconciliation),
        meta=AgedMetaOut.model_validate(result.meta),
    )
    _audit_and_commit(
        session,
        actor,
        report_key,
        {
            "as_of": as_of,
            "page": paging.page,
            "page_size": paging.page_size,
        },
    )
    return response


@router.get("/aged-receivables", response_model=AgedReceivablesOut, summary="Aged receivables")
def aged_receivables(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:financial:view"))],
    paging: Annotated[PaginationParams, Depends(pagination)],
    as_of: Annotated[date | None, Query()] = None,
) -> AgedReceivablesOut:
    resolved_as_of = as_of or date.today()
    return _aged_response(  # type: ignore[no-any-return]
        session,
        actor,
        report_key="aged_receivables",
        as_of=resolved_as_of,
        paging=paging,
        receivables=True,
    )


@router.get("/aged-payables", response_model=AgedPayablesOut, summary="Aged payables")
def aged_payables(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:financial:view"))],
    paging: Annotated[PaginationParams, Depends(pagination)],
    as_of: Annotated[date | None, Query()] = None,
) -> AgedPayablesOut:
    resolved_as_of = as_of or date.today()
    return _aged_response(  # type: ignore[no-any-return]
        session,
        actor,
        report_key="aged_payables",
        as_of=resolved_as_of,
        paging=paging,
        receivables=False,
    )


@router.get("/vat-return", response_model=VatReturnOut, summary="VAT return")
def vat_return(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:financial:view"))],
    from_date: Annotated[date | None, Query(alias="from")] = None,
    to_date: Annotated[date | None, Query(alias="to")] = None,
) -> VatReturnOut:
    resolved_from = from_date
    resolved_to = to_date
    if resolved_from is None or resolved_to is None:
        today = date.today()
        period = FiscalCalendarService(session).period_containing(today)
        if period is None:
            raise UnprocessableError(
                "There is no current fiscal period for today; supply from and to explicitly.",
                details={"field": "from"},
            )
        resolved_from = resolved_from if resolved_from is not None else period.start_date
        resolved_to = resolved_to if resolved_to is not None else period.end_date
    result = compute_vat_return(session, resolved_from, resolved_to)
    response = VatReturnOut.model_validate(result)
    _audit_and_commit(
        session,
        actor,
        "vat_return",
        {"from_date": resolved_from, "to_date": resolved_to},
    )
    return response


__all__ = ["router"]
