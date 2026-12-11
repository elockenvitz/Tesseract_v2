# The exact actions only you can take, 11 Dec 2026

Everything in this file needs a credential, an authorization or a judgement
I do not have. Nothing here is a suggestion for more engineering work.

Ordered by what unblocks the most. Each item says what to do, what it fixes,
and what happens if it waits.

---

## 1. Apply three migrations, in this order

**Why first:** two product safeguards that are merged and tested are
currently running in their degraded mode because the database objects they
read do not exist.

All three verified unapplied by object existence against
`wfcebeagznzgeuyysbnt`, not by the migration ledger (the ledger disagrees
with the files by 451 rows, so a missing ledger row proves nothing):

| Migration | Object it creates | Present? |
|---|---|---|
| `20261211190000_verified_unapplied_actions_batch` | `verified_unapplied_actions_for_assets(uuid[])` | NO |
| `20261211170000_accepted_trade_price_provenance` | `accepted_trades.price_basis` | NO |
| `20261211210000_holdings_snapshot_totals_derived` | `recompute_holdings_snapshot_totals()`, `force_holdings_snapshot_totals()` | NO |

### What `20261211190000` unblocks, specifically

This is the one that matters most. It creates the batched corporate-action
registry function. Until it exists:

- `fetchUnappliedEvents` fails on every call, so the answer is "not checked"
  everywhere.
- **Every weight-based trade commit in the Decision Inbox is held for
  explicit review.** A PM has to click "I have reviewed this; size it
  anyway" on each one. That path exists precisely so the product keeps
  working, but it is not how it should run day to day.
- ACT AI reports `corporate_actions_verified: false` and says the holdings
  could not be checked, on every portfolio answer.
- The portfolio surfaces show an "Unverified" chip rather than a clean or
  affected verdict.

Applying it turns all four of those from "unverified" into a real answer,
and because `corporate_actions` currently holds **0 rows**, that real answer
will be "clean" until a corporate action is actually recorded. Which leads
to item 3.

### Order and dependencies

`20261211190000` has no dependency on the other two and can go first and
alone. The other two are independent of each other. None of the three
depends on anything unmerged.

**Do not** run an unrestricted `migration up` or `db push`. These are three
named files, applied individually, each one a statement you approve.

---

## 2. Decide what ROKU is

**The situation:** ROKU was acquired by Fox. The merger closed 2026-11-06
and Nasdaq halted the ticker before the 2026-11-09 open. Terms: 0.9799 FOX
shares plus $95.30 cash per ROKU share. Verified against authoritative
sources, not inferred from a price gap.

There are no sessions left to ingest, so the daily freshness check has been
red continuously since 3 December because of it. That matters beyond ROKU
itself: a check that is always red produces no signal when something new
breaks, which is how the 7-day market-data outage went unnoticed.

**Exposure, measured:** 34 of 35 affected holding rows are in the seeded
demo corpus. One is in the Tesseract tenant. **No real client money is
misstated.**

I have recorded ROKU in `scripts/market-data-exceptions.mjs` so the
freshness check stops reporting it as an ingestion failure. That is
bookkeeping, not the fix. The fix is one of:

- **(a) Record the corporate action and reconcile the holdings.** The
  honest answer. Needs the event recorded in `corporate_actions`, then the
  affected holdings restated to FOX plus cash. See item 3.
- **(b) Mark the asset retired** via `assets.lifecycle_status` and leave the
  holdings alone. Faster, and the position stays visibly wrong.
- **(c) Leave it.** The exception keeps the check green; the demo book keeps
  showing a dead ticker at a stale price. Acceptable only if demo books are
  never shown to a prospect.

**My recommendation: (a) for the Tesseract tenant row, (b) for the demo
rows.** The demo corpus is not worth a reconciliation and real-money
accuracy is not at stake there; the one tenant row is.

AVB has a similar unapplied exception recorded earlier that was never acted
on. Worth deciding at the same time.

---

## 3. Authorize the corporate-action records, or say no

`corporate_actions`, `corporate_action_applications` and `securities` all
exist and all hold **0 rows**. The registry infrastructure is real and
empty, which is why every corporate-action safeguard in the product is
currently reporting on nothing.

To make ROKU, NOW and BKNG auditable I need to INSERT rows into
`corporate_actions`. That is production DML and I will not run it without
your approval of the specific statements. I have not written them yet,
deliberately, because item 2's answer changes what they should say.

**Tell me to prepare them and I will write the exact INSERTs for your
review, with the filing citation for each event, and apply nothing.**

---

## 4. Authorize the market-data ingestion run

**The outage:** price data was 7 days stale with four trading sessions
missing (Dec 7, 8, 9, 10). Root cause found and fixed: a PostgREST
`on_conflict` named an expression index, which it cannot do, so the upsert
degraded to a plain insert and raised a duplicate-key error on the first
already-stored row, killing all 205 symbols.

**The fix is merged at `eb024480` and has never run.** It landed at 13:40
UTC; the last ingestion attempt was 11:12 UTC.

The run is one command and it is yours to start:

```
gh workflow run ingest.yml --repo elockenvitz/Tesseract_v2
```

Success criteria are pre-committed in
`docs/ops/market-data-readiness-2026-12-11.md` so the run cannot be graded
generously after the fact. The two that matter most:

- `latest_close` must reach **2026-12-10 or later**, not today. An intraday
  quote written into a daily-close field would look like success and be a
  data-integrity defect.
- The **51,740 pre-existing rows must be unchanged**. The writer is
  insert-only by design; any change to an existing row means something
  overwrote history.

---

## 5. Unlock Netlify and publish, when you want the release out

Production is serving deploy `6b170fd2dc245491eac832c3` at commit
`1dc7d8e5`, published 2026-12-07 22:36 UTC, and it is **locked**. Merging to
`main` does not deploy. The accumulated gap is now 269 commits and 120 PRs
across 143 source files.

**Order matters:** apply the migrations in item 1 BEFORE publishing. Several
merged changes read objects those migrations create. Publishing first gives
you frontend code calling functions that do not exist, which is a worse
failure than the current degraded mode because it is silent.

Release candidate and reconciliation: `docs/ops/release-readiness-2026-12-11.md`.

---

## 6. Deploy `ai-chat`, if you want ACT AI to qualify its answers

The ACT AI change (#542) is in an Edge Function. Merging does not deploy it.
Until `ai-chat` is deployed, ACT AI keeps quoting portfolio weights without
any corporate-action qualification.

Also outstanding on Edge Functions, both from earlier sessions:

- **Delete `calendar-oauth-callback` v17.** It carries a live XSS.
- **Deploy `yahoo-chart-proxy`** at `sha=fb3a8e844b920813ae3a75cd5efc74eb2497f741`.

---

## 7. Merge #490

Your own one-line PR. It has been open and green; I have left it alone
because it is yours.

---

## What I did NOT do, and why

- **No production writes.** Every figure in this file comes from read-only
  queries, GitHub Actions logs, the running frontend under an existing
  session, and one public market-data endpoint.
- **No deployment, no publication, no schema change.**
- **No ingestion run.** It is a single command and it is in item 4 for you.
- **No corporate-action INSERTs.** Item 3.
- **No holdings corrections.** The demo split restatement
  (`20261207230000_demo_split_basis_correction`) is a DATA migration against
  production that restates five holding rows. It is the lowest-priority of
  the five unapplied migrations and the only one that changes existing
  customer-visible numbers, so it needs your explicit approval separately
  from the three in item 1. I have deliberately not grouped it with them.

## The one gap I know about and did not close

**Trade Lab has no review step.** The Decision Inbox grew one, so there an
unreachable registry holds the commitment and a person can clear it. Trade
Lab Execute has nowhere to ask, so blocking there would turn Execute off
entirely while the registry is unreachable, which is right now.

Rather than have Trade Lab record a review nobody performed, the gate takes
a separate, named parameter that defaults to not blocking, and the
affected-security and short-denominator refusals still apply in full. The
unverified state is already visible via the portfolio chip.

Applying migration `20261211190000` makes this gap moot, which is the real
reason it is acceptable to leave. If you would rather Trade Lab block and
prompt, say so and I will add the step.
