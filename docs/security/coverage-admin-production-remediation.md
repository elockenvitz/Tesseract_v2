# Expedited production remediation — coverage_admin organization scope

**Status: prepared and NOT applied. Awaiting approval.**

This is the operational package for applying one migration to production ahead
of the broader release sequence. Impact analysis and reachability detail are
deliberately not in this file or anywhere in the repository; they are in the
local security triage note.

---

## 1. What the change does, in plain language

Three access rules in the database decided who could read or edit two tables by
checking a single yes/no flag on a user (`coverage_admin`) — and nothing else.
They never asked *which organization* the user belonged to. The flag is handed
out at organization level, so it cannot carry authority across organizations on
its own.

The migration adds the missing organization test: you must hold the flag **and**
share an active organization membership with the person whose record you are
reading or editing.

**What it touches:** three policies, one new helper function, two revoked
`anon` grants.

**What it does not touch:** no table, column, index or trigger is created,
altered or dropped. No row of data is written. Nothing is deleted.

### What could break

| Risk | Assessment |
|---|---|
| A reviewer can no longer see requests they legitimately need to action | **Checked.** Every live `team_access_requests` row comes from a user who is already an active member, and the request types are portfolio / division / department / team — access to resources *inside* an organization, not requests to join one. No live row becomes invisible. |
| An anonymous (logged-out) caller sees an error instead of an empty list | **Intended, and a behaviour change.** Previously anon got zero rows silently; now it is refused at the privilege layer. Neither table has any anonymous use. An error is a stricter denial, not a looser one. |
| A person whose membership is still *pending* is unreachable | **Intended.** A pending member has no access to the organization's resources, so a request about those resources is not yet actionable. Activating the membership restores visibility immediately — this is covered by a test. |
| The change breaks and needs reverting | Covered in §5. The rollback is tested, not assumed. |

---

## 2. The exact migration

```
supabase/migrations/20261214000000_coverage_admin_org_scope.sql
sha256  651fb0fd6843ab8bcc7a747b97d646f708fc3d1a608c021ade3dff27d9640872
```

That hash is pinned in the release manifest. If the file changes by one byte,
the release runner refuses it. Re-pin deliberately or not at all.

> **Checking a hash on Windows.** Both hashes in this document are of the
> content **as committed** — which is what a Linux CI runner checks out and
> hashes. `core.autocrlf=true` is set on the development machines here, so a
> checked-out copy on Windows has CRLF line endings and `sha256sum` on it
> returns a *different*, non-matching value. That is not drift. To check a
> pin, hash what git stores:
>
> ```bash
> git show HEAD:supabase/release/coverage-admin-remediation-manifest.json | sha256sum
> ```

---

## 3. Dependencies — all must hold before dispatch

1. **The migration must be merged to `main`.** The release runner refuses any
   commit that is not an ancestor of `origin/main`. It currently sits on
   `sec/coverage-admin-org-scope`, in PR #567 against `staging`. Reaching
   production therefore needs a path to `main` as well — this is the one
   dependency that is not yet satisfied.

2. **`release-manifest.yml`, not `apply-migration.yml`.** `mode=apply` is
   retired in `apply-migration.yml`: it calls `supabase migration up`, which
   would attempt roughly 296 migrations, because production's recorded history
   and this repository diverged long before this change. The release runner
   acts only on the versions named in a frozen manifest.

3. **A dedicated manifest, already prepared:**

   ```
   supabase/release/coverage-admin-remediation-manifest.json
   sha256  92d41cb0bd06a7965f545727f4c3bdb9d6e03a0482bb48917b7922af88dc8311
   ```

   One entry, `op=apply`. It is separate from the stabilization manifest on
   purpose: that one was frozen on 2026-12-07 and approved against its own
   hash, so appending a thirteenth entry would invalidate the approval and
   force the whole twelve-migration release back through authorization — the
   opposite of expediting this one fix. **If you edit the manifest, this
   sha256 changes and must be re-read before dispatch.**

4. **The `production` GitHub environment** must have an active
   `required_reviewers` rule. The runner fails closed if it cannot confirm
   one. It must also hold `SUPABASE_ACCESS_TOKEN` and `SUPABASE_DB_PASSWORD`.

5. **Connection path.** The direct database host is IPv6-only and a GitHub
   runner has no IPv6 route, so the run needs the approved pooler host
   `aws-0-us-east-1.pooler.supabase.com` on **port 5432** (session mode).
   Port 6543 is transaction mode and breaks migrations.

---

## 4. How to apply it

Actions → **release-manifest** → Run workflow.

| Input | Value |
|---|---|
| `confirm_prod_ref` | `wfcebeagznzgeuyysbnt` |
| `manifest` | `supabase/release/coverage-admin-remediation-manifest.json` |
| `acknowledge_manifest_sha` | `92d41cb0bd06a7965f545727f4c3bdb9d6e03a0482bb48917b7922af88dc8311` |
| `dry_run` | **`true` first.** |

**Run it twice.** The first run with `dry_run: true` verifies identity,
checksums, classifications and preconditions, prints the plan, and writes
nothing. Read that output before the second run. Only if it reports the plan
you expect, dispatch again with `dry_run: false`.

The runner's own `pre_sql` asserts the fix is *not already present* — the
helper function absent and the three original policies still in place. A run
dispatched after someone has applied the change by hand refuses rather than
running it twice.

---

## 5. Rollback

```
supabase/release/rollback/20261214000000_coverage_admin_org_scope_rollback.sql
```

**Read the warning at the top of that file before running it.** It is a true
inverse, which means it puts the three unscoped policies back. Running it
returns production to the posture this migration exists to remove, and the gap
is open again from the moment it commits.

It is for an availability emergency — the fix has broken something that must
work immediately and cannot wait for a forward fix — and not for second
thoughts about the change.

**Prefer a forward fix.** The migration is re-runnable, so a corrected version
can be applied over it without touching the rollback at all.

The rollback is **tested**, not assumed. On a disposable PostgreSQL 17 cluster
the runner proves it applies, self-verifies, is re-runnable, and that the
pre-fix behaviour genuinely returns afterwards — which is the real test of a
true inverse, since restoring policy *names* only proves something with the
right name exists. It also proves the migration can be re-applied over a
rolled-back database, so the recommended recovery path is demonstrated rather
than merely recommended.

The rollback's own first draft was **not** re-runnable and the runner caught
it, failing the second pass on `policy ... already exists`. That is fixed. It
is worth stating because a rollback that fails the second time you run it
fails exactly when someone is retrying it under pressure.

---

## 6. Post-application verification

### Automatic

The runner executes the manifest's `verify_sql` and refuses to record the
migration as applied unless it returns true. It checks, in one statement:

- the helper exists and is `SECURITY DEFINER`
- both unscoped `team_access_requests` policies are **gone**
- both scoped replacements exist, and the UPDATE one has a `WITH CHECK`
- `user_profile_extended_select_admin` now routes through the helper
- **no** policy on either table still carries a bare `coverage_admin` predicate
- `anon` holds SELECT on neither table
- `authenticated` holds SELECT on **both** — the feature still works
- `anon` cannot execute the helper, `authenticated` can

### Manual, read-only, after the run

Run these through the read-only MCP connection. Both should return zero rows.

```sql
-- Any surviving unscoped predicate on either table.
select tablename, policyname
from pg_policies
where schemaname = 'public'
  and tablename in ('team_access_requests', 'user_profile_extended')
  and coalesce(qual, '') like '%coverage_admin%'
  and coalesce(qual, '') not like '%is_coverage_admin_for_user%';

-- Any live request that the change has made unreachable: a pending request
-- whose owner has no active membership. Expected empty, and the one query
-- worth repeating later as the data grows.
select r.id, r.request_type, r.status
from team_access_requests r
where r.status = 'pending'
  and not exists (
    select 1 from organization_memberships m
    where m.user_id = r.user_id and m.status = 'active'
  );
```

### Functional

Have one coverage admin confirm in the product that they can still see and
action access requests from their own organization. Row counts and green tests
do not establish that a screen works.

---

## 7. Deliberately not included

**The grant path is not narrowed.** `coverage_admin` remains grantable by an
organization admin. Once the three consumers are organization-scoped, holding
the flag confers only same-organization authority, which an organization admin
already has — so this is not urgent. It is a separate, lower-risk change, and
bundling it here would make this one harder to review and harder to revert.

---

## 8. Validation already completed

| Where | Result |
|---|---|
| Disposable PostgreSQL 17 cluster | 25 suite checks pass; the pre-fix behaviour is reproduced first, so a pass cannot mean the fixture never leaked |
| Deliberate weakenings | 6 of 6 turn the suite red; the suite passes again once each is reverted |
| Rollback | Applies, self-verifies, re-runnable, true inverse, and the migration re-applies over it |
| Staging, read-only | Carries the three pre-fix policies **byte-identical** to production, so the file applies there unchanged |
| Production, read-only | Every live request belongs to an already-active member, so no live row becomes invisible |
| `guard:policies` | PASS — 14 known findings, 0 new |
| `sec:posture` | exit 3 (UNVERIFIED, zero findings), unchanged by this work |

**Not yet done:** the migration has not been applied to the staging *database*,
and the staging validation suite has not been run. Every write path to staging
is currently closed — the Management API connects as `supabase_read_only_user`
and ignores a `read_only: false` parameter, MCP is read-only by design and
forbidden for migrations, `supabase db push` is forbidden, and
`apply-migration.yml` is hardwired to production with no staging target.
Running it needs either a write-scoped access token or `SUPABASE_DB_PASSWORD`
in the `staging` GitHub environment.
