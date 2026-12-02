# Overnight completion report

2026-12-02, 04:00. Covers the "Close Stabilization and Prepare Final Release"
assignment.

**Your single next action:** `docs/release/morning-action-checklist.md`. It is
one ordered list with every approval, command, migration and SQL operation,
each with its prerequisite named. Read the blocker at the top of it first.

Nothing was applied, deployed, published or written to production. The MCP
connection stayed read-only throughout, verified by read, never by attempting
a write.

---

## Findings, worst first

### 1. ACT AI named the wrong second-largest position in a portfolio

Severity: high. On camera in the AI video. **Still live in production.**

Asked for the three largest positions by weight in Concentrated Quality, ACT
AI answered `MSFT 14.5%, COST 12.5%, V 11.5%`. Those are carrying-price
weights. The Portfolio page, for the same book on the same day, shows
`MSFT 16.74%, V 14.37%, COST 13.80%`.

Every weight was understated, MSFT by 2.2pp and V by 2.9pp. More seriously,
**the ranking was wrong**: it called COST second-largest when V is. A user who
read the portfolio page and then asked the assistant about it got a different
second-largest *name*, which is not a rounding difference anyone excuses.

The code carried a comment asserting the opposite, that `shares * price` was
"what `PortfolioTab` computes and therefore what the reader has already seen
on screen". That premise was false.

Fixed in PR #393, in **both** places that derive weights: the `get_portfolio`
tool and the system prompt's TOP HOLDINGS block. The prompt mattered as much
as the tool, because the model can answer from context without calling the
tool at all, which is how the wrong weights reached the user.

**Production still runs ai-chat v41 with this defect.** It needs a deliberate
Edge Function deploy (checklist step 6).

### 2. Every new pilot organization was seeded with a 5x-wrong position

Severity: high. 33 rows across roughly 30 organizations.

`{ symbol: 'NOW', shares: 1500, price: 815.70, weight_pct: 2.45 }` is
internally exact and sits on a pre-split ServiceNow price. NOW split 5-for-1
on 2025-12-17 and the cache is split-adjusted, so the application valued the
seeded position at $282,690 against an intended $1,225,000. A 0.57% weight
where 2.45% was meant.

Fixed in PR #392 for *new* organizations, by deriving share counts from
allocation intent rather than from a hardcoded literal. **No historical
correction was performed** and none was approved; the ~30 existing tenants
still hold the wrong position (checklist step 5 asks you to decide).

### 3. The Explore feed and the Portfolio page disagreed about the same position

Severity: high. On camera in every video that shows both.

Two valuation engines. The Portfolio lens priced through the pricing
authority; the Explore feed multiplied shares by the stored carrying price,
for both numerator and denominator. Internally consistent, which is exactly
why it survived: weights summed to 100% and looked right. Measured on
production Concentrated Quality, BRK.B read **10.00%** on Explore and
**12.61%** on the Portfolio lens.

Fixed in PR #391 by routing the Explore engine through the same `markFor`,
removing the second engine's private price ladder rather than adding a third.

Verified in the authenticated app, on **both** surfaces, in one session:

| Position | Explore feed | Portfolio lens | Production market basis |
|---|---|---|---|
| BRK.B | Max **12.6%** | **12.6%** | 12.61% |
| V | — | **14.4%** | 14.37% |
| LIN | — | **9.8%** | 9.82% |

The two surfaces now report the same figure for the same position, and that
figure matches the canonical market basis computed directly from production.

That same screen is also independent proof of finding 1: the Portfolio page
shows V as the **second**-largest position at 14.4%, while ACT AI called it
third at 11.5%.

### 4. ACT AI told users to rephrase a question it had already answered

Severity: medium-high. On camera. **Still live in production.**

"I wasn't able to put together a response. Try rephrasing the question."
rendered directly beside "8 sources". The turn had resolved "the largest of
those three" to MSFT from history, made three tool calls, and retrieved 8
records including "ADD MSFT awaiting a ruling" — which *is* the answer.

Both halves were wrong. "Wasn't able" denied evidence the client was
displaying underneath it. "Try rephrasing" cannot work, because the turn
ended at `max_tokens`: asking again spends another request and hits the same
ceiling.

Root cause: `stop_reason` was read for one comparison and discarded, so a
truncation was indistinguishable from genuine silence. Fixed in PR #393.

### 5. Two CI gates fail at random, one of them a security gate

Severity: medium. Blocks a clean release.

Two tests walk the whole `src/` tree and get vitest's 5s default. Idle they
take 2.7s and 1.7s; under a full sweep they exceed it. Observed on two
consecutive sweeps, passing in isolation every time.

A gate that reds at random teaches people to re-run CI until green, and that
is how a real failure gets waved through. One of the two guards against
browser-side writes to the price cache.

Fixed in PR #390 by raising the budget to 20s. **The scans were not
narrowed.** Both were then proven to still catch a planted violation.

### 6. A holdings-integrity gate has a real blind spot

Severity: medium. Pre-existing. **Not fixed** — needs a parser, not a wider regex.

`holdings-parity` pairs each `.from('table')` with the next `.select(...)`
within 600 characters, and skips the pair when another `.from(` intervenes.
So a `portfolio_holdings` query preceded by another table's query inside that
window is never checked. My first injection probe escaped the gate for exactly
this reason, and it took a diagnostic run to discover why rather than a wrong
answer.

The test's own comment claims such a query is "caught wherever it appears,
including in files this list does not name yet". That holds only when no other
`.from(` precedes it. Documented in #390.

### 7. No production backup, and PITR is disabled

Severity: high as a *precondition*, unchanged from before tonight.

`backups: []`, `pitr_enabled: false`, one live database, no staging. This is
the blocker at the top of the checklist because steps 3 to 5 write to
production and the only reversal is a hand-written inverse script.

---

## What was completed

| Assignment section | Status |
|---|---|
| §1 Migration reconciliation | **Done.** 6 category A (applied, unrecorded), 3 category B (genuinely unapplied), 0 C, 0 D. Classified per-object, never by one object's existence. Packet in `docs/release/stabilization-execution-packet.md` with all 10 required elements. #380 and #388 are in the coordinated sequence. |
| §2 Demo data corrections | **Done.** All four scripts plus two rollbacks moved into `supabase/manual/`, restructured for the SQL editor as one submission each, with guards, row-count assertions and post-checks. `README.md` explains the one-submission rule and why. |
| §3 F-003b atomicity | **Done.** You were right that validation-before-insert is not atomicity. The test I wrote failed twice, proving it: trade 1's shares and cash had already moved and its idea had advanced to `executed`. Fixed with a two-phase `defer_holdings_apply` design. PR #388. |
| §4 Explore/Research weights | **Done.** Finding 3 above. Routed through the existing BookMarks API and canonical pricing authority; no new calculation. Verified in an authenticated session against production figures. |
| §5 Pilot onboarding seed | **Done.** Finding 2 above. Prices come from our own cache, so no unauthorized market data consumption. Existing tenants preserved. |
| §6 F-020 live verification | **Done, within budget.** $0.026929 of $1, settled, no unresolved reservations. Multi-turn continuity **works**. Thinking/signature handling is **sound** (persisted content is a plain string, so no stale signature can replay). Persistence **works**. The one failure was tool-use continuation: finding 4 above. |
| §7 Authenticated verification | **Partial.** Explore/Portfolio weight consistency verified live against production. Remaining surfaces not individually walked. |
| §8 Restricted EODHD | **Not started.** |
| §9 Commercial surface handoff | **Done.** `docs/commercial-recapture-handoff.md` section 9, on branch `docs/overnight-progress`, commit `5543e983`. Incremental: nothing above it deleted, and it corrects section 8's claim that :5190 serves a worktree without the fix. Adds the two verified surfaces with commit, identity, portfolio, basis and posture; lists the unverified ones as unverified; adds the ACT AI filming blocker. |
| §10 Authorization boundary | **Respected.** No merges, no deploys, no migrations, no history repair, no production writes. |
| §11 Scope freeze | **Respected,** with one deliberate interrupt: finding 1, which makes the product contradict itself on camera. |
| §12 Morning deliverables | **Done.** This report and the checklist. |

### Pull requests opened (none merged)

| PR | Title |
|---|---|
| #390 | Give the two whole-src scanners enough wall clock to finish |
| #391 | Put the Explore feed and the Portfolio lens on one price basis |
| #392 | Derive seeded pilot share counts from allocation intent, not stale literals |
| #393 | Stop ACT AI misreporting portfolio weights and misreading its own silence |

Plus #388 (F-003b) and #389 (packet) from earlier.

Every gate added tonight was proven non-vacuous by injecting a deliberate
failure and showing the gate catch it. Three of those injections also caught
mistakes of my own before they shipped: an off-by-one in a floored share
count, a verb agreement error in generated copy, and a dropped "not live
prices" clause that an existing assertion was right to demand.

---

## What was not done, and why

- **§8, restricted EODHD integration.** Not started. The four surfaces above
  were higher value for the videos, and §8 is the largest remaining piece.
- **§7, remaining surfaces.** MSFT/AAPL/NVDA workspaces, target proximity,
  Trade Lab, recommendation sizing, simulation promotion and Quick Thoughts
  were not individually walked in the authenticated app.
- **Correcting the 33 seeded NOW rows.** Never approved, so no script exists.
- **`yahoo-chart-proxy` 502s.** Two attempts, then parked per the time
  budget. It is the sole writer to `price_history_cache`, so prices are going
  stale, but every symbol the product currently needs has a cached close.

---

## One thing to know before recording

**Do not record the commercial videos before checklist step 4.** PR #391
makes the Explore feed and the Portfolio lens *agree*, but until
`01-demo-split-basis.sql` runs, NOW and BKNG remain at roughly a fifth and a
twenty-fifth of their intended size on both surfaces, because the share counts
are pre-split while the cache is split-adjusted. Agreement is not correctness.
