# Feature 32A — Currency reference data and rate feed (feature 32, slice 1)

**Status:** DESIGN — for independent review; no code on this branch.
**Parent:** [32 — Multi-Currency](32 - multi-currency.md), build order slice 1.
**Decisions:** [ADR-0048](../../../docs/adr/0048-multi-currency-base-gl.md) D1–D9; feature 32 candidate rules FX-02, FX-03, FX-11.
**Drafted:** 2026-12-25.

## 1. Scope

Slice 1 of the feature-32 build order: currency reference data, the exchange-rate
table, the Bank of England daily spot-rate feed, the company base-currency
setting, and the API around them.

**In scope**

1. `currency` reference table — ISO 4217 code primary key, name, symbol, minor
   units — seeded complete, activated per company, GBP active by default.
2. `exchange_rate` table keyed `(currency_code, rate_date)`: `rate` = units of
   foreign currency per £1 at full `Decimal` precision, `source` (`FEED` /
   `MANUAL`), `entered_by`, `entered_at`. A manual rate wins over the feed for
   the same date.
3. Bank of England daily spot-rate fetch job: idempotent, captures every
   mapped series regardless of activation (activation gates use, not capture),
   records the source, degrades gracefully when offline.
4. Company base-currency setting, default GBP, immutable once transactions
   exist (guard only — no transaction reads it yet).
5. API: list/get currencies, activate/deactivate, list rates by currency and
   date range, manual rate entry; catalogue-pattern permission scopes; audit on
   every write.
6. One Alembic migration, reversible, tested from an empty database.

**Out of scope** (feature 32 slices 2–8 and the task brief): document currency
plumbing, pricing, allocation FX, FC bank accounts, revaluation, credit
limits, UI screens. No other domain module is modified. The feature-32 build
order line says "… + manual entry UI"; the task brief puts UI screens out of
scope, so the screen follows in a later slice.

## 2. Design decisions

| # | Decision | Alternative rejected |
|---|---|---|
| D-A | New package `backend/app/domains/finance/currency/` (models, schemas, service, routes, feed, `iso4217.py`). | Putting currency in `finance/ledger/` — reference data is not the ledger aggregate. |
| D-B | `currency.code` is `String(3)` primary key, check `code ~ '^[A-Z]{3}$'`, no UUID. | UUID surrogate plus unique code — contradicts CONTRIBUTING's natural-key rule and commit 5d23342. |
| D-C | "Activated per company" is `currency.is_active`. The system is single-company (X-01), so there is no company dimension to join on. | A `company_currency` join table — has only one key today. |
| D-D | One `exchange_rate` row per `(currency_code, rate_date)` with a `source` column. Feed inserts `ON CONFLICT DO NOTHING`; manual entry upserts (`DO UPDATE`), taking ownership of the row. | Separate feed and manual tables with precedence applied on read — more moving parts for the same result. |
| D-E | `rate` is `NUMERIC(28, 12)` — never the 4-dp money scale. Conversion divides: `base = fc / rate` (FX-02). | `NUMERIC(18,4)` or float — loses precision. |
| D-F | The base-currency setting is its own singleton table `company_currency_setting` (`id = 1`), default `GBP`. | A new column on `company_accounting_setting` — that table belongs to the ledger domain; this slice does not edit ledger models. |
| D-G | The feed is worker job type `exchange_rates.fetch`, claimable in `app/worker.py` the same way as `recurring_journals.tick`; queued through `POST /api/v1/exchange-rates/fetch` (202 + Location). | First-login trigger inside sign-in — edits the identity domain and ties login latency to an external HTTP call. A scheduler may enqueue the same job type directly. |
| D-H | `minor_units` is nullable: `NULL` for the 13 ISO 4217 codes with "N.A." minor units (`XDR, XUA, XSU, XBA, XBB, XBC, XBD, XTS, XXX, XAU, XPD, XPT, XAG`). Activation of such a code is refused (422) because minor-unit rounding cannot work. | Store 0 (0 is a real value, e.g. JPY) or drop the 13 from the seed (incomplete). |
| D-I | No rate row for the base currency; a manual rate for it is rejected (422); the feed skips it. | A GBP row that is always 1. |
| D-J | Deactivating a currency keeps its historical rates; it only stops future feed fetch and manual entry for it. Cannot deactivate the base currency (409). | Deleting rates with the currency. |

## 3. Schema

### 3.1 `currency`

`Base` + `MasterDataMixin` → `version`, `is_active`, `created_by`, `updated_by`,
`created_at`, `updated_at`; `master_data_table_args(...)` carries the shared
checks. No create or delete endpoint: the rows are ISO reference data.

| column | type | notes |
|---|---|---|
| `code` | `String(3)` PK | `code ~ '^[A-Z]{3}$'` |
| `name` | `String(100)` not null | ISO English name (`CcyNm`), deduped by code |
| `symbol` | `String(10)` not null | CLDR `en` symbol; fallback = the ISO code |
| `minor_units` | `SmallInteger` null | `NULL` or `BETWEEN 0 AND 4` |
| `version` | `Integer` not null default 1 | ETag source |
| `is_active` | `Boolean` not null | seeded `true` for GBP only |

Indexes: PK only (lookups by code). Listing filters `is_active` and searches
code/name; 178 rows.

### 3.2 `exchange_rate`

| column | type | notes |
|---|---|---|
| `currency_code` | `String(3)` not null | FK → `currency.code` `ON DELETE RESTRICT` |
| `rate_date` | `Date` not null | the rate's value date (not entry date) |
| `rate` | `Numeric(28, 12)` not null | `CHECK (rate > 0)`; units of FC per £1 |
| `source` | `String(10)` not null | `CHECK (source IN ('FEED','MANUAL'))` |
| `entered_by` | `String(100)` not null | actor login, or `system` for the feed |
| `entered_at` | `Timestamptz` not null default `now()` | when this row was last written |

Primary key `(currency_code, rate_date)`. One index: `ix_exchange_rate_rate_date`
on `rate_date` (date-range listing across currencies).

### 3.3 `company_currency_setting`

Singleton row (`id` integer PK, `CHECK (id = 1)`), like
`company_accounting_setting`:

| column | type | notes |
|---|---|---|
| `id` | `Integer` PK | always 1 |
| `base_currency_code` | `String(3)` not null | FK → `currency.code`, default `'GBP'` |
| `version`, `created_by`, `updated_by`, `created_at`, `updated_at` | | as `company_accounting_setting` |

Seeded with `(id=1, base_currency_code='GBP')`.

## 4. Seed data (migration 0052 + test mirror)

- **Source:** ISO 4217 `list-one.xml` (six-group, published 2026-09-17) —
  **178 unique codes**. 165 have numeric minor units (0–4); 13 are "N.A."
  (rows in §D-H).
- **Symbols:** CLDR `en` `currencies.json`; 24 codes have no CLDR symbol → the
  symbol is the ISO code itself. Longest symbol 5 characters.
- **Names:** the ISO `CcyNm`, deduplicated by code (first entry wins; the ISO
  list repeats a currency per country).
- Data lives in `app/domains/finance/currency/iso4217.py` as a plain tuple; the
  migration inserts the same values. `seed_currency_defaults(session)` is the
  test-fixture mirror (the `seed_ledger_defaults` pattern) — truncation wipes
  the seed every test.
- Only `GBP` is `is_active = true` after seeding.

## 5. API

All routes declare `require_permission(...)`; every write needs the
`Idempotency-Key` header and records an audit event; `ETag`/`If-Match` from
`version` where a currency or the setting is returned.

| Method | Path | Permission | Behaviour |
|---|---|---|---|
| GET | `/api/v1/currencies` | `accounting:currency:view` | `Page[CurrencyOut]`; filters `is_active`, `search`; default sort `code` |
| GET | `/api/v1/currencies/{code}` | `accounting:currency:view` | one currency + ETag; 404 if unknown |
| POST | `/api/v1/currencies/{code}/activate` | `accounting:currency:edit` | sets `is_active=true`, bumps `version`, audit; 422 when `minor_units` is NULL |
| POST | `/api/v1/currencies/{code}/deactivate` | `accounting:currency:edit` | sets `is_active=false`; 409 for the base currency |
| GET | `/api/v1/exchange-rates` | `accounting:currency:view` | `Page[ExchangeRateOut]`; `currency_code`, `date_from`, `date_to` (inclusive), paging; default sort `rate_date` desc |
| POST | `/api/v1/exchange-rates` | `accounting:currency:edit` | manual rate entry: `{currency_code, rate_date, rate}`; upserts the row with `source='MANUAL'`; 422 for base currency / inactive currency / non-positive rate / more than 12 decimal places |
| POST | `/api/v1/exchange-rates/fetch` | `accounting:currency:edit` | queues the `exchange_rates.fetch` job → 202 + `Location: /api/v1/jobs/{id}`; 409 while one is QUEUED/RUNNING |
| GET | `/api/v1/currency-settings` | `accounting:currency:view` | `{base_currency_code, version, …}` |
| PATCH | `/api/v1/currency-settings` | `accounting:currency:edit` | `{base_currency_code}`; guard in §7 |

`CurrencyOut`: `code, name, symbol, minor_units, is_active, version,
created_by, updated_by, created_at, updated_at`.
`ExchangeRateOut`: `currency_code, rate_date, rate, source, entered_by,
entered_at` (`rate` serialised as a JSON string, exact Decimal).

## 6. Rate feed job

- `EXCHANGE_RATES_FETCH_JOB_TYPE = "exchange_rates.fetch"` in
  `app/domains/finance/currency/feed.py`.
- Worker: `process_once` adds a `_claim_job` step for this type next to
  `recurring_journals.tick` and a `_process_exchange_rate_fetch_job` handler
  (lock claimed job → run service → `JobService.succeed(job, result={...})` →
  commit; `except` → log + fail job, worker stays alive).
- **Fetch:** `urllib.request` (stdlib; httpx is a dev-only dependency), normal
  User-Agent, timeout 10 s. URL:
  `https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp`
  with `csv.x=yes`, `Datefrom`, `Dateto` (`DD/Mon/YYYY`),
  `SeriesCodes` = all 27 mapped series (appendix A),
  `CSVF=TN`, `UsingCodes=Y`, `VPD=Y`, `VFD=N`. The underscore path is
  required; the plain path returns an HTML page.
- **Window:** `Datefrom = target_date - 7 days`, `Dateto = target_date`
  (covers weekends/bank holidays); `target_date` defaults to today.
  **Activation gates use, not capture:** every run requests and stores all 27
  series whether or not the currency is activated — otherwise a currency
  activated later has no rate history and period-end revaluation breaks.
  Skipped-series reporting therefore covers only activated currencies that
  have no BoE series (base currency excluded).
- **Parse:** CSV header `DATE,XUDLUSS,…`, row date `%d %b %Y`, values
  `Decimal`; blank/non-numeric cells skipped.
- **Store:** `INSERT … ON CONFLICT (currency_code, rate_date) DO NOTHING`
  (`source='FEED'`, `entered_by='system'`). Rerunning the same day inserts 0
  rows → idempotent; a `MANUAL` row at `(currency, date)` is never overwritten.
- **Failure:** `URLError`, `HTTPError`, timeout, bad CSV or unexpected shape →
  caught inside the service, logged `WARNING`, job result `{"status":
  "DEGRADED", "error": ...}` and the job is SUCCEEDED (the queue drains; the
  next scheduled run retries the same 7-day window; nothing is lost because
  inserts are idempotent). No exception escapes to the worker.
- Result payload: `{status: "OK" | "DEGRADED", requested_series, rows_parsed,
  rows_stored, rows_skipped, window: {from, to}, error?}`.

## 7. Base-currency guard

`CurrencySettingService.update_base_currency(actor, base_currency_code)`:

1. unknown code → 404; inactive currency → 422; same as current → no-op 200.
2. `transactions_exist(session)` → 409 ConflictError ("The base currency
   cannot be changed once transactions exist.").
3. otherwise sets the code, bumps `version`, audits.

`transactions_exist` is **one helper function** with a deliberately small
definition for this slice: any row in `journal_entry` (the ledger is the
base-currency book; every stock/document posting creates one). It is a guard
only — no slice-1 code reads the setting, and the test inserts the first
journal row through the ledger's own write path then asserts the change is
refused. Later slices widen the helper, not the call site.

## 8. Permissions and audit

- `PERMISSION_CATALOGUE` additions in `app/domains/identity/policy.py`:
  - `accounting:currency:view` — "View currencies" — "Read currencies and exchange rates."
  - `accounting:currency:edit` — "Edit currencies" — "Activate currencies and enter exchange rates."
- Bundles mirror `accounting:vat:view`: view → FINANCE, SUPERVISOR, VIEWER;
  edit → FINANCE only. ADMINISTRATOR and BREAK_GLASS inherit by whole
  catalogue. Neither scope matches a `SENSITIVE_PERMISSION_PREFIXES` entry
  (no MFA requirement is added by this slice).
- Bump `PERMISSION_CATALOGUE_VERSION` `2026-12-13.15` → `2026-12-13.16` and
  update the five tests asserting the old string
  (`tests/creditcontrol/test_creditcontrol_schema.py`,
  `tests/finance/test_banking.py`, `tests/finance/test_ledger.py`,
  `tests/partners/test_partners.py`, `tests/reporting/test_reporting_schema.py`).
- Audit actions: `finance.currency_activated`, `finance.currency_deactivated`,
  `finance.exchange_rate_entered` (manual only; with before/after),
  `finance.exchange_rate_fetch_queued`, `finance.base_currency_updated`.
  Entity types: `currency`, `exchange_rate`, `company_currency_setting`.

## 9. Migration and fixtures

- `backend/alembic/versions/20261225_0052_currency_reference.py`;
  `revision = "20261225_0052"`, `down_revision = "20261220_0051"`; creates
  the three tables, seeds 178 currencies and the setting row; `downgrade()`
  drops the three tables in reverse order. Run `alembic downgrade base` then
  `upgrade head` against `warehouse2_test`.
- Add `currency`, `exchange_rate`, `company_currency_setting` to
  `MASTER_DATA_TABLES` in `app/tests/masterdata_helpers.py`.
- Test fixture (finance conftest pattern): `truncate_master_data` →
  `seed_identity` → `seed_currency_defaults(session)` → commit.

## 10. Tests (rule IDs per feature 32)

`backend/app/tests/finance/test_currency.py` (new):

- `test_FX_11_currency_seed_complete` — 178 rows; every ISO code from the
  source list present; `GBP` active, others inactive.
- `test_FX_11_minor_units_jpy_zero_bhd_three` — JPY 0, BHD 3, CLF 4, XAU NULL.
- `test_FX_02_rate_is_units_of_fc_per_gbp_full_precision` — manual 1.32527
  stored exactly, returned as `Decimal`/string.
- `test_FX_03_manual_rate_wins_over_feed_for_same_date` — feed row then manual
  → `MANUAL` value survives a later feed run.
- `test_FX_03_feed_fetch_is_idempotent` — stub the HTTP fetcher; two runs: 1st
  `rows_stored = n`, 2nd `rows_stored = 0`.
- `test_FX_03_feed_captures_inactive_currencies` — a feed run with only GBP
  active still stores the inactive USD/EUR/JPY series; skipped-series
  reporting covers only activated currencies without a series.
- `test_FX_03_feed_degrades_gracefully_offline` — fetcher raises `URLError` →
  job SUCCEEDED, result `DEGRADED`, no rows inserted, no exception.
- `test_currency_activate_deactivate_audited` — activation changes
  `is_active`/`version` and writes an audit event.
- `test_currency_activate_refused_without_minor_units` — 422 for XAU.
- `test_currency_base_currency_defaults_to_gbp`.
- `test_base_currency_immutable_once_transactions_exist` — insert a journal
  entry, PATCH 409, value unchanged.
- `test_currency_permission_denied_without_scope` — no scope → 403 on view and
  write routes; view only → 403 on write.
- `test_currency_deactivate_refuses_base_currency` — 409.

## 11. Files

New: `backend/app/domains/finance/currency/{__init__,models,schemas,service,routes,feed,iso4217}.py`;
`backend/alembic/versions/20261225_0052_currency_reference.py`;
`backend/app/tests/finance/test_currency.py`.

Changed: `backend/app/api/v1/router.py` (include routers),
`backend/app/domains/identity/policy.py` (scopes, bundles, version),
`backend/app/worker.py`, `backend/app/tests/masterdata_helpers.py`, the five
catalogue-version tests.

## 12. Questions for the reviewer

1. **Base-currency storage** — new `company_currency_setting` table (§D-F) or
   a column on `company_accounting_setting`? I chose the new table to keep the
   ledger domain untouched.
2. **"Transactions exist"** — is "any `journal_entry` row" the right guard
   definition for slice 1, or should it also check document tables (orders,
   GRNs, invoices) that do not yet carry a currency?
3. **Rate precision** — `NUMERIC(28, 12)` and a 12-dp input cap: acceptable?
4. **Permission names** — `accounting:currency:view` / `:edit` under the
   `accounting:` family (VAT precedent). Should `:edit` be a sensitive
   (MFA-required) scope? I said no; the brief says only "permission scopes per
   existing catalogue pattern".
5. **Activation of the 13 "N.A." codes** — refusing activation (§D-H) vs
   allowing them with `minor_units = NULL`.
6. **Feed trigger** — job type + `POST /exchange-rates/fetch` (§D-G) rather
   than a first-login hook; is the queue endpoint wanted in this slice or
   should only the worker job (scheduler-enqueued) exist?
7. **No rate for the base currency** — confirm rejecting a manual rate for
   GBP and skipping it in the feed (§D-I).
8. **`rate` scale** — is the implied inverse (FX-02) an API field now or a UI
   concern for a later slice? Proposed: not in slice 1.

## Appendix A — BoE series → ISO 4217 (27)

XUDLADS AUD · XUDLBK25 CZK · XUDLBK33 HUF · XUDLBK47 PLN · XUDLBK78 ILS ·
XUDLBK83 MYR · XUDLBK87 THB · XUDLBK89 CNY · XUDLBK93 KRW · XUDLBK95 TRY ·
XUDLBK97 INR · XUDLCDS CAD · XUDLDKS DKK · XUDLERS EUR · XUDLHDS HKD ·
XUDLJYS JPY · XUDLNDS NZD · XUDLNKS NOK · XUDLSFS CHF · XUDLSGS SGD ·
XUDLSKS SEK · XUDLSRS SAR · XUDLTWS TWD · XUDLUSS USD · XUDLZOS3 BGN ·
XUDLZOS4 RON · XUDLZRS ZAR

Values are units of foreign currency per £1 (e.g. `1.3252` for USD = £1 buys
1.3252 USD) — the warehouse2 rate convention.
