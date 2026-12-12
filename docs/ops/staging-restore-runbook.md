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
.\Restore-StagingFromProduction.ps1 -Step 5 -AllowPopulated   # DESTRUCTIVE (staging)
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
because the grants *are* the security model being reproduced. Plus three
sidecars for the things that live outside `public` and would otherwise be
lost: the custom role `tesseract_audience_writer` (two public functions are
owned by it), the two `auth.users` triggers, and the seven storage buckets
with their 23 policies.

Then the two assertions that turn "schema only" from a claim into a fact:

- **0 `COPY`, 0 `INSERT`.** If the export contained a single data statement,
  this step aborts and nothing is applied.
- **No credential shape** in any artifact: JWT, `sb_secret_`, `sbp_`,
  `sk-ant-`, PEM, or a postgres URI with a password in it.

The storage generator **refuses to run at all** if production ever has a
public bucket, and writes `public = false` literally rather than copying the
value. Staging is publicly reachable on Netlify; a public bucket there would
be a public bucket.

**Look for:** `0 COPY, 0 INSERT -- structure only`, and a `no credential
shape found` line for each of the four files.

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

Re-verifies the target from its contents first, because the environment
variable could have changed since step 1. Then, in four parts:

1. **empties `public`** -- drops its contents, never the schema itself.
   Dropping the schema would destroy its `pg_default_acl` rows, and half of
   those were granted by `supabase_admin`, which `postgres` is not a member
   of and therefore cannot recreate. Objects belonging to an extension are
   skipped and reported.
2. the custom role and the `auth.users` triggers, before the schema, because
   the dump assigns function ownership to that role
3. **production's schema**, in a single transaction, so a failure anywhere
   leaves staging exactly as part 1 left it rather than half-built
4. buckets and storage policies, in a *separate* transaction, so a refusal
   there cannot roll back a correct 305-table restore

Pass `-AllowPopulated` because staging currently holds seeded rows. It
relaxes the row-count refusals only. It cannot get past the migration-ledger
check, which is the check that identifies production, and there is no flag
that can.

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

**Step 5 fails partway.** Parts 1-3 are each a single transaction, so staging
is either pre-reset or post-reset-empty, not half-built. Re-run step 5; it
re-verifies and starts again. If you want staging back as it was, step 2's
marker file spells out the three files to apply.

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
21/21 as of 2026-12-12:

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
  ok   verify-parity.sql returns every documented field
```

Four of those lines exist specifically to stop the suite flattering itself:

- **`a genuine production source and staging target is ACCEPTED`** — a guard
  that refuses everything is not a guard.
- **`the fixture really does provoke the circular-FK warning`** — without it,
  the warning-survival test could pass because no warning ever fired.
- **the `partial` arm** — `Stop` + `2> file` still dies, so the fix is the
  *combination*. A two-arm test would have credited the redirection alone.
- **`without the filtered TOC the restore FAILS`** — otherwise `--use-list`
  could be decoration.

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
