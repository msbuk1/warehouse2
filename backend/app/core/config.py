"""Application settings loaded from the environment."""

from __future__ import annotations

import base64
import hashlib
import hmac
from functools import lru_cache
from typing import Literal
from urllib.parse import urlsplit, urlunsplit

from cryptography.fernet import Fernet
from pydantic import (
    AliasChoices,
    Field,
    SecretStr,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

_LOG_LEVELS = frozenset({"CRITICAL", "ERROR", "WARNING", "INFO", "DEBUG", "NOTSET"})
_LOG_LEVEL_ALIASES = {"WARN": "WARNING", "FATAL": "CRITICAL"}
_DEFAULT_SECRET_KEY = "local-development-session-key-change-me"
_KNOWN_PLACEHOLDER_SECRET_KEYS = frozenset(
    {
        _DEFAULT_SECRET_KEY,
        "local-development-session-key",
        "replace-with-a-long-random-string",
        "replace-with-a-long-random-secret",
        "replace-with-a-strong-secret",
        "change-me",
        "changeme",
    }
)
_PLACEHOLDER_SECRET_MARKERS = ("replace-with", "change-me", "changeme", "placeholder")
_MIN_PRODUCTION_SECRET_LENGTH = 32
_FIELD_KEY_CONTEXT = b"warehouse2:field-encryption:v1"
_PRODUCTION_ENVIRONMENTS = frozenset({"staging", "production"})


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
    # Attachment store (feature 27, X-31): content-addressed files on disk,
    # metadata in PostgreSQL. ``attachment_root`` may be a local folder or a
    # mounted share; a relative path is relative to the backend working dir.
    attachment_root: str = "data/attachments"
    attachment_max_bytes: int = Field(default=20 * 1024 * 1024, ge=1)
    attachment_max_per_record: int = Field(default=20, ge=1)
    # Report exports (feature 21, X-23): asynchronous CSV jobs are bounded by
    # row count and wall-clock deadline; finished files expire by default.
    # ``dormant_default_days`` is the no-movement window the dormant-stock
    # report applies when the caller does not pin one.
    report_export_max_rows: int = Field(default=100000, ge=1)
    report_export_deadline_seconds: int = Field(default=120, ge=1)
    report_export_expiry_days: int = Field(default=7, ge=1)
    dormant_default_days: int = Field(default=90, ge=1)
    # Query report writer (feature 22, QRY-04): user SQL runs through the
    # dedicated read-only reporting role, never the application role. Unset
    # reporting URL disables the feature gracefully (NOT_CONFIGURED, no
    # startup failure). Limits/timeout are bounded; max >= default enforced.
    reporting_database_url: SecretStr | None = None
    # Multi-currency (feature 32, 32B section 15): one switch, off by default.
    # It flips only after slice 6 (revaluation, FX-08) passes. While off, a
    # non-base document currency, a non-base or tax-inclusive price list and
    # reprice-from-base are all refused (422 multi_currency_disabled).
    multi_currency_enabled: bool = False
    query_default_limit: int = Field(default=1000, ge=1, le=100000)
    query_max_limit: int = Field(default=5000, ge=1, le=100000)
    query_timeout_ms: int = Field(default=30000, ge=100, le=300000)
    worker_lease_minutes: int = Field(default=15, ge=1, le=1440)
    test_database_url: SecretStr | None = None
    test_reporting_database_url: SecretStr | None = None
    secret_key: SecretStr = SecretStr(_DEFAULT_SECRET_KEY)
    field_encryption_key: SecretStr | None = None
    session_idle_minutes: int = Field(default=30, ge=1, le=1440)
    session_absolute_minutes: int = Field(default=480, ge=1, le=10080)
    session_cookie_name: str = "warehouse2_session"
    session_cookie_secure: bool = False
    reauthentication_minutes: int = Field(default=5, ge=1, le=60)
    break_glass_max_minutes: int = Field(default=120, ge=5, le=1440)
    mfa_issuer: str = "Warehouse 2"
    mfa_challenge_minutes: int = Field(default=5, ge=1, le=60)
    mfa_pending_minutes: int = Field(default=15, ge=1, le=1440)
    password_min_length: int = Field(default=12, ge=8, le=128)
    auth_max_attempts: int = Field(default=5, ge=1, le=20)
    auth_lock_minutes: int = Field(default=15, ge=1, le=1440)
    scrypt_n: int = Field(default=2**15, ge=2**14, le=2**20)
    scrypt_r: int = Field(default=8, ge=1, le=64)
    scrypt_p: int = Field(default=1, ge=1, le=16)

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

    @field_validator("field_encryption_key")
    @classmethod
    def _validate_field_encryption_key(cls, value: SecretStr | None) -> SecretStr | None:
        if value is None:
            return None
        key = value.get_secret_value().strip()
        if not key:
            return None
        try:
            Fernet(key.encode("ascii"))
        except (TypeError, ValueError) as exc:
            raise ValueError(
                "field_encryption_key must be a Fernet-compatible urlsafe base64 key; "
                "generate one with "
                '`python -c "from cryptography.fernet import Fernet; '
                'print(Fernet.generate_key().decode())"`.'
            ) from exc
        return SecretStr(key)

    @field_validator("scrypt_n")
    @classmethod
    def _validate_scrypt_n(cls, value: int) -> int:
        if value & (value - 1):
            raise ValueError("scrypt_n must be a power of two.")
        return value

    @model_validator(mode="after")
    def _reject_insecure_production_defaults(self) -> Settings:
        if self.environment not in _PRODUCTION_ENVIRONMENTS:
            return self
        secret = self.secret_key.get_secret_value()
        lowered = secret.lower()
        if secret in _KNOWN_PLACEHOLDER_SECRET_KEYS or any(
            marker in lowered for marker in _PLACEHOLDER_SECRET_MARKERS
        ):
            raise ValueError(
                "secret_key still uses a development or example placeholder; set "
                "WAREHOUSE2_SECRET_KEY to a long random value before running in "
                "staging or production."
            )
        if len(secret) < _MIN_PRODUCTION_SECRET_LENGTH:
            raise ValueError(
                f"secret_key must be at least {_MIN_PRODUCTION_SECRET_LENGTH} characters "
                "in staging and production."
            )
        if not self.session_cookie_secure:
            raise ValueError("session_cookie_secure must be true in staging and production.")
        if self.field_encryption_key is None:
            raise ValueError(
                "field_encryption_key must be set in staging and production; "
                "set WAREHOUSE2_FIELD_ENCRYPTION_KEY to a Fernet-compatible key."
            )
        if self.scrypt_n < 2**17:
            raise ValueError("scrypt_n must be at least 2**17 in staging and production.")
        return self

    @field_validator("test_database_url", "reporting_database_url", "test_reporting_database_url")
    @classmethod
    def _validate_postgres_urls(
        cls, value: SecretStr | None, info: ValidationInfo
    ) -> SecretStr | None:
        if value is None:
            return None
        scheme = urlsplit(value.get_secret_value()).scheme
        if scheme != "postgresql+psycopg":
            raise ValueError(f"{info.field_name} must use the 'postgresql+psycopg' scheme.")
        return value

    @model_validator(mode="after")
    def _validate_query_limits(self) -> Settings:
        if self.query_max_limit < self.query_default_limit:
            raise ValueError(
                "query_max_limit must be greater than or equal to query_default_limit."
            )
        return self

    @property
    def database_dsn(self) -> str:
        """Return the database connection string as plain text."""

        return self.database_url.get_secret_value()

    @property
    def test_database_dsn(self) -> str | None:
        """Return the dedicated test connection string as plain text, if set."""

        return self.test_database_url.get_secret_value() if self.test_database_url else None

    @property
    def reporting_database_dsn(self) -> str | None:
        """Return the reporting-role connection string as plain text, if set."""

        return (
            self.reporting_database_url.get_secret_value() if self.reporting_database_url else None
        )

    @property
    def test_reporting_database_dsn(self) -> str | None:
        """Return the test reporting-role DSN as plain text, if derivable.

        An explicit ``test_reporting_database_url`` wins. Otherwise the
        database name in ``reporting_database_url`` is swapped for the test
        database name (mirroring the ``_dedicated_test_url`` derivation in
        the test suite), so tests need no second secret configured.
        """

        if self.test_reporting_database_url:
            return self.test_reporting_database_url.get_secret_value()
        if not self.reporting_database_url or not self.test_database_url:
            return None
        test_database = urlsplit(self.test_database_url.get_secret_value()).path.strip("/")
        if not test_database:
            return None
        parts = urlsplit(self.reporting_database_url.get_secret_value())
        return urlunsplit(
            (parts.scheme, parts.netloc, f"/{test_database}", parts.query, parts.fragment)
        )

    @property
    def field_encryption_key_material(self) -> bytes:
        """Return the Fernet key used for sensitive fields.

        Outside local and test the key must be configured explicitly. Locally
        it is derived from ``secret_key`` with HMAC-SHA256 over a fixed context,
        then urlsafe-base64 encoded so it is a valid Fernet key::

            base64.urlsafe_b64encode(
                hmac.new(secret_key.encode(), b"warehouse2:field-encryption:v1",
                         hashlib.sha256).digest()
            )
        """

        if self.field_encryption_key is not None:
            return self.field_encryption_key.get_secret_value().encode("ascii")
        if self.environment in {"local", "test"}:
            digest = hmac.new(
                self.secret_key.get_secret_value().encode("utf-8"),
                _FIELD_KEY_CONTEXT,
                hashlib.sha256,
            ).digest()
            return base64.urlsafe_b64encode(digest)
        raise RuntimeError(  # pragma: no cover - guarded by the model validator
            "field_encryption_key is required outside local and test."
        )


@lru_cache
def get_settings() -> Settings:
    """Return the process-wide settings instance, loaded once."""

    return Settings()
