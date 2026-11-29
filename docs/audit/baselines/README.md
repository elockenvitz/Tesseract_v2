# Security baselines

Two artifacts, deliberately separated. One is version controlled, one must
never be.

| | Raw schema snapshot | Sanitized inventory | CI policy subset |
|---|---|---|---|
| What | full `pg_dump --schema-only` of production | catalog metadata + hashes | tables + policies only |
| Where | `%USERPROFILE%\.tesseract\schema-baselines\` | `docs/audit/baselines/production-security-inventory.json` | `docs/audit/baselines/ci-policy-inventory.json` |
| Committed | **never** | not on `main` — see below | **yes**, by exception |
| Answers | *what exactly changed* | *did anything change* | *is any policy unconditional* |

The split exists because those two questions have different blast radii. A
drift check needs to know that policy *X* on table *Y* is no longer what it was.
It does not need the predicate, and a repository is the wrong place to publish
the complete expression of every tenant boundary in the product.

---

## The raw snapshot — local only

```powershell
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$out   = "$env:USERPROFILE\.tesseract\schema-baselines\prod-schema-$stamp.sql"

pg_dump $env:PROD_DB_URL --schema-only --schema=public --schema=storage `
  --no-owner --quote-all-identifiers -f $out
```

`--no-acl` is **not** passed, on purpose: grants are the substance of migration
`20260826100100`, and a dump without privileges cannot validate it.

**Scan it before you use it:**

```powershell
node scripts/audit/scan-dump-secrets.mjs $out
```

Exit 0 means no credential pattern matched. Exit 1 means review each finding
before going further — `assigned-secret` and `opaque-blob` are wide on purpose
and will produce false positives. The scanner never prints a matched value, so
its output is safe to paste into a ticket.

A schema dump *should* contain no credentials. It can anyway: function bodies,
column `DEFAULT`s and `COMMENT`s are all places a key has historically been
parked, and a schema dump copies them verbatim.

Restrict the folder once:

```powershell
icacls "$env:USERPROFILE\.tesseract\schema-baselines" /inheritance:r `
  /grant:r "$($env:USERNAME):(OI)(CI)F"
```

The repository root is `.gitignore`d against `*.sql` and `*.dump` so a dump
written there by accident cannot be committed. That is a backstop, not the
plan — write dumps to the path above.

---

## The sanitized inventory — generated, not on `main`

The inventory is a *production-specific* baseline: it enumerates every table,
policy, function and trigger the production database holds. Sanitized as it is
— no bodies, no predicates, no data — that is still a complete map of the
security surface, and it is not carried on `main`. Generate it when you need
it; keep the capture and its diffs with the audit that motivated them.

```bash
node scripts/audit/schema-baseline.mjs                      # production
node scripts/audit/schema-baseline.mjs --project-ref=<ref>  # another project
node scripts/audit/schema-baseline.mjs --summary            # counts only
```

Read-only: every statement is a `SELECT` and the runner refuses anything else.
Credentials resolve from `SUPABASE_ACCESS_TOKEN` / `SUPABASE_PROJECT_REF`, or
fall back to `.mcp.json` in the repository root — the same pattern
`scripts/apply-migrations-to-staging.mjs` already uses. `.mcp.json` is
gitignored; do not copy it into a worktree that lacks it, use the env vars.

### What it records

Per **table** — RLS enabled, RLS forced, policy count, and the privilege sets
held by `anon` and `authenticated`.

Per **policy** — table, name, command, roles, permissive flag, whether the
predicate is unconditionally `true`, a truncated SHA-256 of the `USING` and
`WITH CHECK` expressions, and (from `schema_version` 2) a **class** for each:
`UNCONDITIONAL`, `AUTH_ONLY`, `SCOPED`, `DENY`, `EMPTY` or `UNKNOWN`.

The class exists because a hash cannot answer the only question that matters —
*does this predicate constrain the caller?* — and `portfolio_team` shipped a
policy pair where one member was `portfolio_in_current_org(portfolio_id)` and
the other was `auth.uid() IS NOT NULL`. Neither is `true`, both hash to
something opaque, and together they were readable by every authenticated user.
`AUTH_ONLY` names that shape without disclosing any predicate: it says a policy
proves only that someone is logged in, and nothing about which columns, tables
or helpers it mentions. The predicate text is read in memory by
`scripts/audit/schema-baseline.mjs` and dropped before the file is written.

From `schema_version` 3 each policy also carries **two integers per side** —
`qual_branches` / `qual_open` and `check_branches` / `check_open`: how many
top-level `OR` branches the predicate has, and how many of those place no
condition on the caller.

Those exist because the class was not enough either.
`layout_collaborations.layout_collab_view_own` was three correctly scoped
branches OR-ed with `((user_id IS NULL) AND (team_id IS NULL) AND (org_node_id
IS NULL))`, which is how an org-wide share is recorded — so every one of those
rows was readable by `anon`, with no account. That branch is not `true`, proves
no session and names no tenancy helper, so its class was a truthful `UNKNOWN`,
and `UNKNOWN` produced no finding. `4 / 1` says "one of four branches asks
nothing about who is asking" and discloses nothing more; a count cannot be read
back into an expression.

Per **role** (also from `schema_version` 3) — name, can-login, bypass-RLS, and
whether an API caller can assume it. `tesseract_audience_writer` holds six
unconditional write policies and is NOLOGIN with no members but `postgres`, so
suppressing them is correct — and suppressing them by NAME would not be, since
one `GRANT` makes all six live. The fact is captured so the suppression expires
with it.

Per **function** — name, identity arguments, owner, `SECURITY DEFINER`,
whether `search_path` is pinned, volatility, `EXECUTE` for `anon` and
`authenticated`, and a hash of the definition.

Per **trigger** — schema, table, name, function, enabled flag, hash of the
definition. Plus storage buckets and aggregate counts.

### What it does not record

No function bodies. No policy expressions. No column defaults. No application
data of any kind. The hashes make change visible; the local snapshot explains
it.

---

## The CI policy subset — committed, by exception

```bash
node scripts/audit/schema-baseline.mjs --ci-minimal
```

The rule above is that no inventory is carried on `main`. This is the one
exception, approved 2026-10-09, and it exists because
`scripts/unconditional-policy-guard.mjs` is worthless if it only ever runs on
one laptop. The guard was written to catch exactly the `decision_reviews`
`USING (true)` finding and would have — except nothing ran it, because the only
entry point was a script whose sibling needs a service-role key. The guard
itself needs no credentials; it needs an input it can read in a pull request.

It carries strictly less than the full inventory:

| | Full | CI subset |
|---|---|---|
| tables: name, RLS flags, `anon`/`authenticated` privileges | ✓ | ✓ |
| policies: table, name, command, roles, permissive, unconditional, two predicate classes, per-side branch / caller-free-branch counts | ✓ | ✓ |
| roles: name, can-login, bypass-RLS, API-reachable | ✓ | ✓ |
| policy predicate hashes | ✓ | — |
| function map: name, owner, `SECURITY DEFINER`, `search_path` pinned, `anon` EXECUTE, body hash | ✓ | — |
| trigger map | ✓ | — |
| storage buckets | ✓ | — |
| server version, project-ref prefix | ✓ | — |

The function map is the most sensitive omission and the reason this is a
separate file: 281 of 371 production functions are `SECURITY DEFINER` and 128
of those do not pin `search_path`. That is a target list, and it is not what
the guard reads.

**It is still a policy map.** It is committed deliberately, under a name no
one can confuse with a full capture, and `.gitignore` negates exactly that one
filename so the exception cannot widen by accident.

Refresh it after any migration that changes a policy, a grant or RLS state —
and *after* deployment, not before: the guard's `KNOWN_UNRESOLVED` ratchet is
checked against this file, so removing an entry before the fix is live makes
the guard fail, correctly.

### Reading a diff

A changed `body_hash` on a function, or a changed `qual_hash` on a policy, is
the signal. Open the current local snapshot and the previous one to see what
moved. `captured_at` is the only field expected to change on every run.

---

## Why this exists

`docs/audit/platform-readiness-2026-08.md` §P0-5 found that the repository
describes roughly half the production schema, so a code reviewer cannot see the
policy their change depends on and CI cannot detect a policy edited in the
dashboard. An inventory does not fix the drift, but it makes drift *visible*,
which is the precondition for fixing it.

Regenerate after any migration that touches policies, grants or functions, and
diff it against the previous capture before you call the migration done.

---

## `security-posture-capture.json` — the second committed file

Added 2026-11-29. Written by `scripts/capture-security-posture.mjs`, read by
`scripts/security-posture-guard.mjs` (`npm run sec:posture`), and **committed**,
for the same reason `ci-policy-inventory.json` is: a gate that needs production
credentials runs nowhere, and a gate that reads only the repository cannot see
production. It is refreshed in `ci.yml`'s `policy-guard` job when the token is
available, so a snapshot cannot age quietly; past `maxCaptureAgeDays` the guard
reports UNVERIFIED rather than PASS.

It answers three questions no file in this repository could:

| subject | the fact | why the repo cannot know it |
| --- | --- | --- |
| Edge Functions | `verify_jwt`, version, `updated_at`, ci/cli provenance | deployment configuration, not source |
| views in `public` | `security_invoker`, owner, anon/authenticated SELECT | `security_invoker` appears in 0 of 371 migrations; the `*_v` views were created in the dashboard |
| definer functions | the NAMES `anon` may execute, split by return type | `ALTER DEFAULT PRIVILEGES` grants to `anon` after the fact, so no migration mentions it |

It is deliberately narrower than the full inventory this directory's ignore
rule exists to keep off main: no function bodies, no view definitions, no
policy expressions, no column lists, no storage map, no row counts. The
reviewed exceptions that accompany it are hand-written and live in
`docs/security/security-posture-exemptions.json`, outside this directory, so
the ignore negation covers the generated file only.

**It does not compare `ezbr_sha256` with any hash of the source.** The field is
the platform's hash of the BUILT BUNDLE; esm.sh resolves dependency ranges at
bundle time, so it is not reproducible from the repository and a comparison
would pass or fail for reasons unrelated to the source. Provenance comes from
`entrypoint_path` (where the build was made) and from commit time versus deploy
time (whether a committed change is running), both of which are honest signals
and neither of which is an attestation.
