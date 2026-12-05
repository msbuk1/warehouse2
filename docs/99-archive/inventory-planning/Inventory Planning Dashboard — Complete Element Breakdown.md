# Inventory Planning Dashboard — Complete Element Breakdown

Here's what you'd typically see in a warehouse-level planning view, organized by category:

---

## 📦 1. On-Hand Balance (Current State)

| Element                  | What It Shows                                            | Why It Matters                                          |
| ------------------------ | -------------------------------------------------------- | ------------------------------------------------------- |
| **On Hand**              | Physical quantity currently in the warehouse             | The baseline for all decisions                          |
| **Reserved / Allocated** | Stock committed to open sales orders but not yet shipped | Prevents double-selling; shows true available inventory |
| **Available (Net)**      | On Hand − Reserved                                       | What you can actually sell or use right now             |
| **Safety Stock Buffer**  | Pre-calculated buffer above ROP                          | Shows how much cushion exists before hitting ROP        |
| **ROP Breach Status**    | 🟢 Above / 🟡 Approaching / 🔴 Below ROP                 | Immediate visual indicator of stock health              |

---

## 📥 2. Inbound Pipeline (What's Coming)

| Element                        | What It Shows                                            | Why It Matters                                                           |
| ------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------ |
| **Outstanding POs**            | Approved purchase orders awaiting delivery               | Confirmed incoming supply                                                |
| **Expected Arrival Dates**     | When each PO is due                                      | Planning horizon for when stock will be available                        |
| **In-Transit Inventory**       | Goods shipped but not yet received (tracked via ASN/EDI) | Already paid for, already on the way — counts toward future availability |
| **Past Due POs**               | Arrivals overdue by X days                               | Supplier reliability issues; may need escalation or alternative sourcing |
| **Supplier Reliability Score** | On-time delivery % over last 90 days                     | Predictive indicator of future delays                                    |

---

## 📤 3. Outbound Pipeline (What's Going)

| Element                      | What It Shows                                 | Why It Matters                                  |
| ---------------------------- | --------------------------------------------- | ----------------------------------------------- |
| **Outstanding Sales Orders** | Confirmed orders awaiting shipment            | Committed demand that must be fulfilled         |
| **Backorder Quantity**       | Total units on backorder across all customers | True measure of unmet demand; drives urgency    |
| **Allocation Status**        | How much of each order is allocated vs. short | Shows fulfillment progress and potential delays |
| **Customer Priority Levels** | VIP / Standard / Regular (if tiered)          | Determines allocation priority during shortages |

---

## 📈 4. Demand & Forecast (What's Needed)

| Element                | What It Shows                                    | Why It Matters                                |
| ---------------------- | ------------------------------------------------ | --------------------------------------------- |
| **Forecasted Demand**  | Predicted sales by period (daily/weekly/monthly) | Basis for planning future orders              |
| **Demand Variance**    | Actual vs. forecast % deviation                  | Measures forecast accuracy; flags anomalies   |
| **Trend Direction**    | 📈 Up / 📉 Down / ➡️ Flat                        | Quick visual of demand trajectory             |
| **Seasonal Pattern**   | Historical seasonality overlay                   | Helps distinguish normal peaks from anomalies |
| **Promotional Impact** | Expected uplift from upcoming promotions         | Prevents under-ordering during planned spikes |

---

## ⚙️ 5. Planning Constraints & Rules (What Limits You)

| Element                      | What It Shows                                  | Why It Matters                                                   |
| ---------------------------- | ---------------------------------------------- | ---------------------------------------------------------------- |
| **MOQ / Order Multiple**     | Minimum and packaging constraints per supplier | Prevents invalid order quantities                                |
| **Lead Time Variability**    | Min / Avg / Max lead time range                | Accounts for supplier unreliability in safety stock calculations |
| **Supplier Capacity Limits** | Maximum units they can ship per period         | Prevents over-ordering beyond supplier capability                |
| **Storage Constraints**      | Warehouse capacity, bin availability           | Physical limits on how much you can hold                         |

---

## 🎯 6. Planning Actions & Recommendations (What to Do)

| Element                           | What It Shows                                             | Why It Matters                            |
| --------------------------------- | --------------------------------------------------------- | ----------------------------------------- |
| **ROP Breach Alerts**             | List of items below ROP with severity                     | Triggers immediate action                 |
| **Stockout Risk Score**           | Probability of stockout in next X days (0–100%)           | Quantifies urgency beyond binary alerts   |
| **Recommended Order Quantity**    | Calculated optimal order size based on batch sizing logic | Removes guesswork from ordering decisions |
| **Planned POs Awaiting Approval** | Draft proposals ready for operator review                 | Workflow handoff point                    |
| **Allocation Recommendations**    | Suggested quantities to allocate to specific orders       | Optimizes fulfillment during shortages    |

---

## 📊 7. Time Fence Visualization (Planning Horizon)

```
┌─────────────────────────────────────────────────────────────┐
│                    TIME FENCE VIEW                           │
├──────────────────┬──────────────────┬───────────────────────┤
│      PAST        │     PRESENT      │       FUTURE           │
│  (Actual Data)   │  (Today's State) │    (Planned/Forecast)  │
├──────────────────┼──────────────────┼───────────────────────┤
│ Stock History    │ On Hand +        │ Forecasted Demand     │
│ ROP Breaches     │ Reserved         │ Planned PO Arrivals   │
│ Actual Sales     │ Available        │ Recommended Orders    │
└──────────────────┴──────────────────┴───────────────────────┘
```

---

## 🎨 8. Visual Indicators & Color Coding

| Indicator | Meaning                                            |
| --------- | -------------------------------------------------- |
| 🔴 Red    | Critical — stockout imminent, ROP breached by >50% |
| 🟠 Orange | Warning — approaching ROP or past due POs          |
| 🟡 Yellow | Caution — below safety stock but above ROP         |
| 🟢 Green  | Healthy — sufficient buffer exists                 |
| ⚪ Gray    | No data / inactive item                            |

---

## 📋 9. Summary Metrics (KPIs)

| Metric                     | Formula/Definition                           | Target   |
| -------------------------- | -------------------------------------------- | -------- |
| **Fill Rate**              | Orders fulfilled ÷ Total orders              | >95%     |
| **Stockout Incidents**     | Days with zero inventory / Period days       | <2/month |
| **Average Backorder Age**  | Sum of backorder ages ÷ Number of backorders | <7 days  |
| **Forecast Accuracy**      | \|Actual − Forecast\| ÷ Actual × 100%        | >85%     |
| **On-Time Delivery (OTD)** | POs received on time ÷ Total POs             | >90%     |

---

## 🔄 10. Workflow States for Each Element

### For Outstanding POs:

```
Draft → Approved → Sent to Supplier → In Transit → Received → Completed
```

### For Sales Orders:

```
Created → Confirmed → Allocated → Picked → Packed → Shipped → Delivered
```

### For Planning Proposals:

```
Auto-Generated / Manual Proposal → Awaiting Review → Approved / Rejected → PO Created
```

---

## 📱 11. Mobile/Quick View Elements (For Operators)

| Element                   | What It Shows                                                   |
| ------------------------- | --------------------------------------------------------------- |
| **One-Tap Propose Order** | Quick button to generate a recommended PO for an item below ROP |
| **Alert Summary**         | "3 items critical, 7 approaching ROP"                           |
| **Today's Arrivals**      | List of POs expected today with quantities                      |
| **Urgent Backorders**     | Top 5 customers waiting longest                                 |
