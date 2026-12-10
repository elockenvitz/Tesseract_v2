# Post-release verification: what I can check, what only you can

Companion to `post-release-smoke-test-2026-12-09.md`, which lists eleven
steps and tags each READ or WRITES. This answers the other question: which of
them can be checked without a person at a browser.

---

## The headline, before the classification

**Zero of the eleven steps are automatable as written**, and the reason is
worth knowing rather than working around.

Every step asserts something about **production data seen through an
authenticated session**. The e2e harness cannot produce one. `playwright.config.ts`
points at `http://localhost:4319`, and `vite.invite-e2e.config.ts` aims the
Supabase client at an unregistered `*.supabase.co` subdomain with every request
intercepted, so "a missed intercept 500s instead of reaching a real project".
That is a deliberate and correct design for testing page behaviour. It also
means the suite authenticates against nothing and reads no real row.

So the honest classification is not "six automatable, five founder-only". It
is: the UI steps are yours, and **several of the claims underneath them I can
verify server-side without a browser at all** -- which is what I did, below.
Those are the ones most likely to be wrong, because they are about data rather
than about whether a button closes.

---

## The split

| # | Step | Write? | Automatable | What I can assert without a browser |
|---|---|---|---|---|
| 1 | Coverage view-mode buttons | READ | **No** | Nothing. Pure UI state. |
| 2 | Assignment dialog close button | READ | **No** | Nothing. Pure UI state. |
| 3 | Template drilldown | READ | **No** | Nothing. Pure UI navigation. |
| 4 | Quick Thoughts, asking for one absent | READ | **Partly** | That the query path exists and its relation does. Not the empty-state copy. |
| 5 | Trade idea sizing shows a portfolio | READ | **Partly** | That a sizing row has a portfolio to resolve. Not the rendering. |
| 6 | Prices say when they were observed | READ | **Yes, server-side** | Whether price rows carry an observation timestamp at all. |
| 7 | Portfolio weights look right | READ | **Yes, server-side** | Weight sums and totals per portfolio, exactly. **Done below.** |
| 8 | Trade Lab opens | **WRITES** | **No** | Nothing, and I must not: loading it creates a simulation row. |
| 9 | Achieved vs asked weight | **WRITES** | **No** | Nothing, and I must not. |
| 10 | "Since Decision" says what it measures | READ | **Partly** | The provenance fields behind it. Not the label. |
| 11 | Holdings upload, same date twice | **WRITES** | **No** | Nothing, and I must not. Covered by the test suite instead. |

**Writes, named explicitly, as asked:** steps 8, 9 and 11. Step 8 writes just
by loading the page. None of the three is something I should do against
production, and none is in the list above as automatable.

### What would make steps 1-5 and 10 automatable

A Playwright project pointed at a deployed build with a **test account's**
`storageState`, in an organization holding only seeded data. Not your session,
not your Chrome profile, and not an org with real holdings. That is a real
piece of work and a founder decision about whether a test tenant should exist,
so it is recorded, not started.

---

## Step 7, done: measured rather than eyeballed

The smoke step asks you to look for "weights that do not sum to roughly 100%".
That is a SQL question, so I asked it of all 32 portfolios that have a
snapshot. One row per portfolio, newest snapshot, read-only.

### The good news first

`market_value` equals `shares * price` for every position in every portfolio
checked. That is the exact thing #444 and #448 were about -- one basis per row,
not two mixed -- and it holds. No sign of the mixed-basis defect.

### Four portfolios whose stored weights do not sum to 100

| org | portfolio | newest snapshot | positions | weighted | weight sum |
|---|---|---|---|---|---|
| Tesseract | Vision Fund 10K | 2026-03-26 | 36 | **10** | **32.90%** |
| Kappy Capital | Tech & Consumer Growth | 2026-04-21 | 36 | 36 | **56.46%** |
| Fickling Capital | Tech & Consumer Growth | 2026-04-24 | 36 | 36 | **56.46%** |
| Catton Capital | Tech & Consumer Growth | 2026-04-24 | 36 | 36 | **56.46%** |
| Kappy Capital | US Core Equity | 2026-04-21 | 69 | 69 | **76.66%** |

This is consistent with **unpriced positions at upload time**, and the ingest
contract already warns about exactly it (`holdings-ingest-contract.ts:334`):
"so the snapshot total of X covers only N position(s)". Vision Fund 10K is the
clearest case: 10 of 36 positions carry a weight at all.

So it is a known, warned-about condition in seeded data rather than an
undiscovered calculation bug. Reported because a portfolio whose weights sum
to 56% is still wrong on screen, whatever wrote it.

### One stored total that is 89x out, and why it is NOT a live bug

`Vision Fund 10K` stores `total_market_value = 1,085,000` while its positions
sum to **97,735,310**.

That looks exactly like the weight-inflation defect class, so I traced the
column before reporting it as one. `pro-forma-baseline-service.ts:317` passes
it through from the snapshot, and **nothing consumes it for display**: the
only other references to `total_market_value` in `src/` are the write path
and the ingest contract. The weight surfaces recompute instead --
`useAssetLiveWeights` selects `shares` only and values it against the price
authority.

**Not a live defect.** Bad stored data with no reader. Worth fixing, worth
not alarming you about.

---

## What step 7 turned up that is not in the smoke test at all

### Stored weights are a fossil, and they are 163 days old on average

`weight_pct` is written once at upload and then read back as the **current**
weight on surfaces people make decisions on:

| reader | what it calls it |
|---|---|
| `useDecisionContext.ts:88` | `currentWeight` |
| `useRecommendationCards.ts:98` | `weight`, on the recommendation card |
| `AssetDetailCarousel.tsx:1026,1108` | the displayed weight and its bar scale |
| `useAssetHoldings.ts` | exposed as `weight_pct` |

And the snapshots behind them are old:

| | |
|---|---|
| portfolios with a snapshot | **32** |
| newest snapshot older than 30 days | **29** |
| older than 90 days | **23** |
| older than 180 days | **19** |
| mean age of the newest snapshot | **163 days** |
| oldest "newest" snapshot | 2026-03-26 |
| freshest snapshot anywhere | 2026-11-29 |

So a card labelled "current weight" is showing, on average, a number from
five months ago. This is the same shape as the `current_price` fossil already
recorded under F-013, on a different column.

### The job that would keep them fresh is on no schedule

`carry_forward_holdings(p_target_date date)` exists in production. It is
SECURITY DEFINER, `search_path=public`, executable by `service_role` only
(not `anon`, not `authenticated` -- correctly gated), and it writes
`portfolio_holdings_positions`.

It is **not scheduled**. `cron.job` holds five active jobs:

```
* * * * *     execute-workflow-automation-rules
*/15 * * * *  process-branch-ending-rules
*/5 * * * *   check-ending-rules
*/2 * * * *   expire-stale-sessions
17 3 * * *    cleanup-cron-job-history
```

None of them is holdings carry-forward. The function was written and never
wired up, which explains the 163-day average directly: nothing advances a
snapshot except a person uploading a file.

**Scheduling it is a privileged change I am not authorized to make**, and it
is not a one-line decision either: carry-forward would write a snapshot per
portfolio per day, and whether that is right depends on whether a day with no
upload should produce a row at all. Recorded for you, in the founder queue.

---

## One authorization check that came out clean

While tracing writers of `portfolio_holdings_positions` I found
`seed_pilot_template_portfolio(p_org_id uuid, ...)`: SECURITY DEFINER, and
**executable by `authenticated`**, taking a client-supplied `organization_id`.
That is the precise shape CLAUDE.md rule 6 prohibits, so I read the body.

Its first statement, before any write:

```sql
IF NOT is_platform_admin() THEN
  RAISE EXCEPTION 'Access denied: only platform admins can seed template portfolios';
END IF;
```

Authority derived from `platform_admins` via `is_platform_admin()`, not from a
JWT claim, and checked before the first `INSERT`. **Correct.** Recorded
because the grant looks alarming on its own and someone auditing the grants
table without reading the body would file it as a finding.

---

## Verification limits, stated

Every figure here is from a read-only query against production, run today.
None of it exercises the UI, so none of it substitutes for steps 1-5 and 10 --
it only removes step 7 from your list and adds two findings to mine.

The reachability and consumer traces (`total_market_value` has no display
reader, `weight_pct` has four) are greps over `src/` excluding tests, not a
compiler-verified call graph. A dynamic property access would evade them.
