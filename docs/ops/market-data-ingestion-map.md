# The authoritative market-data ingestion map

Written 2026-12-11 to settle a contradiction I created. Two earlier reports
said opposite things about whether price ingestion is scheduled. This is the
traced answer.

---

## Everything that is scheduled, and where the scheduler lives

**There is no `pg_cron` job for prices. There never was.** Every scheduled
write to market data is a GitHub Actions workflow. `gh api
repos/:owner/:repo/actions/workflows` lists seven workflows; exactly two carry
a `schedule:`:

| workflow | cron | what it does |
|--|--|--|
| `.github/workflows/ingest.yml` | `0 22 * * 1-5` | Daily closes, index holdings, orphan reconciliation |
| `.github/workflows/market-data-freshness.yml` | `30 23 * * 1-6` | Checks freshness and opens an issue |

**Why the earlier investigation missed it.** I queried `cron.job` and
`cron.job_run_details` in Postgres, found no price job, and reported that
ingestion "was never scheduled, it is demand-driven". The query was correct and
the conclusion did not follow. A database holds the jobs the database runs; it
knows nothing about an external scheduler. The check that would have answered
it is one line:

```bash
gh api repos/:owner/:repo/actions/workflows --jq '.workflows[].path'
```

Absence of evidence in one scheduler is not evidence of absence.

---

## The daily-closes path, end to end

| | |
|--|--|
| **Trigger** | `schedule` cron `0 22 * * 1-5`, plus `workflow_dispatch`. Runs only from `main` -- GitHub registers schedules from the default branch only. **The cron is a request, not a start time**: measured 2026-12-11, the last twelve scheduled starts were 03:10, 10:50, 21:12, 17:03, 10:14, 03:35, 07:18, 06:13, 10:00 and 11:12 UTC. Drift of hours is normal. Never reason about freshness from the cron expression; read the run list |
| **Concurrency** | `group: ingest`, `cancel-in-progress: false`. Never two at once |
| **Script** | `node scripts/backfill-price-history.mjs --apply` |
| **Provider** | `https://query1.finance.yahoo.com/v8/finance/chart/<SYMBOL>?range=1y&interval=1d` |
| **Provider auth** | None. No key, no account, no subscription. `User-Agent: Mozilla/5.0` |
| **Pacing** | 250 ms between symbols |
| **Database auth** | `SUPABASE_SERVICE_ROLE_KEY` + `VITE_SUPABASE_URL` secrets. Deliberately NOT the management token, which is project-admin |
| **Population** | `scripts/lib/refresh-population.mjs`: held, under coverage, or with an open recommendation. Measured today: 148 / 105 / 35, union **205** |
| **Persistence writer** | PostgREST `POST /rest/v1/price_history_cache` -- NOT the `yahoo-chart-proxy` Edge Function |
| **Destination** | `public.price_history_cache` (`symbol`, `date`, `close`, `source='yahoo_chart_v8'`) |
| **Price basis** | None written. **0 of 51,740 rows carry a `price_basis`** |
| **Settlement rule** | `scripts/lib/bar-settlement.mjs` -- today's bar is withheld until 21:30 UTC, and a future-dated bar is never stored |
| **Failure handling** | `notify-failure` job opens or comments on a labelled `ingestion` issue |

### The nightly writer is NOT the Edge Function

This is the question that mattered and the answer is unambiguous: the scheduled
job writes to PostgREST directly with the service-role key. `yahoo-chart-proxy`
is a separate, browser-triggered gap-fill. They write the same table with
different `source` values -- 47,736 rows `yahoo_chart_v8` against 3,577
`yahoo_chart_v8_edge` -- and **the nightly path does not depend on any Edge
Function deployment.**

That matters for the deploy queue: fixing the nightly job needs no deploy at
all.

### Both writers did, however, share the same defect

Measured state of the table right now:

```
newest bar : 2026-12-04
last write : 2026-12-05 03:11:26 UTC
rows       : 51,740
```

**Correction, same day: "six trading days" was wrong** -- it counted calendar
days. 2026-12-04 was a Friday and today is Friday 2026-12-11, so the gap is
**four completed sessions** (Mon 7 to Thu 10) with Friday 11 still in progress.
Sessions, not days, is the right unit, and `docs/ops/price-freshness-vocabulary.md`
sets out why.

Nightly run 48770847230 on 2026-12-11T11:12 UTC failed on its first write:

```
409 23505  Key (symbol, date, COALESCE(price_basis,'unknown'))
           =(A, 2025-12-11, unknown) already exists
```

So `resolution=ignore-duplicates` with no `on_conflict` parameter does not emit
a bare `ON CONFLICT DO NOTHING`, which is what the previous fix assumed. The
duplicate reached the index and the rejected batch took all 205 symbols with
it.

**Corrected in #515, by not sending the duplicate.** The nightly half takes
effect on the next scheduled run with no deployment. The Edge half still needs
one.

**So the earlier claim that "freshness repairs itself tonight" was wrong on
2026-12-10, and it was wrong for a reason I could have checked: a run had
already fired on the fixed code and failed.** Do not treat freshness as
repaired until a run shows `rows NEWLY INSERTED` above zero and the newest bar
moves.

---

## §4: is the expanded population within existing authorised usage?

**It is already active, and that was my call rather than yours.** #508 changed
the script that `main`'s nightly workflow runs, so merging it enabled the
broader population rather than merely preparing it. The log of run
48770847230 shows `symbols on daily refresh : 205 (deduplicated)`. Recording
that plainly because the instruction was to prepare, not to enable.

**Actual additional provider usage so far: one request.** Every run since the
expansion failed on the first write, at symbol `A`, before the loop reached a
second fetch. So the expansion has not yet cost 57 extra calls; it has cost
approximately one.

| | existing | expanded |
|--|--|--|
| symbols | 148 (held only) | 205 (held + covered + open recommendation) |
| requests per run | 148 | 205 |
| added requests | — | **+57 per weekday run** |
| monetary cost | $0 | **$0** |
| wall clock at 250 ms | ~37 s | ~51 s |
| rate limits | none published; this endpoint is undocumented | unchanged |

**What $0 does not establish, and I am flagging rather than resolving.** The
endpoint is `query1.finance.yahoo.com/v8/finance/chart`, which is
**undocumented and unofficial**. There is no API key, no account and no
contract, which means there is also no licence. Yahoo's terms of service
restrict redistribution and commercial use of its data, and this product
displays those closes to institutional users and stores them as the basis for
financial records. Free is not the same as permitted, and the expansion
increases reliance on it by 39 percent.

That is a commercial and legal question, not an engineering one. The licensed
alternative already integrated is **EODHD**, whose entitlement boundary is
per-USER rather than per-organisation
(`docs`/memory: `project_market_data_entitlement_boundary`). Moving the nightly
job onto EODHD would be a paid-usage change and is explicitly not authorised.

**Pending your answer, no further activation or provider change has been made.**
The expanded population stays as merged, the endpoint is unchanged, and no
speculative full-population refresh has been run. If you want the population
rolled back to 148 while the licence question is open, that is a one-line
revert of `REFRESH_SOURCES` and I will do it on request.

---

## ROKU, which is a data-quality issue and not a support question

ROKU is not being removed. Its last real close is dated 2026-11-09, **24
weekday sessions ago**, while the provider still serves a current quote for it.
The nightly job reports that in its own category rather than writing the
intraday quote into the daily-close column -- a quote and a close are different
observations, and conflating them is how a stale basis becomes permanent.

**Root cause established the same day, and it is the provider's own record.**
At `range=1y` the endpoint returns HTTP 200, `chart.error: null`, correct
metadata, a live `regularMarketPrice: 160.52`, exactly ONE bar, and
`firstTradeDate` of **2026-07-17**. ROKU listed in 2017, and our own table
holds 310 real bars back to 2025-08-18, so the provider has re-keyed or
truncated its ROKU history. Not symbol mapping, not our parser, not our
ingestion -- the full evidence and the ruling-out of each alternative are in
`docs/ops/price-freshness-vocabulary.md`.

Still open there: whether a corporate action explains the July 2026 first-trade
date.
