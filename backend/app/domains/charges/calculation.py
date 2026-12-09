"""The single charge calculation service (X-28, P2I-35, O2C-38).

Orders, fulfilment documents and invoices all call
``ChargeCalculationService.calculate``; no caller re-implements the basis
math. ``FLAT`` uses a basis quantity of 1. ``WEIGHT`` and ``VOLUME`` sum
``quantity x unit weight/volume`` over stock lines only. Quantities are the
stock-converted line quantities, so a sales line entered in a sales UoM
contributes its converted stock quantity (O2C-38).

Which product weight? Migration 0014 split the legacy ``unit_weight_kg``
into ``net_weight_kg`` and ``gross_weight_kg`` (both seeded from it). A
weight charge prices the goods as shipped, so WEIGHT uses
``gross_weight_kg``; VOLUME uses ``unit_volume_m3``. A stock line with a
positive quantity whose product lacks the relevant value is rejected with a
domain error naming the product (P2I-35).

Line inputs are mappings or plain objects carrying ``product`` (a ``Product``,
a mapping, or a product id) or ``product_id``, a ``quantity`` (or
``stock_quantity``) and optionally ``is_stock``. Product-type codes
``SERVICE`` and ``CHARGE`` (case-insensitive) are never stock lines, and an
explicit ``is_stock=False`` also excludes a line. ``fulfilled_quantities``
remaps a line's quantity for fulfilment recalculation, keyed by zero-based
line index (checked first) or by product id.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.catalog.models import Product
from app.domains.charges.models import CHARGE_BASES
from app.domains.platform.money import MoneyError, as_decimal, round_line_money, to_money
from app.domains.platform.quantity import QUANTITY_QUANTUM

NON_STOCK_PRODUCT_TYPE_CODES = frozenset({"SERVICE", "CHARGE"})


@dataclass(frozen=True)
class ChargeCalculation:
    """The outcome of one calculation: basis quantity and rounded amount."""

    basis: str
    rate: Decimal
    basis_quantity: Decimal
    amount: Decimal


def _value(source: Any, *names: str) -> Any | None:
    """First present field of a mapping/object line, definition or product."""

    for name in names:
        if isinstance(source, Mapping):
            if name in source:
                return source[name]
        elif hasattr(source, name):
            return getattr(source, name)
    return None


def _decimal(value: Any, *, field: str) -> Decimal:
    try:
        return as_decimal(value)
    except MoneyError as exc:
        raise UnprocessableError(f"{field}: {exc}", details={"field": field}) from exc


def _product_label(product: Any) -> str:
    sku = _value(product, "sku")
    if isinstance(sku, str) and sku.strip():
        return sku.strip()
    product_id = _value(product, "id", "product_id")
    return str(product_id) if product_id is not None else "unknown product"


def _product_type_code(line: Any, product: Any) -> str | None:
    for source in (line, product):
        if source is None:
            continue
        for name in ("product_type_code", "type_code"):
            code = _value(source, name)
            if isinstance(code, str) and code.strip():
                return code.strip().upper()
        product_type = _value(source, "product_type", "type")
        if isinstance(product_type, str) and product_type.strip():
            return product_type.strip().upper()
        code = _value(product_type, "code") if product_type is not None else None
        if isinstance(code, str) and code.strip():
            return code.strip().upper()
    return None


class ChargeCalculationService:
    """Calculate flat, weight and volume charge amounts (X-28)."""

    def __init__(self, session: Session | None = None) -> None:
        self._session = session

    def calculate(
        self,
        definition: Any,
        lines: Sequence[Any],
        fulfilled_quantities: Mapping[int | uuid.UUID | str, Decimal | int | str] | None = None,
    ) -> ChargeCalculation:
        """Return the basis quantity and amount for one definition and lines."""

        basis = str(_value(definition, "basis") or "").strip().upper()
        if basis not in CHARGE_BASES:
            raise UnprocessableError(
                "basis is not a recognised charge basis.", details={"field": "basis"}
            )
        rate = to_money(_decimal(_value(definition, "rate"), field="rate"))
        if rate < 0:
            raise UnprocessableError("rate must not be negative.", details={"field": "rate"})
        if basis == "FLAT":
            basis_quantity = Decimal("1").quantize(QUANTITY_QUANTUM)
            return ChargeCalculation(
                basis=basis,
                rate=rate,
                basis_quantity=basis_quantity,
                amount=round_line_money(rate * basis_quantity),
            )

        overrides = self._normalise_overrides(fulfilled_quantities)
        total = Decimal("0")
        for index, line in enumerate(lines):
            product = self._resolve_product(line, index=index)
            if not self._is_stock_line(line, product):
                continue
            quantity = self._line_quantity(line, index=index, product=product, overrides=overrides)
            if quantity == 0:
                continue
            measure_names = (
                ("gross_weight_kg", "unit_weight_kg", "weight_kg")
                if basis == "WEIGHT"
                else ("unit_volume_m3", "volume_m3", "volume")
            )
            measure = _value(product, *measure_names)
            amount_value = _decimal(measure, field="basis") if measure is not None else None
            if amount_value is None or amount_value <= 0:
                field_name = "gross_weight_kg" if basis == "WEIGHT" else "unit_volume_m3"
                raise UnprocessableError(
                    f"Product {_product_label(product)!r} has no positive {field_name} "
                    f"for a {basis} charge.",
                    details={
                        "field": "basis",
                        "basis": basis,
                        "product_id": str(_value(product, "id", "product_id") or ""),
                        "product_sku": _product_label(product),
                    },
                )
            total += quantity * amount_value
        # Snapshot at the stored 4-dp scale first so the amount reconciles
        # exactly against the stored basis quantity.
        basis_quantity = total.quantize(QUANTITY_QUANTUM, rounding=ROUND_HALF_UP)
        return ChargeCalculation(
            basis=basis,
            rate=rate,
            basis_quantity=basis_quantity,
            amount=round_line_money(rate * basis_quantity),
        )

    # -- line handling ------------------------------------------------------

    def _resolve_product(self, line: Any, *, index: int) -> Any:
        raw = _value(line, "product")
        if raw is None:
            raw = _value(line, "product_id")
        if raw is None:
            raise UnprocessableError(
                f"Line {index + 1} does not carry a product.",
                details={"field": "product_id", "line_index": index},
            )
        if isinstance(raw, Product):
            return raw
        if isinstance(raw, Mapping) or hasattr(raw, "sku") or hasattr(raw, "gross_weight_kg"):
            return raw
        product_id: uuid.UUID
        if isinstance(raw, uuid.UUID):
            product_id = raw
        elif isinstance(raw, str):
            try:
                product_id = uuid.UUID(raw.strip())
            except ValueError as exc:
                raise UnprocessableError(
                    "product does not reference an existing product.",
                    details={"field": "product_id", "line_index": index},
                ) from exc
        else:
            return raw
        if self._session is None:
            raise UnprocessableError(
                "Resolving a product id line requires a session.",
                details={"field": "product_id", "line_index": index},
            )
        product = self._session.get(Product, product_id)
        if product is None:
            raise UnprocessableError(
                "product_id does not reference an existing product.",
                details={"field": "product_id", "line_index": index},
            )
        return product

    @staticmethod
    def _is_stock_line(line: Any, product: Any) -> bool:
        explicit = _value(line, "is_stock", "stock")
        if explicit is not None and not bool(explicit):
            return False
        type_code = _product_type_code(line, product)
        return type_code not in NON_STOCK_PRODUCT_TYPE_CODES

    @staticmethod
    def _normalise_overrides(
        fulfilled: Mapping[int | uuid.UUID | str, Decimal | int | str] | None,
    ) -> dict[int | uuid.UUID | str, Decimal]:
        overrides: dict[int | uuid.UUID | str, Decimal] = {}
        for key, value in (fulfilled or {}).items():
            quantity = _decimal(value, field="fulfilled_quantity")
            if quantity < 0:
                raise UnprocessableError(
                    "fulfilled_quantity must not be negative.",
                    details={"field": "fulfilled_quantities"},
                )
            if isinstance(key, bool):
                raise UnprocessableError(
                    "fulfilled_quantities keys must be a line index or product id.",
                    details={"field": "fulfilled_quantities"},
                )
            if isinstance(key, (int, uuid.UUID)):
                overrides[key] = quantity
            else:
                try:
                    overrides[uuid.UUID(str(key).strip())] = quantity
                except ValueError:
                    overrides[str(key)] = quantity
        return overrides

    @staticmethod
    def _line_quantity(
        line: Any,
        *,
        index: int,
        product: Any,
        overrides: Mapping[int | uuid.UUID | str, Decimal],
    ) -> Decimal:
        if index in overrides:
            return overrides[index]
        product_id = _value(product, "id", "product_id")
        if isinstance(product_id, uuid.UUID) and product_id in overrides:
            return overrides[product_id]
        if product_id is not None and str(product_id) in overrides:
            return overrides[str(product_id)]
        raw = _value(line, "quantity", "stock_quantity")
        if raw is None:
            raise UnprocessableError(
                f"Line {index + 1} does not carry a quantity.",
                details={"field": "quantity", "line_index": index},
            )
        quantity = _decimal(raw, field="quantity")
        if quantity < 0:
            raise UnprocessableError(
                "quantity must not be negative.", details={"field": "quantity"}
            )
        return quantity


__all__ = [
    "NON_STOCK_PRODUCT_TYPE_CODES",
    "ChargeCalculation",
    "ChargeCalculationService",
]
