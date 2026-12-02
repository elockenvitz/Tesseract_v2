# Morning action checklist

One ordered list of every manual approval, command, migration and SQL
operation outstanding as of 2026-12-02, 04:00. Work top to bottom. Each step
names its prerequisite, so nothing below should surprise you.

**Nothing in this list has been done for you.** No production migration was
applied, no migration history was repaired, no production data was modified,
no frontend was published and no Edge Function was deployed overnight. The MCP
connection stayed read-only throughout.

---

## Read this first: the backup position, corrected

**A daily physical backup exists. This list previously said none did, and
that was wrong.**

You verified the dashboard: the project is on **Pro**, with scheduled physical
backups, latest **2026-12-02 08:52:36 UTC**, daily back to 2026-11-25.

My error came from reading `/v1/projects/{ref}/database/backups`, which
returned `{"backups": [], "pitr_enabled": false}`. That array enumerates
*logical* backups and the PITR window. It does **not** list the managed
*physical* daily backups. An empty array there is perfectly consistent with
daily backups running, so the conclusion did not follow from the evidence.

**The recovery point is sufficient and you need no fresh backup.** Measured
read-only at 2026-12-02 12:32:06 UTC, after that snapshot:

| Check | Value |
|---|---|
| Rows written to `price_history_cache` since the backup | **0** |
| Latest cache write | 2026-12-02 00:19:14 UTC (before it) |
| Latest accepted trade | 2026-11-30 18:16:00 UTC |
| Latest holdings write | 2026-11-30 18:16:01 UTC |

Nothing material has changed since the snapshot, so it is a faithful image of
the state these steps will act on.

**Two limits that still matter**, so this is not a licence to be casual:

1. **Recovery is whole-database.** You cannot restore one table or one tenant.
   Restoring to fix five demo rows would roll back *every* organization. So
   the targeted `supabase/manual/rollback/` scripts remain the correct first
   undo; the snapshot is the outer net for a catastrophe, not the routine one.
2. **Availability is not restorability.** No restore has been tested, and
   testing one is itself a production operation. Treat recovery as probable,
   not proven.

PITR is still off, so the granularity is one day, not one second. Given the
table above that currently costs almost nothing.

There is still one database and it is live; there is no staging.

---

## Step 0 — Confirm the connection is still read-only (30 seconds)

Prerequisite: none.

```
npm run guard:mcp-readonly
```

Then, in the SQL editor:

```sql
select current_setting('transaction_read_only');
```

`on` is safe. **`off` means the MCP client is read-write against production:
stop and fix it before continuing.** Never test this by attempting a write.

---

## Step 1 — ~~Merge the pull requests~~ DONE, nothing for you here

You authorized these merges, and all seven are merged. **No action required.**

| PR | What it is | Merged as |
|---|---|---|
| **#390** | Raises the 5s timeout on two whole-`src/` scanners | `1e3af59a` |
| **#389** | Migration reconciliation packet + `supabase/manual/` SQL | `119186b8` |
| **#391** | Explore feed and Portfolio lens on one price basis | `fa9b9f99` |
| **#392** | Pilot seed derives share counts from allocation intent | `a4d654e7` |
| **#393** | ACT AI weight basis + truncation message | `6d06e21b` |
| **#388** | F-003b: promotion refuses unresolved sizing, atomically | `88089972` |
| **#395** | Read-only audit for mixed corporate-action bases | `662cfb1e` |

All five required checks (`Unit tests`, `Card layout`, `Type check (cards)`,
`Invite entry`, `static`) passed on every one before merging, and no two of
them touched the same file, so there were no conflicts to resolve.

**Release candidate: `662cfb1e`** on `main`, plus this docs PR (#394).

**Verified before merging that none of this could reach production:**

- `deploy-edge-function.yml` is `workflow_dispatch` only, and runs in the
  `production` GitHub environment. No workflow deploys a function on push.
- No workflow runs `supabase db push`, `migration up`, or any migration
  command. `ci.yml` and `security.yml` run on push to `main` but only test.
- Netlify auto-publish is **locked** (`"locked": true`), and the proof is
  observable rather than asserted: the published deploy is still on commit
  `a319ec89` (#380) while `main` had already advanced to #387 before these
  merges. The lock held through a real divergence.

So `main` now contains #388's migration file and #393's Edge Function change,
and **production is running neither**. That is the intended state: steps 3
and 6 are what activate them.

**Merging does not deploy migrations.** Never run `supabase db push`.

- [ ] **#398 merged** — Trade Lab baseline on the canonical price basis. A
      **fifth** valuation engine, found on screen: Trade Lab showed MSFT at
      14.50% (carrying) beside `$44,744,114` (market) in the same row. Written,
      tested, 12 assertions, gate proven non-vacuous. Frontend only.
- [x] #394 merged (this checklist and the reports; docs only)
- [ ] **#399 reviewed** — the gated migration workflow for step 2 below. It is
      **not active**: `workflow_dispatch` only, `production` environment,
      fails closed without required reviewers, one migration per run, and it
      never calls `supabase db push`. Merging it activates nothing. Its first
      dispatch should be `dry_run=true`, which changes nothing and is what
      actually proves its three network gates.

---

## Step 1b — Delete one stray simulation row I created (2 minutes)

**I have to own this one.** Opening Trade Lab to inspect it **auto-creates** a
`Workbench` simulation, so looking at the page wrote a row. I did not expect a
page visit to write, and it breaks the read-only posture you asked me to hold.

Audited blast radius — exactly one row, no financial record touched:

| Table | Rows written since 12:30 UTC |
|---|---|
| `simulations` | **1** |
| `portfolio_holdings`, `accepted_trades`, `portfolios`, `portfolio_holdings_snapshots`, `trade_queue_items`, `price_history_cache` | **0** |

I did not delete it myself, because that is another production write.

**Why it matters beyond tidiness:** that row has carrying-basis weights
persisted into `baseline_holdings` (`MSFT 14.5, COST 12.5, V 11.5, BRK.B 10`).
A persisted baseline is **not** corrected by deploying #398 — so if you film
Trade Lab against this row it will still show MSFT at 14.50%. Delete it and
let the fixed code rebuild the baseline.

```sql
-- Confirm it is the one, and an untouched draft, BEFORE deleting.
select id, name, status, created_at,
       jsonb_array_length(baseline_holdings) as positions
from simulations
where id = '83d5e518-f61a-49fe-a46d-db757a2ea2ee';
-- Expect: 1 row, name 'Workbench', status 'draft', 11 positions,
--         created_at 2026-12-02 12:59:24 UTC.
```

- [ ] Confirmed the row above matches exactly
- [ ] Deleted it:

```sql
delete from simulations
where id = '83d5e518-f61a-49fe-a46d-db757a2ea2ee'
  and status = 'draft';
-- Expect: DELETE 1. If it reports 0 the status changed; stop and tell me.
```

Safe because it is a draft workbench holding no committed trade. Leaving it is
also fine — just do not film Trade Lab against it.

---

## Step 2 — Repair migration history (history only, no DDL)

Prerequisite: step 1 complete (#389 merged, so the packet is on `main`).

Six migrations are **fully applied in production but absent from the history
table**. Each was verified per-object, not by the existence of one object.
These commands write only to the history table and change no schema.

```
supabase migration repair --status applied 20261120010000
supabase migration repair --status applied 20261128120000
supabase migration repair --status applied 20261129140000
supabase migration repair --status applied 20261130150000
supabase migration repair --status applied 20261130150100
supabase migration repair --status applied 20261130210000
```

Expected per command:
`Repaired migration history: [20261120010000] => applied`

- [ ] All six repaired

**Verify:**

```sql
select version from supabase_migrations.schema_migrations
where version > '20261116020000' order by version;
```

Then `supabase migration list`. Expected: `20261125120000`,
`20261201090000` and `20261202090000` still show as pending.

Full evidence for each classification is in
`docs/release/stabilization-execution-packet.md` §1.

---

## Step 3 — Apply the two genuinely unapplied migrations (real DDL)

Prerequisite: the backup decision above, and step 2 complete.

These are the only two that should be applied. Order matters.

### 3a — `20261201090000` (#380), the shared-cache source allowlist

Run the prechecks in the packet §2.3 first. Then apply the file
`supabase/migrations/20261201090000_price_history_cache_shared_source_allowlist.sql`
through the SQL editor, then record it:

```
supabase migration repair --status applied 20261201090000
```

- [ ] Prechecks pass
- [ ] Applied
- [ ] Recorded

### 3b — `20261202090000` (#388), the F-003b simulation promotion trigger

Prerequisite: #388 merged (step 1), and 3a done.

Apply
`supabase/migrations/20261202090000_f003b_simulation_promotion_requires_resolved_sizing.sql`,
then:

```
supabase migration repair --status applied 20261202090000
```

- [ ] Applied
- [ ] Recorded

### 3c — `20261125120000_terms_acceptances` — **do not apply**

Genuinely unapplied, and deliberately left that way. `TermsAcceptance` is
referenced only by its own tests and `src/legal/publication.ts`, and is
mounted on no route, so the missing table breaks nothing. It stays the single
explained pending migration. Packet §2.5.

---

## Step 4 — Apply the approved demo data corrections (real DML)

Prerequisite: the backup decision, and #389 merged so the files exist.

All four live in `supabase/manual/`. **Each file is one submission.** Paste a
whole file and run it once. Do not split it: the SQL editor commits each
submission separately, so a `begin` without its `commit` is discarded and you
would lose the transaction boundary that makes these safe.

Each script guards its own preconditions and aborts rather than writing
something unexpected.

| Order | File | What it does |
|---|---|---|
| 1 | `01-demo-split-basis.sql` | NOW ×5 → 188.46, BKNG ×25 → 199.40 across exactly 5 rows each |
| 2 | `02-demo-rounding.sql` | Rounding config for the two demo portfolios |
| 3 | `03-pilot-default-rounding.sql` | New pilot rounding defaults |
| 4 | `04-demo-synthetic-benchmarks.sql` | Synthetic benchmark weights for both demo books |

- [ ] 01 run; its post-checks all passed
- [ ] 02 run
- [ ] 03 run
- [ ] 04 run; weights sum to exactly 100 in both books

A standalone `VERIFY` query follows the `commit` in script 01 — run it after.

Reversals: `supabase/manual/rollback/01-demo-split-basis-rollback.sql` and
`rollback/04-demo-synthetic-benchmarks-rollback.sql`.

⚠️ **Until script 01 runs, NOW and BKNG are undervalued everywhere.** PR #391
makes the Explore feed and the Portfolio lens *agree* with each other, but
both will still show these two positions at roughly a fifth and a
twenty-fifth of their intended size, because the share counts are pre-split
while the price cache is split-adjusted. **Do not record the commercial
videos before step 4.**

---

## Step 5 — Decide on the twelve bad positions in ~30 seeded pilot books (optional)

Prerequisite: step 4.

PR #392 fixes what *new* pilot orgs get seeded with. It deliberately performs
**no historical correction**, so roughly 30 existing pilot organizations are
still affected.

**This is bigger than first reported.** The audit in #395 measured it: **12 of
the 35 template symbols are off by 2x or more, in both directions** — NFLX at
12.79x, DECK 10.73x, NOW 9.01x, TTD 7.02x, NVDA 5.59x, down to ADBE 2.18x,
and in the other direction NET at 0.30x and ROKU at 0.43x.

So a seeded pilot book does not have one bad line. It has twelve, and its
shape, concentration and every derived weight are wrong rather than one row.
Run `npm run audit:price-basis` after merging #395 for the current list.

- [ ] Decide whether these are worth correcting, or whether they are
      throwaway pilot tenants. No script has been written for this, because
      it was never approved.

---

## Step 6 — Deploy (no deployment happened overnight)

Prerequisite: the relevant PR merged.

- [ ] **Frontend** — publish after #391 and #392 merge. Verify by build SHA,
      not by timestamp: a batch of merges deploys **one** build.
- [ ] **`ai-chat` Edge Function** — deploy after #393 merges. **Production
      currently runs v41, which still reports carrying-basis weights and
      still tells users to rephrase after a truncation.** The fix is
      committed and tested but not live.

---

## Step 7 — Set the commercial CTA address

Prerequisite: none, but the landing page is useless without it.

- [ ] Set `VITE_ACCESS_REQUEST_EMAIL` in the Netlify environment.

**Every call to action on the commercial landing page and all ten commercial
docs are inert until this is set.** This is a one-line environment variable,
not a code change, and it is the single cheapest unblock on this list.

---

## Step 8 — Verification pass after everything above

```sql
select version from supabase_migrations.schema_migrations
where version > '20261116020000' order by version;
-- Expect: the six repaired, plus 20261201090000, plus 20261202090000.
-- 20261125120000 correctly absent.
```

- [ ] `supabase migration list` shows no unexplained pending migration
- [ ] `npm run sec:posture` passes
- [ ] `npm run sec:edge-authz` passes
- [ ] Open the mobile Explore feed and one Portfolio lens and confirm the
      same position reports the same weight on both
- [ ] Ask ACT AI for the three largest positions in Concentrated Quality and
      confirm it answers **MSFT, V, COST** in that order, matching the
      portfolio page. Before the step 6 deploy it will say MSFT, COST, V.

---

## Still open, needing your decision rather than a command

- **Alpha Vantage browser key is still unrotated.** Known, logged, untouched.
- **`yahoo-chart-proxy` is returning 502 continuously** in production,
  observed every 30 to 60 seconds. It is the sole writer to
  `price_history_cache`, so prices are not being refreshed. All 35 pilot
  template symbols and every Concentrated Quality holding currently have a
  cached close, so nothing is broken today, but the cache is going stale. Not
  diagnosed further: two attempts spent, then parked.
- **ACT AI's composer footer shows "Claude Sonnet 4.6"** while the configured
  and actually-used model is `claude-sonnet-5-5`. Cosmetic, but it is on
  camera in the AI video.
- **`holdings-parity` has a real blind spot** (documented in #390): its regex
  pairs each `.from('table')` with the next `.select(...)` within 600
  characters and skips the pair if another `.from(` intervenes, so a holdings
  query preceded by another table's query inside that window is never
  checked. Needs a parser, not a wider regex.
- **`anon` holds a SELECT grant on `portfolio_benchmark_weights`.**
  Pre-existing, unrelated to tonight's work, and not yet triaged.
