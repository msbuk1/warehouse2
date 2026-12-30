"""Assistant endpoint tests (feature 48, slice 1; AST-01, AST-02).

Every case names its governing rule. Nothing touches a real provider: the
scripted mock transport records requests and proves that a disabled or
invalid configuration makes zero of them.
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.domains.identity.models import UserPermission
from app.tests.assistant.conftest import (
    API_KEY,
    AssistantWorld,
    WorldFactory,
    assistant_settings,
)
from app.tests.identity.conftest import (
    ADMIN_LOGIN,
    ADMIN_PASSWORD,
    create_user,
    sign_in,
)
from app.tests.masterdata_helpers import idempotency_headers

CAPABILITIES_PATH = "/api/v1/assistant/capabilities"
PROVIDER_PATH = "/api/v1/assistant/admin/provider"
TEST_CONNECTION_PATH = "/api/v1/assistant/admin/test-connection"
_ALL_PATHS = [CAPABILITIES_PATH, PROVIDER_PATH, TEST_CONNECTION_PATH]
_ADMIN_PATHS = [PROVIDER_PATH, TEST_CONNECTION_PATH]


def _call(client: TestClient, path: str) -> Any:
    if path == TEST_CONNECTION_PATH:
        return client.post(path, headers=idempotency_headers())
    return client.get(path)


def _not_configured(response: Any) -> None:
    assert response.status_code == 503
    body: dict[str, Any] = response.json()
    assert body["error"]["code"] == "service_unavailable"
    assert body["error"]["details"]["error_code"] == "NOT_CONFIGURED"


@pytest.mark.parametrize("path", _ALL_PATHS)
def test_AST_01_disabled_capabilities_return_not_configured(
    make_world: WorldFactory,
    platform_engine: Engine,
    path: str,
) -> None:
    world = make_world(settings=Settings())
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)

    response = _call(world.client, path)

    _not_configured(response)
    assert world.handler.requests == []


@pytest.mark.parametrize("path", _ALL_PATHS)
def test_CFG_02_enabled_without_model_returns_not_configured(
    make_world: WorldFactory,
    platform_engine: Engine,
    path: str,
) -> None:
    world = make_world(settings=assistant_settings(assistant_model=None))
    sign_in(world.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)

    response = _call(world.client, path)

    _not_configured(response)
    assert world.handler.requests == []


def test_AST_01_capabilities_require_assistant_use(
    make_world: WorldFactory,
    assistant_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(
        assistant_session,
        login="ast-plain",
        password="password-123456",
        permission_codes=["dashboard:view"],
    )
    create_user(
        assistant_session,
        login="ast-use",
        password="password-123456",
        permission_codes=["assistant:use"],
    )

    denied = make_world()
    sign_in(denied.client, platform_engine, "ast-plain", "password-123456")
    response = denied.client.get(CAPABILITIES_PATH)
    assert response.status_code == 403
    body: dict[str, Any] = response.json()
    assert body["error"]["code"] == "forbidden"
    assert body["error"]["details"]["required_scope"] == "assistant:use"
    assert denied.handler.requests == []

    private = make_world(
        settings=assistant_settings(
            assistant_base_url="http://localhost:11434/v1",
            assistant_api_key=None,
            assistant_tool_choice="unsupported",
        )
    )
    sign_in(private.client, platform_engine, "ast-use", "password-123456")
    response = private.client.get(CAPABILITIES_PATH)
    assert response.status_code == 200, response.text
    assert response.json() == {
        "configured": True,
        "cloud_model": False,
        "model": "qwen3.5-9b",
        "tool_choice": "unsupported",
    }

    cloud = make_world()
    sign_in(cloud.client, platform_engine, "ast-use", "password-123456")
    response = cloud.client.get(CAPABILITIES_PATH)
    assert response.status_code == 200, response.text
    assert response.json() == {
        "configured": True,
        "cloud_model": True,
        "model": "qwen3.5-9b",
        "tool_choice": "auto",
    }
    assert cloud.handler.requests == []
    assert private.handler.requests == []


def test_AST_01_admin_endpoints_require_assistant_admin(
    make_world: WorldFactory,
    assistant_session: Session,
    platform_engine: Engine,
) -> None:
    create_user(
        assistant_session,
        login="ast-use",
        password="password-123456",
        permission_codes=["assistant:use"],
    )
    world = make_world()
    sign_in(world.client, platform_engine, "ast-use", "password-123456")

    for path in _ADMIN_PATHS:
        response = _call(world.client, path)
        assert response.status_code == 403
        body: dict[str, Any] = response.json()
        assert body["error"]["code"] == "forbidden"
        assert body["error"]["details"]["required_scope"] == "assistant:admin"
    assert world.handler.requests == []


@pytest.mark.parametrize("path", _ADMIN_PATHS)
def test_AST_01_admin_endpoints_require_verified_mfa(
    make_world: WorldFactory,
    assistant_session: Session,
    platform_engine: Engine,
    path: str,
) -> None:
    user = create_user(
        assistant_session,
        login="ast-late-admin",
        password="password-123456",
        permission_codes=["dashboard:view"],
    )
    world = make_world()
    sign_in(world.client, platform_engine, "ast-late-admin", "password-123456")
    # Grant assistant:admin AFTER sign-in: the active session now holds the
    # sensitive scope without a verified MFA factor, which `ensure_mfa` must
    # reject with the mfa_required envelope (AST-01).
    assistant_session.add(
        UserPermission(
            user_id=user.id,
            permission_code="assistant:admin",
            granted_by="test",
            reason="Test grant.",
        )
    )
    assistant_session.commit()

    response = _call(world.client, path)

    assert response.status_code == 403
    body: dict[str, Any] = response.json()
    assert body["error"]["code"] == "mfa_required"
    assert world.handler.requests == []


def test_AST_02_provider_settings_show_source_masked_key_and_endpoint_label(
    make_world: WorldFactory,
    platform_engine: Engine,
) -> None:
    cloud = make_world()
    sign_in(cloud.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    response = cloud.client.get(PROVIDER_PATH)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    assert body["source"] == "env"
    assert body["model"] == "qwen3.5-9b"
    assert body["base_url"] == "https://api.example.com/v1"
    assert body["api_key_set"] is True
    assert body["api_key_masked"] == f"{'*' * 8}{API_KEY[-4:]}"
    assert body["cloud_model"] is True
    assert body["endpoint_label"] == "Cloud endpoint"
    assert body["tool_choice"] == "auto"
    assert body["max_tool_iterations"] == 8
    assert body["request_timeout_seconds"] == 120
    assert body["rate_limit_per_minute"] == 15
    assert body["daily_token_budget"] == 0
    assert body["company_daily_token_budget"] == 0
    assert body["conversation_retention_days"] == 90
    assert API_KEY not in response.text

    private = make_world(
        settings=assistant_settings(
            assistant_base_url="http://localhost:11434/v1",
            assistant_api_key=None,
            assistant_tool_choice="unsupported",
            assistant_conversation_retention_days=30,
        )
    )
    sign_in(private.client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    response = private.client.get(PROVIDER_PATH)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["source"] == "env"
    assert body["api_key_set"] is False
    assert body["api_key_masked"] == ""
    assert body["cloud_model"] is False
    assert body["endpoint_label"] == "Local/private endpoint"
    assert body["tool_choice"] == "unsupported"
    assert body["conversation_retention_days"] == 30
    assert cloud.handler.requests == []
    assert private.handler.requests == []


def test_openapi_exposes_only_the_assistant_paths(make_world: WorldFactory) -> None:
    world: AssistantWorld = make_world()

    paths = world.app.openapi()["paths"]

    assistant_paths = sorted(path for path in paths if path.startswith("/api/v1/assistant"))
    assert assistant_paths == sorted(
        [
            CAPABILITIES_PATH,
            PROVIDER_PATH,
            TEST_CONNECTION_PATH,
            "/api/v1/assistant/chat",
            "/api/v1/assistant/chat/{turn_id}/cancel",
            "/api/v1/assistant/conversations",
            "/api/v1/assistant/conversations/{conversation_id}",
            "/api/v1/assistant/conversations/{conversation_id}/messages",
        ]
    )
