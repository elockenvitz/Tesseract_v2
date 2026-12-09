# Autonomous release configuration: the one-time checklist

Supersedes the proposal section of `autonomous-release-configuration.md`, which
keeps the eleven determinations and the reasoning. This file is the actions.

No architecture comparison, no alternatives. Eight steps, in order, with what
each one buys. **Nothing here has been done.** Every step needs your account;
I hold none of these permissions after step 3 and should not hold them before.

**The one thing to understand before starting:** today my credential has
`administration: true` on the repository. That permission can edit branch
protection, required checks, environments and reviewer lists. So today, every
boundary below is one I could remove. **Step 3 is the step that makes the rest
real.** Steps 1, 2 and 4 before it are preparation; the boundary exists only
once the working credential cannot administer the repository.

---

## Step 1 — Create the `automation` environment

GitHub → repository → Settings → Environments → **New environment** →
name `automation`.

- **Required reviewers:** leave OFF. The point of this environment is to run
  without waiting for you.
- **Deployment branches:** select **Selected branches**, add exactly `main`.
- **Wait timer:** none.

*Buys:* a secret store that only a workflow running on `main` can read, with
no human in the loop. GitHub enforces the branch restriction server-side; a
workflow on a feature branch requesting this environment is refused.

*Verification:* in the environment's page, "Deployment branches" reads
`main` and nothing else.

---

## Step 2 — Move `SUPABASE_SERVICE_ROLE_KEY` into it

Today this secret is at **repository** level, which means **every** workflow
can read it, including one added by any PR that touches `.github/workflows/`.

1. Settings → Environments → `automation` → **Add secret** →
   name `SUPABASE_SERVICE_ROLE_KEY`, paste the value from your Supabase
   dashboard.
2. Settings → Secrets and variables → Actions → **repository secrets** →
   delete `SUPABASE_SERVICE_ROLE_KEY`.

**Order matters, and step 2.2 must not happen before the workflow PR in step 6
is merged.** Two workflows read this secret today and neither declares an
environment:

| workflow | trigger | what breaks if the secret is removed first |
|---|---|---|
| `ingest.yml` | cron `0 22 * * 1-5` + dispatch | nightly market-data ingestion stops |
| `market-data-freshness.yml` | cron `30 23 * * 1-6` + dispatch | the freshness check stops |

Both would fail silently in the way this repository has been bitten by before:
the secret resolves to an **empty string**, not an error. That is exactly the
`ci.yml` fault #428 fixed.

*Buys:* the service-role key stops being readable by every workflow in the
repository. This is the single largest reduction in blast radius available.

*Verification:* after step 6, run `ingest.yml` by dispatch and confirm it
succeeds. Do not take a green run on the old code as evidence.

---

## Step 3 — Create the working credential, and take the admin one away

This is the step that creates the boundary. The rest is preparation.

GitHub → Settings (personal) → Developer settings → Personal access tokens →
**Fine-grained tokens** → Generate new token.

- **Resource owner:** your account.
- **Repository access:** **Only select repositories** → `elockenvitz/Tesseract_v2`.
  Not "All repositories".
- **Expiration:** 90 days. Shorter is better; a token that never expires is a
  token you will never review.

**Repository permissions — set exactly these:**

| permission | level | why |
|---|---|---|
| Contents | **Read and write** | push branches, merge |
| Pull requests | **Read and write** | open, review, merge PRs |
| Actions | **Read and write** | dispatch the existing workflows |
| Checks | **Read** | see whether required checks passed |
| Commit statuses | **Read** | same |
| Metadata | **Read** | mandatory, granted automatically |

**Leave every other permission at "No access".** The four that matter:

| must be NO ACCESS | because with it |
|---|---|
| **Administration** | branch protection and required checks are editable |
| **Secrets** | the service-role key can be read or replaced |
| **Environments** | the `automation` branch restriction can be removed |
| **Workflows** | `.github/workflows/` can be rewritten to exfiltrate a secret |

Then: **remove the current credential from my environment.** It is in
`.mcp.json` / the `gh` CLI's stored auth. Replace the stored token with the new
fine-grained one and re-authenticate `gh`. Do not paste either value into a
chat with me — I never need to see a token to use one, and a secret read is a
secret disclosed.

*Buys:* after this, I can land code and dispatch existing workflows but cannot
change the rules that govern them, cannot read the service-role key, and cannot
edit the workflow files that read it.

*Verification, and please actually run it* — with the new token active, ask me
to attempt one administrative change. It must fail with `403`. A boundary you
have not seen refuse something is a boundary you are assuming.

---

## Step 4 — Confirm you keep administrative authority

Nothing to change; confirm it is true.

- Settings → Collaborators and teams → you are **Admin**.
- Settings → Environments → `production` → required reviewers includes **you**
  and **not** any identity I hold.
- Settings → Branches → `main` → **Do not allow bypassing the above settings**
  is on (`enforce_admins`), and required checks are exactly these five:
  `Unit tests`, `Card layout`, `Type check (cards)`, `Invite entry`, `static`.

*Buys:* the `production` environment stays a genuine independent gate. It is
the only one, and the migration and edge-deploy workflows run inside it.

---

## Step 5 — The one credential decision I cannot make for you

`apply-migration.yml` runs inside `production` using `SUPABASE_DB_PASSWORD`,
which is a superuser path. There is no least-privilege database credential, so
a migration **dry run** currently costs a `production` approval from you.

Two honest options:

- **(a) Recommended — create a restricted reader.** One gated `CREATE ROLE`
  with `CONNECT` and `USAGE` and `SELECT` on `information_schema` and
  `pg_catalog` only, stored in `automation`. Dry runs then become autonomous.
  This is itself a production DDL statement and needs your approval for that
  one statement; I will not run it.
- **(b) Keep approving dry runs.** No new credential. Costs you one approval
  per migration attempt.

*Nothing else in this checklist depends on which you pick.*

---

## Step 6 — The workflow PR (mine, draft, not yet written)

One PR adding `environment: automation` to the two workflows that read the
service-role key, so they can still see it after step 2:

- `.github/workflows/ingest.yml`
- `.github/workflows/market-data-freshness.yml`

Opened as a **draft** so it cannot merge before your steps 1 and 2 exist. I
will write it; merging it is routine and I will do that once you confirm the
environment is created. **Step 2.2 (deleting the repository-level secret)
happens after this merges, not before.**

---

## Step 7 — What becomes autonomous

| operation | today | after |
|---|---|---|
| branch, commit, push, open PR | autonomous | autonomous |
| merge after the five required checks pass | autonomous | autonomous |
| dispatch `ingest.yml`, `market-data-freshness.yml` | autonomous | autonomous |
| dispatch `release-manifest.yml` | your approval | your approval |
| migration **dry run** | your approval | **autonomous**, if you pick 5(a) |
| read-only production diagnostics | autonomous | autonomous |
| prepare a Netlify deploy | autonomous | autonomous |

## Step 8 — What stays gated, and what cannot be automated

Gated by the `production` environment's reviewer list, which is you:

- **applying any migration** — `apply-migration.yml`
- **deploying an Edge Function** — `deploy-edge-function.yml`
- **publishing the frontend** — the Netlify deploy lock is manual by design

**The class that cannot be automated safely with what we have, stated plainly
as you asked:** any migration that is not purely additive. We have **one**
database and **no staging** — `wfcebeagznzgeuyysbnt` is production. A
destructive or rewriting migration has no rehearsal environment, and a dry run
against production is not a rehearsal. No token configuration changes this; it
is a missing environment, not a missing permission.

**So those stay consolidated into release approvals:** batched, reviewed by
you as one release, applied with you present. Additive migrations are in the
same bucket for the same reason, and I am not proposing otherwise.

---

## Step 9 — The staging credentials (highest value of anything here)

**Added 2026-12-08.** The staging project you referred to does exist. Its ref
is `pdajkwtrrjcqnjsyvyqt`, documented in `docs/CONTRIBUTING.md` along with two
idempotent scripts, `scripts/apply-migrations-to-staging.mjs` and
`scripts/seed-staging.mjs`. The ref is not a secret and is already tracked in
the repo.

**I have the ref and cannot get a credential.** `supabase projects list` fails
with `missing_permissions: projects_read`, so the CLI token cannot even
enumerate the project, and the keys live in Bitwarden or `.env.local`, which I
do not open. A secret read is a secret disclosed.

So this is one request, and the credentials go **directly into GitHub and a
local file — never pasted into a chat, an issue, or a commit**:

| where | name | value |
|---|---|---|
| GitHub repo **variable** | `SECURITY_SUPABASE_REF` | `pdajkwtrrjcqnjsyvyqt` (not a secret) |
| GitHub repo **secret** | `SECURITY_SUPABASE_SERVICE_KEY` | staging service-role key |
| GitHub repo **secret** | `SECURITY_SUPABASE_TOKEN` | a Supabase access token |
| local env file, yours | `VITE_SUPABASE_URL` | the staging project URL |
| local env file, yours | `VITE_SUPABASE_ANON_KEY` | the staging publishable key |

**What each group buys, concretely.**

The three GitHub entries turn `security:check` tiers 2 and 3 from
`UNVERIFIED — not a pass` into actual verification. Those two tiers have been
dark for weeks: the tenant-boundary structural lint and the tenant-isolation
suites are the only things that prove cross-org and anon denial, and right now
nothing proves them. Tier 1 is static predicate analysis and says so itself.

The two local entries let a dev server write to staging instead of
production. That matters more than it sounds: `localhost` currently resolves
to the **production** project (see `CONTRIBUTING.md` step 1, corrected in
#449), so there is today no way to click through a flow without writing
production.

**And it unblocks filming without any deploy.** The frontend build and the
database are independent. A dev server built from `main` — which now carries
the sizing correction — pointed at staging gives corrected numbers *and*
writable data, with production untouched and still locked at `1dc7d8e5`. That
removes the deploy from the critical path for the commercial work entirely.

**What I still cannot promise.** Whether staging's schema matches production
is unknown and I will not guess: our migrations do not describe production, so
if staging was built from migration history it may differ from both. The first
thing I will do with access is produce a written divergence list rather than a
reassurance. Treat that as a real risk until it is measured.

**Not proposed:** a second project, Docker, a synthetic org inside production,
or a mandatory staging deploy on every PR. None of those is needed and all
were ruled out.

---

## What this does not fix

Three things, so the checklist is not read as doing more than it does.

1. **Reducing my token does not secure the workflows.** A workflow is only as
   safe as its own contents. `security.yml` still references three secrets
   that do not exist (`SECURITY_SUPABASE_REF`, `SECURITY_SUPABASE_SERVICE_KEY`,
   `SECURITY_SUPABASE_TOKEN`) and therefore resolve empty; `ci.yml` had the
   same fault until #428. Removing Workflows permission stops me rewriting
   them; it does not make the ones already there correct.
2. **It does not give the posture guard sight of production.** That needs
   `SUPABASE_ACCESS_TOKEN` readable from a job that runs on every push, which
   means moving a `production` secret to a less protected place. Not proposed.
   The guard now reports UNVERIFIED instead of pretending, which is the honest
   state, and `Tenant policy guard` stays non-required.
3. **It is not a review process.** Required checks are automated checks. Five
   green checks mean the tests passed, not that the change is right. Today's
   work included four corrections to claims I had previously made with green
   CI behind them.
