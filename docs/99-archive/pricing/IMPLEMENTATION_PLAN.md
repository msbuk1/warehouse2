# Pricing & Discounts — Implementation Plan

> **Approach:** Vertical slices with checkpoints between each. Smallest testable changes per slice.

**Goal:** Implement the full price resolution chain and auto-discount system for sales orders.

**Architecture:** 4 new DB tables (customer_groups, discounts, price_lists, price_list_lines, customer_prices) + price resolution function + API endpoints + SO form integration.

**Tech Stack:** Flask, SQLAlchemy, Flask-Migrate/Alembic, PostgreSQL, AdminLTE 3

**Context:** See `docs/CONTEXT.md` — Pricing & Discounts section and Obsidian vault `warehouse/pricing-context.md`.

---

## Price Resolution Summary

| # | Source | Notes |
|---|--------|-------|
| 1 | Line override | Manual `unit_price` on the SO line |
| 2 | Customer-specific price | `customer_prices` — negotiated deal, ignores price lists |
| 3 | Order header price list | User-selected on SO, replaces group default |
| 4 | Customer group → Price Lists | Multiple lists; order_date in window; **shortest date range wins** (bounded > unbounded) |
| 5 | Product master | `retail_price` fallback |

## Discount Resolution Summary

Collect discounts matching the product's `id`, `type_id`, and `category_id` → pick highest `discount_pct`.

---

## Slice 1: Customer Group Model + Customer FK

**Objective:** Add customer groups table, add `group_id` to Customer, seed default groups.

**Files:**
- Modify: `app/models.py` — add CustomerGroup model + Customer.group_id FK
- Create: `migrations/versions/XXXX_add_customer_groups.py`
- Create: `app/routes/customer_group_routes.py` — CRUD API
- Create: `app/seed/permissions.py` or seed logic

### Step 1: Add CustomerGroup model

Add to `app/models.py` after existing models:

```python
class CustomerGroup(db.Model):
    __tablename__ = 'customer_groups'
    id = Column(Integer, primary_key=True)
    name = Column(String(100), unique=True, nullable=False)
    description = Column(String(255))
    is_active = Column(Boolean, default=True)
    
    customers = relationship('Customer', backref='group')
```

### Step 2: Add group_id to Customer

```python
# In Customer model, add:
group_id = Column(Integer, ForeignKey('customer_groups.id'), nullable=True)
```

### Step 3: Generate migration

```bash
flask db migrate -m "add customer_groups table and customer group_id FK"
flask db upgrade
```

### Step 4: Create CRUD API routes

Create `app/routes/customer_group_routes.py`:
- `GET /api/customer-groups` — list all
- `GET /api/customer-groups/<id>` — single
- `POST /api/customer-groups` — create
- `PUT /api/customer-groups/<id>` — update
- `DELETE /api/customer-groups/<id>` — delete (soft: set is_active=false)

Permission slug: `pricing:customer-groups`

### Step 5: Register blueprint in app factory

In `app/__init__.py` or `app/main.py`, register the blueprint.

### Step 6: Seed default groups + permissions

`app/seed/permissions.py` — seed `pricing:customer-groups` slug and default groups ("Wholesale", "Retail", "VIP").

### Test

```bash
curl -X POST /api/customer-groups -H 'Content-Type: application/json' -d '{"name":"Wholesale"}'
curl /api/customer-groups
curl -X PUT /api/customers/1 -H 'Content-Type: application/json' -d '{"group_id": 1}'
```

---

## Slice 2: Discounts Model + API

**Objective:** Add the polymorphic `discounts` table, CRUD API, and discount resolution function.

### Model

```python
class Discount(db.Model):
    __tablename__ = 'discounts'
    id = Column(Integer, primary_key=True)
    target_type = Column(String(20), nullable=False)  # 'product', 'product_type', 'category'
    target_id = Column(Integer, nullable=False)
    discount_pct = Column(Numeric(5, 2), nullable=False)
    valid_from = Column(Date, nullable=True)
    valid_to = Column(Date, nullable=True)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
```

Index on `(target_type, target_id)` for fast lookups.

### API Routes — `app/routes/discount_routes.py`

Permission slug: `pricing:discounts`

- `GET /api/discounts` — list all, with filter params: `target_type`, `target_id`, `is_active`
- `GET /api/discounts/<id>` — single
- `POST /api/discounts` — create
- `PUT /api/discounts/<id>` — update
- `DELETE /api/discounts/<id>` — soft delete

### Discount Resolution Function — `app/pricing/resolver.py`

```python
def get_best_discount(product_id: int) -> Decimal:
    """Return the highest active discount_pct for a product across all three levels, or 0."""
    product = Product.query.get(product_id)
    if not product:
        return Decimal('0')
    
    today = date.today()
    discount = (
        Discount.query
        .filter(
            Discount.is_active == True,
            db.or_(
                db.and_(Discount.target_type == 'product', Discount.target_id == product_id),
                db.and_(Discount.target_type == 'product_type', Discount.target_id == product.type_id),
                db.and_(Discount.target_type == 'category', Discount.target_id == product.category_id),
            ),
            db.or_(Discount.valid_from.is_(None), Discount.valid_from <= today),
            db.or_(Discount.valid_to.is_(None), Discount.valid_to >= today),
        )
        .order_by(Discount.discount_pct.desc())
        .first()
    )
    return discount.discount_pct if discount else Decimal('0')
```

### Migration

```bash
flask db migrate -m "add discounts table"
flask db upgrade
```

### Test

```bash
# Create a category discount
curl -X POST /api/discounts -H 'Content-Type: application/json' \
  -d '{"target_type":"category","target_id":1,"discount_pct":10.00}'
# Test resolver
python -c "from app.pricing.resolver import get_best_discount; print(get_best_discount(1))"
```

---

## Slice 3: Price List Models + API

**Objective:** Add `price_lists` and `price_list_lines` tables, CRUD APIs.

### Models

```python
class PriceList(db.Model):
    __tablename__ = 'price_lists'
    id = Column(Integer, primary_key=True)
    name = Column(String(100), nullable=False)
    valid_from = Column(Date, nullable=True)
    valid_to = Column(Date, nullable=True)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    lines = relationship('PriceListLine', backref='price_list', cascade='all, delete-orphan')

class PriceListLine(db.Model):
    __tablename__ = 'price_list_lines'
    id = Column(Integer, primary_key=True)
    price_list_id = Column(Integer, ForeignKey('price_lists.id', ondelete='CASCADE'), nullable=False)
    product_id = Column(Integer, ForeignKey('products.id'), nullable=False)
    min_qty = Column(Integer, default=1)
    price = Column(Numeric(15, 2), nullable=False)
```

Index on `(price_list_id, product_id)`.

### API Routes — `app/routes/price_list_routes.py`

Permission slug: `pricing:price-lists`

Price Lists:
- `GET /api/price-lists` — list all
- `GET /api/price-lists/<id>` — single with lines
- `POST /api/price-lists` — create
- `PUT /api/price-lists/<id>` — update
- `DELETE /api/price-lists/<id>` — soft delete

Price List Lines (nested under price list):
- `GET /api/price-lists/<id>/lines` — list lines
- `POST /api/price-lists/<id>/lines` — add line (bulk: accepts array)
- `PUT /api/price-lists/lines/<line_id>` — update line
- `DELETE /api/price-lists/lines/<line_id>` — delete line

### CustomerGroup — price_list relationship

Update CustomerGroup model to hold multiple price lists:

```python
class CustomerGroup(db.Model):
    __tablename__ = 'customer_groups'
    ...
    price_list_ids = Column(JSON, default=list)  # List of price_list IDs
```

This avoids a join table. For larger needs, add a `group_price_lists` join table later.

### Migration

```bash
flask db migrate -m "add price lists and price list lines"
flask db upgrade
```

### Test

```bash
curl -X POST /api/price-lists -H 'Content-Type: application/json' \
  -d '{"name":"Standard 2026","valid_from":"2026-01-01","valid_to":"2026-12-31"}'
curl -X POST /api/price-lists/1/lines -H 'Content-Type: application/json' \
  -d '[{"product_id":1,"min_qty":1,"price":12.50},{"product_id":1,"min_qty":10,"price":10.00}]'
```

---

## Slice 4: Customer Prices Model + API

**Objective:** Add `customer_prices` table for negotiated per-customer pricing.

### Model

```python
class CustomerPrice(db.Model):
    __tablename__ = 'customer_prices'
    id = Column(Integer, primary_key=True)
    customer_id = Column(Integer, ForeignKey('customers.id'), nullable=False)
    product_id = Column(Integer, ForeignKey('products.id'), nullable=False)
    min_qty = Column(Integer, default=1)
    price = Column(Numeric(15, 2), nullable=False)
    valid_from = Column(Date, nullable=True)
    valid_to = Column(Date, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
```

Index on `(customer_id, product_id)`.

### API Routes — `app/routes/customer_price_routes.py`

Permission slug: `pricing:customer-prices`

- `GET /api/customer-prices` — list, filterable by `customer_id`, `product_id`
- `GET /api/customer-prices/<id>` — single
- `POST /api/customer-prices` — create (bulk or single)
- `PUT /api/customer-prices/<id>` — update
- `DELETE /api/customer-prices/<id>` — delete

### Migration

```bash
flask db migrate -m "add customer_prices table"
flask db upgrade
```

---

## Slice 5: Price Resolution Engine

**Objective:** Implement the core price resolution function that traverses all 5 levels.

**File:** Create `app/pricing/resolver.py` (or extend from Slice 2)

```python
def resolve_price(
    product_id: int,
    customer_id: int,
    quantity: int = 1,
    header_price_list_id: int | None = None,
) -> Decimal:
    """Resolve the best price for a product given customer + quantity.
    
    Returns the unit_price (before discount).
    """
    ...
```

Resolution steps:
1. Check `customer_prices` for `(customer_id, product_id)` where `quantity >= min_qty` and date-valid — pick **highest `min_qty`** that's <= quantity
2. If `header_price_list_id` set, check that price list's lines for product — pick **highest `min_qty`** <= quantity
3. Check customer's group → group's price lists — filter by date window, **shortest range wins** — pick **highest `min_qty`** <= quantity
4. Fallback to `product.retail_price`

### Combined `resolve_line_pricing(product_id, customer_id, quantity, header_price_list_id)` 

Returns `(unit_price, discount_pct)` — calls `resolve_price()` + `get_best_discount()`.

### Tests

```python
def test_resolve_price_customer_price_beats_list():
    # Customer price of 10.00 should beat price list of 12.50
    price = resolve_price(product_id=1, customer_id=1)
    assert price == Decimal('10.00')

def test_resolve_price_quantity_break():
    # Qty 50 should get 51+ tier price, not 1-10 tier
    price = resolve_price(product_id=1, customer_id=1, quantity=50)
    assert price == Decimal('7.00')

def test_resolve_price_fallback_to_retail():
    price = resolve_price(product_id=999, customer_id=1)
    assert price == Decimal('15.00')

def test_best_discount():
    pct = get_best_discount(product_id=1)
    assert pct == Decimal('15')  # category 15% > product 10%
```

---

## Slice 6: SO Form Integration

**Objective:** Wire the pricing engine into the sales order form.

### Backend: Auto-populate on order line creation

Update `POST /api/sales/orders` route (`sales_routes.py:74`):

When a line doesn't have `unit_price` or `discount_pct` set, auto-resolve:
```python
from app.pricing.resolver import resolve_line_pricing

for line_data in data['lines']:
    unit_price = line_data.get('unit_price')
    discount_pct = line_data.get('discount_pct')
    
    if unit_price is None or discount_pct is None:
        resolved_price, resolved_discount = resolve_line_pricing(
            product_id=line_data['product_id'],
            customer_id=data['customer_id'],
            quantity=line_data.get('quantity', 1),
            header_price_list_id=data.get('price_list_id'),
        )
        if unit_price is None:
            unit_price = resolved_price
        if discount_pct is None:
            discount_pct = resolved_discount
```

### Backend: Price list override on SO header

Add `price_list_id` FK to `SalesOrder` model:
```python
# In SalesOrder model:
price_list_id = Column(Integer, ForeignKey('price_lists.id'), nullable=True)
```

Update the `PUT /api/sales/orders/<oid>` to handle price list changes:
```python
# If price_list_id changed and user confirmed reprice, re-run resolution
```

### Frontend: Price list dropdown on SO header

Add a price list selector to the SO form header area. When changed, show confirmation modal:
**"Reprice existing lines? (Yes/No)"**

### Frontend: Auto-discount display

When a product is added to a line and `discount_pct` is auto-resolved, display it in the discount input field. Only if the user hasn't manually set a value.

### Migration

```bash
flask db migrate -m "add price_list_id to sales_orders"
flask db upgrade
```

### Bug Fix: `recalc_totals()`

Fix `SalesOrder.recalc_totals()` in `app/models.py:1127-1132`:
```python
self.total_value = sum(
    l.line_total for l in self.lines  # Use pre-calculated line_total
)
# OR recalculate with discount:
# (l.quantity_ordered * l.unit_price) * (1 - l.discount_pct / 100)
```

---

## Database Migrations Order

```
Slice 1: X1_add_customer_groups.py
Slice 2: X2_add_discounts.py
Slice 3: X3_add_price_lists.py
Slice 4: X4_add_customer_prices.py
Slice 6: X5_add_price_list_id_to_sales_orders.py
```

Each migration can be generated independently. Run `flask db upgrade` after each slice.

## Permission Slugs to Seed

| Slug | Slices | Description |
|------|--------|-------------|
| `pricing:customer-groups` | Slice 1 | Manage customer groups |
| `pricing:discounts` | Slice 2 | Manage product/type/category discounts |
| `pricing:price-lists` | Slice 3 | Manage price lists and lines |
| `pricing:customer-prices` | Slice 4 | Manage customer-specific prices |

All seeded at Slice 1 for Admin role.

## Execution Checkpoints

After each slice:
1. Run migration: `flask db upgrade`
2. Test basic CRUD via curl
3. Confirm with Matt before next slice