# Feature 02 — Frontend Shell and Generated Client

**Depends on:** 01
**Goal:** Stand up the React SPA shell, design-system tokens and generated API client so every later slice adds screens without inventing a new layout or fetch pattern.

**Rules:** X-13 (protected routes), X-23 (pagination and report conventions), `DESIGN.md`
**Gates:** none

## Requirements

- Scaffold `frontend/` with Vite, React, TypeScript, TanStack Router, TanStack Query, React Hook Form, Zod, Tailwind CSS and shadcn/ui. Use the existing `prototype/` markup and `DESIGN.md` as the visual contract, not a new design.
- Implement the app shell: 1500px centred frame, 58px topbar, 232px sidebar, 37px status bar, breadcrumbs, page header, content panels, print rules. At ≤980px the sidebar becomes a focus-trapped drawer; `main` is inert while it is open.
- Implement the single-open accordion navigation. All groups are closed on first paint, including the group containing the current page; the parent carries a 6px dot and `aria-expanded`/`aria-controls`. Opening one group closes the other. Stubbed links are non-interactive.
- Implement COBALT, the default, and PETROL, the alternative, with light/dark modes and dark mode as the default. The theme keys are `cobalt` and `petrol`, and the cookie fallback is `cobalt`. Store the preference on the user record and mirror it in the `theme`/`theme-mode` cookies; apply the cookies before first paint. The palette picker offers COBALT and PETROL plus a light/dark mode choice. KPI cells use the measured `primary-text`, `info`, `warning` and `success` accents.
- Implement the shared components from `DESIGN.md`: button, icon button, segmented control, input/textarea/select, panel/card, list row, priority pill, dialog, toast, empty state, status dot, record picker, data table, pagination, workflow strip and journal-entry variant.
- Generate the typed client from `/openapi.json` using Orval or `openapi-typescript` (record the choice in the frontend README). Wrap it in a small API module that adds the base URL, credentials, error-envelope handling and `Idempotency-Key` support for mutations.
- Add route guards and an auth shell: sign-in, MFA challenge, session-expired screen and a “no permission” screen. Wire them to the identity endpoints from feature 03 when they land; until then, use a typed stub behind the same interface.
- Add loading, empty and error states that match the design system; no blank panels, no spinners that replace the page frame.
- Add Playwright with a smoke test for the shell, navigation, theme switch and a mocked API response. Run at 1440×900 and 1024×768; check the 390×844 drawer behaviour.

## Technical Implementation Steps

1. Create `frontend/` with `package.json`, `vite.config.ts`, `tsconfig.json`, `tailwind.config.ts` (or Tailwind v4 CSS config) and `index.html`.
2. Add `src/app/` for providers and router setup, `src/routes/` for file-based routes, `src/components/` for design-system primitives, `src/features/` for domain screens, `src/lib/api/` for the generated client and fetch wrapper, `src/styles/globals.css` for the token blocks.
3. Port the token blocks and component CSS from `prototype/` and `DESIGN.md`; do not copy legacy Flask templates.
4. Add the generated client script to `package.json` and run it against a local API or the checked-in `openapi.json`.
5. Add `src/routes/__root.tsx`, `index.tsx`, `login.tsx`, `mfa.tsx` and a placeholder dashboard route.
6. Add Playwright config and `e2e/shell.spec.ts`.
7. Document the commands and the client-generation step in `frontend/README.md`.

## Acceptance Criteria

- [x] `npm run lint`, `npx tsc --noEmit`, `npm run build` and `npx playwright test` pass.
- [x] The shell matches the `DESIGN.md` frame and component contracts at 1440×900 and 1024×768; the drawer works at 390×844.
- [x] The accordion is closed on first paint, opens one group at a time and exposes the correct ARIA attributes.
- [x] COBALT and PETROL light and dark modes render without contrast regressions; KPI cells use the four distinct measured accents (`primary-text`, `info`, `warning`, `success`) per `DESIGN.md`.
- [x] The generated client matches the current `/openapi.json`; regenerating produces no uncommitted diff.
- [x] Route guards redirect unauthenticated users and show the no-permission screen for a missing scope.
- [x] The Playwright smoke test passes with no console errors.
- [x] `frontend/README.md` records the package manager, client generator and run commands.

## Implementation note (2026-12-20)

COBALT and PETROL replaced MERIDIAN after the user approved both. Each ships in light and dark modes, with COBALT as the default theme, dark as the default mode and `cobalt` as the cookie fallback. The palette picker offers both themes plus a light/dark mode choice. Backend `app_user.theme` accepts only NULL, `cobalt` or `petrol`. Migration `20261220_0051` maps existing non-null theme preferences to `cobalt` and applies the constraint. The earlier AS/400, Classic, Nord, Gruvbox and Solarized themes remain removed.

## Implementation note (2026-12-27)

Feature 38 (ADR-0050) replaces COBALT and PETROL with four themes: light, dark
and a colour-blind version of each. Light is the default. It also adds comfy and
compact spacing. The theme is chosen on the User profile page and the spacing in the user menu. Where the text above names COBALT, PETROL or the palette
picker, `DESIGN.md` now applies.
