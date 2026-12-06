"""Application settings loaded from the environment."""

from __future__ import annotations

from functools import lru_cache
from typing import Literal
from urllib.parse import urlsplit

from pydantic import AliasChoices, Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_LOG_LEVELS = frozenset({"CRITICAL", "ERROR", "WARNING", "INFO", "DEBUG", "NOTSET"})
_LOG_LEVEL_ALIASES = {"WARN": "WARNING", "FATAL": "CRITICAL"}
_DEFAULT_SECRET_KEY = "local-development-session-key-change-me"


class Settings(BaseSettings):
    """Environment-backed settings for the Warehouse 2 API."""

    model_config = SettingsConfigDict(
        env_prefix="WAREHOUSE2_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        populate_by_name=True,
    )

    app_name: str = "Warehouse 2 API"
    app_version: str = "0.1.0"
    environment: Literal["local", "test", "staging", "production"] = "local"
    api_v1_prefix: str = "/api/v1"
    database_url: SecretStr = Field(
        validation_alias=AliasChoices(
            "WAREHOUSE2_DATABASE_URL",
            "DATABASE_URL",
        ),
    )
    sql_echo: bool = False
    log_level: str = "INFO"
    cors_origins: list[str] = Field(default_factory=list)
    request_id_header: str = "X-Request-ID"
    outbox_batch_size: int = Field(default=100, ge=1, le=1000)
    import_sync_row_limit: int = Field(default=20_000, ge=1)
    test_database_url: SecretStr | None = None
    secret_key: SecretStr = SecretStr(_DEFAULT_SECRET_KEY)
    session_idle_minutes: int = Field(default=30, ge=1, le=1440)
    session_absolute_minutes: int = Field(default=480, ge=1, le=10080)
    session_cookie_name: str = "warehouse2_session"
    session_cookie_secure: bool = False
    reauthentication_minutes: int = Field(default=5, ge=1, le=60)
    break_glass_max_minutes: int = Field(default=120, ge=5, le=1440)
    mfa_issuer: str = "Warehouse 2"
    password_min_length: int = Field(default=12, ge=8, le=128)

    @field_validator("database_url")
    @classmethod
    def _validate_database_url(cls, value: SecretStr) -> SecretStr:
        scheme = urlsplit(value.get_secret_value()).scheme
        if scheme != "postgresql+psycopg":
            raise ValueError(
                "database_url must use the 'postgresql+psycopg' scheme: this "
                "application requires psycopg 3 and a new warehouse2 database; "
                "the legacy 'warehouse' database is not supported."
            )
        return value

    @field_validator("api_v1_prefix")
    @classmethod
    def _validate_api_v1_prefix(cls, value: str) -> str:
        if not value.startswith("/"):
            raise ValueError("api_v1_prefix must start with '/'")
        if value.endswith("/"):
            raise ValueError("api_v1_prefix must not have a trailing slash")
        return value

    @field_validator("log_level")
    @classmethod
    def _validate_log_level(cls, value: str) -> str:
        level = value.strip().upper()
        level = _LOG_LEVEL_ALIASES.get(level, level)
        if level not in _LOG_LEVELS:
            allowed = ", ".join(sorted(_LOG_LEVELS))
            raise ValueError(f"log_level must be one of: {allowed}")
        return level

    @field_validator("secret_key")
    @classmethod
    def _validate_secret_key(cls, value: SecretStr) -> SecretStr:
        if len(value.get_secret_value()) < 16:
            raise ValueError("secret_key must be at least 16 characters.")
        return value

    @model_validator(mode="after")
    def _reject_default_secret_outside_development(self) -> Settings:
        if (
            self.environment in {"staging", "production"}
            and self.secret_key.get_secret_value() == _DEFAULT_SECRET_KEY
        ):
            raise ValueError(
                "secret_key still uses the local development default; set "
                "WAREHOUSE2_SECRET_KEY before running in staging or production."
            )
        return self

    @field_validator("test_database_url")
    @classmethod
    def _validate_test_database_url(cls, value: SecretStr | None) -> SecretStr | None:
        if value is None:
            return None
        scheme = urlsplit(value.get_secret_value()).scheme
        if scheme != "postgresql+psycopg":
            raise ValueError("test_database_url must use the 'postgresql+psycopg' scheme.")
        return value

    @property
    def database_dsn(self) -> str:
        """Return the database connection string as plain text."""

        return self.database_url.get_secret_value()

    @property
    def test_database_dsn(self) -> str | None:
        """Return the dedicated test connection string as plain text, if set."""

        return self.test_database_url.get_secret_value() if self.test_database_url else None


@lru_cache
def get_settings() -> Settings:
    """Return the process-wide settings instance, loaded once."""

    return Settings()
