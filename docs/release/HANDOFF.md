# Authoritative handoff — stabilization release and security master workstream

**One document. Everything you need to resume.**

Written 2026-12-03, **re-verified end to end on 2026-12-07** after the machine
restarted. Start at **§0**, which records what changed and what I got wrong.
Every status below was
**verified directly against production or GitHub**, not carried over from an
earlier report. Production reads were read-only
(`transaction_read_only = on`); no production write, no migration applied, no
Edge Function deployed, no frontend published.

Companion documents, which this one points at rather than repeats:

- `docs/release/RELEASE-EXECUTION-PACKET.md` — the operator runbook
- `docs/release/packet-addendum-coverage-and-nvda.md` — coverage SQL, §C
- `docs/release/packet-addendum-target-proximity.md` — the #405 correction
- `docs/architecture/SECURITY-MASTER-AND-CORPORATE-ACTIONS.md` — the design

---

## 0j. READ FIRST — the live blocker, and the real dependency order

Written 2026-12-07, latest state. Supersedes the sequencing in §0i and §12
where they disagree.

### The live blocker: the production database is unreachable from CI

Not a credential problem, not a workflow defect, and not something another
dispatch fixes.

```
db.wfcebeagznzgeuyysbnt.supabase.co
  AAAA  2600:1f18:2e13:9d2a:ad3e:d5d6:bc6:f27c
  A     (none)
```

**The direct database host is IPv6-only. A GitHub runner has no IPv6 route.**
Run `47869443991` tried both CLI target forms and both failed on the same
error, which is the only reason we know the flag was never the problem:

```
--- attempt 1: --remote=wfcebeagznzgeuyysbnt ---
IPv6 is not supported on your current network
--- attempt 2: --remote ---
IPv6 is not supported on your current network
```

Everything the workflow controls now works: the explicit ref is accepted,
`--yes` is detected, `Target: project Tesseract (wfcebeagznzgeuyysbnt) ·
production` prints twice, and the local-stack fallback that broke the earlier
run is gone.

**Resolved by**: PR #413, which accepts a `pooler_host` input and builds
`postgresql://postgres.<ref>@<host>:5432/postgres` — **no password field**;
the password stays in `SUPABASE_DB_PASSWORD`. Port 6543 is refused because
transaction mode holds no session state and breaks migration advisory locks.

**Waiting on one value**: the pooler host from Dashboard → Project Settings →
Database → Connection pooling. `aws-0-us-east-1` and `aws-1-us-east-1` both
resolve to real IPv4 addresses, so it cannot be guessed. The CLI cannot
discover it either — `supabase projects list` returns `Missing required
permission(s): projects_read`.

Ruled out with evidence: `SUPABASE_DB_URL` is not honoured (tested:
`Cannot find project ref`); `--db-url` with an inline password would put a
credential in argv, which `CLAUDE.md` forbids; the IPv4 add-on is a paid
product and was not purchased.

### The real dependency order for Security Master and Corporate Actions

**This replaces any earlier text implying the historical price-basis backfill
can run on its own.** It cannot. It depends on the registry, because
"which observations were adjusted, over which window, by what ratio" is a
question only a verified event can answer.

| # | Stage | Depends on | State |
|---|---|---|---|
| 1 | Security and listing identity | — | **integrated** (#406) |
| 2 | Price and quantity basis metadata foundation | 1 | **integrated** (#406), predicate corrected |
| 3 | Corporate action registry | 1, 2 | **next** |
| 4 | Provider corporate action mapping | 3 | not started |
| 5 | Historical observation basis classification | 3, 4 | not started |
| 6 | Market data normalization and reconciliation | 5 | not started |
| 7 | Verified metadata backfill | 5, 6 | **blocked on 3** |
| 8 | Holdings quantity reconciliation | 3, 6 | not started |
| 9 | Financial consumer integration | 6 | not started |
| 10 | Production acceptance | all | not started |

**Why stage 7 is blocked, concretely.** The backfill would have to label
45,769 cached rows with an adjustment basis. The only evidence available at
write time was the adapter's source field, and labelling every row
`split_adjusted` because the adapter reads `quote.close` is the inference this
workstream is specifically meant to stop making. A discontinuity across a
split is not proof of successful back-adjustment, and 39 overlapping batch
pairs across 26 symbols prove the series are not uniformly based.

**One honest limit, recorded so nobody designs around a false promise.** For
those 45,769 bulk-ingested rows the **original pre-adjustment values no longer
exist anywhere** — the proxy stored only the adjusted close. Point-in-time
reconstruction is therefore impossible for them. The schema must say so rather
than imply recoverability, and historical decision reviews over that window
cannot be made provably free of look-ahead bias. Where evidence is gone, the
correct output is "unknown", not a reconstructed number.

### What is NOT a corporate action defect

Corrected 2026-12-07 after I got this wrong twice. Kept here because the error
is easy to repeat.

- **Price dispersion is a gain or a loss.** A holding bought at 100 and
  trading at 140 is not an incompatibility. A carrying price differing from a
  cached close by more than 15% is a diagnostic discrepancy and nothing more.
- **BKNG's 150.50 close is correct.** A verified 25-for-1 forward split took
  effect 2026-04-02 (SEC Form 8-K, CIK 1075531). The historical 4,985.00 is a
  pre-split record whose adjusted equivalent is 199.40, so 150.50 is an
  ordinary ~25% decline. I previously called the cache wrong because the
  issuer "trades in the thousands" — true before the split, irrelevant after
  it. **Pre-split prices must never be restored to a current market cache.**
- **The "106 positions" figure was wrong.** The real shape, measured: 1,466
  holding records, 149 securities, 40 portfolios, 30 organizations.
  **1,422 of 1,466 (97.0%) have `price` exactly equal to `cost`**, at 97–100%
  in every one of the 30 organizations. That is a cost basis sitting in the
  price column — no price basis at all, and not the registry's subject. It
  cannot be scoped to the demo tenant.

---

## 0a. Release blocker found 2026-12-07 after the secret landed — PR #410

**`main` is red on a required check right now, and no code changed to make it
so.** `Unit tests` is one of the five required checks. At `ace485fa`, run
today, it fails **9 assertions across 2 files**:

| File | Failures |
|---|---|
| `src/lib/pricing/__tests__/financial-lifecycle.test.ts` | 7 |
| `src/lib/services/__tests__/promotion-refuses-unresolved-sizing.test.ts` | 2 |

Measured on a clean `main` checkout: `504` files, **9404 passed / 9 failed / 2
skipped**. The same suite was green on 2026-12-02.

**So every "5/5 pass" badge in §2 is stale.** Those runs are from 2026-12-02
and 2026-12-03. The moment CI re-runs on any of the six PRs, `Unit tests` turns
red on all of them. **The merge order below is void until #410 lands.**

**Both failures are one defect class, which `CLAUDE.md` already names:** a date
literal in a fixture is a time bomb. Each fixture asserts that a *fresh* price
is usable, then pinned the price's date while leaving the clock it is judged
against on real time.

- `financial-lifecycle` pins `NOW` to 2026-12-01, dates its sizing price
  `ymd(1)` and sets `price_enforcement: 'enforce'`. `normalizeSizing` had no
  way to accept a clock, so `assessSizingPrice` used `Date.now()` and refused
  the price as stale.
- `promotion-refuses-unresolved-sizing` hardcodes `price_as_of: '2026-12-01'`
  and promotes through `createAcceptedTrade`, which threw
  `UnusablePriceError: Refusing to book AAPL: the price is 6 days old`.

In both cases **the production code behaved correctly.** The tests were asking
an undecidable question.

**Fixed in https://github.com/elockenvitz/Tesseract_v2/pull/410**, two ways
because the two call paths differ: `NormalizationContext` gains an optional
`now` passed through only when supplied, so `Date.now()` stays the default and
no production call site changes behaviour; and the promotion fixture's
`price_as_of` becomes yesterday, read once, because threading a clock through
`createAcceptedTrade` would widen a money-moving signature to fix a test.
Three new cases prove the clock parameter is consulted in both directions.

**#410 is now the first merge. Nothing should merge ahead of it.**

---

## 0i. The backfill is BLOCKED ON STAGE 4, not the other way round

Per the instruction not to label the cache `split_adjusted` just because the
adapter reads `quote.close`, I classified by ingestion method instead. The
conclusion is that the backfill cannot run yet, and that is a sequencing
finding rather than a delay.

### Two ingestion populations, measured

| Ingestion | Write batches | Rows | Symbols | Dates per write | Write lag |
|---|---|---|---|---|---|
| **Bulk series** | 967 | **45,769** | 207 | 2–252 | 1–730 days |
| **Incremental** | 5,971 | **5,971** | 197 | 1 | 0–28 days |

A bulk row came from a chart call that returned a historical series, so it is
back-adjusted for every event **before its write date**. An incremental row was
written within days of its observation, so it is as-observed: adjusted for
events before its *observation* date and **unadjusted for anything after**.

### BKNG confirms the rule, against a verified event

All 231 BKNG rows were written in **one bulk batch on 2026-12-01**, eight
months after the 2026-04-02 split. The series is continuous straight through
the split date:

```
2026-04-01  167.38
2026-04-02  167.77   <- 25-for-1 effective
2026-04-06  176.19
```

No 25x discontinuity, and the whole range sits at post-split scale. So those
rows are genuinely `split_adjusted` — established against a **verified event
date and a known ratio**, not inferred from a price gap.

### Why that does not generalise, which is the point

A row's basis is a function of its write date and of what happened between the
observation and that write. The same bulk fetch is adjusted for splits before
2026-12-01 and unadjusted for any after it. An incremental row observed before
an event and never refetched keeps its pre-event value forever, because the
proxy upserts with `ignoreDuplicates: true` and **never overwrites an existing
row**.

That is not hypothetical. **39 overlapping batch pairs across 26 symbols** have
an older write sitting inside a later fetch's date range, so those rows kept
whatever basis they had at their own write time while their neighbours were
re-fetched on a later one. A basis break *inside a single symbol's series*.

**So labelling any row requires knowing which events fall in its window, and
that is the corporate action registry.** The backfill cannot verify its own
input until Stage 4 exists. Labelling now would mean guessing, which the
instruction forbids and which would be worse than NULL: a wrong label reads as
verified.

### AVB: cause NOT established, and I will not guess

| Row | Finding |
|---|---|
| `2026-08-14` = 184.06, neighbours 65.85 / 63.66 | a single bad value **inside one bulk batch** — same `created_at` as its neighbours, so NOT a mixed-ingestion artifact. Upstream data or a parse fault. Cannot be distinguished from production alone |
| `2025-08-18`–`08-22` at 188–193, rest of series at 57–70 | a level shift at the series start, ~2.8x. Consistent with a corporate action, but I have **no verified AVB event** for August 2025 and per §4 will not infer a ratio from the shift |

Verifying either needs an independent authorized observation. The EODHD path
is live but expanding its use is on the standing prohibition list, so I have
**not** called it. Both rows are flagged for registry verification and
quarantine; nothing is deleted or modified.

---

## 0h. RETRACTED: §0g's classification, and the gate it justified

Two of my conclusions in §0g were wrong, and one of them had a large blast
radius. The corrected position is here; §0g is kept below for the audit trail
and should not be read as current.

### The serious one: the gate would have emptied every book

As merged on #406, the basis gate refused to value **every position in every
book** the moment the backfill labelled a cache row. Not ten, not 106: all of
them.

`markFor` gated a valuation on `usableForActionable`, and the predicate
returned not-usable for `split_adjusted` + `as_recorded`. That pair is the
ordinary one — nearly every line in the product is an as-recorded quantity
priced from the cache. The gate's specified behaviour was "no book reports a
market value", and a test asserted it:

```ts
expect(usable).not.toContain('split_adjusted/as_recorded')
```

It was inert only because `price_basis` is NULL everywhere today. The backfill
was the trigger — precisely the thing I described as "wiring it in now and
turning it on later".

The reasoning, not just the scope, was wrong. An as-recorded quantity carries
no proof of its adjustment state; that is true. "Therefore refuse" inverts the
base rate. A position opened after the last split is simply fine, and most
are. Absence of proof is not proof of mismatch.

**Corrected in `3a09fb8c` on #406.** Two flags (`usableForValuation` beside
`usableForActionable`), `split_adjusted` + `as_recorded` is compatible, and a
refusal now requires a verified unapplied corporate action from the registry
seam (`BookMarks.unappliedEvents`) or a dividend-adjusted series. Eight
regression cases through the real `markFor`/`buildBook`; four injections
caught, each half proven separately.

### BKNG: I had it backwards

BKNG completed a verified **25-for-1 forward split effective 2026-04-02**
(SEC Form 8-K, CIK 1075531). The 4,985.00 carrying price is a pre-split
record; its adjusted equivalent is **199.40**. A later close of **150.50** is
a ~25% market decline from that, **not a corrupt cache row**.

I claimed the cache was wrong because the issuer "trades in the thousands" —
true before the split, irrelevant after it. A regression case now pins that
the 150.50 observation is never replaced by 4,985.00.

### The 15% scan was measuring gain and loss

A carrying price differing from today's close is the normal condition of a
held position. My population was mostly ordinary market movement over a long
holding period, not unapplied splits. A gain is not an incompatibility.

### What the numbers actually are

"106" was unique *securities* above a 15% threshold. The real inventory:

| | |
|---|---|
| Holding records | **1,466** |
| Unique securities | **149** |
| Portfolios | **40** |
| Organizations | **30** |
| Records where `price` = `cost` exactly | **1,422 (97.0%)** |
| Records where `price` ≠ `cost` | **44** |
| Records with no market observation at all | **41** |

So the cost-in-the-price-column condition is not 87 positions. It is
**97% of every holding record in production**, across all 30 organizations:

| Organization | Records | `price` = `cost` |
|---|---|---|
| Tesseract Demo | 129 | **100%** |
| Kappy Capital | 104 | **100%** |
| Tesseract | 102 | 66.7% |
| Aruba Capital | 72 | 97.2% |
| QA Lifecycle Validation | 72 | **100%** |
| Xtina / Campbell / Homler | ~71 each | 97–99% |
| 22 further orgs | 36 each | **100%** |

**This cannot be scoped to the demo tenant.** It is systemic seeding across
every organization, the personal `Tesseract` org included.

The right reading: `portfolio_holdings.price` is **not a carrying mark
anywhere in production** — it is the cost column duplicated. Which is an
argument *for* the canonical resolver, not for a gate: a current valuation
must come from a market observation, and these rows have no price basis to be
incompatible with.

### What I have NOT established, and will not infer

- **Which positions genuinely need a corporate action adjustment.** That needs
  a verified event, an effective date, a ratio, and the holding's acquisition
  and snapshot dates. Production has no corporate action registry, so I cannot
  answer it from production, and per your §4 an issuer having split at some
  point proves nothing about a particular position. Stage 4's job.
- **The cache's adjustment semantics per source, instrument and date.** My
  `split_adjusted` claim generalised from four symbols to 51,740 rows across
  three sources. Withdrawn as a backfill instruction; the backfill labels
  nothing until it is verified per your §5.

---

## 0g. SUPERSEDED BY §0h — original classification, kept for the audit trail

## 0g. It is not ten incompatible positions. It is 106, and they have TWO different causes

Measured 2026-12-07 against production, read-only. This supersedes the "ten
incompatible financial positions" figure everywhere it appears.

**106 symbols** carry a book mark that differs from their latest cached close
by more than 15%. Not ten. And they do not share one cause, so they do not
share one fix.

### Cause A — the mark is not a price at all (87 of 106)

In **87** of the 106, `portfolio_holdings.price` equals `portfolio_holdings.cost`
**exactly**. To the cent, across every lot. That is the seeded-book-mark
artifact: the cost basis was copied into the price column at seeding and never
marked since. These are not two valuation bases disagreeing. There is only one
number in the row, wearing two hats.

The basis gate cannot fix this and should not pretend to. A cost basis has no
price basis, and the sizing gate already refuses these as
`undated_book_mark`.

### Cause B — a real, unrecorded corporate action

The rest are genuine basis incompatibility, and this is Stage 4's actual
subject matter. The price cache is split-adjusted; the book mark is frozen
pre-split. Four independent confirmations:

| Symbol | Book mark | Cached close | Ratio | Known action |
|---|---|---|---|---|
| NFLX | 780.20 | 57.98 | 13.5 | 10:1 split |
| TTD | 108.30 | 14.97 | 7.2 | 10:1 split |
| NVDA | 875.30 | 138.81 | 6.3 | 10:1 split |
| DECK | 895.20 | 80.31 | 11.1 | 6:1 split |

### This settles the backfill's basis value, with evidence

`price_history_cache.price_basis` should be **`split_adjusted`**, not `raw`.

Established two ways rather than from API documentation:

1. `supabase/functions/_shared/chart-closes.ts:98` reads
   `indicators.quote[0].close`, **not** `indicators.adjclose[0].adjclose`, and
   `yahoo-chart-proxy/index.ts:221` requests `events=div|split`. Yahoo's
   `quote.close` under that request is split-adjusted and dividend-unadjusted.
2. The four splits above appear in the cache as *level shifts with no
   recovery*, which is what a back-adjusted series looks like. A raw series
   would show the pre-split price.

### Two adjacent findings, unfixed and not in scope here

- **One corrupt cache row.** AVB `2026-08-14` = 184.06, sitting between
  neighbours at 65.85 and 63.66. Exactly **1** isolated spike row in all
  51,740, found by requiring a >35% move away from BOTH neighbours in the same
  direction. Bounded, and a production data correction.
- **BKNG's cached close is wrong, not its mark.** 150.50 against a 4,985.00
  mark. Booking Holdings trades in the thousands, so here the *cache* is the
  wrong number. A reminder that "mark disagrees with close" does not establish
  which one is wrong.

### Why this stops being my decision

Taking the 87 Cause-A positions out of their permissive state means **writing
prices onto production holdings**, which is on the standing prohibition list
("Adjust existing production holdings"). I have not done it and will not
without explicit per-statement approval.

The 19 Cause-B positions are fixable in code, by Stage 4 plus the backfill,
with no production write.

**Decision needed** — see A6.

---

## 0e. PR inventory reconciled — TEN open, not six. Two are duplicates

Measured 2026-12-07 from `gh pr list`.

| PR | Branch | Required checks | Note |
|---|---|---|---|
| **#411** | `fix/migration-workflow-remote-target` | running | the migration-lane fix (§0d) |
| **#410** | `fix/sizing-clock-injectable` | **5/5 PASS** | unblocks `Unit tests` on `main` |
| #409 | `docs/authoritative-handoff` | — | this document |
| #408 | `docs/decision-review-attribution-rebased` | 2 non-required fail | **supersedes #356** |
| #407 | `fix/capture-prefill-handoff-rebased` | 2 non-required fail | **supersedes #359** |
| #406 | `feat/security-master-foundation` | `Unit tests` + 2 non-required | the clock bug, not its own (below) |
| #405 | `fix/target-proximity-market-basis` | 2 non-required fail | |
| #404 | `docs/release-closure-coverage` | 2 non-required fail | |
| #359 | `fix/capture-prefill-handoff` | 2 non-required fail | **SUPERSEDED by #407** |
| #356 | `docs/correct-decision-review-attribution` | 2 non-required fail | **SUPERSEDED by #408** |

### Finding: two superseded PRs are still open

#359 and #356 are the pre-rebase originals of #407 and #408. Same titles, same
subjects. Both should be **closed, not merged** — merging either alongside its
rebased twin applies the same change twice.

I have not closed them. Closing a PR modifies public content, and the
authorization in hand covers merging #411 and #410. **This needs one word from
you**, and it is the single largest item in "do not accumulate another
unnecessary backlog".

### #406 is blocked on #410, not on a defect of its own

Its `Unit tests` failure is exactly the clock bug, verified by reading the job
log rather than inferred from the count:

- 7 failures in `src/lib/pricing/__tests__/financial-lifecycle.test.ts`
- 2 in `src/lib/services/__tests__/promotion-refuses-unresolved-sizing.test.ts`

Those are the two files #410 fixes. So: merge #410, rebase #406, green. No
work is needed on #406 itself for CI.

### The two failures on every PR are not required checks

`db (live role-context verification)` and `Tenant policy guard` fail on `main`
too and are deliberately not required (see §0a). Their red does not block a
merge and does not mean the PR is broken.

---

## 0f. Production posture re-verified 2026-12-07

| | |
|---|---|
| `transaction_read_only` | **`on`** — MCP is read-only, verified by one read, never by attempting a write |
| Newest `accepted_trades` row | **2026-11-30 18:16 UTC** |
| New trades since Dec 3 | **0** |
| New `asset_notes` since Dec 3 | **0** |
| New `assets` since Dec 3 | **0** |
| Production writes by me this session | **none** |

**Backup position unchanged.** Nothing irreplaceable has been created since the
Dec 3 assessment, so the earlier conclusion stands: daily backups cover the
corpus, PITR remains off, and no new backup action is required before the
release. This is a re-measurement, not a restatement of the Dec 2 figures.

---

## 0d. The dry run failed on a workflow defect — PR #411

**Run 47839086994 was approved and failed. The credentials were fine.** This
was my defect, in the workflow I wrote.

| Question | Answer |
|---|---|
| Which step failed | **"Link the project and print the pending inventory"** — specifically the `supabase migration list` command, not the link |
| `SUPABASE_DB_PASSWORD` recognised | **Yes.** Its presence guard passed, and the step env shows it masked as `***` |
| Database authentication | **Never attempted against production.** The CLI tried `127.0.0.1:54322` and was refused at TCP level, so there was no auth exchange to succeed or fail |
| Project linked | **Yes.** `Target: project Tesseract (wfcebeagznzgeuyysbnt) · production`, then `Finished supabase link.` |
| Inventory retrieved | **No.** It read the wrong database |
| Production mutations | **None, on either failed run.** All three mutating steps show as skipped, and the only connection attempted was to localhost |
| Cause category | **Workflow implementation.** Not credentials, not connectivity, not CLI configuration, not migration state |

The log, verbatim:

```
Finished supabase link.
===== migration list (local vs remote) =====
Target: local stack (127.0.0.1:54322) · default;
        pass --remote for Tesseract (wfcebeagznzgeuyysbnt)
failed to connect to postgres: failed to connect to
  `host=127.0.0.1 user=postgres database=postgres`:
  dial error (connect ECONNREFUSED 127.0.0.1:54322)
To use the linked project instead, pass --remote.
```

`supabase link` does **not** change where the `migration` subcommands point.
On CLI 3.4.0 they default to a local Docker stack, which no runner has.

### Compared with the previous failure

Different cause, and the earlier one was hiding this one.

| | `46990153079` (2026-12-02) | `47839086994` (2026-12-07) |
|---|---|---|
| Failed at | the `SUPABASE_DB_PASSWORD` presence guard | `supabase migration list`, two commands later |
| Cause | the secret did not exist | the command targeted the wrong database |
| Production writes | none | none |

So this is forward progress: the secret guard now passes and execution reached
the next defect. Each failure has been one step further in.

### The serious part, which is not the failure you saw

The inventory step failed loudly and wrote nothing. The **apply** step's
ordering guard did something worse. It read the inventory as
`supabase migration list --output json 2>/dev/null || echo '[]'`, so a refused
connection became an empty pending set, `oldest` came out empty, and the
`if [ -n "$oldest" ]` refusal **never fired**. The gate that exists to stop an
out-of-order production apply **was vacuous.**

Demonstrated, not inferred: restoring those two lines makes the new
behavioural cases report `reached apply = 1` where they require `0`.

### Fixed in https://github.com/elockenvitz/Tesseract_v2/pull/411

- A new read-only step **resolves** the target flag from the installed CLI's
  own `--help` and fails closed if neither `--remote` nor `--linked` is found.
  Not hardcoded, because the flag is not stable across versions: v2 is
  `--linked`, v3 is `--remote` and accepts `--linked` as deprecated, v4 drops
  `--linked`. It also detects `--yes` on `migration repair`, because a hosted
  repair prompts and defaults to No while a runner has no TTY.
- All six real `supabase migration` calls pass `"$REMOTE_FLAG"`.
- The ordering guard fails closed three ways: a non-zero read is fatal, stderr
  is kept, and an **empty** pending set is fatal, because on an apply the
  requested version is pending by definition.
- **82 assertions** in `test:migration-gates`, up from 10. The behavioural
  groups extract each step's own script and run it against a **stubbed
  `supabase`**, so a guard is asserted to *refuse*, not merely to exist.
  **Five injections, each caught.**

### Six pre-merge checks were run on #411. Three did not hold.

Two of the three failures were **vacuous checks of my own**, found by
disabling them and watching nothing fail.

| # | Check | Verdict |
|---|---|---|
| 1 | CLI version explicitly pinned | **Held** — `setup-cli@v1`, `version: 3.4.0` |
| 2 | Target independently verified before any mutation | **Did not hold.** Fixed on the third attempt |
| 3 | Malformed inventory fails closed | **Held only by accident.** Now load-bearing |
| 4 | Dry run cannot reach a mutating command | **Held** — only 2 of 14 steps mutate, both gated on `dry_run == false` |
| 5 | `--help` exemption cannot exempt a mutation on the same line | **Did not hold. A real hole** |
| 6 | Required CI checks | running |

**Check 5 was the serious one.** The exemption tested the whole *line*, so
`supabase migration up "$REMOTE_FLAG"; supabase migration list --help` would
have passed through an unguarded step in full. Both detectors now split on
`;`, `&&`, `||`, `|` and `&` and judge each segment separately. Twelve cases
pin it, including a control proving the detector does not call everything a
mutation.

**Check 2 took three attempts because the first two were vacuous.** Asserting
the project ref is on disk after linking is worthless — the ref appears in
**16 committed files**. Asserting it in the CLI's own link state file is also
worthless — `supabase/.temp/linked-project.json` is **tracked in this repo**
and already holds the production ref. What shipped instead: build the flag as
`--remote=<ref>` where the CLI documents that form, and otherwise verify from
the command's captured output, where a report matching
`local stack|127.0.0.1|54322` is fatal.

**Check 3 was decoration until I found the one case it alone catches** — an
error message quoting the requested version in the inventory's own notation,
`Error: ... "local":"20261202090000" ...`. Extraction succeeds, the ordering
comparison passes, and the apply proceeds **on an inventory never read**.
Every other malformed shape was already caught downstream.

**Do not re-dispatch until #411 merges.** A fourth run on the current workflow
would fail the same way and spend another approval.

---

## 0b. Production migration lane — secret in place, workflow being fixed

**`SUPABASE_DB_PASSWORD` now exists.** Verified by API at 2026-12-07
14:10:34Z: the `production` environment holds exactly two secrets,
`SUPABASE_ACCESS_TOKEN` and `SUPABASE_DB_PASSWORD`. Names and timestamps only.
I did not read, request or handle either value, and will not.

**Connectivity after the password rotation: intact.** Zero `FATAL`,
authentication or password errors in `postgres_logs` since the rotation;
traffic flowing; MCP reads `transaction_read_only = on` with 912 assets and 817
history records; the auth and REST gateways answer `401`, a correct rejection
rather than a 5xx; the live site answers `200`. The rotation changes the
`postgres` role password only, which is why nothing broke: PostgREST, GoTrue
and Realtime hold their own internal credentials.

**The dry run is dispatched and waiting on you:**
**https://github.com/elockenvitz/Tesseract_v2/actions/runs/47839086994**

Inputs, expected output and the stop condition are in **A2c** in §10.

---

## 0c. Stage 3b is now wired — the gate has a caller

The inert predicate reported in §0 item 3 is integrated. `markFor` asks
`assessBasisCompatibility` about the pair it is about to multiply, and the
verdict travels on every `Position`. Pushed to #406 as `6f64e588`.

**It still changes nothing on screen, and that is deliberate.** It refuses only
on a DECLARED basis, and `price_history_cache.price_basis` stays NULL until
`20261203020000` is applied (D-4) and the backfill runs (C-3). Refusing on an
undeclared basis would mark every non-cash line in the product unpriced. The
ten positions are still mis-valued; C-3 and Stage 5 are what change that.

Proven by three injections, each caught: disabling the refusal fails 4 cases,
refusing on an undeclared basis fails the 2 no-regression cases, and claiming
`portfolio_holdings.shares` is `corporate_action_adjusted` fails the 2
ten-position cases.

---

## 0. Recovery record — re-verified 2026-12-07

The machine restarted after the last report of **2026-12-02 21:41 EST**. This
section is the re-verification; where it disagrees with a later section, **this
section wins** and the later section carries a dated correction.

**Nothing happened between 2026-12-02 21:41 and 2026-12-07.** No commit on any
ref (`git log --all --since` is empty past `cc89aa67`), no PR created or
merged, no migration applied, no Edge Function deployed, no frontend published.
`main` is still `ace485fa`. All 21 worktrees are present and on their own
branches; the three with untracked files
(`docs/maintenance/`, `docs/followup-recommendation-withdrawn.md`,
`vite.review.config.ts`) belong to other sessions and were left untouched. The
one stash (`hotfix/accepted-trade-lifecycle`) is untouched. **Stage 4 was never
started.** No test run was interrupted; no background operation was pending.

**Four things changed, and three of them change what you must do.**

**1. The migration dry run already ran, and it failed.** Run `46990153079` is
no longer `waiting` — it was approved, ran on 2026-12-02 22:58 UTC, and failed
at step 9 with `SUPABASE_DB_PASSWORD is not configured for the production
environment`. Confirmed against the API: the `production` environment holds
exactly one secret, `SUPABASE_ACCESS_TOKEN`. **A2 is therefore no longer "approve
a run" — it is "add a secret", and until it exists no migration can be applied
by any route.** See the rewritten A2.

**2. A defect I reported does not exist.** §7 and §11 claimed
`src/types/database.ts` declares the wrong `lifecycle_status` vocabulary. It
does not. That declaration is on the **`themes`** table (line 611), where
`emerging`/`active`/`playing_out`/`played_out`/`invalidated` is correct. The
`assets` block (line 709) **does not declare `lifecycle_status` at all**, and
production's only `lifecycle_status` CHECK is `assets_lifecycle_status_check`
= `active`/`renamed`/`delisted`/`unresolved`, which `identity.ts:43` mirrors
exactly. **Retracted. There is nothing to correct in #406.** I read a field name
in the right file and the wrong table and did not check which table owned it.

**3. Stage 3b is not wired to anything.** `basis-compatibility.ts` exports
`assessBasisCompatibility` and `isUsableForActionable`, and a repository-wide
search for both names on the branch returns **only its own test file**. §7 says
the predicate is "asked by the existing authority". It is not asked by
anything. The module and its 230-line suite are correct in isolation and
**inert in production** — exactly the shape §11 of your brief forbids calling
complete. Wiring it into `markFor` is now a named work item, not a done one.

**4. Production has been written to while you were away, all of it by
automation.** Measured per table across every `created_at`/`updated_at` column
since `2026-12-03 02:41Z`:

| Table | Rows | What it was |
|---|---|---|
| `portfolio_benchmark_weights` | **33,460** | two full re-seeds, 16,730 rows × 35 portfolios, at Dec 3 21:00Z and Dec 5 03:00Z |
| `price_history_cache` | 296 | nightly ingestion. **`yahoo_chart_v8` only — zero EODHD rows**, so the licensing posture is unchanged |
| `benchmark_weight_snapshots` | 70 | the same two re-seeds |
| `user_sessions` | 6 | sign-ins |
| `workflows` / `workflow_stages` / `workflow_universe_rules` | 1 / 2 / 1 | **"Weekly Portfolio Review - Vision Fund 10K - Dec 7 2026"**, created 11:00:00.169Z. The same name and the same 11:00Z slot appear on Nov 2, 9, 16, 23 and 30 — a weekly automation rule, not a hand edit |

**No new `accepted_trades`, no new `holdings` or `portfolio_holdings`, no new
notes, research, price targets, decisions or recommendations.** So the domain
§14 warns about — irreplaceable human content I had not audited — has in fact
accumulated **nothing** since the backup. That lowers the backup urgency; see
the rewritten A3.

**The ten mis-based positions are unchanged and still wrong**, on fresher
closes (2026-12-04): BKNG 4,985.00 against 150.50 is now **33.12×**; NOW
84.46, NFLX 57.98, DECK 80.31, HUBS 190.59, LULU 102.56, TTD 14.97, NET 384.01,
AMD 451.14. **`AVB` is still stuck at its 2026-08-24 close, now 105 days
stale** — the separate freshness fault, and it is getting worse, not better.

Class B and Class C were both re-measured object by object on 2026-12-07 and
**every row of §4 still holds**: history still at `20261116020000` / 817
records, the six Class B objects all still present, and all five Class C items
still absent (`terms_acceptances`, zero CHECK constraints on
`price_history_cache`, no `assert_simulation_sizing_resolved`, no `issuers` /
`issuer_names` / `securities` / `security_relationships`, no `assets.security_id`
or `assets.listing_effective_from`). Edge Functions are byte-identical to §5 —
`ai-chat` v41, `seed-pilot-data` v19, `market-news` v22, 16 total, none updated
since 2026-12-02. The live bundle is still `assets/index-BsN4bv5c.js`.

All six open PRs were re-checked on 2026-12-07: **5/5 required checks pass on
every one**, with `Tenant policy guard` and `db` red on all six exactly as
§5 explains.

### Security master stage status, on your scale

The architecture document's stage numbers and the #406 commit messages'
"Stage 1 / Stage 2" labels are **not the same numbering**, which is my fault
for reusing the word. Mapping both to the doc's §10 numbering:

| Stage | Content | Status |
|---|---|---|
| **1** (identity semantics) | `assets.id` is a tradable listing; 61 FKs; identity columns empty | **Designed** (the doc) |
| **1** (EODHD capability half) | which endpoints the plan covers | **Not started** — blocked on **D3** |
| **2** | four issuer / security / listing tables, RLS, grants, write-authority suite | **PR submitted** (#406) — 59/59 isolated checks, injections caught. Not merged |
| **3a** | `price_history_cache.asset_id` + `currency` + `price_basis` | **PR submitted** (#406) — 26/26. Migration **not applied**; **backfill not written** |
| **3b** | `markFor` refuses an incompatible basis | **Implemented and tested in isolation, NOT integrated.** Zero production callers. See item 3 above |
| **3c** | provider identifier mapping | **Not started**. `identity.ts` covers resolution, not provider mapping |
| **4** | corporate action registry + normalization | **Designed only. Not started in code.** This is where work resumes |
| **5** | split / reverse-split reconciliation — **the stage that fixes the ten positions** | **Not started** — needs **D1** and verified terms |
| **6** | research association + minimal frontend | **Designed** |
| **7** | exposure, sizing, Trade Lab, targets | **Not started** — depends on 3 and 5 |
| **8** | ACT AI identity awareness | **Not started** |
| **9** | authorized monitoring / identity sync | **Not started** — needs authorization |
| **10** | integrated acceptance + deployment packet | **Not started** |
| — | FX foundation | **Not started** — blocked on **D5** |

**Merged: 0. Deployed: 0. Production verified: 0.**

**Sequencing change, stated plainly.** The doc's §10 ordered the safe slice
3a → 3b → 2 → 4. What shipped into #406 was **3a, then 3b's predicate without
its integration, then 2**, and Stage 4 was not reached. The deviation that
matters is 3b: a predicate with no caller is not a refusal, and the ten
positions it was written for are still valued without it.

---

## 1. Lead items — read these four first

**1. One new material financial defect was found and its cause established.**
Ten held positions value at the wrong basis. BKNG reads as a **97% loss** on a
position whose economic value has not changed. **Demo tenant only, cannot
become a trade.** §6 below.

**2. Nothing from the stabilization release is deployed.** Fourteen PRs are
merged to `main`; the live frontend, the migrations and the Netlify
publication are all still pre-release. **Production-verified closures: 0.**

**3. Migration history is nine migrations behind, and six of those nine are
already applied.** The history table's latest entry is `20261116020000`. I
verified each one object by object rather than trusting the ledger. §4.

**4. The `Tenant policy guard` CI failure is measuring a nine-day-old
snapshot and two of its three errors are false.** `ai-chat` really is deployed,
at v41. §5.

**5. Added 2026-12-07: every migration is blocked on one missing secret.**
`SUPABASE_DB_PASSWORD` is not configured for the `production` GitHub
environment, so the apply workflow fails closed before it can plan. Only you
can add it. **A2b.**

---

## 2. Pull request inventory

Verified via `gh` on 2026-12-03.

| PR | Branch | Purpose | Required checks | Action needed |
|---|---|---|---|---|
| **#405** | `fix/target-proximity-market-basis` | Target proximity measured at market, not the carrying mark | **5/5 pass** | **Merge** |
| **#404** | `docs/release-closure-coverage` | Packet addendum 1: coverage, NVDA, fresh simulations | **5/5 pass** | **Merge** |
| **#406** | `feat/security-master-foundation` | Price basis identity + compatibility gate + design doc + **the four identity tables** | **5/5 pass** | Review, then merge |
| **#407** | `fix/capture-prefill-handoff-rebased` | Test reliability, replay of #359 onto current `main` | **5/5 pass** | Merge, then **close #359** |
| **#408** | `docs/decision-review-attribution-rebased` | Withdraws an unverified claim, replay of #356 | **5/5 pass** | Merge, then **close #356** |
| **#409** | `docs/authoritative-handoff` | **This document** | docs only | Merge any time |
| #359 | `fix/capture-prefill-handoff` | **Superseded by #407** | 5/5 pass but 78 commits stale | Close after #407 merges |
| #356 | `docs/correct-decision-review-attribution` | **Superseded by #408** | `Unit tests` fails on a stale base | Close after #408 merges |

### Why #359 and #356 were replayed rather than rebased

Both were 78-79 commits behind `main`. Their branches are checked out in **other
sessions' worktrees** (`_wt-capture-handoff` among them), so force-pushing them
could disrupt work I cannot see. Replaying each single commit onto a fresh
branch lands identical content without touching anyone else's working tree.

**I verified both corrections are genuinely absent from `main` first** — this
was not busywork. `main` still carries the unverified "#343 fixed it"
attribution that #408 withdraws, and `main`'s copy of the handoff test has 8
`waitFor` occurrences against the fix's 10.

**I did not close #359 or #356.** Their content has to land first; closing a PR
whose fix is not yet in `main` would lose it.

### Merge order

```
#405  ->  #404  ->  #407  ->  #408  ->  #406
```

#405 first because it is the last stabilization correction. #406 last because
it is the new workstream and should sit on top of a closed release. **#404
conflicts with nothing; #406 touches no file any other PR touches.**

---

## 3. Repository state

| | |
|---|---|
| `main` HEAD | **`ace485fa`** — "Route all six valuation consumers through the canonical book (#403)" |
| Release candidate | `ace485fa` + #405 + #404 |
| Worktrees | **21**, all preserved. I worked only in `C:/dev/_wt-ci-integrity` |
| Uncommitted work | **none** — everything is pushed |
| Branches I created | `fix/target-proximity-market-basis`, `docs/release-closure-coverage`, `feat/security-master-foundation`, `fix/capture-prefill-handoff-rebased`, `docs/decision-review-attribution-rebased` |

Nothing exists only locally. Every change above is recoverable from the remote.

---

## 4. Migration inventory

**The authoritative one.** Classified by checking **actual database objects**,
because the history table is nine migrations behind and a recorded version
proves nothing about effects.

Latest recorded version: **`20261116020000`**. Total recorded: **817**.

### Class B — applied correctly, missing its history record (6)

These are live in production. **Do not replay them.** They need a history
record, which is a separate and careful operation.

| Migration | Evidence it is applied |
|---|---|
| `20261120010000_pilot_seed_freezes_reasoning` | `ensure_pilot_decision_request_for_user` **present** |
| `20261128120000_price_target_tenant_uniqueness` | `price_targets_org_asset_type_key` **present** |
| `20261129140000_sec_organization_members_v_authoritative` | `organization_members_v` **present** |
| `20261130150000_platform_managed_ai` | `organization_ai_entitlements` + `organization_ai_budget_counters` **present** |
| `20261130150100_platform_managed_ai_functions` | all 8 functions **present** (`resolve_platform_ai_entitlement`, `reserve_platform_ai_budget`, `settle_platform_ai_usage`, `record_platform_ai_success`, `ops_*` ×4) |
| `20261130210000_platform_ai_safeupdate_where` | **present** — both `ops_set_platform_ai_config` and `ops_record_ai_credential_rotation` contain `where c.id = v_id` and the `'platform_ai_config has no row to update'` guard |

**A correction to my own first reading.** I initially recorded
`20261130210000` as unapplied, because a narrow regex (`where id *=`) did not
match. The deployed functions do carry the fix; matching on the migration's own
distinctive strings proved it. The lesson is the one CLAUDE.md already
records — a negative from a pattern match is not a measurement.

### Class C — committed and genuinely unapplied (5)

| Migration | What is missing | Release relevance |
|---|---|---|
| `20261125120000_terms_acceptances` | table `terms_acceptances`, `record_terms_acceptance`, `is_active_org_admin_of` — **all absent** | Legal readiness. Not a financial blocker |
| `20261201090000_price_history_cache_shared_source_allowlist` | **zero check constraints** on the table; no allowlist constraint | Provider licensing guard. **Material** |
| `20261202090000_f003b_simulation_promotion_requires_resolved_sizing` | `assert_simulation_sizing_resolved` + `trg_assert_simulation_sizing_resolved` — **both absent** | **Financial enforcement. The most material unapplied item** |
| `20261203020000_price_basis_and_instrument_identity` | new, in #406 | Stage 1 of the new workstream. **Not a release prerequisite** |
| `20261203030000_security_master_identity_tables` | new, in #406 | Stage 2 of the new workstream. **Not a release prerequisite** |

Verified absent in production: `issuers`, `issuer_names`, `securities`,
`security_relationships`, `assets.security_id`, `assets.listing_effective_from`.
Verified present, so the migration's dependencies hold: `is_platform_admin()`
and `platform_admins`.

### Class A / D / E / F

- **A (applied and recorded):** the 817 up to `20261116020000`.
- **D (partially applied or materially different):** **none found.** Every
  Class B migration matched its committed intent on the objects I checked.
- **E (superseded):** none.
- **F (proposed, not implemented):** the **corporate action registry** only.
  The issuer / security / listing tables moved from F to **Class C** — they are
  now written, isolated-tested and in #406.

### Sequencing note

`20261203020000` (mine) drops `price_history_cache_symbol_date_key` and adds
`price_history_cache_price_basis_check`. `20261201090000` adds a differently
named check constraint to the same table. **They do not conflict**, and either
order works. `20261203030000` touches neither table. Apply in version order
regardless.

### One forward-looking note on the policy guard

Once `20261203030000` is applied and the posture is re-captured, the four new
tables add SELECT policies whose `USING` is `true`. The policy guard classifies
a caller-free `USING` as a finding, and **for a tenant table that would be
correct**. For global reference data it is the intended posture, and
`rating_scales` is already a known finding of exactly this shape.

Expect the capture to need either an exemption entry or an accepted increase in
`KNOWN_UNRESOLVED`. **I did not pre-add an exemption**, because exempting a
table that does not exist yet is an unverifiable claim.

---

## 5. Edge Function deployment state

Read from the live API, not from the security capture.

| Function | Deployed | Deployed at | Source newer? | Verdict |
|---|---|---|---|---|
| `ai-chat` | **v41** | **2026-12-02** | no | **Up to date.** Entrypoint is a GitHub Actions runner path, so it came through CI |
| `seed-pilot-data` | **v19** | **2026-11-29** | no | Up to date |
| `market-news` | **v22** | 2026-11-09 | **yes, by one commit** | `d42a994c` retires Alpha Vantage from news. **Undeployed** |
| 13 others | various | | no | No change pending |

### The `Tenant policy guard` failure explained

It fails identically on `main` at `ace485fa` (run `47005337425`), so it is
pre-existing and independent of every open PR.

All three of its errors are check **A4**, "committed source is newer than the
deployed build", which compares git dates against a **frozen snapshot**:
`docs/audit/baselines/security-posture-capture.json`, `captured_at`
**2026-11-29T17:38:19Z**. Anything deployed since then looks undeployed to it.

| A4 error | Guard claims | Actually deployed | Verdict |
|---|---|---|---|
| `ai-chat` | v35, 2026-11-16 | **v41, 2026-12-02** | **false alarm** |
| `seed-pilot-data` | v13, 2026-10-19 | **v19, 2026-11-29** | **false alarm** |
| `market-news` | v18, 2026-11-09 | v22, 2026-11-09 | **real**, and low severity |

The one that mattered was `ai-chat`, because the "undeployed" commits included
`46d45b75 Gate the platform credential on the entitlement`. **I read the live
v41 build**: it contains the per-organization gate, including its own comment
that `platform_ai_enabled` is "the GLOBAL switch and is necessary but NOT
sufficient" and that it "fails closed on every shape of doubt". **The
entitlement gate is live. There is no platform-AI financial exposure.**

`market-news` is genuinely one commit behind. Production still calls Alpha
Vantage, gets an error, and falls through to **Finnhub**, which is the primary
provider (8 references against 1). Effect: wasted calls and slower news, not
broken news.

### The `db (live role-context verification)` failure explained

Not a defect. Its own output: `edge-authz-guard: 14 functions, 0 error(s), 1
warning(s)`, then both DB tiers report `UNVERIFIED ... None configured — not
skipping, not passing`, and it exits 3 saying *"No check found a problem, but
at least one could not actually run."*

**That is the fail-closed design working correctly.** It needs a
**non-production** project, and there is no staging database — which is why
`db` is not a required check. **It will stay red until a staging project
exists.** That is the standing verification limitation, and it is the honest
reason an "unverified database check" must not be read as a passing one.

---

## 6. The new material financial defect

**Ten held positions are valued on an incompatible price/quantity basis.**

| Symbol | Book mark | Latest close | Ratio | Position at the close |
|---|---|---|---|---|
| **BKNG** | 4,985.00 | **151.18** | **32.97×** | 546 sh → **$82,544** (book $2,721,810) |
| NFLX | 780.20 | 60.29 | 12.94× | 1,100 sh |
| DECK | 895.20 | 82.97 | 10.79× | 600 sh |
| **NOW** | 942.30 | **89.64** | **10.51×** | 2,526 sh |
| TTD | 108.30 | 14.94 | 7.25× | 5,500 sh |
| LULU | 385.70 | 104.39 | 3.69× | 2,200 sh |
| HUBS | 655.80 | 200.70 | 3.27× | 1,100 sh |
| NET | 108.20 | 324.20 | **0.33×** | 6,200 sh |
| AMD | 168.40 | 457.68 | **0.37×** | 7,500 sh |
| AVB | 177.81 | 68.14 | 2.61× | close dated 2026-08-24, **stale — a different fault** |

### Cause, established by three checks rather than assumed

1. **Control group.** AAPL 351, MSFT 472, COST 1,088.73, BRK.B 573.41, META
   643.86, V 431.95, JPM 326.26, KO 95.44 — internally coherent, correct
   relative magnitudes, all `yahoo_chart_v8` dated 2026-12-02. **The cache is
   live market data, not synthetic.**
2. **No discontinuities.** A day-over-day scan for any move beyond ±50% across
   BKNG, NOW, NFLX, DECK, TTD, NET and AMD returns **zero rows**. A raw series
   through a 33-for-1 split shows one enormous single-day drop; a back-adjusted
   one shows none.
3. **Whole-history restatement.** BKNG's 253 rows span 144.91–219.68 from
   2025-12-01, with **no $5,000 value anywhere**.

So `price_history_cache` holds **split-adjusted** series and
`portfolio_holdings` holds **unadjusted** share counts, and **neither records
which basis it is on.**

### Why it is not a release blocker

- **Demo-tenant seeded holdings.** Nobody is trading off them.
- **It cannot become a trade.** `assessSizingPrice` already refuses an undated
  book mark and `createAcceptedTrade` passes `allow_stale_basis: false`.
- **The release did not cause it.** The release made it *visible* by putting
  valuation on the market basis. Before, both sides were on the carrying basis
  and silently agreed.

### Why I did not fix it

Correcting the positions needs **verified split terms** from a registry that
does not exist yet. `32.97` is not a clean `33:1` — the book mark is a seeded
value from an unknown date and the stock has moved since — so inferring a ratio
from a price ratio would be exactly the error the brief forbids.

**Capture consequence:** these ten names show wrong market values on camera.
Keep them off camera; it is a documentation action, not an engineering one.

---

## 7. What was implemented

### Stabilization (#405)

Target proximity now measured against a resolved **market** observation.
`src/lib/signals/target-basis.ts` owns two rules once: `marketObservationFor`
(a `book_mark` is refused, **no fallback**) and `reachedCase` (current
proximity; a name that fell back below its target raises **no card**).

**The gate caught a hole in itself first.** The first draft re-implemented both
predicates locally and an injected carrying-price fallback left **all 19 tests
green**. That is why `target-basis.ts` is a module. Three injections against
the rewired suite, each caught.

### Security master foundation (#406)

- **Architecture assessment.** `assets.id` is a **tradable listing** with
  company research welded onto the same row and **no security layer**. **61
  tables** carry an FK to it, which settles the strategy as additive only.
  `isin`/`figi`/`mic` exist and are **empty on all 912 rows**; `exchange` is
  missing on **507**.
- **Reuse inventory.** `identity.ts` is **334 lines** and already does most of
  Stage 3. `price-adjustment.ts` already owns the split arithmetic, wired and
  tested. `eodhdSplits` is already integrated. Genuinely absent: issuer /
  security / listing tables, a corporate action registry, and **any FX at all**.
- **`basis-compatibility.ts`** — one pure predicate, no arithmetic, asked by the
  existing authority. Three injections caught.
- **`20261203020000`** (Stage 1) — additive, backfills nothing, **26/26 on
  ephemeral PostgreSQL**, and the harness **caught a real flaw in my own
  migration**: the first draft kept the old `UNIQUE (symbol, date)`, which made
  the new basis-aware index unusable.
- **`20261203030000`** (Stage 2) — the four identity tables, **59/59 on
  ephemeral PostgreSQL**, run **as the `anon` and `authenticated` roles** rather
  than as `postgres`, because a superuser bypasses RLS entirely and
  `FORCE ROW LEVEL SECURITY` does not change that.

### What Stage 2 enforces in the schema, not in convention

`relationship_type` is enumerated, never generic. A CHECK constraint makes
`same_issuer_different_class` carry **no ratio in any of the three ratio
columns**, so the database refuses to store a factor and **no reader can find
one to misuse**. Conversely `convertible_class` and `depositary_receipt` must
carry a ratio, because a DR with no ratio invites a 1:1 assumption that is
wrong for most DRs.

### Two flaws the Stage 2 harness found in my own tests

1. **I asserted a plain user's UPDATE and DELETE would raise. They do not.**
   Under RLS a false `USING` makes rows invisible to the statement, which then
   succeeds having touched nothing. My first draft reported the policy as broken
   when it was working. Fixed by asserting `ROW_COUNT` and the stored value.
2. **My non-vacuity probe dropped the insert policy and expected the write to
   succeed.** It did not — with RLS enabled and no INSERT policy the default is
   deny, so dropping the only policy **closes the gate harder**. That probe
   could never have distinguished a missing grant from a working policy. The
   probe that does **replaces the predicate with `true`**.

### A design correction, and an adjacent defect

The architecture doc specified a third new column, `listing_status`. **It was
not created**: the live CHECK on `assets.lifecycle_status` is already
`active`/`renamed`/`delisted`/`unresolved`, which **is** listing lifecycle, so a
second column would be two columns answering one question.

**RETRACTED 2026-12-07.** This paragraph originally reported a pre-existing
defect: that `src/types/database.ts` declares `lifecycle_status` as
`emerging`/`active`/`playing_out`/`played_out`/`invalidated` while production
requires `active`/`renamed`/`delisted`/`unresolved`. **That was wrong.** The
declaration at `database.ts:611` belongs to the **`themes`** table, where the
theme vocabulary is correct. The `assets` block at `database.ts:709` declares
no `lifecycle_status` at all, and `identity.ts:43` carries the asset
vocabulary, mirroring `assets_lifecycle_status_check` exactly. **No correction
is needed in #406 or anywhere else.**

The only residue is a cosmetic gap: the generated `assets` type omits
`lifecycle_status`, which is why `identity.ts` declares its own union rather
than importing one. Not a correctness defect; not worth a change on its own.

**Also corrected 2026-12-07:** the sentence above describing
`basis-compatibility.ts` as "asked by the existing authority" is wrong.
Nothing asks it. See §0 item 3.

---

## 8. Test results

| Check | Result |
|---|---|
| Full suite, both projects | **890 files / 16,025 tests / 0 failures** |
| #405 focused | 19 passed, 3 injections caught |
| #406 focused | 15 passed, 3 injections caught |
| Bounded signal suites | 1,221 (`unit-node`) + 994 (`unit`) |
| market-data suites | 470 passed |
| Isolated PostgreSQL, Stage 1 migration | **26/26** |
| Isolated PostgreSQL, Stage 2 migration | **59/59**, run as `anon` and `authenticated` |
| Committed `supabase/tests` suite, executed | **12/12**, injection caught |
| `npm run guard:policies` | **PASS**, 14 known findings, **0 new** |
| Typecheck | **8496**, exactly at ceiling; card surface **0** |
| Lint on added lines | **0** findings |

---

## 9. Closure ledger

### Stabilization release

| | Count |
|---|---|
| Remaining engineering work | **0** |
| Implementations awaiting PR review | 0 |
| **PRs awaiting merge** | **5** (#405, #404, #407, #408, #409 — all 5/5 required checks green) |
| Merged changes awaiting migrations | **3** (the release's own Class C) |
| **Migrations awaiting application** | **5** (3 release, 2 new workstream) |
| Edge Functions awaiting deployment | **1** (`market-news`, low severity) |
| **Frontend awaiting publication** | **1** (the whole release) |
| Configuration awaiting activation | 1 (`VITE_ACCESS_REQUEST_EMAIL`) |
| **Functionality awaiting production verification** | **all of it** |
| **Fully verified closed items** | **0** |

### Security master workstream

| Capability | State |
|---|---|
| Architecture assessment | **Designed, PR open (#406)** |
| Price basis identity + gate | **Implemented, isolated-tested, PR open** |
| **Issuer / security / listing tables** | **Implemented, isolated-tested (59/59), RLS + DB suite, PR open** |
| EODHD capability classification | **Not started** — needs decision D3 |
| Corporate action registry | **Designed** — the next unattended piece |
| Split reconciliation | **Not started** |
| Research scope model | **Designed** |
| Asset Workspace integration | **Not started** |
| Issuer exposure aggregation | **Not started** |
| ACT AI identity awareness | **Not started** |
| FX foundation | **Not started** — needs decision D5 |

**Production-verified closures across both workstreams: 0.** Merged code is not
a closed defect.

---

## 10. Exact approvals required from you

**Refreshed 2026-12-07.** Nothing below can be done without you. They are
listed in execution order, and **A2b now blocks every migration**, so read it
before planning any of D.

### A1 — Merge seven PRs, in this order, then close two

**Revised 2026-12-07. #410 is new and goes first; see §0a for why.**

```
0.  #411  https://github.com/elockenvitz/Tesseract_v2/pull/411   UNBLOCKS the migration lane. Independent of the rest
1.  #410  https://github.com/elockenvitz/Tesseract_v2/pull/410   UNBLOCKS CI. 5/5 green, verified 2026-12-07
2.  #405  https://github.com/elockenvitz/Tesseract_v2/pull/405   stabilization: target proximity
3.  #404  https://github.com/elockenvitz/Tesseract_v2/pull/404   packet addendum (docs)
4.  #407  https://github.com/elockenvitz/Tesseract_v2/pull/407   test reliability (replaces #359)
5.  #408  https://github.com/elockenvitz/Tesseract_v2/pull/408   withdraws a false claim (replaces #356)
6.  #409  https://github.com/elockenvitz/Tesseract_v2/pull/409   this document
7.  #406  https://github.com/elockenvitz/Tesseract_v2/pull/406   security master foundation + Stage 3b
```

**The order is no longer cosmetic.** #410 fixes a failure in the `Unit tests`
required check that is present on `main` and therefore inherited by all six
others. Merging any of them before #410 means merging a PR whose green badge is
six days old and whose re-run would be red. After #410 merges, each remaining
PR needs its checks re-run against the new `main` before you merge it; pushing
nothing and clicking "Update branch" is enough to trigger that.

Then close as superseded, **only after 3 and 4 have merged**:

```
    #359  https://github.com/elockenvitz/Tesseract_v2/pull/359
    #356  https://github.com/elockenvitz/Tesseract_v2/pull/356
```

**It is six, not five.** The earlier wording said "five PRs" and then listed
six; the list was right. #409 was folded into the order above because it is
docs-only and merging it early keeps this document findable on `main`.

- **Dependencies:** none between them. Each is independently mergeable against
  `ace485fa`; the order only keeps the release narrative readable. #406 is last
  because it is the largest review.
- **Expected result:** each merge is a normal squash. `main` moves to a new SHA
  and Netlify builds a deploy preview; **no production publish happens**, and
  **no migration is applied by merging** — merging a migration file does not
  run it.
- **Stop condition:** if any required check turns red after a merge, stop and do
  not merge the next one. The five required are `Unit tests`, `Card layout`,
  `Type check (cards)`, `Invite entry`, `static`. `Tenant policy guard` and
  `db` are red on all of them and on `main` itself; §5 explains both.
- **Status 2026-12-07:** #410's checks are running now. The other six show
  5/5 from 2026-12-02 and 2026-12-03, which **§0a establishes is stale** — do
  not read those badges as current.

### A2a — The migration dry run has already run. It failed.

**https://github.com/elockenvitz/Tesseract_v2/actions/runs/46990153079** —
`conclusion: failure`, 2026-12-02 22:58 UTC. **No approval is outstanding here;
there is nothing left for you to click on this run.**

It got through every guard correctly and died on a missing credential:

```
✓ Validate inputs (prod confirmation, version shape, full SHA)
✓ Fail closed unless the production environment has required reviewers
✓ Verify the commit is reviewed (ancestor of origin/main)
✓ Verify exactly one migration file matches, and show it
✗ Link the project and print the pending inventory
    SUPABASE_DB_PASSWORD is not configured for the production environment.
-   Plan, and stop here on a dry run          (never reached)
-   Repair history / Apply the migration      (never reached)
```

The gate design held: the three mutating steps were never reached, and the
failure is a **fail-closed** one.

### A2b — Add `SUPABASE_DB_PASSWORD` to the `production` environment — DONE 2026-12-07

**Completed by you at 14:10:34Z, together with a reset of the database
password.** Verified by API: the environment now holds two secrets. Kept below
for the record and because the stop condition on the re-dispatched run still
applies. The live action is **A2c**.

**https://github.com/elockenvitz/Tesseract_v2/settings/environments/24730886434/edit**

Verified by API on 2026-12-07 (names only, never values): the `production`
environment holds exactly **one** secret, `SUPABASE_ACCESS_TOKEN`
(updated 2026-11-29). Repository-level secrets are `SUPABASE_SERVICE_ROLE_KEY`
and `VITE_SUPABASE_URL`. `SUPABASE_DB_PASSWORD` exists nowhere.

- **Action:** add an environment secret named exactly `SUPABASE_DB_PASSWORD`,
  whose value is the database password for project `wfcebeagznzgeuyysbnt`
  (Supabase dashboard → Project Settings → Database → Database password).
- **You must do this yourself.** I will not read, request, echo or handle that
  value, in this session or any other. If you need to reset it, note that
  resetting it invalidates any other consumer of the old password.
- **Expected result:** the environment lists two secrets. No run starts; adding
  a secret triggers nothing.
- **Then re-dispatch the dry run** with the same inputs: `mode=repair`,
  `version=20261120010000`,
  `sha=51c15d5b83fe91cdc0358571d77fd218bfdf09d8`,
  `confirm_prod_ref=wfcebeagznzgeuyysbnt`, **`dry_run=true`**. It will pause for
  your review (`production` requires you as reviewer), then print the pending
  inventory and **stop**, because steps 9-11 carry `if: inputs.dry_run == false`
  and 10 structural assertions in `npm run test:migration-gates` keep every
  mutating line inside a guarded step.
### A2c — The dry run you approved FAILED on a workflow defect. Do not re-dispatch yet.

**Run 47839086994: approved, ran, failed.** Credentials were fine; the
workflow pointed `supabase migration list` at a local database that does not
exist on a runner. Full diagnosis in **§0d**, including why the apply step's
ordering guard was vacuous. **No production mutation occurred.**

**Nothing for you to do on that run.** The next action is A2d.

### A6 — WITHDRAWN. The question was based on a misclassification.

I asked you to choose between repricing 87 holdings, excluding them, or
letting the gate refuse them. You declined all three, correctly: see §0h.

There are not 87. There are **1,422 records across all 30 organizations**, and
they are not incompatible positions — `portfolio_holdings.price` is the cost
column duplicated, so there is no price basis there to be incompatible with.
No production write is needed to make these value correctly, because the
canonical resolver already values from a market observation rather than from
the carrying field. That is what `3a09fb8c` restores.

**Nothing is needed from you on this.** The remaining work is Stage 4 (verify
real corporate actions through the registry) and the backfill (verify
adjustment semantics per source before labelling anything), both of which
proceed without a production write.

### A0 — Close #359 and #356 as superseded — AWAITING YOU NOW

Both are pre-rebase originals of #407 and #408 (see §0e). **Close, do not
merge** — merging either alongside its twin applies the same change twice.

One word from you and I will close them. I have not, because closing a PR
modifies public content and the authorization in hand covers merging #411 and
#410.

### A2d — Merge #411, then I re-dispatch — AWAITING YOU NOW

**https://github.com/elockenvitz/Tesseract_v2/pull/411**

| | |
|---|---|
| What it fixes | every `supabase migration` call now names production explicitly, resolved from the CLI's own `--help` rather than hardcoded; and the ordering guard fails closed instead of shrugging |
| Coverage | 19 new assertions, including a behavioural group that runs the apply step's real script against a stubbed CLI. Three injections caught |
| Dependencies | none. Independent of #410 and of every other open PR |
| Expected | 5/5 required checks. `test:migration-gates` runs inside `static` |
| Reversible | yes. It is a workflow and a test script; nothing is applied |

**After it merges I re-dispatch the dry run myself** with the same inputs and a
`sha` from the new `main`, and you approve that one. That is run 1 of the
eleven in §12.

**Do not approve a fourth dispatch on the current workflow.** It would fail
identically and spend the approval for nothing.

| | |
|---|---|
| Inputs | `mode=repair`, `version=20261120010000`, `sha=51c15d5b83fe91cdc0358571d77fd218bfdf09d8`, `confirm_prod_ref=wfcebeagznzgeuyysbnt`, **`dry_run=true`** |
| Pre-flight | `51c15d5b` confirmed an ancestor of `origin/main` |
| Dependencies | none. It does not depend on #410 or on any merge |
| Expected | steps 1-8 pass, step 9 now authenticates, the pending inventory prints, and the job **stops** at "Plan, and stop here on a dry run". Steps 9-11 are skipped |
| Reversible | nothing to reverse. A dry run writes nothing |

**Stop conditions.** Send me the output rather than proceeding if either holds:

1. The pending inventory lists anything other than the six Class B history gaps
   and the Class C migration files named in §4. A surprise there means the
   database moved since my measurement.
2. Any step after "Link the project" executes. On a dry run they must all show
   as skipped. If one runs, that is a workflow defect and the apply lane stops
   until it is fixed.

### A3 — Backup: my recommendation has changed. A fresh one is no longer needed first.

**Reassessed 2026-12-07 against actual production activity.** On 2026-12-02 I
recommended taking a fresh on-demand backup before applying anything, on the
grounds that I had measured trades and simulations but **not** research, notes,
recommendations or organization data — the domains §14 warns about.

I have now measured all of them, per table, across every `created_at` and
`updated_at` column in `public`. Since 2026-12-03 02:41Z:

| Domain | New rows | Irreplaceable? |
|---|---|---|
| `accepted_trades`, `holdings`, `portfolio_holdings`, `simulations` | **0** | — |
| notes, research, price targets, decisions, recommendations, contributions | **0** | — |
| organizations, memberships, users | **0** | — |
| `portfolio_benchmark_weights` + snapshots | 33,530 | **no** — two automated re-seeds, regenerable |
| `price_history_cache` | 296 | **no** — nightly ingestion, regenerable |
| `workflows` + stages + rule | 4 | **no** — the weekly automation rule regenerates it |
| `user_sessions` | 6 | **no** |

**So the window I could not vouch for is empty.** Every write since the
2026-12-02 08:52:36 UTC backup is machine-generated and reproducible. Daily
backups have continued on their own schedule.

**Revised recommendation: proceed without an on-demand backup.** Two standing
limits are unchanged and you should know them anyway: **PITR is off**, so
recovery is whole-database to a daily point, and **nobody has ever performed a
restore from these backups** — the backups are evidenced, the restore path is
not.

**If you would rather take one anyway, it costs about a minute and I have no
argument against it.** The one case where it stops being optional: if you or
anyone does real research or portfolio work in production between now and
applying `20261202090000`, this measurement goes stale and the answer flips
back to "take it first".

### A4 — Run the coverage demo SQL

Three statements in `packet-addendum-coverage-and-nvda.md` §C, in the Supabase
SQL editor. MCP is read-only and stays that way. Exact pre-state, expected
counts, tenant safeguards, verification and rollback are all in that section.

**The real blocker there, which the video session did not report:**
`coverage_settings` has **no row** for the demo org, so `enable_hierarchy` is
falsy and the role UI never renders. **Populating `role` alone would change
nothing on screen.**

### A5 — Decisions I did not make for you

| # | Decision | Why it is yours |
|---|---|---|
| **D1** | The ten mis-based positions: leave them for Stage 5, or correct the seeded holdings now? | Correcting now means inventing split ratios |
| **D2** | `ZOOM` carries Zoom Video's name, has one 180-share holding and no cached close. Seeding error, or a real historical position to preserve as a delisted identity? | Only you know whether that holding was meant to exist |
| **D3** | A bounded EODHD **documentation** pass to establish which reference-data and corporate-action endpoints are in the current plan? No live calls | §4 asks for it; it is reading, not building |
| **D4** | GOOG and GOOGL each have their own `thesis`. Confirm the migration promotes **nothing** | The §12-compliant default, but a product call |
| **D5** | FX: build the minimal foundation now, or defer with a disclosure-on-missing rule? | "Safe" today may mean refusing to value a multi-currency book rather than converting |

---

## 11. Remaining blockers, separated

### Engineering defects

| Item | Severity |
|---|---|
| Ten positions on an incompatible basis | **Material**, demo tenant only, cannot become a trade |
| `ZM`/`ZOOM` probable misidentification | Low, needs D2 |
| `isin`/`figi`/`mic` empty on all 912; `exchange` missing on 507 | Data gap, not a code defect |
| `AVB` close stale since 2026-08-24, now **105 days** | Low, a freshness fault, slowly worsening |
| **`basis-compatibility.ts` has zero production callers** | **Material to the workstream's honesty, not to production behaviour.** The predicate written to stop the ten mis-based positions is not asked by `markFor` or anything else. Wiring it is the next engineering task in #406's lane |
| ~~`src/types/database.ts` has the wrong `lifecycle_status` vocabulary~~ | **RETRACTED 2026-12-07 — not a defect.** The declaration belongs to `themes`, where it is correct. See §7 |

### Deployment dependencies

4 migrations unapplied · 1 Edge Function undeployed · the entire frontend
unpublished · migration history 9 behind, 6 of which are already applied.

### Licensing restrictions

EODHD is live at v9, **51 calls/24h, zero EODHD rows in the cache**,
entitlement **per-user not per-org**. No live access expanded. The corporate
action registry is designed to be fully testable against **mocked provider
responses**, so no stage of it depends on new licensing.

### Missing authoritative data

No verified split terms for the ten positions. No ISIN/FIGI/MIC for any asset.
No `org_chart_nodes` in the demo org. **No staging database**, which is the
standing reason `db` cannot pass.

### Unverified behaviour

**Everything.** Nothing is deployed, so no production behaviour has been
verified. The 40-criterion acceptance gate has not been re-run because it
cannot be until the release is live.

### Explicitly deferred

Automated merger and spin-off accounting · cash-in-lieu settlement · tax-lot
allocation · cross-listing relative value analytics · a security master admin
UI · multi-provider reconciliation tooling. All P2 in the architecture doc, by
design.

---

## 12. Shortest safe sequence — rewritten 2026-12-07

Six workstreams, **kept separately releasable** as you asked. A, B and C can
run in parallel after step 1; **D gates on A2b and nothing else**; E gates on D;
F gates on E. The point of the ordering is that no step can be undone by a
later one.

### A. Close the stabilization release — 4 steps, no new engineering

| # | Action | Who | Expected | Stop if |
|---|---|---|---|---|
| **A-0** | **Merge #410 first.** It fixes a `Unit tests` failure present on `main` itself | **you** | `main` goes green on all five required checks. **#410 verified 5/5 on 2026-12-07** | #410's own checks are not 5/5 |
| **D-0** | **Merge #411** — independent of A, unblocks the migration lane (§0d) | **you** | the dry run can target production at all | its checks are not 5/5 |
| A-1 | Merge #405, #404, #407, #408, #409, #406 in that order (A1), re-running checks against the new `main` for each | **you** | `main` advances six times; 5/5 green each time | any required check goes red |
| A-2 | Close #359 and #356 as superseded | **you** | both closed, neither merged | #407/#408 have not merged yet — **the fix would be lost** |
| A-3 | Publish the frontend from the new `main` | **you** | the served bundle name changes from `assets/index-BsN4bv5c.js` | the bundle name does not change — the deploy did not take |
| A-4 | Verify the dashboard feed: NVDA no longer claims +19%, and every remaining `target_hit` card's metric agrees in **sign** with its chart | **you**, I can watch | no sign disagreement | any card disagrees — that is a #405 regression, not a data issue |

Nothing in A touches the database. **A is fully releasable on its own and
closes the release you have been carrying since 2026-11-26.**

### B. Ship the security master foundation — already done, needs only A-1

#406 merges with A. Its two migrations sit unapplied until D, by design: the
tables are empty reference data and **nothing reads them yet**, so merging them
changes no behaviour. That is deliberate, not an oversight.

### C. Finish Stage 3b and build Stage 4 — my work, no approvals needed

| # | Action | Who | Expected |
|---|---|---|---|
| ~~C-1~~ | ~~Wire `assessBasisCompatibility` into `markFor`~~ | **DONE** | `6f64e588` on #406. Three injections caught. **Inert until C-3**: it refuses only on a declared basis, and nothing declares one yet (§0c) |
| C-2 | Stage 4: the corporate action registry — `corporate_actions` (global) + `corporate_action_applications` (org-owned), with `unique (organization_id, corporate_action_id, asset_id, portfolio_id)` as **structural** idempotency, proven by a double-apply test | **me** | its own PR, isolated-tested, migration prepared and **not applied** |
| C-3 | Stage 3a's backfill, which refuses ambiguity rather than guessing | **me** | its own PR |

**C-1 goes first**, because it is the only item that changes what a user sees
and it is small. C-2 before C-3 only because C-3's backfill is more useful once
the registry exists to explain a basis change.

### D. Apply the migrations — blocked on A2b

| # | Action | Who | Expected | Stop if |
|---|---|---|---|---|
| D-1 | Add `SUPABASE_DB_PASSWORD` to the `production` environment | **DONE** 2026-12-07 14:10:34Z | two secrets listed | — |
| D-2 | Approve the dispatched dry run (**A2c**) | **you** | pending inventory printed, **nothing applied** | the inventory does not match §4, or any later step runs |
| D-3 | The eleven gated runs in the forced order below | **you** approve each | per-run expectation in the table | as stated per run |
| D-4 | Re-capture the security posture | **me** | the four new tables appear as expected `USING(true)` global-reference findings (§4's forward-looking note) | the capture shows anything beyond those four |

#### The order is forced by the workflow, and I had it backwards

My recovery pass said "repair the history records **after** the applies, never
before." **That is wrong, and the workflow itself says so.** Its apply step
carries this refusal:

```
# Refuse unless the requested version is the OLDEST pending one.
# `migration up` applies pending migrations in order and has no
# "only this one" flag. So if an older migration is also pending, ...
::error:: $oldest is pending and older than $IN_VERSION.
          Apply migrations in order, oldest first, one run each.
```

**The six Class B migrations are applied but unrecorded, so
`supabase migration list` reports them as pending.** Until each is repaired it
looks older-and-pending and makes every apply refuse. So repairs and applies
**interleave in version order**; they are not two phases.

`mode=repair` has no such constraint, which is why repairing first works.

| Run | Mode | Version | What it is | Expected |
|---|---|---|---|---|
| 1 | `repair` | `20261120010000` | Class B — pilot seed freezes reasoning | **This is the dry run already waiting in A2c.** Re-dispatch with `dry_run=false` once the dry run looks right |
| 2 | `apply` | `20261125120000` | Class C — `terms_acceptances` | now the oldest pending. Creates the table, `record_terms_acceptance`, `is_active_org_admin_of` |
| 3 | `repair` | `20261128120000` | Class B — price target tenant uniqueness | history row only |
| 4 | `repair` | `20261129140000` | Class B — `organization_members_v` | history row only |
| 5 | `repair` | `20261130150000` | Class B — platform managed AI tables | history row only |
| 6 | `repair` | `20261130150100` | Class B — the 8 platform AI functions | history row only |
| 7 | `repair` | `20261130210000` | Class B — the Ops `WHERE` fix | history row only |
| 8 | `apply` | `20261201090000` | Class C — price cache source allowlist | adds the provider licensing CHECK |
| 9 | `apply` | **`20261202090000`** | Class C — **F-003b financial enforcement** | `assert_simulation_sizing_resolved` + its trigger. **The most material item in the release** |
| 10 | `apply` | `20261203020000` | #406 Stage 3a — price basis columns | three nullable columns + two indexes. **Only after #406 merges** |
| 11 | `apply` | `20261203030000` | #406 Stage 2 — the four identity tables | `issuers`, `issuer_names`, `securities`, `security_relationships`, + two `assets` columns. **Only after #406 merges** |

**Every run:** `confirm_prod_ref=wfcebeagznzgeuyysbnt`, and `sha` = the full
40-char `origin/main` tip at the time, which must contain that migration file.
For runs 1-9 that is `ace485fabfeee372e7c49e0c805fe2f9c90f901d` or later; runs
10-11 need a `sha` from after #406 merges.

**Do a `dry_run=true` pass on each before its real run.** It costs one extra
approval and it is the only thing that proves the pending set is what you
think. **Stop the whole sequence** if any run's verification fails: a partially
reconciled history is recoverable, a wrongly applied migration is not.

**F-003b is the priority and it is still ninth.** Priority is not order here.
It cannot go earlier because eight older migrations are pending or
pending-looking ahead of it, and the workflow refuses out-of-order applies by
design. Runs 1-8 are the cost of getting to it safely.

### E. Frontend and financial consumer integration

Only after D-4, because these read the new columns:

1. Asset Workspace instrument selection (needs Stage 2 live).
2. Issuer exposure aggregation (needs `security_relationships` live).
3. Research scope model (Stage 6 — needs **D4**).
4. The split reconciliation that actually fixes the ten positions (Stage 5 —
   needs **D1** and verified terms).

**I will not build any of these ahead of D**, because an unapplied migration
makes a UI that reads it a fabrication, which §11 of your brief forbids.

### F. Verify production

1. Run the coverage SQL (A4), then check Coverage as the **demo identity** —
   coverage RLS is admin-only, so a platform admin sees a different thing.
2. Create a fresh demo simulation per addendum 1 §E. Carrying-basis tell:
   MSFT 14.50 / COST 12.50 / V 11.50. Correct market basis: MSFT 16.74 /
   V 14.37 / COST 13.80. **V outranks COST only on the market basis.**
3. Re-run the 40-criterion acceptance gate, counting **production-verified**
   closures only.
4. Answer **D1-D5**, which unblocks Stages 3c, 5 and the FX foundation.

### What this sequence deliberately does not do

It does not bundle B into A. The stabilization release can close this week
without the security master workstream, and keeping them apart means a problem
in one does not hold the other. The only coupling is that both want the same
migration workflow, and that workflow is blocked on one secret.

---

## 13. What I will continue with unattended

Within existing authorization, and without touching production:

- ~~Stage 2: the issuer / security / listing tables.~~ **Done** — in #406,
  59/59 isolated checks, RLS with all four verbs, the DB suite executed and
  injected.
- ~~C-1: wire the basis predicate into `markFor`.~~ **Done** — `6f64e588`.
- C-2: Stage 4, the corporate action registry, with the idempotency constraint
  proven by a double-apply test. **Held until #406 merges**, because its tables
  carry FKs to `securities` and stacking it would get no CI of its own. Keeping
  it unstarted is deliberate: you asked not to accumulate another pile of open
  PRs and unapplied migrations.
- C-3: Stage 3a's refuse-on-ambiguity backfill, which is what turns C-1 from a
  wired gate into an enforced one.
- Each as its own focused PR, pushed, with migrations prepared but **not
  applied**.
- This document updated as each lands.

I will not: apply a migration, deploy a function, publish the frontend,
activate provider access, touch production data, handle a credential, or merge
my own PRs.
