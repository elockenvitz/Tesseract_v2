# Release candidate — 2026-12-11

Supersedes `release-candidate-2026-12-09.md`, which named `2074145f` and is
now stale by 99 commits. Re-verified from scratch rather than amended,
because every number in it has moved and one claim in it was wrong.

**This document does not publish anything.** Production is locked and I am
not authorized to unlock it. The exact action is in the last section.

---

## The two SHAs

| | commit | where |
|---|---|---|
| **live in production** | `1dc7d8e5` | Netlify deploy `6b170fd2dc245491eac832c3`, `locked: true`, published 2026-12-07 22:36:54 UTC |
| **candidate** | the tip of `origin/main` | `24b6e513` when the facts below were verified |

**205 commits between them**, carrying roughly 70 merged pull requests.
Production has not moved in three and a half days. `1dc7d8e5` is the merge of
#420; everything from #421 to #508 is unpublished.

Deliberately not a pinned SHA for the action itself, for the reason the
previous document recorded: it named three different SHAs in one day and each
went stale within hours. Take the tip. `24b6e513` is only the commit the
verification below was performed against.

---

## Compatibility, verified rather than assumed

### Database: compatible. One migration outstanding, and it is not the frontend's.

Two migration files appear in the 205-commit range:

```
supabase/migrations/20261207230000_demo_split_basis_correction.sql   APPLIED
supabase/migrations/20261210120000_calendar_oauth_state.sql          NOT APPLIED
```

Verified by reading `supabase_migrations.schema_migrations`:
`20261207230000` is present and is the newest applied migration on
production. `20261210120000` is absent.

**The frontend does not depend on the outstanding one.** It creates
`public.calendar_oauth_states` and `consume_calendar_oauth_state`, and the
only references anywhere in the tree are
`supabase/functions/calendar-oauth-start/index.ts`,
`supabase/functions/calendar-oauth-callback/index.ts`, the authz registry and
one test. Nothing under `src/` reads either object, so publishing the frontend
neither needs it nor is affected by its absence.

**It does create a deploy ORDER constraint, for the other lane.** The two
calendar functions in the repository write to `calendar_oauth_states`. If they
are deployed before that migration is applied, they fail against a table that
does not exist. Migration first, then those two functions. This is a real
sequencing hazard and it is the only one in the release.

### Edge Functions: the frontend needs none of them deployed.

Nine functions have committed source newer than their deployed build. None of
the nine is a new dependency of the frontend candidate: the frontend calls the
same function names at the same paths it called when `1dc7d8e5` was built.
Publishing the frontend neither requires nor triggers an Edge deploy.

The nine are a separate lane with its own urgency, classified per function in
`docs/ops/founder-decision-queue.md` item 21, which now also carries the exact
`gh workflow run` command and the rollback SHA for the ones the deploy
workflow accepts.

### Build: clean.

```
vite build -> built in 47.28s, no errors
dist/assets/index-D2P1NXje.js   5,113.27 kB  (gzip 1,337.60 kB)
```

The chunk-size warning is the pre-existing entry-bundle problem (#308), not a
regression introduced here. I did not measure it against `1dc7d8e5`, so I am
not claiming a change either way.

### Required CI: all five green on the candidate's contents.

`#507` and `#508`, the last two PRs in the range, each carried all five
required checks green before merge:

```
Unit tests  pass    Card layout  pass    Type check (cards)  pass
Invite entry  pass    static  pass
```

### Main's `CI` workflow is RED, and that needs saying plainly.

Every recent commit on `main` shows `CI: failure`, including the candidate's
predecessors. I read the jobs rather than the badge:

```
failure   Tenant policy guard
success   Edge functions (Deno)
success   Unit tests
success   Card layout
success   Type check (cards)
success   Invite entry
skipped   Alert on red main
```

**One job fails, and it is not a required check.** `Tenant policy guard`
fails on exactly the nine undeployed-Edge-Function findings described above.
It is reporting a true fact about deployment drift, not a defect in the code
being released. It will stay red until those functions are deployed or
deliberately classified as not-to-deploy, and the guard must not be changed
to make it green.

So: the candidate is green on everything that gates a merge, and red on the
one check whose whole purpose is to tell you the Edge lane is behind.

---

## A correction to the previous release note

`release-candidate-2026-12-09.md` and the overnight handoff treated the live
`assets?id=in.(a1)` 400s as evidence that the release gap was costing real
users. **That was wrong, and the measurement is now in.**

Production's gateway log for 2026-12-09 23:05 to 2026-12-10 16:28 holds 38 of
those requests, and every one carries `user-agent: node`, the publishable key,
and an AWS us-east-2 origin. The process made no other kind of request in
seventeen hours. It was not a browser and not a user. `a1` is a fixture id,
present in 101 test files and in no application source file, and no production
table holds it.

The release gap is still worth closing. But it is not closing a user-facing
error, and the earlier framing overstated the urgency. #509 makes the class of
accident that produced those requests impossible from a unit test.

---

## What is NOT verified

- **No runtime verification of the candidate.** Nothing in this 205-commit
  range has been exercised in a browser against production. The smoke-test
  checklist is the only thing that changes that.
- **The 41st and later `a1` requests** stopped at 16:28 UTC along with all
  other gateway traffic, so I cannot tell whether the producing process was
  stopped or merely went idle. Something holding the publishable key runs this
  repository's code against production from AWS us-east-2, and I could not
  identify it.

---

## Rollback

Target: **Netlify deploy `6b170fd2dc245491eac832c3`** (commit `1dc7d8e5`),
the deploy currently live and locked. Its permalink, which can be opened right
now to see exactly what production serves today:

```
https://6b170fd2dc245491eac832c3--tesseract2025.netlify.app
```

Rollback is a Netlify-side publish of that deploy and needs nothing from the
database: the release applies no migration, so there is no state to unwind.

---

## The exact publication action — yours, not mine

Production is locked. Unlocking and publishing requires your authorization,
and I am not authorized to do either.

1. Open the Netlify project `tesseract2025`
   (site `e07224d3-2925-468b-b240-9460d4b0bfdc`).
2. Unlock the current deploy `6b170fd2dc245491eac832c3`.
3. Trigger a deploy from the **current tip of `main`**.
4. Confirm the published build's `commit_ref` matches the tip you meant to
   ship. A batch of merges deploys ONE build, so the SHA is the only reliable
   confirmation that what went out is what was reviewed:
   `git log origin/main --oneline -1`.
5. Walk `docs/ops/post-release-smoke-test-2026-12-09.md`. Eleven steps, each
   marked for whether it writes data. It is not a five-minute glance.

No Edge Function deploy is part of this. No migration is part of this.

### If you would rather not ship everything at once

205 commits is a large single step, and the honest answer is that splitting it
is harder than it was on 2026-12-09, because the range now contains file
deletions (#496, #500, #502) and guard changes (#495, #498) that other commits
build on. A cherry-pick subset would need its own verification pass and would
not be the thing CI measured.

My recommendation is to ship the tip in one step and walk the smoke test,
rather than construct a subset that nothing has tested. If a smaller step is
wanted, the better shape is to publish now and keep the Edge lane separate,
which is already how this document is organised.
