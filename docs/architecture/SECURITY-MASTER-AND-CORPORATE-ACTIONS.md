# Security master, listing identity and corporate actions — design and implementation strategy

Written 2026-12-03. Every figure below was measured read-only against
production (`wfcebeagznzgeuyysbnt`, `transaction_read_only = on`). No
production write was performed and no migration was applied.

This document is the §60 deliverable. It is deliberately specific: file paths,
column names, row counts. Where I could not establish something, it says so
rather than filling the gap.

---

## 0. Lead finding — the NOW and BKNG discrepancy is not a corporate action problem yet

**It is a missing-basis problem, and I can now say exactly what it is.**

`price_history_cache` holds **split-adjusted** series. `portfolio_holdings`
holds **unadjusted** share counts. Neither table records which basis it is on,
so nothing in the product can tell that they disagree.

### The evidence

| Symbol | Book mark | Latest cached close | Book ÷ close | Position at the close |
|---|---|---|---|---|
| **BKNG** | 4,985.00 | **151.18** | **32.97×** | 546 sh → **$82,544** (book $2,721,810) |
| NFLX | 780.20 | 60.29 | 12.94× | 1,100 sh → $66,324 |
| DECK | 895.20 | 82.97 | 10.79× | 600 sh → $49,782 |
| **NOW** | 942.30 | **89.64** | **10.51×** | 2,526 sh → **$226,440** |
| TTD | 108.30 | 14.94 | 7.25× | 5,500 sh → $82,184 |
| LULU | 385.70 | 104.39 | 3.69× | 2,200 sh |
| HUBS | 655.80 | 200.70 | 3.27× | 1,100 sh |
| NET | 108.20 | 324.20 | **0.33×** | 6,200 sh |
| AMD | 168.40 | 457.68 | **0.37×** | 7,500 sh |
| AVB | 177.81 | 68.14 | 2.61× | close dated **2026-08-24** — stale, a different fault |

**Ten held positions.** BKNG reads as a **97% loss** on a position whose
economic value has not changed — the exact failure §29 of the brief describes.

### Why I am confident the cache is right and the book is wrong

Three checks, because "the number looks odd" is not a diagnosis.

1. **Control group.** AAPL 351, MSFT 472, COST 1,088.73, BRK.B 573.41,
   META 643.86, V 431.95, JPM 326.26, KO 95.44. Internally coherent, correct
   relative magnitudes, all `yahoo_chart_v8`, all dated 2026-12-02. **The cache
   is live market data, not synthetic.**
2. **No discontinuities.** A day-over-day ratio scan across BKNG, NOW, NFLX,
   DECK, TTD, NET and AMD for any move beyond ±50% returns **zero rows**. The
   series are smooth across their whole span. A raw series through a 33-for-1
   split would show one enormous single-day drop. A **back-adjusted** series
   shows none. Yahoo's `v8` chart endpoint back-adjusts.
3. **Whole-history restatement.** BKNG's 253 rows span **144.91 to 219.68**
   from 2025-12-01. There is no $5,000 value anywhere in its history. The
   entire series was restated onto the post-split basis.

So the cache is a correct, consistent, split-adjusted series, and
`portfolio_holdings.shares` was never multiplied by the split factor.

### Why this is urgent and also NOT a release blocker

It is urgent because the valuation work just completed routes these surfaces
through `buildBook`, which reads this cache. The corrections are right; the
**input** for these ten names is on an incompatible basis. BKNG currently
contributes $82,544 of market value instead of roughly $2.7M, which distorts
its own weight and **every other weight in that book through the denominator**.

It is not a release blocker for three reasons:

- These are **demo-tenant seeded holdings**, not a customer's book. Nobody is
  trading off them.
- The release's own corrections are what made the disagreement *visible* —
  before them, both sides were on the carrying basis and silently agreed.
- The fix needs a corporate action registry and verified event terms. Guessing
  a split ratio from a price ratio is precisely what §5 forbids: `32.97` is not
  a clean `33:1`, because the book mark is a seeded value from an unknown date
  and the stock has moved since.

**Recommendation: do not touch the ten positions as part of this release.**
Record them in the ledger as a data defect with a known cause, and let Stage 5
reconcile them with verified event terms. Keep them off camera. See §9.

---

## 1. What `assets.id` actually represents

**Measured answer: a tradable listing, with company-level research fields
welded onto the same row, and no security layer at all.**

`public.assets`, 32 columns, 912 rows. Grouped by the concept each column
belongs to:

| Layer | Columns present |
|---|---|
| **Company / issuer** | `company_name`, `sector`, `industry`, `country`, `market_cap` |
| **Company research (on the listing row!)** | `thesis`, `where_different`, `risks_to_thesis`, `quick_note`, `quick_note_updated_at`, `thesis_references`, `completeness`, `process_stage`, `priority` |
| **Security** | `isin`, `figi`, `asset_type`, `currency` |
| **Listing** | `symbol`, `exchange`, `mic`, `current_symbol`, `lifecycle_status`, `lifecycle_checked_at`, `lifecycle_note` |
| **Provenance** | `identity_source` |
| **Pricing fossil** | `current_price` (undated, NULL for most rows) |

So it is **a mixture**, and the mixture is load-bearing in a specific way:
`thesis`, `where_different` and `risks_to_thesis` are *company-level research*
stored on what is functionally a *listing* row. That is the single most
consequential fact in this document for Part VI, and §12's instruction —
"existing asset-specific research must not automatically become company-wide
research" — collides with it directly: for GOOG and GOOGL there are **two
separate thesis fields today**, and we cannot tell which analyst meant
company-level and which meant class-specific.

### The identity columns exist and are empty

| Column | Populated |
|---|---|
| `isin` | **0 of 912** |
| `figi` | **0 of 912** |
| `mic` | **0 of 912** |
| `currency` | 862 of 912 (50 NULL) |
| `exchange` | **405 of 912** — 507 are NULL or the literal `'Unknown'` |
| `current_symbol` differing from `symbol` | **8** |
| `lifecycle_status` | 49 of 912 |

Two migrations (`20260818141000`, `20260818150000`) added these columns for
exactly the reasons this brief describes. **They were never backfilled.** So
the schema already concedes the architecture; only the data and the readers are
missing.

### The constraint that decides the migration strategy

**61 tables carry a foreign key to `assets.id`.** Full list measured; the
financially material ones are `accepted_trades`, `portfolio_holdings`,
`portfolio_holdings_positions`, `portfolio_trades`, `portfolio_trade_events`,
`portfolio_benchmark_weights`, `simulation_trades`, `lab_variants`,
`price_targets`, `analyst_price_targets`, `price_target_outcomes`,
`decision_price_snapshots`, `trade_queue_items`, `trade_reconciliations`,
`trade_proposal_versions`, `scenarios`, `asset_models`, `asset_notes`,
`coverage`, `asset_list_items`, `quick_thoughts`, `theme_assets`.

**This settles §9.** Replacing or re-keying `assets` is not viable. The only
safe shape is **additive**: keep `assets.id` as the permanent *tradable listing*
identity, and hang issuer and security above it by nullable FK.

---

## 2. What already exists and must be reused

More than the brief assumes. This is the reuse inventory.

| Capability | Where | State |
|---|---|---|
| **Instrument identity resolution** | `src/lib/market-data/identity.ts`, **334 lines** | **Substantially built.** Exports `SecurityRow`, `SecurityRef`, `SecurityKey`, `IdentityBasis` (`figi` / `isin_mic` / `mic_symbol` / `symbol`), `resolveSecurity`, `buildSymbolIndex`, `securityKey`, `isTradable`, `pricingSymbolOf`, `foldSymbol`, `SecurityClass`, `LifecycleStatus`. Its own header states the rule this brief asks for: *"A lookup that is genuinely ambiguous returns `ambiguous`, not a best guess."* Eight callers. |
| **Split arithmetic** | `src/lib/market-data/price-adjustment.ts` | **Built.** `PriceBasis` = `raw` / `split_adjusted` / `split_and_dividend_adjusted` / `unknown`; `SplitEvent`, `cumulativeSplitFactor`, `applySplitAdjustment`, `parseYahooSplits`, `detectSplitBasis`, `BasisReading`. |
| **Basis wiring, proven end to end** | `src/lib/chartData.ts` + `src/lib/__tests__/chart-data-basis.test.ts` | **Built and tested through the real service**, transport mocked only. |
| **EODHD splits endpoint** | `eodhdSplits` in `src/lib/market-data/eodhd-client.ts` | **Integrated**, consumed by charts only. |
| **Provider symbol resolution** | `src/lib/market-data/eodhd-symbol.ts` | Built: `SymbolResolution`, `chooseCandidate`, `symbolCache`. |
| **Effective ticker alias** | `pricingSymbolOf` = `coalesce(current_symbol, symbol)`; `latest-closes.ts` keys by both recorded and traded symbol | Built, partial — no effective *dates*. |
| **Canonical pricing authority** | `markFor` / `buildBook` in `src/lib/portfolio/holdings.ts`; `src/lib/portfolio/book-marks.ts` | Built. Single owner, enforced by `no-new-valuation-engine.test.ts`. |
| **Target basis authority** | `src/lib/signals/target-basis.ts` (today, #405) | Built. |
| **Write-path price enforcement** | `assessSizingPrice` / `assertBookablePrice` in `src/lib/market-data/sizing-price.ts` | Built, fails closed. |
| **Renamed-symbol pricing** | `src/lib/market-data/__tests__/renamed-symbol-pricing.test.ts` | Built. |
| **Currency *display*** | `src/lib/market-data/currency.ts` | Built — `classifyQuotingCurrency`, `formatMoney`, GBp pence handling. **Display only.** |

### What does not exist at all

Measured by schema scan — zero tables matching
`alias|issuer|security_|listing|instrument|corporate|identity|exchange|currency|fx|symbol|split|dividend|related`
(the one hit, `organization_identity_providers`, is SSO and unrelated):

- **No issuer table. No security table. No listing table.**
- **No corporate action registry.** No splits, dividends, ticker-change or
  predecessor/successor records anywhere.
- **No FX.** `grep` for `fxRate|fx_rate|exchangeRate|convertCurrency` across
  `src` and `supabase/functions` returns **nothing**. `currency.ts` formats; it
  does not convert.
- **No instrument identity on any price row.** `price_history_cache` is
  `(symbol text, date, open, high, low, close, volume, source, fetched_at)` —
  **no `asset_id`, no currency, no exchange, no adjustment basis.**
- **No share-class or related-instrument relation.** `grep` for
  `relatedAsset|share_class|shareClass` returns nothing.

---

## 3. The actual architectural gaps, ranked by financial consequence

| # | Gap | Consequence | Evidence |
|---|---|---|---|
| **G1** | `price_history_cache` is keyed by a bare ticker with **no instrument identity and no adjustment basis** | A split-adjusted series is consumed as if it were a current quote against unadjusted quantities. **Ten live positions wrong**, BKNG by 33× | §0 |
| **G2** | No corporate action registry | Nothing can record that a split happened, was verified, or was already applied. No idempotency is even expressible | §2 |
| **G3** | No security layer between company and listing | GOOG/GOOGL, FOX/FOXA, NWS/NWSA are **unrelated rows that merely share a `company_name` string** | 4 duplicate names measured |
| **G4** | No FX | A multi-currency book cannot be valued. Today masked because 862 of 912 are USD | §2 |
| **G5** | Company research is a column on a listing row | Company research cannot be shared without duplicating it, and existing intent is unrecoverable | §1 |
| **G6** | `isin`/`figi`/`mic` 100% empty; `exchange` missing on 507 | `resolveSecurity` can only ever reach its weakest basis, `symbol` | §1 |
| **G7** | No effective dates on ticker aliases | A reused ticker cannot be distinguished from a renamed one | §2 |
| **G8** | `assets.current_price` is an undated fossil | Already mitigated by `markFor`; the column should be retired, not read | prior work |

### Identity continuity risks

- **8 assets already have `current_symbol <> symbol`** — ticker drift is live,
  not hypothetical.
- **`ZM` / `ZOOM` both carry `company_name = 'Zoom Video Communications'`.**
  `ZOOM` has one holdings row (180 shares at 72.10, dated 2025-08-02), no
  cached close, NULL currency, `exchange = 'Unknown'`. `ZM` has a real close
  (90.68) and no holdings. **This is probably a misidentification already in
  the corpus** — `ZOOM` was Zoom Technologies, an unrelated company. I have
  **not** changed it. It is the live example of §39 ticker reuse, and it must
  be resolved by evidence, not by name similarity.

### Research association risks

- **GOOG and GOOGL each have their own `thesis` / `where_different` /
  `risks_to_thesis`.** Any migration that promotes one to company level
  silently overwrites an analyst's view. §12's rule — retain the original
  association where intent is ambiguous — means **the backfill must promote
  nothing.**
- GOOG has **0** holdings rows; GOOGL has 37. So the pair is also an exposure
  question, not only a research one.

---

## 4. Proposed minimal identity architecture

Four tables, all additive, no column removed, no FK re-pointed.

```
issuers (new)                      -- the business
  id uuid pk
  name text not null               -- current legal/common name
  country text, lei text null
  identity_source text, confidence text
  created_at, updated_at

issuer_names (new)                 -- §31 historical names, effective-dated
  issuer_id -> issuers, name, effective_from date, effective_to date null
  source_evidence jsonb

securities (new)                   -- the instrument / share class
  id uuid pk
  issuer_id -> issuers
  class_label text null            -- 'Class A', 'Class C', 'ADS', 'Ordinary'
  security_class text              -- reuses identity.ts SecurityClass
  isin text null, figi text null
  identity_source text, confidence text

security_relationships (new)       -- §7's FOUR distinct relationships
  id uuid pk
  from_security_id -> securities
  to_security_id   -> securities
  relationship_type text not null  -- see the enumeration below
  ratio numeric null               -- depositary / conversion ratio
  ratio_numerator int null, ratio_denominator int null
  effective_from date, effective_to date null
  source_evidence jsonb, verification_status text
```

And **three nullable columns on `assets`**, which remains the listing:

```
alter table assets
  add column security_id uuid null references securities(id),
  add column listing_status text null,       -- distinct from lifecycle_status
  add column listing_effective_from date null;
```

### `relationship_type` is enumerated, not generic

§7 is explicit that the four examples are different financial relationships.
Collapsing them into "related ticker" is the error being legislated against:

| Type | Example | Interchangeable? | Ratio? |
|---|---|---|---|
| `same_issuer_different_class` | GOOG ↔ GOOGL | **No** | none |
| `convertible_class` | BRK.A → BRK.B | **One-way only** | 1:1500, verified |
| `cross_listing_same_security` | RY.TO ↔ RY.NYSE | **Yes, same security** | none, but **different currency** |
| `depositary_receipt` | BABA ↔ 9988.HK | **No** | ratio, **effective-dated** |

`same_issuer_different_class` carries **no ratio at all** — that is what
prevents §34's "do not copy financial values from another share class".
`convertible_class` is directional. `cross_listing_same_security` is the only
type where two `assets` rows may share one `securities` row.

### Why this shape and not a bigger one

- `assets` keeps every id, every FK, every row. **61 dependent tables are
  untouched.**
- `security_id` is **nullable**, so all 912 existing rows keep working
  unchanged on day one. §9's "existing single-listing assets should continue
  working without manual restructuring" is satisfied by *doing nothing* to
  them.
- Company research stays where it is. Part VI is served by a **view** over
  verified relationships, not by moving data. Nothing is promoted.
- No new service, no new provider, no new UI surface in P0.

### Tenant isolation posture (rule 5, stated now, not later)

`issuers`, `issuer_names`, `securities` and `security_relationships` are
**global reference data with no `organization_id`** — the documented exception
in CLAUDE.md rule 5. Concretely: RLS **enabled**, `SELECT` to `authenticated`,
**no anon grant**, and **all writes restricted to `is_platform_admin()`**. No
tenant may write reference data, because a tenant-writable issuer graph is a
cross-tenant inference channel: §50's "a globally observable corporate action
must not reveal which customers hold the affected security".

The corporate action **processing** records are the opposite and are
**organization-owned** — see §6.

---

## 5. Exact financial instrument resolution

`assets.id` **is** the instrument identity. The work is to make every price
read carry it.

### The one structural change to the price path

`price_history_cache` gains instrument identity and basis:

```
alter table price_history_cache
  add column asset_id uuid null references assets(id),
  add column currency text null,
  add column price_basis text null;   -- 'raw' | 'split_adjusted' | 'split_and_dividend_adjusted' | 'unknown'
```

**And the unique key must change, which I did not expect.** Measured:

```
price_history_cache_symbol_date_key  UNIQUE (symbol, date)
```

It excludes `source` **and** therefore basis. So **one row per symbol per day,
whatever basis it is on, last writer wins.** A raw EODHD bar and a
back-adjusted Yahoo bar for the same day *collide*, and the survivor carries no
record of which it is.

That makes `price_basis` as a bare column insufficient — the table physically
cannot hold two bases. The key becomes:

```
-- additive: create the new unique index, then drop the old one in a
-- SEPARATE later migration once every writer sets price_basis
create unique index concurrently price_history_cache_asset_date_basis_key
  on price_history_cache (symbol, date, coalesce(price_basis, 'unknown'));
```

Two migrations, not one, because dropping the old key while a writer still
omits `price_basis` would let duplicate NULL-basis rows in. **The old key stays
until `price_basis` is NOT NULL on every write path**, which is a Stage 3
sequencing constraint, not a detail.

`price_basis` reuses `PriceBasis` from `price-adjustment.ts` verbatim. Existing
rows backfill to `asset_id` by `pricingSymbolOf` where that is **unambiguous**
via `resolveSecurity`, and to `price_basis = 'split_adjusted'` **only** for
`source = 'yahoo_chart_v8'`, which §0 establishes by measurement. Anything
ambiguous stays NULL. **NULL is the honest value and consumers must treat it as
unknown, never as raw.**

`markFor` then gains one refusal, in the module that already owns the decision:
**a mark whose `price_basis` is incompatible with the quantity basis of the
holding it is pricing is not usable.** This is the same shape as
`marketObservationFor` refusing a `book_mark`, and it goes in the existing
authority — **no new engine**, per §19 and the `no-new-valuation-engine` gate.

### §17's prohibition, as code

A related listing's price is **never** a fallback. The resolution order is:
exact `asset_id` → nothing. Not the primary listing, not another class, not the
ADR, not a different currency. `currentValuation` in `book-marks.ts` already
returns `null` rather than substituting, so the pattern exists and only needs
the identity key.

---

## 6. Corporate action registry

```
corporate_actions (new)            -- GLOBAL: the event as the market saw it
  id uuid pk
  issuer_id uuid null, security_id uuid null, asset_id uuid null
  event_type text not null         -- split | reverse_split | dividend
                                   -- | ticker_change | name_change
                                   -- | listing_change | delisting
                                   -- | dr_ratio_change | spinoff | merger
  provider text, provider_event_id text null
  announcement_date date null, effective_date date not null
  record_date date null, payment_date date null
  ratio_numerator int null, ratio_denominator int null
  conversion_ratio numeric null
  cash_amount numeric null, currency text null
  predecessor_asset_id uuid null, successor_asset_id uuid null
  verification_status text not null   -- observed | verified | ambiguous | superseded
  source_evidence jsonb not null
  revision int not null default 1
  created_at, updated_at
  unique (provider, provider_event_id, revision)
  unique (asset_id, event_type, effective_date, revision)

corporate_action_applications (new)  -- ORG-OWNED: what WE did about it
  id uuid pk
  organization_id uuid not null references organizations(id)
  corporate_action_id -> corporate_actions
  portfolio_id uuid null, asset_id uuid not null
  reconciliation_status text not null  -- pending | already_reflected_externally
                                       -- | applied | manual_required | skipped
  quantity_before numeric null, quantity_after numeric null
  cost_basis_before numeric null, cost_basis_after numeric null
  holdings_source text null            -- §30
  applied_at timestamptz null, applied_by uuid null
  adjustment_version int not null default 1
  notes text null
  unique (organization_id, corporate_action_id, asset_id, portfolio_id)
```

**The two-table split is the design's central decision.** The event is a public
fact; what a given organization did about it is tenant data. Putting both in
one table would make the applications row a cross-tenant inference channel, and
would also make §27 idempotency unstateable — "has this been applied" is a
question *per organization*, not per event.

### Idempotency is a database constraint, not a code path

The `unique (organization_id, corporate_action_id, asset_id, portfolio_id)` on
the applications table is what makes repeated processing safe. §27's "do not
rely on in-memory flags" is satisfied structurally: a second application
attempt violates a unique index. Concurrency safety comes from
`insert ... on conflict do nothing` returning zero rows, which the worker
treats as "already done" rather than as an error.

`revision` plus `verification_status = 'superseded'` distinguishes a provider
**correction** from a newly discovered event (§26, §47).

### The six states §26 requires, mapped

| Required distinction | Where |
|---|---|
| Event observed | `corporate_actions.verification_status = 'observed'` |
| Event verified | `= 'verified'` |
| Pending reconciliation | `applications.reconciliation_status = 'pending'` |
| Event processed | `= 'applied'` |
| Already reflected externally | `= 'already_reflected_externally'` |
| Requires manual intervention | `= 'manual_required'` |
| Corrected or superseded | `verification_status = 'superseded'` + `revision` |

---

## 7. EODHD capabilities — what I verified and what I did NOT

**I have not re-read EODHD's documentation in this pass, and I am not going to
assert endpoint availability from memory.** §4 asks what is *in the
subscription*, which is an entitlement question, not a documentation one, and
getting it wrong in either direction is costly.

What is **established from this codebase**:

- `eodhdSplits` exists in `src/lib/market-data/eodhd-client.ts` and is called
  by `src/lib/chartData.ts`. So **a splits endpoint is reachable and in use
  today.**
- `src/lib/market-data/eodhd-symbol.ts` resolves provider symbols with an
  explicit `ambiguous` outcome.
- From the live project: **EODHD is live at v9 with 51 calls in 24h, and there
  are zero EODHD rows in `price_history_cache`** — every cached row is
  `yahoo_chart_v8` or `yahoo_finance`. Entitlement is **per-user, not
  per-organization**.

What remains **open and needs a bounded documentation pass in Stage 1**:
fundamentals / `PrimaryTicker`, exchange symbol lists, ISIN / CUSIP / LEI
coverage, delisted-security and symbol-change history, bulk corporate actions,
dividends, and depositary receipt data. Each must be classified as available /
separate subscription / unavailable **before** any ingestion is written.

**Design consequence, and it is the important one:** the registry above takes
`provider` and `provider_event_id` as *columns*, and `source_evidence` as
`jsonb`. The internal model does not depend on any EODHD field being present.
Stage 4 can therefore be built and fully tested against **mocked provider
responses and synthetic fixtures**, which is what §5 asks for, and no live
access is expanded.

---

## 8. Research association model

**Nothing moves. One view, and one nullable scope column per research table.**

The brief's four scopes map onto the existing `asset_id` FK without breaking
it:

| Scope | Representation |
|---|---|
| **A — Company** | `research_scope = 'issuer'`, plus `issuer_id` |
| **B — Security** | `research_scope = 'security'`, plus `security_id` |
| **C — Listing** | `research_scope = 'listing'` — **the existing `asset_id`, and the default** |
| **D — Multiple instruments** | a join row per additional instrument |

The default is C because **that is what every one of today's rows already
means**. §12 requires that existing associations do not change, and leaving
`research_scope` NULL (read as `'listing'`) achieves it with **no backfill at
all**. A backfill that promoted anything would be a guess about analyst intent,
and for GOOG/GOOGL we have measured proof that the guess would be wrong at
least sometimes.

### Permissions (§13) — the rule that must not be got wrong

Discoverability across instruments is a **reference-data** relationship.
Visibility of the research itself is **unchanged tenant data**. Concretely: the
view that finds company-level research for a related listing must apply the
**existing** RLS predicate of each research table, not a new one. An analyst
opening RY.NYSE sees company research they were *already* entitled to see;
sharing an issuer grants nothing.

**The trap to avoid, from this repo's own history:** a policy subquery runs
under the caller's RLS, so a relationship lookup inside a policy must go
through a `SECURITY DEFINER` helper on the *reference* tables only — never one
that can see another org's research. ACT AI goes through the same view, so §46
is satisfied by construction rather than by prompt instruction.

---

## 9. Migration strategy and release dependencies

### This workstream is NOT a prerequisite for the stabilization release

Assessed against the brief's own test — a demonstrated material financial or
security reason:

| | |
|---|---|
| Does it affect customer money today? | **No.** The ten affected positions are demo-tenant seeded holdings |
| Does it affect the write path? | **No.** `assessSizingPrice` already refuses an undated book mark, so none of the ten can become a trade |
| Did the release cause it? | **No.** The release made it *visible* by putting valuation on the market basis |
| Does it block the capture? | **Partly** — see below |

**Conclusion: develop on a separate branch sequence. Do not delay the
release.** The one overlap is the commercial capture: BKNG, NOW, NFLX, DECK,
TTD, LULU, HUBS, NET, AMD and AVB will show wrong market values on camera.
That belongs in `commercial-recapture-handoff.md` as surfaces to keep off
camera, which is a documentation action, not an engineering one.

### Migration safety (§10)

Every migration below is **additive only**: new tables, new nullable columns,
new indexes. No column dropped, no FK re-pointed, no data rewritten. Each will
ship with explicit dependencies, indexes on every FK, uniqueness semantics
stated, the RLS posture from §4/§6, a verification query, and an inverse
script. All verified first against the **local PostgreSQL 17.11 at
`C:/pgsql/bin`** — an isolated database genuinely exists — and applied to
production only through the existing reviewer-gated dry-run workflow.

---

## 10. Implementation sequencing, with what is already done

| Stage | Content | Status |
|---|---|---|
| **1** | Asset identity semantics + EODHD capability classification | **This document covers the identity half.** The EODHD half is open (§7) |
| **2** | Additive issuer / security / listing foundation | Migration drafted here, not written |
| **3** | Provider mapping + exact instrument resolution | **`identity.ts` is ~80% of it.** Needs the `asset_id` key on prices |
| **4** | Corporate action registry + normalization | Designed here. Mocked fixtures only |
| **5** | Split / reverse-split reconciliation + actionable safeguards | **The stage that fixes the ten positions** |
| **6** | Research association + minimal frontend | Designed here |
| **7** | Portfolio exposure, sizing, Trade Lab, targets | Depends on 3 and 5 |
| **8** | ACT AI + historical context | Depends on 8's view |
| **9** | Authorized monitoring, identity sync | Nothing live without authorization |
| **10** | Integrated acceptance + deployment packet | |

**The P0 slice I can safely build next, in order:**

1. **Stage 3a — `price_history_cache.asset_id` + `currency` + `price_basis`,
   additive, with the backfill that refuses ambiguity.** This is the direct
   cause of §0 and the highest-value change in the whole plan.
2. **Stage 3b — `markFor` refuses an incompatible price/quantity basis.** One
   refusal in the existing authority. Proven by injection.
3. **Stage 2 — the four reference tables**, empty, with RLS and grants, plus a
   cross-org regression test proving no tenant can write them.
4. **Stage 4 — the registry**, empty, with the idempotency constraint proven by
   a double-apply test.

Stages 1-4 touch **no existing row** and change **no existing behaviour** other
than adding a refusal. That is the smallest coherent vertical slice that
prevents another NOW or BKNG.

---

## 11. Decisions I need from you

These are not reversible engineering choices, so I am not making them.

| # | Decision | Why it is yours |
|---|---|---|
| **D1** | **The ten mis-based positions.** Leave them (my recommendation, reconcile in Stage 5 with verified terms), or correct the seeded holdings now as demo data? | Correcting now means inventing split ratios, which §5 forbids. Leaving them means they are visibly wrong until Stage 5 |
| **D2** | **`ZOOM`.** It carries Zoom Video's name, has one 180-share holding and no cached close. Is it a seeding error to correct, or a real historical position to preserve as a delisted identity? | Only you know whether that holding was meant to exist |
| **D3** | **EODHD documentation pass.** Shall I spend a bounded pass establishing which reference-data and corporate-action endpoints are in the current plan? No live calls, documentation only | §4 asks for it; it is reading, not building |
| **D4** | **GOOG/GOOGL research.** Both rows have their own `thesis`. Confirm the migration promotes **nothing** and both stay listing-scoped until an analyst decides | My plan assumes this; it is the §12-compliant default but it is a product call |
| **D5** | **FX.** 862 of 912 assets are USD and no portfolio is multi-currency today. Build the minimal FX foundation now, or defer to P1 with a disclosure-on-missing rule? | §18 asks for the smallest safe foundation; "safe" today may mean "refuse to value a multi-currency book" rather than "convert" |

---

## 12. Implementation ledger (§62)

| Capability | State |
|---|---|
| Existing-architecture assessment | **Designed** (this document) |
| EODHD capability classification | **Not started** — blocked on D3 |
| Issuer / security / listing tables | **Designed** |
| `security_relationships` with four types | **Designed** |
| `price_history_cache` identity + basis | **Designed** |
| `markFor` basis-compatibility refusal | **Designed** |
| Corporate action registry | **Designed** |
| Split reconciliation | **Not started** |
| Research scope model | **Designed** |
| Asset Workspace instrument selection | **Not started** |
| Issuer exposure aggregation | **Not started** |
| ACT AI identity awareness | **Not started** |
| FX foundation | **Not started** — blocked on D5 |

**Defects, separated from unfinished capabilities:**

| Defect | Status |
|---|---|
| Ten positions on an incompatible price/quantity basis (G1) | **Newly discovered, material, not corrected.** Cause established. Demo tenant only |
| `ZM`/`ZOOM` probable misidentification | **Newly discovered**, needs D2 |
| `isin`/`figi`/`mic` empty on all 912 | **Newly discovered**, data gap not a code defect |
| `exchange` missing on 507 of 912 | **Newly discovered**, data gap |

**Nothing in this document is implemented, merged, deployed or
production-verified. Production-verified closures: 0.**

---

## 13. Deferred findings (§65)

Found during inspection, outside this workstream, **not fixed**:

- `assets.current_price` is a dead undated column, NULL for most rows, still
  selected by some callers. Retiring it is a separate change.
- `AVB`'s newest cached close is **2026-08-24**, three months stale. That is a
  freshness fault, not an identity one.
- *(Resolved during writing, and promoted into §5: the unique key is
  `(symbol, date)`, excluding source and basis. Not a deferred finding — it is
  a design constraint.)*
