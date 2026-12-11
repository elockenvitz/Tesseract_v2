# Ingestion correction: success criteria and the commands that test them

**Written 2026-12-11. Nothing in this document writes to production.** The
trigger in §0 does, and it is the one command that needs a human.

The point of this file is that "the workflow went green" is not evidence the
correction worked. The run that failed this morning went green on four of its
five steps. Each criterion below has a command, a threshold, and a baseline
measured today, so the answer is a comparison rather than a judgement.

---

## The baseline, measured 2026-12-11 ~16:10 UTC

Every figure here came from a read against production with
`current_setting('transaction_read_only') = on`.

| Quantity | Value |
|---|---|
| Rows in `price_history_cache` | **51,740** |
| Distinct symbols | **207** |
| Newest `date` anywhere in the table | **2026-12-04** |
| Rows dated on or after 2026-12-08 | **0** |
| Rows with `price_basis` set | **0** (all 51,740 are NULL) |
| Rows with `source` NULL | **0** |
| `source = 'yahoo_chart_v8'` (the nightly job) | 47,736 · 2025-08-18 → 2026-12-04 |
| `source = 'yahoo_chart_v8_edge'` (on-demand proxy) | 3,577 · 2024-11-19 → 2026-12-03 |
| `source = 'yahoo_finance'` (legacy, dead) | 427 · 2025-04-25 → 2025-11-28 |
| Fingerprint of every row dated before 2026-12-08 | **`3bc6c22dbd05ee8e5b5ac7b9d3e42523`** |

The fingerprint is the corruption detector for criterion 6. It is
`md5(string_agg(symbol|date|close))` over the pre-outage rows, so if the run
changes a single stored close for any date before 8 December, it changes.

**The missed sessions are Monday 7, Tuesday 8, Wednesday 9 and Thursday 10
December** — four completed sessions. The last stored close is Friday 4
December. Friday 11 December is still trading as this is written, so a run
today should NOT be expected to produce an 11 December close; the script
withholds unsettled bars on purpose.

---

## 0. The trigger

**This is a production data write. It needs your authorization, and I have not
run it.**

```bash
gh workflow run ingest.yml -R elockenvitz/Tesseract_v2 --ref main
```

Then capture the run id, which every verification below needs:

```bash
gh run list -R elockenvitz/Tesseract_v2 --workflow ingest.yml -L 1 \
  --json databaseId,headSha,createdAt,event \
  --jq '.[]|[.databaseId,.headSha,.createdAt,.event]|@tsv'
```

**Do not wait for the schedule to decide this.** The cron says
`0 22 * * 1-5`. The last twelve scheduled starts were 03:10, 10:50, 21:12,
17:03, 10:14, 03:35, 07:18, 06:13, 10:00 and 11:12 UTC. GitHub runs scheduled
workflows best-effort; drift of hours is normal and a schedule is not an
execution guarantee.

---

## 1. The run uses a commit that contains the correction

This is first because getting it wrong invalidates everything after it, and it
has already happened once: run `48770847230` failed at 11:12 UTC today on a
commit that predates the fix by two and a half hours, which makes that failure
evidence about the old code and nothing else.

```bash
# The two fixes, in order. Both must be ancestors of the run's commit.
#   347d82fc  removed the unusable conflict target
#   eb024480  stopped sending a close the table already has
RUN=<run id>
SHA=$(gh run view $RUN -R elockenvitz/Tesseract_v2 --json headSha --jq .headSha)
git -C C:/dev/Tesseract_v2 fetch -q origin
for FIX in 347d82fc3ad04a26d81a7945e6e8c8bbfe13535e \
           eb024480d08b6d1087f4ce724a324126f9a715fd; do
  git -C C:/dev/Tesseract_v2 merge-base --is-ancestor $FIX $SHA \
    && echo "PRESENT $FIX" || echo "MISSING $FIX  <-- STOP"
done
```

**Pass:** both lines say `PRESENT`.
**Fail:** either says `MISSING`. The run tells you nothing about the
correction; re-trigger from `main` and start again.

---

## 2. The persistence operation itself succeeded

The script's own summary is the instrument. Read the numbers, not the tick.

```bash
gh run view $RUN -R elockenvitz/Tesseract_v2 --log 2>&1 | grep -E \
  "rows in table before|rows in table after|rows NEWLY INSERTED|bars offered|bars withheld|bars already stored|symbols fetched|^PASS|^FAIL|^NOTE"
```

**Pass:** `rows NEWLY INSERTED` is **greater than zero**, and the final line is
`PASS`.

**Fail, and each means something different:**

- `FAIL: write failed: 409 ... 23505` — the duplicate still reaches the index.
  The correction did not work. This is the exact failure being fixed.
- `FAIL: ... 42P10` — a conflict target is back in the code. See criterion 8.
- `NOTE: zero new rows` with `PASS` — **not a success here.** It is the
  correct message when nothing is missing, but four sessions ARE missing, so
  zero new rows means the symbols were never fetched or every bar was withheld.
  Read `symbols fetched` and `bars offered` to tell which.
- `rows NEWLY INSERTED : unmeasurable` — the script could not read its own
  row count, so it cannot show it wrote anything. Treat as a fail.

The run is green only if the writes happened. Four of this morning's five
steps were green.

---

## 3. The expected trading-session closes are present

```sql
select date, count(*) as symbols, count(distinct source) as sources
from price_history_cache
where date >= '2026-12-07'
group by date order by date;
```

**Pass:** rows exist for **2026-12-07, 2026-12-08, 2026-12-09 and
2026-12-10**, each with a symbol count in the same order as the daily counts
before the outage (check with the query below; it ran at 203–207 symbols a day).

```sql
-- What a healthy day looked like, for comparison.
select date, count(*) as symbols
from price_history_cache
where date between '2026-11-30' and '2026-12-04'
group by date order by date;
```

**Fail:** a session date missing entirely, or present with a symbol count far
below the pre-outage daily figure. A partial day is a partial run, not a
success — note which symbols are absent and why before re-running.

**Not a fail:** no row for 2026-12-11 if the market has not closed and
settled. The script withholds unsettled bars deliberately, and
`bars withheld (unsettled)` in the log says how many.

---

## 4. Held, covered and recommended securities are refreshed

The population is not "every asset". It is what somebody is actually holding,
covering, or has recommended. Baseline measured today:

| Role | Symbols | Have any series | Stuck at 2026-12-04 | No series at all |
|---|---|---|---|---|
| held (`portfolio_holdings`) | 149 | 146 | 144 | 3 |
| covered (`coverage`) | 106 | 102 | 56 | 4 |
| recommended (`trade_queue_items`) | 66 | 58 | 50 | 8 |

```sql
with universe as (
  select distinct a.symbol, 'held' as role
    from portfolio_holdings h join assets a on a.id = h.asset_id
  union
  select distinct a.symbol, 'recommended'
    from trade_queue_items t join assets a on a.id = t.asset_id
   where t.deleted_at is null
  union
  select distinct a.symbol, 'covered'
    from coverage c join assets a on a.id = c.asset_id
),
latest as (
  select symbol, max(date) as last_close from price_history_cache group by symbol
)
select u.role,
       count(*)                                          as symbols,
       count(*) filter (where l.last_close >= '2026-12-10') as fresh,
       count(*) filter (where l.last_close = '2026-12-04')  as still_stuck,
       count(*) filter (where l.symbol is null)             as no_series
from universe u left join latest l on l.symbol = u.symbol
group by u.role order by u.role;
```

**Pass:** `still_stuck` falls to **0** for all three roles, and `fresh`
accounts for every symbol that has a provider series.

**Fail:** any role still showing symbols stuck at 2026-12-04. The population
query in the script (`collectRefreshSymbols`) is then not reaching that role —
its per-source counts are printed in the log under `scheduled populations:`,
and a `QUERY FAILED` there is the thing to look at.

---

## 5. Price basis and provenance are preserved

There is an easy mistake available here, so state the actual rule: **every one
of the 51,740 stored rows has `price_basis` NULL.** There is no basis to
preserve. What must be preserved is that this writer does not invent one, and
that it keeps stamping provenance.

The unique index is
`(symbol, date, coalesce(price_basis, 'unknown'))` — which is why `price_basis`
being NULL is load-bearing rather than incidental, and why no column list can
name that index as a conflict target.

```sql
select
  count(*)                                        as rows_total,
  count(*) filter (where source is null)          as source_missing,
  count(*) filter (where price_basis is not null) as basis_set,
  count(*) filter (where source = 'yahoo_chart_v8' and date >= '2026-12-07') as new_from_nightly,
  count(*) filter (where source <> 'yahoo_chart_v8' and date >= '2026-12-07') as new_from_elsewhere
from price_history_cache;
```

**Pass:** `source_missing` is **0**; `basis_set` is still **0**;
`new_from_nightly` accounts for the new rows.

**Fail:** `source_missing` above zero (a row with no provenance path, against
the project's provenance rule), or `basis_set` above zero (this writer has
started declaring a basis it does not actually know).

`new_from_elsewhere` above zero is not a failure — it is the on-demand edge
proxy, which legitimately writes `yahoo_chart_v8_edge` when somebody opens a
chart. It is worth knowing which rows came from which.

---

## 6. No existing valid observation was corrupted

This is the criterion the design is built around. The writer is insert-only
*because* re-fetching a year of Yahoo history and overwriting silently
restates closes onto an adjustment basis nobody declared — which is how NOW
and BKNG came to sit on a pre-split basis.

```sql
select md5(string_agg(symbol || '|' || date || '|' || coalesce(close::text,''),
                      ',' order by symbol, date)) as fingerprint,
       count(*) as rows
from price_history_cache
where date < '2026-12-08';
```

**Pass:** `fingerprint` is exactly **`3bc6c22dbd05ee8e5b5ac7b9d3e42523`** and
`rows` is exactly **51,740**.

**Fail:** any difference. A changed fingerprint with an unchanged row count
means a stored close was rewritten. A higher row count means history was
back-filled into the pre-outage window, which is a different event and needs
reading before it is accepted. Either way: stop, and do not re-run.

---

## 7. Missing provider observations are reported separately

A symbol the provider has nothing for is a data-quality fact. It is not an
ingestion failure and must not be counted as one, or the next outage hides
inside the noise. The script already separates them:

```bash
gh run view $RUN -R elockenvitz/Tesseract_v2 --log 2>&1 | grep -E \
  "symbols failed|symbols with no recent bar" -A 20
```

`symbols failed` is a fetch or write error. `symbols with no recent bar` is
"fetched fine, the provider has nothing newer" — the ROKU class.

**Pass:** `symbols failed : 0`, and whatever appears under
`symbols with no recent bar` is recorded rather than acted on.

Separately, 14 symbols in the held/covered/recommended universe have **no
price history at all, ever**, and they are three different problems:

| Class | Symbols | What it is |
|---|---|---|
| Not a security | `CASH_USD` | Correct. Cash has no close. Must never be reported as missing. |
| Symbol does not match the company | `SQ` (Block Inc.) · `PARA` (Paramount Global) · `ZOOM` (Zoom Video Communications) · `SEAS` (SeaWorld Entertainment) | The provider cannot resolve these, so they will never get a bar. Not an ingestion bug. |
| Real, active, and genuinely missing | `GOOG` · `CMG` · `HOOD` · `OXY` · `SOFI` · `SKX` · `CLOV` · `DOCN` · `GH` | **The actual gap.** `GOOG` is a recommended name with not one stored price. |

On the second class, confirmed by search: Block changed from `SQ` to `XYZ` on
the NYSE effective 21 January 2025, and Paramount Global became Paramount
Skydance trading as `PSKY` on Nasdaq after the August 2025 merger. `ZOOM` is
not a ticker — Zoom lists as `ZM`. `SEAS` I have not confirmed and have not
guessed at.

**These are findings, not part of this change.** Editing `assets` is
production DML and needs its own approved change; a wrong ticker correction is
worse than a missing one.

---

## 8. No new conflict-target error occurs

```bash
gh run view $RUN -R elockenvitz/Tesseract_v2 --log 2>&1 \
  | grep -cE "42P10|23505|on_conflict" || echo "0 occurrences"
```

**Pass:** zero. A single `23505` in the per-row fallback path is survivable —
the script prints `(N row(s) already present, inserted concurrently)` and
continues — but zero is the expected state, because the duplicate is removed
before the insert rather than at it.

**Fail:** any `42P10`. That means a conflict target has been reintroduced
somewhere, and no column list can ever name this index.

The repository has a standing check for exactly this class:

```bash
npm --prefix C:/dev/Tesseract_v2 run audit:conflict-targets
```

Run it before the trigger, not after. It is static and needs no production
access.

---

## What is NOT covered here, stated so it is not mistaken for covered

- **The management-API credential path is never exercised.** `ingest.yml`
  passes `SUPABASE_SERVICE_ROLE_KEY` and `VITE_SUPABASE_URL` only, so the
  scheduled run always takes the PostgREST path. The raw-SQL path's
  `on conflict do nothing` is correct by reading and untested in production.
- **Only the daily-close job.** The same workflow's `Index holdings` job has
  its own failure modes and is not assessed above.
- **Nothing here proves the displayed price is right.** It proves an
  observation was stored with its provenance. Which price a surface chooses
  to show is `docs/` on price authority, a separate question.
