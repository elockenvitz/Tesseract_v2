# `supabase/manual/` — administrative SQL run by a human

These are **not migrations.** The Supabase CLI never sees this directory, CI
never runs it, and nothing here is recorded in `supabase_migrations.schema_migrations`.

Everything here is a **data correction** or a **data load** against production,
written to be pasted into the Supabase SQL editor by the operator. Schema
changes live in `supabase/migrations/` and go through the normal gated path.

## How to run one

1. Open the Supabase SQL editor for project `wfcebeagznzgeuyysbnt`.
2. Open the numbered file, **select the whole thing**, and run it once.
3. Read the verification query at the bottom, which is safe to re-run alone.

**Run each file as a single submission.** Every script is one
`begin; … commit;` block whose guards and assertions `raise` on anything
unexpected. A raise aborts the whole transaction, so a failed run changes
nothing. Running the file in pieces defeats that: the SQL editor commits each
submission separately, so a `begin` without its `commit` is simply discarded
and the assertions never get to protect the write.

This is why these scripts do **not** use the interactive `psql` shape of
"`begin`, inspect, then decide to `commit`". There is no between-statement
pause in the SQL editor to inspect in.

## What every script here guarantees

- **An asserted pre-state.** It refuses to run against data that is not in the
  shape it was written for, which is also what makes a second run safe.
- **Exact expected row counts**, stated in the header and asserted.
- **A blast-radius assertion.** Rows outside the intended organization are
  recorded before the write and proven unchanged after it.
- **A reversible counterpart** in `rollback/`, with its own guards.
- **A stated RLS posture.** None of these scripts adds or widens a table, view,
  policy or grant.

## Proven, not asserted

Each script's guards were exercised on an isolated local PostgreSQL 17.11
cluster — never against production — including **deliberate injections** to
prove the guards fail when they should. Two findings worth knowing, because
they shaped the guard design:

- An arithmetic guard is **blind to tenant leakage**, and a tenant guard is
  **blind to arithmetic error**. In the benchmark suite, an injected stray
  organization passed the "weights sum to 100" assertion (its weights summed
  to 100 too) and was caught only by the isolation assertion. In the
  split-basis suite, a lost org predicate passed the cost-basis assertion and
  a forgotten share multiplication passed the blast-radius assertion. Neither
  family alone is sufficient, which is why every script carries both.
- A near-miss is the dangerous failure. Dropping the benchmark residual
  correction produced sums of `99.9997` and `100.0001` — numbers a human
  reviewer reads as correct, and which make every downstream active weight
  wrong.

## Files

| File | What it does | Reversible by |
|---|---|---|
| `01-demo-split-basis.sql` | Puts 5 Tesseract Demo NOW/BKNG holding rows on the same share basis as the split-adjusted price cache. Cost basis preserved to the cent. | `rollback/01-demo-split-basis-rollback.sql` |
| `02-demo-rounding.sql` | Sets `toward_zero` rounding on the two Tesseract Demo portfolios. | header of the same file |
| `03-pilot-default-rounding.sql` | Makes `toward_zero` the default for newly created pilot portfolios. Existing portfolios elsewhere are untouched. | header of the same file |
| `04-demo-synthetic-benchmarks.sql` | Loads clearly labeled **synthetic** benchmark weights for the two Demo books, so benchmark-relative analytics render at all. | `rollback/04-demo-synthetic-benchmarks-rollback.sql` |
| `05-roku-avb-lifecycle.sql` | Marks ROKU and AVB `lifecycle_status = 'delisted'`. **Lifecycle only** — three columns, two `assets` rows, and it asserts that no holding quantity, price or price-history row moved. | `rollback/05-roku-avb-lifecycle-rollback.sql` |

## On `05` specifically

Its guards are proven rather than asserted. `npm run test:manual-roku-avb-lifecycle`
spins up a throwaway local PostgreSQL, loads a fixture with production's own
row counts, and injects each failure the script claims to catch — a re-run, a
reassigned symbol, a trigger that restates holdings mid-transaction, a trigger
that marks a third asset, and a rollback pointed at a `lifecycle_status`
somebody else set. All five were observed rejecting; 25/25 checks pass.

It does **not** fix ROKU's valuation, and the file says so twice. The position
is still priced off the undated `assets.current_price` of 68.50 against a
terminal 160.52. Marking it delisted also removes it from the freshness
universe, so the understatement loses the check that was complaining about it.
That is the direct cost of "no holdings restatement" and the reason the honest
fix is still a `corporate_actions` row plus reconciliation.

## On `04` specifically

Its `source` column is the literal `TESSERACT_SYNTHETIC_DEMO` on every row.
That data is **not** the S&P 500, **not** MSCI, and **not** any other
proprietary index's constituents or weights. No proprietary index weights were
purchased, copied or redistributed to build it — every weight is computed in
SQL from each demo book's own holdings. It must never be presented to a
customer, a prospect or a regulator as real index data.

The existing 527,998 rows in `portfolio_benchmark_weights` carry source `SPY`
and are the real SSGA-derived active-risk proxy. `04` and its rollback both
assert that corpus is unchanged.
