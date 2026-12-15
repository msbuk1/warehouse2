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

from fastapi import APIRouter, Depends, Query, Request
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
from app.domains.reporting.dashboard import DashboardService
from app.domains.reporting.gl_reports import GlFinancialReportService
from app.domains.reporting.operational import OperationalReportService
from app.domains.reporting.schemas import (
    AgedControlTotalOut,
    AgedMetaOut,
    AgedPayablesOut,
    AgedReceivablesOut,
    AgedRowOut,
    AnalysisMetaOut,
    BalanceSheetMetaOut,
    BalanceSheetOut,
    BalanceSheetRowOut,
    BalanceSheetTotalsOut,
    BucketTotalsOut,
    DashboardMetaOut,
    DashboardOut,
    DashboardSectionsOut,
    DormantStockMetaOut,
    DormantStockOut,
    DormantStockRowOut,
    InventoryValuationMetaOut,
    InventoryValuationOut,
    InventoryValuationRowOut,
    InventoryValuationTotalsOut,
    ProfitLossMetaOut,
    ProfitLossOut,
    ProfitLossRowOut,
    ProfitLossTotalsOut,
    PurchaseAnalysisOut,
    PurchaseAnalysisRowOut,
    PurchaseOrderStatusMetaOut,
    PurchaseOrderStatusOut,
    PurchaseOrderStatusRowOut,
    ReconciliationOut,
    SalesAnalysisOut,
    SalesAnalysisRowOut,
    SalesOrderFulfilmentMetaOut,
    SalesOrderFulfilmentOut,
    SalesOrderFulfilmentRowOut,
    StockPositionMetaOut,
    StockPositionOut,
    StockPositionRowOut,
    SupplierPerformanceMetaOut,
    SupplierPerformanceOut,
    SupplierPerformanceRowOut,
    TrialBalanceMetaOut,
    TrialBalanceOut,
    TrialBalanceRowOut,
    TrialBalanceTotalsOut,
    VatReturnOut,
)
from app.domains.reporting.vat import compute_vat_return

router = APIRouter(prefix="/reports/financial", tags=["reports"])
operational_router = APIRouter(prefix="/reports/operational", tags=["reports"])
dashboard_router = APIRouter(prefix="/reports", tags=["reports"])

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


# ---------------------------------------------------------------------------
# Operational reports (feature 21, chunk 3): reports:operational:view,
# NO audit rows for operational runs (locked decision).
# ---------------------------------------------------------------------------


@operational_router.get(
    "/inventory-valuation", response_model=InventoryValuationOut, summary="Inventory valuation"
)
def inventory_valuation(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("reports:operational:view"))
    ],
    paging: Annotated[PaginationParams, Depends(pagination)],
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    category_id: Annotated[uuid.UUID | None, Query()] = None,
) -> InventoryValuationOut:
    result = OperationalReportService(session).inventory_valuation(
        warehouse_id=warehouse_id, category_id=category_id
    )
    page_rows = result.rows[paging.offset : paging.offset + paging.limit]
    return InventoryValuationOut(
        data=[InventoryValuationRowOut.model_validate(row) for row in page_rows],
        pagination=_page_meta(paging, len(result.rows)),
        totals=InventoryValuationTotalsOut(
            total_value=result.total_value,
            negative_value_total=result.negative_value_total,
            positive_value_total=result.positive_value_total,
        ),
        meta=InventoryValuationMetaOut.model_validate(result.meta),
    )


@operational_router.get(
    "/stock-position", response_model=StockPositionOut, summary="Stock position"
)
def stock_position(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("reports:operational:view"))
    ],
    paging: Annotated[PaginationParams, Depends(pagination)],
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    below_rop: Annotated[bool, Query()] = False,
) -> StockPositionOut:
    result = OperationalReportService(session).stock_position(
        warehouse_id=warehouse_id,
        product_id=product_id,
        below_rop_only=below_rop,
        offset=paging.offset,
        limit=paging.limit,
    )
    return StockPositionOut(
        data=[StockPositionRowOut.model_validate(row) for row in result.rows],
        pagination=_page_meta(paging, result.total),
        meta=StockPositionMetaOut.model_validate(result.meta),
    )


def _dormant_default_days(request: Request) -> int:
    settings = getattr(request.app.state, "settings", None)
    if settings is not None:
        return int(settings.dormant_default_days)
    from app.core.config import get_settings

    return get_settings().dormant_default_days


@operational_router.get("/dormant-stock", response_model=DormantStockOut, summary="Dormant stock")
def dormant_stock(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("reports:operational:view"))
    ],
    paging: Annotated[PaginationParams, Depends(pagination)],
    days: Annotated[int | None, Query(ge=1)] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
) -> DormantStockOut:
    resolved_days = days if days is not None else _dormant_default_days(request)
    result = OperationalReportService(session).dormant_stock(
        days=resolved_days,
        warehouse_id=warehouse_id,
        offset=paging.offset,
        limit=paging.limit,
    )
    return DormantStockOut(
        data=[DormantStockRowOut.model_validate(row) for row in result.rows],
        pagination=_page_meta(paging, result.total),
        meta=DormantStockMetaOut.model_validate(result.meta),
    )


@operational_router.get(
    "/purchase-order-status",
    response_model=PurchaseOrderStatusOut,
    summary="Purchase order status",
)
def purchase_order_status(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("reports:operational:view"))
    ],
    paging: Annotated[PaginationParams, Depends(pagination)],
    status: Annotated[int | None, Query()] = None,
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
) -> PurchaseOrderStatusOut:
    result = OperationalReportService(session).purchase_order_status(
        status=status,
        supplier_id=supplier_id,
        warehouse_id=warehouse_id,
        offset=paging.offset,
        limit=paging.limit,
    )
    return PurchaseOrderStatusOut(
        data=[PurchaseOrderStatusRowOut.model_validate(row) for row in result.rows],
        pagination=_page_meta(paging, result.total),
        meta=PurchaseOrderStatusMetaOut.model_validate(result.meta),
    )


@operational_router.get(
    "/sales-order-fulfilment",
    response_model=SalesOrderFulfilmentOut,
    summary="Sales order fulfilment",
)
def sales_order_fulfilment(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("reports:operational:view"))
    ],
    paging: Annotated[PaginationParams, Depends(pagination)],
    status: Annotated[int | None, Query()] = None,
    customer_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
) -> SalesOrderFulfilmentOut:
    result = OperationalReportService(session).sales_order_fulfilment(
        status=status,
        customer_id=customer_id,
        warehouse_id=warehouse_id,
        offset=paging.offset,
        limit=paging.limit,
    )
    return SalesOrderFulfilmentOut(
        data=[SalesOrderFulfilmentRowOut.model_validate(row) for row in result.rows],
        pagination=_page_meta(paging, result.total),
        meta=SalesOrderFulfilmentMetaOut.model_validate(result.meta),
    )


@operational_router.get(
    "/supplier-performance",
    response_model=SupplierPerformanceOut,
    summary="Supplier performance",
)
def supplier_performance(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("reports:operational:view"))
    ],
    paging: Annotated[PaginationParams, Depends(pagination)],
    from_date: Annotated[date | None, Query()] = None,
    to_date: Annotated[date | None, Query()] = None,
) -> SupplierPerformanceOut:
    result = OperationalReportService(session).supplier_performance(
        from_date=from_date, to_date=to_date
    )
    page_rows = result.rows[paging.offset : paging.offset + paging.limit]
    return SupplierPerformanceOut(
        data=[SupplierPerformanceRowOut.model_validate(row) for row in page_rows],
        pagination=_page_meta(paging, result.total),
        meta=SupplierPerformanceMetaOut.model_validate(result.meta),
    )


_SalesGroupBy = Annotated[str, Query(pattern="^(customer|product)$")]
_PurchaseGroupBy = Annotated[str, Query(pattern="^(supplier|product)$")]


@operational_router.get(
    "/sales-analysis", response_model=SalesAnalysisOut, summary="Sales analysis"
)
def sales_analysis(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("reports:operational:view"))
    ],
    paging: Annotated[PaginationParams, Depends(pagination)],
    group_by: _SalesGroupBy = "customer",
    from_date: Annotated[date | None, Query()] = None,
    to_date: Annotated[date | None, Query()] = None,
) -> SalesAnalysisOut:
    result = OperationalReportService(session).sales_analysis(
        from_date=from_date, to_date=to_date, group_by=group_by
    )
    page_rows = result.rows[paging.offset : paging.offset + paging.limit]
    data = []
    for row in page_rows:
        values = dict(row.__dict__)
        values["net_revenue"] = row.net_amount
        data.append(SalesAnalysisRowOut.model_validate(values))
    return SalesAnalysisOut(
        data=data,
        pagination=_page_meta(paging, result.total),
        meta=AnalysisMetaOut.model_validate(result.meta),
    )


@operational_router.get(
    "/purchase-analysis", response_model=PurchaseAnalysisOut, summary="Purchase analysis"
)
def purchase_analysis(
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("reports:operational:view"))
    ],
    paging: Annotated[PaginationParams, Depends(pagination)],
    group_by: _PurchaseGroupBy = "supplier",
    from_date: Annotated[date | None, Query()] = None,
    to_date: Annotated[date | None, Query()] = None,
) -> PurchaseAnalysisOut:
    result = OperationalReportService(session).purchase_analysis(
        from_date=from_date, to_date=to_date, group_by=group_by
    )
    page_rows = result.rows[paging.offset : paging.offset + paging.limit]
    return PurchaseAnalysisOut(
        data=[PurchaseAnalysisRowOut.model_validate(row) for row in page_rows],
        pagination=_page_meta(paging, result.total),
        meta=AnalysisMetaOut.model_validate(result.meta),
    )


# ---------------------------------------------------------------------------
# Dashboard (feature 21, chunk 3): broad reports:view gate, per-section
# gating inside. An actor with neither sub-scope gets empty sections.
# No audit row (locked decision).
# ---------------------------------------------------------------------------


@dashboard_router.get("/dashboard", response_model=DashboardOut, summary="Dashboard")
def dashboard(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:view"))],
) -> DashboardOut:
    financial = actor.has_permission("reports:financial:view")
    operational = actor.has_permission("reports:operational:view")
    result = DashboardService(session).build(financial=financial, operational=operational)
    sections = DashboardSectionsOut(**result.sections).model_dump(exclude_none=True)
    return DashboardOut(
        sections=sections,
        meta=DashboardMetaOut.model_validate(result.meta),
    )


__all__ = ["dashboard_router", "operational_router", "router"]
