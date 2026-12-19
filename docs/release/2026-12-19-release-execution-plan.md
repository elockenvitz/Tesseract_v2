# Consolidated release execution plan

**Status: PREPARED, NOT EXECUTED.** No push, merge, deploy, Edge Function
release or remote migration has been performed. Netlify consumption this
engagement remains **0 credits, 0 builds, 0 deploys**.

Supersedes the evidence in `2026-12-19-security-release-manifest.md` where the
two disagree. One line in that document is retracted there and corrected here.

---

## 1. THE BLOCKER: the authorized staging migrations cannot be applied without a push

This is the finding that reshapes the whole assignment, and it is a
release-engineering fact rather than a security one.

Applying `20261219150000` and `20261219151000` to staging was authorized. The
approved mechanism **cannot be driven from here**:

| Write path to staging | State |
|---|---|
| Supabase **staging MCP** | `transaction_read_only = on` — verified, read-only by design |
| Supabase **Management API** | runs as `supabase_read_only_user` |
| `supabase db push` | forbidden outright by CLAUDE.md |
| `apply-migration.yml` | hardwired to production |
| **`apply-migration-staging.yml`** | **the approved mechanism — triggers only on a push to `staging` that changes `.github/apply-migration-staging.request`** |

There is no `workflow_dispatch`. The workflow's own header comment says
"`workflow_dispatch` ONLY", which is **stale** — the live trigger is
`on: push: branches: [staging]`. Worth correcting, separately, after the
release.

So the migration application *is* a push to `staging`, and a push to `staging`
*is* the consolidated staging deployment. They are the same operation. That
operation requires your approval (§6, §27), so the migrations could not be
applied in this window.

### What that blocks

Everything downstream of a populated staging database: authenticated staging
security acceptance (§9), populated-list deletion validation (§11), removal of
the two disposable lists, and compatibility testing against the *updated*
staging schema (§12). Each is prepared and each is listed in §7 below.

### A second, independent blocker on §9

Even with the migrations applied, authenticated acceptance could not proceed:

- **No authenticated test harness exists.** `grep -rl signInWithPassword` over
  `scripts/`, `supabase/` and `src/lib` returns **nothing**. Every staging
  verification script authenticates with `SUPABASE_SERVICE_ROLE_KEY`, which
  §9 correctly rules out as evidence — service_role bypasses RLS, so it can
  only ever prove the schema is reachable, never that a *user* is authorized.
- **Entering a password to authenticate is prohibited** for me, so I cannot
  drive a real seat even where one exists.
- **Staging holds 0 collaboration rows**, so the same-org and cross-org
  collaboration scenarios have no data to exercise and need disposable rows
  created first.

The minimum additional setup is specified in §7.

---

## 2. Credit arithmetic — the budget does not cover the plan

The staging Netlify site's configured production branch is `staging`
(`deploy_url: staging--tesseract-platform-staging.netlify.app`,
`context: "production"`, confirmed on the live deploy record). The build-ignore
script short-circuits before any skip logic:

```js
if (context === 'production' || branch === 'main') process.exit(BUILD)
```

So **`netlify-should-build.mjs` cannot skip a push to `staging`.** Every such
push is a full production-context build of that site. Last one took 341s.

The request-file mechanism's discipline is dry-run first, then apply. That is
two pushes, so:

| Operation | Pushes to `staging` | Builds | Credits |
|---|---|---|---|
| Dry run (inventory + plan, changes nothing) | 1 | 1 | ~15 |
| Apply both migrations | 1 | 1 | ~15 |
| **Staging subtotal** | **2** | **2** | **~30** |
| Consolidated production deploy | — | 1 | ~15 |
| **Total** | | **3** | **~45** |

**That is ~45, not the ~30 planned.** The gap is the dry run, which is one
build spent to change nothing.

Three ways to close it, for your decision:

1. **Accept ~45 credits.** Keeps the dry run. Of 221.3 credits, this leaves
   ~176. Recommended — the dry run is how the "already applied" and
   "undeclared pending version" checks get read before any DDL runs.
2. **Skip the dry run** — one push, `dry_run: false`, ~30 total. The
   workflow's own safety checks (production-ref refusal, ledger check,
   `expect_versions` reconciliation) all still run; only the human reading
   step is lost. Saves ~15 credits and the discipline the run log has
   followed for every prior apply.
3. **Both migrations in one run** — already assumed above. The apply step
   loops over `expect_versions`, and the run log shows a three-migration
   precedent ("2026-12-14 the three security migrations dry_run=FALSE"), so
   this needs no change and costs nothing.

I have assumed (1) and (3) throughout. Say the word for (2).

Note the header comment claims "exactly one migration per run; there is no
'apply everything' mode" while the implementation loops over the declared set.
The implementation is the safer design — the set is explicit and reconciled —
but the comment contradicts it.

---

## 3. Production migration reconciliation

Production's ledger carries **one** of the nine (`20261215210000`), and it is
the newest. Verified by object presence, because a ledger row is not evidence.

### Counting policies would have missed the drift

`portfolio_holdings` and `accepted_trades` each carry **4 policies on both
sides**. A count-based probe reports "no drift". Comparing
`md5(qual || with_check)` reports the truth:

| Table | Policy (production) | Production hash | Staging hash | Same? |
|---|---|---|---|---|
| `accepted_trades` | Accepted trades: org-scoped (SELECT) | `7eea30ae` | `7eea30ae` | **yes** |
| `accepted_trades` | Portfolio members or org admins can **delete** | `9ec5e19a` | `60d93ae2` (Execute authority required) | **NO** |
| `accepted_trades` | Portfolio members or org admins can **insert** | `b9bf9f63` | `783e21e9` (Execute authority required) | **NO** |
| `accepted_trades` | Portfolio members or org admins can **update** | `9ec5e19a` | `32ec0370` (org scoped) | **NO** |
| `portfolio_holdings` | all four | identical | identical | **yes — all 4** |
| `user_profile_extended` | `..._select_admin` | `b29c245e` `{authenticated}` | `08f603cb` `{public}` | **NO** |
| `team_access_requests` | Admins can view / update all | `b29c245e` | replaced by 4 scoped policies | **NO** |

Two consequences:

- **`20261214010000_holdings_write_portfolio_authority` is already satisfied in
  effect.** All four production holdings policies hash-match staging's
  post-migration state. Applying it is a drop-and-recreate of identical
  definitions: safe, and the ledger row is the only thing actually missing.
- **`20261214020000_accepted_trade_execute_authority` is genuinely absent.**
  Production's write policies are the pre-remediation ones and the
  `enforce_accepted_trade_execute_authority` trigger does not exist.

### A live production authorization gap

Production's `user_profile_extended_select_admin` and the two
`team_access_requests` admin policies share one predicate, with **no
organization term at all**:

```sql
EXISTS (SELECT 1 FROM users WHERE users.id = auth.uid() AND users.coverage_admin = true)
```

`coverage_admin` is a global boolean. Measured on production: **2 coverage
admins, in 2 organizations, reading 13 extended profiles and 20 access
requests spanning a 30-organization, 31-user tenancy.** Staging replaced this
with four coverage-admin / platform-admin scoped policies in December.

Bounded (two accounts, likely both internal) and real. It is the strongest
argument for doing the production catch-up before any pilot.

### Ordered sequence

| # | Migration | Production status | Dependencies | Compatibility | Verification | Recovery | Approval |
|---|---|---|---|---|---|---|---|
| 1 | `20261214000000_coverage_admin_org_scope` | absent (`is_coverage_admin_for_user` missing) | none | **superseded by #4** — creates `user_profile_extended_select_admin`, which #4 drops and recreates. Applying #1 alone leaves a half-scoped state | function exists; policy hash moves off `b29c245e` | `CREATE OR REPLACE` + policy recreate; prior definitions captured in this document | **required** |
| 2 | `20261214010000_holdings_write_portfolio_authority` | absent from ledger, **effect already present** | none | lowest risk in the set — identical definitions | 4 hashes unchanged | no-op | **required** |
| 3 | `20261214020000_accepted_trade_execute_authority` | genuinely absent | none | **real behavioural change**: tightens who may insert/update/delete an accepted trade. Verify the demo PM seat can still execute | trigger exists; 3 policy hashes match staging | drop trigger, restore 3 policies | **required** |
| 4 | `20261214030000_coverage_admin_org_scoped_authority` | absent | **#1** | supersedes #1; this is the one that actually closes the gap above | 4 policies scoped; 2 functions exist | as #1 | **required** |
| 5 | `20261215000000_correct_asset_sector_classifications` | absent; all 13 symbols still wrong | none | **WILL ABORT — see below** | 13 assets + positions corrected | transactional, self-reverting | **BLOCKED** |
| 6 | `20261215120000_brightwater_decision_link_and_approval_snapshots` | absent | none | **should NOT be applied** — see below | n/a | n/a | **recommend EXCLUDE** |
| 7 | `20261215190000_register_research_subject` | absent | none | superseded by #8 | function exists | drop function | **required** |
| 8 | `20261215200000_register_research_subject_fix_ambiguity` | absent | **#7** | the one the frontend needs | function resolves unambiguously | revert to #7 | **required** |
| 9 | `20261219150000_asset_lists_tenant_isolation` | absent | 1-4, 7, 8 applied; staging acceptance passed | removes cross-org access only | 32 assertions | recreate prior policies from the fixture file | **required, after staging** |
| 10 | `20261219151000_list_item_activity_cascade_integrity` | absent | **#9** | fixes the FK abort | populated delete succeeds | restore prior trigger body | **required, after staging** |

### #5 will abort on production — verified, not predicted

I ran the migration's own final assertion against production as a read:

```
symbol | position_sector | expected_from    | correct_to | update_touches | assertion_flags
V      | <NULL>          | Consumer Staples | Financials | false          | true
```

The UPDATE is guarded `p.sector is not distinct from f.expected_from`, so a
NULL sector is **skipped**. The assertion counts `p.sector is distinct from
f.correct_to` across every joined row, so it **counts that skipped row**:

```sql
raise exception 'ABORT: % snapshot position row(s) still hold a wrong sector.', bad;
```

One V position row with a NULL sector aborts the transaction and **none of the
13 corrections land**. Three-valued logic pulls the guard and the assertion
apart on exactly that row.

This is a known defect rediscovered independently; it is recorded here because
it sits in the middle of the catch-up sequence and will stop it. Smallest fix:
make the assertion ignore rows the UPDATE deliberately skipped. **Not written
in this change** — it is a migration edit, and §3 asked for reconciliation, not
remediation of the eight.

Demo impact: the wrong sector labels remain in production. Filming is from
staging, where they are corrected.

### #6 should be excluded from the production sequence

It contains no DDL — only `insert into decision_price_snapshots` and `update
accepted_trades`, scoped to Brightwater. **Brightwater does not exist in
production** (`select count(*) from organizations where id = '456942a9-…'` → 0).

It is demo seeding for an organization production does not have. At best a
no-op; at worst it writes snapshot rows against ids that resolve to nothing.
Production holds 17 `decision_price_snapshots` and 56 `accepted_trades` of real
data. **Recommend excluding it and never applying it to production.**

That reduces the catch-up from eight to **six**, one of which (#5) is blocked.

---

## 4. Production legacy-list compatibility

Reconfirmed by read, 2026-12-19 — the brief's figures are exact:

| | |
|---|---|
| total lists | **72** |
| `organization_id IS NULL` | **70** |
| — personal defaults | **62** |
| — ambiguous legacy (non-default) | **8** |
| organization-scoped | **2** |
| owners not members of their own list's org | **0** |

### A retraction

I reported that six production owners would be locked out of their own lists by
the new gate. **That was wrong.** My simulation reproduced the gate's logic
without `users_share_active_org`'s `p_a = p_b` short-circuit, which already
returned true for the owner-reading-own-list case. The six owners with no live
membership are real; the lockout was not.

The injection test is what corrected it: deleting the clause I had just added
"to fix" the problem broke nothing, twice. A suite that passes with and without
a safeguard is not evidence of the safeguard.

What the episode did surface is real: that short-circuit made
`users_share_active_org(X, X)` return true for a user whose only membership had
EXPIRED, while `is_active_member_of_org` returned false for the same person —
in a function documented as requiring an active membership on both sides. It is
now removed, the owner exemption is stated in `list_org_gate` where it is
visible, and **assertion 32 pins the helper's contract directly** so the
short-circuit cannot come back unobserved.

Net authorization is unchanged. One helper stopped contradicting itself.

### Compatibility conclusion

- Legitimate owner access: **preserved** (0 owners outside their list's org;
  personal owners exempt by authorship).
- Personal default behaviour: **preserved** — no backfill, no deletion, no
  reassignment, no visibility expansion.
- Ambiguous legacy records: **preserved and not widened.** They stay
  owner-only; the gate cannot make a null-org list reachable by an
  organization.
- Revocation: effective on org lists, correctly inert on personal ones.
- Multi-membership users: authority comes from the row's `organization_id`,
  never from the session's selected org.

No production record requires reconciliation before the list migrations. No
blanket legacy carve-out was introduced.

---

## 5. Frontend release candidate

Commit **`bee6befd`**, branch `release/assets-write-surface-manifest`.

| Comparison | Ahead | Behind |
|---|---|---|
| `origin/release/assets-write-surface-manifest` | 114 (115 once this plan commits) | 0 |
| `origin/staging` | 121 | 0 |
| `origin/main` | 403 | 0 |

447 files differ from `origin/staging`, but **245 are `public/logos` image
assets**. Real code is ~160 files across `src/components` (80), `src/lib` (57),
`src/hooks` (12), `src/pages` (9).

### Screened against the §15 exclusion list

| Looked for | Found |
|---|---|
| Netlify / CI / branch config changes | **none** — `netlify.toml` untouched |
| Unexpected configuration changes | `package.json` (+2 test scripts), `vitest.config.ts` (+3 test-gating entries), `.github/workflows/release-manifest.yml`. All narrow and in-scope |
| Global navigation changes | **none** — verified by path filter over header/tab/workspace/router/Layout/Sidebar |
| Unapproved migration dependencies | 2 (both the authorized ones) |
| Type-error ceiling / unscoped baseline changes | **none** — ceiling 8026 unchanged, `known-unscoped-queries.json` byte-identical |
| Development-only instrumentation | none found |
| Synthetic prototype content in product paths | none found |

### Local validation at this candidate

| Gate | Result |
|---|---|
| `guard:types` | **PASS** — 8018/8026, 0 errors in changed files |
| `npm run build` | **PASS** — built in 49.34s |
| `guard:unit` | **PASS** — 901 files, 15,601 tests |
| `guard:tdz` | **PASS** — 178 files, 0 violations |
| `legal:publish:build` | exits 0, publishes nothing (intended) |
| Full suite | 991 files: 987 pass, **4 fail**; 17,710 tests: 17,705 pass, **1 fail**, 4 skipped |
| List isolation SQL, 32 assertions | **32 PASS / 0 FAIL** |

### The full-suite failure was a deploy blocker, not noise

`src/lib/guards/__tests__/unit-scope.test.ts:201` has been carried as
"pre-existing and environmental" alongside three Storybook/chromium failures.
It was neither. `guard:unit` fails closed on an unclassified test directory and
is the **first command in the Netlify build command** —
`legal:publish:build && guard:unit && guard:tdz && build`. The consolidated
staging deploy would have consumed ~15 credits and gone red before Vite ran.

Fixed in `bee6befd` by gating `src/lib/logos` (the directory, not the
threshold). The remaining 3 failures are Storybook/chromium environment
failures that **no release gate runs**.

---

## 6. Database and frontend dependency matrix

| Frontend capability | Requires | Staging | Production | Order |
|---|---|---|---|---|
| Asset registration | assets write-surface closure (`20261215210000`) | yes | **yes** | satisfied |
| Research subject layer | `register_research_subject()` (#7+#8) | yes | **NO** | **DB first** |
| Coverage org scoping | #1+#4 | yes | **NO** | DB first |
| List organization security | `20261219150000` | **no** | no | DB first |
| List deletion (populated) | `20261219151000` | **no** | no | DB first |
| Saved-screen persistence | `asset_lists.content_mode`, `screen_criteria` | yes | **yes** | satisfied |
| Screen-to-list creation | the same columns | yes | yes | satisfied |
| Portfolio access | holdings policies (#2) | yes | effect present | satisfied |
| Investment execution authority | #3 + trigger | yes | **NO** | DB first |
| ACT AI refusal messaging | `ai-chat` redeploy | **no** | no | **function first** |
| ACT AI valuation/research context | `_shared/*` + `ai-chat` redeploy | no | no | function first |
| Portfolio sector exposure labels | #5 (**aborts**) | yes | **NO** | blocked |

**Frontend-first is safe for everything in this candidate.** Every list change
degrades to the current behaviour without its migration: the new policies only
*remove* access, so shipping the frontend first changes nothing about what a
user can reach. The one asymmetry is `register_research_subject` — the subject
layer is already shipped in the frontend and its RPC is missing from
production, which is a **pre-existing** condition of the deployed app, not
something this release introduces.

Nothing in this candidate assumes a database contract production will not have
after the sequence in §3.

---

## 7. Deferred acceptance — prepared, not performed

| Required by | Scenario | Blocked on |
|---|---|---|
| §9 | 13 negative + 9 positive authenticated scenarios | migrations applied **and** an authenticated harness |
| §9 | multi-organization identity behaviour | a second real seat |
| §10 | Brightwater ↔ Kestrel bidirectional isolation | authenticated seats |
| §10 | unauthorized research / portfolio / coverage / recommendation access | authenticated seats |
| §11 | empty + populated disposable list deletion | `20261219151000` on staging |
| §11 | unauthorized deletion denial | as above |
| §11 | removal of `ZZ Screen To List Check` / `ZZ Screen Engine Check` | populated deletion working |
| §12 | compatibility against the updated staging schema | migrations applied |

**Minimum additional setup**, so this is actionable rather than a complaint:

1. A second staging seat in a different organization from Brightwater, with its
   password held by you — never passed through a transcript.
2. A harness that reads two seats' credentials from the environment and drives
   PostgREST as each, so the suite runs in CI with no credential in a
   transcript or an argument. Not written; it is new test infrastructure and
   §24 bars initiating it without need. Say if you want it and it is a
   contained piece of work.
3. Disposable collaboration rows in staging (currently 0), created by the
   existing seeding path once write access exists.

Until all three exist, **tenant isolation on the real Supabase boundary is
proven for 32 assertions on a faithful local reconstruction and for nothing
on a hosted database.** The fixture reproduces the live policies, helpers,
triggers, cascade edges and `auth.uid()` verbatim; it does not reproduce
PostgREST, the grants matrix, real JWTs, or the other 308 relations.

---

## 8. Rollback and recovery

| Operation | Transactional | Reversible | Recovery |
|---|---|---|---|
| Staging migration (either) | yes, `--single-transaction`, `ON_ERROR_STOP=1` | yes | failure leaves no partial state; prior policies captured verbatim in `supabase/tests/asset-lists-tenant-isolation-fixture.sql` |
| Production #1-#4, #7-#8 | yes, per migration | **forward-fix only** | `CREATE OR REPLACE` + policy recreate. Reverting means re-creating the *old* definitions, i.e. restoring a known gap — do that only to restore availability, never as a default |
| Production #5 | yes | self-reverting | it aborts; nothing lands |
| Edge Function deploy | no | yes | redeploy the prior commit; each function is independent |
| Frontend deploy | no | yes | Netlify "publish deploy" on the previous deploy — **no build, no credit** |
| Disposable list deletion | yes | **no** | permanent; two named records only |

Two things not to assume:

- **Restoring a previous frontend deploy does not reverse a migration or a
  function deploy.** They are independent lanes and roll back separately.
- **An availability problem caused by a security migration is not a reason to
  reinstate an insecure policy.** The list migrations only remove access, so
  the failure mode is "someone cannot see something", not data loss. Capture
  who, what, and the denied request first; the fixture file holds the prior
  definitions if a deliberate revert is chosen.

If an unexpected extra Netlify build fires, do **not** auto-retry. Each retry
is another ~15 credits.

---

## 9. Release blockers, classified

**Critical security blockers**
- Eight → six production migrations outstanding, one of them (#5) aborting
- Live global `coverage_admin` read across a 30-organization tenancy
- `accepted_trades` write authority absent from production
- List organization isolation applied nowhere

**Production release blockers**
- Staging acceptance not performed (§7)
- #5 aborts and needs a fix before the sequence can run to completion

**Hosted staging acceptance blockers**
- The two migrations are unapplied
- No authenticated test harness; no second seat; 0 collaboration rows

**External-pilot blockers**
- All of the above, plus production-specific authenticated verification

**Demo-production dependencies** (a later workstream, untouched here)
- `portfolio_trade_events` / `trade_event_rationales` records
- NVDA/AMZN ACT AI conversation association
- Production sector labels (blocked behind #5)

**Unverified acceptance**
- Cross-surface price and valuation basis consistency
- Research contribution, recommendation submission, safe decision approval

**Post-launch technical debt**
- `MAX_IDS = 300` — bites only a list of >300 members; none exists
- ~696 of 912 production assets never ingested — a disclosure, and the
  screening engine already makes it truthfully
- `is_member_of_org` ignores `expires_at` (schema-wide; the list policies use a
  stricter helper)
- `apply-migration-staging.yml`'s header contradicts its own trigger and its
  one-migration-per-run claim
- The org-scope scanner is static only

---

## 10. Approvals

### A. Staging — one checkpoint, two pushes

| | |
|---|---|
| Source commit | `bee6befd` (+ the request-file edit, prepared on request) |
| Target branch | `staging` |
| Operation | `git push origin bee6befd:staging`, then a second push editing only `.github/apply-migration-staging.request` |
| Request payload | `version: "20261219150000"`, `expect_versions: ["20261219150000","20261219151000"]`, `confirm_staging_ref: "pdajkwtrrjcqnjsyvyqt"`, `pooler_host: "aws-1-us-east-1.pooler.supabase.com"`, `pooler_port: "5432"`, `dry_run: true` then `false` |
| Edge Function prerequisites | **none** |
| Netlify site | `tesseract-platform-staging` |
| Builds | **2** (the ignore script cannot skip a `staging` push) |
| Credits | **~30** of 221.3 |
| Security acceptance status | local only — 32 assertions on a reconstruction |
| Known blockers | authenticated acceptance still needs a second seat and a harness |
| Required hosted validation | §20's plan, against the deployed URL and not localhost |

### B. Production — after hosted staging acceptance

Migrations in order **#1, #2, #3, #4, #7, #8**, then `20261219150000`,
`20261219151000`. **Excluding #6** (Brightwater demo data; the org does not
exist in production) and **holding #5** until its assertion is fixed.

Edge Functions, in order: **`ai-chat`** (carries the refusal mapping and five
changed `_shared` modules), then **`yahoo-chart-proxy`** (`provider-symbol`).
`seed-pilot-data` changed but is seeding-only and not required.

Then one consolidated production frontend deploy (~15 credits), deploy-identity
verification by build SHA, smoke testing, and authenticated production
acceptance.

### C. Decisions

1. Credits: accept **~45** (keep the dry run), or **~30** (skip it)?
2. Confirm **excluding #6** from production permanently.
3. Authorize a **fix to #5's assertion**, or defer the sector correction?
4. Want the **authenticated test harness** built (contained, new test
   infrastructure, needs a second seat whose password stays with you)?

---

## 11. Confirmation

- 0 pushes, 0 merges, 0 Netlify builds, 0 deploys, 0 previews, **0 credits**.
- 0 Edge Function deploys, 0 remote migrations, 0 remote RLS changes, 0
  production data modifications.
- No Netlify, GitHub, CI/CD, environment or release-gate configuration changed.
- No elevated credential used to establish user-level security evidence; every
  authorization assertion runs as an ordinary authenticated identity.
- Production read over a connection with `transaction_read_only = on`, verified
  before reading. Staging likewise.
- No secret read, printed, echoed or passed as an argument.
- Working tree clean.

---

# Staging release — EXECUTED 2026-12-19

Two authorized pushes, both landed. Netlify consumption: **0 credits** (see
"The frontend is not deployed" below). Verified staging results replace the
projections above.

## Push 1 — `057cd12a..d2216bf1` (dry run)

| | |
|---|---|
| Migration workflow | run `50509797361`, **success** |
| Target | `postgresql://postgres.pdajkwtrrjcqnjsyvyqt@aws-1-us-east-1.pooler.supabase.com:5432/postgres` |
| Migration sha256 | `08ecdeea187d0a4e0f8f2cacc05b46494b1ce8e6eec3a4240b596663a7cd04f3` |
| Declared | `20261219150000 20261219151000`, both confirmed absent from the ledger |
| CLI "pending" | 306 versions — why `expect_versions` exists; `migration up` would have applied all of them |
| Result | `DRY RUN. Nothing was changed.` |
| Confirmed by read | 0 declared versions in ledger, `list_org_gate` absent, `asset_lists` 4 policies, collaborations 2 |

## Push 2 — `d2216bf1..c4bf9f87` (apply)

Run `50511529993`, **success**.

```
── Applying supabase/migrations/20261219150000_asset_lists_tenant_isolation.sql
── Applied and recorded 20261219150000
── Applying supabase/migrations/20261219151000_list_item_activity_cascade_integrity.sql
── Applied and recorded 20261219151000
Newly recorded by this run: 20261219150000 20261219151000
Confirmed applied on pdajkwtrrjcqnjsyvyqt: 20261219150000 20261219151000
```

Verified independently by read: ledger 2, helpers 4, `asset_lists` 4 policies,
`asset_list_items` 4, `asset_list_collaborations` 4 (was 2), reassignment
trigger 1, `log_list_item_activity` carries both `search_path` and the cascade
guard, `assets` unchanged at 39.

## Authenticated acceptance — the actual requirement

`scripts/staging/auth-tenant-isolation.mjs`, real user sessions via
`generateLink` → `verifyOtp`, never `service_role`. Phase is detected from the
database, not declared.

| Phase | PASS | FAIL | KNOWN-OPEN | UNVERIFIED |
|---|---|---|---|---|
| baseline (before) | 23 | 0 | 8 | 2 |
| applied (after) | **33** | **0** | **0** | 1 |

The self-test is what makes the denials mean anything: S2 plants a row no seat
may read and confirms the owner seat cannot read it, so the clients are
genuinely `authenticated`. Without it every "denied" result is unfalsifiable.

All eight baseline KNOWN-OPEN results became denials, most with `42501`:

| | Baseline | Applied |
|---|---|---|
| N1 cross-org reads the list | OPEN | PASS |
| N2 cross-org reads the items | OPEN | PASS |
| N4 bystander reads a private list | OPEN | PASS |
| N8 cross-org adds an item | OPEN | PASS 42501 |
| N11 stamp a foreign organization | OPEN | PASS 42501 |
| N12 move a list between orgs | OPEN | PASS 42501 |
| N13 strip the organization off | OPEN | PASS 42501 |
| D1 delete a populated list | OPEN (FK) | PASS, deleted |

Plus R1 revocation (expired member loses the list despite a live share), R2
(the real seat's expiry restored to its original value), R3 (the personal-list
owner exemption survives revocation), D2 (deleting a list did not touch the
securities: assets 39 → 39), D3 (removing one item still records its audit row).

**M1 remains UNVERIFIED**: no user on staging belongs to more than one
organization. Multi-org behaviour is untested and cannot be claimed.

## The frontend is NOT deployed

Push 1 triggered no Netlify build. The staging site still serves the
2026-12-16 build (`index-G3WZJ5xf.js`; the candidate builds
`index-Boce4kc7.js`). The earlier projection that each staging push costs ~15
credits was wrong — inferred from the build-ignore script's logic without
verifying that a push triggers a build on that site, and under-weighting
`deploy_source: "api"` on the last deploy.

Consequence: the migrations tightened policies under an OLDER frontend than the
one validated. Checked in that direction before applying, and safe:

* every `asset_list_items` insert site in the deployed build sets
  `added_by: user?.id`, so the new WITH CHECK pin passes
* neither the deployed build nor the candidate ever updates
  `asset_lists.organization_id`, so the new trigger cannot break either
* the new policies only remove cross-organization access

**Hosted staging acceptance (§11) is therefore not performed.** It cannot be:
the deployed build is not the release candidate. This is an open blocker, not a
pass.

## Production manifest — reconciled

| Migration | Decision |
|---|---|
| `20261214000000` coverage_admin org scope | APPLY — prerequisite |
| `20261214030000` coverage_admin org-scoped authority | **APPLY — closes the live production gap.** Replaces the unscoped `EXISTS(users WHERE coverage_admin)` with `is_coverage_admin_for_org()`, derived from `org_chart_node_members` on a node owned by that org, honouring `coverage_admin_blocked`. Measured live: 2 coverage admins, 2 orgs, 13 extended profiles, 20 access requests |
| `20261214010000` holdings write authority | **Ledger row only.** All four `portfolio_holdings` policy hashes are identical between environments — a no-op in effect. Do NOT replace equivalent policies. Ledger reconciliation needs separate approval and a verified procedure |
| `20261215000000` sector corrections | **EXCLUDE — superseded.** Aborts on production (one NULL-sector `V` position row). File preserved unchanged because it is already in the staging ledger |
| `20261219152000` sector assertion fix | **APPLY in its place.** Same guarded corrections, assertion that agrees with the guard. Idempotent on staging |
| `20261215120000` Brightwater snapshots | **EXCLUDE — not applicable.** No DDL; only `insert into decision_price_snapshots` / `update accepted_trades`, and Brightwater does not exist in production (0 rows). File preserved, rationale recorded, NOT marked executed. Verified no later migration references `decision_price_snapshots` or `decision_request_id` |
| `20261219150000`, `20261219151000` | APPLY — validated on staging above |

## Not done, and why

* **Hosted staging acceptance** — the candidate is not deployed. Needs a
  frontend deployment, which needs a mechanism and approval.
* **`ZZ Screen To List Check` (14 items) and `ZZ Screen Engine Check`** —
  deletion is now validated (D1 passed), but removing them needs a write to
  staging. MCP access is read-only and both authorized pushes are spent.
* **Two `ZZ AUTHTEST` fixture lists remain** —
  `ZZ AUTHTEST org list 1797696952628` (1 item, from the baseline run, whose
  teardown hit the FK bug that was still live at that moment) and
  `ZZ AUTHTEST to share 1797697980496`. The teardown counts failed deletes
  without reporting their error, so the cause is not established. That is a gap
  in the harness.
* **M1 multi-org** — no multi-org identity exists on staging.
