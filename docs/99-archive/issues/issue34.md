# Issue 34: Schema Summary Is Hardcoded — Drifts Silent When Models Change

**Severity:** 🟢 Low
**Reported:** 2026-06-18
**Resolved:** 2026-06-18
**Component:** AI Chatbot / Schema

---

**STATUS: ✅ FIXED**

Replaced hardcoded schema string with auto-generation from SQLAlchemy `inspect()`. Filters to chatbot-relevant tables. Business rules kept manual. Static fallback if DB unavailable.

---

## Description

`app/chat/schema.py` `build_schema_summary()` returns a hand-maintained string literal describing the database schema. This covers all tables, columns, types, enums, and relationships. When `app/models.py` changes (new columns, new tables, modified enums, renamed fields), the schema summary drifts silently — the LLM operates with stale metadata.

This has already happened implicitly during development: the schema string was last updated manually and may not reflect the current model state.

## Impact

- LLM may reference columns that no longer exist or miss new ones
- Enum values in the schema may be incomplete (e.g. if new statuses are added)
- New tables are invisible to the LLM until the schema string is manually updated
- No compile-time or runtime error — just incorrect LLM behavior

## Recommended Fix

Auto-generate the schema summary from SQLAlchemy model metadata:

```python
from app.models import db
from sqlalchemy import inspect

def build_schema_summary() -> str:
    """Auto-generate schema summary from SQLAlchemy models."""
    inspector = inspect(db.engine)
    lines = ["DATABASE SCHEMA SUMMARY", "=======================", ""]

    for table_name in sorted(inspector.get_table_names()):
        columns = inspector.get_columns(table_name)
        fks = inspector.get_foreign_keys(table_name)
        pk = inspector.get_pk_constraint(table_name)

        lines.append(f"## {table_name}")
        for col in columns:
            parts = [col['name']]
            parts.append(str(col['type']))
            if col['name'] in pk.get('constrained_columns', []):
                parts.append('PK')
            # Check FKs
            for fk in fks:
                if col['name'] in fk['constrained_columns']:
                    parts.append(f"FK->{fk['referred_table']}")
            if not col.get('nullable', True):
                parts.append('NOT NULL')
            lines.append(f"- {', '.join(parts)}")
        lines.append("")

    # Add key business rules (keep these manual — they're domain knowledge)
    lines.append("KEY BUSINESS RULES:")
    lines.append("- Stock available = quantity_on_hand - quantity_allocated")
    # ... etc
    return "\n".join(lines)
```

**Trade-off:** Auto-generation is always accurate but may produce verbose output. Consider a hybrid approach: auto-generate table/column metadata, but keep the business rules and enum documentation manual.

## Verification

1. Add a new column to any model in `app/models.py`
2. Restart the server
3. Send a chat message — the LLM should be aware of the new column
4. Check the system prompt in server logs (if debug logging is enabled)
