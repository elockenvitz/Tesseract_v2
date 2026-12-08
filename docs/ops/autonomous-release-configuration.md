# Autonomous release configuration: one implementation plan

Measured 2026-12-08 against the live repository and project
`wfcebeagznzgeuyysbnt`. No credential, permission or protection was changed in
producing it.

This replaces the earlier rounds of alternatives. It is one plan, with the
honest limits named rather than smoothed over.

---

## The headline you should read first

**Nothing proposed here constrains my current identity, because that identity
holds `administration` on the repository.** Measured:

```
gh token scopes      gist, read:org, repo
repo permissions     admin: true, maintain: true, push: true, triage: true, pull: true
```

A required status check, a branch protection rule and an environment reviewer
list are all editable by an identity with `administration`. So today every
"boundary" in this repository is a boundary I could move. The only change that
makes any of the rest meaningful is **determination 3**: replace my credential
with a fine-grained token that lacks `administration`. Until that happens,
treat the remainder as hygiene, not as security.

I am also the wrong party to verify this. You hold the GitHub account; the
check is one page in settings.

---

## Determination 1 — which credentials and permissions exist

| credential | where it lives | reachable by |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | **repository** secret | **any job in any workflow, no approval** |
| `VITE_SUPABASE_URL` | repository secret | any job |
| `SUPABASE_ACCESS_TOKEN` | `production` environment | jobs declaring `environment: production`, after your review |
| `SUPABASE_DB_PASSWORD` | `production` environment | same |

Environments: **`production` only**, protection `required_reviewers`.

Referenced by workflows but **present nowhere I can read**:
`SUPABASE_PROJECT_REF`, `SECURITY_SUPABASE_REF`,
`SECURITY_SUPABASE_SERVICE_KEY`, `SECURITY_SUPABASE_TOKEN`. The first causes a
live defect (determination 8). The `SECURITY_*` three are handled correctly:
`security.yml` reports each one's presence and exits UNVERIFIED without them.

Database login roles, all nine:

| role | login | bypasses RLS | superuser |
|---|---|---|---|
| `postgres` | yes | **yes** | no |
| `supabase_admin` | yes | **yes** | **yes** |
| `supabase_read_only_user` | yes | **yes** | no |
| `authenticator` | yes | no | no |
| `pgbouncer`, `supabase_auth_admin`, `supabase_functions_admin`, `supabase_replication_admin`, `supabase_storage_admin` | yes | no | no |

---

## Determination 2 — which workflows consume which credentials

| workflow | `environment:` | secrets referenced | trigger |
|---|---|---|---|
| `apply-migration.yml` | `production` | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD` | dispatch |
| `release-manifest.yml` | `production` | `SUPABASE_DB_PASSWORD` | dispatch |
| `deploy-edge-function.yml` | `production` | `SUPABASE_ACCESS_TOKEN` | dispatch |
| `ci.yml` | **none** | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF` | PR, push |
| `ingest.yml` | **none** | `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL` | **cron `0 22 * * 1-5`** + dispatch |
| `market-data-freshness.yml` | **none** | `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL` | **cron `30 23 * * 1-6`** + dispatch |
| `security.yml` | none | `SECURITY_*` three | PR, push |

The three mutating workflows are already correctly gated. The exposure is
`SUPABASE_SERVICE_ROLE_KEY` at repository scope: it bypasses RLS in all 30
organizations and any job in any workflow can read it with no approval.

---

## Determination 3 — minimum working permissions for autonomous development

A **fine-grained personal access token**, repository-scoped to
`elockenvitz/Tesseract_v2`:

| permission | level | why |
|---|---|---|
| Contents | Read and write | branches, commits, pushes |
| Pull requests | Read and write | open, update, merge |
| Actions | Read and write | dispatch workflows, read runs |
| Checks | Read | read check results |
| Commit statuses | Read | read required-check state |
| Metadata | Read | mandatory |

**Deliberately absent:** Administration, Secrets, Environments, Workflows,
Deployments, Pages, Webhooks.

Omitting **Workflows** is what closes the objection you raised about arbitrary
workflow code: without it I cannot edit `.github/workflows/**` at all, so I
cannot introduce a job that reaches a credential. Note the cost — I could not
have authored the `ci.yml` fix in PR #428 under this token. That is the right
trade: workflow edits become reviewed changes you apply.

---

## Determination 4 — which credentials must stay independently controlled

- `SUPABASE_DB_PASSWORD` — already `production`-scoped. Keep.
- `SUPABASE_ACCESS_TOKEN` — already `production`-scoped. Keep.
- The admin-capable GitHub credential — must never be present in my
  environment. This is the one that does not exist as a separation today.
- `supabase_admin` / `postgres` DB credentials — never in CI.

---

## Determination 5 — read-only dry runs without approval

**This cannot be made both approval-free and least-privilege today. Stating it
plainly rather than dressing it up.**

`scripts/release/run-release.mjs:44` defaults to a dry run
(`RELEASE_DRY_RUN !== '0'`) and the dry path only reads, exiting at line 330.
So the *script* is safe. The problem is the *credential*:

- It connects as `PGUSER: postgres.wfcebeagznzgeuyysbnt`, whose password is
  `SUPABASE_DB_PASSWORD`, a `production` secret. So a dry run needs your
  approval purely to read.
- `supabase_read_only_user` already exists and can log in, but it has
  **`rolbypassrls: true`**. It is read-only in the sense that it cannot write;
  it is not isolated, because it reads every tenant's rows.
- A credential that is genuinely read-only *and* RLS-respecting requires a new
  role. `CREATE ROLE` is production DDL, which is gated — a one-time gated
  action, not a recurring one.

Three honest options:

1. **Do nothing.** Dry runs keep needing one approval each. Simplest, and the
   status quo.
2. **One-time gated `CREATE ROLE`** for a least-privilege reader, password in a
   new `automation` environment. Removes the approval for every future dry run
   at the cost of one approval now. **My recommendation.**
3. Put `supabase_read_only_user`'s credential in an unreviewed environment.
   Removes the approval but creates exactly the "independently unprotected
   production credential path" you told me not to introduce, because that role
   bypasses RLS. **Not recommended.**

---

## Determination 6 — what can safely become autonomous

| operation | today | after this plan |
|---|---|---|
| Read-only diagnostics via MCP | autonomous | unchanged |
| Branches, commits, PRs, merges on green | autonomous | unchanged |
| Dispatching `ingest` / `market-data-freshness` | autonomous | unchanged |
| Frontend **build** on merge to main | already automatic | unchanged |
| Migration **dry run** | needs approval | autonomous under option 2 |
| Edge Function deploy | needs approval | **still needs approval** |
| Migration apply | needs approval | **still needs approval** |
| Frontend **publish** | needs your click | see determination 10 |

---

## Determination 7 — what must stay gated, and why that gate is real

Everything requiring `SUPABASE_DB_PASSWORD` or `SUPABASE_ACCESS_TOKEN`:
migrations and Edge Function deployments.

The gate is real **at run time** for a reason that has nothing to do with
trust: GitHub does not hand an environment secret to a job that has not
cleared the environment's protection rules. That is enforced by GitHub, not by
a classifier of mine, and determination 8 is the proof that it genuinely
holds.

**Ordinary additive migrations therefore still require your approval.** I am
restating that because it is the thing you most wanted removed and I cannot
remove it with the infrastructure here. The consolidation is the release
train: N migrations, one manifest, one approval, one run. That uses machinery
already built and needs no new configuration.

---

## Determination 8 — proof the environment boundary is enforced, from a live defect

This is the strongest evidence in the document, and it arrived as a bug.

`ci.yml`'s `Tenant policy guard` job references
`secrets.SUPABASE_ACCESS_TOKEN` while declaring **no** `environment:`. The
secret resolved to an **empty string**. Both capture-refresh steps are gated
on `if: env.SUPABASE_ACCESS_TOKEN != ''`, so both have been **skipped on every
run** — silently, because a skipped step is green — and `sec:posture` then ran
against a stale committed capture and reported it as production.

That produced three false findings on 2026-12-08 (ai-chat v35 vs live v44,
market-news v18 vs v23, seed-pilot-data v13 vs v20, all long since deployed).

Two conclusions:

1. **The environment scope works.** An ungated job genuinely cannot read a
   `production` secret. That is the mechanism this plan relies on.
2. **A gate that cannot see its subject must say so.** PR #428 wires the
   guard's existing `unavailable` path to this case, so the run reports
   UNVERIFIED instead of confident findings. It does not grant the token.

---

## Determination 9 — keeping ordinary manifests out of mechanism review

Do **not** add `supabase/release/**` to a protected path or a CODEOWNERS
review requirement. You raised this and you were right: it would turn every
routine migration manifest into an approval.

The gate belongs at **run time**, where the `production` environment already
applies it. A manifest file sitting in the repository has no effect until a
run consumes it, and that run is gated. Protecting the path would add a second
approval that buys nothing.

---

## Determination 10 — can frontend publishing be automated

Partly, and I would not automate the last step during commercial production.

Measured: Netlify **already builds every merge to main**. Deploy
`6b1775263f5f217abe1dde39` built itself from the #425 merge and sits `ready`
and unpublished. The live deploy `6b170fd2dc245491eac832c3` (commit
`1dc7d8e5`) is **`locked: true`**, and a locked deploy is what stops a new
build going live.

So the lock *is* the publish gate, enforced by Netlify. Two paths:

- **Keep the lock while filming.** One click per release. The lock is
  currently the only thing guaranteeing the video session's footage matches a
  reviewed build. **Recommended until the commercials are finished.**
- **Afterwards, unlock and let main auto-publish**, with the five required
  checks as the gate. Netlify's own rollback to a previous deploy is the
  recovery path.

---

## Determination 11 — what this actually removes

Counted honestly, against a typical week.

| intervention | before | after |
|---|---|---|
| PR approvals for routine changes | ~0 (no human review required) | 0 |
| Migration dry-run approvals | 1 per dry run | **0** under option 2 |
| Migration apply approvals | 1 per migration | 1 per **release train** |
| Edge Function deploy approvals | 1 each | 1 each, unchanged |
| Frontend publish clicks | 1 per release | 1, or 0 after filming |
| Secret exposure requiring no approval | **1 RLS-bypassing key, any job** | 0 |

**The honest summary: this removes dry-run approvals and consolidates
migration approvals. It does not deliver approval-free migration execution,
and no configuration available in this infrastructure does.** The largest real
gain is not convenience at all — it is moving `SUPABASE_SERVICE_ROLE_KEY` out
of reach of arbitrary jobs.

---

## The checklist for you

Five settings. Nothing here is reversible-by-me, which is the point.

1. **Create environment `automation`.** Settings → Environments → New. No
   reviewers. Deployment branches → *Selected* → `main` only.
2. **Move `SUPABASE_SERVICE_ROLE_KEY`.** Delete from repository secrets; add
   the same value to the `automation` environment. *(Workflow edits adding
   `environment: automation` to the two cron jobs come as a reviewed PR from
   me — do this step with that PR, or the nightly ingestion loses the key.)*
3. **Create a fine-grained PAT** with exactly the permissions in
   determination 3, and give it to this session in place of the current
   credential.
4. **Remove `administration` from the working credential**, keeping your own
   admin access on your account only.
5. **Decide determination 5.** My recommendation is option 2: one gated
   `CREATE ROLE` now, no dry-run approvals thereafter.

Do **not** do step 2 before the workflow PR is ready to merge with it.

## What I did not do

No credential moved. No permission changed. No environment or branch
protection altered. No role created. Steps 1-5 are yours; PR #428 and the
pending workflow PR are the only reviewable preparation, and neither activates
anything.
