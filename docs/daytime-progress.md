# Daytime progress — F-013 pricing foundation and stabilization

Continues [`overnight-progress.md`](./overnight-progress.md). That document is
the record up to 2026-12-01 ~07:00; this one starts there and does not repeat it.

**Checkpoint 1 — 2026-12-01, written as the work landed.**

---

## 0. The three things worth reading first

### 0.1 `round_direction` is dead configuration, and an approval is not a ceiling

Found by the new lifecycle acceptance test. `applyLotRounding` opens with

```js
if (lot_size <= 1) return [Math.round(shares), false]
```

and `PILOT_ROUNDING.lot_size` is `1`. So `round_direction: 'toward_zero'` —
which the pilot config sets, and which the function's own docblock states as
the v3 spec — **is never read on any live call.** Sizing rounds to nearest.

Confirmed from both directions: the source short-circuits before reading the
setting, and the behaviour produces 247 shares where toward-zero gives 246.

The consequence is small per trade and the wrong *shape*: a target weight can
be **exceeded**. 40% becomes 40.043% — about $166 more AAPL than the approved
weight authorized. An approval reads as a ceiling; this makes it an estimate.

**Not corrected.** Changing it changes committed share counts on every trade,
which is a financial policy decision, not a bug fix. The test pins the actual
behaviour so the day it changes, it changes visibly. **Needs your decision.**

### 0.2 Netlify automatic publishing IS enabled

Verified, not assumed. Merge of #376 at 03:36:54Z produced deploy
`6b0e40d8` created 03:36:56 — two seconds later — with `manual_deploy: false`,
`context: production`, and `links.alias` pointing at the live primary URL.

So every merge to `main` publishes production within ~10 minutes. This governed
every merge decision below, and is why the pricing-consumer cutover is sitting
on PRs instead of in `main`.

### 0.3 F-020's deploy is queued and needs one tap

Run [46652169007](https://github.com/elockenvitz/Tesseract_v2/actions/runs/46652169007),
status `waiting`. The `production` GitHub environment requires `elockenvitz` as
a reviewer, so it will not proceed without you. **Nothing has been spent.**

---

## 1. Executive summary

The pricing authority went from *correct and inert* to *wired into the shared
valuation path*, and the first real financial defect the integration exposed was
found by the new acceptance test rather than by reading code.

Four PRs merged, three open, one migration proved against a real database
engine, and one dead configuration found.

| | |
|---|---|
| Merged today | #383, #382, #381, #380 |
| Open, deliberately | #384, #385 |
| Production migrations applied | **none** |
| Edge Functions deployed | **none** (one queued, awaiting your approval) |
| Paid AI spend | **$0.00** |
| Production data modified | **none** |

**Does the application now demonstrate coherent financial behaviour?**
Partly, and the honest answer has a boundary. The shared calculation paths now
agree with each other — proved by 46 cross-layer assertions on one fixture. But
`buildBook` has seven callers and only one is wired, nothing yet *shows* a user
that a valuation is partial, and the server-side RPCs have not been touched. A
user looking at the product right now sees the same screens as yesterday,
because the cutover is on PRs.

---

## 2. PR inventory

### Merged

| PR | Scope | Commit on main | Checks | Migration | Deploy |
|---|---|---|---|---|---|
| [#383](https://github.com/elockenvitz/Tesseract_v2/pull/383) | F-013 Phase A — the canonical authority + purpose policy | `e7a7eff8` | 5/5 | none | published (no behaviour change: zero importers) |
| [#382](https://github.com/elockenvitz/Tesseract_v2/pull/382) | F-017 Quick Thoughts discoverability | `c1d67271` | 5/5 | none | **published** |
| [#381](https://github.com/elockenvitz/Tesseract_v2/pull/381) | C-1 severe-stale commitment gate + constant consolidation | `59654491` | 5/5 | none | **published** |
| [#380](https://github.com/elockenvitz/Tesseract_v2/pull/380) | `price_history_cache` source allowlist | `a319ec89` | 5/5 | **written, NOT applied** | published (no frontend change) |

### Open — held back on purpose

| PR | Scope | Head | Checks | Why it is not merged |
|---|---|---|---|---|
| [#384](https://github.com/elockenvitz/Tesseract_v2/pull/384) | A3: `currentPriceFor` → the authority | `8aef8946` | **5/5 green** | Changes rendered decision outcomes. Auto-publish is on, so this is a pricing-consumer cutover and waits for a coordinated release. |
| [#385](https://github.com/elockenvitz/Tesseract_v2/pull/385) | Portfolio valuation at market + lifecycle acceptance test + dashboard verdict provenance + the incomplete-valuation badge | `c6fd4b14` | re-running | Same reason, larger surface: it changes every portfolio total and weight. |

#385 grew twice after its first push, both times inside its own subject
(valuing a book at the market, and the surfaces that read that valuation):

- `6ba2af83` — the dashboard verdict fix. Attempted first as a separate branch
  off `main`, which could not work: it depends on `buildBook`'s provenance
  fields, and those are #385's. The alternative was a stacked PR, which gets
  no CI in this repo, so it was cherry-picked onto #385 instead.
- `c6fd4b14` — the same, plus the incomplete-valuation badge.

**It is now at the size where it should stop growing.** Ten valuation call
sites across eight hooks remain unwired (§3), and adding them would make this
a large multi-part change rather than a reviewable one. They are listed, not
started.

---

## 3. Pricing consumer coverage

Concrete state per consumer. No percentages.

| Consumer | State | Evidence |
|---|---|---|
| `lib/outcomes/current-price` | **Fully integrated** (PR) | Rewritten as an adapter over `resolveCurrentPrice(…, 'valuation')`. No local ladder; 13 tests, 2 injections. |
| `lib/portfolio/holdings` → `buildBook` | **Fully integrated** (PR) | Resolves every non-cash line through the authority; reports origin, as-of, freshness, age, concern, `priced`. 20 tests, 2 injections. |
| `hooks/useDesktopPortfolio` → `useBook` | **Fully integrated** (PR) | Reads canonical closes in the same query as the holdings. |
| `hooks/useDecisionAccountability` | **Fully integrated** (PR) | Via the `currentPriceFor` adapter. |
| `hooks/useAssetWorkspace` | **Partial** | Calls `buildBook` and now receives provenance, but passes no marks → still values at carrying prices (labelled). |
| `hooks/useDesktopIdeas` | **Partial** | As above. |
| `hooks/useDesktopDecisions` | **Partial** | As above. |
| `hooks/useTodayEnrichment` | **Partial** | As above. |
| `hooks/lists/useListRowSignals` | **Partial** | As above, via `weightsByAsset`. |
| `components/tabs/AssetTab` | **Partial** | As above. |
| `lib/dashboard/portfolioIntelligence` → `classifyHolding` | **Fully integrated** (PR) | Values through `buildBook`, and **withholds a return-derived verdict** when the price is not a market observation. 14 tests, 2 injections. |
| `components/portfolio-v2/PortfolioWorkspace` | **Fully integrated** (PR) | Reads `valuationComplete` / `unpricedCount` and says what the total excludes. 5 tests, 1 injection. |
| `components/lists/ListRowCells` | **Legacy** | Own three-step ladder ending at `assets.current_price`. |
| `components/lists/ListRowExpansion` | **Legacy** | Own four-step ladder. |
| `components/mobile/*` (several) | **Legacy** | Read `asset.current_price` directly. |
| Server-side RPCs | **Not started** | No PL/pgSQL change today. |

**66 files reference `current_price`.** That is the real size of the remaining
surface, and it is why "partial" above is not hedging: the shared path is
converted, the leaf components are not.

---

## 4. Financial verification

Representative consistency, from the lifecycle acceptance test — one fixture
book, one set of prices, 46 assertions across the seams.

| Step | Figure | Consistency proved |
|---|---|---|
| 1 | Canonical price | All six purposes return 492.57 for NVDA while a 385.20 book mark is also offered |
| 2 | Asset price | Asset-header resolution === the book's position price |
| 3 | Position market value | `shares × canonical price`, superseded snapshot excluded |
| 4 | Portfolio total | Sum of those values, cash at par |
| 5 | Weight | Each weight === `marketValue / totalValue`, to 9 dp |
| 6 | Target proximity | Computed from the close, not the mark (+12.65% vs +45.4%) |
| 7–8 | Trade size | Shares × price === notional |
| 9 | Simulation impact | Total moves by exactly the traded notional; weights re-sum to 100 |
| 10 | Commitment | Fresh dated close admitted, `gated: false` |
| 11 | Stale prevention | 99-day AVB close **refused** even with `allowStaleBasis` |
| 12 | Execution | Confirmed 412.35 preserved, distinct from assumed 410.00 |
| 13 | History | Fixture rows byte-identical after two revaluations |
| 14 | Outcome | Decision quality (20.1%) and execution quality (0.57%) measured separately |

### Remaining contradictions

1. **The book sums to 100% while being incomplete.** 400 shares of SQ are
   unpriced, contribute 0, and the remaining lines divide a smaller total and
   sum to a confident 100%. `valuationComplete: false` now carries the truth —
   **but no component reads it**, so on screen a partial book still looks whole.
   This is the largest open contradiction and it is a UI change, not a
   calculation one.
2. **An approved weight can be exceeded** — §0.1.
3. **The server does not enforce any of this.** The commitment RPCs have their
   own policy in PL/pgSQL and no parity fixture exists. A direct RPC call
   bypassing the UI gate is *not* disproved.
4. **Six of seven `buildBook` callers still pass no marks**, so most surfaces
   still show carrying-value totals — now labelled, but unchanged in value.

---

## 5. Independent stabilization

| Item | State |
|---|---|
| **C-1** | **Merged** (`59654491`) and published. Constant consolidated onto the authority; `sizing-price` re-exports and holds no literal. |
| **F-003b** | **Not advanced today.** Still diagnosed only. The stuck MSFT record `c743234e-20a2-490a-a891-ce17f1846e5b` is untouched. |
| **F-017** | **Merged** (`c1d67271`) and published. Not yet verified in the running app. |
| **F-020** | **Fix merged since `cd8cbf47`; deploy QUEUED and awaiting your approval.** Production `ai-chat` v40 still lacks all six fix symbols. |

**F-020 incremental spend today: $0.00.** No model request was made. The full
$1 approved budget remains unspent, and the four live checks have not run
because the deploy they depend on has not happened.

### Why C-1 was safe to merge, measured

C-1 refuses severely stale sizing, and 91% of the book is marked more than 30
days ago — which looked like it would refuse acceptance across production. It
does not, and the reason is structural: `assessSizingPrice`'s `book_mark`
branch returns **before** the severe tier, as `usable: allowStaleBasis`,
`gated: true`, code `undated_book_mark`. The accept path sets
`allowStaleBasis: true`, so it gates and records rather than refusing.

The severe tier can therefore only fire on a *dated* close. Measured
read-only against production, of 149 held symbols:

| | |
|---|---|
| close within 10 days | **144** |
| close older than 30 days | **1** — AVB, 99 days |
| no close at all | **3** — ZOOM, SQ, CASH_USD |
| newest close in the table | 2026-11-30 |

So the gate can fire on at most **1 of 149**. `CASH_USD` is exempt by design.
**ZOOM and SQ are stale tickers, not provider failures** — the live symbols are
`ZM` and `XYZ`.

**Update: that is now 1 of 149, not 3.** The counts above were measured by the
recorded symbol, which is the same mistake the application was making. Both
`ZM` and `XYZ` have 323 closes current to 30 Nov, and production already
records the aliases, so both lines are priceable the moment the lookup
resolves the ticker. #385 does that.

---

## 6. Database migration verification

### #380 — proved against a real engine, not asserted

The isolated local cluster (PostgreSQL 17.11, port 5433) was restarted —
memory permitted at 3.6 GB free — and a replica of `price_history_cache` built
from production's exact column shape, nullability, defaults, PK and UNIQUE,
taken read-only from `information_schema` and `pg_constraint`.

| Run | Result |
|---|---|
| **Without** the constraint | 2 passed, 7 failed — **SUITE FAILED** |
| **With** the constraint | **9 passed, 0 failed — SUITE PASSED** |

The first run is the finding, not a formality: a **BYPASSRLS** role — which is
what `service_role` is, and `service_role` is the *sole* writer of this table —
inserted `eodhd_eod` rows into the globally readable cache with no error and no
audit trail. Assertion 3 reported `ACCEPTED -- LEAK`.

`ADD CONSTRAINT` validated clean against the seeded rows, which is the
forward-migration and existing-data evidence.

**Two assertions added**, because the migration's rationale rested on untested
claims:

- **8.** Refused with `ALTER TABLE … DISABLE TRIGGER ALL`. This is *why* it is
  a constraint and not a trigger, so it now has a test rather than a paragraph.
- **9.** A multi-row write is refused whole when one row is unauthorized. Bulk
  ingestion is how a provider's history would actually arrive.

Both confirmed to fail with the constraint dropped.

### Compatibility, re-checked

| | at writing | re-checked today |
|---|---|---|
| total rows | 48,104 | **51,142** |
| null source | 0 | 0 |
| non-`yahoo` source | 0 | 0 |
| distinct sources | 3 | 3 |

3,038 rows arrived between the two readings. The table is **actively written**,
so "every row complies" is a claim about a moving corpus — the migration header
now carries both readings and says to re-count immediately before applying.

Also added to the header: **locking** (`ACCESS EXCLUSIVE` + full validation
scan; seconds at 51k rows, but it blocks the nightly ingestion and every chart
read; `NOT VALID` deliberately *not* used because it leaves a window in which
an unauthorized row already exists) and **rollback** (`DROP CONSTRAINT`,
instant — but it does not un-write any restricted row stored while the
constraint was absent).

**The migration is NOT applied to production.** Posture confirmed with
`select current_setting('transaction_read_only')` → `on`. Never by attempting a
write.

---

## 7. EODHD readiness

**Not advanced today.** Priority 2, and the P0 pricing work consumed the day.
The state is as `overnight-progress.md` left it, with one thing learned that
changes the plan:

**ZOOM and SQ prove the symbol-mapping requirement is live, not theoretical.**
Two of 148 held securities cannot be priced because the stored ticker no longer
resolves. That is the same failure class EODHD symbol mapping has to handle
(exchange suffixes, renames, ambiguous tickers), and it is already costing
valuation completeness *today* with Yahoo as the only provider. The durable
symbol-mapping work therefore pays for itself before EODHD is activated at all.

Licensing dependencies L-1 and L-2 remain open and unchanged. No entitlement
was granted, no demo persona activated, no EODHD request made.

---

## 8. Production release sequence

Smallest coherent sequence. **Every step needs your approval**; they are grouped
so you can approve in two decisions rather than six.

### Approval A — F-020 (already authorized, just needs the tap)

1. Approve run [46652169007](https://github.com/elockenvitz/Tesseract_v2/actions/runs/46652169007).
2. Verify version ≥ 41, `entrypoint_path` still `/home/runner/work/…`, and the
   six fix symbols present.
3. Run the four live checks from
   [`f020-live-verification-sequence.md`](./f020-live-verification-sequence.md).
   Budget ≤ $1, of which **$0.00 is spent**.

Rollback: redeploy the previous SHA through the same workflow.

### Approval B — the pricing cutover

4. Merge **#384** (A3). Publishes automatically. Effect: decision outcomes for
   assets with no cached close change from a wrong number to "unavailable".
5. Merge **#385** (portfolio valuation). Publishes automatically. Effect: every
   portfolio total and weight on the desktop portfolio page moves from carrying
   values to market. On the fixture book that is a **+30%** change in total
   value — real books will move by their own amount.
6. Apply the **#380** migration, after re-running the compatibility count.

Rollback: revert the merges and republish; `DROP CONSTRAINT` for the migration.

**Do not do 4 and 5 separately without looking at a screen in between.** They
change the most-read numbers in the product, and nothing yet surfaces
`valuationComplete` or `priceConcern`, so a partially valued book will look
complete.

---

## 9. Commercial readiness

**The video session cannot resume yet.** One blocker, and it is the same one as
§4.1.

| Surface | State | Depends on |
|---|---|---|
| Asset header pricing | Corrected in PR | #384/#385 merged |
| Portfolio market values | Corrected in PR | #385 merged |
| Weights and concentration | Corrected in PR | #385 merged |
| Target proximity | Corrected in PR | #385 merged |
| Portfolio impact / Trade Lab | **Provisional** | Not yet wired to the authority |
| Recommendation sizing | **Provisional** | §0.1 rounding decision |
| Decision context | Corrected in PR | #384 merged |
| Execution records | Unchanged, correct | — |
| ACT AI multi-turn | **Blocked** | F-020 deploy |
| Quick Thoughts | **Published** | — ready to capture |

**Synthetic data is sufficient for every one of these.** None needs EODHD
activation: the canonical price comes from `price_history_cache`, which Yahoo
already populates for 144 of 149 held symbols within 10 days.

A full handoff is in
[`commercial-recapture-handoff.md`](./commercial-recapture-handoff.md).

---

## 10. Remaining work

### Genuine blockers

1. ~~**Nothing surfaces valuation incompleteness.**~~ **DONE** in `c6fd4b14`
   (on #385, not merged). The book header now reads "2 positions unpriced, not
   in this total" beside the market value, and the dashboard withholds a
   verdict no price supports. The gate was proved non-vacuous both ways:
   forcing the badge on reddened the never-shows case, and removing the two
   verdict guards reddened three tests, including `expected '+61% - consider
   adding' to match /not assessed/` on a position that had actually fallen 23%.
   **Still gated on #385 merging**, so it does not unblock capture until then.
   `priceConcern` remains unread by any component.
2. **F-020 deploy approval.** — *blocks ACT AI capture*
3. **The §0.1 rounding decision.** — *blocks claiming sizing is correct*
4. **Server-side enforcement is absent.** No parity fixture; a direct RPC call
   bypassing the UI gate is not disproved.
5. **Ten valuation call sites still pass no marks**, so most surfaces still
   value at carrying prices even after #385. Each needs a closes fetch in its
   own query, as `useDesktopPortfolio` and `PortfolioCommandCenter` now do:

   | File | Call |
   |---|---|
   | `components/tabs/AssetTab.tsx:2292` | `buildBook` |
   | `hooks/useAssetWorkspace.ts:468` | `buildBook` |
   | `hooks/useDesktopDecisions.ts:428` | `buildBook` |
   | `hooks/useDesktopIdeas.ts:160,167,543` | `weightsByAsset`, `buildBook`, `largestWeightByAsset` |
   | `hooks/useTodayEnrichment.ts:205,209` | `buildBook`, `weightsByAsset` |
   | `hooks/lists/useListRowSignals.ts:243,264` | `largestWeightByAsset`, `weightsByAsset` |
   | `hooks/useDesktopResearch.ts:204,313` | `largestWeightByAsset` |
   | `lib/theme-workspace/held-positions.ts:83` | `weightsByAsset` |

   The four `largestWeightByAsset` / `weightsByAsset` sites matter most: those
   are the concentration figures, and a concentration computed from carrying
   values misstates risk rather than just a value.

### Why no screen was inspected, concretely

This is the day's largest evidence gap, so it is worth being exact about the
cause rather than calling it "not done".

1. **The canonical dev server on :5190 serves a worktree without #385.**
   Probed directly: `curl localhost:5190/src/lib/portfolio/holdings.ts` returns
   a module with **0** occurrences of `valuationComplete`. Starting a second
   server is forbidden by the project's own rules, so the running app cannot
   show this change.
2. **Deploy previews are OFF by design, not broken.** Both #384 and #385 show
   a preview deploy in state `error`, message *"Canceled build due to no
   content change"*. That is `netlify.toml`'s `ignore =
   "node scripts/netlify-should-build.mjs"`: previews are **opt-in** via
   `[preview]` in a commit message, and `main` always builds. Deliberate, and
   documented at length in that script. Nothing is misconfigured.
3. **A preview would not have helped anyway.** A preview lives on
   `deploy-preview-385--tesseract2025.netlify.app`, a different origin from the
   live site, and the Supabase session is held in origin-scoped
   `localStorage`. The preview therefore opens logged out, and completing a
   login is not something I can or should do on your behalf.

So in-app verification of #385 needs you, and the cheapest route is simply to
merge it and look — or to push one commit carrying `[preview]` if you want to
see it before merging.

### Update, that evening: the surface WAS rendered and inspected

Two of the three blockers above were mine to remove, and both are gone. The
third still needs you, but it is now narrower than "no screen was inspected".

- **Blocker 1 is removed.** You authorised restarting the dev server I
  control, so :5190 now serves `_wt-f013seq`. The served modules contain
  `valuationComplete` and `fetchLatestClosesForAssets`.
- **The real surface was rendered, through the repo's own desktop harness**
  (`npm run harness:desktop`, `?surface=dashboard&lens=portfolio`), which
  mounts the actual `PortfolioWorkspace` inside the actual `DashboardShell`
  over fixtures. Read from the live DOM:

  > **2** positions unpriced, not in this total

  with the hover text *"Not included in the market value: 2 of 22 positions
  could not be priced. The weights shown are weights of the priced part of the
  book."* No `undefined`, no `NaN`, the market value still shown beside it.
  Recorded as `desktop-harness/probe-valuation.mjs`, and proven non-vacuous:
  pricing every line drops the badge and fails 7 of its checks.

- **The harness was itself broken, on `main`, and nothing noticed.** Three
  separate faults, each of which took down *every* harness surface rather than
  one:
  1. `main.tsx` statically imported `AssetWorkPane`, which no longer exists in
     `src/components/asset/work/`. A failed import in the entry module means
     every surface served HTTP 500.
  2. `stub-day.ts` lacked the `DAY_WINDOW_DAYS` export the real module gained
     — a `SyntaxError` at module evaluation.
  3. `stub-portfolio.ts` returned a bare array where `useActiveWeights` now
     returns a `{state, rows}` machine, so the lens threw
     `Cannot read properties of undefined (reading 'length')`.

  And the fixture book was a hand-rolled object cast `as unknown as Book`, so
  `valuationComplete` was `undefined` on it. Since the badge renders on
  `!book.valuationComplete`, the harness could only ever have shown the badge
  *broken*: measured by restoring that shape, it renders on a fully valued
  book, its label loses its number, and its tooltip reads *"undefined of 22
  positions could not be priced"*. The fixture is now built by the real
  `buildBook`. **The tool that exists so a surface cannot ship unlooked-at had
  itself been unviewable, and no CI job observes it.**

- **Blocker 3 stands and is yours.** :5190 renders the public landing page
  with a Sign in button: this Chrome profile has no Supabase session on that
  origin (checked by key presence only, no token value read). I will not sign
  in — your real password is out of bounds, and the local-dev credential
  exception does not apply because this local frontend authenticates against
  the **production** project `wfcebeagznzgeuyysbnt`. There is no e2e auth
  fixture in the repo to borrow. One sign-in from you unblocks the full
  authenticated pass, including the MSFT/AAPL/NVDA consistency check.

### Adjacent problems found, deliberately NOT fixed

- **`src/lib/portfolio/holdings-parity.test.ts` has a load-dependent timeout.**
  The case `never selects a derived column from holdings` globs and reads
  source files, and takes 2,635ms alone but 5,390ms under full-suite
  parallelism against vitest's default 5,000ms. Pre-existing (commit
  `65f70575`); it passes in CI, and it got closer to the edge today only
  because the suite gained test files. The fix is a `testTimeout` on that one
  case, which weakens no assertion — but it is unbundled work.
- ~~**`ZOOM` and `SQ` are stale tickers in production holdings.**~~
  **CORRECTED, and the correction removes an approval from your list.** This
  said the two lines were "permanently unpriceable" and that fixing them was
  production data mutation needing approval. Both parts were wrong. Production
  already records the aliases (`SQ` → `current_symbol = 'XYZ'`, `ZOOM` →
  `'ZM'`, both `lifecycle_status = 'renamed'`), the closes already exist (323
  rows each under `ZM` and `XYZ`, current to 30 Nov), and a resolver already
  existed (`pricingSymbolOf`). The real defect was that the valuation path
  looked closes up by the recorded symbol and never called the resolver.
  Fixed in #385; no production row is touched and no approval is needed.
- **`PortfolioCommandCenter.tsx` has 7 pre-existing eslint errors** (mostly
  `no-explicit-any`). 0 on lines this change added; the two `any`s the change
  did introduce were removed with a narrow `CommandCenterRow` type.

### Optional improvements, in value order

5. `priceConcern` is still unread. The badge reports the *count* of unpriced
   lines; the per-line sentence explaining why a given line is unpriced or
   stale exists and no component shows it.
   The highest-value remaining legacy consumer.
6. Six of seven `buildBook` callers still pass no marks.
7. Trade Lab (§6E) and recommendation sizing (§6F) unification.
8. F-003b simulation promotion integrity.
9. The three leaf ladders in `ListRowCells`, `ListRowExpansion`, mobile.
10. `MAX_REPO_ERRORS` can drop from 8567 to 8564 — held back because it
    conflicts with every open PR.

### Not blockers, documented and parked

- `price_history_cache` has no adjustment column, so every price resolves
  `adjustment: 'unknown'`.
- `assets.exchange` is the literal string `'Unknown'` corpus-wide, so no venue
  calendar can be selected and `session` resolves `'unknown'`.
- `execution_expected_by` has no writer (0 of 52).

---

## 11. Process notes

- **Resource discipline.** One background test suite or typecheck at a time.
  The isolated cluster was restarted only after checking free memory, and it is
  ~100 MB. I killed the postmaster once by stopping its wrapper shell —
  restarted immediately, no data lost, and it is a child-process trap worth
  remembering.
- **Every push ran the pre-push hook:** `guard:mcp-readonly PASS`.
- **Three of the acceptance test's own assertions failed on first run**, and all
  three were the test being wrong about the product rather than the reverse.
  That is the fixture earning its place.
- **Production was read, never written.** All production access was `select`,
  with read-only posture confirmed by reading
  `current_setting('transaction_read_only')`.
