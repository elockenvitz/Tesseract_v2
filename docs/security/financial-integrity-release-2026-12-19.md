# Consolidated financial integrity release — prepared 2026-12-19

**Status: prepared locally. Nothing is pushed, deployed, or applied to any
hosted database.** Five local commits on `staging`, ahead of
`origin/staging`. No Netlify build has been triggered.

This document is the package. It does not execute anything.

---

## 1. The worst thing in here

**Before this change set, a portfolio manager approving a recommendation moved
the book by an amount the application computed against the wrong denominator,
through nine separate database round trips, any of which could fail and leave
the records disagreeing with each other.**

Three distinct faults, in descending order of consequence:

1. **Sizing read the carrying cost, not the market.** A target weight was
   divided by the book's cost basis where no stored close was found, because
   `markFor` falls back to the row's own carrying price for both the numerator
   and the denominator. On the Brightwater book this valued the portfolio at
   $246,401,838 instead of $243,376,052 and reported NVDA at 10.3863% instead
   of 7.7045%.

2. **A trade could reverse its own direction.** One production record — a QA
   row, `180dc9cd-97fb-4a22-9835-4b79ac64434d` — is an `action = 'buy'` with
   `delta_shares = -1674`. Nothing prevented another.

3. **`authenticated` could move holdings directly.** `apply_trade_to_holdings`
   was executable by any signed-in client, and `accepted_trades` accepted a
   direct `INSERT`. A caller could move a position with no trade record behind
   it at all. Proven on a disposable cluster: shares set to 999,999 at a price
   of 1.00, zero rows in `accepted_trades`.

Each is closed below. **Item 3 is the only one that was reachable by someone
who was not using the product as intended**, and its containment migration is
the one already staged for production.

---

## 2. Commits, in order

| SHA | Subject | Files |
|---|---|---|
| `235cb447` | Size a committed trade at the market, and refuse one that reverses itself | 12 |
| `2677e1d1` | Contain production execution, and put Trade Lab on the market basis too | 12 |
| `5219b27f` | Make a trade commit as one transaction, sized by the database | 6 |
| `8cfe25d0` | Route the Decision Inbox through the transactional boundary | 14 |
| `04e4d61c` | Size a target weight against the denominator the book actually has | 9 |

`git log --oneline origin/staging..HEAD` reproduces this list.

### Changed files (34 across the five commits)

Database:
```
supabase/migrations/20261219200000_accepted_trade_direction_invariant.sql
supabase/migrations/20261219210000_contain_accepted_trade_execution.sql
supabase/migrations/20261219220000_transactional_execution_boundary.sql
supabase/release/execution-containment-manifest.json
supabase/release/rollback/20261219210000_contain_accepted_trade_execution_rollback.sql
supabase/release/rollback/20261219220000_transactional_execution_boundary_rollback.sql
```

Application:
```
src/lib/decisions/accept-sizing.ts
src/lib/decisions/approve-errors.ts
src/lib/decisions/execute-decision-trade.ts          (new)
src/lib/services/accepted-trade-service.ts
src/lib/services/decision-request-service.ts
src/lib/services/execute-sim-variants-service.ts
src/lib/supabase-typed.ts
src/lib/trade-lab/baseline-holdings.ts
src/hooks/useAcceptedTrades.ts
src/hooks/useCurrentBook.ts
src/components/mobile/MobileDashboard.tsx
src/components/trading/ApproveExecutePreview.tsx
src/components/trading/CreateSimulationModal.tsx
src/components/trading/DecisionInbox.tsx
src/pages/SimulationPage.tsx
src/types/trading.ts
```

Tests (9 files), release infrastructure (2 files), documentation (1 file).

---

## 3. Migrations, checksums, and the order they must go in

| Version | File | sha256 |
|---|---|---|
| `20261219200000` | `..._accepted_trade_direction_invariant.sql` | `02c8ce5ccaaa3f065f2f0d9f1bbcc7f48f0508cd16e1a55c01d1ca5fe3d00825` |
| `20261219210000` | `..._contain_accepted_trade_execution.sql` | `4371117e74e23f6f5b87592fc15da9af603bdb95d9adf86e87fe1fb302fd41b0` |
| `20261219220000` | `..._transactional_execution_boundary.sql` | `9ec8e52a7320dbb415a393e7889656c61aabd8d76709e7c8cd567d35f5dd9377` |

Rollbacks:

| File | sha256 |
|---|---|
| `20261219210000_..._rollback.sql` | `328856cb3769481ace830b253b5340fd1feea32ce2f40ca48fb2507f30867070` |
| `20261219220000_..._rollback.sql` | `01adec4e932ff83e4d0993a10ad76f1c2e250832383e8c6007011ca763fbc4e8` |

Manifest: `execution-containment-manifest.json`,
`21af547375ae5d5436faaca141839f3364bb95506c8024501fd14529366d5fdd`.

> The boundary migration's checksum **changed during integration**. An earlier
> hash (`dfc4553d…`) was recorded before the PM-approved sizing arguments
> existed. Wiring the application revealed the function was sizing from the
> analyst's number rather than the PM's, and the fix changed the signature.
> Any earlier hash on record for this file is stale by design.

### Dependency order

```
20261219200000  direction invariant     independent
        |
20261219210000  containment             independent of 200000
        |                               MUST precede 220000
20261219220000  transactional boundary  depends on 210000
```

**Why 210000 must precede 220000.** The boundary is `SECURITY DEFINER`, and
the entire justification for that is that containment has already closed
direct `INSERT` on `accepted_trades` — an `INVOKER` function would need that
grant handed back. Applied in the other order there is a window in which the
governed path and the legacy grant are both open.

**Why the frontend must follow the database.** `execute_decision_trade` is now
the *only* path the Decision Inbox has. Serving the new frontend against a
database without `20261219220000` makes every approval fail with
`function public.execute_decision_trade does not exist`. The reverse is
harmless: the migration applied without the new frontend adds an unused
function.

### Column preconditions on 220000 — one of them blocks production

A plpgsql function body is **not validated when the function is created**. A
reference to a column that does not exist applies perfectly cleanly and fails
the first time a PM clicks Approve. The migration therefore asserts, at apply
time, that every column it writes exists; the assertion was proven to fire by
dropping the three columns production is missing and watching the apply refuse
by name.

Measured read-only on 2026-12-19:

| Column the boundary writes | Staging | Production |
|---|---|---|
| `accepted_trades.price_basis` | present | **ABSENT** |
| `accepted_trades.price_as_of` | present | **ABSENT** |
| `accepted_trades.price_gated` | present | **ABSENT** |
| all other 22 | present | present |
| `portfolio_holdings.created_by` | present | present |
| `portfolio_trade_events.created_by` | present | present |

**Staging is ready. Production is not** — `20261211170000` adds those three
columns and has never been applied there (ledger row absent AND the columns
genuinely absent; the ledger alone would not have been evidence). It must
precede `20261219220000` on production.

This migration also shipped, until this evening, with `created_by` in the
`accepted_trades` insert — **a column that exists in neither database**. It was
there because the disposable test fixture had it, and the fixture had it
because I wrote the fixture: 52 database checks passed against a schema that
exists nowhere. The apply-time assertion above exists because of that, and the
fixture is now aligned to staging's real column set.

### Uniqueness precondition on 220000

`idx_accepted_trades_one_execution_per_decision` is `UNIQUE` over all history.
If a target database already holds two non-correction trades sharing one
`decision_request_id`, `CREATE UNIQUE INDEX` fails and the whole migration
aborts with nothing applied.

Checked 2026-12-19, read-only: **production 0 colliding groups** (56 trades, 51
with a `decision_request_id`), **staging 0 colliding groups**.

---

## 4. Grants and revokes

### Removed by containment (`20261219210000`)

```sql
REVOKE INSERT   ON public.accepted_trades FROM authenticated;
REVOKE INSERT   ON public.accepted_trades FROM anon;
REVOKE EXECUTE  ON FUNCTION public.apply_trade_to_holdings(uuid,uuid,numeric,numeric,numeric) FROM authenticated;
REVOKE EXECUTE  ON FUNCTION public.apply_trade_to_holdings(uuid,uuid,numeric,numeric,numeric) FROM PUBLIC;
```

The `FROM PUBLIC` line is not redundant. PostgreSQL grants function `EXECUTE`
to `PUBLIC` by default; revoking from `authenticated` alone can be a complete
no-op that reports success. A disposable-cluster check reproduced exactly
that: after revoking from `authenticated`, the role could still call the
function. Production's own ACL happens not to carry the `PUBLIC` grant, so
this line is defence against the general case, and the migration asserts the
outcome either way.

### Retained deliberately

`SELECT`, `UPDATE`, `DELETE` on `accepted_trades` for `authenticated`; all
`service_role` privileges; `INSERT`/`UPDATE` on `portfolio_holdings`. Holdings
import and portfolio maintenance are separate authorized capabilities and are
untouched — **this change set does not contain all portfolio mutation, and does
not claim to.**

### Added by the boundary (`20261219220000`)

```sql
REVOKE ALL ON FUNCTION public.execute_decision_trade(...)  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.execute_decision_trade(...) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.portfolio_book_digest(uuid)  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.portfolio_book_digest(uuid) TO authenticated, service_role;
```

---

## 5. RLS posture

**No policy is created, altered, or widened anywhere in this change set.**

Both new functions are `SECURITY DEFINER` and therefore bypass RLS by design.
Each authorizes its own caller before touching anything:

- `execute_decision_trade` derives the caller from `auth.uid()` and the
  portfolio from the decision record. **Neither is a parameter** — there is no
  `p_portfolio_id` or `p_organization_id` to forge. It then requires
  `portfolio_in_current_org(...)` **and**
  `user_has_portfolio_execute_authority(...)`, both existing `SECURITY
  DEFINER` helpers. `search_path` is pinned to `public, pg_temp`, every
  reference is schema-qualified, and there is no dynamic SQL.
- `portfolio_book_digest` carries `portfolio_in_current_org(...)` inside its
  own `WHERE` clause, so an out-of-org caller receives `NULL` rather than a
  digest — it cannot be used to probe another organization's holdings.

`portfolios.funding_model` is a new column on an existing table and inherits
that table's policies unchanged.

The application reads `funding_model` through the portfolio join the Decision
Inbox already makes. A standalone read of the portfolios table was the first
attempt and the frontend tenant lint rejected it for having no
`organization_id` filter; the lint was right, and carrying the field on the
existing join needs no exemption.

---

## 6. What was verified, and how

### Database — disposable PostgreSQL 17.11, created and destroyed

**52 checks, 0 failures**, reproducible from the fixture files alone.

Selected results:

| Check | Result |
|---|---|
| Direction invariant created `VALID` with the violating row present | PASS |
| The violating row's action and quantity **unchanged** | PASS |
| Four reversal shapes, and a backdated one, refused | PASS |
| Claiming the exempt id refused — exemption is by primary key | PASS |
| **Non-vacuity**: with the constraint dropped, the same reversed buy IS accepted | PASS |
| `authenticated` CAN insert / CAN call the holdings RPC (the hole, pre-fix) | PASS |
| Holdings moved to 999,999 with **no** `accepted_trades` row (the bypass) | PASS |
| **Non-vacuity**: revoking from `authenticated` alone leaves the function reachable when `PUBLIC` holds a grant | PASS |
| Containment assertion fires **by name** | PASS |
| T26 — the corrected claim ACCEPTED, `weight_after = 8.0000`, `funding = unfunded_model` | PASS |
| T27 — the pre-correction claim REFUSED by the agreement check, naming both numbers | PASS |
| **Non-vacuity**: dropping the duplicate index lets a completed recommendation execute twice | PASS |
| Rollback assertion catches the stale `DROP FUNCTION` signature | PASS |

### Atomicity — deliberate injection

- Breaking the `decision_requests` update: `INJECTED: decision update failed`
  fired *after* the trade, holdings, and event writes. **Complete rollback** —
  trades 3, events 3, holdings and cash unchanged, decision still `pending`.
- Breaking the **last** write (`trade_proposals`): before `trades=4 events=4
  shares=1000000`; after, identical, decision `pending`.

### Concurrency — two real psql sessions

Session A executed `delta = 25356` and held its locks 8 seconds. **Session B
blocked on `FOR UPDATE` for ~6 seconds**, then on A's commit re-read the
decision as `accepted` and refused: *"is already accepted, so it cannot be
executed."* Exactly one trade exists for that decision.

### Application

| Check | Result |
|---|---|
| Unit suite (`unit` + `unit-node`) | **931 files, 16,752 passed, 4 skipped** |
| TypeScript | **7,990 errors against a 7,991 baseline**, zero new error signatures |
| ESLint on changed files | 35 errors in those files, **0 on lines this change adds** |
| Frontend tenant lint | green, **no new exemption** |

Typecheck requires a raised heap: `NODE_OPTIONS="--max-old-space-size=8192"`.
A bare `npx tsc --noEmit` checks zero files in this repo.

### Cross-engine agreement

Six books cross-checked: the TypeScript double-precision fixed point against
the boundary's `numeric` expression. All six agree share-for-share.
Reinstating the superseded delta-rounding convention fails two of them by
name.

---

## 7. What is NOT verified

Stated plainly, because the distinction matters more than the green ticks
above.

- **Nothing has been exercised against authenticated Supabase staging.** Every
  database result above comes from a local disposable cluster seeded from
  production's measured schema and ACLs. Real RLS, real JWTs, real PostgREST,
  and the real `auth.uid()` are a **pending staging acceptance gate**.
- **No hosted frontend has run this code.** Local build and local tests only.
- **The production containment migration has not been applied.** Its dry run is
  dispatched and **waiting for human approval** (below).
- **The seven cashless production portfolios are unclassified.**
  `funding_model` is `NULL` for every portfolio. Until a person sets it, a
  target-weight approval on those books is **refused**, with a message naming
  the two things that resolve it. This is deliberate: the two funding
  treatments give materially different share counts and nothing in the
  holdings distinguishes "this is a model" from "the cash row has not been
  imported".
- **One transient display gap.** `funding_model` arrives with the inbox query,
  so the approval strip's first paint can show the cash-funded share count
  before the real treatment lands. It corrects on the next render, and a
  mismatched approval is refused by the boundary rather than executed. Listed
  because it is a PM-visible number that moves.

---

## 8. Production containment — awaiting approval, not approved

Workflow run **50566370784**, dispatched on branch
`release/execution-containment` with `dry_run=true`,
`confirm_prod_ref=wfcebeagznzgeuyysbnt`, and
`acknowledge_manifest_sha=21af5473…`.

It was `waiting` for most of the night and was **approved at 02:54 UTC by
someone other than me**. It completed successfully, as a dry run:

```
mode:      DRY RUN -- no writes
identity:  3/3 anchors present, 838 versions recorded applied
DRY RUN complete. 1 operation(s) would run, in the order above.
```

**A successful dry run is not containment.** Verified directly against
production afterwards rather than inferred from the green tick:

| Check | Value |
|---|---|
| `has_table_privilege('authenticated','accepted_trades','INSERT')` | **true** |
| `has_function_privilege('authenticated','apply_trade_to_holdings(...)','EXECUTE')` | **true** |
| `accepted_trades` rows | 56, unchanged |
| `portfolios.funding_model` | absent |
| `execute_decision_trade` | absent |

The manifest's preconditions and checksum were validated against the real
database and the one operation was enumerated. Nothing was written, and the
bypass is still open.

**I have not approved the apply and will not.** Approving a deployment gate on
your behalf is outside what I may do, and approval of the dry run is not
authorization for the apply that follows. To apply containment, dispatch the
run again with `dry_run=false`.

---

## 9. Release sequence, for when you decide to run it

Each step is a human decision. None of this is scheduled.

**Stage 1 — staging database.** Touch `.github/apply-migration-staging.request`
with `version: 20261219210000`, `dry_run: true`; push; read the inventory.
Then flip to `dry_run: false`. Repeat for `20261219220000`. Two runs, in that
order. A merge to `staging` applies nothing by itself — the request file must
change.

**Stage 2 — staging acceptance.** Against authenticated staging, verify: a PM
approval commits one trade and moves the position once; a second approval of
the same recommendation is refused; a cross-org caller gets `NULL` from
`portfolio_book_digest`; an `anon` caller cannot execute either function; a
stale digest is refused; the five blocked paths refuse with the readable
message rather than `permission denied`.

**Stage 3 — staging frontend.** Only after Stage 2. One Netlify build.

**Stage 4 — production containment.** Approve run 50566370784's dry run, read
the output, then dispatch the apply as a separate authorized action. After it
applies, verify effective privileges including inherited, `PUBLIC`, and
column-level grants, and confirm the 56 production investment records are
unchanged.

**Stage 5 — production boundary.** Separate approval, not covered by Stage 4.
The direction invariant and the boundary migration both still need production
authorization, and production additionally lacks `20261211170000` (the price
provenance columns `price_basis` / `price_as_of` / `price_gated`) which the
boundary writes to. **That gap must be closed before 220000 can apply to
production.**

### Netlify credit estimate

Zero so far. The sequence above consumes **one** build at Stage 3 and **one**
at Stage 5's frontend release, if you choose to do them. No deploy previews,
no hooks, no configuration changes.

---

## 10. Recovery

Every migration in this set is `BEGIN; … COMMIT;` with assertions that raise
rather than warn, so a failed apply leaves nothing behind.

| To undo | Run | Note |
|---|---|---|
| The boundary | `rollback/20261219220000_..._rollback.sql` | Drops both functions and the index. Keeps `portfolios.funding_model`. **Does not restore the execution grants containment removed** — withdrawing a safety boundary must not silently reopen the hole it replaced. |
| Containment | `rollback/20261219210000_..._rollback.sql` | Byte-exact inverse. Its header records the measured pre-containment ACLs verbatim. **Restores the bypass.** |
| The direction invariant | `ALTER TABLE public.accepted_trades DROP CONSTRAINT accepted_trade_direction_matches_action;` | |

The application cannot be rolled back independently of `20261219220000`: with
the function gone, approvals fail. Roll back the frontend first, then the
migration.

---

## 11. Approval checkpoints

1. Apply `20261219210000` to **staging**.
2. Apply `20261219220000` to **staging**.
3. Serve the **staging** frontend (1 Netlify build).
4. Approve the **production containment dry run** (run 50566370784).
5. Dispatch the **production containment apply** — separate from 4.
6. Apply `20261211170000`, then `20261219200000` and `20261219220000`, to
   **production**.
7. Serve the **production** frontend.

Nothing beyond preparing these artifacts has been done.
