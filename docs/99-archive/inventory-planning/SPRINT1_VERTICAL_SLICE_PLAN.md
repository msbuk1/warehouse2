# Sprint 1 — Reorder Suggestion Engine: Vertical Slice Plan

> Each slice is the smallest independently testable change.
> Test each slice before moving to the next.
> Stop after each slice and confirm with Matt before proceeding.

---

## Slice 1: PlannedPurchaseOrder Model

**What:** Add the model to `app/models.py`

**Where:** `app/models.py` — add after `ProductWarehouse` class (~line 395)

**Code:**

```python
class PlannedPurchaseOrder(db.Model):
    __tablename__ = 'planned_purchase_orders'

    id = Column(Integer, primary_key=True)
    product_id = Column(Integer, ForeignKey('products.id'), nullable=False)
    warehouse_id = Column(Integer, ForeignKey('warehouses.id'), nullable=False)

    quantity_recommended = Column(Integer, nullable=False)
    quantity_approved = Column(Integer)
    unit_cost = Column(Numeric(12, 4))
    estimated_total = Column(Numeric(12, 4))

    status = Column(String(20), default='DRAFT')
    # DRAFT → APPROVED → ORDERED → RECEIVED → CANCELLED

    created_by = Column(Integer, ForeignKey('users.id'))
    approved_by = Column(Integer, ForeignKey('users.id'))
    created_at = Column(DateTime, default=datetime.utcnow)
    approved_at = Column(DateTime)

    notes = Column(Text)

    product = relationship('Product', backref='planned_pos')
    warehouse = relationship('Warehouse', backref='planned_pos')
    creator = relationship('User', foreign_keys=[created_by], backref='created_planned_pos')
    approver = relationship('User', foreign_keys=[approved_by], backref='approved_planned_pos')
```

**Imports needed at top of models.py:** `from sqlalchemy import Numeric` (if not already imported)

**Test:**
```bash
cd /home/matt/Documents/warehouse && source venv/bin/activate
python -c "from app.models import PlannedPurchaseOrder; print('Model OK:', PlannedPurchaseOrder.__tablename__)"
```

---

## Slice 2: Alembic Migration

**What:** Generate and apply the migration for the new table

**Commands:**
```bash
cd /home/matt/Documents/warehouse && source venv/bin/activate
flask db migrate -m "add planned_purchase_orders table"
flask db upgrade
```

**Test:**
```bash
psql -U warehouse -d warehouse -c "\d planned_purchase_orders"
```

Verify columns: id, product_id, warehouse_id, quantity_recommended, quantity_approved, unit_cost, estimated_total, status, created_by, approved_by, created_at, approved_at, notes

---

## Slice 3: Planning Permissions

**What:** Add permission slugs to `seed_rbac()` in `app/models.py`

**Where:** `app/models.py` — add to `default_perms` list (~line 253, before the closing bracket)

**Code to add:**
```python
        ('planning:view', 'View planning data'),
        ('planning:create', 'Create planned purchase orders'),
        ('planning:approve', 'Approve planned purchase orders'),
```

**Also:** The reconciliation block at line ~280 already handles granting new permissions to the existing Admin role. No changes needed there.

**Test:**
```bash
cd /home/matt/Documents/warehouse && source venv/bin/activate
python -c "
from app import create_app
from app.models import db, Permission
app = create_app()
with app.app_context():
    perms = Permission.query.filter(Permission.slug.like('planning%')).all()
    for p in perms:
        print(f'{p.slug}: {p.description}')
"
```

Expected output:
```
planning:view: View planning data
planning:create: Create planned purchase orders
planning:approve: Approve planned purchase orders
```

---

## Slice 4: Blueprint Scaffold

**What:** Create the blueprint file and register it

**New file:** `app/routes/planning_routes.py`

```python
from flask import Blueprint

bp = Blueprint('planning_routes', __name__)
```

**Register in:** `app/__init__.py`

Add import (line ~30):
```python
from app.routes import ..., planning_routes
```

Add registration (line ~42):
```python
app.register_blueprint(planning_routes.bp)
```

**Test:**
```bash
cd /home/matt/Documents/warehouse && source venv/bin/activate
python -c "from app import create_app; app = create_app(); print('App starts OK')"
```

---

## Slice 5: Reorder Suggestions API

**What:** GET endpoint that calculates products below ROP with recommended order quantities

**File:** `app/routes/planning_routes.py`

```python
import math
from flask import jsonify
from flask_login import login_required
from sqlalchemy import func
from app.models import db, ProductWarehouse, InventoryBalance, StockLocation, Product, Warehouse
from app.auth import permission_required

@bp.route('/api/planning/reorder-suggestions', methods=['GET'])
@login_required
@permission_required('planning:view')
def api_reorder_suggestions():
    """Products below reorder level with recommended order quantities."""
    results = []
    pw_rows = ProductWarehouse.query.filter(
        ProductWarehouse.reorder_level > 0
    ).all()

    for pw in pw_rows:
        on_hand = db.session.query(
            func.sum(InventoryBalance.quantity_on_hand)
        ).join(StockLocation, StockLocation.id == InventoryBalance.location_id).filter(
            InventoryBalance.product_id == pw.product_id,
            StockLocation.warehouse_id == pw.warehouse_id,
        ).scalar() or 0

        available = on_hand + (pw.on_order_qty or 0)
        if available >= pw.reorder_level:
            continue

        gap = pw.reorder_level - available
        moq = pw.moq or 0
        safety = pw.safety_stock_qty or 0
        multiple = pw.order_multiple or 1

        raw = max(gap + safety, moq)
        recommended = math.ceil(raw / multiple) * multiple

        product = Product.query.get(pw.product_id)
        warehouse = Warehouse.query.get(pw.warehouse_id)
        est_cost = recommended * float(product.moving_average_cost or 0)

        results.append({
            'product_id': pw.product_id,
            'product_sku': product.sku,
            'product_name': product.name,
            'warehouse_id': pw.warehouse_id,
            'warehouse_code': warehouse.code,
            'on_hand': on_hand,
            'on_order': pw.on_order_qty or 0,
            'reorder_level': pw.reorder_level,
            'safety_stock': safety,
            'moq': moq,
            'order_multiple': multiple,
            'gap': gap,
            'recommended_qty': recommended,
            'estimated_cost': round(est_cost, 2),
        })

    return jsonify(sorted(results, key=lambda r: r['gap'], reverse=True))
```

**Test:**
```bash
curl -b cookies.txt http://[IP_ADDRESS]:5000/api/planning/reorder-suggestions
```

Expected: JSON array of products below ROP with gap and recommended_qty fields. Empty array `[]` if all products are above ROP.

---

## Slice 6: Planned PO CRUD API

**What:** Create, list, get, update, cancel endpoints

**File:** `app/routes/planning_routes.py` — append after Slice 5 code

```python
from datetime import datetime
from flask import request
from app.utils.decorators import idempotency_required

@bp.route('/api/planning/planned-pos', methods=['GET'])
@login_required
@permission_required('planning:view')
def api_list_planned_pos():
    """List planned purchase orders with optional status filter."""
    status = request.args.get('status')
    q = PlannedPurchaseOrder.query
    if status:
        q = q.filter_by(status=status)
    pos = q.order_by(PlannedPurchaseOrder.created_at.desc()).all()
    return jsonify([{
        'id': po.id,
        'product_id': po.product_id,
        'product_sku': po.product.sku,
        'product_name': po.product.name,
        'warehouse_id': po.warehouse_id,
        'warehouse_code': po.warehouse.code,
        'quantity_recommended': po.quantity_recommended,
        'quantity_approved': po.quantity_approved,
        'unit_cost': float(po.unit_cost) if po.unit_cost else 0,
        'estimated_total': float(po.estimated_total) if po.estimated_total else 0,
        'status': po.status,
        'created_by': po.creator.name if po.creator else None,
        'created_at': po.created_at.isoformat() if po.created_at else None,
        'approved_by': po.approver.name if po.approver else None,
        'approved_at': po.approved_at.isoformat() if po.approved_at else None,
        'notes': po.notes,
    } for po in pos])


@bp.route('/api/planning/planned-pos', methods=['POST'])
@login_required
@permission_required('planning:create')
def api_create_planned_po():
    """Create a new planned purchase order (DRAFT status)."""
    data = request.json
    if not data or not data.get('product_id') or not data.get('warehouse_id'):
        return jsonify({'error': 'product_id and warehouse_id required'}), 400

    product = Product.query.get(data['product_id'])
    if not product:
        return jsonify({'error': 'Product not found'}), 404

    qty = data.get('quantity_approved') or data.get('quantity_recommended', 0)
    unit_cost = float(product.moving_average_cost or 0)

    po = PlannedPurchaseOrder(
        product_id=data['product_id'],
        warehouse_id=data['warehouse_id'],
        quantity_recommended=data.get('quantity_recommended', qty),
        quantity_approved=data.get('quantity_approved'),
        unit_cost=unit_cost,
        estimated_total=qty * unit_cost,
        status='DRAFT',
        created_by=current_user.id,
        notes=data.get('notes'),
    )
    db.session.add(po)
    db.session.commit()
    return jsonify({'id': po.id, 'status': po.status, 'message': 'Planned PO created'}), 201


@bp.route('/api/planning/planned-pos/<int:po_id>', methods=['GET'])
@login_required
@permission_required('planning:view')
def api_get_planned_po(po_id):
    """Get a single planned purchase order."""
    po = PlannedPurchaseOrder.query.get_or_404(po_id)
    return jsonify({
        'id': po.id,
        'product_id': po.product_id,
        'product_sku': po.product.sku,
        'product_name': po.product.name,
        'warehouse_id': po.warehouse_id,
        'warehouse_code': po.warehouse.code,
        'quantity_recommended': po.quantity_recommended,
        'quantity_approved': po.quantity_approved,
        'unit_cost': float(po.unit_cost) if po.unit_cost else 0,
        'estimated_total': float(po.estimated_total) if po.estimated_total else 0,
        'status': po.status,
        'created_by': po.creator.name if po.creator else None,
        'created_at': po.created_at.isoformat() if po.created_at else None,
        'notes': po.notes,
    })


@bp.route('/api/planning/planned-pos/<int:po_id>', methods=['PUT'])
@login_required
@permission_required('planning:create')
def api_update_planned_po(po_id):
    """Update a planned purchase order (only DRAFT status)."""
    po = PlannedPurchaseOrder.query.get_or_404(po_id)
    if po.status != 'DRAFT':
        return jsonify({'error': 'Only DRAFT planned POs can be edited'}), 400

    data = request.json
    if not data:
        return jsonify({'error': 'No data provided'}), 400

    if 'quantity_approved' in data:
        po.quantity_approved = data['quantity_approved']
        qty = data['quantity_approved'] or po.quantity_recommended
        po.estimated_total = qty * float(po.unit_cost or 0)
    if 'notes' in data:
        po.notes = data['notes']

    db.session.commit()
    return jsonify({'message': 'Planned PO updated'})


@bp.route('/api/planning/planned-pos/<int:po_id>/cancel', methods=['POST'])
@login_required
@permission_required('planning:create')
def api_cancel_planned_po(po_id):
    """Cancel a planned purchase order."""
    po = PlannedPurchaseOrder.query.get_or_404(po_id)
    if po.status in ('RECEIVED', 'CANCELLED'):
        return jsonify({'error': f'Cannot cancel {po.status} planned PO'}), 400
    po.status = 'CANCELLED'
    db.session.commit()
    return jsonify({'message': 'Planned PO cancelled'})
```

**New import needed:** `from app.models import ..., PlannedPurchaseOrder`

**Test:**
```bash
# Create
curl -b cookies.txt -X POST http://[IP_ADDRESS]:5000/api/planning/planned-pos \
  -H "Content-Type: application/json" \
  -d '{"product_id":1, "warehouse_id":1, "quantity_recommended":50, "notes":"Test PO"}'

# List
curl -b cookies.txt http://[IP_ADDRESS]:5000/api/planning/planned-pos

# Get
curl -b cookies.txt http://[IP_ADDRESS]:5000/api/planning/planned-pos/1

# Cancel
curl -b cookies.txt -X POST http://[IP_ADDRESS]:5000/api/planning/planned-pos/1/cancel
```

---

## Slice 7: Approve Endpoint

**What:** POST endpoint to transition DRAFT → APPROVED

**File:** `app/routes/planning_routes.py` — append after Slice 6 code

```python
@bp.route('/api/planning/planned-pos/<int:po_id>/approve', methods=['POST'])
@login_required
@permission_required('planning:approve')
def api_approve_planned_po(po_id):
    """Approve a planned purchase order (DRAFT → APPROVED)."""
    po = PlannedPurchaseOrder.query.get_or_404(po_id)
    if po.status != 'DRAFT':
        return jsonify({'error': f'Only DRAFT planned POs can be approved (current: {po.status})'}), 400

    po.status = 'APPROVED'
    po.approved_by = current_user.id
    po.approved_at = datetime.utcnow()

    # Use approved quantity if set, otherwise use recommended
    if not po.quantity_approved:
        po.quantity_approved = po.quantity_recommended
        po.estimated_total = po.quantity_recommended * float(po.unit_cost or 0)

    db.session.commit()
    return jsonify({'message': 'Planned PO approved', 'status': po.status})
```

**Test:**
```bash
# Create a DRAFT first
curl -b cookies.txt -X POST http://[IP_ADDRESS]:5000/api/planning/planned-pos \
  -H "Content-Type: application/json" \
  -d '{"product_id":1, "warehouse_id":1, "quantity_recommended":50}'

# Approve it (replace 1 with actual ID)
curl -b cookies.txt -X POST http://[IP_ADDRESS]:5000/api/planning/planned-pos/1/approve

# Verify status
curl -b cookies.txt http://[IP_ADDRESS]:5000/api/planning/planned-pos/1 | python -m json.tool
```

Expected: `"status": "APPROVED"`, `approved_by` and `approved_at` populated.

---

## Slice 8: Page Route

**What:** Add /planning route to main.py

**File:** `app/main.py` — add after existing routes (~line 228)

```python
@bp.route('/planning')
@permission_required('planning:view')
@login_required
def planning():
    return render_template('pages/planning.html')
```

**Test:**
```bash
curl -b cookies.txt -o /dev/null -w "%{http_code}" http://[IP_ADDRESS]:5000/planning
```

Expected: `200` (will 500 until template exists — that's OK for this slice)

---

## Slice 9: Template Scaffold

**What:** Create planning.html with empty DataTables

**New file:** `app/templates/pages/planning.html`

```html
{% extends "layouts/base.html" %}

{% block title %}Inventory Planning{% endblock %}

{% block stylesheets %}
{{ super() }}
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/datatables.net-bs4@1.10.18/css/dataTables.bootstrap4.min.css">
<link rel="stylesheet" href="{{ url_for('static', filename='assets/plugins/toastr/toastr.min.css') }}">
<style>
  .card-header .badge { font-size: 0.85rem; padding: 0.3rem 0.6rem; }
  #suggestionsTable td, #suggestionsTable th { vertical-align: middle; }
  #plannedPosTable td, #plannedPosTable th { vertical-align: middle; }
</style>
{% endblock %}

{% block content %}
<section class="content-header">
  <div class="container-fluid">
    <div class="row mb-2">
      <div class="col-sm-6"><h1>Inventory Planning</h1></div>
      <div class="col-sm-6">
        <ol class="breadcrumb float-sm-right">
          <li class="breadcrumb-item"><a href="{{ url_for('main.dashboard') }}">Home</a></li>
          <li class="breadcrumb-item active">Planning</li>
        </ol>
      </div>
    </div>
  </div>
</section>

<section class="content">
  <div class="container-fluid">

    <!-- KPI Row -->
    <div class="row mb-3">
      <div class="col-md-3">
        <div class="info-box">
          <span class="info-box-icon bg-warning elevation-1"><i class="fas fa-exclamation-triangle"></i></span>
          <div class="info-box-content">
            <span class="info-box-text">Below ROP</span>
            <span class="info-box-number" id="kpi-below-rop">...</span>
          </div>
        </div>
      </div>
      <div class="col-md-3">
        <div class="info-box">
          <span class="info-box-icon bg-info elevation-1"><i class="fas fa-file-alt"></i></span>
          <div class="info-box-content">
            <span class="info-box-text">Draft POs</span>
            <span class="info-box-number" id="kpi-draft-pos">...</span>
          </div>
        </div>
      </div>
      <div class="col-md-3">
        <div class="info-box">
          <span class="info-box-icon bg-success elevation-1"><i class="fas fa-check-circle"></i></span>
          <div class="info-box-content">
            <span class="info-box-text">Approved POs</span>
            <span class="info-box-number" id="kpi-approved-pos">...</span>
          </div>
        </div>
      </div>
      <div class="col-md-3">
        <div class="info-box">
          <span class="info-box-icon bg-primary elevation-1"><i class="fas fa-pound-sign"></i></span>
          <div class="info-box-content">
            <span class="info-box-text">Value at Risk</span>
            <span class="info-box-number" id="kpi-value-risk">...</span>
          </div>
        </div>
      </div>
    </div>

    <!-- Reorder Suggestions -->
    <div class="row mb-4">
      <div class="col-md-12">
        <div class="card card-primary">
          <div class="card-header">
            <h3 class="card-title"><i class="fas fa-exclamation-triangle mr-1"></i> Reorder Suggestions</h3>
            <div class="card-tools">
              <button type="button" class="btn btn-tool" data-card-widget="collapse"><i class="fas fa-minus"></i></button>
            </div>
          </div>
          <div class="card-body p-0">
            <table id="suggestionsTable" class="table table-sm table-bordered table-striped mb-0" style="width:100%">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Product</th>
                  <th>Warehouse</th>
                  <th class="text-right">On Hand</th>
                  <th class="text-right">On Order</th>
                  <th class="text-right">Reorder Lvl</th>
                  <th class="text-right">Gap</th>
                  <th class="text-right">MOQ</th>
                  <th class="text-right">Recommended</th>
                  <th class="text-right">Est. Cost</th>
                  <th style="width:100px;">Action</th>
                </tr>
              </thead>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- Planned Purchase Orders -->
    <div class="row">
      <div class="col-md-12">
        <div class="card card-outline card-primary">
          <div class="card-header">
            <h3 class="card-title"><i class="fas fa-shopping-cart mr-1"></i> Planned Purchase Orders</h3>
            <div class="card-tools">
              <div class="btn-group btn-group-sm">
                <button type="button" class="btn btn-outline-secondary filter-status active" data-status="">All</button>
                <button type="button" class="btn btn-outline-secondary filter-status" data-status="DRAFT">Draft</button>
                <button type="button" class="btn btn-outline-secondary filter-status" data-status="APPROVED">Approved</button>
                <button type="button" class="btn btn-outline-secondary filter-status" data-status="ORDERED">Ordered</button>
              </div>
            </div>
          </div>
          <div class="card-body p-0">
            <table id="plannedPosTable" class="table table-sm table-bordered table-striped mb-0" style="width:100%">
              <thead>
                <tr>
                  <th>PO #</th>
                  <th>SKU</th>
                  <th>Product</th>
                  <th>Warehouse</th>
                  <th class="text-right">Qty (Rec)</th>
                  <th class="text-right">Qty (Appr)</th>
                  <th class="text-right">Est. Total</th>
                  <th>Status</th>
                  <th>Created</th>
                  <th>Created By</th>
                  <th style="width:120px;">Action</th>
                </tr>
              </thead>
            </table>
          </div>
        </div>
      </div>
    </div>

  </div>
</section>
{% endblock content %}

{% block javascripts %}
{{ super() }}
<script src="https://cdn.jsdelivr.net/npm/datatables.net@1.10.18/js/jquery.dataTables.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/datatables.net-bs4@1.10.18/js/dataTables.bootstrap4.min.js"></script>
<script src="{{ url_for('static', filename='assets/plugins/toastr/toastr.min.js') }}"></script>
<script>
$(function() {
  toastr.options = { closeButton: true, progressBar: true, positionClass: 'toast-top-right', timeOut: 4000 };

  // === Reorder Suggestions DataTable ===
  var suggestionsDt = $('#suggestionsTable').DataTable({
    ajax: { url: '/api/planning/reorder-suggestions', dataSrc: '' },
    columns: [
      { data: 'product_sku' },
      { data: 'product_name' },
      { data: 'warehouse_code' },
      { data: 'on_hand', className: 'text-right' },
      { data: 'on_order', className: 'text-right' },
      { data: 'reorder_level', className: 'text-right' },
      { data: 'gap', className: 'text-right', render: function(d) {
        return '<span class="text-danger font-weight-bold">' + d + '</span>';
      }},
      { data: 'moq', className: 'text-right' },
      { data: 'recommended_qty', className: 'text-right font-weight-bold' },
      { data: 'estimated_cost', className: 'text-right', render: function(d) {
        return '\u00a3' + d.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2});
      }},
      { data: null, orderable: false, render: function(row) {
        return '<button class="btn btn-sm btn-success propose-btn" ' +
          'data-pid="' + row.product_id + '" data-wid="' + row.warehouse_id + '" ' +
          'data-rec="' + row.recommended_qty + '" data-cost="' + row.estimated_cost + '">' +
          '<i class="fas fa-plus mr-1"></i>Propose</button>';
      }}
    ],
    order: [[6, 'desc']],
    language: { emptyTable: 'All products are above reorder level.' }
  });

  // Update KPIs from suggestions
  suggestionsDt.on('draw', function() {
    var data = suggestionsDt.rows().data();
    var count = data.length;
    var totalValue = 0;
    for (var i = 0; i < count; i++) {
      totalValue += data[i].estimated_cost || 0;
    }
    $('#kpi-below-rop').text(count);
    $('#kpi-value-risk').text('\u00a3' + totalValue.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2}));
  });

  // === Planned POs DataTable ===
  var plannedPosDt = $('#plannedPosTable').DataTable({
    ajax: {
      url: '/api/planning/planned-pos',
      dataSrc: ''
    },
    columns: [
      { data: 'id' },
      { data: 'product_sku' },
      { data: 'product_name' },
      { data: 'warehouse_code' },
      { data: 'quantity_recommended', className: 'text-right' },
      { data: 'quantity_approved', className: 'text-right', render: function(d) {
        return d || '-';
      }},
      { data: 'estimated_total', className: 'text-right', render: function(d) {
        return '\u00a3' + (d || 0).toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2});
      }},
      { data: 'status', render: function(d) {
        var cls = 'secondary';
        if (d === 'DRAFT') cls = 'warning';
        else if (d === 'APPROVED') cls = 'success';
        else if (d === 'ORDERED') cls = 'info';
        else if (d === 'CANCELLED') cls = 'danger';
        return '<span class="badge badge-' + cls + '">' + d + '</span>';
      }},
      { data: 'created_at', render: function(d) { return d ? d.substr(0,10) : '-'; }},
      { data: 'created_by' },
      { data: null, orderable: false, render: function(row) {
        var btns = '';
        if (row.status === 'DRAFT') {
          btns += '<button class="btn btn-sm btn-success approve-btn mr-1" data-id="' + row.id + '" title="Approve"><i class="fas fa-check"></i></button>';
          btns += '<button class="btn btn-sm btn-danger cancel-btn" data-id="' + row.id + '" title="Cancel"><i class="fas fa-times"></i></button>';
        }
        return btns || '-';
      }}
    ],
    order: [[0, 'desc']],
    language: { emptyTable: 'No planned purchase orders.' }
  });

  // Update KPIs from planned POs
  plannedPosDt.on('draw', function() {
    var data = plannedPosDt.rows().data();
    var drafts = 0, approved = 0;
    for (var i = 0; i < data.length; i++) {
      if (data[i].status === 'DRAFT') drafts++;
      if (data[i].status === 'APPROVED') approved++;
    }
    $('#kpi-draft-pos').text(drafts);
    $('#kpi-approved-pos').text(approved);
  });

  // === Status Filter ===
  $(document).on('click', '.filter-status', function() {
    $('.filter-status').removeClass('active');
    $(this).addClass('active');
    var status = $(this).data('status');
    plannedPosDt.ajax.url('/api/planning/planned-pos' + (status ? '?status=' + status : '')).load();
  });

  // === Propose Order ===
  $(document).on('click', '.propose-btn', function() {
    var btn = $(this);
    btn.prop('disabled', true).html('<i class="fas fa-spinner fa-spin mr-1"></i>Creating...');
    $.ajax({
      url: '/api/planning/planned-pos',
      method: 'POST',
      contentType: 'application/json',
      data: JSON.stringify({
        product_id: btn.data('pid'),
        warehouse_id: btn.data('wid'),
        quantity_recommended: btn.data('rec'),
        notes: 'Auto-generated from reorder suggestion'
      })
    }).done(function(resp) {
      toastr.success('Planned PO #' + resp.id + ' created.', 'Proposed');
      plannedPosDt.ajax.reload(null, false);
    }).fail(function(xhr) {
      var err = xhr.responseJSON;
      toastr.error(err && err.error ? err.error : 'Failed to create planned PO', 'Error');
    }).always(function() {
      btn.prop('disabled', false).html('<i class="fas fa-plus mr-1"></i>Propose');
    });
  });

  // === Approve ===
  $(document).on('click', '.approve-btn', function() {
    var btn = $(this);
    var id = btn.data('id');
    btn.prop('disabled', true);
    $.ajax({
      url: '/api/planning/planned-pos/' + id + '/approve',
      method: 'POST',
      contentType: 'application/json'
    }).done(function() {
      toastr.success('PO #' + id + ' approved.', 'Approved');
      plannedPosDt.ajax.reload(null, false);
    }).fail(function(xhr) {
      var err = xhr.responseJSON;
      toastr.error(err && err.error ? err.error : 'Failed to approve', 'Error');
      btn.prop('disabled', false);
    });
  });

  // === Cancel ===
  $(document).on('click', '.cancel-btn', function() {
    var btn = $(this);
    var id = btn.data('id');
    if (!confirm('Cancel planned PO #' + id + '?')) return;
    btn.prop('disabled', true);
    $.ajax({
      url: '/api/planning/planned-pos/' + id + '/cancel',
      method: 'POST',
      contentType: 'application/json'
    }).done(function() {
      toastr.warning('PO #' + id + ' cancelled.', 'Cancelled');
      plannedPosDt.ajax.reload(null, false);
    }).fail(function(xhr) {
      var err = xhr.responseJSON;
      toastr.error(err && err.error ? err.error : 'Failed to cancel', 'Error');
      btn.prop('disabled', false);
    });
  });

});
</script>
{% endblock %}
```

**Test:**
```bash
curl -b cookies.txt -o /dev/null -w "%{http_code}" http://[IP_ADDRESS]:5000/planning
```

Expected: `200` — page renders with empty tables (or populated if data exists)

---

## Slice 10: Sidebar Link

**What:** Add Planning link to sidebar

**File:** `app/templates/includes/sidebar.html`

**Where:** Under the Reports treeview (or as new top-level section)

**Option A — Under Reports treeview:**
Add after the last item in the Reports treeview:
```html
<li class="nav-item">
  <a href="/planning" class="nav-link{% if request.path == '/planning' %} active{% endif %}">
    <i class="far fa-circle nav-icon"></i>
    <p>Planning</p>
  </a>
</li>
```

**Option B — New top-level section:**
Add before the Reports treeview:
```html
<li class="nav-item">
  <a href="/planning" class="nav-link{% if request.path == '/planning' %} active{% endif %}">
    <i class="nav-icon fas fa-clipboard-list"></i>
    <p>Planning</p>
  </a>
</li>
```

**Test:**
Navigate to http://[IP_ADDRESS]:5000/dashboard — verify Planning link appears in sidebar and navigates correctly.

---

## Slice 11: Full Workflow Test

**What:** End-to-end test of the complete workflow

**Steps:**
1. Navigate to /planning — verify page loads, KPIs show, tables render
2. Verify reorder suggestions table shows products below ROP (if any exist)
3. Click "Propose" on a suggestion — verify planned PO created in DRAFT status
4. Verify planned POs table shows the new entry
5. Click Approve on the DRAFT — verify status changes to APPROVED
6. Click Cancel on another DRAFT — verify status changes to CANCELLED
7. Test status filter buttons — verify filtering works
8. Verify KPI counts update correctly

**Expected:**
- Below ROP count matches suggestions table rows
- Draft PO count matches DRAFT entries
- Approved PO count matches APPROVED entries
- Value at Risk shows total estimated cost of suggestions
- All CRUD operations work without errors
- Toastr notifications appear for success/error

---

## Summary: Slice Order

| Slice | What | Test |
|-------|------|------|
| 1 | PlannedPurchaseOrder model | Import check |
| 2 | Alembic migration | Table exists in DB |
| 3 | Planning permissions | Permissions seeded |
| 4 | Blueprint scaffold | App starts |
| 5 | Reorder suggestions API | curl returns data |
| 6 | Planned PO CRUD API | curl CRUD works |
| 7 | Approve endpoint | Status transition works |
| 8 | Page route | HTTP 200 |
| 9 | Template + DataTables | Page renders with tables |
| 10 | Sidebar link | Navigation works |
| 11 | Full workflow test | E2E happy path |

---

## Files Modified/Created

| File | Action |
|------|--------|
| `app/models.py` | MODIFY — add PlannedPurchaseOrder model + permissions |
| `app/routes/planning_routes.py` | CREATE — new blueprint |
| `app/__init__.py` | MODIFY — register planning_routes blueprint |
| `app/main.py` | MODIFY — add /planning route |
| `app/templates/pages/planning.html` | CREATE — new template |
| `app/templates/includes/sidebar.html` | MODIFY — add Planning link |
| `alembic/versions/xxxx_add_planned_purchase_orders.py` | AUTO-GENERATED |
