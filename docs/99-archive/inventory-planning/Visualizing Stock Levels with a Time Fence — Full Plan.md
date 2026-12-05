# Visualizing Stock Levels with a Time Fence — Full Plan

Yes! This is exactly how modern inventory systems work. A **time fence** defines your planning horizon (e.g., "next 30 days") and separates *actual* historical data from *planned/forecasted* future data. Here's how to implement it:

---

## 📊 What a Time Fence Means in This Context

| Zone                             | Name             | Data Type                      | Can Change?               |
| -------------------------------- | ---------------- | ------------------------------ | ------------------------- |
| **Past** (before fence)          | Actual History   | Real transactions only         | ❌ No — immutable          |
| **Present** (at fence)           | Current State    | Snapshot at fence date         | ✅ Yes — today's decisions |
| **Near Future** (fence + 7 days) | Firm Plans       | Approved POs, confirmed orders | ⚠️ Limited changes        |
| **Far Future** (beyond fence)    | Forecast/Planned | Predictions, tentative plans   | ✅ Fully flexible          |

---

## 🗄️ Database Changes Needed

### New Tables for Visualization Data

```sql
-- Stock snapshots (calculated daily or hourly)
CREATE TABLE stock_snapshots (
    id SERIAL PRIMARY KEY,
    product_id INTEGER REFERENCES products(id),
    warehouse_id VARCHAR(100),

    snapshot_date DATE NOT NULL,
    quantity_on_hand INTEGER NOT NULL,
    quantity_reserved INTEGER DEFAULT 0,
    quantity_available INTEGER GENERATED ALWAYS AS 
        (quantity_on_hand - quantity_reserved) STORED,

    -- ROP metrics at this point in time
    reorder_point INTEGER,
    safety_stock INTEGER,
    gap_to_rop INTEGER,

    UNIQUE(product_id, warehouse_id, snapshot_date),
    created_at TIMESTAMP DEFAULT NOW()
);

-- Planned orders (for the "planned" zone)
CREATE TABLE planned_orders (
    id SERIAL PRIMARY KEY,
    product_id INTEGER REFERENCES products(id),
    warehouse_id VARCHAR(100),

    order_date DATE NOT NULL,
    expected_arrival_date DATE NOT NULL,
    quantity_ordered INTEGER NOT NULL,
    status VARCHAR(30) DEFAULT 'DRAFT',

    UNIQUE(product_id, warehouse_id, order_date)
);

-- Indexes for fast time-series queries
CREATE INDEX idx_stock_snapshots_product_warehouse_date 
  ON stock_snapshots(product_id, warehouse_id, snapshot_date DESC);
CREATE INDEX idx_planned_orders_arrival_date 
  ON planned_orders(expected_arrival_date);
```

### Seed Historical Snapshots (Backfill Script)

```python
# app/tasks/backfill_stock_snapshots.py
from celery import shared_task
import logging
from datetime import date, timedelta

logger = logging.getLogger(__name__)

@shared_task(bind=True, max_retries=3)
def backfill_stock_snapshots(self):
    """Generate daily stock snapshots for the last 90 days"""

    try:
        logger.info("Starting stock snapshot backfill...")

        # Get all products in warehouse
        products = Product.query.filter_by(warehouse_id="W01 - Main Warehouse").all()

        for product in products:
            current_stock = Inventory.query.filter_by(
                product_id=product.id, 
                warehouse_id="W01 - Main Warehouse"
            ).first().quantity_available

            # Generate snapshots going back 90 days
            for i in range(90):
                snapshot_date = date.today() - timedelta(days=i)

                snapshot = StockSnapshot(
                    product_id=product.id,
                    warehouse_id="W01 - Main Warehouse",
                    snapshot_date=snapshot_date,
                    quantity_on_hand=current_stock,
                    reorder_point=Inventory.query.filter_by(
                        product_id=product.id, 
                        warehouse_id="W01 - Main Warehouse"
                    ).first().reorder_point if Inventory.query.filter_by(
                        product_id=product.id, 
                        warehouse_id="W01 - Main Warehouse"
                    ).first() else 0
                )

                db.session.add(snapshot)

            # Update current stock from latest transactions
            latest_tx = StockTransaction.query.filter_by(
                inventory_id=Inventory.query.filter_by(
                    product_id=product.id, 
                    warehouse_id="W01 - Main Warehouse"
                ).first().id
            ).order_by(desc('created_at')).first()

            if latest_tx:
                current_stock += abs(latest_tx.quantity)  # IN = positive

        db.session.commit()

        logger.info(f"Backfill complete. Created {len(products)} product snapshots")
        return {"snapshots_created": len(products) * 90}

    except Exception as exc:
        self.retry(exc=exc, countdown=60)
```

---

## 📈 Visualization Approaches (Frontend Options)

### Option A — Stock Level Line Chart with Time Fence Marker

**Best for:** Quick overview of stock trends and ROP breaches

```javascript
// Using Chart.js or similar library
const chartData = {
  labels: snapshotDates,  // e.g., ['2024-11-01', '2024-11-02', ...]
  datasets: [
    {
      label: 'Stock Level (EA)',
      data: stockLevels,
      borderColor: '#3b82f6',
      fill: false,
      tension: 0.1
    },
    {
      label: 'ROP Threshold',
      data: ropValues,
      borderColor: '#ef4444',
      borderDash: [5, 5],
      pointRadius: 0
    }
  ]
};

// Time fence marker (vertical line)
const timeFenceDate = new Date('2024-12-01'); // Today's date
```

**Visual Elements:**

- **Blue line**: Actual stock over time
- **Red dashed line**: ROP threshold
- **Vertical red line**: Time fence (today)
- **Shaded area left of fence**: Historical data (immutable)
- **Shaded area right of fence**: Planned/forecasted zone

### Option B — Stock Waterfall Chart with Transaction Markers

**Best for:** Understanding *why* stock changed at each point in time

```javascript
// Each bar shows the net change from a transaction
const waterfallData = {
  labels: ['Nov 1', 'Nov 2', ...],
  datasets: [{
    data: [50, -3, +10, -8, ...],  // IN/OUT quantities
    backgroundColor: (context) => {
      return context.dataset.data > 0 ? '#22c55e' : '#ef4444';
    }
  }]
};

// Overlay markers for ROP breaches and PO arrivals
```

### Option C — Multi-Zone Dashboard with Time Fence Slider

**Best for:** Planning horizon analysis (what if we plan to 30 days vs 60 days?)

```javascript
// Interactive time fence slider
const [timeFence, setTimeFence] = useState(30); // Days from today

// When user moves slider:
- Left zone (past): Shows actual stock history
- Right zone (future): Shows forecasted demand + planned POs
- Color-coded zones based on ROP status:
  - 🟢 Green: Stock > ROP
  - 🟡 Yellow: Stock between ROP and Safety Stock
  - 🔴 Red: Stock < ROP (breach!)
```

---

## 🐍 Flask Backend API for Visualization Data

### File: `app/api/v1/stock_history.py`

| Endpoint                                 | Method | Purpose                                                 |
| ---------------------------------------- | ------ | ------------------------------------------------------- |
| `/products/<id>/warehouse/<wh>/history`  | GET    | Get stock snapshots over time with time fence parameter |
| `/products/<id>/warehouse/<wh>/forecast` | GET    | Get forecasted demand + planned POs beyond the fence    |
| `/products/<id>/warehouse/<wh>/breaches` | GET    | List ROP breach events in the past                      |

```python
# app/api/v1/stock_history.py
from flask import Blueprint, jsonify, request
from sqlalchemy.orm import Session
from datetime import date, timedelta

stock_bp = Blueprint('stock_history', __name__, url_prefix='/api/v1/stock')

@stock_bp.route('/products/<int:product_id>/warehouse/<str:warehouse_id>/history', methods=['GET'])
def get_stock_history(product_id: int, warehouse_id: str):
    """
    Get stock level history with time fence support

    Query params:
        - days_back: How far back to look (default 90)
        - time_fence_days: Days from today to set as the fence (default 30)
    """

    data = request.args.to_dict()
    days_back = int(data.get('days_back', 90))
    time_fence_days = int(data.get('time_fence_days', 30))

    # Calculate date range
    end_date = date.today()
    start_date = end_date - timedelta(days=days_back)
    fence_date = end_date - timedelta(days=time_fence_days)

    with app.db.session.begin():
        # Get snapshots for the period
        snapshots = (app.db.query(StockSnapshot)
            .filter_by(product_id=product_id, warehouse_id=warehouse_id)
            .order_by(StockSnapshot.snapshot_date.desc())
            .limit(days_back + 1))

        history_data = []
        breach_events = []

        for snap in snapshots:
            # Determine zone based on time fence
            if snap.snapshot_date >= fence_date:
                zone = 'FUTURE'
                is_planned = True  # Check if there's a planned PO arriving soon
            else:
                zone = 'PAST'
                is_planned = False

            history_data.append({
                "date": snap.snapshot_date.isoformat(),
                "stock_level": snap.quantity_available,
                "reorder_point": snap.reorder_point,
                "zone": zone,
                "is_planned_zone": is_planned
            })

            # Track ROP breaches in the past
            if snap.snapshot_date < fence_date and snap.gap_to_rop < 0:
                breach_events.append({
                    "date": snap.snapshot_date.isoformat(),
                    "gap_to_rop": snap.gap_to_rop,
                    "severity": "CRITICAL" if snap.gap_to_rop < -10 else "MODERATE"
                })

        # Get planned orders arriving in the future zone
        planned_orders = (app.db.query(PlannedOrder)
            .filter_by(product_id=product_id, warehouse_id=warehouse_id)
            .order_by(PlannedOrder.expected_arrival_date))

        return jsonify({
            "product_id": product_id,
            "warehouse_id": warehouse_id,
            "time_fence_days": time_fence_days,
            "fence_date": fence_date.isoformat(),
            "history": history_data,
            "breach_events": breach_events,
            "planned_arrivals": [{
                "order_date": po.order_date.isoformat(),
                "expected_arrival": po.expected_arrival_date.isoformat(),
                "quantity": po.quantity_ordered,
                "status": po.status
            } for po in planned_orders]
        })

@stock_bp.route('/products/<int:product_id>/warehouse/<str:warehouse_id>/forecast', methods=['GET'])
def get_forecast(product_id: int, warehouse_id: str):
    """
    Get forecasted demand and stock projections beyond the time fence

    Uses Holt-Winters or XGBoost model to predict future stock levels
    """

    # This would integrate with your forecasting service
    from services.forecasting import run_forecast_model

    days_ahead = int(request.args.get('days_ahead', 30))

    forecast_result = run_forecast_model(
        product_id=product_id,
        warehouse_id=warehouse_id,
        days_ahead=days_ahead
    )

    return jsonify({
        "forecast": [{
            "date": f"{date.today() + timedelta(days=i)}",
            "predicted_stock": forecast_result.get(f"day_{i}", 0),
            "confidence_interval_low": forecast_result.get(f"ci_low_day_{i}", 0),
            "confidence_interval_high": forecast_result.get(f"ci_high_day_{i}", 0)
        } for i in range(days_ahead)]
    })

@stock_bp.route('/products/<int:product_id>/warehouse/<str:warehouse_id>/breaches', methods=['GET'])
def get_breaches(product_id: int, warehouse_id: str):
    """Get historical ROP breach events"""

    breaches = (app.db.query(StockSnapshot)
        .filter_by(product_id=product_id, warehouse_id=warehouse_id)
        .filter(StockSnapshot.gap_to_rop < 0)
        .order_by(StockSnapshot.snapshot_date.desc())
        .limit(20))

    return jsonify([{
        "date": snap.snapshot_date.isoformat(),
        "stock_level": snap.quantity_available,
        "reorder_point": snap.reorder_point,
        "gap_to_rop": snap.gap_to_rop,
        "severity": "CRITICAL" if snap.gap_to_rop < -10 else "MODERATE"
    } for snap in breaches])
```

---

## 🖥️ UI/UX Implementation (Frontend)

### Component Structure

```javascript
// components/StockHistoryChart.jsx
import { Line, Scatter, TimeFenceMarker } from 'recharts';

function StockHistoryChart({ product_id, warehouse_id }) {
  const [data, setData] = useState(null);
  const [timeFenceDays, setTimeFenceDays] = useState(30);

  useEffect(() => {
    fetch(`/api/v1/stock/products/${product_id}/warehouse/${warehouse_id}/history?days_back=90&time_fence_days=${timeFenceDays}`)
      .then(res => res.json())
      .then(setData);
  }, [product_id, warehouse_id, timeFenceDays]);

  if (!data) return <LoadingSpinner />;

  return (
    <div className="stock-history-container">
      {/* Time Fence Slider */}
      <div className="time-fence-controls">
        <label>Planning Horizon:</label>
        <input 
          type="range" 
          min="7" 
          max="90" 
          value={timeFenceDays} 
          onChange={(e) => setTimeFenceDays(parseInt(e.target.value))}
        />
        <span>{timeFenceDays} days</span>
      </div>

      {/* Chart */}
      <LineChart data={data.history}>
        <XAxis dataKey="date" />
        <YAxis label={{ value: 'Stock Level (EA)', angle: -90 }} />

        {/* Stock level line */}
        <Line 
          type="monotone" 
          dataKey="stock_level" 
          stroke="#3b82f6" 
          strokeWidth={2}
        />

        {/* ROP threshold line */}
        <ReferenceLine y={data.history[0].reorder_point} stroke="#ef4444" strokeDasharray="5 5" label={{ value: 'ROP', position: 'top' }} />

        {/* Time fence marker (vertical line) */}
        <TimeFenceMarker 
          x={getFenceX(data.history, timeFenceDays)} 
          color="#8b5cf6" 
          label="Today's Fence"
        />

        {/* Zone shading */}
        <ReferenceLine 
          x={getFenceX(data.history, timeFenceDays)} 
          stroke="#8b5cf6" 
          strokeDasharray="10 5"
        />
      </LineChart>

      {/* Breach alerts panel */}
      {data.breach_events.length > 0 && (
        <div className="breach-alerts">
          <h3>ROP Breaches Detected</h3>
          {data.breach_events.map((event, idx) => (
            <Alert key={idx} severity={event.severity}>
              {event.date}: Stock dropped to {event.stock_level}, ROP was {event.reorder_point}
            </Alert>
          ))}
        </div>
      )}

      {/* Planned arrivals panel */}
      {data.planned_arrivals.length > 0 && (
        <div className="planned-arrivals">
          <h3>Planned Arrivals in Future Zone</h3>
          <table>
            <thead>
              <tr><th>Date</th><th>Qty</th><th>Status</th></tr>
            </thead>
            <tbody>
              {data.planned_arrivals.map((po, idx) => (
                <tr key={idx}>
                  <td>{new Date(po.expected_arrival).toLocaleDateString()}</td>
                  <td>{po.quantity}</td>
                  <td><StatusBadge status={po.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// Helper to calculate X position for time fence marker
function getFenceX(data, days) {
  const totalDays = data.length;
  return (days / totalDays) * 100; // Percentage of chart width
}
```

### Color-Coded Zone Indicators

| Zone                                  | Background Color         | Meaning                          |
| ------------------------------------- | ------------------------ | -------------------------------- |
| **Past** (left of fence)              | Light gray (`#f3f4f6`)   | Historical data — immutable      |
| **Present** (at fence)                | White (`#ffffff`)        | Current state — active decisions |
| **Near Future** (7 days beyond fence) | Light yellow (`#fef9c3`) | Firm plans — limited changes     |
| **Far Future** (beyond near future)   | Light blue (`#dbeafe`)   | Forecast/Planned — flexible      |

---

## 🔄 Data Refresh Strategy

| Event                           | Trigger                   | Action                                                              |
| ------------------------------- | ------------------------- | ------------------------------------------------------------------- |
| **Daily snapshot**              | APScheduler cron at 2 AM  | Run `backfill_stock_snapshots` task to update yesterday's snapshots |
| **Real-time updates**           | Stock transaction created | Push WebSocket event → frontend refreshes chart                     |
| **Planned PO created/approved** | API endpoint called       | Update `planned_orders` table → chart shows new arrival marker      |
| **Time fence moved by user**    | UI slider changed         | Fetch new data via `/history?time_fence_days=X`                     |

---

## 📋 Quick Start Checklist

```bash
# 1. Create tables
psql stock_control < schema_stock_history.sql

# 2. Backfill historical snapshots (run once)
celery -A app.tasks.celery:app task=backfill_stock_snapshots

# 3. Test the API
curl "http://localhost:5000/api/v1/stock/products/1/warehouse/W01/history?days_back=90&time_fence_days=30"

# 4. Set up daily snapshot job (in APScheduler)
from apscheduler.schedulers.background import BackgroundScheduler

def schedule_daily_snapshots():
    scheduler = BackgroundScheduler()
    scheduler.add_job(
        func=lambda: backfill_stock_snapshots.delay(),
        trigger='cron',
        hour=2,  # Run at 2 AM daily
        id='daily_stock_snapshots'
    )
    scheduler.start()

# 5. Start Celery worker
celery -A app.tasks.celery:app worker --loglevel=info
```

---
