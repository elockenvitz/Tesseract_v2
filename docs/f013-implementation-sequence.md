# F-013 — Implementation sequence, pricing authority, and scheduled ingestion

Written 2026-11-30. Extends `docs/f013-pricing-authority-design.md` (PR #374),
which established *what is wrong*. This document is *what to build, in what
order, and what it costs*.

Every number below was measured against production read-only on 2026-11-30.
Measurements are per organization wherever an aggregate would merge tenants,
because the Management API bypasses RLS and silently sums 26+ orgs.

---

## The finding that reshapes the plan

**The book's carrying price is not slightly stale. It is a median of 186
days old, and in nine of twelve active organizations not one position is
within the five-day freshness window.**

Current marks, per org, oldest-first by trading activity:

| Organization | Current positions | Median mark age | Oldest | Within 5 days | Accepted trades |
|---|---|---|---|---|---|
| Tesseract | 77 | **299 d** | 486 d | **0** | 40 |
| Campbell Capital | 36 | 168 d | 168 d | **0** | 4 |
| Tesseract Demo | 70 | 1 d | 2 d | 70 | 2 |
| Aruba Capital | 36 | 50 d | 50 d | **0** | 2 |
| Caffrey Capital | 35 | 162 d | 162 d | **0** | 2 |
| QA Lifecycle Validation | 36 | 11 d | 11 d | **0** | 1 |
| Tails Cap | 36 | 57 d | 57 d | **0** | 1 |
| Xtina Capital | 36 | 41 d | 41 d | **0** | 1 |
| Homler Capital | 35 | 158 d | 158 d | **0** | 1 |
| DDD | 35 | 181 d | 181 d | **0** | 1 |
| Zippity Doo Da Capital | 35 | 189 d | 189 d | **0** | 1 |
| Kappy Capital | 104 | 224 d | 224 d | **0** | 0 |

Across all orgs: 1,204 current positions, **1,098 of them (91%) marked more
than 30 days ago**, 882 (73%) more than 90 days ago.

Tesseract Demo is the single exception at 1–2 days, and it is the exception
because it is being actively re-seeded for commercial production. **It is
therefore the worst possible place to judge whether pricing works.**

### Why this changes C-1

C-1 as first scoped was "remove the unconditional `allow_stale_basis: true`".
Taken literally — refuse a basis older than the freshness policy — that
refuses acceptance in **eleven of twelve organizations**, including the only
org with meaningful trade history. The author of `accept-sizing.ts` predicted
exactly this in the code comment: *"refusing it would block every approval on
a book that has not been re-marked."* The measurement proves the prediction.

So a ceiling alone is not containment; it is an outage. The containment has
to be built differently, and the shape is set out in Step 2 below.

---

## What the architecture must carry

The brief named nine properties. Each already has a home in the codebase or
needs one; this is the full field list for the canonical resolver, with where
it comes from today.

| Property | Exists? | Where |
|---|---|---|
| Current price | partly | `lib/outcomes/current-price.ts`, cache-first |
| As-of timestamp | yes | `freshness.ts` separates `effectiveAt` from `observedAt` |
| Provider source | yes | `price_history_cache.source`; three distinct Yahoo tags |
| Currency | yes | `quote-provenance.ts`; GBp-is-pence handled |
| Trading-session semantics | **no** | nothing distinguishes pre/regular/post/closed |
| Freshness status | yes | `assessSizingPrice` → `ok` / `gated` / refused |
| Raw vs adjusted | **partly** | `Adjustment` type exists; `price_history_cache` has **no adjustment column**, so every stored close is `'unknown'` |
| Explicit unavailable / stale states | yes | the verdict is a union, not a nullable number |
| Pricing purpose | **no** | the same number serves research, valuation and sizing |

Two of the nine are genuinely absent (session semantics, pricing purpose) and
one is structurally absent in storage (adjustment). Those are the new build.
The rest is promotion, not invention.

### The two-sided authority

A frontend TypeScript resolver cannot serve a Postgres RPC that sizes a
trade. But two independent implementations is how you get two pricing
authorities that disagree — which is the defect we are fixing. The rule:

> **One table is the authority. Both sides read it; neither side computes a
> price of its own.**

- **Storage is the authority.** `price_history_cache`, extended with the
  missing columns (`adjustment`, `session`, `currency`), is the single
  source. Nothing else may be read as a current price.
- **Postgres owns resolution.** A `SECURITY DEFINER` function
  `resolve_current_price(asset_id, purpose)` returns the full record — price,
  as-of, source, currency, adjustment, session, freshness verdict — or an
  explicit unavailable state. It is the only place the selection rule lives.
- **TypeScript calls it; it does not reimplement it.**
  `lib/outcomes/current-price.ts` is rewritten as a thin client over that
  function, keeping its existing `{price, asOf, stale}` shape as the
  narrow public surface so the 45 current readers migrate without a rewrite.
- **`assessSizingPrice` stays in TypeScript** and keeps being the judge of
  *fitness for a purpose*, because it is pure, already tested, and already
  carries the FAIL-CLOSED / GATED distinction. Resolution and judgement are
  separate jobs; only resolution needs to be in the database.

`assets.current_price` is retired, not fed. It has no writer, 83 of 149 held
assets are NULL, and every non-NULL value was last written 2026-08-18.

---

## Implementation sequence

Steps are ordered so that **nothing user-visible changes until step 5**, and
step 5 is the one that needs a production-release decision.

| # | Step | Visible change | Blocked on |
|---|---|---|---|
| 1 | Add `adjustment`, `session`, `currency` to `price_history_cache`; backfill as `'unknown'` | none | migration approval |
| 2 | **C-1 containment** — stale basis becomes an acknowledged decision, not a silent one | accept dialog gains a quantified comparison | nothing |
| 3 | `resolve_current_price()` RPC + `lib/outcomes/current-price.ts` rewritten over it; both behind a read-only parity harness that asserts old and new agree | none | step 1 |
| 4 | Scheduled ingestion, **dry-run only** — writes nothing, logs what it would fetch | none | provider decision |
| 5 | Ingestion goes live; derived figures (weights, concentration, target proximity) start carrying an as-of | **yes — displayed valuations change** | **explicit go-ahead; coordinate with commercial production** |
| 6 | Retire `assets.current_price` reads, 45 files, in batches by surface | none if step 5 landed | step 5 |
| 7 | **F-003b** — promotion requires complete resolved sizing | simulation promotion can refuse | steps 3 + 5 |

### Step 2 in detail — the C-1 containment that actually works

Given a 186-day median, "refuse a stale basis" is an outage and "warn and
proceed" is what we already do (and what produced the AAPL loss). The third
option is the right one:

**Make the staleness a decision somebody takes, with the cost of taking it
shown in shares and cash.**

- `assessSizingPrice` gains a severity split: `gated` (within a ceiling) and
  `severely_stale` (beyond it). It already computes `ageDays`.
- `accept-sizing.ts` and `acceptFromInboxToAcceptedTrade` stop passing
  `allow_stale_basis: true` unconditionally. They pass it only when the
  caller supplies an explicit acknowledgment, which **defaults to absent**.
- Without that acknowledgment, a severely stale basis does not commit.
  The refusal is not generic — it carries the arithmetic:

  > *This sizing uses this portfolio's carrying price for AAPL, $228.50,
  > marked 34 days ago. The last stored close is $332.89. At the carrying
  > price this instruction is 743 shares and $169,776; at the last close it
  > is 510 shares and $247,337. Re-mark the book for a current valuation, or
  > confirm you intend to size against the carrying price.*

- The comparison price is read for **display only**. It does not become a
  second pricing authority and it does not size the trade. Where no
  comparison can be resolved, the message says so rather than inventing one.

This preserves every activity the brief protected — research, idea
development, draft recommendations, review of reasoning, rejection, deferral,
decision acknowledgment, recording independently confirmed executions, and
`createCorrectionTrade`'s documented default-true for re-booking a past fill
at its own date. None of those is a financial commitment, and none is
touched.

**Open decision for you:** the ceiling that separates `gated` from
`severely_stale`. At 5 days, 11 of 12 orgs always see the acknowledgment. At
30 days, 10 of 12 do. There is no ceiling that both catches the AAPL case and
stays quiet on the current corpus, because the current corpus *is* the AAPL
case. My recommendation is **5 trading days**, matching
`DAILY_CLOSE_POLICY`, and to accept that the acknowledgment fires constantly
until ingestion lands — because that is the truth about the data, and a gate
that is quiet on this corpus would be decoration.

---

## Freshness is not one number

The brief was right that five calendar days is the wrong question. Three
different jobs need three different answers, and conflating them is how a
seeded mark ended up sizing a trade.

| Purpose | Requirement | On a breach |
|---|---|---|
| **Informational research** — a chart, a note, a price on a page | Any dated, sourced price. Weeks old is fine. | Label the as-of. Never refuse. |
| **Portfolio valuation** — weights, concentration, target proximity, exposure | Most recent close, ≤ 5 trading days. | Show the figure **with its as-of**, and mark it indicative. Never present it as current. |
| **Actionable execution sizing** — shares, cash, assumed proceeds | Most recent close, ≤ 1 trading day, dated and sourced. | Do not commit without explicit acknowledgment carrying the quantified delta. |

The third tier is the only one that may block, and the only one that must.

**This also settles a question the brief raised separately.** Current
indicative valuations are computed from *current quantities* × *current
resolved price*. Historical snapshots keep their own prices and costs and are
never repriced. A view must say which of the two it is showing; today the
holdings tile shows a snapshot and reads like a current valuation.

---

## Scheduled market data refresh

### The universe is small — this is the good news

| Tier | Definition | Distinct symbols |
|---|---|---|
| 1 | Active portfolio holdings (shares ≠ 0) | **149** |
| 2 | Pending investment recommendations | **16** |
| 3 | Active simulations / Trade Lab | **0** (Trade Lab has no rows) |
| 4 | Active coverage universes | **106** |
| 5 | Watchlists and lists | **28** |
| | **Tiers 1–3, deduplicated** | **155** |
| | **All tiers, deduplicated** | **209** |
| | (`assets` table total, for contrast) | 912 |

`price_history_cache` already holds 48,104 rows across 207 symbols — so the
cache coverage is effectively already the whole universe. **What is missing is
not coverage. It is a writer that runs on a clock.**

### Recommendation

- **One daily close job**, after the US close, over tiers 1–3 (**155
  symbols**) — the actionable set. Tiers 4–5 fold in on the same run, since
  209 symbols is no more expensive than 155 at this scale.
- **Deduplicate by symbol before fetching**, not per portfolio. The 1,204
  position rows collapse to 149 symbols; fetching per position would be an
  8× overcharge.
- **Market calendar**: run on US trading days only. No run on weekends or
  exchange holidays. A missing day must be *absent*, never a forward-filled
  copy of the prior close — a duplicated close is indistinguishable from a
  flat day and corrupts every return calculation downstream.
- **Non-US listings** need their own calendar. `assets.exchange` is the
  literal string `'Unknown'` across the corpus, so exchange is not currently
  derivable and every symbol would be treated as US. **That is a gap to
  close before a non-US position is sized.**
- **Rate limits and cost**: ~209 requests/day ≈ 6,300/month. Well inside any
  commercial tier. At one request per symbol per day this is a rounding error
  against the existing `yahoo_chart_v8_edge` volume (288 calls already
  observed in production from user activity alone).
- **Failure recovery**: the job is idempotent on `(symbol, date)`. A failed
  symbol is retried with exponential backoff, capped, and then **left
  absent** — never filled with the prior close. Partial success is the normal
  outcome and must not fail the run.
- **Monitoring**: the job writes a run record (symbols attempted, written,
  failed, duration). The operational question *"is pricing current?"* must be
  answerable without a database query. A run that writes zero rows while
  reporting success is the failure mode to alarm on.
- **Freshness safeguard**: the resolver returns an explicit unavailable or
  stale state. It must never fall back to `assets.current_price`, to an
  undated holdings mark, or to the newest row regardless of age. Those three
  fallbacks are how the current defect is constructed.

### Provider requirements, for a future licensed feed

The ingestion mechanism should be written against an interface, not against
Yahoo. `src/lib/market-data/` already has `ProviderManager` — with **zero
callers**, which is the right abstraction sitting unused.

A licensed provider must supply: adjusted **and** unadjusted closes
separately; an explicit as-of per bar; corporate-action events, not just
adjusted series; currency and minor-unit declaration; an exchange calendar;
and redistribution terms that cover showing a price to a logged-in user of a
different organization.

**Licensing is the live risk, not cost.** EODHD is single-seat today, and
`price_history_cache` is readable across orgs — so a scheduled job that
populates one shared cache from a single-seat licence is a licensing
exposure, not merely a technical one. **This must be resolved before a
scheduled refresh is switched on**, and it is a reason to choose the
provider before building step 4 rather than after.

**Nothing in this section is activated by this document.** Step 4 is
dry-run; step 5 needs an explicit go-ahead.

---

## Decisions I need from you

1. **The staleness ceiling** for `severely_stale`. Recommendation: 5 trading
   days, accepting that the acknowledgment fires constantly until ingestion
   lands.
2. **The provider**, before step 4 is built — because the licensing question
   above gates step 5 regardless of engineering.
3. **Step 1's migration** (three columns on `price_history_cache`).
4. **Step 5's release window**, which is the one that changes displayed
   valuations and must be coordinated with commercial production.
5. Whether tiers 4–5 are in the first ingestion run. Recommendation: yes;
   209 symbols costs the same as 155 in practice.

## Adjacent problems found, not fixed here

1. `price_history_cache` has **no adjustment column**, so every stored close
   is `Adjustment: 'unknown'`. A split silently rebases a chart.
2. `assets.exchange` is the literal `'Unknown'` corpus-wide, so no market
   calendar can be derived per symbol.
3. `portfolio_holdings.cost` is seeded equal to `price` across the corpus.
   It is **not** genuine acquisition cost and must not be labelled "cost
   basis" anywhere it is shown.
4. `ProviderManager` in `src/lib/market-data/` has zero callers.
5. Three distinct Yahoo source tags coexist in `price_history_cache.source`,
   so "which provider said this" is currently ambiguous.
