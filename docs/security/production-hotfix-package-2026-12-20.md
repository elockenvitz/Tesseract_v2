# Production hotfix package — financial execution integrity

**Prepared 2026-12-20. NOTHING IN THIS DOCUMENT HAS BEEN APPLIED TO PRODUCTION.**
It is a release plan awaiting approval. Production containment run
**50631853043** is dispatched and sitting on its reviewer gate; every other
item here is unstarted.

---

## 1. The one thing to read first

**Applying `20261211170000` to production, on its own, would make 52 of
production's 56 accepted trades permanently un-annotatable and
un-revertible.**

That migration adds the three price-provenance columns the execution boundary
requires, and enforces provenance with a `CHECK` marked `NOT VALID`.
`NOT VALID` means existing rows are not scanned at apply time — but **a CHECK
is re-evaluated on every `UPDATE`, against the whole row, regardless of which
column changed.** So a historical trade carrying a positive price, a position
move and no provenance becomes read-only the instant the constraint lands.

Measured read-only on production on 2026-12-20: **52 of 56** trades are exactly
that shape. They cannot carry provenance, because the columns do not exist
there yet.

That contradicts the containment release in writing. Its manifest says:

> SELECT, UPDATE and DELETE on accepted_trades for authenticated, so reading,
> annotating, reverting and reconciling existing records all continue —
> including maintenance of 180dc9cd.

Containment deliberately **kept** `UPDATE` for that purpose. A constraint that
refuses the update makes the retained privilege worthless.

Reproduced on an isolated PostgreSQL 17.11 cluster against a production-shaped
row. Neither statement touches a price column; both are refused:

```
update accepted_trades set acceptance_note = 'reviewed 2026-12-20' where id = ...
  ERROR:  new row for relation "accepted_trades" violates check constraint
          "accepted_trades_price_provenance"
update accepted_trades set is_active = false, revert_reason = '...' where id = ...
  ERROR:  ... same
```

**Staging is not affected**, which is why this was nearly missed: all 17 staging
trades already carry a non-null `price_basis`, so zero rows are blocked there.
The defect is production-only and would have surfaced the first time somebody
tried to annotate a contaminated trade.

`20261220150000` (below) corrects it and **must ship in the same release**.

---

## 2. The release, in order

Every file is in the repository at local commit `4ced52a6`. None of
`20261220140000` or `20261220150000` has been applied to any hosted database.

| # | Version | What it does | Depends on | Status |
|---|---|---|---|---|
| 1 | `20261211170000` | Adds `price_basis`, `price_as_of`, `price_gated`; a partial index; the provenance CHECK | — | **Not on production.** On staging. |
| 2 | `20261219200000` | Direction invariant: a buy may not carry a negative delta. Added **VALID**, with `180dc9cd` exempt by primary key | — | On staging |
| 3 | `20261219210000` | Containment: revokes `INSERT` on `accepted_trades` from `authenticated` and `anon`, and `EXECUTE` on `apply_trade_to_holdings` from `authenticated` and `PUBLIC` | — | **Dispatched, gate pending** (run 50631853043) |
| 4 | `20261219220000` | The transactional boundary: `execute_decision_trade`, `portfolio_book_digest`, `portfolios.funding_model`, and the one-execution-per-decision unique index | **1** (writes all three provenance columns) | On staging |
| 5 | `20261220150000` | Replaces the provenance CHECK with a trigger so annotation and revert survive | **1** | Nowhere |

**`20261220140000` (Brightwater designation) is NOT in the production sequence.**
It is staging-only and is a no-op on production by construction.

### Why this order and not another

- **1 before 4** is hard. The boundary's `INSERT` names `price_basis`,
  `price_as_of` and `price_gated`. Without them it applies cleanly — a plpgsql
  body is not validated at creation — and fails on the first approval. The
  boundary now carries an apply-time column assertion that refuses rather than
  letting that happen; it was proved by dropping exactly those three columns.
- **3 before 4** is what the version numbers already give, and it is correct:
  the boundary's justification for `SECURITY DEFINER` is that direct `INSERT`
  is closed. Between the two there is a window of seconds with no execution
  path at all. Accepted.
- **5 after 1** is asserted by `20261220150000` itself, which refuses if
  `price_basis` does not exist.
- **5 should be in the same maintenance window as 1.** Between them, those 52
  trades are read-only.

### Checksums

```
b9ed2d10339756d5cbbea630849477c81f636ed1bcd901eacddf33a67718a261  20261211170000_accepted_trade_price_provenance.sql
02c8ce5ccaaa3f065f2f0d9f1bbcc7f48f0508cd16e1a55c01d1ca5fe3d00825  20261219200000_accepted_trade_direction_invariant.sql
4371117e74e23f6f5b87592fc15da9af603bdb95d9adf86e87fe1fb302fd41b0  20261219210000_contain_accepted_trade_execution.sql
9ec8e52a7320dbb415a393e7889656c61aabd8d76709e7c8cd567d35f5dd9377  20261219220000_transactional_execution_boundary.sql
e37189a108876f18546ff1dd6d0a74cc8a85025143be0d858d8bd0abcde38d49  20261220150000_price_provenance_guards_writes_not_annotations.sql
21af547375ae5d5436faaca141839f3364bb95506c8024501fd14529366d5fdd  execution-containment-manifest.json
```

Rollbacks:

```
328856cb3769481ace830b253b5340fd1feea32ce2f40ca48fb2507f30867070  20261219210000_..._rollback.sql
01adec4e932ff83e4d0993a10ad76f1c2e250832383e8c6007011ca763fbc4e8  20261219220000_..._rollback.sql
e555c8b6debf02744bc0214d9d405ac767c1041c06fa1e53f3205548b5eaf7f3  20261220150000_..._rollback.sql
```

There is **no rollback for `20261211170000` or `20261219200000`** in
`supabase/release/rollback/`. Both are additive and their reversal is a
one-line `DROP`, recorded in each file's header. Worth writing before the
window if you want symmetry.

---

## 3. Preconditions, measured on production 2026-12-20

All read-only, with `transaction_read_only = on` confirmed on every query.

| Check | Required | Measured |
|---|---|---|
| `authenticated` holds `INSERT` on `accepted_trades` | true | **true** |
| `anon` holds `INSERT` | true | **true** |
| `authenticated` holds `EXECUTE` on `apply_trade_to_holdings` | true | **true** |
| `authenticated` holds column `SELECT` | true | **true** |
| `accepted_trades` row count | 56 | **56** |
| policies on `accepted_trades` | 4 | **4** |
| manifest anchors present | 3 | **3** |
| ledger rows | 838 | **838** |
| `price_basis` / `price_as_of` / `price_gated` | absent | **absent** |
| `portfolios.funding_model` | absent | **absent** |
| `execute_decision_trade` | absent | **absent** |
| `apply_trade_to_holdings` overloads | exactly 1 | **1** |
| colliding `decision_request_id` groups | 0 | **0** |
| rows violating the direction predicate | 0 (excluding `180dc9cd`) | **0** |
| Brightwater portfolio / organization present | absent | **absent** |

The last row is what makes `20261220140000` structurally unable to classify a
production portfolio.

### One precondition that will need re-checking

`20261219200000` adds its constraint **VALID**, so it scans all 56 rows. It
passes today because `180dc9cd` is exempt by primary key and nothing else
violates. **If another direction-reversing trade is committed before the window
opens, the migration will refuse.** Re-run the violating-row query immediately
before applying. Containment closes the path that could create one, so once
item 3 is applied this risk is gone.

---

## 4. Frontend release

The corrected frontend is on `staging` at `2ccfbba2`, built and published to
`tesseract-platform-staging` as deploy `6b27dcbf5a3d73fd3b392f94`.

Production serves from `tesseract2025`, which builds from `main`. Releasing it
means merging `staging` into `main`, which triggers one build.

**Order matters and is one-directional.** The migrations must land first. With
`20261219220000` unapplied, every approval in the released frontend fails with
`function public.execute_decision_trade does not exist` — fail-closed, nothing
written, but every approval is dead. The reverse is harmless: migrations
applied without the frontend simply add an unused function, and the old
frontend cannot execute at all once containment lands.

So: **migrations, verify, then frontend.**

---

## 5. Netlify credit consumption

| Item | Builds | Measured time |
|---|---|---|
| Staging release (already spent) | 1 | **365s** (deploy `6b27dcbf`) |
| Production frontend release (`staging` → `main`) | 1 | ~365–370s expected |
| **Total remaining** | **1** | **~6 minutes** |

The build runs `legal:publish:build && guard:unit && guard:tdz && vite build`.
`guard:unit` is 906 test files, which is most of the six minutes. All four
stages were run locally before the staging push and passed, so the one
remaining build is not expected to be spent on a failure.

Team plan is `nf_team_dev`. A push to `staging` or `main` always builds
(`scripts/netlify-should-build.mjs` returns BUILD when `CONTEXT=production`, and
both sites treat their own branch as production). Any other branch is skipped
unless the commit message contains `[preview]`.

---

## 6. What production looks like afterwards

| Capability | After |
|---|---|
| Approving a recommendation in the Decision Inbox | **Works**, through one transaction, sized by the database |
| Direct `INSERT` into `accepted_trades` by a signed-in user | **Refused** |
| `apply_trade_to_holdings` called directly | **Refused** for `authenticated` and `PUBLIC` |
| Anything by `anon` | **Refused** |
| Reading, annotating, reverting, reconciling historical trades | **Works** — this is what item 5 protects |
| Writing a price onto a historical trade with no provenance | **Refused** — the exemption is not a hole |
| Portfolio import and holdings maintenance | **Works** (unchanged `portfolio_holdings` privileges) |
| Research, recommendations, Outcomes, historical review | **Unchanged** |
| Trade Lab simulation (read-only) | **Works** |
| Bulk promote, ad-hoc trade, correction trade, batch promote, execute sim variants | **Explicitly disabled** in the frontend and refused by the database |
| The seven cashless portfolios | **Weight-target approvals refused** until their owners declare a funding treatment |

### The residual, stated plainly

`authenticated` keeps `UPDATE` on `portfolio_holdings`, because that is the
manual import and maintenance surface. A row owner or org admin can still edit
their own holdings directly. What this release costs such an actor is that
moving shares and cash coherently becomes manual and unrecorded rather than one
RPC call. **Containment of the execution path is complete; containment of all
holdings mutation is not, and is not claimed.**

---

## 7. Recovery

| Failure | Response |
|---|---|
| Item 1 fails | Nothing applied; it is additive and transactional. Investigate, retry. |
| Item 2 refuses on a violating row | **Do not weaken the constraint and do not edit the row.** Identify the trade, decide whether it is a real reversal, and either grandfather it by primary key in a new migration or revert it deliberately. |
| Item 3 fails | Its own assertions fire by name (`CONTAINMENT FAILED: ...`). Self-contained transaction; nothing partial. |
| Item 4 fails on a missing column | The apply-time assertion names the columns. Means item 1 did not land. Apply item 1, retry. |
| Item 4 fails on the unique index | A colliding `decision_request_id` group appeared. Resolve the duplicate deliberately; do not drop the index. |
| Item 5 fails | Refuses if `price_basis` is absent. Means item 1 did not land. |
| **Execution broken after the release** | Apply `20261219220000_..._rollback.sql`, then `20261219210000_..._rollback.sql`. **In that order**, and understand that the second one reinstates the defective path. |
| **Historical trades read-only after the release** | Item 5 did not land. Apply it. Do not back out item 1 — the boundary needs its columns. |
| Frontend broken, database fine | Roll the Netlify deploy back to the previous published deploy. The database is forward-compatible with the old frontend only in the sense that the old frontend cannot execute at all. |

Each rollback asserts its own completion and refuses to report success
otherwise. Both execution rollbacks were proved non-vacuous: the boundary
rollback was run with a deliberately stale 11-argument signature and failed by
name with `ROLLBACK INCOMPLETE: execute_decision_trade still exists.`

**Backups:** daily backups exist; point-in-time recovery is **off**. A restore
loses up to 24 hours. No step here writes a row, so a restore should not be
needed for data reasons.

---

## 8. Evidence this rests on

Everything below was run, not inspected.

| What | Result |
|---|---|
| The full production sequence, applied in order to a disposable PostgreSQL 17.11 database starting from production's real shape (no provenance columns, no boundary) | **All 5 applied** |
| The 52 execution checks re-run on that fully-sequenced database | **52 passed, 0 failed** |
| The provenance trigger suite (`accepted-trade-price-provenance-trigger.sql`) | **12 passed, 0 failed** |
| T1 of that suite — reproduce the original defect before fixing it | **Reproduced**: the CHECK refused an annotation |
| T7/T8 — the historical row must not become a route to writing a price with no provenance | **Refused**, both |
| The Brightwater designation's five guards, each injected | **All five refused by name** |
| Boundary column assertion, with production's three missing columns dropped | **Refused by name** |
| Boundary rollback with a stale signature | **Refused by name** |
| Direction constraint non-vacuity | Reversed buy refused, `180dc9cd` exempt, legitimate sell permitted |
| Frontend unit guard (gates the Netlify build) | **906 files, 15,671 tests, PASS** |
| Acceptance-relevant frontend suites | **52 tests, 4 files, PASS** |

---

## 9. Approvals required

Nothing below has been approved. Each is a separate decision.

1. **Production containment apply** — run `50631853043` is waiting on the
   `production` environment reviewer gate. Approving it revokes execution on
   production and makes all 33 pending decisions un-approvable until the
   permanent correction ships. *This is the only production change currently
   dispatched.*
2. **The corrective migration `20261220150000`** — confirm that replacing the
   CHECK with a trigger is the accepted remedy, rather than backfilling
   provenance on 52 historical rows (not authorized) or exempting them by
   primary key (52 production identifiers in the repository).
3. **Production migration window** — approval to apply items 1, 2, 4 and 5 in
   the stated order, each through `release-manifest.yml` with its own frozen
   manifest and reviewer gate. **No manifest exists yet for items 1, 2, 4 or 5.**
   One has to be written and frozen per decision before any of them can be
   dispatched.
4. **Production frontend release** — approval to merge `staging` into `main`,
   spending one Netlify build, *after* the migrations are applied and verified.
5. **Restoring execution privileges** — the containment rollback is not part of
   this release and needs its own approval.
6. **The seven cashless production portfolios** — still undecided, and still
   refusing weight-target approvals. See §10.

---

## 10. The decision that is not mine to make

`portfolios.funding_model` is `NULL` for all 40 production portfolios and this
release sets none of them. Seven hold no cash row.

For those seven, a weight target cannot be sized without knowing whether the
book is a model (a purchase adds capital, so the target solves against the
post-trade denominator) or a real book whose cash row was never imported
(sizing against a cash-free NAV is simply wrong). On the Brightwater book the
two treatments differ by **458 shares on a single 8% target** — 5,263 against
5,721. Nothing in the holdings distinguishes the two cases.

So the boundary fails closed, with an actionable message:

> Cannot execute: portfolio … has no cash line and no declared funding model,
> so it cannot be established whether a purchase is funded. Set
> `portfolios.funding_model` to 'unfunded_model' if the book is deliberately
> modelled without cash, or import its cash line.

**Each portfolio's owner has to record its actual funding treatment.** That is
a per-book financial decision, not a data-quality cleanup, and it should not be
inferred, defaulted, or applied in bulk. Until it is recorded, approvals on
those seven books are refused — which is the correct behaviour, not an
outstanding defect.
