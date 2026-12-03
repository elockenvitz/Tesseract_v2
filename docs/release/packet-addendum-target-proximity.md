# Packet addendum 2 — the target proximity correction (#405)

Supersedes section A of `packet-addendum-coverage-and-nvda.md`, which recorded
the defect as deferred and asked for a decision. **Option A was selected: the
calculation is corrected.** Read section A for the measurement; read this for
what was done.

Written 2026-12-03. `RELEASE-EXECUTION-PACKET.md` links both.

---

## 1. What changed, in one paragraph

The dashboard card saying "NVDA has reached the target you set for it" compared
the target against the price **the book carries**, not the price **the market
last traded at**. On NVDA those were 27 dollars apart, so the card claimed the
target was beaten by 19% while the chart beside it showed the market about 1%
**below** the same target. The card now uses the market price, and a line with
no market price raises no card at all.

**What could break:** which cards appear on the dashboard changes. That is the
approved consequence, not a side effect. NVDA stops shouting; other names may
start or stop appearing.

## 2. Where the correction went, and what it did NOT add

The defect was **not** in the card builder, which only renders. It was
`Number(e.rows[0].price)` at `usePortfolioLenses.ts:1041`.

`markFor` and the shared `marks` object were **already in that closure**, put
there by #391 so the weights would be on the market basis. The target loop in
the same closure simply never asked. So the correction reuses the existing
pricing authority and **adds no sixth engine** — a point the structural guard
`no-new-valuation-engine.test.ts` would have caught if it had.

One new module, `src/lib/signals/target-basis.ts`, owning two rules once:

| Export | Rule |
|---|---|
| `marketObservationFor` | Only a **dated market observation** qualifies. `book_mark` is refused. **No fallback.** |
| `reachedCase` | **Current** proximity. The lowest ladder case is a floor, not a goal. |

### Why `book_mark` is refused rather than aged

`portfolio_holdings` has no column recording when `price` was last a market
price, and `apply_trade_to_holdings` copies `price` forward onto each new
snapshot. **One trade re-dates every mark in a book** without anyone
re-marking anything. Its age is therefore unknowable, not merely stale — the
same reasoning `assessSizingPrice` already applies when refusing a book mark
for a trade.

There is deliberately **no fallback**. Returning the carrying price when no
close exists reads as defensive and is the opposite: it restores exactly the
number the correction removes.

## 3. The six semantics the brief required

| Required | How it is met |
|---|---|
| Proximity uses an appropriate resolved market observation | `marketObservationFor(markFor(...))`, the same authority as the weights |
| Price, target, overshoot and chart on consistent timestamps and semantics | One `marks` object, one clock reading; `markAsOf` dates the price in the prose; the metric is re-derived from the same price and target, asserted by test |
| Historical crossings distinguished from current proximity | `reachedCase` takes the **current** price. A historical crossing is a different claim and is **not** asserted — doing it honestly needs the price series, a high-water mark and a crossing date |
| A target previously reached, now below, represented accurately | Empty `passed` set, **no card**. "Has reached" is a claim about the present, so making none is the accurate representation |
| Missing or inappropriate marks raise no misleading signal | `marketObservationFor` returns null; the loop `continue`s. Null, never 0 — a zero would render as a collapsed position |
| Historical carrying prices remain available for their purposes | `TargetBreach.bookMark` is retained and **disclosed** when it diverges by 2% or more. Saying what the book holds is the carrying price's legitimate use |

### One judgement call, stated because it is a judgement

**The expired-target lens still fires on a carrying mark.** Its claim is that
the *target is past its horizon* — a fact about a date, not a price — so
suppressing it would have deleted a correct signal in the name of fixing a
different one. It now carries `markOrigin` / `markAsOf` so the card can say
which number it is showing. That is a disclosure, not a basis.

## 4. The gate caught a hole in itself first

This is the part worth reading.

The first draft of `target-proximity-basis.test.ts` re-implemented both
predicates **locally**. The first injection — a carrying-price fallback put
back into the hook — left **all 19 tests green**. The suite was asserting its
own copy of the rule: precisely the failure `CLAUDE.md` describes as a gate
that cannot observe its own failure mode.

That is **why** `target-basis.ts` exists as a module rather than four lines in
the hook: one definition, imported by the hook and by the tests.

Re-run after the rewiring. Three injections, each caught:

| Injection | Observed failure |
|---|---|
| Carrying-price fallback in `marketObservationFor` | `expected 178.6 to be null` |
| Bear case counts as reached (the AMZN bug) | `expected { name: 'Bear' } to be null` ×2 |
| Builder quotes `bookMark` in the prose | `expected 'NVDA trades at $178.60...' to contain '$151.49'` |

**The gate also runs where it matters.** The new file is collected into
`unit-node`, and `ci.yml:109` runs that project inside the required **Unit
tests** job. `NODE_TESTS` is collected from disk, so no registration step was
needed and none was skipped. A test CI never runs is decoration, and this one
is not local-only.

## 5. Verification

| Check | Result |
|---|---|
| New focused tests | **19 passed**, including the `+19.07%` reproduction on the real production figures and the 18-point disagreement between bases |
| Bounded signal suites, `unit-node` | **1,221 passed** (signals, dashboard-next, tile-engine, mobile, asset-workspace) |
| Same under `unit` | **994 passed** |
| Full suite, both projects | **890 files / 16,031 tests / 0 failures** |
| Typecheck | **8496**, exactly at ceiling; card surface **0** |
| Lint on added lines | **0**. The 6 `no-explicit-any` in `usePortfolioLenses` are all on pre-existing lines, verified by intersecting eslint output with `git diff -U0` |

**RLS posture: unchanged.** No new table, view, policy or query path. It reads
the same `portfolio_holdings`, `analyst_price_targets` and
`price_history_cache` the hook already read.

## 6. The capture consequence, which is now a verification step and not a risk

Because which cards exist can change, the dashboard feed must be re-checked
before filming. Add this to step 7:

- [ ] Open the demo dashboard after the deploy and confirm NVDA no longer
      claims a target hit at +19%
- [ ] Confirm every remaining `target_hit` card's metric agrees in **sign**
      with its own chart. Sign is the test, not the figure: the defect was a
      card and its evidence pointing opposite ways
- [ ] Re-walk the four capture scripts against the live feed, because card
      presence is script-visible
- [ ] Confirm expired-target cards still appear (they should: that lens was
      deliberately left firing)

## 7. The ledger after #405

| | Count | |
|---|---|---|
| **A** Opening backlog | 7 | |
| **B** Newly discovered | 7 | |
| **C** Reopened | 1 | |
| **D** Gross = A+B+C | **15** | |
| **E** Corrected in code | **14** | +1: the target basis |
| **F** Merged to `main` | 13 | #405 open, not merged |
| **G** **Verified closed in production** | **0** | nothing is deployed |
| **H** Closing backlog = D − G | **15** | |

**Uncorrected engineering defects: 0.** With #405 the engineering ledger is
empty. Everything still outstanding is data, an unapplied migration, or
low-severity:

| Item | Class |
|---|---|
| 27 obsolete simulation baselines | data — addendum 1 §E |
| 12 of 35 mis-sized pilot template symbols | data — step 5e, optional |
| Demo coverage roles / org structure | data — addendum 1 §C |
| Requirement/workflow tenant FK (Migration B) | unapplied migration |
| Checklist attachment orphans | low, open |
| Branch trigger schema drift | low, not deployed |

**G is still zero, and G is the only column that counts a closed production
defect.** Merged code is not a closed defect. Nothing is live.
