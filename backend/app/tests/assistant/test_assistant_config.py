"""Assistant configuration validators (feature 48, AST-01, AST-02, AST-11).

No test touches the network: these prove the validation rules that gate every
future provider call.
"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import SecretStr

from app.core.config import AssistantConfigError, Settings
from app.core.errors import ServiceUnavailableError

_API_KEY = "sk-test-1234567890"


def _settings(**overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "assistant_enabled": True,
        "assistant_base_url": "https://api.example.com/v1",
        "assistant_api_key": SecretStr(_API_KEY),
        "assistant_model": "qwen3.5-9b",
    }
    values.update(overrides)
    return Settings(**values)


def test_AST_01_disabled_by_default_reports_not_configured() -> None:
    settings = Settings()

    assert settings.assistant_enabled is False
    with pytest.raises(AssistantConfigError) as excinfo:
        settings.assistant_config()
    assert excinfo.value.reason == "disabled"


def test_AST_01_not_configured_uses_the_house_error_path() -> None:
    with pytest.raises(AssistantConfigError) as excinfo:
        Settings().assistant_config()

    error = excinfo.value
    assert isinstance(error, ServiceUnavailableError)
    assert error.status_code == 503
    assert error.details == {"error_code": "NOT_CONFIGURED"}


def test_AST_01_enabled_requires_base_url_and_model() -> None:
    with pytest.raises(AssistantConfigError, match="BASE_URL"):
        _settings(assistant_base_url=None).assistant_config()
    with pytest.raises(AssistantConfigError, match="BASE_URL"):
        _settings(assistant_base_url="   ").assistant_config()
    with pytest.raises(AssistantConfigError, match="MODEL"):
        _settings(assistant_model=None).assistant_config()
    with pytest.raises(AssistantConfigError, match="MODEL"):
        _settings(assistant_model="").assistant_config()


@pytest.mark.parametrize(
    ("base_url", "api_key", "message"),
    [
        ("https://api.example.com/v1", None, "require an API key"),
        ("https://api.example.com/v1", SecretStr("   "), "require an API key"),
        ("http://api.example.com/v1", SecretStr("sk-12345678"), "require an https URL"),
        ("http://api.example.com/v1", None, "require an https URL"),
    ],
)
def test_AST_02_public_endpoint_requires_key_and_https(
    base_url: str, api_key: SecretStr | None, message: str
) -> None:
    with pytest.raises(AssistantConfigError, match=message):
        _settings(assistant_base_url=base_url, assistant_api_key=api_key).assistant_config()


@pytest.mark.parametrize(
    "base_url",
    [
        "http://127.0.0.1:11434/v1",
        "http://localhost:11434/v1",
        "http://[::1]:11434/v1",
    ],
)
def test_AST_02_keyless_loopback_http_is_allowed(base_url: str) -> None:
    config = _settings(assistant_base_url=base_url, assistant_api_key=None).assistant_config()

    assert config.api_key is None
    assert config.is_private_endpoint is True


@pytest.mark.parametrize(
    "base_url",
    [
        "http://10.0.0.5:8080/v1",
        "http://172.16.0.9:8080/v1",
        "http://192.168.1.20:8080/v1",
        "http://[fd00::1]:8080/v1",
        "http://[::ffff:10.0.0.5]:8080/v1",
    ],
)
def test_AST_02_keyless_private_network_http_is_allowed(base_url: str) -> None:
    config = _settings(assistant_base_url=base_url, assistant_api_key=None).assistant_config()

    assert config.api_key is None
    assert config.is_private_endpoint is True


@pytest.mark.parametrize(
    "base_url",
    [
        "http://169.254.10.10:8080/v1",
        "http://[fe80::1]:8080/v1",
    ],
)
def test_AST_02_link_local_endpoints_are_not_private_network_endpoints(base_url: str) -> None:
    """Link-local is neither loopback nor private: the public rules apply.

    169.254.169.254 is the cloud instance-metadata service, so keyless HTTP to
    any 169.254.x.x or fe80::x endpoint must fail before any data leaves.
    """

    with pytest.raises(AssistantConfigError, match="https"):
        _settings(assistant_base_url=base_url, assistant_api_key=None).assistant_config()
    with pytest.raises(AssistantConfigError, match="https"):
        _settings(
            assistant_base_url=base_url, assistant_api_key=SecretStr("sk-12345678")
        ).assistant_config()
    https_url = base_url.replace("http://", "https://", 1)
    with pytest.raises(AssistantConfigError, match="API key"):
        _settings(assistant_base_url=https_url, assistant_api_key=None).assistant_config()
    config = _settings(
        assistant_base_url=https_url, assistant_api_key=SecretStr("sk-12345678")
    ).assistant_config()

    assert config.is_private_endpoint is False


def test_AST_02_internal_hostname_is_treated_as_public() -> None:
    """Anything not demonstrably private fails closed to the public rules."""

    with pytest.raises(AssistantConfigError, match="https"):
        _settings(
            assistant_base_url="http://ollama.internal:11434/v1", assistant_api_key=None
        ).assistant_config()


@pytest.mark.parametrize(
    "base_url",
    [
        "ftp://files.example.com/v1",
        "file:///var/lib/warehouse",
        "gopher://example.com/v1",
        "not-a-url",
    ],
)
def test_AST_02_only_http_and_https_schemes_are_accepted(base_url: str) -> None:
    with pytest.raises(AssistantConfigError, match="http or https"):
        _settings(assistant_base_url=base_url).assistant_config()


def test_AST_02_provider_url_is_the_chat_completions_endpoint() -> None:
    cloud = _settings(assistant_base_url="https://api.example.com/v1/").assistant_config()
    local = _settings(
        assistant_base_url="http://127.0.0.1:11434", assistant_api_key=None
    ).assistant_config()

    assert cloud.provider_url() == "https://api.example.com/v1/chat/completions"
    assert local.provider_url() == "http://127.0.0.1:11434/chat/completions"


def test_AST_02_api_key_stays_secret_with_masked_view() -> None:
    config = _settings().assistant_config()

    assert isinstance(config.api_key, SecretStr)
    masked = config.masked_api_key()
    assert _API_KEY not in masked
    assert masked.startswith("*")
    assert masked.endswith(_API_KEY[-4:])
    keyless = _settings(
        assistant_base_url="http://127.0.0.1:11434", assistant_api_key=None
    ).assistant_config()
    assert keyless.masked_api_key() == ""


def test_AST_02_endpoint_label_is_derived_from_the_validated_url() -> None:
    cloud = _settings().assistant_config()
    local = _settings(
        assistant_base_url="http://192.168.0.10:11434", assistant_api_key=None
    ).assistant_config()

    assert cloud.is_private_endpoint is False
    assert local.is_private_endpoint is True


@pytest.mark.parametrize("iterations", [0, -1, 21])
def test_AST_02_max_tool_iterations_bounds_are_enforced(iterations: int) -> None:
    with pytest.raises(AssistantConfigError, match="MAX_TOOL_ITERATIONS"):
        _settings(assistant_max_tool_iterations=iterations).assistant_config()


@pytest.mark.parametrize("timeout", [0, 9, 601])
def test_AST_02_request_timeout_bounds_are_enforced(timeout: int) -> None:
    with pytest.raises(AssistantConfigError, match="REQUEST_TIMEOUT_SECONDS"):
        _settings(assistant_request_timeout_seconds=timeout).assistant_config()


@pytest.mark.parametrize(("iterations", "timeout"), [(1, 10), (20, 600), (8, 120), (7, 30)])
def test_AST_02_bound_values_are_accepted(iterations: int, timeout: int) -> None:
    config = _settings(
        assistant_max_tool_iterations=iterations, assistant_request_timeout_seconds=timeout
    ).assistant_config()

    assert config.max_tool_iterations == iterations
    assert config.request_timeout_seconds == timeout


@pytest.mark.parametrize("tool_choice", ["none", "auto", "unsupported"])
def test_assistant_config_tool_choice_capabilities_are_accepted(tool_choice: str) -> None:
    config = _settings(assistant_tool_choice=tool_choice).assistant_config()

    assert config.tool_choice == tool_choice


@pytest.mark.parametrize("tool_choice", ["", "AUTO", "required", "auto "])
def test_assistant_config_tool_choice_must_be_a_known_capability(tool_choice: str) -> None:
    with pytest.raises(AssistantConfigError, match="TOOL_CHOICE"):
        _settings(assistant_tool_choice=tool_choice).assistant_config()


@pytest.mark.parametrize(
    "field",
    [
        "assistant_rate_limit_per_minute",
        "assistant_daily_token_budget",
        "assistant_company_daily_token_budget",
        "assistant_conversation_retention_days",
    ],
)
def test_AST_11_limits_must_be_zero_or_more(field: str) -> None:
    with pytest.raises(AssistantConfigError):
        _settings(**{field: -1}).assistant_config()


def test_AST_11_limit_defaults_are_unlimited_budgets() -> None:
    settings = _settings()

    assert settings.assistant_rate_limit_per_minute == 15
    assert settings.assistant_daily_token_budget == 0
    assert settings.assistant_company_daily_token_budget == 0
    assert settings.assistant_conversation_retention_days == 90
    config = settings.assistant_config()
    assert config.rate_limit_per_minute == 15
    assert config.daily_token_budget == 0
    assert config.company_daily_token_budget == 0


def test_AST_08_zero_retention_days_disables_age_expiry_only() -> None:
    config = _settings(assistant_conversation_retention_days=0).assistant_config()

    assert config.conversation_retention_days == 0
