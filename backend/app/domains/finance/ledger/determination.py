"""GL account determination (GLD-01..GLD-12, ADR-0010).

``AccountDeterminationService`` is the only account-selection path for a
posting (GLD-01): posting use cases call ``resolve`` with a role and the
dimensions of the line/header and never hard-code a nominal code. Rules live
in ``account_determination_rule``; company-level GRNI/VAT-clearing/year-end
accounts live on the singleton ``CompanyAccountingSetting`` (GLD-06, GLD-07);
VAT output/input accounts live on the VAT code (GLD-06). Services flush
without committing so routes complete the idempotency record in the same
transaction (X-10), mirroring the other ledger services.

Role metadata below is aligned to the seeded canonical accounts (migration
0017 / ``CHART_SEED``): 1200 AR, 1300 Inventory, 2100 AP and 2150 GRNI
are control accounts; 2200 VAT Output and 1420 VAT Input are not. Hence
``INVENTORY`` requires a control account and the VAT roles do not.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import date
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product, ProductCategory
from app.domains.charges.models import ChargeDefinition
from app.domains.finance.ledger.models import (
    ACCOUNT_ROLES,
    DETERMINATION_TRANSACTION_TYPES,
    Account,
    AccountDeterminationRule,
    CompanyAccountingSetting,
    VatCode,
)
from app.domains.partners.models import Customer, CustomerGroup, Supplier
from app.domains.platform.audit import AuditService, json_safe
from app.domains.platform.listing import parse_sort
from app.domains.warehouse.models import Warehouse

# Dimension columns a rule may scope on, in scope-tuple order. Feature 06C
# adds ``charge_definition_id`` for the charge roles (GLD-03/GLD-04 note).
DIMENSION_COLUMNS: tuple[str, ...] = (
    "warehouse_id",
    "product_category_code",
    "product_id",
    "supplier_id",
    "customer_id",
    "customer_group_id",
    "country",
    "charge_definition_id",
)

# Specificity weights (GLD-04): charge definition (90, the most targeted
# dimension: a charge-definition rule names exactly one charge) > product >
# category > customer/supplier > warehouse > customer group > country >
# company default (0). A rule's score is the sum of the weights of the
# dimensions it sets.
DIMENSION_WEIGHTS: dict[str, int] = {
    "charge_definition_id": 90,
    "product_id": 80,
    "product_category_code": 40,
    "customer_id": 30,
    "supplier_id": 30,
    "warehouse_id": 20,
    "customer_group_id": 15,
    "country": 10,
}


# ``supplier_group`` is deliberately absent: no supplier-group master exists,
# so AP control scopes on supplier/country only (GLD-05).
@dataclass(frozen=True)
class RoleMetadata:
    """Allowed account types, control flag and dimensions for one role."""

    account_types: frozenset[str]
    requires_control: bool
    dimensions: frozenset[str]


ROLE_METADATA: dict[str, RoleMetadata] = {
    "INVENTORY": RoleMetadata(
        frozenset({"ASSET"}),
        True,
        frozenset({"product_id", "product_category_code", "warehouse_id"}),
    ),
    "COGS": RoleMetadata(
        frozenset({"EXPENSE"}),
        False,
        frozenset({"product_id", "product_category_code", "warehouse_id"}),
    ),
    "SALES_REVENUE": RoleMetadata(
        frozenset({"REVENUE"}),
        False,
        frozenset(
            {
                "product_id",
                "product_category_code",
                "warehouse_id",
                "customer_id",
                "customer_group_id",
                "country",
                "charge_definition_id",
            }
        ),
    ),
    "SALES_RETURNS": RoleMetadata(
        frozenset({"REVENUE"}),
        False,
        frozenset(
            {
                "product_id",
                "product_category_code",
                "warehouse_id",
                "customer_id",
                "customer_group_id",
                "country",
            }
        ),
    ),
    "PURCHASE_EXPENSE": RoleMetadata(
        frozenset({"EXPENSE"}),
        False,
        frozenset(
            {
                "product_id",
                "product_category_code",
                "warehouse_id",
                "supplier_id",
                "country",
                "charge_definition_id",
            }
        ),
    ),
    "PURCHASE_RETURNS": RoleMetadata(
        frozenset({"EXPENSE"}),
        False,
        frozenset({"product_id", "product_category_code", "warehouse_id", "supplier_id"}),
    ),
    "GRNI": RoleMetadata(frozenset({"LIABILITY"}), True, frozenset()),
    "PURCHASE_PRICE_VARIANCE": RoleMetadata(
        frozenset({"EXPENSE"}),
        False,
        frozenset({"product_id", "product_category_code", "warehouse_id", "supplier_id"}),
    ),
    "STOCK_ADJUSTMENT_EXPENSE": RoleMetadata(
        frozenset({"EXPENSE"}),
        False,
        frozenset({"product_id", "product_category_code", "warehouse_id"}),
    ),
    "AR_CONTROL": RoleMetadata(
        frozenset({"ASSET"}), True, frozenset({"customer_id", "customer_group_id", "country"})
    ),
    "AP_CONTROL": RoleMetadata(
        frozenset({"LIABILITY"}), True, frozenset({"supplier_id", "country"})
    ),
    "VAT_OUTPUT": RoleMetadata(frozenset({"LIABILITY"}), False, frozenset()),
    "VAT_INPUT": RoleMetadata(frozenset({"ASSET"}), False, frozenset()),
    "VAT_CLEARING": RoleMetadata(frozenset({"LIABILITY", "ASSET"}), False, frozenset()),
    "YEAR_END_CLEARING": RoleMetadata(frozenset({"EQUITY"}), False, frozenset()),
    "BANK_CHARGES": RoleMetadata(frozenset({"EXPENSE"}), False, frozenset()),
    # The cash-at-bank GL account a payment/receipt settles through (R2R-30):
    # feature 13 owns company bank accounts, so until then this role carries
    # the single company-default bank account (seeded to system account 1100).
    "BANK": RoleMetadata(frozenset({"ASSET"}), False, frozenset()),
    # Bank interest received (feature 13, R2R-37): revenue side of the
    # interest posting, seeded to system account 4160.
    "BANK_INTEREST_INCOME": RoleMetadata(frozenset({"REVENUE"}), False, frozenset()),
    "INTEREST": RoleMetadata(frozenset({"EXPENSE"}), False, frozenset()),
    "WRITE_OFF": RoleMetadata(frozenset({"EXPENSE"}), False, frozenset()),
    "FREIGHT_IN": RoleMetadata(
        frozenset({"EXPENSE"}),
        False,
        frozenset(
            {
                "product_id",
                "product_category_code",
                "warehouse_id",
                "supplier_id",
                "charge_definition_id",
            }
        ),
    ),
    "FREIGHT_OUT": RoleMetadata(
        frozenset({"EXPENSE"}),
        False,
        frozenset({"product_id", "product_category_code", "warehouse_id", "customer_id"}),
    ),
    # Exchange differences (feature 32): realised on the GRNI/invoice rate
    # split, unrealised on the monthly revaluation. Both post to expense-side
    # accounts; gains are credits, mirroring the PPV sign convention.
    "FX_REALISED": RoleMetadata(
        frozenset({"EXPENSE"}),
        False,
        frozenset(
            {"product_id", "product_category_code", "warehouse_id", "supplier_id", "customer_id"}
        ),
    ),
    "FX_UNREALISED": RoleMetadata(
        frozenset({"EXPENSE"}),
        False,
        frozenset({"supplier_id", "customer_id"}),
    ),
}

assert set(ROLE_METADATA) == set(ACCOUNT_ROLES)

# Roles whose account lives on the company settings row (GLD-06, GLD-07).
SETTINGS_ROLE_COLUMNS: dict[str, str] = {
    "GRNI": "grni_account_id",
    "VAT_CLEARING": "vat_clearing_account_id",
    "YEAR_END_CLEARING": "year_end_clearing_account_id",
}

# Company-default GENERIC rules seeded by migration 0019 / the test mirror.
# Issue 112 renumbers the out-of-band defaults and wires the previously
# unseeded roles (PURCHASE_EXPENSE, SALES_RETURNS, PURCHASE_RETURNS,
# FREIGHT_IN, FREIGHT_OUT); INTEREST gets its own account (5710) instead of
# sharing Bank Charges. VAT_CLEARING is a settings account, not a rule.
GENERIC_DEFAULTS: tuple[tuple[str, str], ...] = (
    ("INVENTORY", "1300"),
    ("COGS", "5100"),
    ("SALES_REVENUE", "4100"),
    ("SALES_RETURNS", "4120"),
    ("PURCHASE_EXPENSE", "5105"),
    ("PURCHASE_RETURNS", "5140"),
    ("FREIGHT_IN", "5110"),
    ("FREIGHT_OUT", "5570"),
    ("AR_CONTROL", "1200"),
    ("AP_CONTROL", "2100"),
    ("VAT_OUTPUT", "2200"),
    ("VAT_INPUT", "1420"),
    ("PURCHASE_PRICE_VARIANCE", "5150"),
    ("BANK", "1100"),
    ("BANK_CHARGES", "5720"),
    ("INTEREST", "5710"),
    ("BANK_INTEREST_INCOME", "4160"),
    ("WRITE_OFF", "5620"),
    ("STOCK_ADJUSTMENT_EXPENSE", "5190"),
    ("FX_REALISED", "5730"),
    ("FX_UNREALISED", "5735"),
)

SOURCE_RULE = "RULE"
SOURCE_COMPANY_DEFAULT = "COMPANY_DEFAULT"
SOURCE_COMPANY_SETTING = "COMPANY_SETTING"
SOURCE_VAT_CODE = "VAT_CODE"
SOURCE_UNRESOLVED = "UNRESOLVED"

_RULE_SORT_COLUMNS: dict[str, Any] = {
    "role": AccountDeterminationRule.role,
    "transaction_type": AccountDeterminationRule.transaction_type,
    "priority": AccountDeterminationRule.priority,
    "valid_from": AccountDeterminationRule.valid_from,
    "created_at": AccountDeterminationRule.created_at,
}


class _Unset:
    """Sentinel distinguishing an omitted PATCH field from an explicit null."""

    def __repr__(self) -> str:
        return "UNSET"


UNSET = _Unset()


class AmbiguousResolutionError(ConflictError):
    """Two different accounts tie on specificity, type and priority (GLD-04)."""

    status_code = 409
    code = "ambiguous_account_determination"


@dataclass(frozen=True)
class ResolutionContext:
    """One resolution request: a role, a transaction type and the dimensions."""

    transaction_type: str
    role: str
    warehouse_id: uuid.UUID | None = None
    product_category_code: str | None = None
    product_id: uuid.UUID | None = None
    supplier_id: uuid.UUID | None = None
    customer_id: uuid.UUID | None = None
    customer_group_id: uuid.UUID | None = None
    country: str | None = None
    charge_definition_id: uuid.UUID | None = None
    vat_code_id: uuid.UUID | None = None
    on_date: date | None = None


@dataclass(frozen=True)
class ResolvedAccount:
    """The outcome of one resolution (GLD-04, GLD-09)."""

    account: Account | None
    rule: AccountDeterminationRule | None
    source: str
    trace: list[dict[str, object]] = field(default_factory=list)
    role: str = ""
    transaction_type: str = ""

    @property
    def account_id(self) -> uuid.UUID | None:
        return self.account.id if self.account is not None else None


def _coerce_context(context: ResolutionContext | Mapping[str, Any]) -> ResolutionContext:
    if isinstance(context, ResolutionContext):
        return context
    values = dict(context)
    if values.get("charge_definition_id") is None and values.get("charge_definition") is not None:
        values["charge_definition_id"] = values["charge_definition"]
    allowed = {
        "transaction_type",
        "role",
        "warehouse_id",
        "product_category_code",
        "product_id",
        "supplier_id",
        "customer_id",
        "customer_group_id",
        "country",
        "charge_definition_id",
        "vat_code_id",
        "on_date",
    }
    return ResolutionContext(**{key: values[key] for key in allowed if key in values})


def _normalise_upper(value: str, *, field_name: str) -> str:
    normalised = value.strip().upper()
    if not normalised:
        raise UnprocessableError(f"{field_name} must not be blank.", details={"field": field_name})
    return normalised


def _validate_country(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip().upper()
    if len(cleaned) != 2 or not cleaned.isalpha() or not cleaned.isascii():
        raise UnprocessableError(
            "country must be a two-letter ISO country code.", details={"field": "country"}
        )
    return cleaned


def _optional_text(value: str | None, *, field_name: str, max_length: int) -> str | None:
    if value is None:
        return None
    text = value.strip()
    if not text:
        raise UnprocessableError(f"{field_name} must not be blank.", details={"field": field_name})
    if len(text) > max_length:
        raise UnprocessableError(
            f"{field_name} must be at most {max_length} characters.",
            details={"field": field_name},
        )
    return text


def _flush_rule(session: Session, message: str) -> None:
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise ConflictError(message, details={"field": "scope"}) from exc


def _specificity(rule: AccountDeterminationRule) -> int:
    return sum(
        DIMENSION_WEIGHTS[column]
        for column in DIMENSION_COLUMNS
        if getattr(rule, column) is not None
    )


def _rule_source(rule: AccountDeterminationRule) -> str:
    """Machine-readable source label for a winning rule (GLD-03)."""
    if rule.charge_definition_id is not None:
        return "RULE_CHARGE_DEFINITION"
    if rule.product_id is not None:
        return "RULE_PRODUCT"
    if rule.product_category_code is not None:
        return "RULE_CATEGORY"
    if rule.customer_id is not None:
        return "RULE_CUSTOMER"
    if rule.supplier_id is not None:
        return "RULE_SUPPLIER"
    if rule.warehouse_id is not None:
        return "RULE_WAREHOUSE"
    if rule.customer_group_id is not None:
        return "RULE_GROUP"
    if rule.country is not None:
        return "RULE_COUNTRY"
    return SOURCE_COMPANY_DEFAULT


def _windows_overlap(
    a_from: date | None, a_to: date | None, b_from: date | None, b_to: date | None
) -> bool:
    if a_to is not None and b_from is not None and a_to < b_from:
        return False
    return not (b_to is not None and a_from is not None and b_to < a_from)


def seed_determination_defaults(session: Session) -> None:
    """Seed GENERIC company-default rules and company-setting accounts.

    Mirrors migration 0019 in SQL; this helper is the test-fixture mirror
    after a truncate. Idempotent: existing defaults are left untouched.
    """

    def account_by_code(code: str) -> Account | None:
        return session.execute(select(Account).where(Account.code == code)).scalar_one_or_none()

    for role, code in GENERIC_DEFAULTS:
        account = account_by_code(code)
        if account is None:
            continue
        existing = session.execute(
            select(AccountDeterminationRule).where(
                AccountDeterminationRule.transaction_type == "GENERIC",
                AccountDeterminationRule.role == role,
                AccountDeterminationRule.warehouse_id.is_(None),
                AccountDeterminationRule.product_category_code.is_(None),
                AccountDeterminationRule.product_id.is_(None),
                AccountDeterminationRule.supplier_id.is_(None),
                AccountDeterminationRule.customer_id.is_(None),
                AccountDeterminationRule.customer_group_id.is_(None),
                AccountDeterminationRule.country.is_(None),
                AccountDeterminationRule.charge_definition_id.is_(None),
            )
        ).scalar_one_or_none()
        if existing is None:
            session.add(
                AccountDeterminationRule(
                    transaction_type="GENERIC",
                    role=role,
                    account_id=account.id,
                    priority=0,
                    is_active=True,
                    created_by="system",
                    updated_by="system",
                )
            )
    settings = session.get(CompanyAccountingSetting, 1)
    if settings is None:
        settings = CompanyAccountingSetting(
            id=1,
            fiscal_year_start_month=4,
            ap_cutoff_days=5,
            created_by="system",
            updated_by="system",
        )
        session.add(settings)
    if settings.grni_account_id is None:
        grni = account_by_code("2150")
        if grni is not None:
            settings.grni_account_id = grni.id
    if settings.vat_clearing_account_id is None:
        vat_clearing = account_by_code("2210")
        if vat_clearing is not None:
            settings.vat_clearing_account_id = vat_clearing.id
    if settings.year_end_clearing_account_id is None:
        clearing = account_by_code("3900")
        if clearing is not None:
            settings.year_end_clearing_account_id = clearing.id
    session.flush()


class AccountDeterminationService:
    """Resolve posting accounts and maintain determination rules (GLD-01..12)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    # -- resolution ---------------------------------------------------------

    def resolve(self, context: ResolutionContext | Mapping[str, Any]) -> ResolvedAccount:
        """Resolve the effective account or raise (GLD-12: no silent fallback)."""
        return self._resolve(_coerce_context(context), raise_on_missing=True)

    def validate_account_for_role(self, account_id: uuid.UUID, role: str = "BANK") -> Account:
        """Validate an explicitly chosen account against a role (feature 13).

        Public wrapper over the private usable-account checks (exists,
        active, non-header, account-type and control-flag) so callers that
        hold an explicit account id — a company bank account's GL account
        (R2R-30) — validate through the one path instead of duplicating
        the four checks. Raises ``UnprocessableError`` on any failure.
        """

        clean_role = self._validate_role(role)
        return self._require_usable_account(account_id, clean_role)

    def effective_for(self, context: ResolutionContext | Mapping[str, Any]) -> ResolvedAccount:
        """Read-side wrapper for master-record panels (GLD-03).

        Returns an ``UNRESOLVED`` result (``account is None``) instead of
        raising when nothing resolves, so a panel can show "NOT SET".
        Validation failures (unknown role, dimension not allowed for the
        role, VAT direction) and ambiguity still raise.
        """
        return self._resolve(_coerce_context(context), raise_on_missing=False)

    def simulate(
        self,
        context: ResolutionContext | Mapping[str, Any],
        *,
        actor: str,
        request_id: str | None = None,
    ) -> ResolvedAccount:
        """Resolve and audit the outcome without writing a posting (GLD-10)."""
        resolved = self.resolve(context)
        self._audit.record(
            actor=actor,
            action="finance.account_determination_simulated",
            entity_type="account_determination_rule",
            entity_id=str(resolved.rule.id) if resolved.rule is not None else "none",
            after={
                "role": resolved.role,
                "transaction_type": resolved.transaction_type,
                "source": resolved.source,
                "account_id": resolved.account_id,
                "rule_id": resolved.rule.id if resolved.rule is not None else None,
                "trace": json_safe(resolved.trace),
            },
            request_id=request_id,
        )
        self._session.flush()
        return resolved

    def _resolve(self, context: ResolutionContext, *, raise_on_missing: bool) -> ResolvedAccount:
        role = _normalise_upper(context.role, field_name="role")
        if role not in ROLE_METADATA:
            raise UnprocessableError(
                "role is not a recognised account role.", details={"field": "role"}
            )
        transaction_type = _normalise_upper(context.transaction_type, field_name="transaction_type")
        if transaction_type not in DETERMINATION_TRANSACTION_TYPES:
            raise UnprocessableError(
                "transaction_type is not a recognised transaction type.",
                details={"field": "transaction_type"},
            )
        metadata = ROLE_METADATA[role]
        dims: dict[str, Any] = {column: getattr(context, column) for column in DIMENSION_COLUMNS}
        if dims["country"] is not None:
            dims["country"] = _validate_country(str(dims["country"]))
        offending = [
            column
            for column in DIMENSION_COLUMNS
            if dims[column] is not None and column not in metadata.dimensions
        ]
        if offending:
            raise UnprocessableError(
                f"Dimension(s) not allowed for role {role}: {', '.join(offending)}.",
                details={
                    "field": offending[0],
                    "dimensions": offending,
                    "role": role,
                },
            )
        self._require_dimension_refs(dims)
        self._enrich_dims(dims)
        on_date = context.on_date or date.today()

        # GLD-06: VAT output/input accounts come from the VAT code.
        if role in {"VAT_OUTPUT", "VAT_INPUT"} and context.vat_code_id is not None:
            return self._resolve_from_vat_code(
                role, transaction_type, context.vat_code_id, raise_on_missing=raise_on_missing
            )

        candidates = self._candidates(role, transaction_type, dims, on_date)
        trace: list[dict[str, object]] = []
        if candidates:
            ranked = sorted(
                candidates,
                key=lambda item: item[0],
                reverse=True,
            )
            (best_key, best_rule), *rest = ranked
            if rest:
                second_key, second_rule = rest[0]
                if (
                    second_key[:3] == best_key[:3]
                    and second_rule.account_id != best_rule.account_id
                ):
                    raise AmbiguousResolutionError(
                        "Account determination is ambiguous for role "
                        f"{role} and transaction type {transaction_type}: "
                        "two rules tie on specificity and priority but name "
                        "different accounts.",
                        details={
                            "field": "role",
                            "role": role,
                            "transaction_type": transaction_type,
                            "rule_ids": [str(best_rule.id), str(second_rule.id)],
                        },
                    )
            for key, rule in ranked:
                outcome = "SELECTED" if rule is best_rule else "SUPERSEDED"
                trace.append(
                    {
                        "rule_id": str(rule.id),
                        "outcome": outcome,
                        "source": _rule_source(rule),
                        "account_id": str(rule.account_id),
                        "specificity": key[0],
                        "priority": rule.priority,
                        "transaction_type": rule.transaction_type,
                    }
                )
            account = self._session.get(Account, best_rule.account_id)
            problem = self._account_problem(account, role)
            if problem is not None:
                if raise_on_missing:
                    raise UnprocessableError(problem, details={"field": "account_id", "role": role})
                return ResolvedAccount(
                    None,
                    None,
                    SOURCE_UNRESOLVED,
                    trace,
                    role=role,
                    transaction_type=transaction_type,
                )
            assert account is not None
            return ResolvedAccount(
                account,
                best_rule,
                _rule_source(best_rule),
                trace,
                role=role,
                transaction_type=transaction_type,
            )

        # Company-level roles fall back to the settings row (GLD-06, GLD-07).
        settings_column = SETTINGS_ROLE_COLUMNS.get(role)
        if settings_column is not None:
            settings = self._session.get(CompanyAccountingSetting, 1)
            account_id = getattr(settings, settings_column) if settings is not None else None
            if account_id is not None:
                account = self._session.get(Account, account_id)
                problem = self._account_problem(account, role)
                if problem is None and account is not None:
                    trace.append(
                        {
                            "rule_id": None,
                            "outcome": "SELECTED",
                            "source": SOURCE_COMPANY_SETTING,
                            "account_id": str(account.id),
                        }
                    )
                    return ResolvedAccount(
                        account,
                        None,
                        SOURCE_COMPANY_SETTING,
                        trace,
                        role=role,
                        transaction_type=transaction_type,
                    )
                if raise_on_missing:
                    raise UnprocessableError(
                        problem or "The company setting account is not usable.",
                        details={"field": settings_column, "role": role},
                    )
                return ResolvedAccount(
                    None,
                    None,
                    SOURCE_UNRESOLVED,
                    trace,
                    role=role,
                    transaction_type=transaction_type,
                )

        if raise_on_missing:
            raise UnprocessableError(
                f"No account determination rule or company default resolves role "
                f"{role} for transaction type {transaction_type}; the posting "
                "is blocked.",
                details={"field": "role", "role": role, "transaction_type": transaction_type},
            )
        return ResolvedAccount(
            None, None, SOURCE_UNRESOLVED, trace, role=role, transaction_type=transaction_type
        )

    def _resolve_from_vat_code(
        self, role: str, transaction_type: str, vat_code_id: uuid.UUID, *, raise_on_missing: bool
    ) -> ResolvedAccount:
        vat_code = self._session.get(VatCode, vat_code_id)
        if vat_code is None:
            raise UnprocessableError(
                "vat_code_id does not reference an existing VAT code.",
                details={"field": "vat_code_id"},
            )
        expected_side = "SALES" if role == "VAT_OUTPUT" else "PURCHASE"
        if vat_code.applies_to not in {expected_side, "BOTH"}:
            raise UnprocessableError(
                f"VAT code {vat_code.code!r} applies to {vat_code.applies_to} "
                f"and cannot be used for role {role}.",
                details={
                    "field": "vat_code_id",
                    "applies_to": vat_code.applies_to,
                    "role": role,
                },
            )
        account_id = (
            vat_code.output_account_id if role == "VAT_OUTPUT" else vat_code.input_account_id
        )
        if account_id is None:
            trace_missing: list[dict[str, object]] = [
                {
                    "rule_id": None,
                    "outcome": "MISSING_ACCOUNT",
                    "source": SOURCE_VAT_CODE,
                    "account_id": None,
                    "vat_code_id": str(vat_code.id),
                }
            ]
            if raise_on_missing:
                field_name = "output_account_id" if role == "VAT_OUTPUT" else "input_account_id"
                side = "output" if role == "VAT_OUTPUT" else "input"
                raise UnprocessableError(
                    f"VAT code {vat_code.code!r} has no {side} "
                    "account configured; the posting is blocked.",
                    details={"field": field_name, "vat_code_id": str(vat_code.id), "role": role},
                )
            return ResolvedAccount(
                None,
                None,
                SOURCE_UNRESOLVED,
                trace_missing,
                role=role,
                transaction_type=transaction_type,
            )
        account = self._session.get(Account, account_id)
        problem = self._account_problem(account, role)
        if problem is not None:
            if raise_on_missing:
                raise UnprocessableError(problem, details={"field": "vat_code_id", "role": role})
            return ResolvedAccount(
                None, None, SOURCE_UNRESOLVED, [], role=role, transaction_type=transaction_type
            )
        assert account is not None
        trace_selected: list[dict[str, object]] = [
            {
                "rule_id": None,
                "outcome": "SELECTED",
                "source": SOURCE_VAT_CODE,
                "account_id": str(account.id),
                "vat_code_id": str(vat_code.id),
            }
        ]
        return ResolvedAccount(
            account,
            None,
            SOURCE_VAT_CODE,
            trace_selected,
            role=role,
            transaction_type=transaction_type,
        )

    def _candidates(
        self, role: str, transaction_type: str, dims: dict[str, Any], on_date: date
    ) -> list[tuple[tuple[int, int, int, Any], AccountDeterminationRule]]:
        types = {transaction_type, "GENERIC"}
        rules = list(
            self._session.execute(
                select(AccountDeterminationRule).where(
                    AccountDeterminationRule.is_active.is_(True),
                    AccountDeterminationRule.role == role,
                    AccountDeterminationRule.transaction_type.in_(types),
                )
            )
            .scalars()
            .all()
        )
        ranked: list[tuple[tuple[int, int, int, Any], AccountDeterminationRule]] = []
        for rule in rules:
            if rule.valid_from is not None and rule.valid_from > on_date:
                continue
            if rule.valid_to is not None and rule.valid_to < on_date:
                continue
            if any(
                getattr(rule, column) is not None and getattr(rule, column) != dims[column]
                for column in DIMENSION_COLUMNS
            ):
                continue
            type_rank = 1 if rule.transaction_type == transaction_type else 0
            created = rule.created_at
            stamp = created.isoformat() if created is not None else ""
            ranked.append(((_specificity(rule), type_rank, rule.priority, stamp), rule))
        return ranked

    def _enrich_dims(self, dims: dict[str, Any]) -> None:
        """Fill implied dimensions from the supplied master records (GLD-04)."""
        if dims["product_id"] is not None and dims["product_category_code"] is None:
            product = self._session.get(Product, dims["product_id"])
            if product is not None:
                dims["product_category_code"] = product.category_code
        if dims["customer_id"] is not None:
            customer = self._session.get(Customer, dims["customer_id"])
            if customer is not None:
                if dims["customer_group_id"] is None:
                    dims["customer_group_id"] = customer.customer_group_id
                if dims["country"] is None:
                    dims["country"] = customer.country_code
        if dims["supplier_id"] is not None and dims["country"] is None:
            supplier = self._session.get(Supplier, dims["supplier_id"])
            if supplier is not None:
                dims["country"] = supplier.country_code

    def _require_dimension_refs(self, dims: dict[str, Any]) -> None:
        models: dict[str, Any] = {
            "warehouse_id": Warehouse,
            "product_category_code": ProductCategory,
            "product_id": Product,
            "supplier_id": Supplier,
            "customer_id": Customer,
            "customer_group_id": CustomerGroup,
            "charge_definition_id": ChargeDefinition,
        }
        for column, model in models.items():
            value = dims[column]
            if value is not None and self._session.get(model, value) is None:
                raise UnprocessableError(
                    f"{column} does not reference an existing record.",
                    details={"field": column},
                )

    def _account_problem(self, account: Account | None, role: str) -> str | None:
        if account is None:
            return "The resolved account no longer exists."
        if not account.is_active:
            return f"Account {account.code!r} is inactive and cannot be used for role {role}."
        if account.is_header:
            return (
                f"Account {account.code!r} is a header account and cannot be used for role {role}."
            )
        metadata = ROLE_METADATA[role]
        if account.account_type not in metadata.account_types:
            return (
                f"Account {account.code!r} has type {account.account_type}, which is not "
                f"allowed for role {role}."
            )
        if account.is_control != metadata.requires_control:
            expected = "a control" if metadata.requires_control else "a non-control"
            return f"Account {account.code!r} must be {expected} account for role {role}."
        return None

    # -- rule CRUD ----------------------------------------------------------

    def get_rule(self, rule_id: uuid.UUID) -> AccountDeterminationRule:
        rule = self._session.get(AccountDeterminationRule, rule_id)
        if rule is None:
            raise NotFoundError("Account determination rule not found.")
        return rule

    def list_rules(
        self,
        *,
        offset: int,
        limit: int,
        role: str | None = None,
        transaction_type: str | None = None,
        is_active: bool | None = None,
        account_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        product_id: uuid.UUID | None = None,
        product_category_code: str | None = None,
        supplier_id: uuid.UUID | None = None,
        customer_id: uuid.UUID | None = None,
        customer_group_id: uuid.UUID | None = None,
        country: str | None = None,
        charge_definition_id: uuid.UUID | None = None,
        sort: str | None = None,
    ) -> tuple[list[AccountDeterminationRule], int]:
        filters: list[Any] = []
        if role:
            normalised = _normalise_upper(role, field_name="role")
            if normalised not in ROLE_METADATA:
                raise UnprocessableError(
                    "role is not a recognised account role.", details={"field": "role"}
                )
            filters.append(AccountDeterminationRule.role == normalised)
        if transaction_type:
            normalised_type = _normalise_upper(transaction_type, field_name="transaction_type")
            if normalised_type not in DETERMINATION_TRANSACTION_TYPES:
                raise UnprocessableError(
                    "transaction_type is not a recognised transaction type.",
                    details={"field": "transaction_type"},
                )
            filters.append(AccountDeterminationRule.transaction_type == normalised_type)
        if is_active is not None:
            filters.append(AccountDeterminationRule.is_active.is_(is_active))
        for column, value in (
            ("account_id", account_id),
            ("warehouse_id", warehouse_id),
            ("product_id", product_id),
            ("product_category_code", product_category_code),
            ("supplier_id", supplier_id),
            ("customer_id", customer_id),
            ("customer_group_id", customer_group_id),
            ("charge_definition_id", charge_definition_id),
        ):
            if value is not None:
                filters.append(getattr(AccountDeterminationRule, column) == value)
        if country:
            filters.append(AccountDeterminationRule.country == _validate_country(country))
        total = self._session.execute(
            select(func.count()).select_from(AccountDeterminationRule).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort, _RULE_SORT_COLUMNS, default=[AccountDeterminationRule.role.asc()]
        )
        rules = (
            self._session.execute(
                select(AccountDeterminationRule)
                .where(*filters)
                .order_by(*ordering, AccountDeterminationRule.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rules), int(total)

    def create_rule(
        self,
        *,
        actor: str,
        transaction_type: str,
        role: str,
        account_id: uuid.UUID,
        warehouse_id: uuid.UUID | None = None,
        product_category_code: str | None = None,
        product_id: uuid.UUID | None = None,
        supplier_id: uuid.UUID | None = None,
        customer_id: uuid.UUID | None = None,
        customer_group_id: uuid.UUID | None = None,
        country: str | None = None,
        charge_definition_id: uuid.UUID | None = None,
        priority: int = 0,
        valid_from: date | None = None,
        valid_to: date | None = None,
        notes: str | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> AccountDeterminationRule:
        clean_type = self._validate_transaction_type(transaction_type)
        clean_role = self._validate_role(role)
        dims: dict[str, Any] = {
            "warehouse_id": warehouse_id,
            "product_category_code": product_category_code,
            "product_id": product_id,
            "supplier_id": supplier_id,
            "customer_id": customer_id,
            "customer_group_id": customer_group_id,
            "country": _validate_country(country),
            "charge_definition_id": charge_definition_id,
        }
        self._validate_dims_for_role(clean_role, dims)
        self._require_dimension_refs(dims)
        self._require_usable_account(account_id, clean_role)
        clean_priority = self._validate_priority(priority)
        self._validate_validity(valid_from, valid_to)
        clean_notes = _optional_text(notes, field_name="notes", max_length=500)
        if is_active:
            self._check_ambiguity(
                clean_role, clean_type, dims, account_id, valid_from, valid_to, exclude_id=None
            )
        rule = AccountDeterminationRule(
            transaction_type=clean_type,
            role=clean_role,
            warehouse_id=warehouse_id,
            product_category_code=product_category_code,
            product_id=product_id,
            supplier_id=supplier_id,
            customer_id=customer_id,
            customer_group_id=customer_group_id,
            country=dims["country"],
            charge_definition_id=charge_definition_id,
            account_id=account_id,
            priority=clean_priority,
            valid_from=valid_from,
            valid_to=valid_to,
            notes=clean_notes,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(rule)
        _flush_rule(
            self._session,
            "An active account determination rule already exists for this scope.",
        )
        self._audit.record(
            actor=actor,
            action="finance.account_determination_rule_created",
            entity_type="account_determination_rule",
            entity_id=str(rule.id),
            after=self._snapshot(rule),
            request_id=request_id,
        )
        self._session.flush()
        return rule

    def update_rule(
        self,
        *,
        actor: str,
        rule_id: uuid.UUID,
        transaction_type: str | None = None,
        role: str | None = None,
        account_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | _Unset | None = UNSET,
        product_category_code: str | _Unset | None = UNSET,
        product_id: uuid.UUID | _Unset | None = UNSET,
        supplier_id: uuid.UUID | _Unset | None = UNSET,
        customer_id: uuid.UUID | _Unset | None = UNSET,
        customer_group_id: uuid.UUID | _Unset | None = UNSET,
        country: str | _Unset | None = UNSET,
        charge_definition_id: uuid.UUID | _Unset | None = UNSET,
        priority: int | None = None,
        valid_from: date | _Unset | None = UNSET,
        valid_to: date | _Unset | None = UNSET,
        notes: str | _Unset | None = UNSET,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> AccountDeterminationRule:
        rule = self.get_rule(rule_id)
        before = self._snapshot(rule)
        clean_type = (
            self._validate_transaction_type(transaction_type)
            if transaction_type is not None
            else rule.transaction_type
        )
        clean_role = self._validate_role(role) if role is not None else rule.role
        clean_account_id = account_id if account_id is not None else rule.account_id
        dims: dict[str, Any] = {}
        provided: dict[str, Any] = {
            "warehouse_id": warehouse_id,
            "product_category_code": product_category_code,
            "product_id": product_id,
            "supplier_id": supplier_id,
            "customer_id": customer_id,
            "customer_group_id": customer_group_id,
            "country": country,
            "charge_definition_id": charge_definition_id,
        }
        for column in DIMENSION_COLUMNS:
            value = provided[column]
            dims[column] = getattr(rule, column) if isinstance(value, _Unset) else value
        if not isinstance(country, _Unset):
            dims["country"] = _validate_country(country)
        clean_priority = (
            self._validate_priority(priority) if priority is not None else rule.priority
        )
        clean_from = rule.valid_from if isinstance(valid_from, _Unset) else valid_from
        clean_to = rule.valid_to if isinstance(valid_to, _Unset) else valid_to
        clean_active = rule.is_active if is_active is None else is_active
        self._validate_dims_for_role(clean_role, dims)
        self._require_dimension_refs(dims)
        self._require_usable_account(clean_account_id, clean_role)
        self._validate_validity(clean_from, clean_to)
        clean_notes = (
            rule.notes
            if isinstance(notes, _Unset)
            else _optional_text(notes, field_name="notes", max_length=500)
        )
        if clean_active:
            self._check_ambiguity(
                clean_role,
                clean_type,
                dims,
                clean_account_id,
                clean_from,
                clean_to,
                exclude_id=rule.id,
            )
        rule.transaction_type = clean_type
        rule.role = clean_role
        rule.account_id = clean_account_id
        for column in DIMENSION_COLUMNS:
            setattr(rule, column, dims[column])
        rule.priority = clean_priority
        rule.valid_from = clean_from
        rule.valid_to = clean_to
        rule.notes = clean_notes
        rule.is_active = clean_active
        rule.version += 1
        rule.updated_by = actor
        _flush_rule(
            self._session,
            "An active account determination rule already exists for this scope.",
        )
        self._audit.record(
            actor=actor,
            action="finance.account_determination_rule_updated",
            entity_type="account_determination_rule",
            entity_id=str(rule.id),
            before=before,
            after=self._snapshot(rule),
            request_id=request_id,
        )
        self._session.flush()
        return rule

    def deactivate_rule(
        self, *, actor: str, rule_id: uuid.UUID, request_id: str | None = None
    ) -> AccountDeterminationRule:
        rule = self.get_rule(rule_id)
        if not rule.is_active:
            raise UnprocessableError(
                "The account determination rule is already inactive.",
                details={"field": "is_active"},
            )
        before = self._snapshot(rule)
        rule.is_active = False
        rule.version += 1
        rule.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.account_determination_rule_deactivated",
            entity_type="account_determination_rule",
            entity_id=str(rule.id),
            before=before,
            after=self._snapshot(rule),
            request_id=request_id,
        )
        self._session.flush()
        return rule

    # -- validation helpers ---------------------------------------------------

    @staticmethod
    def _validate_role(role: str) -> str:
        normalised = _normalise_upper(role, field_name="role")
        if normalised not in ROLE_METADATA:
            raise UnprocessableError(
                "role is not a recognised account role.", details={"field": "role"}
            )
        return normalised

    @staticmethod
    def _validate_transaction_type(transaction_type: str) -> str:
        normalised = _normalise_upper(transaction_type, field_name="transaction_type")
        if normalised not in DETERMINATION_TRANSACTION_TYPES:
            raise UnprocessableError(
                "transaction_type is not a recognised transaction type.",
                details={"field": "transaction_type"},
            )
        return normalised

    @staticmethod
    def _validate_dims_for_role(role: str, dims: dict[str, Any]) -> None:
        allowed = ROLE_METADATA[role].dimensions
        offending = [
            column
            for column in DIMENSION_COLUMNS
            if dims[column] is not None and column not in allowed
        ]
        if offending:
            raise UnprocessableError(
                f"Dimension(s) not allowed for role {role}: {', '.join(offending)}.",
                details={"field": offending[0], "dimensions": offending, "role": role},
            )

    @staticmethod
    def _validate_priority(priority: int) -> int:
        if isinstance(priority, bool) or not isinstance(priority, int):
            raise UnprocessableError("priority must be an integer.", details={"field": "priority"})
        return priority

    @staticmethod
    def _validate_validity(valid_from: date | None, valid_to: date | None) -> None:
        if valid_from is not None and valid_to is not None and valid_to < valid_from:
            raise UnprocessableError(
                "valid_to must not be before valid_from.", details={"field": "valid_to"}
            )

    def _require_usable_account(self, account_id: uuid.UUID, role: str) -> Account:
        account = self._session.get(Account, account_id)
        if account is None:
            raise UnprocessableError(
                "account_id does not reference an existing account.",
                details={"field": "account_id"},
            )
        problem = self._account_problem(account, role)
        if problem is not None:
            raise UnprocessableError(problem, details={"field": "account_id", "role": role})
        return account

    def _check_ambiguity(
        self,
        role: str,
        transaction_type: str,
        dims: dict[str, Any],
        account_id: uuid.UUID,
        valid_from: date | None,
        valid_to: date | None,
        *,
        exclude_id: uuid.UUID | None,
    ) -> None:
        """Reject a rule that would compete ambiguously at save time (GLD-04)."""
        filters: list[Any] = [
            AccountDeterminationRule.is_active.is_(True),
            AccountDeterminationRule.role == role,
            AccountDeterminationRule.transaction_type == transaction_type,
        ]
        for column in DIMENSION_COLUMNS:
            value = dims[column]
            column_attr = getattr(AccountDeterminationRule, column)
            filters.append(column_attr.is_(None) if value is None else column_attr == value)
        if exclude_id is not None:
            filters.append(AccountDeterminationRule.id != exclude_id)
        for existing in (
            self._session.execute(select(AccountDeterminationRule).where(*filters)).scalars().all()
        ):
            if not _windows_overlap(valid_from, valid_to, existing.valid_from, existing.valid_to):
                continue
            if existing.account_id != account_id:
                raise UnprocessableError(
                    "This rule would create an ambiguous account determination "
                    "for the same transaction type, role and scope.",
                    details={
                        "field": "account_id",
                        "conflicting_rule_id": str(existing.id),
                    },
                )
            raise ConflictError(
                "An account determination rule already exists for this scope.",
                details={"field": "scope", "conflicting_rule_id": str(existing.id)},
            )

    @staticmethod
    def _snapshot(rule: AccountDeterminationRule) -> dict[str, object]:
        return {
            "transaction_type": rule.transaction_type,
            "role": rule.role,
            "warehouse_id": rule.warehouse_id,
            "product_category_code": rule.product_category_code,
            "product_id": rule.product_id,
            "supplier_id": rule.supplier_id,
            "customer_id": rule.customer_id,
            "customer_group_id": rule.customer_group_id,
            "country": rule.country,
            "charge_definition_id": rule.charge_definition_id,
            "account_id": rule.account_id,
            "priority": rule.priority,
            "valid_from": rule.valid_from,
            "valid_to": rule.valid_to,
            "notes": rule.notes,
            "is_active": rule.is_active,
            "version": rule.version,
        }


__all__ = [
    "DIMENSION_COLUMNS",
    "DIMENSION_WEIGHTS",
    "GENERIC_DEFAULTS",
    "ROLE_METADATA",
    "SETTINGS_ROLE_COLUMNS",
    "SOURCE_COMPANY_DEFAULT",
    "SOURCE_COMPANY_SETTING",
    "SOURCE_UNRESOLVED",
    "SOURCE_VAT_CODE",
    "UNSET",
    "AccountDeterminationService",
    "AmbiguousResolutionError",
    "ResolutionContext",
    "ResolvedAccount",
    "RoleMetadata",
    "seed_determination_defaults",
]
