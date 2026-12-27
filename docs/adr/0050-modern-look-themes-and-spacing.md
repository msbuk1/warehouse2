# ADR 0050: Modern Look, Ready-Made Themes and Spacing

- **Status:** Accepted (2026-12-26, in principle, by the maintainer on pull
  request 6)
- **Date:** 2026-12-26
- **Deciders:** Product owner
- **Related:** `DESIGN.md`, features 02, 03 and 38, global constraint 13 in
  `plans/warehouse2-erp-core/REQUIREMENTS.md`

## Context

The COBALT and PETROL themes give the application a terminal look: square
corners, one monospaced font, labels in capitals and buttons in square
brackets. The contributor proposing this change finds it dated beside current
business software, and asked for a modern look, a choice of roomy or tight
spacing, and themes that work with colour blindness. No user research has been
done.

Global constraint 13 names COBALT and PETROL and says not to introduce a new
visual language, so this decision changes an agreed rule. The maintainer accepted
that change on 2026-12-26.

## Decision

- **Restyle, do not rebuild.** The stack, the components, the page layouts and
  the behaviour stay. The tokens, the styles and the wording change.
- **Four ready-made themes:** light, dark, and a colour-blind version of each.
  `theme` is `standard` or `colour-blind`, and `theme_mode` is `light` or
  `dark`. The colour-blind themes change only the status colours.
  Every theme keeps the measured COBALT chart sets.
- **Two spacings:** comfy and compact, in a new nullable `density` column on
  `app_user`.
- **New users get light and comfy.** A choice is saved to the user and mirrored
  in cookies, so the sign-in page follows it. Existing users keep light or dark
  as they have it now.
- **Personal settings live with the user:** a profile icon in the top bar opens
  a menu with the layout choice and a User profile page that holds the themes.
  A layout change reloads the page.
- **Plain wording:** sentence case, no brackets and no capitals for emphasis.
  API codes do not change; the screens translate them when they show them.
- `DESIGN.md` is rewritten to match and replaces the terminal rules. Global
  constraint 13 and the UI contract in `REQUIREMENTS.md` change with it.

## Consequences

- Migration `20261227_0058` moves every saved COBALT or PETROL choice to
  `standard` and keeps
  light or dark. An existing user who never chose is set to dark, the earlier
  default. Going back sets every saved theme to
  `cobalt`, so an earlier PETROL choice is not restored.
- `PATCH /api/v1/auth/preferences` accepts `density`, and the theme names
  change. Any other client that sends `cobalt` or `petrol` is refused.
- Nearly every screen file changes, because the labels were written in capitals
  in the code. Branches started before this will conflict in the wording;
  `node scripts/plain-wording.mjs` converts their text.
- Printed documents and PDF files keep their present layout.

## Alternatives considered

- **Change the colours only.** Cheaper, but the capitals, brackets and
  monospaced font are what make the application look dated.
- **Replace the component library.** Costly, and it risks the behaviour that the
  end-to-end tests protect.
- **Let users pick any colours.** Contrast could not be guaranteed. It can
  follow later on the same tokens.
