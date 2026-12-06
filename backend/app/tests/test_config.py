"""Settings tests."""

from __future__ import annotations

import pytest
from cryptography.fernet import Fernet
from pydantic import SecretStr, ValidationError

from app.core.config import Settings


def test_settings_load_from_environment() -> None:
    settings = Settings()

    assert settings.environment == "test"
    assert settings.api_v1_prefix == "/api/v1"
    assert settings.database_dsn.startswith("postgresql+psycopg://")
    assert settings.log_level == "INFO"


def test_invalid_database_scheme_is_rejected() -> None:
    with pytest.raises(ValidationError):
        Settings(database_url=SecretStr("postgresql://test:test@localhost:5432/warehouse2_test"))


def test_prefix_without_leading_slash_is_rejected() -> None:
    with pytest.raises(ValidationError):
        Settings(api_v1_prefix="api/v1")


def test_prefix_with_trailing_slash_is_rejected() -> None:
    with pytest.raises(ValidationError):
        Settings(api_v1_prefix="/api/v1/")


def test_invalid_log_level_is_rejected() -> None:
    with pytest.raises(ValidationError):
        Settings(log_level="NOPE")


def test_warn_log_level_alias_maps_to_warning() -> None:
    settings = Settings(log_level="warn")

    assert settings.log_level == "WARNING"


def test_default_session_secret_is_rejected_in_staging_and_production() -> None:
    with pytest.raises(ValidationError):
        Settings(environment="staging")
    with pytest.raises(ValidationError):
        Settings(environment="production")


def test_custom_session_secret_is_accepted_in_production() -> None:
    settings = Settings(
        environment="production",
        secret_key=SecretStr("a-production-grade-session-secret"),
        session_cookie_secure=True,
        field_encryption_key=SecretStr(Fernet.generate_key().decode()),
        scrypt_n=2**17,
    )

    assert settings.environment == "production"


@pytest.mark.parametrize("environment", ["staging", "production"])
@pytest.mark.parametrize(
    "secret",
    [
        "local-development-session-key-change-me",
        "local-development-session-key",
        "replace-with-a-long-random-string",
        "replace-with-a-strong-secret-value",
        "change-me-before-deploying-this-secret",
        "my-placeholder-secret-value-here",
    ],
)
def test_placeholder_session_secret_is_rejected_in_production(
    environment: str, secret: str
) -> None:
    with pytest.raises(ValidationError):
        Settings(
            environment=environment,
            secret_key=SecretStr(secret),
            session_cookie_secure=True,
            field_encryption_key=SecretStr(Fernet.generate_key().decode()),
            scrypt_n=2**17,
        )


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_short_session_secret_is_rejected_in_production(environment: str) -> None:
    with pytest.raises(ValidationError):
        Settings(
            environment=environment,
            secret_key=SecretStr("a" * 31),
            session_cookie_secure=True,
            field_encryption_key=SecretStr(Fernet.generate_key().decode()),
            scrypt_n=2**17,
        )
