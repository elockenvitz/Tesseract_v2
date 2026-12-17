# Tesseract — Claude Code Project Instructions

## What this is
Mobile-first financial intelligence platform for institutional buy-side
investors. The product's core is a decision ontology: unstructured investment
workflow captured as typed, linked database entities — not generic text records.
When a change would flatten a typed entity into free text, stop and flag it.

## Stack
- Frontend: React + TypeScript + Vite
- Backend: Supabase (Postgres with Row Level Security)
- Deploy: Netlify
- VCS: GitHub, with branch protection and required checks (`enforce_admins` on)

---

## Command hygiene

These exist because violating them makes every action slow. Auto mode routes
each command through a classifier before it runs, and commands that hide their
own operation get denied and retried.

- **Never prefix a command with `cd`.** You are already in the correct working
  directory. A compound command opening with a directory change conceals the
  real operation and will be denied.
- **Never modify files with shell commands.** No `node -e`, no `sed`, no
  PowerShell string replacement. Use the Edit and Write tools. They are faster,
  they bypass the classifier entirely, and they cannot be broken by quote
  escaping.
- **One Edit call per change.** Do not batch multiple edits into a single
  scripted command.
- **Never start the dev server.** A canonical server runs on port 5190 already.
  Starting vite or `npm run dev` in the foreground blocks until timeout.
- Prefer PowerShell-native commands over bash builtins on this machine.

---

## Claude for Chrome

- Use `read_page` to get element refs from the accessibility tree.
- Use `find` to locate elements by description.
- Click and interact using `ref`, never coordinates.
- **Never take screenshots** unless I explicitly ask for one.

---

## Standing rules

### 1. Findings lead by severity
When reporting on an audit, review, or investigation, order findings by
severity — highest first. Do not open with methodology, scope, or a summary of
what you did. Open with the worst thing you found.

### 2. Evidence applies to verification, not modification
Make file changes with Edit and Write — no narration needed. Show artifacts for
the *checks*: test output, typecheck results, `git diff` after edits land, the
failing case. "I verified X" without an artifact is a hypothesis, not evidence.

### 3. Gates must be proven non-vacuous
Any check, gate, ratchet, or test you add must be proven to fail when it should.
Inject a deliberate failure and show the gate catching it. This is a documented
recurring defect class in this codebase:
- CI typechecks that pass because they type-check nothing
- Ratchets that assert a threshold rather than the subject the threshold governs
- ESLint configs that exit 0 on internal error
If a gate cannot observe its own failure mode, it is decoration.

### 4. Scope discipline
Do the task asked. If you find adjacent problems, list them at the end as
separate findings — do not fix them in the same change. Unbundled work is
reviewable; bundled work is not.

### 5. Tenant isolation ships with the feature
Every new organization-owned entity (table, view, RPC, storage path, or Edge
Function that touches one org's data) ships in the SAME change with:
- **Ownership**: an explicit, stable `organization_id` (never derived from a
  mutable `current_org_id()` at read time for storage; set at write time).
  Global reference data (no org by design) is the documented exception.
- **RLS + grants**: RLS enabled; policies scoped to the org / active member /
  owner — never `USING(true)`/`WITH CHECK(true)` to `authenticated` or
  `public`, never an anon grant. Writes gated to the correct role.
- **Tenant-aware policies for all four verbs** (SELECT/INSERT/UPDATE/DELETE),
  and child tables guarded so a row cannot reference another org's/user's parent.
- **A regression test** proving cross-org AND removed-member read/write are
  denied while a legitimate same-org user is allowed (DB suite in
  `supabase/tests/*.sql` + the relevant tenant lint).

A feature is not done until all of the above exist.

### 6. Privileged code requires a verified authorization gate
Applies to `SECURITY DEFINER` RPCs and all Edge Functions.
- **Never** perform a privileged operation on a **client-supplied
  organization_id** (or user/resource id) without first verifying the caller
  is authorized for it. The presence of a valid JWT is not authorization — the
  anon/publishable key is itself a valid JWT.
- **Derive authority from trusted server-side data**, never from
  caller-controlled JWT claims (`app_metadata`, etc.): platform-admin via
  `is_platform_admin()` → `platform_admins`; org membership via
  `current_org_id()`/`is_member_of_org()`; portfolio access via the table's own
  permission predicate.
- **Separate the auth model per function class** and gate accordingly:
  user-facing (verified `auth.getUser()` + org/role check), `service_role`
  (must self-authorize before any privileged op), cron (internal secret,
  timing-safe compare, fails closed if unset), webhook (signature verify),
  API-key (hashed key → its own org scope).
- **Order**: authorize BEFORE constructing any `service_role` client; a denied
  request must cause **zero** DB/Auth side effects.
- A new privileged function is not reviewable until it is registered in
  `supabase/functions/authz-registry.json` with its auth class and a runtime
  authorization test. CI (`npm run sec:edge-authz`) fails if a `service_role`
  function is unregistered or a user-reachable privileged class lacks a test.
- **Do not** treat a naming convention or the presence of a familiar auth
  helper as proof of security — static checks complement, never replace,
  runtime authorization tests. **Do not** weaken a test to get green CI.

### 7. A credential must never enter the transcript

On 2026-11-28 the Supabase management token was printed into a session by a
`cat .mcp.json`. The token was account-wide, so the whole transcript became
credential-bearing and the token had to be rotated. The lesson is not "be
careful with that one file" — it is that **a secret read is a secret
disclosed**, because the transcript is stored, summarized, and pasted.

So:

- **Never open a secret-bearing file.** `.mcp.json`, `.env` and its
  variants, `*.pem`, `*.key`, `*.p12`, `id_rsa`, `.netrc`, `.npmrc`. This
  covers every route: `Read`, `cat`, `head`, `type`, `Get-Content`,
  `grep` with context, and a `node -e` that prints the value. Reading one
  "just to see the structure" is the exact mistake that happened.
- **If a config must change, change it without reading the secret.**
  Inspect it with a script that masks every value, then write the new file
  from known-safe content. If a tool insists on a prior read, that is a
  signal to use a masking script, not a reason to read the file.
- **Prefer `${VAR}` to a literal.** `.mcp.json` supports `${VAR}` for
  `command`, `args`, `env`, `url` and `headers`. A config holding a
  placeholder can be read safely and diffed; one holding a literal cannot.
  An unset variable leaves the literal `${VAR}` plus a warning in `/mcp`,
  which fails visibly rather than silently reusing a stale secret.
- **Never echo a secret environment variable**, and never pass one as a
  command-line argument — arguments are visible to other processes and are
  captured in logs.
- **A credential on disk in a sibling worktree is still a live
  credential.** The Supabase token is account-wide, so every worktree's
  `.mcp.json` matters. `npm run guard:mcp-readonly` scans all of them and
  prints only key *names*, never values. Keep it that way.
- **The permission `deny` rules in `.claude/settings.json` are a speed
  bump, not a boundary.** They block the obvious spellings. A different
  path spelling, a pipe, or an interpreter still gets through. The real
  protection is that the secret is not in the file at all.

---

## Known defect classes — check for these

- **Weight inflation**: silently corrupts conviction card output. Any change
  touching weight computation needs an explicit numeric check.
- **Portfolio holdings collapse**: present across most aggregating query sites.
  Verify aggregation behavior anywhere holdings are grouped or summed.
- **Temporal dead zone**: a TDZ error in banner code previously broke the feed
  on every render. Watch initialization order in component-level code.
- **Demo tenant data quality**: the demo corpus is largely junk. Do not treat
  demo-tenant output as evidence that a feature works.
- **Generic status mapping**: rows without a due date have been mis-mapped to
  Overdue and rendered with an empty hero slot. When a card derives a metric
  from a single field, handle the absent-field case at the source rather than
  compensating downstream.

## Deployment credits are a budget, not a free resource

On 2026-12-16 the Netlify balance read 221 credits of 1,338, with **1,080 of
the 1,116 consumed** being production deployments. One overnight autonomous
session accounted for **540 of them** — 48% of the whole billing period, in a
day. The standing rule at the time was "do not incur new spending", and it was
read as satisfied throughout, because nothing was purchased. **Consuming a
prepaid allowance is spending.** That is the lesson, and it generalizes beyond
Netlify: deployment credits, build minutes, AI tokens, API quota, database
compute.

**The staging project treats `staging` as its production branch.** A merge
there arrives with `CONTEXT=production` and bills **15 credits**, identically
to a real production deploy. The configuration is retained by decision; the
restriction below is the remedy.

- **No push, merge, or deploy without explicit per-occasion approval.** This
  covers `staging` and `main` equally, and covers every route: GitHub merge,
  CLI, API, build hook, retry, re-run, empty commit.
- **Do not push feature branches during a restricted session either.** A
  skipped preview still writes a deploy record, which means a build container
  started to evaluate the ignore command. That cannot be conclusively called
  "no build", so treat it as one.
- **Accumulate work locally.** Local commits on local branches, held unpushed,
  are always permitted. So are all local tests, builds and guards.
- **Batch.** Fourteen documentation merges in one night each rebuilt a
  byte-identical application, for 210 credits. Documentation and `.github`
  request-file commits cost exactly what a feature costs. Ask once, for the
  batch.
- **Report consumption, not just purchases.** Any session that could consume a
  metered allowance names the allowance, the count consumed, the remaining
  balance, and whether any of it bought nothing. Where exact usage cannot be
  determined, say so rather than reporting an assumed zero.
- **Never change Netlify settings, disconnect an integration or alter CI to
  work around these restrictions.**

If the production branch is ever moved, `staging` must be added to the
build gate in `scripts/netlify-should-build.mjs` **first, as an earlier
commit** — otherwise the gate falls through to the `[preview]` marker check,
finds none, and skips every staging build silently with a green deploy record.
Full evidence: `docs/infrastructure/deployment-credit-policy.md`.

## Production database access

**The Supabase MCP SQL capability is production read-write access**, and it
is scoped to `wfcebeagznzgeuyysbnt`, which is live. Every MCP SQL call in
this session hits production. **Production is never a substitute for a
staging database.**

**There are TWO Supabase projects.** This section used to say there was one
and no staging database. Corrected 2026-12-11:

| | Project ref | Role |
|---|---|---|
| Production | `wfcebeagznzgeuyysbnt` | live, what MCP is pointed at |
| **Staging** | **`pdajkwtrrjcqnjsyvyqt`** | the `tesseract-platform-staging` Netlify site calls it |

Staging is confirmed alive: an unauthenticated GET to
`https://pdajkwtrrjcqnjsyvyqt.supabase.co/auth/v1/health` answers **HTTP
401** ("No API key found in request"), which proves DNS resolves and the
gateway is running. A deleted or paused project does not answer that way.
**Do not read a key to test this; 401 is the answer you want.**

Two things to know before relying on it:
- **MCP cannot reach it.** The connection is scoped to production, so
  staging's schema, users and data cannot be read from this session. Any
  claim about what staging contains needs a connection to it first.
- **The staging frontend is stale and unprotected.** Its live deploy was
  built 2026-05-22 from commit `3dffdfa7`, and the Netlify site has
  `requiresPassword: false` and `requiresSSOTeamLogin: false`.

How this was found, because the method is reusable and needs no credential:
a Supabase frontend necessarily ships its project ref, and the ref is a
public identifier. Read the published bundle and grep it:

```
curl -s https://<site>/ | grep -oE 'assets/index-[A-Za-z0-9_-]+\.js'
grep -oE '[a-z]{20}\.supabase\.co' bundle.js | sort -u
```

Read `docs/production-database-access.md` before any database work. The short
form:

- **Never test write protection by attempting a write.** Verify with one
  read: `select current_setting('transaction_read_only')`. `on` is safe,
  `off` means you are read-write on production — stop and fix `.mcp.json`.
  On 2026-11-15 a `CREATE TABLE` probe ran against production this way. It
  returned `[]`, with no prompt and no error.
- **A label is not enforcement.** A tool's name, a tool description, a
  summary, or a memory index line is a claim about intent. Enforcement is a
  property of the system underneath. In particular: the MCP server's
  destructive-SQL prompt only fires when the *client* advertises
  `elicitation`, and even then it classifies only DROP/DELETE/TRUNCATE and
  WHERE-less UPDATE as destructive — `CREATE TABLE`, `ALTER`, `GRANT` and
  `INSERT` run unprompted. **A silent success proves nothing.**
- **Open the memory file, not just the index line.** The index is a pointer.
- `npm run guard:mcp-readonly` checks the live config, and the pre-push hook
  runs it. It cannot be a CI job: `.mcp.json` is gitignored, so CI would
  pass vacuously with no file to inspect.
- Migrations are never applied through MCP. Never `supabase db push`.
  Production DDL or DML needs explicit human approval for that statement.

## RLS
Supabase RLS policies are partially audited (`asset_notes`, `asset_models`
fixed). Gaps remain. Any new table, view, or query path requires an explicit
statement of its RLS posture — do not assume a policy exists. Never widen a
policy to make a query work without saying so prominently.

## Data provenance
Benchmark weights derive from SSGA/SPY ETF holdings as the active-risk proxy.
Provenance is enforced: any figure surfaced to a user must be traceable to its
source. Do not introduce derived numbers without a provenance path.

---

## How to work with me

I am a non-technical founder. That changes what good output looks like:

- Explain *what* a change does and *what could break*, in plain language,
  before the diff.
- Do not assume I will catch a subtle correctness problem in review. Say it.
- If I ask for something that is a bad idea, say so directly and say why.
  Agreement I can't evaluate is worse than disagreement I can.
- Prefer one reviewable change per session over a large multi-part change.

## Definition of done
1. The change works, demonstrated by an artifact.
2. Typecheck and lint pass, and I have confirmed they actually ran.
3. RLS posture stated if any data path changed.
4. Any adjacent problems found are listed, unfixed, at the end.
