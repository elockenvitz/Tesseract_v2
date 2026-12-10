# Technical hardening tracker

One file, updated in place. Not a new tracking platform — the detail lives in
the PRs and in `docs/audit/pilot-acceptance-gate.md`; this is the index.

**Last updated:** 2026-12-10, overnight session. Main `2c415961`.
See `docs/ops/handoff-2026-12-09.md` for the preceding day's summary.

**Legend.** Status is about what is TRUE, not what is intended.
`DONE` merged and verified · `MERGED` merged, runtime unverified ·
`OPEN` PR open · `PARTIAL` a bounded increment landed, scope remains ·
`BLOCKED` needs something named · `NOT STARTED`

---

## 2026-12-10 overnight — recovery, and three gates that were lying

**Merged: #471, #472, #473, #475. Open: #474.** Main `1538eac4`.

### What is now TRUE that was not

| | before | after |
|---|---|---|
| Deployed Edge Functions with source in the repo | 10 of 16 | **16 of 16** |
| Deployed functions with a reviewed auth class | 10 | **16** |
| Posture guard findings | 9 | **1** |
| Repo-wide TypeScript errors (ceiling) | 8412 | **8406** |
| Deno diagnostics | 52, hiding 6 functions | **65, hiding none** |
| Ops "Positions" number | a stale cache, summed over history | **counted rows, latest date** |

### #471 — the six missing functions, recovered

All six deployed-but-absent functions are in the repository, byte-faithful to
the deployed bundles, and registered. `article-extract` was proven
byte-identical (11,662 bytes) against an independent copy at git `567778f6`.

A new gate, `guard:edge-inventory`, reconciles the deployed manifest against
the repo and runs in CI. Proven non-vacuous four ways, exit codes read with
output redirected rather than through a pipe.

Two new auth classes, `none` and `oidc-id-token`, exist because no honest
class described these. Calling `org-deletion-runner` `cron-secret` would have
been a lie told to make CI green. Both classes REQUIRE a written remediation
and require the slug to be absent from the deploy allowlist, parsed out of
`deploy-edge-function.yml` rather than asserted in prose.

Security review, exposure established first:

| function | finding | exposure today |
|---|---|---|
| `sso-token-exchange` | cross-org takeover shape; trusts client `organization_id` + unverified `id_token` | **nil** — 0 provider rows, RLS forbids all client writes |
| `calendar-oauth-callback` | unsigned OAuth state; reflected XSS branch | 0 connections; the XSS branch needs no secrets |
| `org-deletion-runner` | privileged, zero authorization | bounded by `service_role`-requiring RPCs; 0 scheduled deletions; **no cron invokes it** |
| `export-jobs-runner` | privileged, zero authorization | 0 export jobs; no cron invokes it |
| `fetch-stock-prices` | returns `price: 0` on failure | superseded in the product |
| `article-extract` | SSRF guard checks only the initial host, then follows redirects | orphaned; superseded by the Netlify function |

### #472 — the Ops position count

One organization displayed 36 positions while holding 37. Both Ops sites now
count the actual rows. **No production backfill**: `total_positions` is left
as the ingestion-time value it honestly is, and the display stops reading it
as a current count.

**Corrected here:** I had recorded the drift as "max +1". One snapshot
understates by **26** (stored 10, actual 36). I had looked at the trade paths
and not at the rows.

### Three gates that were reporting falsely, all now fixed

1. **A crash in my own #468 code.** `edge-new-diagnostics` called
   `describeFingerprint` on a `verdict.critical` entry — those are diagnostic
   OBJECTS, only `verdict.added` holds fingerprint STRINGS. `fp.split is not
   a function` took the whole Deno gate down the first time a
   runtime-critical diagnostic actually appeared. The gate shipped with four
   non-vacuity proofs and none reached that line, because the branch only
   runs on failure. **"Proven non-vacuous" meant proven for the branches a
   test had entered.**

2. **`version` is not a deployment identifier.** Refreshing the posture
   capture produced 11 A3 ERRORs claiming functions were deployed outside the
   gate. Measured: 16 of 16 versions rose, 14 by exactly 5, while 14 of 16
   kept an **identical bundle hash and an identical `updated_at` to the
   millisecond**. The code had not changed. Acknowledgements now pin
   `bundle_sha256`. Only `ai-chat` and `seed-pilot-data` really moved.

3. **A two-day hole in yesterday's A4 recovery exemption.** It compared
   `recovered_at` with the same ~2-day grace A4 uses for deploy noise, so an
   edit to recovered source within two days of recovery was excused as if it
   WERE the recovery. The very next edit landed inside that window. Now
   pinned to the recovery commit SHA.

### #473 DONE — a real defect in deployed code

`sso-token-exchange` called `supabase.auth.admin.updateUser`, which **does not
exist** (`updateUserById` does). A TypeError on the branch every RETURNING
SSO user takes, live since 2026-02-24 and invisible because the source was
not in the repository. Unreachable today (0 provider rows). Its result was
also discarded, so a failed account link was invisible.

Also closed a two-day hole in the A4 recovery exemption from #471, found by
this very commit: it compared `recovered_at` with a ~2-day grace, so an edit
to recovered source within two days of recovery was excused as if it WERE the
recovery. Now pinned to the recovery commit SHA.

### #475 MERGED, NOT DEPLOYED — the only LIVE exposure found tonight

`calendar-oauth-callback` interpolates the `error` query parameter straight
into a `<script>` block in a `text/html` response, at `verify_jwt: false`,
**before** any authentication, lookup or secret. A reflected XSS reachable by
anyone with a link, live since 2026-01-24.

Unlike every other recovered-code finding, this one is **not** gated behind
zero configured rows. The origin is the project's supabase.co subdomain
rather than the app's, so it cannot read the app's session — but it can run
script on a trusted domain and reach `window.opener`, which is the real
application window.

Fixed with two escapes (`JSON.stringify` plus `<` for `<`, because
`JSON.stringify` alone does not close the `</script>` breakout), proven by a
test that **executes** the generated script: the old construction runs
injected code, the new one does not.

**Not deployed. Production is still vulnerable.** Founder queue item 9a, with
two options — deploy it, or delete the deployment, since
`calendar_connections` holds 0 rows and nothing uses it.

---

## 2026-12-09 — the six states, kept apart

**Fourteen PRs merged, zero open:** #454 through #468. Main `82b9b6ae`.

### The second session, and the corrections it forced

Three PRs, and all three of them are partly me taking something back.

- **#466** holdings upload, same date twice. The live path wrote the snapshot
  with a plain `.insert()`, so a corrected re-upload showed the raw Postgres
  unique-constraint message, and a half-finished earlier attempt blocked that
  date **permanently**. 23 tests against a double that enforces both real
  unique constraints. Also removed two scanner exemptions rather than adding
  three: unscoped-query allowlist 97 -> 95.

  **Retracted here:** I said the #464 defect meant a retry "double-writes
  holdings". It cannot. `UNIQUE (snapshot_id, symbol)` forbids it, and I
  checked the data: zero duplicates. It was a false failure report, not a
  data-integrity defect.

- **#467** the holdings audit row could never have been written, for a
  **second** reason: `created_by` was read but never selected, so the
  fallback wrote an API-key id into a column whose foreign key points at
  `users`. Violated every time. #464 fixed the symptom; this fixed the cause.

  **Retracted here:** `holdings-api` has **never been deployed** and has zero
  API keys. The "P0 production release item" exposed nobody. One query would
  have told me, and I wrote it up as a release blocker without running it.

- **#468** the Edge gate holds fingerprints, not a ceiling — the hole I spent
  the day closing in the frontend lane, which I had just reintroduced in the
  Edge lane that morning. Baseline 52, per-diagnostic, reusing the frontend
  library. Its parser was wrong twice before it was right, and both times the
  count cross-check caught it rather than me.

### Measured and NOT done

**`src/types/database.ts` is inert, and the cause is now known.** Every
Supabase call in the application is typed `never`, including calls on the 37
tables the file declares. `@supabase/postgrest-js` requires a
`Relationships` key on each table entry; the hand-written file predates it,
so every entry fails `GenericTable`, the schema fails `GenericSchema`, and
`createClient<Database>` falls back silently. **425 TS2769 diagnostics, and
no Supabase write in the application is type-checked.**

I fixed it, measured it, and reverted it:

| | diagnostics | TS2769 |
|---|---|---|
| inert, as shipped | **8,412** | 425 |
| `Relationships` supplied | **9,952** | 2,370 |

Switching the types on makes the count **worse**, because the file covers 37
of several hundred tables: once the schema is live, every call against an
undeclared table is an error too. The remedy is a full regeneration from the
live schema, which is its own piece of work and will raise the visible count
substantially — it replaces *unchecked* with *checked*, and discovers debt
rather than paying it down. Recorded in `scripts/typecheck-cards.mjs` beside
the ceiling so the next person does not rediscover it.

### The first session's PRs

The four added after the table below was first written:

- **#462** the last two readonly-ref diagnostics, closed at the declaration.
  `TS2540` 2 -> 0, repo-wide 8418 -> 8416. Also settled by measurement that
  NONE of them was in the test clock shim.
- **#463** Edge Function static validation, which did not exist in any form.
  Ratcheted at 53. Proven non-vacuous in CI by injection: one type error took
  it to 55 against a ceiling of 54 and it exited 1.
- **#464** **P0** — the holdings upload API returned HTTP 500 after
  committing the positions. Found by #463 on its first run.
- **#461** the release candidate, tracker and founder decision queue.

| | TS runtime backlog | `guard:types:new` | accept-sizing | stale spot | achieved weight | return basis |
|---|---|---|---|---|---|---|
| implemented | yes | yes | n/a, already correct | yes | yes | yes |
| integrated into active callers | yes | **yes, CI** | n/a | yes | yes | yes |
| tested | yes | yes | yes | yes | yes | typecheck only |
| runtime verified | **NO** | **yes, in CI** | **NO** | **NO** | **NO** | **NO** |
| merged | #454-455 | #456 | #457 | #458 | #459 | #460 open |
| deployed | **NO** | n/a | **NO** | **NO** | **NO** | **NO** |

**Still the gap that matters: nothing merged today is deployed.** Production
remains locked at `1dc7d8e5`. The candidate has moved from `0a52c135` to
`2f57caf0`, so `docs/ops/release-candidate-2026-12-08.md` is stale by seven
PRs and needs re-verifying before it is used.

`guard:types:new` is the one row that reads "runtime verified: yes", and the
word is meant narrowly: the gate itself executed in CI on four PRs and
blocked nothing it should not. It is not a claim about any application
behaviour.

### The runtime-critical TypeScript backlog is closed: 48 -> 0

Every `TS2304` and `TS2552` in the app project is gone. `TS2448`, `TS2454`,
`TS2663` and `TS2693` were already zero. Repo-wide total 8493 -> 8418, and
the ceiling in `typecheck-cards.mjs` was ratcheted with it.

**Three were live, user-reachable crashes**, not type-only noise:

- `CoverageManager` — the List / Gaps / Workload buttons called a setter the
  component does not have. The bar renders whenever `activeView === 'active'`,
  so clicking any of the three took the Coverage page down.
- `AssignmentSelector` — the assign dialog's **X button** called
  `setSelectedUserId('')`, a singular setter left behind when the state became
  `selectedUserIds: string[]`. Closing the dialog threw.
- `useAffectedAssets` — a missing import meant the drilldown drawer reported
  no affected assets for every template. `ResearchFieldsManager` calls it with
  `enabled` hardcoded true, so this ran on every open.

**One was a quiet financial defect.** `TradeIdeaDetailModal` passed a bare
`assetId` where `trade.asset_id` was meant. A throw inside a react-query
`queryFn` is swallowed, so `portfolioHoldings` was permanently `undefined` and
the per-portfolio sizing context was absent for **every trade idea with a
linked portfolio**. Nothing logged, nothing rendered an error.

**Four dead mutations removed**, each of which would have written the
database and then thrown in its own success handler.

The method that mattered: **file reachability is not line reachability.**
`SimulationPage`'s create-simulation mutation sat in a reachable file, and
`git log -S` put the cause in one commit — `afe8763a` removed both
`setShowCreatePanel(true)` (the only way in) and the declaration the handler
needed. The modal could not render, so its button could not be clicked.

### The aggregate ceiling could be satisfied while a crash was introduced

That hole is now closed and the proof is a side-by-side, not an argument.
Injecting one unbound identifier while deleting three unused imports:

```
guard:types      EXIT 0  PASS   8417 (ceiling 8418)
guard:types:new  EXIT 1  FAIL   1 new diagnostic
```

Integrated as a step inside the already-required `Type check (cards)` job, so
it is blocking today with **no branch-protection change and no founder
action**. It has since run on four PRs: four passes, zero false failures.

Two implementation facts worth keeping:

- The baseline lives at `docs/audit/typescript-diagnostics-baseline.json`,
  NOT under `docs/audit/baselines/`, which `.gitignore:68` excludes. The
  original path would have shipped a gate with no baseline to compare to.
- Fingerprints normalize absolute paths out of diagnostic messages. Without
  it the first CI run reported 3 false "NEW" diagnostics, because `TS2694`
  embeds the resolved module path — `/home/runner/work/...` on the runner
  against `C:/dev/_wt-cta/...` locally. This repo has 30 worktrees, each at a
  different absolute path.

### Financial integrity: three closed, one retained as correct

**accept-sizing was already right (#457).** I expected a defect and found
none. Both live paths — the write via `resolveAcceptSizingBasis`, the preview
via `useCurrentBook` -> `basisFromBook` — call `currentBook(...)` with **no
marks**, so both are on the carrying basis and both report `book_mark`
accurately. No quantity changed. What landed is the evidence, plus a gate on
the divergence: the label and the price must move together, asserted at
`currentBook` where the price is chosen. Reverting the old hardcoded label
fails 2 of the new tests while **all 19 existing tests still pass**.

**A stale close was being presented as the current price (#458).** Ideas
rendered an undated `SPOT $450.00` for MSFT. `SPOT_WINDOW_DAYS = 10` had
guarded this, was deleted, and **left its doc comment orphaned above an
unrelated constant** — so the comment went on describing a rule that no
longer existed. Then the query floor was widened so since-open could measure
from an idea's creation date, and the detail read uses `HISTORY_DAYS = 400`.
Both correct for a series; neither a bound on freshness. The module header
never stopped promising "never a stale price dressed up as today's".

**The simulated weight shown was the instruction, not the outcome (#459).**
`achieved_weight` had three references in the entire repository — the line
that computes it, the line that types it, and a sentence in a comment. No
consumer, no test. Trade Lab's card, labelled "Simulation Result", printed
`target_weight`. The engine knew the difference and showed the question.

**The "Since Decision" return now states its basis and sample (#460).** It
averages against the captured decision price, which inherits
`baseline?.price || 100`. LLY filled at a real 1152.44 and read roughly
+1050%. The arithmetic is untouched and no row is excluded — a magnitude
screen is exactly what produced false positives on NOW and BKNG, where 5x and
25x divergences are both real splits. Measuring the aggregate from dated
closes is the real fix and is on the founder queue.

### Two mistakes of my own, both caught by my own tests

Recorded because the catch mechanism is the reusable part.

1. **I tested my own copy of the formula.** The first `achieved_weight` suite
   re-implemented the pro-forma arithmetic in the test file and asserted
   against that copy. 11 of 11 passed, and would have passed forever whatever
   `normalize-sizing.ts` did. Rewritten against the real engine; two
   injections now fail it.
2. **A date rule that depended on the time of day.** The spot freshness check
   differenced raw milliseconds, so a close dated exactly ten days ago passed
   at 00:30 and failed at 15:00. Caught by its own boundary test before it
   reached CI. It now compares whole UTC days.

---

## 2026-12-08 close — the six states, kept apart

| | sizing correction | date guard | prod-ref guard |
|---|---|---|---|
| implemented | yes | yes | yes |
| integrated into active callers | **yes, #448** | yes | yes |
| tested | yes | yes | predicate only |
| runtime verified | **NO** | n/a | **NO** (classifier denied) |
| merged | yes | yes | yes |
| deployed | **NO** | n/a | n/a |

**The gap that matters: nothing shipped today is deployed.** Production is
locked at `1dc7d8e5`, 71 commits behind. See
`docs/ops/release-candidate-2026-12-08.md`.

### #445 did not fix the application; #448 is the correction

Worth recording as a method failure rather than just a bug. #445 corrected
`normalize-sizing.ts`, 20 unit tests passed, and I reported the defect fixed.
The three call sites I had changed were the **optimistic temp rows** — the
placeholder a checkbox paints before the server answers. The row the
pro-forma table renders comes from `lab_variants.computed`, written by a
service that still built its context in two bases.

**A corrected pure function plus a green unit suite says nothing about
whether the caller that writes the database passes the new argument.** #448
asserts on the insert payload instead, and proves it by injection: deleting
one line fails three tests with 76,835 shares against 71,881 and an achieved
weight of 5.9064% — the production figures, reached from a second direction.

### Two of my own claims retracted today

1. **Direction.** I reported the sizing error as under-buying by 2.9%. It
   **over**-buys, by ~4,950 shares and ~$688,000. I had judged a mixed-basis
   bug using `Sim $`, which is itself a mixed-basis figure.
2. **"4 of 33 pending requests are in the Trade Book."** Derived by joining on
   `trade_queue_item_id` alone, which over-matches because a queue item is the
   idea, not the decision. **None of the four is the execution of its own
   request** — #443, so no reconciliation UI is needed.

### New this session

- **`guard:dates`** (#450) — moves the clock +31 and +400 days and requires
  the suite to survive. Found a **third latent date bomb** that had not fired.
  Proven by restoring the fixture: 5 pass at real time, 1 fails at +400.
- **Production-ref refusal** (#451) — both staging scripts accepted the
  production ref from an account-wide token without challenge, and
  `seed-staging.mjs` carried that ref copy-pasteable in its own docstring.
- **`CONTRIBUTING.md` corrected** (#449) — it claimed `localhost` points at
  staging. It points at **production**. The video session's read: worse than
  the sizing defect, because sizing produced a wrong number and this produces
  a wrong database.
- **Staging located** — ref `pdajkwtrrjcqnjsyvyqt`, with idempotent apply and
  seed scripts already written. **Blocked on one credential request**: step 9
  of `release-configuration-checklist.md`.

### The ratchet caught me

`guard:types` went 8493 → 8495 because my first clock shim assigned to
readonly `DateConstructor` members. I added a gate for one defect class and
introduced another in the same commit, and the existing downward ratchet
stopped it. It is doing real work, not decoration.

### Runtime-critical TypeScript — measured, not estimated

A full `tsc` run at `0a52c135` reports **48** runtime-critical diagnostics:
43 × `TS2304` and 5 × `TS2552`. Down from 49 after the one fix in #438.
`TS2448`, `TS2454`, `TS2663` and `TS2693` are at zero. Remediation of the
remaining sites is **NOT STARTED** beyond that one.

---

## P0 — release and core product

### H1. Trade Lab simulation creation — `MERGED`, runtime unverified
**Original issue.** Both `simulations` insert paths referenced an unbound
`totalValue`, throwing a `ReferenceError` before the insert.
**Verified state.** `tsc` reported exactly two `TS2304` instances, at
SimulationPage 1050 and 3135. `9345b8b4` (#398, 2026-12-02) is an ancestor of
the published commit `1dc7d8e5`, so the defect is **live in production**.
**Reachable impact.** 1050 is the auto-created workbench and is reachable.
**3135 is NOT reachable** — it sits behind `showCreatePanel`, whose only three
setters all set `false`; `setShowCreatePanel(true)` appears nowhere. So the
live cost was the workbench alone. My PR said "both create paths were dead",
which was true of the code and misleading about impact.
**Acceptance.** A `simulations` row is written when Trade Lab opens.
**Evidence.** #432 (`c5b865d8`). `guard:types` 8494/8494 PASS, zero `TS2304`
remaining; 220 `src/lib/trade-lab` tests pass. Ceiling lowered to 8494 as the
regression gate; proven non-vacuous — restoring either reference fails at 8495.
**Runtime evidence — now PASS, measured by the video session on `f503b514`.**
Global Equity Core went 0 → 1 simulations, org-wide 29 → 30:

    id                   3743f3db-917b-4cd3-9cf5-3d92acffdde0
    name                 Workbench
    baseline_total_value 294496409.40144956
    baseline_holdings    59 entries, weights sum to 100.0000000000000038
    status               draft   created_by  the PM   view_id  NULL

The row's identity and contents, not just an aggregate count change. The fix
works.

**And it produced a finding that reverses a conclusion I reported.**
I had predicted `baseline_total_value` would be 250,001,554.45 and proposed
asserting it. It is 294,496,409.40 — **neither** that nor a double count.
Trade Lab does not price from `portfolio_holdings`:

    symbol    holdings.price   baseline price
    AAPL          276.49          345.87
    MSFT          385.20          450.00
    NVDA          178.60          138.81   (DOWN, so not a staleness offset)
    CASH_USD        1.00            1.00   (`isCashLine`, par, as designed)

So when I verified 7,749,838.80 / 250,001,554.45 = 3.099916% against the
recorded `current_weight` and called it cross-surface agreement, I had
**confirmed a number against itself** — both sides were book marks. The two
surfaces do NOT share a basis:

    Trade Lab        MSFT 20,119 @ 450.00 = 3.074248% of 294,496,409.40
    Decision Inbox   recorded               3.099916% of 250,001,554.45

A 17.8% difference in the denominator. The two weights land close only because
MSFT's price moved nearly in step with the book; for a name that diverged the
gap would be large. **This is the cross-surface valuation property, not a
Trade Lab bug** — the resolver IS the price authority and
`portfolio_holdings.price` is a book mark, so Trade Lab is the more defensible
of the two. Recorded, not fixed.
**Limitation.** 1937/1944 populate the same column from a naive
`sum(shares × price)`, a third basis. Real, pre-existing, unfixed.
**Next action.** None for the fix. The basis mismatch belongs to the
cross-surface valuation work, with these numbers as its freshest evidence.

### H1a. Why MSFT cannot be filmed in Trade Lab — `RESOLVED`, no defect
The Ideas rail shows META and not MSFT, though both are `status=idea`,
`visibility_tier=active`, `priority=0`, same portfolio, differing only in
stage. **Cause found, and it is not the graduation gate:** both ideas carry
`origin_metadata = {}`, so `isPilotSeedRow` is false for both and
`operationalAfterPilot` returns true for both. The hypothesis is falsified.

The suppression is `committedTradeItemIds` at `SimulationPage.tsx:4366`.
MSFT's queue item `8979ad55` **has an `accepted_trades` row**
(`c743234e`, `execution_status: in_progress`, `decision_request_id: NULL`,
created in the same second as the idea). META has none. Trade Lab correctly
hides an idea already in the Trade Book — you cannot simulate a trade you have
already committed.

**So both surfaces are behaving correctly and the DATA is contradictory.**
MSFT is simultaneously committed to the book and awaiting a decision. That is
a seeding artifact, so R7 is genuinely unfilmable for a defensible reason, and
the commercial has to say so rather than the record being edited to suit it.
Neither session advanced MSFT's stage or status. No production write was made.

### H2. Today never asked whether a decision was pending — `OPEN` #435
**Original issue.** The real pending MSFT request appeared in the Decision
Inbox but not on Today.
**Verified state.** `proposalAwaiting.ts:73` required
`idea.stage === 'deciding'`. Submitting a recommendation no longer sets that
stage, and the removal was **deliberate** — `submitRecommendation` Step 3 says
conflating idea maturity with decision workflow was the defect and records the
awaited decision on `decision_requests` instead. Today was never moved across.
So this is **an incorrect Today eligibility rule**, not a failed stage
transition.
**Reachable impact.** Measured 2026-12-08: 33 active decision requests —
21 at `ready_for_decision`, 7 at `deciding` (6 of those terminal), 3 at
`ready_to_recommend`, 2 at `deep_research`. **Today surfaced at most one of
33.** 26 unresolved recommendations were invisible to the PM who owed them.
**Evidence.** #435, **merged**. 19 tests across pending/accepted/rejected/
deferred/withdrawn and the six legacy terminal statuses. The PR said 22; the
real figure is 19, corrected from a run rather than from describe blocks.
**Non-vacuity PROVEN.** Reverting the gate to `idea.stage === 'deciding'`
fails **7 of 19**; restored, 19 pass, `git diff` empty. The 12 that still pass
under the revert cover behaviour this change deliberately leaves alone.
Neighbours: 142 tests pass across `src/engine`, 0 fail. One test *file* fails
to collect (`trade-review-wiring.test.ts`, missing env vars) — the known
worktree artifact, environmental, green in CI.
**A consequence of this fix that is NOT a defect in it, flagged because the
founder should decide it.** Measured after merge: **4 of the 33 active
requests also have an `accepted_trades` row** — already committed to the Trade
Book — and **2 of those 4 have `decision_request_id` NULL**, so the book row
is not even linked to the request. Today will now show those 4 as awaiting a
decision. Both readings are defensible: the request IS pending and something
must resolve it, versus asking a PM to re-decide a trade already executing,
which is the "an assumed execution cannot be re-confirmed" problem.
The fix **inherits** this inconsistency, it does not create it — the 2
unlinked rows are a seeding artifact, created in the same second as their
ideas. Not patched unilaterally: the correct behaviour depends on what a
pending request on a committed trade is supposed to mean, and that is a
decision-ontology question, not an implementation detail.

### H3. Consolidated frontend release — `BLOCKED` on filming
**Verified state.** main `f503b514`; published deploy
`6b170fd2dc245491eac832c3` at commit `1dc7d8e5`, **locked**; newest ready
build `6b17fc0e83c422b69d469161` (from #427), with #430-#433 builds following.
Edge Functions `ai-chat` v44, `market-news` v23, `seed-pilot-data` v20.
**No pending migrations.** Rollback target is the live locked deploy.
**Blocker.** The lock is held deliberately until commercial capture finishes.
**Next action.** Publish after the refilm; confirm the served bundle carries
the upload, template and Trade Lab corrections.

### H4. Access request — `DONE`
The 2026-11-28 submission was the founder's own test, confirmed. Off the
decision queue. Form verified working; notification steps recorded; whether a
notification already exists is UNVERIFIED (not exposed by the MCP surface).
**Evidence.** #437.

### H5. Runtime acceptance — `BLOCKED`
**Verified state.** Two rows moved today (F2 VERIFIED DATA, F4 PASS (data)).
Every genuinely runtime row remains UNTESTED.
**Blocker.** No authenticated session is available to me, and I will not use
the founder's browser profile.
**Next action.** Reuse the video session's captures as evidence for the rows
they actually cover.

---

## P1 — engineering reliability

### H6. New-diagnostic guard — `MERGED` #436, `PARTIAL`
**Original issue.** The aggregate ceiling let two `TS2304`s ship under a green
required check for six days, because a total says nothing about its contents.
**What landed.** Fingerprint (file + code + message, never position) and count
baseline; move detection that is not forgiveness; runtime-critical codes that
can never be baselined; exit status handled without a pipe. 21 tests (the PR
said 24; corrected from a run).
**Two bugs of mine that the mechanism caught, worth recording:**
- CI found the refusal message reporting *fingerprints* where occurrences were
  meant, so "1 diagnostic" where two existed — the same class of error the
  guard exists to prevent. Fixed in `74e5d1a5`.
- The first real run refused to write a baseline, claiming tsc had checked
  nothing. tsc had checked everything; my `Found N errors` discriminator does
  not exist when `--pretty` is off, which is always in CI. #439 replaces it
  with `assessTscCompletion`, the authority the repo already had.
**What the first real run then found — the significant item.**
`FAIL: refusing to baseline 49 runtime-critical diagnostic(s) across 23
distinct fingerprint(s).` 49 unbound identifiers, the same class as the Trade
Lab defect, inside the backlog the ceiling carries. Triaged below.
**So the baseline is deliberately still absent and `guard:types:new` CANNOT be
a required check yet.** It refuses runtime-critical entries by design, and
weakening that to get a file written would remove the only property that makes
it worth having. Order: fix the 23, then generate, then wire in.
**Next action.** Work the reachable sites in H6a.

### H6a. The 23 runtime-critical sites — `PARTIAL`, 1 of 23 fixed
Reachability established per site, because file reachability is not line
reachability — the Trade Lab lesson.

| site | path | live? |
|---|---|---|
| `QuickThoughtDetailPanel.tsx:263` (`X`) | **render**, inside `if (!thought)` | **YES — FIXED in #438** |
| `CoverageManager.tsx:2535/2545/2555` (`setMatrixShowOverlapsOnly`) | three `onClick` handlers: list / gaps / workload | yes, on click |
| `CoverageManager.tsx:1623/1624` | handler | yes, on click |
| `ProjectsPage.tsx:272/273` | handler | yes, on click |
| `AssignmentSelector.tsx:454` (`setSelectedUserId`) | handler | yes, on click |
| `TradeIdeaDetailModal.tsx` x3 | not yet located | unknown |
| `useUserAssetPagePreferences.ts` (`S`) | not yet located; line 246 *defines* `S` | unknown |
| `AssetTab.tsx:3529/3713` | `typeof` **type position** | **NO — erased at compile** |
| `SimulationPage.tsx` x5 (`newSimIsCollab`) | the unreachable `showCreatePanel` panel | no — latent |
| `src/test/utils.tsx` x20 (`vi`), 2 test files (`afterEach`) | test-only | not shipped |
| `src/lib/financial-data/` x5 | `ProviderManager` has zero callers | no |

**One correction to the guard's own wording that this triage forces.**
`AssetTab`'s two diagnostics are in a `typeof` type position, so they are
erased and cannot throw. The guard prints *"These mean the program is already
broken"* for every runtime-critical code, which is **overstated for a type
position**. The refusal is still right — they are real errors and must not be
baselined — but the message overclaims. Not yet fixed.

**Severity note.** The fixed one was the worst of the set, and not because of
frequency: the unbound reference sat inside the `if (!thought)` not-found
branch, so the one path whose job is to fail gracefully was the path that
threw. A user opening a deleted Quick Thought, or one RLS hides, got a React
crash instead of the words "Quick thought not found".

### H7. Deno Edge Function validation — `BLOCKED`, not started
**Verified state.** 16 ACTIVE functions. **Deno is not installed on this
machine** (`deno: command not found`); `supabase` CLI is 3.5.0. No
`deno.json`/import map in `supabase/functions/`.
**A finding worth its own line:** only **5 of 16** functions carry a
`/home/runner/work/...` entrypoint path, meaning they were deployed by CI.
The other **11 were deployed from a laptop** — `workflow-automation`,
`market-events`, `eodhd-market-data`, `fetch-stock-prices`,
`org-deletion-runner`, `article-extract`, `calendar-oauth-start`,
`calendar-oauth-callback`, `export-jobs-runner`, `sso-token-exchange`,
`market-events`. So for most functions there is no build record at all.
**Why not started.** Writing a Deno validation script with no Deno to run it
against would be guessing at flags and import resolution, and the render
window is the wrong time to install a toolchain.
**Next action.** Add a CI job using `denoland/setup-deno` running
`deno check` on the deployed entrypoints, with a deliberately broken fixture
as a permanent self-test so the check proves it observes failure on every run.
Prioritise `ai-chat`, `_shared`, then the auth-bearing functions.

### H8. Security posture capture freshness — `PARTIAL`, then `BLOCKED`
**What landed (#428).** The guard now reports UNVERIFIED when the capture was
not refreshed, instead of presenting a stale file as current production. Root
cause found: `ci.yml`'s `Tenant policy guard` references
`secrets.SUPABASE_ACCESS_TOKEN` from a job with **no** `environment:`, so it
resolved to an empty string and both refresh steps were skipped silently on
every run — a skipped step is green.
**Still true.** The capture is still stale, so the three A4 drift findings
(`ai-chat` v35 vs v44, `market-news` v18 vs v23, `seed-pilot-data` v13 vs v20)
persist and `Tenant policy guard` is red on main. It has been red continuously
since well before #428; all five REQUIRED checks pass.
**Why it cannot be finished autonomously.** A permanent fix needs the capture
refreshed from production on a schedule. That needs
`SUPABASE_ACCESS_TOKEN` — a management-API credential — readable by a job that
runs without a human. It currently lives in `production`, which has required
reviewers, so a scheduled job requesting it would block for approval.
**The decision, which is the founder's:** put `SUPABASE_ACCESS_TOKEN` in the
no-reviewer `automation` environment and let a main-only scheduled job refresh
and commit the capture. That is a privileged credential in an unreviewed
environment, which is a real trade, so I am not preparing it as a default.
**Next action.** Add it to the release checklist as an explicit decision.

### H9. Autonomous release configuration — `DONE` (preparation), `BLOCKED` (activation)
Eight-step checklist in `docs/ops/release-configuration-checklist.md` (#433),
leading with the fact that no boundary exists until the working credential
loses `administration`. Ordering hazard recorded: deleting the repo-level
`SUPABASE_SERVICE_ROLE_KEY` before the workflow PR merges breaks nightly
ingestion and the freshness check, both silently.
**Next action.** Founder applies it. The workflow PR adding
`environment: automation` to `ingest.yml` and `market-data-freshness.yml` is
mine and not yet written — it must not merge before the environment exists.

### H10. Policy inventory automation — `NOT STARTED`
Blocked by the same credential question as H8. Deferred behind it rather than
investigated twice.

---

## P2 / P3 — not started

Listed so the scope is visible, not as commitments.

| item | status | note |
|---|---|---|
| Market data provenance (§17) | NOT STARTED | `price_history_cache.currency` NULL on all 51,740 rows; focus is forward-only capture, no backfill |
| Financial calculation consistency (§18) | NOT STARTED | H1's 1937/1944 basis mismatch is the first concrete item |
| Template / CSV verification (§19) | PARTIAL | #425, #426, #430 merged; runtime verification outstanding |
| Corporate actions (§20) | NOT STARTED | NOW/BKNG restated; adoption by consumers not assessed |
| Tenant isolation (§21) | NOT STARTED | needs an isolated environment, see §23 |
| Backup / recovery (§22) | PARTIAL | daily backups confirmed to exist, PITR off; no restore has been tested |
| Minimum staging (§23) | NOT STARTED | local PG 17.11 exists at `C:/pgsql/bin`, no Docker |
| TypeScript backlog (§24) | NOT STARTED | 8494 diagnostics; H6 must land first or reduction is unmeasurable |
| Migration reconciliation (§25) | NOT STARTED | |
| Obsolete code (§26) | CANDIDATES FOUND | `ClientOnboardingWizard` (no importer), `useCreateDecisionRequest` (no consumer), the `showCreatePanel` panel (no opener). None removed. |

---

## Founder decisions outstanding

1. **Apply the release checklist.** Step 3 is the only step that creates a
   boundary.
2. **Dry-run database credential** (checklist step 5): gated `CREATE ROLE` for
   a least-privilege reader — recommended — or keep approving dry runs.
3. **`SUPABASE_ACCESS_TOKEN` in `automation`** (H8): the only route to a
   permanently fresh posture capture, and a privileged credential in an
   unreviewed environment. My recommendation is to defer this one until the
   rest of the checklist is in place.
4. **Publish the frontend** once filming no longer needs the current build.

## What I will not claim

No runtime verification of anything was performed today. No production write
was made; every production access was read-only with
`current_setting('transaction_read_only')` returning `on`. No credential,
permission, environment or branch protection was changed. The capture staleness
in H8 is unresolved and the posture check remains honest-but-blind.

### Added at the close of the second session

Nothing in the day's fourteen PRs has been exercised in a running
authenticated application. The checklist that would change that is
`docs/ops/post-release-smoke-test-2026-12-09.md`, and it is unrun.

Two of my own escalations were wrong in the same direction, and the pattern
is worth naming because it will recur: **I reasoned from code to consequence
without checking whether the code was reachable in production.** The
holdings-api defect was real in the source and had never run. The
"double-write" was real in the logic and forbidden by a constraint. Both
were one query away, and in both cases I wrote the conclusion up first.

The thing that caught both was the same: asking production a direct question
about the object rather than inferring from the repository. That is already
written down for migrations, in `project_schema_drift`. It applies to
deployments and constraints too.

What did NOT need taking back were the things measured before they were
claimed: the TypeScript counts, the ledger reconciliation, the RLS policies
read from `pg_policies` before relying on them, and the gates proven by
injection. The division is not luck. It is whether a number came from the
system or from me.
