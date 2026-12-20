# Warehouse 2 frontend

React + TypeScript + Vite SPA for Warehouse 2. The visual contract is the
repository root `DESIGN.md`; the ported tokens, shell, components and behaviours
come from `prototype/`. The backend contract is generated from FastAPI.

## Package manager

- npm 11 with Node 24 (declared in `package.json` as `"packageManager": "npm@11.19.0"`).
- Do not use pnpm, Yarn or Bun for this project.

## Stack

- React 19, TypeScript, Vite 7.
- TanStack Router (file-based) and TanStack Query.
- React Hook Form + Zod.
- Tailwind CSS v4, CSS-first through `@tailwindcss/vite` and `@theme inline` in
  `src/styles/globals.css`. There is no `tailwind.config.ts`.
- shadcn/ui conventions (`components.json`, `src/components/ui/`, `cn()` and
  `cva`) re-skinned to this system. The primitives are local because the design
  uses native `<dialog>` and native selects, square geometry and no default
  shadcn radius, shadow or sans font. No default shadcn visual survives.
- Lucide React icons, line only, stroke width 1.75.
- Geist Mono only, bundled through `@fontsource/geist-mono`.

## Commands

Run all commands from this `frontend` directory.

```sh
npm install
npm run dev          # Vite dev server on http://127.0.0.1:5173
npm run lint         # ESLint
npm run typecheck    # tsc --noEmit
npm run build        # production build
npm run preview      # preview the production build on http://127.0.0.1:4173
npm run test:e2e     # Playwright (starts the dev server)
npm run routes       # regenerate src/routeTree.gen.ts
```

Playwright uses Chromium only:

```sh
npx playwright install chromium
```

## Generated API client

**Generator: `openapi-typescript`.** It emits plain TypeScript types with no
runtime, which keeps the wrapper small and the generated file reviewable. Orval
was not used because it generates a runtime client and extra dependencies that
this shell does not need.

Files:

- `openapi.json` — checked-in copy of the FastAPI contract.
- `src/lib/api/schema.d.ts` — generated types, checked in.
- `src/lib/api/client.ts` — typed fetch wrapper: base URL, `credentials:
  "include"`, error-envelope parsing (`{ "error": { ... } }`), `204` handling and
  `Idempotency-Key` support for mutations.
- `src/lib/api/identity.ts` — typed identity, approval, break-glass and audit
  requests built on the wrapper.

Regenerate the contract and client from the repository root:

```sh
cd backend
.venv/Scripts/python -c "import json; from app.main import app; json.dump(app.openapi(), open('../frontend/openapi.json','w', encoding='utf-8'), indent=2)"
cd ../frontend
npm run gen:client
```

`npm run gen:client` is the single documented client-regeneration step. The
backend dump is only needed when the contract changes. Commit both files
together; regenerating against the checked-in `openapi.json` must produce no
diff.

Dev requests to `/api` are proxied to `http://127.0.0.1:8000` by Vite. For a
deployed build set `VITE_API_BASE_URL` to the API origin; the default is the
same origin.

## Themes

Two palettes ship: COBALT, the default, and PETROL, the alternative. Each has
light and dark modes, with dark mode as the default. `data-theme="cobalt"` or
`data-theme="petrol"` is set on `<html>`, plus the `dark` class in dark mode.

- The inline script in `index.html` reads the `theme` and `theme-mode` cookies
  before first paint. A missing or invalid `theme` falls back to `cobalt`.
- The palette picker offers COBALT and PETROL plus a light/dark mode choice.
- The topbar theme switch writes the cookies immediately and persists the
  preference with `PATCH /api/v1/auth/preferences`.
- Sign-in hydrates the cookies from the user record (NULL falls back to
  `cobalt` / `dark`); sign-out leaves them in place.
- The backend accepts only `NULL`, `cobalt` or `petrol` for the user theme
  preference. Migration `20261220_0051` maps old palette preferences to
  `cobalt` and applies the same constraint.
- Theme, mode and palette tokens live in `src/styles/globals.css`; components
  consume semantic tokens, never palette hex values.

## App shell and auth

- Frame: 1500px maximum, 58px topbar, 232px sidebar, 37px status bar.
- The sidebar is a single-open accordion. Every group starts closed, including
  the current page's group; the parent carries the 6px dot and
  `aria-expanded` / `aria-controls`. Stubbed links are non-focusable spans.
- At 980px and below the sidebar is a focus-trapped drawer, `main` is inert
  while it is open, Escape closes it and focus returns to the hamburger.
- Routes: `__root`, `_app` (authenticated layout), `_app/index` (dashboard),
  `_app/denied`, `login`, `mfa`, `session-expired`, plus the identity screens
  `_app/admin/users`, `_app/admin/users/new`, `_app/admin/users/$userId`,
  `_app/admin/roles`, `_app/admin/approvals`, `_app/admin/break-glass` and
  `_app/audit`.

The real API adapter is `src/features/auth/api-auth.ts`; screens and guards
depend only on the typed `AuthAdapter` in `src/features/auth/auth-adapter.ts`.
It calls `/api/v1/auth`, keeps the server-side HttpOnly session, maps MFA
challenges and persists theme changes with `PATCH /auth/preferences`.

- Sign-in returns an authenticated session or an MFA challenge.
- Administrator and finance accounts verify a TOTP code before the session is
  active. A first sign-in returns a provisioning URI for enrolment.
- Sign-out revokes the server session and clears the cookie.
- The session-expired screen is shown when the API reports an idle or absolute
  timeout.
- Break-glass grants are shown in a banner above the page content and on the
  break-glass screen.

Privileged writes need a recent re-authentication. The screens open the
re-authentication dialog when the API answers `reauthentication_required`;
submit the action again after confirming password (and TOTP when enrolled).

## Identity screens

- **Users** — searchable, paginated list with role, MFA and location scope; the
  form creates or edits a user, replaces role assignments and resets MFA.
- **Roles** — role bundle list and a permission editor grouped by domain.
- **Approvals** — approval inbox with loading, empty and error states; decisions
  record a reason. The approval record never changes document status.
- **Break Glass** — explicit user, reason and duration; active/expired grants and
  revocation are audited.
- **Audit** — gated, paginated privileged-action trail with actor/action filters.

## Testing

`e2e/shell.spec.ts` runs at 1440×900, 1024×768 and 390×844. It covers the frame,
accordion, theme persistence, mocked `/api/v1/health` through the generated
client, the real auth adapter with mocked session/sign-in/MFA APIs, guard
redirects, the no-permission screen, the session-expired screen, the approval
inbox empty and error states, and the focus-trapped drawer. Console errors fail
the assertions (the deliberate 500 in the inbox error test is filtered).
