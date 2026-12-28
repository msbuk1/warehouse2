"""Document identity, state, numbering and lineage contracts.

This module owns:

* document number generation through a row-locked sequence (X-09);
* ETag/version helpers for editable aggregates (X-11);
* the typed line-lineage contract and rollup helpers (X-27);
* the ``document_chain`` read-model contract and ``DocumentChainService``.

The ``document_chain`` view is created by migration ``20261206_0002`` with the
canonical column shape and no rows. Each document slice adds its branch to the
view in its own migration. The view is derived from typed line links and is
never written directly.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from enum import IntEnum, StrEnum
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.domains.platform.models import DocumentSequence
from app.domains.platform.quantity import to_quantity

DocumentId = str


class DocumentStatus(IntEnum):
    """Shared status codes used by purchase and sales documents (X-25)."""

    PLANNED = 10
    ENTERED = 20
    CONFIRMED = 30
    ACKNOWLEDGED = 30
    CLOSED = 90
    CANCELLED = 99


STATUS_LABELS: dict[int, str] = {
    DocumentStatus.PLANNED: "Planned",
    DocumentStatus.ENTERED: "Entered",
    DocumentStatus.CONFIRMED: "Confirmed",
    DocumentStatus.CLOSED: "Closed",
    DocumentStatus.CANCELLED: "Cancelled",
}


class DocumentError(ValueError):
    """Base class for document contract failures."""


class DocumentNumberError(DocumentError):
    """A document type or number sequence is invalid."""


class ETagMismatchError(DocumentError):
    """The supplied ``If-Match`` value does not match the current version."""


class LineageError(DocumentError):
    """A lineage link is missing, inconsistent or immutable."""


_DOCUMENT_PREFIXES: dict[str, str] = {}


def register_document_prefix(document_type: str, prefix: str) -> None:
    """Register the number prefix for a document type.

    Later slices call this once at import time. Registration is explicit so a
    typo cannot silently generate an ambiguous number.
    """

    normalised_type = document_type.strip().upper()
    normalised_prefix = prefix.strip().upper()
    if not normalised_type:
        raise DocumentNumberError("document_type must not be blank.")
    if not re.fullmatch(r"[A-Z0-9]{1,12}", normalised_prefix):
        raise DocumentNumberError("Document prefix must be 1-12 letters or digits.")
    _DOCUMENT_PREFIXES[normalised_type] = normalised_prefix


def document_prefix(document_type: str) -> str:
    """Return the registered prefix for ``document_type``."""

    try:
        return _DOCUMENT_PREFIXES[document_type.strip().upper()]
    except KeyError as exc:
        raise DocumentNumberError(f"No number prefix registered for {document_type!r}.") from exc


def format_document_number(prefix: str, document_date: date, number: int) -> str:
    """Format ``PREFIX-YYYYMMDD-NNN``."""

    if number < 1:
        raise DocumentNumberError("Document number must be positive.")
    return f"{prefix}-{document_date:%Y%m%d}-{number:03d}"


class DocumentNumberService:
    """Generate document numbers with a row-locked sequence row (X-09).

    The sequence is keyed by document type and day. The row lock serialises
    concurrent callers; the unique constraint on the key handles the first
    insertion race. Numbers are consumed when a document is created and are
    never released by cancellation.
    """

    def __init__(self, session: Session) -> None:
        self._session = session

    def next_number(self, document_type: str, document_date: date) -> str:
        prefix = document_prefix(document_type)
        key = (document_type.strip().upper(), document_date)

        statement = (
            select(DocumentSequence)
            .where(
                DocumentSequence.document_type == key[0],
                DocumentSequence.sequence_date == document_date,
            )
            .with_for_update()
        )
        sequence = self._session.execute(statement).scalar_one_or_none()

        if sequence is None:
            try:
                with self._session.begin_nested():
                    sequence = DocumentSequence(
                        document_type=key[0],
                        sequence_date=document_date,
                        last_number=1,
                    )
                    self._session.add(sequence)
                    self._session.flush()
                number = 1
            except IntegrityError:
                sequence = self._session.execute(statement).scalar_one()
                sequence.last_number += 1
                self._session.flush()
                number = sequence.last_number
        else:
            sequence.last_number += 1
            self._session.flush()
            number = sequence.last_number

        return format_document_number(prefix, document_date, number)


def etag_for_version(version: int) -> str:
    """Return a strong HTTP ETag for an optimistic-lock version."""

    if version < 1:
        raise DocumentError("version must be at least 1.")
    return f'"{version}"'


_ETAG_ENCODING_SUFFIX = re.compile(r"-(?:gzip|zstd|br|deflate|identity)$", re.IGNORECASE)


def _normalise_etag_tag(value: str) -> str:
    """Return the opaque version tag, ignoring proxy encoding suffixes.

    A compressing reverse proxy such as Caddy rewrites a response ETag from
    ``"2"`` to ``"2-gzip"`` or ``"2-zstd"``; the client sends that rewritten
    value back in ``If-Match``, so the encoding suffix must not defeat the
    version comparison.
    """

    tag = value.strip()
    if tag[:2].lower() == "w/":
        tag = tag[2:].strip()
    tag = tag.strip('"').strip()
    return _ETAG_ENCODING_SUFFIX.sub("", tag).strip()


def if_match_matches(header_value: str | None, current_version: int) -> bool:
    """Return whether an ``If-Match`` header matches ``current_version``."""

    if header_value is None or not header_value.strip():
        return False
    if header_value.strip() == "*":
        return True
    current = str(current_version)
    return any(_normalise_etag_tag(candidate) == current for candidate in header_value.split(","))


def ensure_if_match(header_value: str | None, current_version: int) -> None:
    """Raise ``ETagMismatchError`` unless the precondition matches."""

    if not if_match_matches(header_value, current_version):
        raise ETagMismatchError(f"If-Match does not match the current version ({current_version}).")


class LineageRelationship(StrEnum):
    """The typed relationship between a child line and its source line."""

    FULFILS = "FULFILS"
    BILLS = "BILLS"
    CORRECTS = "CORRECTS"
    ALLOCATES = "ALLOCATES"
    RELEASES = "RELEASES"
    RECEIVES = "RECEIVES"


@dataclass(frozen=True)
class SourceLineReference:
    """A typed reference from a generated line to its source line (X-27)."""

    document_type: str
    document_id: DocumentId
    line_id: str
    relationship: LineageRelationship
    quantity: Decimal | None = None

    def __post_init__(self) -> None:
        if not self.document_type.strip():
            raise LineageError("source document_type is required.")
        if not self.document_id.strip():
            raise LineageError("source document_id is required.")
        if not self.line_id.strip():
            raise LineageError(
                "A generated line must reference the source line, not only the header."
            )
        if self.quantity is not None and self.quantity < 0:
            raise LineageError("Source line quantity must not be negative.")


def validate_generated_line(reference: SourceLineReference | None) -> SourceLineReference:
    """Ensure a generated line carries a complete source-line reference."""

    if reference is None:
        raise LineageError("A generated line must reference its source line (X-27).")
    return reference


def validate_child_line_header(
    *,
    source_header_id: DocumentId,
    source_line_header_id: DocumentId,
) -> None:
    """Ensure the referenced source line belongs to the stated source header."""

    if not source_header_id.strip() or not source_line_header_id.strip():
        raise LineageError("Source header and source line header are required.")
    if source_header_id != source_line_header_id:
        raise LineageError(
            "The child line references a line that does not belong to the source header."
        )


def ensure_link_is_immutable(*, posted: bool) -> None:
    """Reject writes to lineage links once the child document has posted."""

    if posted:
        raise LineageError("Document lineage links are immutable after posting.")


def rollup_parent_counter(children: Iterable[Decimal], uom_code: str) -> Decimal:
    """Sum child line quantities into an authoritative parent counter.

    ``uom_code`` is required: defaulting it would silently quantise a weight
    rollup as whole units when the caller forgets the unit.
    """

    total = Decimal(0)
    for child in children:
        if child < 0:
            raise LineageError("Child line quantities must not be negative.")
        total += to_quantity(child, uom_code)
    return to_quantity(total, uom_code)


@dataclass(frozen=True)
class DocumentChainLink:
    """One directed link from an upstream line to a downstream line."""

    upstream_document_type: str
    upstream_document_id: DocumentId
    upstream_line_id: str
    downstream_document_type: str
    downstream_document_id: DocumentId
    downstream_line_id: str
    relationship: str
    quantity: Decimal
    created_at: Any | None = None

    @property
    def key(self) -> tuple[str, str, str, str, str, str, str]:
        return (
            self.upstream_document_type,
            self.upstream_document_id,
            self.upstream_line_id,
            self.downstream_document_type,
            self.downstream_document_id,
            self.downstream_line_id,
            self.relationship,
        )


@dataclass(frozen=True)
class RelatedDocument:
    """A document reached while walking the chain, with its direction."""

    document_type: str
    document_id: DocumentId
    direction: str
    line_id: str
    relationship: str
    quantity: Decimal


_VIEW_NAME_PATTERN = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")

_CHAIN_SELECT = """
SELECT
    upstream_document_type,
    upstream_document_id,
    upstream_line_id,
    downstream_document_type,
    downstream_document_id,
    downstream_line_id,
    relationship,
    quantity,
    created_at
FROM {view_name}
"""


class DocumentChainService:
    """Query the derived ``document_chain`` read model.

    The service is read-only. Callers provide ``view_name`` only in tests that
    build an isolated chain view; production code always uses ``document_chain``.
    """

    def __init__(self, session: Session, *, view_name: str = "document_chain") -> None:
        if not _VIEW_NAME_PATTERN.fullmatch(view_name):
            raise ValueError("Invalid document chain view name.")
        self._session = session
        self._view_name = view_name

    def _links(self, where_clause: str, params: dict[str, str]) -> list[DocumentChainLink]:
        statement = text(_CHAIN_SELECT.format(view_name=self._view_name) + f"WHERE {where_clause}")
        rows = self._session.execute(statement, params).mappings().all()
        return [
            DocumentChainLink(
                upstream_document_type=row["upstream_document_type"],
                upstream_document_id=str(row["upstream_document_id"]),
                upstream_line_id=str(row["upstream_line_id"]),
                downstream_document_type=row["downstream_document_type"],
                downstream_document_id=str(row["downstream_document_id"]),
                downstream_line_id=str(row["downstream_line_id"]),
                relationship=row["relationship"],
                quantity=row["quantity"],
                created_at=row["created_at"],
            )
            for row in rows
        ]

    def links_for_document(
        self, document_type: str, document_id: DocumentId
    ) -> list[DocumentChainLink]:
        """Return every direct link touching a document, in either direction."""

        return self._links(
            "(upstream_document_type = :document_type AND upstream_document_id = :document_id) "
            "OR (downstream_document_type = :document_type "
            "AND downstream_document_id = :document_id)",
            {"document_type": document_type, "document_id": document_id},
        )

    def upstream_documents(
        self, document_type: str, document_id: DocumentId
    ) -> list[DocumentChainLink]:
        """Return links where the document is the downstream (child) side."""

        return self._links(
            "downstream_document_type = :document_type AND downstream_document_id = :document_id",
            {"document_type": document_type, "document_id": document_id},
        )

    def downstream_documents(
        self, document_type: str, document_id: DocumentId
    ) -> list[DocumentChainLink]:
        """Return links where the document is the upstream (parent) side."""

        return self._links(
            "upstream_document_type = :document_type AND upstream_document_id = :document_id",
            {"document_type": document_type, "document_id": document_id},
        )

    def traverse(
        self,
        document_type: str,
        document_id: DocumentId,
        *,
        direction: str = "both",
        max_depth: int = 8,
    ) -> list[DocumentChainLink]:
        """Walk the chain upstream, downstream or both, breadth first."""

        if direction not in {"upstream", "downstream", "both"}:
            raise ValueError("direction must be 'upstream', 'downstream' or 'both'.")
        if max_depth < 1 or max_depth > 32:
            raise ValueError("max_depth must be between 1 and 32.")

        links: list[DocumentChainLink] = []
        seen_links: set[tuple[str, str, str, str, str, str, str]] = set()
        frontier: set[tuple[str, DocumentId]] = {(document_type, document_id)}
        seen_documents: set[tuple[str, DocumentId]] = set(frontier)

        for _ in range(max_depth):
            next_frontier: set[tuple[str, DocumentId]] = set()
            for current_type, current_id in frontier:
                candidates: list[DocumentChainLink] = []
                if direction in {"upstream", "both"}:
                    candidates.extend(self.upstream_documents(current_type, current_id))
                if direction in {"downstream", "both"}:
                    candidates.extend(self.downstream_documents(current_type, current_id))
                for link in candidates:
                    if link.key not in seen_links:
                        seen_links.add(link.key)
                        links.append(link)
                    if direction in {"upstream", "both"}:
                        upstream = (link.upstream_document_type, link.upstream_document_id)
                        if upstream not in seen_documents:
                            next_frontier.add(upstream)
                            seen_documents.add(upstream)
                    if direction in {"downstream", "both"}:
                        downstream = (link.downstream_document_type, link.downstream_document_id)
                        if downstream not in seen_documents:
                            next_frontier.add(downstream)
                            seen_documents.add(downstream)
            if not next_frontier:
                break
            frontier = next_frontier

        return links

    def related_documents(
        self,
        document_type: str,
        document_id: DocumentId,
        *,
        direction: str = "both",
        max_depth: int = 8,
    ) -> list[RelatedDocument]:
        """Flatten the traversed chain into one row per related document."""

        if direction not in {"upstream", "downstream", "both"}:
            raise ValueError("direction must be 'upstream', 'downstream' or 'both'.")
        if max_depth < 1 or max_depth > 32:
            raise ValueError("max_depth must be between 1 and 32.")

        found: dict[tuple[str, DocumentId], RelatedDocument] = {}
        start = (document_type, document_id)
        frontier = {start}
        visited = {start}

        for _ in range(max_depth):
            next_frontier: set[tuple[str, DocumentId]] = set()
            for current_type, current_id in frontier:
                if direction in {"upstream", "both"}:
                    for link in self.upstream_documents(current_type, current_id):
                        key = (link.upstream_document_type, link.upstream_document_id)
                        found.setdefault(
                            key,
                            RelatedDocument(
                                document_type=link.upstream_document_type,
                                document_id=link.upstream_document_id,
                                direction="upstream",
                                line_id=link.upstream_line_id,
                                relationship=link.relationship,
                                quantity=link.quantity,
                            ),
                        )
                        if key not in visited:
                            next_frontier.add(key)
                            visited.add(key)
                if direction in {"downstream", "both"}:
                    for link in self.downstream_documents(current_type, current_id):
                        key = (link.downstream_document_type, link.downstream_document_id)
                        found.setdefault(
                            key,
                            RelatedDocument(
                                document_type=link.downstream_document_type,
                                document_id=link.downstream_document_id,
                                direction="downstream",
                                line_id=link.downstream_line_id,
                                relationship=link.relationship,
                                quantity=link.quantity,
                            ),
                        )
                        if key not in visited:
                            next_frontier.add(key)
                            visited.add(key)
            if not next_frontier:
                break
            frontier = next_frontier

        return list(found.values())
