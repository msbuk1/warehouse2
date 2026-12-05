# Accounting Module — Implementation Plan (Revised v2)

## Overview

Add UK VAT support, invoice documents, chart of accounts, journal entries, and payment tracking to the warehouse system. Each slice is independently testable and builds on the previous.

**Document Flow (Final State)**:
```
SALES:    SO → Confirm → Fulfill → Ship → Sales Invoice → Receipt Payment → Close
PURCHASE: PO → Confirm → Receive → Purchase Invoice → Make Payment → Close
```

**Accounting Trigger**: Invoice posting (not order, not shipment).

---

## Key Design Decisions (Revised)

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Decimal precision | `Numeric(15, 4)` for unit prices/costs, `Numeric(15, 2)` for totals | Prevents rounding mismatches; rounding happens once at total calculation |
| Payment model | `PaymentAllocation` join table (not 1:1 payment-invoice) | Supports multi-invoice payments, cross-payments, overpayments |
| Source document refs | Proper FK columns (not `ref_type`/`ref_id` string) | FK constraints, cascade behavior, ORM relationships, no typos |
| Invoice numbering | Reuses existing `DocumentSequence` model + `generate_doc_number()` | Already atomic, race-safe, date-based. Add new doc_types: `SI`, `PI`, `JE`, `PAY`, `CN` |
| Audit trail | `SettingsAuditLog` for all accounting mutations | Required for compliance; reuse existing audit infrastructure |
| Currency | `currency='GBP'` on all money columns from day one | Zero-cost now, painful to retrofit |
| Inventory valuation | WAC already on `Product.moving_average_cost` (Numeric 15,4) | Update WAC on each purchase invoice recording |

---

## Dependencies & References

### Direct Dependencies (add to requirements.txt)
```
ofxparse>=0.21        # Bank statement OFX/QFX parsing (Slice 6)
weasyprint>=60        # HTML to PDF for invoice generation (Slices 2-3)
```

### Reference Projects (patterns to borrow, not embed)

| Project | URL | License | What We Borrow |
|---------|-----|---------|----------------|
| **python-accounting** | github.com/ekmungai/python-accounting | MIT | Model design: Account types enum, transaction types, line items, aging schedules, partial payment clearing |
| **ofxparse** | github.com/jseutter/ofxparse | MIT | Direct dep — OFX/QFX parsing for bank import |
| **python-bank-reconciliation** | github.com/SunFlower-Nz/python-bank-reconciliation | MIT | Matching algorithm: exact, fuzzy (date ±N days, amount threshold), duplicate detection |
| **gnucash-uk-vat** | github.com/cybermaggedon/gnucash-uk-vat | GPL | VAT box formulas (Box 1-9) — reference only, GPL prevents embedding |
| **WeasyPrint** | weasyprint.com | BSD | Direct dep — HTML+CSS to PDF for invoice print views |
| **bookkeeping-webapp** | github.com/tajsadiq/bookkeeping-webapp | — | Flask + double-entry patterns — simple reference for journal entry form UI |

### Key Patterns to Borrow

**From python-accounting**:
- Account type enum: `BANK, RECEIVABLE, PAYABLE, OPERATING_REVENUE, OPERATING_EXPENSE, DIRECT_EXPENSE, NON_CURRENT_ASSET, CONTROL`
- Transaction types as classes: `CashSale`, `ClientInvoice`, `SupplierBill`, `JournalEntry` — each with its own posting logic
- Line item model: separate from transaction, with tax assignment per line
- Assignment model: links payments to invoices for partial clearing (`invoice.cleared_amount`, `invoice.balance`)
- Aging schedule: query receivables/payables, bucket by due_date vs today

**From python-bank-reconciliation**:
- Matching strategy: exact (amount + date) → fuzzy (date ±3 days, amount ±£0.01) → manual
- Duplicate detection: hash of (date + amount + reference) for idempotent imports
- Report structure: matched, bank-only, internal-only, duplicates

**From gnucash-uk-vat**:
- VAT box formulas:
  - Box 1 = SUM(vat_amount) where sales invoices issued in period
  - Box 4 = SUM(vat_amount) where purchase invoices recorded in period
  - Box 5 = Box 1 - Box 4 (net payable)
  - Box 6 = SUM(net_amount) on sales invoices
  - Box 7 = SUM(net_amount) on purchase invoices
  - **Credit notes**: subtract from the box of the original transaction type, in the period the credit note is issued (not original invoice period)

**From WeasyPrint**:
- Invoice template: Jinja2 HTML + CSS → `HTML(template).write_pdf()`
- Company header, line items table, totals footer, payment terms

---

## Slice 1: VAT Rates + Partner Accounting Fields

**Goal**: UK VAT rates exist in the system. Customer and supplier records carry payment terms, VAT registration, bank details, and payment method defaults. Order lines calculate net/vat/gross.

### Models

#### `VatRate` (new)
```python
class VatRate(db.Model):
    __tablename__ = 'vat_rates'
    
    id = Column(Integer, primary_key=True)
    code = Column(String(10), unique=True, nullable=False)   # 'STD', 'RED', 'ZERO', 'EXEMPT'
    name = Column(String(50), nullable=False)                 # 'Standard Rate', 'Reduced Rate'...
    rate = Column(Numeric(5, 2), nullable=False)              # 20.00, 5.00, 0.00
    is_default = Column(Boolean, default=False)               # Only one can be default
    active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
```

**Seed data**:
| code | name | rate | is_default |
|------|------|------|------------|
| STD | Standard Rate | 20.00 | ✓ |
| RED | Reduced Rate | 5.00 | |
| ZERO | Zero Rate | 0.00 | |
| EXEMPT | Exempt | 0.00 | |

#### `PaymentMethod` (new)
```python
class PaymentMethod(db.Model):
    __tablename__ = 'payment_methods'
    
    id = Column(Integer, primary_key=True)
    code = Column(String(20), unique=True, nullable=False)   # 'BACS', 'CARD', 'CHEQUE'...
    name = Column(String(50), nullable=False)
    is_receiving = Column(Boolean, default=True)   # Can receive payments (customer receipts)
    is_sending = Column(Boolean, default=True)     # Can send payments (supplier payments)
    active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
```

**Seed data**:
| code | name | receiving | sending |
|------|------|-----------|---------|
| BACS | Bank Transfer (BACS) | ✓ | ✓ |
| CARD | Card Payment | ✓ | ✓ |
| CHEQUE | Cheque | ✓ | ✓ |
| CASH | Cash | ✓ | ✓ |
| DD | Direct Debit | | ✓ |
| SO | Standing Order | | ✓ |
| CREDIT | Credit Note | ✓ | ✓ |

#### Changes to `Customer` (existing: lines 871-884)
```python
# Existing fields preserved: id, code, name, email, address_line1/2, city, county, postcode, phone, is_active

# NEW — Payment & accounting fields
payment_terms_days = Column(Integer, default=30)          # Days from invoice to due date
payment_method_id = Column(Integer, ForeignKey('payment_methods.id'), nullable=True)
credit_limit = Column(Numeric(15, 2), default=0)          # Max outstanding balance
vat_registration = Column(String(20), nullable=True)       # GB123456789
tax_exempt = Column(Boolean, default=False)                # If True, don't charge VAT

# NEW — Bank details (for direct debit / refunds)
bank_sort_code = Column(String(10), nullable=True)
bank_account_number = Column(String(20), nullable=True)
bank_account_name = Column(String(100), nullable=True)
bank_reference = Column(String(50), nullable=True)         # Their ref on bank statement

# NEW — Country (existing has address but no country)
country = Column(String(50), default='United Kingdom')

# NEW — Relationships
payment_method = relationship('PaymentMethod')

# NEW — Timestamps
updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
```

#### Changes to `Supplier` (existing: lines 855-868)
```python
# Existing fields preserved: id, code, name, email, address_line1/2, city, county, postcode, is_active

# NEW — Payment & accounting fields
payment_terms_days = Column(Integer, default=30)
payment_method_id = Column(Integer, ForeignKey('payment_methods.id'), nullable=True)
vat_registration = Column(String(20), nullable=True)
tax_exempt = Column(Boolean, default=False)

# NEW — Bank details (for making payments)
bank_sort_code = Column(String(10), nullable=True)
bank_account_number = Column(String(20), nullable=True)
bank_account_name = Column(String(100), nullable=True)
bank_reference = Column(String(50), nullable=True)         # Our ref on their bank statement

# NEW — Country
country = Column(String(50), default='United Kingdom')

# NEW — Relationships
payment_method = relationship('PaymentMethod')

# NEW — Timestamps
updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
```

#### Changes to `Product` (existing: lines 353-385)
```python
# Add after retail_price (line 363):
vat_rate_id = Column(Integer, ForeignKey('vat_rates.id'), nullable=True)
vat_rate = relationship('VatRate')
```
Default to STD (20%) on new products. Nullable for backward compat.

#### Changes to `SalesOrderLine` (existing: lines 1135-1161)
```python
# Add after line_total (line 1152):
vat_rate_id = Column(Integer, ForeignKey('vat_rates.id'), nullable=True)
vat_rate_pct = Column(Numeric(5, 2), default=20.00)  # Snapshot at order time
net_amount = Column(Numeric(15, 2))                   # qty * unit_price (after discount)
vat_amount = Column(Numeric(15, 2))                   # net * vat_rate_pct / 100, rounded to 2dp
gross_amount = Column(Numeric(15, 2))                 # net + vat
```

#### Changes to `PurchaseOrderLine` (existing: lines 519-540)
```python
# Add after line_total (line 531):
vat_rate_id = Column(Integer, ForeignKey('vat_rates.id'), nullable=True)
vat_rate_pct = Column(Numeric(5, 2), default=20.00)  # Snapshot at order time
net_amount = Column(Numeric(15, 2))                   # qty * unit_cost
vat_amount = Column(Numeric(15, 2))                   # net * vat_rate_pct / 100, rounded to 2dp
gross_amount = Column(Numeric(15, 2))                 # net + vat
```

#### Changes to `SalesOrder` (existing: lines 1082-1133)
```python
# Add after total_value (line 1103):
total_net = Column(Numeric(15, 2), default=0)
total_vat = Column(Numeric(15, 2), default=0)
total_gross = Column(Numeric(15, 2), default=0)
```

Update `recalc_totals()` (line 1127) to compute net/vat/gross from lines:
```python
def recalc_totals(self):
    self.total_qty = sum(l.quantity_ordered for l in self.lines)
    self.total_net = sum(l.net_amount or 0 for l in self.lines)
    self.total_vat = sum(l.vat_amount or 0 for l in self.lines)
    self.total_gross = sum(l.gross_amount or 0 for l in self.lines)
    self.total_value = self.total_net  # Keep for backward compat
```

#### Changes to `PurchaseOrder` (existing: lines 463-516)
```python
# Add after total_amount (line 486):
total_net = Column(Numeric(15, 2), default=0)
total_vat = Column(Numeric(15, 2), default=0)
total_gross = Column(Numeric(15, 2), default=0)
```

Update `recalc_totals()` (line 511) similarly.

#### Line-Level VAT Calculation Helper
```python
def calc_line_vat(quantity, unit_price, discount_pct, vat_rate_pct):
    """Calculate net/vat/gross for an order or invoice line.
    
    Rounding: net is rounded to 2dp, then vat is rounded to 2dp.
    gross = net + vat (no further rounding needed).
    """
    net = round(quantity * unit_price * (1 - (discount_pct or 0) / 100), 2)
    vat = round(net * (vat_rate_pct or 0) / 100, 2)
    gross = net + vat
    return net, vat, gross
```

### Document Numbering (extend existing `DocumentSequence`)

Add new doc types to `SystemConfig.seed_defaults()` (after line 89):
```python
('doc.sales_invoice.prefix', 'SI', 'string', 'Sales Invoice document number prefix', False),
('doc.purchase_invoice.prefix', 'PI', 'string', 'Purchase Invoice document number prefix', False),
('doc.journal.prefix', 'JE', 'string', 'Journal Entry document number prefix', False),
('doc.payment.prefix', 'PAY', 'string', 'Payment document number prefix', False),
('doc.credit_note.prefix', 'CN', 'string', 'Credit Note document number prefix', False),
```

These plug directly into the existing `generate_doc_number('SI')` → `SI-20260628-001`.

### Routes & UI

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/admin/vat-rates` | GET | List VAT rates (admin page) |
| `/api/vat-rates` | GET | List active rates (for dropdowns) |
| `/api/vat-rates` | POST | Create rate |
| `/api/vat-rates/<id>` | PUT | Update rate |
| `/api/vat-rates/<id>` | DELETE | Soft-delete (set active=false) |
| `/admin/payment-methods` | GET | List payment methods (admin page) |
| `/api/payment-methods` | GET | List active methods (for dropdowns, filterable by type) |

**UI changes**:
- Admin → VAT Rates page: CRUD for rates
- Admin → Payment Methods page: CRUD for methods
- Product form: add VAT rate dropdown (defaults to Standard)
- Customer form: add Accounting tab (payment terms, VAT reg, bank details)
- Supplier form: add Accounting tab (payment terms, VAT reg, bank details)
- Sales order lines: show VAT rate, net, VAT, gross columns
- Purchase order lines: show VAT rate, VAT, gross columns
- Order headers: show total net, total VAT, total gross

### Permissions

Add new permission slugs to `seed_rbac()` (after line 270):

| Permission | Slug | Description |
|------------|------|-------------|
| View banking details | `partners:banking:view` | View customer/supplier bank sort code, account number, account name |
| Edit banking details | `partners:banking:edit` | Edit banking details |
| View invoices | `accounting:invoices:view` | View sales/purchase invoices |
| Create invoices | `accounting:invoices:create` | Create and issue invoices |
| View journal entries | `accounting:journal:view` | View journal entries |
| Create journal entries | `accounting:journal:create` | Create/post journal entries |
| View financial reports | `accounting:reports:view` | View financial reports (trial balance, P&L, VAT) |
| View payments | `accounting:payments:view` | View payment records |
| Create payments | `accounting:payments:create` | Record payments |

**Banking field visibility**:
- Customer/Supplier API endpoints mask banking fields (`bank_sort_code`, `bank_account_number`, `bank_account_name`) unless user has `partners:banking:view`
- UI Accounting tab hides banking section for users without permission
- Invoice print views that show bank details (e.g. "Pay to:" on purchase invoices) gated by same permission
- All banking field changes logged via audit trail

**Role seeding**:
- Admin role: gets all new permissions automatically (existing `seed_rbac` handles this)
- Viewer role: gets `accounting:invoices:view`, `accounting:journal:view`, `accounting:reports:view`, `accounting:payments:view`, `partners:banking:view`
- Add a new `Accountant` role with all `accounting:*` permissions plus `partners:banking:view`

### Data Migration (Existing Orders)

Existing orders have no VAT fields. Migration strategy:
1. All existing `SalesOrderLine` / `PurchaseOrderLine` rows: set `vat_rate_id` to STD (20%), `vat_rate_pct` to 20.00
2. Recalculate `net_amount`, `vat_amount`, `gross_amount` from existing `line_total` (assume line_total = gross for existing data, back-calculate net)
3. Existing `Customer` / `Supplier` rows: set `payment_terms_days` to 30 (default), all other new fields NULL
4. Run `recalc_totals()` on all existing order headers

### Audit Trail

Extend existing `SettingsAuditLog` pattern (or create `AuditLog` if none exists):
```python
class AuditLog(db.Model):
    __tablename__ = 'audit_log'
    
    id = Column(Integer, primary_key=True)
    table_name = Column(String(50), nullable=False)     # 'sales_invoices', 'journal_entries', etc.
    record_id = Column(Integer, nullable=False)          # FK to the affected record
    action = Column(String(20), nullable=False)          # 'CREATE', 'UPDATE', 'STATUS_CHANGE', 'DELETE'
    field_name = Column(String(50))                      # Changed field (for UPDATE)
    old_value = Column(String(500))
    new_value = Column(String(500))
    user_id = Column(Integer, ForeignKey('users.id'), nullable=False)
    timestamp = Column(DateTime, default=datetime.utcnow)
    
    user = relationship('User')
```

Log all:
- Invoice status changes (DRAFT→ISSUED→PAID→VOID)
- Journal entry creation/posting/reversal
- Payment recording/deletion
- Banking field changes
- Bank reconciliation finalization

### Tests

1. Create VAT rate via API → verify in DB
2. Create product with VAT rate → verify default
3. Customer: add payment terms, VAT reg, bank details → persist correctly
4. Supplier: add payment terms, VAT reg, bank details → persist correctly
5. Payment method dropdowns filter by type (receiving vs sending)
6. User without `partners:banking:view` → API returns masked bank fields
7. User with `partners:banking:view` → API returns full bank details
8. Banking field edit blocked without `partners:banking:edit`
9. Create SO line with STD rate → verify net/vat/gross auto-calculated
10. Create SO line with RED rate (5%) → verify different VAT amount
11. Create PO line → verify net/vat/gross auto-calculated
12. Update `recalc_totals` → header totals match sum of lines
13. Invoice `due_date` auto-calculates from `customer.payment_terms_days`
14. Existing order migration: old orders have VAT fields populated correctly
15. Audit log: banking field change recorded with user + timestamp

---

## Slice 2: Sales Invoice + Credit Notes

**Goal**: Create a sales invoice from a shipped SO. Invoice captures VAT and has its own lifecycle. Credit notes reverse part or all of an issued invoice.

### Models

#### `SalesInvoice` (new)
```python
class SalesInvoice(db.Model):
    __tablename__ = 'sales_invoices'
    
    id = Column(Integer, primary_key=True)
    invoice_number = Column(String(50), unique=True, nullable=False)  # Generated via generate_doc_number('SI')
    invoice_type = Column(Enum('INVOICE', 'CREDIT_NOTE',
                               name='sales_invoice_type_enum'),
                          default='INVOICE', nullable=False)
    sales_order_id = Column(Integer, ForeignKey('sales_orders.id'), nullable=False)
    original_invoice_id = Column(Integer, ForeignKey('sales_invoices.id'), nullable=True)  # For credit notes
    customer_id = Column(Integer, ForeignKey('customers.id'), nullable=False)
    warehouse_id = Column(Integer, ForeignKey('warehouses.id'), nullable=False)
    
    invoice_date = Column(Date, nullable=False)
    due_date = Column(Date, nullable=False)       # invoice_date + payment_terms_days
    reference = Column(String(100))
    notes = Column(String(500))
    
    status = Column(Enum('DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID',
                         name='sales_invoice_status_enum'),
                    nullable=False, default='DRAFT')
    
    # Money columns — currency field for future-proofing
    currency = Column(String(3), default='GBP')
    total_net = Column(Numeric(15, 2), default=0)
    total_vat = Column(Numeric(15, 2), default=0)
    total_gross = Column(Numeric(15, 2), default=0)
    amount_paid = Column(Numeric(15, 2), default=0)
    balance_due = Column(Numeric(15, 2), default=0)
    
    # Proper FK references to source journal entry (not ref_type/ref_id)
    journal_entry_id = Column(Integer, ForeignKey('journal_entries.id'), nullable=True)
    reversal_journal_id = Column(Integer, ForeignKey('journal_entries.id'), nullable=True)
    
    # Audit
    issued_at = Column(DateTime)
    issued_by = Column(Integer, ForeignKey('users.id'))
    voided_at = Column(DateTime)
    voided_by = Column(Integer, ForeignKey('users.id'))
    created_at = Column(DateTime, default=datetime.utcnow)
    created_by = Column(Integer, ForeignKey('users.id'), nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    # Indexes
    __table_args__ = (
        Index('ix_sales_invoices_due_date', 'due_date'),
        Index('ix_sales_invoices_status', 'status'),
        Index('ix_sales_invoices_customer', 'customer_id'),
    )
    
    # Relationships
    sales_order = relationship('SalesOrder', backref='invoices')
    original_invoice = relationship('SalesInvoice', remote_side=[id], backref='credit_notes')
    customer = relationship('Customer')
    warehouse = relationship('Warehouse')
    journal_entry = relationship('JournalEntry', foreign_keys=[journal_entry_id])
    reversal_journal = relationship('JournalEntry', foreign_keys=[reversal_journal_id])
    lines = relationship('SalesInvoiceLine', backref='invoice', cascade='all, delete-orphan',
                         order_by='SalesInvoiceLine.line_number')
    payments = relationship('PaymentAllocation',
                            primaryjoin='and_(SalesInvoice.id==PaymentAllocation.sales_invoice_id)',
                            backref='sales_invoice')
```

#### `SalesInvoiceLine` (new)
```python
class SalesInvoiceLine(db.Model):
    __tablename__ = 'sales_invoice_lines'
    
    id = Column(Integer, primary_key=True)
    invoice_id = Column(Integer, ForeignKey('sales_invoices.id', ondelete='CASCADE'), nullable=False)
    line_number = Column(Integer, nullable=False)
    product_id = Column(Integer, ForeignKey('products.id'), nullable=False)
    so_line_id = Column(Integer, ForeignKey('sales_order_lines.id'), nullable=True)  # Traceability
    
    quantity = Column(Integer, nullable=False)
    unit_price = Column(Numeric(15, 4), nullable=False)     # 4dp for unit prices
    stock_uom = Column(String(20), nullable=False)
    
    vat_rate_id = Column(Integer, ForeignKey('vat_rates.id'))
    vat_rate_pct = Column(Numeric(5, 2), default=20.00)  # Snapshot
    discount_pct = Column(Numeric(5, 2), default=0)
    net_amount = Column(Numeric(15, 2))                   # Rounded to 2dp
    vat_amount = Column(Numeric(15, 2))                   # Rounded to 2dp
    gross_amount = Column(Numeric(15, 2))                 # net + vat
    
    product = relationship('Product')
    vat_rate = relationship('VatRate')
    so_line = relationship('SalesOrderLine')
```

#### Changes to `SalesOrder`
```python
# Add relationship (backref already added via SalesInvoice.sales_order)
invoiced_at = Column(DateTime)
invoiced_by = Column(Integer, ForeignKey('users.id'))
```

### Status Lifecycle
```
DRAFT → ISSUED → PARTIALLY_PAID → PAID
  ↓                                  ↓
VOID                              VOID
```

- **DRAFT**: Editable, can modify lines/quantities
- **ISSUED**: Frozen, sent to customer, awaiting payment. Auto-journal created (Slice 5).
- **PARTIALLY_PAID**: At least one payment recorded
- **PAID**: `balance_due <= 0`
- **VOID**: Cancelled. Reversal journal entry created. Excluded from VAT returns and aged reports.

### Credit Notes

Credit notes reverse part or all of an issued invoice. They use the same `SalesInvoice` model with `invoice_type='CREDIT_NOTE'`.

**Status lifecycle**: `DRAFT → ISSUED → VOID`

**When issued**, a credit note:
1. Reduces `balance_due` on the original invoice
2. If credit note >= balance_due, original invoice status → PAID
3. Auto-generates reversal journal entry (Slice 5):
   - DR 4100 Sales Revenue (net amount)
   - DR 2200 VAT Output (vat amount)
   - CR 1200 Accounts Receivable (gross amount)

**Partial credit notes**: User can adjust quantities on each line (e.g., credit 3 of 10 units shipped).

**VAT return impact**: Credit notes reduce Box 1 (VAT on sales) and Box 6 (total sales ex VAT) in the period they are **issued** (not the original invoice period).

### Routes & UI

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/sales/invoices` | GET | List all invoices (admin page) |
| `/sales/invoices/new?so=<id>` | GET | Create invoice form, pre-populated from SO |
| `/sales/invoices/<id>` | GET | View/edit invoice |
| `/api/sales/invoices` | GET | List invoices (JSON) |
| `/api/sales/invoices` | POST | Create invoice |
| `/api/sales/invoices/<id>` | PUT | Update draft invoice |
| `/api/sales/invoices/<id>/issue` | POST | Issue invoice (DRAFT → ISSUED) |
| `/api/sales/invoices/<id>/void` | POST | Void invoice |
| `/api/sales/invoices/<id>/credit` | POST | Create credit note against this invoice |
| `/api/sales/invoices/<id>/print` | GET | PDF/print view (WeasyPrint) |

**UI**:
- Invoice form mirrors SO layout but read-only product/qty (from SO lines)
- Shows net, VAT rate, VAT amount, gross per line
- Footer: Total Net, Total VAT, Total Gross
- Print view: formatted invoice document with company header, "Pay to" bank details (gated by `partners:banking:view`)
- "Issue Credit Note" button on issued/paid invoices
- Invoice list: filterable by status, date range, customer

### Auto-populate Logic
When creating invoice from SO:
1. Copy header: customer, warehouse, reference
2. Copy all SO lines: product, qty (or qty_shipped), unit_price, VAT rate
3. Calculate net/vat/gross per line using `calc_line_vat()`
4. Set `due_date = invoice_date + customer.payment_terms_days` (default 30)
5. Generate `invoice_number` via `generate_doc_number('SI')`

### Invoice Status Update Logic
```python
def update_invoice_status(invoice):
    """Recompute payment status from allocations."""
    total_paid = sum(a.amount for a in invoice.allocations if a.payment and not a.payment.reversed)
    invoice.amount_paid = total_paid
    invoice.balance_due = invoice.total_gross - total_paid
    
    if invoice.balance_due <= Decimal('0.00'):
        invoice.status = 'PAID'
    elif invoice.amount_paid > Decimal('0.00'):
        invoice.status = 'PARTIALLY_PAID'
    # Don't auto-revert from PAID to PARTIALLY_PAID (payment reversal handles that separately)
```

### Tests

1. Create invoice from shipped SO → lines auto-populated with VAT
2. Issue invoice → status changes, `issued_at` set, `due_date` correct
3. Edit draft invoice → can modify quantities
4. Void invoice → status changes, `voided_at` set, reversal JE created
5. Cannot invoice SO that isn't SHIPPED/CLOSED
6. Create credit note against issued invoice → linked, negative amounts
7. Credit note reduces `balance_due` on original invoice
8. Partial credit note (partial refund) → `balance_due` adjusted correctly
9. Credit note auto-generates reversal journal entry on issue
10. Voided invoice excluded from aged receivables report
11. Invoice number generated via `generate_doc_number('SI')` → race-safe
12. Print view renders PDF via WeasyPrint with correct line items

---

## Slice 3: Purchase Invoice + Credit Notes

**Goal**: Record supplier invoices against received POs. Mirror of Slice 2 for purchasing.

### Models

#### `PurchaseInvoice` (new)
```python
class PurchaseInvoice(db.Model):
    __tablename__ = 'purchase_invoices'
    
    id = Column(Integer, primary_key=True)
    invoice_number = Column(String(50), unique=True, nullable=False)  # Our internal number via generate_doc_number('PI')
    invoice_type = Column(Enum('INVOICE', 'CREDIT_NOTE',
                               name='purchase_invoice_type_enum'),
                          default='INVOICE', nullable=False)
    supplier_invoice_ref = Column(String(100))  # Supplier's invoice number
    purchase_order_id = Column(Integer, ForeignKey('purchase_orders.id'), nullable=False)
    original_invoice_id = Column(Integer, ForeignKey('purchase_invoices.id'), nullable=True)
    supplier_id = Column(Integer, ForeignKey('suppliers.id'), nullable=False)
    warehouse_id = Column(Integer, ForeignKey('warehouses.id'), nullable=False)
    
    invoice_date = Column(Date, nullable=False)
    due_date = Column(Date, nullable=False)
    reference = Column(String(100))
    notes = Column(String(500))
    
    status = Column(Enum('DRAFT', 'RECORDED', 'PARTIALLY_PAID', 'PAID', 'VOID',
                         name='purchase_invoice_status_enum'),
                    nullable=False, default='DRAFT')
    
    currency = Column(String(3), default='GBP')
    total_net = Column(Numeric(15, 2), default=0)
    total_vat = Column(Numeric(15, 2), default=0)
    total_gross = Column(Numeric(15, 2), default=0)
    amount_paid = Column(Numeric(15, 2), default=0)
    balance_due = Column(Numeric(15, 2), default=0)
    
    journal_entry_id = Column(Integer, ForeignKey('journal_entries.id'), nullable=True)
    reversal_journal_id = Column(Integer, ForeignKey('journal_entries.id'), nullable=True)
    
    recorded_at = Column(DateTime)
    recorded_by = Column(Integer, ForeignKey('users.id'))
    voided_at = Column(DateTime)
    voided_by = Column(Integer, ForeignKey('users.id'))
    created_at = Column(DateTime, default=datetime.utcnow)
    created_by = Column(Integer, ForeignKey('users.id'), nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    __table_args__ = (
        Index('ix_purchase_invoices_due_date', 'due_date'),
        Index('ix_purchase_invoices_status', 'status'),
        Index('ix_purchase_invoices_supplier', 'supplier_id'),
    )
    
    purchase_order = relationship('PurchaseOrder', backref='invoices')
    original_invoice = relationship('PurchaseInvoice', remote_side=[id], backref='credit_notes')
    supplier = relationship('Supplier')
    warehouse = relationship('Warehouse')
    journal_entry = relationship('JournalEntry', foreign_keys=[journal_entry_id])
    reversal_journal = relationship('JournalEntry', foreign_keys=[reversal_journal_id])
    lines = relationship('PurchaseInvoiceLine', backref='invoice', cascade='all, delete-orphan',
                         order_by='PurchaseInvoiceLine.line_number')
    payments = relationship('PaymentAllocation',
                            primaryjoin='and_(PurchaseInvoice.id==PaymentAllocation.purchase_invoice_id)',
                            backref='purchase_invoice')
```

#### `PurchaseInvoiceLine` (new)
```python
class PurchaseInvoiceLine(db.Model):
    __tablename__ = 'purchase_invoice_lines'
    
    id = Column(Integer, primary_key=True)
    invoice_id = Column(Integer, ForeignKey('purchase_invoices.id', ondelete='CASCADE'), nullable=False)
    line_number = Column(Integer, nullable=False)
    product_id = Column(Integer, ForeignKey('products.id'), nullable=False)
    po_line_id = Column(Integer, ForeignKey('purchase_order_lines.id'), nullable=True)
    
    quantity = Column(Integer, nullable=False)
    unit_cost = Column(Numeric(15, 4), nullable=False)      # 4dp — matches Product.moving_average_cost precision
    stock_uom = Column(String(20), nullable=False)
    
    vat_rate_id = Column(Integer, ForeignKey('vat_rates.id'))
    vat_rate_pct = Column(Numeric(5, 2), default=20.00)
    net_amount = Column(Numeric(15, 2))                     # Rounded to 2dp
    vat_amount = Column(Numeric(15, 2))
    gross_amount = Column(Numeric(15, 2))
    
    product = relationship('Product')
    vat_rate = relationship('VatRate')
    po_line = relationship('PurchaseOrderLine')
```

### Status Lifecycle
```
DRAFT → RECORDED → PARTIALLY_PAID → PAID
  ↓                                    ↓
VOID                                VOID
```

### WAC Update on Purchase Invoice Recording

When a purchase invoice is recorded (DRAFT → RECORDED), update the product's `moving_average_cost`:

```python
def update_wac_on_receipt(product_id, received_qty, unit_cost):
    """Update Weighted Average Cost on product.
    
    new_wac = (existing_qty * existing_wac + received_qty * unit_cost) / (existing_qty + received_qty)
    """
    from sqlalchemy import func
    product = Product.query.get(product_id)
    total_on_hand = db.session.query(
        func.sum(InventoryBalance.quantity_on_hand)
    ).filter_by(product_id=product_id).scalar() or 0
    
    if total_on_hand + received_qty > 0:
        new_wac = (
            (Decimal(str(total_on_hand)) * Decimal(str(product.moving_average_cost)) +
             Decimal(str(received_qty)) * Decimal(str(unit_cost)))
            / Decimal(str(total_on_hand + received_qty))
        )
        product.moving_average_cost = round(new_wac, 4)
```

### Routes & UI

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/purchase/invoices` | GET | List all purchase invoices |
| `/purchase/invoices/new?po=<id>` | GET | Create from received PO |
| `/purchase/invoices/<id>` | GET | View/edit |
| `/api/purchase/invoices` | GET | List (JSON) |
| `/api/purchase/invoices` | POST | Create |
| `/api/purchase/invoices/<id>` | PUT | Update draft |
| `/api/purchase/invoices/<id>/record` | POST | Record (DRAFT → RECORDED) |
| `/api/purchase/invoices/<id>/void` | POST | Void |

### Tests

1. Create invoice from received PO → lines auto-populated
2. Record invoice → status changes, WAC updated on product
3. Supplier invoice ref stored for cross-reference
4. Cannot invoice PO that isn't RECEIVED
5. WAC calculation: existing stock 100 @ £10, receive 50 @ £12 → new WAC = £10.6667
6. Void purchase invoice → reversal JE created

---

## Slice 4: Chart of Accounts + Journal Entries

**Goal**: Account hierarchy and balanced journal entry system. Manual entries, accruals, and recurring templates.

### Models

#### `Account` (new)
```python
class Account(db.Model):
    __tablename__ = 'accounts'
    
    id = Column(Integer, primary_key=True)
    code = Column(String(20), unique=True, nullable=False)      # '1000', '1100', '4100'
    name = Column(String(100), nullable=False)
    account_type = Column(Enum('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE',
                               name='account_type_enum'),
                          nullable=False)
    parent_id = Column(Integer, ForeignKey('accounts.id'), nullable=True)
    is_header = Column(Boolean, default=False)                   # Header nodes can't post to
    is_system = Column(Boolean, default=False)                   # System accounts can't be deleted
    active = Column(Boolean, default=True)
    description = Column(String(255))
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    parent = relationship('Account', remote_side=[id], backref='children')
```

**Seed data** (minimum viable chart):
```
1000  Assets (header)
  1100  Cash at Bank (system)
  1200  Accounts Receivable (system)
  1300  Inventory (system)
2000  Liabilities (header)
  2100  Accounts Payable (system)
  2200  VAT Output (system)
  2300  VAT Input (system)
3000  Equity (header)
  3100  Owner's Equity
  3200  Retained Earnings (system)
4000  Revenue (header)
  4100  Sales Revenue (system)
5000  Cost of Sales (header)
  5100  COGS (system)
6000  Operating Expenses (header)
  6100  Warehouse Costs
  6200  Shipping / Freight
  6300  General Expenses
```

#### `JournalEntry` (new)
```python
class JournalEntry(db.Model):
    __tablename__ = 'journal_entries'
    
    id = Column(Integer, primary_key=True)
    entry_number = Column(String(50), unique=True, nullable=False)  # Generated via generate_doc_number('JE')
    entry_date = Column(Date, nullable=False)
    description = Column(String(500), nullable=False)
    
    # Source document traceability — proper FKs, not ref_type/ref_id
    sales_invoice_id = Column(Integer, ForeignKey('sales_invoices.id'), nullable=True)
    purchase_invoice_id = Column(Integer, ForeignKey('purchase_invoices.id'), nullable=True)
    payment_id = Column(Integer, ForeignKey('payments.id'), nullable=True)
    
    status = Column(Enum('DRAFT', 'POSTED', 'REVERSED', 'CANCELLED',
                         name='journal_entry_status_enum'),
                    nullable=False, default='DRAFT')
    
    currency = Column(String(3), default='GBP')
    total_debit = Column(Numeric(15, 2), default=0)
    total_credit = Column(Numeric(15, 2), default=0)
    
    # Reversal tracking
    reversal_of_id = Column(Integer, ForeignKey('journal_entries.id'), nullable=True)
    reversed_by_id = Column(Integer, ForeignKey('journal_entries.id'), nullable=True)
    
    # Recurring template link
    recurring_template_id = Column(Integer, ForeignKey('recurring_journal_templates.id'), nullable=True)
    
    # Accrual fields
    auto_reverse = Column(Boolean, default=False)
    reverse_on = Column(Date, nullable=True)                    # Date this entry should auto-reverse
    
    posted_at = Column(DateTime)
    posted_by = Column(Integer, ForeignKey('users.id'))
    created_at = Column(DateTime, default=datetime.utcnow)
    created_by = Column(Integer, ForeignKey('users.id'), nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    __table_args__ = (
        Index('ix_journal_entries_date', 'entry_date'),
        Index('ix_journal_entries_status', 'status'),
    )
    
    reversal_of = relationship('JournalEntry', remote_side=[id], foreign_keys=[reversal_of_id])
    reversed_by = relationship('JournalEntry', foreign_keys=[reversed_by_id])
    recurring_template = relationship('RecurringJournalTemplate', backref='generated_entries')
    lines = relationship('JournalLine', backref='entry', cascade='all, delete-orphan',
                         order_by='JournalLine.line_number')
```

#### `JournalLine` (new)
```python
class JournalLine(db.Model):
    __tablename__ = 'journal_lines'
    
    id = Column(Integer, primary_key=True)
    entry_id = Column(Integer, ForeignKey('journal_entries.id', ondelete='CASCADE'), nullable=False)
    line_number = Column(Integer, nullable=False)
    account_id = Column(Integer, ForeignKey('accounts.id'), nullable=False)
    
    debit = Column(Numeric(15, 2), default=0)
    credit = Column(Numeric(15, 2), default=0)
    description = Column(String(255))
    
    # Reconciliation flag — True when matched to a bank transaction
    reconciled = Column(Boolean, default=False)
    reconciled_at = Column(DateTime)
    reconciled_by = Column(Integer, ForeignKey('users.id'))
    
    account = relationship('Account')
```

**Constraint**: `debit` XOR `credit` — one must be 0. Entry `total_debit` must equal `total_credit`.

#### `RecurringJournalTemplate` (new)

#### `AccountingPeriod` (new)

Prevents posting to closed periods. Each period is a calendar month.

```python
class AccountingPeriod(db.Model):
    __tablename__ = 'accounting_periods'

    id = Column(Integer, primary_key=True)
    name = Column(String(20), unique=True, nullable=False)  # '2026-01', '2026-02'
    start_date = Column(Date, nullable=False)
    end_date = Column(Date, nullable=False)
    status = Column(Enum('OPEN', 'CLOSED', name='accounting_period_status_enum'),
                    nullable=False, default='OPEN')
    closed_at = Column(DateTime)
    closed_by = Column(Integer, ForeignKey('users.id'), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    closed_by_user = relationship('User')
```

**Seeding**: On first run, create periods from system go-live month to current month + 3, all OPEN.

**Posting guard** — called before any JE is posted (manual, auto, or cron):
```python
def assert_period_open(entry_date):
    """Raise if entry_date falls in a closed accounting period."""
    period_name = entry_date.strftime('%Y-%m')
    period = AccountingPeriod.query.filter_by(name=period_name).first()
    if period and period.status == 'CLOSED':
        raise ValueError(
            f'Cannot post to {period_name} — accounting period is closed. '
            f'Closed by {period.closed_by_user.name} on {period.closed_at:%Y-%m-%d}.'
        )
```

**Period close** — validates all entries are posted before closing:
```python
def close_period(period_name, user_id):
    """Close an accounting period. Blocks if draft entries exist in that month."""
    period = AccountingPeriod.query.filter_by(name=period_name).first_or_404()
    if period.status == 'CLOSED':
        raise ValueError(f'Period {period_name} is already closed')

    # Check for draft entries in this period
    drafts = JournalEntry.query.filter(
        JournalEntry.status == 'DRAFT',
        func.date_format(JournalEntry.entry_date, '%Y-%m') == period_name
    ).count()
    if drafts > 0:
        raise ValueError(f'{drafts} draft journal entries exist in {period_name}. Post or cancel them first.')

    period.status = 'CLOSED'
    period.closed_at = datetime.utcnow()
    period.closed_by = user_id
```

**Period reopen** — admin-only, logged:
```python
def reopen_period(period_name, user_id):
    """Reopen a closed period (admin only). Logged to audit trail."""
    ...
```

**Routes**:
| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/accounting/periods` | GET | List all periods with status |
| `/api/periods` | GET | List (JSON) |
| `/api/periods/<name>/close` | POST | Close period (validates no drafts) |
| `/api/periods/<name>/reopen` | POST | Reopen period (admin only, audit logged) |

**Cron job** — auto-create next period on 1st of month:
| Job | Schedule | What It Does |
|-----|----------|-------------|
| `accounting-period-create` | Monthly, 1st at 00:00 | Create next month's period if it doesn't exist |

**Tests**:
1. Post JE to open period → succeeds
2. Post JE to closed period → rejected with clear error
3. Close period with draft entries → rejected, lists count
4. Close period with no drafts → succeeds, status = CLOSED
5. Reopen closed period → succeeds, audit logged
6. Cron creates next month's period automatically

```python
class RecurringJournalTemplate(db.Model):
    __tablename__ = 'recurring_journal_templates'
    
    id = Column(Integer, primary_key=True)
    name = Column(String(100), nullable=False)              # 'Office Rent', 'Software Subscription'
    description = Column(String(500))                        # Default journal description
    
    frequency = Column(Enum('DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUAL',
                            name='recurring_frequency_enum'),
                       nullable=False, default='MONTHLY')
    interval = Column(Integer, default=1)                    # Every N frequency units (e.g. every 3 months)
    day_of_month = Column(Integer, nullable=True)            # 1-31, null = same day as start
    day_of_week = Column(Integer, nullable=True)             # 0=Mon, 6=Sun (for weekly)
    
    start_date = Column(Date, nullable=False)                # First occurrence
    end_date = Column(Date, nullable=True)                   # null = run forever
    next_run_date = Column(Date, nullable=False)             # Next scheduled generation
    last_run_date = Column(Date)                             # Last time a JE was created
    
    # Template lines — validated JSON
    template_lines = Column(JSON, nullable=False)
    # Schema: [{"account_id": int, "debit": Decimal, "credit": Decimal, "description": str}, ...]
    # Validation: must have >= 2 lines, SUM(debits) == SUM(credits), each line debit XOR credit
    
    auto_reverse = Column(Boolean, default=False)            # Generated JEs auto-reverse
    reverse_day = Column(Integer, nullable=True)             # Day of following month to reverse (1-28)
    
    active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    created_by = Column(Integer, ForeignKey('users.id'), nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
```

### Routes & UI

**Chart of Accounts**:
| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/accounting/accounts` | GET | Tree view of chart of accounts |
| `/api/accounts` | GET | List all accounts (JSON, flat or tree) |
| `/api/accounts` | POST | Create account |
| `/api/accounts/<id>` | PUT | Update account |
| `/api/accounts/<id>` | DELETE | Deactivate (soft-delete, blocked if `is_system`) |

**Journal Entries**:
| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/accounting/journal` | GET | List journal entries |
| `/accounting/journal/new` | GET | Manual journal entry form |
| `/accounting/journal/<id>` | GET | View entry |
| `/api/journal` | GET | List (JSON) |
| `/api/journal` | POST | Create draft entry |
| `/api/journal/<id>/post` | POST | Post entry (validate balanced) |
| `/api/journal/<id>/reverse` | POST | Create reversal entry (linked, marks original as REVERSED) |
| `/api/journal/<id>/cancel` | POST | Cancel draft entry (DRAFT only) |
| `/api/journal/<id>/copy` | POST | Copy entry to new draft |

**Accruals (auto-reversing)**:
| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/journal/accrual` | POST | Create accrual entry with `auto_reverse=True` + `reverse_on` date |

**Recurring Journal Templates**:
| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/accounting/recurring` | GET | List recurring templates |
| `/accounting/recurring/new` | GET | Create template form |
| `/accounting/recurring/<id>` | GET | View/edit template |
| `/api/recurring` | GET | List (JSON) |
| `/api/recurring` | POST | Create template |
| `/api/recurring/<id>` | PUT | Update template |
| `/api/recurring/<id>/pause` | POST | Pause (set `active=False`, keep `next_run_date`) |
| `/api/recurring/<id>/resume` | POST | Resume (set `active=True`, recalc `next_run_date`) |
| `/api/recurring/<id>/history` | GET | List all journal entries generated from this template |

**UI**:
- Chart of accounts: tree view with expand/collapse, inline add/edit
- Journal entry form: header (date, description) + line grid (account dropdown, debit, credit)
- Running total display: must show Debit = Credit before posting
- Journal list: filterable by date range, account, status, type (manual/accrual/recurring)
- Accrual toggle on journal form: shows "Reverse on" date picker (defaults to 5th of next month)
- Recurring template form: frequency picker, interval, start/end dates, line grid (same as JE form)
- Recurring list: shows next run date, status (active/paused), last generated entry link

### Validation Rules

1. Entry must have ≥ 2 lines
2. `SUM(debits) = SUM(credits)` — reject if unbalanced
3. Each line: `debit > 0` XOR `credit > 0` (not both, not neither)
4. Cannot post to header accounts (`is_header = true`)
5. Cannot post to inactive accounts
6. Posted entries are immutable — use reversal to correct
7. Can only cancel DRAFT entries
8. Can only reverse POSTED entries (not already REVERSED or CANCELLED)
9. Accrual `reverse_on` must be a future date
10. Recurring template `end_date` must be after `start_date`
11. Recurring template lines must balance (same as journal entries)
12. Recurring template `template_lines` JSON must have ≥ 2 entries, each with valid `account_id`

### Cron Jobs Required

| Job | Schedule | What It Does |
|-----|----------|-------------|
| `journal-auto-reverse` | Daily at 00:05 | Find entries with `auto_reverse=True` AND `reverse_on ≤ today` AND status=POSTED AND not yet reversed → create reversal JE, mark original REVERSED |
| `recurring-journal-run` | Daily at 00:10 | Find templates with `active=True` AND `next_run_date ≤ today` → generate JE from template, advance `next_run_date` |

**Cron error handling**: Both jobs must:
- Wrap each entry/template in its own transaction (don't let one failure abort the batch)
- Log errors to `AuditLog` with `action='CRON_ERROR'`
- Be idempotent: re-running on the same day should not create duplicate entries

### Tests

1. Create account → appears in tree
2. Create balanced journal entry → post succeeds
3. Create unbalanced entry → post rejected with error
4. Reverse posted entry → creates matching reversal, original marked REVERSED
5. Cannot post to header/inactive accounts
6. Cancel draft entry → status = CANCELLED
7. Cannot cancel posted entry
8. Create accrual with `reverse_on` = 5th next month → JE posted, reversal flag set
9. Run auto-reverse cron on/after `reverse_on` date → reversal JE created automatically
10. Create recurring template (monthly, 1st of month) → `next_run_date` set
11. Run recurring cron on `next_run_date` → JE generated, `next_run_date` advanced
12. Pause recurring template → cron skips it
13. Resume recurring template → recalculates `next_run_date`
14. Recurring template with `auto_reverse` → generated JE also has `auto_reverse` flag
15. Copy journal entry → new draft with same lines
16. Corrupted `template_lines` JSON → validation error on save

---

## Slice 5: Auto-Journal on Invoice Posting

**Goal**: Automatically generate journal entries at three trigger points: invoice posting (revenue), shipment (COGS), and void (reversal).

### Trigger Points (Summary)

| Event | JE Description | Debit | Credit |
|-------|---------------|-------|--------|
| Sales invoice issued | Revenue + VAT recognition | 1200 AR (gross) | 4100 Revenue (net) + 2200 VAT Output (vat) |
| **SO shipped** | **COGS recognition** | **5100 COGS (qty × WAC)** | **1300 Inventory (qty × WAC)** |
| Purchase invoice recorded | Inventory + VAT input | 1300 Inventory (net) + 2300 VAT Input (vat) | 2100 AP (gross) |
| Any invoice voided | Reversal of original JE | Mirror of original | Mirror of original |

**Key**: Revenue and COGS are recognized at **different events** — revenue at invoice issue, COGS at shipment. This matches UK GAAP: revenue recognition on delivery, cost recognition on dispatch.

### Trigger 1: Sales Invoice Issued (`DRAFT → ISSUED`)

Revenue and VAT only. COGS is posted separately at shipment (Trigger 2).
```python
def auto_journal_sales_invoice(invoice, user_id):
    """
    DR 1200 Accounts Receivable    (gross amount)
    CR 4100 Sales Revenue          (net amount)
    CR 2200 VAT Output             (vat amount)
    """
    entry = JournalEntry(
        entry_number=generate_doc_number('JE')[0],
        entry_date=invoice.invoice_date,
        description=f'Sales Invoice {invoice.invoice_number} - {invoice.customer.name}',
        sales_invoice_id=invoice.id,
        status='POSTED',
        total_debit=invoice.total_gross,
        total_credit=invoice.total_net + invoice.total_vat,
        posted_at=datetime.utcnow(),
        posted_by=user_id,
        created_by=user_id,
    )
    entry.lines = [
        JournalLine(line_number=1, account_id=AR_ACCOUNT_ID,
                    debit=invoice.total_gross, credit=0,
                    description=f'Invoice {invoice.invoice_number}'),
        JournalLine(line_number=2, account_id=REVENUE_ACCOUNT_ID,
                    debit=0, credit=invoice.total_net,
                    description=f'Invoice {invoice.invoice_number}'),
        JournalLine(line_number=3, account_id=VAT_OUTPUT_ACCOUNT_ID,
                    debit=0, credit=invoice.total_vat,
                    description=f'VAT on {invoice.invoice_number}'),
    ]
    db.session.add(entry)
    db.session.flush()
    invoice.journal_entry_id = entry.id
```

### Trigger 2: COGS at Shipment (`SO → SHIPPED`)

When `api_sales_order_ship()` is called (line 615 of `sales_routes.py`), post COGS for each shipped line:

```python
def auto_journal_shipment_cogs(order, user_id):
    """
    COGS recognition at shipment time.
    DR 5100 COGS        (qty_shipped × product.moving_average_cost)
    CR 1300 Inventory    (qty_shipped × product.moving_average_cost)
    
    One JE per SO, one line per product shipped.
    """
    # Calculate total COGS from shipped lines
    cogs_lines = []
    for line in order.lines:
        if line.quantity_shipped > 0:
            wac = line.product.moving_average_cost
            cogs_amount = round(Decimal(str(line.quantity_shipped)) * Decimal(str(wac)), 2)
            if cogs_amount > 0:
                cogs_lines.append((line, cogs_amount))

    if not cogs_lines:
        return  # Nothing shipped, no COGS

    total_cogs = sum(amt for _, amt in cogs_lines)

    entry = JournalEntry(
        entry_number=generate_doc_number('JE')[0],
        entry_date=date.today(),
        description=f'COGS - Sales Order {order.order_number}',
        sales_order_id=order.id,  # New FK on JournalEntry — see below
        status='POSTED',
        total_debit=total_cogs,
        total_credit=total_cogs,
        posted_at=datetime.utcnow(),
        posted_by=user_id,
        created_by=user_id,
    )
    entry.lines = [
        JournalLine(line_number=1, account_id=COGS_ACCOUNT_ID,
                    debit=total_cogs, credit=0,
                    description=f'COGS for {order.order_number}'),
        JournalLine(line_number=2, account_id=INVENTORY_ACCOUNT_ID,
                    debit=0, credit=total_cogs,
                    description=f'Inventory out for {order.order_number}'),
    ]
    db.session.add(entry)
    db.session.flush()
    order.cogs_journal_id = entry.id  # New FK on SalesOrder
```

**Changes to `SalesOrder` model**:
```python
cogs_journal_id = Column(Integer, ForeignKey('journal_entries.id'), nullable=True)
cogs_journal = relationship('JournalEntry', foreign_keys=[cogs_journal_id])
```

**Changes to `JournalEntry` model**:
```python
sales_order_id = Column(Integer, ForeignKey('sales_orders.id'), nullable=True)
sales_order = relationship('SalesOrder', foreign_keys=[sales_order_id])
```

**Wire into**: `api_sales_order_ship()` — call `PostingService.post_shipment_cogs(order, current_user.id)` after setting `order.status = 'SHIPPED'`.

**Period guard**: `assert_period_open(date.today())` called before posting. If the period is closed, shipment still proceeds but the JE fails with a warning — user must reopen period or the JE posts to the next open period.

### Trigger 3: Purchase Invoice Recorded (`DRAFT → RECORDED`)
```python
def auto_journal_purchase_invoice(invoice, user_id):
    """
    DR 1300 Inventory              (net amount)
    DR 2300 VAT Input              (vat amount)
    CR 2100 Accounts Payable       (gross amount)
    """
    entry = JournalEntry(
        entry_number=generate_doc_number('JE')[0],
        entry_date=invoice.invoice_date,
        description=f'Purchase Invoice {invoice.invoice_number} - {invoice.supplier.name}',
        purchase_invoice_id=invoice.id,
        status='POSTED',
        total_debit=invoice.total_net + invoice.total_vat,
        total_credit=invoice.total_gross,
        posted_at=datetime.utcnow(),
        posted_by=user_id,
        created_by=user_id,
    )
    entry.lines = [
        JournalLine(line_number=1, account_id=INVENTORY_ACCOUNT_ID,
                    debit=invoice.total_net, credit=0,
                    description=f'Invoice {invoice.invoice_number}'),
        JournalLine(line_number=2, account_id=VAT_INPUT_ACCOUNT_ID,
                    debit=invoice.total_vat, credit=0,
                    description=f'VAT on {invoice.invoice_number}'),
        JournalLine(line_number=3, account_id=AP_ACCOUNT_ID,
                    debit=0, credit=invoice.total_gross,
                    description=f'Invoice {invoice.invoice_number}'),
    ]
    db.session.add(entry)
    db.session.flush()
    invoice.journal_entry_id = entry.id
```

### Trigger 4: Invoice Voided
```python
def auto_journal_invoice_void(invoice, user_id):
    """Create reversal journal entry when invoice is voided."""
    if invoice.journal_entry_id:
        reversal = reverse_journal_entry(invoice.journal_entry_id, user_id)
        invoice.reversal_journal_id = reversal.id
```

### Implementation

Add `PostingService` class in `app/accounting/posting.py`:
```python
class PostingService:
    """Auto-generate journal entries from source documents."""
    
    # Account IDs looked up by code at startup, cached
    ACCOUNTS = {}  # Populated by _load_accounts()
    
    @classmethod
    def _load_accounts(cls):
        """Cache system account IDs by code."""
        codes = ['1100', '1200', '1300', '2100', '2200', '2300', '4100', '5100']  # All system accounts used by auto-journaling
        for code in codes:
            acct = Account.query.filter_by(code=code, is_system=True).first()
            if acct:
                cls.ACCOUNTS[code] = acct.id
    
    @staticmethod
    def post_sales_invoice(invoice, user_id):
        """Create and post journal entry for a sales invoice."""
        ...
    
    @staticmethod
    def post_shipment_cogs(order, user_id):
        """Create and post COGS journal entry at shipment.
        
        Uses product.moving_average_cost × qty_shipped per line.
        Called from api_sales_order_ship() after status → SHIPPED.
        """
        ...
    
    @staticmethod
    def post_purchase_invoice(invoice, user_id):
        """Create and post journal entry for a purchase invoice."""
        ...
    
    @staticmethod
    def post_payment(payment, user_id):
        """Create and post journal entry for a payment."""
        ...  # Implemented in Slice 6
    
    @staticmethod
    def void_invoice(invoice, user_id):
        """Create reversal journal entry for voided invoice."""
        ...
```

Wire into invoice routes:
- `POST /api/sales/invoices/<id>/issue` → calls `PostingService.post_sales_invoice()`
- `POST /api/purchase/invoices/<id>/record` → calls `PostingService.post_purchase_invoice()`
- `POST /api/sales/invoices/<id>/void` → calls `PostingService.void_invoice()`
- `POST /api/purchase/invoices/<id>/void` → calls `PostingService.void_invoice()`

### Tests

1. Issue sales invoice → journal entry created with correct accounts (DR 1200, CR 4100, CR 2200)
2. Record purchase invoice → journal entry created (DR 1300, DR 2300, CR 2100)
3. Void sales invoice → reversal JE created, original JE marked REVERSED
4. Journal entry `sales_invoice_id` links back to source invoice
5. Credit note journal: DR 4100, DR 2200, CR 1200 (reversal of sales invoice)
6. PostingService is idempotent — re-posting same invoice doesn't create duplicate JE

---

## Slice 6: Payments + Bank Accounts + Reconciliation

**Goal**: Record payments against invoices. Link company bank accounts to Chart of Accounts. Import bank statements and reconcile against posted transactions.

### Models

#### `BankAccount` (new — our company's accounts)
```python
class BankAccount(db.Model):
    __tablename__ = 'bank_accounts'
    
    id = Column(Integer, primary_key=True)
    name = Column(String(100), nullable=False)              # 'Main Current Account', 'Savings'
    bank_name = Column(String(100), nullable=False)         # 'Barclays', 'Lloyds'
    account_number = Column(String(20), nullable=False)     # Our account number
    sort_code = Column(String(10), nullable=False)
    iban = Column(String(34), nullable=True)
    swift_bic = Column(String(11), nullable=True)
    
    # Link to Chart of Accounts
    gl_account_id = Column(Integer, ForeignKey('accounts.id'), nullable=False)
    gl_account = relationship('Account', backref='bank_accounts')
    
    opening_balance = Column(Numeric(15, 2), default=0)
    current_balance = Column(Numeric(15, 2), default=0)     # Computed from reconciled + unreconciled
    currency = Column(String(3), default='GBP')
    active = Column(Boolean, default=True)
    
    last_reconciled_at = Column(DateTime)
    last_reconciled_balance = Column(Numeric(15, 2))
    
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
```

#### `BankTransaction` (new — imported or manual statement lines)
```python
class BankTransaction(db.Model):
    __tablename__ = 'bank_transactions'
    
    id = Column(Integer, primary_key=True)
    bank_account_id = Column(Integer, ForeignKey('bank_accounts.id'), nullable=False)
    
    transaction_date = Column(Date, nullable=False)
    value_date = Column(Date, nullable=True)
    description = Column(String(500), nullable=False)       # Raw bank description
    reference = Column(String(100))                          # Bank reference / cheque number
    
    debit = Column(Numeric(15, 2), default=0)               # Money out
    credit = Column(Numeric(15, 2), default=0)              # Money in
    balance_after = Column(Numeric(15, 2), nullable=True)   # Running balance from statement
    
    status = Column(Enum('UNMATCHED', 'MATCHED', 'MANUAL', 'EXCLUDED',
                         name='bank_txn_status_enum'),
                    default='UNMATCHED')
    matched_payment_id = Column(Integer, ForeignKey('payments.id'), nullable=True)
    matched_journal_line_id = Column(Integer, ForeignKey('journal_lines.id'), nullable=True)
    reconciled_at = Column(DateTime)
    reconciled_by = Column(Integer, ForeignKey('users.id'))
    
    # Import tracking
    import_batch_id = Column(String(50))                    # Groups transactions from same import
    statement_date = Column(Date)                            # Statement end date
    duplicate_hash = Column(String(64))                      # SHA256(date+amount+reference) for idempotent imports
    
    created_at = Column(DateTime, default=datetime.utcnow)
    
    __table_args__ = (
        Index('ix_bank_txn_date', 'transaction_date'),
        Index('ix_bank_txn_status', 'status'),
        Index('ix_bank_txn_duplicate', 'bank_account_id', 'duplicate_hash'),
    )
    
    bank_account = relationship('BankAccount', backref='transactions')
    matched_payment = relationship('Payment')
    matched_journal_line = relationship('JournalLine')
```

#### `Payment` (new)
```python
class Payment(db.Model):
    __tablename__ = 'payments'
    
    id = Column(Integer, primary_key=True)
    payment_number = Column(String(50), unique=True, nullable=False)  # Generated via generate_doc_number('PAY')
    payment_type = Column(Enum('RECEIPT', 'PAYMENT', name='payment_type_enum'), nullable=False)
    
    bank_account_id = Column(Integer, ForeignKey('bank_accounts.id'), nullable=False)
    
    payment_date = Column(Date, nullable=False)
    amount = Column(Numeric(15, 2), nullable=False)
    payment_method_id = Column(Integer, ForeignKey('payment_methods.id'))
    reference = Column(String(100))       # Bank reference, cheque number
    notes = Column(String(500))
    
    currency = Column(String(3), default='GBP')
    
    # Reversal tracking
    reversed = Column(Boolean, default=False)
    reversed_by_payment_id = Column(Integer, ForeignKey('payments.id'), nullable=True)
    reversal_of_id = Column(Integer, ForeignKey('payments.id'), nullable=True)
    
    # Journal entry link
    journal_entry_id = Column(Integer, ForeignKey('journal_entries.id'), nullable=True)
    
    # Reconciliation
    reconciled = Column(Boolean, default=False)
    reconciled_at = Column(DateTime)
    
    created_at = Column(DateTime, default=datetime.utcnow)
    created_by = Column(Integer, ForeignKey('users.id'), nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    bank_account = relationship('BankAccount', backref='payments')
    payment_method = relationship('PaymentMethod')
    journal_entry = relationship('JournalEntry')
    reversed_by = relationship('Payment', remote_side=[id], foreign_keys=[reversed_by_payment_id])
    reversal_of = relationship('Payment', foreign_keys=[reversal_of_id])
    allocations = relationship('PaymentAllocation', backref='payment', cascade='all, delete-orphan')
```

#### `PaymentAllocation` (new — join table for many-to-many payment↔invoice)
```python
class PaymentAllocation(db.Model):
    """Links a payment to one or more invoices. Enables:
    - One payment covering multiple invoices (cross-payment)
    - Multiple payments against one invoice (partial payments)
    - Overpayments (allocation amount > invoice balance → credit on account)
    """
    __tablename__ = 'payment_allocations'
    
    id = Column(Integer, primary_key=True)
    payment_id = Column(Integer, ForeignKey('payments.id', ondelete='CASCADE'), nullable=False)
    sales_invoice_id = Column(Integer, ForeignKey('sales_invoices.id'), nullable=True)
    purchase_invoice_id = Column(Integer, ForeignKey('purchase_invoices.id'), nullable=True)
    amount = Column(Numeric(15, 2), nullable=False)
    
    created_at = Column(DateTime, default=datetime.utcnow)
    
    __table_args__ = (
        # Ensure at least one invoice is linked
        db.CheckConstraint(
            'sales_invoice_id IS NOT NULL OR purchase_invoice_id IS NOT NULL',
            name='ck_allocation_has_invoice'
        ),
    )
```

### Auto-Journal on Payment

#### Customer Payment Received (Receipt)
```python
def auto_journal_receipt(payment, user_id):
    """
    DR 1100 Cash at Bank           (amount)
    CR 1200 Accounts Receivable    (amount)
    """
    ...
```

#### Supplier Payment Made
```python
def auto_journal_supplier_payment(payment, user_id):
    """
    DR 2100 Accounts Payable       (amount)
    CR 1100 Cash at Bank           (amount)
    """
    ...
```

### Routes & UI

**Bank Accounts**:
| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/accounting/bank-accounts` | GET | List bank accounts |
| `/accounting/bank-accounts/new` | GET | Create form |
| `/accounting/bank-accounts/<id>` | GET | View/edit account |
| `/api/bank-accounts` | GET | List (JSON) |
| `/api/bank-accounts` | POST | Create |
| `/api/bank-accounts/<id>` | PUT | Update |
| `/api/bank-accounts/<id>/balance` | GET | Current balance + last reconciled |

**Bank Import & Reconciliation**:
| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/accounting/bank-accounts/<id>/import` | GET | Import form (CSV/OFX upload) |
| `/api/bank-accounts/<id>/import` | POST | Upload CSV/OFX → parse → create BankTransactions |
| `/accounting/bank-accounts/<id>/reconcile` | GET | Reconciliation workspace |
| `/api/bank-accounts/<id>/unmatched` | GET | Unmatched bank transactions |
| `/api/bank-accounts/<id>/suggest-matches` | GET | Auto-suggest matches (amount + date ± 3 days) |
| `/api/bank-transactions/<id>/match` | POST | Match to payment or journal line |
| `/api/bank-transactions/<id>/unmatch` | POST | Unmatch (revert to UNMATCHED) |
| `/api/bank-transactions/<id>/exclude` | POST | Exclude (bank charges, interest, etc.) |
| `/api/bank-accounts/<id>/reconcile` | POST | Finalize reconciliation (lock matched transactions) |

**Payments**:
| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/sales/invoices/<id>/pay` | GET | Payment form (select bank account, amount, allocations) |
| `/purchase/invoices/<id>/pay` | GET | Payment form |
| `/api/payments` | POST | Record payment |
| `/api/payments/<id>/reverse` | POST | Reverse payment (creates reversal JE, unallocates) |

**UI**:
- Payment modal on invoice view: amount (defaults to `balance_due`), bank account, method, date, reference
- Multi-invoice payment: select multiple invoices, auto-fill amounts
- Invoice view shows payment history (all allocations)
- Invoice status auto-updates via `update_invoice_status()`

**Bank Account page**:
- List: name, bank, account number (masked `****1234`), GL account, current balance, last reconciled date
- Form: bank details, GL account dropdown (1xxx Asset accounts only), opening balance, currency

**Reconciliation workspace** (`/accounting/bank-accounts/<id>/reconcile`):
- Split view: left = unmatched bank transactions, right = unmatched payments/JE lines
- Auto-suggest: matches by amount (exact) and date (±3 days)
- One-click match: drag bank txn → payment, or click "Match" button
- Manual match: select bank txn + select/create journal entry for unmatched items
- Exclude: mark bank charges, interest, fees as excluded (no accounting match needed)
- **Opening balance handling**: 
  - Show statement opening balance (from first imported txn or manual entry)
  - Show book opening balance (last reconciled balance)
  - Reconciliation complete when: `book_opening + matched_book_entries = statement_closing`
- "Finalize" button: locks matched transactions, updates `last_reconciled_at` and `last_reconciled_balance`

**Bank statement import**:
- CSV column mapping UI (date, description, debit, credit, reference)
- OFX parser (standard format, auto-maps fields via ofxparse)
- Duplicate detection: `SHA256(date + amount + reference)` stored in `duplicate_hash` — skip if exists
- Preview before import: show parsed transactions in a table

### Tests

1. Create bank account linked to GL 1100 → verify relationship
2. Record receipt against sales invoice → invoice status = PARTIALLY_PAID, allocation created
3. Record full payment → invoice status = PAID, `balance_due` = 0
4. Journal entry created: DR Cash (1100) / CR AR (1200)
5. Multi-invoice payment: £5,000 covers 3 invoices → 3 allocations
6. Import CSV bank statement → BankTransactions created with correct dates/amounts
7. Duplicate import detection → skips already-imported transactions (duplicate_hash match)
8. Auto-suggest matches payment + bank txn by amount → shows suggestion
9. Match bank txn to payment → status = MATCHED, `reconciled` = True on payment
10. Unmatch → reverts to UNMATCHED, `reconciled` = False
11. Exclude bank charge → status = EXCLUDED, no accounting match
12. Finalize reconciliation → locks matched txns, updates `last_reconciled_at`/balance
13. Reversal of payment → reversal JE + invoice status reverts + allocations removed
14. Overpayment: £105 on £100 invoice → allocation = £100, £5 held as credit

---

## Slice 7: Financial Reports

**Goal**: Trial balance, VAT summary, P&L, aged receivables/payables, and inventory valuation from posted journal entries.

### Reports

#### Trial Balance
```
Account Code | Account Name        | Debit      | Credit
-------------|---------------------|------------|------------
1100         | Cash at Bank        | 15,000.00  |
1200         | Accounts Receivable | 8,500.00   |
1300         | Inventory           | 45,000.00  |
2100         | Accounts Payable    |            | 12,000.00
2200         | VAT Output          |            | 3,400.00
2300         | VAT Input           | 2,100.00   |
4100         | Sales Revenue       |            | 50,000.00
5100         | COGS                | 30,000.00  |
-------------|---------------------|------------|------------
             | TOTALS              | 100,600.00 | 105,400.00  ← MUST BALANCE
```

#### VAT Return Summary
```
Period: Q1 2026 (Jan-Mar)

Box 1: VAT on sales (output)           £3,400.00
Box 2: VAT on acquisitions (NI)        £0.00
Box 4: VAT on purchases (input)        £2,100.00
Box 5: Net VAT to pay                  £1,300.00

Box 6: Total sales (ex VAT)           £17,000.00
Box 7: Total purchases (ex VAT)       £10,500.00
Box 8: Total exports                  £0.00
Box 9: Total acquisitions (NI)        £0.00

Note: Credit notes issued in period REDUCE Box 1 and Box 6.
```

**VAT calculation logic**:
```python
def calculate_vat_return(period_start, period_end):
    # Box 1: VAT on sales invoices issued in period (excludes credit notes, excludes voided)
    box_1 = db.session.query(func.sum(SalesInvoice.total_vat)).filter(
        SalesInvoice.invoice_type == 'INVOICE',
        SalesInvoice.status.notin_(['DRAFT', 'VOID']),
        SalesInvoice.issued_at.between(period_start, period_end)
    ).scalar() or 0
    
    # Subtract credit notes issued in period
    credit_vat = db.session.query(func.sum(SalesInvoice.total_vat)).filter(
        SalesInvoice.invoice_type == 'CREDIT_NOTE',
        SalesInvoice.status == 'ISSUED',
        SalesInvoice.issued_at.between(period_start, period_end)
    ).scalar() or 0
    box_1 -= credit_vat
    
    # Box 4: VAT on purchase invoices recorded in period
    box_4 = db.session.query(func.sum(PurchaseInvoice.total_vat)).filter(
        PurchaseInvoice.invoice_type == 'INVOICE',
        PurchaseInvoice.status.notin_(['DRAFT', 'VOID']),
        PurchaseInvoice.recorded_at.between(period_start, period_end)
    ).scalar() or 0
    
    # Box 6: Total sales ex VAT (same pattern)
    # Box 7: Total purchases ex VAT (same pattern)
    ...
```

#### Profit & Loss
```
Revenue
  Sales Revenue                        £50,000.00
                                       ----------
Cost of Sales
  COGS                                (£30,000.00)
                                       ----------
Gross Profit                           £20,000.00

Operating Expenses
  Warehouse Costs                      (£2,500.00)
  Shipping / Freight                   (£1,200.00)
  General Expenses                     (£800.00)
                                       ----------
Net Profit                             £15,500.00
```

#### Aged Receivables (who owes us money)
```
Customer         | Current  | 30 days | 60 days | 90 days | 120+ days | Total
-----------------|----------|---------|---------|---------|-----------|------
Acme Corp        | £2,500   | £1,200  |         |         |           | £3,700
Beta Ltd         |          | £800    | £600    |         |           | £1,400
Gamma Inc        | £1,000   |         |         | £450    |           | £1,450
-----------------|----------|---------|---------|---------|-----------|------
TOTAL            | £3,500   | £2,000  | £600    | £450    | £0        | £6,550
```

**Aging bucket logic** (key implementation detail):
```python
def aged_receivables(as_of_date=None):
    """Bucket invoices by due_date vs as_of_date."""
    as_of = as_of_date or date.today()
    invoices = SalesInvoice.query.filter(
        SalesInvoice.invoice_type == 'INVOICE',
        SalesInvoice.status.notin_(['DRAFT', 'VOID', 'PAID']),
    ).all()
    
    buckets = {}
    for inv in invoices:
        days_overdue = (as_of - inv.due_date).days
        if days_overdue <= 0:
            bucket = 'current'
        elif days_overdue <= 30:
            bucket = '30_days'
        elif days_overdue <= 60:
            bucket = '60_days'
        elif days_overdue <= 90:
            bucket = '90_days'
        else:
            bucket = '120_plus'
        
        key = inv.customer_id
        if key not in buckets:
            buckets[key] = {'customer': inv.customer, 'current': 0, '30': 0, '60': 0, '90': 0, '120+': 0}
        buckets[key][bucket] += inv.balance_due
    
    return buckets
```

#### Aged Payables (who we owe money)
Same pattern for `PurchaseInvoice` + `Supplier`.

#### Inventory Valuation
```
SKU      | Product         | Qty On Hand | Unit Cost (WAC) | Total Value
---------|-----------------|-------------|-----------------|------------
USB-001  | USB Cable 1m    | 500         | £2.50           | £1,250.00
HD-002   | External HDD 1TB| 120         | £45.00          | £5,400.00
KB-003   | Wireless KB     | 300         | £18.50          | £5,550.00
---------|-----------------|-------------|-----------------|------------
         | TOTAL           | 920         |                 | £12,200.00
```

```python
def inventory_valuation():
    """Total stock value = SUM(quantity_on_hand * moving_average_cost) per product."""
    results = db.session.query(
        Product.sku, Product.name,
        func.sum(InventoryBalance.quantity_on_hand).label('qty'),
        Product.moving_average_cost
    ).join(InventoryBalance).filter(
        Product.is_active == True
    ).group_by(Product.id).all()
    
    return [
        {
            'sku': r.sku, 'name': r.name, 'qty': r.qty,
            'wac': r.moving_average_cost,
            'value': round(r.qty * r.moving_average_cost, 2)
        }
        for r in results
    ]
```

### Routes

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/accounting/reports/trial-balance` | GET | Trial balance (filterable by date range) |
| `/accounting/reports/vat-summary` | GET | VAT return boxes |
| `/accounting/reports/profit-loss` | GET | P&L statement |
| `/accounting/reports/aged-receivables` | GET | Who owes us money, by age buckets |
| `/accounting/reports/aged-payables` | GET | Who we owe money, by age buckets |
| `/accounting/reports/inventory-valuation` | GET | Stock value by WAC |
| `/api/reports/trial-balance` | GET | JSON |
| `/api/reports/vat-summary` | GET | JSON |
| `/api/reports/profit-loss` | GET | JSON |
| `/api/reports/aged-receivables` | GET | JSON |
| `/api/reports/aged-payables` | GET | JSON |
| `/api/reports/inventory-valuation` | GET | JSON |

### Tests

1. Trial balance sums match (debits = credits)
2. VAT summary: output - input = net payable
3. VAT summary: credit notes reduce Box 1 and Box 6 in their issue period
4. P&L: revenue - expenses = net profit
5. Date filtering works correctly
6. Aged receivables: buckets match invoice `due_date` vs today
7. Aged payables: buckets match invoice `due_date` vs today
8. Inventory valuation: total = SUM(`quantity_on_hand` * `moving_average_cost`)
9. Credit notes reduce aged receivables/payables correctly
10. Voided invoices excluded from all reports
11. Trial balance across date range: only includes entries posted within range

---

## Sidebar Structure (Updated)

```
Dashboards
  ├── Analytics
  └── Dashboard
Operations
  ├── Stock IN
  ├── Stock OUT
  ├── Sales Orders
  ├── Sales Invoices      ← NEW (Slice 2)
  ├── Purchase Orders
  └── Purchase Invoices   ← NEW (Slice 3)
Master Data
  ├── Products
  ├── Categories
  ├── Customers
  ├── Suppliers
  └── Warehouses
Accounting               ← NEW (Slice 4)
  ├── Chart of Accounts
  ├── Bank Accounts        ← NEW (Slice 6)
  ├── Reconciliation       ← NEW (Slice 6)
  ├── Journal Entries
  ├── Recurring Journals   ← NEW (Slice 4)
  └── Reports
     ├── Trial Balance
     ├── VAT Summary
     ├── Profit & Loss
     ├── Aged Receivables   ← NEW (Slice 7)
     ├── Aged Payables      ← NEW (Slice 7)
     └── Inventory Valuation ← NEW (Slice 7)
Reports
  ├── Stock Levels
  ├── Transaction History
  └── Item Price Analysis
Admin
  ├── Users & Roles
  ├── VAT Rates          ← NEW (Slice 1)
  ├── Payment Methods    ← NEW (Slice 1)
  └── Settings
```

---

## Implementation Order

| Order | Slice | Effort | Dependencies | Parallel |
|-------|-------|--------|-------------|----------|
| 1 | VAT Rates + Partner Accounting Fields | 2d | None | Can parallel with 4 |
| 2 | Sales Invoice + Credit Notes | 3.5d | Slice 1 | Can parallel with 3 |
| 3 | Purchase Invoice + Credit Notes | 2.5d | Slice 1 | Can parallel with 2 |
| 4 | Chart of Accounts + Journal Entries + Recurring | 4d | None | Can parallel with 1 |
| 5 | Auto-Journal on Invoice Posting | 1.5d | Slices 2, 3, 4 | |
| 6 | Payments + Bank Accounts + Reconciliation | 4.5d | Slice 5 | |
| 7 | Financial Reports (incl. Aged, Valuation) | 2.5d | Slices 4, 5, 6 | |

**Total estimate**: ~21 days (was 17 in v1)

**Parallel tracks**:
```
Track A: Slice 1 (2d) → Slice 2 (3.5d) ──────────────────┐
Track B: Slice 4 (4d) ─────────────────────────────────────┤
                                                           ├→ Slice 5 (1.5d) → Slice 6 (4.5d) → Slice 7 (2.5d)
Track A: Slice 1 (2d) → Slice 3 (2.5d) ──────────────────┘
```

Slices 1 and 4 can be built in parallel (no dependencies between them).
Slices 2 and 3 can be built in parallel after Slice 1.

---

## Open Questions

1. **Accounting periods**: Should we add period locking (prevent posting to closed periods)? Minimum viable: just a `period_closed_until` date in SystemConfig. Full: `AccountingPeriod` model with open/close lifecycle.
2. **Multi-currency**: Schema includes `currency='GBP'` but no FX logic. When needed, add `exchange_rate` to invoices and `base_amount` columns for reporting in GBP.
3. **Invoice PDF template**: WeasyPrint is a dependency but no template design exists yet. Budget 0.5d for CSS/print layout.
4. **COGS posting**: When should COGS be recognized? Options: (a) at invoice issue, (b) at shipment. Current plan defers to invoice issue (Slice 5). Shipment-time COGS would require a separate JE at fulfilment.
5. **Credit note allocation**: When a credit note is issued, should it auto-allocate against the original invoice's balance, or require a separate "payment" step?
