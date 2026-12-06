"""Approval aggregate service (X-26).

An approval is a separate record. It never changes the document's status and
it is not a boolean. The document's owning use case reads
``ApprovalPolicyService.requires_approval`` and reacts to the decision.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, PermissionDeniedError, UnprocessableError
from app.domains.identity.context import ActorContext
from app.domains.identity.models import Approval, ApprovalThreshold
from app.domains.identity.policy import (
    APPROVAL_DOCUMENT_POLICIES,
    EVENT_DOCUMENT_TYPES,
    ApprovalDocumentPolicy,
)
from app.domains.platform.audit import AuditService


class ApprovalPolicyService:
    """Read the configured threshold for a document type."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def policy_for(self, document_type: str) -> ApprovalDocumentPolicy:
        policy = APPROVAL_DOCUMENT_POLICIES.get(document_type)
        if policy is None:
            if document_type in EVENT_DOCUMENT_TYPES:
                raise UnprocessableError("Event documents post on entry and have no approval gate.")
            raise UnprocessableError("Approval does not apply to this document type.")
        return policy

    def threshold_for(self, document_type: str) -> ApprovalThreshold | None:
        self.policy_for(document_type)
        return self._session.execute(
            select(ApprovalThreshold).where(ApprovalThreshold.document_type == document_type)
        ).scalar_one_or_none()

    def requires_approval(self, document_type: str, value: Decimal) -> tuple[bool, Decimal | None]:
        """Return ``(required, threshold)`` for the owning use case."""

        threshold = self.threshold_for(document_type)
        if threshold is None or not threshold.requires_approval:
            return False, threshold.threshold if threshold is not None else None
        return value >= threshold.threshold, threshold.threshold


class ApprovalService:
    """Create, decide and read approval records."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._policy = ApprovalPolicyService(session)

    def get(self, approval_id: uuid.UUID) -> Approval:
        approval = self._session.get(Approval, approval_id)
        if approval is None:
            raise NotFoundError("Approval not found.")
        return approval

    def request(
        self,
        *,
        actor: ActorContext,
        document_type: str,
        document_id: str,
        value: Decimal,
        reason: str | None = None,
        request_id: str | None = None,
    ) -> Approval:
        policy = self._policy.policy_for(document_type)
        if not actor.has_permission(policy.create_permission):
            raise PermissionDeniedError(
                "You do not have permission to request approval for this document.",
                details={"required_scope": policy.create_permission},
            )
        threshold = self._policy.threshold_for(document_type)
        if threshold is None:
            raise UnprocessableError("No approval threshold is configured for this document type.")
        if value < 0:
            raise UnprocessableError("An approval value cannot be negative.")
        existing = self._session.execute(
            select(Approval).where(
                Approval.document_type == document_type,
                Approval.document_id == document_id,
                Approval.status == "PENDING",
            )
        ).scalar_one_or_none()
        if existing is not None:
            raise ConflictError("This document already has a pending approval.")
        approval = Approval(
            document_type=document_type,
            document_id=document_id,
            status="PENDING",
            requested_by=actor.login,
            threshold=threshold.threshold,
            value=value,
            reason=reason,
        )
        self._session.add(approval)
        self._session.flush()
        self._audit.record(
            actor=actor.login,
            action="approval.requested",
            entity_type="approval",
            entity_id=str(approval.id),
            source_document_type=document_type,
            source_document_id=document_id,
            after={
                "status": approval.status,
                "threshold": approval.threshold,
                "value": approval.value,
                "reason": approval.reason,
            },
            request_id=request_id,
        )
        self._session.commit()
        return approval

    def decide(
        self,
        *,
        actor: ActorContext,
        approval_id: uuid.UUID,
        decision: str,
        reason: str,
        request_id: str | None = None,
    ) -> Approval:
        approval = self.get(approval_id)
        if approval.status != "PENDING":
            raise ConflictError("This approval has already been decided.")
        if decision not in {"APPROVED", "REJECTED"}:
            raise UnprocessableError("Decision must be APPROVED or REJECTED.")
        if not actor.has_permission("approvals:decide"):
            raise PermissionDeniedError(
                "You do not have permission to decide approvals.",
                details={"required_scope": "approvals:decide"},
            )
        policy = self._policy.policy_for(approval.document_type)
        if not actor.has_permission(policy.approve_permission):
            raise PermissionDeniedError(
                "You do not have permission to approve this document type.",
                details={"required_scope": policy.approve_permission},
            )
        self_approval = actor.login == approval.requested_by
        if self_approval:
            explicit = actor.explicit_permissions
            if not {
                policy.create_permission,
                policy.approve_permission,
            }.issubset(explicit):
                raise PermissionDeniedError(
                    "Self-approval requires both permissions to be granted explicitly.",
                    details={
                        "required_explicit_permissions": [
                            policy.create_permission,
                            policy.approve_permission,
                        ]
                    },
                )
        moment = datetime.now(UTC)
        approval.status = decision
        approval.decided_by = actor.login
        approval.decided_at = moment
        approval.decision_reason = reason
        self._audit.record(
            actor=actor.login,
            action=f"approval.{decision.lower()}",
            entity_type="approval",
            entity_id=str(approval.id),
            source_document_type=approval.document_type,
            source_document_id=approval.document_id,
            before={"status": "PENDING"},
            after={
                "status": approval.status,
                "decision_reason": reason,
                "self_approval": self_approval,
            },
            reason=reason,
            request_id=request_id,
            privileged=self_approval,
        )
        self._session.commit()
        return approval

    def list(
        self,
        *,
        status: str | None,
        offset: int,
        limit: int,
        actionable_by: ActorContext | None = None,
    ) -> tuple[list[Approval], int]:
        filters = []
        if status is not None:
            filters.append(Approval.status == status)
        if actionable_by is not None:
            allowed = [
                document_type
                for document_type, policy in APPROVAL_DOCUMENT_POLICIES.items()
                if actionable_by.has_permission(policy.approve_permission)
            ]
            if not actionable_by.has_permission("approvals:decide") or not allowed:
                return [], 0
            filters.append(Approval.document_type.in_(allowed))
        total = self._session.execute(
            select(func.count()).select_from(Approval).where(*filters)
        ).scalar_one()
        rows = (
            self._session.execute(
                select(Approval)
                .where(*filters)
                .order_by(Approval.requested_at.desc(), Approval.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), total
