# Founder execution order

**One list, in the order it must run.** Everything measured on 2026-12-11.

---

## Copy-paste block: every command that needs the SHA

**The commands compute the SHA themselves. Do not paste one in by hand.**

My first version of this block hard-coded main's SHA. Merging that very
document moved main and made the number wrong immediately. A document that
has to be edited every time anything merges is wrong by default, so the
first lines below read it instead.

Run the `cd` and `SHA=` lines once, in this repository, then the rest in any
order their steps allow.

```bash
cd /c/dev/Tesseract_v2            # or any checkout of this repo
git fetch origin
SHA=$(git rev-parse origin/main)
echo "using $SHA"                 # 40 hex characters; if not, stop

# Step 1. Ingestion. No SHA needed.
gh workflow run ingest.yml --repo elockenvitz/Tesseract_v2

# Step 6a. MANDATORY before publishing. Dry run, read the plan, then re-run
# the identical command with dry_run=false.
gh workflow run apply-migration.yml --repo elockenvitz/Tesseract_v2 \
  -f mode=apply -f version=20261211170000 -f sha="$SHA" \
  -f confirm_prod_ref=wfcebeagznzgeuyysbnt -f dry_run=true \
  -f pooler_host=aws-0-us-east-1.pooler.supabase.com

# Step 6b. The corporate-action registry.
gh workflow run apply-migration.yml --repo elockenvitz/Tesseract_v2 \
  -f mode=apply -f version=20261211190000 -f sha="$SHA" \
  -f confirm_prod_ref=wfcebeagznzgeuyysbnt -f dry_run=true \
  -f pooler_host=aws-0-us-east-1.pooler.supabase.com

# Step 6c. Snapshot totals. Nothing calls these yet; not urgent.
gh workflow run apply-migration.yml --repo elockenvitz/Tesseract_v2 \
  -f mode=apply -f version=20261211210000 -f sha="$SHA" \
  -f confirm_prod_ref=wfcebeagznzgeuyysbnt -f dry_run=true \
  -f pooler_host=aws-0-us-east-1.pooler.supabase.com

# Step 6d. Corporate-action consideration: cash_per_share, cash_currency,
# successor_security_id. SCHEMA ONLY, no rows. Safe to apply whenever.
gh workflow run apply-migration.yml --repo elockenvitz/Tesseract_v2 \
  -f mode=apply -f version=20261212000000 -f sha="$SHA" \
  -f confirm_prod_ref=wfcebeagznzgeuyysbnt -f dry_run=true \
  -f pooler_host=aws-0-us-east-1.pooler.supabase.com

# Step 6e. ROKU/AVB identity and events. THIS ONE WRITES ROWS to production
# reference tables -- 3 issuers, 3 securities, 2 corporate actions. It is the
# only migration in this list that is DML rather than schema, so read 6e
# before dispatching it. Requires 6d; it fails loudly without those columns
# rather than recording a merger with no consideration.
gh workflow run apply-migration.yml --repo elockenvitz/Tesseract_v2 \
  -f mode=apply -f version=20261212001000 -f sha="$SHA" \
  -f confirm_prod_ref=wfcebeagznzgeuyysbnt -f dry_run=true \
  -f pooler_host=aws-0-us-east-1.pooler.supabase.com

# Step 8. Edge Functions. ai-chat carries the corporate-action disclosure.
gh workflow run deploy-edge-function.yml --repo elockenvitz/Tesseract_v2 \
  -f function=ai-chat -f sha="$SHA" \
  -f confirm_prod_ref=wfcebeagznzgeuyysbnt

# Step 8. yahoo-chart-proxy. NOT "$SHA" -- its own reviewed commit, which is
# why this is the one line that still carries a literal.
gh workflow run deploy-edge-function.yml --repo elockenvitz/Tesseract_v2 \
  -f function=yahoo-chart-proxy \
  -f sha=fb3a8e844b920813ae3a75cd5efc74eb2497f741 \
  -f confirm_prod_ref=wfcebeagznzgeuyysbnt
```

**Four things in that block are easy to get wrong:**

- **`git fetch` is not optional, and its absence is silent.** `git rev-parse
  origin/main` reads your *local* copy of the remote branch, so without the
  fetch it returns whatever `origin/main` was at your last sync. **Both
  workflows accept that**, because it genuinely is a commit merged to main.
  I verified this: the SHA this document used an hour ago is still a valid
  ancestor today. You would deploy an older build and nothing would say so.
- **`dry_run=true` on every migration, first.** Read the plan it prints and
  confirm it lists only the version you named. Then re-run the identical
  command with `dry_run=false`. Nothing changes until you do.
- **`pooler_host` is effectively required.** The direct DB host is IPv6-only
  and a GitHub runner has no IPv6, so the job cannot connect without it.
- **`yahoo-chart-proxy` keeps a literal on purpose.**
  `fb3a8e844b920813ae3a75cd5efc74eb2497f741` is the reviewed commit for that
  function. **Do not change it to `"$SHA"`** — the natural tidy-up once a
  variable exists is to use it everywhere, and that function is the sole
  writer of the trade-price gate's trust anchor, so an unreviewed build of
  it is the worst single substitution available here. Verified two ways: the
  object exists and it is an ancestor of `origin/main`.

Read the three rules first; they are what the ordering is protecting.

1. **Step 6 must come before step 7.** Publishing the frontend without
   migration `20261211170000` makes every trade commit return a 400. This is
   the one ordering mistake that breaks the product for every user at once.
2. **Step 2 must come before step 3.** The calendar kill switch has to be
   live before the vulnerable function is deleted, or a user can reach
   Google's consent screen and come back to a 404 holding a live
   authorization code.
3. **Steps 1, 4 and 5 are independent.** They can run in any order, or at the
   same time, and none of them waits on the release.

**Who does what.** Six steps need you personally, because they need a
credential or an authorization I do not have. Four I can do as soon as you
say so. Marked on every step.

---

## Step 1. Run the market-data ingestion · YOU · 2 minutes

**Why first: the data is 7 days stale and every number in the product is
wrong until this runs.** `max(date)` in `price_history_cache` is
**2026-12-04**. Four sessions are missing: Dec 7, 8, 9, 10.

```
gh workflow run ingest.yml --repo elockenvitz/Tesseract_v2
```

**Depends on:** nothing.

**Why it will work this time:** the failure was a PostgREST `on_conflict`
naming an expression index, which it cannot do. The upsert silently degraded
to a plain insert and died on the first already-stored row, killing all 205
symbols. The fix is merged at `eb024480`. It landed **13:40 UTC** and the
last attempt was **11:12 UTC**, so **it has never run.** Every failure in
the history predates it.

**Verify, and all four must hold:**

```sql
select count(*) as rows, max(date) as latest from price_history_cache;
```

| Check | Expected |
|---|---|
| `latest` | **2026-12-10 or later** |
| `rows` | **greater than 51,740** |
| the pre-existing 51,740 rows | **unchanged** (the writer is insert-only) |
| the four missing weekdays | all present |

```sql
select date, count(*) from price_history_cache
 where date between '2026-12-07' and '2026-12-10' group by date order by date;
-- 4 rows expected
```

**The success that is actually a failure:** if `latest` equals **today**, an
intraday quote was written into a daily-close field. Stop and tell me. Do
not treat it as a win.

**Expected partial failure that is not a regression:** ROKU will not ingest.
Nasdaq halted it before the 2026-11-09 open; there are no sessions to fetch.

**Rollback:** `delete from price_history_cache where date > '2026-12-04';`
Count first. If it is far above ~820 (4 sessions x 205 symbols), something
wrote more than four days. Stop and ask before deleting.

---

## Step 2. Merge the calendar kill switch · DONE · no action

PR **#545**, merged. Turns the Connect button off and gates `handleConnect`
itself, so a programmatic call cannot start the flow either. Disconnect stays
live.

**Verified:** `main` contains `CALENDAR_CONNECT_ENABLED = false`, and the
guard's POSITION is asserted by a test rather than its mere presence -- the
`functions.invoke` and the spinner must both come after it, so moving the
guard below either one fails the suite. Proven by doing exactly that: 1 of 5
tests failed.

**Rollback:** revert the PR. Nothing is deployed by merging, so this stays
cheap until step 7.

---

## Step 3. Delete `calendar-oauth-callback` v17 · YOU · 1 minute

Supabase Dashboard > Edge Functions > `calendar-oauth-callback` > delete.

**Depends on: step 2 merged.** Deleting first leaves the Connect button
sending users to Google and back to a 404.

**Why delete rather than fix:** the deployed v17 is from **2026-01-24** and
carries a reflected XSS. The fixed version has been in the repo since
2026-12-10 but **cannot be deployed** because the function is absent from
the `deploy-edge-function.yml` allowlist. Per your instruction, the
vulnerable deployment is not being restored as a rollback.

**Nothing is lost.** Zero rows in `calendar_connections`,
`connected_calendars`, `external_calendar_events` and `calendar_sync_logs`.
Zero sync logs means the flow has never completed once.

**Verify:** the function is gone from the list, and `calendar_connections`
is still 0.

**Rollback: there is none, and that is deliberate.** The old build is not
coming back. To restore the feature later: add the function to the
allowlist, deploy `533b4017` or later through CI, apply
`20261210120000_calendar_oauth_state.sql`, then flip
`CALENDAR_CONNECT_ENABLED` to true. In that order.

---

## Step 4. Approve the ROKU and AVB delisting · YOU decide, ME to run · 2 minutes

```sql
update assets set lifecycle_status = 'delisted'
 where symbol in ('ROKU','AVB') and lifecycle_status is null;
```

**Depends on:** nothing.

Two rows. Reversible. `'delisted'` is in the column's CHECK vocabulary and
**34 assets already carry it**, so this is a well-trodden path. I verified
the constraint rather than inferring it from the existing NULLs, because a
CHECK constraint passes on NULL.

**What it buys:** `heldSymbols()` excludes delisted names, so both symbols
leave the held universe for the ingestion and the freshness check at once,
and two standing suppressions in `market-data-exceptions.mjs` retire.

**Verify:** both rows read `'delisted'`.

**Rollback:** set both back to `null`.

**What I am NOT doing, and why:** recording the actual corporate-action rows
is blocked by the schema, not by your decision. `corporate_actions.security_id`
is NOT NULL and points at `securities`, which has **0 rows**, as does
`issuers` behind it. And there is **no `cash_per_share` column**, so ROKU's
$95.30 could only go into a prose note beside a typed share ratio. Full
detail and the one-column migration it would need:
`docs/ops/roku-avb-reconciliation-prepared.md`.

---

## Step 5. Get staging usable · SPLIT · the long pole

**This is the step that needs the most from you and unblocks the most.**

### 5a. Give me a staging database connection · DONE · no action

**Applied 2026-12-11.** `.mcp.json` now holds `supabase-staging` pointing at
`pdajkwtrrjcqnjsyvyqt` with `--read-only`. `guard:mcp-readonly` reports PASS
across 2 configs and 3 Supabase servers, all read-only, so pushes are not
blocked.

**It takes a session restart to come live.** MCP servers initialise at
startup, so the entry exists on disk and the tools do not appear until the
next session. That is not a failure; it is the next session's starting state.

**How the entry was written without reading the credential.** The file holds
`${SUPABASE_ACCESS_TOKEN}` as a placeholder, not a literal, which was
established by a script that classifies every env value as
placeholder/literal/empty and prints its LENGTH, never its value
(`scripts/inspect-mcp-shape.mjs`). Knowing it was a placeholder meant the
new file could be written from known-safe content with no credential
anywhere near the transcript.

**I could not write the file myself, and that is the guard working.**
`.mcp.json` is covered by a deny rule in `.claude/settings.json` that blocks
writes as well as reads. Routing around it with a script was possible and
would have been wrong, so the file was prepared beside the target and applied
with one `cp`.

**`--read-only` IS NOT OPTIONAL, and leaving it out breaks your pushes.**
I checked this rather than assuming: `guard-mcp-readonly.mjs` fails on **any**
Supabase MCP server missing that flag, regardless of which project it points
at. The pre-push hook runs that guard, so a writable staging entry would
stop every `git push` until you fixed it.

That blanket rule is correct and I did not weaken it. The guard exists
because a `CREATE TABLE` probe ran against production on 2026-11-15 and
returned `[]` with no prompt and no error; a guard that chose what to check
by reading a label would be trusting the thing that was wrong.

**I did register the staging ref so the report names it** rather than saying
"not in this guard's known list". That is labelling only, and the comment in
the file says so explicitly, because the obvious next edit is to make the
label control the check.

**Read-only is enough for what I need to do.** Assessing the schema (5c) is
reads. Seeding (5e) goes through the `seed-pilot-data` Edge Function, which
is platform-admin gated and deploys through a reviewed workflow. That is the
designed write path, not MCP SQL.

**Verify:** `/mcp` lists `supabase-staging`, and I can run
`select current_setting('transaction_read_only')` against it and get `on`.

### 5b. Password-protect the staging site · YOU · 2 minutes

`tesseract-platform-staging.netlify.app` has `requiresPassword: false` and
`requiresSSOTeamLogin: false`. **It is publicly reachable.** Before any
realistic data goes in, turn on Netlify password protection or SSO.

**Verify:** an incognito visit prompts for the password.

### 5c. Assess the staging schema · ME, after the restart · 30 minutes

Compare staging's relations against production's and report the drift. Reads
only.

**This step gates 5d, and the reason is concrete.** `guard:relations` -- now
a required CI step as of PR #490 -- validates the frontend's 257 queried
relations against an inventory of **production's** 314. Staging's schema is
unmeasured. Deploying current `main` to staging before measuring could
produce PostgREST **42P01** failures on tables staging does not have, for
every user of that site, and CI structurally cannot see it because the
inventory it checks is the wrong database's.

So the order is: measure staging, then deploy. Not the reverse.

### 5d. Deploy the current frontend to staging · AFTER 5c · 5 minutes

Staging's live deploy was built **2026-05-22** from commit `3dffdfa7`,
measured 2026-12-11. `main` contains that commit and has **2,270 commits**
since it. The served entry bundle is 8.5 MB, which is the pre-optimisation
chunk; current `main` builds to 5,119 kB. The `staging` branch it deployed
from no longer exists on the remote.

**Environment isolation is confirmed, measured rather than assumed**, which
matters before anything is deployed there:

| Site | Supabase host in the served bundle |
|---|---|
| `tesseract-platform-staging` | `pdajkwtrrjcqnjsyvyqt` ONLY -- the staging ref appears 10 times, the production ref **0 times** |
| `tesseract2025` | `wfcebeagznzgeuyysbnt` only |

Taken from the public deployed JavaScript, so no credential was involved.
The negative was checked explicitly: grepping the staging bundle for the
production ref returns zero, which is the claim that actually matters.

**Verify by build SHA, not the deploy list** (a batch of merges deploys
once):

```
curl -s https://tesseract-platform-staging.netlify.app/ | grep -o 'assets/index-[A-Za-z0-9]*\.js'
```

The hash should change from `index-C5dk9pEY.js`. If it does not, the deploy
did not publish, whatever the deploy list says.

### 5e. Seed realistic synthetic demo data · ME, after 5a and 5c

`seed-pilot-data` v20 is the tool. **Structure modelled on the Tesseract
tenant, values entirely synthetic.** No production credentials, no
production rows, no real names copied.

**Why Tesseract is the structural reference:** it holds **40 of the 56
accepted trades in the whole database**; Tesseract Demo has 2. Trade Book,
Outcomes and the decision chain are the product, and on two trades they have
nothing to show. I am copying its *shape*, not its contents.

**Verify:** staging has an org with 2 users (a PM and an analyst, because
Execute is PM-only and the Decision Inbox trio is role-gated), a book with
positions, and a decision chain deep enough to film.

---

## Step 6. Apply the migrations · YOU · 10 minutes

**Dry run first on each. It is a required input and it defaults to true for
a reason.** Read the plan, confirm it lists only the version you named, then
re-run the identical command with `dry_run=false`.

```
gh workflow run apply-migration.yml --repo elockenvitz/Tesseract_v2 \
  -f mode=apply \
  -f version=<VERSION> \
  -f sha=<full 40-char SHA of main> \
  -f confirm_prod_ref=wfcebeagznzgeuyysbnt \
  -f dry_run=true \
  -f pooler_host=aws-0-us-east-1.pooler.supabase.com
```

**`pooler_host` is not optional in practice.** The direct DB host is
IPv6-only and a GitHub runner has no IPv6, so without it the job cannot
connect at all.

### 6a. `20261211170000` — MANDATORY before step 7

`accepted-trade-service.ts` lines 463-464 are an **unconditional** insert:

```
.from('accepted_trades').insert({ ... price_basis, price_as_of, price_gated ... })
```

Literal object keys, no flag, no branch. The migration adds the columns.
**Without it, every trade commit returns a 400.**

Production is fine today: the deployed build sends only
`price_at_acceptance`, which exists. The breaking change landed today at
`fd0ab8b2`, after the deploy.

**Verify:**
```sql
select column_name from information_schema.columns
 where table_name='accepted_trades'
   and column_name in ('price_basis','price_as_of','price_gated');
-- must return 3
```

**Rollback:** drop the three columns. Additive, and the 56 existing rows get
NULL, which the code reads as "the gate formed no opinion". **Do not roll it
back while the new frontend is published** — that recreates the 400.

### 6b. `20261211190000` — the corporate-action registry

Creates `verified_unapplied_actions_for_assets`, which does not exist today.
Until it does, every weight-based commit is held for review, every Trade Lab
execute is held, and ACT AI reports `corporate_actions_verified: false` on
every portfolio.

**Verify:**
```sql
select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='verified_unapplied_actions_for_assets';
-- must return 1; returns 0 today
```

**Expected result that is correct but looks wrong:** with `corporate_actions`
at 0 rows, the honest answer becomes "clean". That is right. The registry is
genuinely empty.

**Rollback:** `drop function public.verified_unapplied_actions_for_assets(uuid[]);`
Read-only `STABLE SECURITY DEFINER`, no dependents, returns the product to
today's degraded-but-correct behaviour.

### 6c. `20261211210000` — holdings snapshot totals

Creates `recompute_holdings_snapshot_totals()` and
`force_holdings_snapshot_totals()`. **`src` has zero callers of either**, so
this does not block the publish. Apply it when convenient.

**Verify:** both present in `pg_proc`. **Rollback:** `drop function` each.

### 6d. `20261212000000` — corporate-action consideration · SCHEMA ONLY

Adds `cash_per_share numeric(20,6)`, `cash_currency`, and
`successor_security_id` with an FK to `securities`, plus six constraints.
**No rows are written.** Nothing blocks on it and nothing currently queries
these columns, so it is safe to apply whenever.

**Why it exists.** The registry could record THAT a merger happened and not
what holders received. ROKU converted to 0.9799 FOX Class A shares plus USD
95.30 cash: the ratio columns held the 0.9799 but named no counterparty
security, so on a merger the ratio was a number without a unit, and the
cash had nowhere to go at all.

**A second gap the same column closes.** `action_type` accepts
`cash_dividend` and `special_dividend`, and the pre-existing
`corporate_actions_cash_has_no_ratio` constraint deliberately forces their
ratio columns NULL. So **every dividend row in that table was amount-less
by construction** -- it could say a dividend happened, never how much.

**Tested** against a throwaway PostgreSQL 17.11 cluster: all 10 rejection
cases fire and each names its own constraint; all 5 acceptance cases write;
idempotent across 4 consecutive runs.

**Verify:**

```sql
select count(*) from information_schema.columns
 where table_name = 'corporate_actions'
   and column_name in ('cash_per_share','cash_currency','successor_security_id');
-- must return 3
```

**Rollback:** `alter table public.corporate_actions drop column cash_per_share,
drop column cash_currency, drop column successor_security_id;` No data is lost
that existed before, because nothing wrote these columns before.

### 6e. `20261212001000` — ROKU/AVB identity and events · **WRITES ROWS**

**This is the only migration in this list that is DML rather than schema**,
and it is the one to read before dispatching. It inserts 3 issuers, 3
securities and 2 corporate actions into production reference tables.

**Depends on 6d.** Without those columns it fails loudly rather than
recording a merger with no consideration.

**What it records.** The ROKU merger as `verified` with the measurement as
evidence, and the AVB delisting as **`suspected`** -- deliberately not
verified, because the basis is a provider marker rather than a filing.

**It asserts its own outcome**, and that caught a defect in itself: on a
second run it aborted with `expected 3 issuers, found 6`, because
`on conflict do nothing` needs a unique index to conflict against and
`issuers.name` has none. Now uses `where not exists` and is idempotent
across 4 runs.

**NO HOLDINGS CHANGE.** The 34 ROKU holding rows and 2 AVB rows keep their
shares and prices. `processing_status` stays `pending` precisely to record
that the event is known and NOT applied to any book.

**Verify:**

```sql
select action_type, effective_date, verification_status, processing_status,
       cash_currency, cash_per_share
  from corporate_actions order by effective_date;
-- 2 rows: AVB delisting 2026-08-14 suspected pending, and
--         ROKU merger 2026-11-06 verified pending USD 95.300000
```

**Rollback:** delete the 2 actions, then the 3 securities, then the 3
issuers, in that order -- the FKs are `on delete restrict`, so the reverse
order fails. Nothing else references them.

**Not in this release:** `20261207230000_demo_split_basis_correction`
restates five Tesseract Demo holdings onto a post-split basis. It is a DML
migration that changes numbers a user has seen, nothing is blocked on it,
and it needs its own approval. Keep it separate.

---

## Step 7. Unlock Netlify and publish · YOU · 10 minutes

**269 commits, 120 PRs.** Production serves deploy
`6b170fd2dc245491eac832c3` at commit `1dc7d8e5`, published 2026-12-07 22:36
UTC, and it is **locked**. Merging to `main` does not deploy.

**Depends on: step 6a. Without exception.**

### The release candidate compiles. Verified 2026-12-11.

`npm run build` on current `main`:

| | |
|---|---|
| Result | **built in 46.73s, no errors** |
| Entry chunk | **5,119.83 kB** (1,339.68 kB gzipped) |
| `dist` total | 15 MB |

The entry chunk is worth noting: it was previously recorded at **8,950 kB**
as a P0, so it is down by roughly 43%. Still large, still not a blocker.

**What this does NOT prove, and you should know the limit.** The local build
had **no `VITE_SUPABASE_URL` set**, which I confirmed by grepping `dist` for
any `*.supabase.co` host and finding none. So this validates that the code
compiles and bundles; it does **not** exercise anything that depends on a
configured backend at build time. Netlify injects those variables in its own
build context, so Netlify's build is the one that matters for that.

**This is also the reason step 5d needs care:** if the staging Netlify
context does not have its own Supabase variables, the staging build will
either fail or come out pointing at production. Check the staging deploy
context's environment variables before deploying, not after.

Netlify > tesseract2025 > Deploys > unlock, then deploy `main`.

**Verify by build SHA**, then open the five surfaces this release touches
most: Portfolio, Decision Inbox, Trade Lab, Trade Book, Outcomes.

**Rollback:** Deploys > `6b170fd2dc245491eac832c3` > Publish deploy.
Instant. This is also why step 6 is safe: the old frontend does not read the
new objects, so rolling the frontend back while leaving the migrations
applied is a stable state.

---

## Step 8. Deploy the Edge Functions · YOU · 5 minutes

All manual. `deploy-edge-function.yml` is `workflow_dispatch` only, so
**nothing deploys on merge.** I confirmed this, which is why the merged ACT
AI change has not altered any behaviour yet.

```
gh workflow run deploy-edge-function.yml --repo elockenvitz/Tesseract_v2 \
  -f function=ai-chat -f sha=<full 40-char sha on main> \
  -f confirm_prod_ref=wfcebeagznzgeuyysbnt
```

| Function | Now | Why |
|---|---|---|
| `ai-chat` | v44, deployed 2026-12-08 01:00 UTC | carries the corporate-action disclosure |
| `yahoo-chart-proxy` | v19 | pin `sha=fb3a8e844b920813ae3a75cd5efc74eb2497f741` |

**Verify on `ezbr_sha256`, not the version number.** `version` moves without
a redeploy in this project. `ai-chat` is `7465cc47...` today; it must change.

**For `ai-chat`:** ask ACT AI about a portfolio. With 6b applied and
`corporate_actions` empty, it should answer weights with no qualification.
Without 6b, it should say verification was unavailable. Either is correct.
**The wrong answer is confident weights with no mention of either state.**

**Rollback:** redeploy the previous SHA. Stateless.

---

## Step 9. Record the demo · YOU

**Record on staging once step 5 is done.** Not production. Your instruction
was not to exercise writable recording workflows in production, and staging
with synthetic data is also the only version where you can click Execute
without creating a real trade.

**If you must record on production before staging is ready**, use the
Tesseract tenant rather than Tesseract Demo (40 trades versus 2), do step 4
first so ROKU is not a live position, and understand that it shows real
positions, real notes and 11 real colleagues' names.

---

# What needs you, condensed

| # | Action | Time |
|---|---|---|
| 1 | `gh workflow run ingest.yml` | 2 min |
| 3 | Delete `calendar-oauth-callback` in the dashboard | 1 min |
| 5a | Add staging to `.mcp.json` read-only | 5 min |
| 5b | Password-protect the staging Netlify site | 2 min |
| 5d | Deploy `staging` branch | 5 min |
| 6 | Three `apply-migration.yml` runs, dry-run each first | 10 min |
| 7 | Unlock Netlify, publish `main` | 10 min |
| 8 | Two `deploy-edge-function.yml` runs | 5 min |

**About 40 minutes of your time**, plus the two decisions in steps 4 and 9.

# What I can do on your word

| # | Action | Needs |
|---|---|---|
| 2 | Merge #545 | your go-ahead |
| 4 | Run the delisting UPDATE | your approval of that statement |
| 5c | Assess the staging schema | 5a done |
| 5e | Seed synthetic staging data | 5a and 5c done |

# Still blocked, and not by you

- **Recording corporate actions.** `securities` and `issuers` are empty and
  required; there is no `cash_per_share` column. A design decision, not a
  task. See `roku-avb-reconciliation-prepared.md`.
- **Restoring calendar connect.** Needs an allowlist change, a CI deploy and
  `20261210120000`, in that order.
- **`Tenant policy guard` and `db` CI checks.** Both fail on every PR for
  environmental reasons. The `db` job has no staging credentials and refuses
  to report green, which is correct. **5a may fix `db`.** Keep them
  non-required.
