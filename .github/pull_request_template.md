## What

<!-- One paragraph. Link the feature spec and rule IDs covered. -->

Spec: plans/warehouse2-erp-core/features/
Rules: 

## Why

## Tests

<!-- Gates run locally: backend lint/mypy/pytest chunks, frontend
     lint/tsc/build, migration from empty. Rule-ID tests added. -->

- [ ] Backend gates pass
- [ ] Frontend gates pass
- [ ] Migration reversible, tested from empty (or N/A)
- [ ] Rule-ID tests added/updated

## Agent disclosure

<!-- Tool + model if AI-assisted, skills loaded. "None" if hand-written. -->

## Checklist

- [ ] One feature/slice only; no drive-by refactors
- [ ] No float money; Decimal throughout
- [ ] New write paths have permission scope + audit
- [ ] Docs/spec updated, no duplicated detail
