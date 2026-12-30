"""Validated page-context tests for the assistant chat (slice 2c; AST-09, AST-12).

Every case is a server-side test over recorded SSE provider fixtures: no live
model and no network. Page context is resolved from the real dedicated test
database through the assistant record registry and the feature-40 inspector,
so the cases prove:

- a visible entity yields a labelled server-derived block after the fixed
  system policy and separate from the user-preference block (AST-09);
- client-supplied name/status keys are rejected (the strict page model forbids
  extras) and the prompt uses the loaded record's values (AST-09);
- an invisible entity, an unsupported entity type, a malformed id and an
  unknown record id are omitted silently and the turn completes normally
  (AST-09);
- location scope is applied through the record's declared location column
  (AST-09);
- page joins the X-10 request fingerprint through the raw body, so the same
  key with a different page is rejected, while an identical replay returns
  the original outcome without re-deriving the page (AST-12).
"""

from __future__ import annotations

import json
import uuid
from dataclasses import replace
from typing import Any

import httpx2
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.assistant import engine
from app.domains.assistant import registry as assistant_registry
from app.domains.assistant.page_context import ResolvedPageContext, resolve_page_context
from app.domains.identity.models import AppUser
from app.tests.assistant.conftest import (
    AssistantWorld,
    WorldFactory,
    request_json,
    sse_response,
    text_frames,
    usage_frames,
)
from app.tests.identity.conftest import (
    ADMIN_LOGIN,
    ADMIN_PASSWORD,
    create_user,
    sign_in,
)
from app.tests.masterdata_helpers import (
    create_customer,
    create_product,
    create_warehouse,
    idempotency_headers,
)
from app.tests.planning.helpers import ea_uom

CHAT_PATH = "/api/v1/assistant/chat"
_PAGE_LABEL = "Current page context"


def _text_reply(text_value: str) -> httpx2.Response:
    return sse_response(*text_frames(text_value), *usage_frames(11, 7))


def _response_frames(response: Any) -> list[tuple[str, dict[str, Any]]]:
    """Parse an SSE response body into ``(event, data)`` pairs."""

    frames: list[tuple[str, dict[str, Any]]] = []
    event: str | None = None
    data_lines: list[str] = []
    for line in response.text.splitlines():
        if line == "":
            if event is not None:
                frames.append((event, json.loads("\n".join(data_lines))))
            event, data_lines = None, []
        elif line.startswith("event:"):
            event = line[len("event:") :].strip()
        elif line.startswith("data:"):
            data_lines.append(line[len("data:") :].lstrip(" "))
    if event is not None:
        frames.append((event, json.loads("\n".join(data_lines))))
    return frames


def _system_content(world: AssistantWorld, index: int = 0) -> str:
    payload = request_json(world.handler.requests[index])
    content: str = payload["messages"][0]["content"]
    return content


def _page_payload(system: str) -> dict[str, Any]:
    """Parse the JSON line that follows the server-derived page-context label."""

    label_index = system.index(_PAGE_LABEL)
    line_end = system.index("\n", label_index)
    block = system[line_end + 1 :].split("\n\n", 1)[0].strip()
    parsed: dict[str, Any] = json.loads(block)
    return parsed


def _make_vat(client: Any, *, code: str = "SAL20") -> dict[str, Any]:
    response = client.post(
        "/api/v1/vat-codes",
        json={
            "code": code,
            "name": f"VAT {code}",
            "category": "standard",
            "applies_to": "SALES",
            "is_active": True,
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    vat: dict[str, Any] = response.json()
    rate = client.post(
        f"/api/v1/vat-codes/{vat['id']}/rates",
        json={"rate_pct": "20.0000"},
        headers=idempotency_headers(),
    )
    assert rate.status_code == 201, rate.text
    return vat


def _create_order(
    client: Any,
    *,
    customer_id: str,
    warehouse_id: str,
    product_id: str,
) -> dict[str, Any]:
    response = client.post(
        "/api/v1/sales-orders",
        json={
            "customer_id": customer_id,
            "warehouse_id": warehouse_id,
            "lines": [{"product_id": product_id, "quantity": "5"}],
        },
        headers=idempotency_headers(),
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


# ---------------------------------------------------------------------------
# AST-09: labelled server-derived page context
# ---------------------------------------------------------------------------


def test_AST_09_valid_page_context_is_a_labelled_server_derived_block(
    make_world: WorldFactory,
    platform_engine: Any,
) -> None:
    world = make_world(outcomes=[_text_reply("That customer is Acme Widgets Ltd.")])
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    customer = create_customer(world.client, code="ACME-01", name="Acme Widgets Ltd")
    with world.factory() as session:
        admin = session.execute(select(AppUser).where(AppUser.login == ADMIN_LOGIN)).scalar_one()
        admin.assistant_context = "Prefer concise answers."
        session.commit()

    response = world.client.post(
        CHAT_PATH,
        json={
            "message": "Tell me about this customer.",
            "page": {"entity_type": "customer", "entity_id": customer["id"]},
        },
        headers=idempotency_headers("page-valid-key"),
    )

    assert response.status_code == 200, response.text
    frames = _response_frames(response)
    assert frames[-1][0] == "message_complete"
    assert len(world.handler.requests) == 1

    system = _system_content(world)
    policy_end = system.index(engine.ASSISTANT_SYSTEM_POLICY) + len(engine.ASSISTANT_SYSTEM_POLICY)
    schema_index = system.index("The only data you may query")
    page_index = system.index(_PAGE_LABEL)
    pref_index = system.index("User preferences")
    assert policy_end <= schema_index < page_index < pref_index
    assert "server-derived" in system[page_index:pref_index]
    assert "cannot grant permissions" in system[page_index:pref_index]
    assert "Prefer concise answers." in system[pref_index:]

    assert _page_payload(system) == {
        "code": "ACME-01",
        "entity_label": "Customer",
        "entity_type": "customer",
        "id": customer["id"],
        "name": "Acme Widgets Ltd",
    }


def test_AST_09_client_supplied_name_and_status_are_rejected_server_derives_them(
    make_world: WorldFactory,
    platform_engine: Any,
) -> None:
    world = make_world(outcomes=[_text_reply("Understood.")])
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    customer = create_customer(world.client, code="ACME-01", name="Acme Widgets Ltd")

    forged = world.client.post(
        CHAT_PATH,
        json={
            "message": "What is on this page?",
            "page": {
                "entity_type": "customer",
                "entity_id": customer["id"],
                "name": "CLIENT-NAME-CANARY",
                "status": "CLIENT-STATUS-CANARY",
            },
        },
        headers=idempotency_headers("page-forged-key"),
    )
    assert forged.status_code == 422
    assert world.handler.requests == []

    valid = world.client.post(
        CHAT_PATH,
        json={
            "message": "What is on this page?",
            "page": {"entity_type": "customer", "entity_id": customer["id"]},
        },
        headers=idempotency_headers("page-derived-key"),
    )
    assert valid.status_code == 200, valid.text
    assert _response_frames(valid)[-1][0] == "message_complete"
    serialised = json.dumps(request_json(world.handler.requests[0]))
    assert "CLIENT-NAME-CANARY" not in serialised
    assert "CLIENT-STATUS-CANARY" not in serialised
    payload = _page_payload(_system_content(world))
    assert payload["name"] == "Acme Widgets Ltd"
    assert payload["code"] == "ACME-01"


def test_AST_09_invisible_entity_and_unknown_pages_are_omitted_silently(
    make_world: WorldFactory,
    assistant_session: Session,
    platform_engine: Any,
) -> None:
    world = make_world(
        outcomes=[
            _text_reply("Answer one."),
            _text_reply("Answer two."),
            _text_reply("Answer three."),
            _text_reply("Answer four."),
        ]
    )
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    customer = create_customer(world.client, code="HID-01", name="Hidden Customer Ltd")
    create_user(
        assistant_session,
        login="ast-page-hidden",
        password="password-123456",
        permission_codes=["assistant:use"],
    )

    sign_in(world.client, platform_engine, "ast-page-hidden", "password-123456")
    invisible = world.client.post(
        CHAT_PATH,
        json={
            "message": "What customer is this?",
            "page": {"entity_type": "customer", "entity_id": customer["id"]},
        },
        headers=idempotency_headers("page-invisible-key"),
    )
    assert invisible.status_code == 200, invisible.text
    assert _response_frames(invisible)[-1][0] == "message_complete"
    invisible_system = _system_content(world, 0)
    assert _PAGE_LABEL not in invisible_system
    for forbidden in ("Hidden Customer Ltd", "HID-01", customer["id"]):
        assert forbidden not in invisible_system

    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    omitted_pages = [
        {"entity_type": "warehouse", "entity_id": str(uuid.uuid4())},
        {"entity_type": "customer", "entity_id": "not-a-uuid"},
        {"entity_type": "customer", "entity_id": str(uuid.uuid4())},
    ]
    for index, page in enumerate(omitted_pages, start=1):
        response = world.client.post(
            CHAT_PATH,
            json={"message": f"Question {index}", "page": page},
            headers=idempotency_headers(f"page-omitted-key-{index}"),
        )
        assert response.status_code == 200, response.text
        frames = _response_frames(response)
        assert frames[-1][0] == "message_complete"
        assert _PAGE_LABEL not in _system_content(world, index)
    assert len(world.handler.requests) == 4


def test_AST_09_location_scope_is_respected_for_page_context(
    make_world: WorldFactory,
    assistant_session: Session,
    platform_engine: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = make_world(outcomes=[_text_reply("Scoped answer."), _text_reply("Allowed answer.")])
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    vat = _make_vat(world.client)
    warehouse_a = create_warehouse(world.client, code="WH-A")
    warehouse_b = create_warehouse(world.client, code="WH-B")
    customer = create_customer(
        world.client,
        code="ACME-01",
        name="Acme Widgets Ltd",
        vat_code_id=vat["id"],
    )
    uom = ea_uom(world.client)
    product = create_product(
        world.client,
        uom_id=uom["id"],
        sku="WID-100",
        description="Blue Widget",
        retail_price="12.50",
        vat_code_id=vat["id"],
    )
    order = _create_order(
        world.client,
        customer_id=customer["id"],
        warehouse_id=warehouse_a["id"],
        product_id=product["id"],
    )
    # No record type declares a location column today (feature 40 question
    # 2). Declare one for this test so the scope check is exercised.
    monkeypatch.setitem(
        assistant_registry.ASSISTANT_RECORDS,
        "sales_order",
        replace(
            assistant_registry.ASSISTANT_RECORDS["sales_order"],
            location_column="warehouse_id",
        ),
    )
    create_user(
        assistant_session,
        login="ast-page-scoped",
        password="password-123456",
        permission_codes=["assistant:use", "sales:order:view"],
        location_scope=[warehouse_b["id"]],
    )

    sign_in(world.client, platform_engine, "ast-page-scoped", "password-123456")
    scoped = world.client.post(
        CHAT_PATH,
        json={
            "message": "What order is this?",
            "page": {"entity_type": "sales_order", "entity_id": order["id"]},
        },
        headers=idempotency_headers("page-scoped-key"),
    )
    assert scoped.status_code == 200, scoped.text
    assert _response_frames(scoped)[-1][0] == "message_complete"
    scoped_system = _system_content(world, 0)
    assert _PAGE_LABEL not in scoped_system
    assert order["document_number"] not in scoped_system

    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    allowed = world.client.post(
        CHAT_PATH,
        json={
            "message": "What order is this?",
            "page": {"entity_type": "sales_order", "entity_id": order["id"]},
        },
        headers=idempotency_headers("page-allowed-key"),
    )
    assert allowed.status_code == 200, allowed.text
    assert _response_frames(allowed)[-1][0] == "message_complete"
    payload = _page_payload(_system_content(world, 1))
    assert payload["entity_type"] == "sales_order"
    assert payload["entity_label"] == "Sales order"
    assert payload["id"] == order["id"]
    assert payload["code"] == order["document_number"]
    assert payload["name"] == order["customer_name"]
    assert payload["status"] == "20"


def test_AST_09_page_context_block_strips_invisible_unicode_and_is_length_capped() -> None:
    hostile = ResolvedPageContext(
        entity_type="customer",
        entity_label="Customer",
        entity_id=str(uuid.uuid4()),
        code="CODE\u200b-1",
        name="Acme\u200bWidgets " + "A" * 300,
        status="S" * 100,
    )

    block = engine.build_page_context_block(hostile)

    assert block.startswith(_PAGE_LABEL)
    assert "\u200b" not in block
    assert "AcmeWidgets" in block
    assert "A" * 121 not in block
    assert "S" * 41 not in block
    assert len(block) < 900


# ---------------------------------------------------------------------------
# AST-12: page joins the request fingerprint; replay does not re-derive
# ---------------------------------------------------------------------------


def test_AST_12_same_key_with_different_page_is_rejected(
    make_world: WorldFactory,
    platform_engine: Any,
) -> None:
    world = make_world(outcomes=[_text_reply("First answer.")])
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    first_customer = create_customer(world.client, code="ACME-01", name="Acme Widgets Ltd")
    second_customer = create_customer(world.client, code="GLOB-01", name="Globex Corporation")
    headers = idempotency_headers("page-fingerprint-key")
    first_payload = {
        "message": "Tell me about this customer.",
        "page": {"entity_type": "customer", "entity_id": first_customer["id"]},
    }

    first = world.client.post(CHAT_PATH, json=first_payload, headers=headers)
    assert first.status_code == 200, first.text
    assert _response_frames(first)[-1][0] == "message_complete"
    assert len(world.handler.requests) == 1

    different_page = world.client.post(
        CHAT_PATH,
        json={
            "message": "Tell me about this customer.",
            "page": {"entity_type": "customer", "entity_id": second_customer["id"]},
        },
        headers=headers,
    )
    assert different_page.status_code == 409
    assert different_page.json()["error"]["code"] == "conflict"

    without_page = world.client.post(
        CHAT_PATH,
        json={"message": "Tell me about this customer."},
        headers=headers,
    )
    assert without_page.status_code == 409
    assert without_page.json()["error"]["code"] == "conflict"

    replay = world.client.post(CHAT_PATH, json=first_payload, headers=headers)
    assert replay.status_code == 200, replay.text
    assert [name for name, _ in _response_frames(replay)] == ["replay", "message_complete"]
    assert len(world.handler.requests) == 1


def test_AST_12_replay_does_not_re_derive_page_context(
    make_world: WorldFactory,
    platform_engine: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = make_world(outcomes=[_text_reply("Original answer.")])
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    customer = create_customer(world.client, code="ACME-01", name="Acme Widgets Ltd")
    calls: list[Any] = []
    real_resolver = resolve_page_context

    def counting_resolver(*args: Any, **kwargs: Any) -> Any:
        calls.append(kwargs.get("page"))
        return real_resolver(*args, **kwargs)

    monkeypatch.setattr("app.domains.assistant.chat_turns.resolve_page_context", counting_resolver)
    headers = idempotency_headers("page-replay-key")
    payload = {
        "message": "What is on this page?",
        "page": {"entity_type": "customer", "entity_id": customer["id"]},
    }

    first = world.client.post(CHAT_PATH, json=payload, headers=headers)
    assert first.status_code == 200, first.text
    assert _response_frames(first)[-1][0] == "message_complete"
    assert len(calls) == 1

    replay = world.client.post(CHAT_PATH, json=payload, headers=headers)
    assert replay.status_code == 200, replay.text
    replay_frames = _response_frames(replay)
    assert [name for name, _ in replay_frames] == ["replay", "message_complete"]
    assert replay_frames[0][1]["answer"] == "Original answer."
    assert len(calls) == 1
    assert len(world.handler.requests) == 1
