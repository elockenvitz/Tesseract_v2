# Commercial recapture handoff

For the separate video production session. Written 2026-12-01.

**Nothing in this document modifies a commercial video or performs a capture.**
It states which application surfaces changed, which are trustworthy to film,
which are not yet, and what each one depends on.

---

## 1. The one-line answer

**Do not resume capture yet.** Three blockers, in order of how much they would
cost you if you filmed around them:

1. ~~**A partially valued portfolio still looks complete on screen.**~~
   **Fixed, on #385, not yet merged.** The book header now reads
   "2 positions unpriced, not in this total" beside the market value, and the
   dashboard no longer puts a drawdown or "consider adding" badge on a
   position it cannot price. This stops being a blocker the moment #385
   merges, which folds it into blocker 3.
2. **ACT AI's multi-turn fix is merged but not deployed.** A tool-using
   conversation still dies with a provider error on the second turn.
3. **The pricing cutover is on PRs (#384, #385), not in production.** Every
   priced surface you film today shows carrying values, not market prices.

Blockers 2 and 3 are each one approval away. Blocker 1 is a UI change nobody
has made yet.

---

## 2. What changed, and whether you can trust it

"Corrected" below means the calculation is fixed and proved by tests.
**It does not mean it is live** — see the Depends-on column.

| Surface | State | Depends on |
|---|---|---|
| **Asset header pricing** | Corrected | #384/#385 merged + published |
| **Valuation framework** | Corrected | #385 merged + published |
| **Target proximity** | Corrected | #385 merged + published |
| **Portfolio market values** | Corrected | #385 merged + published |
| **Weights and concentration** | Corrected | #385 merged + published |
| **Portfolio impact calculations** | **Provisional** | Trade Lab is not wired to the authority yet |
| **Trade Lab simulation** | **Provisional** | same |
| **Recommendation sizing** | **Provisional** | the rounding decision below |
| **Decision context** | Corrected | #384 merged + published |
| **Execution records** | Unchanged, and correct | nothing — safe to film now |
| **ACT AI multi-turn** | **Blocked** | F-020 deploy approval |
| **Quick Thoughts** | **Published and live** | nothing — safe to film now |

### Safe to film today, with no further action

- **Quick Thoughts.** F-017 is merged and published. An author can now retrieve
  their own eligible thoughts through the Thoughts lens.
- **Execution records.** Never had a pricing defect: a recorded execution price
  is immutable and is not re-resolved.

### Will change if you film it today and we merge tomorrow

Everything in the "Corrected" rows. The numbers on screen will move — on the
test fixture the portfolio total moves **+30%** when it switches from carrying
values to market prices. Real books will move by their own amount, in their own
direction. **A capture made before the cutover will not match a capture made
after it**, so these have to be filmed on one side of it or the other.

---

## 3. The one that will bite: incomplete valuation looks complete

This is the reason not to film portfolio surfaces yet, and it is subtle.

A position the system cannot price contributes **0** to its own market value
and **0** to the portfolio total. The remaining positions then divide a smaller
total between them and their weights **sum to exactly 100%**.

So a book that is 95% valued renders as a complete, confident portfolio. The
arithmetic is right. The *claim* — "this is the whole book" — is wrong, and
nothing on screen withdraws it.

Measured on production right now, of 149 held symbols:

| | |
|---|---|
| priced, close within 10 days | 144 |
| close 99 days old | 1 — **AVB** |
| no close at all | 3 — **ZOOM**, **SQ**, `CASH_USD` |

`CASH_USD` is correctly exempt — a dollar is worth a dollar. **ZOOM and SQ are
stale tickers**: the live symbols are `ZM` and `XYZ`.

**Update: "cannot be valued" was wrong — "were not being valued" is right.**
The table above was measured by the recorded symbol, which is the same mistake
the application was making. `ZM` and `XYZ` each hold 323 closes current to
30 Nov, and production already records the aliases, so both lines price
correctly once the lookup resolves the ticker. #385 does that; the
under-reporting was real, but it was a code defect, not missing data.

`Book.valuationComplete`, `unpricedCount` and `unpricedAssetIds` carry this,
and `Position.priceConcern` carries a sentence per line.

**The book header now reads them** (commit `c6fd4b14`, on #385). Beside the
market value it says "2 positions unpriced, not in this total", with the
breakdown on hover. The total is still shown, because the priced part of the
book is real information; what changed is that the number no longer implies it
covers everything. `priceConcern` is still unread, so the badge gives you the
count but not the per-line reason.

The dashboard changed in the same commit, and it was the worse of the two: it
had been putting "-23% drawdown" and "+61% consider adding" badges on
positions using a carrying value. On the test fixture the same position reads
+61% from the mark and -23% from the market, opposite signs, and the old code
recommended adding to it. Those verdicts are now withheld when the price is
not a market observation.

**If you want to film portfolios before #385 merges:** pick a book that holds
none of AVB, ZOOM or SQ. Then every line prices from a close under 10 days old
and the total is complete. That is a real option, not a workaround — most books
qualify, and it remains the safest choice even after the badge ships, because
a badge on screen is still something you have to explain on camera.

---

## 4. Does anything need EODHD?

**No. Every surface above can be captured with synthetic data and the existing
Yahoo-populated cache.**

The canonical price comes from `price_history_cache`, which Yahoo already fills
for 144 of 149 held symbols within 10 days. EODHD activation is *not* a
dependency for any commercial capture, and it remains blocked on licensing
anyway. Do not wait for it.

---

## 5. Preserve the historical investment stories

The Apple, Microsoft and Nvidia narratives stay as they are. Specifically:

- **A recorded execution price is never re-resolved.** What was paid is what
  was paid. The lifecycle test asserts this directly: a confirmed execution of
  412.35 stays 412.35 while NVDA trades at 492.57.
- **An outcome is measured against the price on the decision day**, not
  today's. Substituting the current price is look-ahead bias and would make
  past decisions look better or worse than they were.
- **Decision quality and execution quality are separate figures.** On the test
  fixture: 20.1% of market movement since the decision, and 0.57% of execution
  cost. They are facts about different people's work and must not be merged
  into one number.
- **Analyst-authored targets are not touched when the market moves.** A target
  is a judgment with an author and a date.

**Nothing was rewritten to make the commercial more persuasive, and nothing
should be.** The AAPL mark of 228.50 against a 332.89 close is a real defect in
the fixture because it was a real defect in production; it is preserved as
evidence, not edited away.

---

## 6. The rounding decision, which affects what you can claim

`round_direction: 'toward_zero'` is configured and never applied —
`applyLotRounding` short-circuits on `lot_size <= 1` and rounds to nearest. The
effect is that an approved target weight can be slightly **exceeded**: 40%
becomes 40.043%, about $166 of extra AAPL.

It is small. It matters here only because a commercial that says the system
holds you to an approved weight would be overstating it by a hair. Either the
claim is softened or the rounding is changed — **a decision, not a bug fix**,
because changing it changes committed share counts on every trade.

---

## 7. Exact sequence to unblock a full capture

1. **Approve the F-020 deploy** — run
   [46652169007](https://github.com/elockenvitz/Tesseract_v2/actions/runs/46652169007),
   currently `waiting`. Then run the four live checks (≤ $1, $0 spent so far).
   → unblocks **ACT AI multi-turn**.
2. **Decide the rounding question** (§6). → unblocks what you may *claim* about
   **recommendation sizing**.
3. ~~**Surface valuation incompleteness.**~~ Done in `c6fd4b14`, on #385.
4. **Merge #384 and #385, then look at a screen before filming.**
   → makes the corrected surfaces live, including step 3.
5. Wire Trade Lab to the authority. → unblocks **portfolio impact** and
   **Trade Lab simulation**.

Steps 1 and 2 are yours. Step 4 is one approval, and it now carries step 3
with it. Step 5 is the largest remaining piece of engineering.

Note on ZOOM and SQ — **this entry was wrong, and the correction matters
because it removes a decision from your list.** It said correcting the
holdings rows was production data mutation needing your approval. It is not,
because nothing needs correcting:

- Production ALREADY records the aliases. `assets` holds `SQ` with
  `current_symbol = 'XYZ'` and `ZOOM` with `current_symbol = 'ZM'`, both at
  `lifecycle_status = 'renamed'`.
- The closes already exist. 323 rows each under `ZM` and `XYZ`, current to
  30 Nov.
- A resolver already existed too: `pricingSymbolOf` in
  `src/lib/market-data/identity.ts`.

The defect was narrower than reported: the valuation path looked closes up by
the RECORDED symbol and never called the resolver, so two fully priceable
positions were reported unpriceable. Fixed in #385 by
`fetchLatestClosesForAssets`, which resolves each row to its traded ticker
before the lookup and keys the result back under both. No production row is
touched, no approval is needed, and the original tickers stay as recorded.

---

## 8. What this handoff does not claim

Individual screens looking correct is not commercial readiness, and I have not
inspected any rendered screen today — every statement above rests on tests and
on read-only production queries, not on looking at the app.

The narrative also has to hold *across* the sequence: an asset header price, the
portfolio weight derived from it, the trade sized against it and the outcome
measured from it must agree **on camera, in order**. The lifecycle acceptance
test proves the calculation paths agree given one set of inputs. It does not
prove the *screens* agree, because no screen was opened.

**That walkthrough — one book, one instrument, header to outcome, eyes on each
screen — has not been done and should be the last gate before capture.**

It needs you rather than me, for three stacked reasons: the dev server on
:5190 serves a worktree without #385 (verified by probing the served module),
a second server is against the project rules, deploy previews are opt-in via
`[preview]` in a commit message so neither #384 nor #385 has one, and a
preview is a different origin from the live site so it would open logged out.

The cheapest route is to merge #384 and #385 and then walk the sequence on the
live site.

---

## 9. Update, 2026-12-02 (overnight release closure)

Incremental. Nothing above is deleted; where a claim has changed it is
corrected here by name.

### Correction to section 8's closing paragraph

Section 8 says the walkthrough "needs you rather than me" partly because "the
dev server on :5190 serves a worktree without #385". **That is no longer the
case.** The canonical :5190 server now serves `C:/dev/_wt-ci-integrity`,
verified by fetching `/src/lib/holdings/portfolio-context.ts` from it and
finding tonight's edit in the served module. An authenticated walkthrough from
:5190 is therefore possible without a second server and without a deploy
preview, and part of one was done tonight (below).

### Surfaces verified in an authenticated session tonight

| Surface | Commit verified | Demo identity | Portfolio | Pricing basis | Readiness |
|---|---|---|---|---|---|
| Explore feed, crowding card | `c361ea8d` via :5190 HMR | Tesseract Demo, Eric Lockenvitz | Concentrated Quality | **market**, stored closes | **Ready** once step 4 of the morning checklist runs |
| Portfolio lens, position weights | same | same | same | **market**, stored closes | **Ready** once step 4 runs |

Rendered figures, read off the screen in one session:

| Position | Explore feed | Portfolio lens | Production market basis |
|---|---|---|---|
| BRK.B | Max **12.6%** | **12.6%** | 12.61% |
| V | — | **14.4%** | 14.37% |
| LIN | — | **9.8%** | 9.82% |

Before this change the Explore feed reported BRK.B at **10.00%**, the
carrying-basis weight. The two surfaces now agree with each other and with the
canonical basis.

Security posture for both: unchanged. No new table, view, RPC or policy; the
added reads are `assets` columns already on the same policy path and
`price_history_cache`, which is global reference data by design.

### Surfaces NOT verified, and therefore not labelled ready

Unchanged from section 2 unless listed above. Specifically still unverified in
an authenticated session: the MSFT, AAPL and NVDA asset workspaces, target
proximity, Trade Lab, recommendation sizing, simulation promotion, and Quick
Thoughts beyond its existing "published and live" status.

### New blocker for the ACT AI capture

**Do not film ACT AI answering a portfolio weight question.** Asked for the
three largest positions in Concentrated Quality, production ACT AI answers
`MSFT 14.5%, COST 12.5%, V 11.5%` from carrying prices while the Portfolio
page shows `MSFT 16.74%, V 14.37%, COST 13.80%`. It names **COST** second when
**V** is second, so the assistant and the portfolio page contradict each other
on camera about which position is the firm's second-largest.

Fixed in PR #393. **Not deployed:** production still runs ai-chat v41. This
needs an Edge Function deploy, which is step 6 of
`docs/release/morning-action-checklist.md`.

Also on camera, cosmetic but visible: the ACT AI composer footer reads
"Claude Sonnet 4.6" while the configured and actually-used model is
`claude-sonnet-5-5`.

### The gate that still governs every row above

`supabase/manual/01-demo-split-basis.sql` has **not** been applied. Until it
is, NOW and BKNG remain at roughly a fifth and a twenty-fifth of their
intended size on **both** surfaces, because their share counts are pre-split
while the price cache is split-adjusted. PR #391 makes the two surfaces agree;
it does not make them right. **Agreement is not correctness, and these two
names should not be filmed before that script runs.**

---

## 10. Update, 2026-12-02 12:45 UTC — canonical location, and shot readiness

### Where this file lives now

| | |
|---|---|
| **Path** | `docs/commercial-recapture-handoff.md` |
| **Branch** | `main` (this update moves it there) |
| **Previously** | `docs/overnight-progress` at `5543e983`, which is pushed but is a side branch |

It is on `main` so you can read it from a clean checkout or straight from
GitHub, with no dependency on a worktree or an unmerged branch.

### Release candidate

**`662cfb1e` on `main`.** Seven PRs merged this morning: #390, #389, #391,
#392, #393, #388, #395. All five required checks passed on each, and no two
touched the same file.

**Production is running none of it.** Netlify auto-publish is locked (verified:
the published deploy is still `a319ec89` while `main` had already moved past
it), no workflow applies migrations on push, and `deploy-edge-function.yml` is
`workflow_dispatch` only. So the code is integrated and **not** live.

### Shot readiness, by the four classifications

**Pricing basis for every row below:** latest stored close per symbol from
`price_history_cache` (`yahoo_chart_v8` / `_edge`), which is **split-adjusted**
— confirmed from 325 NOW rows spanning the 2025-12-17 5-for-1 with a maximum
close of 192.23 and nothing near 940. Cash is held at par. **Measured
read-only against production at 2026-12-02 12:32 UTC.**

#### 1 — Ready for capture

| Surface | Demo identity / portfolio | Verified financial fields | Evidence |
|---|---|---|---|
| Portfolio weights, **top 10 only** | Tesseract Demo / Concentrated Quality | MSFT 16.74, V 14.37, COST 13.80, BRK.B 12.61, LIN 9.82, SPGI 9.07, MA 7.63, ACN 6.61, ISRG 5.90, CASH_USD 2.81 | Computed from production read-only; matches the authenticated Portfolio lens |
| Explore ↔ Portfolio agreement | Tesseract Demo / Concentrated Quality | BRK.B 12.6% on both surfaces | Walked in an authenticated session on :5190 after #391 |
| Pricing completeness | Both demo portfolios | Concentrated Quality **11/11** priced, Global Equity Core **59/59** priced, zero unpriced | Production read-only count |

Why top-10 only: the eleventh row is NOW at **0.63%**, which reads as a
rounding stub rather than a position. See class 2.

#### 2 — Ready after the approved production data correction

| Surface | What is wrong now | After `01-demo-split-basis.sql` | Blocker |
|---|---|---|---|
| Concentrated Quality **full** holdings list | NOW shows **0.63%** | NOW shows **3.07%** | Script 01, checklist step 4 |
| Concentrated Quality NOW position detail | 18,572 sh @ 942.30 against a 90.58 close | 92,860 sh @ 188.46 | Script 01 |
| Global Equity Core NOW / BKNG detail | NOW 0.078%, BKNG 0.028% | NOW 0.387%, BKNG 0.697% | Script 01 |
| Rounding behaviour on camera | demo portfolios not on `toward_zero` | configured rounding | Script 02 |
| Benchmark-relative analytics | no benchmark rows for the demo books | synthetic, labelled benchmarks | Script 04 |

**Global Equity Core is filmable either way.** NOW and BKNG are under 0.7% of
a $292M book before *and* after, so a viewer cannot see the difference.
Concentrated Quality is the only portfolio where the correction is visible.

The correction preserves economic carrying value exactly, so **no other
weight in the book moves by more than ~0.4 points**: 92,860 × 188.46 =
17,500,395.60, which is 18,572 × 942.30 to the cent.

#### 3 — Ready after deployment or implementation

| Surface | State | What activates it |
|---|---|---|
| **ACT AI financial context** | #393 merged; production runs **ai-chat v41**, which still answers on the carrying basis and names COST second when V is second | Edge deploy, checklist step 6 |
| ACT AI "rephrase" message on an answered question | fixed in #393, not deployed | Same deploy |
| Simulation promotion refusing unresolved sizing | #388 merged; its trigger migration `20261202090000` is **not applied** | Checklist step 3 |
| Commercial CTAs on the landing page | inert | `VITE_ACCESS_REQUEST_EMAIL` + a frontend publish, steps 6-7 |

**Do not film ACT AI quoting portfolio weights until after the deploy.** It
is the one surface where the product currently contradicts itself on camera.

#### 4 — Blocked by authorization or licensing

| Surface | Blocker |
|---|---|
| Any price presented as live or real-time | Yahoo data is a stored daily close, not a licensed live feed. Film it as a stored close. |
| Anything requiring EODHD-sourced prices | Single-seat subscription; no EODHD rows exist in the cache and none may be written there |

**Nothing the four films need falls in class 4.** Section 4 above already
established that no shot requires EODHD.

### Not verified, so not claimed

These were not individually walked in an authenticated session, and no
readiness class is asserted for them: MSFT / AAPL / NVDA asset workspaces,
target proximity, Trade Lab impact, recommendation sizing, simulation
promotion, Quick Thoughts discoverability, decision history and outcomes,
multi-turn ACT AI continuity.

Treat each as unverified rather than broken. Several are very likely fine; the
point is that nobody has looked, and a harness pass is not an authenticated
application pass.

---

## 11. Update, 2026-12-02 late — the integrated release candidate

**Supersedes section 10's release-candidate line.** Everything below was
measured today, not estimated.

### The release candidate

| | |
|---|---|
| Candidate | `main` after **#401** merges |
| Merged today | #388, #390, #391, #392, #393, #394, #395, #397, **#398**, #399, #400 |
| Open and green on all five required checks | **#401** |
| Full suite on the candidate | **889 files, 16,001 tests, 0 failures** (`--project unit-node` 504 files / 9,404 tests; `--project unit` 385 files / 6,597 tests) |
| Published | **nothing.** Netlify is still locked, serving `a319ec89` from 2026-12-01 |

**The eleven merges published nothing.** The lock was re-verified after them:
`"locked": true`, live deploy unchanged. So no fix from today is on screen
yet, and the whole capture plan depends on step 6a of
`docs/release/RELEASE-EXECUTION-PACKET.md`.

### #398 status — Trade Lab price basis

**Merged. Not deployed. And it does not retroactively fix anything.**

#398 put the Trade Lab simulation baseline on the canonical market basis. It
was a fifth independent valuation: the holdings table showed `MSFT 14.50%`
beside `Sim $ $44,744,114`, which is 94,107 x 475.46 — a carrying weight next
to a market dollar figure in the same row.

**The part that affects filming:** `baseline_holdings` is **persisted** into
the `simulations` row. Deploying #398 does **not** correct a baseline that was
already written. Measured across production:

| | |
|---|---|
| Simulations holding a baseline | **31** |
| More than 90% of rows priced off the latest close | **27** |
| …of which trade-free drafts, safely recreatable | **17** |
| …drafts with trades, do not reprice | **9** |
| …completed, never touch | **1**, 2025-11-26 |
| Baselines with an inflated position count | **0** |

**Correction to this table.** It previously read "20 on the carrying basis".
That came from a query testing a `cost` key, and `baseline_holdings` has no
`cost` key: its rows carry `as_of, asset_id, company_name, price, sector,
shares, symbol, value, weight`. The test measured nothing. The figures above
compare each row's `price` against the latest `price_history_cache` close.

So: **every Trade Lab capture must use a simulation created after #398
deploys.** No existing simulation is safe to film, including the stray
`Workbench` row I created at 12:59 UTC (`83d5e518-f61a-49fe-a46d-db757a2ea2ee`),
whose remediation is step 2 of the execution packet.

### A seventh defect, found by the consistency test and fixed in #401

Recommendation sizing computed a weight as carrying-price ÷ market-total —
two bases inside one division. On Concentrated Quality it reported MSFT at
**19.33%** against a book holding **23.87%**, and converted a target weight
into shares at **385.20** instead of **475.46**: roughly **23% too many
shares** on a real approval. This is the approval path, so it is a financial
defect rather than a display one.

Fixed in #401, which also adds the cross-surface agreement test and a
structural guard that fails when a new unregistered valuation engine appears.

### Surfaces to keep off camera, and when each clears

**Updated: #403 corrects the first two.** They are no longer registered gaps;
the exception count went from 6 to 0. They stay off camera only until the
frontend is published, because nothing is deployed yet.

| Keep off camera | Why | Clears at |
|---|---|---|
| The desktop Portfolio tab's **Overview / Positions / Performance** | weights computed inline from `parseFloat(h.price)` over a carrying total from `PortfolioTab.tsx:360` | **step 6a** |
| **Add / Detail / Quick** trade-idea capture | same carrying basis, plus two marks that could become quantities: an unheld asset sized off an unordered `portfolio_holdings.price`, and a pair leg sized off undated `assets.current_price` | **step 6a** |
| **Any pre-existing simulation** | carrying-basis baseline, **persisted** — the code fix does not reach it | **step 6a + a NEW simulation** |
| **Any seeded pilot org book** | 12 of 35 template symbols mis-sized by >=2x in both directions | step 5e, undecided |

After step 6 only the last two remain, and both are data rather than code.

**A correction to the "23%" figure above.** That belongs to #401's defect —
sizing dividing a carrying numerator by a **market** denominator. The six
surfaces in this table were carrying on *both* halves, which is internally
consistent, so their error is the dispersion between one holding's move and the
book's, not the price gap. Measured: on a fixture where every symbol rose
17-35% the weight error is **0.101 points** and the share error **0.4%**; on a
fixture matching production, where most seeded rows have not moved at all, the
weight error exceeds **1 point** and the share error **5%**. Do not quote 23%
for these.

The Explore / Research surfaces, the Portfolio **lens**, the asset workspace
and the decision narrative are unaffected by all of it and remain the strongest
material.

### Capture availability, by production operation

| After this packet step | Captures unlocked |
|---|---|
| **5d script 01** | anything showing NOW or BKNG. **Film nothing financial before this** — they appear at ~1/5 and ~1/25 of intended size today |
| **5d script 04** | benchmark and active-weight surfaces, labelled synthetic |
| **6a** frontend publish | Portfolio-lens weights on the market basis, Explore↔Portfolio agreement, and Trade Lab **once a fresh simulation exists** |
| **6b** `ai-chat` deploy | ACT AI financial answers and correct ranking. Production still runs v41, which answers `MSFT 14.5, COST 12.5, V 11.5` and names COST second when V is second |
| **7** CTA address | the landing page and all ten commercial docs, inert until `VITE_ACCESS_REQUEST_EMAIL` is set |

### Filmable today, before any production change

Concentrated Quality's priced completeness (11/11; Global Equity Core 59/59),
the Explore-to-Portfolio consistency story, cash held at par, and the
batch-atomicity guarantee. A real shot list exists now — it must simply avoid
NOW, BKNG, Trade Lab, ACT AI financial answers and the four surfaces above.

### One navigation fact for the scripts

There is no `/asset/:symbol` route and no `/trade-lab` route. `src/App.tsx`
routes `/login`, `/signup`, `/reset-password`, `/update-password`,
`/auth/sso/callback`, `/invite/:token`, `/legal`, `/legal/:documentId`,
`/setup`, `/ops/*`, then `/*` — which catches everything else and renders the
dashboard feed. `/asset/AAPL` silently shows the **dashboard**. Every
navigation must be shown as clicks, and there is no link to send a colleague
for an asset or an idea.

### How the remaining verification must be done

Not in a personal Chrome session. That was my error today, and it is also how
the stray `simulations` row came to be written. Use a dedicated demo login in
**Tesseract Demo** (`af5ca65e-e645-4ec9-8d78-f7ead9ec6832`), never the
personal **Tesseract** org (`4b4713e8-d5da-4dc9-a465-c06a71248a12`).

And treat page loads as writes until proven otherwise: opening Trade Lab
auto-creates a simulation. The execution packet's step 9 carries the
row-count baseline to take before and after any walk.
