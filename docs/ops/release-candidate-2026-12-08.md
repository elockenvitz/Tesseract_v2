# Release candidate — 2026-12-08

**Candidate commit:** `0a52c135` (main)
**Currently live:** deploy `6b170fd2dc245491eac832c3`, commit `1dc7d8e5`,
published 2026-12-07T22:36:54Z, **`locked: true`**
**Rollback target:** `6b170fd2dc245491eac832c3` — the live deploy, which stays
available as a Netlify permalink after a publish

## The one thing to decide

**The frontend is publishable on its own.** It has no dependency on anything
unapplied, and the publication action is a single Netlify publish of a build
from `0a52c135`.

Three surfaces move independently here, and conflating them is how a release
goes wrong:

| surface | state | needs |
|---|---|---|
| **Frontend** (Netlify) | ready | one publish; your authorisation |
| **Migration** `20261207230000` | not applied | your approval for that statement |
| **Edge Functions** (`ai-chat`, `_shared/asset-price-context`) | changed in repo | a separate function deploy |

They are not a package. Publishing the frontend does not require the migration
and does not deploy the functions.

## Scope of the diff

```
71 commits, 58 files, 7662 insertions, 81 deletions

src/        25 files, 2331 insertions     behaviour + tests
docs/ scripts/  26 files, 4619 insertions  no runtime effect
supabase/    4 files                       see below
```

Most of the insertion count is documentation and tests, not changed product
behaviour.

## Why this is not a partially integrated financial change

The question that matters for the sizing correction: **does the new code
require a migration that has not run?**

**No.** The only migration added since `1dc7d8e5` is
`20261207230000_demo_split_basis_correction.sql`, and it is **pure DML** — two
`UPDATE` statements restating five *Tesseract Demo* holdings onto the
post-split basis. Checked: no `CREATE TABLE`, no `ALTER`, no policy, no
function, no index. **It changes no schema**, so no code path can depend on
it having run.

The sizing correction (#445, #448) persists into `lab_variants.computed`,
which is existing `jsonb`. The two new fields, `valuation_price_used` and
`achieved_weight`, need no migration for that reason, and rows written before
them are handled as absent rather than assumed.

**So the frontend can be published without the migration, and the migration
can be approved later or never, independently.**

### The honest limit on that claim

I verified it by reading the migration and the diff. I have **not** exercised
`0a52c135` against a real database, because there is no environment where I
can: `localhost` resolves to production, so a runtime check would write
production. Proving zero schema dependency empirically needs the staging
project — the same unlock as everything else, see step 9 of
`release-configuration-checklist.md`.

What that means practically: the type checker and five required checks pass,
and a schema dependency is not the kind of thing they can see. The residual
risk is low but not zero, and it is not zero because of a missing environment
rather than a missing argument.

## Required checks at the candidate

All five green on every PR merged into this candidate:

```
Unit tests · Card layout · Type check (cards) · Invite entry · static
```

Measured locally at `0a52c135`:

```
unit project            385 files, 6599 passed, 2 skipped
unit + unit-node        515 files, 9624 passed, 2 skipped
guard:types             repo-wide errors 8493 (ceiling 8493)  PASS
guard:dates             survives +31 and +400 days
```

**Two checks are red and are NOT required**, both for the same reason and
neither caused by this candidate:

- `Tenant policy guard` — the posture capture was not refreshed in the run, so
  it speaks for a capture file rather than for production.
- `db (live role-context verification)` — `security:check` reports
  `UNVERIFIED — not a pass` because tiers 2 and 3 have no non-production
  project to run against.

Both clear with the staging credentials. Until then they are honest refusals,
not failures, and treating them as green would be the error.

## What the candidate contains that matters

**Financial integrity.** The mixed-basis sizing defect, in both halves: the
weight-to-share conversions and the persisted service path. A PM instructing
6.08% now gets shares that reach it, where before the row over-bought by about
4,950 shares and $688,000 on a $294m book. Proven by injection, with the
regression reproducing the production figures exactly.

**A live crash.** `QuickThoughtDetailPanel` threw a `ReferenceError` on its
not-found branch — the one path whose job is to fail gracefully.

**Two fired date bombs and one latent.** The two that reddened every open PR
on 2026-12-09, plus a third found by the new `guard:dates` before it fired.

**A production-write hazard closed.** The two staging scripts accepted the
production ref from an account-wide token without challenge.

**A dangerous doc corrected.** `CONTRIBUTING.md` claimed `localhost` points at
staging. It points at production.

## Edge Functions — separate, and not recommended in the same sitting

`supabase/functions/ai-chat/index.ts` and
`supabase/functions/_shared/asset-price-context.ts` differ from `1dc7d8e5`.
Deployed `ai-chat` is v44. A function deploy is its own action with its own
blast radius, and 11 of 16 live functions were deployed from a laptop rather
than through CI, so the deployed set is already not fully reproducible from
the repo.

**Recommendation: publish the frontend first, alone, and verify it.** Then
treat the function deploy as a separate decision. Doing both at once makes a
regression ambiguous between them.

## The publication action, exactly

1. Unlock the deploy (it is `locked: true`, which is why none of today's
   merges went live).
2. Trigger a production deploy of `0a52c135`.
3. Verify the served build carries it — by its build SHA, not by the UI
   looking right. A batch of merges produces **one** build, and the SHA is the
   only thing that identifies which.
4. Leave `6b170fd2dc245491eac832c3` as the rollback permalink.

**I am not taking this action.** Publishing is outward-facing and the deploy is
deliberately locked; both make it yours. What I can say is that the candidate
is verified to the limit static checks and local suites reach, and where that
limit is.

## What I would say if asked whether to publish

Yes, the frontend, alone — and for one reason above the rest. The live build
has been serving a user-facing `ReferenceError` on a not-found path and an
over-buying share count since before yesterday. Those are both fixed in the
candidate and neither is fixed in production. The rest of the diff is
documentation, tests and guards that cost nothing to ship.

The argument against is the one I cannot close myself: nobody has run
`0a52c135` against a real database. That is a missing environment, not a
missing check, and it is the same sentence as every other blocked item today.
