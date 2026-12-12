# Rebuilding staging from production's schema

**Audience: you, in your own terminal.** I cannot run any of this. The
credentials never reach me, and that is the point.

Companion to `docs/ops/staging-reconciliation-2026-12-12.md`, which is the
measurement that justifies a rebuild. This file is the procedure.

---

## The short version

Seven commands. Each one prints what it found, stops on anything it does not
like, and records a marker so the next one cannot run out of order.

```powershell
cd C:\dev\_wt-staging-recon\scripts\staging

# Paste these two lines once, in your own terminal. See "Credentials" below.
$env:TQ_PROD_DB_URL    = '<production session-pooler URI>'
$env:TQ_STAGING_DB_URL = '<staging session-pooler URI>'

.\Restore-StagingFromProduction.ps1 -Step 1   # verify identity        read-only
.\Restore-StagingFromProduction.ps1 -Step 2   # back up staging        read-only on prod
.\Restore-StagingFromProduction.ps1 -Step 3   # export prod schema     read-only on prod
.\Restore-StagingFromProduction.ps1 -Step 4   # review                 read-only
.\Restore-StagingFromProduction.ps1 -Step 4 -IAcceptTheReview
.\Restore-StagingFromProduction.ps1 -Step 5 -AllowPopulated   # DESTRUCTIVE (staging), resumable
.\Restore-StagingFromProduction.ps1 -Step 6   # prove parity           read-only
.\Restore-StagingFromProduction.ps1 -Step 7   # staging-only migrations
```

Expect roughly 15 minutes, most of it in steps 3 and 5.

Stop and send me the output if any step prints `ABORT` or `FAIL`. Every
refusal in this procedure is deliberate, and I would rather read the message
than guess.

---

## Credentials

Get both connection strings from
**Dashboard > Project Settings > Database > Connection string > URI**, with
**Session pooler** selected.

Three things matter:

- **Session pooler, port 5432.** Not 6543. Port 6543 is transaction mode and
  cannot run the DDL this procedure is made of. Not the direct host either:
  `db.<ref>.supabase.co` resolves to IPv6 only, which this machine cannot
  reach.
- **Paste them in your own terminal**, as the two lines above. Not into a
  file, not into a chat message, not as an argument to anything. The script
  reads them from the environment and hands them to `psql` and `pg_dump`
  through `PGPASSWORD` in the child process, so the password never appears in
  a command line, in your shell history, or in any log.
- **Close the terminal when you are done**, or run
  `Remove-Item Env:TQ_PROD_DB_URL, Env:TQ_STAGING_DB_URL`.

The projects are `wfcebeagznzgeuyysbnt` (production) and
`pdajkwtrrjcqnjsyvyqt` (staging). Those refs are hardcoded in the script; a
connection string that names anything else is refused.

---

## What each step does, and what to look at

### Step 1 -- verify identity

Reads both databases and refuses unless the source really is production and
the target really is staging. It does not take the connection string's word
for it. Production carries a migration ledger, 149 assets, 51,740 price rows
and a `market_data_cache` table; staging has no ledger, 10 assets and no
price rows. The script checks those numbers, and the destructive step later
re-checks them.

**Look for:** two lines reading `source IS production` and
`target IS staging`, each saying "confirmed by contents as well as by ref".

### Step 2 -- back up staging

Writes four artifacts into `%USERPROFILE%\tesseract-staging-restore`:

- `...-public.dump` — a **custom-format archive** of schema *and* data. This
  is the restorable one.
- `...-public-schema.sql` — a readable text copy of the schema. Not the
  restore path; it is what you diff when you want to know what staging looked
  like, because `git diff` cannot read a custom-format archive.
- `...-public.toc.use.txt` — the archive's table of contents with
  `CREATE SCHEMA public` commented out. **Required** by the restore commands.
- `...-auth-triggers.sql` — the `auth.users` trigger definitions.

Scoped to `public` on purpose, because `public` is the only schema step 5
destroys. Your staging auth user, and everything in `auth`, `storage`,
`cron` and `vault`, is untouched throughout.

**Look for:** `archive TOC: N entries, TABLE DATA for X of X live table(s)`
(the two numbers must be equal), `every block decompresses`, and
`captured 2 auth.users trigger definition(s)`. The restore commands are
written into `02-backup.ok` in that same directory.

#### Why this step was rewritten on 2026-12-12

The first version died at line 216 of a 2 MB dump with
`pg_dump: warning: there are circular foreign-key constraints` and
`FullyQualifiedErrorId: NativeCommandError`, on a pg_dump that had **exited
0**. Three separate defects, each fixed and each now covered by a test:

1. **A warning was being treated as a fatal error.** `& exe @args 2>&1` turns
   every stderr line into a PowerShell ErrorRecord, and under
   `$ErrorActionPreference = 'Stop'` the first one is a terminating
   `NativeCommandError`. Redirecting to a file is *not* sufficient on its own
   — the harness proves `Stop` + `2> file` still dies. The fix is
   `Continue` + `2> file`, with the **exit code** deciding success and stderr
   only explaining it. Unrecognised warnings are still printed in yellow.

2. **The dump was being corrupted in flight.** Output was piped through
   `Out-File -Encoding utf8`, which in PowerShell 5.1 prepends a UTF-8 BOM
   (psql fails on the first statement of a BOM-prefixed file), rewrites every
   newline, and — because stderr had been merged in — **interleaved pg_dump's
   warning text into the .sql file**. Every tool now writes its own output with
   `-f` or `-o`; no payload byte passes through PowerShell. This defect also
   affected step 3's production schema export.

3. **The data backup would not have restored.** The circular-FK warning is
   pg_dump telling you there is no order in which plain `--data-only`
   statements satisfy every foreign key — true of this schema. The usual
   answer, `--disable-triggers`, needs superuser, and the Supabase pooler role
   is not one. A custom-format archive sidesteps it: `pg_restore` puts FOREIGN
   KEY constraints in the **post-data** section, so restoring
   `pre-data → data → post-data` loads every row while no FK exists, then adds
   them once.

The warning no longer appears at all, and that is the point rather than a
cover-up: it is specific to `--data-only`, which this step no longer uses.

**Completeness is now verified by reading the artifact back,** not by trusting
the exit code: the TOC must parse, it must hold a `TABLE DATA` entry for every
live table in `public` (a shortfall means a table was skipped — the failure a
byte count cannot see), and every data block must decompress.

### Step 3 -- export production, structure only

`pg_dump --schema-only --schema=public`, keeping owners and privileges
because the grants *are* the security model being reproduced. Plus **four**
sidecars for the things that live outside `public` and would otherwise be
lost. They are four, and not one, because they need different orderings and
different privileges:

| File | When it applies | Why separate |
|---|---|---|
| `prod-role.sql` | **before** the schema | the dump assigns ownership of two public functions to `tesseract_audience_writer` |
| `prod-auth-triggers.sql` | **after** the schema | the two `auth.users` triggers call functions that live in `public` |
| `prod-storage-buckets.sql` | after, own transaction | `postgres` *has* INSERT on `storage.buckets` |
| `prod-storage-policies.sql` | last, non-fatal | `CREATE POLICY` needs ownership of `storage.objects`, which `postgres` does not have |

The step also **strips statements `postgres` cannot execute**, and says how
many:

- `CREATE SCHEMA public` / `ALTER SCHEMA public OWNER TO` -- step 5 keeps the
  existing schema, so these would fail.
- `ALTER DEFAULT PRIVILEGES FOR ROLE <r>` where `r` is not `postgres`.
  Production's `public` carries six default-ACL sets, three granted by
  `postgres` and **twelve statements' worth granted by `supabase_admin`**.
  `postgres` is not a member of `supabase_admin`
  (`pg_has_role('postgres','supabase_admin','MEMBER')` = false), so those
  twelve would abort the restore with `permission denied to change default
  privileges`. Staging's own platform defaults are already in place and step
  5a preserves them, so stripping loses nothing. The `postgres`-granted ones
  are kept.

Then the two assertions that turn "schema only" from a claim into a fact:

- **0 `COPY`, 0 `INSERT`.** If the export contained a single data statement,
  this step aborts and nothing is applied.
- **No credential shape** in any artifact: JWT, `sb_secret_`, `sbp_`,
  `sk-ant-`, PEM, or a postgres URI with a password in it.

The storage generator **refuses to run at all** if production ever has a
public bucket, and writes `public = false` literally rather than copying the
value. Staging is publicly reachable on Netlify; a public bucket there would
be a public bucket.

**Look for:** `0 COPY, 0 INSERT -- structure only`, a `no credential shape
found` line for each of the files, `stripped 2 schema-level statement(s)`
and `stripped 12 ALTER DEFAULT PRIVILEGES statement(s)`.

**Step 3 is read-only on production and does not touch the step 2 backup.**
Re-running it is safe, and is how you pick up the four sidecars if you have
an older two-sidecar export.

### Step 4 -- review

Prints, and applies nothing:

- how many tables, policies, functions, triggers, indexes and grants the
  export will create
- **production's default privileges on `public`** -- the inherited ACLs that
  decide what future objects are born with. Read this table. `anon=X` on
  objtype `f` means every function created in `public` afterwards is
  EXECUTE-able by the anon role. That is a production property today, and
  this procedure reproduces it rather than quietly diverging, because staging
  stops predicting production the moment it differs. Tightening it is a
  production decision and a separate change.
- whether anything in the database can reach outside it:
  `functions_calling_http` and `foreign_servers` must both read **0**. They
  did on 2026-12-12. With both at zero, no restored object can make an
  outbound call.
- the buckets that will be created, each with `public=false`
- current parity, for comparison with step 6
- **what is not copied:** table data, auth users, storage files, vault and
  function secrets, cron jobs, Edge Functions

Re-run with `-IAcceptTheReview` to record acceptance. Step 5 refuses without
it.

### Step 5 -- reset and restore (the destructive one)

Seven parts, in this order, and the order is the whole point:

| | What | Transaction |
|---|---|---|
| 5a | empty `public`, in batches; the schema itself is kept | commits every 20 objects |
| 5b | the custom role, with its production grants plus one temporary grant | single |
| 5c | restore production's `public` | not wrapped |
| 5d | revoke the temporary grant and **prove** the role matches production | single |
| 5e | the `auth.users` triggers | single |
| 5f | storage buckets | single, non-fatal |
| 5g | `storage.objects` policies | non-fatal, **expected to be refused** |

#### Why this step was rewritten on 2026-12-12 (fourth time)

The third attempt got past 5a and 5b and died inside the schema restore:

```
prod-public-schema.sql:18211: ERROR: permission denied for schema public
```

Line 18211 is

```sql
ALTER FUNCTION public.set_contribution_audience(...) OWNER TO tesseract_audience_writer;
```

**PostgreSQL requires the NEW OWNER of an object to hold `CREATE` on that
object's schema.** The role had just been created bare, so it held nothing.

Measured on production: the role has `USAGE` on `public` (**true**) and
`CREATE` on `public` (**false**). It owns those two functions anyway, because
there the ownership was assigned by a superuser, and a superuser bypasses the
check. Supabase's `postgres` is not a superuser, so it cannot.

**The ownership is not cosmetic and must not be stripped.** Both functions are
`SECURITY DEFINER`, so they execute *as their owner*. That role is `NOLOGIN`,
`NOINHERIT`, `NOBYPASSRLS` and holds exactly nine narrow grants, so those two
functions run with that confined authority and nothing more. Deleting the
`OWNER TO` lines to make the restore succeed would leave them owned by
`postgres`, running with `postgres` authority. That is a privilege escalation
dressed up as a fix.

So instead:

- `export-role.sql` grants the role the `USAGE` it genuinely has on production
  (production's `public` carries `=U/pg_database_owner`, a `USAGE` grant to
  PUBLIC; staging's `public` is owned by `postgres` and has no PUBLIC grant, so
  the same privilege has to be named explicitly), and grants `CREATE`
  **temporarily**.
- `export-role-finalize.sql` runs as **5d** and revokes it, then asserts the
  end state against values read from production: `CREATE` false, `USAGE` true,
  the role owning exactly the routines production gives it, attributes
  unchanged. A revoke tacked onto the end of a 66,000-line restore file would
  be skipped by any failure above it, silently; as its own step under
  `ON_ERROR_STOP` it cannot report success while the privilege is still held.

#### The generalized fix: the step 4 OWNER TO preflight

Fixing one role would only have exposed the next one. The requirement is not
special to `tesseract_audience_writer` -- **every** distinct `OWNER TO` target
in the export has to satisfy it. So step 4 now enumerates them all and checks
each against staging before anything destructive runs:

```
  ok   postgres                       796 statement(s), has CREATE on public
  --   tesseract_audience_writer        2 statement(s), no CREATE -- covered by
                                          the role sidecar's temporary grant,
                                          reverted in 5d
```

An owner that lacks `CREATE` and is not covered stops step 4, naming the role
and the number of statements that would have failed. The suite proves this gate
fails when it should by removing the temporary grant and confirming step 4
refuses.

**It counts only executable statements.** Its first version scanned every line
and refused with

```
FAIL pg_database_owner  1 statement(s), no CREATE on public and no temporary grant
```

which was a false positive: the only such statement is `ALTER SCHEMA public
OWNER TO pg_database_owner`, and step 3's own filter had already commented it
out on line 29. A gate that reads its own strip comments as live SQL blocks a
correct restore. So the scan now skips comment lines, tracks dollar-quoted
function bodies (the export has 431 of them), and requires the statement to
start at column 0 where `pg_dump` puts its own. On the real export that leaves
exactly two owners, `postgres` (796) and `tesseract_audience_writer` (2), with
one mention reported as ignored.

`pg_database_owner` also gets its own branch, because it is a **predefined
role**: `NOLOGIN`, membership implicit for whoever owns the database, and it
cannot be granted anything. Measured on staging: `CREATE` false, `USAGE` false,
`rolcanlogin` false, while `postgres` is an implicit member and owns `public`
outright. So a live statement assigning ownership to it has to be stripped, not
granted around, and the message says that instead of pointing at
`export-role.sql`.

#### The full audit of the production export

Every statement class in the 66,000-line export was enumerated and checked
against staging's measured permissions, rather than fixing failures one at a
time:

| Statement class | Count | Requirement | Status on staging |
|---|---|---|---|
| `ALTER TABLE ONLY` (incl. 126 FKs to `auth.users`) | 1,293 | `REFERENCES` on `auth.users` | **true** |
| `GRANT`/`REVOKE ON FUNCTION`/`TABLE` | 2,081 | ownership of the object | owned by the restoring role |
| `CREATE POLICY` | 961 | ownership of the table | owned by the restoring role |
| `CREATE INDEX` / `TABLE` / `FUNCTION` / `TYPE` / `VIEW` | 1,653 | `CREATE` on `public` | **true** |
| `ALTER FUNCTION ... OWNER TO postgres` | 796 | membership in `postgres` | is `postgres` |
| `ALTER ... OWNER TO tesseract_audience_writer` | 2 | new owner needs `CREATE` on `public` | **false** -- temporary grant, reverted in 5d |
| `ALTER DEFAULT PRIVILEGES FOR ROLE postgres` | 10 | membership in the grantor | **true** |
| `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin` | 12 | membership in the grantor | **false** -- stripped in step 3 |
| `CREATE SCHEMA public` / `ALTER SCHEMA public OWNER TO pg_database_owner` | 2 | n/a | stripped; 5a keeps the schema |
| `COMMENT ON SCHEMA public` / `GRANT USAGE ON SCHEMA` | 5 | ownership of the schema | `postgres` owns `public` on staging |
| column default calling `extensions.gen_random_bytes` | 1 | `USAGE` + `EXECUTE` | **true** |
| `CREATE POLICY` on `storage.objects` (separate file) | 23 | ownership of `storage.objects` | **false** -- 5g, non-fatal |

`vault.*` and `storage.*` appear only inside function bodies, and the dump sets
`check_function_bodies = false`, so they are not resolved at restore time.

Which `FOR ROLE` statements get stripped is no longer decided by the hardcoded
name `postgres`. Step 3 asks staging directly which grantors the restoring role
can `SET ROLE` to, and strips only the rest -- so the filter is correct whatever
the roles are called.

#### A note on what was deliberately NOT changed

Staging's `public` is owned by `postgres`; production's is owned by
`pg_database_owner` and carries a `USAGE` grant to PUBLIC that staging lacks.
Reproducing that would mean changing the owner of the schema the reset
deliberately preserves, and staging having *fewer* PUBLIC grants is tighter,
not looser. It is left as it is and reported, rather than changed quietly.

#### Why this step was rewritten on 2026-12-12 (third time)

The second attempt got through 5a -- all 286 tables removed across 38
commits, `public` empty, all three default-privilege entries preserved -- and
then died immediately:

```
prod-sidecar.sql:11: ERROR: function handle_new_user() does not exist
```

One file carried both the custom role and the `auth.users` triggers, and
those two have **opposite** ordering requirements:

- the **role** must exist *before* the schema, because the dump assigns
  ownership of two public functions to it
- the **triggers** can only exist *after* the schema, because they execute
  `public.handle_new_user()` and `public.deactivate_user_coverage()`

A single file cannot satisfy both. It ran before the schema, so the triggers
failed -- and because it ran with `--single-transaction`, the role creation
rolled back with them. The operator's report that the role had been created
did not match the live state: a read-only check showed
`tesseract_audience_writer` **absent**.

That report also showed `auth.users` carrying **0** custom triggers where it
had carried 2. That is 5a working as designed: the triggers depend on public
functions, so `DROP ... CASCADE` took them. It is also why they have to be
recreated, and why `prod-auth-triggers.sql` now checks that its functions
exist before it attempts a trigger -- a wrong order now fails naming the
cause instead of saying `function does not exist`.

Two further defects of the same class were found by auditing the rest of the
sequence *before* a retry, and both would have hit:

1. **`ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin`** -- twelve
   statements in the production export that `postgres` cannot execute. 5c
   would have aborted on them. Now stripped in step 3, and reported.
2. **`CREATE POLICY` on `storage.objects`** -- needs ownership that
   `postgres` does not have, so it was always going to be refused. It is now
   its own file, applied last and non-fatally, so the seven buckets land
   either way. Step 6 treats `storage_policies` and `defacl_anon_fn` as
   fields staging may hold **tighter** than production without that being a
   parity failure; a **wider** value still fails.

There is no `DROP TRIGGER` anywhere in the trigger sidecar. `postgres` has
the TRIGGER privilege on `auth.users` but does not own it, so a `DROP` would
have been refused on the second run. Each trigger is created only if absent,
which is what makes step 5 re-runnable.

#### Why this step was rewritten on 2026-12-12 (second time)

The first attempt died on the 205th table:

```
ERROR: out of shared memory
HINT:  You might need to increase "max_locks_per_transaction".
CONTEXT: SQL statement "drop table if exists public.list_tags cascade"
```

`DROP TABLE ... CASCADE` takes a lock on the table and on every dependent
object (indexes, constraints, policies, the toast table, owned sequences), and
a lock is held until its transaction ends. The reset wrapped all 286 tables in
one `begin; ... commit;`, so it asked for thousands of simultaneous locks. The
shared lock table is sized at
`max_locks_per_transaction * (max_connections + max_prepared_transactions)` and
is shared with every other session on the instance. Raising it needs a server
configuration change and a restart.

**Nothing was lost.** The whole drop ran inside one `DO` block, which is a
single statement, so Postgres rolled all of it back. Verified by read-only
query immediately afterwards: 286 tables, 3,405 columns, 897 policies, 349
functions, 9 views, 53 types, 3 default-ACL entries, `list_tags` present, 10
assets, 3 organizations, 1 auth user, 2 `auth.users` triggers -- every number
identical to the pre-reset baseline.

The fix is **not** a bigger lock table. The transaction did not need to be that
large. Drops now commit every `-ResetBatch` objects (default 20), so locks are
released as it goes and peak usage stays flat no matter how many objects there
are.

What that gives up is atomicity. It is paid for with **resumability**: the
reset is idempotent, tolerates a partially emptied schema, and finishes the job
when re-run. A partially reset staging database is not damaged -- it is one
that needs the same command again. Two details make that true rather than
hopeful:

- the identity guard reads the **migration ledger**, which lives outside
  `public` and so survives a partial reset; it is checked with `to_regclass`
  first, because a relation name is resolved at parse time and a direct count
  against a dropped table is a syntax error, not a zero;
- a second run on an already-empty schema prints
  `This is a RESUMED or repeated run` and exits 0.

**The restore had the same exposure, and worse.** Step 5c creates roughly 305
tables, 1,316 indexes, 961 policies and 431 functions, and `CREATE` holds locks
until commit exactly as `DROP` does. It was wrapped in `--single-transaction`,
which would have asked the same too-low ceiling for even more slots than the
reset did. That wrapper is gone. The guarantee it provided is replaced by
re-runnability, and **step 6 is what establishes the result** -- a fingerprint
over every column and every policy. A transaction boundary never established
that.

This was confirmed accidentally and usefully: with the test cluster's lock
ceiling lowered to reproduce the failure, the harness's own fixture builder
hit `out of shared memory` while *creating* 310 tables in one transaction.
The create side needed the fix as much as the drop side.

Both arms are now tested, against a cluster deliberately configured with
~100 lock slots:

```
  ok   ONE transaction exhausts the lock table, and rolls everything back
         exit=3 tables 120 -> 120  (rollback left them all in place)
  ok   the shipped batched reset empties the SAME schema that defeated one transaction
         exit=0 tables 120 -> 0
  ok   the reset is idempotent: a second run exits 0 and says it is a repeat
  ok   on an EMPTY public the ledger refusal still fires, allow_populated notwithstanding
```

The first line is the one that matters. If it ever stops failing, the second
line has stopped being evidence.

If `out of shared memory` recurs anyway -- the instance is shared, so a busy
moment leaves less headroom -- lower the batch:

```powershell
.\Restore-StagingFromProduction.ps1 -Step 5 -AllowPopulated -ResetBatch 5
```

Re-verifies the target from its contents first, because the environment
variable could have changed since step 1. Then, in four parts:

1. **empties `public`** -- drops its contents, never the schema itself,
   committing every 20 objects. Dropping the schema would destroy its
   `pg_default_acl` rows, and half of those were granted by `supabase_admin`,
   which `postgres` is not a member of and therefore cannot recreate. Objects
   belonging to an extension are skipped and reported.
2. the custom role and the `auth.users` triggers, before the schema, because
   the dump assigns function ownership to that role
3. **production's schema**. Not in a single transaction, for the lock reason
   above; a failure here is recovered by re-running step 5
4. buckets and storage policies, in a *separate* transaction, so a refusal
   there cannot roll back a correct 305-table restore

Pass `-AllowPopulated` because staging currently holds seeded rows. It
relaxes the row-count refusals only. It cannot get past the migration-ledger
check, which is the check that identifies production, and there is no flag
that can.

### Step 5-ACL -- reconcile object privileges (`-Step 5 -ReconcileAcl`)

```
.\Restore-StagingFromProduction.ps1 -Step 5 -ReconcileAcl
```

Nothing is dropped and nothing is restored. The switch short-circuits before
5a: it generates a reconciliation from production read-only, applies it to
staging, and verifies the result figure by figure.

#### Why this step exists: what a dump cannot express

Step 5 completed cleanly -- all 22 storage policies, the custom role at
production's exact privileges -- and step 6 still refused:

```
FAIL anon_definer   prod=118 staging=332
```

332 is every `SECURITY DEFINER` function there is. Measured on both projects:

|                                       | production | staging |
| ------------------------------------- | ---------- | ------- |
| definer functions `anon` can EXECUTE  | 118        | **332** |
| tables with `anon` in the ACL         | 182        | **305** |
| invoker functions `anon` can EXECUTE  | 88         | 99      |

A staging table's ACL read

```
{postgres=arwdDxtm/postgres,anon=arwd/postgres,authenticated=arwd/postgres,service_role=arwdDxtm/postgres}
```

which is staging's `pg_default_acl` for tables, verbatim. Two defaults
disagree, and the gap between them is invisible in a dump:

* `CREATE` applies the **destination's** `pg_default_acl`. Staging's -- the
  three entries 5a deliberately preserved -- grants `anon` `arwd` on new
  tables and `EXECUTE` on new functions. Production's postgres-granted set
  for tables has no `anon` at all.
* `pg_dump` writes each object's ACL as a delta from the **built-in** default
  (owner-only for a table, `EXECUTE TO PUBLIC` for a function), not from the
  destination's `pg_default_acl`. So it emits `REVOKE ALL ... FROM PUBLIC`
  and the grants production holds, and it never revokes `anon`, because on
  production `anon` is simply not in those ACLs. There is nothing to express.

Production reached 118 because later migrations explicitly revoked `anon` from
214 definer functions. That act leaves no trace in a dump -- only its result
does, expressed against the wrong baseline. So the grants staging's defaults
added at CREATE time were never taken away.

The same mechanism gave all 305 tables `anon` INSERT/SELECT/UPDATE/DELETE
where production grants them on 182. RLS still applies, but a table-level
grant plus one permissive policy is a real difference in reachable surface,
and **the parity check never measured it** -- `anon_definer` caught the
function half by luck of what it happened to count.

#### What it does

`scripts/staging/export-acl-reconcile.sql` runs read-only against production
and emits, per object, a revoke from every grantee production uses followed by
production's own grants for that object. It is a replay, not a tightening:
where production is more permissive than staging, it **grants**.

Grantees production uses, verified complete: `PUBLIC`, `anon`,
`authenticated`, `postgres`, `service_role`, `tesseract_audience_writer`. No
ACL entry anywhere carries a grant option. Object kinds are identical on both
projects -- 305 tables, 9 views, 431 functions, no sequences, no procedures,
no aggregates -- so 745 objects are covered with no exotic cases left.

Section 3 then replays production's own `pg_default_acl` onto staging, so the
next object created there does not reacquire the divergence. It changes the
three entries' **contents**, never their count, so the reset script's
default-privilege assertion still holds.

There is no transaction wrapper. `GRANT` holds a lock per object to commit, and
745 objects in one transaction is the shape that exhausted this instance's
shared lock table on 2026-12-12. Every statement is idempotent -- replaying an
ACL converges -- so a partial application is a state to re-run from.

#### What it refuses to do

It does not revoke `anon` broadly. Production genuinely lets `anon` execute
118 definer functions and reach 182 tables, and the application depends on
that. It does not weaken the parity check: `anon_definer` stays a hard field,
compared strictly, in neither exemption list.

#### Proof the step is not decoration

Three checks in `npm run test:restore-guards`, all against a disposable
cluster reshaped to the live projects' permission model:

* The divergence is **injected the way it really arose** -- the target's
  restoring role gets a default ACL granting `anon` on tables, the source's
  does not, and the source revokes `anon` from one definer function through
  `PUBLIC` as well as directly, which is precisely the act a dump cannot
  record.
* `step 6 CATCHES the default-ACL divergence a dump cannot express` --
  step 6 must **fail**, naming `anon_definer`, before the fix. Measured
  `source 1/0, target 2/313`.
* `the ACL reconciliation converges on production, granting as well as
  revoking` -- the target goes `2/313` to `1/0`, and a privilege production
  grants `authenticated`, deliberately revoked on the target first, comes
  **back**: source 2, target broken to 0, restored to 2. Without that second
  half the step could be a blanket revoke and still pass.
* `the reconciliation is idempotent` -- a second pass changes nothing.

44/44 guard checks pass.

### Step 6 -- prove parity

Runs the same fingerprint query against both projects and compares it field
by field. The fingerprint is an MD5 over every table, column, type and
nullability, and a second one over every policy's table, name, command, roles
and expressions -- because equal *counts* can hide a column that moved or a
tenant rule that changed, and counts are what made staging look merely stale
for months.

Also re-checks security on staging: zero rows in `public` (no production data
crossed over), zero public buckets, zero functions able to make an HTTP call,
zero cron jobs, RLS on every table.

`ledger_table` is expected to differ until step 7. Everything else must
match, and this step exits 1 if it does not.

**Look for:** `PARITY PROVEN`.

### Step 7 -- the staging-only migrations

Creates `supabase_migrations.schema_migrations` and seeds it with
production's 830 version strings, so the CLI does not later try to replay
them. Then applies the six migrations the release candidate needs and
production has not had applied, one file per transaction, in version order:

| Migration | What it adds |
|---|---|
| `20261210120000_calendar_oauth_state` | the `calendar_oauth_states` table |
| `20261211170000_accepted_trade_price_provenance` | `accepted_trades.price_basis` |
| `20261211190000_verified_unapplied_actions_batch` | the batch RPC |
| `20261211210000_holdings_snapshot_totals_derived` | the two snapshot-total functions |
| `20261212000000_corporate_action_consideration` | `cash_per_share`, `successor_security_id` |
| `20261212001000_roku_avb_identity_and_events` | **data**: issuer, security and corporate-action rows |

The last one inserts rows. On staging that is a free rehearsal of the
production apply. It restates no holding and leaves `processing_status` at
`pending`.

Then it confirms each migration's object **exists**, rather than trusting the
ledger row it just wrote. A ledger row is a claim; an object is the fact.
Production's own ledger disagrees with the repository by hundreds of rows,
which is why this distinction is enforced here.

---

## Two things only you can do

Neither is a database operation, and the script says so when it finishes.

1. **Turn off public signup on staging.**
   Dashboard > `pdajkwtrrjcqnjsyvyqt` > Authentication > Sign In / Providers >
   Email > turn **off** "Allow new users to sign up". The staging site is
   publicly reachable at `staging--tesseract-platform-staging.netlify.app`
   with no password, and signup there is currently open and unverified. My
   staging token gets HTTP 403 on the auth config endpoint, so I cannot do
   this.

   While you are there: Authentication > Attack Protection > enable **leaked
   password protection**. Staging's advisors flag it as off.

2. **Add yourself to `platform_admins` on staging**, or the `seed-pilot-data`
   function cannot be invoked by anyone. Staging has zero rows in that table.
   I will give you the exact statement when we get to seeding.

---

## If something goes wrong

**Any step aborts.** Nothing has been applied unless you reached step 5.
Send me the message.

**Step 5 fails partway.** Re-run it. The reset is idempotent and resumable,
and the restore is replayed from the same verified export, so a half-built
schema is a state to repeat the command from rather than damage. If the
failure is `out of shared memory`, add `-ResetBatch 5`. If you want staging
back exactly as it was before, `02-backup.ok` holds the four commands.

**Step 6 reports a mismatch.** Do not deploy to staging. Send me the field
names it printed -- the point of the fingerprint is that it names what moved.

**Step 7 fails on a migration.** That migration is a genuine problem in the
release candidate and this is exactly where it should surface. One file per
transaction means the failing one rolled back and its ledger row was never
written, so the step is re-runnable after a fix.

---

## Proof that the refusals work

```
npm run test:restore-guards
```

Builds a throwaway local PostgreSQL cluster with fixture databases shaped like
production and like staging — including a pair of tables with **deliberately
circular foreign keys** — and hands each guard the input it exists to reject.
It then runs **the whole procedure, steps 1 through 6, end to end** against a
disposable target, and runs it again from the exact partially-completed state
staging was left in.

**The end-to-end target reproduces Supabase's permission restrictions**, which
is what the suite was missing when it failed to predict the line-18211 abort.
The staging login role is made `NOSUPERUSER` (a superuser bypasses every check
that failure depended on), `public` is owned by `pg_database_owner`, `auth.users`
is owned by another role with only `SELECT`/`REFERENCES`/`TRIGGER` granted,
`storage.objects` is owned by another role so `CREATE POLICY` is genuinely
refused, and a default-ACL set is granted by a role the login role is not a
member of. Under those conditions the harness reproduces
`ERROR: permission denied for schema public` exactly, and then shows the fix
clearing it. 41/41 as of 2026-12-12:

```
  ok   a missing TQ_STAGING_DB_URL refuses
  ok   a URI with no password refuses
  ok   the same database for both refuses
  ok   a target carrying the PRODUCTION ref refuses
  ok   a target labelled staging with PRODUCTION contents refuses
  ok   a source labelled production with staging contents refuses
  ok   a production-shaped source with too few tables refuses
  ok   step 5 without step 4 acceptance refuses
  ok   a genuine production source and staging target is ACCEPTED
  ok   the reset refuses a database with a migration ledger
  ok   -AllowPopulated does NOT bypass the ledger refusal
  ok   the reset empties public, keeps the schema, its default privileges and its extensions
  ok   the fixture really does provoke the circular-FK warning (pg_dump exit 0)
  ok   only ErrorActionPreference=Continue PLUS 2>file survives the warning
         old      (Stop + 2>&1 | Out-File) : TERMINATED NativeCommandError
         partial  (Stop + 2> file)         : TERMINATED NativeCommandError
         new      (Continue + 2> file)     : SURVIVED exit=0
  ok   step 1 accepts the pristine staging fixture
  ok   step 2 completes and verifies the archive by reading it back
  ok   the backup RESTORES despite the circular foreign keys (pre-data, data, post-data)
         sections pre-data=0 data=0 post-data=0   circ_a=1 circ_b=1 assets=10 foreign keys restored=2
  ok   without the filtered TOC the restore FAILS, so --use-list is load-bearing
  ok   a genuine failure in step 2 still aborts and writes no marker
  ok   a truncated archive is rejected by the read-back
  ok   ONE transaction exhausts the lock table, and rolls everything back
  ok   the shipped batched reset empties the SAME schema that defeated one transaction
  ok   the reset is idempotent: a second run exits 0 and says it is a repeat
  ok   on an EMPTY public the ledger refusal still fires, allow_populated notwithstanding
  ok   end to end: step 1 succeeds
  ok   end to end: step 2 succeeds
  ok   end to end: step 3 succeeds
  ok   end to end: step 4 succeeds
  ok   end to end: step 5 succeeds
  ok   end to end: the role, BOTH auth triggers, the schema and the role-owned function all land
         role=1 auth triggers=2 tables=313 role-owned functions=1 rows in public=0
  ok   the temporary CREATE grant is REVOKED and the SECURITY DEFINER ownership took
         create=f (production: f)  usage=t (production: t)  routines owned=1
  ok   end to end: step 6 proves parity against the source
  ok   the tighter-is-fine relaxation still FAILS when staging comes out WIDER than production
         FAIL defacl_anon_fn     prod=1 staging=2
  ok   RECOVERY from the live partial state (public empty, no role, no triggers): step 5 completes
         tables 0 -> 313   auth triggers 0 -> 2
  ok   step 5 is re-runnable a third time (no DROP TRIGGER to fail on)
  ok   the preflight ignores OWNER TO in stripped comments and function bodies
         step 4 passed=true  decoy role never named=true  pg_database_owner never named=true
         4 further OWNER TO mention(s) are in stripped comments or function bodies and never execute
  ok   step 4 REFUSES when an owner in the export cannot receive ownership on staging
         1 owner(s) cannot receive ownership on staging: tesseract_audience_writer (no CREATE, not covered)
  ok   the trigger sidecar applied BEFORE the schema fails, naming the cause
         exit=3 names the cause=true
  ok   the dump DOES carry ALTER DEFAULT PRIVILEGES FOR ROLE <other>, and the filter removes exactly it
         present in raw dump=true  absent from filtered=true  reported=true  other ALTER DEFAULT PRIVILEGES kept=true
  ok   a non-member really is refused ALTER DEFAULT PRIVILEGES FOR ROLE, so the filter prevents a real abort
         exit=1: ERROR: permission denied to change default privileges
  ok   verify-parity.sql returns every documented field
```

Eleven of those lines exist specifically to stop the suite flattering itself:

- **`a genuine production source and staging target is ACCEPTED`** — a guard
  that refuses everything is not a guard.
- **`the fixture really does provoke the circular-FK warning`** — without it,
  the warning-survival test could pass because no warning ever fired.
- **the `partial` arm** — `Stop` + `2> file` still dies, so the fix is the
  *combination*. A two-arm test would have credited the redirection alone.
- **`without the filtered TOC the restore FAILS`** — otherwise `--use-list`
  could be decoration.
- **`the trigger sidecar applied BEFORE the schema fails, naming the cause`**
  — the reordering is load-bearing, not cosmetic. The old order is replayed
  and must still break.
- **`the dump DOES carry ALTER DEFAULT PRIVILEGES FOR ROLE <other>`** — a
  filter that removes a statement no dump emits is decoration. The raw dump is
  checked to contain it, the filtered file to lack it, and the
  `postgres`-granted statements to survive.
- **`a non-member really is refused`** — the privilege rule the filter exists
  for is exercised directly, with a non-member role on the test cluster.
- **`the tighter-is-fine relaxation still FAILS when staging comes out WIDER`**
  — the relaxation that lets `storage_policies` and `defacl_anon_fn` come out
  lower must still catch a widening, or it is a hole in step 6.
- **`step 4 REFUSES when an owner in the export cannot receive ownership`** —
  the temporary grant is removed from the generated role file and the privilege
  revoked, so the preflight has a real failure to catch. Without this the
  preflight could pass by never finding anything.
- **`the temporary CREATE grant is REVOKED`** — the grant that makes the
  ownership transfer possible is the one thing in this procedure that widens a
  privilege, so its removal is asserted against production's measured values
  rather than assumed.
- **`the preflight ignores OWNER TO in stripped comments and function bodies`**
  — the other direction of the same gate. A commented-out statement and one at
  column 0 inside a dollar-quoted body are injected, both naming a role that
  does not exist, and step 4 must still pass. Without this the fix for the
  pg_database_owner false positive could have been an over-correction that
  stopped seeing live statements too.

One caveat recorded honestly: the test cluster starts with
`max_locks_per_transaction=10` so the lock-exhaustion tests can provoke a real
failure, and `pg_dump` cannot dump a 313-table fixture under that ceiling —
it locks every table in one transaction. The ceiling is raised **after** those
tests have recorded their results and before the end-to-end run. Raising it
earlier would have made them vacuous. Production runs at 256 locks against
~60 connections, roughly 15,000 slots, and dumps fine.

Writing this harness found **four** real defects in my own code, which is the
argument for having it:

1. the same-database check compared host, port and user but not the database
   name, and so refused a legitimate pairing;
2. the reset would have failed outright on any project with an extension
   installed in `public`;
3. a pg_dump warning killed step 2 mid-dump (the three defects described
   under step 2 above);
4. the restore instructions I had written **did not work** — `pre-data`
   failed on `schema "public" already exists` and, under `--exit-on-error`,
   restored nothing at all. That is why step 2 now emits a filtered TOC and
   the commands pass `--use-list`.

Number 4 is the one worth dwelling on. The backup had been verified as
*complete*. It had never been verified as *restorable*, and those are
different claims.

---

## What this does not fix

- **Staging has 0 Edge Functions.** Nothing server-side runs there yet. That
  also means unauthorized AI access on staging is currently closed by
  absence, not by configuration.
- **Staging has 0 price rows**, and `derive-template-positions` computes every
  share count from a stored close. Synthetic seeding needs synthetic closes
  first.
- **The Netlify staging site builds from a branch that no longer exists.**
  `git ls-remote --heads origin staging` returns nothing, and the current
  deploy dates from 2026-05-22. The site needs the branch recreated before it
  serves the release candidate.
- **The six migrations remain unapplied on production.** This procedure
  applies them to staging only. Production DDL needs your explicit approval,
  per statement.
