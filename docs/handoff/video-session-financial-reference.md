# Financial and state reference for the commercial recording session

Produced by the stabilization session, 2026-12-08, from read-only production
queries against project `wfcebeagznzgeuyysbnt`.

Read-only artifact. The stabilization session does not touch the video
repository. Everything here is a measurement, with the query basis stated, so
the recording session can verify a displayed figure against it rather than
trusting a screenshot.

---

## 1. RETRACTED. The pending Microsoft recommendation is real.

> **This section was wrong when first written on 2026-12-08 and is corrected
> in place the same day.** The claim below the rule was: *"there is no pending
> Microsoft recommendation; it does not exist."* The video session challenged
> it with a specific figure, and the video session was right.
>
> **The error:** I measured `trade_queue_items.stage` and
> `trade_idea_portfolios`, concluded from their emptiness that no
> recommendation existed, and **never queried `decision_requests`** — the
> table that actually holds decision requests. An absence in two tables I
> happened to look at is not an absence in the schema. This is the second time
> today a confident "it does not exist" came from not having looked in the
> right place.

### The record

`decision_requests` `88758ddc-423f-412c-9f8e-16090ae0384b`:

| field | value |
|---|---|
| `status` | **`pending`** |
| `requested_action` | `add` |
| `sizing_weight` | `4.599916245353168` |
| `sizing_mode` | `delta_weight` |
| portfolio | **Global Equity Core** `b7764e0d-add9-4a28-902b-5c91574213cc` |
| organization | `Tesseract Demo` `af5ca65e-e645-4ec9-8d78-f7ead9ec6832` |
| `reviewed_by` / `reviewed_at` / `accepted_trade_id` | all NULL |
| `trade_queue_item_id` | `8979ad55-2124-42e4-8c9e-cfecc61f4dda` |

The demo organization holds all four decision outcomes in that one portfolio,
which is a better filmed set than any single card:

| symbol | status | action | `sizing_weight` |
|---|---|---|---|
| AAPL | accepted | trim | 0.9000% |
| NVDA | rejected | add | 6.0799% |
| **MSFT** | **pending** | add | **4.5999%** |
| AMZN | deferred | buy | 2.9999% |

### 4.5999% is the TARGET weight, not the delta

The snapshot carries
`sizing_context = { inputValue: 1.5, proposalType: 'delta_weight', currentWeight: 3.0999162453531683 }`.
The analyst entered **+1.5pp**; `3.0999 + 1.5 = 4.5999`, and `sizing_weight`
stores the **resulting target**.

The column name misleads. `sizing_mode: 'delta_weight'` describes how the
figure was *entered*, not what it *is*. The UI is correct —
`DecisionInbox.tsx:1859` computes `delta = targetWeight - currentWeight`
itself — so the screen reads current 3.10%, target 4.60%, change **+1.50pp**.

**Do not say "a 4.6% increase" or "adding 4.6%".** It is a move from 3.10% to
4.60%. Where screen and script disagree, the screen is right.

### Where it can be filmed, and where it cannot

**Filmable — Trade Queue page, Decision Inbox panel.**
`getNeedsDecisionRequests` filters on `status in ('pending','under_review','needs_discussion')`
and `portfolio_id`. No stage filter. The pilot seed-visibility gate does not
hide it either: the snapshot carries no `pilot_seed` flag, so `isPilotSeedRow`
is false and `isOperationalAfterPilot` returns true whatever the graduation
state. Coverage is confirmed for the demo PM seat (`1823032c` is in
`portfolio_team` for Global Equity Core, and `user_is_portfolio_member`
agrees).

**NOT visible — Today / the decision engine.** See section 8. Film the
recommendation from the Trade Queue Decision Inbox. If the storyboard has it
surfacing on Today, that shot cannot be honestly captured right now.

**Do not change the record's stage to make it appear on Today.** That is
altering a decision artifact to produce footage.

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

---

## 8. Defect: Today never asks whether a decision is pending

Found while resolving section 1. Documented here rather than fixed, and
deliberately not fixed on a recording day.

**A pending `decision_requests` row is invisible on Today unless its
`trade_queue_items.stage` happens to be `'deciding'`.**

The gate is `src/engine/decisionEngine/evaluators/proposalAwaiting.ts:73`:

```
if (
  idea.stage !== 'deciding'
  || idea.decision_outcome != null
  ...
) continue
```

The decision request's own `status` is never consulted. `useDecisionEngine.ts:307`
does query `decision_requests` with
`status in ('pending','under_review','needs_discussion')`, but that result is
used **only to expand an already-`deciding` idea into one row per portfolio**
(`useDecisionEngine.ts:552`). It never creates a decision item of its own.

So the engine infers "a decision is awaiting the PM" from the *idea's* stage
rather than from the existence of a pending *request*. Two fields that can
disagree, and when they do, Today believes the wrong one.

**Reproduced with a real record.** MSFT request `88758ddc` is `pending` with
every other condition satisfied — `visibility_tier: 'active'`, created by the
PM, `origin_metadata: {}`, in a covered portfolio, not a pilot seed — and is
skipped solely because item `8979ad55` is at `deep_research`.

**Why it matters beyond the film.** A PM whose analyst submits a
recommendation against an idea that is not at `deciding` is never told on the
surface built to tell them. The request sits in the Decision Inbox, which they
reach only by navigating to the Trade Queue page for that portfolio. Nothing
is lost or corrupted; the prompt simply never appears.

**Not yet established:** how an idea comes to carry a pending request while
below `deciding`. Submission may be expected to advance the stage and may
have failed to here, in which case the defect is in the submission path and
`proposalAwaiting` is innocent. That determines whether the correct fix is to
drive the card off request status or to fix stage advancement, so it needs
answering before anyone writes the fix.

**Not in scope today:** no fix, and no change to the record's stage. Changing
`8979ad55` to `deciding` would make the card appear and would also be editing
a decision artifact to suit a camera.
