# Security Checklist

Use this for the security portion of an audit. Stay within authorized scope. Prefer source evidence and safe local reproduction. Never run destructive payloads, brute force, DoS tests, or data-exfiltration attempts.

## Secrets and credentials

- Search source, configs, tests, fixtures, and docs for API keys, tokens, passwords, private keys, connection strings, and webhook secrets.
- Check `.env` files, `.env.example`, build output, client bundles, mobile assets, and git history.
- Check for hard-coded admin credentials, demo accounts, seeded users, and default passwords.
- Check whether secrets are exposed to the client via `NEXT_PUBLIC_*`, `VITE_*`, `REACT_APP_*`, inline scripts, source maps, or serialized state.
- Check whether secrets are logged, returned in errors, or included in analytics.
- Redact values in the report. Say where the secret is and how to rotate it.

Useful searches (adapt to the stack):

```sh
rg -n --hidden -g '!node_modules' -g '!.git' -e '(api[_-]?key|secret|token|password|passwd|private[_-]?key|BEGIN (RSA|OPENSSH|EC) PRIVATE KEY)'
rg -n --hidden -g '!node_modules' -g '!.git' -e '(NEXT_PUBLIC_|VITE_|REACT_APP_|PUBLIC_)'
git --no-pager log --all -p -- '*.env*' '*.pem' '*.key'
```

## Dependencies and supply chain

- Check lockfiles exist and are committed.
- Check for known vulnerabilities with an already-installed tool: `npm audit --omit=dev`, `pip-audit`, `cargo audit`, `govulncheck`, `composer audit`.
- Check for abandoned or typosquatted packages, wildcard versions, unpinned installs, and install scripts.
- Check for packages that are imported but unused, or used but not declared.
- Check for third-party scripts, widgets, analytics, and CDNs without integrity or CSP controls.
- Do not run `npm audit fix`, install packages, or upgrade versions during an audit.

## Injection and output encoding

- SQL/NoSQL: string-built queries, unsafe `where` fragments, unvalidated sort/column names, raw queries.
- Command injection: shell execution with user input, `exec`/`spawn` with concatenated strings, unsafe file paths.
- Template injection: user input rendered into server templates or client template compilers.
- XSS: unescaped HTML sinks. Search for `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `dangerouslySetInnerHTML`, `v-html`, `{@html}`, `eval`, `new Function`, and `setTimeout(string)`.
- Check that user content is escaped for the right context (HTML, attribute, URL, JS, CSS) and that rich text is sanitized with an allowlist.
- Check URL handling: `javascript:` links, `data:` URLs, open redirects, and unvalidated `next`/`returnTo` parameters.
- Check client-side rendering of API data and URL parameters.
- Check `postMessage` handlers for origin checks and schema validation.
- Check deserialization of untrusted data and unsafe YAML/XML/pickle/object parsing.

## Authentication and authorization

- Verify auth is enforced on the server, not only in the UI or router.
- Check every API route, server action, background job, and admin endpoint for authentication and role checks.
- Test for IDOR: can user A read or modify user B's resource by changing an ID?
- Check tenant isolation, workspace/project membership, and ownership checks.
- Check password reset, email verification, invite flows, and token expiry.
- Check account enumeration through login, signup, and reset responses.
- Check MFA bypass, session fixation, and privilege escalation paths.
- Check default roles and failure behavior: deny by default.

## Sessions, cookies, and tokens

- Cookies: `HttpOnly`, `Secure`, `SameSite`, scoped `Path`/`Domain`, sensible expiry.
- Sessions: rotate on login, invalidate on logout and password change, server-side revocation.
- Tokens: short-lived access tokens, refresh rotation, revocation, no secrets in localStorage when an HttpOnly cookie is appropriate.
- JWT: verify signature and algorithm, reject `none`, check issuer/audience/expiry, avoid trusting client claims.
- Check token leakage in URLs, logs, referrers, and error pages.

## CSRF, CORS, and browser boundaries

- State-changing requests need CSRF protection when cookies are used: SameSite, anti-CSRF tokens, or origin checks.
- CORS: do not allow `*` with credentials; validate origins against an allowlist; avoid reflecting arbitrary origins.
- Check `Access-Control-Allow-Origin`, `Access-Control-Allow-Credentials`, and preflight handling.
- Check clickjacking protections: `X-Frame-Options` or CSP `frame-ancestors`.
- Check cross-window messaging and opener relationships.

## Input validation and file handling

- Validate on the server and client; client-only validation is not a security control.
- Check type, length, range, format, encoding, and allowlists.
- File uploads: validate content type and extension, limit size, randomize names, store outside the web root or in object storage, scan when appropriate, prevent path traversal.
- Check image processing, archive extraction, and PDF generation for zip-slip and resource exhaustion.
- Check pagination and sorting parameters for injection and unbounded queries.

## SSRF, redirects, and outbound requests

- Check user-supplied URLs used by the server.
- Use an allowlist, block private/link-local/metadata ranges, and disable redirects where appropriate.
- Check webhook URLs, image fetchers, link previews, and importers.
- Check open redirects after login/logout and in URL shorteners.

## Data protection and transport

- Check HTTPS enforcement, HSTS, and mixed content.
- Check PII exposure in APIs, logs, analytics, errors, and client storage.
- Check encryption at rest for sensitive data and secrets management for keys.
- Check backups and exports for access control.
- Check retention and deletion behavior.
- Check debug modes, stack traces, source maps, and admin tools in production.

## HTTP security headers

Check for:

- `Content-Security-Policy` with a strict `default-src`, `script-src`, `object-src 'none'`, `base-uri 'self'`, and `frame-ancestors`.
- `Strict-Transport-Security`.
- `X-Content-Type-Options: nosniff`.
- `Referrer-Policy`.
- `Permissions-Policy`.
- `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy` when relevant.
- No `unsafe-inline`/`unsafe-eval` in CSP unless justified and compensating controls exist.

## Client-side specifics

- Secrets in frontend bundles are public.
- `localStorage`/`sessionStorage` can hold tokens and PII; check XSS impact and retention.
- Third-party scripts can read page data; review them.
- Service workers can cache sensitive responses; check scope and cache rules.
- Check deep links and URL parameters for injection into the DOM.
- Check browser extension messaging and native bridges.

## API and backend specifics

- Enforce authorization on every object access, not just route access.
- Use parameterized queries and ORM bindings.
- Check mass assignment and over-posting.
- Check rate limits and lockouts for login, reset, search, upload, and expensive endpoints.
- Check request size limits and timeouts.
- Check error responses for stack traces, SQL, file paths, and internal hostnames.
- Check background jobs and queues for untrusted input and privilege boundaries.
- Check CORS, webhook signature verification, and replay protection.

## Infrastructure and configuration

- Check `.gitignore` for env files, keys, databases, uploads, and build artifacts.
- Check Dockerfiles and CI for secrets, root users, exposed ports, and unpinned images.
- Check cloud storage permissions, database exposure, and admin panels.
- Check debug flags, verbose logging, and public source maps.
- Check default credentials and sample data.

## Mobile specifics

- Check secure storage for tokens (Keychain/Keystore, not plain preferences).
- Check deep link validation and intent handling.
- Check WebView settings: JavaScript, file access, universal access, mixed content.
- Check certificate pinning/validation where appropriate.
- Check permissions and data shared with third parties.
- Check exported activities/components and backup settings.

## Logging and error handling

- Do not log secrets, tokens, passwords, full request bodies, or PII.
- Check log injection and unescaped log fields.
- Check error responses for internal details.
- Check alerting for auth failures, privilege changes, and unusual exports.

## Verification and false positives

- A dangerous API is not automatically exploitable; trace whether untrusted input reaches it.
- A dependency advisory matters only if the vulnerable code path is used and reachable.
- A missing header is not automatically a vulnerability; explain the concrete impact.
- A client-side role check is not authorization; check the server.
- A secret in a test fixture may be fake; verify before reporting. Never print it.
- If you cannot verify impact, mark the finding `Suspected` and state what would confirm it.

## Safe proof guidelines

- Use local test data and a disposable account.
- Stop at the first sign of impact; do not dump data.
- Do not modify or delete real records.
- Do not run automated scanners against third-party or production systems without permission.
- Redact evidence in the report.
