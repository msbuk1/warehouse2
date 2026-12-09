"""Document-charge snapshots, overrides and posting helpers (X-28).

No document tables exist yet (features 09/10/11/15/16/17 own them), so this
module works on ``DocumentChargeSnapshot``, a dataclass whose fields mirror
``DocumentChargeMixin`` column-for-column: a future document service copies
the snapshot onto its typed row (plus its document FK) in the same
transaction. A dataclass rather than direct mixin-row construction keeps the
calculation/override rules testable now without inventing a dummy mapped
table or a polymorphic charge table (explicitly out of scope, spec step 3).

``snapshot`` is the single entry point document features will call: it
checks the definition is active and effective on the document date,
calculates through ``ChargeCalculationService``, snapshots the definition's
VAT rate via ``VatRateService.rate_on`` (with the applies-to direction check
reused from the definition service) and resolves the account through 06A
with the ``charge_definition`` dimension. Account resolution at entry uses
the read-side ``effective_for`` wrapper, so an unresolved account snapshots
as nulls and blocks only at posting (``resolve_charge_account``, GLD-12),
mirroring how entered orders precede their invoices.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.charges.calculation import ChargeCalculationService
from app.domains.charges.models import CHARGE_TRANSACTION_TYPE_BY_SIDE, ChargeDefinition
from app.domains.charges.service import require_vat_code, validate_charge_combination
from app.domains.finance.ledger.determination import (
    AccountDeterminationService,
    ResolutionContext,
    ResolvedAccount,
)
from app.domains.finance.ledger.service import VatRateService
from app.domains.platform.audit import AuditService
from app.domains.platform.money import MoneyError, line_vat, round_line_money, to_money

_FULFILMENT_TYPES = ("SHIPMENT", "RECEIPT")


@dataclass
class DocumentChargeSnapshot:
    """One document charge's snapshot, mirroring ``DocumentChargeMixin``."""

    line_number: int
    charge_definition_id: uuid.UUID | None
    definition_code: str
    definition_name: str | None
    side: str
    basis: str
    applies_per: str
    rate: Decimal
    basis_quantity: Decimal
    amount: Decimal
    vat_code_id: uuid.UUID | None
    vat_rate_pct: Decimal | None
    account_role: str
    resolved_account_id: uuid.UUID | None = None
    determination_rule_id: uuid.UUID | None = None
    override_amount: Decimal | None = None
    override_reason: str | None = None
    override_by: str | None = None
    override_at: datetime | None = None
    source_charge_id: uuid.UUID | None = None
    source_fulfilment_type: str | None = None
    source_fulfilment_id: str | None = None

    @property
    def is_overridden(self) -> bool:
        """Whether an override currently locks recalculation."""
        return self.override_amount is not None

    @property
    def recalculation_locked(self) -> bool:
        """Alias expressing the override's effect on automatic recalculation."""
        return self.is_overridden

    @property
    def effective_amount(self) -> Decimal:
        """The amount document totals use: override when set, else calculated."""
        return self.override_amount if self.override_amount is not None else self.amount

    @property
    def vat_amount(self) -> Decimal:
        """Rounded VAT on the effective amount at the snapshotted rate."""
        if self.vat_rate_pct is None:
            return Decimal("0.00")
        return line_vat(self.effective_amount, self.vat_rate_pct)

    @property
    def gross_amount(self) -> Decimal:
        """Effective amount plus its rounded VAT."""
        return round_line_money(self.effective_amount + self.vat_amount)


class DocumentChargeService:
    """Build, override and resolve document-charge snapshots (X-28)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def snapshot(
        self,
        definition: ChargeDefinition,
        lines: Sequence[Any],
        fulfilled_quantities: Mapping[int | uuid.UUID | str, Decimal | int | str] | None = None,
        *,
        document_date: date,
        line_number: int = 1,
        source_charge_id: uuid.UUID | None = None,
        source_fulfilment_type: str | None = None,
        source_fulfilment_id: str | uuid.UUID | None = None,
    ) -> DocumentChargeSnapshot:
        """Snapshot one definition onto a document as at ``document_date``."""

        if isinstance(line_number, bool) or not isinstance(line_number, int) or line_number < 1:
            raise UnprocessableError(
                "line_number must be a positive integer.", details={"field": "line_number"}
            )
        if not definition.is_active:
            raise UnprocessableError(
                f"Charge definition {definition.code!r} is inactive and cannot be used.",
                details={"field": "charge_definition_id"},
            )
        if definition.valid_from is not None and document_date < definition.valid_from:
            raise UnprocessableError(
                f"Charge definition {definition.code!r} is not effective on "
                f"{document_date.isoformat()}.",
                details={"field": "document_date"},
            )
        if definition.valid_to is not None and document_date > definition.valid_to:
            raise UnprocessableError(
                f"Charge definition {definition.code!r} is not effective on "
                f"{document_date.isoformat()}.",
                details={"field": "document_date"},
            )
        validate_charge_combination(
            definition.side, definition.applies_per, definition.account_role
        )
        calculation = ChargeCalculationService(self._session).calculate(
            definition, lines, fulfilled_quantities
        )
        clean_type, clean_id = self._validate_fulfilment_source(
            source_fulfilment_type, source_fulfilment_id
        )
        vat_rate_pct: Decimal | None = None
        if definition.vat_code_id is not None:
            vat_code = require_vat_code(self._session, definition.vat_code_id, definition.side)
            assert vat_code is not None
            vat_rate_pct = VatRateService(self._session).rate_on(vat_code, document_date)
        resolved = AccountDeterminationService(self._session).effective_for(
            ResolutionContext(
                transaction_type=CHARGE_TRANSACTION_TYPE_BY_SIDE[definition.side],
                role=definition.account_role,
                charge_definition_id=definition.id,
                on_date=document_date,
            )
        )
        return DocumentChargeSnapshot(
            line_number=line_number,
            charge_definition_id=definition.id,
            definition_code=definition.code,
            definition_name=definition.description,
            side=definition.side,
            basis=definition.basis,
            applies_per=definition.applies_per,
            rate=calculation.rate,
            basis_quantity=calculation.basis_quantity,
            amount=calculation.amount,
            vat_code_id=definition.vat_code_id,
            vat_rate_pct=vat_rate_pct,
            account_role=definition.account_role,
            resolved_account_id=resolved.account_id,
            determination_rule_id=resolved.rule.id if resolved.rule is not None else None,
            source_charge_id=source_charge_id,
            source_fulfilment_type=clean_type,
            source_fulfilment_id=clean_id,
        )

    def override(
        self,
        snapshot: DocumentChargeSnapshot,
        *,
        amount: Decimal | int | str,
        reason: str,
        actor: str,
    ) -> DocumentChargeSnapshot:
        """Override the calculated amount; a reason is mandatory (X-28)."""

        clean_reason = reason.strip() if isinstance(reason, str) else ""
        if not clean_reason:
            raise UnprocessableError(
                "An override requires a non-empty reason.",
                details={"field": "override_reason"},
            )
        if len(clean_reason) > 255:
            raise UnprocessableError(
                "override_reason must be at most 255 characters.",
                details={"field": "override_reason"},
            )
        try:
            override_amount = to_money(amount)
        except MoneyError as exc:
            raise UnprocessableError(
                f"override_amount: {exc}", details={"field": "amount"}
            ) from exc
        if override_amount < 0:
            raise UnprocessableError(
                "override amount must not be negative.", details={"field": "amount"}
            )
        before = self._override_state(snapshot)
        snapshot.override_amount = override_amount
        snapshot.override_reason = clean_reason
        snapshot.override_by = actor.strip()
        snapshot.override_at = datetime.now(UTC)
        self._audit.record(
            actor=actor,
            action="charges.document_charge_overridden",
            entity_type="document_charge",
            entity_id=str(snapshot.charge_definition_id or snapshot.definition_code),
            before=before,
            after=self._override_state(snapshot),
            reason=clean_reason,
        )
        self._session.flush()
        return snapshot

    def reset_override(
        self, snapshot: DocumentChargeSnapshot, *, actor: str
    ) -> DocumentChargeSnapshot:
        """Clear an override so automatic recalculation can resume."""

        before = self._override_state(snapshot)
        snapshot.override_amount = None
        snapshot.override_reason = None
        snapshot.override_by = None
        snapshot.override_at = None
        self._audit.record(
            actor=actor,
            action="charges.document_charge_override_reset",
            entity_type="document_charge",
            entity_id=str(snapshot.charge_definition_id or snapshot.definition_code),
            before=before,
            after=self._override_state(snapshot),
        )
        self._session.flush()
        return snapshot

    @staticmethod
    def billable_order_charges(
        snapshots: Sequence[DocumentChargeSnapshot],
        already_billed_source_ids: set[uuid.UUID | str],
    ) -> list[DocumentChargeSnapshot]:
        """ORDER-per charges not yet billed (billed exactly once, X-28).

        A snapshot's billing identity is its ``source_charge_id`` when it is
        an invoice copy of an order charge, else its ``charge_definition_id``
        (one order charge per definition per order).
        """

        billed = {str(value) for value in already_billed_source_ids}
        billable: list[DocumentChargeSnapshot] = []
        for snapshot in snapshots:
            if snapshot.applies_per != "ORDER":
                continue
            identity = snapshot.source_charge_id or snapshot.charge_definition_id
            if identity is not None and str(identity) in billed:
                continue
            billable.append(snapshot)
        return billable

    def resolve_charge_account(
        self, definition: ChargeDefinition, on_date: date | None = None
    ) -> ResolvedAccount:
        """Resolve the posting account for a charge at invoice time.

        Purchase charges resolve an expense role and sales charges the
        revenue role (P2P-25, O2C-37): determination's role metadata already
        refuses inventory/COGS-shaped accounts for these roles, and the
        postcondition asserts keep that guarantee at this seam until the
        invoice aggregates post through it.
        """

        resolved = AccountDeterminationService(self._session).resolve(
            ResolutionContext(
                transaction_type=CHARGE_TRANSACTION_TYPE_BY_SIDE[definition.side],
                role=definition.account_role,
                charge_definition_id=definition.id,
                on_date=on_date,
            )
        )
        assert resolved.account is not None
        if definition.side == "PURCHASE":
            assert definition.account_role in {"PURCHASE_EXPENSE", "FREIGHT_IN"}
            assert resolved.account.account_type == "EXPENSE"
        else:
            assert definition.account_role == "SALES_REVENUE"
            assert resolved.account.account_type == "REVENUE"
        return resolved

    # -- helpers --------------------------------------------------------------

    @staticmethod
    def _validate_fulfilment_source(
        source_type: str | None, source_id: str | uuid.UUID | None
    ) -> tuple[str | None, str | None]:
        if source_type is None and source_id is None:
            return None, None
        clean_type = source_type.strip().upper() if isinstance(source_type, str) else ""
        if clean_type not in _FULFILMENT_TYPES:
            raise UnprocessableError(
                "source_fulfilment_type must be SHIPMENT or RECEIPT.",
                details={"field": "source_fulfilment_type"},
            )
        clean_id = str(source_id).strip() if source_id is not None else ""
        if not clean_id or len(clean_id) > 64:
            raise UnprocessableError(
                "source_fulfilment_id must be present when a fulfilment source is given.",
                details={"field": "source_fulfilment_id"},
            )
        return clean_type, clean_id

    @staticmethod
    def _override_state(snapshot: DocumentChargeSnapshot) -> dict[str, object]:
        return {
            "definition_code": snapshot.definition_code,
            "amount": snapshot.amount,
            "override_amount": snapshot.override_amount,
            "override_reason": snapshot.override_reason,
            "override_by": snapshot.override_by,
            "override_at": snapshot.override_at,
        }


__all__ = [
    "DocumentChargeService",
    "DocumentChargeSnapshot",
]
