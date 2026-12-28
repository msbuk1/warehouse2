"""Feature 18 (P2I-01): range forecast entry splitting a total over periods."""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient

from app.tests.masterdata_helpers import idempotency_headers
from app.tests.planning.helpers import (
    add_months,
    dec,
    ea_uom,
    forecast_payload,
    make_product_warehouse,
    monday_of,
    month_start,
    post_forecast_ok,
    post_forecast_response,
)


def range_payload(
    *,
    product_id: str,
    warehouse_id: str,
    period_start: date,
    period_stop: date,
    quantity: str = "10",
    period_type: str = "MONTH",
    confidence: int | None = None,
    source: str = "MANUAL",
) -> dict[str, Any]:
    payload = forecast_payload(
        product_id=product_id,
        warehouse_id=warehouse_id,
        period_start=period_start,
        quantity=quantity,
        period_type=period_type,
        confidence=confidence,
        source=source,
    )
    payload["period_stop"] = period_stop.isoformat()
    return payload


def post_range_response(client: TestClient, payload: dict[str, Any]) -> Any:
    return client.post(
        "/api/v1/planning/forecasts/range",
        json=payload,
        headers=idempotency_headers(),
    )


def post_range_ok(client: TestClient, payload: dict[str, Any]) -> dict[str, Any]:
    response = post_range_response(client, payload)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def total_quantity(forecasts: list[dict[str, Any]]) -> Decimal:
    return sum((Decimal(str(row["quantity"])) for row in forecasts), Decimal("0"))


def test_P2I_01_range_twelve_month_total_splits_evenly(admin_client: TestClient) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-RNG-EVEN", code="WH-RNG-EVEN"
    )
    start = month_start()
    stop = add_months(start, 11)

    body = post_range_ok(
        admin_client,
        range_payload(
            product_id=product["id"],
            warehouse_id=warehouse["id"],
            period_start=start,
            period_stop=stop,
            quantity="1200",
            confidence=80,
        ),
    )

    assert body["periods"] == 12
    assert body["created"] == 12
    assert body["updated"] == 0
    assert body["unchanged"] == 0
    assert [row["period_start"] for row in body["forecasts"]] == [
        add_months(start, offset).isoformat() for offset in range(12)
    ]
    assert [dec(row["quantity"]) for row in body["forecasts"]] == [Decimal("100")] * 12
    assert all(row["confidence"] == 80 for row in body["forecasts"])
    assert all(row["source"] == "MANUAL" for row in body["forecasts"])
    assert total_quantity(body["forecasts"]) == Decimal("1200")

    listed = admin_client.get("/api/v1/planning/forecasts", params={"product_id": product["id"]})
    assert listed.status_code == 200, listed.text
    assert listed.json()["pagination"]["total"] == 12


def test_P2I_01_range_weekly_periods_split(admin_client: TestClient) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-RNG-WEEK", code="WH-RNG-WEEK"
    )
    start = monday_of()
    stop = start + timedelta(days=21)

    body = post_range_ok(
        admin_client,
        range_payload(
            product_id=product["id"],
            warehouse_id=warehouse["id"],
            period_type="WEEK",
            period_start=start,
            period_stop=stop,
            quantity="400",
            source="PROMOTIONAL",
        ),
    )

    assert body["periods"] == 4
    assert body["created"] == 4
    assert body["updated"] == 0
    assert body["unchanged"] == 0
    assert [row["period_start"] for row in body["forecasts"]] == [
        (start + timedelta(days=7 * offset)).isoformat() for offset in range(4)
    ]
    assert [dec(row["quantity"]) for row in body["forecasts"]] == [Decimal("100")] * 4
    assert all(row["period_type"] == "WEEK" for row in body["forecasts"])
    assert all(row["source"] == "PROMOTIONAL" for row in body["forecasts"])
    assert total_quantity(body["forecasts"]) == Decimal("400")


def test_P2I_01_range_uneven_total_keeps_exact_sum_with_remainder_in_final_period(
    admin_client: TestClient,
) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-RNG-ODD", code="WH-RNG-ODD"
    )
    start = month_start()
    stop = add_months(start, 11)

    body = post_range_ok(
        admin_client,
        range_payload(
            product_id=product["id"],
            warehouse_id=warehouse["id"],
            period_start=start,
            period_stop=stop,
            quantity="100",
        ),
    )

    assert body["periods"] == 12
    quantities = [dec(row["quantity"]) for row in body["forecasts"]]
    # 100 / 12 floors to 8 (EA precision 0); the final row absorbs 12.
    assert quantities[:-1] == [Decimal("8")] * 11
    assert quantities[-1] == Decimal("12")
    assert total_quantity(body["forecasts"]) == Decimal("100")


def test_P2I_01_range_misaligned_start_or_stop_refused(admin_client: TestClient) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-RNG-ALIGN", code="WH-RNG-ALIGN"
    )
    month = month_start()
    monday = monday_of()
    base = range_payload(
        product_id=product["id"],
        warehouse_id=warehouse["id"],
        period_start=month,
        period_stop=add_months(month, 2),
        quantity="30",
    )
    cases: list[tuple[dict[str, Any], str]] = [
        (
            {**base, "period_start": (month + timedelta(days=10)).isoformat()},
            "period_start",
        ),
        (
            {**base, "period_stop": (add_months(month, 2) + timedelta(days=1)).isoformat()},
            "period_stop",
        ),
        (
            {
                **base,
                "period_type": "WEEK",
                "period_start": (monday + timedelta(days=1)).isoformat(),
                "period_stop": (monday + timedelta(days=14)).isoformat(),
            },
            "period_start",
        ),
        (
            {
                **base,
                "period_type": "WEEK",
                "period_start": monday.isoformat(),
                "period_stop": (monday + timedelta(days=8)).isoformat(),
            },
            "period_stop",
        ),
    ]
    for payload, field in cases:
        response = post_range_response(admin_client, payload)
        assert response.status_code == 422, (payload, response.text)
        assert response.json()["error"]["details"]["field"] == field, response.text

    listed = admin_client.get("/api/v1/planning/forecasts", params={"product_id": product["id"]})
    assert listed.json()["pagination"]["total"] == 0


def test_P2I_01_range_stop_before_start_refused(admin_client: TestClient) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-RNG-ORDER", code="WH-RNG-ORDER"
    )
    start = month_start()

    response = post_range_response(
        admin_client,
        range_payload(
            product_id=product["id"],
            warehouse_id=warehouse["id"],
            period_start=start,
            period_stop=add_months(start, -1),
            quantity="12",
        ),
    )

    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert error["details"]["field"] == "period_stop"
    assert "stop date must not be before the start date" in error["message"]

    listed = admin_client.get("/api/v1/planning/forecasts", params={"product_id": product["id"]})
    assert listed.json()["pagination"]["total"] == 0


def test_P2I_01_range_single_period_matches_today_single_upsert(
    admin_client: TestClient,
) -> None:
    uom = ea_uom(admin_client)
    single_product, single_warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-RNG-SGL-1", code="WH-RNG-SGL-1"
    )
    range_product, range_warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-RNG-SGL-2", code="WH-RNG-SGL-2"
    )
    start = month_start()

    single_response = post_forecast_response(
        admin_client,
        forecast_payload(
            product_id=single_product["id"],
            warehouse_id=single_warehouse["id"],
            period_start=start,
            quantity="50",
            confidence=70,
            source="STATISTICAL",
        ),
    )
    assert single_response.status_code == 201, single_response.text
    single_row = single_response.json()

    range_body = post_range_ok(
        admin_client,
        range_payload(
            product_id=range_product["id"],
            warehouse_id=range_warehouse["id"],
            period_start=start,
            period_stop=start,
            quantity="50",
            confidence=70,
            source="STATISTICAL",
        ),
    )
    assert range_body["periods"] == 1
    assert range_body["created"] == 1
    assert range_body["updated"] == 0
    assert range_body["unchanged"] == 0
    range_row = range_body["forecasts"][0]
    for field in (
        "period_type",
        "period_start",
        "quantity",
        "confidence",
        "source",
        "version",
        "created_by",
        "updated_by",
    ):
        assert range_row[field] == single_row[field], field
    assert range_row["product_id"] == range_product["id"]

    replayed = post_forecast_ok(
        admin_client,
        forecast_payload(
            product_id=range_product["id"],
            warehouse_id=range_warehouse["id"],
            period_start=start,
            quantity="50",
            confidence=70,
            source="STATISTICAL",
        ),
    )
    assert replayed["id"] == range_row["id"]
    assert replayed["version"] == 1

    changed_single = post_forecast_ok(
        admin_client,
        forecast_payload(
            product_id=range_product["id"],
            warehouse_id=range_warehouse["id"],
            period_start=start,
            quantity="75",
            confidence=70,
            source="STATISTICAL",
        ),
    )
    assert changed_single["id"] == range_row["id"]
    assert changed_single["version"] == 2

    unchanged_range = post_range_ok(
        admin_client,
        range_payload(
            product_id=range_product["id"],
            warehouse_id=range_warehouse["id"],
            period_start=start,
            period_stop=start,
            quantity="75",
            confidence=70,
            source="STATISTICAL",
        ),
    )
    assert unchanged_range["updated"] == 0
    assert unchanged_range["unchanged"] == 1
    assert unchanged_range["forecasts"][0]["id"] == range_row["id"]
    assert unchanged_range["forecasts"][0]["version"] == 2

    updated_range = post_range_ok(
        admin_client,
        range_payload(
            product_id=range_product["id"],
            warehouse_id=range_warehouse["id"],
            period_start=start,
            period_stop=start,
            quantity="90",
            confidence=70,
            source="STATISTICAL",
        ),
    )
    assert updated_range["created"] == 0
    assert updated_range["updated"] == 1
    assert updated_range["forecasts"][0]["id"] == range_row["id"]
    assert updated_range["forecasts"][0]["version"] == 3


def test_P2I_01_range_rerun_upserts_instead_of_duplicating(admin_client: TestClient) -> None:
    uom = ea_uom(admin_client)
    product, warehouse = make_product_warehouse(
        admin_client, uom_id=uom["id"], sku="SKU-RNG-RERUN", code="WH-RNG-RERUN"
    )
    start = month_start()
    stop = add_months(start, 11)
    payload = range_payload(
        product_id=product["id"],
        warehouse_id=warehouse["id"],
        period_start=start,
        period_stop=stop,
        quantity="1200",
        confidence=60,
    )

    first = post_range_ok(admin_client, payload)
    assert first["periods"] == 12
    assert first["created"] == 12
    assert first["updated"] == 0
    assert first["unchanged"] == 0
    ids = [row["id"] for row in first["forecasts"]]

    second = post_range_ok(admin_client, payload)
    assert second["periods"] == 12
    assert second["created"] == 0
    assert second["updated"] == 0
    assert second["unchanged"] == 12
    assert [row["id"] for row in second["forecasts"]] == ids
    assert all(row["version"] == 1 for row in second["forecasts"])

    listed = admin_client.get("/api/v1/planning/forecasts", params={"product_id": product["id"]})
    assert listed.json()["pagination"]["total"] == 12

    changed = post_range_ok(admin_client, {**payload, "quantity": "2400"})
    assert changed["created"] == 0
    assert changed["updated"] == 12
    assert changed["unchanged"] == 0
    assert [row["id"] for row in changed["forecasts"]] == ids
    assert all(row["version"] == 2 for row in changed["forecasts"])
    assert [dec(row["quantity"]) for row in changed["forecasts"]] == [Decimal("200")] * 12

    listed_after = admin_client.get(
        "/api/v1/planning/forecasts", params={"product_id": product["id"]}
    )
    assert listed_after.json()["pagination"]["total"] == 12
