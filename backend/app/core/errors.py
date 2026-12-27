"""Application error types and API error envelopes.

This module is deliberately independent of FastAPI so it can be used by
services, jobs and tests without pulling in the web framework.
"""

from __future__ import annotations

from pydantic import BaseModel


class AppError(Exception):
    """Base class for expected application failures."""

    status_code: int = 500
    code: str = "internal_error"
    default_message: str = "An unexpected error occurred."

    def __init__(
        self,
        message: str | None = None,
        details: dict[str, object] | None = None,
    ) -> None:
        self.message = message if message is not None else self.default_message
        self.details = details
        super().__init__(self.message)


class AuthenticationRequiredError(AppError):
    """The request needs an authenticated session (X-13)."""

    status_code = 401
    code = "authentication_required"
    default_message = "Authentication is required."


class SessionExpiredError(AppError):
    """The session reached its idle or absolute timeout (X-17)."""

    status_code = 401
    code = "session_expired"
    default_message = "The session has expired. Sign in again."


class MfaRequiredError(AppError):
    """An active session must complete MFA before it may continue (X-17)."""

    status_code = 403
    code = "mfa_required"
    default_message = "Multi-factor authentication is required."


class PermissionDeniedError(AppError):
    """The authenticated principal lacks the required scope (X-13, X-14)."""

    status_code = 403
    code = "forbidden"
    default_message = "You do not have permission to perform this action."


class ReauthenticationRequiredError(AppError):
    """A privileged action needs a recent re-authentication (X-17)."""

    status_code = 403
    code = "reauthentication_required"
    default_message = "Re-authenticate before performing this privileged action."


class NotFoundError(AppError):
    """The requested resource does not exist."""

    status_code = 404
    code = "not_found"
    default_message = "Resource not found."


class ConflictError(AppError):
    """The request conflicts with the current state."""

    status_code = 409
    code = "conflict"
    default_message = "The request conflicts with the current state."


class GoneError(AppError):
    """The resource existed but is permanently gone (expired export file)."""

    status_code = 410
    code = "gone"
    default_message = "This resource is gone."


class UnprocessableError(AppError):
    """The request is well-formed but cannot be processed."""

    status_code = 422
    code = "unprocessable"
    default_message = "The request could not be processed."


class MultiCurrencyDisabledError(AppError):
    """The multi-currency feature flag is off (feature 32, 32B section 15).

    Raised at the two choke points that read the same setting:
    ``DocumentCurrencyService`` for documents and the price-list save /
    reprice paths for pricing.
    """

    status_code = 422
    code = "multi_currency_disabled"
    default_message = "Multi-currency is disabled; only the base currency can be used."


class ServiceUnavailableError(AppError):
    """A required dependency is currently unavailable."""

    status_code = 503
    code = "service_unavailable"
    default_message = "Service unavailable."


class ErrorBody(BaseModel):
    """Machine-readable error payload."""

    code: str
    message: str
    details: dict[str, object] | None = None
    request_id: str | None = None


class ErrorResponse(BaseModel):
    """Top-level error response returned by the API."""

    error: ErrorBody
