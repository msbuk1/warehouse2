"""Conversation persistence tests (feature 48 slice 2b3; AST-08, AST-12, X-10).

Every case names its governing rule. No provider is involved: conversations
are created as fixture rows and the endpoints only read, page and delete
them. The scripted world from the slice-1 conftest supplies the app; its
teardown clears the conversation rows these tests make.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import Engine, select, update
from sqlalchemy.orm import Session, sessionmaker

from app.domains.assistant.conversations import (
    KEEP_CONVERSATIONS_PER_USER,
    purge_for_retention,
)
from app.domains.assistant.models import AssistantConversation, AssistantMessage
from app.domains.identity.models import AppUser
from app.domains.platform.models import AuditEvent, IdempotencyKey
from app.tests.assistant.conftest import WorldFactory, assistant_settings
from app.tests.identity.conftest import ADMIN_LOGIN, ADMIN_PASSWORD, create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers

CONVERSATIONS_PATH = "/api/v1/assistant/conversations"
SECRET_CONTENT = "SECRET-PII-VALUE-units-42"


def _create_conversation(
    factory: sessionmaker[Session],
    owner_id: uuid.UUID,
    *,
    age: timedelta = timedelta(0),
    title: str | None = None,
) -> uuid.UUID:
    """Insert one conversation, backdating ``created_at`` when asked."""

    with factory() as session:
        conversation = AssistantConversation(owner_user_id=owner_id, title=title)
        session.add(conversation)
        session.commit()
        conversation_id = conversation.id
        if age:
            stamp = datetime.now(UTC) - age
            session.execute(
                update(AssistantConversation)
                .where(AssistantConversation.id == conversation_id)
                .values(created_at=stamp)
            )
            session.commit()
    return conversation_id


def _add_message(
    factory: sessionmaker[Session],
    conversation_id: uuid.UUID,
    *,
    role: str = "user",
    content: str = "hello",
    age: timedelta = timedelta(0),
    tool_call_id: str | None = None,
) -> uuid.UUID:
    """Insert one transcript row, backdating ``created_at`` when asked."""

    with factory() as session:
        message = AssistantMessage(
            conversation_id=conversation_id,
            turn_id=uuid.uuid4(),
            role=role,
            content=content,
            tool_call_id=tool_call_id,
        )
        session.add(message)
        session.commit()
        message_id = message.id
        if age:
            session.execute(
                update(AssistantMessage)
                .where(AssistantMessage.id == message_id)
                .values(created_at=datetime.now(UTC) - age)
            )
            session.commit()
    return message_id


def _conversation_ids(factory: sessionmaker[Session], owner_id: uuid.UUID) -> list[uuid.UUID]:
    with factory() as session:
        rows = session.execute(
            select(AssistantConversation.id)
            .where(AssistantConversation.owner_user_id == owner_id)
            .order_by(AssistantConversation.created_at.desc(), AssistantConversation.id.desc())
        ).scalars()
        return list(rows)


def _audit_rows(session: Session, action: str) -> list[AuditEvent]:
    return list(
        session.execute(select(AuditEvent).where(AuditEvent.action == action)).scalars().all()
    )


def _owner_id(factory: sessionmaker[Session], login: str) -> uuid.UUID:
    """The user id that owns fixtures created for ``login``."""

    with factory() as session:
        return session.execute(select(AppUser.id).where(AppUser.login == login)).scalar_one()


# ---------------------------------------------------------------------------
# Reads: ownership, cursor paging, permissions
# ---------------------------------------------------------------------------


def test_AST_08_conversation_reads_are_owner_scoped(
    make_world: WorldFactory,
    assistant_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(
        assistant_session,
        login="ast-other",
        password="password-123456",
        permission_codes=["assistant:use"],
    )
    owner_world = make_world()
    sign_in(owner_world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    owner_id = _owner_id(owner_world.factory, ADMIN_LOGIN)
    conversation_id = _create_conversation(owner_world.factory, owner_id)
    _add_message(owner_world.factory, conversation_id, content=SECRET_CONTENT)

    other_world = make_world()
    sign_in(other_world.client, platform_engine, "ast-other", "password-123456")

    listing = other_world.client.get(CONVERSATIONS_PATH)
    assert listing.status_code == 200, listing.text
    assert listing.json() == {"data": [], "next_cursor": None}

    detail = other_world.client.get(f"{CONVERSATIONS_PATH}/{conversation_id}")
    assert detail.status_code == 404
    messages = other_world.client.get(f"{CONVERSATIONS_PATH}/{conversation_id}/messages")
    assert messages.status_code == 404
    deleted = other_world.client.delete(
        f"{CONVERSATIONS_PATH}/{conversation_id}", headers=idempotency_headers()
    )
    assert deleted.status_code == 404

    # The owner still sees both rows.
    owned = owner_world.client.get(f"{CONVERSATIONS_PATH}/{conversation_id}")
    assert owned.status_code == 200, owned.text
    assert owned.json()["id"] == str(conversation_id)


def test_conversation_list_pages_with_an_opaque_cursor(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world()
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    owner = _owner_id(world.factory, ADMIN_LOGIN)
    created = [
        _create_conversation(world.factory, owner, age=timedelta(minutes=index))
        for index in range(25)
    ]

    first = world.client.get(CONVERSATIONS_PATH)
    assert first.status_code == 200, first.text
    first_body: dict[str, Any] = first.json()
    assert len(first_body["data"]) == 20
    assert first_body["next_cursor"] is not None
    # Newest first: the un-aged conversation leads the first page.
    assert first_body["data"][0]["id"] == str(created[0])

    second = world.client.get(CONVERSATIONS_PATH, params={"cursor": first_body["next_cursor"]})
    assert second.status_code == 200, second.text
    second_body: dict[str, Any] = second.json()
    assert len(second_body["data"]) == 5
    assert second_body["next_cursor"] is None
    first_ids = {row["id"] for row in first_body["data"]}
    second_ids = {row["id"] for row in second_body["data"]}
    assert first_ids.isdisjoint(second_ids)
    assert first_ids | second_ids == {str(identifier) for identifier in created}


def test_a_malformed_cursor_is_rejected_not_crashed(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world()
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)

    response = world.client.get(CONVERSATIONS_PATH, params={"cursor": "not-a-cursor"})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "unprocessable"


def test_message_pages_are_latest_first_and_capped_at_fifty(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world()
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    conversation_id = _create_conversation(world.factory, _owner_id(world.factory, ADMIN_LOGIN))
    for index in range(60):
        _add_message(
            world.factory,
            conversation_id,
            content=f"message-{index}",
            age=timedelta(seconds=index),
        )

    first = world.client.get(f"{CONVERSATIONS_PATH}/{conversation_id}/messages")
    assert first.status_code == 200, first.text
    first_body: dict[str, Any] = first.json()
    assert len(first_body["data"]) == 50
    assert first_body["next_cursor"] is not None
    assert first_body["data"][0]["content"] == "message-0"
    assert {row["role"] for row in first_body["data"]} == {"user"}

    second = world.client.get(
        f"{CONVERSATIONS_PATH}/{conversation_id}/messages",
        params={"cursor": first_body["next_cursor"]},
    )
    assert second.status_code == 200, second.text
    second_body: dict[str, Any] = second.json()
    assert len(second_body["data"]) == 10
    assert second_body["next_cursor"] is None
    assert second_body["data"][-1]["content"] == "message-59"

    oversize = world.client.get(
        f"{CONVERSATIONS_PATH}/{conversation_id}/messages", params={"limit": 51}
    )
    assert oversize.status_code == 422


def test_conversation_endpoints_require_assistant_use(
    make_world: WorldFactory,
    assistant_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(
        assistant_session,
        login="ast-plain-reader",
        password="password-123456",
        permission_codes=["dashboard:view"],
    )
    world = make_world()
    sign_in(world.client, platform_engine, "ast-plain-reader", "password-123456")

    responses = [
        world.client.get(CONVERSATIONS_PATH),
        world.client.get(f"{CONVERSATIONS_PATH}/{uuid.uuid4()}"),
        world.client.get(f"{CONVERSATIONS_PATH}/{uuid.uuid4()}/messages"),
        world.client.delete(f"{CONVERSATIONS_PATH}/{uuid.uuid4()}", headers=idempotency_headers()),
    ]
    for response in responses:
        assert response.status_code == 403
        body: dict[str, Any] = response.json()
        assert body["error"]["code"] == "forbidden"
        assert body["error"]["details"]["required_scope"] == "assistant:use"


# ---------------------------------------------------------------------------
# Deletion: hard delete, metadata-only audit, X-10
# ---------------------------------------------------------------------------


def test_AST_08_delete_hard_deletes_messages_and_keeps_metadata_only_audit(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world()
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    conversation_id = _create_conversation(world.factory, _owner_id(world.factory, ADMIN_LOGIN))
    _add_message(world.factory, conversation_id, content=SECRET_CONTENT)
    _add_message(
        world.factory,
        conversation_id,
        role="assistant",
        content=SECRET_CONTENT,
        age=timedelta(seconds=1),
    )

    response = world.client.delete(
        f"{CONVERSATIONS_PATH}/{conversation_id}", headers=idempotency_headers()
    )
    assert response.status_code == 204, response.text

    with world.factory() as session:
        remaining = session.execute(
            select(AssistantMessage).where(AssistantMessage.conversation_id == conversation_id)
        ).scalars()
        assert list(remaining) == []
        assert session.get(AssistantConversation, conversation_id) is None
        audits = _audit_rows(session, "assistant.conversation_deleted")
        assert len(audits) == 1
        serialised = str(audits[0].after_values)
        assert SECRET_CONTENT not in serialised
        assert audits[0].entity_id == str(conversation_id)
        assert audits[0].actor == ADMIN_LOGIN


def test_X_10_delete_requires_a_key_and_replays_the_original_result(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world()
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    conversation_id = _create_conversation(world.factory, _owner_id(world.factory, ADMIN_LOGIN))
    _add_message(world.factory, conversation_id)

    missing = world.client.delete(f"{CONVERSATIONS_PATH}/{conversation_id}")
    assert missing.status_code == 422
    assert missing.json()["error"]["code"] == "unprocessable"

    key = idempotency_headers()
    first = world.client.delete(f"{CONVERSATIONS_PATH}/{conversation_id}", headers=key)
    assert first.status_code == 204

    # The conversation is gone, so a replay must answer from the stored X-10
    # result rather than 404, and must not write a second audit row.
    replay = world.client.delete(f"{CONVERSATIONS_PATH}/{conversation_id}", headers=key)
    assert replay.status_code == 204
    with world.factory() as session:
        audits = _audit_rows(session, "assistant.conversation_deleted")
        assert len(audits) == 1
        stored = session.execute(
            select(IdempotencyKey).where(IdempotencyKey.key == key["Idempotency-Key"])
        ).scalar_one()
        assert stored.status_code == 204
        assert stored.response_body == {}


# ---------------------------------------------------------------------------
# Retention (AST-08): last 50 per user and age expiry, both limits apply
# ---------------------------------------------------------------------------


def test_AST_08_retention_keeps_the_last_50_conversations_per_user(
    make_world: WorldFactory,
    assistant_session: Session,
    platform_engine: Engine,
) -> None:
    other = create_user(
        assistant_session,
        login="ast-keep",
        password="password-123456",
        permission_codes=["assistant:use"],
    )
    world = make_world()
    owner = _owner_id(world.factory, ADMIN_LOGIN)
    kept = [
        _create_conversation(world.factory, owner, age=timedelta(minutes=index))
        for index in range(KEEP_CONVERSATIONS_PER_USER + 5)
    ]
    other_conversations = [
        _create_conversation(world.factory, other.id, age=timedelta(minutes=index))
        for index in range(3)
    ]

    with world.factory() as session:
        purged = purge_for_retention(session, retention_days=0, now=datetime.now(UTC))
        session.commit()

    assert purged == 5
    surviving = _conversation_ids(world.factory, owner)
    assert len(surviving) == KEEP_CONVERSATIONS_PER_USER
    # The newest 50 survive; the five oldest are gone.
    assert set(surviving) == set(kept[:KEEP_CONVERSATIONS_PER_USER])
    # Another owner's conversations are untouched by this owner's purge.
    assert set(_conversation_ids(world.factory, other.id)) == set(other_conversations)


def test_AST_08_retention_age_expiry_and_the_zero_disables_rule(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world()
    owner = _owner_id(world.factory, ADMIN_LOGIN)
    stale = _create_conversation(world.factory, owner, age=timedelta(days=100))
    fresh = _create_conversation(world.factory, owner, age=timedelta(days=10))

    with world.factory() as session:
        # ``0`` disables the age limit: nothing is purged.
        assert purge_for_retention(session, retention_days=0, now=datetime.now(UTC)) == 0
        session.commit()
        assert purge_for_retention(session, retention_days=90, now=datetime.now(UTC)) == 1
        session.commit()

    surviving = _conversation_ids(world.factory, owner)
    assert stale not in surviving
    assert fresh in surviving


def test_AST_08_retention_applies_the_age_and_last_50_limits_together(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    """Both AST-08 limits apply at once and one conversation is purged once."""

    world = make_world()
    owner = _owner_id(world.factory, ADMIN_LOGIN)
    recent = [
        _create_conversation(world.factory, owner, age=timedelta(minutes=index))
        for index in range(KEEP_CONVERSATIONS_PER_USER)
    ]
    # The five oldest are both past the age limit and outside the last 50, so
    # the two rules select the same rows and nothing is counted twice.
    surplus = [
        _create_conversation(world.factory, owner, age=timedelta(days=100 + index))
        for index in range(5)
    ]

    with world.factory() as session:
        purged = purge_for_retention(session, retention_days=90, now=datetime.now(UTC))
        session.commit()

    assert purged == 5
    surviving = _conversation_ids(world.factory, owner)
    assert set(surviving) == set(recent)
    assert set(surviving).isdisjoint(surplus)


def test_AST_08_retention_purge_audit_carries_metadata_only(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    world = make_world()
    owner = _owner_id(world.factory, ADMIN_LOGIN)
    conversation_id = _create_conversation(world.factory, owner, age=timedelta(days=400))
    _add_message(world.factory, conversation_id, content=SECRET_CONTENT)

    with world.factory() as session:
        assert purge_for_retention(session, retention_days=90, now=datetime.now(UTC)) == 1
        session.commit()
        audits = _audit_rows(session, "assistant.conversation_purged")
        assert len(audits) == 1
        assert audits[0].actor == "system"
        assert audits[0].after_values is not None
        assert audits[0].after_values["reason"] == "retention_age"
        assert audits[0].after_values["message_count"] == 1
        assert SECRET_CONTENT not in str(audits[0].after_values)
        assert session.get(AssistantConversation, conversation_id) is None


def test_worker_sweep_purges_conversations_past_retention(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    from app.worker import _sweep_assistant_conversations

    world = make_world()
    owner = _owner_id(world.factory, ADMIN_LOGIN)
    stale = _create_conversation(world.factory, owner, age=timedelta(days=400))
    fresh = _create_conversation(world.factory, owner, age=timedelta(days=1))

    purged = _sweep_assistant_conversations(world.factory, settings=assistant_settings())

    assert purged == 1
    surviving = _conversation_ids(world.factory, owner)
    assert stale not in surviving
    assert fresh in surviving


def test_disabled_assistant_still_enforces_retention(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    """Retention is configuration-independent of whether the feature is on."""

    from app.worker import _sweep_assistant_conversations

    disabled = assistant_settings(assistant_enabled=False)
    world = make_world(settings=disabled)
    owner = _owner_id(world.factory, ADMIN_LOGIN)
    stale = _create_conversation(world.factory, owner, age=timedelta(days=400))
    _add_message(world.factory, stale, content=SECRET_CONTENT)

    purged = _sweep_assistant_conversations(world.factory, settings=disabled)

    assert purged == 1
    assert stale not in _conversation_ids(world.factory, owner)
