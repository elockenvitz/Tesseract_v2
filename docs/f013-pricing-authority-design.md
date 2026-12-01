# F-013 — Pricing authority: evidence, design, containment

Measured against production project `wfcebeagznzgeuyysbnt` on 2026-11-30
(database clock 2026-12-01 UTC). Every figure below is from a read-only
query or from the working tree; nothing was written.

---

## The worst of it, first

### P0-1 · `assets.current_price` has no writer, and is empty for most of the book

| | |
|---|---|
| Held assets (distinct, across all books) | **149** |
| …whose `assets.current_price` is **NULL** | **83** (56%) |
| Last write to `current_price`, AAPL / MSFT / NVDA | **2026-08-18** |

NVDA's `current_price` is NULL, as the commercial-production note said.
AAPL's is 276.49 — which is also, exactly, its seeded holdings mark.
MSFT's is 385.20 — which is also, exactly, its seeded holdings mark.

That is the whole story of this column: it was populated once in August
from the same seed that wrote the holdings marks, and nothing has written
it since. It is not a stale price feed. It is a **fossil of the seeding
script**, and it is absent for the majority of names.

So the `$385.20` that the video session saw in two places is one value
read twice, not two systems agreeing.

### P0-2 · Nothing refreshes prices on a schedule

`cron.job` in production holds five jobs:

```
1  * * * * *     execute-workflow-automation-rules
3  */15 * * * *  process-branch-ending-rules
4  */5 * * * *   check-ending-rules
5  */2 * * * *   expire-stale-sessions
6  17 3 * * *    cleanup-cron-job-history
```

**None of them touches a price.** `price_history_cache` is written only
when a person opens something that asks for a quote. Its freshness is
therefore a map of where attention went:

| Newest cached close | Held symbols |
|---|---|
| 2026-11-30 | **63** |
| 2026-11-27 | **81** |
| 2026-11-09 | 1 |
| 2026-08-24 | 1 |
| not cached at all | 3 |

The 63 are the names someone looked at in the last few days. The 81 are a
batch that stopped on the 27th.

This matters more than it looks. `DAILY_CLOSE_POLICY.maxAgeMs` is five
days. The 81-symbol cohort is four days old today, so it is *inside* the
freshness window — and tips **outside it tomorrow**, all at once, with no
code change and nobody touching anything.

### P0-3 · The three MSFT prices are three different sources, and the fresh one is not the one the book uses

| Surface | Value | Actual source | As of |
|---|---|---|---|
| `portfolio_holdings.price`, `assets.current_price` | $385.20 | August seed | 2026-08-18 |
| Asset page header | $487.20 | live intraday quote via the Edge proxy | intraday 11-30 |
| Recommendation card, chart | $492.57 | `price_history_cache.close` | 2026-11-30 |

Verified: MSFT's newest cached close **is** 492.57, written by
`yahoo_chart_v8_edge` at 2026-11-30 14:35 UTC.

So the recommendation card and the chart are reading the *right* table.
The header is reading a live quote, which legitimately differs from a
close. The $385.20 is the only wrong number, and it is the one the
portfolio is valued and weighted on.

NVDA is the same shape and worse:

| | |
|---|---|
| `portfolio_holdings.price` (current snapshot) | 178.60 |
| another holdings mark on the same name | 875.30 |
| newest cached close | **148.475** (2026-11-30) |
| `assets.current_price` | **NULL** |

178.60 against a real 148.475 overstates NVDA by **20.3%**. The 875.30
mark is a pre-split figure left in the seed. And this is exactly the
input to "NVDA is larger than its conviction" — the judgment is not
wrong about the arithmetic, it is wrong about the price, and it states
the conclusion with no indication that the price behind it is a seed.

### P1 · The authority the design calls for already exists — scoped to one feature

This is the most useful finding, because it shrinks the work
substantially. Four modules already in production do the pieces:

| Module | What it already does |
|---|---|
| `lib/outcomes/current-price.ts` | cache-first resolver returning `{ price, asOf, stale }`; falls back to `assets.current_price` **flagged as undated**; returns nothing rather than guess |
| `lib/market-data/freshness.ts` | `effectiveAt` vs `observedAt`, `Adjustment` incl. `'unknown'`, per-class policies, absence as `null` |
| `lib/market-data/quote-provenance.ts` | currency and minor-unit handling, delivery term, refuses to render a day-change the provider did not supply |
| `lib/market-data/sizing-price.ts` | the write-path gate: `PriceBasis`, `assessSizingPrice`, `assertBookablePrice`, `allowStaleBasis` |

`lib/outcomes/current-price.ts` is the canonical latest-price authority
the brief asks for. Its header already states the rule, already names the
2026-08-18 write, already explains why a dated old close beats an undated
one. It is simply **in `lib/outcomes/`**, so only Outcomes uses it.

The recommendation below is therefore not "build an authority". It is
**move the one that exists to where everything can reach it, and route
the classified consumers through it.**

### P2 · The provider is Yahoo, on three paths, one of them dead

| `source` | Rows | Symbols | Last fetch |
|---|---|---|---|
| `yahoo_chart_v8_edge` | 3,747 | 122 | 2026-11-30 14:35 |
| `yahoo_chart_v8` | 43,757 | 136 | 2026-11-28 03:36 |
| `yahoo_finance` | 600 | 8 | 2026-08-10 |

Flagged, not actioned: Yahoo's chart endpoint is not licensed for
redistribution to paying clients. That is a commercial decision, not a
stabilization task, and the brief rules out starting a provider project.
The design below is provider-independent so that the decision can be
taken later without re-plumbing.

---

## The eleven questions, answered

1. **Coverage** — 146 of 149 held names are in `price_history_cache`; 3
   are absent entirely.
2. **Freshness** — 63 at 2026-11-30, 81 at 2026-11-27, 1 at 2026-11-09,
   1 at 2026-08-24. Not uniform, and not a function of the market.
3. **Providers** — Yahoo, three source tags, table above.
4. **Adjustment semantics** — the cache has **no adjustment column**.
   NVDA's own cached history is internally consistent across its split
   (2026-06-01 → 224.36, 2026-11-30 → 148.475), so what Yahoo returns is
   adjusted in practice — but nothing records that, so a consumer cannot
   tell. `freshness.ts` already has `Adjustment` with `'unknown'` as a
   first-class value; the cache does not populate it.
5. **Is the cache reliable enough to maintain `assets.current_price`?**
   For 63 names today, yes. For 81, it is four days old. For 3, there is
   nothing. **Not reliable enough to back a column that financial code
   reads without checking a date** — which is the whole problem with the
   column, not with the cache.
6. **Refresh schedule / Edge Functions / jobs** — there is no schedule.
   `yahoo_chart_v8_edge` is the Edge proxy, invoked by user activity.
7. **Activity-driven or scheduled?** — **Entirely activity-driven.** The
   63/81 split is the proof.
8. **Raw vs adjusted** — see 4. Adjusted in practice, unrecorded.
9. **Currency / exchange / session / corporate actions** — every held
   asset is USD or NULL currency, so multi-currency is not live today.
   `exchange` is `'Unknown'`, `'N/A'` or NULL for a large share of rows,
   so exchange cannot be used to derive a session. `quote-provenance.ts`
   already handles minor units (GBX pence) for when it does matter.
10. **Existing timestamps and source metadata** — `price_history_cache`
    has `date`, `source`, `fetched_at`, `created_at`. That is
    `effectiveAt` *and* `observedAt` *and* provenance, already stored.
    `assets.current_price` has **none of the three**.
11. **Migration path** — 45 non-test files read `current_price`, plus two
    invoker RPCs, `outcomes_payload` and `position_chart_payload`.
    (Correcting an earlier figure: it is two price-reading RPCs, not
    three, and neither is `SECURITY DEFINER`.) The path is the
    classification below, not a sweep.

---

## Consumer classification

The brief is right that these must not all use one price. Eight classes,
each with what it should read and what it must do when that is missing.

| # | Class | Example surfaces | Correct basis | On stale / absent |
|---|---|---|---|---|
| 1 | **Informational display** | asset header, chart, lists, screens | live quote; cached close as fallback | **show it, labelled** with its as-of. Never hide a price for being old. |
| 2 | **Current portfolio valuation** | NAV, weights, concentration | newest cached close + as-of | show, labelled, and state the as-of **at the portfolio level**, not per row |
| 3 | **Historical portfolio valuation** | performance, attribution windows | the close **for that date** | fail closed — a missing historical close must not silently use today's |
| 4 | **Simulation** | Trade Lab variants | newest cached close + as-of | show the variant, **refuse to promote it** |
| 5 | **Recommendation / decision sizing** | accept-sizing, weight → shares | cached close inside `DAILY_CLOSE_POLICY` | **fail closed.** This is the F-003b dependency. |
| 6 | **Execution estimate** | pre-trade notional | cached close + as-of | show, labelled stale; do not block |
| 7 | **Confirmed execution record** | `accepted_trades.price_at_acceptance`, trade book events | **immutable, as recorded** | never repriced, never recomputed, quote availability irrelevant |
| 8 | **ACT AI context** | AI answers, derived judgments | the resolver's full verdict, as-of included | the AI must **say** the as-of, or decline the comparison |

Class 7 is the one to be most careful about: the brief's instruction not
to reprice history and its instruction that imports keep working are the
same instruction, and the code already honours it —
`createCorrectionTrade` sets `allow_stale_basis` default **true**, with a
comment explaining that a deliberately-dated historical close is a
legitimate basis. That stays.

Class 8 is the gap the new evidence exposes. "NVDA is larger than its
conviction" is a class-8 output computed from a class-2 input, and
neither layer carried an as-of, so the judgment was stated flatly.

---

## Recommendation

**Promote the existing resolver; do not build a new one.**

### 1. Move the authority out of Outcomes

`lib/outcomes/current-price.ts` → `lib/market-data/current-price.ts`,
re-exported from its old path so no caller breaks. Extend its verdict to
carry what `freshness.ts` already models:

```ts
interface CurrentPrice {
  price: number
  asOf: string | null
  stale: boolean
  source: 'cached_close' | 'live_quote' | 'undated_column'
  adjustment: Adjustment          // 'unknown' for Yahoo, honestly
  verdict: FreshnessVerdict       // from freshness.ts
}
```

### 2. Do **not** maintain `assets.current_price`

The brief asks whether a maintained projection preserves compatibility.
It would — but the evidence argues against it:

- It is NULL for 56% of held names, so a writer would have to invent
  values for 83 assets or leave the column half-populated, which is the
  worst of both.
- It has no timestamp column, so a maintained value is still undated at
  the point of use. A reader cannot distinguish "refreshed an hour ago"
  from "seeded in August" without a schema change anyway.
- Writing it on a schedule needs the schedule that does not exist (P0-2).

**Retire it instead**, in this order: (a) resolver-first everywhere, with
the column as the flagged last-resort fallback the resolver already
implements; (b) when no class-2-to-8 consumer reads it directly, drop the
reads; (c) only then consider the column itself. Step (c) needs explicit
approval and is not part of stabilization.

This differs from the earlier investigation note, which leaned toward
giving the column a writer plus an as-of column. The 83 NULLs and the
absent cron are what changed it: there is nothing to write from on a
schedule, and half the names have no value to date.

### 3. Fix the derived layer, not only the display layer

This is the explicit new instruction and it is the part a price-source
change does **not** give you for free. Three concrete pieces:

- **Weights and concentration** must carry the as-of of the prices they
  were computed from, and surface it once per portfolio. A weight is a
  ratio of two priced numbers; if either is a seed, the ratio is a seed.
- **Target proximity** must refuse rather than compute when the price
  and the target cannot be dated to a common basis. A "% to target" from
  a seeded price is a precise, confident, meaningless number — the same
  shape `quote-provenance.ts` already refuses for day-change.
- **ACT AI** must receive the resolver verdict, not a bare number, and
  must state the as-of in any comparative claim. "NVDA is larger than its
  conviction" is only sayable if the price behind it can be dated.

### 4. Provider independence

Nothing above names Yahoo. The resolver reads `price_history_cache`;
whatever writes that table is replaceable. A licensed feed later changes
the writer and the `source` tag, not the 45 readers.

---

## Immediate containment, before any of the above

Two changes, both small, both independently shippable.

### C-1 · Fail closed on class 5, where a number becomes a position

`assessSizingPrice` already produces the verdict. The containment is to
stop the paths that bypass it:

- `bulkPromoteFromSimulation` does not set `allow_stale_basis` — so it
  already defaults false and already refuses. **Verify, don't change.**
- `acceptFromInboxToAcceptedTrade` sets `allow_stale_basis: true`. Its
  comment says this is because it sizes against the book's own mark —
  which is precisely the seeded mark. **This is the one to close.**
- `createCorrectionTrade`'s default-true stays, for class 7.

A refusal must name the asset, the as-of it found, and the policy window
it missed. A silent refusal is the F-003a defect again.

### C-2 · State the as-of wherever a price drives a visible judgment

Portfolio weights, concentration, target proximity. One line per
surface, from the resolver's `asOf`. This keeps class 1 and 2 fully
available with honest labelling, which is what the brief asks for, and it
makes the 81-symbol cohort's rollover tomorrow **visible** rather than
silent.

Neither containment change deletes, reprices or rewrites anything
historical.

---

## Rollout sequence

| Step | Change | Risk | Approval needed |
|---|---|---|---|
| 0 | Merge #371, #372, #373 | low — tests and gates green | yes, merge approval |
| 1 | **C-1**: close `allow_stale_basis` on the inbox path | low; may block a demo acceptance, which is the point | yes, because it can affect a live capture |
| 2 | **C-2**: as-of labels on weights, concentration, target proximity | low; additive display | no |
| 3 | Move resolver to `lib/market-data`, re-export from old path | none; no behaviour change | no |
| 4 | Route class 2, 3, 4 through the resolver | medium; valuation figures will MOVE, correctly — MSFT 385.20 → 492.57, NVDA 178.60 → 148.475 | yes, and coordinate with video capture |
| 5 | Route class 8 (ACT AI) through the resolver verdict | medium | yes |
| 6 | Remove direct `current_price` reads from class 2–8 | low once 4 and 5 land | no |
| 7 | Consider the column itself | — | yes, separately |

**Step 4 is the one that invalidates captures.** It is the step where
the product starts showing different, correct numbers. It should not land
while the video session is capturing portfolio or sizing screens.

---

## F-003b — remaining dependencies

F-003b is "a simulation-sourced trade reaches `accepted_trades` with null
`target_shares`, `delta_shares` and `price_at_acceptance`, carrying only
`sizing_input: "+0.5"`". PR #372 stops that row from pretending to
execute. It does not resolve the sizing.

Resolving it needs, in order:

1. **A datable price for the name.** "+0.5% of the book" becomes a share
   count only through a price. Today that price would be the seeded mark
   — which is how the AAPL assumed-execution discrepancy happened. This
   is step 3 above at minimum, step 4 to be safe.
2. **A decision on what happens when the price is not datable.** Class 5
   says fail closed. That means some simulation promotions will refuse,
   visibly, rather than book a number. That is a product decision, not a
   technical one.
3. **A decision on the existing MSFT row.** Preserved as evidence for
   now. Once 1 and 2 land it can be either cancelled (releasing the open
   slot for Global Equity Core / MSFT) or re-sized from a dated price
   with an audit note. Both need the original event, the correction basis
   and the trail — per the brief. Cancelling is the smaller claim.

Not blocked on: anything in F-011 or F-012a.

---

## Adjacent findings, unfixed

These were found while measuring F-013 and are **not** patched:

1. **`portfolio_holdings.cost` is seeded equal to `price`** across the
   demo corpus, so average cost basis is not a real basis even now that
   it renders the right field. Same root cause as this finding.
2. **NVDA carries a pre-split 875.30 mark** in `portfolio_holdings`.
   Historical data, not to be rewritten — but any surface that charts a
   holdings price series will show a 6x cliff that is not a price move.
3. **`price_history_cache` has no `adjustment` column**, so no consumer
   can distinguish adjusted from raw. `freshness.ts` already has the
   vocabulary for it.
4. **3 held assets have no cached price at all.** Whatever the resolver
   does for them is what the product does for them.
5. **`yahoo_finance` source tag is dead** since 2026-08-10, with 600
   rows still in the table under it.
