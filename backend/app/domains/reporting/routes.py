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
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse, Response
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    PageMeta,
    PaginationParams,
    PermissionScope,
    pagination,
    require_authenticated,
    require_idempotency,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import (
    ConflictError,
    GoneError,
    NotFoundError,
    PermissionDeniedError,
    UnprocessableError,
)
from app.domains.finance.ledger.service import FiscalCalendarService
from app.domains.platform.attachments.storage import AttachmentStorage
from app.domains.platform.audit import AuditService, json_safe
from app.domains.platform.jobs import JobService
from app.domains.reporting.aged import AgedReportService
from app.domains.reporting.budget_variance import BudgetVarianceService
from app.domains.reporting.dashboard import DashboardService
from app.domains.reporting.exports import (
    REPORT_EXPORT_JOB_TYPE,
    get_report_definition,
    report_view_permissions,
)
from app.domains.reporting.gl_reports import GlFinancialReportService
from app.domains.reporting.models import ReportExport
from app.domains.reporting.operational import OperationalReportService
from app.domains.reporting.querywriter import CUSTOM_QUERY_REPORT_KEY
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
    BudgetVarianceMetaOut,
    BudgetVarianceOut,
    BudgetVarianceRowOut,
    BudgetVarianceTotalsOut,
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
    ReportExportColumnOut,
    ReportExportCreate,
    ReportExportOut,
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
exports_router = APIRouter(prefix="/reports/exports", tags=["reports"])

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


@router.get("/budget-vs-actual", response_model=BudgetVarianceOut, summary="Budget vs actual")
def budget_vs_actual(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:financial:view"))],
    _budget_permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:budget:view"))
    ],
    paging: Annotated[PaginationParams, Depends(pagination)],
    fiscal_year_id: Annotated[uuid.UUID | None, Query()] = None,
    budget_id: Annotated[uuid.UUID | None, Query()] = None,
    period_from: Annotated[int | None, Query(ge=1, le=12)] = None,
    period_to: Annotated[int | None, Query(ge=1, le=12)] = None,
    show_zeros: Annotated[bool, Query()] = False,
    dimension_id: Annotated[uuid.UUID | None, Query()] = None,
    dimension_mode: _DimensionMode = None,
    dimension_value_id: Annotated[uuid.UUID | None, Query()] = None,
) -> BudgetVarianceOut:
    """Whole periods; the current period and the active budget by default."""
    result = BudgetVarianceService(session).variance(
        fiscal_year_id=fiscal_year_id,
        budget_id=budget_id,
        period_from=period_from,
        period_to=period_to,
        show_zeros=show_zeros,
        dimension_id=dimension_id,
        dimension_mode=dimension_mode,
        dimension_value_id=dimension_value_id,
    )
    page_rows = result.rows[paging.offset : paging.offset + paging.limit]
    response = BudgetVarianceOut(
        data=[BudgetVarianceRowOut.model_validate(row) for row in page_rows],
        pagination=_page_meta(paging, len(result.rows)),
        totals=BudgetVarianceTotalsOut.model_validate(result.totals),
        meta=BudgetVarianceMetaOut.model_validate(result.meta),
    )
    audited = (
        "fiscal_year_id",
        "budget_id",
        "period_from",
        "period_to",
        "show_zeros",
        "dimension_id",
        "dimension_mode",
        "dimension_value_id",
    )
    _audit_and_commit(
        session,
        actor,
        "budget_vs_actual",
        {
            **{key: result.meta[key] for key in audited},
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
    category_code: Annotated[str | None, Query(max_length=10)] = None,
) -> InventoryValuationOut:
    result = OperationalReportService(session).inventory_valuation(
        warehouse_id=warehouse_id, category_code=category_code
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


# ---------------------------------------------------------------------------
# Asynchronous CSV exports (feature 21, chunk 4): 202 job + reporting-owned
# status/download. Create requires reports:export AND the report group's
# view permission; status/download allow the creator (requested_by login)
# or an actor holding both. The route audits and commits (chunk-1 pattern);
# the worker fills in sha/size later.
# ---------------------------------------------------------------------------


def _load_export(session: Session, export_id: uuid.UUID) -> ReportExport:
    export = session.get(ReportExport, export_id)
    if export is None:
        raise NotFoundError("Report export not found.")
    return export


def _require_export_access(actor: ActorContext, export: ReportExport) -> None:
    """Creator, or reports:export + group view; otherwise 403.

    Custom-query exports (feature 22) have no registry group: the creator
    or a ``reports:query:manage`` holder may access them (QRY-07).
    """
    if export.requested_by is not None and export.requested_by == actor.login:
        return
    if export.report_key == CUSTOM_QUERY_REPORT_KEY and actor.has_permission(
        "reports:query:manage"
    ):
        return
    view_permissions = report_view_permissions(export.report_key)
    if (
        view_permissions is not None
        and actor.has_permission("reports:export")
        and all(actor.has_permission(scope) for scope in view_permissions)
    ):
        return
    raise PermissionDeniedError(
        "You do not have permission to perform this action.",
        details={"required_scope": "reports:export"},
    )


def _export_access_dependency(
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    export_id: uuid.UUID,
) -> ReportExport:
    """Load the export and enforce creator-or-privileged access (404/403).

    Declares the ``reports:export`` scope for the route-guard invariant
    (X-13) while keeping the creator exception the manual check enforces.
    """
    export = _load_export(session, export_id)
    _require_export_access(actor, export)
    return export


_export_access_dependency.permission_scope = "reports:export"  # type: ignore[attr-defined]


def _export_out(session: Session, export: ReportExport) -> ReportExportOut:
    job = JobService(session).get(export.job_id)
    rows: int | None = None
    if job is not None and isinstance(job.result, dict):
        raw_rows = job.result.get("rows")
        rows = raw_rows if isinstance(raw_rows, int) else None
    columns = [
        ReportExportColumnOut.model_validate(column)
        for column in (export.columns or [])
        if isinstance(column, dict)
    ]
    return ReportExportOut(
        export_id=export.id,
        job_id=export.job_id,
        report_key=export.report_key,
        params=dict(export.params or {}),
        columns=columns,
        requested_by=export.requested_by,
        requested_by_user_id=export.requested_by_user_id,
        status=job.status if job is not None else None,
        progress=job.progress if job is not None else None,
        error=job.error if job is not None else None,
        rows=rows,
        sha256=export.sha256,
        byte_size=export.byte_size,
        expires_at=export.expires_at,
        created_at=export.created_at if hasattr(export, "created_at") else None,
    )


@exports_router.post(
    "",
    status_code=202,
    summary="Create a report export",
    responses={
        202: {"description": "Export job queued."},
        403: {"description": "Missing reports:export or group view permission."},
        422: {"description": "Unknown report_key."},
    },
)
def create_report_export(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission("reports:export"))],
    body: ReportExportCreate,
) -> Response:
    """Queue one asynchronous CSV export (202 + reporting status endpoint)."""
    settings = request.app.state.settings
    definition = get_report_definition(body.report_key)  # unknown key -> 422
    for scope in definition.view_permissions:
        if not actor.has_permission(scope):
            raise PermissionDeniedError(
                "You do not have permission to perform this action.",
                details={"required_scope": scope},
            )
    params = dict(body.params or {})
    job = JobService(session).create(job_type=REPORT_EXPORT_JOB_TYPE, requested_by=actor.login)
    expires_at = datetime.now(UTC) + timedelta(days=settings.report_export_expiry_days)
    export = ReportExport(
        job_id=job.id,
        report_key=definition.key,
        params=json_safe(params),
        columns=definition.columns_snapshot(),
        requested_by=actor.login,
        requested_by_user_id=actor.user_id,
        expires_at=expires_at,
    )
    session.add(export)
    session.flush()
    AuditService(session).record(
        actor=actor.login,
        action="report.export_created",
        entity_type="report_export",
        entity_id=str(export.id),
        after={
            "report_key": definition.key,
            "params": params,
            "job_id": str(job.id),
            "expires_at": expires_at,
        },
        request_id=getattr(request.state, "request_id", None),
    )
    payload = {
        "export_id": str(export.id),
        "job_id": str(job.id),
        "status": job.status,
        "report_key": definition.key,
        "expires_at": expires_at.isoformat(),
    }
    headers = {"Location": f"{settings.api_v1_prefix}/reports/exports/{export.id}"}
    idempotency.complete(status_code=202, body=payload, headers=headers)
    session.commit()
    return JSONResponse(status_code=202, content=payload, headers=headers)


@exports_router.get(
    "/{export_id}",
    response_model=ReportExportOut,
    summary="Report export status",
)
def get_report_export(
    session: Annotated[Session, Depends(get_db)],
    export: Annotated[ReportExport, Depends(_export_access_dependency)],
) -> ReportExportOut:
    """Export fields plus job status/progress/error (reporting-owned)."""
    return _export_out(session, export)


@exports_router.get(
    "/{export_id}/download",
    summary="Download report export CSV",
    responses={
        403: {"description": "Not the creator and lacks export + group view."},
        404: {"description": "Export not found or its file is missing from storage."},
        409: {"description": "Job has not succeeded yet."},
        410: {"description": "Export file has expired."},
    },
)
def download_report_export(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    export: Annotated[ReportExport, Depends(_export_access_dependency)],
) -> Response:
    """Stream the finished CSV; audited before the response is returned.

    Pin order: expired (410) first, then job-not-succeeded / missing sha
    (409), then a file missing from storage (404).
    """
    settings = request.app.state.settings
    now = datetime.now(UTC)
    if export.expires_at is not None and export.expires_at <= now:
        raise GoneError(
            "This report export has expired.",
            details={"export_id": str(export.id), "expires_at": export.expires_at.isoformat()},
        )
    job = JobService(session).get(export.job_id)
    if job is None or job.status != "SUCCEEDED":
        raise ConflictError("The report export has not finished yet.")
    if not export.sha256:
        raise ConflictError("The report export has no file yet.")
    storage = AttachmentStorage(settings.attachment_root)
    try:
        data = storage.read(export.sha256)
    except FileNotFoundError:
        raise NotFoundError("Report export file is missing from storage.") from None
    AuditService(session).record(
        actor=actor.login,
        action="report.export_downloaded",
        entity_type="report_export",
        entity_id=str(export.id),
        after={
            "report_key": export.report_key,
            "job_id": str(export.job_id),
            "sha256": export.sha256,
            "byte_size": export.byte_size,
        },
        request_id=getattr(request.state, "request_id", None),
    )
    session.commit()
    filename = f"{export.report_key}-{export.id}.csv"
    return Response(
        content=data,
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


__all__ = ["dashboard_router", "exports_router", "operational_router", "router"]
