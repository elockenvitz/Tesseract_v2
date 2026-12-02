# Stabilization execution packet

**One operator-ready packet.** Everything a human needs to execute the
approved production actions, in order, with expected output and stop
conditions. Nothing here requires reconstructing SQL or finding a temporary
file.

- **Repository**: `Tesseract_v2`
- **Working branch for the schema migrations**: `main` (both pending migrations
  are reviewed and merged, or merge-ready; see §3)
- **Production project ref**: `wfcebeagznzgeuyysbnt` — the only project. There
  is no staging database.
- **Executed by**: the operator, by hand. The MCP connection stays
  `--read-only` and is not used for any write in this packet.
- **Prepared**: 2026-12-02

---

## ⚠ Read first: backup and recovery prerequisites

**A daily physical backup exists. Point-in-time recovery does not.**

This corrects an earlier statement in this packet that said there was no
backup at all. That statement was wrong, and the way it was wrong is worth
recording so the same mistake is not repeated:

> The Management API endpoint `/v1/projects/{ref}/database/backups` returned
> `{"backups": [], "pitr_enabled": false}`, and that was read as "no backups
> exist". It does not mean that. On the Pro plan that array enumerates
> **logical** backups and the PITR window; it does **not** enumerate the
> managed **physical** daily backups, which appear only in the dashboard.
> An empty array there is therefore consistent with daily physical backups
> running normally.

Verified from the Supabase dashboard (operator-confirmed, 2026-12-02): the
project is on **Pro**, with scheduled physical backups, the latest at
**2026-12-02 08:52:36 UTC** and daily backups visible back to 2026-11-25.

**Is that recovery point sufficient for this release? Yes.** Measured
read-only at 2026-12-02 12:32:06 UTC, after that backup was taken:

| Check | Value | Reading |
|---|---|---|
| Latest `price_history_cache.fetched_at` | 2026-12-02 00:19:14 UTC | before the backup |
| Cache rows written after the backup | **0** | none |
| Latest `accepted_trades.created_at` | 2026-11-30 18:16:00 UTC | before the backup |
| Latest `portfolio_holdings.created_at` | 2026-11-30 18:16:01 UTC | before the backup |

So **no material production change has occurred since the recovery point**.
The backup is a faithful image of the state these scripts will act on, and no
fresh logical backup is required before executing them.

**What the managed backup does and does not give you.** It is a daily
snapshot, so the worst case is losing up to a day of writes — which, given
the table above, is currently almost nothing. But recovery is whole-database:
there is no way to restore one table or one tenant from it, and restoring
would roll back every organization, not just Tesseract Demo. A platform
restore is therefore the wrong instrument for a five-row data correction even
though it now exists.

> So each script's own `rollback/` counterpart remains the **correct** first
> recovery mechanism, because it is targeted and reversible at row level. The
> physical backup is the outer safety net for a catastrophic error, not the
> routine undo.

**And availability is not restorability.** Nothing here has been
test-restored; a backup is only proven by a restore, which would itself be a
production operation. Treat the snapshot as probable, not certain, recovery.

This is why every script in `supabase/manual/` asserts its pre-state, asserts
its blast radius, and ships a tested inverse. It is also why **§2 (schema) and
§4 (data) should be executed on separate sittings**, so a problem in one is
never entangled with the other.

**Stop immediately, at any point, if:**

1. A script raises an exception. The transaction aborted and nothing changed.
   Do not re-run it. Send the exact message.
2. A row count differs from the stated expectation, even by one.
3. `select current_setting('transaction_read_only')` returns `on` in your
   session — you are not in a session that can write, so nothing you ran took
   effect.
4. A verification query returns a figure not listed as expected below.
5. Anything at all is unexpected. None of this is time-critical.

---

## 1. Pre-flight, read-only

Run this first, in the SQL editor. It writes nothing.

```sql
-- Session is writable (this packet needs a writable session; the MCP rail is separate)
select current_setting('transaction_read_only') as read_only_should_be_off;

-- Expected pre-state for 01: exactly 5 rows
select p.name, a.symbol, h.date, h.shares, h.price, h.cost,
       (h.shares * h.cost)::numeric(16,2) as cost_basis
from portfolio_holdings h
join assets a on a.id = h.asset_id
join portfolios p on p.id = h.portfolio_id
where p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and a.symbol in ('NOW','BKNG')
order by p.name, a.symbol, h.date;

-- Expected pre-state for 04: must be 0
select count(*) as demo_benchmark_rows_must_be_zero
from portfolio_benchmark_weights
where portfolio_id in ('5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5',
                       'b7764e0d-add9-4a28-902b-5c91574213cc');

-- Expected pre-state for 380: must be 0
select count(*) filter (where source is null)           as null_source_must_be_0,
       count(*) filter (where source not like 'yahoo%')  as would_violate_must_be_0,
       count(*)                                         as total_rows,
       string_agg(distinct source, ', ')                 as sources
from price_history_cache;
```

**Expected:**

| Query | Expected |
|---|---|
| `read_only_should_be_off` | `off` |
| NOW/BKNG holdings | **5 rows**; NOW at `942.30`, BKNG at `4985.00`; cost basis `17,500,396.00`, `2,380,250.00`, `2,721,810.00` |
| `demo_benchmark_rows_must_be_zero` | `0` |
| `would_violate_must_be_0` | `0`, with sources `yahoo_chart_v8, yahoo_chart_v8_edge, yahoo_finance` |

---

## 2. Schema: migration history reconciliation

### What the reconciliation found

Nine migrations were committed but unrecorded. **Six of them are already
applied in production** — the objects exist, with matching definitions — and
only the history record is missing. The remaining three are genuinely
unapplied.

This was established per-migration against actual production objects, not by
checking that one referenced object exists.

| Migration | Class | Evidence |
|---|---|---|
| `20261120010000_pilot_seed_freezes_reasoning` | **A** — applied, unrecorded | `ensure_pilot_decision_request_for_user` exists and its body contains the freeze logic the migration adds |
| `20261128120000_price_target_tenant_uniqueness` | **A** | Both new tenant-scoped keys `price_targets_org_asset_type_key` and `analyst_price_targets_org_scenario_user_key` exist, **and** neither old global key remains |
| `20261129140000_sec_organization_members_v_authoritative` | **A** | View body ends in `WHERE om.organization_id = current_org_id() OR is_platform_admin()`; grants exactly as intended — `authenticated` SELECT yes, `anon` SELECT **no**, verified with `has_table_privilege` |
| `20261130150000_platform_managed_ai` | **A** | All 3 tables exist with RLS enabled; all 3 policies present; `idx_org_ai_budget_counters_period` present; `audit_events.valid_entity_type` includes the AI entity types; `anon` has no grant |
| `20261130150100_platform_managed_ai_functions` | **A** | All 8 functions exist, `security definer`, `search_path` pinned to `public, pg_temp` |
| `20261130210000_platform_ai_safeupdate_where` | **A** | Both replaced functions carry the fix: `prosrc` matches `where c.id = v_id`, which is the WHERE-less UPDATE this migration closes |
| `20261125120000_terms_acceptances` | **B** — genuinely unapplied | Table **missing**; `is_active_org_admin_of` and `record_terms_acceptance` both **missing** |
| `20261201090000_price_history_cache_shared_source_allowlist` | **B** | Constraint absent. Prechecks pass (§2.3) |
| `20261202090000_f003b_simulation_promotion_requires_resolved_sizing` | **B** | Function and trigger absent. PR #388 |

**Category C (partially applied / materially different): none.**
**Category D (superseded): none.**

One correction worth recording: an early check of `organization_members_v`
appeared to show the tenant predicate missing. That was a **false negative in
the check**, not drift — the non-pretty `pg_get_viewdef` output inserts a
closing paren that the pattern did not allow. The deployed body is correct.

### Why the drift happened, and what it means for the repair

Six migrations' worth of DDL reached production without being recorded. The
mechanism is that applying SQL through the dashboard editor or any direct
connection changes the database but writes nothing to
`supabase_migrations.schema_migrations`. The CLI then believes those versions
are still pending.

**That matters for safety**: the next person to run a CLI apply would try to
replay six already-applied migrations. Most are idempotent
(`create or replace`, `if not exists`) but
`20261128120000_price_target_tenant_uniqueness` **drops and re-adds unique
constraints**, and `20261130150000` adds a CHECK constraint to `audit_events`.
Replaying those is not free. Repairing the history first is what makes any
later CLI operation safe.

### 2.1 Record the six that are already applied

Supabase CLI **3.5.0** is installed. From the repository root, on `main`:

```bash
supabase link --project-ref wfcebeagznzgeuyysbnt

supabase migration repair --status applied 20261120010000
supabase migration repair --status applied 20261128120000
supabase migration repair --status applied 20261129140000
supabase migration repair --status applied 20261130150000
supabase migration repair --status applied 20261130150100
supabase migration repair --status applied 20261130210000
```

**Expected output** per command: `Repaired migration history: [20261120010000] => applied`.

This writes **only** to the migration history table. It executes none of the
migrations' SQL and changes no schema object. That is exactly why it is the
right instrument for category A, and why it must never be used on a migration
that is not genuinely applied.

**Verify:**

```sql
select version from supabase_migrations.schema_migrations
where version > '20261116020000' order by version;
```

Expected: exactly the six versions above.

### 2.2 Then confirm what remains pending

```bash
supabase migration list
```

Expected: `20261125120000`, `20261201090000` and `20261202090000` show as
local-only; everything else matches.

### 2.3 Apply `20261201090000` (#380), the shared-cache constraint

**Immediately before applying, re-run the `price_history_cache` count from
§1.** The table is actively written — 65 rows arrived between two readings
during preparation — so "every row complies" is a statement about a moving
corpus and is only true as of its last reading.

| Precheck | Status |
|---|---|
| Statement unchanged since it passed review | **Pass** — one commit has ever touched the file (`a319ec89`, the #380 merge) |
| All source values satisfy the constraint | **Pass** — 51,207 rows, 0 null, **0 would violate** |
| Writer compatibility | **Pass** — still exactly 3 sources, no new value; newest write `2026-12-02 00:19Z` |
| Locking | `ACCESS EXCLUSIVE`, validates 51,207 rows, seconds-scale. Blocks reads and writes for its duration, including chart reads and nightly ingestion. **Run outside market hours.** |
| History / ordering | **Pass after §2.1.** Independent of all seven preceding migrations — zero references to `price_history_cache` in any of them |
| Rollback | `alter table public.price_history_cache drop constraint price_history_cache_shared_source_allowlist;` — instant, no data change |

Paste the contents of
`supabase/migrations/20261201090000_price_history_cache_shared_source_allowlist.sql`
into the SQL editor and run it, then record it:

```bash
supabase migration repair --status applied 20261201090000
```

**Verify:**

```sql
select conname, pg_get_constraintdef(oid)
from pg_constraint
where conrelid = 'public.price_history_cache'::regclass
  and conname = 'price_history_cache_shared_source_allowlist';
```

Expected: one row, `CHECK (source IS NOT NULL AND source ~~ 'yahoo%'::text)`.

**Failure mode to expect rather than discover**: if a non-complying row
arrives first, `ADD CONSTRAINT` fails loudly and harmlessly — it validates
before it commits, so nothing is left half-done.

### 2.4 Apply `20261202090000` (#388), the F-003b trigger

**Only after PR #388 has merged on required checks.** Same procedure: paste
the migration file, then
`supabase migration repair --status applied 20261202090000`.

**Verify:**

```sql
select t.tgname, p.proname, p.prosecdef as security_definer
from pg_trigger t
join pg_proc p on p.oid = t.tgfoid
where t.tgrelid = 'public.accepted_trades'::regclass
  and t.tgname = 'trg_assert_simulation_sizing_resolved';
```

Expected: one row; `security_definer` **false** (it is deliberately
invoker-rights).

Then prove the trigger actually refuses, **without writing anything**:

```sql
begin;
  -- Must RAISE. If it inserts, the trigger is not doing its job.
  insert into accepted_trades (portfolio_id, asset_id, action, source, accepted_by)
  select 'b7764e0d-add9-4a28-902b-5c91574213cc', a.id, 'add', 'simulation', auth.uid()
  from assets a limit 1;
rollback;
```

Expected: `ERROR: F-003b: refusing to commit a simulation trade with no
resolved sizing …`. The `rollback` means nothing is written either way.

### 2.5 `20261125120000_terms_acceptances` — genuinely unapplied, and NOT urgent

This one is **not** in the executable sequence, because it has not been
reviewed as part of this release and nothing is broken by its absence.

Measured: `TermsAcceptance` is referenced only by its own tests and by
`src/legal/publication.ts`. **It is not mounted on any route**, so no running
code path calls `record_terms_acceptance` or reads `terms_acceptances`. The
missing table causes no live failure.

Recommendation: apply it in the release that actually mounts the terms flow,
so the table and its consumer ship together. Leaving it unapplied and
unrecorded is honest; the history after §2.1 will correctly show it as
pending.

---

## 3. Data corrections — separate sitting, separate from §2

Full SQL lives in `supabase/manual/`, each file one atomic submission with its
own guards, assertions and tested inverse. Read
`supabase/manual/README.md` first.

Run in this order. **Each is independently executable and independently
reversible** — none depends on another.

| Order | File | Expected effect | Reverse with |
|---|---|---|---|
| 1 | `supabase/manual/01-demo-split-basis.sql` | 5 rows corrected: 4 NOW rows (×5 shares, price→`188.46`), 1 BKNG row (×25 shares, price→`199.40`). **Cost basis unchanged to the cent.** 0 rows outside Tesseract Demo. | `rollback/01-demo-split-basis-rollback.sql` |
| 2 | `supabase/manual/02-demo-rounding.sql` | `toward_zero` on the 2 Tesseract Demo portfolios | header of the file |
| 3 | `supabase/manual/03-pilot-default-rounding.sql` | `toward_zero` becomes the default for **newly created** pilot portfolios; existing portfolios elsewhere untouched | header of the file |
| 4 | `supabase/manual/04-demo-synthetic-benchmarks.sql` | Synthetic benchmark rows for the 2 Demo books; weights sum to **exactly 100** per book; real `SPY` corpus proven unchanged | `rollback/04-demo-synthetic-benchmarks-rollback.sql` |

### What each one is proven by

All on isolated local PostgreSQL 17.11, never against production, each with
deliberate injections proving the guards fail when they should:

| Script | Suite | Injection result |
|---|---|---|
| `01` | 13/13 | Lost org predicate → blast-radius assertion fails ×3, cost-basis assertion **passes**. Forgotten share multiplication → cost-basis fails ×2, blast radius **passes**. Neither guard family alone is sufficient. |
| `02`/`03` | 14/14 | 3 pass / 5 fail under injection |
| `04` | 12/12 | Residual correction removed → sums `99.9997` / `100.0001`, caught by the sum assertion alone. Stray third organization added → caught by the isolation assertion, while the **sum assertion still passed**. |

### Expected verification output after §3

```sql
-- 01: 5 rows, cost basis matching the §1 pre-state figures exactly
select p.name, a.symbol, h.shares, h.price,
       (h.shares * h.cost)::numeric(16,2) as cost_basis
from portfolio_holdings h
join assets a on a.id = h.asset_id
join portfolios p on p.id = h.portfolio_id
where p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and a.symbol in ('NOW','BKNG')
order by p.name, a.symbol;

-- 04: 2 rows, total_weight exactly 100 on each
select p.name, count(*) as rows, sum(bw.weight) as total_weight, bw.source
from portfolio_benchmark_weights bw
join portfolios p on p.id = bw.portfolio_id
where bw.source = 'TESSERACT_SYNTHETIC_DEMO'
group by p.name, bw.source order by p.name;
```

| Expected | Value |
|---|---|
| NOW, Concentrated Quality | `92,860` shares @ `188.46`, cost basis `17,500,396.00` |
| NOW, second Demo book | `12,630` shares @ `188.46`, cost basis `2,380,250.00` |
| BKNG | `13,650` shares @ `199.40`, cost basis `2,721,810.00` |
| Benchmark rows | 2 books, `total_weight` **exactly** `100`, source `TESSERACT_SYNTHETIC_DEMO` |

### Scope statements that travel with these scripts

- `01` is a correction of **incorrectly seeded synthetic data**. It is not a
  general historical corporate-action adjustment and sets no precedent for
  adjusting genuine customer holdings.
- Cached NOW and BKNG market prices are **not** modified. Nothing in
  `price_history_cache` is read or written by `01`.
- The ~30 other organizations' seeded NOW rows are **deliberately out of
  scope** and are fixed at the generator instead. `01`'s post-check 3 aborts
  the whole transaction if any of them moves.
- `04`'s data is synthetic and labeled as such in the `source` column of every
  row. It is not S&P, MSCI or any other proprietary index data, and no
  proprietary weights were purchased, copied or redistributed.

---

## 4. Closure verification, after execution

```sql
-- 1. History matches the intended repository state
select version from supabase_migrations.schema_migrations
where version > '20261116020000' order by version;
-- Expect: the six repaired, plus 20261201090000, plus 20261202090000.
-- 20261125120000 correctly absent (see 2.5).

-- 2. Financial integrity constraints and triggers are installed
select 'constraint' as kind, conname as name from pg_constraint
where conname = 'price_history_cache_shared_source_allowlist'
union all
select 'trigger', tgname from pg_trigger
where tgname = 'trg_assert_simulation_sizing_resolved';
-- Expect: 2 rows.

-- 3. RLS and grants remain correct: anon must hold nothing it should not
select 'organization_members_v' as obj,
       has_table_privilege('anon','public.organization_members_v','SELECT') as anon_select
union all
select 'organization_ai_entitlements',
       has_table_privilege('anon','public.organization_ai_entitlements','SELECT');
-- Expect: false, false.
```

Then from the repository root:

```bash
supabase migration list
```

Expected: no unexplained pending migration. `20261125120000` is the single
expected pending entry, for the documented reason in §2.5.

And confirm the application still works, signed in as a demo stakeholder
account: a portfolio valuation renders, weights and concentration render, and
benchmark-relative analytics now render where they previously showed
"Benchmark · none on file".

---

## 5. Preventing recurrence

The drift has one cause: **DDL reaching production by a route that does not
record it.** The smallest sustainable fix uses what already exists and adds no
infrastructure.

1. **Keep applying migrations by hand, but always pair the apply with
   `supabase migration repair --status applied <version>` in the same
   sitting.** This is the single highest-value habit. Six migrations drifted
   because the apply happened and the record did not. It costs one command.
2. **Add a read-only drift check to the existing security-gate job.** It needs
   no credentials beyond what the gates already use: compare the migration
   filenames on `main` against
   `supabase_migrations.schema_migrations` and fail when a version is in one
   and not the other, with an allowlist file for deliberate exceptions such as
   `20261125120000`. This turns a silent six-migration gap into a red check on
   the next push. It must be a **read-only** check — it reports drift and
   never repairs it.
3. **Keep `db push` prohibited**, and keep production DDL requiring explicit
   per-statement approval. Nothing in this packet changes that, and automatic
   unreviewed production migration should stay off.
4. **Write the history record into the definition of done** for any change
   carrying a migration, alongside the existing typecheck/lint/RLS items.

Point 2 is the only new thing, it is one query in an existing job, and it is
the one that would have caught this. It is **not** included in this packet's
executable sequence — it is a proposal for a reviewed change, not an operator
step.

---

## Appendix — identifiers used throughout

| Thing | Identifier |
|---|---|
| Production project | `wfcebeagznzgeuyysbnt` |
| Tesseract Demo organization | `af5ca65e-e645-4ec9-8d78-f7ead9ec6832` |
| Concentrated Quality (Demo book) | `5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5` |
| Global Equity Core (Demo book) | `b7764e0d-add9-4a28-902b-5c91574213cc` |
| Tesseract (personal org — **off-limits**) | `4b4713e8-d5da-4dc9-a465-c06a71248a12` |
| Supabase CLI | `3.5.0` |
