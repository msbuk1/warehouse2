"""Application settings loaded from the environment."""

from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
from dataclasses import dataclass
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

from app.core.errors import ServiceUnavailableError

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

# BYO LLM assistant (feature 48): provider capability and bound values.
_ASSISTANT_TOOL_CHOICES = frozenset({"none", "auto", "unsupported"})
_ASSISTANT_TOOL_ITERATION_BOUNDS = (1, 20)
_ASSISTANT_REQUEST_TIMEOUT_BOUNDS = (10, 600)
_LOOPBACK_HOSTNAMES = frozenset({"localhost"})


class AssistantConfigError(ServiceUnavailableError):
    """The assistant is disabled or its configuration fails validation (AST-01).

    This is the house ``NOT_CONFIGURED`` error for the assistant: the rendered
    envelope carries ``details.error_code = "NOT_CONFIGURED"`` (the query
    writer pattern). ``reason`` distinguishes a disabled assistant
    ("disabled") from values that fail the AST-02 rules ("invalid").
    """

    def __init__(self, message: str, *, reason: str = "invalid") -> None:
        super().__init__(message, details={"error_code": "NOT_CONFIGURED"})
        self.reason = reason


def _is_private_host(host: str) -> bool:
    """Return whether ``host`` is a loopback or private-network endpoint.

    Keyless HTTP is allowed only for loopback and private networks (RFC1918
    and friends, AST-02). Link-local addresses (169.254.0.0/16, fe80::/10) are
    neither — 169.254.169.254 is the cloud instance-metadata service — so they
    are treated as public even though CPython's ``is_private`` also covers
    them. Named hosts are classified by their literal only:
    anything not demonstrably private — including internal hostnames that are
    not loopback aliases — is treated as public and needs HTTPS plus a key.
    """

    if host in _LOOPBACK_HOSTNAMES or host.endswith(".localhost"):
        return True
    try:
        address: ipaddress.IPv4Address | ipaddress.IPv6Address = ipaddress.ip_address(host)
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return address.is_loopback or (address.is_private and not address.is_link_local)


@dataclass(frozen=True)
class AssistantConfig:
    """Validated ``WAREHOUSE2_ASSISTANT_*`` provider settings (AST-02).

    Built by ``Settings.assistant_config``. The API key stays a ``SecretStr``
    and only ever leaves this object through ``masked_api_key``.
    """

    base_url: str
    api_key: SecretStr | None
    model: str
    tool_choice: str
    max_tool_iterations: int
    request_timeout_seconds: int
    rate_limit_per_minute: int
    daily_token_budget: int
    company_daily_token_budget: int
    conversation_retention_days: int

    @property
    def is_private_endpoint(self) -> bool:
        """Whether the endpoint is local/private rather than a cloud endpoint."""

        return _is_private_host(urlsplit(self.base_url).hostname or "")

    def provider_url(self) -> str:
        """Return the single OpenAI-compatible Chat Completions URL (AST-02)."""

        return f"{self.base_url.rstrip('/')}/chat/completions"

    def masked_api_key(self) -> str:
        """Return a masked display view; the key itself is never returned."""

        secret = self.api_key.get_secret_value() if self.api_key is not None else ""
        if not secret:
            return ""
        tail = secret[-4:] if len(secret) >= 8 else ""
        return f"{'*' * 8}{tail}"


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
    # Data-load tool (feature 23, DL-01/DL-02): operational limits with the
    # spec defaults. ``import_sync_row_limit`` above stays the single source
    # of truth for the synchronous/asynchronous validation threshold.
    import_max_upload_bytes: int = Field(default=20 * 1024 * 1024, ge=1)
    import_max_rows_per_file: int = Field(default=100_000, ge=1)
    import_max_columns_per_file: int = Field(default=200, ge=1)
    import_max_cells_per_file: int = Field(default=2_000_000, ge=1)
    import_max_cell_chars: int = Field(default=65_536, ge=1)
    import_max_issues_per_file: int = Field(default=100_000, ge=1)
    import_max_files_per_session: int = Field(default=32, ge=1)
    import_max_live_bytes_per_user: int = Field(default=100 * 1024 * 1024, ge=1)
    import_max_live_bytes_per_company: int = Field(default=1024 * 1024 * 1024, ge=1)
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
    # BYO LLM assistant (feature 48, AST-01/AST-02/AST-11): env-only provider
    # configuration, disabled by default. The AST-01/AST-02 safety rules are
    # enforced on demand by ``assistant_config`` so a half-configured or
    # misconfigured assistant answers NOT_CONFIGURED instead of failing
    # application startup. ``tool_choice`` is the per-provider capability
    # (``none``, ``auto`` or ``unsupported``). Zero rate limits and token
    # budgets mean unlimited; a zero retention day count disables age expiry
    # only (the last-50-conversations limit still applies).
    assistant_enabled: bool = False
    assistant_base_url: str | None = None
    assistant_api_key: SecretStr | None = None
    assistant_model: str | None = None
    assistant_tool_choice: str = "auto"
    assistant_max_tool_iterations: int = 8
    assistant_request_timeout_seconds: int = 120
    assistant_rate_limit_per_minute: int = 15
    assistant_daily_token_budget: int = 0
    assistant_company_daily_token_budget: int = 0
    assistant_conversation_retention_days: int = 90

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

    def assistant_config(self) -> AssistantConfig:
        """Return the validated assistant provider configuration (AST-02).

        Raises ``AssistantConfigError`` — the house ``NOT_CONFIGURED`` error —
        when the assistant is disabled or any ``WAREHOUSE2_ASSISTANT_*`` value
        fails the AST-01/AST-02 rules: URL and model are required when
        enabled, public and other non-private endpoints need HTTPS and a key,
        keyless HTTP is allowed only for loopback or private-network
        endpoints, only http/https URLs are accepted, and the timeout and
        tool-iteration values must be in bounds. Callers let the error
        propagate (or catch it) so endpoints answer NOT_CONFIGURED.
        """

        if not self.assistant_enabled:
            raise AssistantConfigError("The assistant is not configured.", reason="disabled")
        base_url = (self.assistant_base_url or "").strip()
        model = (self.assistant_model or "").strip()
        if not base_url:
            raise AssistantConfigError(
                "The assistant is not configured: WAREHOUSE2_ASSISTANT_BASE_URL is required "
                "when the assistant is enabled."
            )
        if not model:
            raise AssistantConfigError(
                "The assistant is not configured: WAREHOUSE2_ASSISTANT_MODEL is required "
                "when the assistant is enabled."
            )
        parts = urlsplit(base_url)
        if parts.scheme not in {"http", "https"} or not parts.hostname:
            raise AssistantConfigError(
                "The assistant is not configured: WAREHOUSE2_ASSISTANT_BASE_URL must be an "
                "http or https URL."
            )
        if self.assistant_tool_choice not in _ASSISTANT_TOOL_CHOICES:
            allowed = ", ".join(sorted(_ASSISTANT_TOOL_CHOICES))
            raise AssistantConfigError(
                "The assistant is not configured: WAREHOUSE2_ASSISTANT_TOOL_CHOICE must be "
                f"one of: {allowed}."
            )
        low_iterations, high_iterations = _ASSISTANT_TOOL_ITERATION_BOUNDS
        if not low_iterations <= self.assistant_max_tool_iterations <= high_iterations:
            raise AssistantConfigError(
                "The assistant is not configured: WAREHOUSE2_ASSISTANT_MAX_TOOL_ITERATIONS "
                f"must be between {low_iterations} and {high_iterations}."
            )
        low_timeout, high_timeout = _ASSISTANT_REQUEST_TIMEOUT_BOUNDS
        if not low_timeout <= self.assistant_request_timeout_seconds <= high_timeout:
            raise AssistantConfigError(
                "The assistant is not configured: WAREHOUSE2_ASSISTANT_REQUEST_TIMEOUT_SECONDS "
                f"must be between {low_timeout} and {high_timeout}."
            )
        for name, value in (
            ("WAREHOUSE2_ASSISTANT_RATE_LIMIT_PER_MINUTE", self.assistant_rate_limit_per_minute),
            ("WAREHOUSE2_ASSISTANT_DAILY_TOKEN_BUDGET", self.assistant_daily_token_budget),
            (
                "WAREHOUSE2_ASSISTANT_COMPANY_DAILY_TOKEN_BUDGET",
                self.assistant_company_daily_token_budget,
            ),
            (
                "WAREHOUSE2_ASSISTANT_CONVERSATION_RETENTION_DAYS",
                self.assistant_conversation_retention_days,
            ),
        ):
            if value < 0:
                raise AssistantConfigError(
                    f"The assistant is not configured: {name} must be zero or more."
                )
        api_key = self.assistant_api_key
        if api_key is not None and not api_key.get_secret_value().strip():
            api_key = None
        # Keyless HTTP is allowed only for loopback and private networks; any
        # other endpoint needs HTTPS and a key before data may leave (AST-02).
        if not _is_private_host(parts.hostname):
            if parts.scheme != "https":
                raise AssistantConfigError(
                    "The assistant is not configured: public and other non-private endpoints "
                    "require an https URL."
                )
            if api_key is None:
                raise AssistantConfigError(
                    "The assistant is not configured: public and other non-private endpoints "
                    "require an API key."
                )
        return AssistantConfig(
            base_url=base_url,
            api_key=api_key,
            model=model,
            tool_choice=self.assistant_tool_choice,
            max_tool_iterations=self.assistant_max_tool_iterations,
            request_timeout_seconds=self.assistant_request_timeout_seconds,
            rate_limit_per_minute=self.assistant_rate_limit_per_minute,
            daily_token_budget=self.assistant_daily_token_budget,
            company_daily_token_budget=self.assistant_company_daily_token_budget,
            conversation_retention_days=self.assistant_conversation_retention_days,
        )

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
