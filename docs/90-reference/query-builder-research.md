# Ad-Hoc Query Generator — Research Findings

**Date**: May 27, 2026  
**Project**: Warehouse Management System  
**Status**: Researched — ready for implementation planning

---

## 1. Architecture Overview

The query generator has two distinct layers:

| Layer | Tech | Purpose |
|-------|------|---------|
| **Frontend** (Visual Query Builder UI) | JavaScript library - renders the field picker, filter tree, condition builder | User-facing visual query construction |
| **Backend** (SQL Generation) | Python library - converts frontend query tree to safe PostgreSQL SQL | Server-side SQL generation and execution |

---

## 2. Backend: Python SQL Generation Options

### Option A: PyPika (Recommended ✅)

| Detail | Value |
|--------|-------|
| **GitHub** | [kayak/pypika](https://github.com/kayak/pypika) |
| **Stars** | 2.9k |
| **License** | Apache-2.0 |
| **Install** | `pip install pypika` |
| **Version** | v0.51.1 |

**Why it fits:**
- Standalone SQL builder (no ORM) — perfect for translating visual query tree → SQL
- Rich support for: SELECT, WHERE, JOINs, GROUP BY, HAVING, ORDER BY, subqueries, UNION, window functions
- Clean builder pattern API — compose queries programmatically from JSON tree
- Supports PostgreSQL dialect
- Zero dependencies beyond standard library
- Actively maintained (102 contributors, 45.9k downstream projects)

**Example usage pattern:**
```python
from pypika import Query, Table, functions as fn

# Build a SELECT dynamically from user choices
table = Table('products')
q = Query.from_(table).select(
    table.sku, table.name, fn.Sum(table.quantity)
).where(
    (table.category_id == 'CAT-01') & (table.price >= 10.0)
).groupby(table.sku, table.name)
```

**Caveat:** PyPika does NOT validate SQL correctness — use with parameterized execution via psycopg2/SQLAlchemy.

### Option B: SQLAlchemy Core (Alternative)

- Heavier weight — full abstraction layer
- Built-in table reflection (`autoload_with=engine`) — great for schema introspection
- More complex API than PyPika for dynamic query building
- Already a dependency in the project (Flask-SQLAlchemy)
- **Best use:** Schema introspection / column listing, NOT for dynamic visual SQL query building

### Option C: Custom Python Builder (DIY)

- "Write an SQL query builder in 150 lines of Python" approach
- [Blog series](https://death.andgravity.com/own-query-builder)
- Minimal deps, full control
- But: unnecessary reinvention when PyPika exists with exactly the right abstraction level

### Recommendation: **PyPika** for SQL generation + **SQLAlchemy Core** for schema introspection

---

## 3. Frontend: Visual Query Builder Libraries

### Option A: React-Awesome-Query-Builder

| Detail | Value |
|--------|-------|
| **GitHub** | [ukrbublik/react-awesome-query-builder](https://github.com/ukrbublik/react-awesome-query-builder) |
| **Stars** | 2.3k |
| **License** | MIT |
| **Latest** | v6.6.15 (May 2025) |

**Key features:**
- Supports Bootstrap, Ant Design, MUI, Fluent UI
- **Export formats**: SQL, MongoDB, JsonLogic, ElasticSearch
- **Import from**: JsonLogic, SpEL, SQL
- Field types: string, number, bool, date/time, select, custom
- Aggregation support ("COUNT OF users WHERE role == 'Manager' > 5")
- Field-to-field comparison operators
- Drag-n-drop reordering
- SSR support

**Context for this project:** The warehouse app uses AdminLTE (Bootstrap-based). There's a `@react-awesome-query-builder/bootstrap` package that uses reactstrap. However, this would require embedding React inside a Jinja2/AdminLTE template — doable but adds complexity.

### Option B: React-Query-Builder

| Detail | Value |
|--------|-------|
| **GitHub** | [react-querybuilder/react-querybuilder](https://github.com/react-querybuilder/react-querybuilder) |
| **Stars** | 1.7k |
| **License** | MIT |
| **Latest** | v8.16.2 (May 2026) |

**Key features:**
- Lightweight, highly configurable
- UI integrations: Ant Design, Bootstrap, Bulma, Chakra UI, Fluent UI, Mantine, MUI, PrimeReact
- Drag & Drop via `@react-querybuilder/dnd`
- TypeScript
- Good docs at [react-querybuilder.js.org](https://react-querybuilder.js.org)

Same React-embedding consideration as above.

### Option C: jQuery QueryBuilder

| Detail | Value |
|--------|-------|
| **GitHub** | [mistic100/jQuery-QueryBuilder](https://github.com/mistic100/jQuery-QueryBuilder) |
| **Stars** | 2.2k |
| **License** | MIT |
| **Latest** | v2.7.0 |

**Key features:**
- Pure jQuery — no React/Vue dependency
- SQL WHERE clause export built-in
- Highly configurable filters, operators, rules, groups
- Well-established (10+ years)
- CDN-available

**Best fit for this project:** Since the warehouse app already uses jQuery + AdminLTE + Bootstrap + DataTables, adding jQuery QueryBuilder is the **most natural fit** — no new framework to bundle, consistent with existing tech stack.

### Recommendation: **jQuery QueryBuilder** (lightest integration) or **embed React-Awesome-Query-Builder** (richer UI)

---

## 4. Flask Integration Patterns

### Schema Introspection (for field listing)

Use SQLAlchemy Core `Table` reflection to introspect all user-facing tables:

```python
from sqlalchemy import MetaData, Table, create_engine

engine = create_engine(DB_URI)
metadata = MetaData()
metadata.reflect(engine)

# Exclude system/internal tables
EXCLUDED_TABLES = {'alembic_version', 'roles', 'users', 'role_permissions', 'permissions'}

def get_queryable_tables():
    """Return list of tables user can query."""
    return [t for t in metadata.tables.keys() if t not in EXCLUDED_TABLES]

def get_table_columns(table_name):
    """Return columns with type info for a given table."""
    table = Table(table_name, metadata, autoload_with=engine)
    return [{
        'name': col.name,
        'type': str(col.type),
        'is_pk': col.primary_key,
        'is_fk': bool(col.foreign_keys),
        'nullable': col.nullable,
    } for col in table.columns]
```

### Dynamic SQL Execution

```python
from pypika import Query, Table

def execute_query(engine, table_name, fields, filters_dict):
    """Build and execute a SELECT query from frontend params."""
    table = Table(table_name)
    q = Query.from_(table).select(*fields)
    
    for field, op, value in filters_dict:
        q = q.where(getattr(table, field) == value)  # simplified
    
    sql = q.get_sql()
    return engine.execute(sql).fetchall()
```

### SavedQuery Model

```python
class SavedQuery(db.Model):
    __tablename__ = 'saved_queries'
    id = Column(Integer, primary_key=True)
    name = Column(String(200), nullable=False)
    description = Column(String(500))
    
    # Query definition as JSON
    # Stores: table, fields, filters, joins, sort, raw_sql (if toggle used)
    query_json = Column(JSON, nullable=False)
    
    # Parameter definitions extracted from {{var}} placeholders
    parameters_json = Column(JSON, default=[])
    
    created_by = Column(Integer, ForeignKey('users.id'), nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    # Link to user
    creator = relationship('User', backref='saved_queries')
```

### Parameter Placeholder Pattern

```python
import re

def extract_parameters(query_json):
    """Find {{var}} placeholders in filter values and return parameter definitions."""
    text = json.dumps(query_json)
    matches = re.findall(r'\{\{(\w+)\}\}', text)
    return [
        {
            'name': m,
            'label': m.replace('_', ' ').title(),
            'type': 'text',  # default; could be smarter by looking at field types
            'required': True,
        }
        for m in set(matches)
    ]

def substitute_parameters(query_json, param_values):
    """Replace {{var}} in query JSON with user-provided values."""
    text = json.dumps(query_json)
    for key, val in param_values.items():
        text = text.replace('{{' + key + '}}', str(val))
    return json.loads(text)
```

### DataTables Server-Side Processing (for results grid)

Since the app already uses DataTables, the results grid can reuse the same pattern:
- Submit query definition from frontend → Flask endpoint builds + executes SQL → returns JSON matching DataTables server-side protocol
- Allows pagination, search, sorting on the results

```python
# Pseudo-endpoint
@app.route('/api/query/run', methods=['POST'])
def run_query():
    query_def = request.json  # table, fields, filters, params
    page = request.args.get('page', 1, type=int)
    per_page = request.args.get('length', 50, type=int)
    
    # 1. Extract and substitute parameters
    query_def = substitute_parameters(query_def, query_def.get('values', {}))
    
    # 2. Build SQL with PyPika
    table = Table(query_def['table'])
    fields = [getattr(table, f) for f in query_def['fields']]
    q = Query.from_(table).select(*fields).limit(per_page).offset((page-1)*per_page)
    
    # 3. Execute with SQLAlchemy
    result = db.session.execute(q.get_sql()).fetchall()
    
    # 4. Return DataTables JSON
    return jsonify({
        'data': [dict(r._mapping) for r in result],
        'recordsTotal': total_count,
        'recordsFiltered': total_count,
    })
```

---

## 5. Implementation Strategy (Proposed)

### Phase 1: Core Query Builder

| Step | What | Tech |
|------|------|------|
| 1 | Add `pip install pypika` | Backend dep |
| 2 | `SavedQuery` model + migration | Alembic |
| 3 | Schema introspection endpoint: `/api/query/schema` → returns all tables + columns with types | Flask + SQLAlchemy Core reflect |
| 4 | Query page: `/query` → Jinja2 page with a simple field picker + filter UI | AdminLTE template |
| 5 | Run endpoint: `/api/query/run` → builds SQL with PyPika, executes, returns DataTables JSON | Flask + PyPika |
| 6 | Results grid: render results in DataTable with pagination | DataTables.js |
| 7 | CSV export button on results | Server-side CSV stream |
| 8 | Save/load queries CRUD | Flask endpoints + SavedQuery model |
| 9 | Parameter placeholder modal | JS modal before query execution |
| 10 | Raw SQL toggle | ACE Editor or CodeMirror in a modal |

### Phase 2: Dashboard Dashlets

- Saved queries become data sources for dashboard widgets
- Chart rendering with Chart.js (already in AdminLTE)
- Auto-refresh on configurable interval

---

## 6. Design Decisions (Grilled)

| Question | Decision |
|----------|----------|
| **FK relationships** | Wizard mode: auto-detect & auto-join. Pro (raw SQL) mode: manual JOINs. |
| **Permissions** | Binary (`query:run`) with an exclude list for sensitive tables (future). |
| **Raw SQL sandboxing** | Block DELETE only. SELECT and UPDATE allowed (mass changes). |
| **Default sort** | No default sort — user sorts via DataTables column headers. |
| **Row limits** | User-configurable per query (default 5,000), with a server hard cap (e.g., 100,000). |
| **Export formats (Phase 1)** | CSV + Print only (via `window.print()`). No Copy/Excel. |

---

## 7. Summary of Dependencies

| Package | Purpose | License |
|---------|---------|---------|
| `pypika` | Python SQL builder | Apache-2.0 |
| `jQuery-QueryBuilder` (CDN) | Frontend visual filter builder | MIT |
| `ace-builds` or `codemirror` (CDN) | Raw SQL editor | MIT/BSD |
| DataTables Buttons extension | Additional export formats | (already using DataTables) |

No additional Python dependencies beyond `pypika` — all frontend libraries via CDN.
