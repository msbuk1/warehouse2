"""Approval aggregate service (X-26).

An approval is a separate record. It never changes the document's status and
it is not a boolean. The document's owning use case reads
``ApprovalPolicyService.requires_approval`` and reacts to the decision.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import (
    ConflictError,
    NotFoundError,
    PermissionDeniedError,
    ReauthenticationRequiredError,
    UnprocessableError,
)
from app.domains.identity.context import ActorContext
from app.domains.identity.models import Approval, ApprovalThreshold, AppUser, UserPermission
from app.domains.identity.policy import (
    ADMINISTRATOR_CODE,
    APPROVAL_DOCUMENT_POLICIES,
    EVENT_DOCUMENT_TYPES,
    ApprovalDocumentPolicy,
)
from app.domains.platform.audit import AuditService

THRESHOLD_OVERRIDE_PERMISSION = "approvals:override:threshold"
SEGREGATION_OVERRIDE_PERMISSION = "approvals:override:segregation"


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
        """Return ``(required, threshold)`` for the owning use case.

        A missing configuration row fails closed: the document still needs an
        approval, even though no threshold value is available. The seed creates
        a zero-threshold row for every allowed document type so administrators
        can adjust the real values.
        """

        threshold = self.threshold_for(document_type)
        if threshold is None:
            return True, None
        if not threshold.requires_approval:
            return False, threshold.threshold
        return value >= threshold.threshold, threshold.threshold


class ApprovalService:
    """Create, decide and read approval records."""

    def __init__(self, session: Session, settings: Settings) -> None:
        self._session = session
        self._settings = settings
        self._audit = AuditService(session)
        self._policy = ApprovalPolicyService(session)

    def _ensure_fresh_reauthentication(self, actor: ActorContext) -> None:
        """Reject a threshold override without recent password (and TOTP) confirmation."""

        moment = datetime.now(UTC)
        if actor.reauthenticated_at is None or moment - actor.reauthenticated_at > timedelta(
            minutes=self._settings.reauthentication_minutes
        ):
            raise ReauthenticationRequiredError()

    def get(self, approval_id: uuid.UUID) -> Approval:
        approval = self._session.get(Approval, approval_id)
        if approval is None:
            raise NotFoundError("Approval not found.")
        return approval

    def get_for_update(self, approval_id: uuid.UUID) -> Approval:
        """Load an approval and lock its row for a decision (X-15, X-26)."""

        approval = self._session.execute(
            select(Approval)
            .where(Approval.id == approval_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if approval is None:
            raise NotFoundError("Approval not found.")
        return approval

    def _has_explicit_override(self, actor: ActorContext, permission: str) -> bool:
        """An override counts only when it is granted directly, with a reason."""

        if permission not in actor.explicit_permissions:
            return False
        reason = self._session.execute(
            select(UserPermission.reason).where(
                UserPermission.user_id == actor.user_id,
                UserPermission.permission_code == permission,
            )
        ).scalar_one_or_none()
        return reason is not None and bool(reason.strip())

    def ensure_document_scope(
        self, actor: ActorContext, document_type: str
    ) -> ApprovalDocumentPolicy:
        """Require the generic decision scope and the document-type approve scope."""

        if not actor.has_permission("approvals:decide"):
            raise PermissionDeniedError(
                "You do not have permission to decide approvals.",
                details={"required_scope": "approvals:decide"},
            )
        policy = self._policy.policy_for(document_type)
        if not actor.has_permission(policy.approve_permission):
            raise PermissionDeniedError(
                "You do not have permission to approve this document type.",
                details={"required_scope": policy.approve_permission},
            )
        return policy

    def request(
        self,
        *,
        actor: ActorContext,
        document_type: str,
        document_id: str,
        document_created_by_user_id: uuid.UUID,
        value: Decimal,
        reason: str | None = None,
        request_id: str | None = None,
    ) -> Approval:
        """Create a pending approval for a document the caller owns.

        Contract: this method is for the owning document use case only. There
        is no public HTTP endpoint that creates approvals. The use case passes
        the authenticated actor, the document's real creator and its real
        value; neither the creator nor the value may come from a request body.
        A reason of at least three characters is mandatory and is audited.
        """

        policy = self._policy.policy_for(document_type)
        if not actor.has_permission("approvals:request"):
            raise PermissionDeniedError(
                "You do not have permission to request approvals.",
                details={"required_scope": "approvals:request"},
            )
        if not actor.has_permission(policy.create_permission):
            raise PermissionDeniedError(
                "You do not have permission to request approval for this document.",
                details={"required_scope": policy.create_permission},
            )
        creator = self._session.get(AppUser, document_created_by_user_id)
        if creator is None:
            raise UnprocessableError("The document creator is not a known user.")
        if value < 0:
            raise UnprocessableError("An approval value cannot be negative.")
        cleaned_reason = (reason or "").strip()
        if len(cleaned_reason) < 3:
            raise UnprocessableError(
                "A reason of at least 3 characters is required for an approval request.",
                details={"required_field": "reason"},
            )
        threshold = self._policy.threshold_for(document_type)
        # Fail closed: a missing configuration row (threshold is None) has no
        # threshold to undercut, so the approval is recorded with a zero value.
        threshold_value = threshold.threshold if threshold is not None else Decimal("0.0000")
        threshold_override = False
        if threshold is not None and (
            not threshold.requires_approval or value < threshold.threshold
        ):
            if not self._has_explicit_override(actor, THRESHOLD_OVERRIDE_PERMISSION):
                raise UnprocessableError(
                    "Approval is not required for this document at its value.",
                    details={
                        "threshold": str(threshold.threshold),
                        "value": str(value),
                        "requires_approval": threshold.requires_approval,
                    },
                )
            self._ensure_fresh_reauthentication(actor)
            threshold_override = True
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
            document_created_by_user_id=creator.id,
            threshold=threshold_value,
            value=value,
            reason=cleaned_reason,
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
                "requested_by": approval.requested_by,
                "document_created_by_user_id": approval.document_created_by_user_id,
                "threshold_override": threshold_override,
            },
            reason=cleaned_reason,
            request_id=request_id,
            privileged=threshold_override,
        )
        self._session.commit()
        return approval

    def set_threshold(
        self,
        *,
        actor: ActorContext,
        document_type: str,
        threshold: Decimal,
        currency: str,
        requires_approval: bool,
        request_id: str | None = None,
    ) -> ApprovalThreshold:
        """Change the per-document threshold; only an administrator may do so."""

        if ADMINISTRATOR_CODE not in actor.roles:
            raise PermissionDeniedError(
                "Only an administrator may change approval thresholds.",
                details={"required_role": ADMINISTRATOR_CODE},
            )
        self._policy.policy_for(document_type)
        existing = self._policy.threshold_for(document_type)
        before = (
            {
                "threshold": str(existing.threshold),
                "currency": existing.currency,
                "requires_approval": existing.requires_approval,
                "updated_by": existing.updated_by,
            }
            if existing is not None
            else None
        )
        if existing is None:
            existing = ApprovalThreshold(
                document_type=document_type,
                threshold=threshold,
                currency=currency,
                requires_approval=requires_approval,
                updated_by=actor.login,
            )
            self._session.add(existing)
        else:
            existing.threshold = threshold
            existing.currency = currency
            existing.requires_approval = requires_approval
            existing.updated_by = actor.login
        self._session.flush()
        self._audit.record(
            actor=actor.login,
            action="approval.threshold_changed",
            entity_type="approval_threshold",
            entity_id=document_type,
            before=before,
            after={
                "threshold": str(threshold),
                "currency": currency,
                "requires_approval": requires_approval,
                "updated_by": actor.login,
            },
            reason="Approval threshold configuration changed.",
            request_id=request_id,
            privileged=True,
        )
        self._session.commit()
        return existing

    def decide(
        self,
        *,
        actor: ActorContext,
        approval_id: uuid.UUID,
        decision: str,
        reason: str,
        request_id: str | None = None,
    ) -> Approval:
        cleaned_reason = (reason or "").strip()
        if len(cleaned_reason) < 3:
            raise UnprocessableError(
                "A reason of at least 3 characters is required for a decision.",
                details={"required_field": "reason"},
            )
        # No fresh re-authentication for a decision (issue 153): the decider
        # is already signed in, and permission, segregation-of-duties and
        # state checks below govern who may decide.
        approval = self.get_for_update(approval_id)
        if approval.status != "PENDING":
            raise ConflictError("This approval has already been decided.")
        if decision not in {"APPROVED", "REJECTED"}:
            raise UnprocessableError("Decision must be APPROVED or REJECTED.")
        policy = self.ensure_document_scope(actor, approval.document_type)
        creator_unknown = approval.document_created_by_user_id is None
        self_approval = (
            not creator_unknown and approval.document_created_by_user_id == actor.user_id
        )
        needs_segregation_override = creator_unknown or self_approval
        if needs_segregation_override and not self._has_explicit_override(
            actor, SEGREGATION_OVERRIDE_PERMISSION
        ):
            raise PermissionDeniedError(
                "The approver cannot decide this record without an explicit "
                "segregation override because the document creator is the same "
                "user or is unknown.",
                details={
                    "required_explicit_permission": SEGREGATION_OVERRIDE_PERMISSION,
                    "document_created_by_user_id": (
                        str(approval.document_created_by_user_id)
                        if approval.document_created_by_user_id is not None
                        else None
                    ),
                    "creator_unknown": creator_unknown,
                },
            )
        moment = datetime.now(UTC)
        approval.status = decision
        approval.decided_by = actor.login
        approval.decided_at = moment
        approval.decision_reason = cleaned_reason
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
                "decision_reason": cleaned_reason,
                "document_created_by_user_id": approval.document_created_by_user_id,
                "creator_unknown": creator_unknown,
                "self_approval": self_approval,
                "segregation_override": needs_segregation_override,
                "required_scope": policy.approve_permission,
            },
            reason=cleaned_reason,
            request_id=request_id,
            privileged=needs_segregation_override,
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
