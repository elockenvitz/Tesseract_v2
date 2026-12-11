# Market data readiness — measured 2026-12-11

**Your prices are seven days stale, and the product is saying so honestly on
every card.** Four trading sessions are missing. A fix is merged and tested
but has never actually run.

Nothing in this document has been run against production. The one action that
writes needs your authorization and is marked as such.

---

## 1. What a demo looks like right now

Production is live at `tesseract2025.netlify.app`, deploy `6b170fd2` — the
locked 2026-12-07 build, unchanged. The dashboard renders for a signed-in user
with real content: trade idea cards carrying author, portfolio, stage, urgency,
the analyst's reasoning, and a three-month price sparkline.

Every price on that feed is labelled **"as of 2026-12-04"**:

| Card | Price shown | As of |
|---|---|---|
| ADD MSFT | $450.00 | Dec 4 |
| GOOGL case vs price | $285.39 | Dec 4 |
| AAPL case vs price | $345.87 | Dec 4 |
| AMZN target reached | $254.52 | Dec 4 |

The labelling is the product working correctly — provenance is shown rather
than a bare number. But a demo recorded today shows week-old prices.

## 2. The cause, measured

```
latest close in price_history_cache : 2026-12-04
days behind                         : 7
symbols on that date                : 146 of 207
```

Nightly ingestion has **failed every run since 2026-12-08**. Last success:
2026-12-05, which wrote the Dec 4 close.

| Run | Result |
|---|---|
| 2026-12-11 11:12 UTC | failure |
| 2026-12-10 10:00 UTC | failure |
| 2026-12-09 06:13 UTC | failure |
| 2026-12-08 07:18 UTC | failure |
| 2026-12-05 03:10 UTC | success |

The failure, from run 48770847230:

```
FAIL: write failed: 409 {"code":"23505",
  "details":"Key (symbol, date, COALESCE(price_basis, 'unknown'::text))
             =(A, 2025-12-11, unknown) already exists.",
  "message":"duplicate key value violates unique constraint
             \"price_history_cache_symbol_date_basis_key\""}
```

In plain terms: the table's uniqueness rule is computed from an **expression**,
not plain columns. PostgREST cannot name an expression in its "what counts as
a duplicate" parameter. So the write that was meant to skip existing rows
became a plain insert, hit the first close the table already had — symbol `A`
— and the error killed all 205 symbols in that batch. The job wrote nothing,
four nights running.

## 3. The fix is merged, tested, and has never run

Commit `eb024480`, "Price cache: stop sending a close the table already has",
landed on `main` at **13:40 UTC today**. The last ingestion attempt was
**11:12 UTC** — before it existed.

It is covered by 28 passing tests (`price-cache-prefilter`,
`price-history-write-path`), whose header records the two earlier attempts
that failed and why, so the coverage is of the actual measured failure rather
than of an assumption. Those tests pass.

**But logic tested is not the same as run.** The next scheduled run will be
the first real exercise of it, and a schedule is not a guarantee of execution.

### The manual trigger — NEEDS YOUR AUTHORIZATION

This writes to production (it inserts the missing closes), so I have not run
it:

```bash
gh workflow run ingest.yml --repo elockenvitz/Tesseract_v2
```

It uses GitHub's own stored secrets; no credential passes through a terminal
or a transcript.

### Verification, to run straight afterwards

```bash
# 1. Did the job itself pass?
gh run list --repo elockenvitz/Tesseract_v2 --workflow ingest.yml --limit 1
```

```sql
-- 2. Did it actually write, and how far forward?
select max(date) as latest_close,
       current_date - max(date) as days_behind,
       count(distinct symbol) filter (
         where date = (select max(date) from price_history_cache)
       ) as symbols_on_latest
  from price_history_cache;
```

**Success criteria, stated before the run so the result cannot be rationalised
afterwards:**

1. The run concludes `success`.
2. `latest_close` moves to **2026-12-10** or later. (Not today — a close does
   not exist until the session ends.)
3. Every missing weekday appears: **Dec 7, 8, 9, 10**. Check with
   `select distinct date from price_history_cache where date > '2026-12-04' order by date;`
4. `symbols_on_latest` is in the same range as before (146 of 207). A sharp
   drop means symbols were silently skipped.
5. **No existing row changed.** The writer is insert-only by design, because
   the provider restates history after a split and overwriting would silently
   move closes onto a basis nobody declared. Confirm with
   `select count(*) from price_history_cache where date <= '2026-12-04';`
   — compare to **51,740**, the row count the failing run reported.
6. `price_basis` provenance preserved: no row gains or loses a basis label.
7. No `42P10` or `23505` anywhere in the run log.
8. Symbols the provider genuinely cannot price are reported **separately**,
   not folded into success. Today that is ROKU and AVB — see below.

If criterion 2 passes but 3 shows a gap, that is a partial recovery and worth
telling me about rather than treating as done.

## 4. The monitor was working. That is the uncomfortable part

I assumed at first that the freshness check had broken. It had not. It ran,
it was correct, and it even proves itself non-vacuous on every run:

```
FAIL: the newest close in price_history_cache is 7 days old (2026-12-04);
      the daily-close policy allows 5
self-test PASS: every assertion fires when it should.
```

The problem is different and worth naming: **that check has been red
continuously since at least 2026-12-03, for a separate real reason.** One held
symbol, ROKU, has had no usable close for a month. So when a four-night
outage began on Dec 8, it arrived into a check that was already failing and
produced no new signal.

That is alert fatigue, not a broken alarm, and it is the reason four nights
passed unnoticed. A check that is always red tells you nothing on the day
something new breaks.

## 5. ROKU: a real-world event, not a bug

ROKU's stored history ends **2026-11-09**, 21 rows in the last 60 days and
none since. I checked the provider directly rather than assuming:

| Symbol | Provider's last session |
|---|---|
| ROKU | **2026-11-06 21:00 UTC** |
| AAPL (control) | 2026-12-11 20:12 UTC |

Thirty-five days apart. The provider still returns ROKU and still quotes a
price — $160.52 — but its last regular session is Nov 6. **There are no closes
to fetch.** This is not something ingestion can fix.

Something happened to ROKU around 2026-11-06 — a halt, an acquisition, a
ticker change. I am not going to guess which, and I have not touched it: your
standing instruction is that ROKU stays a supported instrument, and I agree,
because dropping a holding to make a gauge turn green is how a book loses
track of a position.

**What it needs is a decision from you.** AVB has already had it — the gate
carries an explicit exception:

```
known-unpriceable symbols set aside (1 of 1 listed):
  AVB   delisted around 2026-08-14; no provider will price it again
        recorded 2026-11-07, fix: set assets.lifecycle_status = delisted
```

ROKU needs either the same treatment, with the real reason recorded, or a
price source that still covers it. Until one of those happens the freshness
check stays red and keeps masking the next outage.

## 6. What I would do, in order

1. **Authorize the manual ingestion run.** One command, criteria above. This
   is the whole seven-day gap.
2. **Tell me what happened to ROKU**, or let me find out and bring you the
   evidence. Then it gets a recorded exception or a source — not removal.
3. Once both are done the freshness check goes green, and from then on a red
   check means something new. That is worth more than either individual fix.

Only step 1 changes production, and only you can authorize it.
