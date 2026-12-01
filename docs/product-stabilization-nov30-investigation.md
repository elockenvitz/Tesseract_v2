# Product stabilization, 30 Nov 2026 — investigation and remediation sequence

Investigating F-003, F-011, F-012 and F-013 from
`commercial-production-findings.md` (video session). Evidence is read-only
production SQL (`transaction_read_only = on`, verified once before any query)
plus source inspection at `origin/main` `b33066ae`.

Nothing has been changed, cleared or migrated. The stuck MSFT trade and every
holdings row are untouched.

**Three of the four reported root causes are wrong.** Two of the three
proposed remediations would make the product worse. Details per finding.

---

## P0 — F-013 is not a pricing inconsistency. `assets.current_price` has no writer.

**The register says "$276.49 is canonical."** It is not. It is 104 days old.

AAPL and MSFT, all sources, same instant (30 Nov 2026):

| source | AAPL | MSFT | when it was true |
| --- | --- | --- | --- |
| `price_history_cache` close | **358.11** | **492.57** | 2026-11-30, fetched 14:34 UTC |
| asset page header (live quote) | ~354.00 | — | 2026-11-30 intraday |
| `assets.current_price` | 276.49 | 385.20 | **unknown — no as-of column exists** |
| `portfolio_holdings.price` (book mark) | 276.49 | 385.20 | copied forward daily |
| `accepted_trades.price_at_acceptance` | 276.49 | null | acceptance time |

### The decisive evidence

```
select count(*) total,
       count(*) filter (where current_price is not null) priced,
       max(updated_at) newest
from assets;
→ total 912 | priced 68 | newest 2026-08-18 20:56:58+00
```

Every row in `assets` was last touched before 18 Aug 2026. Only 68 of 912
rows carry a price at all.

```
grep -rn "current_price" src | grep -E "update\(|upsert\(|insert\("   → 0 hits
grep -rn "current_price" supabase/functions | grep -E "update\(|upsert\(" → 0 hits
```

**Nothing writes `assets.current_price`.** It is a write-abandoned column,
read by **126 sites across 30+ files**, and snapshotted by three migrations as
*"Market price at decision time"*
(`20260313172549_add_decision_price_snapshots.sql:84`,
`20260426130000_outcomes_payload_rpc.sql:170`,
`20260808120000_deferral_price_snapshots.sql:31`).

`assets` has **no `organization_id`** — it is global reference data. So this is
not a demo-tenant artifact. It is every organization, every asset, every
surface that reads the column.

### It has already cost money in the book

The AAPL trim that executed cleanly on 30 Nov (`064312dc`, the register's
"control case") booked at 276.49:

- `delta_shares` −13,563, `notional_value` **$3,750,033.87**
- at the real 30 Nov close of 358.11 the same 13,563 shares are **$4,857,526**
- the book was credited **$1,107,492 (29.5%) too little** cash

`portfolio_holdings` for Global Equity Core on 2026-11-30 shows
`CASH_USD = 8,750,064.96`, which is exactly `5,000,031.09 + 3,750,033.87`. The
wrong number is in the book, reconciled `matched`.

MSFT is marked at 385.20 against a market of 492.57 — the book understates it
by **21.8%**.

### Why the existing gate did not stop it

`src/lib/market-data/sizing-price.ts` is correct and already classifies a book
mark as `undated_book_mark`, never `ok`. But
`acceptFromInboxToAcceptedTrade` sets `allow_stale_basis: true`
(`accepted-trade-service.ts:1106`), deliberately, because
`target = current + delta` only closes when both sides are in the same money.
The PM sees `sized.priceWarning` at accept time and **nothing is persisted on
the trade** recording that its price was unverifiable. `staleness_flagged_at`
is a different concept (the reconciler's inactivity window) and is null here.

Book marks also satisfy `price == cost` for AAPL and MSFT, which is the
seeded-mark signature — these marks were never market prices.

### What is intentional vs defective

| semantic | intended | actual | verdict |
| --- | --- | --- | --- |
| current market price | live or last close | `assets.current_price`, abandoned Aug | **defect** |
| last available price + timestamp | `price_history_cache` | correct, fresh | ok |
| portfolio valuation price | book mark, labelled as such | stale seed, labelled "current" | **defect** |
| assumed execution price | book mark, gated + recorded | gated, **not recorded** | **defect** |
| confirmed execution price | broker fill | no path exists | gap, out of scope |
| simulation price | stated basis | live quote, basis unstated | **defect** (mixed basis) |
| historical execution record | never repriced | correctly frozen | ok |

**The register's proposed fix — make every surface read $276.49 — is exactly
backwards** and would freeze the stale price into the surfaces that currently
tell the truth.

---

## P1 — F-011 confirmed, and worse than reported: the portfolio is *always* absent, not sometimes.

The reported line is real:

```js
// src/components/asset-v2/EntryOrientation.tsx:563
const book = context.portfolioName ?? facts.position?.portfolioName ?? null
```

But the register frames the fallback as firing "when the request's own
portfolio is absent from `context`". It is absent **every time**, for **every
card family**:

```js
// src/lib/desktop-ideas/selection.ts, selectionFor()
const book = (card as unknown as { books?: { id?: string; name?: string }[] }).books?.[0]
...
portfolioId: book?.id ?? null,
portfolioName: book?.name ?? null,
```

`SignalCard` has **no `books` field**. Its top-level fields are id, type,
surface, severity, kindLabel, headline, metric, body, prompt, entity, context,
evidence, actions, provenance, expiry, dedupeKey, capital. No builder emits
`books`. The `as unknown` cast is what hides it from the typechecker. Dead
since `ea616710`, 11 Sep 2026.

### The full chain

1. `selectionFor` → `portfolioId: null`, `portfolioName: null`. Always.
2. `AssetWorkspace.tsx:304` → `primaryPosition(data.positions, null)` →
   `positions[0]`, i.e. **the largest stake across all books**.
3. `EntryOrientation.tsx:563` → names that book in the headline.
4. `AssetWorkspace.tsx:1274` → *"Against the book"* reads
   `position.portfolioName` and `position.weightPct` from the same wrong book.

The recommendation producer had the right answer the whole time:
`decision-recommendation.ts` sets `portfolioId: d.portfolioId` and
`portfolioName: d.portfolioName ?? 'Portfolio'` from `decision_requests`, and
that row **does** travel to the pane as `entry.source`. `entryContextFor` just
never reads it — it takes the portfolio from `selection`, not from `row`.

### Why it fabricates plausibly

MSFT, Tesseract Demo, measured:

| book | shares | market value at book mark |
| --- | --- | --- |
| Concentrated Quality | 94,107 | $36,250,016 |
| Global Equity Core | 20,119 | $7,749,839 |

Concentrated Quality is `positions[0]`, so the card answers a Global Equity
Core request with Concentrated Quality's 14.50%. A 4.60% proposal reads as a
two-thirds **cut** when it is in fact an **increase** on Global Equity Core's
~8.3%.

The false branch of that same block reads *"Not held in the book this request
is for"* — the code already knows which book it is supposed to be about.

**Severity: P0 on consequence, P1 on reach.** It inverts the direction of a
trade, but only on the Dashboard/Ideas decision-prep pane, and the correct
book is stated twice in the same frame, so a careful reader sees the
contradiction. It is a focused frontend correction, as you expected.

---

## P1 — F-003: no 409, no silent approval failure. A PM marked an unsizeable trade "in progress" through an ungated control.

The register's timing story does not survive the row.

```
accepted_trades c743234e (MSFT, Global Equity Core)
  created_at           2026-11-29 21:47:08.658  ← a DAY before the AAPL trade
  execution_started_at 2026-11-30 18:14:33.911
  execution_note       null
  execution_status     in_progress
```

```
accepted_trade_comments for that trade — exactly one row:
  2026-11-30 18:14:33.471  execution_update
  "Execution status → in_progress"   {actor: "Emily", status: "in_progress"}
```

The comment precedes `execution_started_at` by 440ms. **A person pressed the
Trade Book execution-status dropdown.** There was no Approve & Execute
collision, no 409, and nothing hung. The register's dedupe to "the known
silent Approve & Execute collision" is incorrect.

### The actual defect, in one function

`updateExecutionStatus` (`accepted-trade-service.ts:1871`):

- `'complete'` **is** gated — `emitAttestedExecutionEvent` must succeed or it
  throws *"This trade cannot be marked executed: it has no executable share
  quantity…"*
- `'cancelled'` **is** handled — sets `is_active = false`, releasing the
  unique-open slot
- `'in_progress'` **has no gate at all** — it stamps `execution_started_at`
  and `executed_by` on a trade with null `target_shares` and null
  `delta_shares`

So the product lets a PM assert that execution has begun on a trade that can
never complete. Pressing Complete afterwards throws — and:

```js
// src/hooks/useAcceptedTrades.ts:144
const updateExecutionStatusM = useMutation({
  mutationFn: ..., onSuccess: ...,
})   // ← no onError
```

**No `onError`.** The throw is swallowed. `TradeBookPage.tsx:388` calls the
mutation without awaiting it. That is the real silent failure in F-003: not a
silent approval, a silently rejected *completion*.

Meanwhile the row holds the one `idx_accepted_trades_unique_open` slot for
(Global Equity Core, MSFT) — `UNIQUE (portfolio_id, asset_id) WHERE is_active
AND execution_status <> 'complete'` — so **no new MSFT trade can be accepted
in that book until it is cancelled.** That is the 409 the register heard
about, and it would fire on the *next* attempt, not this one.

### On the null sizing

Passing null sizing through is **deliberate and documented**:
`createAcceptedTrade` states the invariant *"a decision is never lost because
it could not be priced"*, and `finalizeTradeForHoldingsSource` is supposed to
land such a trade at `not_started` with `UNEXECUTABLE_SIZING_NOTE`.

This row has `execution_note = null` and the gate shipped 2 Oct 2026
(`381a9c76`), well before the row was created. So either the finalize UPDATE
failed silently, or **the row did not come through `createAcceptedTrade`**
(a seeding insert). Open question — it changes whether this is reproducible
through the UI. Resolving it needs the simulation promote path driven in the
app, which is Phase 3 work.

The upstream cause of the null sizing is `bulkPromoteFromSimulation` reading
`variant.computed` (`accepted-trade-service.ts:1270-1300`): if `computed` is
empty, every sizing field is null and the create accepts it. The variant link
is then erased by the archive step in the same loop, so the variant cannot be
traced back from the trade.

**Recovery exists** (Cancel releases the slot) but the dropdown is hidden
once `phase === 'cancelled' || 'settled'` and the failure that sends a PM
looking for it is invisible.

---

## P2 — F-012 is not a defect. The "duplicates" are the holdings time series, and the proposed fix would destroy the trim audit trail.

```
portfolio_holdings constraints:
  UNIQUE (portfolio_id, asset_id, date)   ← date is part of the key
  date  date NOT NULL DEFAULT CURRENT_DATE
```

Global Equity Core, by date:

| date | rows | distinct assets |
| --- | --- | --- |
| 2026-11-29 | 59 | 59 |
| 2026-11-30 | 59 | 59 |

118 rows = 59 assets × **2 snapshot dates**. Not one duplicate.

The two "disagreeing" pairs are the trim, recorded correctly:

| symbol | 2026-11-29 | 2026-11-30 | what happened |
| --- | --- | --- | --- |
| AAPL | 21,701 | 8,138 | the trim settled: −13,563 shares |
| CASH_USD | 5,000,031.09 | 8,750,064.96 | +3,750,033.87 proceeds |

The Nov-30 rows were written at `18:16:01.217`; the AAPL trade completed at
`18:16:02.364`. The snapshot *is* the execution evidence.

**The register's proposed remediation — delete the duplicate rows and add
`UNIQUE (portfolio_id, asset_id)` — would delete the Nov-29 pre-trim snapshot
and make the table structurally incapable of holding history.** It must not be
applied. Flagging it is the most valuable outcome of this finding.

### Not demo-only, and there is already a guard

Seven portfolios across seven organizations carry multiple dates, including
`Vision Fund 10K` in the **Tesseract** org with 4 dates:

| org | portfolio | dates | rows | assets |
| --- | --- | --- | --- | --- |
| Tesseract | Vision Fund 10K | 4 | 54 | 29 |
| Tesseract Demo | Global Equity Core | 2 | 118 | 59 |
| Xtina Capital | Tech & Consumer Growth | 2 | 72 | 36 |
| QA Lifecycle Validation | Tech & Consumer Growth | 2 | 72 | 36 |
| Aruba Capital | Tech & Consumer Growth | 2 | 72 | 36 |
| Campbell Capital | Tech & Consumer Growth | 2 | 71 | 36 |
| Homler Capital | Tech & Consumer Growth | 2 | 70 | 35 |

`npm run guard:holdings` already ratchets this and passes:

```
portfolio_holdings query sites : 84
  aggregating                  : 35
  aggregating without a date   : 0
PASS
```

`src/lib/portfolio/holdings.ts` documents the exact hazard and `currentRows()`
reduces to the newest row per (portfolio, asset). Trade Lab foots to 100.00%
because it goes through that helper. **This lane was largely closed before the
register was written.**

### One real surface still renders snapshots as concurrent positions

`src/components/ui/ContentTile.tsx:169` — `PortfolioHoldingsTile`:

```js
.from('portfolio_holdings')
.select('*, portfolios:portfolio_id (name)')
.eq('asset_id', assetId)
.order('date', { ascending: false })     // orders — does NOT deduplicate
...
{holdings.map((holding, index) => (
  <div key={`${holding.portfolio_id}-${index}`} ...>
    {holding.portfolio_name}  {holding.shares.toLocaleString()} shares
    Market Value {formatCurrency(holding.shares * holding.price)}
```

One rendered row per snapshot row, each labelled with the book name and a
market value. For AAPL in Global Equity Core it draws **"Global Equity Core
21,701 shares"** and **"Global Equity Core 8,138 shares"** as two live
positions — precisely the symptom the register attributed to duplicate data.
The `index` in the React key is itself the tell: the author knew the
(portfolio, asset) pair repeats.

**Why the guard cleared it: `.order('date'` is in the guard's `SAFE` regex.**
Ordering is not deduplication. The guard is measuring a spelling, not the
property — the failure mode CLAUDE.md names, and the one its own header
comment warns about for a different token.

Reachable: `AssetTab.tsx:6128` → `InvestmentTimeline.tsx:2403` →
`ContentTile`, driven by `workflow_stage_content_tiles`. Two live
`tile_type = 'portfolio_holdings'` rows exist, both `is_enabled = true`, both
in the **Tesseract** org (workflows `Research Workflow` and `Earnings
Season`) — the org whose `Vision Fund 10K` carries 4 dates. So it is
reproducible through normal interaction, in production, outside the demo
tenant. Not in Tesseract Demo, so it does not threaten the video captures.

Secondary: that query is scoped only by `asset_id`, so it relies entirely on
`portfolio_holdings` RLS to decide which books a reader sees. Noted, not
investigated — out of scope.

---

## Dependencies and sequence

The four are **not** independent, and not in the order filed.

```
F-013 (price authority)
   ├── sets the valuation basis F-012's aggregation sites sum
   ├── sets price_at_acceptance, which is F-003's missing field
   └── sets the weight F-011 compares a proposal against
```

F-011 is the only one that is genuinely standalone — it is a wiring fix, no
pricing or holdings semantics involved. F-012's surface fix is also
independent. F-003's visible half (silent error, ungated `in_progress`) is
independent; its sizing half waits on F-013.

### Proposed order

| # | change | blocks on | shape |
| --- | --- | --- | --- |
| 1 | **F-011** — resolve the book from the request; render nothing when absent | nothing | frontend, ~3 files + tests |
| 2 | **F-003a** — gate `in_progress` on executable sizing; add `onError`; keep Cancel reachable | nothing | frontend + service |
| 3 | **F-012a** — dedupe `PortfolioHoldingsTile`; tighten the guard so `.order('date')` alone is not "safe" | nothing | 1 component + guard |
| 4 | **F-013** — decide the price authority, then migrate readers | **needs your decision** | large, staged |
| 5 | **F-003b** — make the simulation promote path refuse or resolve empty `computed` | 4 | service |

Items 1–3 can be developed in parallel; each is its own PR.

### The decision item 4 needs from you

`assets.current_price` has no writer and 126 readers. Three options, and this
is not mine to pick:

- **(a) Retire the column.** Point all 126 readers at
  `price_history_cache` (fresh, dated) with the book mark used only where a
  book mark is the right answer, labelled. Correct, largest, touches three
  RPCs that snapshot it as "market price at decision time".
- **(b) Give it a writer and an as-of column.** Smaller diff, keeps the read
  sites. Means a scheduled job and a schema change — and a stale value stays
  possible, just now visibly dated.
- **(c) Re-mark the demo book only, before the pilot.** Fastest, fixes the
  numbers on screen, fixes nothing structural. Production DML needing your
  approval per statement, and it would invalidate active video captures.

My recommendation is **(b) then (a)**: add the as-of column and a writer so
every figure can state when it was true, which is what the provenance rule
already requires, then migrate readers off the column incrementally. (c) is
the only one that touches production data and should wait until the video
captures are done.

---

## Preserved evidence

Nothing was modified. For the record:

- `accepted_trades` `c743234e-20a2-490a-a891-ce17f1846e5b` — MSFT,
  `in_progress`, null sizing, untouched. Its single comment is the whole
  audit trail and is quoted above.
- `portfolio_holdings` Global Equity Core — all 118 rows across both dates
  intact. They are the trim's evidence, not duplicates.
- Diagnostic scan used for the guard-hole analysis:
  `holdings-site-scan.mjs` (read-only, scratchpad).

## Out of scope, documented only

Per the brief: analyst access to PM reasoning, historical discoverability of
rejected recommendations, Settled + ASSUMED semantics, and the register's
remaining P2/P3 items. Not investigated.

Found adjacent, not fixed:

1. `PortfolioHoldingsTile`'s query is scoped only by `asset_id` — RLS posture
   unverified.
2. `decision-recommendation.ts:112` falls back to the literal string
   `'Portfolio'` when `d.portfolioName` is null, which would render as a book
   named "Portfolio".
3. `handleUpdateExecutionStatus` (`TradeBookPage.tsx:386`) returns void, so no
   caller can await or report on it.
4. The variant link is erased by `archiveCommittedVariant` in the same loop
   that writes it (`accepted-trade-service.ts:1330`) — already documented
   there, still true, and it is why F-003's sizing cannot be traced upstream.
