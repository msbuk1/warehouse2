# Reports & Analytics — Completed

## Reports Wired & Working
- [x] Stock Levels — route + API + template (DataTable, filters, KPIs)
- [x] Transaction History — route + API + template (flat array, log-type filters)
- [x] Item Price Analysis — route + API + template (per-unit cost/retail/margin, all products incl. zero-stock)
- [x] Audit Trail sidebar link removed (merged into Transaction History)

## Analytics Dashboard
- [x] Summary KPIs — total products, warehouses, low stock, out of stock
- [x] Monthly IN/OUT trend chart
- [x] Stock by Category doughnut chart
- [x] Low Stock Alerts table
- [x] Aging data, turnover rates (APIs wired)

## Sidebar Restructure (May 31, 2026)
- [x] Accordion behaviour — auto-collapse other menus on expand
- [x] Top-level: Dashboards, Operations, Master Data, Reports, Admin
- [x] Nested treeview hierarchy with 4px spacing and 24px child indent
- [x] Profile link removed from sidebar user panel
- [x] Audit Trail removed
 
## Still Pending
- Stock MOVE document lifecycle
- Order Management (Sales Orders full flow)
- Batch/Serial Tracking
- UoM Conversions
- Stock Allocation

## Fixed (June 14, 2026)
- [x] Document numbering — counter increments on draft save via `generate_doc_number_wrapper()`. Post keeps existing number. IntegrityError handling with 409 + new number for retry. Added `db.session.flush()` after head create to generate PK before line creation.

## New Items (June 2026)

### Dashboards
- [ ] Dashboard widgets — drag-and-drop layout customization
- [ ] Dashboard templates — pre-built layouts for different roles (warehouse manager, purchaser, admin)
- [ ] Real-time stock level indicators on dashboard
- [ ] Dashboard refresh controls — auto-refresh interval, manual refresh button

### System Settings
- [ ] System settings page — UI for editing SystemConfig values (document prefixes, default UoM, etc.)
- [ ] Settings categories — group settings by domain (stock, sales, purchasing, notifications)
- [ ] Settings audit log — track who changed what and when
- [ ] Email/notification settings — SMTP config, notification preferences
- [ ] Company profile — company name, address, logo, default currency

### Stock Counting
- [ ] Stock count session — create a count session for a warehouse/location
- [ ] Count entry UI — scan/enter product, record actual quantity
- [ ] Count variance report — compare counted vs. system quantity
- [ ] Count approval workflow — submit → review → approve → post adjustments
- [ ] Count history — view past count sessions with variance details
- [ ] Cycle count scheduling — schedule recurring counts by location/product category
- [ ] Count sheet printout — generate PDF count sheets for manual counting
