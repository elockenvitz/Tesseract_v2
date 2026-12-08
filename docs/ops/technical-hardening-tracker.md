# Technical hardening tracker

One file, updated in place. Not a new tracking platform — the detail lives in
the PRs and in `docs/audit/pilot-acceptance-gate.md`; this is the index.

**Last updated:** 2026-12-08, during the video session's render window.

**Legend.** Status is about what is TRUE, not what is intended.
`DONE` merged and verified · `MERGED` merged, runtime unverified ·
`OPEN` PR open · `PARTIAL` a bounded increment landed, scope remains ·
`BLOCKED` needs something named · `NOT STARTED`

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
**Runtime evidence.** NONE. Establishing it by typechecker and scope reading
only. The video session's refilm will be the first runtime proof.
**Limitation.** 1937/1944 populate the same column from a naive
`sum(shares × price)` while `baseline.totalValue` counts only priced
positions — same column, two bases. Real, pre-existing, unfixed.
**Next action.** Switch :5190 to main after renders; get the video session's
before/after `count(*)` and record a runtime PASS or a FAIL.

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
**Evidence.** #435. 22 tests across pending/accepted/rejected/deferred/
withdrawn and the six legacy terminal statuses.
**Limitation.** Non-vacuity by injection NOT yet run — local vitest held for
the render window.
**Next action.** Run the injection, then merge when checks pass.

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

### H6. New-diagnostic guard — `OPEN` #436, `PARTIAL`
**Original issue.** The aggregate ceiling let two `TS2304`s ship under a green
required check for six days, because a total says nothing about its contents.
**What landed.** Fingerprint (file + code + message, never position) and count
baseline; move detection that is not forgiveness; runtime-critical codes that
can never be baselined; exit status handled without a pipe. 24 tests covering
the six required behaviours.
**What has NOT landed.** The baseline file and the CI wiring — both need a
full `tsc` run, which needs the machine free.
**Next action.** Generate the baseline, confirm the runtime-critical list is
empty, wire into CI, prove non-vacuous.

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
