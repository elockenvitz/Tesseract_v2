# Production release manifest

Prepared 2026-12-16. **Nothing in here has been applied to production.**
Production is read-only through MCP (`transaction_read_only = on`, verified by
read), and every DDL or DML statement below needs your explicit approval for
that statement.

This is the coordinated plan. The ANT remediation has its own, narrower
document — `ant-production-remediation-plan.md` — because it must be able to
ship without waiting for any of this.

---

## The gap, measured

| | Production | Staging |
|---|---|---|
| Ledger head | `20261207230000` | `20261215210000` |
| Commits behind | — | **274** |
| Migration files not applied | **15** | 0 |
| `assets` rows | **912** | 39 |
| `authenticated` may INSERT `assets` | **yes** | no |
| `assets` write policies | **3** | 0 |
| Blank-classification rows | **1** | 0 |

**The 15 migrations are genuinely unapplied, not merely unrecorded.** Each was
confirmed by probing for its object rather than trusting the ledger — a missing
ledger row proves nothing, and this repository has had the ledger and the files
disagree in both directions.

| Probe | Production |
|---|---|
| `calendar_oauth_states` | absent |
| `accepted_trades.price_source` | absent |
| `corporate_action_registry` | absent |
| `organization_memberships.coverage_admin` | absent |
| `register_research_subject` | absent |
| `assets_sector_not_blank` | absent |

---

## Four releases, deliberately separate

The brief asks these be distinguished rather than merged. They are, and the
ordering below is a dependency ordering, not a priority ordering.

### Release 1 — ANT / asset write surface (ISOLATED, ready)

One migration: `20261215210000_close_assets_client_write_surface`.

Closes a privilege escalation: today any authenticated user on production can
INSERT, UPDATE and DELETE rows in the global security master. **912 rows are
exposed to every authenticated user of every organization.**

- Depends on **none** of the other 14 migrations. Verified.
- Applied to staging 2026-12-16 and verified by read; production carries the
  identical four policy names, so that apply was a direct rehearsal.
- Does **not** give the ANT user their fix. That needs Release 2.

**Full plan, rollback and post-apply verification:
`ant-production-remediation-plan.md`.** Read that, not this section.

### Release 2 — ANT registration (frontend + 2 migrations)

`20261215190000_register_research_subject` and its fix
`20261215200000_register_research_subject_fix_ambiguity`, plus the frontend
registration UI.

**The first migration applied green on staging and raised `42702 column
reference "symbol" is ambiguous` on every execution.** A green apply of the
first alone is not the thing to check for. Both, in order, or neither.

Production's frontend has **no registration UI at all** — `src/lib/asset-discovery/`
exists only on staging, and `origin/main` has no write path to `assets`. So
Release 2 is a real frontend release, not a migration-only one.

### Release 3 — financial data remediation (NOT READY)

Three separate things, with separate approval boundaries. None is ready.

| Item | State |
|---|---|
| NOW / BKNG corporate actions | Evidence gathered, remediation **not written**. A split-adjusted series without discontinuities does **not** prove no corporate action occurred |
| Sector classifications | Staging corrected (13 rows). Production tiers **prepared but not reviewed**. `assets.sector` is not the only copy — Trade Lab reads `portfolio_holdings_positions.sector` |
| Blank-classification row | 1 row on production. Normalised as a side effect of Release 1 |

Leave uncertain classifications pending authoritative evidence. Do not run a
classification exercise across all 912 rows.

### Release 4 — coordinated commercial MVP (NOT READY)

The remaining 12 migrations and 274 commits. **Do not merge `staging` into
`main` wholesale.** Several of the 12 carry tenant-isolation changes whose
production dependencies have not been validated, including:

- `20261214000000_coverage_admin_org_scope`
- `20261214030000_coverage_admin_org_scoped_authority`
- `20261214010000_holdings_write_portfolio_authority`
- `20261214020000_accepted_trade_execute_authority`

These four change who may do what. Each needs its own authenticated acceptance
on production's data shape before approval, and that acceptance has not been
done. **Treat Release 4 as blocked on Workstream G, not on engineering time.**

---

## Preflight, for any release

Run these as reads, in order, immediately before applying. Do not reuse the
numbers in this document — they were read on 2026-12-16.

1. `select current_setting('transaction_read_only')` → must be `on` for
   ordinary work. If it is `off` you are read-write on production: stop.
2. Re-read the before-state for whatever the migration touches, so the
   after-state is checked against something.
3. Confirm the declared versions are absent from the ledger **and** that their
   objects are absent. The ledger alone is not evidence.
4. Confirm the exact-file safeguard: the migration applied is the file
   reviewed, by hash.

## After any release

- Verify the deploy by its **build SHA**, not by the page looking right. A
  batch of merges deploys one build.
- Re-read the same probes from the preflight and diff them against the
  recorded before-state.
- A silent success proves nothing. `CREATE TABLE`, `ALTER`, `GRANT` and
  `INSERT` run unprompted through MCP.

## Rollback

Release 1 has a written rollback in its own document. Releases 2–4 do not yet.
**A release without a rollback is not ready for approval**, which is part of
why 3 and 4 are marked not ready rather than merely unscheduled.

---

## What I need from you

In priority order. Each is a decision, not a task.

1. **Approve Release 1.** It closes a live privilege escalation on 912 rows
   affecting every organization. It is the only item here that is ready, and
   it is independent of everything else. One migration, rehearsed on staging,
   with a rollback.
2. **Decide whether Release 2 ships with Release 1 or after it.** Release 1
   alone does not help the ANT user; Release 2 is their actual fix and depends
   on 1.
3. **Nothing else needs a decision tonight.** Releases 3 and 4 are blocked on
   work, not on you.
