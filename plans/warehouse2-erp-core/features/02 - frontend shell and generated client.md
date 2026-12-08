# Feature 02 — Frontend Shell and Generated Client

**Depends on:** 01
**Goal:** Stand up the React SPA shell, design-system tokens and generated API client so every later slice adds screens without inventing a new layout or fetch pattern.

**Rules:** X-13 (protected routes), X-23 (pagination and report conventions), `DESIGN.md`
**Gates:** none

## Requirements

- Scaffold `frontend/` with Vite, React, TypeScript, TanStack Router, TanStack Query, React Hook Form, Zod, Tailwind CSS and shadcn/ui. Use the existing `prototype/` markup and `DESIGN.md` as the visual contract, not a new design.
- Implement the app shell: 1500px centred frame, 58px topbar, 232px sidebar, 37px status bar, breadcrumbs, page header, content panels, print rules. At ≤980px the sidebar becomes a focus-trapped drawer; `main` is inert while it is open.
- Implement the single-open accordion navigation. All groups are closed on first paint, including the group containing the current page; the parent carries a 6px dot and `aria-expanded`/`aria-controls`. Opening one group closes the other. Stubbed links are non-interactive.
- Implement the five themes (AS/400, Classic, Nord, Gruvbox, Solarized) with light/dark modes. Store the preference on the user record and mirror it in the `theme`/`theme-mode` cookies; apply the cookie before first paint. Classic keeps its distinct KPI hues; AS/400 stays mono.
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
- [x] All five themes and both modes render without contrast regressions; Classic KPI cells use four distinct hues and AS/400 uses ink levels.
- [x] The generated client matches the current `/openapi.json`; regenerating produces no uncommitted diff.
- [x] Route guards redirect unauthenticated users and show the no-permission screen for a missing scope.
- [x] The Playwright smoke test passes with no console errors.
- [x] `frontend/README.md` records the package manager, client generator and run commands.
