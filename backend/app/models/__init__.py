"""ORM package exports.

The platform models are exported lazily: importing ``app.models.base`` must not
eagerly import the platform package, because the platform models themselves
import the declarative base. Alembic imports the platform module explicitly in
``alembic/env.py`` so every table is registered with ``Base.metadata``. The
canonical ``document_chain`` view is a derived read model and is not mapped
here.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from app.domains.identity.models import (
        Approval,
        ApprovalThreshold,
        AppUser,
        MfaCredential,
        Permission,
        Role,
        RolePermission,
        UserPermission,
        UserRole,
        UserSession,
    )
    from app.domains.platform.models import (
        AuditEvent,
        DocumentMixin,
        DocumentSequence,
        IdempotencyKey,
        ImportBatch,
        Job,
        OutboxMessage,
        document_table_args,
    )
    from app.models.base import Base, TimestampMixin

__all__ = [
    "AppUser",
    "Approval",
    "ApprovalThreshold",
    "AuditEvent",
    "Base",
    "DocumentMixin",
    "DocumentSequence",
    "IdempotencyKey",
    "ImportBatch",
    "Job",
    "MfaCredential",
    "OutboxMessage",
    "Permission",
    "Role",
    "RolePermission",
    "TimestampMixin",
    "UserPermission",
    "UserRole",
    "UserSession",
    "document_table_args",
]

_IDENTITY_EXPORTS = frozenset(
    {
        "AppUser",
        "Approval",
        "ApprovalThreshold",
        "MfaCredential",
        "Permission",
        "Role",
        "RolePermission",
        "UserPermission",
        "UserRole",
        "UserSession",
    }
)

_PLATFORM_EXPORTS = frozenset(
    {
        "AuditEvent",
        "DocumentMixin",
        "DocumentSequence",
        "IdempotencyKey",
        "ImportBatch",
        "Job",
        "OutboxMessage",
        "document_table_args",
    }
)


def __getattr__(name: str) -> Any:
    if name in {"Base", "TimestampMixin"}:
        from app.models import base

        return getattr(base, name)
    if name in _PLATFORM_EXPORTS:
        from app.domains.platform import models as platform_models

        return getattr(platform_models, name)
    if name in _IDENTITY_EXPORTS:
        from app.domains.identity import models as identity_models

        return getattr(identity_models, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
