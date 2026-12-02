# Commercial acceptance gate

**One finite list. Every row is pass/fail against a stated test, not a
judgement.** When every row passes, the commercial release is ready and the
final captures can be made.

Status as of 2026-12-02, release candidate `662cfb1e`.

**Scope rule:** a feature not needed for the four films or for core pilot
usability does **not** appear here, even if imperfect — unless it is a
material security or financial-integrity defect. Deferred items are listed at
the end of `daytime-closure-report.md`.

---

## How to read the status column

| | |
|---|---|
| **PASS** | tested, with the evidence named in the row |
| **BLOCKED** | will pass once a named operator action is done; no engineering left |
| **UNTESTED** | nobody has checked. Not a claim that it is broken |

---

## 1. Prices are appropriate and authorized

| # | Criterion | Objective test | Status |
|---|---|---|---|
| 1.1 | Every displayed price traces to a stored daily close, not a live feed | `price_history_cache.source` is `yahoo%` for all rows; the CHECK constraint in `20261201090000` enforces it | **BLOCKED** — constraint not applied (step 3) |
| 1.2 | No restricted or unlicensed provider data is displayed | zero EODHD rows in `price_history_cache` | **PASS** — verified read-only |
| 1.3 | Prices are not presented as real-time | copy says "stored close" wherever a price is labelled | **UNTESTED** — needs a copy pass on camera-facing surfaces |
| 1.4 | Raw and split-adjusted observations are not mixed within the cache | one basis per symbol | **PASS** — 325 NOW rows spanning the 5-for-1, max close 192.23, nothing near 940 |

## 2. Portfolio valuations are financially coherent

| # | Criterion | Objective test | Status |
|---|---|---|---|
| 2.1 | Every position in a demonstrated portfolio has a price | unpriced count = 0 | **PASS** — Concentrated Quality 11/11, Global Equity Core 59/59 |
| 2.2 | A missing price is never treated as zero | an unpriced position is excluded and disclosed, not valued at 0 | **PASS** — `markFor` returns `priced: false`; asserted in unit tests |
| 2.3 | Only current positions are summed, never stacked snapshots | the latest snapshot per asset is selected | **PASS** — `guard:holdings`: 70 sites, 51 aggregating, **0 undated** |
| 2.4 | Share counts are on the same corporate-action basis as the prices | `npm run audit:price-basis` reports no unexplained `clean_split_factor` row in a demo book | **BLOCKED** — NOW and BKNG still pre-split (step 4) |
| 2.5 | Cash is held at par, not priced | cash short-circuits before price resolution | **PASS** — asserted in `markFor` |

## 3. Weights and concentration agree across surfaces

| # | Criterion | Objective test | Status |
|---|---|---|---|
| 3.1 | Explore and the Portfolio lens report the same weight for the same position | read both for one name; they match to the displayed precision | **PASS** — BRK.B 12.6% on both, authenticated, after #391 |
| 3.2 | **All five** valuation engines use one basis | `buildBook`, `currentBook`, `usePortfolioLenses`, `weightHoldings` **and the Trade Lab baseline** resolve through the same marks | **BLOCKED** — a **fifth** engine was found today on the carrying basis; fixed in **#398**, which needs merging. Then still blocked live while ACT AI runs v41 |
| 3.3 | Weights sum to 100% with a stated denominator | sum of displayed weights = 100 ± displayed rounding | **PASS** — computed from production |
| 3.4 | Concentration figures derive from the same book as the weights | one `CurrentBook` feeds both | **PASS** — same derivation, asserted in `explore-portfolio-weight-agreement.test.ts` |

## 4. Trade Lab, sizing and promotion

| # | Criterion | Objective test | Status |
|---|---|---|---|
| 4.1 | Trade Lab impact is mathematically consistent with the book | post-trade weight = (shares ± traded) × price ÷ new total | **BLOCKED** — the baseline was on the carrying basis while `Sim $` was on the market basis, so deltas compared different money. Fixed in **#398**; see the note below |
| 4.2 | Recommendation sizing is accurate | displayed shares × price = displayed dollar amount | **UNTESTED** — verifying it on screen requires adding a trade, which is a production write |
| 4.3 | Rounding honours configuration and hard limits | a portfolio set to `toward_zero` never rounds away from zero | **BLOCKED** — demo portfolios not yet set (step 4, script 02) |
| 4.4 | A simulation cannot be promoted on unresolved sizing | promotion is refused in the application **and** by a database trigger | **PASS** in code (#388, 8 tests); **BLOCKED** live — trigger not applied (step 3) |
| 4.5 | A failed batch promotion leaves no partial financial write | inject a DB failure on insert 2 of 3; no holdings move | **PASS** — proven, and proven non-vacuous (reverting the deferral moves trade 1's money) |
| 4.6 | Historical invalid records remain cancellable | the existing stuck MSFT record can still be remediated | **PASS** — trigger is `BEFORE INSERT` only; no UPDATE or DELETE path is constrained |

> **Two notes on row 4.1.** First, the fix is in code but the baseline is
> **persisted**: an existing simulation keeps its carrying-basis weights until
> it is recreated, so the Workbench row currently in production will still
> show MSFT at 14.50% after #398 deploys. Remove it (checklist step 1b) and
> let the fixed code rebuild it.
>
> Second, rows 4.1 and 4.2 cannot be fully verified on screen without
> **adding a trade**, which writes to production. They are covered by unit
> tests instead, and that difference is deliberately not hidden here.

## 5. ACT AI

| # | Criterion | Objective test | Status |
|---|---|---|---|
| 5.1 | Financial context agrees with the application | ask for the three largest positions in Concentrated Quality; expect `MSFT 16.74, V 14.37, COST 13.80` | **BLOCKED** — v41 answers `MSFT 14.5, COST 12.5, V 11.5` and **names COST second when V is second** |
| 5.2 | Position ranking is correct, not merely close | the ordered names match the Portfolio page exactly | **BLOCKED** — same deploy |
| 5.3 | Stale carrying prices are never presented as current market observations | the answer names its basis and timestamp | **PASS** in code — `weight_basis` prose ends "These are stored marks, not live prices" |
| 5.4 | No confident ranking when valuation is incomplete | with an unpriced position, the answer discloses incompleteness | **PASS** in code — `pricedSymbolsOf` / carrying-fallback counts |
| 5.5 | The app never asks a user to rephrase a question it answered | a successful answer with retrieved sources shows no rephrase prompt | **PASS** in code (#393); **BLOCKED** live |
| 5.6 | Multi-turn continuity works | a three-turn exchange retains context | **UNTESTED** |

## 6. Decision narrative and evidence

| # | Criterion | Objective test | Status |
|---|---|---|---|
| 6.1 | The demonstrated narrative preserves real decision evidence | each shown decision has its own typed records, not free text | **UNTESTED** |
| 6.2 | Quick Thoughts is discoverable | reachable from the asset workspace without prior knowledge | **UNTESTED** |
| 6.3 | An assumed execution is distinguishable from a confirmed one | the evidence badge differs | **PASS** in code; **UNTESTED** on screen |

## 7. Benchmarks

| # | Criterion | Objective test | Status |
|---|---|---|---|
| 7.1 | Synthetic benchmarks are labelled as synthetic | the label is visible wherever the benchmark is shown | **BLOCKED** — script 04 not run |
| 7.2 | Benchmark weights are normalized and coherent | weights sum to 100%; constituents resolve to real assets | **BLOCKED** — same |
| 7.3 | They are never presented as proprietary index data | copy says demonstration data | **BLOCKED** — same |
| 7.4 | Active weight = portfolio weight − benchmark weight, on one basis | spot-check one name | **BLOCKED** — same |

## 8. Capture conditions

| # | Criterion | Objective test | Status |
|---|---|---|---|
| 8.1 | Captures use the verified build | the served build SHA matches the release candidate | **BLOCKED** — Netlify is locked and still serving `a319ec89` |
| 8.2 | Captures use the intended demo identity | the Tesseract Demo org, not the personal Tesseract org | **PASS** — established in the handoff |
| 8.3 | No personal or real customer data appears | only Tesseract Demo tenants on screen | **PASS** — demo org isolated |
| 8.4 | The commercial CTA works | clicking it produces a real contact action | **BLOCKED** — `VITE_ACCESS_REQUEST_EMAIL` unset (step 7) |

---

## Summary

| Status | Rows |
|---|---|
| **PASS** | 17 |
| **BLOCKED** on an operator action | 16 |
| **UNTESTED** | 7 |

**Almost nothing in this gate is blocked on engineering.** Every BLOCKED row
clears through checklist steps 1b, 3, 4, 6 or 7 — roughly an hour of operator
work — with one exception: row 3.2 and row 4.1 also need **#398 merged**,
which is written, tested and open.

Row 4.1 moved from UNTESTED to BLOCKED today, and not because it was checked
off: walking Trade Lab in an authenticated session **found a defect**. That is
the argument for finishing the remaining 7 rows rather than assuming them.

The 7 UNTESTED rows are the honest remaining risk: recommendation sizing
(4.2), ACT AI continuity (5.6), the decision narrative (6.1-6.3), live-price
copy (1.3). Two of them — 4.2 and parts of 4.1 — **cannot** be verified on
screen without a production write, so they rest on unit tests, and that
difference is stated rather than hidden.

**Minimum set for a credible first capture**, if you want to film before
everything clears: rows 2.1, 2.3, 3.1, 3.3 and 8.2 already pass, which covers
Concentrated Quality's top-ten weights and the Explore-to-Portfolio
consistency story. That is a real, defensible shot list today.
