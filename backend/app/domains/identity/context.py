"""Authenticated actor context shared by dependencies and services."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime


@dataclass(frozen=True)
class PermissionScope:
    """The permission scope an endpoint declares."""

    scope: str


@dataclass(frozen=True)
class BreakGlassGrant:
    """An active time-bound break-glass assignment."""

    assignment_id: uuid.UUID
    role_code: str
    expires_at: datetime
    reason: str | None


@dataclass(frozen=True)
class ActorContext:
    """The authenticated principal and its effective permissions."""

    user_id: uuid.UUID
    login: str
    display_name: str
    roles: tuple[str, ...] = ()
    permissions: frozenset[str] = field(default_factory=frozenset)
    explicit_permissions: frozenset[str] = field(default_factory=frozenset)
    location_scope: frozenset[str] | None = None
    session_id: uuid.UUID | None = None
    reauthenticated_at: datetime | None = None
    break_glass_grants: tuple[BreakGlassGrant, ...] = ()

    @property
    def is_break_glass(self) -> bool:
        return bool(self.break_glass_grants)

    def has_permission(self, scope: str) -> bool:
        return scope in self.permissions

    def has_any_permission(self, scopes: tuple[str, ...] | frozenset[str]) -> bool:
        return any(scope in self.permissions for scope in scopes)

    def allows_location(self, location_id: str) -> bool:
        """Return whether the actor's data scope covers ``location_id``."""

        return self.location_scope is None or location_id in self.location_scope
