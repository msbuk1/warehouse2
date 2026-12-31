"""Custom labels, languages and the user's language (feature 38, UI-04 to UI-07)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.domains.labels import catalogue, service
from app.domains.labels.catalogue import Label
from app.domains.platform.models import AuditEvent
from app.tests.identity.conftest import create_role, create_user, sign_in
from app.tests.identity.conftest import identity_client as identity_client
from app.tests.identity.conftest import identity_session as identity_session
from app.tests.identity.conftest import seeded_identity as seeded_identity

PASSWORD = "password-123456"
SAVE = "test.save"
LINES = "test.lines"
LONG_KEY = "test." + "long-" * 20 + "key"
LABELS = {
    SAVE: Label(SAVE, "Save", "button", ("src/a.tsx",)),
    LINES: Label(LINES, "{count} lines on {document}", "text", ("src/b.tsx",)),
}


@pytest.fixture(autouse=True)
def labels(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(service, "built_in_labels", lambda: LABELS)


def add_language(client: TestClient, code: str = "fr", name: str = "Français") -> None:
    response = client.post(
        "/api/v1/labels/languages",
        json={"code": code, "name": name},
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert response.status_code == 201, response.text


def put(client: TestClient, key: str, language: str, value: str, version: int | None = None) -> Any:
    headers = {} if version is None else {"If-Match": f'"{version}"'}
    return client.put(
        f"/api/v1/labels/{key}/texts/{language}", json={"text": value}, headers=headers
    )


def shown(client: TestClient, language: str, key: str = SAVE) -> str:
    body = client.get(f"/api/v1/labels/text/{language}").json()
    return str(body["texts"].get(key, LABELS[key].english))


def test_UI_04_label_text_is_resolved_in_order(
    manager: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_language(manager)
    assert shown(manager, "fr") == "Save"

    assert put(manager, SAVE, "en", "Keep").status_code == 200
    assert shown(manager, "en") == "Keep"
    assert shown(manager, "fr") == "Keep"

    monkeypatch.setattr(
        service, "built_in_translation", lambda code: {SAVE: "Sauver"} if code == "fr" else {}
    )
    assert shown(manager, "fr") == "Sauver"

    assert put(manager, SAVE, "fr", "Enregistrer").status_code == 200
    assert shown(manager, "fr") == "Enregistrer"
    assert shown(manager, "en") == "Keep"


def test_UI_04_unknown_or_switched_off_language_shows_english(manager: TestClient) -> None:
    add_language(manager)
    put(manager, SAVE, "fr", "Enregistrer")
    assert manager.get("/api/v1/labels/text/xx").json() == {"language": "en", "texts": {}}

    off = manager.patch(
        "/api/v1/labels/languages/fr", json={"is_active": False}, headers={"If-Match": '"1"'}
    )
    assert off.status_code == 200, off.text
    assert manager.get("/api/v1/labels/text/fr").json() == {"language": "en", "texts": {}}

    english = manager.patch(
        "/api/v1/labels/languages/en", json={"is_active": False}, headers={"If-Match": '"1"'}
    )
    assert english.status_code == 409


def test_UI_05_reset_removes_one_language_only(manager: TestClient) -> None:
    add_language(manager)
    put(manager, SAVE, "en", "Keep")
    changed = put(manager, SAVE, "fr", "Enregistrer").json()
    assert changed["is_changed"] is True
    assert changed["default_text"] == "Keep"

    reset = manager.delete(f"/api/v1/labels/{SAVE}/texts/fr", headers={"If-Match": '"1"'})
    assert reset.status_code == 200, reset.text
    assert reset.json()["is_changed"] is False
    assert reset.json()["text"] == "Keep"
    assert shown(manager, "en") == "Keep"


@pytest.mark.parametrize(
    ("value", "message"),
    [
        ("{count} lignes", "Keep {document}."),
        ("{count} lignes, {document}, {other}", "Remove {other}."),
        ("   ", "Enter some text, or use Reset to default."),
        ("{count} {document} " + "x" * 200, "at most 200 characters"),
        ("{count}\n{document}", "single line"),
    ],
)
def test_UI_07_unusable_text_is_refused(manager: TestClient, value: str, message: str) -> None:
    add_language(manager)
    refused = put(manager, LINES, "fr", value)
    assert refused.status_code == 422
    assert message in refused.json()["error"]["message"]
    assert put(manager, LINES, "fr", "{document} : {count} lignes").status_code == 200


def test_changed_english_marks_translations_for_review(
    manager: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_language(manager)
    put(manager, SAVE, "fr", "Enregistrer")

    def listed(state: str) -> list[str]:
        response = manager.get("/api/v1/labels", params={"language": "fr", "state": state})
        return [row["key"] for row in response.json()["data"]]

    assert listed("review") == []
    assert listed("changed") == [SAVE]
    assert listed("untranslated") == [LINES]

    updated = {**LABELS, SAVE: Label(SAVE, "Save now", "button", ())}
    monkeypatch.setattr(service, "built_in_labels", lambda: updated)
    assert listed("review") == [SAVE]
    assert put(manager, SAVE, "fr", "Enregistrer", version=1).json()["needs_review"] is False


def test_labels_search_and_stale_save(manager: TestClient) -> None:
    found = manager.get("/api/v1/labels", params={"search": "DOCUMENT"}).json()
    assert [row["key"] for row in found["data"]] == [LINES]
    assert found["pagination"]["total"] == 1

    assert put(manager, SAVE, "en", "Keep").status_code == 200
    assert put(manager, SAVE, "en", "Store").status_code == 409
    assert put(manager, SAVE, "en", "Store", version=1).json()["version"] == 2
    assert put(manager, "test.unknown", "en", "Store").status_code == 404


@pytest.mark.parametrize("tag", ['W/"1"', '"1-gzip"', 'W/"1-zstd"'])
def test_label_saves_accept_tags_changed_by_a_proxy(manager: TestClient, tag: str) -> None:
    url = f"/api/v1/labels/{SAVE}/texts/en"
    put(manager, SAVE, "en", "Keep")
    saved = manager.put(url, json={"text": "Store"}, headers={"If-Match": tag})
    assert saved.status_code == 200, saved.text
    assert manager.delete(url, headers={"If-Match": tag}).status_code == 409
    current = tag.replace("1", "2")
    assert manager.delete(url, headers={"If-Match": current}).status_code == 200


def test_label_changes_need_permission_and_are_audited(
    manager: TestClient, identity_session: Session, platform_engine: Engine
) -> None:
    put(manager, SAVE, "en", "Keep")
    manager.delete(f"/api/v1/labels/{SAVE}/texts/en", headers={"If-Match": '"1"'})
    events = identity_session.scalars(
        select(AuditEvent)
        .where(AuditEvent.entity_type == "label_text")
        .order_by(AuditEvent.occurred_at)
    ).all()
    assert [event.action for event in events] == ["labels.text_changed", "labels.text_reset"]
    assert events[0].actor == "labeller"
    assert events[1].before_values == {"key": SAVE, "text": "Keep"}

    create_role(identity_session, code="BASIC", permission_codes=["identity:self"])
    create_user(identity_session, login="basic", password=PASSWORD, role_codes=["BASIC"])
    sign_in(manager, platform_engine, "basic", PASSWORD)
    assert manager.get("/api/v1/labels").status_code == 403
    assert manager.get("/api/v1/labels/filters").status_code == 403
    assert put(manager, SAVE, "en", "Keep").status_code == 403
    assert manager.get("/api/v1/labels/languages").status_code == 200


def test_user_language_is_saved_and_must_be_available(manager: TestClient) -> None:
    refused = manager.patch("/api/v1/auth/preferences", json={"language": "fr"})
    assert refused.status_code == 422
    add_language(manager)
    saved = manager.patch("/api/v1/auth/preferences", json={"language": "fr"})
    assert saved.status_code == 200, saved.text
    assert saved.json()["user"]["language"] == "fr"


def test_label_text_is_public_and_not_sent_twice(identity_client: TestClient) -> None:
    first = identity_client.get("/api/v1/labels/text/en")
    assert first.status_code == 200
    again = identity_client.get(
        "/api/v1/labels/text/en", headers={"If-None-Match": first.headers["ETag"]}
    )
    assert again.status_code == 304
    compressed = first.headers["ETag"].removesuffix('"') + '-gzip"'
    changed = identity_client.get("/api/v1/labels/text/en", headers={"If-None-Match": compressed})
    assert changed.status_code == 304


def test_built_in_catalogue_is_usable() -> None:
    catalogue.built_in_labels.cache_clear()
    labels = catalogue.built_in_labels()
    assert labels["layout.sign-out"].english == "Sign out"
    assert labels["code.partially_paid"].english == "Partially paid"
    assert all(label.english.strip() and len(label.key) <= 200 for label in labels.values())


def test_UI_08_labels_are_filtered_by_screen_area_and_type(
    manager: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service, "built_in_labels", catalogue.built_in_labels)
    filters = manager.get("/api/v1/labels/filters").json()
    names = {screen["id"]: screen["name"] for screen in filters["screens"]}
    form = "sales/sales-order-form-page"
    assert names[form] == "Sales order form"
    assert {"code": "purchasing", "name": "Purchasing"} in filters["areas"]
    assert "tooltip" in filters["kinds"]

    def listed(**params: str) -> list[dict[str, Any]]:
        found = manager.get("/api/v1/labels", params={"page_size": "100", **params})
        assert found.status_code == 200, found.text
        rows: list[dict[str, Any]] = found.json()["data"]
        return rows

    page = listed(screen=form)
    assert {row["group"] for row in page} == {"page"}
    order = {"page": 0, "panels": 1, "shared": 2}
    buttons = listed(screen=form, kind="button")
    assert all("button" in row["kind"].split(", ") for row in buttons)
    groups = [order[row["group"]] for row in buttons]
    assert groups == sorted(groups) and set(groups) == {0, 1, 2}
    retry = next(row for row in buttons if row["key"] == "common.action-retry")
    assert retry["group"] == "shared"
    assert retry["screen_count"] > 50 and len(retry["screens"]) == 3
    assert {row["area"] for row in listed(screen=form, area="charges")} == {"charges"}
    assert {row["area"] for row in listed(screen="status-words")} == {"code"}
    assert all(row["area"].startswith("page-") for row in listed(area="page"))
    assert listed(area="sales")[0]["group"] is None

    assert manager.get("/api/v1/labels", params={"screen": "gone"}).status_code == 404


def test_UI_08_every_label_can_be_found_under_a_screen() -> None:
    labels = catalogue.built_in_labels()
    screens = catalogue.built_in_screens()
    assert set().union(*(screen.groups for screen in screens.values())) == set(labels)
    names = [screen.name for screen in screens.values()]
    assert len(names) == len(set(names))


def test_a_label_with_a_long_key_can_be_saved_and_reset(
    manager: TestClient, platform_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    label = Label(LONG_KEY, "Long", "text", ())
    monkeypatch.setattr(service, "built_in_labels", lambda: {LONG_KEY: label})
    assert put(manager, LONG_KEY, "en", "Lengthy").status_code == 200
    reset = manager.delete(f"/api/v1/labels/{LONG_KEY}/texts/en", headers={"If-Match": '"1"'})
    assert reset.status_code == 200, reset.text
    with Session(platform_engine) as session:
        events = session.scalars(
            select(AuditEvent).where(AuditEvent.entity_id == f"en:{LONG_KEY}"[:64])
        ).all()
    assert [event.action for event in events[-2:]] == ["labels.text_changed", "labels.text_reset"]
    assert events[-1].before_values == {"key": LONG_KEY, "text": "Lengthy"}
