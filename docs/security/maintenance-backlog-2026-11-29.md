# Security maintenance backlog, 29 November 2026

Everything here is **tracked, not fixed.** It was separated out of the
2026-11-29 remediation on purpose: that change closed an unauthenticated open
fetch proxy and put the `organization_members_v` posture under version control,
and bundling sixteen unrelated items into it would have made the whole thing
unreviewable.

**None of these is a commercial-readiness blocker.** Two become blockers the
day a specific feature is switched on, and those two are first. The rest are
hygiene, platform maintenance, or product decisions wearing a security
costume.

Items marked **[ratcheted]** are enforced by
`docs/security/security-posture-exemptions.json`: the guard prints each
one on every run and fails if the count rises. Closing one means lowering the
number, which is a visible act.

---

## Becomes a blocker the moment a feature is enabled

### 1. `get_identity_provider_for_email` is a tenant-discovery oracle **[ratcheted]**

**Blocks: SSO activation. Nothing else.**

`anon` may execute it. It takes an arbitrary email address and, on a match
against a verified domain, returns `org_id`, `org_name`, `onboarding_policy`
and the identity provider's `discovery_url`, `client_id`, `provider_type` and
`sso_only`. An unauthenticated caller can therefore enumerate "does this firm
use Tesseract, and how is their SSO configured" from an email list.

**Inert today**, which is the only reason it is here and not in the
remediation: `organization_domains` and `organization_identity_providers` both
hold **0 rows** (measured 2026-11-29), so every call returns
`{has_sso: false, reason: 'no_domain_match'}`. It stops being inert on the day
the first customer domain is verified.

Fix before the first verified domain, not after: rate-limit per source,
return only `{has_sso, discovery_url}` and drop `org_name`, `org_id`,
`client_id` and `onboarding_policy` from the anonymous shape.

### 2. Invite-token privacy and expiry

**Blocks: nothing technically. A customer conversation at worst.**

`get_invite_preview` is correctly anon-callable, because the invite landing
page must render before sign-in, and it is keyed on an unguessable uuid. Two
product decisions sit behind it:

- it returns the **invited email address** to anyone holding the token, and a
  forwarded invite link therefore discloses that address;
- pilot invites **never expire** (see the existing
  `project_pilot_invite_no_expiry` finding). A token in an old inbox or a
  forwarded thread is still live.

Both are decisions, not defects. Decide the expiry window and whether the
preview needs the email at all.

---

## Anonymous reachability hygiene

### 3. Fifteen anon-executable predicate functions **[ratcheted]**

Existence oracles. Each takes a caller-supplied uuid (and in most cases a
caller-supplied `user_id`) and returns a boolean, so an anonymous caller
holding an id learns whether that object exists and whether some user has a
permission on it. One, `get_user_created_project_ids`, returns **ids** rather
than a boolean and is the most disclosive of the set.

`can_view_contribution`, `get_user_created_project_ids`, `has_note_permission`,
`is_portfolio_pm`, `is_simulation_admin`, `is_team_admin_for_field`,
`portfolio_in_current_org`, `theme_layout_access`,
`user_has_collaborate_share`, `user_has_list_collaboration`,
`user_has_live_portfolio_share`, `user_has_viewer_access`,
`user_has_workflow_access`, `user_has_workflow_edit_access`,
`user_is_portfolio_member`.

**Not a new vulnerability and not a regression of a fix.** They are
anon-executable because `ALTER DEFAULT PRIVILEGES … GRANT ALL ON FUNCTIONS TO
anon, authenticated` is in force on this project, so every function in `public`
is born anon-executable and no migration had to grant anything. The November 6
remediation closed the *data* paths these predicates guard; it did not sweep
the predicates themselves.

Low severity because none of them writes, and the information is the existence
of a row whose uuid the caller already holds. The fix is one migration of
`REVOKE EXECUTE … FROM anon` — and from `public` as well, because on this
project neither revoke implies the other. Each needs its own check first that
no anonymous page calls it: `get_invite_preview` is proof that "anon-callable"
is sometimes correct.

### 4. Unnecessary anonymous view grants

Six views grant SELECT to `anon`: `org_calendar_events_v`, `org_captures_v`,
`org_org_chart_nodes_v`, `org_projects_v`, `org_topics_v`, `org_workflows_v`.
All six carry `security_invoker = true`, so RLS on their base tables applies
and an anonymous caller gets zero rows. Harmless, and unnecessary everywhere.
`npm run sec:posture` prints this as a standing warning.

### 5. Mutable `search_path` reconciliation

The advisor reports functions without a pinned `search_path`. The capture now
records `search_path_pinned` per function, so the set is measurable rather
than estimated. Reconcile the advisor's list against the capture and pin the
ones that are genuinely callable; a trigger-only function with a mutable
search path is a different (and much smaller) risk than a callable one.

---

## Deployment and repository drift

### 6. Six Edge Functions deployed with no source in the repository **[ratcheted]**

`article-extract` (v9), `calendar-oauth-callback` (v12), `export-jobs-runner`
(v13), `fetch-stock-prices` (v12), `org-deletion-runner` (v12),
`sso-token-exchange` (v13). Each is live, none has a directory under
`supabase/functions/`, and none has an `authz-registry.json` entry, so none has
a reviewed authorization model or a runtime authorization test.

Rank by what the name implies about blast radius:

1. **`org-deletion-runner`** — a destructive privileged operation across
   organizations. Review first.
2. **`export-jobs-runner`** — org export jobs, i.e. bulk tenant data.
3. **`sso-token-exchange`** — pre-authentication, `verify_jwt` off.
4. **`calendar-oauth-callback`** — `verify_jwt` off, correctly (a provider
   redirect cannot carry a JWT).
5. **`article-extract`** — URL fetching, so the same SSRF class as
   `fetch-url-metadata`. `docs/audit/platform-readiness-2026-08.md` P1-7
   describes a *Netlify* `article-extract` with an `isPublicHttpUrl` guard;
   whether this Supabase function is that code is **unverified**.
6. **`fetch-stock-prices`** — superseded by `yahoo-chart-proxy` and
   `eodhd-market-data`. A candidate for **deletion**, which is cheaper than a
   review.

For each: find the source or delete the function. A deployed function nobody
can read is not reviewable, and `npm run sec:posture` will keep saying so.

### 7. Twelve functions deployed from a laptop **[ratcheted]**

Only three of sixteen deployed builds came through
`.github/workflows/deploy-edge-function.yml` (`ai-chat`, `calendar-sync`,
`yahoo-chart-proxy`). Two — `market-events` and `market-news` — were deployed
from a laptop on 2026-11-09 *while already on that workflow's allowlist*, so
the gate existed and was bypassed. The acknowledgements are pinned to the
deployed version, so the next deploy of any of them re-opens the finding
unless it goes through the gate.

### 8. `market-news` has a committed change that production is not running

**Recorded separately on request, 2026-11-29. Not part of the security release.**

`npm run sec:posture` reports it as finding A4: the last commit touching
`supabase/functions/market-news/` (or a `_shared` module it imports) is
**2026-11-20**, and the deployed build is **v18 from 2026-11-09**. An eleven-day
gap, so it is past the 48-hour deploy window and is a real undeployed change,
not commit-and-deploy ordering noise.

**What is NOT known, and must not be assumed:** whether that commit contains
anything security-relevant. It was not read as part of this release, because
the instruction for this workstream was not to widen scope. The finding is
"production is not running committed code", which is worth knowing on its own
merits — it is the same shape as the `fetch-url-metadata` finding, and that one
turned out to be a ten-month-old unauthenticated proxy.

To close it: read `git log -1 -p -- supabase/functions/market-news`, decide
whether it should ship, and if so deploy it through
`.github/workflows/deploy-edge-function.yml` (it is already on the allowlist).
The guard's finding clears on the next capture once the deployed `updated_at`
passes the source commit.

Two near neighbours, deliberately not merged into this item:

- **`seed-pilot-data`** reports the same finding (source 2026-11-29 vs v13 from
  2026-10-19). That is the **approved demo provisioning work** and its deploy
  belongs to that workstream, not to this one.
- **`market-events`** does not report A4, but does carry an A3 acknowledgement:
  like `market-news` it was laptop-deployed on 2026-11-09 while already on the
  gated workflow's allowlist. See item 7.

### 9. Four registered functions are not deployed at all

`holdings-api`, `attention`, `auto-archive`, `holdings-sftp-sync` are in
`authz-registry.json` and absent from production. Not a vulnerability; a
registry that describes things which do not exist rots, and `holdings-api`
already carries the one pre-existing `sec:edge-authz` warning.

### 10. Database CI verification is not running

The `db` job is deliberately non-required (see
`project_staging_ci_blocked`). The consequence is that the SQL suites in
`supabase/tests/`, including the new
`organization-members-view-tenant-isolation.sql`, run **only** when someone
runs them locally against an isolated cluster. That is how they were verified
on 2026-11-29, and it is not a gate.

Options, cheapest first: a GitHub Actions service container running
`postgres:17` with the `scripts/sql/isolated/` harness; or `supabase start`
in CI, which needs Docker and is slower. Either makes the suites required
rather than remembered.

---

## Platform and configuration

### 11. PostgreSQL security patches available

The advisor reports the instance is behind on patch releases. Supabase applies
these on a maintenance restart. Schedule one — but note first that **there is
no backup and no PITR on this project** (`backups: []`, `pitr_enabled: false`).
A maintenance restart is low risk, and it is also the one moment where the
absence of a backup would matter and could not be undone. Take a manual dump
before scheduling it.

### 12. Leaked-password protection and OTP expiry

Two Auth settings the advisor flags:

- **leaked-password protection is off.** Turning it on checks new passwords
  against HaveIBeenPwned. One toggle, no code.
- **OTP expiry exceeds the recommended window.** One setting.

Both are dashboard changes, both are safe, and neither needs a release.

### 13. Security headers

A pre-existing finding, unchanged by this work: the response headers served by
Netlify are incomplete. Tracked separately in the commercial launch package.

### 14. Local Claude configuration is Git-tracked

`.claude/settings.json` is now committed (deliberately — the deny rules are a
shared project control). Confirm nothing machine-local or credential-bearing
follows it in: `.mcp.json` is gitignored and must stay that way, and the
pre-push hook's `guard:mcp-readonly` is what enforces the read-only posture.

### 15. The deploy workflow resolves its toolchain as `latest`, unauthenticated

`.github/workflows/deploy-edge-function.yml` uses `supabase/setup-cli@v1` with
`version: latest`. Two problems, one of which already cost a deploy.

**It is a single point of failure outside our control.** On 2026-11-29 the
first `fetch-url-metadata` deploy attempt failed at that step with
`Failed to resolve latest Supabase CLI release: rate limit exceeded` — the
action queries the GitHub releases API unauthenticated and the quota was
exhausted. The deploy step was skipped, so nothing shipped and production was
untouched; it failed closed, which is the right direction. But it consumed a
production environment approval, and the retry needed another one, because
GitHub requires re-approval on a re-run of a gated job.

**`latest` also means the toolchain that touches production can change without
a review.** Every other input to that workflow is pinned: the function is
drawn from an allowlist, the SHA must be a full 40 characters and an ancestor
of `origin/main`, and the project ref must be typed out. The CLI that performs
the deploy is the one unpinned input, and it is the component with the
credential.

Fix: pin an exact version (`version: 2.101.0`, the version that performed the
v13 and v14 deploys), and pass `GITHUB_TOKEN` so the lookup is authenticated
if `latest` is ever wanted again. Low risk and small, but it is a change to the
gated deployment workflow, so it belongs in its own reviewable commit rather
than bundled into a release it would have blocked.

### 16. Unknown `decision_reviews` subject types

Rows whose subject type is not one of the known values. A data-quality
question in the decision ontology, not a security one; listed because it
surfaced in the same sweep. See `project_decision_reviews_point_at_ideas`.

---

## What is NOT in this backlog, and why

- **`organization_members_v`** is resolved, not deferred:
  `supabase/migrations/20261129140000_sec_organization_members_v_authoritative.sql`
  plus `supabase/tests/organization-members-view-tenant-isolation.sql` plus a
  reviewed, test-bearing exemption.
- **`fetch-url-metadata`** is fixed in the repository and **not yet deployed**.
  Until it is, production still serves the January build with no
  authentication. That is the one genuine open blocker and it is in the
  release sequence, not here.
- **The 95 trigger-returning definer functions** the advisor lint reports are
  not a backlog item at all. PostgreSQL refuses to execute a trigger function
  outside a trigger, so PostgREST cannot call them. `sec:posture` excludes
  them by return type, which is what takes the lint from 118 findings to the
  23 that are actually callable.
