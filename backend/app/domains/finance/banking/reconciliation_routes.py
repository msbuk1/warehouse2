"""Statement import and reconciliation API routes (feature 13 chunk 2).

Routes only translate HTTP into ``BankStatementService`` /
``ReconciliationService`` calls. Reads use ``accounting:reconciliation:view``;
create/match/unmatch/exclude/unexclude/post-charge/import use
``accounting:reconciliation:run``; finalise uses
``accounting:reconciliation:finalise``. Every write requires an
Idempotency-Key; session-affecting writes additionally require If-Match
against the session version and return the fresh ETag. The multipart import
reserves its key against a file-hash fingerprint (the ledger CSV-import
pattern), because plain require_idempotency cannot see inside the upload.
"""

from __future__ import annotations

import hashlib
import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, Query, Request, Response, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    Page,
    PageMeta,
    PaginationParams,
    PermissionScope,
    etag_headers,
    pagination,
    request_id,
    require_authenticated,
    require_idempotency,
    require_if_match,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import ConflictError, UnprocessableError
from app.domains.finance.banking.models import ReconciliationMatch
from app.domains.finance.banking.reconciliation import (
    BankTransactionLineView,
    CandidateView,
    ReconciliationDetailView,
    ReconciliationService,
    ReconciliationView,
)
from app.domains.finance.banking.schemas import (
    BankTransactionLineOut,
    CandidateOut,
    ExcludeRequest,
    MatchOut,
    MatchRequest,
    PostChargeOut,
    PostChargeRequest,
    ReconciliationCreateRequest,
    ReconciliationDetailOut,
    ReconciliationOut,
    StatementImportOut,
    SuggestionsOut,
    UnexcludeRequest,
    UnmatchOut,
    UnmatchRequest,
)
from app.domains.finance.banking.statements import BankStatementService
from app.domains.platform.idempotency import (
    IdempotencyConflict,
    IdempotencyInProgress,
    IdempotencyService,
)

statements_router = APIRouter(prefix="/bank-statements", tags=["banking"])
reconciliations_router = APIRouter(prefix="/reconciliations", tags=["banking"])
bank_transactions_router = APIRouter(prefix="/bank-transactions", tags=["banking"])

_RUN = "accounting:reconciliation:run"
_FINALISE = "accounting:reconciliation:finalise"
_VIEW = "accounting:reconciliation:view"


def _reserve_multipart_idempotency(
    request: Request, session: Session, actor: ActorContext, fingerprint_material: bytes
) -> IdempotencyContext:
    """Reserve an idempotency key for the multipart statement import.

    Mirrors the ledger journal-import route: FastAPI parses the multipart
    form before dependencies run, so the raw body is gone; the file hash is
    the equivalent fingerprint material.
    """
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
            body=fingerprint_material,
            actor_id=actor.user_id,
        )
    except IdempotencyConflict as exc:
        raise ConflictError(str(exc)) from exc
    except IdempotencyInProgress as exc:
        raise ConflictError(str(exc)) from exc
    return IdempotencyContext(service=service, record=reservation.record)


def _recon_out(view: ReconciliationView) -> ReconciliationOut:
    reconciliation = view.reconciliation
    return ReconciliationOut(
        id=reconciliation.id,
        bank_account_id=reconciliation.bank_account_id,
        as_at_date=reconciliation.as_at_date,
        status=reconciliation.status,
        version=reconciliation.version,
        opening_balance=reconciliation.opening_balance,
        closing_balance=reconciliation.closing_balance,
        statement_closing_balance=reconciliation.statement_closing_balance,
        difference=reconciliation.difference,
        closing_current=view.closing_current,
        difference_current=view.difference_current,
        finalised_at=reconciliation.finalised_at,
        finalised_by=reconciliation.finalised_by,
        created_by=reconciliation.created_by,
        updated_by=reconciliation.updated_by,
        created_at=reconciliation.created_at,
        updated_at=reconciliation.updated_at,
    )


def _line_out(line: BankTransactionLineView) -> BankTransactionLineOut:
    transaction = line.transaction
    match = line.match
    return BankTransactionLineOut(
        id=transaction.id,
        bank_account_id=transaction.bank_account_id,
        transaction_date=transaction.transaction_date,
        amount=transaction.amount,
        reference=transaction.reference,
        external_id=transaction.external_id,
        statement_balance=transaction.statement_balance,
        description=transaction.description,
        import_file_name=transaction.import_file_name,
        imported_by=transaction.imported_by,
        imported_at=transaction.imported_at,
        state=line.state,
        matched_finalised=line.matched_finalised,
        matched_session_id=line.matched_session_id,
        match_id=match.id if match is not None else None,
        match_type=match.match_type if match is not None else None,
        journal_line_id=line.journal_line_id,
        journal_entry_id=line.journal_entry_id,
        journal_number=line.journal_number,
        amount_diff=match.amount_diff if match is not None else None,
        date_diff=match.date_diff if match is not None else None,
        reason=match.reason if match is not None else None,
        created_at=transaction.created_at,
        updated_at=transaction.updated_at,
    )


def _detail_out(detail: ReconciliationDetailView) -> ReconciliationDetailOut:
    base = _recon_out(detail.view)
    return ReconciliationDetailOut(
        **base.model_dump(),
        lines=[_line_out(line) for line in detail.lines],
    )


def _match_out(match: ReconciliationMatch) -> MatchOut:
    if match.match_type == "EXCLUDED":
        state = "EXCLUDED"
    elif match.match_type == "CHARGE":
        state = "CHARGE"
    else:
        state = "MATCHED"
    return MatchOut(
        id=match.id,
        reconciliation_id=match.reconciliation_id,
        bank_transaction_id=match.bank_transaction_id,
        journal_line_id=match.journal_line_id,
        match_type=match.match_type,
        state=state,
        amount_diff=match.amount_diff,
        date_diff=match.date_diff,
        reason=match.reason,
        created_by=match.created_by,
        created_at=match.created_at,
        updated_at=match.updated_at,
    )


def _candidate_out(candidate: CandidateView) -> CandidateOut:
    return CandidateOut(
        journal_line_id=candidate.journal_line_id,
        journal_id=candidate.journal_id,
        journal_number=candidate.journal_number,
        accounting_date=candidate.accounting_date,
        document_date=candidate.document_date,
        debit=candidate.debit,
        credit=candidate.credit,
        signed_amount=candidate.signed_amount,
        description=candidate.description,
        source_type=candidate.source_type,
        source_id=candidate.source_id,
        amount_diff=candidate.amount_diff,
        date_diff_days=candidate.date_diff_days,
    )


def _complete[T: BaseModel](
    idempotency: IdempotencyContext,
    session: Session,
    response: Response,
    result: T,
    *,
    status_code: int,
    version: int,
) -> T:
    headers = etag_headers(version)
    idempotency.complete(
        status_code=status_code, body=result.model_dump(mode="json"), headers=headers
    )
    session.commit()
    response.headers.update(headers)
    return result


def _version_of(session: Session, reconciliation_id: uuid.UUID) -> int:
    return ReconciliationService(session).get(reconciliation_id).version


# -- statement import -----------------------------------------------------------


@statements_router.post(
    "/import",
    response_model=StatementImportOut,
    status_code=200,
    summary="Import a bank statement CSV",
)
async def import_statement(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RUN))],
    bank_account_id: Annotated[uuid.UUID, Form()],
    file: Annotated[UploadFile, File()],
) -> Response:
    content = await file.read()
    fingerprint = b"\x00".join(
        [
            b"bank-statements.import",
            str(bank_account_id).encode("utf-8"),
            (file.filename or "").encode("utf-8"),
            (file.content_type or "").encode("utf-8"),
            hashlib.sha256(content).digest(),
        ]
    )
    idempotency = _reserve_multipart_idempotency(request, session, actor, fingerprint)
    result = BankStatementService(session).import_statement(
        actor.login,
        bank_account_id,
        file.filename or "statement.csv",
        content,
        request_id=request_id(request),
    )
    payload = {
        "imported": result.imported,
        "duplicates": result.duplicates,
        "rejected": result.rejected,
        "errors": [error.as_dict() for error in result.errors],
    }
    idempotency.complete(status_code=200, body=payload)
    session.commit()
    return JSONResponse(status_code=200, content=payload)


# -- reconciliations --------------------------------------------------------------


@reconciliations_router.post(
    "",
    response_model=ReconciliationOut,
    status_code=201,
    summary="Create a reconciliation session",
)
def create_reconciliation(
    payload: ReconciliationCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RUN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ReconciliationOut:
    reconciliation = ReconciliationService(session).create(
        actor.login,
        bank_account_id=payload.bank_account_id,
        as_at_date=payload.as_at_date,
        request_id=request_id(request),
    )
    view = ReconciliationView(
        reconciliation=reconciliation,
        closing_current=reconciliation.opening_balance,
        difference_current=(
            reconciliation.statement_closing_balance - reconciliation.opening_balance
            if reconciliation.statement_closing_balance is not None
            else None
        ),
    )
    result = _recon_out(view)
    return _complete(
        idempotency, session, response, result, status_code=201, version=result.version
    )


@reconciliations_router.get(
    "", response_model=Page[ReconciliationOut], summary="List reconciliations"
)
def list_reconciliations(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    bank_account_id: Annotated[uuid.UUID | None, Query()] = None,
    status: Annotated[str | None, Query(max_length=20)] = None,
) -> Page[ReconciliationOut]:
    views, total = ReconciliationService(session).list_reconciliations(
        offset=paging.offset,
        limit=paging.limit,
        bank_account_id=bank_account_id,
        status=status,
        sort=paging.sort,
    )
    return Page[ReconciliationOut](
        data=[_recon_out(view) for view in views],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@reconciliations_router.get(
    "/{reconciliation_id}",
    response_model=ReconciliationDetailOut,
    summary="Get one reconciliation with its bank lines",
    responses={404: {"description": "Reconciliation not found."}},
)
def get_reconciliation(
    reconciliation_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> ReconciliationDetailOut:
    detail = ReconciliationService(session).detail(reconciliation_id)
    result = _detail_out(detail)
    response.headers.update(etag_headers(result.version))
    return result


@reconciliations_router.get(
    "/{reconciliation_id}/suggestions",
    response_model=SuggestionsOut,
    summary="Exact/fuzzy match suggestions for one bank transaction",
    responses={404: {"description": "Reconciliation not found."}},
)
def get_suggestions(
    reconciliation_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    bank_transaction_id: Annotated[uuid.UUID, Query()],
) -> SuggestionsOut:
    exact, fuzzy = ReconciliationService(session).suggestions(
        reconciliation_id, bank_transaction_id
    )
    return SuggestionsOut(
        exact=[_candidate_out(candidate) for candidate in exact],
        fuzzy=[_candidate_out(candidate) for candidate in fuzzy],
    )


@reconciliations_router.get(
    "/{reconciliation_id}/candidates",
    response_model=Page[CandidateOut],
    summary="Manual matching pool of eligible journal lines",
    responses={404: {"description": "Reconciliation not found."}},
)
def get_candidates(
    reconciliation_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    bank_transaction_id: Annotated[uuid.UUID | None, Query()] = None,
) -> Page[CandidateOut]:
    pool, total = ReconciliationService(session).candidates(
        reconciliation_id,
        bank_transaction_id=bank_transaction_id,
        offset=paging.offset,
        limit=paging.limit,
    )
    return Page[CandidateOut](
        data=[_candidate_out(candidate) for candidate in pool],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@reconciliations_router.post(
    "/{reconciliation_id}/match",
    response_model=MatchOut,
    status_code=201,
    summary="Match a bank transaction to a journal line",
    responses={404: {"description": "Reconciliation not found."}},
)
def create_match(
    reconciliation_id: uuid.UUID,
    payload: MatchRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RUN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> MatchOut:
    service = ReconciliationService(session)
    require_if_match(request, service.get(reconciliation_id).version)
    match = service.match(
        actor.login,
        reconciliation_id,
        bank_transaction_id=payload.bank_transaction_id,
        journal_line_id=payload.journal_line_id,
        request_id=request_id(request),
    )
    result = _match_out(match)
    return _complete(
        idempotency,
        session,
        response,
        result,
        status_code=201,
        version=_version_of(session, reconciliation_id),
    )


@reconciliations_router.post(
    "/{reconciliation_id}/unmatch",
    response_model=UnmatchOut,
    summary="Remove a bank transaction's match",
    responses={404: {"description": "Reconciliation not found."}},
)
def delete_match(
    reconciliation_id: uuid.UUID,
    payload: UnmatchRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RUN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> UnmatchOut:
    service = ReconciliationService(session)
    require_if_match(request, service.get(reconciliation_id).version)
    outcome = service.unmatch(
        actor.login,
        reconciliation_id,
        bank_transaction_id=payload.bank_transaction_id,
        request_id=request_id(request),
    )
    result = UnmatchOut(
        bank_transaction_id=outcome.bank_transaction_id,
        deleted_match_id=outcome.deleted_match_id,
        state=outcome.state,
    )
    return _complete(
        idempotency,
        session,
        response,
        result,
        status_code=200,
        version=_version_of(session, reconciliation_id),
    )


@reconciliations_router.post(
    "/{reconciliation_id}/exclude",
    response_model=MatchOut,
    status_code=201,
    summary="Exclude a bank transaction from reconciliation",
    responses={404: {"description": "Reconciliation not found."}},
)
def create_exclude(
    reconciliation_id: uuid.UUID,
    payload: ExcludeRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RUN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> MatchOut:
    service = ReconciliationService(session)
    require_if_match(request, service.get(reconciliation_id).version)
    match = service.exclude(
        actor.login,
        reconciliation_id,
        bank_transaction_id=payload.bank_transaction_id,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = _match_out(match)
    return _complete(
        idempotency,
        session,
        response,
        result,
        status_code=201,
        version=_version_of(session, reconciliation_id),
    )


@reconciliations_router.post(
    "/{reconciliation_id}/unexclude",
    response_model=UnmatchOut,
    summary="Clear a bank transaction's exclusion",
    responses={404: {"description": "Reconciliation not found."}},
)
def delete_exclude(
    reconciliation_id: uuid.UUID,
    payload: UnexcludeRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RUN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> UnmatchOut:
    service = ReconciliationService(session)
    require_if_match(request, service.get(reconciliation_id).version)
    outcome = service.unexclude(
        actor.login,
        reconciliation_id,
        bank_transaction_id=payload.bank_transaction_id,
        request_id=request_id(request),
    )
    result = UnmatchOut(
        bank_transaction_id=outcome.bank_transaction_id,
        deleted_match_id=outcome.deleted_match_id,
        state=outcome.state,
    )
    return _complete(
        idempotency,
        session,
        response,
        result,
        status_code=200,
        version=_version_of(session, reconciliation_id),
    )


@reconciliations_router.post(
    "/{reconciliation_id}/bank-transactions/{txn_id}/post-charge",
    response_model=PostChargeOut,
    status_code=201,
    summary="Post a bank charge/interest journal for a bank transaction",
    responses={404: {"description": "Reconciliation or bank transaction not found."}},
)
def post_charge(
    reconciliation_id: uuid.UUID,
    txn_id: uuid.UUID,
    payload: PostChargeRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_RUN))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PostChargeOut:
    service = ReconciliationService(session)
    require_if_match(request, service.get(reconciliation_id).version)
    outcome = service.post_charge(
        actor,
        reconciliation_id,
        txn_id,
        kind=payload.kind,
        account_id=payload.account_id,
        description=payload.description,
        request_id=request_id(request),
    )
    result = PostChargeOut(
        journal_entry_id=outcome.journal.id,
        journal_number=outcome.journal.journal_number,
        kind=payload.kind,
        account_id=outcome.account.id,
        account_code=outcome.account.code,
        account_name=outcome.account.name,
        bank_gl_account_id=outcome.bank_gl_account.id,
        match=_match_out(outcome.match),
    )
    return _complete(
        idempotency,
        session,
        response,
        result,
        status_code=201,
        version=_version_of(session, reconciliation_id),
    )


@reconciliations_router.post(
    "/{reconciliation_id}/finalise",
    response_model=ReconciliationDetailOut,
    summary="Finalise a reconciliation session (locks it)",
    responses={404: {"description": "Reconciliation not found."}},
)
def finalise_reconciliation(
    reconciliation_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_FINALISE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ReconciliationDetailOut:
    service = ReconciliationService(session)
    require_if_match(request, service.get(reconciliation_id).version)
    detail = service.finalise(actor.login, reconciliation_id, request_id=request_id(request))
    result = _detail_out(detail)
    headers = etag_headers(result.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# -- bank transactions ------------------------------------------------------------


@bank_transactions_router.get(
    "", response_model=Page[BankTransactionLineOut], summary="List bank transactions"
)
def list_bank_transactions(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    bank_account_id: Annotated[uuid.UUID | None, Query()] = None,
    state: Annotated[str | None, Query(max_length=20)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
) -> Page[BankTransactionLineOut]:
    lines, total = ReconciliationService(session).list_bank_transactions(
        offset=paging.offset,
        limit=paging.limit,
        bank_account_id=bank_account_id,
        state=state,
        date_from=date_from,
        date_to=date_to,
        sort=paging.sort,
    )
    return Page[BankTransactionLineOut](
        data=[_line_out(line) for line in lines],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


__all__ = [
    "bank_transactions_router",
    "reconciliations_router",
    "statements_router",
]
