# Release execution checklist

Everything here needs a credential or an authorization I do not have. Run
top to bottom; the order is load-bearing.

**Each step gives: the command, what must be true first, what you should
see, and how to undo it.**

Two tracks, deliberately separated. **Track A** is urgent and small and can
go today. **Track B** is the 269-commit frontend release and should not be
rushed to keep Track A company.

---

# TRACK A: urgent, independent of the frontend release

Nothing in Track A needs the frontend published. Each item stands alone.

## A1. Delete `calendar-oauth-callback` version 17

**Correction to what I first wrote here.** My first draft said deleting it
was safe because the function "is not on the OAuth happy path any more".
**That was wrong.** `calendar-oauth-start` line 101 sets:

```
redirect_uri = `${SUPABASE_URL}/functions/v1/calendar-oauth-callback`
```

Google redirects the user to that exact URL after they grant consent, so
**deleting it does disable calendar connect.** Not a no-op. I had even
written "redeploy if calendar connect breaks" as the rollback, which means
I half-suspected it and published the confident version anyway.

**Deleting it is still the right call, and here is the actual reason.**
Nobody has ever connected a calendar:

| Table | Rows |
|---|---|
| `calendar_connections` | **0** |
| `connected_calendars` | **0** |
| `external_calendar_events` | **0** |
| `calendar_sync_logs` | **0** |

Zero sync logs means the sync has never run even once. The 8 rows in
`calendar_events` are the app's own internal events, not synced ones. So the
feature being switched off has no users at all, and switching it off removes
a reflected XSS from a public endpoint.

**Why the endpoint is public, which is not the defect:** `verify_jwt: false`
is *required* here. Google's redirect cannot carry a Supabase JWT. The
defect is the reflection, not the missing JWT check.

**The deployed version is 11 months old.** v17 was created **2026-01-24**.
Its `entrypoint_path` is under `/tmp/user_fn_...`, which is how a laptop
deploy is distinguishable from a CI one, so it was never shipped through the
reviewed gate.

**The fix already exists in the repository** and has since 2026-12-10
(`533b4017`). It double-escapes: `JSON.stringify` plus replacing `<` with
`<` to close the `</script>` breakout. There is a test asserting it.

**So why not just deploy the fix instead of deleting?** Because it cannot be
deployed. `calendar-oauth-callback` is **not on the `deploy-edge-function.yml`
allowlist**, so the only route to production is a laptop deploy, which is
exactly the ungated path that workflow exists to replace. See A1b.

Supabase Dashboard > Edge Functions > `calendar-oauth-callback` > delete.

**What must be true first:** nothing.

**Expected result:** the function disappears from the list. **Calendar
connect stops working** — the Connect button will fail after Google's
consent screen. Given 0 connections, no user notices.

**Rollback:** redeploy from the repo. This needs A1b first, because the
function is not currently deployable through CI.

**Verify the deletion did what you wanted:** `calendar_connections` is still
0 and no user reports a broken flow. Do not verify by connecting a calendar;
that will fail by design once it is deleted.

---

## A1b. The XSS fix has no path to production, and this is a repeat

`calendar-oauth-callback` is absent from the `deploy-edge-function.yml`
allowlist. So the merged fix cannot ship through the reviewed gate, and the
only route is a laptop deploy.

**This exact failure is documented three times in that workflow's own
comments**, each time as a function that had to be added after the fact:

> `fetch-url-metadata` ... "The repository had carried an SSRF blocklist for
> this function since well before 2026-11-29 and production was still
> running v12 from 2026-01-01 ... The fix existed and was never shipped,
> which is precisely the failure an ungated deploy path produces: nothing
> connects 'a security fix was merged' to 'production runs it'."

`calendar-oauth-callback` is the fourth instance of the same pattern: fix
merged 2026-12-10, production running a build from 2026-01-24, no deploy
path.

**If you delete the function (A1), this is not urgent** — there is nothing
left to deploy. **It becomes necessary the moment you want calendar connect
back**, and it is also the honest way to close the finding rather than
routing around it.

**The change itself is small:** add `calendar-oauth-callback` to the
`options:` list in `.github/workflows/deploy-edge-function.yml`, with the
same kind of justification comment the other seven carry. It is already
registered in `supabase/functions/authz-registry.json`, which is the other
gate. **I have not made this change, because deleting the function and
making it deployable are opposite decisions and the choice is yours.**

**There is also an unapplied migration tied to this function:**
`20261210120000_calendar_oauth_state.sql`, which adds the single-use state
table that stops the callback trusting the URL. It is only worth applying if
you keep the feature.

## A2. Apply migration `20261211190000` (the corporate-action registry batch)

**Why urgent and why first among the migrations:** this single object turns
four safeguards from "cannot check" into a real answer. Until it exists
`verified_unapplied_actions_for_assets` does not resolve, so:

- every weight-based trade commit in the Decision Inbox is held for review
- every Trade Lab execute is held for review
- ACT AI reports `corporate_actions_verified: false` on every portfolio
- the portfolio surfaces show "Unverified" rather than a verdict

**Dry run first. It is a required input and it defaults to true for a
reason.**

```
gh workflow run apply-migration.yml --repo elockenvitz/Tesseract_v2 \
  -f mode=apply \
  -f version=20261211190000 \
  -f sha=<full 40-char SHA of main> \
  -f confirm_prod_ref=wfcebeagznzgeuyysbnt \
  -f dry_run=true \
  -f pooler_host=aws-0-us-east-1.pooler.supabase.com
```

**`pooler_host` is not optional in practice.** The direct database host is
IPv6-only and a GitHub runner has no IPv6, so without it the job cannot
connect at all.

Read the dry-run plan. If it lists only this version, re-run the identical
command with `dry_run=false`.

**Expected result, and how to check it without trusting the log:**

```sql
select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname = 'verified_unapplied_actions_for_assets';
```
Must return **1**. It returns **0** today.

Then, in the app: open a portfolio. The "Unverified" chip should be gone.
Open the Decision Inbox and start an approval: the share count should appear
without a review prompt.

**Rollback:** `drop function public.verified_unapplied_actions_for_assets(uuid[]);`
This is safe to drop. It is a read-only `STABLE SECURITY DEFINER` function
that no other object depends on, and dropping it returns the product to
exactly today's behaviour, which is degraded but correct.

**Expected side effect you should NOT be alarmed by:** with
`corporate_actions` holding **0 rows**, the honest answer becomes "clean".
That is correct. The registry is genuinely empty until A4.

---

## A3. Run the market-data ingestion

**The outage:** price data is **7 days stale**. `max(date)` in
`price_history_cache` is **2026-12-04**; today is 2026-12-11. Four trading
sessions are missing: Dec 7, 8, 9, 10.

**The run history, which dates the outage precisely:**

| Run | Result |
|---|---|
| 2026-12-04 10:50 UTC | success |
| 2026-12-05 03:10 UTC | success, the last one |
| 2026-12-08 07:18 UTC | failure |
| 2026-12-09 06:13 UTC | failure |
| 2026-12-10 10:00 UTC | failure |
| 2026-12-11 11:12 UTC | failure, the most recent attempt |

So the schedule never stopped firing. It has been failing every day since
2026-12-08, which is four consecutive silent failures.

**Root cause, found and fixed:** a PostgREST `on_conflict` named an
expression index, which it cannot do. The upsert silently degraded to a
plain insert and raised a duplicate-key error on the first already-stored
row, which killed all 205 symbols.

**The fix is merged at `eb024480` and has never run.** It landed on main at
**2026-12-11 13:40 UTC**; the last attempt was **11:12 UTC**, two and a
half hours earlier. So every failure in the table above predates the fix,
and none of them is evidence about whether it works.

This is the one claim in this file that most deserves checking, because
"the fix is in and it is still broken" and "the fix has not run yet" look
identical from the failure list. The timestamps are the only thing that
separates them.

```
gh workflow run ingest.yml --repo elockenvitz/Tesseract_v2
```

**What must be true first:** nothing. Independent of A1, A2 and the
frontend.

**Baseline to compare against, taken 2026-12-11:**

| Measure | Now |
|---|---|
| `count(*) from price_history_cache` | **51,740** |
| `max(date)` | **2026-12-04** |

**Expected result. All four must hold:**

```sql
select count(*) as rows, max(date) as latest from price_history_cache;
```

1. `latest` reaches **2026-12-10 or later**. Not today's date.
2. `rows` is **greater than 51,740**.
3. The pre-existing 51,740 rows are **unchanged**. The writer is
   insert-only by design, so any change to an existing row means something
   overwrote history.
4. All four missing weekdays appear:
   ```sql
   select date, count(*) from price_history_cache
    where date between '2026-12-07' and '2026-12-10'
    group by date order by date;
   ```
   Four rows expected.

**The trap, stated because it would look like success:** if `latest` equals
**today**, an intraday quote was written into a daily-close field. That is a
data-integrity defect, not a win. Stop and tell me.

**Rollback:** the writer only inserts, so recovery is a delete of the new
rows:
```sql
delete from price_history_cache where date > '2026-12-04';
```
Check the count first. If it is far above roughly 4 x 205 = 820, something
wrote more than four sessions and you should stop and ask before deleting.

**Expected partial failure that is NOT a regression:** ROKU will not
ingest. It was acquired by Fox, the merger closed 2026-11-06 and Nasdaq
halted the ticker before the 2026-11-09 open, so no sessions exist. It is
recorded in `scripts/market-data-exceptions.mjs` so the freshness check
stops reporting it as a failure.

---

## A4. Decide ROKU, then authorize the event records

**Decision needed from you.** ROKU: 0.9799 FOX shares plus $95.30 cash per
share, verified against the filings, not inferred from a price gap.

Exposure measured: **34 of 35 affected holding rows are seeded demo data.
One is in the Tesseract tenant. No real client money is misstated.**

| Option | What it does | Cost |
|---|---|---|
| **(a) Record and reconcile** | event in `corporate_actions`, holdings restated to FOX + cash | correct, most work |
| **(b) Retire the asset** | `assets.lifecycle_status`, holdings untouched | fast, position stays visibly wrong |
| **(c) Leave it** | exception keeps the check green | demo books show a dead ticker |

**My recommendation: (a) for the one Tesseract tenant row, (b) for the 34
demo rows.** Real-money accuracy is not at stake in the demo corpus and it
is not worth a reconciliation; the tenant row is.

AVB has a similar exception recorded earlier that was never acted on. Decide
it at the same time.

**Then:** `corporate_actions`, `corporate_action_applications` and
`securities` all exist and all hold **0 rows**. Recording ROKU means
INSERTing into production. **Tell me to prepare the statements and I will
write the exact INSERTs with a filing citation for each, for your review,
and apply nothing.** I have not written them yet because A4's answer changes
what they should say.

---

# TRACK B: the frontend release

**269 commits, 120 PRs, 143 source files.** Production is serving deploy
`6b170fd2dc245491eac832c3` at commit `1dc7d8e5`, published 2026-12-07
22:36 UTC, and it is **locked**. Merging to `main` does not deploy.

## B1. Apply `20261211170000` BEFORE you publish. This one is not optional.

**I first listed this as one of a flat pair of "required" migrations and
said missing them "fails silently rather than loudly". Both halves of that
were wrong, in opposite directions.** Measured:

### `20261211170000` is BLOCKING, and it fails loudly

`src/lib/services/accepted-trade-service.ts` lines 463-464 are an
unconditional insert:

```
.from('accepted_trades')
.insert({ ... price_basis: ..., price_as_of: ..., price_gated: ... })
```

Those three are literal object keys. They are **always** sent, with no
conditional and no feature flag. The migration is what adds the columns.

**So if you publish the frontend without this migration, every trade commit
fails with a PostgREST 400 saying the column does not exist.** Not degraded,
not silent: the product's primary write path stops working, for every user,
immediately.

This is the single most important ordering constraint in this document.

```
gh workflow run apply-migration.yml --repo elockenvitz/Tesseract_v2 \
  -f mode=apply -f version=20261211170000 \
  -f sha=<full 40-char SHA of main> \
  -f confirm_prod_ref=wfcebeagznzgeuyysbnt -f dry_run=true \
  -f pooler_host=aws-0-us-east-1.pooler.supabase.com
```

**Verify:**
```sql
select column_name from information_schema.columns
 where table_name='accepted_trades'
   and column_name in ('price_basis','price_as_of','price_gated');
```
Must return **3 rows**.

**Rollback:** `alter table accepted_trades drop column price_basis, drop
column price_as_of, drop column price_gated;` Safe and additive: the 56
existing rows simply get NULL, and the code treats NULL as "the gate formed
no opinion" rather than as "not gated". **But do not roll this back while
the new frontend is published**, because that recreates the 400.

### `20261211210000` is NOT blocking. Nothing calls it.

It creates `recompute_holdings_snapshot_totals()` and
`force_holdings_snapshot_totals()`. I grepped `src` for both:
**zero callers outside tests.** Publishing without it breaks nothing.

Apply it when convenient. **Verify:** both present in `pg_proc`.
**Rollback:** `drop function` each; they are derivation helpers with no
dependents.

**Dependencies:** none of the three migrations depends on another. A2 does
not have to wait for either of these, and this one does not have to wait
for A2.

## B2. Unlock Netlify and publish

**Order is the point of this step. Do `20261211170000` first, without
exception.** Publishing before it means every trade commit returns a 400
from the moment the deploy goes live. See B1.

Netlify > tesseract2025 > Deploys > unlock, then deploy `main`.

**Expected result:** verify by BUILD SHA, not by the deploy list. A batch of
merges deploys once, so the list is misleading:

```
curl -s https://<site>/ | grep -o 'assets/index-[a-z0-9]*\.js'
```
Compare to the new build. Then open the app and check the five surfaces the
release touches most: Portfolio, Decision Inbox, Trade Lab, Trade Book,
Outcomes.

**Rollback:** Netlify > Deploys > `6b170fd2dc245491eac832c3` > "Publish
deploy". Instant, and it is why B1 is reversible too: the old frontend does
not read the new objects, so rolling the frontend back while leaving the
migrations applied is a safe state.

## B3. Deploy the Edge Functions

All manual. `deploy-edge-function.yml` is `workflow_dispatch` only, so
**nothing here deploys on merge** — I confirmed this, and it is why #542
being merged has not changed ACT AI's behaviour.

```
gh workflow run deploy-edge-function.yml --repo elockenvitz/Tesseract_v2 \
  -f function=ai-chat -f sha=<full 40-char sha on main>
```

| Function | Current | Why |
|---|---|---|
| `ai-chat` | v44, deployed 2026-12-08 01:00 UTC | carries the corporate-action disclosure from #542 |
| `yahoo-chart-proxy` | v19 | pin `sha=fb3a8e844b920813ae3a75cd5efc74eb2497f741` |

**Verify, and do not trust the version number:** `version` moves without a
redeploy in this project. Pin on `ezbr_sha256` instead, from
`list_edge_functions`. `ai-chat` is `7465cc47...` today; it must change.

**For `ai-chat` specifically:** ask ACT AI about a portfolio. If
`20261211190000` is applied and `corporate_actions` is empty, it should
answer weights normally with no qualification. If that migration is NOT
applied, it should say verification was unavailable. Either is correct; the
wrong answer is confident weights with no mention of either state.

**Rollback:** redeploy the previous SHA. The function is stateless.

---

# Kept separate on purpose: historical data modifications

**Do not batch these with Track A or B.** They change numbers a user has
already seen, which is a different kind of risk from shipping code.

## `20261207230000_demo_split_basis_correction`

Restates **five** Tesseract Demo holdings onto the post-split basis. NOW
(5-for-1, effective 2025-12-17) and BKNG (25-for-1, distributed 2026-04-02)
are real, verified splits confirmed against the issuers' own filings.

**It is a DML migration against production.** It needs your approval as its
own decision, not as the fifth item in a batch of five. It is also the
lowest priority of the unapplied migrations: nothing is blocked on it, and
`scripts/audit-price-basis-mismatch.mjs` already reports the mismatch and
deliberately refuses to correct it.

**The thing to hold onto:** the price divergence is NOT the evidence and
must never be. A carrying price far from today's close is ordinarily a gain
or a loss. 28 of this book's 30 positions diverge and are fine.

## The ROKU and AVB holdings reconciliation

See A4. Same rule: separate approval, separate statement.

---

# Staging, for authenticated acceptance and recording

## There is a second Supabase project, and it is live

**This corrects something CLAUDE.md states as a premise.** CLAUDE.md says
"There is one project, `wfcebeagznzgeuyysbnt`, and it is live. There is no
staging database." I found a second one by reading the staging frontend's
own bundle:

| | Value |
|---|---|
| Netlify site | `tesseract-platform-staging`, id `9fbcd940-f556-456d-9e8d-65dd30a4f841` |
| URL | `tesseract-platform-staging.netlify.app` |
| Deploy serving now | `6a10cc0e3bd482e44551d080`, branch `staging` |
| Built | **2026-05-22**, commit `3dffdfa7` |
| **Supabase project it calls** | **`pdajkwtrrjcqnjsyvyqt`**, NOT production |
| Is that project alive? | **Yes.** `rest/v1` and `auth/v1/health` both answer **HTTP 401** |

**How I checked, and why 401 is the answer rather than a problem:** I sent
unauthenticated requests, with no key of any kind. A 401 saying "No API key
found in request" means DNS resolved, the project exists and its API gateway
is running. A deleted or paused project does not answer that way.

**Why this matters more than a correction:** a staging stack already exists
end to end, frontend and database, and it is NOT pointed at production. The
job is therefore to find out how stale it is, not to build it. It also adds
no cost, because both halves already exist.

**What I could not determine, and will not guess:** my Supabase connection
is scoped to the production project, so I cannot read staging's schema, its
users, or its data. Everything below is therefore a plan, not a measurement.

### Two things to deal with before anyone signs in to it

1. **It is publicly reachable with no password.** `requiresPassword: false`
   and `requiresSSOTeamLogin: false`. If you are going to put plausible
   client-shaped data in it for a recording, turn on Netlify password
   protection or SSO first. A staging site with realistic data and no
   access control is the kind of thing that gets found.
2. **The frontend is about seven months old.** Whatever its database
   contains, the UI serving it predates essentially all of this year's
   work, including every corporate-action safeguard.

### What it needs for an authenticated acceptance pass

1. **Find out how far behind the schema is.** First real step, and it needs
   a connection I do not have: a dry-run migration inventory against
   `pdajkwtrrjcqnjsyvyqt`. Everything else depends on the answer.
2. **Deploy the current frontend to it.** The `staging` branch has not been
   built since May.
3. **A test organization with at least a PM and an analyst.** Execute is
   PM-only and the Decision Inbox trio is role-gated, so one user cannot
   exercise the flow that matters.
4. **Seed data.** `seed-pilot-data` v20 is the right tool. See the book
   comparison above before deciding what "good" seed data looks like.
5. **Market data.** Staging has no ingestion. Seeded closes are fine for a
   recording, but they must be dated consistently or every weight reads as
   stale.

**One foot-gun worth stating plainly:** `localhost` points at PRODUCTION.
So "I tested it locally" is not a staging test, and local acceptance
testing writes to the live database.

**What I would not do:** point staging at the production database to save
time. It is not pointed there today, which is a good state to preserve.

---

# Genuine pilot blockers, separated from technical debt

## Genuine blockers: a pilot cannot succeed without these

| Blocker | Why it blocks | State |
|---|---|---|
| **Market data 7 days stale** | every weight, every outcome, every ACT AI answer is wrong | fix merged, A3 runs it |
| **~~Signup is open and unverified~~** | **I was wrong about this. See below.** | **measured 2026-12-11: already fixed** |
| **Nothing is deployed** | 269 commits of fixes are invisible to a user | B1 + B2 |
| **Which book you record on** | neither candidate is clean, and they are dirty differently | measured below; needs your decision |
| **ROKU is a dead ticker in the books** | visible in any demo that opens a portfolio | A4 |

### Which book to record on, measured

I had been repeating that the demo corpus is junk and you should reseed. I
measured both candidates instead, and the picture is more specific than
that. **Tesseract Demo is not the better demo book.**

| | **Tesseract** (your real org) | **Tesseract Demo** |
|---|---|---|
| Portfolios | 9 | 2 |
| Holding rows | 102 | 129 |
| Distinct assets | 68 | 60 |
| **Accepted trades** | **40** | **2** |
| Asset notes | 53 | 30 |
| Price targets | 14 | 13 |
| Outcomes recorded | 27 | 15 |
| Members | 11 | 4 |
| **ROKU held** | **yes, 1 position** | **no** |
| NOW / BKNG pre-split basis | no | **yes, 5 positions** |

**Tesseract holds 40 of the 56 accepted trades in the entire database.**
Trade Book, Outcomes and the decision chain are the product; on 2 trades
they have nothing to show. So the richer book is your real one, and the
demo org is the thinner of the two.

**Each book has exactly one visible data problem, and they are different
problems:**

- **Tesseract** has the ROKU position. One holding, a ticker that stopped
  trading on 2026-11-09.
- **Tesseract Demo** has the five NOW and BKNG positions on a pre-split
  basis, which is what migration `20261207230000` restates.

**My recommendation: record on Tesseract, and fix the one ROKU position
first.** It is a single holding against 102, the fix is one decision rather
than a five-row restatement, and everything the product is actually about
lives in that book. Recording on Demo means demonstrating a decision
platform on two decisions.

**The caveat you should weigh, because it is not a technical one:**
Tesseract is your live working tenant with 11 members. A recording made
there shows real positions, real notes and real colleagues' names. If the
recording is going to prospects, that may be a reason to prefer Demo and
accept the thinner book, or to reseed Demo properly with
`seed-pilot-data` v20. **That is your call and I have not made it.**

### Retracted: signup verification. It works, and I had carried the
### opposite claim forward without re-measuring it.

An earlier note said signup was "open and unverified and dead-ends". I
checked it today instead of repeating it, and **email confirmation is
working.**

How I could tell, since every user reads as confirmed either way: Supabase
sets `email_confirmed_at` immediately when confirmation is DISABLED, so
"100% confirmed" is equally consistent with no verification at all. The
discriminator is the **gap** between `created_at` and `email_confirmed_at`.

| Gap | Users | Dates | Means |
|---|---|---|---|
| under 1 second | **29** | 2025-06-30 to 2026-10-02 | auto-confirmed, verification OFF |
| over 1 minute | **3** | all 2026-11-29 | a person opened an email and clicked |

**Verification was turned on around 2026-11-29.** The three users since then
each took between a minute and two hours to confirm, which is a human
checking their inbox, and all three then got an organization and came back
the following day. That is the whole funnel completing.

**The dead-end was real but is historical.** Four users have no
organization and so had nowhere to land. All four signed up between
2026-04-26 and 2026-08-14, every one of them auto-confirmed, so all four
predate the fix. One confirmed and never signed in at all. **No signup since
verification was enabled has been left without an organization.**

**What I would still watch, which is not a blocker:** of the twelve most
recent users, nine have a last-seen date equal to their signup date. They
looked once and did not return. The three who returned are the three who
signed up after the onboarding fix. That is a retention question for after
the pilot starts, and with n=3 it is an encouraging coincidence rather than
evidence.

## Not blockers: real debt that a pilot survives

- **8,026 type diagnostics** and `database.ts` being inert. Ugly, bounded,
  ratcheted, and no user can see it.
- **`Tenant policy guard` and `db` CI checks failing.** Both fail on every
  PR for environmental reasons, not correctness. The `db` job has no staging
  credentials and refuses to report green, which is the right behaviour.
  Keep them non-required.
- **The Trade Lab review prompt has no component test.** `SimulationPage` is
  7,900 lines with no render harness. The service contract is tested.
  Applying `20261211190000` makes the prompt rare rather than constant.
- **`ai_artifacts` does not exist** while ACT AI 2.3 probes for it. A
  documented dead end, not a live failure.
- **`CaptureActionBands.tsx:138` prints a literal "0".** Cosmetic.
- **Freshness check only asserts over held symbols.** Correct for today's
  purpose, narrow for tomorrow's.
- **`chart_annotations` is dead and drifted**, hook has zero callers.
- **Duplicate portfolio membership tables.** Blocks two pairs, not the
  pilot.

---

# What I did not do

- No production write, deploy, publish or schema change.
- No ingestion run. One command, in A3, yours.
- No corporate-action INSERTs. A4.
- No holdings correction.
- No staging configuration. I cannot reach it, and configuring it is
  authorization-gated.
- No new recurring cost. Staging is Free-plan and already exists.

Every figure in this file comes from a read-only query against
`wfcebeagznzgeuyysbnt`, the GitHub Actions workflow definitions, the Edge
Function inventory, or the repository.
