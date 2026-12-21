# Release procedure: branding integration + ACT AI answer contract

**Prepared 2026-12-21. Nothing here has been executed.** No push, no Netlify
build, no Edge Function deployment has run. Every step below needs your
explicit go-ahead, and several need you personally because I am not permitted
to perform them.

## What is in this release

| Area | Change |
|---|---|
| Brand engine | One approved engine behind every mark; shared clock restored; zoom clamped to the animated envelope |
| 13 branded surfaces | All routed through the approved artwork, including the pre-JS splash and the upper-right ACT AI dots |
| Browser icons | Tab icon untiled and re-ramped onto `#F5A300`; app icons keep the approved navy tile |
| Social preview | Regenerated from the approved cube |
| ACT AI | Analyst-style answer contract, frontend and Edge Function in sync |

## Order of operations

The order matters in one place: **the ACT AI Edge Function and the frontend
share a contract.** `src/lib/ai/answer-format.ts` and
`supabase/functions/ai-chat/index.ts` carry the same presentation text, and a
test reads the Edge source to prove they have not drifted. Deploying one
without the other does not break the app, but it does mean the deployed model
is following a different contract from the one the repository documents. Ship
the function first, then the site.

### 1. Push the branch and open the PR  — needs your go-ahead

Nothing is pushed. The branch is `staging` in `C:\dev\_wt-staging-recon`.

### 2. Let CI run

The branch must go green before anything is deployed. Note that a merge to
`staging` deploys no Edge Function on its own.

### 3. Deploy the ACT AI Edge Function  — you must run this

GitHub Actions, workflow **`deploy-edge-function`**, `workflow_dispatch` only.
It cannot be triggered by a push or a merge, and I cannot trigger it.

Inputs:

- `function`: `ai-chat`
- `sha`: the full 40-character commit SHA, already merged to `main`
- `confirm_prod_ref`: `wfcebeagznzgeuyysbnt`

The job runs in the `production` GitHub environment. If that environment has
required reviewers configured, GitHub will hold it for approval — **approving
that gate is yours to do, not mine.**

Verify afterwards with `verify-act-ai`, and confirm the deployed version
carries an `entrypoint_path` under `/home/runner/work` rather than `/tmp`,
which is how a CI build is distinguished from a laptop one here.

### 4. Publish the site  — you must click Publish

A production Netlify build already exists from earlier work, deploy
`6b286e042650e25b1bed3fe5`, **built but never published**. It predates this
branding work, so it is not the build to publish for this release. A fresh
build is needed once this branch merges.

Netlify's deploy locking is the manual publication control. The connector's
only write operation starts a NEW build rather than publishing an existing
one, so publishing is a click in the Netlify UI and I cannot do it.

### 5. Confirm the deploy by build SHA

Do not take a green deploy list as evidence. Read the build SHA off the served
site and check it against the merge commit. A batch of merges deploys one
build.

## What is deliberately NOT in this release

- No database migration. No schema, policy or grant changes.
- No change to financial execution paths.
- No production DDL or DML.

## RLS posture

**Unchanged, and no data path was touched.** This release changes rendering,
static icon assets, and the text of a model prompt. It adds no table, view,
RPC, storage path or query, and no Edge Function gains a new data read or
write. `ai-chat`'s authorization class and its registry entry in
`supabase/functions/authz-registry.json` are untouched.

## Rollback

- **Site**: Netlify keeps prior deploys; republish the previous one.
- **Edge Function**: re-run `deploy-edge-function` with the previous SHA.
- **Icons**: every asset is content-hashed, so a rollback is a redeploy, not a
  cache-bust problem.
