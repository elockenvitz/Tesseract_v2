# Release candidate — 2026-12-09

Supersedes `release-candidate-2026-12-08.md`, which named `0a52c135` and is
now stale by seven PRs. Re-verified from scratch rather than amended, because
every number in it had moved.

**This document does not publish anything.** Production is locked and I am
not authorized to unlock it. The exact action is in the last section.

---

## The two SHAs

| | commit | where |
|---|---|---|
| **live in production** | `1dc7d8e5` | Netlify deploy `6b170fd2dc245491eac832c3`, `locked: true` |
| **candidate** | `2a4b3fe3` | `origin/main` |

**104 commits between them.** Production has not moved today, or on any of the
days whose work is in that range.

*(Updated from `2f57caf0` / 89 commits as the remaining PRs merged. Every
compatibility fact below was re-verified against `2a4b3fe3`, not carried
forward — and one of them changed. See the Edge Functions section.)*

---

## What the release contains that was not there yesterday

Seven PRs merged on 2026-12-09, in merge order: #454, #455, #456, #457, #458,
#459 and #460.

**The four user-visible corrections.** These are the reason to ship:

- Three live crashes. The Coverage page's List / Gaps / Workload buttons; the
  assign dialog's X button; the drilldown drawer reporting no affected assets
  for every template.
- One silent financial defect. `TradeIdeaDetailModal`'s per-portfolio sizing
  context was absent for every trade idea with a linked portfolio, because a
  throw inside a react-query `queryFn` is swallowed.
- A stale close is no longer presented as the current price. The undated
  `SPOT $450.00` for MSFT.
- A simulation now shows the weight it reaches, not only the one instructed.

**Plus** the full runtime-critical TypeScript backlog closed (48 -> 0), and
`guard:types:new` now blocking in CI.

Full detail: `docs/ops/technical-hardening-tracker.md`, 2026-12-09 section.

---

## Compatibility, verified rather than assumed

### Database: compatible. No migration dependency.

One migration file appears in the 89-commit range:

```
supabase/migrations/20261207230000_demo_split_basis_correction.sql
```

**It is already applied in production.** Confirmed by reading
`supabase_migrations.schema_migrations` directly, read-only
(`transaction_read_only = on` checked first, as
`docs/production-database-access.md` requires):

```
20261207230000  20261207230000_demo_split_basis_correction.sql
20261207120000  20261207120000_corporate_action_registry.sql
20261203030000  20261203030000_security_master_identity_tables.sql
```

So there is **no DDL to apply and no deploy ordering to get right**. This is
the cleanest a release has been on that axis; it is worth stating plainly
because the usual answer here is the opposite.

### Edge Functions: compatible — but one of them is a SEPARATE deploy you need

Three files changed in range:

```
supabase/functions/_shared/asset-price-context.ts  new file
supabase/functions/ai-chat/index.ts                +44/-2
supabase/functions/holdings-api/index.ts           the P0 fix, #464
```

**Compatible, in the sense that nothing here blocks the frontend release.**
No frontend change in the range touches `src/lib/ai/` or the chat hooks, so
the frontend at `2a4b3fe3` sends exactly what the frontend at `1dc7d8e5`
sends and does not require a newer `ai-chat`.

**But read this before you assume publishing fixes everything.** Edge
Functions do **not** deploy with a Netlify publish. They are deployed
separately, through Supabase. So:

> **The holdings-api P0 fix — the false HTTP 500 returned after the positions
> were already committed — will NOT be live after you publish the frontend.**
> It is an Edge Function. It needs its own deploy.

That is the most consequential fix of the day and the one most likely to be
assumed shipped. It is worth stating twice.

Deploying it needs the Supabase CLI against the live project, which is a
production mutation I am not authorized to perform. The function is
`holdings-api`; the change is a single `.catch` removal with no new table, no
new column and no new grant, so it carries no migration and no RLS change.

### Build: clean.

```
vite build  ✓ built in 46.37s
```

No errors. The chunk-size warnings are pre-existing and unchanged — the
5,108 kB `index` chunk is the known entry-bundle debt, not a regression from
this release.

### Required CI: all five green on the candidate.

`Unit tests` · `Card layout` · `Type check (cards)` · `Invite entry` ·
`static`

`Type check (cards)` now additionally runs `guard:types:new`, so the
new-diagnostic gate was blocking on every PR in this release.

**Two checks are red and both are expected.** `Tenant policy guard` and
`db (live role-context verification)` are NOT required checks. They carry
known debt — a stale local inventory and absent staging credentials
respectively — and §20 defers the environment that would clear the second.
They have been red across every PR in this range; they are not a signal about
this release.

---

## What is NOT verified, stated plainly

**No authenticated runtime verification of any correction in this release.**

Every claim above rests on unit tests, typecheck, build output, read-only
database inspection, and git history. None of it rests on a signed-in
browser exercising the repaired surfaces against production data, and I am
not going to describe it as though it did.

Specifically unverified at runtime:

- The three repaired click handlers have not been clicked in a running app.
  The argument that they were broken is strong — a setter that does not exist
  in the component's scope throws when the handler runs, and the typecheck now
  proves no such setter remains — but "throws before, does not throw after" is
  an inference from the code, not an observation.
- `TradeIdeaDetailModal`'s sizing context has not been observed populating.
- The spot freshness gate has not been observed suppressing a real stale
  price on a real asset page.
- The achieved-weight row has not been observed rendering in Trade Lab.

Why not: exercising these needs an authenticated session against production,
and page loads in this product **write** — opening Trade Lab auto-creates a
simulation row. Doing that unsupervised, on a live multi-tenant database, to
confirm a UI label, is not a trade I should make on my own authority. §20
also rules out the staging environment that would make it free.

This is the limitation §5A asks to be documented rather than papered over.

---

## Rollback

Target: **Netlify deploy `6b170fd2dc245491eac832c3`** (commit `1dc7d8e5`),
the deploy currently live and locked.

Rollback is a Netlify-side restore of that deploy and needs nothing from the
database, because this release applies no migration. That is the practical
benefit of the clean DB axis above: the rollback is a single frontend action
with no state to unwind.

---

## The exact publication action — yours, not mine

Production is locked. Unlocking and publishing requires your authorization,
and I am not authorized to do either. The steps:

1. Open the Netlify project `tesseract2025`
   (site `e07224d3-2925-468b-b240-9460d4b0bfdc`).
2. Unlock the current deploy `6b170fd2dc245491eac832c3`.
3. Trigger a deploy from `main` at `2a4b3fe3`, or publish the existing deploy
   preview built from that commit if one is already green.
4. Confirm the published build's commit SHA reads `2a4b3fe3`. A batch of
   merges deploys ONE build, so the SHA is the only reliable confirmation
   that what you published is what you reviewed.
5. Spot-check the four corrections while signed in — Coverage page buttons,
   an assign dialog, a trade idea with a linked portfolio, and a Trade Lab
   variant — which converts the "not runtime verified" rows above into
   verified ones.

### Then, separately: the `holdings-api` Edge Function

Steps 1 to 5 do **not** ship the holdings-api P0. Deploying an Edge Function
is a separate action through Supabase, and it is a production mutation I am
not authorized to perform.

Tell me when you want it and I will prepare the exact command for you to run,
or walk through it with you. Until it is deployed, the holdings upload API
keeps returning HTTP 500 on successful uploads, and a client that retries
keeps double-writing.

### If you would rather not ship everything at once

The natural split is **#454 and #455 alone**: the three live crashes plus the
silent sizing defect. No new gate, no new display logic, no migration. The
remaining frontend PRs (#458, #459, #460, #462) are the price-disclosure and
labelling work, which is lower risk but also less urgent.
