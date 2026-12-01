# Overnight progress — 2026-11-30 into 2026-12-01

Live document, updated at checkpoints. Nothing merged, nothing deployed,
no migration applied, no production data touched.

**Checkpoint 2 — C-1 complete and open as a PR.**

---

## Executive summary

Five PRs merged before the overnight window opened (with approval), and
three new PRs are open and green or awaiting CI. The critical path advanced
materially on **C-1**, which is now implemented with root-cause evidence and a
proven non-vacuous gate, and on the **shared-cache protection**, which is the
first piece of enforcement in the restricted-EODHD architecture.

F-013 Phase A proper — the canonical resolver and the Postgres pricing
authority — is the next and largest item and is in progress.

### Merged earlier today, with approval, before the overnight restriction

| PR | Scope |
|---|---|
| #374 | Stabilization investigation + F-013 pricing design (docs) |
| #377 | F-013 implementation sequence + ingestion measurement (docs) |
| #378 | Corrected the false EODHD liveness claim; added the function to the gated deploy allowlist |
| #379 | Restricted EODHD integration design (docs) |
| #376 | F-020: keep the signature on a streamed thinking block |

Main is at `cd8cbf47`. **No production deployment has been published for
these**; publishing is deferred to the coordinated release.

### Open, not merged — overnight restriction honoured

| PR | Title | State |
|---|---|---|
| [#380](https://github.com/elockenvitz/Tesseract_v2/pull/380) | Make an unauthorized provider's data impossible to store in the shared price cache | open |
| [#381](https://github.com/elockenvitz/Tesseract_v2/pull/381) | C-1: a severely stale price must not silently size a financial commitment | open |

---

## PR inventory

### #380 — shared price cache source allowlist

- **Commit**: `eda64855` on `feat/shared-cache-source-allowlist`
- **Scope**: a CHECK constraint restricting `price_history_cache.source` to
  providers authorized for shared storage, plus a regression suite that
  ATTEMPTS the unauthorized write.
- **Files**: 1 migration, 1 SQL test suite. No application code.
- **Test evidence**: run against an isolated local PostgreSQL 17.11 cluster,
  never production.
  - Baseline, constraint absent: **2 passed, 5 FAILED** (every leak assertion
    accepted the forbidden row)
  - After, constraint applied: **7 passed, 0 failed**
  - Assertion 2 runs as `postgres`, a **superuser**, and is still refused.
    Assertion 3 repeats it as an explicit `BYPASSRLS` role, which is what
    `service_role` is.
- **Pre-verified against production, read-only**: 48,104 rows, 0 NULL source,
  0 non-yahoo-prefixed, 3 distinct sources. Applies with **no backfill**.
- **Migration requirement**: YES — `20261201090000_price_history_cache_shared_source_allowlist.sql`.
  **Not applied.** Needs explicit approval for that statement.
- **Deployment**: none. No frontend, no Edge Function.
- **Merge readiness**: ready pending required checks and your diff review.
- **Dependencies**: none.

### #381 — C-1 financial commitment safeguard

- **Commit**: `76b2c05e` on `fix/c1-severe-stale-commitment-gate`
- **Scope**: splits price staleness into two tiers and refuses the severe tier
  at the commitment boundary. 8 files, +497/-11.
- **Test evidence**:
  - full unit suite **869/869 files, 15,668 passed, 4 skipped, 0 failed**
  - `guard:types` repo-wide **8550** against a ceiling of 8567, card-surface
    **0**, **PASS** — 17 *fewer* than the ceiling, ceiling untouched
  - `eslint` **0 errors on added lines** (34 pre-existing in touched files)
  - **non-vacuity proven**: injecting the regression failed 5 of 19 new tests,
    including the dedicated case that re-implements the old single-threshold
    handler
- **Migration requirement**: none.
- **Deployment**: frontend only, at the coordinated release.
- **Merge readiness**: ready pending required checks and your diff review.
- **Dependencies**: none. It does **not** depend on the pricing authority —
  it constrains what the existing inputs may be used for.
- **Decision needed from you**: the value of `SEVERE_STALE_AFTER_MS`,
  currently **30 days** as a placeholder. See "Required user decisions".

---

## What C-1 actually does, and what it deliberately does not

**Root cause**: `accept-sizing` and `acceptFromInboxToAcceptedTrade` both pass
`allow_stale_basis: true` unconditionally, and that one flag made every dated
age usable. The measured harm — a September mark sizing an October approval at
228.50 against a 332.89 close, 743 shares instead of ~510, $169,776 of cash
instead of $247,337 — was **recorded** and the trade **still booked**.

**The fix narrows the existing flag** rather than asking the commitment sites
to opt out, so the unsafe case closes at a call site nobody revisits.

| Tier | Behaviour | Changed |
|---|---|---|
| fresh | ok, ungated | no |
| moderately stale | usable + gated under `allowStaleBasis` | no |
| severely stale | **refused** unless `allowSeverelyStaleBasis` | **yes** |

**A test found a better design than the first draft.** The exemption for
authorized corrections was initially placed only on `createCorrectionTrade`'s
own flag. A pre-existing test failed, because a caller writing a correction
through `createAcceptedTrade` directly carries `corrects_accepted_trade_id` but
not the flag. The exemption is now derived from the **row**, so it cannot be
forgotten by a call site — the same defect class the lane exists to fix.

**Preserved and verified by test**: research, drafting, rejection, deferral,
authorized corrections, undated book marks (still always gated), future-dated
prices (still never usable), unsourced/absent/non-positive (still refused).

**Not in it, deliberately**: the quantified share-and-cash acknowledgment in
front of the user (needs UI), and the undated-book-mark case, whose age is
unknowable and therefore cannot be judged by a threshold at all — it needs the
comparison UI instead.

---

## Pricing implementation coverage

**Design is complete; implementation of the authority has not started.** This
distinction is reported honestly because it is the main thing still outstanding.

| Consumer class | Status |
|---|---|
| 1 informational display | legacy — routed by provider, not by the authority |
| 2 current portfolio valuation | legacy |
| 3 historical valuation | legacy |
| 4 simulation | legacy |
| 5 recommendation sizing | **constrained by C-1**, not yet on the authority |
| 6 execution estimate | legacy |
| 7 confirmed execution | immutable by design; correctly untouched |
| 8 ACT AI context | legacy |

Nothing is on the canonical authority yet, because the authority does not
exist yet. C-1 constrains how class 5 may use its existing input; it does not
change where that input comes from.

---

## Financial integrity — what is proven so far

| Property | Proven? |
|---|---|
| severely stale price cannot silently size a commitment | **yes** — #381, with non-vacuity |
| authorized corrections still work | **yes** — #381, derived from the row |
| research / drafting / rejection / deferral unaffected | **yes** — #381 |
| historical execution records never repriced | **yes** — untouched; class 7 immutable |
| restricted provider data cannot enter the shared cache | **yes** — #380, incl. superuser and BYPASSRLS |
| current valuations coherent | **not yet** — needs the authority |
| portfolio weights / concentration coherent | **not yet** — needs the authority |
| simulation sizing integrity | **not yet** — F-003b, blocked on the authority |
| cash calculations | **not yet** |

---

## Environment finding worth keeping

A fresh git worktree needs **both** a `node_modules` directory junction **and**
a copied `.env.local`. Without the env file, 85 test files fail to *collect*
with `Missing Supabase environment variables`, which presents as ~1,400 missing
tests and looks like a real regression. With it: 869/869 files pass. This cost
real time and is now recorded.

---

## Remaining blockers

### Required user decisions
1. **`SEVERE_STALE_AFTER_MS`** — currently 30 days as a placeholder. 91% of
   the book sits past it, so the refusal will fire often until ingestion
   lands. That is the truth about the data, but the threshold is your call.
2. **Whether to merge #380 and #381** when you return, and in what order.
   They are independent.
3. **The `price_history_cache` migration** in #380 — needs approval for that
   specific statement.

### Licensing blockers
4. EODHD question **L-2** (may data be persisted server-side at all?) gates
   the restricted cache and everything downstream of it. Ask first.
5. **L-1** (three synthetic identities on one seat) gates the persona grants.

### Technical blockers
6. F-003b remains genuinely dependent on the canonical pricing authority.
   Independent preparation continues meanwhile.

### Production deployment requirements
7. No production publish has happened for the five merged PRs. One
   coordinated release when you return.

### Paid verification
8. F-020's live multi-turn verification needs one real AI request. Sequence
   prepared for approval; **not executed**.

---

## Commercial production handoff

Nothing merged or open tonight changes a displayed price yet, so **no
recapture is required from this work so far**. C-1 (#381) changes behaviour
only at the commitment boundary, and only by refusing where it previously
booked — it does not alter any displayed valuation.

The recapture trigger remains **F-013 step 5**, the point at which displayed
valuations change. That has not been built.

---

## Morning action plan

1. Review **#381** (C-1) and decide `SEVERE_STALE_AFTER_MS`.
2. Review **#380** and approve or defer the `price_history_cache` migration.
3. Merge in either order; they are independent and neither needs the other.
4. Publish one coordinated production deploy covering the five already-merged
   PRs plus whatever you merge of #380/#381.
5. Apply the #380 migration **after** the deploy, as its own approved
   statement, since nothing in the frontend depends on it.
6. Send EODHD questions **L-2** and **L-1**.

Rollback: #381 is a pure frontend revert. #380's migration is reversible with
`alter table ... drop constraint`, and the constraint is additive, so dropping
it restores the previous behaviour exactly.
