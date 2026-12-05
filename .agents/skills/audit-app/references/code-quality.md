# Code Quality Checklist

Use this for bugs, performance, reliability, maintainability, and technical debt. Tie every concern to a concrete code path or measurement.

## Baseline

- Read the entry points, routing, state layer, data layer, and shared utilities before judging individual files.
- Read the README and `AGENTS.md` for intended behavior and conventions.
- Find the test, lint, typecheck, and build commands in the manifest. Prefer documented scripts.
- Run checks without auto-fix flags. Do not rewrite the project just to make a build pass.
- Note the language/runtime versions and any version mismatches.
- Identify what is generated, vendored, or third-party; do not “fix” generated code.

## Correctness and bugs

- Null/undefined access, missing optional chaining, unchecked API responses, empty arrays/strings.
- Off-by-one errors, boundary conditions, and incorrect loop termination.
- Boolean logic errors, inverted conditions, and missing `return`s.
- Error handling: swallowed errors, empty catch blocks, unhandled rejections, missing retries/fallbacks.
- Validation gaps on both client and server.
- User input used as a key, selector, file path, or query without validation.
- Duplicate submissions, double clicks, repeated timers, and re-entrant handlers.
- Focus loss, stale DOM references, and state updates after unmount/navigation.
- Race conditions between fetches, saves, and renders.
- Partial failures: one request fails but the UI acts as if everything succeeded.
- Navigation and browser history edge cases: back, forward, refresh, deep link, dialog open state.
- Drag-and-drop edge cases: same-item drop, drop outside, keyboard/touch fallback, order persistence.
- Date-only values compared to timestamps; month/year boundaries; leap years; DST; timezones.

## State and data

- Single source of truth; duplicated state that can drift.
- Derived state stored instead of computed, or computed inconsistently.
- Stale closures and effects with missing dependencies.
- Context/store updates that overwrite concurrent changes.
- Optimistic updates without rollback.
- Cache invalidation and stale data after mutations.
- Pagination, filtering, and sorting applied inconsistently.
- ID generation collisions and unstable keys in lists.
- Storage: corruption, quota errors, unavailable storage, schema migrations, versioning.
- Offline/local-first: conflicts, merge rules, clock skew, device loss.
- Large objects serialized unnecessarily; sensitive data persisted.

## Async and lifecycle

- Unhandled promise rejections and missing `await`.
- Sequential awaits that could run in parallel, or parallel writes that should be serialized.
- Missing cancellation for fetches, timeouts, and subscriptions.
- Intervals and timers not cleared.
- Event listeners not removed; detached DOM retained.
- Subscriptions, observers, and workers not closed.
- Memory growth from caches, maps, or global arrays.
- Loading states that can get stuck; error states that cannot recover.

## DOM, events, and rendering

- Rebuilding large DOM trees on every keystroke or tiny state change.
- `innerHTML` re-renders that destroy focus, selection, or scroll position.
- Event delegation missing on dynamic content.
- Direct DOM queries in hot paths; repeated `querySelector` calls.
- Layout reads (`getBoundingClientRect`, `offsetHeight`) interleaved with writes.
- Missing `min-width: 0` on flex/grid children that should truncate.
- CSS that depends on brittle nth-child or DOM order.
- Inline styles that bypass the design system.
- Focus management after renders, dialogs, and route changes.

## Performance

- Bundle size and unused dependencies.
- Render-blocking CSS/JS, large fonts, and above-the-fold images.
- Missing image dimensions, lazy loading, responsive sources, or compression.
- Missing caching headers or hashed assets.
- N+1 queries and missing indexes.
- Query plans for slow reads; unbounded queries; missing pagination.
- Fetch waterfalls and sequential network calls.
- Expensive work in render, loops, or event handlers.
- Unnecessary re-renders or recomputation; missing memoization where it matters.
- Large lists without virtualization or `content-visibility`.
- Memory leaks, growing caches, and retained event handlers.
- Long tasks blocking input; unthrottled scroll/resize/input handlers.
- Mobile CPU/network behavior, not just desktop.

Measure before claiming a performance issue. Use a bundle report, query count, browser trace, Lighthouse, or before/after timing. State the measurement.

## Reliability and resilience

- Network failures, timeouts, offline behavior, and retry storms.
- API contract changes and missing response validation.
- Partial data: missing fields, nulls, unexpected types.
- Rate limits and backoff.
- Storage limits and migrations.
- Concurrency: multiple tabs, multiple users, stale writes.
- Permissions: UI offers actions the server rejects.
- Internationalization and long text.
- Security-adjacent error handling: don't leak internals.

## Maintainability and technical debt

- Duplication that will drift; repeated business rules.
- Dead code, unused exports, unused dependencies, commented-out blocks.
- Magic numbers, strings, and status values without a shared constant.
- Inconsistent naming, casing, file layout, or patterns.
- Overly large files/functions; mixed responsibilities.
- Weak typing, `any`, unchecked casts, ignored compiler errors.
- Brittle selectors and tests coupled to implementation details.
- Configuration duplicated across environments.
- TODOs/FIXMEs that hide unfinished work; note them only when they affect behavior.
- Missing docs for non-obvious invariants, migrations, and operational steps.
- Error messages that hide the cause from developers.
- Logging that is either absent or noisy.

## Tests

- Do the tests assert behavior or just snapshots/implementation?
- Are critical flows covered: auth, create/update/delete, permissions, payments, import/export?
- Are edge cases covered: empty, error, loading, boundaries, long content?
- Are tests deterministic? Look for sleeps, real network, shared state, order dependence.
- Are tests run in CI? Do they pass locally?
- Is coverage measured? Do not claim a percentage without a report.
- For bug fixes, the right test reproduces the bug first.

## Accessibility in code

- Semantic elements before ARIA.
- Labels tied to controls; names for icon-only buttons.
- Focus order, focus trap, focus restoration.
- Live regions for async updates.
- Reduced motion and keyboard alternatives for gestures.
- Images with alt text; decorative media hidden.
- Color contrast and non-color cues.
- Touch target sizes and zoom support.

## Useful commands

Adapt to the project; prefer existing scripts:

```sh
# Inspect scripts and dependencies
cat package.json
python -c "import pathlib; print(pathlib.Path('pyproject.toml').read_text())"

# Run existing checks (no auto-fix)
npm run lint
npm run typecheck
npm test
npm run build

# Static smells
rg -n "TODO|FIXME|HACK|XXX|@ts-ignore|eslint-disable|console\.(log|debug)"
rg -n "innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function"
```

Do not run commands that modify source or install packages.

## False positives to avoid

- A large file is not automatically bad; judge cohesion and change risk.
- A dependency is not a vulnerability merely because it is old; verify the advisory and reachable path.
- A micro-optimization without measurement is not a finding.
- Generated code, vendored code, and framework internals are usually out of scope.
- A lint warning is not a bug unless it reflects real behavior.
- A missing abstraction is not debt if the duplication is stable and small.
- Report code quality issues that affect users, security, reliability, or maintenance cost.
