# Financial and state reference for the commercial recording session

Produced by the stabilization session, 2026-12-08, from read-only production
queries against project `wfcebeagznzgeuyysbnt`.

Read-only artifact. The stabilization session does not touch the video
repository. Everything here is a measurement, with the query basis stated, so
the recording session can verify a displayed figure against it rather than
trusting a screenshot.

---

## 1. There is no pending Microsoft recommendation. Read this before R7.

The consolidated recapture plan and the day's mandate both describe "the
genuine pending MSFT recommendation". **It does not exist.** Measured in
`Tesseract Demo` (`af5ca65e-e645-4ec9-8d78-f7ead9ec6832`):

| symbol | `trade_queue_items.stage` | `trade_idea_portfolios` row |
|---|---|---|
| AMZN | `idea` | none |
| META | `discussing` | none |
| MSFT | **`deep_research`** | none |
| AAPL | `ready_to_recommend` | none |
| NVDA | `ready_to_recommend` | none |

All five were created 2026-11-29. `trade_idea_portfolios` holds **zero rows**
for this organization, so no recommendation has reached any portfolio for any
name. MSFT is two stages short of being recommendable.

This confirms the measurement already written into the working copy of
`scripts/capture-final.mjs` in the video repository. That comment is correct.

### What follows for R7

- A Microsoft recommendation cannot be filmed, because there is not one.
- Filming it would require seeding one, which is fabrication of a decision
  artifact and is not authorized.
- `AAPL` and `NVDA` are both genuinely `ready_to_recommend`. Either is an
  honest subject. NVDA is the one the rail shows first.
- The plan's step 4 fallback (keep the separate-simulation labels, film a
  clearly identified separate example) is the correct route, and the reason to
  take it is *"no Microsoft recommendation exists"*, not *"the Microsoft
  simulation showed no movement"*. Those are different findings and the ledger
  should say which one applies.
- `--subject` being mandatory, with no `.first()` fallback, is the right
  design. Keep it.

---

## 2. Global Equity Core verified baseline

`b7764e0d-add9-4a28-902b-5c91574213cc`. **R6 and R7 must both use this book.**

### Aggregation warning, which bit me first

`portfolio_holdings` is **dated**: this portfolio holds 118 rows across two
snapshot dates, 59 per date. Summing the table without a date filter yields
$500,003,108.90, which is two books added together, and halves every weight.
Any figure quoted from an unfiltered sum is wrong. This is the
"portfolio holdings collapse" defect class in `CLAUDE.md`.

### Book, as of 2026-11-30 (latest snapshot)

| | |
|---|---|
| Positions | 59 (incl. `CASH_USD`) |
| Book value | **$250,001,554.45** |
| Snapshot dates present | 2026-11-29 and 2026-11-30 |
| Book value on 2026-11-29 | $250,001,554.45 (identical) |

### The two snapshots differ in exactly two offsetting rows

| symbol | 11-29 | 11-30 | delta |
|---|---|---|---|
| AAPL | 21,701 sh | 8,138 sh | −13,563 sh @ 276.49 = −$3,750,033.87 |
| CASH_USD | 5,000,031.0890 | 8,750,064.9590 | +$3,750,033.87 |

Exactly offsetting, to the cent. This is a coherent recorded sale of AAPL into
cash, not corruption, and it is genuine two-day history that films well.

### Top positions, 2026-11-30, weights against $250,001,554.45

| symbol | shares | price | value | weight |
|---|---|---|---|---|
| NVDA | 57,111 | 178.60 | $10,200,024.60 | 4.080% |
| BRK.B | 20,761 | 425.80 | $8,840,033.80 | 3.536% |
| CASH_USD | 8,750,064.959 | 1.00 | $8,750,064.96 | 3.500% |
| ORCL | 36,423 | 214.70 | $7,820,018.10 | 3.128% |
| MSFT | 20,119 | 385.20 | $7,749,838.80 | 3.100% |
| JNJ | 46,059 | 162.40 | $7,479,981.60 | 2.992% |
| XOM | 60,355 | 118.30 | $7,139,996.50 | 2.856% |
| PG | 42,848 | 158.70 | $6,799,977.60 | 2.720% |
| ABBV | 29,755 | 217.11 | $6,460,108.05 | 2.584% |
| HD | 16,473 | 392.15 | $6,459,886.95 | 2.584% |
| CVX | 40,290 | 151.90 | $6,120,051.00 | 2.448% |
| WMT | 66,922 | 91.45 | $6,120,016.90 | 2.448% |

If a filmed screen shows NVDA at **2.040%** rather than 4.080%, the surface
has summed both snapshot dates. That is a reportable product defect, not a
filming problem. Same tell for any weight at exactly half the table above.

### The corrected split rows are present and correct

| symbol | shares | price | value | weight |
|---|---|---|---|---|
| BKNG | 13,650 | 199.40 | $2,721,810.00 | 1.089% |
| NOW | 12,630 | 188.46 | $2,380,249.80 | 0.952% |

Both carry the post-split basis from release `20261207230000`, on both
snapshot dates. `cost` equals `price` on both.

---

## 3. Valuation basis, stated precisely

Every `portfolio_holdings.price` above is a **carrying mark** recorded on the
row's `date`, not a live quote. `cost` equals `price` for these seeded rows, so
unrealized P&L opens at zero by construction. That is a property of the demo
seed, not a market observation.

Do not label any of these figures "market value" or "current price" on screen
unless the surface itself resolved a close through the price authority. The
distinction the films must respect:

| term | what it means here |
|---|---|
| Historical acquisition cost | not represented; `cost` is a synthetic basis |
| Carrying price | `portfolio_holdings.price`, dated by `date` |
| Snapshot valuation | shares x carrying price at a given `date` |
| Latest market observation | `price_history_cache.close`, a different number |
| Currency | `price_history_cache.currency` is NULL on all rows; unknown, not USD-confirmed |

---

## 4. Concentrated Quality

`5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5`. 11 holdings, $250,000,495.26 summed
across its snapshot dates, marks 2026-11-29 only. Verify per date before
quoting, for the reason in section 2.

---

## 5. The recording environment is serving an unreviewed branch

Measured 2026-12-08: the Vite dev server on port 5190 is
`C:\dev\Tesseract_v2\node_modules\vite\bin\vite.js --port 5190 --strictPort`,
PID 15344, and that working tree was on branch
`fix/live-csv-upload-report`, not `main`.

**Assessment: low practical risk, but not zero.** That branch's entire diff
against main is confined to `useHoldingsUpload.ts`,
`holdings-ingest-contract.ts`, their tests and one audit document. The changed
code executes only when a CSV is actually uploaded, so no filmed surface
renders differently. No capture already taken is invalidated by it.

The stabilization session did not switch the branch, because a capture was
running (`scripts/capture-pm.mjs`, PID 21856) and changing it mid-sequence
would hot-reload the application under the recorder.

**Action for whoever owns 5190:** once the capture sequence is idle, put that
tree on `main` so captures record reviewed code. PR #426 carries the diff
above, so after it merges `main` and that branch are equivalent in substance.

---

## 6. Deployment state, as distinct from merged state

| layer | state |
|---|---|
| `main` | contains PR #425; #426 open with five green checks |
| Published frontend | deploy `6b170fd2dc245491eac832c3`, commit `1dc7d8e5`, **locked** |
| Built, ready, unpublished | `6b1775263f5f217abe1dde39`, from the #425 merge |
| ACT AI (`ai-chat`) | **v44**, ACTIVE, `verify_jwt: true` |
| `market-news` | v23 |
| `seed-pilot-data` | v20 |

The live site predates #425. A film that shows onboarding or CSV-upload
behaviour is showing the published build, which does not contain those
corrections. The dev server on 5190 is a different thing again, per section 5.

`VITE_ACCESS_REQUEST_EMAIL` is unset, so every access-request CTA in the
published bundle has an empty `mailto:` destination (4 occurrences). Do not
film a CTA click as though it works.

---

## 7. What commercial footage does not establish

Stated because the mandate asks that recording not be read as proving
unrelated readiness:

- It does not establish tenant isolation.
- It does not establish market-data licensing or entitlement.
- It does not establish that confidential customer data can be onboarded.
- A successful UI interaction does not establish the security of the path
  behind it.

Runtime acceptance evidence collected during recording is genuine evidence for
the specific rows it covers in `docs/audit/pilot-acceptance-gate.md`, and for
nothing wider.
