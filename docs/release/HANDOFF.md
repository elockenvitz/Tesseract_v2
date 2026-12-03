# Authoritative handoff — stabilization release and security master workstream

**One document. Everything you need when you return on Sunday 6 December.**

Written 2026-12-03 and updated as work progresses. Every status below was
**verified directly against production or GitHub**, not carried over from an
earlier report. Production reads were read-only
(`transaction_read_only = on`); no production write, no migration applied, no
Edge Function deployed, no frontend published.

Companion documents, which this one points at rather than repeats:

- `docs/release/RELEASE-EXECUTION-PACKET.md` — the operator runbook
- `docs/release/packet-addendum-coverage-and-nvda.md` — coverage SQL, §C
- `docs/release/packet-addendum-target-proximity.md` — the #405 correction
- `docs/architecture/SECURITY-MASTER-AND-CORPORATE-ACTIONS.md` — the design

---

## 1. Lead items — read these four first

**1. One new material financial defect was found and its cause established.**
Ten held positions value at the wrong basis. BKNG reads as a **97% loss** on a
position whose economic value has not changed. **Demo tenant only, cannot
become a trade.** §6 below.

**2. Nothing from the stabilization release is deployed.** Fourteen PRs are
merged to `main`; the live frontend, the migrations and the Netlify
publication are all still pre-release. **Production-verified closures: 0.**

**3. Migration history is nine migrations behind, and six of those nine are
already applied.** The history table's latest entry is `20261116020000`. I
verified each one object by object rather than trusting the ledger. §4.

**4. The `Tenant policy guard` CI failure is measuring a nine-day-old
snapshot and two of its three errors are false.** `ai-chat` really is deployed,
at v41. §5.

---

## 2. Pull request inventory

Verified via `gh` on 2026-12-03.

| PR | Branch | Purpose | Required checks | Action needed |
|---|---|---|---|---|
| **#405** | `fix/target-proximity-market-basis` | Target proximity measured at market, not the carrying mark | **5/5 pass** | **Merge** |
| **#404** | `docs/release-closure-coverage` | Packet addendum 1: coverage, NVDA, fresh simulations | **5/5 pass** | **Merge** |
| **#406** | `feat/security-master-foundation` | Price basis identity + compatibility gate + design doc + **the four identity tables** | **5/5 pass** | Review, then merge |
| **#407** | `fix/capture-prefill-handoff-rebased` | Test reliability, replay of #359 onto current `main` | **5/5 pass** | Merge, then **close #359** |
| **#408** | `docs/decision-review-attribution-rebased` | Withdraws an unverified claim, replay of #356 | **5/5 pass** | Merge, then **close #356** |
| **#409** | `docs/authoritative-handoff` | **This document** | docs only | Merge any time |
| #359 | `fix/capture-prefill-handoff` | **Superseded by #407** | 5/5 pass but 78 commits stale | Close after #407 merges |
| #356 | `docs/correct-decision-review-attribution` | **Superseded by #408** | `Unit tests` fails on a stale base | Close after #408 merges |

### Why #359 and #356 were replayed rather than rebased

Both were 78-79 commits behind `main`. Their branches are checked out in **other
sessions' worktrees** (`_wt-capture-handoff` among them), so force-pushing them
could disrupt work I cannot see. Replaying each single commit onto a fresh
branch lands identical content without touching anyone else's working tree.

**I verified both corrections are genuinely absent from `main` first** — this
was not busywork. `main` still carries the unverified "#343 fixed it"
attribution that #408 withdraws, and `main`'s copy of the handoff test has 8
`waitFor` occurrences against the fix's 10.

**I did not close #359 or #356.** Their content has to land first; closing a PR
whose fix is not yet in `main` would lose it.

### Merge order

```
#405  ->  #404  ->  #407  ->  #408  ->  #406
```

#405 first because it is the last stabilization correction. #406 last because
it is the new workstream and should sit on top of a closed release. **#404
conflicts with nothing; #406 touches no file any other PR touches.**

---

## 3. Repository state

| | |
|---|---|
| `main` HEAD | **`ace485fa`** — "Route all six valuation consumers through the canonical book (#403)" |
| Release candidate | `ace485fa` + #405 + #404 |
| Worktrees | **21**, all preserved. I worked only in `C:/dev/_wt-ci-integrity` |
| Uncommitted work | **none** — everything is pushed |
| Branches I created | `fix/target-proximity-market-basis`, `docs/release-closure-coverage`, `feat/security-master-foundation`, `fix/capture-prefill-handoff-rebased`, `docs/decision-review-attribution-rebased` |

Nothing exists only locally. Every change above is recoverable from the remote.

---

## 4. Migration inventory

**The authoritative one.** Classified by checking **actual database objects**,
because the history table is nine migrations behind and a recorded version
proves nothing about effects.

Latest recorded version: **`20261116020000`**. Total recorded: **817**.

### Class B — applied correctly, missing its history record (6)

These are live in production. **Do not replay them.** They need a history
record, which is a separate and careful operation.

| Migration | Evidence it is applied |
|---|---|
| `20261120010000_pilot_seed_freezes_reasoning` | `ensure_pilot_decision_request_for_user` **present** |
| `20261128120000_price_target_tenant_uniqueness` | `price_targets_org_asset_type_key` **present** |
| `20261129140000_sec_organization_members_v_authoritative` | `organization_members_v` **present** |
| `20261130150000_platform_managed_ai` | `organization_ai_entitlements` + `organization_ai_budget_counters` **present** |
| `20261130150100_platform_managed_ai_functions` | all 8 functions **present** (`resolve_platform_ai_entitlement`, `reserve_platform_ai_budget`, `settle_platform_ai_usage`, `record_platform_ai_success`, `ops_*` ×4) |
| `20261130210000_platform_ai_safeupdate_where` | **present** — both `ops_set_platform_ai_config` and `ops_record_ai_credential_rotation` contain `where c.id = v_id` and the `'platform_ai_config has no row to update'` guard |

**A correction to my own first reading.** I initially recorded
`20261130210000` as unapplied, because a narrow regex (`where id *=`) did not
match. The deployed functions do carry the fix; matching on the migration's own
distinctive strings proved it. The lesson is the one CLAUDE.md already
records — a negative from a pattern match is not a measurement.

### Class C — committed and genuinely unapplied (5)

| Migration | What is missing | Release relevance |
|---|---|---|
| `20261125120000_terms_acceptances` | table `terms_acceptances`, `record_terms_acceptance`, `is_active_org_admin_of` — **all absent** | Legal readiness. Not a financial blocker |
| `20261201090000_price_history_cache_shared_source_allowlist` | **zero check constraints** on the table; no allowlist constraint | Provider licensing guard. **Material** |
| `20261202090000_f003b_simulation_promotion_requires_resolved_sizing` | `assert_simulation_sizing_resolved` + `trg_assert_simulation_sizing_resolved` — **both absent** | **Financial enforcement. The most material unapplied item** |
| `20261203020000_price_basis_and_instrument_identity` | new, in #406 | Stage 1 of the new workstream. **Not a release prerequisite** |
| `20261203030000_security_master_identity_tables` | new, in #406 | Stage 2 of the new workstream. **Not a release prerequisite** |

Verified absent in production: `issuers`, `issuer_names`, `securities`,
`security_relationships`, `assets.security_id`, `assets.listing_effective_from`.
Verified present, so the migration's dependencies hold: `is_platform_admin()`
and `platform_admins`.

### Class A / D / E / F

- **A (applied and recorded):** the 817 up to `20261116020000`.
- **D (partially applied or materially different):** **none found.** Every
  Class B migration matched its committed intent on the objects I checked.
- **E (superseded):** none.
- **F (proposed, not implemented):** the **corporate action registry** only.
  The issuer / security / listing tables moved from F to **Class C** — they are
  now written, isolated-tested and in #406.

### Sequencing note

`20261203020000` (mine) drops `price_history_cache_symbol_date_key` and adds
`price_history_cache_price_basis_check`. `20261201090000` adds a differently
named check constraint to the same table. **They do not conflict**, and either
order works. `20261203030000` touches neither table. Apply in version order
regardless.

### One forward-looking note on the policy guard

Once `20261203030000` is applied and the posture is re-captured, the four new
tables add SELECT policies whose `USING` is `true`. The policy guard classifies
a caller-free `USING` as a finding, and **for a tenant table that would be
correct**. For global reference data it is the intended posture, and
`rating_scales` is already a known finding of exactly this shape.

Expect the capture to need either an exemption entry or an accepted increase in
`KNOWN_UNRESOLVED`. **I did not pre-add an exemption**, because exempting a
table that does not exist yet is an unverifiable claim.

---

## 5. Edge Function deployment state

Read from the live API, not from the security capture.

| Function | Deployed | Deployed at | Source newer? | Verdict |
|---|---|---|---|---|
| `ai-chat` | **v41** | **2026-12-02** | no | **Up to date.** Entrypoint is a GitHub Actions runner path, so it came through CI |
| `seed-pilot-data` | **v19** | **2026-11-29** | no | Up to date |
| `market-news` | **v22** | 2026-11-09 | **yes, by one commit** | `d42a994c` retires Alpha Vantage from news. **Undeployed** |
| 13 others | various | | no | No change pending |

### The `Tenant policy guard` failure explained

It fails identically on `main` at `ace485fa` (run `47005337425`), so it is
pre-existing and independent of every open PR.

All three of its errors are check **A4**, "committed source is newer than the
deployed build", which compares git dates against a **frozen snapshot**:
`docs/audit/baselines/security-posture-capture.json`, `captured_at`
**2026-11-29T17:38:19Z**. Anything deployed since then looks undeployed to it.

| A4 error | Guard claims | Actually deployed | Verdict |
|---|---|---|---|
| `ai-chat` | v35, 2026-11-16 | **v41, 2026-12-02** | **false alarm** |
| `seed-pilot-data` | v13, 2026-10-19 | **v19, 2026-11-29** | **false alarm** |
| `market-news` | v18, 2026-11-09 | v22, 2026-11-09 | **real**, and low severity |

The one that mattered was `ai-chat`, because the "undeployed" commits included
`46d45b75 Gate the platform credential on the entitlement`. **I read the live
v41 build**: it contains the per-organization gate, including its own comment
that `platform_ai_enabled` is "the GLOBAL switch and is necessary but NOT
sufficient" and that it "fails closed on every shape of doubt". **The
entitlement gate is live. There is no platform-AI financial exposure.**

`market-news` is genuinely one commit behind. Production still calls Alpha
Vantage, gets an error, and falls through to **Finnhub**, which is the primary
provider (8 references against 1). Effect: wasted calls and slower news, not
broken news.

### The `db (live role-context verification)` failure explained

Not a defect. Its own output: `edge-authz-guard: 14 functions, 0 error(s), 1
warning(s)`, then both DB tiers report `UNVERIFIED ... None configured — not
skipping, not passing`, and it exits 3 saying *"No check found a problem, but
at least one could not actually run."*

**That is the fail-closed design working correctly.** It needs a
**non-production** project, and there is no staging database — which is why
`db` is not a required check. **It will stay red until a staging project
exists.** That is the standing verification limitation, and it is the honest
reason an "unverified database check" must not be read as a passing one.

---

## 6. The new material financial defect

**Ten held positions are valued on an incompatible price/quantity basis.**

| Symbol | Book mark | Latest close | Ratio | Position at the close |
|---|---|---|---|---|
| **BKNG** | 4,985.00 | **151.18** | **32.97×** | 546 sh → **$82,544** (book $2,721,810) |
| NFLX | 780.20 | 60.29 | 12.94× | 1,100 sh |
| DECK | 895.20 | 82.97 | 10.79× | 600 sh |
| **NOW** | 942.30 | **89.64** | **10.51×** | 2,526 sh |
| TTD | 108.30 | 14.94 | 7.25× | 5,500 sh |
| LULU | 385.70 | 104.39 | 3.69× | 2,200 sh |
| HUBS | 655.80 | 200.70 | 3.27× | 1,100 sh |
| NET | 108.20 | 324.20 | **0.33×** | 6,200 sh |
| AMD | 168.40 | 457.68 | **0.37×** | 7,500 sh |
| AVB | 177.81 | 68.14 | 2.61× | close dated 2026-08-24, **stale — a different fault** |

### Cause, established by three checks rather than assumed

1. **Control group.** AAPL 351, MSFT 472, COST 1,088.73, BRK.B 573.41, META
   643.86, V 431.95, JPM 326.26, KO 95.44 — internally coherent, correct
   relative magnitudes, all `yahoo_chart_v8` dated 2026-12-02. **The cache is
   live market data, not synthetic.**
2. **No discontinuities.** A day-over-day scan for any move beyond ±50% across
   BKNG, NOW, NFLX, DECK, TTD, NET and AMD returns **zero rows**. A raw series
   through a 33-for-1 split shows one enormous single-day drop; a back-adjusted
   one shows none.
3. **Whole-history restatement.** BKNG's 253 rows span 144.91–219.68 from
   2025-12-01, with **no $5,000 value anywhere**.

So `price_history_cache` holds **split-adjusted** series and
`portfolio_holdings` holds **unadjusted** share counts, and **neither records
which basis it is on.**

### Why it is not a release blocker

- **Demo-tenant seeded holdings.** Nobody is trading off them.
- **It cannot become a trade.** `assessSizingPrice` already refuses an undated
  book mark and `createAcceptedTrade` passes `allow_stale_basis: false`.
- **The release did not cause it.** The release made it *visible* by putting
  valuation on the market basis. Before, both sides were on the carrying basis
  and silently agreed.

### Why I did not fix it

Correcting the positions needs **verified split terms** from a registry that
does not exist yet. `32.97` is not a clean `33:1` — the book mark is a seeded
value from an unknown date and the stock has moved since — so inferring a ratio
from a price ratio would be exactly the error the brief forbids.

**Capture consequence:** these ten names show wrong market values on camera.
Keep them off camera; it is a documentation action, not an engineering one.

---

## 7. What was implemented

### Stabilization (#405)

Target proximity now measured against a resolved **market** observation.
`src/lib/signals/target-basis.ts` owns two rules once: `marketObservationFor`
(a `book_mark` is refused, **no fallback**) and `reachedCase` (current
proximity; a name that fell back below its target raises **no card**).

**The gate caught a hole in itself first.** The first draft re-implemented both
predicates locally and an injected carrying-price fallback left **all 19 tests
green**. That is why `target-basis.ts` is a module. Three injections against
the rewired suite, each caught.

### Security master foundation (#406)

- **Architecture assessment.** `assets.id` is a **tradable listing** with
  company research welded onto the same row and **no security layer**. **61
  tables** carry an FK to it, which settles the strategy as additive only.
  `isin`/`figi`/`mic` exist and are **empty on all 912 rows**; `exchange` is
  missing on **507**.
- **Reuse inventory.** `identity.ts` is **334 lines** and already does most of
  Stage 3. `price-adjustment.ts` already owns the split arithmetic, wired and
  tested. `eodhdSplits` is already integrated. Genuinely absent: issuer /
  security / listing tables, a corporate action registry, and **any FX at all**.
- **`basis-compatibility.ts`** — one pure predicate, no arithmetic, asked by the
  existing authority. Three injections caught.
- **`20261203020000`** (Stage 1) — additive, backfills nothing, **26/26 on
  ephemeral PostgreSQL**, and the harness **caught a real flaw in my own
  migration**: the first draft kept the old `UNIQUE (symbol, date)`, which made
  the new basis-aware index unusable.
- **`20261203030000`** (Stage 2) — the four identity tables, **59/59 on
  ephemeral PostgreSQL**, run **as the `anon` and `authenticated` roles** rather
  than as `postgres`, because a superuser bypasses RLS entirely and
  `FORCE ROW LEVEL SECURITY` does not change that.

### What Stage 2 enforces in the schema, not in convention

`relationship_type` is enumerated, never generic. A CHECK constraint makes
`same_issuer_different_class` carry **no ratio in any of the three ratio
columns**, so the database refuses to store a factor and **no reader can find
one to misuse**. Conversely `convertible_class` and `depositary_receipt` must
carry a ratio, because a DR with no ratio invites a 1:1 assumption that is
wrong for most DRs.

### Two flaws the Stage 2 harness found in my own tests

1. **I asserted a plain user's UPDATE and DELETE would raise. They do not.**
   Under RLS a false `USING` makes rows invisible to the statement, which then
   succeeds having touched nothing. My first draft reported the policy as broken
   when it was working. Fixed by asserting `ROW_COUNT` and the stored value.
2. **My non-vacuity probe dropped the insert policy and expected the write to
   succeed.** It did not — with RLS enabled and no INSERT policy the default is
   deny, so dropping the only policy **closes the gate harder**. That probe
   could never have distinguished a missing grant from a working policy. The
   probe that does **replaces the predicate with `true`**.

### A design correction, and an adjacent defect

The architecture doc specified a third new column, `listing_status`. **It was
not created**: the live CHECK on `assets.lifecycle_status` is already
`active`/`renamed`/`delisted`/`unresolved`, which **is** listing lifecycle, so a
second column would be two columns answering one question.

Establishing that surfaced a pre-existing defect, **recorded unfixed**:
`src/types/database.ts` declares `lifecycle_status` as
`emerging`/`active`/`playing_out`/`played_out`/`invalidated`, a different
vocabulary. **Production matches `identity.ts`, not `database.ts`.** The
generated types file would let TypeScript accept `'emerging'`, which the
database rejects, and reject `'delisted'`, which it requires.

---

## 8. Test results

| Check | Result |
|---|---|
| Full suite, both projects | **890 files / 16,025 tests / 0 failures** |
| #405 focused | 19 passed, 3 injections caught |
| #406 focused | 15 passed, 3 injections caught |
| Bounded signal suites | 1,221 (`unit-node`) + 994 (`unit`) |
| market-data suites | 470 passed |
| Isolated PostgreSQL, Stage 1 migration | **26/26** |
| Isolated PostgreSQL, Stage 2 migration | **59/59**, run as `anon` and `authenticated` |
| Committed `supabase/tests` suite, executed | **12/12**, injection caught |
| `npm run guard:policies` | **PASS**, 14 known findings, **0 new** |
| Typecheck | **8496**, exactly at ceiling; card surface **0** |
| Lint on added lines | **0** findings |

---

## 9. Closure ledger

### Stabilization release

| | Count |
|---|---|
| Remaining engineering work | **0** |
| Implementations awaiting PR review | 0 |
| **PRs awaiting merge** | **5** (#405, #404, #407, #408, #409 — all 5/5 required checks green) |
| Merged changes awaiting migrations | **3** (the release's own Class C) |
| **Migrations awaiting application** | **5** (3 release, 2 new workstream) |
| Edge Functions awaiting deployment | **1** (`market-news`, low severity) |
| **Frontend awaiting publication** | **1** (the whole release) |
| Configuration awaiting activation | 1 (`VITE_ACCESS_REQUEST_EMAIL`) |
| **Functionality awaiting production verification** | **all of it** |
| **Fully verified closed items** | **0** |

### Security master workstream

| Capability | State |
|---|---|
| Architecture assessment | **Designed, PR open (#406)** |
| Price basis identity + gate | **Implemented, isolated-tested, PR open** |
| **Issuer / security / listing tables** | **Implemented, isolated-tested (59/59), RLS + DB suite, PR open** |
| EODHD capability classification | **Not started** — needs decision D3 |
| Corporate action registry | **Designed** — the next unattended piece |
| Split reconciliation | **Not started** |
| Research scope model | **Designed** |
| Asset Workspace integration | **Not started** |
| Issuer exposure aggregation | **Not started** |
| ACT AI identity awareness | **Not started** |
| FX foundation | **Not started** — needs decision D5 |

**Production-verified closures across both workstreams: 0.** Merged code is not
a closed defect.

---

## 10. Exact approvals required from you

Nothing below can be done without you. Each is ready to execute.

### A1 — Merge the five PRs, in this order

```
#405  https://github.com/elockenvitz/Tesseract_v2/pull/405
#404  https://github.com/elockenvitz/Tesseract_v2/pull/404
#407  https://github.com/elockenvitz/Tesseract_v2/pull/407
#408  https://github.com/elockenvitz/Tesseract_v2/pull/408
#406  https://github.com/elockenvitz/Tesseract_v2/pull/406
```

Then close **#359** and **#356** as superseded.

Expected: all five required checks green on each. `Tenant policy guard` and
`db` will be red on every one; §5 explains why that is not a defect.

### A2 — Approve the migration dry run

**https://github.com/elockenvitz/Tesseract_v2/actions/runs/46990153079**

Still `status=waiting`. Gate: `production` environment, `required_reviewers` =
you. Inputs: `mode=repair`, `version=20261120010000`,
`sha=51c15d5b83fe91cdc0358571d77fd218bfdf09d8`,
`confirm_prod_ref=wfcebeagznzgeuyysbnt`, **`dry_run=true`**.

**It cannot apply a migration.** Steps 9-11 carry
`if: inputs.dry_run == false`, which fails closed on a string `"false"`, and 10
structural assertions in `npm run test:migration-gates` enforce that no
mutating line sits outside a guarded step.

### A3 — Accept the backup position

**Corrected figures.** The packet's step 1 says "0 cache rows since the
backup"; re-measured against the 2026-12-02 08:52:36 UTC backup:

| | Packet | **Now** |
|---|---|---|
| `price_history_cache` rows since backup | 0 | **237** (nightly ingestion, **regenerable**) |
| `accepted_trades` since backup | 0 | **0** |
| `simulations` since backup | 0 | **1** — the known Workbench row |

Conclusion unchanged: **no fresh backup needed.** But two limits stand:
**recovery is whole-database only** (PITR off), and **nobody has performed a
restore from these backups.**

**§14 asks me not to assume trades and holdings cover everything, and that is
fair.** I have not audited research, notes, recommendations or organization
data for writes since the backup. Those domains see far more routine editing
than trades do. **If you want a fresh on-demand backup before step 4, say so
and it becomes a one-minute step.** My recommendation: take it. It is cheap
insurance against a domain I did not measure.

### A4 — Run the coverage demo SQL

Three statements in `packet-addendum-coverage-and-nvda.md` §C, in the Supabase
SQL editor. MCP is read-only and stays that way. Exact pre-state, expected
counts, tenant safeguards, verification and rollback are all in that section.

**The real blocker there, which the video session did not report:**
`coverage_settings` has **no row** for the demo org, so `enable_hierarchy` is
falsy and the role UI never renders. **Populating `role` alone would change
nothing on screen.**

### A5 — Decisions I did not make for you

| # | Decision | Why it is yours |
|---|---|---|
| **D1** | The ten mis-based positions: leave them for Stage 5, or correct the seeded holdings now? | Correcting now means inventing split ratios |
| **D2** | `ZOOM` carries Zoom Video's name, has one 180-share holding and no cached close. Seeding error, or a real historical position to preserve as a delisted identity? | Only you know whether that holding was meant to exist |
| **D3** | A bounded EODHD **documentation** pass to establish which reference-data and corporate-action endpoints are in the current plan? No live calls | §4 asks for it; it is reading, not building |
| **D4** | GOOG and GOOGL each have their own `thesis`. Confirm the migration promotes **nothing** | The §12-compliant default, but a product call |
| **D5** | FX: build the minimal foundation now, or defer with a disclosure-on-missing rule? | "Safe" today may mean refusing to value a multi-currency book rather than converting |

---

## 11. Remaining blockers, separated

### Engineering defects

| Item | Severity |
|---|---|
| Ten positions on an incompatible basis | **Material**, demo tenant only, cannot become a trade |
| `ZM`/`ZOOM` probable misidentification | Low, needs D2 |
| `isin`/`figi`/`mic` empty on all 912; `exchange` missing on 507 | Data gap, not a code defect |
| `AVB` close stale since 2026-08-24 | Low, a freshness fault |
| **`src/types/database.ts` has the wrong `lifecycle_status` vocabulary** | **Low but real.** It declares `emerging`/`active`/`playing_out`/`played_out`/`invalidated`; production's CHECK is `active`/`renamed`/`delisted`/`unresolved`. TypeScript would accept `'emerging'` (DB rejects) and reject `'delisted'` (DB requires). `identity.ts` is correct. Found while designing Stage 2, **left unfixed** per scope discipline |

### Deployment dependencies

4 migrations unapplied · 1 Edge Function undeployed · the entire frontend
unpublished · migration history 9 behind, 6 of which are already applied.

### Licensing restrictions

EODHD is live at v9, **51 calls/24h, zero EODHD rows in the cache**,
entitlement **per-user not per-org**. No live access expanded. The corporate
action registry is designed to be fully testable against **mocked provider
responses**, so no stage of it depends on new licensing.

### Missing authoritative data

No verified split terms for the ten positions. No ISIN/FIGI/MIC for any asset.
No `org_chart_nodes` in the demo org. **No staging database**, which is the
standing reason `db` cannot pass.

### Unverified behaviour

**Everything.** Nothing is deployed, so no production behaviour has been
verified. The 40-criterion acceptance gate has not been re-run because it
cannot be until the release is live.

### Explicitly deferred

Automated merger and spin-off accounting · cash-in-lieu settlement · tax-lot
allocation · cross-listing relative value analytics · a security master admin
UI · multi-provider reconciliation tooling. All P2 in the architecture doc, by
design.

---

## 12. Recommended execution sequence when you return

1. **Merge** #405, #404, #407, #408, #406 in that order. Close #359, #356.
2. **Take a fresh on-demand backup** (A3 — my recommendation, because I did not
   audit the research and notes domains).
3. **Approve the dry run** (A2). Confirm it reports pending migrations and
   changes nothing.
4. **Apply the 4 Class C migrations** through the gated workflow, in version
   order. `20261202090000` (F-003b financial enforcement) is the most material.
5. **Decide the 6 Class B history records** — applied but unrecorded. Needs a
   deliberate `repair`, one version at a time, never a blind replay.
6. **Publish the frontend.** Verify by build SHA, not by eye.
7. **Verify the dashboard feed.** #405 changes which `target_hit` cards exist.
   Confirm NVDA no longer claims +19%, and that every remaining card's metric
   agrees in **sign** with its own chart.
8. **Run the coverage SQL** (A4), then check Coverage as the **demo identity**,
   not as a platform admin — coverage RLS is admin-only.
9. **Create a fresh demo simulation** per addendum 1 §E. The carrying-basis
   tell: MSFT 14.50 / COST 12.50 / V 11.50. Correct market basis: MSFT 16.74 /
   V 14.37 / COST 13.80. **V outranks COST only on the market basis.**
10. **Re-run the 40-criterion acceptance gate**, counting production-verified
    closures only.
11. **Answer D1-D5**, which unblocks Stages 3-5 of the new workstream.

---

## 13. What I will continue with unattended

Within existing authorization, and without touching production:

- ~~Stage 2: the issuer / security / listing tables.~~ **Done** — in #406,
  59/59 isolated checks, RLS with all four verbs, the DB suite executed and
  injected.
- Stage 4: the corporate action registry, with the idempotency constraint
  proven by a double-apply test.
- Each as its own focused PR, pushed, with migrations prepared but **not
  applied**.
- This document updated as each lands.

I will not: apply a migration, deploy a function, publish the frontend,
activate provider access, touch production data, or merge my own PRs.
