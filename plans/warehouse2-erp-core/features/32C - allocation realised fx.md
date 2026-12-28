# Feature 32C — Allocation realised exchange differences (feature 32, slice 4)

**Status:** DRAFT for review — design only, no implementation code until
Wizbit has reviewed (brief of 27 Dec 2026). Decisions below are
recommendations awaiting the reviewer's veto, not settled facts.
**Parent:** [32 — Multi-Currency](32 - multi-currency.md), build order slice 4
("AR/AP allocation realised FX").
**Predecessors:** [32A — currency reference and rate feed](32A - currency reference and rate feed.md) (merged),
[32B — document currency and pricing](32B - document currency and pricing.md) (slices 2+3, merged as PR #41 / `5acd467`).
**Decisions:** [ADR-0048](../../../docs/adr/0048-multi-currency-base-gl.md) D1, D2, D4, D5;
[ADR-0040](../../../docs/adr/0040-unapplied-party-credit.md) (unapplied party credit);
[ADR-0041](../../../docs/adr/0041-credit-on-account-reconciliation.md) (credits sit on account until reconciled — see Q1);
[ADR-0022](../../../docs/adr/0022-sales-invoice-write-offs.md) (write-offs);
feature 32 rules FX-01, FX-02, FX-04 (rate fields), FX-06, FX-07.
**Drafted:** 2026-12-27, against `main` @ `5acd467`.

## 1. Scope

### In scope

1. Payments and receipts gain a header rate (`currency_code`,
   `exchange_rate`, `rate_source`) resolved at the payment date (FX-06,
   ADR-0048 D4) and a base-currency twin amount frozen at posting.
2. Realised exchange difference when an allocation settles part or all of an
   invoice: measured against the invoice's **booked** base value (the `*_base`
   twin frozen at posting, 32B D-B6), posted to `FX_REALISED` / system
   account `5180` (32B D-B8) — a pure base-currency journal, no currency on
   `journal_line` (FX-01, ADR-0048 D1).
3. Every allocation source: cash payments and receipts (full and
   part-payments), party-credit application (unapplied cash and credit-note
   excess), debit-note application, credit-note application to its original
   invoice, and sales write-offs.
4. Base values on `party_credit` so unapplied credit carries its origin
   frozen base — the input FX-08 (slice 6) revaluation will need.
5. The accounting invariants: AR/AP control accounts agree with the aged
   listings on booked base, and the trial balance balances through
   foreign-currency flows (section 8).
6. API fields, one migration, the `multi_currency_enabled` choke points,
   rule-ID tests.

### Out of scope

- FC bank accounts, statement import and transfers at dealt rate (slice 5);
  a payment's rate in this slice is the feed/manual rate, not a dealt rate.
- Monthly revaluation, `FX_UNREALISED` callers, the close guard and the
  revalued-base aged column (slice 6, FX-08).
- Credit/commitment limits and exposure in base (slice 7); credit exposure
  keeps summing document currency until then.
- Reporting-view versioning and base columns on the aged API response
  (slice 8) — slice 4 computes the base tie-out internally (Q7).
- Feature 29 contra/set-off in foreign currency (Q8), FC payment runs
  (slice 5, pain.001), dual-amount journals and FC trial balance (ADR-0048
  D1 out of scope), triangulation through a third currency.

## 2. What exists today (verified 2026-12-27, `main` @ `5acd467`)

**Payments and allocations** (`backend/app/domains/finance/payments/`)

- `payment` (`models.py:96-246`): `currency_code String(3) DEFAULT 'GBP'`
  (`:112-114`) is the only currency column; `amount`, `allocated_amount`,
  `unallocated_amount` are `Money` (`:176-185`) with
  `CHECK allocated + unallocated = amount` (`:243-246`). No `exchange_rate`,
  no base twin. `post()` and `post_receipt()` hard-code `currency_code="GBP"`
  (`services.py:756`, `:1059`).
- `payment_allocation` (`models.py:367-460`): `amount Money` only
  (`:406`), `source_type IN ('CASH','PARTY_CREDIT','DEBIT_NOTE')`, exactly
  one invoice side (`:429-433`), positive amounts (`:419`), `ACTIVE` /
  `REVERSED` status, two partial unique indexes for active duplicates
  (`:442-460`). **No rate, no base, no link to a rate snapshot.**
- `party_credit` (`models.py:283-364`): `amount` / `applied_amount`,
  `remaining_amount = amount − applied_amount` (`:359-364`), one credit per
  payment (`source_payment_id` UNIQUE, `:314-331`); credit-note credits have
  it NULL. No currency, rate or base.
- `PaymentService` (`services.py`): one write path — `post` (`:624-950`),
  `post_receipt`, `apply_credit` (`:1435-1556`), `apply_debit_note`
  (`:1558-1696`), `apply_customer_credit` (`:1810+`), `reverse`
  (`:1264-1431`), `reverse_standalone_allocation` (`:1698-1808`).
  `open_balance` (`:580-582`) and `active_allocated_amount` (`:570-578`)
  are document-currency only. Part-payments already work: any amount
  `<= open_balance` (bounds at `:2198-2235`); overpayment becomes
  `PartyCredit` (`:881-896`); P2P-22 keeps the whole payment within open AP
  unless `is_prepayment` (`:2475-2516`).
- **Allocation posts no journal today.** Only `post`, `post_receipt` and
  `reverse` call `JournalPostingService` (`services.py:867`, `:1180`,
  `:1369`): one aggregated `Dr AP/AR control` / `Cr/Dr BANK` pair for the
  full cash amount (`:838-878`, `:1157-1179`), built by aggregating lines
  per (account, dimensions). `apply_credit` and `apply_debit_note`
  deliberately post nothing — in GBP the control balance already matches
  once the subledger rows move.

**Sales side** (`backend/app/domains/sales/invoices/`)

- `open_balance` (`balances.py:64-71`) =
  `grand_total − Σ ACTIVE PaymentAllocation − Σ credit_note.applied_amount
  − Σ ACTIVE WriteOffAllocation.amount` — all document currency.
- Credit-note issue (`services.py:721-948`) **auto-applies** to the original
  invoice: `applied = min(grand_total, max(open_before, 0))` (`:814-817`),
  stored on the note header (`applied_amount` / `unapplied_amount`,
  `models.py:209-214`), excess becomes a customer `PartyCredit` (`:875-894`).
  This contradicts ADR-0041 DEC-17 — was a stop-and-ask; **Q1 answered**
  (Matt: the note allocates to its invoice, so the code's auto-apply is
  what the design builds to).
  The note refuses a currency different from the original invoice
  (`services.py:770-779`) — the precedent for refusing cross-currency
  allocation (Q2).
- Write-offs (`writeoffs.py:103-278`): `Dr WRITE_OFF / Cr AR` at the raw
  document amount (ADR-0022's fixed two lines), `WriteOffAllocation.amount`
  (`sales/invoices/models.py:745-808`) has no base.

**Aged listings and trial balance**

- `AgedReportService` (`reporting/aged.py:240`): AR rows sum
  `open_balance` (`:281`), AP rows sum `PaymentService.open_balance`
  (`:347`), grouped by snapshotted control account (`:271`, `:337`) —
  **document currency only; no base column exists** (`reporting/schemas.py:203-296`).
- Reconciliation (`aged.py:620-679`) claims a tie only at
  `as_of == today`, with the identity
  `aged_total + unapplied_credit + debit_notes + residual_other == tb_balance`
  where `tb_balance = AccountService.get_balance(control, as_at)` (`:649`).
  Pinned by `test_R2R_42_aged_*` (`tests/reporting/test_aged_vat.py:768-865`,
  `tests/finance/test_payment_runs.py:571-600`). Every component is FC today,
  so the identity only holds because FC = base.
- Trial balance (`reporting/gl_reports.py:581-642`) sums base-currency
  `journal_line` debits/credits; balance is guaranteed by
  `JournalPostingService._validate_lines` (`ledger/service.py:2413-2508`,
  `total_debit != total_credit` → 422, `:2499-2507`) plus per-builder
  asserts (`sales/invoices/services.py:2089`, `purchasing/invoices/services.py:1532`).
  No FC document flow has a TB test yet.

**Already landed from slices 2+3 (PR #41)** — see section 3.

- Migration head: `20261227_0060_document_currency_and_pricing.py` — verified
  as the single head of the revision chain on `main` @ `5acd467`; the only
  open PR (#42) is frontend-only. **Next free number: `20261227_0061`.**
  Renumbered during implementation: `main` took `20261227_0061` for the
  generated reporting views (PR #51), so slice 4a uses `20261227_0062`.
- `PERMISSION_CATALOGUE_VERSION = "2026-12-26.17"`
  (`identity/policy.py:1568`, asserted in 6 test files).
- Payment/receipt route scopes: `purchasing:payment:view|create|reverse`,
  `finance:receipt:view|post|reverse` (`payments/routes.py:72-77`).
- Existing FX tests: 18 in `tests/finance/test_document_currency.py` +
  6 in `tests/pricing/test_currency_pricing.py` (32B §12).

## 3. How this builds on slices 2 and 3

| Landed in 32B | What slice 4 reuses |
|---|---|
| Header rate columns on 8 document headers (`DocumentRateMixin` + mirrors, D-B1) | The same three fields on `payment`, same `NUMERIC(28,12)` type (D-B2), same nullable `CHECK (rate_source IN ('FEED','MANUAL','FORWARD'))` (D-B3), same resolution order with 7-day look-back (D-B4), same lock/override permission (`accounting:currency:edit`) and tolerance warning (§5 of 32B). |
| Base-currency twin totals frozen at posting (D-B6) | `payment.amount_base` is the cash twin; the invoice twins already exist, so an allocation measures against `grand_total_base` without touching document tables. |
| `FX_REALISED` → system account `5180`, `FX_UNREALISED` → `5185`, both seeded by migration 0060 (D-B8) | Slice 4 gives `FX_REALISED` its allocation-time callers (today only GRNI split and purchase returns use it). `5185` stays untouched — FX-07, callers arrive with slice 6. |
| `finance/currency/conversion.py` helpers (`÷ rate` per FX-02, `grni_split` identity) | Payment-rate resolution and the allocation identity in section 6 live beside them; the same `multi_currency_enabled` gate and `MultiCurrencyDisabledError` (32B §15) become the payment/apply choke points. |
| `test_gbp_documents_unchanged_by_slice_two` pattern, flag-off gates | `test_gbp_allocations_unchanged_by_slice_four` and the slice-4 flag-off test, same structure. |

Nothing in 32B's out-of-scope list is reopened: "allocation realised FX
(slice 4)" was explicitly deferred to this document.

## 4. Design decisions

Every row names the rejected alternative.

| # | Decision | Alternative rejected |
|---|---|---|
| D-C1 | `payment` gains `exchange_rate`, `rate_source`, `forward_contract_ref` and `amount_base` — the document rate pattern transplanted to the payment header, resolved at the **resolved cash/accounting date** (the date `_resolve_cash_date` actually posts, `services.py:2533-2548`). | Leaving payments GBP-only until slice 5 — slice 4 is "AR/AP allocation realised FX" (FX-06); without an FC payment there is nothing to measure against a rate that moved. |
| D-C2 | `payment_allocation` gains two columns: `amount_base` (booked base released from the target invoice) and `funding_base` (base consumed from the funding source — cash, party credit or debit note). Realised FX is `funding_base − amount_base` per allocation row. | A single base column — the two sides legitimately differ; that difference *is* the realised FX, and deriving either side at read time re-opens rate rows that may have been corrected after the fact. |
| D-C3 | `amount_base` is computed as `round(allocated_fc ÷ invoice_header_rate)` for a partial allocation, and the **final allocation that settles the invoice takes the exact remainder** (`grand_total_base − Σ prior amount_base`). So a fully settled invoice always satisfies `Σ amount_base == grand_total_base`, to the penny. | Converting each allocation independently without a remainder rule — rounding drift means the sum never equals the header twin and the control/aged tie fails by pennies. Pro-rata of the header twin (`grand_total_base × share`) — rejected as it spreads one invoice's rounding across part-payments for no gain; the invoice-rate conversion matches 32B rule A (D-B7). |
| D-C4 | `funding_base` per row is `round(allocated_fc ÷ source_rate)` with the same remainder discipline: the residual base of a source always lands on its **last** row (the `PartyCredit` created for unapplied cash, or the final allocation when nothing is unapplied), so `Σ funding_base ≡ payment.amount_base` / `credit.amount_base` / `note.grand_total_base` exactly. | A separate stored "remaining base" counter on each source — three more columns that can drift from the allocations they summarise. |
| D-C5 | The payment journal is built from the bases: `Dr BANK amount_base`, `Cr AR/AP control` aggregated per (account, dimensions) for `Σ amount_base (released) + credit_base (unapplied)`, and `Dr/Cr FX_REALISED` for `Σ funding_base − Σ amount_base`. Lines are aggregated per (account, dimensions) exactly as today. | Posting `Dr AP` at cash base (today's shape) and a second "truing-up" journal later — two entries where one explains the settlement, and the control account transiently disagrees with the aged listing between them. |
| D-C6 | Allocation events with **no cash** (party-credit application, debit-note application, credit-note application) post a journal **only when the FX difference is non-zero**: control moves by `fx_net` aggregated per (account, dimensions) with `FX_REALISED` as the contra. GBP gives `fx_net = 0` → no journal, identical to today. | Always posting a three-line journal — changes GBP behaviour and every existing allocation test for a net-zero entry (violates the build-order promise "GBP-only behaviour identical"). |
| D-C7 | `party_credit` gains `currency_code`, `exchange_rate` (the origin payment's or note's rate, frozen) and `amount_base`. FX on a later application measures `credit consumed base − invoice booked base released` — the origin rate *is* the FX-06 payment-date rate for that cash. | Re-resolving a rate at application date — rate rows are editable after the fact (32A manual override), which would move a frozen settlement's base value; and the credit is a monetary item whose base value is set when it is created (FX-08 revalues the *open* remainder in slice 6). |
| D-C8 | Credit notes: the applied portion releases the original invoice's booked base with the same remainder rule; `sales_invoice.applied_amount_base` stores it, funding is `grand_total_base − party_credit.amount_base` (the note's own twins split exactly between applied and unapplied), and the difference posts `FX_REALISED` at issue. | Making credit notes write `payment_allocation` rows with a fourth `source_type` — rewrites `open_balance`, aged, statements and ~dozens of GBP tests; ADR-0022 established the header/own-table pattern for non-cash settlements. |
| D-C9 | Cross-currency allocation (payment or credit currency ≠ invoice currency) is **refused** with 422 `allocation_currency_mismatch`. All rates are vs base (ADR-0048), so allocating across two FCs would need triangulation, which feature 32 rules out. | Converting through base at read time — silent rate choice, and the spec's out-of-scope list names triangulation explicitly. Precedent: credit notes already refuse a different currency (`sales/invoices/services.py:770-779`). Q2 answered: refuse. |
| D-C10 | Write-off of an FC invoice derecognises at **booked base**: `amount_base` released, `Dr WRITE_OFF amount_base / Cr AR amount_base`, no FX line (ADR-0022's fixed two lines, in base). | Splitting at the write-off-date rate (expense at `fc ÷ rate`, FX for the difference) — plausible under FRS 102 but no existing document says it, and it changes ADR-0022's fixed lines. Flagged as Q5 rather than decided silently. |
| D-C11 | Reversals mirror the original entries through the existing reversal machinery (`reverse`, `reverse_standalone_allocation`, write-off reversal): the FX lines reverse exactly as posted, never re-measured at the reversal date; allocation rows keep `status='REVERSED'` with their bases. | Re-measuring FX at reversal date — a reversal must undo the original event, or the ledger records a rate movement that never happened. |
| D-C12 | Slice 4 enforces the control/aged invariant **internally** on booked base (section 8) without changing the aged API contract. | Adding base columns to the aged response now — that is slice 8's versioned reporting-view deliverable; shipping it mid-feature changes the contract twice. Q7 answered: keep the contract until slice 8. |

## 5. Rate resolution for payments

`DocumentCurrencyService` (32B §5) gains a payment entry point, or a sibling
`resolve_for_date(currency, date)` — one write path, called from
`PaymentService`:

1. Base currency → `(rate 1, source NULL)`, `amount_base = amount`.
2. Else `exchange_rate(currency, resolved_cash_date)`.
3. Else walk back up to 7 days (the feed window, D-B4).
4. Else 422 `missing_exchange_rate`. Never the latest rate, never today's
   silently (D-B4's reasoning applies verbatim).
5. Explicit `exchange_rate` / `rate_source` on the payment request is
   accepted only with `accounting:currency:edit` in addition to
   `purchasing:payment:create` / `finance:receipt:post`; `FORWARD` requires
   `forward_contract_ref`; `FEED` cannot be supplied by a client. Tolerance
   warning `rate_feed_variance_pct` at 5 % (`FX_RATE_TOLERANCE_PCT`,
   32B answer 8) — advisory, never blocks.
6. Payments are create-only (no PATCH route exists), so D-B5's lock is
   structural: the rate is fixed at posting, audit-recorded in the existing
   `payment.posted` / `payment.receipt_posted` payload (`services.py:903`,
   `:1216`), which gains the rate fields.

`apply_credit`, `apply_customer_credit`, `apply_debit_note` and credit-note
issue **never resolve a rate** — they consume frozen bases (D-C7, D-C8).

## 6. The allocation journal

Notation: invoice FC open `O_fc`, header rate `r_inv`, booked base twin
`T_b = grand_total_base`; allocation `A_fc`; `r_pay` the payment's rate;
`r_src` a credit/note's frozen rate. Base rounds to GBP 2 dp `ROUND_HALF_UP`
(32B D-B9); FC amounts round to their currency's minor units.

### 6.1 Cash payment / receipt at posting (with inline allocations)

```
released_i = round(A_i ÷ r_inv)          # last allocation takes the remainder (D-C3)
funding_i  = round(A_i ÷ r_pay)          # last allocation takes the remainder (D-C4)
credit_base = payment.amount_base − Σfunding_i     # unapplied remainder, if any

Dr BANK                 payment.amount_base
Cr AR/AP control        Σ released_i + credit_base     # aggregated per (account, dims)
Dr/Cr FX_REALISED       Σ funding_i − Σ released_i     # omitted when 0
```

Identity: `amount_base = Σ funding + credit_base = Σ released + credit_base
+ fx_net` — the entry balances for any rates. Worked example (sales, FC
invoice €100 at `r_inv = 1.20` → `T_b = 83.33`; full payment €100 at
`r_pay = 1.25` → `amount_base = 80.00`):

```
Dr BANK        80.00
Cr AR control  83.33
Dr FX 5180      3.33     # loss: the euro fell between invoice and receipt
```

Supplier mirror (gain when the payables rate moves favourably):
`Dr AP control T_b / Cr BANK amount_base / Cr FX (T_b − amount_base)`.

**GBP / flag-off:** every rate is 1, `amount = amount_base = funding =
released`, `fx_net = 0` → the aggregated entry is today's single
`Dr AP/AR / Cr Dr BANK` pair, byte-identical (D-C5).

### 6.2 No-cash allocations (party credit, debit note, credit note)

```
fx_net = funding_consumed − released      # both frozen, both remainder-ruled
# only when fx_net != 0 (D-C6):
Dr/Cr AR/AP control   fx_net              # aggregated per (account, dims)
Cr/Dr FX_REALISED     −fx_net
```

Signs: `fx_net < 0` (funding base < invoice booked base) → `Dr FX` loss,
`Cr control`; `fx_net > 0` → `Cr FX` gain, `Dr control`. The control side
moves by exactly the difference between what the source was worth in base
and the book value it extinguishes, so the control balance keeps agreeing
with the aged listing (section 8).

Worked example (unapplied cash, same invoice): receipt €100 at 1.25 posts
`Dr BANK 80.00 / Cr AR 80.00` and holds a `PartyCredit` of €100
(`amount_base 80.00`). The credit is applied to the €100 invoice
(`released 83.33`, `funding 80.00`):

```
Dr AR control  80.00     # the credit balance leaves the control
Cr AR control  83.33     # the invoice is extinguished at book value
Dr FX 5180      3.33     # loss, recognised when the allocation settles it
```

(Aggregated: `Cr AR control 3.33 / Dr FX 3.33`.) Control went
`83.33 − 80.00 = 3.33 Dr` → `0`, aged went `83.33 + (−80.00) = 3.33` → `0`.

### 6.3 Credit notes (Q1 answered: the note allocates to its invoice)

At issue, for the applied portion: funding = `grand_total_base −
party_credit.amount_base` (or the whole twin when nothing is unapplied),
released = the original invoice's remaining booked base (remainder rule),
difference posted with the note's own journal. The unapplied portion's
`amount_base` sits in the control as credit, exactly like unapplied cash.
Q1 resolved the other way, so the auto-apply path above is the one to
build: the note applies to its invoice at issue. Had it resolved in favour
of ADR-0041 (no auto-apply), the whole note would become a `PartyCredit`
and settlement would go through §6.2 at application time — the mechanics
are identical, only the timing moves.

### 6.4 Write-offs (Q5 answered: booked base, no FX)

`WriteOffAllocation.amount_base` releases booked base; recommended posting
stays ADR-0022's two lines in base (`Dr WRITE_OFF / Cr AR`, both =
`amount_base`), no FX (D-C10).

### 6.5 Reversal (D-C11)

`reverse`, `reverse_standalone_allocation` and write-off reversal post
mirror images of the original entries including the FX lines; no rate is
read. A reversal therefore restores `amount_base`/`funding_base` sums and
reopens the invoice exactly as today.

## 7. Credit notes and unapplied credit

- **Unapplied credit is a base-valued monetary item from birth.**
  `PartyCredit.amount_base` is frozen at creation: from cash it is the
  payment's unallocated base (D-C4); from a credit note it is
  `round(unapplied_fc ÷ note_rate)` with the note-twin remainder landing on
  the applied side (D-C8). `remaining_amount` stays FC; a
  `remaining_base = amount_base − Σ funding_base` derivation gives slice 6
  its revaluation input (FX-08 names "credit notes, unapplied credit").
- **ADR-0040 unchanged:** a payment still posts in full, excess becomes
  party credit, exposure and payment runs read it as today — only the base
  columns are new.
- **ADR-0041 (DEC-17) and the code disagree** — the code auto-applies a
  credit note to its original invoice at issue (`services.py:812-850`),
  while DEC-17 and its rejected alternatives say a credit note must never
  directly reduce an invoice balance, "even when raised from that invoice".
  This was a spec-vs-code stop-and-ask: **Q1**, now answered by Matt —
  the note allocates to its invoice, so the code stands and DEC-17 does
  not govern. Slice 4's FX mechanics work under either answer (§6.3).
- Aged receivables keep showing invoice balances gross of *unapplied* credit
  (ADR-0041 consequence); the base tie-out treats credit as a signed
  component exactly as the current reconciliation does.

## 8. Accounting invariants

Let `base_open(invoice) = grand_total_base − Σ ACTIVE amount_base −
credit applied base − Σ ACTIVE write-off amount_base`.

1. **Settlement completeness.** When an invoice reaches FC open balance 0,
   `base_open(invoice) = 0` exactly — the remainder rules (D-C3/D-C4) make
   the sums land on the header twin to the penny. No invoice can be "fully
   settled" with a base residue in the control account.
2. **Control accounts agree with the aged listings.** At `as_of == today`
   (the only date the reconciliation claims a tie today, `aged.py:628-640`):

   ```
   control_balance_base
     == Σ base_open(open invoices)
      + Σ unapplied party-credit base (signed)
      + Σ open debit-note base
      + residual_other            # must be 0 in an FC flow
   ```

   This is the existing identity (`aged.py:650-653`) evaluated on base
   instead of FC. Every slice-4 journal moves the control side by exactly
   the base the subledger side moves (sections 6.1/6.2), so the identity
   holds through payments, part-payments, credit applications, credit
   notes, write-offs and reversals. `residual_other = 0` is the test's
   assertion — any non-zero residual means an allocation leaked base.
3. **The trial balance balances in foreign-currency scenarios.** Every
   slice-4 entry is built from base amounts and passes
   `_validate_lines` (`ledger/service.py:2413-2508`); `FX_REALISED` is an
   ordinary base line (ADR-0048 D1), so `total_debit == total_credit` is
   preserved by construction. Proven end-to-end by a test that runs
   issue → part-payment → credit → settlement in FC and asserts
   `total_debit == total_credit` at the end.
4. **Role separation (FX-07).** Allocation differences post only to
   `FX_REALISED` (5180). `FX_UNREALISED` (5185) has no caller until slice 6.
5. **Journal lines stay base-only (FX-01).** No currency or rate column
   touches `journal_line`; the existing assertion in
   `test_FX_01_journal_lines_stay_base_currency` keeps guarding the schema.
6. **GBP unchanged.** With the flag off or every rate 1, all bases equal
   document amounts, `fx_net = 0`, no FX lines are emitted and existing
   journals are byte-identical (D-C5/D-C6).

Known gap stated plainly: the GRNI control account has no tie-out report or
test today; slice 4 does not add one (it is not an allocation account), and
that gap stays open for slice 6/8 reporting.

## 9. API

| Method | Path | Permission | Change |
|---|---|---|---|
| POST | `/api/v1/payments` | `require_any_permission(purchasing:payment:create, finance:receipt:post)` | accept optional `currency_code`, `exchange_rate`, `rate_source`, `forward_contract_ref` (§5); 422 `multi_currency_disabled` when flag off and non-base; 422 `allocation_currency_mismatch` on cross-currency allocation lines (Q2) |
| GET | `/api/v1/payments`, `/api/v1/payments/{id}` | existing view scopes | return the three rate fields, `amount_base`, and per-allocation `amount_base` / `funding_base` |
| POST | `/api/v1/party-credits/...` (existing apply routes, `routes.py:451`, `:532`) | existing | no new inputs — rates come from frozen rows; response gains the allocation's `fx_base` |
| POST | `/api/v1/sales-invoices/{id}/write-offs` (existing) | `sales:invoice:writeoff` | no new inputs; response gains `amount_base` |
| GET | existing aged / reconciliation routes | existing | **no contract change** (D-C12, Q7); reconciliation computed on base internally |

Money serialises as an exact Decimal string throughout (32A convention).

## 10. Permissions and audit

- **No new scopes.** Rate override on a payment reuses
  `accounting:currency:edit` (32B §5.2), write-off reuses
  `sales:invoice:writeoff`, everything else rides existing payment/receipt
  scopes — so `PERMISSION_CATALOGUE_VERSION` stays `2026-12-26.17`.
- **No new audit actions.** The existing `payment.posted`,
  `payment.receipt_posted`, `payment.reversed`, `party_credit.applied`,
  `debit_note.applied`, `payment_allocation.standalone_reversed` payloads
  (`services.py:903`, `:1216`, `:1395`, `:1528`, `:1668`, `:1768`) gain the
  rate/base fields; journal posting audit is untouched (32B §10).
- New error class `AllocationCurrencyMismatchError` (422,
  `allocation_currency_mismatch`) beside `MultiCurrencyDisabledError` in
  `core/errors.py`, raised at the allocation-preparation choke point.

## 11. Feature flag

`multi_currency_enabled` (32B §15, off by default, flips only after slice 6)
gains two choke points in `PaymentService` and the credit/write-off apply
paths, reading the same setting:

- flag off + non-base `currency_code` on a payment/receipt → 422
  `multi_currency_disabled` before any rate row is read (mirroring 32B's
  `DocumentCurrencyService.require_enabled`, already called at
  `sales/invoices/services.py:766`);
- flag off + any non-base document in an allocation input → 422;
- flag off + GBP: nothing changes — no rate resolved, no base column
  diverges from its document value, no FX line.

## 12. Migration and fixtures

- `backend/alembic/versions/20261227_0062_allocation_realised_fx.py`;
  `revision = "20261227_0062"`, `down_revision = "20261227_0061"`.
  **Next free number checked against `main` @ `5acd467` (27 Dec 2026):**
  the revision chain has a single head, `20261227_0060`, and the only open
  PR (#42) carries no migration — `0061` was free then. `main` advanced
  before implementation: PR #51 took `20261227_0061` for the generated
  reporting views, so this migration was renumbered to `0062` exactly as
  32B was renumbered (`0058 → 0059 → 0060`).
- Columns (12; **no new tables**, so `MASTER_DATA_TABLES` is unchanged):

| table | column | type | notes |
|---|---|---|---|
| `payment` | `exchange_rate` | `Numeric(28,12)` null | FC per £1 (FX-02); NULL iff base currency |
| | `rate_source` | `String(10)` null | `CHECK IN ('FEED','MANUAL','FORWARD')` (D-B3) |
| | `forward_contract_ref` | `String(50)` null | set only when `FORWARD` |
| | `amount_base` | `Money` not null | backfill `= amount` (every existing row is GBP) |
| `payment_allocation` | `amount_base` | `Money` not null | backfill `= amount` |
| | `funding_base` | `Money` not null | backfill `= amount` |
| `party_credit` | `currency_code` | `String(3)` not null default `'GBP'` | `CHECK ~ '^[A-Z]{3}$'`; no FK, matching `payment.currency_code` |
| | `exchange_rate` | `Numeric(28,12)` null | origin rate, frozen |
| | `amount_base` | `Money` not null | backfill `= amount` |
| `sales_invoice` (credit-note rows) | `applied_amount_base` | `Money` not null default 0 | backfill `= applied_amount` |
| | `unapplied_amount_base` | `Money` not null default 0 | backfill `= unapplied_amount` |
| `write_off_allocation` | `amount_base` | `Money` not null | backfill `= amount` |

- Backfill mechanics as 32B §11: add nullable, one `UPDATE … SET x = y`
  per table (valid: every existing row is GBP at rate 1), then
  `SET NOT NULL`; each payments/document table is rewritten once — fine at
  target-segment size, batched for a large history.
- `downgrade()` drops the 12 columns in reverse — no table, seed or account
  is touched (5180/5185 stay; they belong to migration 0060).
- Test fixture: existing `seed_currency_defaults` + `exchange_rate` rows
  for the currencies under test; run `alembic downgrade base` then
  `upgrade head` against `warehouse2_test`.

## 13. Tests (rule IDs per feature 32; names are the contract)

`backend/app/tests/finance/test_allocation_currency.py` (new):

- `test_FX_06_payment_rate_defaults_from_feed_at_payment_date` — resolve on
  the resolved cash date, 7-day walk-back, 422 `missing_exchange_rate`
- `test_FX_06_receipt_allocation_posts_realised_fx_against_booked_base` —
  §6.1 worked example end to end, journal lines asserted on 5180
- `test_FX_06_part_payment_releases_booked_base_and_final_allocation_takes_remainder` —
  two part-payments at different rates; `Σ amount_base == grand_total_base`
  when settled (invariant 1)
- `test_FX_06_supplier_payment_favourable_rate_credits_fx_realised` — AP
  mirror, gain sign on 5180
- `test_FX_06_unapplied_cash_holds_party_credit_at_origin_base` — credit
  created with `amount_base`; control + aged identity holds before
  application
- `test_FX_06_credit_application_posts_fx_only_when_difference_nonzero` —
  §6.2; non-zero posts the two-sided entry, zero posts nothing
- `test_FX_06_debit_note_application_splits_fx_when_rates_differ`
- `test_FX_06_credit_note_application_measures_against_original_booked_base` —
  wording follows Q1's answer
- `test_FX_06_write_off_clears_booked_base_without_fx` — follows Q5's
  answer
- `test_FX_06_reversal_mirrors_realised_fx_and_restores_bases` — D-C11
- `test_FX_06_allocation_currency_mismatch_refused` — 422 (Q2 answered: refuse)
- `test_FX_07_allocation_never_touches_unrealised_role` — no 5185 line in
  any slice-4 flow (FX-07)
- `test_FX_01_allocation_fx_journals_stay_base_currency` — no currency on
  `journal_line` from an FC settlement

Invariants (`backend/app/tests/reporting/test_aged_vat.py` additions):

- `test_FX_06_control_account_agrees_with_aged_booked_base_in_fc` — full FC
  flow, then the §8 identity on base with `residual_other == 0`
- `test_FX_06_trial_balance_balances_in_fc_allocation_flow` —
  `total_debit == total_credit` after issue → part-payment → credit →
  settlement → reversal

Regression pins:

- `test_gbp_allocations_unchanged_by_slice_four` — flag-off default, GBP
  payment/credit/write-off journals byte-identical to pre-slice values
  (mirrors `test_gbp_documents_unchanged_by_slice_two`)
- `test_multi_currency_flag_off_rejects_fc_payments_and_allocations` —
  flag off **and every seeded currency activated**: non-base payment → 422
  `multi_currency_disabled`, no rate row read, no base column diverges

Affected-area run locally when implemented (`backend/scripts/test_affected.py`:
finance, payments, sales, purchasing, reporting, migration modules plus the
invariant set); full suite in CI.

## 14. Files

**New**

- `backend/alembic/versions/20261227_0062_allocation_realised_fx.py`
- `backend/app/tests/finance/test_allocation_currency.py`

**Changed**

- `backend/app/domains/finance/payments/{models,schemas,services,routes}.py`
  — rate fields, base twins, journal construction (D-C5/D-C6), choke points
- `backend/app/domains/finance/currency/conversion.py` — payment-date
  resolve entry point
- `backend/app/domains/sales/invoices/{models,balances,services}.py`,
  `writeoffs.py` — credit-note base columns, base-aware `open_balance`,
  write-off base
- `backend/app/domains/reporting/aged.py` — base evaluation of the
  reconciliation identity (no schema/route change, D-C12)
- `backend/app/core/errors.py` — `AllocationCurrencyMismatchError`
- `backend/app/tests/reporting/test_aged_vat.py` — the two invariant tests

No permission changes, no new tables, no worker jobs.

## 15. Questions for Matt and Wizbit — answered

All nine questions below were put to Matt by Wizbit and answered on
27 December 2026; the answers are recorded here from the comment on pull
request 43. Matt ruled Q1 himself and accepted the recommendations on the
other eight. Nothing here is pending any more.

1. **Spec vs code disagreement (stop-and-ask, standing rule).** ADR-0041
   DEC-17 says credit notes "do not directly reduce any invoice balance"
   and explicitly rejects auto-apply "even when the credit was raised from
   that invoice"; the code auto-applies at issue
   (`sales/invoices/services.py:812-850`, comment cites R2R-18 — but
   ADR-0041 amended R2R-18 to its own wording). Which governs? The design
   (§6.3) works either way; only the timing of the FX entry moves.
**Answer (Matt, 27 Dec): a credit note created from an invoice, or
   from part of an invoice, allocates to that invoice.** That is the
   behaviour he expects, so build to it rather than treating every credit
   note as unapplied until someone allocates it by hand. §6.3's auto-apply
   path governs and ADR-0041 DEC-17 does not.
2. **Cross-currency allocation.** Payment or credit currency ≠ invoice
   currency: refuse with 422 (D-C9, recommended — triangulation is out of
   scope per ADR-0048) or convert both sides through base at chosen rates?
**Answer (Matt, accepted recommendation): refuse** with 422
   `allocation_currency_mismatch` (D-C9) — no conversion through base.
3. **FC payments before FC bank accounts.** Slice 5 brings FC banks and
   dealt rates; slice 4 needs an FC payment to exercise FX-06 at all.
   Recommended: accept FC payment currency now, bank side posting at the
   payment-date rate (an implicit immediate conversion), then replace with
   the dealt rate in slice 5. Alternative: restrict payments to base until
   slice 5 and scope slice 4 to credit/debit/party-credit applications
   only — which would leave FX-06's "payment allocation at payment-date
   rate" unimplemented until slice 5.
**Answer (Matt, accepted recommendation): accept FC payment currency
   now**, bank side posting at the payment-date rate (implicit immediate
   conversion), replaced with the dealt rate in slice 5.
4. **When does FX on unapplied cash become realised?** Recommended: at
   application (the allocation measures it, FX-06's wording, and the
   control/aged identity only resolves then). Alternative: at receipt — but
   then   the control account would carry an FX line against an invoice the
   receipt has not touched, breaking invariant 2 until application.
**Answer (Matt, accepted recommendation): at application.** The
   exchange difference on unapplied cash is realised when it is applied.
5. **Write-off of an FC invoice** — an accounting choice in no existing
   document. Recommended (D-C10): derecognise at booked base, no FX.
   Alternative: split — expense at the write-off-date rate with the
   difference to `FX_REALISED`. Which matches the intended treatment of a
   monetary item extinguished without cash?
**Answer (Matt, accepted recommendation, D-C10): derecognise at
   booked base, no FX line.**
6. **Payment rate fields.** Full document pattern including
   `forward_contract_ref` (recommended — a supplier paying under a forward
   contract has the same audit need as the invoice), or feed/manual only
   for payments until slice 5?
**Answer (Matt, accepted recommendation): full document pattern**
   including `forward_contract_ref`.
7. **Aged listings base exposure.** Slice 4 computes the base tie-out
   internally and leaves the API contract alone (D-C12, recommended);
   slice 8 then ships base columns with the versioned reporting views.
   Or should the aged response gain base columns now?
**Answer (Matt, accepted recommendation, D-C12): the aged listings
   keep their current response**, base columns arriving with slice 8's
   versioned reporting views.
8. **Scope confirmations.** Feature 29 contra/set-off and feature 25
   statements/exposure keep working in document currency until slices 7/8
   — confirm neither belongs in slice 4.
**Answer (Matt, accepted): neither belongs in slice 4** — contra,
   set-off and statements stay in document currency until slices 7 and 8.
9. **Credit-note FX timing** if Q1 keeps auto-apply: FX posts at issue
   (§6.3, recommended — the note's journal already posts then, so the
   control would not tie in between) rather than deferring the applied
   portion's FX to a later reconciliation step.
**Answer (Matt, accepted recommendation): the exchange difference
   posts at issue** where a credit note allocates to its invoice (§6.3).

## 16. Build slices

Design-only session per the brief. On approval, implementation splits:

- **4a** — migration `0062` (was `0061`; renumbered when PR #51 took `0061`), rate fields + base columns + backfill,
  payment-rate resolution and the flag choke points, `PaymentService` cash
  journal (D-C1/C5), GBP-unchanged and flag-off pins.
- **4b** — no-cash allocations: party credit, debit note, credit-note bases
  and FX entries (D-C2/D-C6/D-C7/D-C8), reversal mirroring.
- **4c** — write-off base (Q5 answered: booked base), aged base tie-out, the two
  invariant tests, full affected-area run.
