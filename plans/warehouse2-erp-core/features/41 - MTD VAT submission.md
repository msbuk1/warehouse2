# Feature 41 — Making Tax Digital for VAT submission

**Status:** PROPOSED — research and design for review, 2026-12-27. Docs only:
no code, no schema, no migration.

**Supersedes if accepted:** [ADR-0021](../../../docs/adr/0021-vat-return-export.md)
(the v1 decision to export rather than submit). A new ADR takes the next free
number when slice 1 starts; this document is the research and the proposed
design, not yet an accepted decision.

**Depends on:** feature 21 (VAT return boxes and CSV export, R2R-38…40,
R2R-62, R2R-81), feature 03 (identity, permissions, audit), X-16 field
encryption, X-23 jobs; feature 32/32B (document currency and base-amount
twins) for foreign-currency VAT. The 32B design is in review as this is
written.

**Related:** [GAP-ANALYSIS-PLUGINS.md](../GAP-ANALYSIS-PLUGINS.md) (calls MTD
VAT submission "the single largest adoption blocker"), [feature 21](21%20-%20reporting%20and%20dashboard.md),
[feature 32](32%20-%20multi-currency.md), [ADR-0044](../../../docs/adr/0044-vat-tax-point-invoice-date.md).

**Research date:** 2026-12-27. HMRC pages consulted and their dates are listed
in §12.

## 0. Recommendation in one screen

1. **Build direct against HMRC's VAT (MTD) API**, not through a bridging
   provider. Warehouse² is the system of record that computes the boxes; a
   direct API call is the only option that is simultaneously a digital link,
   a single user journey and a product we can call MTD-compatible. Bridging
   stays supported through the existing CSV export for customers who want
   their accountant to file; it is not the product's answer.
2. **One HMRC connection per company, OAuth 2.0 Authorization Code**, scopes
   `read:vat` + `write:vat`; access tokens last 4 hours, refresh tokens are
   single-use and die after 18 months; tokens encrypted at rest with
   `FieldCipher`. Reconnecting is a normal, visible state.
3. **Minimum product: obligations, customer information, submit.** Obligations
   choose the period (the user never types a period for submission); the
   server computes the return from posted records for that obligation's
   `start`/`end`; the user declares it correct; the server submits the
   nine boxes plus `finalised: true`; the HMRC receipt is stored.
4. **No background submit and no blind retry.** Submission happens on the
   user's request while the browser context is fresh because the fraud
   prevention headers describe that user's device and that request. A lost
   response becomes `UNKNOWN` and is reconciled against HMRC before anyone
   tries again.
5. **Direct submission is gated on the 32B base-amount switch.** HMRC boxes
   are sterling. Today `compute_vat_return` sums document amounts, which are
   GBP today; when foreign-currency documents land they must sum the base
   twins, not FC amounts. See §10.
6. **Lead time is the HMRC production approval, not the code.** HMRC's
   process needs sandbox testing, a support-team contact within 2 weeks,
   two questionnaires and about 10 working days for an outcome, plus a live
   submission before the product can be listed as compatible software. Start
   that in parallel with slice 2; do not discover it at the end.

### Decisions for Matt (not decided silently)

| # | Decision | Recommendation |
| --- | --- | --- |
| D1 | Direct HMRC API, bridging provider, or defer? | **Direct.** §8. |
| D2 | Who owns the HMRC production application, and how do self-hosted installs get client credentials? | Product-owned application; decide credential distribution before slice 1: ship client secret with the install (simple, extractable) vs a thin vendor-hosted OAuth/relay service. **Recommend a vendor-hosted OAuth callback/relay only if shipping the secret is unacceptable** — it adds a cloud dependency the self-hosted product does not have today. |
| D3 | Which deployments may use MTD? Fraud headers need the user's public IP/port; a LAN-only install may not be able to collect them. | Support only deployments where HMRC's validator shows all required headers; make deployment guidance part of slice 1. Do not silently send blank/placeholder headers. |
| D4 | VAT schemes supported by the first submission slice? | Standard VAT accounting only, matching today's calculation. Use HMRC's customer-information endpoint to detect the Flat Rate Scheme and **block submission with a clear message** until a scheme slice exists. Cash accounting and annual accounting are not supported by the current boxes. |
| D5 | Boxes 2, 8 and 9 (EC acquisitions, EC supplies) are hard-coded zero today. | Keep them zero for this slice but **block or prominently warn** if the business needs them, or schedule that data work before submission goes live. Decide which; do not let a UK-only assumption silently file a wrong return. |
| D6 | Who can submit, and does it need MFA? | New scopes `accounting:vat:mtd:view`, `:manage`, `:submit`; `manage` and `submit` are MFA-gated (sensitive prefix) and granted to FINANCE only. Confirm whether ADMINISTRATOR/break-glass may hold `:submit` (recommend no for break-glass). |
| D7 | Agents/accountants filing for clients? | Out of scope for v1: one company files for itself via its organisation Government Gateway account. Agents need Agent Services Account handling and a client selector — a separate feature. Confirm. |
| D8 | Are we applying for the HMRC compatible-software listing? | Yes, after production approval; it needs a live submission and a VAT number. Confirm whose VRN is used for the live test. |
| D9 | Sequencing relative to 32B | Do the connection and read-only obligations slices independently, but **do not enable submission until the VAT boxes read base amounts** (§10). Decide whether the box switch lands in 32B or in a small MTD prerequisite slice. |
| D10 | Corrections/amendments | HMRC has no in-software amend endpoint; corrections are the existing HMRC process / next return. Confirm we only show the guidance and do not build an amend flow. |

## 1. The problem

Feature 21 computes the nine UK VAT boxes from posted records and exports a
CSV with the period, due date, boxes and the breakdown behind them (R2R-81).
That was a deliberate v1 decision in ADR-0021: the product owner files via an
accountant, so the ERP holds no HMRC credentials and calls no HMRC API.

The gap analysis (2026-12-25) reframes that as the biggest immediate adoption
blocker: every VAT-registered UK business must keep digital records and file
through compatible software or bridging software, and a CSV-only product
leaves the customer to find and operate the last mile. Xero and Sage both
close that last mile inside their product (§7). This research is about what
reversing ADR-0021 involves.

What exists to build on:

- `backend/app/domains/reporting/vat.py::compute_vat_return` — a pure read
  that builds the nine boxes from stored document amounts (per-line VAT at
  entry, R2R-40; opening balances excluded; credit/debit notes in their
  issue period; Box 6/7 truncated whole pounds; `filing_due_date`).
- A report page and export (`/api/v1/reports/financial/vat-return` and the
  `vat_return` report export) with `reports:financial:view` /
  `reports:export`.
- The company VAT number on the singleton document profile
  (`company_document_profile.vat_registration_number`), currently free text.
- Identity/permission catalogue, audit, `FieldCipher` for secrets at rest,
  the jobs/worker framework, and the API-first FastAPI/React stack.
- No outbound HTTP client in app code yet (`httpx` is a dev dependency;
  existing outbound calls use stdlib `urllib.request`), no OAuth client, no
  HMRC-specific tables or scopes.

## 2. How the HMRC VAT (MTD) API works

Sources: the VAT (MTD) API page (last updated 09 December 2026, API version
1.0 — labelled beta, available in sandbox and production), its OpenAPI
definition, and the VAT (MTD) End-to-End Service Guide v8.0 (23 June 2026).

Base URLs: sandbox `https://test-api.service.hmrc.gov.uk`, production
`https://api.service.hmrc.gov.uk`.

### 2.1 Endpoints and scopes

| Method and path | Scope | Required? | What it does |
| --- | --- | --- | --- |
| `GET /organisations/vat/{vrn}/obligations` | `read:vat` | **Required** | Open and fulfilled VAT obligations in a date range; returns `periodKey`, `start`, `end`, `due`, `status` (O/F), `received`. |
| `POST /organisations/vat/{vrn}/returns` | `write:vat` | **Required** | Submits the nine boxes for a period; returns 201, receipt headers and a body with `processingDate` and `formBundleNumber` (plus `paymentIndicator` and, for a debit, `chargeRefNumber`). |
| `GET /organisations/vat/{vrn}/returns/{periodKey}` | `read:vat` | Optional | Views a return submitted in the last four years. |
| `GET /organisations/vat/{vrn}/information` | `read:vat` | Optional | Customer information, including effective registration date and whether they are on the Flat Rate Scheme. |
| `GET /organisations/vat/{vrn}/liabilities` | `read:vat` | Optional | VAT liabilities and due dates. |
| `GET /organisations/vat/{vrn}/payments` | `read:vat` | Optional | VAT payments. |
| `GET /organisations/vat/{vrn}/penalties` | `read:vat` | Optional | Late submission/payment penalties. |
| `GET /organisations/vat/{vrn}/financial-details/{penaltyChargeReference}` | `read:vat` | Optional | Financial detail for a penalty. |

The End-to-End Service Guide's minimum functionality is explicit: a VAT
(MTD) product must let the customer **retrieve obligations** and **submit a
return**, and must send the fraud prevention headers. Only those two
endpoints are mandatory; the rest are recommended optional additions.
HMRC Assist for VAT (a separate API giving tailored feedback on draft
returns) is announced for April 2027 and is out of scope here.

### 2.2 Obligations

- Query parameters: `from`, `to`, `status` (`O` open, `F` fulfilled, or
  blank for both). Software can query a window of at most **366 days** and
  can only retrieve the **next** obligation.
- A new obligation is generated on the first day of a period whether or not
  the previous one was fulfilled. Obligations are returned newest first, so
  the period the user wants may be second.
- `periodKey` is the id the submission must carry. HMRC says software must
  **not show period keys to the user**; they are for matching the return to
  the obligation. Keys are four characters and can contain `#`, which must
  be URL-encoded.
- The obligation becomes fulfilled later: submissions during normal weekday
  hours usually show by the following morning; a Friday-evening submission
  may not show until Tuesday. The received date is what counts for
  penalties.

This drives the design: the user picks an **open obligation from HMRC**, and
the return is computed for that obligation's `start`/`end`. We never let a
user type arbitrary dates and attach them to a `periodKey`.

### 2.3 The submission payload and response

`POST /organisations/vat/{vrn}/returns` takes JSON. The OpenAPI schema
requires:

| HMRC field | Box | Precision |
| --- | --- | --- |
| `periodKey` | obligation id | 4 characters |
| `vatDueSales` | Box 1 | 2 dp |
| `vatDueAcquisitions` | Box 2 | 2 dp |
| `totalVatDue` | Box 3 | 2 dp; must equal Box 1 + Box 2 |
| `vatReclaimedCurrPeriod` | Box 4 | 2 dp |
| `netVatDue` | Box 5 | 2 dp; **absolute** difference between Box 3 and Box 4, non-negative |
| `totalValueSalesExVAT` | Box 6 | whole pounds (2 zeroed dp) |
| `totalValuePurchasesExVAT` | Box 7 | whole pounds |
| `totalValueGoodsSuppliedExVAT` | Box 8 | whole pounds |
| `totalAcquisitionsExVAT` | Box 9 | whole pounds |
| `finalised` | declaration | boolean |

The current `VatReturnResult` maps directly: `box1`, `box2`, `box3`, `box4`,
`abs(box5)`, `box6`, `box7`, `box8`, `box9`, with `finalised: true` only
after the user's declaration. Note that our `box5` is signed (negative is a
repayment) and must be sent as its absolute value; `box3` is already Box 1 +
Box 2 (Box 2 is zero today). HMRC validates Box 3 against Box 1 + Box 2 and
returns field-level `INVALID_REQUEST` errors with a `path` for bad input.

**Amounts in JSON must be JSON numbers, not strings** (the schema type is
`number`). Our Python code holds `Decimal`; the outbound JSON encoder must
render exact decimal literals from the decimal strings without passing
through binary floats, or the amount can drift at the bound. This is a small
but real share of "no floats across the API boundary".

Success is **201** with:

- response headers `Receipt-ID` (submission reference), `Receipt-Timestamp`
  (ISO8601), `X-CorrelationId` (operation tracking), and `Receipt-Signature`
  (documented as not currently used);
- body `processingDate`, `formBundleNumber` (required), plus
  `paymentIndicator` and `chargeRefNumber` (only for a debit).

Errors are 400 (validation, with `code`, `message`, optional `errors[]`
carrying `code`/`message`/`path`) and 403 (authorisation). These are what
must be stored with a failed attempt; raw HMRC wording is bounded and
sanitised before it reaches logs or audit.

### 2.4 Rate limits and behaviours

HMRC's reference guide sets rate limits per application and expects software
to use the APIs efficiently; the End-to-End Guide asks developers to handle
error responses and guide users through the Government Gateway journey.
Obligations are read on demand (when the user opens the VAT page or picks a
period), not polled; we do not build a background obligation sync.

### 2.5 What the API does not do

- There is **no amend endpoint**. HMRC's journey is "amend a VAT return
  using the current process" (the separate HMRC service / next return).
- It does not take payment. Paying is a separate HMRC journey (link out to
  the Business Tax Account); we can show liabilities/payments if we add the
  optional read endpoints, but we do not initiate payment.
- It does not replace the customer's obligation to keep digital records.

## 3. Authorisation — what a software product needs

There are **two layers**, and they are different:

### 3.1 Product-level: HMRC Developer Hub and production approval

1. A Developer Hub account and an application with a client ID and secret.
   Subscribe the application to the VAT (MTD) API; register the redirect
   URI(s) used by the OAuth journey (they must match exactly). The client
   secret stays server-side and never goes to the browser.
2. Build the minimum functionality: fraud prevention headers, retrieve
   obligations, submit a return. Test in the sandbox using a test user
   created with the Create Test User API (an "organisation" test user gives a
   test VRN and credentials), `Gov-Test-Scenario` for scenarios, and the
   Test Fraud Prevention Headers (TxM FPH Validator) API for the headers.
   HMRC's testing requirements name obligations and submit as required; any
   optional endpoint used must also be tested.
3. When API testing is complete, **contact HMRC's Software Developer
   Support Team (`SDSTeam@hmrc.gov.uk`) within 2 weeks** so they can inspect
   the logs. They ask for two questionnaires, then check the fraud header
   and VAT (MTD) API testing. HMRC says it takes **10 working days** to
   report the outcome.
4. Accept HMRC's terms of use. HMRC then issues **production credentials**.
5. To be added to the GOV.UK list of compatible software, HMRC requests a
   **live submission** and the VRN used, so HMRC can verify it. Listing is
   requested after production access, not instead of it.
6. Ongoing: HMRC monitors fraud prevention headers, sends a monthly status
   email; fraudulent or missing data can lead to fines and being blocked
   from HMRC APIs. The application's production credentials and the
   software's behaviour after go-live are part of the product's compliance
   obligation, not a one-off test.

There is no separate "HMRC certification exam". Production approval plus
the compatible-software listing is the practical gate.

### 3.2 User-level: OAuth 2.0 at filing time

- HMRC uses **OAuth 2.0 Authorization Code Grant**; PKCE is supported but
  optional. The user signs in to their **Government Gateway** account (2-step
  verification; identity checks may be requested) and grants the software
  authority for the requested scopes. The software never sees the password.
- Scopes needed for the minimum product: `read:vat` (obligations, customer
  information) and `write:vat` (submit). Ask for both at connection time so
  the product can show obligations and submit; store the granted scopes.
- **Access token 4 hours; refresh token single-use; after 18 months refresh
  tokens stop working and the user must re-authorise.** GOV.UK also tells
  businesses the authority lasts 18 months. A connection therefore has a
  visible lifecycle: connected → refresh → `REAUTH_REQUIRED` → reconnect.
- Production authorisation starts at HMRC's `tax.service.gov.uk` journey
  (`https://www.tax.service.gov.uk/oauth/authorize`); the sandbox uses
  `https://test-www.tax.service.gov.uk/oauth/authorize`; the API's OAuth
  definition gives token/refresh URLs on `api.service.hmrc.gov.uk`. The
  HMRC sign-in journey must not be changed or bypassed.
- Agents use their **Agent Services Account** user ID, not their ordinary
  Government Gateway ID, and grant authority per client; agents with
  multiple accounts may need multiple tokens. Warehouse²'s first slice is a
  single business filing for itself (`D7`).

### 3.3 The legal bit that is not OAuth: fraud prevention headers

HMRC says header data is **required by law** for the VAT (MTD) API (and all
associated endpoints). That is covered next because it shapes the
architecture more than the OAuth flow does.

## 4. Fraud prevention headers — what they require of our design

Sources: HMRC "Send fraud prevention data" guide, **version 3.3 (27 January
2025)**, and the *Web application via server* connection-method page. Version
3.3 is the current published spec as accessed; it is older than six months
because HMRC has not reissued it.

### 4.1 The 16 required headers for our architecture

Warehouse² is a browser front end talking to a server that calls HMRC, i.e.
HMRC's **`WEB_APP_VIA_SERVER`** connection method. HMRC says *all* of these
headers are required for that method:

| Header | Where the value comes from | Design consequence |
| --- | --- | --- |
| `Gov-Client-Connection-Method` | constant `WEB_APP_VIA_SERVER` | One constant; if a future desktop/agent relay changes the method, this and the required set change. |
| `Gov-Client-Browser-JS-User-Agent` | browser `navigator.userAgent`, collected by JS | Browser must report it at submission time. |
| `Gov-Client-Device-ID` | UUID generated by the app and persisted on the device; does not expire; regenerated if the user deletes it | Store in a persistent cookie/localStorage; never a server-generated session id. |
| `Gov-Client-Multi-Factor` | MFA status of the **software** user, not the HMRC grant: `type` (`TOTP`/`AUTH_CODE`/`OTHER`), UTC `timestamp`, hashed `unique-reference` | Our TOTP sign-in can supply this; the hash must be stable for the same factor. |
| `Gov-Client-Public-IP` | originating device's public IP | Must be captured at the server (trusted proxy chain); privacy notice needed. |
| `Gov-Client-Public-IP-Timestamp` | UTC `yyyy-MM-ddThh:mm:ss.sssZ` when the IP was collected | Capture at the same moment the request arrives. |
| `Gov-Client-Public-Port` | originating device's public TCP port | **This is the hard one**: local/NAT/proxy setups may not see it; some load balancers drop it. |
| `Gov-Client-Screens` | width, height, scaling factor and colour depth from JS | Browser collection. |
| `Gov-Client-Timezone` | `UTC±hh:mm` from the device | Browser collection. |
| `Gov-Client-User-IDs` | key/value structure: the application's user identifiers (login/email/internal id), percent-encoded | Use the signed-in Warehouse² user; no HMRC credential or token goes in it. |
| `Gov-Client-Window-Size` | width/height in pixels | Browser collection. |
| `Gov-Vendor-Forwarded` | list of TLS-terminating hops, `by=<public IP received on>&for=<sender public IP>` per hop | Must be built from the real proxy/WAF chain; includes only the application's own servers, not third-party transport. |
| `Gov-Vendor-License-IDs` | hashed licence keys on the originating device | A self-hosted install may have no licence key; HMRC says missing values must be agreed with HMRC, not placeholders. |
| `Gov-Vendor-Product-Name` | product name marketed to end users, percent-encoded | `Warehouse2` / configured product name. |
| `Gov-Vendor-Public-IP` | public IP the user's request reached (WAF/load balancer/DNS target) | Deployment data; changes with hosting. |
| `Gov-Vendor-Version` | `<software-name>=<version>` for each component handling the request, percent-encoded | App version (and any relay/component version). |

Values are US-ASCII with non-ASCII percent-encoded; key/value pairs use
`k=v&k=v`; lists use commas; separators are not percent-encoded. Missing
values must be discussed with HMRC and agreed (then omitted or empty); no
placeholder (`null`/`undefined`) is allowed. HMRC runs automated checks and
manual checks; a "correct" monthly status means the spec is met that month,
not a permanent certification.

### 4.2 What this means for Warehouse²'s architecture

1. **Collect browser data in the browser, at submit time.** The submission
   request must carry a small JS-collected client context (device id,
   browser UA, screens, timezone, window size, MFA facts) to the server on
   the same request that triggers the HMRC call. A background job would have
   the server's IP/port, not the user's device, and cannot truthfully fill
   these headers.
2. **Make the request path carry the network facts.** The server must know
   the user's public IP and TCP port and the TLS-terminating hops. That
   requires a documented reverse-proxy/WAF setup that preserves
   `X-Forwarded-For` (and a source-port-capable proxy; HMRC specifically
   warns common load balancers do not preserve the port) and a configurable
   trusted-proxy list. Deriving the public IP from a spoofable header is not
   acceptable; `Gov-Vendor-Forwarded` must reflect real hops.
3. **Self-hosted, LAN-only installs are a real limitation.** HMRC says if
   the client-to-server connection is over a private network the public
   IP/port cannot be collected, and missing data must be agreed with HMRC.
   Warehouse² is deployed on customer networks. The feature therefore needs
   a deployment prerequisite (public-facing HTTPS entry point or an
   HMRC-accepted omission) and a self-test against HMRC's Test Fraud
   Prevention Headers API. Do not ship a silent blank header; fail the
   submission with a clear configuration message.
4. **No licence key is normal for self-hosted installs.** `Gov-Vendor-License-IDs`
   has no value if there is no licence on the device; this is a missing-data
   conversation with HMRC, not something to fake.
5. **Treat header data as personal data.** It includes user identifiers,
   IP, device id and screens. Add a privacy-notice line explaining HMRC's
   lawful collection, keep it out of ordinary logs/audit (`Authorization`,
   tokens and raw header dumps never logged), and retain only what audit
   needs. HMRC publishes a DPIA and cites the 2019 regulations.
6. **Test it as its own concern.** Build the header builder as a pure,
   unit-tested function (percent-encoding, lists, timestamps, required set
   per connection method) and use HMRC's validator API in the sandbox before
   production approval. In CI, fake the transport; no test opens a socket or
   has real credentials.

## 5. Digital links and digital records

Source: VAT Notice 700/22, Making Tax Digital for VAT (the notice gives
parts of the rules force of law under SI 2018/261 and SI 2021/986).

- Functional compatible software must keep the required digital records,
  prepare the VAT return from them, and communicate with HMRC digitally via
  the API.
- The "electronic account" includes designated records (business name,
  principal place of business, VAT number, accounting schemes; supplies
  made and received with time of supply, value, VAT rate; and the VAT
  account).
- **Digital links:** once data is in the electronic account, any further
  transfer, recapture or modification must be digital. Manually transferring
  data between programs is not acceptable. A digital link is an electronic
  transfer/exchange between software; HMRC's examples include API
  connections, linked spreadsheet cells, emailing a spreadsheet that is
  imported into another product, and moving a set of digital records on a
  portable device. Copying and pasting / re-keying is not a digital link.

**Effect on Warehouse²:**

- A direct submission is the cleanest digital link we can have: invoices
  and purchase documents are entered as digital records, the ledger and
  `compute_vat_return` produce the boxes from those stored amounts, and the
  same result is sent to HMRC by API. No spreadsheet or manual keying sits
  in that chain.
- Therefore the submit endpoint must **only send the result of
  `compute_vat_return` for the obligation period**, never boxes edited or
  pasted by a user. If a correction is needed, it is a posted adjustment in
  the ledger that moves the next computed return; the submission is a
  snapshot of that calculation.
- The existing CSV export remains valid and useful — HMRC accepts file
  import/transfer as a digital link — **provided the receiving bridging
  tool imports the file**. A person reading the CSV and typing figures into
  another product is not a digital link. We should say "CSV for bridging
  software" on the export and point MTD users at the in-product submit.
- Warehouse² cannot certify the customer's entire digital journey (e.g. a
  spreadsheet of sales imported by hand before it reaches us). Marketing
  should say our part is a digital link, not blanket compliance. The gap
  analysis's "say so in marketing" needs that qualification.

## 6. How Xero and Sage handle it

Public product information, not a code audit — all vendors must meet the
same HMRC API, OAuth and header rules.

| | Xero (UK) | Sage (UK) |
| --- | --- | --- |
| Positioning | "MTD-compatible"/HMRC-recognised software; VAT and MTD for Income Tax in one product | "Making Tax Digital Compatible"/"HMRC-recognised for Making Tax Digital"; Sage Accounting is the MTD VAT product alongside Sage 50 etc. |
| Return preparation | Invoice/bill data builds the return; drill into the transactions behind each box; supports standard, flat rate and cash schemes (Xero) | VAT tracked in Sage Accounting; "MTD-compliant… makes your VAT returns simple to submit"; Sage Copilot helps check and file |
| Filing | "File your MTD VAT return straight to HMRC from Xero, with no portal and no rekeying"; HMRC obligations/due dates shown | VAT returns submitted from the software (HMRC connection set up in product); marketing highlights HMRC-recognised MTD compliance |
| Digital links | Dedicated digital-links guide: API, file import, spreadsheet links are links; copy/paste/typing is not; cloud accounting removes the need for multiple links | Same HMRC rules apply; the product is the record-keeping and filing system |
| Trust signal | HMRC-compatible software list; direct submission receipt in product | HMRC-compatible list; direct submission from product |

Sources: Xero's VAT return product page, MTD software page and digital-links
guide (published 16 Dec 2026); Sage's Accounting and Making Tax Digital
pages; GOV.UK find-software page (updated 1 May 2025), which explains the
compatible-software / bridging choice and the 18-month authority.

**What they prove is table stakes:** a visible HMRC connection with
reconnect, obligations/due dates, the return computed from the same records
with drill-down, direct submission with a stored receipt, and a digital
link throughout. Xero says bridging is allowed but "works best as a
short-term bridge rather than a permanent setup" — the same position this
design takes: keep CSV export, build direct submission.

## 7. Direct against HMRC or a bridging provider?

**Bridging software** (GOV.UK's term) connects non-compatible software
(such as spreadsheets) to HMRC's systems, typically by file upload and an
OAuth connection owned by the bridging vendor. The customer exports data,
imports it into the bridging tool, and the tool files. HMRC allows it and
lists bridging products separately from record-keeping software.

| Option | What it means | Pros | Cons |
| --- | --- | --- | --- |
| **A. Direct HMRC API (recommended)** | Warehouse² is the HMRC-connected product: own OAuth app, fraud headers, obligations, submit, receipts. | Single journey; API is the digital link; no per-return fee; owns the UX and the data; eligible for the compatible-software list; matches Xero/Sage; HMRC API is free to use. | Production approval and ongoing header compliance (ongoing ownership); OAuth + fraud-header engineering; self-hosted credential/header issues (D2/D3); API 1.0 is marked beta. |
| B. Reseller/bridging route | Recommend or partner with a bridging product; keep the CSV export and make it cleaner for that product. | Fastest to tell customers "file with X"; no HMRC approval; no OAuth/headers. | Not in-product; customer pays a third party per filing; split UX and data leaving the ERP; our CSV has to remain perfect for it; product still not "MTD-compatible software" itself; partner viability/commercial terms unknown. |
| C. White-label/bridging API | A provider's API files on our behalf (we still call them, they hold HMRC credentials). | HMRC compliance/headers handled by provider; less engineering than A. | Most bridging products are end-user tools without an OEM API; commercial deal, per-return cost, third-party data processing and availability; the digital link ends at the provider; still not compatible software ourselves. Needs market validation before counting as an option. |
| D. Status quo (CSV only) | ADR-0021 as written. | No work. | The gap analysis's adoption blocker remains; customers must buy bridging; every competitor files in-product. |

**Recommendation: A.** Warehouse² already keeps the records and computes
the return; the final transfer is the only missing link, and HMRC's API is
designed for exactly this software. The cost is real but bounded, and the
long-lead part (production approval) is process rather than code. Choose B
only if Matt decides direct is out of scope for now; choose C only after
confirming a provider actually offers an OEM API. The deployment/credential
questions in §4 and §11 decide whether A is done directly from each
self-hosted install or through a thin vendor-hosted OAuth relay (still A's
API flow, with the relay solving secret storage and public callback).
Bridging is not a substitute for fixing the CSV it depends on, so keep the
CSV export either way.

## 8. Proposed design (if the recommendation is accepted)

### 8.1 Domain and configuration

New domain package `backend/app/domains/finance/mtd/`: `models.py`,
`schemas.py`, `service.py`, `hmrc.py` (HTTP client + payload mapping),
`oauth.py`, `fraud.py` (header builder), `routes.py`. It reads reporting's
`compute_vat_return`, the identity actor/permissions, and the company profile
VRN; it writes only its own tables.

Configuration comes from environment/settings, never the database or the
browser: `HMRC_MTD_CLIENT_ID`, `HMRC_MTD_CLIENT_SECRET`, `HMRC_MTD_REDIRECT_URI`,
`HMRC_MTD_ENVIRONMENT` (`sandbox`|`production`; tests force sandbox; production
requires an explicit non-default), plus proxy/public-deployment settings
(trusted proxies, vendor public IP, product/version strings). If the HMRC
application is owned per customer (D2), the same keys are per install. App
version is already part of the build; it feeds `Gov-Vendor-Version`.

Use stdlib `urllib.request` (the repo's existing outbound HTTP pattern) with
a bounded timeout; inject a transport interface in tests. No `httpx` runtime
dependency for this.

### 8.2 Data model (sketch — not built)

`hmrc_mtd_connection` (singleton, `id = 1`, constraint; mirrors the other
company settings):

- `vrn` — String(12) NOT NULL, normalised (strip `GB`/spaces; 9 digits or
  9+3 branch). Snapshot of the company VAT number at connection; if the
  company profile VRN later differs, block submission and ask for reconnect.
- `status` — `CONNECTED | REAUTH_REQUIRED | DISCONNECTED` (check).
- `access_token_encrypted`, `refresh_token_encrypted` — Text NULL with
  `enc:v1:` check, encrypted with `FieldCipher`; never returned by any API,
  never audited, never logged.
- `scopes` — String(100) NOT NULL (granted scopes, must contain `read:vat`
  and `write:vat` for submit).
- `access_token_expires_at`, `refresh_token_expires_at`, `connected_at`,
  `connected_by`, `last_refreshed_at`, `updated_by`, `version`, timestamps.
- No token data in the audit trail; audit records only connection state
  changes (`mtd.connection_connected`, `mtd.connection_disconnected`,
  `mtd.connection_reauth_required`).

`hmrc_oauth_state` — short-lived CSRF/state records: `state_hash` PK,
`initiated_by`, `created_at`, `expires_at` (10 minutes), `consumed_at`.
Single-use; bound to the signed-in actor; consumed before exchanging the
code. The raw state goes only to HMRC and back.

`mtd_vat_submission` — one row per submission attempt:

- `id` uuid PK; `vrn` String(12); `period_key` String(4) NOT NULL;
  `obligation_start`, `obligation_end`, `due_date` dates; `status`
  `SUBMITTING | SUBMITTED | FAILED | UNKNOWN` (check).
- `box1`…`box5` Numeric(18,2); `box6`…`box9` Numeric(18,0) — the exact
  HMRC values sent. (Same computation as `compute_vat_return`; these
  columns are a legal snapshot, not a second calculation.)
- `request_body` JSONB (exact JSON sent), `response_body` JSONB NULL,
  `http_status` int NULL.
- `hmrc_form_bundle_number`, `hmrc_processing_date`, `hmrc_payment_indicator`,
  `hmrc_charge_ref_number`, `receipt_id`, `receipt_timestamp`,
  `x_correlation_id`, `error_code`, `error_message` (bounded).
- `created_by`, `created_at`, `updated_by`, `updated_at`.
- Partial unique index on `(vrn, period_key) WHERE status IN
  ('SUBMITTING', 'SUBMITTED', 'UNKNOWN')` — the database refuses a second
  attempt while an earlier one is unresolved or successful. `FAILED` rows
  do not block a retry; `SUBMITTED` rows never allow resubmission of the
  same period.

`hmrc_mtd_connection.vrn` vs company profile: no change to the documents
domain in this slice; validation of the profile field is done before
connecting (the field stays free text for other uses). If Matt wants the
profile to store a validated VRN, that is a small documents-domain change,
not required here.

### 8.3 API surface (v1)

All under `/api/v1/vat-mtd`; auth required; same `Page`/`PageMeta`,
`require_idempotency`, ETag helpers as the rest of the API.

| Method and path | Permission | Behaviour |
| --- | --- | --- |
| `GET /status` | `accounting:vat:mtd:view` | Connection state (connected, reauth required, disconnected), masked VRN, granted scopes, token expiry (no tokens), last submission summary, deployment header-readiness flag. |
| `POST /connect` | `accounting:vat:mtd:manage` | Creates a single-use state and returns `{authorization_url}`; browser navigates to HMRC. Audit start optional. |
| `GET /callback?code&state` | authenticated; state bound to actor | Validates/consumes state, exchanges code at HMRC token endpoint, stores encrypted tokens, status CONNECTED, audits. Redirects to the VAT page. Errors show a fixed, non-leaking message. |
| `DELETE /connection` | `accounting:vat:mtd:manage` | Clears tokens and sets DISCONNECTED; audits. No HMRC-side revoke call (HMRC journey/portal handles authority withdrawal). |
| `GET /obligations?from=&to=&status=` | view | Live HMRC call (max 366-day window), returns obligations with period start/end/due/status/received; `periodKey` is returned for software use and the UI does not display it. No caching beyond the request. |
| `GET /obligations/{periodKey}/return` | view | Computes `compute_vat_return(obligation.start, obligation.end)` for an open obligation and returns the boxes, breakdown, due date and any scheme warning from customer information. Read-only; does not write a submission. |
| `POST /obligations/{periodKey}/submit` | `accounting:vat:mtd:submit` | Requires `require_idempotency` and an explicit `{ "declared": true }` declaration. Creates the SUBMITTING row and commits, then calls HMRC (no worker). Maps 201 to SUBMITTED + receipt, 400/403 to FAILED, timeout/5xx to UNKNOWN. Returns the submission row. |
| `GET /submissions`, `GET /submissions/{id}` | view | History and receipt detail; never returns tokens. |
| `POST /submissions/{id}/reconcile` | submit | For UNKNOWN/SUBMITTING rows: queries HMRC obligations/view return; resolves to SUBMITTED if HMRC has the period, else marks FAILED if definitely not submitted; audits. This is the only path back to a retry. |

The existing `/api/v1/reports/financial/vat-return` and CSV export stay
exactly as they are. The new endpoints are additive; the VAT report page
gains an HMRC submission panel rather than replacing the report.

### 8.4 Submission flow

1. User opens VAT return → HMRC panel shows connection; if disconnected,
   connect (OAuth). If `REAUTH_REQUIRED`, show reconnect.
2. Panel lists open obligations from HMRC (and maybe recently fulfilled);
   user picks one. UI shows period start/end/due from the obligation, never a
   typed period.
3. `GET .../return` computes the boxes from posted records for that exact
   period; shows the same boxes as the existing return, breakdown and scheme
   warning. If the customer is on Flat Rate Scheme (or any unsupported
   configuration), submission is blocked with a clear message (D4).
4. User ticks the declaration; UI sends submit request with the current
   browser-collected fraud context. The server:
   - validates permission, VRN match, connection (refresh access token if
     needed; if refresh fails → `REAUTH_REQUIRED`, 409);
   - recomputes the return **server-side** from the obligation period and
     compares/ignores any client-sent figures (the client never sends
     figures; it only names the periodKey);
   - builds the payload (Box 1…9 + finalised true), inserts `SUBMITTING`
     row in a committed transaction;
   - builds the 16 fraud headers from the **same request** + browser context
     + server/vendor config, sends the POST with `Authorization: Bearer`
     and the platform request id; HMRC's `X-CorrelationId` response
     header is stored; bounded timeout, `finalised` true;
   - on 201: stores body + receipt headers, status SUBMITTED, audits
     `mtd.vat_submitted`, returns it; on 400/403: status FAILED, bounded
     error, audits `mtd.vat_submit_failed`; on timeout/5xx/connection
     reset: status UNKNOWN, audits; returns 502/504-style problem with the
     submission id so the client can reconcile.
5. Never automatically retry the POST. Retry is only allowed after
   `reconcile` shows the period is not fulfilled. The partial unique index
   enforces this at the database even if the UI is wrong.

### 8.5 Error mapping

| Situation | Row state | UI / operator |
| --- | --- | --- |
| 201 with form bundle + receipt | SUBMITTED | Show receipt (`formBundleNumber`, `processingDate`, receipt reference/timestamp); refresh obligations. |
| 400 `INVALID_REQUEST` with field errors | FAILED | Show bounded field messages; fix data/return and retry. |
| 403 (authorisation/VRN/scope) | FAILED | Point to reconnect/authority; do not retry blindly. |
| Timeout / connection reset / 5xx | UNKNOWN | "We could not confirm"; reconcile action; no resubmit until resolved. |
| Process dies mid-request | row stays SUBMITTING | Same reconcile path; reconcile sees open/fulfilled period and resolves. |
| Duplicate attempt on same period | database refuses (409) | Show existing submission; reconcile if unresolved. |

### 8.6 Permissions and audit

Three scopes in `PERMISSION_CATALOGUE` (catalogue version bump, role bundles
and version-asserting tests to update as usual):

- `accounting:vat:mtd:view` — status, obligations, return preview, history.
  Granted like `reports:financial:view` (FINANCE, SUPERVISOR, VIEWER).
- `accounting:vat:mtd:manage` — connect/disconnect and reconcile; FINANCE
  only; add a sensitive prefix (`accounting:vat:mtd:`) so it is MFA-gated,
  like `accounting:settings:edit`.
- `accounting:vat:mtd:submit` — submit; FINANCE only; same sensitive prefix
  recommendation; decide ADMINISTRATOR/BREAK_GLASS (D6).

Audit events: `mtd.connection_connected`, `mtd.connection_disconnected`,
`mtd.connection_reauth_required`, `mtd.vat_submitted`,
`mtd.vat_submit_failed`, `mtd.vat_submission_reconciled`. Never log or
audit tokens, client secret, `Authorization`, or raw multi-factor hashes.
Entity types `hmrc_mtd_connection` / `mtd_vat_submission`.

### 8.7 UI

On `features/reporting/vat-return-page.tsx` (design system per feature 38):
a "HMRC submission" panel showing connection state and the connect/
reconnect action; an obligations list with period/due/status; a computed
preview matching the existing return; a declaration checkbox; a submit
button with a confirmation; a receipt card after success; and a history
list. Use the existing accessible components, StatusPill, Panel, and the
route's existing export action. Do not add an HTML form that lets someone
type box values.

## 9. Build slices (proposed)

Each slice is a reviewable PR; slices 1–3 can be built while HMRC's
production approval is in progress, but slice 7 cannot go live without it.

1. **Slice 0 — decisions and ADR.** Matt resolves D1–D10; write the ADR that
   supersedes ADR-0021; confirm rule IDs against the canonical model. No
   code.
2. **Slice 1 — HMRC connection only.** Settings keys; `hmrc_mtd_connection`
   and `hmrc_oauth_state` tables plus migration; `accounting:vat:mtd:view`
   and `:manage` scopes/bundles/catalogue version; OAuth start/callback/
   status/disconnect; FieldCipher-encrypted tokens; refresh, single-use
   state, reauth state; audit; fake HMRC OAuth in tests. Exit: connect in
   sandbox, see status, disconnect; no filing endpoints yet.
3. **Slice 2 — obligations, preview and the fraud-header builder.** HMRC
   client for obligations and customer information; `GET /obligations`,
   `GET /obligations/{periodKey}/return`; browser client-context collection;
   `fraud.py` header builder; deployment/proxy configuration; validator
   runbook. Exit: sandbox obligations and a computed preview for an
   obligation period; HMRC Test Fraud Prevention Headers API passes on a
   supported deployment; Flat Rate Scheme warning/block.
4. **Slice 3 — submit and receipt.** `mtd_vat_submission` table and state
   machine; submit endpoint with server-side recompute, declaration,
   `SUBMITTING`/`SUBMITTED`/`FAILED`/`UNKNOWN`; receipt storage; payload
   mapping; `require_idempotency`; partial unique index; audit; UI
   declaration/submit/receipt. Start the HMRC support-team contact and
   questionnaires once sandbox testing is complete. Exit: sandbox submit
   returns a receipt and stores it; 400/403/timeout paths tested.
5. **Slice 4 — reconciliation, history and error UX.** Reconcile endpoint
   and UI (unknown/submitting), submission history, reconnect handling,
   obligations refresh; no blind retry. Exit: simulated timeout resolves by
   reconcile; duplicate period refused.
6. **Slice 5 — base-currency box prerequisite (coordinate with 32B).**
   Switch `compute_vat_return` and its screen/CSV to base twins, including
   EUR/JPY/BHD tests; only then enable submit for FC documents. Can be
   merged before slice 3 or as its own small slice; do not enable submission
   ahead of it.
7. **Slice 6 — optional reads (only if D-decisions want them).** View VAT
   return, liabilities, payments, penalties; separate UI panels; no
   payment initiation.
8. **Slice 7 — HMRC production go-live.** Production credentials; SDSTeam
   contact within 2 weeks of testing; two questionnaires; about 10 working
   days; terms of use; live submission with a VRN; request listing on the
   compatible-software page; privacy notice/DPIA check; deployment and
   support runbook.

### 9.1 Proposed rule IDs and tests (provisional)

Rule IDs are provisional until confirmed against the canonical model and
added there. Tests are named for the rule, e.g.
`test_MTD_04_submit_uses_declared_boxes`:

| Rule | Requirement | Example test |
| --- | --- | --- |
| MTD-01 | One HMRC connection per company; tokens encrypted at rest (`enc:v1:`), never returned, never audited/logged; disconnect clears tokens. | `test_MTD_01_tokens_encrypted_and_never_returned` |
| MTD-02 | OAuth state is random, single-use, bound to the initiating user, expires in 10 minutes; the HMRC journey is never altered; callback validates before exchanging the code. | `test_MTD_02_oauth_state_single_use_and_bound` |
| MTD-03 | Access tokens refresh before expiry; a 401 triggers one refresh; refresh failure/single-use reuse or 18-month expiry sets `REAUTH_REQUIRED` and blocks submit. | `test_MTD_03_expired_refresh_requires_reconnect` |
| MTD-04 | Submission period is an HMRC open obligation's `start`/`end`/`periodKey`; user-typed periods are not accepted; only open obligations can be submitted; periodKey is never displayed. | `test_MTD_04_submit_rejects_closed_obligation_and_typed_period` |
| MTD-05 | Payload is computed server-side from `compute_vat_return`; client cannot send box values; Box 1–9 map as specified; `netVatDue` is absolute; Box 6/7 whole pounds; `finalised` true only after declaration. | `test_MTD_05_payload_mapping_and_declaration_required` |
| MTD-06 | Every `WEB_APP_VIA_SERVER` fraud prevention header is sent with the exact format; missing / unconfigured deployment fails closed with a clear error; no placeholder values; proxy hops reflected. | `test_MTD_06_fraud_headers_all_required_and_fail_closed` |
| MTD-07 | Submission runs only on the user's request path; no worker/background submit; timeout/5xx leaves `UNKNOWN`; no automatic POST retry; reconcile must resolve before retry. | `test_MTD_07_no_blind_retry_after_unknown` |
| MTD-08 | Successful submission stores an immutable box snapshot + HMRC receipt headers/body and audit; same VRN + period cannot be submitted twice; `FAILED` allows a retry; `UNKNOWN` does not. | `test_MTD_08_receipt_stored_and_duplicate_period_refused` |
| MTD-09 | Direct submission is the same calculation as the screen/CSV (digital link): no manual box edit, no CSV round-trip; CSV export unchanged. | `test_MTD_09_submitted_boxes_equal_screen_return` |
| MTD-10 | Flat Rate Scheme or unsupported scheme detected via customer information blocks submission with a clear message. | `test_MTD_10_unsupported_vat_scheme_blocks_submit` |
| MTD-11 | `accounting:vat:mtd:view/manage/submit` enforced; manage/submit MFA-gated; denial tests; audit events recorded; no secrets in audit. | `test_MTD_11_permission_denial_and_audit` |
| MTD-12 | Foreign-currency documents: boxes use base-currency twins; EUR/JPY/BHD cases; Box 3/5 identities hold; FX postings never enter VAT boxes. | `test_MTD_12_fc_vat_boxes_use_base_amounts` |
| MTD-13 | Sandbox vs production selection is explicit; tests never call HMRC over the network; production base URL cannot be selected by default in tests. | `test_MTD_13_environment_selection_and_no_network_in_tests` |

## 10. Interaction with feature 32 multi-currency

HMRC's VAT return is in **sterling**: Boxes 1–9 are GBP amounts. Feature 32
is moving documents to document currency with base-currency twins and a
base-only GL (ADR-0048 D1, FX-01; 32B design).

Today `compute_vat_return` sums `line.vat_amount`, `line.net_amount`,
`charge.vat_amount`, `charge.effective_amount` and debit-note amounts.
Those columns are GBP today; after 32B they are document currency for FC
documents. **They cannot be the source of HMRC boxes once FC documents
exist.** The submission must use the base amounts:

- Boxes 1/4: base VAT on sales/purchases and credit/debit notes
  (`line_vat_total_base`, `charge_vat_total_base`, `vat_total_base`) —
  i.e. the sterling VAT posted to the ledger; the FC VAT is what prints on
  the invoice (32B §6.1).
- Boxes 6/7: base net values of included supplies (base net twins), then
  the existing whole-pound truncation applied to the **GBP** figure.
- Box 5 = Box 3 − Box 4 signed in the report, absolute to HMRC; currency
  conversion never changes that identity.
- FX differences from paying/settling FC invoices are exchange-difference
  postings (32B FX-04/FX-08), never VAT; they do not enter any box.
- Use the document-date (tax point, ADR-0044) rate stored on the document;
  never a current/revaluation rate for VAT boxes. Revaluation does not
  restate VAT.

**Sequencing and ownership:** the box-source switch belongs with 32B (or a
small prerequisite slice) because it changes `compute_vat_return` for the
CSV and screen too. The MTD OAuth/obligations slices can be built before it,
but **submission must be gated** until the boxes read base amounts; no
foreign-currency tenant should be able to file GBP-naive boxes. Add
regression tests for EUR, JPY (0 minor units) and BHD (3 minor units)
documents showing Box 1/4/6/7 equal the GBP base twins, not FC amounts, and
that Box 3/5 identities hold. This interaction is why MTD should not be
built before 32B's base amounts are real, even though its connection slice
can wait in parallel.

## 11. Risks, limits and open questions

- **Production approval is external and slow.** HMRC's 10-working-day
  outcome, questionnaires, terms of use and a live submission are on the
  critical path to go-live; start early, assign an owner (D2/D8).
- **Fraud header compliance is permanent.** Monthly status emails,
  manual/automated checks, fines/blocking if wrong. A self-hosted product
  makes headers a deployment concern (D3), not just code.
- **Self-hosted client secret and redirect URI** (D2): shipping a client
  secret to every install makes it extractable; a vendor-hosted relay is an
  architectural and privacy decision, not a small tweak. Decide before
  slice 1.
- **VAT scheme coverage** (D4/D5): flat rate, cash accounting, annual
  accounting and boxes 2/8/9 are not supported by today's calculation; a
  submission feature must not file a wrong return for those customers.
  Customer information detects Flat Rate Scheme; we still need a decision
  for cash/annual and EC/NI boxes.
- **HMRC API version 1.0 is labelled beta**; HMRC changes the OAuth journey
  without notice and may change API behaviour. Pin versions in one client
  module, monitor release notes, keep contract tests.
- **No amend in API** (D10): users will ask; the design must send them to
  HMRC's correction process / next return.
- **Tokens and secrets**: encryption at rest with `FieldCipher`; key rotation
  and backup/restore includes the key (existing X-16 dependency); a lost key
  means reauthorisation, not data loss; never put tokens in logs/audit.
- **Unresolved submission state**: SUBMITTING/UNKNOWN rows block the period
  until reconciled; reconciliation must be clear in the UI and audited.
- **Rate limits / availability**: obligations on demand; submission no
  automatic retry; timeouts bounded; HMRC outage shows a clear error.
- **Privacy**: fraud header data; privacy notice and DPIA consideration;
  data residency/hosting decision if a relay is used.

## 12. Sources

All accessed 2026-12-27. Where a page is older than six months it is still
the current published version at the canonical URL (noted).

- HMRC Developer Hub, **VAT (MTD) API** (version 1.0 — beta; last updated
  09 December 2026), including its OpenAPI definition:
  <https://developer.service.hmrc.gov.uk/api-documentation/docs/api/service/vat-api/1.0>
  and <https://developer.service.hmrc.gov.uk/api-documentation/docs/api/service/vat-api/1.0/oas/file>
- HMRC **VAT (MTD) End-to-End Service Guide** v8.0, updated 23 June 2026
  (production approvals, minimum functionality, testing, software choices):
  <https://developer.service.hmrc.gov.uk/guides/vat-mtd-end-to-end-service-guide/>
  and its set-up / obligations / hints pages.
- HMRC Developer Hub, **Authorisation — user-restricted endpoints**
  (OAuth 2.0 Authorization Code, PKCE optional, 4-hour access / single-use
  refresh / 18-month reauthorisation):
  <https://developer.service.hmrc.gov.uk/api-documentation/docs/authorisation/user-restricted-endpoints>
- HMRC Developer Hub, **Send fraud prevention data**, guide version 3.3
  (27 January 2025 — current published version):
  <https://developer.service.hmrc.gov.uk/guides/fraud-prevention/> and
  **Web application via server**:
  <https://developer.service.hmrc.gov.uk/guides/fraud-prevention/connection-method/web-app-via-server/>
  and **Getting it right**:
  <https://developer.service.hmrc.gov.uk/guides/fraud-prevention/getting-it-right/>
- HMRC, **VAT Notice 700/22: Making Tax Digital for VAT** (digital records,
  digital links, §3.2.1 and §3.3):
  <https://www.gov.uk/government/publications/vat-notice-70022-making-tax-digital-for-vat/vat-notice-70022-making-tax-digital-for-vat>
- GOV.UK, **Find software that's compatible with Making Tax Digital for
  VAT** (updated 1 May 2025; compatible vs bridging software, 18-month
  authority):
  <https://www.gov.uk/guidance/find-software-thats-compatible-with-making-tax-digital-for-vat>
- Xero UK, **VAT Return Software / file VAT online**:
  <https://www.xero.com/uk/accounting-software/submit-vat-online/>;
  **MTD software**: <https://www.xero.com/uk/accounting-software/mtd-software/>;
  **Digital links for Making Tax Digital** (published 16 December 2026):
  <https://www.xero.com/uk/guides/digital-links-for-mtd/>
- Sage UK, **Sage Accounting**:
  <https://www.sage.com/en-gb/sage-business-cloud/sage-accounting/>;
  **Making Tax Digital**:
  <https://www.sage.com/en-gb/making-tax-digital/>
- Repository: `plans/warehouse2-erp-core/GAP-ANALYSIS-PLUGINS.md`,
  `docs/adr/0021-vat-return-export.md`,
  `plans/warehouse2-erp-core/features/21 - reporting and dashboard.md`,
  `plans/warehouse2-erp-core/features/32 - multi-currency.md`,
  `plans/warehouse2-erp-core/features/32B - document currency and pricing.md`
  (in review), `backend/app/domains/reporting/vat.py`.
