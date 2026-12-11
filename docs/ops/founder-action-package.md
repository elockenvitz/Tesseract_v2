# The founder action package

Written 2026-12-11. Everything here is a command or a click, with the evidence
behind it. It exists because the live security exposure was buried as item 21
in a 22-item queue.

Four actions. Nothing else on this page needs you.

---

## Action 1 — Remove the vulnerable calendar callback

**The only live security exposure.**

| | |
|--|--|
| function | `calendar-oauth-callback` |
| deployed version | **v17**, 2026-01-24 (321 days old) |
| gateway auth | `verify_jwt: false` |
| exposure | Reflected XSS: the `error` query parameter is written unescaped into a `<script>` block. And `state` is plain base64 JSON carrying `userId`, unsigned, with no server-side state record, trusted to decide whose row to write **with the service-role key**. Anyone can complete the flow naming any `userId` |
| repository source | Corrected in #475 and #479. **Not deployed.** Production still runs the v17 build |

### Dependency evidence: nothing depends on it

Counted in production today:

```
calendar_connections        0
connected_calendars         0
external_calendar_events    0
calendar_sync_logs          0
calendar_event_reminders    0
```

**Zero. The external calendar flow has never completed successfully for
anyone, in any organisation.** The 8 rows in `calendar_events` are an
unrelated internal table -- it has no `external_id`, `provider` or `source`
column at all.

So removing the deployment breaks a flow that has never once worked, for no
users.

### The action

In the Supabase dashboard, Edge Functions, delete `calendar-oauth-callback`.
I am not authorised to delete a production function and have not done so.

Consider deleting `calendar-oauth-start` (v18) in the same pass: it is the
other half of the same unused flow, and leaving it deployed leaves an endpoint
that mints state for a callback that no longer exists.

### Expected effect

The calendar connect button in `CalendarSettings` fails with a network error
instead of opening a window to a vulnerable endpoint. No stored data changes;
there is none.

### Verification

```
# the function is gone
supabase functions list        # or the dashboard list
```

Then confirm the five counts above are still zero.

### Recovery

**The repository source is preserved and is the corrected version**, not the
vulnerable one: `supabase/functions/calendar-oauth-callback/index.ts`. If the
calendar feature is ever wanted, redeploying means deploying the FIXED source,
which requires `supabase/migrations/20261210120000_calendar_oauth_state.sql`
to be applied first -- the corrected function writes to a table that does not
exist yet. **Never restore v17.**

---

## Action 2a — Prove the nightly writer can persist (one command)

**#515 is merged.** `main` now carries the fix, so the next scheduled run will
exercise it on its own and nothing is required from you.

> **Checked again 2026-12-11 16:06 UTC. Two things to correct, both of which
> change what you would see if you went looking.**
>
> **The run that failed this morning was NOT the fix failing.** Run
> `48770847230` fired at 11:12 UTC on commit `114bb2c2`, and the fix
> (`eb024480`) did not reach `main` until 13:40 UTC -- two and a half hours
> later. `git merge-base --is-ancestor` confirms the fix is not an ancestor of
> that run's commit. So the fix remains **untested in production**, and the
> failure in the run list is the OLD code behaving exactly as diagnosed. If you
> see that red run and conclude the fix did not work, that would be the wrong
> conclusion.
>
> Its error line is the diagnosis in one string, worth keeping:
>
> ```
> 409 {"code":"23505", "details":"Key (symbol, date,
> COALESCE(price_basis, 'unknown'::text))=(A, 2025-12-11, unknown)
> already exists."}
> ```
>
> The unique key is an EXPRESSION, `COALESCE(price_basis, 'unknown')`. That is
> precisely why naming `symbol,date` as the conflict target can never match it.
>
> **"22:00 UTC" is the schedule, not the behaviour.** The workflow asks for
> `0 22 * * 1-5`, but the last twelve scheduled runs actually started at 03:10,
> 10:50, 21:12, 17:03, 10:14, 03:35, 07:18, 06:13, 10:00 and 11:12 UTC.
> GitHub's scheduled runs are best-effort on a busy queue and drift by hours.
> So **do not sit and watch at 22:00** -- it may not fire until the following
> morning. If you want the answer at a time you choose, that is what the
> command below is for.
>
> Four consecutive scheduled runs have now failed: 8, 9, 10 and 11 December.
> The last success was 5 December. That is the whole of the staleness, and it
> matches the four completed trading sessions counted in
> `docs/ops/price-freshness-vocabulary.md`.

This action only exists if you want the answer sooner. I tried to fire it
myself and **the permission classifier refused**, correctly: triggering it is
a production data write and I am not going to route around that.

```bash
gh workflow run ingest.yml -R elockenvitz/Tesseract_v2 --ref main
```

The workflow's own header asks for exactly this: "A scheduled job that has
never been run by hand is a job nobody has watched fail."

**Risk is close to nil, and worth stating because I am asking you to press
it.** The fixed script writes only the dates the table does not already hold.
If the fix is wrong the run fails and writes nothing, which is the state
production has been in since 2026-12-05. If it is right, it writes the six
missing trading days of closes for 205 symbols, which is the outcome wanted
anyway.

**What to look for in the log** -- not the green tick:

```
bars already stored, not sent : <some number>
rows NEWLY INSERTED           : <must be above zero>
```

Then:

```sql
select max(date) as newest_bar, max(created_at) as last_write from price_history_cache;
-- before: 2026-12-04 and 2026-12-05 03:11 UTC
```

**Until one of those two runs shows rows newly inserted, treat market-data
freshness as unproven.** I claimed it would repair itself once already and it
did not.

## Action 2b — Deploy the price-cache fix

The Edge Function half still needs a deploy. The nightly half does not.

```bash
gh workflow run deploy-edge-function.yml -R elockenvitz/Tesseract_v2 \
  -f function=yahoo-chart-proxy \
  -f sha=fb3a8e844b920813ae3a75cd5efc74eb2497f741 \
  -f confirm_prod_ref=wfcebeagznzgeuyysbnt
```

That SHA is `main` as of 2026-12-11 and contains #515. Any later `main` commit
works too -- `git log origin/main --oneline -1` gives it. The workflow refuses
a SHA that is not merged to `main`.

**The nightly job needs nothing from you.** It is a repository script the
scheduled workflow runs from `main`, so #515 fixes it on the next run.

### Verification, and not by reading the workflow's green tick

```sql
select max(date) as newest_bar, max(created_at) as last_write, count(*) as rows
  from price_history_cache;
-- now: newest bar 2026-12-04, last write 2026-12-05 03:11 UTC, 51,740 rows
-- after a successful nightly run: both move
```

Compare `ezbr_sha256` before and after, not `version` -- the version number
moves without a redeploy.

### Rollback

Same command with the previous SHA. Safe: the only difference is that the
cache fill fails with a warning, which is what production has been doing since
2026-12-05.

---

## Action 3 — Merge #490

One line, wires `guard:relations` into CI. My token cannot merge a workflow
file; that boundary is deliberate and I have not tried to route around it.

While you are in that file, adding `calendar-oauth-callback`,
`calendar-oauth-start` and `sso-token-exchange` to
`.github/workflows/deploy-edge-function.yml`'s allowlist is what would let me
deploy security fixes without you. Only do that if you prefer deploying over
deleting in Action 1.

---

## Action 4 — Publish the frontend, or decide not to

Production is `1dc7d8e5`, Netlify deploy `6b170fd2dc245491eac832c3`,
`locked: true`, published 2026-12-07 22:36 UTC. Main is 211+ commits ahead.

Steps, rollback target and the live permalink to what production serves today
are in `docs/ops/release-candidate-2026-12-11.md`. I am not authorised to
unlock Netlify and have not.

### 4a — HARD BLOCKER: two migrations must be applied FIRST

**Publishing the frontend before these are applied breaks trade acceptance
completely.** This is not a degradation, it is a hard failure of the core
write path, and it is worth reading before anything else on this page.

`src/lib/services/accepted-trade-service.ts` is the ONLY insert into
`accepted_trades`, and since PR #526 it sends three keys unconditionally:

```
price_basis: ...
price_as_of: ...
price_gated: ...
```

Those columns do not exist in the database yet. PostgREST answers an unknown
column with

```
PGRST204  Could not find the 'price_basis' column of 'accepted_trades'
```

and it rejects **the whole insert**, not the offending key. So every accept,
every promotion from Trade Lab, every approval that books a trade would fail
until the migration runs.

| Apply, in this order | What it adds | Why it must precede the publish |
|---|---|---|
| `supabase/migrations/20261211170000_accepted_trade_price_provenance.sql` | `price_basis`, `price_as_of`, `price_gated` on `accepted_trades`, plus a `NOT VALID` check constraint and a partial index | Without it, every `accepted_trades` insert returns PGRST204 and books nothing |
| `supabase/migrations/20261211190000_verified_unapplied_actions_batch.sql` | `verified_unapplied_actions_for_assets(uuid[], date)` | Without it the corporate-action lookup fails and returns an empty set with `registryOk: false` — **not** a break; valuations are unaffected. Lower urgency, same deploy window |

The first is a blocker. The second is not: its failure mode is the designed
fail-open posture (nothing blocked, no valuation changed), so it can follow.

**Reads are safe in either order.** Every reader of `accepted_trades` either
names its columns explicitly without the three new ones, or uses
`select('*')`, which returns whatever columns exist. Verified across all 14
access sites on 2026-12-11. So applying the migrations early breaks nothing,
and there is no reason to wait.

Why this is currently safe: the Netlify deploy is `locked: true` at a
2026-12-07 commit, so #526 is in main and not live. The lock is what is holding
this, and a publish removes it.

I have not applied either migration. Production DDL needs your explicit
approval for the statement, per `CLAUDE.md`.

---

## The nine undeployed functions, in one table

Reconciled against the live Supabase API on 2026-12-11. Classification per
§5's categories.

| function | deployed | class | disposition |
|--|--|--|--|
| `calendar-oauth-callback` | v17 | 1 — immediate security | **Delete.** Action 1 |
| `calendar-oauth-start` | v18 | 1 — immediate security | **Delete** with the callback, or deploy after the migration |
| `sso-token-exchange` | v18 | 1 — immediate security | Deploy the #473/#480 fixes, or confirm SSO is unused and delete. Not yet established which |
| `yahoo-chart-proxy` | v19 | 2 — immediate operational | **Deploy after #515.** Action 2 |
| `market-news` | v23 | 3 — routine | Deploy whenever convenient |
| `ai-chat` | v44 | 3 — routine | Deploy whenever convenient |
| `calendar-sync` | v19 | 4 — needs verification | Pointless while the OAuth flow is being removed; revisit with Action 1 |
| `fetch-stock-prices` | v17 | 4 — needs verification | Source entered the repo only on 2026-12-09; the 308-day "behind" figure is the source's age, not an undeployed change |
| `workflow-automation` | v18 | 3 — routine | The `errorMessage()` refactor only |

Not in the nine, and not a deployment obligation: `auto-archive`,
`holdings-api`, `attention`, `holdings-sftp-sync` have **no deployed build at
all**. `auto-archive` cannot run — queue item 22.
