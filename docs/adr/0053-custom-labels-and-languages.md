# ADR 0053: Custom Labels and Languages

- **Status:** Proposed (2026-12-28, awaiting the product owner's agreement)
- **Date:** 2026-12-28
- **Deciders:** Product owner
- **Related:** `DESIGN.md`, feature 38 (stage 2), ADR-0050

## Context

Companies need their own terms on screen, and later other languages.
`GAP-ANALYSIS-PLUGINS.md` asks for a localisation framework before the codebase
doubles. On-screen text is typed straight into about 250 frontend files.

## Decision

- **Every on-screen text is a label with a fixed key.** English stays beside
  the code that shows it: `t("sales.new-order", "New order")`. `tn` handles
  "1 line / 2 lines", and `tx` places formatted parts inside a sentence.
- **A generated catalogue** lists every key for the server and the Labels
  screen: `backend/app/domains/labels/catalogue.json`, written by
  `npm run labels`. `npm run lint` fails when the catalogue is out of date, when
  one key has two meanings, or when text is typed straight into a converted
  screen.
- **Company text is stored by language and key** in `label_text`. Languages are
  rows in `label_language`, so adding one needs no schema change. English is
  always present. `app_user.language` is nullable, and empty means English.
- **The server resolves the text** in the order set by UI-04 and sends only what
  differs from built-in English. The frontend loads it before the first screen
  is drawn. Changing language reloads the page, as changing the layout does.
- **`GET /api/v1/labels/text/{language}` is public**, because the sign-in page
  needs it. It returns on-screen text and nothing else.
- **One new permission,** `labels:manage`, covers rewording, translating and
  adding languages. Every change is audited. It is withheld from the break-glass
  role.
- **Changed English:** each saved text keeps the English it was based on. When
  that English changes, the text is marked for review.
- **Status codes** such as `PARTIALLY_PAID` are shown through the helpers in
  `src/lib/wording.ts`, which look up a `code.*` label. The codes themselves do
  not change.
- **Screens are converted in stages.** The Labels screen, the menu, the shared
  components, the sign-in pages and the User profile page come first. The other
  screens follow. The lint check covers a
  screen once it is listed as converted in `frontend/scripts/labels.mjs`.

## Consequences

- Migration `20261228_0071` adds two tables and one column. Going back deletes
  all company text.
- Roles need the identity seed run again to pick up `labels:manage`.
- Nearly every screen file changes. Until all are converted, a user who picks
  another language sees the rest in English. A branch started earlier can be converted
  with `node scripts/labels.mjs --wrap`, followed by `npm run labels`.
- If the label text cannot be loaded, screens appear in built-in English. The
  first screen waits up to four seconds for it.
- Rewording a label does not change what an action does. Terms used in approvals
  and accounts need care.
- Text that comes from the server stays in English: error messages, permission
  descriptions, report notes and report section names. So do printed documents.
- Counts have two forms, one and many. Languages with more forms, such as
  Polish, show the "many" form until that is extended.
- Right-to-left languages are not offered, because the screens have not been
  laid out for them.

## Alternatives considered

- **`react-i18next`.** It was suggested in feature 38 because of its fallback
  languages. The server already resolves the fallback, and the remaining work
  (fill in a value, choose singular or plural) is about 60 lines, so the
  dependency was not needed.
- **English in a separate file, with only keys in the code.** Screens become
  harder to read and review, and a missing key shows as a code.
- **English text as the key.** Rewording the English would lose its
  translations.
