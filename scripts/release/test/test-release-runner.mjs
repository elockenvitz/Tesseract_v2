#!/usr/bin/env node
/*
 * End-to-end test of the ACTUAL release runner against a disposable
 * PostgreSQL database.
 *
 * This does not assert on the runner's source text and does not mock psql.
 * It builds a database, reproduces production's migration-history divergence,
 * runs `scripts/release/run-release.mjs` as a child process, and inspects
 * what ended up in the database.
 *
 * The divergence is the point. Production records 817 versions, the repo
 * holds 380 files, and ~296 of those files have no record -- at least 284 of
 * them OLDER than production's newest recorded version. A runner that
 * computes a pending set and applies it would attempt all of them. So the
 * fixture seeds that same shape and asserts the drift is never touched.
 *
 * Usage:  node scripts/release/test/test-release-runner.mjs
 * Needs:  a local PostgreSQL on RELEASE_TEST_PORT (default 5433)
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const PG = process.env.RELEASE_TEST_PGBIN ?? 'C:/pgsql/bin'
const PORT = process.env.RELEASE_TEST_PORT ?? '5433'
const SUPER = process.env.RELEASE_TEST_SUPERUSER ?? 'postgres'
const DB = `release_test_${Date.now().toString(36)}`
const REPO = process.cwd()
const MANIFEST = JSON.parse(
  readFileSync(resolve(REPO, 'supabase/release/stabilization-manifest.json'), 'utf8'))

let pass = 0
let fail = 0
const failures = []

function check(label, ok, detail = '') {
  if (ok) { pass += 1; console.log(`  PASS  ${label}`) }
  else { fail += 1; failures.push(label); console.log(`  FAIL  ${label}${detail ? `\n          ${detail}` : ''}`) }
}

function psql(db, args, opts = {}) {
  return execFileSync(`${PG}/psql.exe`,
    ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-p', PORT, '-U', SUPER, '-d', db, ...args],
    { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 600_000, ...opts }).trim()
}
function q(db, statement) { return psql(db, ['-c', statement]) }

/** Run the real runner. Returns {code, out}. */
function runner(db, env = {}) {
  try {
    const out = execFileSync(process.execPath,
      [resolve(REPO, 'scripts/release/run-release.mjs')],
      {
        encoding: 'utf8', timeout: 900_000,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          RELEASE_REPO_ROOT: REPO,
          RELEASE_PSQL: `${PG}/psql.exe`,
          RELEASE_PGHOST: 'localhost',
          RELEASE_PGPORT: PORT,
          RELEASE_PGUSER: SUPER,
          RELEASE_PGDATABASE: db,
          RELEASE_DRY_RUN: '1',
          ...env,
        },
      })
    return { code: 0, out }
  } catch (err) {
    return { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` }
  }
}

console.log(`\nDisposable database: ${DB} on port ${PORT}\n`)

/* ── Build the fixture ───────────────────────────────────────────────────── */

q('postgres', `create database ${DB}`)

try {
  psql(DB, ['-f', resolve(REPO, 'scripts/release/test/prerequisites.sql')])
  console.log('prerequisites: applied')

  // Seed one org and one user so RLS predicates and FKs have something real.
  q(DB, `insert into auth.users (id, email) values
           ('11111111-1111-1111-1111-111111111111','a@test.invalid');
         insert into public.organizations (id, name) values
           ('22222222-2222-2222-2222-222222222222','Fixture Org');
         insert into public.users (id, email, current_organization_id) values
           ('11111111-1111-1111-1111-111111111111','a@test.invalid',
            '22222222-2222-2222-2222-222222222222');
         insert into public.organization_memberships (user_id, organization_id, status, is_org_admin)
           values ('11111111-1111-1111-1111-111111111111',
                   '22222222-2222-2222-2222-222222222222','active',true);
         insert into public.platform_ai_config (platform_model) values ('claude-3-5-sonnet-20241022');`)

  // An earlier shape of the view, so 20261129140000 has something to replace.
  q(DB, `create or replace view public.organization_members_v as
           select om.id, om.user_id, om.organization_id from public.organization_memberships om;`)

  /*
   * THE DIVERGENCE. 284 older versions recorded as applied that are NOT in
   * the manifest, plus the three identity anchors. The manifest's twelve are
   * deliberately absent -- that is the state production is in.
   */
  const anchors = MANIFEST.known_applied_anchors
  q(DB, `insert into supabase_migrations.schema_migrations (version, name, statements)
         select v, 'drift', '{}' from (
           select to_char(date '2025-01-25' + (g * 2), 'YYYYMMDD') || lpad(g::text, 6, '0') as v
           from generate_series(1, 284) g
         ) s on conflict do nothing;
         insert into supabase_migrations.schema_migrations (version, name, statements)
         values ${anchors.map(a => `('${a}','anchor','{}')`).join(',')}
         on conflict do nothing;`)

  const seeded = Number(q(DB, 'select count(*) from supabase_migrations.schema_migrations'))
  console.log(`divergence:    ${seeded} versions recorded, none of them the manifest's twelve`)

  /*
   * Make the six REPAIR versions genuinely applied-but-unrecorded by
   * EXECUTING their files and then not recording them. This is the honest
   * way to build that state: the effects are real, produced by the real
   * migration, and the history row is missing.
   */
  const repairs = MANIFEST.migrations.filter(m => m.op === 'repair')
  for (const r of repairs) {
    try {
      psql(DB, ['-f', resolve(REPO, r.file)])
    } catch (err) {
      console.log(`\nFIXTURE ERROR applying ${r.version} (a repair-classified file):`)
      console.log(String(err.stderr ?? err.message).slice(0, 1200))
      throw err
    }
  }
  console.log(`repair state:  ${repairs.length} repair-classified files executed, none recorded`)

  /* ── §4 assertions ───────────────────────────────────────────────────── */

  console.log('\n──── dry run ────')
  const dry = runner(DB)
  check('dry run exits 0', dry.code === 0, dry.out.slice(-500))
  check('dry run considers exactly 12 versions', /manifest:\s+12 versions/.test(dry.out))
  check('dry run classifies 6 repair and 6 apply', /\(6 repair, 6 apply\)/.test(dry.out))
  check('dry run plans REPAIR for all six verified ones',
    repairs.every(r => new RegExp(`${r.version}\\s+REPAIR`).test(dry.out)))
  check('dry run plans APPLY for the six absent ones',
    MANIFEST.migrations.filter(m => m.op === 'apply')
      .every(a => new RegExp(`${a.version}\\s+APPLY`).test(dry.out)))
  check('dry run reports the drift it is leaving alone', /drift:\s+\d+ recorded versions outside this manifest/.test(dry.out))
  check('dry run states it wrote nothing', /nothing was written/.test(dry.out))

  const afterDry = Number(q(DB, 'select count(*) from supabase_migrations.schema_migrations'))
  check('dry run wrote NO history rows', afterDry === seeded, `${seeded} -> ${afterDry}`)
  check('credential values never appear in output',
    !/PGPASSWORD=\S|password=\S/i.test(dry.out))
  check('dry run measures the execution role\'s own privileges',
    /role:\s+\S+ \(insert on schema_migrations: true, create in public: true\)/.test(dry.out),
    dry.out.slice(0, 600))
  check('dry run states the bounded timeouts it will use',
    /timeouts:\s+lock \S+, statement \S+, idle-in-tx \S+/.test(dry.out))

  /*
   * The privilege preflight must FAIL CLOSED. A role that cannot write the
   * history table must be refused before any mutation, not discovered
   * halfway through the manifest.
   */
  const weak = `release_weak_${Date.now().toString(36)}`
  q('postgres', `create database ${weak}`)
  try {
    psql(weak, ['-f', resolve(REPO, 'scripts/release/test/prerequisites.sql')])
    q(weak, `insert into supabase_migrations.schema_migrations (version, name, statements)
             values ${MANIFEST.known_applied_anchors.map(a => `('${a}','anchor','{}')`).join(',')}`)
    for (const r of repairs) psql(weak, ['-f', resolve(REPO, r.file)])
    q(weak, `do $$ begin
               if not exists (select 1 from pg_roles where rolname = 'release_weak_role')
                 then create role release_weak_role login; end if;
             end $$;
             grant connect on database ${weak} to release_weak_role;
             grant usage on schema supabase_migrations, public to release_weak_role;
             grant select on all tables in schema supabase_migrations to release_weak_role;
             grant select on all tables in schema public to release_weak_role;`)
    const w = runner(weak, { RELEASE_PGUSER: 'release_weak_role' })
    check('a role without INSERT on schema_migrations is refused up front',
      w.code === 1 && /cannot INSERT into supabase_migrations/.test(w.out), w.out.slice(-400))
  } finally {
    q('postgres', `drop database if exists ${weak} with (force)`)
    try { q('postgres', 'drop role if exists release_weak_role') } catch { /* ignore */ }
  }

  console.log('\n──── execute ────')
  const exec = runner(DB, { RELEASE_DRY_RUN: '0' })
  check('execute exits 0', exec.code === 0, exec.out.slice(-900))
  check('execute reports completion', /RELEASE COMPLETE/.test(exec.out))

  const recorded = q(DB,
    `select version from supabase_migrations.schema_migrations
     where version in (${MANIFEST.migrations.map(m => `'${m.version}'`).join(',')})
     order by version`).split('\n').map(s => s.trim()).filter(Boolean)
  check('all 12 manifest versions are now recorded', recorded.length === 12,
    `recorded ${recorded.length}: ${recorded.join(' ')}`)

  const drift = Number(q(DB,
    `select count(*) from supabase_migrations.schema_migrations
     where version not in (${MANIFEST.migrations.map(m => `'${m.version}'`).join(',')})`))
  check('the 284 older unrecorded migrations remain untouched', drift === seeded,
    `${seeded} -> ${drift}`)

  // Every manifest postcondition must now hold in the database itself.
  let postOk = 0
  for (const m of MANIFEST.migrations) {
    if (q(DB, `select (${m.verify_sql})`) === 't') postOk += 1
    else console.log(`          postcondition NOT satisfied: ${m.version}`)
  }
  check('every manifest postcondition holds after execution', postOk === 12, `${postOk}/12`)

  console.log('\n──── idempotence and replay ────')
  const again = runner(DB, { RELEASE_DRY_RUN: '0' })
  check('a second execute is a no-op, not a replay', again.code === 0 && /Nothing to do/.test(again.out),
    again.out.slice(-400))
  const driftAfter = Number(q(DB, 'select count(*) from supabase_migrations.schema_migrations'))
  check('completed operations cannot be accidentally replayed',
    driftAfter === seeded + 12, `${seeded + 12} expected, got ${driftAfter}`)

  console.log('\n──── refusals ────')

  // A changed file must invalidate the release.
  const bad = runner(DB, { RELEASE_MANIFEST: 'scripts/release/test/fixtures/manifest-bad-checksum.json' })
  check('a checksum mismatch stops the release',
    bad.code === 1 && /checksum mismatch/.test(bad.out), bad.out.slice(-300))

  // Wrong database: no anchors.
  const other = `release_other_${Date.now().toString(36)}`
  q('postgres', `create database ${other}`)
  try {
    psql(other, ['-f', resolve(REPO, 'scripts/release/test/prerequisites.sql')])
    const wrong = runner(other)
    check('a database without the known anchors is refused',
      wrong.code === 1 && /identity check failed/.test(wrong.out), wrong.out.slice(-300))
  } finally {
    q('postgres', `drop database if exists ${other} with (force)`)
  }

  // A repair whose effects are NOT present must be refused, because it would
  // record work that was never done.
  const norepair = `release_norepair_${Date.now().toString(36)}`
  q('postgres', `create database ${norepair}`)
  try {
    psql(norepair, ['-f', resolve(REPO, 'scripts/release/test/prerequisites.sql')])
    q(norepair, `insert into supabase_migrations.schema_migrations (version, name, statements)
                 values ${MANIFEST.known_applied_anchors.map(a => `('${a}','anchor','{}')`).join(',')}`)
    const r = runner(norepair)
    check('a REPAIR with absent effects is refused',
      r.code === 1 && /classified REPAIR, but its effects are NOT present/.test(r.out),
      r.out.slice(-400))
  } finally {
    q('postgres', `drop database if exists ${norepair} with (force)`)
  }

  /*
   * An APPLY whose effects already exist must be refused rather than
   * replayed.
   *
   * This needs its OWN database. Run against the main fixture it passes for
   * the wrong reason: by that point all twelve are recorded, so the runner
   * takes its "already recorded and effects present" skip branch and never
   * reaches the apply check. The state that actually exercises it is
   * effects-present-and-NOT-recorded, which is what this builds.
   */
  const mislabel = `release_mislabel_${Date.now().toString(36)}`
  q('postgres', `create database ${mislabel}`)
  try {
    psql(mislabel, ['-f', resolve(REPO, 'scripts/release/test/prerequisites.sql')])
    q(mislabel, `insert into supabase_migrations.schema_migrations (version, name, statements)
                 values ${MANIFEST.known_applied_anchors.map(a => `('${a}','anchor','{}')`).join(',')}`)
    for (const r of repairs) psql(mislabel, ['-f', resolve(REPO, r.file)])
    const replay = runner(mislabel,
      { RELEASE_MANIFEST: 'scripts/release/test/fixtures/manifest-apply-is-really-repair.json' })
    check('an APPLY whose effects already exist is refused, not replayed',
      replay.code === 1 && /ALREADY present/.test(replay.out), replay.out.slice(-400))
  } finally {
    q('postgres', `drop database if exists ${mislabel} with (force)`)
  }

  // Failed SQL must not be recordable as applied.
  const broken = `release_broken_${Date.now().toString(36)}`
  q('postgres', `create database ${broken}`)
  try {
    psql(broken, ['-f', resolve(REPO, 'scripts/release/test/prerequisites.sql')])
    q(broken, `insert into supabase_migrations.schema_migrations (version, name, statements)
               values ${MANIFEST.known_applied_anchors.map(a => `('${a}','anchor','{}')`).join(',')}`)
    for (const r of repairs) psql(broken, ['-f', resolve(REPO, r.file)])
    /*
     * Break a dependency that ONLY an apply needs.
     *
     * The first attempt dropped public.organizations CASCADE, which also
     * removed organization_memberships, the members view and price_targets --
     * so the REPAIR verifications failed and the runner refused at operation
     * one. Correct behaviour, but it tests refusal, not partial failure.
     *
     * Dropping price_history_cache did not work either, and the reason is
     * worth recording: the runner checks EVERY precondition before it
     * executes anything, so it refused during planning and committed
     * nothing. That is the safer behaviour, but it means a dependency any
     * precondition examines can never produce a partial failure.
     *
     * public.assets is the one that does. No precondition inspects it, the
     * repairs do not depend on it, and 20261203020000 adds an asset_id
     * column REFERENCING it -- so planning passes, several operations
     * commit, and the release then stops mid-manifest at execution time.
     */
    q(broken, 'drop table if exists public.assets cascade')
    const bk = runner(broken, { RELEASE_DRY_RUN: '0' })
    // 20261203020000 is the apply that must fail; it must NOT be recorded,
    // and neither must anything after it.
    const recordedBroken = Number(q(broken,
      `select count(*) from supabase_migrations.schema_migrations
       where version in ('20261203020000','20261203030000','20261207120000')`))
    check('failed SQL stops the release', bk.code === 1, bk.out.slice(-400))
    check('failed SQL is NOT recorded as applied', recordedBroken === 0,
      `${recordedBroken} failed apply version(s) recorded`)
    check('the stop names the committed state', /committed state/.test(bk.out))

    /*
     * PARTIAL failure. The six repairs commit, then the first apply fails
     * because its dependency was dropped. The report must say which
     * operations committed -- otherwise a continuation has to guess, which
     * is how a manifest gets restarted from the top.
     */
    const committedRepairs = Number(q(broken,
      `select count(*) from supabase_migrations.schema_migrations
       where version in (${repairs.map(r => `'${r.version}'`).join(',')})`))
    check('partial failure commits the operations that succeeded',
      committedRepairs === 6, `${committedRepairs}/6 repairs committed`)
    check('partial failure reports each committed operation by version',
      repairs.every(r => new RegExp(`${r.version}\\s+repair\\s+COMMITTED`).test(bk.out)),
      bk.out.slice(-700))
    check('partial failure names where it stopped',
      /STOPPED HERE -- not committed/.test(bk.out))
    check('partial failure forbids restarting the manifest from the top',
      /Do NOT restart the manifest/.test(bk.out))
  } finally {
    q('postgres', `drop database if exists ${broken} with (force)`)
  }

  console.log('\n──── concurrency ────')
  /*
   * Two runners must not interleave. Rather than race two processes and hope
   * the timing lands, a separate session takes the SAME advisory lock and
   * holds it while the runner tries to execute. pg_try_advisory_xact_lock
   * then returns false and the runner must refuse rather than wait.
   */
  const conc = `release_conc_${Date.now().toString(36)}`
  q('postgres', `create database ${conc}`)
  let holder = null
  try {
    psql(conc, ['-f', resolve(REPO, 'scripts/release/test/prerequisites.sql')])
    q(conc, `insert into supabase_migrations.schema_migrations (version, name, statements)
             values ${MANIFEST.known_applied_anchors.map(a => `('${a}','anchor','{}')`).join(',')}`)
    for (const r of repairs) psql(conc, ['-f', resolve(REPO, r.file)])

    const LOCK_ID = '8412771903'
    holder = (await import('node:child_process')).spawn(`${PG}/psql.exe`,
      ['-X', '-q', '-t', '-A', '-p', PORT, '-U', SUPER, '-d', conc,
        '-c', `select pg_advisory_lock(${LOCK_ID}); select pg_sleep(45);`],
      { stdio: 'ignore', detached: false })

    // Wait until the lock is actually held, rather than sleeping blind.
    let held = false
    for (let i = 0; i < 40; i += 1) {
      held = q(conc,
        `select count(*) > 0 from pg_locks where locktype = 'advisory'
         and granted and ((classid::bigint << 32) | objid::bigint) = ${LOCK_ID}`) === 't'
      if (held) break
      execFileSync(process.execPath, ['-e', 'setTimeout(()=>{},250)'], { timeout: 5000 })
    }
    check('the fixture really is holding the advisory lock', held)

    const blocked = runner(conc, { RELEASE_DRY_RUN: '0' })
    check('a second concurrent runner is refused, not queued',
      blocked.code === 1 && /refusing to run concurrently/.test(blocked.out),
      blocked.out.slice(-400))
    const wrote = Number(q(conc,
      `select count(*) from supabase_migrations.schema_migrations
       where version in (${MANIFEST.migrations.map(m => `'${m.version}'`).join(',')})`))
    check('the refused concurrent runner wrote nothing', wrote === 0, `wrote ${wrote}`)
  } finally {
    if (holder) { try { holder.kill() } catch { /* ignore */ } }
    q('postgres', `drop database if exists ${conc} with (force)`)
  }

  console.log('\n──── bounded locks ────')
  /*
   * A release must not be able to block production indefinitely.
   *
   * This holds an ACCESS EXCLUSIVE lock on a table the first APPLY needs,
   * then runs the release with lock_timeout set to 2s. The operation must
   * give up and roll back, not wait -- and must not be recorded.
   *
   * Asserting that `set lock_timeout` appears in the script would prove
   * nothing. This blocks a real table and measures that the runner lets go.
   */
  const lockdb = `release_lock_${Date.now().toString(36)}`
  q('postgres', `create database ${lockdb}`)
  let blocker = null
  try {
    psql(lockdb, ['-f', resolve(REPO, 'scripts/release/test/prerequisites.sql')])
    q(lockdb, `insert into supabase_migrations.schema_migrations (version, name, statements)
               values ${MANIFEST.known_applied_anchors.map(a => `('${a}','anchor','{}')`).join(',')}`)
    for (const r of repairs) psql(lockdb, ['-f', resolve(REPO, r.file)])

    const cp = await import('node:child_process')
    blocker = cp.spawn(`${PG}/psql.exe`,
      ['-X', '-q', '-t', '-A', '-p', PORT, '-U', SUPER, '-d', lockdb,
        '-c', 'begin; lock table public.price_history_cache in access exclusive mode; select pg_sleep(60);'],
      { stdio: 'ignore' })

    let locked = false
    for (let i = 0; i < 40; i += 1) {
      locked = q(lockdb,
        `select count(*) > 0 from pg_locks l join pg_class c on c.oid = l.relation
         where c.relname = 'price_history_cache' and l.mode = 'AccessExclusiveLock' and l.granted`) === 't'
      if (locked) break
      execFileSync(process.execPath, ['-e', 'setTimeout(()=>{},250)'], { timeout: 5000 })
    }
    check('the fixture really is holding an exclusive table lock', locked)

    const t0 = Date.now()
    const timed = runner(lockdb, { RELEASE_DRY_RUN: '0', RELEASE_LOCK_TIMEOUT: '2s' })
    const elapsed = Date.now() - t0

    check('a blocked operation times out instead of waiting',
      timed.code === 1 && /lock timeout|canceling statement/i.test(timed.out),
      timed.out.slice(-400))
    check('it gives up in seconds, not indefinitely', elapsed < 90_000, `${elapsed}ms`)
    const lockRecorded = Number(q(lockdb,
      `select count(*) from supabase_migrations.schema_migrations
       where version in ('20261201090000','20261203020000')`))
    check('a timed-out migration is NOT recorded as applied', lockRecorded === 0,
      `${lockRecorded} recorded`)
  } finally {
    if (blocker) { try { blocker.kill() } catch { /* ignore */ } }
    q('postgres', `drop database if exists ${lockdb} with (force)`)
  }

  console.log('\n──── large output cannot break the runner ────')
  // The runner never prints an inventory, so the 77 KB EAGAIN class is gone
  // by construction. Prove it: 5,000 drift rows, output must stay small.
  const bigdb = `release_big_${Date.now().toString(36)}`
  q('postgres', `create database ${bigdb}`)
  try {
    psql(bigdb, ['-f', resolve(REPO, 'scripts/release/test/prerequisites.sql')])
    q(bigdb, `insert into supabase_migrations.schema_migrations (version, name, statements)
              select '2024' || lpad(g::text, 10, '0'), 'bulk', '{}'
              from generate_series(1, 5000) g;
              insert into supabase_migrations.schema_migrations (version, name, statements)
              values ${MANIFEST.known_applied_anchors.map(a => `('${a}','anchor','{}')`).join(',')};`)
    for (const r of repairs) psql(bigdb, ['-f', resolve(REPO, r.file)])
    const big = runner(bigdb)
    check('5,000 recorded versions do not break the dry run', big.code === 0, big.out.slice(-400))
    check('output stays small regardless of history size', big.out.length < 8000,
      `${big.out.length} bytes`)
  } finally {
    q('postgres', `drop database if exists ${bigdb} with (force)`)
  }
} finally {
  try { q('postgres', `drop database if exists ${DB} with (force)`) } catch { /* ignore */ }
}

console.log(`\n${'─'.repeat(44)}`)
console.log(`${pass} passed, ${fail} failed`)
if (fail > 0) {
  console.log('\nFAILED:')
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
console.log('\nThe release runner behaves as specified against a real database.')
console.log('\nNOT reproducible in this environment, and stated rather than implied:')
console.log('  - Supabase roles carry only names here, not production grants.')
console.log('  - The session pooler is not in the path; this is a direct connection.')
console.log('  - Production row volumes are absent, so a migration that is slow or')
console.log('    lock-heavy on real data will not show that here.')
console.log('  - auth.uid(), current_org_id() and is_platform_admin() are test stubs.')
