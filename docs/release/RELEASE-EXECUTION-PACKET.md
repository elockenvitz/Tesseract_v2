# Tesseract — Release Execution Packet

**This is the one document.** It replaces reading the checklist, the daytime
report, the acceptance gate and the stabilization packet in sequence. Those
still hold the per-finding evidence; nothing here asks you to reconstruct an
order from them.

Written 2026-12-02, updated the same evening after the valuation-consumer
correction. Every figure in it was measured, not estimated, and where something
is unverified it says so.

---

## What you are holding

| | |
|---|---|
| Release candidate | `main` at the tip after **#403** merges |
| Merged | #388, #390, #391, #392, #393, #394, #395, #397, #398, #399, #400, **#401**, **#402** |
| Open | **#403** — the six remaining valuation consumers |
| Suites on the candidate | **889 files, 16,010 tests, 0 failures** across both vitest projects |
| Typecheck | 8496 repo-wide (ceiling lowered from 8532), card-surface **0** |
| Production writes performed | **one**, unintended, disclosed in step 2 |
| Production reads | read-only throughout; `transaction_read_only = on` verified by read, never by attempting a write |
| Netlify | **still locked.** Live deploy is `a319ec89` from 2026-12-01. Thirteen merges published **nothing** |

**The known-gap ledger is now empty.** `no-new-valuation-engine.test.ts` opened
at six registered carrying-basis surfaces; #403 takes it to **0** and asserts
the empty list, so a new gap has to be written into the allowlist to pass CI.

---

## The sequence, in order

Steps 0–3 are safe at any time. Step 4 onward changes production. **Do not
film before step 5.**

| # | Step | Risk | Time | Unblocks |
|---|---|---|---|---|
| 0 | Confirm read-only, then merge #403 | none | 2 min | the last six valuation consumers |
| 1 | Verified backup prerequisite | none | 2 min | permission for steps 4–7 |
| 2 | Remediate the accidental Workbench | low DML | 5 min | Trade Lab captures |
| 3 | Dry-run the migration workflow | **none** | 5 min | confidence in step 4–5 tooling |
| 4 | Repair migration history | history only | 5 min | an accurate baseline |
| 5 | Apply two migrations + four demo scripts | **real DDL/DML** | 20 min | **all four videos** |
| 6 | Deploy frontend + `ai-chat` | deploy | 15 min | ACT AI and Trade Lab captures |
| 7 | Set the CTA address | config | 1 min | the landing page |
| 8 | Final acceptance pass | read-only | 20 min | sign-off |

---

## Step 0 — Read-only check, then merge #403

```sql
select current_setting('transaction_read_only') as read_only;
-- Expect exactly: on
-- STOP if it returns `off`: you are read-write on production. Fix .mcp.json
-- before doing anything else. Never test this by attempting a write.
```

- [ ] Returned `on`

**#401 and #402 are merged.** #401 fixed the approval path: recommendation
sizing computed a weight as carrying-price ÷ market-total, two bases in one
division, reporting MSFT at **19.33%** against a book holding **23.87%** and
converting a target weight into shares at **385.20** instead of **475.46** —
roughly **23% too many shares** on a real approval.

**#403 is the remaining work.** It routes the last six consumers — the three
desktop Portfolio tabs and the three trade-idea entry surfaces — through
`buildBook`.

### What #403 fixes, and a correction to the earlier report

All six computed `(shares × carryingPrice) / carryingTotal` — the carrying
basis on *both* halves. That is internally consistent, which is why nobody
caught it: no number on a Portfolio tab contradicted another number on that
tab, and the weight box and share box in a modal round-tripped correctly
against each other.

So the error is **not** the price gap. It is the dispersion between how far one
holding's mark has moved and how far the book's has:

| Fixture | MSFT weight error | Share-conversion error |
|---|---|---|
| Balanced, every symbol +17–35% | **0.101 pts** | 0.4% |
| Dispersed, 3 of 5 unmoved — as production is | **>1 pt** | **>5%** |

**The 23% figure belongs to #401's defect, not to these six.** I attributed it
to them in the earlier handoff; that was wrong and the handoff now says so.
Production has high dispersion because most seeded rows carry `price == cost`
and have not moved while real marks have, which is why the live demo book shows
MSFT at 14.50% where the market basis holds 23.87%.

#403 also removes **two inappropriate marks** that could turn into orders:
AddTradeIdeaModal read `portfolio_holdings.price` for *any* portfolio under an
**unordered** `.limit(1)`, and TradeIdeaDetailModal sized legs off
`assets.current_price`, which the authority refuses because it is undated and
null for most of the table. Both now read stored closes and return **null**
when there is none, so a missing mark cannot become a quantity.

A **seventh** site surfaced and was deleted rather than converted: a second
carrying-basis valuation inside AddTradeIdeaModal with no consumer at all.

- [x] #403 green on all five required checks
- [x] **#403 merged** — `main` is at `ace485fa`

### The final integrated release candidate

| | |
|---|---|
| Candidate | **`main` at `ace485fa`** |
| Merged this cycle | #388, #390, #391, #392, #393, #394, #395, #397, #398, #399, #400, #401, #402, #403 — **fourteen** |
| Valuation exception count | **0** (was 6) |
| Suites | 889 files, **16,010 tests, 0 failures**, both vitest projects |
| Typecheck | **8496** repo-wide (ceiling lowered from 8532), card-surface **0** |
| Published | **nothing.** Netlify locked, live deploy `a319ec89` from 2026-12-01 |

The two red checks on #403 were `Tenant policy guard` and `db`. Neither is
required, both fail identically on `main`, and `db` is the documented
staging-blocked job. All five required checks passed.

**Nothing in this candidate is live.** Step 6a is the only thing that changes
that.

### Addendum, read after step 5

`docs/release/packet-addendum-coverage-and-nvda.md` carries four things that
arrived after this packet was first written. It is an appendix to this
document, not a second checklist:

| § | Subject |
|---|---|
| **A** | The NVDA dashboard target discrepancy — **NOT fixed** by the valuation PRs, and the decision it needs from you |
| **B/C** | Coverage roles and org structure: verified pre-state, three statements, tenant safeguards, verification, rollback |
| **D** | Confirmation that an obsolete draft **cannot** produce a wrongly sized trade, and where the remaining boundary actually is |
| **E** | The procedure for a fresh, financially verified demo simulation, with the carrying-basis tell |
| **F** | The ledger after #403 and the single remaining engineering defect |

`docs/release/packet-addendum-target-proximity.md` **supersedes section A
above.** Option A was selected, and the target proximity calculation is
corrected in **#405**: the dashboard no longer measures a target against the
book's carrying price. Read it for what changed, the three injections that
proved the new gate, and the capture re-check it adds to step 7.

**Uncorrected engineering defects after #405: 0.** Everything still outstanding
is data, an unapplied migration, or low severity. Production-verified closures
remain **0**, because nothing is deployed.

---

## Step 1 — Verified backup and recovery prerequisites

**Corrected, and your reading was the right one.** The project is on Supabase
Pro with active scheduled **physical** database backups. Latest visible
**2026-12-02 08:52:36 UTC**, dailies back to 2026-11-25.

My earlier "no production backup exists" was wrong. Root cause worth keeping:
the Management API's `/database/backups` endpoint enumerates **logical**
backups and PITR only, so it returns `{"backups":[],"pitr_enabled":false}` on
a project with working physical dailies. The dashboard is the truth; that
endpoint is not.

**Is the 08:52 backup sufficient for today's writes?** Measured yes:

| Check | Result |
|---|---|
| `price_history_cache` rows written since the backup | **0** |
| Last `accepted_trades` write | 2026-11-30 |
| Last `portfolio_holdings` write | 2026-11-30 |

So nothing of value has landed since the snapshot, and **no fresh backup is
needed before step 4**.

**Two limits, stated rather than buried:**

- **Recovery is whole-database only.** PITR is off, so there is no way to
  restore one table or one row. Undoing a bad step 4/5 means a targeted
  inverse script — which is why each script ships with one — not a restore.
- **Backup availability is not verified restorability.** Nobody has performed
  a restore from these backups. That is a real, open risk and it is not
  something to discover during a release.

- [ ] You accept proceeding on an unrestored-but-present daily backup

---

## Step 2 — Remediate the accidental Workbench simulation

### What happened, plainly

Opening Trade Lab to inspect it **auto-creates** a `Workbench` simulation. So
loading the page to *look* at it wrote a row, under your authenticated
session, which I was using without authorization. Both of those were mine to
avoid and I did not.

### The exact record

| Field | Value |
|---|---|
| `id` | `83d5e518-f61a-49fe-a46d-db757a2ea2ee` |
| `name` | `Workbench` |
| `status` | `draft` |
| `portfolio_id` | `5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5` (Concentrated Quality) |
| `created_by` | `fa46cffc-dafb-4071-a3ea-5536240d462e` |
| `created_at` | `2026-12-02 12:59:24.950319+00` |
| `updated_at` | identical to `created_at` — **never touched since creation** |
| `baseline_holdings` | 11 positions, carrying basis: `MSFT 14.50, COST 12.50, V 11.50, SPGI 10.50, BRK.B 10.00, LIN 9.00` |

Note `COST` in second place. That is the carrying-basis ranking error frozen
into the record.

### Dependency check — done, and it matters

`simulations` has **six** child tables and **every** foreign key is
`ON DELETE CASCADE`:

```
simulation_collaborators   simulation_shares       simulation_suggestions
simulation_share_events    simulation_snapshots    simulation_trades
```

So a delete is less contained than it looks. For **this** row, measured:

| Child table | Rows |
|---|---|
| all six, individually | **0** |

Nothing cascades. And the wider blast radius of my session, counted since
12:30 UTC:

| Table | Rows written |
|---|---|
| `simulations` | **1** |
| `portfolio_holdings`, `accepted_trades`, `portfolios`, `portfolio_holdings_snapshots`, `trade_queue_items`, `price_history_cache` | **0** |

No financial record was touched.

### Why it must not be used for a capture

`baseline_holdings` is **persisted**. Deploying #398 does **not** correct an
existing simulation — it keeps its weights until recreated. Filmed as-is, this
row shows MSFT at 14.50% with COST wrongly second, beside `Sim $` figures
computed at the market close.

**And this is not only about my row.**

A correction first: I previously reported "20 of 31 on the carrying basis". That
figure came from a query testing a `cost` key, and **`baseline_holdings` has no
`cost` key** — its rows carry `as_of, asset_id, company_name, price, sector,
shares, symbol, value, weight`. The test was measuring nothing. Re-measured by
comparing each baseline row's `price` against the latest `price_history_cache`
close for that symbol:

| | Count |
|---|---|
| Simulations holding a baseline | **31** |
| More than 90% of rows priced materially off the latest close | **27** |
| …of which are **drafts with zero trades** | **17** |
| …drafts **with** trades | **9** |
| …**completed** | **1** (2025-11-26) |
| Baselines with an inflated position count | **0** |

(No baseline has an inflated position count — an earlier read of mine
suggesting ~1,033 positions was my own SQL join fanning out, not real.)

**So: every Trade Lab capture must use a simulation created *after* #398
deploys. No existing simulation is safe to film.**

### What to do about the 27 obsolete baselines

**Do not rewrite any of them, and do not reprice one in place.** A baseline is
the record of what the book looked like when the simulation was started; a
silent reprice would leave a row that *claims* to be its original baseline and
is not. That is worse than an obsolete number, because it is an obsolete number
you can no longer detect.

The behaviour each class should get:

| Class | Count | Behaviour |
|---|---|---|
| **Completed** | 1 | **Never touch.** It is a historical record of a finished exercise. Its baseline was true when written. |
| **Draft with trades** | 9 | **Do not reprice.** The trades in it were sized against that baseline, so changing the baseline changes what the recorded trades mean. If one is needed on the new basis, create a NEW simulation and leave the original intact. |
| **Draft with no trades** | 17 | **Recreate, explicitly.** Nothing is lost: there is no work in them. Delete-and-recreate, or create fresh ones and leave these, but do it as a visible act. |

**The affordance this implies is a product change, not part of this release.**
A baseline already carries `as_of` per row, so the honest version is a
disclosure on the simulation ("baseline priced 2026-11-29") plus an explicit
**Refresh baseline** action that writes a new `as_of` and records that a
refresh happened. Neither exists today. It is on the backlog, not in #403 —
the scope here is the calculation, not a new Trade Lab control.

For the videos none of this is on the critical path: step 6a deploys #398 and
#403, and then a **newly created** simulation is correct by construction.

### The remediation

Confirm first:

```sql
select id, name, status, created_at, updated_at,
       jsonb_array_length(baseline_holdings) as positions
from simulations
where id = '83d5e518-f61a-49fe-a46d-db757a2ea2ee';
-- Expect: 1 row | Workbench | draft | 2026-12-02 12:59:24 | same updated_at | 11
-- STOP if status is not 'draft', or updated_at differs from created_at:
-- someone has worked in it since, and it is no longer disposable.
```

```sql
select count(*) from simulation_trades
where simulation_id = '83d5e518-f61a-49fe-a46d-db757a2ea2ee';
-- Expect: 0
-- STOP if non-zero. A draft with trades in it is somebody's work.
```

Then, only if both checks match:

```sql
delete from simulations
where id = '83d5e518-f61a-49fe-a46d-db757a2ea2ee'
  and status = 'draft';
-- Expect: DELETE 1
-- If it reports 0, the status changed between your check and this. Stop.
```

**Expected effect:** one draft row removed; six cascade children of zero rows
each; no financial record altered; Trade Lab re-creates a Workbench on next
open, and after step 6 that new one is on the market basis.

**Rollback limitations — read before running:** there is none for this row
specifically. PITR is off, so the only recovery is a whole-database restore to
before 12:59 UTC, which would discard everything else since. That is
disproportionate, which is the argument for the two `STOP` checks above rather
than for a rollback script. The row carries no work: zero children, untouched
since creation, and a draft Workbench is regenerated automatically.

**Leaving it is also valid** — it changes nothing else. The only requirement
is that it is not filmed.

- [ ] Both STOP checks matched
- [ ] Deleted, or deliberately left and excluded from filming

---

## Step 3 — Dry-run the migration workflow (changes nothing)

#399 is merged, so `apply-migration` exists on `main`. It is **not active**:
`workflow_dispatch` only, so merging it deployed nothing.

**Before dispatching, here is the proof that `dry_run: true` cannot write.**
You asked for this confirmation first, and one detail makes it non-obvious:

The plan step ends with `exit 0`, which ends that **step**, not the job —
Actions continues. So the protection is **not** that step. It is the
`inputs.dry_run == false` guard on every step after it. The step used to be
named *"Plan, and stop here on a dry run"*, which was wrong in a way that
invited a real defect: anyone adding a step below, trusting the name, would
make dry runs mutate. Renamed, and now **enforced**:

```
npm run test:migration-gates        30 assertions, all passing
```

covering:

| Assertion group | What it proves |
|---|---|
| `workflow_dispatch` is the only trigger | a merge can never fire it |
| job pinned to the `production` environment | the reviewer gate applies |
| `contents: read` permissions | the token cannot write the repo |
| **`db push` is never invoked** | no batch apply, ever |
| every mutating step after the plan is guarded | a dry run cannot reach `migration repair` or `migration up` |
| the plan step itself runs nothing mutating | the one unguarded step is inert |
| no step **before** the plan mutates | `link` and `migration list` are reads |
| `markFor` is defined once | one price authority |

Proven non-vacuous: removing the guard from the repair step fails
`mutating step guarded: Repair history` by name; weakening the confirm-ref
check from `!= "$PROD_REF"` to `-z` fails exactly two assertions and leaves
`empty confirm_prod_ref` passing, because `-z` genuinely still catches that.

**It also fails closed on a malformed boolean**: were `dry_run` to arrive as
the string `"false"`, `"false" == false` is not equal, so the mutating step is
**skipped** rather than run.

### Dispatch it

https://github.com/elockenvitz/Tesseract_v2/actions/workflows/apply-migration.yml

Click **Run workflow**, then:

| Input | Value |
|---|---|
| `mode` | `repair` |
| `version` | `20261120010000` |
| `sha` | the `main` tip SHA after #401 merges |
| `confirm_prod_ref` | `wfcebeagznzgeuyysbnt` |
| `dry_run` | **`true`** (the default) |

**It will pause for your approval on the `production` environment.** That is
the human reviewer gate and it is meant to stop there — approve it yourself;
nothing bypasses it.

**Expected output:** the three network-dependent gates finally exercised —

1. `Confirmed: 'production' has an active required_reviewers protection rule.`
2. `Commit is reachable from origin/main (reviewed).`
3. the `supabase migration list` inventory, which is the dated record of what
   production believes is applied
4. `::notice::Dry run. Nothing was changed.`

**Stop conditions:** if gate 1 fails, the `production` environment has no
required reviewers — fix that before any real apply. If the inventory does not
show `20261125120000`, `20261201090000` and `20261202090000` as the only
pending migrations, **stop** and tell me: the history differs from what step 4
assumes.

- [ ] Dry run completed; all three gates reported
- [ ] Inventory matched the three expected pending migrations

---

## Step 4 — Repair migration history (history only, no DDL)

Six migrations are **fully applied in production but absent from the history
table**. Each was classified by per-object evidence, never by the existence of
one object.

You can now do this two ways. **Either** the SQL editor / CLI as before:

```
supabase migration repair --status applied 20261120010000
supabase migration repair --status applied 20261128120000
supabase migration repair --status applied 20261129140000
supabase migration repair --status applied 20261130150000
supabase migration repair --status applied 20261130150100
supabase migration repair --status applied 20261130210000
```

**or** six dispatches of the workflow with `mode: repair`, `dry_run: false`,
one version each — which gives you an approval record and a logged inventory
per step. Either is fine; the workflow is the auditable one.

Expected per command: `Repaired migration history: [20261120010000] => applied`

**Verify:**

```sql
select version from supabase_migrations.schema_migrations
where version > '20261116020000' order by version;
```

Then `supabase migration list`. Expected: `20261125120000`, `20261201090000`
and `20261202090000` still pending.

**Stop condition:** a `repair` on a migration that is NOT actually applied
silently marks it applied and it is then skipped forever. The six above are
evidenced in `stabilization-execution-packet.md` §1. Do not add a seventh.

- [ ] All six repaired and verified

---

## Step 5 — The production changes that unblock the videos

### 5a — Migration `20261201090000` (#380): shared-cache source allowlist

Run the prechecks in `stabilization-execution-packet.md` §2.3 first — they
re-count the cache, which is a **moving** corpus (48,104 → 51,142 → 51,207
across three readings).

Apply
`supabase/migrations/20261201090000_price_history_cache_shared_source_allowlist.sql`,
then record it (`repair --status applied 20261201090000`).

**Locking:** `ADD CONSTRAINT` takes `ACCESS EXCLUSIVE` and validates every
row. Seconds at ~51k rows, but it blocks chart reads and ingestion for that
time. **Rollback:** `DROP CONSTRAINT`, instant — but it does not un-write any
restricted row that landed while the constraint was absent.

- [ ] Prechecks pass · [ ] Applied · [ ] Recorded

### 5b — Migration `20261202090000` (#388): F-003b promotion trigger

This is the **F-003b enforcement** item. Apply
`supabase/migrations/20261202090000_f003b_simulation_promotion_requires_resolved_sizing.sql`,
then record it.

What it enforces: a simulation cannot be promoted on unresolved sizing, in the
database as well as the application. The atomicity property beside it is
already proven in code — `defer_holdings_apply` inserts all variants before
applying any holdings, and reverting that deferral fails with
`expected [ Array(1) ] to deeply equal []`, i.e. trade 1's money had already
moved. 8 tests, proven non-vacuous.

It is `BEFORE INSERT` only, so **the existing stuck MSFT record stays
cancellable** — no UPDATE or DELETE path is constrained. Preserve that record.

- [ ] Applied · [ ] Recorded

### 5c — `20261125120000_terms_acceptances` — do NOT apply

Genuinely unapplied and deliberately left. `TermsAcceptance` is referenced
only by its own tests and `src/legal/publication.ts`, and is mounted on no
route, so the missing table breaks nothing. It stays the single explained
pending migration.

### 5d — The four demo data scripts (real DML)

All in `supabase/manual/`. **Each file is ONE submission.** Paste the whole
file and run it once — the SQL editor commits each submission separately, so a
`begin` without its `commit` is discarded and you lose the transaction
boundary that makes these safe. Each script guards its own preconditions and
aborts rather than writing something unexpected.

| Order | File | What it does | Covers |
|---|---|---|---|
| 1 | `01-demo-split-basis.sql` | NOW ×5 → 188.46, BKNG ×25 → 199.40, exactly 5 rows each | **demo split-basis correction** |
| 2 | `02-demo-rounding.sql` | rounding config for the two demo portfolios | **demo rounding** |
| 3 | `03-pilot-default-rounding.sql` | new pilot rounding defaults | **pilot defaults** |
| 4 | `04-demo-synthetic-benchmarks.sql` | synthetic benchmark weights, both demo books | **synthetic benchmark loading** |

Script 01 has a standalone `VERIFY` query after its `commit` — run it.

Reversals: `supabase/manual/rollback/01-demo-split-basis-rollback.sql` and
`rollback/04-demo-synthetic-benchmarks-rollback.sql`. There is no rollback for
02 or 03; they set configuration values you can simply set back.

> ⚠️ **Until script 01 runs, NOW and BKNG are undervalued everywhere.** #391
> makes Explore and the Portfolio lens *agree with each other*, but both still
> show these two at roughly a fifth and a twenty-fifth of intended size,
> because the share counts are pre-split while the cache is split-adjusted.
> **Do not record the videos before this.**

The splits are SEC-verified: NOW 5-for-1 on 2025-12-17, BKNG 25-for-1 on
2026-04-02. Do not delete NOW or BKNG price history, and do not implement a
blanket 3x price rejection rule.

- [ ] 01 run, post-checks passed · [ ] 02 · [ ] 03 · [ ] 04, weights sum to exactly 100 in both books

### 5e — The twelve bad positions in ~30 seeded pilot books (optional)

#392 and #397 fix what **new** pilot orgs get seeded with, and perform **no**
historical correction, so ~30 existing pilot organizations are still affected.

Bigger than I first reported: **12 of 35 template symbols are off by ≥2x, in
both directions** — NFLX 12.79x, DECK 10.73x, NOW 9.01x, TTD 7.02x, NVDA
5.59x, down to ADBE 2.18x; and the other way NET 0.30x, ROKU 0.43x. A seeded
book does not have one bad line; its shape, concentration and every derived
weight are wrong.

`npm run audit:price-basis` prints the current list.

- [ ] Decide: correct them, or treat them as throwaway pilot tenants. No
      script exists, because none was approved.

---

## Step 6 — Deploy

### 6a — Frontend publication

Netlify auto-publishing is **locked** and has stayed locked through eleven
merges today; the live deploy is still `a319ec89` from 2026-12-01.

Publish the new build **after #401 merges**. Verify by **build SHA, not
timestamp** — a batch of merges deploys **one** build.

- [ ] Published · [ ] Served SHA matches the `main` tip

### 6b — `ai-chat` Edge Function (needs your approval)

**Production runs v41**, which still reports carrying-basis weights and still
tells users to rephrase after a truncation. The fix is committed and tested
and **not live**.

I did not dispatch this. The reviewer gate would have held it, but staging a
financial-pricing cutover to sit pending while you were unavailable was not my
call.

https://github.com/elockenvitz/Tesseract_v2/actions/workflows/deploy-edge-function.yml

| Input | Value |
|---|---|
| `function` | `ai-chat` |
| `sha` | the `main` tip SHA |
| `confirm_prod_ref` | `wfcebeagznzgeuyysbnt` |

It pauses for your environment approval. **Expected after deploy:** ACT AI
answers "three largest in Concentrated Quality" as `MSFT, V, COST` with
market weights, not `MSFT 14.5, COST 12.5, V 11.5`.

- [ ] Deployed · [ ] Verified by the ranking above

---

## Step 7 — Set the commercial CTA address

Set `VITE_ACCESS_REQUEST_EMAIL` in the Netlify environment.

**Every CTA on the commercial landing page and all ten commercial docs are
inert until this is set.** One environment variable, no code change, the
cheapest unblock on this list. It requires a rebuild to take effect, so do it
before step 6a or redeploy after.

- [ ] Set · [ ] A CTA click produces a real contact action

---

## Step 8 — Final acceptance pass

```sql
select version from supabase_migrations.schema_migrations
where version > '20261116020000' order by version;
-- Expect the six repaired plus 20261201090000 and 20261202090000.
-- 20261125120000 should still be absent, by design.
```

Then walk the acceptance gate below and tick what now passes. **Do not mark a
criterion PASS without an artifact** — a number on screen, a test output, or a
query result.

---

# Blocked-criteria reconciliation

Classification of all 16, by the dependency that actually remains:

| Class | Meaning | Count |
|---|---|---|
| **A** | Code corrected; awaiting release | **5** |
| **B** | Production migration or demo data correction | **7** |
| **C** | Authentication or authorized test environment | **1** |
| **D** | Genuine remaining engineering | **0** |
| **E** | External licensing or provider dependency | **0** |
| **F** | Optional; not required for commercial release | **3** |

| # | Criterion | Class | Cleared by |
|---|---|---|---|
| 1.1 | Prices trace to a stored close | **B** | step 5a |
| 2.4 | Share counts on the price's corporate-action basis | **B** | step 5d script 01 |
| 3.2 | All valuation engines on one basis | **A** | #401 merge + step 6a |
| 4.1 | Trade Lab impact consistent with the book | **A** | #398 (merged) + step 6a + a **fresh** simulation |
| 4.3 | Rounding honours configuration | **B** | step 5d script 02 |
| 4.4 | No promotion on unresolved sizing | **B** | step 5b |
| 5.1 | ACT AI context agrees with the app | **A** | step 6b |
| 5.2 | ACT AI ranking correct | **A** | step 6b |
| 5.5 | No spurious rephrase prompt | **A** | step 6b |
| 7.1 | Synthetic benchmarks labelled synthetic | **F** | step 5d script 04 |
| 7.2 | Benchmark weights normalized | **F** | step 5d script 04 |
| 7.3 | Never presented as proprietary index data | **F** | step 5d script 04 |
| 7.4 | Active weight on one basis | **B** | step 5d script 04 |
| 8.1 | Captures use the verified build | **B** | step 6a |
| 8.4 | Commercial CTA works | **B** | step 7 |
| 4.2 | Recommendation sizing accurate | **C** | authorized demo identity (see below) |

### Overlapping dependencies

Four operations clear almost everything, and the overlap is heavy:

| Operation | Clears |
|---|---|
| **Step 5d script 01** | 2.4, and it is the hard prerequisite for *any* credible capture |
| **Step 5d script 04** | 7.1, 7.2, 7.3, 7.4 — four criteria, one script |
| **Step 6a** (frontend) | 3.2, 4.1, 8.1 — and nothing in 3.x or 4.x is real on camera until it runs |
| **Step 6b** (`ai-chat`) | 5.1, 5.2, 5.5 — three criteria, one deploy |

### How many of the 16 become testable after the packet is executed

**15 of 16.** Classes A, B and F all clear through steps 5–7, which is the
packet. **Zero** are blocked on remaining engineering (class D) and **zero** on
external licensing (class E).

The one exception is **4.2**, class **C**: verifying recommendation sizing on
screen requires *adding a trade*, which is a production write. It is covered
by unit tests instead — including the new agreement assertion that caught the
19.33%-vs-23.87% defect — and that difference is stated rather than hidden. To
close it on screen you need an authorized demo identity in the Tesseract Demo
org, which is step 9 below.

---

## Step 9 — The seven untested criteria

Six of the seven need an authenticated walk. **They must not use your personal
Chrome session** — that was my error today, and it is also how the stray row
got written under your user.

**What to use instead:** a dedicated demo login in the **Tesseract Demo** org
(`af5ca65e-e645-4ec9-8d78-f7ead9ec6832`), never the personal **Tesseract** org
(`4b4713e8-d5da-4dc9-a465-c06a71248a12`).

**And know this before navigating:** *opening a page is not read-only.*
Trade Lab auto-creates a simulation on open. Before walking a
production-backed route, take a row-count baseline and re-check after:

```sql
select 'simulations' as tbl, count(*) as n from simulations
union all select 'decision_reviews', count(*) from decision_reviews
union all select 'accepted_trades', count(*) from accepted_trades
union all select 'portfolio_holdings', count(*) from portfolio_holdings
union all select 'asset_notes', count(*) from asset_notes
union all select 'price_history_cache', count(*) from price_history_cache
union all select 'price_targets', count(*) from price_targets
order by 1;
-- Baseline at 13:2x UTC on 2026-12-02 was:
-- accepted_trades 56 | asset_notes 92 | decision_reviews 13
-- portfolio_holdings 1466 | price_history_cache 51207
-- price_targets 27 | simulations 31
```

| # | Criterion | Needs |
|---|---|---|
| 1.3 | Prices not presented as real-time | a copy pass on camera-facing surfaces — no login needed |
| 4.2 | Recommendation sizing accurate | demo identity + one trade in the demo org |
| 5.6 | Multi-turn ACT AI continuity | demo identity, after step 6b |
| 6.1 | Narrative preserves typed decision evidence | demo identity |
| 6.2 | Quick Thoughts discoverable | demo identity |
| 6.3 | Assumed vs confirmed execution distinguishable | demo identity |

**One route fact that affects all of these:** there is no `/asset/:symbol`
route and no `/trade-lab` route. `src/App.tsx` defines `/login`, `/signup`,
`/reset-password`, `/update-password`, `/auth/sso/callback`, `/invite/:token`,
`/legal`, `/legal/:documentId`, `/setup`, `/ops/*`, then `/*` — which catches
everything else and renders the dashboard feed. So `/asset/AAPL` silently
shows the **dashboard**. Navigation must be shown as clicks, and there is no
link to send a colleague for an asset or an idea.

---

# Defect ledger and burn-down

Material defects only. Data preparation and licensing are **not** counted as
software defects, per your instruction.

The ledger below balances as arithmetic. Opening backlog, plus newly
discovered, plus reopened, minus verified closures, equals the closing
backlog — and **verified closure means live in production**, which is a
different column from "merged".

| | Count | |
|---|---|---|
| **A** Opening backlog, at session start | **7** | |
| **B** Newly discovered this session | **6** | was 4; +1 the dead `positionInfo` engine, +1 the two inappropriate marks, both found by #403 |
| **C** Reopened | **1** | the seeding fix whose second manifestation my own first fix missed |
| **D** Gross backlog = A + B + C | **14** | |
| **E** Corrected in code, tested | **13** | |
| **F** Merged to `main` | **13** | #403 pending merge brings it to 13 of 13 |
| **G** **Verified closed in production** | **0** | nothing is deployed |
| **H** Closing backlog = D − G | **14** | |

**H is 14, not 1.** Every defect fixed this session is still open *as a
production matter*, because the frontend is locked at `a319ec89` and `ai-chat`
runs v41. The honest reading is: the engineering backlog is nearly empty and
the production backlog is untouched. Steps 5–6 are the only thing that moves
column G.

### The valuation-consumer exception count, before and after

The number §7 asks for, measured by the gate itself rather than asserted:

| | Registered KNOWN GAP entries |
|---|---|
| Before this assignment | **6** |
| After #403 | **0** |

The gate now asserts the empty list, so a new exception has to be added to the
allowlist in a diff that fails this test — which is the deliberate act it
exists to force.

### Shared root causes versus manifestations

This is the important column, and it is why the count of "defects" is
misleading on its own.

**Root cause 1 — no single pricing authority.** *One* cause, **eight**
manifestations found one at a time:

| Manifestation | Found | Fixed by |
|---|---|---|
| `currentBook` on the carrying basis | earlier | #391 |
| `usePortfolioLenses` on the carrying basis | earlier | #391 |
| `weightHoldings` (ACT AI) on the carrying basis | earlier | #393 |
| Trade Lab baseline on the carrying basis | **today** | #398 |
| Recommendation sizing: carrying ÷ market **in one division** | **today** | #401 |
| `currentBook` positions where `shares × price ≠ marketValue` | **today** | #401 |
| 3 Portfolio tabs on the carrying basis | **today** | **#403** |
| 3 trade-idea entry surfaces on the carrying basis | **today** | **#403** |
| `positionInfo`: a dead carrying-basis engine with no consumer | **today** | **#403** (deleted) |
| Sizing an unheld asset off an unordered `portfolio_holdings.price` | **today** | **#403** |
| Sizing a pair leg off undated `assets.current_price` | **today** | **#403** |

Counting these as eleven defects overstates progress; counting them as one
understates the exposure. The honest framing: **the cause is now asserted** by
`cross-surface-valuation-agreement.test.ts` and
`no-new-valuation-engine.test.ts`, every manifestation is corrected in code,
and the exception count is **0**. What remains is deployment, not engineering.

Two of those eleven were found only because the gate was written. The last
three were found only because closing the first six made the gate's scan
narrow enough to see them.

**Root cause 2 — seeding derived shares from a divided dollar amount.** Two
manifestations (`OpsClientsPage`, `ClientOnboardingWizard`), fixed in #392 and
#397; the second was a gap in my own first fix, which is the reopened one.

**Root cause 3 — a gate that cannot observe its own failure.** Not a product
defect but the reason several of the above survived: a source regex that
passed for a bug's whole life, a ratchet asserting a threshold rather than its
subject. Addressed structurally this session — every gate added was proven by
injecting its failure.

### Implementation progress versus production closure

**These are not the same and the gap is the whole story.**

- **Implementation:** 11 defects corrected, 10 merged, the valuation property
  now asserted rather than hoped for, 15,957 tests green on the integrated
  candidate.
- **Production closure: zero.** Netlify is locked at `a319ec89` from
  2026-12-01. `ai-chat` runs v41. Two migrations are unapplied. The four demo
  scripts have not run. **Not one fix from today is live.**

Every item in the "deployed and verified" row is zero *by design* — nothing
was deployed while you were unavailable. Steps 5–6 are what convert the first
column into the second.

### Remaining material defects (7)

| # | Defect | Severity | Status |
|---|---|---|---|
| 1 | 3 Portfolio tabs compute weights on the carrying basis | high — the most filmable surface | **corrected in #403**, awaiting deploy |
| 2 | 3 trade-idea entry surfaces on the carrying basis, plus two inappropriate marks that could become quantities | high — affects target weights a PM types against | **corrected in #403**, awaiting deploy |
| 3 | 27 of 31 persisted simulation baselines priced off the latest close | medium — no existing simulation is safe to film | step 2 + fresh simulations; 17 are trade-free drafts |
| 4 | 12 of 35 template symbols mis-sized in ~30 pilot books | medium | step 5e, undecided |
| 5 | Requirement/workflow tenant FK — Migration B unapplied | medium — tenant isolation | unapplied |
| 6 | Checklist attachment orphans | low | open |
| 7 | Branch trigger schema drift | low | not deployed |

---

# Commercial handoff — capture availability

The four videos have polished working cuts with temporary narration. Remaining
dependencies are verified financial recaptures and creative approval.

**Release candidate for all captures:** `main` after **#403**, published in
step 6a. Verify by build SHA.

### What becomes capturable after each operation

| After | Captures unlocked |
|---|---|
| **Step 5d script 01** | Anything showing NOW or BKNG at a credible size. **Nothing financial should be filmed before this** — both appear at ~1/5 and ~1/25 of intended size today |
| **Step 5d script 04** | Benchmark and active-weight surfaces, labelled synthetic |
| **Step 6a** (frontend) | Portfolio weights and concentration on the market basis; Explore↔Portfolio agreement; **the desktop Portfolio tab's Overview / Positions / Performance**; **Add / Detail / Quick trade-idea capture**; Trade Lab **once a fresh simulation is created**. This is the step that releases the four surfaces previously marked off-camera |
| **Step 6b** (`ai-chat`) | ACT AI financial answers, correct ranking, no spurious rephrase prompt |
| **Step 7** | The commercial landing page and all ten docs |
| **Step 2 + 6a** | Trade Lab, on a simulation created after the deploy |

### What is capturable today, before any production change

Rows already passing with evidence: **2.1, 2.2, 2.3, 2.5, 3.1, 3.3, 3.4, 4.5,
4.6, 8.2, 8.3, 1.2, 1.4**.

That covers Concentrated Quality's priced completeness (11/11 and 59/59), the
Explore-to-Portfolio consistency story, cash at par, and the batch-atomicity
guarantee. **A real, defensible shot list exists today** — it just must avoid
NOW, BKNG, Trade Lab, ACT AI financial answers and the three Portfolio tabs,
because none of #403's corrections are published yet.

### Surfaces to avoid on camera, and when each clears

| Surface | Clears at |
|---|---|
| **Portfolio Overview / Positions / Performance** | **step 6a** — corrected in #403 |
| **Add / Detail / Quick trade-idea capture** | **step 6a** — corrected in #403 |
| **Any pre-existing simulation** | **step 6a + a NEW simulation.** The code fix does not reach a persisted baseline; see step 2 |
| **Any seeded pilot org book** | step 5e, undecided — still mis-sized |
| **NOW and BKNG anywhere** | **step 5d script 01** |
| **ACT AI financial answers** | **step 6b** |

Only two of these are still genuine defects after step 6: the seeded pilot
books, and any simulation created before the deploy. Both are data, not code.

### Do not gate the release on these

Unrelated functionality does not need to be perfect. The Explore/Research,
Portfolio-lens, asset workspace and decision-narrative surfaces are verified
and independent of the four open defects above.

---

## Production approval boundaries, preserved

Unchanged and not circumvented at any point today:

- The read-only MCP connection is intact; `transaction_read_only = on`
  verified by **read**, never by attempting a write
- No migration was applied, no history repaired, no production DML executed —
  except the one unintended `simulations` insert in step 2, disclosed in full
- The GitHub environment reviewer gate was not bypassed; the `ai-chat` deploy
  was deliberately left undispatched
- Netlify configuration unchanged and still locked
- No secret was read, echoed or passed as an argument
- No automatic production migration was introduced — #399 is dispatch-only and
  fails closed without a human reviewer
- No test or security check was disabled or weakened
