---
name: audit-app
description: Audit a web, mobile, or full-stack application for security vulnerabilities, code-quality problems (performance, bugs, technical debt), and UI/UX gaps such as missing pages, dead links, broken flows, accessibility, and responsiveness. Use when asked to audit, review, QA, harden, or assess an app or codebase. Produces prioritized file:line findings with evidence and fixes; read-only unless the user also asks for fixes.
---

# Audit App

Audit the application the user points you at. Produce a prioritized, evidence-based report. Do not modify code unless the user also asks for fixes.

## Non-negotiables

- Stay inside the authorized scope. Do not test production or third-party systems, use real customer data, brute force, run denial-of-service tests, exfiltrate data, or use destructive payloads. If the target is production or contains real user data, stop and confirm scope.
- Do not install, upgrade, or remove dependencies. Do not run `npm audit fix`, `pip install`, or similar commands that change the project.
- Do not run unknown repository scripts, binaries, or shell files. Run only documented project commands that are safe and local.
- Never print secrets, tokens, passwords, private keys, or full personal data. Redact values, e.g. `API_KEY=***`.
- Do not fabricate vulnerabilities or claim a check passed without evidence. Mark each finding `Confirmed`, `Likely`, or `Suspected`.
- Keep it read-only by default. Audit first; fix only when the user asks for fixes.
- If no target or scope is given, ask for the path/URL and which areas matter most.

## Workflow

### 1. Establish scope

- Identify the project root, app type, entry points, and how it runs.
- Read `README`, `AGENTS.md`, deployment docs, `.env.example`, and the router/entry files.
- Find manifests: `package.json`, `pyproject.toml`, `requirements*.txt`, `go.mod`, `Cargo.toml`, `composer.json`, `*.csproj`, `Gemfile`, `pubspec.yaml`, `Podfile`, etc.
- Note scripts for test, lint, typecheck, build, and audit. Prefer existing scripts over ad-hoc commands.
- Decide what you can actually verify: source only, running app, API, database, mobile build, deploy config.
- State the scope and exclusions before the findings.

### 2. Read the checklists

Read all three for a full audit, or the relevant one for a targeted review:

- `references/security.md`
- `references/code-quality.md`
- `references/uiux.md`

### 3. Run safe baseline checks

- Repository: read-only commands such as listing files, `git --no-pager status`, `git --no-pager log`, and `git grep`.
- Tests and quality: run the documented lint, typecheck, test, and build commands without auto-fix flags. If a command fails for setup reasons, report that; do not rewrite the project to make it run.
- Dependencies: if a local audit tool is already installed, use it read-only (`npm audit --omit=dev`, `pip-audit`, `cargo audit`, `govulncheck`, `composer audit`). Do not install tools.
- App: if there is a documented local dev command, run it on localhost only and stop it when finished. Never expose it publicly.
- Browser: if browser tools are available, use them to inspect console errors, failed requests, links, forms, keyboard flow, and responsive layouts.

### 4. Security pass

Use `references/security.md`. Focus on what the app actually exposes:

- Secrets in source, env files, client bundles, git history, and example configs.
- Injection and output encoding: SQL/NoSQL, command, template, LDAP, XSS, unsafe HTML sinks, `eval`, `postMessage`, deserialization.
- Authentication and authorization: server-side checks, IDOR, privilege escalation, password reset, MFA, account enumeration.
- Sessions and transport: cookie flags, token storage, CSRF, CORS, HTTPS, security headers, CSP.
- Input handling: validation, file uploads, path traversal, SSRF, open redirects, rate limits.
- Data protection: PII in logs, error leakage, debug/admin endpoints, backups, default credentials.
- Dependencies and supply chain: known vulnerable versions, lockfiles, unused packages, suspicious install scripts.
- Client-side specific: `innerHTML`, `dangerouslySetInnerHTML`, `v-html`, `eval`, `document.write`, storage of secrets, third-party scripts.

Prefer static evidence and safe local reproduction. Do not exploit beyond the minimum needed to prove impact.

### 5. Code-quality pass

Use `references/code-quality.md`. Review both correctness and maintainability:

- Bugs: null/undefined paths, bounds, validation, async errors, race conditions, stale state, leaked listeners/timers, cleanup, duplicate submissions.
- Data and state: persistence corruption/quota, schema drift, ID collisions, inconsistent source of truth, cache invalidation.
- Dates and time: timezone, DST, locale, date-only vs timestamp, month/day boundaries.
- Performance: bundle size, render-blocking assets, large images, unnecessary re-renders, layout thrash, N+1 queries, waterfalls, missing caching/lazy loading, unbounded lists, memory growth.
- Technical debt: duplication, dead code, unused dependencies, magic values, brittle selectors, inconsistent patterns, weak typing, missing tests, TODOs that hide unfinished work.
- Tests: existing coverage and gaps, flaky tests, whether the tests actually assert behavior.

Measure before claiming a performance problem. Cite the code path, query count, bundle report, or browser trace.

### 6. UI/UX pass

Use `references/uiux.md`. Inventory and test the real interface:

- Pages and routes: every nav item, link, button, tab, and menu item has a destination or action.
- Dead links: `href="#"`, empty links, placeholder URLs, 404s, links to removed pages, buttons with no handler, forms with no submit path.
- States: loading, empty, error, success, offline, long content, large lists, no results.
- Forms: labels, input types, validation, inline errors, focus on error, autocomplete, unsaved changes, destructive confirmations.
- Accessibility: keyboard reach, focus order, focus trap/restore, visible focus, headings, labels, alt text, ARIA names, contrast, reduced motion, zoom, touch targets.
- Responsive: test at 320, 390, 768, 1024, and 1440px; check overflow, sticky headers, mobile nav, safe areas, truncation.
- Copy: clear actions, consistent vocabulary, errors that say how to fix the problem, no fake or unfinished text.

If browser tools are available, test the flows instead of only reading code.

### 7. Verify and rank

- Reproduce or trace every finding before reporting it.
- Remove duplicates and false positives.
- Rank by severity and confidence.
- Keep security findings separate from code quality and UX.
- Note checks you could not perform.

Severity:

- `Critical`: actively exploitable with major impact (auth bypass, RCE, data breach, destructive data loss) or a core flow completely broken.
- `High`: likely exploitable, sensitive data exposed, or a primary user flow broken.
- `Medium`: meaningful risk or UX/performance friction with limited impact.
- `Low`: hardening, minor bug, or polish.
- `Info`: observation or improvement, not a defect.

Confidence:

- `Confirmed`: reproduced, traced through code, or directly observed.
- `Likely`: strong evidence, not fully exercised.
- `Suspected`: needs verification; state what would confirm it.

### 8. Report

Store a report in docs/audit/[todays date].md
Use this structure:

```markdown
# Audit: <app name>

**Scope:** <paths, running app/URL, app type>
**Verdict:** <one or two sentences on overall risk>

## Summary

| # | Severity | Confidence | Area | Location | Finding |
|---|----------|------------|------|----------|---------|
| 1 | High | Confirmed | Security | path:line | ... |

## Security

### [High] <finding>
- Location: `path:line`
- Evidence: <what you saw, minimal snippet, request, or reproduction>
- Impact: <what an attacker or user experiences>
- Fix: <specific remediation>
- Confidence: Confirmed / Likely / Suspected

## Code quality

...

## UI/UX

...

## Checks performed
- <commands, routes, viewports, flows>

## Not verified / out of scope
- <what you could not test and why>

## Quick wins
- <low-effort, high-value fixes>

## Suggested next steps
- <larger work, tests, monitoring, review>
```

Rules for the report:

- Put the most severe, confirmed issues first.
- Use `path:line` for every code finding.
- Include minimal evidence; do not paste large files or full secrets.
- Explain impact in plain language, then give a concrete fix.
- Separate security, code quality, and UI/UX sections.
- If a category has no findings, say so and list what was checked.
- Do not pad the report with generic advice. Every item must tie to this app.
- If the user asked only for a quick review, still report Critical/High findings; compress the rest.

## When the user asks for fixes

1. Fix confirmed Critical and High issues first, then Medium.
2. Keep changes minimal and consistent with the project.
3. Add or update tests for each behavioral fix where the project has a test setup.
4. Re-run lint, typecheck, tests, and build.
5. Re-test the affected flow in the browser when possible.
6. Report what changed, what was verified, and what remains.

## App-type quick checks

- Static/vanilla web: DOM XSS sinks, storage, external scripts, form handling, CSP, dead links, keyboard access.
- SPA/SSR (React, Vue, Svelte, Next, Nuxt): route guards, client-exposed env vars, unsafe HTML, hydration errors, bundle size, auth on server routes, error boundaries.
- API/backend: server-side authorization, input validation, parameterized queries, rate limits, CORS, headers, error leakage, background jobs.
- Mobile: deep links, secure storage, WebView settings, permissions, certificate handling, offline data.
- Local-first/offline: storage corruption, quota, migration, sync conflicts, device loss, secret storage.

## Before you finish

- Every finding has a location and evidence.
- No secret or personal data appears in the report.
- No code was changed unless the user asked.
- The summary matches the detailed findings.
- The report states what was not checked.
