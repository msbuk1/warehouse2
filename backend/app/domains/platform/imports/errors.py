"""Typed import errors carrying the row, column and message (X-29)."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ImportRowError:
    """One validation failure in a CSV batch."""

    row: int
    column: str
    message: str
    value: str | None = None

    def as_dict(self) -> dict[str, object]:
        payload: dict[str, object] = {
            "row": self.row,
            "column": self.column,
            "message": self.message,
        }
        if self.value is not None:
            payload["value"] = self.value
        return payload


class ImportValidationError(ValueError):
    """Raised when a batch fails whole-file validation."""

    def __init__(self, errors: list[ImportRowError]) -> None:
        super().__init__(f"{len(errors)} import error(s).")
        self.errors = errors


class ImportCommandError(ValueError):
    """Raised by an entity command when one row cannot be saved."""

    def __init__(self, message: str, *, column: str = "") -> None:
        super().__init__(message)
        self.message = message
        self.column = column
