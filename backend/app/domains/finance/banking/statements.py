"""Bank statement import service (feature 13 chunk 2, R2R-35).

``BankStatementService.import_statement`` is the only write path for
``bank_transaction`` rows. The template is fixed and forgiving: headers are
lowercased here (duplicates after lowering are a whole-file reject), unknown
columns are ignored, and the required columns are ``date`` plus signed
``amount`` XOR the ``debit``/``credit`` pair. Signed semantics match the
stored column: ``amount`` is taken as-is (+ received / - paid); for the
debit/credit exports standard UK convention applies — the credit column is
money in and the debit column money out, so signed = credit - debit.

Rows insert one at a time under savepoints: a dedupe unique-violation (either
chunk-1 index) counts as a duplicate and parse/validation failures land in
the rejected list with row numbers, while valid rows still commit. Services
flush without committing so routes complete the idempotency record in the
same transaction (X-10).
"""

from __future__ import annotations

import hashlib
import re
import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.finance.banking.models import BankAccount, BankTransaction
from app.domains.identity.context import ActorContext
from app.domains.platform.audit import AuditService
from app.domains.platform.imports.errors import ImportRowError
from app.domains.platform.imports.reader import CsvReader
from app.domains.platform.outbox import OutboxService

STATEMENT_IMPORT_MAX_ROWS = 10_000

_EXPECTED_COLUMNS: tuple[str, ...] = (
    "date",
    "amount",
    "debit",
    "credit",
    "reference",
    "balance",
    "external_id",
    "description",
)
_OPTIONAL_COLUMNS: tuple[str, ...] = ("reference", "balance", "external_id", "description")

_PLAIN_DECIMAL = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$")
_ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_UK_DATE = re.compile(r"^\d{2}/\d{2}/\d{4}$")


def _login(actor: str | ActorContext) -> str:
    if isinstance(actor, ActorContext):
        return actor.login
    return actor.strip()


@dataclass(frozen=True)
class StatementImportResult:
    """Counts plus per-row errors from one statement import (R2R-35)."""

    imported: int
    duplicates: int
    rejected: int
    errors: list[ImportRowError] = field(default_factory=list)

    def as_dict(self) -> dict[str, object]:
        return {
            "imported": self.imported,
            "duplicates": self.duplicates,
            "rejected": self.rejected,
            "errors": [error.as_dict() for error in self.errors],
        }


def _whole_file_reject(message: str, errors: list[ImportRowError]) -> UnprocessableError:
    payload = [error.as_dict() for error in errors]
    return UnprocessableError(
        message,
        details={
            "errors": payload,
            "rows": payload,
            "expected_columns": list(_EXPECTED_COLUMNS),
        },
    )


def _parse_date(raw: str) -> date | None:
    text = raw.strip()
    try:
        if _ISO_DATE.match(text):
            return date(int(text[0:4]), int(text[5:7]), int(text[8:10]))
        if _UK_DATE.match(text):
            return date(int(text[6:10]), int(text[3:5]), int(text[0:2]))
    except ValueError:
        return None
    return None


def _decimal_places(value: Decimal) -> int:
    exponent = value.as_tuple().exponent
    return -exponent if isinstance(exponent, int) and exponent < 0 else 0


def _parse_plain_decimal(raw: str) -> Decimal | None:
    text = raw.strip()
    if not _PLAIN_DECIMAL.match(text):
        return None
    try:
        value = Decimal(text)
    except InvalidOperation:
        return None
    if not value.is_finite() or _decimal_places(value) > 2:
        return None
    return value


def _optional_text(
    values: dict[str, str],
    column: str,
    *,
    row_number: int,
    max_length: int,
    errors: list[ImportRowError],
) -> str | None:
    raw = values.get(column, "")
    text = raw.strip() if raw else ""
    if not text:
        return None
    if len(text) > max_length:
        errors.append(
            ImportRowError(
                row=row_number,
                column=column,
                message=f"{column} must be at most {max_length} characters.",
                value=text,
            )
        )
        return None
    return text


class BankStatementService:
    """Statement CSV import onto ``bank_transaction`` (feature 13 chunk 2)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    def get_bank_account(self, bank_account_id: uuid.UUID) -> BankAccount:
        """Load the target bank account for an import, or 422 (form field)."""
        bank_account = self._session.get(BankAccount, bank_account_id)
        if bank_account is None:
            raise UnprocessableError(
                "bank_account_id does not reference an existing company bank account.",
                details={
                    "field": "bank_account_id",
                    "reason": "bank_account_not_found",
                    "bank_account_id": str(bank_account_id),
                },
            )
        if not bank_account.is_active:
            # Coordinator pin: statement import requires an active bank account.
            raise UnprocessableError(
                f"Bank account {bank_account.name!r} is inactive and cannot import statements.",
                details={
                    "field": "bank_account_id",
                    "reason": "inactive_bank_account",
                    "bank_account_id": str(bank_account.id),
                },
            )
        return bank_account

    def import_statement(
        self,
        actor: str | ActorContext,
        bank_account_id: uuid.UUID,
        file_name: str,
        content_bytes: bytes,
        *,
        request_id: str | None = None,
    ) -> StatementImportResult:
        """Import one statement CSV onto a bank account (R2R-35).

        Whole-file structural problems (missing/ambiguous required headers,
        unreadable file, row-limit breach) reject the file with a 422 listing
        the expected columns; per-row problems reject only that row.
        """
        login = _login(actor)
        bank_account = self.get_bank_account(bank_account_id)
        clean_file_name = (file_name or "").strip()[:255] or "statement.csv"
        lowercase_headers, row_length_errors = self._structural_headers(content_bytes)
        document = CsvReader(max_rows=STATEMENT_IMPORT_MAX_ROWS).read(content_bytes)
        imported_at = datetime.now(UTC)
        imported = 0
        duplicates = 0
        rejected_rows: set[int] = {error.row for error in row_length_errors}
        errors: list[ImportRowError] = list(row_length_errors)
        for row in document.rows:
            values = {header.strip().lower(): value for header, value in row.values.items()}
            parsed, row_errors = self._parse_row(
                values,
                row_number=row.row_number,
                use_pair="amount" not in lowercase_headers,
            )
            if row_errors:
                rejected_rows.add(row.row_number)
                errors.extend(row_errors)
                continue
            assert parsed is not None
            transaction = BankTransaction(
                bank_account_id=bank_account.id,
                transaction_date=parsed["transaction_date"],
                amount=parsed["amount"],
                reference=parsed["reference"],
                external_id=parsed["external_id"],
                statement_balance=parsed["statement_balance"],
                description=parsed["description"],
                import_file_name=clean_file_name,
                imported_by=login,
                imported_at=imported_at,
                created_by=login,
                updated_by=login,
            )
            try:
                with self._session.begin_nested():
                    self._session.add(transaction)
                    self._session.flush()
            except IntegrityError:
                # Either chunk-1 dedupe index fired (a re-imported line, an
                # in-file duplicate, or a colliding external_id).
                duplicates += 1
                continue
            imported += 1
        errors.sort(key=lambda error: (error.row, error.column))
        result = StatementImportResult(
            imported=imported,
            duplicates=duplicates,
            rejected=len(rejected_rows),
            errors=errors,
        )
        self._audit.record(
            actor=login,
            action="banking.statement_imported",
            entity_type="bank_account",
            entity_id=str(bank_account.id),
            after={
                "bank_account_id": str(bank_account.id),
                "file_name": clean_file_name,
                "imported": result.imported,
                "duplicates": result.duplicates,
                "rejected": result.rejected,
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type="BankStatementImported",
            aggregate_type="bank_account",
            aggregate_id=str(bank_account.id),
            payload={
                "bank_account_id": str(bank_account.id),
                "file_name": clean_file_name,
                "imported": result.imported,
                "duplicates": result.duplicates,
                "rejected": result.rejected,
                "file_sha256": hashlib.sha256(content_bytes).hexdigest(),
            },
            deduplication_key=f"bank-statement-import:{uuid.uuid4()}",
        )
        self._session.flush()
        return result

    def _structural_headers(self, content_bytes: bytes) -> tuple[set[str], list[ImportRowError]]:
        """Validate the header row; return (lowercased headers, row errors).

        Raises the whole-file 422 for unreadable files, duplicate headers
        after lowercasing, missing/ambiguous required columns and row-limit
        breaches. Row-length mismatches reported by the reader are returned
        as per-row errors instead.
        """
        document = CsvReader(max_rows=STATEMENT_IMPORT_MAX_ROWS).read(content_bytes)
        if not document.headers:
            errors = list(document.errors) or [
                ImportRowError(row=1, column="", message="File has no header row.")
            ]
            raise _whole_file_reject("Bank statement import failed validation.", errors)
        lowered = [header.strip().lower() for header in document.headers]
        seen: set[str] = set()
        duplicates: list[str] = []
        for header in lowered:
            if header in seen and header not in duplicates:
                duplicates.append(header)
            seen.add(header)
        if duplicates:
            errors = [
                ImportRowError(
                    row=1,
                    column=duplicate,
                    message=(
                        f"Duplicate header {duplicate!r} after lowercasing; "
                        "header names must be unique."
                    ),
                )
                for duplicate in duplicates
            ]
            raise _whole_file_reject("Bank statement import failed validation.", errors)
        header_set = set(lowered)
        required_errors: list[ImportRowError] = []
        if "date" not in header_set:
            required_errors.append(
                ImportRowError(row=1, column="date", message="Missing required column 'date'.")
            )
        has_amount = "amount" in header_set
        has_debit = "debit" in header_set
        has_credit = "credit" in header_set
        if has_amount and (has_debit or has_credit):
            required_errors.append(
                ImportRowError(
                    row=1,
                    column="amount",
                    message=(
                        "Supply either 'amount' or the 'debit'/'credit' pair, not both: "
                        "expected columns are date plus amount, or date plus debit and credit."
                    ),
                )
            )
        elif has_debit != has_credit:
            pair_note = "debit" if has_credit else "credit"
            required_errors.append(
                ImportRowError(
                    row=1,
                    column=pair_note,
                    message=(
                        f"Missing required column {pair_note!r}: the debit/credit pair "
                        "must be supplied together, or use a signed 'amount' column instead. "
                        "Expected columns are date plus amount, or date plus debit and credit."
                    ),
                )
            )
        elif not has_amount and not (has_debit and has_credit):
            required_errors.append(
                ImportRowError(
                    row=1,
                    column="amount",
                    message=(
                        "Missing required amount columns: expected columns are date plus "
                        "amount, or date plus debit and credit."
                    ),
                )
            )
        if required_errors:
            raise _whole_file_reject("Bank statement import failed validation.", required_errors)
        row_length_errors: list[ImportRowError] = []
        structural_errors: list[ImportRowError] = []
        for error in document.errors:
            if error.message.startswith("Expected "):
                row_length_errors.append(error)
            else:
                structural_errors.append(error)
        if structural_errors:
            raise _whole_file_reject(
                "Bank statement import failed validation.",
                [*structural_errors, *row_length_errors],
            )
        return header_set, row_length_errors

    def _parse_row(
        self,
        values: dict[str, str],
        *,
        row_number: int,
        use_pair: bool,
    ) -> tuple[dict[str, object] | None, list[ImportRowError]]:
        errors: list[ImportRowError] = []
        raw_date = values.get("date", "")
        transaction_date = _parse_date(raw_date) if raw_date.strip() else None
        if transaction_date is None:
            errors.append(
                ImportRowError(
                    row=row_number,
                    column="date",
                    message="date must be YYYY-MM-DD or DD/MM/YYYY.",
                    value=raw_date.strip() or None,
                )
            )
        amount: Decimal | None = None
        if use_pair:
            # UK export convention: credit = money in, debit = money out.
            debit_raw = values.get("debit", "")
            credit_raw = values.get("credit", "")
            debit = _parse_plain_decimal(debit_raw) if debit_raw.strip() else Decimal("0")
            credit = _parse_plain_decimal(credit_raw) if credit_raw.strip() else Decimal("0")
            if debit is None:
                errors.append(
                    ImportRowError(
                        row=row_number,
                        column="debit",
                        message="debit must be a plain decimal with at most 2 decimal places.",
                        value=debit_raw.strip() or None,
                    )
                )
            elif debit < 0:
                errors.append(
                    ImportRowError(
                        row=row_number,
                        column="debit",
                        message="debit must not be negative.",
                        value=debit_raw.strip() or None,
                    )
                )
            if credit is None:
                errors.append(
                    ImportRowError(
                        row=row_number,
                        column="credit",
                        message="credit must be a plain decimal with at most 2 decimal places.",
                        value=credit_raw.strip() or None,
                    )
                )
            elif credit < 0:
                errors.append(
                    ImportRowError(
                        row=row_number,
                        column="credit",
                        message="credit must not be negative.",
                        value=credit_raw.strip() or None,
                    )
                )
            if debit is not None and credit is not None and not errors:
                amount = credit - debit
                if amount == 0:
                    errors.append(
                        ImportRowError(
                            row=row_number,
                            column="amount",
                            message="amount must not be zero.",
                            value=(
                                f"debit={debit_raw.strip() or '0'} "
                                f"credit={credit_raw.strip() or '0'}"
                            ),
                        )
                    )
                    amount = None
        else:
            raw_amount = values.get("amount", "")
            parsed_amount = _parse_plain_decimal(raw_amount) if raw_amount.strip() else None
            if parsed_amount is None:
                errors.append(
                    ImportRowError(
                        row=row_number,
                        column="amount",
                        message="amount must be a plain decimal with at most 2 decimal places.",
                        value=raw_amount.strip() or None,
                    )
                )
            elif parsed_amount == 0:
                errors.append(
                    ImportRowError(
                        row=row_number,
                        column="amount",
                        message="amount must not be zero.",
                        value=raw_amount.strip() or None,
                    )
                )
            else:
                amount = parsed_amount
        reference = _optional_text(
            values, "reference", row_number=row_number, max_length=100, errors=errors
        )
        external_id = _optional_text(
            values, "external_id", row_number=row_number, max_length=100, errors=errors
        )
        description = _optional_text(
            values, "description", row_number=row_number, max_length=500, errors=errors
        )
        statement_balance: Decimal | None = None
        raw_balance = values.get("balance", "")
        if raw_balance.strip():
            parsed_balance = _parse_plain_decimal(raw_balance)
            if parsed_balance is None:
                errors.append(
                    ImportRowError(
                        row=row_number,
                        column="balance",
                        message="balance must be a plain decimal with at most 2 decimal places.",
                        value=raw_balance.strip() or None,
                    )
                )
            else:
                statement_balance = parsed_balance
        if errors or transaction_date is None or amount is None:
            return None, errors
        return (
            {
                "transaction_date": transaction_date,
                "amount": amount,
                "reference": reference,
                "external_id": external_id,
                "statement_balance": statement_balance,
                "description": description,
            },
            errors,
        )


__all__ = [
    "STATEMENT_IMPORT_MAX_ROWS",
    "BankStatementService",
    "StatementImportResult",
]
