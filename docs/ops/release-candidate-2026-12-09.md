# Release candidate — 2026-12-09

> **SUPERSEDED by `release-candidate-2026-12-11.md`.** Two things in this
> document are now known to be wrong: the candidate is 99 commits further on,
> and the live `a1` 400s cited here as user impact were a Node process using
> fixture data, not users. Read the 12-11 document instead.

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
| **candidate** | the tip of `origin/main` | `2074145f` when the facts below were verified |

**106 commits between them.** Production has not moved today, or on any of the
days whose work is in that range.

*(Updated twice as PRs merged: `2f57caf0` / 89, then `2a4b3fe3` / 104, now
`2074145f` / 106. Every compatibility fact below was re-verified against the
current candidate rather than carried forward, which is how the Edge Function
claim was caught and corrected. See that section.)*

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

### Edge Functions: nothing to deploy. I had this wrong.

Three files changed in range:

```
supabase/functions/_shared/asset-price-context.ts  new file
supabase/functions/ai-chat/index.ts                +44/-2
supabase/functions/holdings-api/index.ts           the fix, #464
```

**Compatible, and now genuinely independent.** No frontend change in the
range touches `src/lib/ai/` or the chat hooks, so the frontend at `2074145f`
sends exactly what the frontend at `1dc7d8e5` sends and does not require a
newer `ai-chat`.

#### The correction

An earlier version of this document said, in a block quote, that the
holdings-api fix "will NOT be live after you publish the frontend" and that
it "needs its own deploy". The first half is true and the second half is
misleading, because I had not checked whether the function was deployed at
all.

**It is not. `holdings-api` has never been deployed.** It does not exist in
the production project. Sixteen Edge Functions are live and it is not one of
them:

```
in the repo, never deployed    attention, auto-archive,
                               holdings-api, holdings-sftp-sync
```

And `holdings_api_keys` holds **zero rows**, so even if it were deployed,
every request would be rejected at authentication.

So there is no rollout to perform and no customer exposed. Deploying
`holdings-api` would not be shipping a fix, it would be **standing up a new
public endpoint for the first time** — a new capability, with a new auth
surface, and your decision rather than a release step. The fix is already on
`main`, so whenever that endpoint is first deployed it carries the corrected
code.

I escalated this to a P0 release blocker on the strength of the code alone.
The code defect was real. The production exposure was zero, and one query
would have told me.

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
3. Trigger a deploy from the **current tip of `main`**, or publish the
   existing deploy preview built from that commit if one is already green.

   Deliberately not a pinned SHA. This document named `2f57caf0`, then
   `2a4b3fe3`, then `2074145f`, and each went stale within hours as the next
   PR merged. A stale pinned SHA is worse than none, because following it
   publishes LESS than what has been reviewed while looking precise. Take the
   tip.
4. Confirm the published build's commit SHA matches the tip of `main` you
   meant to ship. A batch of merges deploys ONE build, so the SHA is the only
   reliable confirmation that what you published is what you reviewed. Run
   `git log origin/main --oneline -1` to see what the tip is.
5. Walk the smoke-test checklist in
   `docs/ops/post-release-smoke-test-2026-12-09.md`. It is eleven steps,
   each marked for whether it writes data, and it is the only thing that
   converts the "not runtime verified" rows above into verified ones. It is
   not a five-minute glance: calling it one would be overstating what it
   proves.

### No Edge Function deploy is needed

Superseded. `holdings-api` has never been deployed and has no API keys, so
there is nothing to roll out and nobody affected. See "Edge Functions:
nothing to deploy" above. Steps 1 to 5 are the whole release.

### If you would rather not ship everything at once

The natural split is **#454 and #455 alone**: the three live crashes plus the
silent sizing defect. No new gate, no new display logic, no migration. The
remaining frontend PRs (#458, #459, #460, #462) are the price-disclosure and
labelling work, which is lower risk but also less urgent.
