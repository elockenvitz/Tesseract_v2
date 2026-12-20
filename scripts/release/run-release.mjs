#!/usr/bin/env node
/*
 * The explicit release runner.
 *
 * ── Why this exists ─────────────────────────────────────────────────────────
 *
 * The previous mechanism ran `supabase migration up`, which applies every
 * pending migration in version order. Against this database that is roughly
 * 296 files starting at 20250125010000, because production's recorded history
 * and this repository diverged long ago. Eight dispatches failed before that
 * was measured, and none of the failures were the real problem.
 *
 * So this runner never computes a pending set and never calls `up`. It acts
 * on an immutable manifest of twelve versions and refuses everything else.
 *
 * ── Design rules, each earned the hard way ──────────────────────────────────
 *
 *  - STRUCTURED READS ONLY. State comes from `supabase_migrations.schema_
 *    migrations` and the catalogs, as single-value psql results. No parsing
 *    of human-readable CLI tables, whose header formatting and 77 KB size
 *    broke runs 7 and 8 in two different ways.
 *  - NO LARGE OUTPUT. Nothing prints an inventory. Run 8 died on EAGAIN
 *    writing 77 KB to a non-blocking log pipe.
 *  - REPAIR NEVER EXECUTES DDL. A repair writes one history row. The whole
 *    point is that the work is already done.
 *  - APPLY IS ATOMIC WHERE THE FILE PERMITS. File plus history row in one
 *    transaction, so a failed migration cannot be recorded as applied. Two
 *    files manage their own BEGIN/COMMIT; those are declared in the manifest
 *    and handled explicitly rather than silently.
 *  - CREDENTIALS NEVER APPEAR. The password reaches psql through PGPASSWORD
 *    in the environment. It is never an argument, never printed, and the
 *    connection string carries no password.
 *  - STOP AT THE FIRST SURPRISE. No retries of a mutation, ever.
 */

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

const MANIFEST = process.env.RELEASE_MANIFEST
  ?? 'supabase/release/stabilization-manifest.json'
const REPO = process.env.RELEASE_REPO_ROOT ?? process.cwd()
const DRY_RUN = process.env.RELEASE_DRY_RUN !== '0'
const PGHOST = process.env.RELEASE_PGHOST ?? ''
const PGPORT = process.env.RELEASE_PGPORT ?? '5432'
const PGUSER = process.env.RELEASE_PGUSER ?? ''
const PGDATABASE = process.env.RELEASE_PGDATABASE ?? 'postgres'
const PSQL = process.env.RELEASE_PSQL ?? 'psql'
/*
 * One lock id for this release, so two runners cannot overlap. A session
 * advisory lock is held for the life of the psql connection -- which is one
 * statement here -- so the lock is taken in the SAME psql invocation as the
 * work that needs protecting. That is why mutations run through a single
 * script per migration rather than several round trips.
 */
const LOCK_ID = '8412771903'

/*
 * ── Bounded timeouts, so the release cannot block production indefinitely ──
 *
 * This runs against a live database serving users. A migration that waits
 * forever on a lock is worse than one that fails: it holds its own locks
 * while it waits, and the queue behind it stalls ordinary traffic.
 *
 * lock_timeout      how long any single statement waits for a lock before
 *                   giving up. 15s is long enough to ride out a normal
 *                   query, short enough that a stuck session is reported
 *                   rather than endured.
 * statement_timeout an upper bound on a single statement. 10 minutes is
 *                   generous for this manifest's DDL and still finite.
 * idle_in_transaction_session_timeout
 *                   if this runner dies mid-transaction, Postgres rolls it
 *                   back rather than leaving locks held by a dead client.
 *
 * All three are SET LOCAL inside each operation's transaction, so they apply
 * to the release and to nothing else on the server. A timeout aborts the
 * transaction, which rolls back the migration AND its history row together --
 * so a timed-out migration is never recorded as applied.
 */
const LOCK_TIMEOUT = process.env.RELEASE_LOCK_TIMEOUT ?? '15s'
const STATEMENT_TIMEOUT = process.env.RELEASE_STATEMENT_TIMEOUT ?? '10min'
const IDLE_TX_TIMEOUT = process.env.RELEASE_IDLE_TX_TIMEOUT ?? '2min'

function timeouts() {
  return `set local lock_timeout = '${LOCK_TIMEOUT}';\n`
    + `set local statement_timeout = '${STATEMENT_TIMEOUT}';\n`
    + `set local idle_in_transaction_session_timeout = '${IDLE_TX_TIMEOUT}';`
}

/*
 * The two files that carry their own BEGIN/COMMIT are executed as-is, so a
 * `SET LOCAL` cannot be injected into their transaction. PGOPTIONS applies
 * the same bounds at CONNECTION level instead, which covers every psql this
 * runner starts -- the self-managed files included.
 *
 * Belt and braces on purpose: a migration that waits forever on a lock in
 * production is the failure mode worth paying twice to avoid.
 */
process.env.PGOPTIONS = [
  process.env.PGOPTIONS ?? '',
  `-c lock_timeout=${LOCK_TIMEOUT}`,
  `-c statement_timeout=${STATEMENT_TIMEOUT}`,
  `-c idle_in_transaction_session_timeout=${IDLE_TX_TIMEOUT}`,
].join(' ').trim()

let committed = []
let failedAt = null

function log(msg) { process.stdout.write(`${msg}\n`) }
function fail(msg) {
  process.stdout.write(`\nRELEASE STOPPED: ${msg}\n`)
  report()
  process.exit(1)
}

function report() {
  log('')
  log('──── committed state ────')
  if (committed.length === 0) {
    log('  nothing was committed by this run')
  } else {
    for (const c of committed) log(`  ${c.version}  ${c.op}  COMMITTED`)
  }
  if (failedAt) {
    log(`  ${failedAt}  STOPPED HERE -- not committed`)
    log('')
    log('  Continuation requires review. Do NOT restart the manifest from the')
    log('  top: the versions listed as COMMITTED above are done, and a repair')
    log('  of an already-recorded version, or an apply of an already-applied')
    log('  one, is refused by the preconditions anyway.')
  }
}

/*
 * Run SQL and return the single value it selects.
 *
 * -t (tuples only), -A (unaligned) and -X (ignore ~/.psqlrc) make the result
 * exactly the value with no decoration, which is why no table parsing is
 * needed anywhere in this file. ON_ERROR_STOP makes psql exit non-zero on a
 * SQL error instead of carrying on.
 */
function sql(statement, { allowFail = false } = {}) {
  const conn = `postgresql://${PGUSER}@${PGHOST}:${PGPORT}/${PGDATABASE}`
  try {
    return execFileSync(
      PSQL,
      ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-d', conn, '-c', statement],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180_000 },
    ).trim()
  } catch (err) {
    if (allowFail) return { error: String(err.stderr ?? err.message).trim() }
    // stderr may name the host and user. It never contains the password,
    // which psql reads from the environment.
    fail(`SQL failed: ${String(err.stderr ?? err.message).trim().slice(0, 400)}`)
  }
}

function sqlBool(statement) {
  const v = sql(statement)
  if (v !== 't' && v !== 'f') fail(`expected a boolean, got "${v}" from: ${statement.slice(0, 120)}`)
  return v === 't'
}

/* ── 1. Load and freeze the manifest ─────────────────────────────────────── */

if (!existsSync(resolve(REPO, MANIFEST))) fail(`manifest not found: ${MANIFEST}`)
const manifest = JSON.parse(readFileSync(resolve(REPO, MANIFEST), 'utf8'))
const entries = manifest.migrations

log(`release:   ${manifest.release}`)
log(`manifest:  ${entries.length} versions (${entries.filter(e => e.op === 'repair').length} repair, ${entries.filter(e => e.op === 'apply').length} apply)`)
log(`mode:      ${DRY_RUN ? 'DRY RUN -- no writes' : 'EXECUTE -- will mutate production'}`)
log(`target:    ${PGUSER}@${PGHOST}:${PGPORT}/${PGDATABASE}`)

if (!PGHOST || !PGUSER) fail('RELEASE_PGHOST and RELEASE_PGUSER are required')

// Version ordering is a property of the manifest, checked rather than assumed.
const versions = entries.map(e => e.version)
for (let i = 1; i < versions.length; i += 1) {
  if (!(versions[i] > versions[i - 1])) {
    fail(`manifest is not in ascending version order at ${versions[i]}`)
  }
}
if (new Set(versions).size !== versions.length) fail('manifest contains a duplicate version')
for (const v of versions) {
  if (!/^\d{14}$/.test(v)) fail(`not a 14-digit version: ${v}`)
}

/* ── 2. Checksums. A changed file is a different release. ────────────────── */

for (const e of entries) {
  const p = resolve(REPO, e.file)
  if (!existsSync(p)) fail(`${e.version}: file missing: ${e.file}`)
  const got = createHash('sha256').update(readFileSync(p)).digest('hex')
  if (got !== e.sha256) {
    fail(`${e.version}: checksum mismatch.\n  manifest ${e.sha256}\n  on disk  ${got}\n`
      + '  The manifest is frozen. If this file legitimately changed, the release\n'
      + '  must be re-reviewed and re-authorized, not re-hashed.')
  }
}
log(`checksums: all ${entries.length} files match the frozen manifest`)

/* ── 3. Identity. Which database is this, really? ────────────────────────── */

const anchors = manifest.known_applied_anchors

/*
 * ── 2026-12-20: refuse an empty anchor list instead of emitting broken SQL ──
 *
 * `known_applied_anchors` IS the identity check. It is the only thing in this
 * runner that establishes which database it is connected to -- the connection
 * string is supplied by the caller, so without the anchors a correctly-formed
 * release would apply to whatever host the environment happened to name.
 *
 * Two manifests were frozen with `[]`. The old code joined that to the empty
 * string and asked `... where version in ()`, which PostgreSQL rejects as a
 * syntax error. Production refused the release, which was the right outcome
 * reached for the wrong reason: the message read as a bug in the runner rather
 * than as "this manifest has no identity contract", and it was found during an
 * apply operation after a human had approved the gate.
 *
 * Failing closed here is deliberate, and so is NOT papering over it by skipping
 * the query when the list is empty. That would have turned a loud crash into a
 * silent omission of the check -- the release would then apply with no identity
 * verification at all, which is strictly worse than refusing.
 *
 * An empty array is therefore an invalid manifest, not a manifest that opts out.
 */
if (!Array.isArray(anchors)) {
  fail('manifest has no known_applied_anchors array. This field is the database '
    + 'identity check; a manifest without it cannot be verified against a target.')
}
if (anchors.length === 0) {
  fail('manifest declares an EMPTY known_applied_anchors list.\n'
    + '  This field is the only check that establishes which database the runner is\n'
    + '  connected to, so an empty list means the release has no identity contract.\n'
    + '  Refusing rather than applying unverified, and refusing rather than skipping\n'
    + '  the check -- skipping it would be a silent loss of the control.\n'
    + '  Add the anchors this release expects to find already applied, then re-freeze\n'
    + '  the manifest and re-authorize its checksum.')
}
for (const a of anchors) {
  if (!/^\d{14}$/.test(String(a))) {
    fail(`known_applied_anchors contains a value that is not a 14-digit version: ${a}`)
  }
}
const anchorList = anchors.map(a => `'${a}'`).join(',')
const anchorsFound = Number(sql(
  `select count(*) from supabase_migrations.schema_migrations where version in (${anchorList})`))
if (anchorsFound !== anchors.length) {
  fail(`identity check failed: expected all ${anchors.length} known-applied anchors `
    + `(${anchors.join(', ')}) in schema_migrations, found ${anchorsFound}. `
    + 'This is not the expected database.')
}
const totalApplied = Number(sql('select count(*) from supabase_migrations.schema_migrations'))
log(`identity:  ${anchorsFound}/${anchors.length} anchors present, ${totalApplied} versions recorded applied`)

/* ── 3b. Can this role actually do the work? Asked as the role itself ───── */

/*
 * The release runs as `postgres.<ref>` through the session pooler, which maps
 * to `postgres`. That role owns the objects this manifest touches -- but
 * ownership was read through a DIFFERENT role (the read-only MCP user, which
 * has no INSERT on schema_migrations and no CREATE on public), so it is
 * inference, not measurement.
 *
 * This is the measurement, taken as the actual execution role, inside the
 * approved run, BEFORE the first mutation. It fails closed.
 *
 * Deliberately privilege CHECKS, never a trial write: CLAUDE.md is explicit
 * that write protection must never be tested by attempting a write.
 */
const role = sql('select current_user')
const canRecord = sqlBool(
  "select has_table_privilege(current_user, 'supabase_migrations.schema_migrations', 'INSERT')")
const canCreate = sqlBool("select has_schema_privilege(current_user, 'public', 'CREATE')")
log(`role:      ${role} (insert on schema_migrations: ${canRecord}, create in public: ${canCreate})`)

if (!canRecord) {
  fail(`role ${role} cannot INSERT into supabase_migrations.schema_migrations. `
    + 'Every operation in this manifest needs that, repairs included. Refusing '
    + 'before anything is attempted.')
}
if (entries.some(e => e.op === 'apply') && !canCreate) {
  fail(`role ${role} cannot CREATE in schema public, which the apply operations `
    + 'require. Refusing.')
}

/*
 * Ownership of what the apply migrations ALTER. A non-owner can hold INSERT
 * and still be unable to ALTER TABLE, which would fail halfway through an
 * apply rather than before it.
 */
const altered = ['price_history_cache', 'assets', 'platform_ai_config', 'audit_events']
const notOwned = sql(
  `select string_agg(c.relname, ', ') from pg_class c
   join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname in (${altered.map(t => `'${t}'`).join(',')})
     and pg_get_userbyid(c.relowner) <> current_user`)
if (notOwned) {
  log(`::warning::${role} does not own: ${notOwned}. An ALTER on these may be refused.`)
} else {
  log(`ownership:  ${role} owns every table the apply operations alter`)
}

log(`timeouts:  lock ${LOCK_TIMEOUT}, statement ${STATEMENT_TIMEOUT}, idle-in-tx ${IDLE_TX_TIMEOUT}`)
log(`server:    PostgreSQL ${sql('select current_setting($$server_version$$)')}`)

/* ── 4. Historical drift: measured, reported, and left alone ─────────────── */

/*
 * The runner states the size of the drift so the log records that it was
 * known about, then never touches it. It cannot touch it: every operation
 * below is keyed to a manifest version.
 */
const manifestList = versions.map(v => `'${v}'`).join(',')
const appliedOutsideManifest = Number(sql(
  `select count(*) from supabase_migrations.schema_migrations where version not in (${manifestList})`))
log(`drift:     ${appliedOutsideManifest} recorded versions outside this manifest -- NOT touched by this release`)

/* ── 5. Classify against live state, and re-verify the manifest's claim ──── */

const recorded = new Set(
  sql(`select version from supabase_migrations.schema_migrations where version in (${manifestList})`)
    .split('\n').map(s => s.trim()).filter(Boolean))

const plan = []
for (const e of entries) {
  const isRecorded = recorded.has(e.version)
  const effectsPresent = sqlBool(`select (${e.verify_sql})`)

  if (isRecorded && effectsPresent) {
    plan.push({ ...e, action: 'skip', why: 'already recorded and effects present' })
    continue
  }
  if (isRecorded && !effectsPresent) {
    fail(`${e.version} is RECORDED as applied but its effects are NOT present. `
      + 'That is a contradiction this runner will not resolve on its own.')
  }
  if (e.op === 'repair') {
    if (!effectsPresent) {
      fail(`${e.version} is classified REPAIR, but its effects are NOT present in this `
        + 'database. A repair would record work that was never done. Refusing.\n'
        + `  evidence expected: ${e.effects_verified ?? '(none recorded)'}`)
    }
    plan.push({ ...e, action: 'repair', why: 'effects verified present, history row missing' })
  } else {
    if (effectsPresent) {
      fail(`${e.version} is classified APPLY, but its effects are ALREADY present. `
        + 'Applying it would replay DDL against existing objects. Refusing -- this '
        + 'version may belong in the manifest as a repair instead.')
    }
    if (e.pre_sql && !sqlBool(`select (${e.pre_sql})`)) {
      fail(`${e.version}: precondition failed.${e.pre_note ? `\n  note: ${e.pre_note}` : ''}`)
    }
    plan.push({ ...e, action: 'apply', why: 'effects absent, precondition holds' })
  }
}

log('')
log('──── plan ────')
for (const p of plan) log(`  ${p.version}  ${p.action.toUpperCase().padEnd(6)}  ${p.why}`)

const toDo = plan.filter(p => p.action !== 'skip')
if (toDo.length === 0) {
  log('\nNothing to do: every manifest version is already recorded with its effects present.')
  process.exit(0)
}

if (DRY_RUN) {
  log('')
  log(`DRY RUN complete. ${toDo.length} operation(s) would run, in the order above.`)
  log('No lock was taken, no statement was executed, nothing was written.')
  process.exit(0)
}

/* ── 6. Execute. One operation at a time, stopping at the first surprise ─── */

log('')
log('──── executing ────')

for (const p of toDo) {
  const recordSql =
    'insert into supabase_migrations.schema_migrations (version, name, statements) '
    + `values ('${p.version}', '${p.file.split('/').pop().replace(/'/g, "''")}', '{}') `
    + 'on conflict (version) do nothing'

  if (p.action === 'repair') {
    /*
     * A repair is one row. It does NOT execute the file -- the work is
     * already in the database, which is the verified premise of the
     * classification. The advisory lock and the insert are in one
     * invocation so no second runner can interleave.
     */
    const script = [
      'begin;',
      timeouts(),
      lockAssert(),
      assertSql(p.verify_sql,
        `${p.version}: effects are no longer present at execution time`),
      `${recordSql};`,
      'commit;',
    ].join('\n')
    runScript(p, script, 'repair')
  } else if (p.self_managed_transaction) {
    /*
     * The file contains its own BEGIN/COMMIT, so it cannot be wrapped: an
     * inner COMMIT would end the outer transaction and the history row
     * would escape its protection.
     *
     * So the DDL commits itself (atomically, by its own transaction), the
     * postcondition is checked, and the row is recorded immediately after
     * in a second statement on the same connection.
     *
     * RECOVERY, if the process dies in that gap: the database holds the
     * effects and no history row -- exactly the state this release is
     * fixing. Re-running the runner is safe and does the right thing: the
     * next run sees effects present with no row, which the APPLY branch
     * refuses with a message saying the version may belong as a repair.
     * That is a reviewed continuation, not an automatic retry.
     */
    log(`  ${p.version}  APPLY (file manages its own transaction)`)
    runFile(p)
    if (!sqlBool(`select (${p.verify_sql})`)) {
      failedAt = p.version
      fail(`${p.version}: file executed but its postcondition is NOT satisfied. `
        + 'The history row was NOT written. The DDL may be partially committed by '
        + "the file's own transaction -- inspect before any continuation.")
    }
    sql(recordSql)
    committed.push({ version: p.version, op: 'apply' })
    log(`  ${p.version}  recorded`)
  } else {
    /*
     * The good case: file and history row in ONE transaction. A failing
     * statement rolls back both, so a failed migration cannot be recorded
     * as applied.
     */
    log(`  ${p.version}  APPLY (atomic: file + history in one transaction)`)
    const body = readFileSync(resolve(REPO, p.file), 'utf8')
    const script = [
      'begin;',
      timeouts(),
      lockAssert(),
      body,
      assertSql(p.verify_sql,
        `${p.version}: postcondition NOT satisfied after executing the file`),
      `${recordSql};`,
      'commit;',
    ].join('\n')
    runScript(p, script, 'apply')
  }
}

log('')
log(`RELEASE COMPLETE. ${committed.length} operation(s) committed.`)
report()
process.exit(0)

/* ── helpers ─────────────────────────────────────────────────────────────── */

/*
 * Assertions are DO blocks with RAISE, not `case when ... else 1/0`.
 *
 * The first version used the latter and every operation failed with a bare
 * "division by zero" -- because PostgreSQL CONSTANT-FOLDS `1/0` while
 * planning, so the CASE never gets the chance to short-circuit it. The guard
 * fired unconditionally and said nothing useful about why.
 *
 * A DO block evaluates its condition at run time and raises a message that
 * names the migration.
 */
function assertSql(predicate, message) {
  return 'do $assert$ begin\n'
    + `  if not (${predicate}) then\n`
    + `    raise exception '%', ${quote(message)};\n`
    + '  end if;\n'
    + 'end $assert$;'
}

/*
 * One transaction-scoped advisory lock for the whole release, so a second
 * runner cannot interleave with this one. Transaction-scoped rather than
 * session-scoped because each operation is its own psql invocation: the lock
 * is released by COMMIT, which is exactly the boundary that matters.
 */
function lockAssert() {
  return 'do $lock$ begin\n'
    + `  if not pg_try_advisory_xact_lock(${LOCK_ID}) then\n`
    + "    raise exception 'another release runner holds the advisory lock; refusing to run concurrently';\n"
    + '  end if;\n'
    + 'end $lock$;'
}

function quote(s) { return `'${String(s).replace(/'/g, "''")}'` }

function runScript(p, script, op) {
  const conn = `postgresql://${PGUSER}@${PGHOST}:${PGPORT}/${PGDATABASE}`
  try {
    execFileSync(
      PSQL,
      ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-d', conn, '-f', '-'],
      { input: script, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 600_000 },
    )
  } catch (err) {
    failedAt = p.version
    fail(`${p.version} (${op}) failed and was ROLLED BACK. Nothing was recorded for it.\n`
      + `  ${String(err.stderr ?? err.message).trim().slice(0, 600)}`)
  }
  committed.push({ version: p.version, op })
  log(`  ${p.version}  committed`)
}

function runFile(p) {
  const conn = `postgresql://${PGUSER}@${PGHOST}:${PGPORT}/${PGDATABASE}`
  try {
    execFileSync(
      PSQL,
      ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-d', conn,
        '-f', resolve(REPO, p.file)],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 600_000 },
    )
  } catch (err) {
    failedAt = p.version
    fail(`${p.version} (apply) failed. The history row was NOT written.\n`
      + `  ${String(err.stderr ?? err.message).trim().slice(0, 600)}`)
  }
}
