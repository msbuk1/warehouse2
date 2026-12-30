"""Partner import definitions: payment terms/methods, groups, suppliers, customers."""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.domains.partners.incoterms import IncotermChoice
from app.domains.partners.models import (
    Customer,
    CustomerGroup,
    PaymentMethod,
    PaymentTerm,
    Supplier,
)
from app.domains.partners.service import (
    CustomerGroupService,
    CustomerService,
    PaymentMethodService,
    PaymentTermService,
    SupplierService,
)
from app.domains.platform.imports.definition import (
    ImportColumn,
    ImportContext,
    ImportDefinition,
    ImportRow,
    command_error,
    parse_decimal_string,
    parse_iso_date,
)
from app.domains.platform.imports.definitions._common import (
    clear_text,
    code_for_id,
    decide_operation,
    lock_by_code,
    parse_bool,
    parse_code,
    parse_int,
    require_create_value,
    resolve_code_id,
    run_command,
    values_to_apply,
)
from app.domains.sales.fulfilment_methods.models import FulfilmentMethod

_OPTIONAL_TEXT = (
    "vat_registration_number",
    "tax_status",
    "email",
    "phone",
    "address_line1",
    "address_line2",
    "city",
    "county",
    "postcode",
)


def _bool_or(value: Any, default: bool) -> bool:
    return value if isinstance(value, bool) else default


def _incoterm_kwargs_create(values: dict[str, Any]) -> dict[str, Any]:
    if not any(
        values.get(field) is not None
        for field in ("incoterm_code", "incoterm_version", "incoterm_location")
    ):
        return {}
    return {
        "incoterm": IncotermChoice(
            values.get("incoterm_code"),
            values.get("incoterm_version"),
            values.get("incoterm_location"),
        )
    }


def _incoterm_choice_for_update(values: dict[str, Any], current: Any) -> IncotermChoice | None:
    """Merged trio for a subset update, or None when no trio field is present."""

    fields = ("incoterm_code", "incoterm_version", "incoterm_location")
    if not any(field in values for field in fields):
        return None
    return IncotermChoice(
        values.get("incoterm_code", current.incoterm_code),
        values.get("incoterm_version", current.incoterm_version),
        values.get("incoterm_location", current.incoterm_location),
    )


# ---------------------------------------------------------------------------
# Payment terms and methods
# ---------------------------------------------------------------------------


def _payment_term_find(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    row = lock_by_code(session, PaymentTerm, parsed.get("code"))
    if row is None:
        return None
    return {
        "name": row.name,
        "days": row.days,
        "valid_from": row.valid_from,
        "valid_to": row.valid_to,
        "is_active": row.is_active,
    }


def _payment_term_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    code_value = row.parsed.get("code") or values.get("code")
    existing = lock_by_code(context.session, PaymentTerm, code_value)
    operation = decide_operation(context, exists=existing is not None)
    service = PaymentTermService(context.session)
    if operation == "create":
        if existing is not None:
            raise command_error(
                f"Payment term code {str(code_value).upper()!r} already exists.", column="code"
            )
        kwargs: dict[str, Any] = {
            "actor": context.actor,
            "code": require_create_value(values, "code"),
            "name": require_create_value(values, "name"),
            "days": require_create_value(values, "days"),
            "is_active": _bool_or(values.get("is_active"), True),
        }
        if values.get("valid_from") is not None:
            kwargs["valid_from"] = values["valid_from"]
        if values.get("valid_to") is not None:
            kwargs["valid_to"] = values["valid_to"]
        run_command("code", lambda: service.create(**kwargs))
        return
    if existing is None:
        raise command_error(
            f"Payment term code {str(code_value).upper()!r} not found.", column="code"
        )
    kwargs = {}
    if values.get("name") is not None:
        kwargs["name"] = values["name"]
    if values.get("days") is not None:
        kwargs["days"] = values["days"]
    # Blank validity dates cannot clear through the payment-term service
    # (None means unchanged there); sending a date sets it.
    if values.get("valid_from") is not None:
        kwargs["valid_from"] = values["valid_from"]
    if values.get("valid_to") is not None:
        kwargs["valid_to"] = values["valid_to"]
    if values.get("is_active") is not None:
        kwargs["is_active"] = values["is_active"]
    run_command("code", lambda: service.update(actor=context.actor, term_id=existing.id, **kwargs))


def payment_terms_definition() -> ImportDefinition:
    return ImportDefinition(
        key="payment-terms",
        label="Payment terms",
        columns=(
            ImportColumn(
                "code",
                parser=parse_code,
                description="Unique payment term code, for example NET30.",
            ),
            ImportColumn("name", description="Payment term name."),
            ImportColumn("days", parser=parse_int, description="Payment days (positive)."),
            ImportColumn(
                "valid_from",
                required=False,
                parser=parse_iso_date,
                description="Optional first valid date.",
            ),
            ImportColumn(
                "valid_to",
                required=False,
                parser=parse_iso_date,
                description="Optional last valid date.",
            ),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_payment_term_handler,
        version="1",
        natural_key_columns=("code",),
        view_permission="partners:payment-term:view",
        create_permission="partners:payment-term:edit",
        edit_permission="partners:payment-term:edit",
        sample_row={
            "code": "NET30",
            "name": "Net 30 days",
            "days": "30",
            "valid_from": "",
            "valid_to": "",
            "is_active": "true",
        },
        mutable_fields=("name", "days", "valid_from", "valid_to", "is_active"),
        find_existing=_payment_term_find,
    )


def _payment_method_find(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    row = lock_by_code(session, PaymentMethod, parsed.get("code"))
    if row is None:
        return None
    return {"name": row.name, "is_active": row.is_active}


def _payment_method_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    code_value = row.parsed.get("code") or values.get("code")
    existing = lock_by_code(context.session, PaymentMethod, code_value)
    operation = decide_operation(context, exists=existing is not None)
    service = PaymentMethodService(context.session)
    if operation == "create":
        if existing is not None:
            raise command_error(
                f"Payment method code {str(code_value).upper()!r} already exists.", column="code"
            )
        run_command(
            "code",
            lambda: service.create(
                actor=context.actor,
                code=require_create_value(values, "code"),
                name=require_create_value(values, "name"),
                is_active=_bool_or(values.get("is_active"), True),
            ),
        )
        return
    if existing is None:
        raise command_error(
            f"Payment method code {str(code_value).upper()!r} not found.", column="code"
        )
    kwargs: dict[str, Any] = {}
    if values.get("name") is not None:
        kwargs["name"] = values["name"]
    if values.get("is_active") is not None:
        kwargs["is_active"] = values["is_active"]
    run_command(
        "code", lambda: service.update(actor=context.actor, method_id=existing.id, **kwargs)
    )


def payment_methods_definition() -> ImportDefinition:
    return ImportDefinition(
        key="payment-methods",
        label="Payment methods",
        columns=(
            ImportColumn("code", parser=parse_code, description="Unique payment method code."),
            ImportColumn("name", description="Payment method name."),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_payment_method_handler,
        version="1",
        natural_key_columns=("code",),
        view_permission="partners:payment-method:view",
        create_permission="partners:payment-method:edit",
        edit_permission="partners:payment-method:edit",
        sample_row={"code": "BACS", "name": "Bank transfer (BACS)", "is_active": "true"},
        mutable_fields=("name", "is_active"),
        find_existing=_payment_method_find,
    )


# ---------------------------------------------------------------------------
# Customer groups (default price list is a UUID FK set on screen; excluded)
# ---------------------------------------------------------------------------


def _customer_group_find(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    row = lock_by_code(session, CustomerGroup, parsed.get("code"))
    if row is None:
        return None
    return {"name": row.name, "is_active": row.is_active}


def _customer_group_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    code_value = row.parsed.get("code") or values.get("code")
    existing = lock_by_code(context.session, CustomerGroup, code_value)
    operation = decide_operation(context, exists=existing is not None)
    service = CustomerGroupService(context.session)
    if operation == "create":
        if existing is not None:
            raise command_error(
                f"Customer group code {str(code_value).upper()!r} already exists.", column="code"
            )
        run_command(
            "code",
            lambda: service.create(
                actor=context.actor,
                code=require_create_value(values, "code"),
                name=require_create_value(values, "name"),
                is_active=_bool_or(values.get("is_active"), True),
            ),
        )
        return
    if existing is None:
        raise command_error(
            f"Customer group code {str(code_value).upper()!r} not found.", column="code"
        )
    kwargs: dict[str, Any] = {}
    if values.get("name") is not None:
        kwargs["name"] = values["name"]
    if values.get("is_active") is not None:
        kwargs["is_active"] = values["is_active"]
    run_command("code", lambda: service.update(actor=context.actor, group_id=existing.id, **kwargs))


def customer_groups_definition() -> ImportDefinition:
    return ImportDefinition(
        key="customer-groups",
        label="Customer groups",
        columns=(
            ImportColumn("code", parser=parse_code, description="Unique customer group code."),
            ImportColumn("name", description="Customer group name."),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_customer_group_handler,
        version="1",
        natural_key_columns=("code",),
        view_permission="partners:customer-group:view",
        create_permission="partners:customer-group:edit",
        edit_permission="partners:customer-group:edit",
        sample_row={"code": "RETAIL", "name": "Retail", "is_active": "true"},
        mutable_fields=("name", "is_active"),
        find_existing=_customer_group_find,
    )


# ---------------------------------------------------------------------------
# Suppliers
# ---------------------------------------------------------------------------


def _supplier_find(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    row = lock_by_code(session, Supplier, parsed.get("code"))
    if row is None:
        return None
    values: dict[str, Any] = {
        "name": row.name,
        "payment_term_code": code_for_id(session, PaymentTerm, row.payment_term_id),
        "currency": row.currency,
        "lead_time_days": row.lead_time_days,
        "incoterm_code": row.incoterm_code,
        "incoterm_version": row.incoterm_version,
        "incoterm_location": row.incoterm_location,
        "country_code": row.country_code,
        "is_active": row.is_active,
    }
    for field_name in _OPTIONAL_TEXT:
        values[field_name] = getattr(row, field_name)
    return values


def _supplier_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    code_value = row.parsed.get("code") or values.get("code")
    existing = lock_by_code(context.session, Supplier, code_value)
    operation = decide_operation(context, exists=existing is not None)
    service = SupplierService(context.session)
    if operation == "create":
        if existing is not None:
            raise command_error(
                f"Supplier code {str(code_value).upper()!r} already exists.", column="code"
            )
        kwargs: dict[str, Any] = {
            "actor": context.actor,
            "code": require_create_value(values, "code"),
            "name": require_create_value(values, "name"),
            "is_active": _bool_or(values.get("is_active"), True),
        }
        if values.get("payment_term_code") is not None:
            kwargs["payment_term_id"] = resolve_code_id(
                context.session,
                PaymentTerm,
                values["payment_term_code"],
                column="payment_term_code",
                label="payment term",
            )
        for field_name in (*_OPTIONAL_TEXT, "currency", "lead_time_days", "country_code"):
            if values.get(field_name) is not None:
                kwargs[field_name] = values[field_name]
        kwargs.update(_incoterm_kwargs_create(values))
        run_command("code", lambda: service.create(**kwargs))
        return
    if existing is None:
        raise command_error(f"Supplier code {str(code_value).upper()!r} not found.", column="code")
    kwargs = {}
    if values.get("name") is not None:
        kwargs["name"] = values["name"]
    if values.get("payment_term_code") is not None:
        kwargs["payment_term_id"] = resolve_code_id(
            context.session,
            PaymentTerm,
            values["payment_term_code"],
            column="payment_term_code",
            label="payment term",
        )
    for field_name in _OPTIONAL_TEXT:
        # Partner services clear optional text sent as ""; None is unchanged.
        if field_name in values:
            kwargs[field_name] = clear_text(values[field_name])
    if values.get("currency") is not None:
        kwargs["currency"] = values["currency"]
    if values.get("lead_time_days") is not None:
        kwargs["lead_time_days"] = values["lead_time_days"]
    if values.get("country_code") is not None:
        kwargs["country_code"] = values["country_code"]
    incoterm = _incoterm_choice_for_update(values, existing)
    if incoterm is not None:
        kwargs["incoterm"] = incoterm
    if values.get("is_active") is not None:
        kwargs["is_active"] = values["is_active"]
    run_command(
        "code", lambda: service.update(actor=context.actor, supplier_id=existing.id, **kwargs)
    )


def suppliers_definition() -> ImportDefinition:
    return ImportDefinition(
        key="suppliers",
        label="Suppliers",
        columns=(
            ImportColumn("code", parser=parse_code, description="Unique supplier code."),
            ImportColumn("name", description="Supplier name."),
            ImportColumn(
                "payment_term_code",
                required=False,
                parser=parse_code,
                description="Payment term code.",
            ),
            ImportColumn(
                "vat_registration_number", required=False, description="Optional VAT number."
            ),
            ImportColumn("tax_status", required=False, description="Optional tax status."),
            ImportColumn(
                "currency",
                required=False,
                parser=parse_code,
                description="Three-letter currency code (default GBP).",
            ),
            ImportColumn("email", required=False, description="Optional email."),
            ImportColumn("phone", required=False, description="Optional phone."),
            ImportColumn(
                "lead_time_days",
                required=False,
                parser=parse_int,
                description="Optional lead time in days.",
            ),
            ImportColumn(
                "incoterm_code", required=False, parser=parse_code, description="Incoterm code."
            ),
            ImportColumn(
                "incoterm_version",
                required=False,
                description="Incoterm version, for example 2020.",
            ),
            ImportColumn(
                "incoterm_location",
                required=False,
                description="Incoterm named place, if required.",
            ),
            ImportColumn("address_line1", required=False, description="Optional address line 1."),
            ImportColumn("address_line2", required=False, description="Optional address line 2."),
            ImportColumn("city", required=False, description="Optional city."),
            ImportColumn("county", required=False, description="Optional county."),
            ImportColumn("postcode", required=False, description="Optional postcode."),
            ImportColumn(
                "country_code",
                required=False,
                parser=parse_code,
                description="Two-letter country code.",
            ),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_supplier_handler,
        dependencies=("payment-terms",),
        version="1",
        natural_key_columns=("code",),
        view_permission="partners:supplier:view",
        create_permission="partners:supplier:edit",
        edit_permission="partners:supplier:edit",
        sample_row={
            "code": "SUP-001",
            "name": "Example supplier",
            "payment_term_code": "",
            "vat_registration_number": "",
            "tax_status": "",
            "currency": "GBP",
            "email": "",
            "phone": "",
            "lead_time_days": "",
            "incoterm_code": "",
            "incoterm_version": "",
            "incoterm_location": "",
            "address_line1": "",
            "address_line2": "",
            "city": "",
            "county": "",
            "postcode": "",
            "country_code": "",
            "is_active": "true",
        },
        mutable_fields=(
            "name",
            "payment_term_code",
            "vat_registration_number",
            "tax_status",
            "currency",
            "email",
            "phone",
            "lead_time_days",
            "incoterm_code",
            "incoterm_version",
            "incoterm_location",
            "address_line1",
            "address_line2",
            "city",
            "county",
            "postcode",
            "country_code",
            "is_active",
        ),
        find_existing=_supplier_find,
        parent_references_of=lambda parsed: (
            (("payment-terms", (parsed["payment_term_code"],)),)
            if parsed.get("payment_term_code")
            else ()
        ),
    )


# ---------------------------------------------------------------------------
# Customers (credit_hold is set only via the audited hold command; excluded)
# ---------------------------------------------------------------------------


def _customer_find(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    row = lock_by_code(session, Customer, parsed.get("code"))
    if row is None:
        return None
    values: dict[str, Any] = {
        "name": row.name,
        "payment_term_code": code_for_id(session, PaymentTerm, row.payment_term_id),
        "credit_limit": row.credit_limit,
        "currency": row.currency,
        "customer_group_code": code_for_id(session, CustomerGroup, row.customer_group_id),
        "fulfilment_method_code": code_for_id(session, FulfilmentMethod, row.fulfilment_method_id),
        "credit_warn_only": row.credit_warn_only,
        "country_code": row.country_code,
        "is_active": row.is_active,
    }
    for field_name in _OPTIONAL_TEXT:
        values[field_name] = getattr(row, field_name)
    return values


def _customer_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    code_value = row.parsed.get("code") or values.get("code")
    existing = lock_by_code(context.session, Customer, code_value)
    operation = decide_operation(context, exists=existing is not None)
    service = CustomerService(context.session)
    if operation == "create":
        if existing is not None:
            raise command_error(
                f"Customer code {str(code_value).upper()!r} already exists.", column="code"
            )
        kwargs: dict[str, Any] = {
            "actor": context.actor,
            "code": require_create_value(values, "code"),
            "name": require_create_value(values, "name"),
            "is_active": _bool_or(values.get("is_active"), True),
        }
        if values.get("payment_term_code") is not None:
            kwargs["payment_term_id"] = resolve_code_id(
                context.session,
                PaymentTerm,
                values["payment_term_code"],
                column="payment_term_code",
                label="payment term",
            )
        if values.get("customer_group_code") is not None:
            kwargs["customer_group_id"] = resolve_code_id(
                context.session,
                CustomerGroup,
                values["customer_group_code"],
                column="customer_group_code",
                label="customer group",
            )
        if values.get("fulfilment_method_code") is not None:
            kwargs["fulfilment_method_id"] = resolve_code_id(
                context.session,
                FulfilmentMethod,
                values["fulfilment_method_code"],
                column="fulfilment_method_code",
                label="fulfilment method",
            )
        for field_name in ("credit_limit", "currency", "credit_warn_only", "country_code"):
            if values.get(field_name) is not None:
                kwargs[field_name] = values[field_name]
        for field_name in _OPTIONAL_TEXT:
            if values.get(field_name) is not None:
                kwargs[field_name] = values[field_name]
        run_command("code", lambda: service.create(**kwargs))
        return
    if existing is None:
        raise command_error(f"Customer code {str(code_value).upper()!r} not found.", column="code")
    kwargs = {}
    if values.get("name") is not None:
        kwargs["name"] = values["name"]
    if values.get("payment_term_code") is not None:
        kwargs["payment_term_id"] = resolve_code_id(
            context.session,
            PaymentTerm,
            values["payment_term_code"],
            column="payment_term_code",
            label="payment term",
        )
    if values.get("customer_group_code") is not None:
        kwargs["customer_group_id"] = resolve_code_id(
            context.session,
            CustomerGroup,
            values["customer_group_code"],
            column="customer_group_code",
            label="customer group",
        )
    # fulfilment_method_id is UNSET-aware in the customer service: sending
    # None explicitly clears it, omitting the kwarg leaves it unchanged.
    if "fulfilment_method_code" in values:
        kwargs["fulfilment_method_id"] = resolve_code_id(
            context.session,
            FulfilmentMethod,
            values["fulfilment_method_code"],
            column="fulfilment_method_code",
            label="fulfilment method",
        )
    for field_name in ("credit_limit", "currency", "credit_warn_only", "country_code"):
        if values.get(field_name) is not None:
            kwargs[field_name] = values[field_name]
    for field_name in _OPTIONAL_TEXT:
        if field_name in values:
            kwargs[field_name] = clear_text(values[field_name])
    if values.get("is_active") is not None:
        kwargs["is_active"] = values["is_active"]
    run_command(
        "code", lambda: service.update(actor=context.actor, customer_id=existing.id, **kwargs)
    )


def _customer_parent_references(parsed: dict[str, Any]) -> tuple[tuple[str, tuple[Any, ...]], ...]:
    refs: list[tuple[str, tuple[Any, ...]]] = []
    if parsed.get("payment_term_code"):
        refs.append(("payment-terms", (parsed["payment_term_code"],)))
    if parsed.get("customer_group_code"):
        refs.append(("customer-groups", (parsed["customer_group_code"],)))
    if parsed.get("fulfilment_method_code"):
        refs.append(("fulfilment-methods", (parsed["fulfilment_method_code"],)))
    return tuple(refs)


def customers_definition() -> ImportDefinition:
    return ImportDefinition(
        key="customers",
        label="Customers",
        columns=(
            ImportColumn("code", parser=parse_code, description="Unique customer code."),
            ImportColumn("name", description="Customer name."),
            ImportColumn(
                "payment_term_code",
                required=False,
                parser=parse_code,
                description="Payment term code.",
            ),
            ImportColumn(
                "credit_limit",
                required=False,
                parser=parse_decimal_string,
                description="Credit limit.",
            ),
            ImportColumn(
                "currency",
                required=False,
                parser=parse_code,
                description="Three-letter currency code (default GBP).",
            ),
            ImportColumn(
                "vat_registration_number", required=False, description="Optional VAT number."
            ),
            ImportColumn("tax_status", required=False, description="Optional tax status."),
            ImportColumn(
                "customer_group_code",
                required=False,
                parser=parse_code,
                description="Customer group code.",
            ),
            ImportColumn(
                "fulfilment_method_code",
                required=False,
                parser=parse_code,
                description="Default fulfilment method code.",
            ),
            ImportColumn(
                "credit_warn_only",
                required=False,
                parser=parse_bool,
                description="True to warn (not block) over the credit limit.",
            ),
            ImportColumn("email", required=False, description="Optional email."),
            ImportColumn("phone", required=False, description="Optional phone."),
            ImportColumn("address_line1", required=False, description="Optional address line 1."),
            ImportColumn("address_line2", required=False, description="Optional address line 2."),
            ImportColumn("city", required=False, description="Optional city."),
            ImportColumn("county", required=False, description="Optional county."),
            ImportColumn("postcode", required=False, description="Optional postcode."),
            ImportColumn(
                "country_code",
                required=False,
                parser=parse_code,
                description="Two-letter country code.",
            ),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_customer_handler,
        dependencies=("payment-terms", "customer-groups", "fulfilment-methods"),
        version="1",
        natural_key_columns=("code",),
        view_permission="partners:customer:view",
        create_permission="partners:customer:edit",
        edit_permission="partners:customer:edit",
        sample_row={
            "code": "CUS-001",
            "name": "Example customer",
            "payment_term_code": "",
            "credit_limit": "1000.0000",
            "currency": "GBP",
            "vat_registration_number": "",
            "tax_status": "",
            "customer_group_code": "",
            "fulfilment_method_code": "",
            "credit_warn_only": "false",
            "email": "",
            "phone": "",
            "address_line1": "",
            "address_line2": "",
            "city": "",
            "county": "",
            "postcode": "",
            "country_code": "",
            "is_active": "true",
        },
        mutable_fields=(
            "name",
            "payment_term_code",
            "credit_limit",
            "currency",
            "vat_registration_number",
            "tax_status",
            "customer_group_code",
            "fulfilment_method_code",
            "credit_warn_only",
            "email",
            "phone",
            "address_line1",
            "address_line2",
            "city",
            "county",
            "postcode",
            "country_code",
            "is_active",
        ),
        find_existing=_customer_find,
        parent_references_of=_customer_parent_references,
    )
