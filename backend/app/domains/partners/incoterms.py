"""Delivery terms chosen from the Incoterms master table (SIT-06).

Every record that holds terms holds the same three values: the rule's code, its
version and the named place. The code and version are a foreign key to
``incoterm``, so only listed rules can be stored.
"""

from __future__ import annotations

import builtins
from collections.abc import Mapping
from typing import Any, NamedTuple

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFoundError, UnprocessableError
from app.domains.partners.models import INCOTERM_LOCATION_MAX_LENGTH, Incoterm, IncotermMixin
from app.domains.platform.audit import AuditService

INCOTERM_FIELDS = frozenset({"incoterm_code", "incoterm_version", "incoterm_location"})


class IncotermChoice(NamedTuple):
    """The delivery terms on one record; all three are None when there are none."""

    code: str | None = None
    version: str | None = None
    location: str | None = None

    @classmethod
    def from_fields(cls, fields: Mapping[str, Any]) -> IncotermChoice:
        """Read the terms from request fields; one that is left out counts as blank."""

        return cls(
            fields.get("incoterm_code"),
            fields.get("incoterm_version"),
            fields.get("incoterm_location"),
        )

    @classmethod
    def of(cls, record: IncotermMixin) -> IncotermChoice:
        """The terms that ``record`` holds."""

        return cls(record.incoterm_code, record.incoterm_version, record.incoterm_location)

    @property
    def label(self) -> str:
        """As written on a document, such as "DAP Crewe (Incoterms 2020)"; blank without a term."""

        if self.code is None:
            return ""
        return f"{' '.join(filter(None, (self.code, self.location)))} (Incoterms {self.version})"

    def store_on(self, record: IncotermMixin) -> None:
        """Write already checked terms to ``record``."""

        record.incoterm_code, record.incoterm_version, record.incoterm_location = self


NO_INCOTERM = IncotermChoice()


def incoterm_snapshot(record: IncotermMixin) -> dict[str, object]:
    """The terms on ``record`` for its audit entry."""

    return {
        "incoterm_code": record.incoterm_code,
        "incoterm_version": record.incoterm_version,
        "incoterm_location": record.incoterm_location,
    }


class IncotermService:
    """The list of rules, and the one check that every stored term passes."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def list(self) -> builtins.list[Incoterm]:
        """Every rule, newest edition first, in the order the ICC publishes them."""

        return builtins.list(
            self._session.execute(
                select(Incoterm).order_by(Incoterm.version.desc(), Incoterm.sort_order)
            ).scalars()
        )

    def get(self, code: str, version: str) -> Incoterm:
        rule = self._session.get(Incoterm, (code, version))
        if rule is None:
            raise NotFoundError("Delivery term not found.")
        return rule

    def set_active(
        self, rule: Incoterm, *, actor: str, is_active: bool, request_id: str | None = None
    ) -> Incoterm:
        """Offer or stop offering a rule. Records that already hold it keep it."""

        before = {"is_active": rule.is_active, "row_version": rule.row_version}
        rule.is_active = is_active
        rule.row_version += 1
        AuditService(self._session).record(
            actor=actor,
            action="partners.incoterm_updated",
            entity_type="incoterm",
            entity_id=f"{rule.code} {rule.version}",
            before=before,
            after={"is_active": rule.is_active, "row_version": rule.row_version},
            request_id=request_id,
        )
        self._session.flush()
        return rule

    def apply(self, record: IncotermMixin, choice: IncotermChoice) -> None:
        """Store ``choice`` on ``record``, or refuse anything not on the active list."""

        self.checked(choice, held=IncotermChoice.of(record)).store_on(record)

    def checked(
        self, choice: IncotermChoice, *, held: IncotermChoice = NO_INCOTERM
    ) -> IncotermChoice:
        """Return ``choice`` tidied, or refuse anything not on the active list.

        ``held`` is what the record has now. Its rule stays allowed after it is
        deactivated, so an old term does not block other changes.
        """

        code = (choice.code or "").strip().upper() or None
        version = (choice.version or "").strip() or None
        location = (choice.location or "").strip() or None
        if code is None or version is None:
            if code or version or location:
                raise UnprocessableError(
                    "Choose the delivery term and its version from the list.",
                    details={"field": "incoterm_code"},
                )
        else:
            self._check(code, version, location, held=(held.code, held.version) == (code, version))
        return IncotermChoice(code, version, location)

    def _check(self, code: str, version: str, location: str | None, *, held: bool) -> None:
        rule = self._session.get(Incoterm, (code, version))
        if rule is None or not (rule.is_active or held):
            raise UnprocessableError(
                f"{code} {version} is not an active delivery term.",
                details={"field": "incoterm_code"},
            )
        if rule.requires_named_place and location is None:
            raise UnprocessableError(
                f"{code} needs a named place.", details={"field": "incoterm_location"}
            )
        if location is not None and len(location) > INCOTERM_LOCATION_MAX_LENGTH:
            raise UnprocessableError(
                f"incoterm_location must be at most {INCOTERM_LOCATION_MAX_LENGTH} characters.",
                details={"field": "incoterm_location"},
            )
