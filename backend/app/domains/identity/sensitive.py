"""Sensitive-field gate for partner bank details (X-16).

The partner aggregate arrives in its own slice. This helper is the single gate
that slice will call: reads require ``partners:banking:view``, writes require
``partners:banking:edit``, and both append an audit event with masked values.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.core.errors import PermissionDeniedError
from app.domains.identity.context import ActorContext
from app.domains.platform.audit import AuditService

BANK_ACCOUNT_NUMBER = "bank_account_number"
BANK_SORT_CODE = "bank_sort_code"
BANK_IBAN = "bank_iban"
BANK_BIC = "bank_bic"


@dataclass(frozen=True)
class SensitiveFieldPolicy:
    field: str
    read_scope: str
    write_scope: str


BANK_DETAIL_POLICIES: dict[str, SensitiveFieldPolicy] = {
    field: SensitiveFieldPolicy(
        field=field,
        read_scope="partners:banking:view",
        write_scope="partners:banking:edit",
    )
    for field in (BANK_ACCOUNT_NUMBER, BANK_SORT_CODE, BANK_IBAN, BANK_BIC)
}


def mask_value(value: str | None) -> str | None:
    """Return a value safe for audit and log output."""

    if value is None:
        return None
    cleaned = value.strip()
    if len(cleaned) <= 4:
        return "*" * len(cleaned)
    return f"{'*' * (len(cleaned) - 4)}{cleaned[-4:]}"


class SensitiveFieldGate:
    """Permission-gated, audited access to a sensitive field."""

    def __init__(
        self, session: Session, actor: ActorContext, request_id: str | None = None
    ) -> None:
        self._session = session
        self._actor = actor
        self._request_id = request_id
        self._audit = AuditService(session)

    def read_bank_detail(
        self,
        *,
        entity_type: str,
        entity_id: str | uuid.UUID,
        field: str,
        value: str | None,
    ) -> str | None:
        policy = self._policy(field)
        self._require(policy.read_scope, field)
        self._audit.record(
            actor=self._actor.login,
            action="identity.sensitive_field_read",
            entity_type=entity_type,
            entity_id=str(entity_id),
            after={"field": field, "value": mask_value(value)},
            request_id=self._request_id,
            privileged=True,
        )
        self._session.commit()
        return value

    def write_bank_detail(
        self,
        *,
        entity_type: str,
        entity_id: str | uuid.UUID,
        field: str,
        before: str | None,
        after: str | None,
    ) -> None:
        policy = self._policy(field)
        self._require(policy.write_scope, field)
        self._audit.record(
            actor=self._actor.login,
            action="identity.sensitive_field_written",
            entity_type=entity_type,
            entity_id=str(entity_id),
            before={"field": field, "value": mask_value(before)},
            after={"field": field, "value": mask_value(after)},
            request_id=self._request_id,
            privileged=True,
        )
        self._session.commit()

    def _policy(self, field: str) -> SensitiveFieldPolicy:
        policy = BANK_DETAIL_POLICIES.get(field)
        if policy is None:
            raise PermissionDeniedError("Unknown sensitive field.", details={"field": field})
        return policy

    def _require(self, scope: str, field: str) -> None:
        if not self._actor.has_permission(scope):
            raise PermissionDeniedError(
                "You do not have permission to access this sensitive field.",
                details={"required_scope": scope, "field": field},
            )
