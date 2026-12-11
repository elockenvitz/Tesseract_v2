# Price freshness: the vocabulary, and the three different failures it was hiding

Written 2026-12-11, all numbers measured against production that day.

"Stale" was one word covering three unrelated causes with three different
fixes. Two of them are not faults at all.

---

## Measured at the provider: 59 of 61 gaps are OURS, not the provider's

Before anything else, because it changes what the rest of this document is
about. Every symbol whose stored series was behind 2026-12-04 -- 61 of them --
was asked directly what the provider currently serves. Read-only, 250 ms
pacing, the same free endpoint the nightly job uses.

```
probed            : 61
provider HAS data : 59      newest bar 2026-12-11, all of them
provider has none :  2      ROKU and AVB
```

**So 97 percent of the staleness is our ingestion failure, not provider
coverage.** The provider is serving a complete, current year of daily bars for
AEM, CMS, XEL, LRCX, BABA, TGT and 53 others right now. Nothing needs to be
asked of the provider and nothing needs a new subscription; the rows simply
were not written, for the reason #515 corrects.

**And the provider-side failure is exactly two symbols, with an identical
signature** -- both report `firstTradeDate: 2026-07-17`. See the ROKU section;
AVB is the same case, and the two of them together are what rules out a
corporate action, since two unrelated issuers cannot share a real first-trade
date of July 2026.

That is the whole shape of the problem: one bug, two provider records.

---

## The finding first

The table holds 207 symbols. Split by **who actually writes them**:

| origin | symbols | avg bars | newest bar |
|--|--|--|--|
| nightly job only (`yahoo_chart_v8`) | 147 | 323 | 2026-12-04 |
| **Edge proxy only (`yahoo_chart_v8_edge`)** | **58** | **59** | 2026-12-03 |
| both | 2 | 393 | 2026-12-04 |

**58 symbols have never been written by the scheduled job.** They are in the
table only because somebody opened a chart and the browser-triggered
`yahoo-chart-proxy` filled a gap on demand. That is why they average 59 bars
against the nightly population's 323.

Of those 58:

- **46 ARE in the current scheduled population** and will start refreshing as
  soon as a nightly run completes. These are precisely the names #508's
  expansion added -- the "+57 over held alone".
- **12 are NOT**, and by the stated policy never will be. Their staleness is
  by design, not a defect.

So the fix for #515 does not repair one number. It repairs 193 symbols
(147 + 46), leaves 12 correctly on demand, and does nothing at all for ROKU.

---

## Trading sessions, not calendar days

The newest bar is **Friday 2026-12-04**. Today is **Friday 2026-12-11**.

Counting weekday sessions from 2026-12-05: **5**, of which **4 are completed
sessions** (Mon 7, Tue 8, Wed 9, Thu 10) and Friday 11 is still in progress.

**The ingestion map's "six trading days with no close" was wrong.** It counted
calendar days. The correct figure is four completed sessions missed. Corrected
there as well as here.

The settlement rule matters to any such count: `scripts/lib/bar-settlement.mjs`
withholds today's bar until 21:30 UTC and never stores a future-dated one. So
one session behind during the trading day is **correct**, not stale.

---

## The vocabulary

Six states. A surface that renders a price must be able to say which one it is
in, and must never present two of them the same way.

| term | means | how to tell |
|--|--|--|
| **current** | a close exists for the most recent **completed** session | newest bar = last completed session |
| **previous-session close** | one completed session behind, during today's session or before 21:30 UTC | newest bar = session before last, and today's is not yet settled |
| **stale (scheduled)** | in the nightly population, missing completed sessions | symbol in the population AND newest bar older than the last completed session |
| **on-demand only** | never scheduled; refreshed when somebody looks | symbol NOT in the population. **Not a fault** |
| **no provider series** | the provider answers, serves a live quote, and serves no daily bars | see ROKU below |
| **missing** | no row for the symbol at all | no row |

Two rules that follow from the states, not from taste:

- **A carrying value is not a price.** `holdings.price` is COST. It must never
  be rendered where a market close belongs.
- **A hypothetical target is not an observation.** A price target carries a
  thesis; it is not evidence of what the security traded at.

---

## ROKU: the provider has no series, and that is not a reason to drop support

**ROKU stays a supported instrument.** A missing provider series is a
data-quality problem, and removing a legitimate security to make a freshness
metric look better would be the wrong fix.

Root cause, established directly against the provider on 2026-12-11:

```
GET https://query1.finance.yahoo.com/v8/finance/chart/ROKU?range=1y&interval=1d
-> HTTP 200
   chart.error        : null
   meta.symbol        : ROKU
   meta.instrumentType: EQUITY
   meta.exchangeName  : NMS
   meta.currency      : USD
   meta.regularMarketPrice : 160.52
   timestamp          : [1793998800]   (ONE bar, 2026-11-06)
   indicators.quote[0].close : [160.52]
   meta.firstTradeDate: 1784295000  ->  2026-07-17
```

Read that list carefully, because it rules out every explanation except one:

- **Not a symbol-mapping error.** The symbol resolves. Instrument type,
  exchange and currency are all correct.
- **Not a parser bug.** The arrays are genuinely absent, not misread. At
  `range=5d` the response carries zero bars; at `3mo`, `1y` and `5y` it carries
  exactly one, the same one.
- **Not our ingestion.** Our own table holds 310 real ROKU bars from
  2025-08-18 to 2026-11-09, all written by the nightly job.
- **It is the provider's own record.** `firstTradeDate` of **2026-07-17** is
  the tell. ROKU listed in 2017. The provider now treats this symbol as an
  instrument that began trading in July 2026, and serves one stale bar plus a
  live quote.

So the provider's historical record for ROKU was re-keyed or truncated some
time around 2026-11-06, which matches our last successful write exactly: last
bar Mon 2026-11-09, **24 weekday sessions ago**.

**What must not happen, and the reason it is called out:** the provider still
returns `regularMarketPrice: 160.52`. Writing that into `price_history_cache.close`
would make a quote look like a settled daily close, and it would be dated with
whatever day the writer ran. A quote and a close are different observations.
Conflating them is how a stale basis becomes permanent and traceable to
nothing.

ROKU therefore renders as **no provider series**, with its last real close
dated 2026-11-09, and the nightly job reports it in its own category rather
than as a failure.

### AVB is the same case, and that retires the corporate-action theory

The symbol sitting at a newest bar of **2026-08-24**, far behind the other 146,
is **AVB**. Probed the same way:

```
AVB   http=200  bars=1  lastBar=2026-08-14  firstTrade=2026-07-17  quote=184.06
ROKU  http=200  bars=1  lastBar=2026-11-06  firstTrade=2026-07-17  quote=160.52
```

**Identical signature, identical first-trade date.** AvalonBay listed in 1994
and Roku in 2017, and they are an apartment REIT and a streaming-device
company. Two unrelated issuers cannot share a genuine first-trade date of
2026-07-17.

So this is a **provider data-migration artifact** affecting a small set of
instrument records, not a corporate action at either company. I had flagged
the corporate-action possibility before finding AVB; this is the evidence
against it. It remains possible that some third explanation applies, but it
has to be one that explains a shared synthetic date.

**Scope is measured, not assumed:** exactly 2 of the 61 behind symbols show
it. Whether any of the 146 current symbols carry the same record defect cannot
be told from our table, because their history was already stored before the
provider changed -- the stored rows prove what the provider USED to serve, not
what it serves now. Worth re-probing after a successful nightly run, which
would surface any further symbol that stops advancing.

**What must not be done about it:** write `regularMarketPrice` into
`close`. Both of these symbols still return a live quote, and that is the
tempting wrong fix.
