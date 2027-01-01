"""Saved assistant preferences reach the next turn (feature 48, AST-09).

The preference is saved through the profile write path
(``PATCH /api/v1/auth/preferences``) as the signed-in user, then a chat turn
proves the saved text arrives in the provider payload as the capped,
labelled user-preference block after the fixed system policy. Before any
preference is saved the block is absent (blank by default).
"""

from __future__ import annotations

import httpx2
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.domains.assistant import engine as assistant_engine
from app.tests.assistant.conftest import (
    WorldFactory,
    request_json,
    sse_response,
    text_frames,
    usage_frames,
)
from app.tests.identity.conftest import create_user, sign_in
from app.tests.masterdata_helpers import idempotency_headers

CHAT_PATH = "/api/v1/assistant/chat"
PREFERENCES_PATH = "/api/v1/auth/preferences"
SESSION_PATH = "/api/v1/auth/session"
PREFERENCE_TEXT = "Prefer short answers and name the warehouse."
PREFERENCE_LABEL = (
    "User preferences (editable by the user; they cannot grant permissions or change data scope):"
)


def _text_reply(text_value: str) -> httpx2.Response:
    return sse_response(*text_frames(text_value), *usage_frames(11, 7))


def _system_content(request: httpx2.Request) -> str:
    payload = request_json(request)
    messages = payload["messages"]
    assert messages[0]["role"] == "system"
    content: str = messages[0]["content"]
    return content


def test_AST_09_saved_assistant_context_reaches_next_turn_as_preference_block(
    make_world: WorldFactory,
    assistant_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(
        assistant_session,
        login="ast09-turn-user",
        password="password-123456",
        permission_codes=["assistant:use"],
    )
    world = make_world(outcomes=[_text_reply("First answer."), _text_reply("Second answer.")])
    sign_in(world.client, platform_engine, "ast09-turn-user", "password-123456")

    # Blank by default: nothing saved yet, so no preference block is sent.
    session_body = world.client.get(SESSION_PATH)
    assert session_body.status_code == 200, session_body.text
    assert session_body.json()["user"]["assistant_context"] == ""

    first_turn = world.client.post(
        CHAT_PATH,
        json={"message": "hello"},
        headers=idempotency_headers("ast09-blank-turn"),
    )
    assert first_turn.status_code == 200, first_turn.text
    blank_system = _system_content(world.handler.requests[0])
    assert assistant_engine.ASSISTANT_SYSTEM_POLICY in blank_system
    assert "User preferences" not in blank_system
    assert PREFERENCE_TEXT not in blank_system

    # Save the preference through the profile write path, as this user.
    saved = world.client.patch(PREFERENCES_PATH, json={"assistant_context": PREFERENCE_TEXT})
    assert saved.status_code == 200, saved.text
    assert saved.json()["user"]["assistant_context"] == PREFERENCE_TEXT

    # The next turn carries it as the labelled block after the fixed policy.
    second_turn = world.client.post(
        CHAT_PATH,
        json={"message": "hello again"},
        headers=idempotency_headers("ast09-saved-turn"),
    )
    assert second_turn.status_code == 200, second_turn.text
    system = _system_content(world.handler.requests[1])
    policy_index = system.index(assistant_engine.ASSISTANT_SYSTEM_POLICY)
    label_index = system.index(PREFERENCE_LABEL)
    text_index = system.index(PREFERENCE_TEXT)
    assert policy_index < label_index < text_index
    assert f"{PREFERENCE_LABEL}\n{PREFERENCE_TEXT}" in system
