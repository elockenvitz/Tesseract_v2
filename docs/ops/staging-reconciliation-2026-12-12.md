# Staging reconciliation — 12 Dec 2026

Measured against `pdajkwtrrjcqnjsyvyqt` (staging) and `wfcebeagznzgeuyysbnt`
(production) through read-only SQL on 2026-12-12. Every number below came from
a query, not from a config file or a previous document.

**Verdict first: staging is not stale, it is pre-remediation. It cannot host
the release candidate, the authenticated acceptance tests, or the recording
session until its schema and its policies are brought to production parity.
Patching it forward is the wrong fix, and the right fix needs one credential I
do not have.**

---

## 1. The finding that decides everything else

### Staging's row-level security predates the tenant-isolation work

| | staging | production |
|---|---|---|
| Policies in `public` | 897 | 961 |
| **Policies that are `USING (true)` or `WITH CHECK (true)`** | **101** | **22** |
| …of those, reachable by `authenticated` / `anon` / `public` | **100, across 59 tables** | — |
| Policies referencing `current_org_id()` | 221 | 289 |
| Policies referencing `is_member_of_org()` | 0 | 13 |
| `SECURITY DEFINER` functions executable by `anon` | **248 of 262** | 118 of 332 |

The 59 tables carrying an unconditional policy on staging include
`assets`, `asset_checklist_items`, `asset_team_members`, `decision_reviews`,
`contribution_summaries`, `platform_ai_config`, `trade_queue_comments`,
`trade_queue_votes`, `user_asset_widgets`, `user_asset_priorities`,
`portfolio_checklist_items`, `tdf_trade_proposals` and the whole allocation
cluster.

### And it is missing the column that ownership is derived from

Staging lacks `organization_id` on **20 tenant tables** that have it in
production:

```
allocation_team_members   analyst_estimates        analyst_ratings
asset_checklist_items     asset_lists              asset_models
asset_notes               asset_team_history       asset_team_members
contribution_summaries    custom_notebook_notes    decision_reviews
model_versions            portfolio_notes          price_target_outcomes
theme_notes               trade_queue_items        user_asset_priorities
user_asset_widget_values  user_asset_widgets
```

That is the `organization_id` CLAUDE.md §5 requires every org-owned entity to
ship with. Its absence is why the policies are unconditional: there was
nothing to scope them to when they were written.

### Why that combination matters right now

`tesseract-platform-staging` is on the `nf_team_dev` plan with
`requiresPassword: false` and `requiresSSOTeamLogin: false` — **publicly
reachable with no gate**. A Supabase frontend necessarily ships its
publishable key, so anyone who opens the site holds a valid `anon` JWT.

Today the blast radius is near zero: staging holds **1 auth user, 3
organizations, 0 portfolios, 10 assets, 0 price rows, 0 platform admins**.
There is nothing there to take.

The moment synthetic client-shaped data is seeded into it, that stops being
true. **Seeding staging before the policies are fixed is the step that turns a
harmless empty database into a public one.**

One thing that is *not* a problem: staging still carries
`organization_ai_config.byok_api_key`, the plaintext BYOK column production
replaced with `byok_secret_id` (Vault custody). It holds **0 rows**, so no key
is sitting in it. The column should still go when the schema is reconciled.

---

## 2. The rest of the drift, for completeness

### Tables

| | count |
|---|---|
| Tables in production `public` | 305 |
| Tables in staging `public` | 286 |
| **Missing from staging** | **20** |
| **Present in staging, dropped in production** | **1** (`theme_discussions`) |

Missing, with the migration that creates each:

| table | migration |
|---|---|
| `ai_project_folders` | `20261112120000_ai_project_folders` |
| `benchmark_weight_snapshots` | `20260818090000_benchmark_weight_snapshots` |
| `corporate_actions`, `corporate_action_applications` | `20261207120000_corporate_action_registry` |
| `files` | `20260925090200_files_repository` |
| `file_links` | `20260925090300_file_links` |
| `issuers`, `issuer_names`, `securities`, `security_relationships` | `20261203030000_security_master_identity_tables` |
| `memory_events`, `memory_obligations` | `20260916180000_memory_spine_foundation` |
| `organization_ai_budget_counters`, `organization_ai_entitlements` | `20261130150000_platform_managed_ai` |
| `terms_acceptances` | `20261125120000_terms_acceptances` |
| `theme_contribution_visibility_targets` | `20261104140000_theme_contribution_audience` |
| `theme_layout_collaborations`, `user_theme_layout_selections`, `user_theme_page_layouts` | `20261104150001_theme_page_layouts` |
| **`market_data_cache`** | **no migration file exists** |

`market_data_cache` is the tell. It exists on production and no file in
`supabase/migrations/` creates it, so it was applied by hand. Replaying the
repository would not produce it.

### Columns

**69 columns** present in production are absent from staging, across 32
tables. Beyond the 20 `organization_id` columns above, the ones that carry
product behaviour:

- `assets`: `asset_type`, `currency`, `security_id`, `isin`, `figi`, `mic`,
  `identity_source`, `current_symbol`, `listing_effective_from`,
  **`lifecycle_status`**, `lifecycle_checked_at`, `lifecycle_note` — the whole
  instrument-identity and lifecycle apparatus
- `price_history_cache`: `asset_id`, `currency`, **`price_basis`** — the
  price-basis safeguard
- `trade_proposal_versions`: 16 columns, including `action`, `asset_id`,
  `target_price`, `thesis_text`, `dedupe_key`
- `decision_reviews`: `decision_request_id`, `trade_queue_item_id`,
  `portfolio_trade_event_id`, `subject_type` — the typed decision chain
- `platform_ai_config`: `platform_model_allowlist`,
  `default_org_monthly_budget_usd`, `credential_rotated_at` — the AI cost
  controls
- `organization_ai_config`: `byok_secret_id` (staging has the plaintext
  column instead)

**1 column** is in staging and not production: `organization_ai_config.byok_api_key`.

### Other objects

| | staging | production |
|---|---|---|
| Functions in `public` | 349 | 431 |
| Triggers (non-internal) | — | 296 |
| Indexes in `public` | — | 1,316 |
| `supabase_migrations.schema_migrations` | **the schema does not exist** | 830 rows |
| Edge Functions deployed | **0** | 16 |
| RLS enabled | 286 of 286 | 305 of 305 |

Staging has **no migration ledger at all**. It was never managed by the CLI.

---

## 3. Why patching staging forward is the wrong fix

Three reasons, in order of weight:

1. **The repository cannot reproduce production.** Production's ledger holds
   **830 rows**; `supabase/migrations/` holds **387 files**. `market_data_cache`
   proves the gap is real objects and not just missing ledger rows. A replay
   gets you a *different* database, and you would not know which parts
   differed until something failed on camera.

2. **The delta is mostly security policy.** Closing it means writing ~79
   policy replacements by hand, on 20 tables that first need a new
   `organization_id` column backfilled. Hand-written tenant policy is
   precisely where this codebase's documented defects have lived
   (`decision_reviews` shipped `USING (true)`; `20261106160000` shipped two
   helpers executable by `anon`). Doing that work twice — once for production,
   once again for staging — doubles the exposure for no gain.

3. **It would not stay reconciled.** Without a ledger, the next migration
   lands on production and staging silently drifts again.

---

## 4. The fix, and the one thing it needs from you

**Copy production's schema — structure only, zero rows — into staging, then
seed synthetically.** That reproduces all 961 policies, all 431 functions, all
1,316 indexes and every column exactly, because it is production's own
definition rather than a reconstruction of it.

It needs two database passwords, which I must not read and do not have. Both
are in Supabase Dashboard → Project Settings → Database → Connection string.
The direct hosts are IPv6-only, so both connections must go through the
session-mode pooler on **5432** (6543 is transaction mode and breaks DDL).

```bash
# 1. Structure only. No rows leave production. --no-owner/--no-privileges
#    because the role names differ between projects.
"/c/pgsql/bin/pg_dump" \
  --schema-only --no-owner --no-privileges \
  --schema=public \
  "postgresql://postgres.wfcebeagznzgeuyysbnt@aws-0-us-east-1.pooler.supabase.com:5432/postgres" \
  > staging-schema.sql

# 2. Read it before applying it. It is production's definition, not a guess,
#    but it is also ~1.3 MB of DDL and you are about to run it.
grep -c "CREATE POLICY" staging-schema.sql     # expect ~961
grep -c "CREATE TABLE" staging-schema.sql      # expect ~305
grep -ci "INSERT INTO" staging-schema.sql      # expect 0 -- no data

# 3. Apply to STAGING. Check the ref in the URL twice; this is the one
#    command in this file that writes.
"/c/pgsql/bin/psql" \
  "postgresql://postgres.pdajkwtrrjcqnjsyvyqt@aws-0-us-east-1.pooler.supabase.com:5432/postgres" \
  --single-transaction --set ON_ERROR_STOP=on \
  -f staging-schema.sql
```

`--single-transaction` with `ON_ERROR_STOP` means a partial apply is not
possible: either staging ends at parity or it ends unchanged.

Expect conflicts on the 285 objects staging already has. Two options, and the
second is the one to prefer:

- **Preferred — reset `public` on staging first.** Staging holds 1 user, 3
  orgs and 0 portfolios. There is nothing in it worth keeping, so
  `DROP SCHEMA public CASCADE; CREATE SCHEMA public;` before step 3 gives a
  clean parity apply. Run it in the Supabase SQL editor for
  `pdajkwtrrjcqnjsyvyqt` so the target is unambiguous.
- Alternative: apply with `--no-owner` and accept the "already exists" noise,
  then diff with §5 and fix what did not land. More steps, less certainty.

**Do not** point step 3 at `wfcebeagznzgeuyysbnt`. Nothing in this procedure
has a reason to write to production.

---

## 5. How to prove it worked, rather than assume it

Run each query in the SQL editor for its own project and compare the two
result rows. This is the same measurement that produced §1 and §2.

```sql
-- Query A: run on BOTH projects. The rows must match.
select
  (select count(*) from information_schema.tables
     where table_schema='public' and table_type='BASE TABLE')        as tables,
  (select count(*) from information_schema.columns
     where table_schema='public')                                    as columns,
  (select count(*) from pg_policies where schemaname='public')       as policies,
  (select count(*) from pg_policies where schemaname='public'
     and (coalesce(qual,'')='true' or coalesce(with_check,'')='true')) as unconditional,
  (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public')                                       as functions,
  (select count(*) from pg_indexes where schemaname='public')         as indexes,
  (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='public' and c.relkind='r' and not c.relrowsecurity) as rls_off;
```

Production's answer on 2026-12-12 was `305 / — / 961 / 22 / 431 / 1316 / 0`.
Staging's was `286 / — / 897 / 101 / 349 / — / 0`.

```sql
-- Query B: run on BOTH. Compare the two md5 values. Equal means every table
-- has the same columns with the same types and nullability.
select md5(string_agg(t, '|' order by t)) as schema_fingerprint
from (
  select table_name||':'||md5(string_agg(
           column_name||' '||data_type||' '||is_nullable, '|' order by column_name)) as t
  from information_schema.columns where table_schema='public'
  group by table_name
) x;
```

A single fingerprint that matches is the parity proof. If it does not match,
re-run the `except` form in §2 to see which table moved.

**Query B is also the regression check.** Run it after every future migration
is applied to production; a divergence means staging drifted again, and it
costs one query to find out.

---

## 6. Staging hardening — what is already closed, and what needs you

| Action | State |
|---|---|
| **Unauthorized AI access** | **Already closed, by absence.** Staging has **0 Edge Functions deployed**. `ai-chat` does not exist there, so no AI call can be made and no AI cost can be incurred from staging. It stays closed as long as the function is not deployed, and deploying it would need `ANTHROPIC_API_KEY` set as a staging function secret — which is not set and which I am not permitted to set. |
| **Public signup** | **Needs you.** The staging MCP token is scoped to SQL reads only — it returned `403` on the auth-config endpoint and `Missing required permission(s): api_gateway_keys_read` on the key endpoint. I could neither read nor change the signup setting. Dashboard → Authentication → Sign In / Providers → **Allow new users to sign up: off**, for `pdajkwtrrjcqnjsyvyqt`. |
| **Leaked-password protection** | Off on staging (advisor `auth_leaked_password_protection`). Free to turn on in the same screen. Worth doing, not blocking. |
| **Netlify password protection** | **Not available without paying.** The site is on `nf_team_dev`. Closing signup is the free equivalent and is the better control anyway. |
| **The 100 unconditional policies** | Closed by §4, not separately. Do not hand-patch them. |
| **9 `SECURITY DEFINER` views** (advisor `ERROR`) | Closed by §4; production's definitions replace them. |
| **`custom_notebook_notes` and `trade_lab_view_members` have RLS on and no policy** | Closed by §4. Deny-by-default today, so not urgent. |

### Environment isolation, and how to verify it after deploying

The staging bundle was previously verified to call `pdajkwtrrjcqnjsyvyqt` with
**zero** occurrences of the production ref. A rebuild uses the Netlify site's
own environment variables, so that property has to be re-proved on the new
bundle rather than assumed. It is provable without reading any secret, because
a project ref is a public identifier:

```bash
curl -s https://tesseract-platform-staging.netlify.app/ \
  | grep -oE 'assets/index-[A-Za-z0-9_-]+\.js'
curl -s https://tesseract-platform-staging.netlify.app/assets/index-XXXX.js -o bundle.js
grep -oE '[a-z]{20}\.supabase\.co' bundle.js | sort -u   # must show staging ONLY
grep -c wfcebeagznzgeuyysbnt bundle.js                   # must be 0
```

**A non-zero count on the last line is a release-stopping result.** It would
mean the staging site is driving production.

---

## 7. Deploying the release candidate to staging

Ready to go, and deliberately not done, because a current frontend against a
pre-remediation database fails in ways that teach nothing: it queries
`organization_id` on 20 tables that do not have it, and `assets.lifecycle_status`,
`price_history_cache.price_basis` and `securities` do not exist there at all.
**§4 first.**

Then, in order:

1. **Branch.** The Netlify site builds from a branch named `staging`, and
   `git ls-remote --heads origin staging` returns nothing — **that branch does
   not exist.** The deploy it is serving (`6a10cc0e3bd482e44551d080`, built
   2026-05-22 from `3dffdfa7`) is the last build of a branch that was since
   deleted. Recreate it from the candidate: `git push origin <sha>:refs/heads/staging`.
2. **Candidate.** The tip of `origin/main`, `b228b680` at the time of writing
   (#549). Take the tip rather than a pinned SHA; `release-candidate-2026-12-11.md`
   records why pinning one went stale three times in a day.
3. **Verify by build SHA, not timestamp** — a batch of merges deploys one build.
4. **Re-run the isolation grep in §6.** Before anything else touches it.
5. **Then seed.** `seed-pilot-data` is platform-admin gated and staging has
   **0 rows in `platform_admins`**, so seeding cannot run until a staging
   platform-admin row exists and the function is deployed. Both are post-§4
   steps.

One more thing the seeding depends on: staging has **0 rows in
`price_history_cache`**, and `derive-template-positions` derives every share
count from a stored close. Seeded with an empty cache, **every position
becomes cash** and the books are empty. Synthetic closes have to be loaded
before, or as part of, the seeding run.

---

## 8. What this means for the recording session

The recording environment was to be staging. On today's measurement it cannot
be, yet — not because it is stale, but because the product behaviours worth
filming are the ones its schema does not have. `lifecycle_status`,
`price_basis`, `securities`, the corporate-action registry and the typed
decision chain are all absent, and those are the features the film is about.

The sequence is therefore §4 → §6 signup → §7 deploy → seed → then film. No
part of it is engineering work on the product; it is one dump, one restore,
one dashboard toggle and one branch push.

Filming against production remains out of the question for writes, which is
the whole reason staging is wanted.

---

## 9. What I verified, and what I could not

**Verified by query, read-only, on both projects:** table inventory, column
inventory, policy counts and predicates, unconditional-policy inventory,
function and `SECURITY DEFINER` grant counts, RLS coverage, migration-ledger
state, row counts for users/orgs/portfolios/assets/prices/platform-admins, the
BYOK column's emptiness, Edge Function inventory, and the `assets` lifecycle
CHECK constraint.

**Could not verify, and why:**

- **Staging's signup setting and API keys.** The staging MCP token is scoped
  to SQL reads; `403` and `api_gateway_keys_read` respectively. §6 names the
  dashboard screen.
- **Whether staging's 897 policies differ from production's in *definition* as
  well as count.** A policy-text diff needs both sides in one place. The
  unconditional count (101 vs 22) and the `organization_id` absence are
  sufficient to decide the action, so I did not build the cross-project
  comparison that §4 makes unnecessary.
- **Anything about staging's auth users beyond the count.** Not read.

**Not attempted, on purpose:** no write of any kind to either database. The
staging MCP server is correctly configured `--read-only`, and
`scripts/guard-mcp-readonly.mjs` fails on any Supabase MCP entry lacking that
flag regardless of which ref it points at — so the pre-push hook would block
every `git push` if a writable staging entry were added. That guard is right
and should not be weakened to unblock this work; §4 is the route that does not
require weakening it.
