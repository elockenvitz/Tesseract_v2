# Production release sequence

**Status: PREPARED, NOT EXECUTED.** Nothing in this document has been run
against production. Every step needs your explicit approval for that step.

Measured 2026-12-13 against production (`wfcebeagznzgeuyysbnt`) over a
read-only connection (`transaction_read_only = on`, verified before reading).

---

## Why this exists now, and not later

The `Tenant policy guard` job on staging CI is red, and it is **not** red for a
reason any code change of mine can fix. Its failing step is `sec:posture`, and
all ten findings are the same class:

> `ERROR [A4] <function>: committed source is NEWER than the deployed build.
> An UNDEPLOYED change — if any of it is a security fix, production is not
> running it.`

So one of the four gates can only go green by **deploying to production**. That
is the authorization you hold, not me. The other three gates are fixed in PRs
#560, #561 and #562.

The guard is right to fail. The drift is real and some of it is large.

---

## What is actually out of date

### A. Six migrations are unapplied

Production's ledger stops at `20261207230000`. The repo has six beyond it.

A missing ledger row proves nothing on its own — this repository has 830 ledger
rows against 379 files, so the ledger and the schema disagree routinely. So
each one was verified by asking whether its **objects exist**. All six are
genuinely absent:

| Migration | Object checked | Present on production |
|---|---|---|
| `20261210120000_calendar_oauth_state` | `public.calendar_oauth_states` table, `consume_calendar_oauth_state()` | **no / no** |
| `20261211170000_accepted_trade_price_provenance` | `accepted_trades_price_gated_idx` | **no** |
| `20261211190000_verified_unapplied_actions_batch` | `verified_unapplied_actions_for_assets()` | **no** |
| `20261211210000_holdings_snapshot_totals_derived` | `recompute_holdings_snapshot_totals()` + 4 triggers | **no / 0 of 4** |
| `20261212000000_corporate_action_consideration` | `corporate_actions_successor_security_id_idx` | **no** |
| `20261212001000_roku_avb_identity_and_events` | (data migration) | **not applied** |

### B. Ten Edge Functions run older code than the repo

| Function | Deployed | Source | Drift |
|---|---|---|---|
| `calendar-oauth-callback` | v17, 2026-01-24 | 2026-12-10 | **~319 days** |
| `fetch-stock-prices` | v17, 2026-02-05 | 2026-12-10 | **~308 days** |
| `sso-token-exchange` | v18, 2026-02-24 | 2026-12-10 | **~289 days** |
| `workflow-automation` | v18, 2026-09-13 | 2026-12-10 | ~87 days |
| `calendar-oauth-start` | v18, 2026-10-03 | 2026-12-10 | ~68 days |
| `calendar-sync` | v19, 2026-10-19 | 2026-12-10 | ~51 days |
| `yahoo-chart-proxy` | v19, 2026-11-08 | 2026-12-13 | ~34 days |
| `seed-pilot-data` | v20, 2026-11-29 | 2026-12-12 | ~13 days |
| `market-news` | v23, 2026-11-09 | 2026-11-20 | ~10 days |
| `ai-chat` | v44, 2026-12-08 | 2026-12-11 | ~3 days |

### C. Three functions are registered but not deployed at all

`holdings-api`, `attention`, `holdings-sftp-sync` appear in
`supabase/functions/authz-registry.json` but have no deployment. These are
`WARN`, not `ERROR` — a function that does not exist cannot be exploited — but
`holdings-api` is a real ingestion path, so its absence is worth understanding
before you assume the registry is wrong rather than the deployment.

---

## The ordering constraint that matters

**`calendar-oauth-start` and `calendar-oauth-callback` must not be deployed
before migration `20261210120000`.**

Their committed source reads and writes `public.calendar_oauth_states`, and
that table **does not exist on production**. Deploying the functions first
replaces two working (if ancient) builds with two that fail on their first
request. Migration first, functions second, or neither.

This is the only hard ordering dependency I found between the two lists. It is
also the reason to do this as a sequence rather than a single "deploy
everything" action.

---

## Phase 1 — close the drift (no new behaviour)

This phase ships only what is already written, reviewed and running on
staging. It is what turns the fourth gate green.

**Do not combine it with Phase 2.** If something breaks, you want to know
whether it was the backlog or the security change.

### 1.1 Take a restore point

Daily backups exist (confirmed; the dashboard is the truth here), but **PITR is
off**, so the recovery granularity is a day, not a minute. Before any DDL,
confirm the most recent backup's timestamp in the dashboard and write it down.
If PITR matters to you for this release, turning it on is a paid change and
your decision — not something I would do silently.

### 1.2 Apply the six migrations, oldest first, one at a time

In ledger order: `20261210120000`, `20261211170000`, `20261211190000`,
`20261211210000`, `20261212000000`, `20261212001000`.

**Never through MCP, and never `supabase db push`.** Each statement is a
production DDL that needs your approval for that statement. After each one,
re-run the object check for that migration (the table in section A) and confirm
it flipped to present.

Watch `20261211210000` specifically: it installs four triggers that take
ownership of `portfolio_holdings_snapshots.total_market_value` and
`total_positions`. Four code paths currently write those columns themselves
(`holdings-api`, `holdings-sftp-sync`, `src/lib/services/holdings-snapshot-write.ts`,
and the staging seeder). Once the triggers are live, those writes become
redundant but not harmful — the trigger corrects them in the same window.
Removing them is a **follow-up gated on this migration**, not part of this
release. The ownership ratchet in
`scripts/__tests__/holdings-snapshot-totals-owner.test.mjs` records all four.

### 1.3 Deploy the ten Edge Functions

Deploy `calendar-oauth-start` and `calendar-oauth-callback` **after** 1.2
succeeds, for the reason in the ordering section.

Verify each by its build SHA, not by its version number. `version` moves
without a redeploy, so a version bump is not evidence that your code shipped —
pin and compare `ezbr_sha256`. A batch of merges deploys once, so check the
SHA of the deploy you actually triggered.

### 1.4 Re-run the gate

`npm run sec:posture` should drop from 10 ERRORs to 0. The three `A5` WARNs
(section C) will remain until those functions are either deployed or removed
from the registry, and the `B3` WARN (six views granting SELECT to `anon`)
is unrelated and pre-existing.

### 1.5 The UNVERIFIED line is a separate decision

`sec:posture` also reports:

> `UNVERIFIED — the posture capture was NOT refreshed in this run, so every
> check speaks for the capture file rather than for production.`

The cause: the capture needs `SUPABASE_ACCESS_TOKEN`, that secret is scoped to
the `production` GitHub environment, and the CI job declares no environment, so
it receives an empty string.

The obvious fix — add `environment: production` to the job — would give **every
pull-request run** access to a production-scoped, account-wide management
token. I am not making that change on my own initiative. That is a widening of
blast radius, and the right call may instead be a separate read-only token, or
accepting UNVERIFIED on PR runs and refreshing the capture on a schedule.
Flagging it as a decision for you rather than a defect for me.

---

## Phase 2 — the security fixes

**Not ready. Do not schedule this yet.** The investigation is complete and
recorded, but no migration has been written, so there is nothing here to
approve. Listing the intended content so the sequence is visible:

| Item | What production currently permits | Shape of the fix |
|---|---|---|
| Trade execution authority | An analyst who is merely a portfolio **member** can insert, update and delete `accepted_trades`, `trade_batches` and `portfolio_trade_events`. Two Brightwater seats committed a real trade through the API during acceptance. | Narrow all four verbs to the canonical PM rule already stated in the product: `portfolio_team.role in ('portfolio manager','pm')` **or** `portfolio_memberships.is_portfolio_manager` **or** org admin. Every one of the ten execution paths needs a negative test, not just the insert. |
| `portfolio_holdings_positions` | INSERT/UPDATE are `organization_id = current_org_id() OR is_platform_admin()` — **org-wide, with no portfolio check at all**. | Add the portfolio predicate. This is the weakest of the holdings policies and the one least likely to be noticed. |
| Cross-org admin read | Three policies test `users.coverage_admin = true` with **no organization scoping**, so a coverage admin would read `team_access_requests` and `user_profile_extended` across unrelated tenants. Latent today: no seat holds the flag, and the authority trigger blocks self-granting. | Scope each to a shared organization. |
| `users.user_type` | Self-writable. All three demo seats set their own `user_type` to `'Compliance'` during acceptance. It grants nothing server-side today, which is the only reason this is not already a breach. | Add it to `enforce_user_authority_columns`, which already blocks `coverage_admin`, `is_active` and `is_pilot_user`. |
| Ops/Compliance role resolution | `resolveOrgRole` compares `=== 'ops'` and `=== 'compliance'`, but the `users.user_type` CHECK permits only `'Operations'`, `'Compliance'`, `'Investor'` — capitalised. **Those branches can never match.** | Fix the comparison. Note this is the frontend counterpart of the row above: today the field is both unprotected and unread. |

Each lands as its own PR with its own cross-org and removed-member tests, per
the tenant-isolation rule. Phase 2 reaches production only after each one has
run against staging with real authenticated sessions.

---

## What this release does NOT include

- Any schema or data change for the Brightwater demo. That is staging only.
- Company logos. Blocked pending the licensing answer in
  `docs/company-logo-sources.md`.
- The ACT AI and Asset Page / Lists / All Assets proposals. Those are design
  documents for your review, not deployments.
- PITR, or any other paid infrastructure change.
