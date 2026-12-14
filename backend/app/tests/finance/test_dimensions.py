"""Accounting dimension tests (DIM-01..08, feature 06D, ADR-0019).

Service-level tests drive the registry, resolution and validation services
plus the journal write path directly; API tests cover the fixed frontend
contract (``frontend/src/features/ledger/api.ts``): dimension/value CRUD,
master defaults, the resolve preview and journal payloads carrying
explicit line dimensions.
"""

from __future__ import annotations

import os
import uuid
from datetime import date
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import (
    NotFoundError,
    PermissionDeniedError,
    UnprocessableError,
)
from app.domains.finance.dimensions.models import (
    Dimension,
    DimensionedLineMixin,
    DimensionValue,
    JournalLineDimension,
    copy_dimension_map,
    read_dimension_map,
)
from app.domains.finance.dimensions.services import (
    DimensionRegistry,
    DimensionReportingService,
    DimensionResolutionContext,
    DimensionResolutionService,
    DimensionValidationService,
)
from app.domains.finance.ledger.models import JournalEntry, JournalLine
from app.domains.finance.ledger.service import (
    AccountService,
    FiscalCalendarService,
    JournalPostingService,
)
from app.domains.platform.models import AuditEvent
from app.tests.masterdata_helpers import (
    create_customer,
    create_customer_group,
    create_product,
    create_product_category,
    create_supplier,
    create_uom,
    create_warehouse,
    idempotency_headers,
)

DOC_DATE = date(2026, 4, 10)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _fiscal_year(session: Session) -> None:
    FiscalCalendarService(session).generate_fiscal_year(4, actor="admin", today=date(2026, 4, 15))
    session.commit()


def _account(session: Session, code: str, account_type: str) -> Any:
    account = AccountService(session).get_by_code(code)
    if account is None:
        account = AccountService(session).create(
            actor="test", code=code, name=f"Account {code}", account_type=account_type
        )
        session.commit()
    return account


def _dimension(
    session: Session,
    code: str = "DEPT",
    *,
    required_for: str = "NONE",
    values: tuple[str, ...] = ("A", "B"),
) -> tuple[Dimension, dict[str, DimensionValue]]:
    registry = DimensionRegistry(session)
    dimension = registry.create(
        actor="test", code=code, name=f"Dimension {code}", required_for=required_for
    )
    created: dict[str, DimensionValue] = {}
    for value_code in values:
        created[value_code] = registry.create_value(
            actor="test", dimension_id=dimension.id, code=value_code, name=f"Value {value_code}"
        )
    session.commit()
    return dimension, created


def _set_default(session: Session, dimension: Dimension, value: DimensionValue) -> None:
    DimensionRegistry(session).update(
        actor="test", dimension_id=dimension.id, default_value_id=value.id
    )
    session.commit()


def _line(
    account: Any,
    *,
    debit: str = "0",
    credit: str = "0",
    dimensions: list[dict[str, object]] | None = None,
) -> dict[str, Any]:
    line: dict[str, Any] = {
        "account_id": account.id,
        "debit": Decimal(debit),
        "credit": Decimal(credit),
        "description": None,
    }
    if dimensions is not None:
        line["dimensions"] = dimensions
    return line


def _dim_entry(dimension: Dimension, value: DimensionValue) -> dict[str, object]:
    return {"dimension_id": str(dimension.id), "value_id": str(value.id)}


def _post(
    session: Session,
    lines: list[dict[str, Any]],
    *,
    document_date: date = DOC_DATE,
    today: date = DOC_DATE,
) -> JournalEntry:
    entry = JournalPostingService(session).post(
        "admin", lines, document_date, "Dimension test", today=today
    )
    session.commit()
    return entry


def _dimension_rows(session: Session, journal_line_id: uuid.UUID) -> list[JournalLineDimension]:
    session.expunge_all()
    return list(
        session.execute(
            select(JournalLineDimension)
            .where(JournalLineDimension.journal_line_id == journal_line_id)
            .order_by(JournalLineDimension.dimension_code)
        )
        .scalars()
        .all()
    )


def _simple_accounts(session: Session) -> tuple[Any, Any, Any, Any]:
    return (
        _account(session, "1001", "ASSET"),
        _account(session, "2001", "LIABILITY"),
        _account(session, "4001", "REVENUE"),
        _account(session, "6001", "EXPENSE"),
    )


def _put_default(
    session: Session,
    owner_type: str,
    owner_id: uuid.UUID,
    dimension: Dimension,
    value: DimensionValue,
) -> None:
    DimensionRegistry(session).put_defaults(
        actor="test",
        owner_type=owner_type,
        owner_id=owner_id,
        defaults=[(dimension.id, value.id)],
    )
    session.commit()


def _product_with_category(
    client: TestClient, category_id: str, *, sku: str = "SKU-DIM-001"
) -> dict[str, Any]:
    uom = create_uom(client)
    return create_product(client, uom_id=uom["id"], sku=sku, category_id=category_id)


# ---------------------------------------------------------------------------
# DIM-01 registry uniqueness and deactivation
# ---------------------------------------------------------------------------


def test_DIM_01_dimension_and_value_codes_are_unique(
    admin_client: TestClient, ledger_session: Session
) -> None:
    created = admin_client.post(
        "/api/v1/dimensions",
        json={
            "code": "dept",
            "name": "Department",
            "required_for": "NONE",
            "default_value_id": None,
        },
        headers=idempotency_headers(),
    )
    assert created.status_code == 201, created.text
    assert created.json()["code"] == "DEPT"
    dimension_id = created.json()["id"]

    duplicate = admin_client.post(
        "/api/v1/dimensions",
        json={"code": "DEPT", "name": "Department Again", "required_for": "NONE"},
        headers=idempotency_headers(),
    )
    assert duplicate.status_code == 409, duplicate.text

    value = admin_client.post(
        f"/api/v1/dimensions/{dimension_id}/values",
        json={"code": "sales", "name": "Sales"},
        headers=idempotency_headers(),
    )
    assert value.status_code == 201, value.text
    assert value.json()["code"] == "SALES"

    duplicate_value = admin_client.post(
        f"/api/v1/dimensions/{dimension_id}/values",
        json={"code": "SALES", "name": "Sales Again"},
        headers=idempotency_headers(),
    )
    assert duplicate_value.status_code == 409, duplicate_value.text

    other = admin_client.post(
        "/api/v1/dimensions",
        json={"code": "CENTRE", "name": "Cost Centre", "required_for": "PL_ONLY"},
        headers=idempotency_headers(),
    )
    assert other.status_code == 201, other.text
    same_code_elsewhere = admin_client.post(
        f"/api/v1/dimensions/{other.json()['id']}/values",
        json={"code": "SALES", "name": "Sales Centre"},
        headers=idempotency_headers(),
    )
    assert same_code_elsewhere.status_code == 201, same_code_elsewhere.text


def test_DIM_01_used_value_is_deactivated_not_deleted(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _fiscal_year(ledger_session)
    asset, _liability, revenue, _expense = _simple_accounts(ledger_session)
    dimension, values = _dimension(ledger_session)
    _post(
        ledger_session,
        [
            _line(asset, debit="10", dimensions=[_dim_entry(dimension, values["A"])]),
            _line(revenue, credit="10"),
        ],
    )

    delete_response = admin_client.delete(
        f"/api/v1/dimensions/{dimension.id}/values/{values['A'].id}"
    )
    assert delete_response.status_code == 405, delete_response.text

    deactivated = admin_client.post(
        f"/api/v1/dimensions/{dimension.id}/values/{values['A'].id}/deactivate",
        json={},
        headers=idempotency_headers(),
    )
    assert deactivated.status_code == 200, deactivated.text
    assert deactivated.json()["is_active"] is False
    assert ledger_session.get(DimensionValue, values["A"].id) is not None


def test_DIM_08_used_value_cannot_change_code(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _fiscal_year(ledger_session)
    asset, _liability, revenue, _expense = _simple_accounts(ledger_session)
    dimension, values = _dimension(ledger_session)
    _post(
        ledger_session,
        [
            _line(asset, debit="10", dimensions=[_dim_entry(dimension, values["A"])]),
            _line(revenue, credit="10"),
        ],
    )

    rejected = admin_client.patch(
        f"/api/v1/dimensions/{dimension.id}/values/{values['A'].id}",
        json={"code": "Z"},
        headers=idempotency_headers(),
    )
    assert rejected.status_code == 422, rejected.text
    assert rejected.json()["error"]["details"]["field"] == "code"

    stored = ledger_session.get(DimensionValue, values["A"].id)
    assert stored is not None
    assert stored.code == "A"

    # An unused value may be recoded.
    renamed = DimensionRegistry(ledger_session).update_value(
        actor="test", dimension_id=dimension.id, value_id=values["B"].id, code="b2"
    )
    assert renamed.code == "B2"
    ledger_session.commit()


# ---------------------------------------------------------------------------
# DIM-02 journal capture shape and immutability
# ---------------------------------------------------------------------------


def test_DIM_02_journal_line_has_at_most_one_value_per_dimension(ledger_session: Session) -> None:
    _fiscal_year(ledger_session)
    asset, _liability, revenue, _expense = _simple_accounts(ledger_session)
    dimension, values = _dimension(ledger_session)

    with pytest.raises(UnprocessableError) as caught:
        _post(
            ledger_session,
            [
                _line(
                    asset,
                    debit="10",
                    dimensions=[
                        _dim_entry(dimension, values["A"]),
                        _dim_entry(dimension, values["B"]),
                    ],
                ),
                _line(revenue, credit="10"),
            ],
        )
    assert caught.value.details is not None
    assert caught.value.details["line"] == "Line 1"
    ledger_session.rollback()

    entry = _post(
        ledger_session,
        [_line(asset, debit="10"), _line(revenue, credit="10")],
    )
    line_id = entry.lines[0].id
    ledger_session.add_all(
        [
            JournalLineDimension(
                journal_line_id=line_id,
                dimension_id=dimension.id,
                value_id=values["A"].id,
                dimension_code=dimension.code,
                value_code=values["A"].code,
                source="LINE",
            ),
            JournalLineDimension(
                journal_line_id=line_id,
                dimension_id=dimension.id,
                value_id=values["B"].id,
                dimension_code=dimension.code,
                value_code=values["B"].code,
                source="LINE",
            ),
        ]
    )
    with pytest.raises(IntegrityError):
        ledger_session.flush()
    ledger_session.rollback()


def test_DIM_02_posted_dimension_is_immutable(ledger_session: Session) -> None:
    _fiscal_year(ledger_session)
    asset, _liability, revenue, _expense = _simple_accounts(ledger_session)
    dimension, values = _dimension(ledger_session)
    entry = _post(
        ledger_session,
        [
            _line(asset, debit="10", dimensions=[_dim_entry(dimension, values["A"])]),
            _line(revenue, credit="10"),
        ],
    )
    line_id = entry.lines[0].id
    before = [
        (row.dimension_id, row.value_id, row.dimension_code, row.value_code, row.source)
        for row in _dimension_rows(ledger_session, line_id)
    ]
    assert before == [(dimension.id, values["A"].id, "DEPT", "A", "LINE")]

    # Later registry edits — a new dimension default and a value rename —
    # must not rewrite the posted snapshot.
    _set_default(ledger_session, dimension, values["B"])
    DimensionRegistry(ledger_session).update_value(
        actor="test", dimension_id=dimension.id, value_id=values["A"].id, name="Renamed A"
    )
    ledger_session.commit()

    after = [
        (row.dimension_id, row.value_id, row.dimension_code, row.value_code, row.source)
        for row in _dimension_rows(ledger_session, line_id)
    ]
    assert after == before


# ---------------------------------------------------------------------------
# DIM-03 required dimensions
# ---------------------------------------------------------------------------


def test_DIM_03_missing_applicable_dimension_does_not_block_posting(
    ledger_session: Session,
) -> None:
    # required_for is applicability scope only (user ruling superseding the
    # old DIM-03 hard rejection): an ALL dimension with no default and no
    # explicit value simply captures nothing — posting still succeeds.
    _fiscal_year(ledger_session)
    _asset, _liability, revenue, expense = _simple_accounts(ledger_session)
    _dimension(ledger_session, required_for="ALL")

    entry = _post(
        ledger_session,
        [_line(expense, debit="10"), _line(revenue, credit="10")],
    )
    assert entry.status == "POSTED"
    for line in entry.lines:
        assert _dimension_rows(ledger_session, line.id) == []


def test_DIM_03_pl_only_applicability_scopes_default_fill(ledger_session: Session) -> None:
    _fiscal_year(ledger_session)
    asset, liability, _revenue, expense = _simple_accounts(ledger_session)
    dimension, values = _dimension(ledger_session, required_for="PL_ONLY")
    _set_default(ledger_session, dimension, values["B"])

    # Balance-sheet lines: PL_ONLY does not apply, so no default fill and
    # no block — they simply carry no row for the dimension.
    entry = _post(
        ledger_session,
        [_line(asset, debit="10"), _line(liability, credit="10")],
    )
    assert entry.status == "POSTED"
    for line in entry.lines:
        assert _dimension_rows(ledger_session, line.id) == []

    # A P&L line: the gap is filled from the dimension default (source
    # DEFAULT); the balance-sheet counterpart is untouched.
    entry = _post(
        ledger_session,
        [_line(expense, debit="10"), _line(asset, credit="10")],
    )
    assert entry.status == "POSTED"
    debit_rows = _dimension_rows(ledger_session, entry.lines[0].id)
    assert [(row.dimension_code, row.value_code, row.source) for row in debit_rows] == [
        ("DEPT", "B", "DEFAULT")
    ]
    assert _dimension_rows(ledger_session, entry.lines[1].id) == []


def test_DIM_03_deactivated_default_fill_is_skipped_not_blocking(
    ledger_session: Session,
) -> None:
    _fiscal_year(ledger_session)
    _asset, _liability, revenue, expense = _simple_accounts(ledger_session)
    dimension, values = _dimension(ledger_session, required_for="ALL")
    _set_default(ledger_session, dimension, values["A"])
    DimensionRegistry(ledger_session).deactivate_value(
        actor="test", dimension_id=dimension.id, value_id=values["A"].id
    )
    ledger_session.commit()

    # The inactive default cannot fill the gap, and the missing applicable
    # dimension does not block posting either — no row is captured.
    entry = _post(
        ledger_session,
        [_line(expense, debit="10"), _line(revenue, credit="10")],
    )
    assert entry.status == "POSTED"
    for line in entry.lines:
        assert _dimension_rows(ledger_session, line.id) == []


def test_DIM_03_explicit_pl_only_on_balance_sheet_rejects(ledger_session: Session) -> None:
    _fiscal_year(ledger_session)
    asset, _liability, revenue, _expense = _simple_accounts(ledger_session)
    dimension, values = _dimension(ledger_session, required_for="PL_ONLY")

    with pytest.raises(UnprocessableError) as caught:
        _post(
            ledger_session,
            [
                _line(asset, debit="10", dimensions=[_dim_entry(dimension, values["A"])]),
                _line(revenue, credit="10", dimensions=[_dim_entry(dimension, values["A"])]),
            ],
        )
    assert caught.value.details is not None
    assert caught.value.details["field"] == "dimensions"
    assert caught.value.details["line"] == 1
    assert caught.value.details["dimension_code"] == "DEPT"
    assert caught.value.details["dimension_id"] == str(dimension.id)
    assert caught.value.details["reason"] == "dimension_not_applicable"
    assert "DEPT" in caught.value.message
    ledger_session.rollback()


def test_DIM_03_pl_only_on_pl_and_none_on_bs_capture(ledger_session: Session) -> None:
    _fiscal_year(ledger_session)
    asset, _liability, _revenue, expense = _simple_accounts(ledger_session)
    department, dept_values = _dimension(ledger_session, required_for="PL_ONLY")
    centre, centre_values = _dimension(
        ledger_session, code="CENTRE", required_for="NONE", values=("X1", "X2")
    )

    # PL_ONLY captures on the P&L (EXPENSE) line; the NONE dimension
    # captures on any line type, including the balance-sheet (ASSET) line.
    entry = _post(
        ledger_session,
        [
            _line(
                expense,
                debit="10",
                dimensions=[
                    _dim_entry(department, dept_values["A"]),
                    _dim_entry(centre, centre_values["X1"]),
                ],
            ),
            _line(asset, credit="10", dimensions=[_dim_entry(centre, centre_values["X1"])]),
        ],
    )
    assert entry.status == "POSTED"
    debit_rows = _dimension_rows(ledger_session, entry.lines[0].id)
    assert {(row.dimension_code, row.value_code, row.source) for row in debit_rows} == {
        ("DEPT", "A", "LINE"),
        ("CENTRE", "X1", "LINE"),
    }
    credit_rows = _dimension_rows(ledger_session, entry.lines[1].id)
    assert {(row.dimension_code, row.value_code, row.source) for row in credit_rows} == {
        ("CENTRE", "X1", "LINE")
    }


# ---------------------------------------------------------------------------
# DIM-04 resolution order
# ---------------------------------------------------------------------------


@pytest.fixture()
def resolution_setup(ledger_session: Session) -> tuple[Dimension, dict[str, DimensionValue]]:
    dimension, values = _dimension(ledger_session, values=("EXP", "SLN", "HDR", "MST", "DEF"))
    _set_default(ledger_session, dimension, values["DEF"])
    return dimension, values


@pytest.mark.parametrize(
    ("context", "expected_code", "expected_source"),
    [
        (
            {"explicit": "EXP", "source_line": "SLN", "source_header": "HDR", "master": "MST"},
            "EXP",
            "LINE",
        ),
        ({"source_line": "SLN", "source_header": "HDR", "master": "MST"}, "SLN", "SOURCE_LINE"),
        ({"source_header": "HDR", "master": "MST"}, "HDR", "SOURCE_HEADER"),
        ({"master": "MST"}, "MST", "MASTER"),
        ({}, "DEF", "DEFAULT"),
    ],
)
def test_DIM_04_resolution_order_first_match_wins(
    resolution_setup: tuple[Dimension, dict[str, DimensionValue]],
    ledger_session: Session,
    context: dict[str, str],
    expected_code: str,
    expected_source: str,
) -> None:
    dimension, values = resolution_setup
    resolved = DimensionResolutionService(ledger_session).resolve(
        DimensionResolutionContext(
            dimension_id=dimension.id,
            explicit_value_id=values[context["explicit"]].id if "explicit" in context else None,
            source_line_value_id=(
                values[context["source_line"]].id if "source_line" in context else None
            ),
            source_header_value_id=(
                values[context["source_header"]].id if "source_header" in context else None
            ),
            master_value_id=values[context["master"]].id if "master" in context else None,
        )
    )
    assert resolved.value_id == values[expected_code].id
    assert resolved.value_code == expected_code
    assert resolved.source == expected_source


def test_DIM_04_resolution_without_any_value_is_none(
    ledger_session: Session,
) -> None:
    dimension, _values = _dimension(ledger_session)
    resolved = DimensionResolutionService(ledger_session).resolve(
        DimensionResolutionContext(dimension_id=dimension.id)
    )
    assert resolved.value_id is None
    assert resolved.value_code is None
    assert resolved.source == "NONE"


def test_DIM_04_default_never_overwrites_explicit_value(
    resolution_setup: tuple[Dimension, dict[str, DimensionValue]],
    ledger_session: Session,
) -> None:
    dimension, values = resolution_setup
    resolved = DimensionResolutionService(ledger_session).resolve(
        {
            "dimension_id": dimension.id,
            "explicit_value_id": values["EXP"].id,
            "master_value_id": values["MST"].id,
        }
    )
    assert (resolved.value_id, resolved.source) == (values["EXP"].id, "LINE")

    _fiscal_year(ledger_session)
    asset, _liability, revenue, _expense = _simple_accounts(ledger_session)
    entry = _post(
        ledger_session,
        [
            _line(asset, debit="10", dimensions=[_dim_entry(dimension, values["EXP"])]),
            _line(revenue, credit="10"),
        ],
    )
    rows = _dimension_rows(ledger_session, entry.lines[0].id)
    assert [(row.value_code, row.source) for row in rows] == [("EXP", "LINE")]


def test_resolve_rejects_cross_dimension_and_inactive_values(ledger_session: Session) -> None:
    dimension, values = _dimension(ledger_session)
    _other_dimension, other_values = _dimension(ledger_session, code="CENTRE")
    service = DimensionResolutionService(ledger_session)

    with pytest.raises(UnprocessableError):
        service.resolve({"dimension_id": dimension.id, "explicit_value_id": other_values["A"].id})

    DimensionRegistry(ledger_session).deactivate_value(
        actor="test", dimension_id=dimension.id, value_id=values["A"].id
    )
    ledger_session.commit()
    with pytest.raises(UnprocessableError):
        service.resolve({"dimension_id": dimension.id, "explicit_value_id": values["A"].id})


def test_dimension_default_must_belong_and_be_active(ledger_session: Session) -> None:
    dimension, _values = _dimension(ledger_session)
    _other, other_values = _dimension(ledger_session, code="CENTRE")
    registry = DimensionRegistry(ledger_session)

    with pytest.raises(UnprocessableError):
        registry.update(
            actor="test",
            dimension_id=dimension.id,
            default_value_id=other_values["A"].id,
        )
    ledger_session.rollback()

    with pytest.raises(UnprocessableError):
        registry.create(
            actor="test",
            code="NEW",
            name="New",
            required_for="NONE",
            default_value_id=other_values["A"].id,
        )
    ledger_session.rollback()


# ---------------------------------------------------------------------------
# DIM-05 document maps, copying and journal snapshots
# ---------------------------------------------------------------------------


class _FakeLine(DimensionedLineMixin):
    """Unmapped mixin host: exercises the mixin's helpers without a table."""


def test_DIM_05_document_map_copies_to_downstream_documents(ledger_session: Session) -> None:
    dimension, values = _dimension(ledger_session)
    source_entries = [_dim_entry(dimension, values["A"])]
    source = _FakeLine()
    source.dimensions = [dict(entry) for entry in source_entries]

    downstream = _FakeLine()
    source.copy_map_to(downstream)
    assert downstream.dimension_map() == {str(dimension.id): str(values["A"].id)}

    # The copy is a snapshot: mutating the source afterwards cannot leak.
    source.dimensions.append(_dim_entry(dimension, values["B"]))
    assert downstream.dimension_map() == {str(dimension.id): str(values["A"].id)}

    # The module-level helpers work over plain fake line objects too.
    plain_source = SimpleNamespace(dimensions=[_dim_entry(dimension, values["B"])])
    plain_target = SimpleNamespace(dimensions=None)
    copy_dimension_map(plain_source, plain_target)
    assert read_dimension_map(plain_target) == {str(dimension.id): str(values["B"].id)}

    # Mapping form reads identically.
    mapping_line = SimpleNamespace(dimensions={str(dimension.id): str(values["A"].id)})
    assert read_dimension_map(mapping_line) == {str(dimension.id): str(values["A"].id)}

    # The mixin validates through the validation service.
    valid_line = _FakeLine()
    valid_line.dimensions = [_dim_entry(dimension, values["A"])]
    validated = valid_line.validate_dimension_map(
        DimensionValidationService(ledger_session), line_label="Line 1"
    )
    assert validated == {str(dimension.id): str(values["A"].id)}


def test_DIM_05_journal_snapshots_the_map_with_source(ledger_session: Session) -> None:
    _fiscal_year(ledger_session)
    _asset, _liability, revenue, expense = _simple_accounts(ledger_session)
    department, dept_values = _dimension(ledger_session, required_for="PL_ONLY")
    centre, centre_values = _dimension(
        ledger_session, code="CENTRE", required_for="NONE", values=("X1", "X2")
    )
    _set_default(ledger_session, department, dept_values["B"])

    entry = _post(
        ledger_session,
        [
            _line(
                expense,
                debit="30",
                dimensions=[
                    _dim_entry(department, dept_values["A"]),
                    _dim_entry(centre, centre_values["X1"]),
                ],
            ),
            _line(revenue, credit="30"),
        ],
    )
    debit_rows = _dimension_rows(ledger_session, entry.lines[0].id)
    credit_rows = _dimension_rows(ledger_session, entry.lines[1].id)

    assert {(row.dimension_code, row.value_code, row.source) for row in debit_rows} == {
        ("DEPT", "A", "LINE"),
        ("CENTRE", "X1", "LINE"),
    }
    # The required PL dimension gap on the credit line is filled from the
    # dimension default; the optional dimension is explicit-only.
    assert [(row.dimension_code, row.value_code, row.source) for row in credit_rows] == [
        ("DEPT", "B", "DEFAULT")
    ]

    reversed_entry = JournalPostingService(ledger_session).reverse("admin", entry.id)
    ledger_session.commit()
    reversed_rows = _dimension_rows(ledger_session, reversed_entry.lines[0].id)
    assert {(row.dimension_code, row.value_code, row.source) for row in reversed_rows} == {
        ("DEPT", "A", "LINE"),
        ("CENTRE", "X1", "LINE"),
    }


def test_validate_map_rejects_unknown_inactive_and_cross_dimension(ledger_session: Session) -> None:
    dimension, values = _dimension(ledger_session)
    _other, other_values = _dimension(ledger_session, code="CENTRE")
    service = DimensionValidationService(ledger_session)

    with pytest.raises(UnprocessableError) as unknown_dim:
        service.validate_map({str(uuid.uuid4()): str(values["A"].id)}, line_label="Line 1")
    assert unknown_dim.value.details is not None
    assert unknown_dim.value.details["reason"] == "unknown_dimension"

    with pytest.raises(UnprocessableError) as cross:
        service.validate_map({str(dimension.id): str(other_values["A"].id)}, line_label="Line 2")
    assert cross.value.details is not None
    assert cross.value.details["reason"] == "cross_dimension"
    assert cross.value.details["line"] == "Line 2"

    DimensionRegistry(ledger_session).deactivate_value(
        actor="test", dimension_id=dimension.id, value_id=values["A"].id
    )
    ledger_session.commit()
    with pytest.raises(UnprocessableError) as inactive:
        service.validate_map([_dim_entry(dimension, values["A"])], line_label="Line 3")
    assert inactive.value.details is not None
    assert inactive.value.details["reason"] == "inactive_value"


# ---------------------------------------------------------------------------
# DIM-06 overrides
# ---------------------------------------------------------------------------


def test_DIM_06_override_requires_permission_and_reason(ledger_session: Session) -> None:
    dimension, values = _dimension(ledger_session)
    service = DimensionValidationService(ledger_session)
    original = [_dim_entry(dimension, values["A"])]

    with pytest.raises(PermissionDeniedError):
        service.apply_override(
            original,
            dimension_id=dimension.id,
            value_id=values["B"].id,
            reason="Re-tag to the owning project.",
            actor="operator",
            permissions={"accounting:dimension:edit"},
        )

    with pytest.raises(UnprocessableError) as blank_reason:
        service.apply_override(
            original,
            dimension_id=dimension.id,
            value_id=values["B"].id,
            reason="  ",
            actor="operator",
            permissions={"accounting:dimension:override"},
        )
    assert blank_reason.value.details is not None
    assert blank_reason.value.details["field"] == "reason"

    overridden = service.apply_override(
        original,
        dimension_id=dimension.id,
        value_id=values["B"].id,
        reason="Re-tag to the owning project.",
        actor="operator",
        permissions={"accounting:dimension:override"},
    )
    ledger_session.commit()
    assert overridden == [{"dimension_id": str(dimension.id), "value_id": str(values["B"].id)}]

    event = ledger_session.execute(
        select(AuditEvent).where(AuditEvent.action == "finance.dimension_overridden")
    ).scalar_one()
    assert event.reason == "Re-tag to the owning project."
    assert event.after_values is not None
    assert event.after_values["value_code"] == "B"

    # Sticky: the override is the explicit line value now, so a master
    # default resolved afterwards can never replace it (DIM-04 order).
    resolved = DimensionResolutionService(ledger_session).resolve(
        DimensionResolutionContext(
            dimension_id=dimension.id,
            explicit_value_id=uuid.UUID(overridden[0]["value_id"]),
            master_value_id=values["A"].id,
        )
    )
    assert (resolved.value_id, resolved.source) == (values["B"].id, "LINE")


# ---------------------------------------------------------------------------
# DIM-07 reporting
# ---------------------------------------------------------------------------


def _reporting_journals(session: Session, dimension: Dimension, values: dict[str, Any]) -> None:
    _asset, _liability, revenue, expense = _simple_accounts(session)
    _post(
        session,
        [
            _line(expense, debit="100", dimensions=[_dim_entry(dimension, values["A"])]),
            _line(revenue, credit="100", dimensions=[_dim_entry(dimension, values["A"])]),
        ],
    )
    _post(
        session,
        [
            _line(expense, debit="50", dimensions=[_dim_entry(dimension, values["B"])]),
            _line(revenue, credit="50"),
        ],
    )


def test_DIM_07_dimensioned_totals_reconcile(ledger_session: Session) -> None:
    _fiscal_year(ledger_session)
    dimension, values = _dimension(ledger_session)
    _reporting_journals(ledger_session, dimension, values)

    rows = DimensionReportingService(ledger_session).totals_by_dimension(dimension.id)
    bucketed_debit = sum((row["debit"] for row in rows), Decimal("0"))
    bucketed_credit = sum((row["credit"] for row in rows), Decimal("0"))

    undimensioned_debit = ledger_session.execute(
        select(func.coalesce(func.sum(JournalLine.debit), 0))
        .join(JournalEntry, JournalLine.journal_entry_id == JournalEntry.id)
        .where(JournalEntry.status.in_(("POSTED", "REVERSED")))
    ).scalar_one()
    undimensioned_credit = ledger_session.execute(
        select(func.coalesce(func.sum(JournalLine.credit), 0))
        .join(JournalEntry, JournalLine.journal_entry_id == JournalEntry.id)
        .where(JournalEntry.status.in_(("POSTED", "REVERSED")))
    ).scalar_one()
    assert bucketed_debit == Decimal(str(undimensioned_debit))
    assert bucketed_credit == Decimal(str(undimensioned_credit))


def test_DIM_07_unassigned_lines_appear_as_a_bucket(ledger_session: Session) -> None:
    _fiscal_year(ledger_session)
    dimension, values = _dimension(ledger_session)
    _reporting_journals(ledger_session, dimension, values)

    rows = DimensionReportingService(ledger_session).totals_by_dimension(dimension.id)
    by_code = {row["value_code"]: row for row in rows}
    assert by_code["A"]["debit"] == Decimal("100")
    assert by_code["A"]["credit"] == Decimal("100")
    assert by_code["B"]["debit"] == Decimal("50")
    unassigned = by_code[None]
    assert unassigned["value_id"] is None
    assert unassigned["debit"] == Decimal("0")
    assert unassigned["credit"] == Decimal("50")
    # The unassigned bucket comes last.
    assert rows[-1]["value_code"] is None


# ---------------------------------------------------------------------------
# Master defaults (DIM-05) — API contract
# ---------------------------------------------------------------------------


def test_dimension_defaults_crud_and_owner_validation(
    admin_client: TestClient, ledger_session: Session
) -> None:
    dimension, values = _dimension(ledger_session)
    centre, centre_values = _dimension(
        ledger_session, code="CENTRE", required_for="NONE", values=("X1",)
    )
    customer = create_customer(admin_client)
    customer_id = customer["id"]

    put = admin_client.put(
        "/api/v1/dimension-defaults",
        json={
            "owner_type": "customer",
            "owner_id": customer_id,
            "defaults": [
                {"dimension_id": str(dimension.id), "value_id": str(values["A"].id)},
                {"dimension_id": str(centre.id), "value_id": None},
            ],
        },
        headers=idempotency_headers(),
    )
    assert put.status_code == 200, put.text
    assert put.json()["defaults"] == [
        {"dimension_id": str(dimension.id), "value_id": str(values["A"].id)}
    ]

    fetched = admin_client.get(
        "/api/v1/dimension-defaults",
        params={"owner_type": "customer", "owner_id": customer_id},
    )
    assert fetched.status_code == 200, fetched.text
    assert fetched.json() == put.json()

    # A null value_id deletes that dimension's default.
    cleared = admin_client.put(
        "/api/v1/dimension-defaults",
        json={
            "owner_type": "customer",
            "owner_id": customer_id,
            "defaults": [{"dimension_id": str(dimension.id), "value_id": None}],
        },
        headers=idempotency_headers(),
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["defaults"] == []

    missing_owner = admin_client.put(
        "/api/v1/dimension-defaults",
        json={
            "owner_type": "customer",
            "owner_id": str(uuid.uuid4()),
            "defaults": [{"dimension_id": str(dimension.id), "value_id": str(values["A"].id)}],
        },
        headers=idempotency_headers(),
    )
    assert missing_owner.status_code == 404, missing_owner.text

    cross = admin_client.put(
        "/api/v1/dimension-defaults",
        json={
            "owner_type": "customer",
            "owner_id": customer_id,
            "defaults": [
                {"dimension_id": str(dimension.id), "value_id": str(centre_values["X1"].id)}
            ],
        },
        headers=idempotency_headers(),
    )
    assert cross.status_code == 422, cross.text

    unknown_dimension = admin_client.put(
        "/api/v1/dimension-defaults",
        json={
            "owner_type": "customer",
            "owner_id": customer_id,
            "defaults": [{"dimension_id": str(uuid.uuid4()), "value_id": str(values["A"].id)}],
        },
        headers=idempotency_headers(),
    )
    assert unknown_dimension.status_code == 422, unknown_dimension.text

    # Warehouse owners resolve through the same join table.
    warehouse = create_warehouse(admin_client)
    warehouse_put = admin_client.put(
        "/api/v1/dimension-defaults",
        json={
            "owner_type": "warehouse",
            "owner_id": warehouse["id"],
            "defaults": [{"dimension_id": str(dimension.id), "value_id": str(values["B"].id)}],
        },
        headers=idempotency_headers(),
    )
    assert warehouse_put.status_code == 200, warehouse_put.text
    assert warehouse_put.json()["defaults"] == [
        {"dimension_id": str(dimension.id), "value_id": str(values["B"].id)}
    ]


# ---------------------------------------------------------------------------
# API contract: resolve preview, journal payloads, catalogue
# ---------------------------------------------------------------------------


def test_resolve_endpoint_contract_and_route_ordering(
    admin_client: TestClient, ledger_session: Session
) -> None:
    dimension, values = _dimension(ledger_session)

    by_id = admin_client.get(f"/api/v1/dimensions/{dimension.id}")
    assert by_id.status_code == 200, by_id.text

    empty = admin_client.post(
        "/api/v1/dimensions/resolve",
        json={"dimension_id": str(dimension.id)},
        headers=idempotency_headers(),
    )
    assert empty.status_code == 200, empty.text
    assert empty.json() == {
        "value_id": None,
        "value_code": None,
        "source": "NONE",
        "master_owner_type": None,
    }

    explicit = admin_client.post(
        "/api/v1/dimensions/resolve",
        json={
            "dimension_id": str(dimension.id),
            "explicit_value_id": str(values["A"].id),
            "master_value_id": str(values["B"].id),
        },
        headers=idempotency_headers(),
    )
    assert explicit.status_code == 200, explicit.text
    assert explicit.json() == {
        "value_id": str(values["A"].id),
        "value_code": "A",
        "source": "LINE",
        "master_owner_type": None,
    }


def test_journal_api_accepts_dimensions_and_returns_them(
    admin_client: TestClient, ledger_session: Session
) -> None:
    _fiscal_year(ledger_session)
    asset, _liability, revenue, _expense = _simple_accounts(ledger_session)
    dimension, values = _dimension(ledger_session, required_for="PL_ONLY")

    created = admin_client.post(
        "/api/v1/journals",
        json={
            "document_date": DOC_DATE.isoformat(),
            "lines": [
                {
                    "account_id": str(asset.id),
                    "debit": "25",
                    "credit": "0",
                    "dimensions": [
                        {
                            "dimension_id": str(dimension.id),
                            "value_id": str(values["A"].id),
                        }
                    ],
                },
                {"account_id": str(revenue.id), "debit": "0", "credit": "25"},
            ],
        },
        headers=idempotency_headers(),
    )
    # DIM-03: an explicit PL_ONLY value on the balance-sheet (ASSET) line
    # is outside the dimension's applicability and rejects, naming the
    # line and dimension. (A *missing* applicable dimension would not
    # block — see the retry below, whose ASSET line carries no DEPT row.)
    assert created.status_code == 422, created.text
    details = created.json()["error"]["details"]
    assert details["dimension_code"] == "DEPT"
    assert details["line"] == 1
    assert details["reason"] == "dimension_not_applicable"

    ok = admin_client.post(
        "/api/v1/journals",
        json={
            "document_date": DOC_DATE.isoformat(),
            "lines": [
                {"account_id": str(asset.id), "debit": "25", "credit": "0"},
                {
                    "account_id": str(revenue.id),
                    "debit": "0",
                    "credit": "25",
                    "dimensions": [
                        {
                            "dimension_id": str(dimension.id),
                            "value_id": str(values["A"].id),
                        }
                    ],
                },
            ],
        },
        headers=idempotency_headers(),
    )
    assert ok.status_code == 201, ok.text
    lines = ok.json()["lines"]
    assert lines[0]["dimensions"] == []
    assert lines[1]["dimensions"] == [
        {
            "dimension_id": str(dimension.id),
            "dimension_code": "DEPT",
            "value_id": str(values["A"].id),
            "value_code": "A",
            "source": "LINE",
        }
    ]


def test_permission_catalogue_dimension_scopes_and_bundles(ledger_session: Session) -> None:
    from app.domains.identity.models import Permission, Role, RolePermission

    catalogue = set(ledger_session.execute(select(Permission.code)).scalars().all())
    assert catalogue >= {
        "accounting:dimension:view",
        "accounting:dimension:edit",
        "accounting:dimension:value:view",
        "accounting:dimension:value:edit",
        "accounting:dimension:override",
    }

    def role_codes(code: str) -> set[str]:
        role = ledger_session.execute(select(Role).where(Role.code == code)).scalar_one()
        return set(
            ledger_session.execute(
                select(RolePermission.permission_code).where(RolePermission.role_id == role.id)
            )
            .scalars()
            .all()
        )

    finance = role_codes("FINANCE")
    assert finance >= {
        "accounting:dimension:view",
        "accounting:dimension:edit",
        "accounting:dimension:value:view",
        "accounting:dimension:value:edit",
    }
    # The override scope is catalogued for future document endpoints and
    # starts in no role bundle (charges:override precedent).
    assert "accounting:dimension:override" not in finance

    supervisor = role_codes("SUPERVISOR")
    assert "accounting:dimension:view" in supervisor
    assert "accounting:dimension:value:view" in supervisor
    assert "accounting:dimension:edit" not in supervisor
    assert "accounting:dimension:value:edit" not in supervisor


# ---------------------------------------------------------------------------
# DIM-04 inheritance: product_category and customer_group owners
# ---------------------------------------------------------------------------


def test_DIM_04_dimension_defaults_crud_for_category_and_group_owners(
    admin_client: TestClient, ledger_session: Session
) -> None:
    dimension, values = _dimension(ledger_session)
    category = create_product_category(admin_client, code="CATDIM")
    group = create_customer_group(admin_client, code="GRPDIM")

    for owner_type, owner_id in (
        ("product_category", category["id"]),
        ("customer_group", group["id"]),
    ):
        put = admin_client.put(
            "/api/v1/dimension-defaults",
            json={
                "owner_type": owner_type,
                "owner_id": owner_id,
                "defaults": [{"dimension_id": str(dimension.id), "value_id": str(values["A"].id)}],
            },
            headers=idempotency_headers(),
        )
        assert put.status_code == 200, put.text
        assert put.json() == {
            "owner_type": owner_type,
            "owner_id": owner_id,
            "defaults": [{"dimension_id": str(dimension.id), "value_id": str(values["A"].id)}],
        }

        fetched = admin_client.get(
            "/api/v1/dimension-defaults", params={"owner_type": owner_type, "owner_id": owner_id}
        )
        assert fetched.status_code == 200, fetched.text
        assert fetched.json() == put.json()

        unknown_put = admin_client.put(
            "/api/v1/dimension-defaults",
            json={
                "owner_type": owner_type,
                "owner_id": str(uuid.uuid4()),
                "defaults": [{"dimension_id": str(dimension.id), "value_id": str(values["A"].id)}],
            },
            headers=idempotency_headers(),
        )
        assert unknown_put.status_code == 404, unknown_put.text

        unknown_get = admin_client.get(
            "/api/v1/dimension-defaults",
            params={"owner_type": owner_type, "owner_id": str(uuid.uuid4())},
        )
        assert unknown_get.status_code == 404, unknown_get.text


def test_DIM_04_product_inherits_category_default_when_product_has_none(
    admin_client: TestClient, ledger_session: Session
) -> None:
    dimension, values = _dimension(ledger_session)
    category = create_product_category(admin_client, code="CATDIM")
    product = _product_with_category(admin_client, category["id"])
    _put_default(
        ledger_session, "product_category", uuid.UUID(category["id"]), dimension, values["A"]
    )

    service = DimensionResolutionService(ledger_session)
    assert service.master_default_value_id(dimension.id, product_id=uuid.UUID(product["id"])) == (
        values["A"].id,
        "product_category",
    )

    resolved = service.resolve(
        DimensionResolutionContext(dimension_id=dimension.id, product_id=uuid.UUID(product["id"]))
    )
    assert (resolved.value_id, resolved.source, resolved.master_owner_type) == (
        values["A"].id,
        "MASTER",
        "product_category",
    )


def test_DIM_04_product_own_default_beats_category_default(
    admin_client: TestClient, ledger_session: Session
) -> None:
    dimension, values = _dimension(ledger_session)
    category = create_product_category(admin_client, code="CATDIM")
    product = _product_with_category(admin_client, category["id"])
    _put_default(
        ledger_session, "product_category", uuid.UUID(category["id"]), dimension, values["A"]
    )
    _put_default(ledger_session, "product", uuid.UUID(product["id"]), dimension, values["B"])

    assert DimensionResolutionService(ledger_session).master_default_value_id(
        dimension.id, product_id=uuid.UUID(product["id"])
    ) == (values["B"].id, "product")


def test_DIM_04_customer_inherits_group_default_when_customer_has_none(
    admin_client: TestClient, ledger_session: Session
) -> None:
    dimension, values = _dimension(ledger_session)
    group = create_customer_group(admin_client, code="GRPDIM")
    customer = create_customer(admin_client, code="CUS-DIM-001", customer_group_id=group["id"])
    _put_default(ledger_session, "customer_group", uuid.UUID(group["id"]), dimension, values["A"])

    assert DimensionResolutionService(ledger_session).master_default_value_id(
        dimension.id, customer_id=uuid.UUID(customer["id"])
    ) == (values["A"].id, "customer_group")


def test_DIM_04_customer_own_default_beats_group_default(
    admin_client: TestClient, ledger_session: Session
) -> None:
    dimension, values = _dimension(ledger_session)
    group = create_customer_group(admin_client, code="GRPDIM")
    customer = create_customer(admin_client, code="CUS-DIM-001", customer_group_id=group["id"])
    _put_default(ledger_session, "customer_group", uuid.UUID(group["id"]), dimension, values["A"])
    _put_default(ledger_session, "customer", uuid.UUID(customer["id"]), dimension, values["B"])

    assert DimensionResolutionService(ledger_session).master_default_value_id(
        dimension.id, customer_id=uuid.UUID(customer["id"])
    ) == (values["B"].id, "customer")


def test_DIM_04_supplier_and_warehouse_defaults_are_own_only(
    admin_client: TestClient, ledger_session: Session
) -> None:
    dimension, values = _dimension(ledger_session)
    supplier = create_supplier(admin_client, code="SUP-DIM-001")
    warehouse = create_warehouse(admin_client, code="WH-DIM")
    _put_default(ledger_session, "supplier", uuid.UUID(supplier["id"]), dimension, values["A"])
    _put_default(ledger_session, "warehouse", uuid.UUID(warehouse["id"]), dimension, values["B"])

    service = DimensionResolutionService(ledger_session)
    # No supplier-group master exists, so a supplier resolves own-only.
    assert service.master_default_value_id(dimension.id, supplier_id=uuid.UUID(supplier["id"])) == (
        values["A"].id,
        "supplier",
    )
    assert service.master_default_value_id(
        dimension.id, warehouse_id=uuid.UUID(warehouse["id"])
    ) == (values["B"].id, "warehouse")


def test_DIM_04_master_default_value_id_returns_none_when_no_defaults_anywhere(
    admin_client: TestClient, ledger_session: Session
) -> None:
    dimension, _values = _dimension(ledger_session)
    category = create_product_category(admin_client, code="CATDIM")
    group = create_customer_group(admin_client, code="GRPDIM")
    product = _product_with_category(admin_client, category["id"])
    customer = create_customer(admin_client, code="CUS-DIM-001", customer_group_id=group["id"])
    supplier = create_supplier(admin_client, code="SUP-DIM-001")
    warehouse = create_warehouse(admin_client, code="WH-DIM")

    service = DimensionResolutionService(ledger_session)
    assert service.master_default_value_id(dimension.id) == (None, None)
    assert service.master_default_value_id(
        dimension.id,
        product_id=uuid.UUID(product["id"]),
        customer_id=uuid.UUID(customer["id"]),
        supplier_id=uuid.UUID(supplier["id"]),
        warehouse_id=uuid.UUID(warehouse["id"]),
    ) == (None, None)


def test_DIM_04_master_default_precedence_product_before_customer(
    admin_client: TestClient, ledger_session: Session
) -> None:
    dimension, values = _dimension(ledger_session)
    category = create_product_category(admin_client, code="CATDIM")
    group = create_customer_group(admin_client, code="GRPDIM")
    product = _product_with_category(admin_client, category["id"])
    customer = create_customer(admin_client, code="CUS-DIM-001", customer_group_id=group["id"])
    supplier = create_supplier(admin_client, code="SUP-DIM-001")
    _put_default(ledger_session, "customer", uuid.UUID(customer["id"]), dimension, values["B"])
    _put_default(ledger_session, "supplier", uuid.UUID(supplier["id"]), dimension, values["A"])

    # Product and its category carry no default, so the walk reaches the
    # customer before the supplier.
    assert DimensionResolutionService(ledger_session).master_default_value_id(
        dimension.id,
        product_id=uuid.UUID(product["id"]),
        customer_id=uuid.UUID(customer["id"]),
        supplier_id=uuid.UUID(supplier["id"]),
    ) == (values["B"].id, "customer")


def test_DIM_04_master_default_value_id_unknown_owner_is_not_found(
    ledger_session: Session,
) -> None:
    dimension, _values = _dimension(ledger_session)
    service = DimensionResolutionService(ledger_session)

    with pytest.raises(NotFoundError):
        service.master_default_value_id(dimension.id, product_id=uuid.uuid4())
    with pytest.raises(NotFoundError):
        service.master_default_value_id(dimension.id, customer_id=uuid.uuid4())
    with pytest.raises(NotFoundError):
        service.master_default_value_id(dimension.id, supplier_id=uuid.uuid4())
    with pytest.raises(NotFoundError):
        service.master_default_value_id(dimension.id, warehouse_id=uuid.uuid4())


def test_DIM_04_resolve_endpoint_inherits_category_default_from_product_only(
    admin_client: TestClient, ledger_session: Session
) -> None:
    dimension, values = _dimension(ledger_session)
    category = create_product_category(admin_client, code="CATDIM")
    product = _product_with_category(admin_client, category["id"])
    _put_default(
        ledger_session, "product_category", uuid.UUID(category["id"]), dimension, values["A"]
    )

    inherited = admin_client.post(
        "/api/v1/dimensions/resolve",
        json={"dimension_id": str(dimension.id), "product_id": product["id"]},
        headers=idempotency_headers(),
    )
    assert inherited.status_code == 200, inherited.text
    assert inherited.json() == {
        "value_id": str(values["A"].id),
        "value_code": "A",
        "source": "MASTER",
        "master_owner_type": "product_category",
    }

    # An explicit master_value_id always beats enrichment from owner context.
    explicit_master = admin_client.post(
        "/api/v1/dimensions/resolve",
        json={
            "dimension_id": str(dimension.id),
            "product_id": product["id"],
            "master_value_id": str(values["B"].id),
        },
        headers=idempotency_headers(),
    )
    assert explicit_master.status_code == 200, explicit_master.text
    assert explicit_master.json() == {
        "value_id": str(values["B"].id),
        "value_code": "B",
        "source": "MASTER",
        "master_owner_type": None,
    }


# ---------------------------------------------------------------------------
# Migration 0022 round trip
# ---------------------------------------------------------------------------


def test_0022_migration_reversibility(test_database_url: str, platform_engine: Engine) -> None:
    """0022 creates the dimension tables at head and drops them at 0021."""

    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, text

    _ = platform_engine  # ensure the suite DB exists before raw alembic runs
    backend_dir = Path(__file__).resolve().parents[3]
    config = Config(str(backend_dir / "alembic.ini"))
    config.set_main_option("script_location", str(backend_dir / "alembic"))
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    from app.core.config import get_settings

    get_settings.cache_clear()
    engine = create_engine(test_database_url)

    def table_count(name: str) -> int:
        with engine.connect() as connection:
            return int(
                connection.execute(
                    text("SELECT count(*) FROM information_schema.tables WHERE table_name = :name"),
                    {"name": name},
                ).scalar_one()
            )

    try:
        command.downgrade(config, "20261209_0021")
        for table in (
            "dimension",
            "dimension_value",
            "journal_line_dimension",
            "dimension_default",
        ):
            assert table_count(table) == 0, table

        command.upgrade(config, "head")
        for table in (
            "dimension",
            "dimension_value",
            "journal_line_dimension",
            "dimension_default",
        ):
            assert table_count(table) == 1, table

        command.downgrade(config, "20261209_0021")
        for table in (
            "dimension",
            "dimension_value",
            "journal_line_dimension",
            "dimension_default",
        ):
            assert table_count(table) == 0, table
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
