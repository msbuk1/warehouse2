# Feature 03 — Identity, Permissions and Approvals

**Depends on:** 01, 02
**Goal:** Make every route deny-by-default, enforce segregation of duties, support MFA and re-authentication, and record approvals as their own aggregate rather than a status.

**Rules:** X-13…X-18, X-26
**Gates:** DEC-20 (multiple roles/permission grants and segregation of duties). DEC-26/27 are recorded in `CONTEXT.md`.

## Requirements

- Users have a unique login, hashed password, active flag and optional location scope. Permissions are atomic (`stock:post`, `sales:invoice:issue`, `accounting:period:close`, `partners:banking:view`, etc.). Roles are bundles of permissions; a user may hold several roles or explicit grants. Effective permissions are the union, checked on every request.
- Implement segregation of duties: creating, approving, posting and paying are separate permissions. A user cannot both create and approve the same high-value document unless an administrator grants both explicitly and the action is audited.
- Sessions are server-side, `HttpOnly`, `SameSite` and time-limited. Implement idle and absolute timeouts. Privileged actions require re-authentication. MFA (TOTP) is required for administrator and finance roles and can be enrolled/reset by an administrator.
- Break-glass access is an explicit, time-bound role with a reason. It is audited, visible in the UI and expires automatically. There is no implicit god mode.
- Approval is a separate record: document type, document id, status (`PENDING`, `APPROVED`, `REJECTED`), requested by, decided by, timestamp, threshold, reason and value. It is not a document status and not a boolean. Approval applies only to purchase/sales order confirmation, planned PO release and stock count approval.
- Approval thresholds are configuration per document type. The policy is read by the order, planned PO and count use cases; the approval aggregate does not decide the business rule itself.
- Every route declares a permission scope. Public routes are an explicit allow-list (`/health`, `/ready`, OpenAPI/docs in local only). Unauthenticated is `401`; missing permission is `403`.
- Bank details and other sensitive fields are permission-gated; reading requires `partners:banking:view`, changing requires `partners:banking:edit`. Both are audited.
- UI: sign-in, MFA challenge, session-expired screen, user list/form, role/permission editor, approval inbox and an audit view for privileged actions.
- **Amendment (post-build).** `AppUser.email`: nullable, unique case-insensitive, format-validated; used for alerts/notifications only (X-34) — login remains the identifier.

## Technical Implementation Steps

1. Create `backend/app/domains/identity/` with models, schemas, services and routes.
2. Add tables: `app_user`, `role`, `permission`, `role_permission`, `user_role`, `user_session`, `mfa_credential`, `approval`, `approval_threshold`. Add the user theme preference columns required by `DESIGN.md`.
3. Add `backend/app/core/security.py` for password hashing, session tokens, TOTP and the `require_permission` dependency. Add the re-authentication dependency for privileged commands.
4. Add endpoints under `/api/v1/auth` and `/api/v1/admin`: login, logout, MFA enrol/verify, users, roles, permissions, approval thresholds, approvals. Add `GET /api/v1/audit` with permission gating.
5. Seed the initial administrator and the permission catalogue through a versioned seed script, not a hard-coded migration insert. Record the seed in the README.
6. Add tests: every route has a scope; `401` vs `403`; SOD conflict; session idle/absolute timeout; MFA required for admin/finance; re-authentication required; break-glass expiry and audit; approval is a record, not a status.
7. Add frontend routes and screens from the requirements. Use the generated client.
8. Amendment (post-build): Alembic migration adds nullable `email` to `app_user` with case-insensitive uniqueness and format validation; add the user-form field.

## Acceptance Criteria

- [x] A route without a declared scope fails a test; public routes are allow-listed.
- [x] An unauthenticated request returns `401`; an authenticated request without the scope returns `403`.
- [x] A user with conflicting create/approve duties is blocked unless both permissions are granted explicitly and the action is audited.
- [x] Idle and absolute session timeouts are enforced; privileged actions require re-authentication.
- [x] Admin and finance users cannot sign in without MFA.
- [x] Break-glass access requires a reason, expires, and appears in the audit view.
- [x] An approval records actor, timestamp, threshold, reason and value; document status is unchanged by approval.
- [ ] Bank-detail reads and writes are permission-gated and audited.
- [x] UI screens work at 1440×900 and 1024×768; the approval inbox has loading, empty and error states.
- [x] Quality gates pass for backend and frontend, including the migration round trip.
- [x] Amendment (post-build): users may set a format-valid email; a duplicate differing only by case is rejected, and login remains the identifier.

## Implementation note (2026-12-17)

Role saves no longer require a password/TOTP re-authentication challenge:
`POST /api/v1/admin/roles`, `PATCH /api/v1/admin/roles/{id}` and
`PUT /api/v1/admin/roles/{id}/permissions` use `require_role_administration`,
which requires an authenticated, non-break-glass session and the
`identity:roles:manage` scope. Break-glass remains barred from all role
mutations (`no_break_glass_identity_mutation`). User administration, explicit
grants, break-glass, approval thresholds/decisions, MFA reset, session revoke
and all other privileged actions keep `require_identity_administration` and
fresh re-authentication.

## Theme addendum (2026-12-20)

Non-null theme preferences accept only `cobalt` or `petrol`, with display
labels COBALT and PETROL. COBALT is the default theme and dark is the default
mode. Migration `20261220_0051` maps existing non-null theme preferences to
`cobalt` and restricts `ck_app_user_theme_allowed` to NULL, `cobalt` or
`petrol`. The API schema `Theme` literals are `cobalt` and `petrol`.

## Display preferences addendum (2026-12-27)

Feature 38 (ADR-0050) supersedes the theme addendum above. Theme accepts
`standard` or `colour-blind`, mode `light` or `dark`, and density `comfy` or
`compact`; each may be NULL. Migration `20261226_0053` adds `app_user.density`,
and `20261227_0058` maps COBALT and PETROL to `standard`.
