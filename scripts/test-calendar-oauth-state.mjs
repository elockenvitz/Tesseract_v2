#!/usr/bin/env node
/**
 * Execute the calendar OAuth state migration, for real, on a disposable
 * PostgreSQL 17 cluster, and run its authorization suite against it.
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 *
 * The thing being fixed is an authorization defect: `calendar-oauth-callback`
 * trusted a user id that an attacker supplied in a URL. The fix is almost
 * entirely a database boundary -- one RLS policy, one set of grants, one
 * single-use consume function -- and a unit test in Node can only ever
 * re-implement that boundary and then agree with itself. So the suite runs as
 * `anon`, as `authenticated` with forged request.jwt.claims, and as
 * `service_role`, against the real migration.
 *
 * No Docker: PostgreSQL 17 server binaries live at C:/pgsql/bin on this
 * machine, and initdb brings up a throwaway cluster in a few seconds. The
 * cluster listens on loopback only, holds no real data, and is destroyed on
 * the way out. Production is never contacted.
 *
 * This is deliberately a thin runner over existing pieces rather than a new
 * harness: scripts/sql/isolated/00-harness.sql already reproduces the
 * Supabase roles, the `auth` schema and `auth.uid()`, and
 * scripts/test-files-migrations.mjs already established this cluster
 * lifecycle. Both are reused as they stand.
 *
 * ── Usage ──────────────────────────────────────────────────────────────────
 *
 *   node scripts/test-calendar-oauth-state.mjs
 *   node scripts/test-calendar-oauth-state.mjs --inject
 *
 * `--inject` is the non-vacuity proof required by CLAUDE.md standing rule 3.
 * It applies the migration and then deliberately weakens it, one weakening at
 * a time, and requires the suite to FAIL each time. A gate that cannot
 * observe its own failure mode is decoration.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PGBIN = process.env.PGBIN ?? 'C:/pgsql/bin'
const PORT = process.env.PGPORT_TEST ?? '55441'
const INJECT = process.argv.includes('--inject')

const HARNESS = 'scripts/sql/isolated/00-harness.sql'
const MIGRATION = 'supabase/migrations/20261210120000_calendar_oauth_state.sql'
const SUITE = 'supabase/tests/calendar-oauth-state-integrity.sql'

const bin = (n) => path.join(PGBIN, process.platform === 'win32' ? `${n}.exe` : n)

let DATA, WORK, server
const results = []
const ok = (name) => results.push({ name, pass: true })
const bad = (name, detail) => results.push({ name, pass: false, detail })
const check = (name, cond, detail) => (cond ? ok(name) : bad(name, detail))

/**
 * spawnSync and not execFileSync: psql writes RAISE NOTICE to stderr, and the
 * suite's pass/fail gate is a notice. execFileSync discards stderr on success,
 * which would leave every assertion reading an empty string.
 */
function psql(args, { expectFail = false } = {}) {
  const r = spawnSync(
    bin('psql'),
    ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'postgres',
      '-v', 'ON_ERROR_STOP=1', '-X', ...args],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } },
  )
  const out = (r.stdout ?? '') + (r.stderr ?? '')
  if (expectFail) {
    return { failed: r.status !== 0, out }
  }
  if (r.status !== 0) throw new Error(`psql failed (status ${r.status}):\n${out}`)
  return { failed: false, out }
}

const runFile = (rel, opts) => psql(['-q', '-f', path.join(ROOT, rel)], opts)
const runSql = (sql, opts) => psql(['-q', '-c', sql], opts)

function startCluster() {
  WORK = mkdtempSync(path.join(tmpdir(), 'cal-oauth-pg-'))
  DATA = path.join(WORK, 'data')
  const pw = path.join(WORK, 'pw.txt')
  writeFileSync(pw, 'postgres')
  execFileSync(bin('initdb'),
    ['-D', DATA, '-U', 'postgres', '--pwfile', pw, '-E', 'UTF8', '--no-sync'],
    { stdio: 'ignore' })
  server = spawn(bin('postgres'),
    ['-D', DATA, '-p', PORT, '-h', '127.0.0.1',
      '-c', 'fsync=off', '-c', 'full_page_writes=off'],
    { stdio: 'ignore', detached: false })
  const deadline = Date.now() + 30000
  for (;;) {
    try {
      execFileSync(bin('pg_isready'), ['-h', '127.0.0.1', '-p', PORT], { stdio: 'ignore' })
      return
    } catch {
      if (Date.now() > deadline) throw new Error('postgres did not become ready')
      execFileSync(process.platform === 'win32' ? 'cmd' : 'sh',
        process.platform === 'win32' ? ['/c', 'ping -n 2 127.0.0.1 >NUL'] : ['-c', 'sleep 1'],
        { stdio: 'ignore' })
    }
  }
}

function stopCluster() {
  try { server?.kill() } catch { /* already gone */ }
  try {
    execFileSync(bin('pg_ctl'), ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' })
  } catch { /* already stopped */ }
  try { rmSync(WORK, { recursive: true, force: true, maxRetries: 5 }) } catch { /* windows */ }
}

/**
 * The weakenings. Each one is a plausible mistake somebody could make while
 * editing the migration, and each MUST turn the suite red.
 */
const INJECTIONS = [
  {
    name: 'the INSERT policy stops binding user_id to auth.uid()',
    sql: `DROP POLICY "Users start their own calendar oauth flow"
            ON public.calendar_oauth_states;
          CREATE POLICY "Users start their own calendar oauth flow"
            ON public.calendar_oauth_states FOR INSERT TO authenticated
            WITH CHECK (true);`,
    expect: /A CANNOT start a flow naming B/,
  },
  {
    name: 'the consume function stops checking expiry',
    sql: `CREATE OR REPLACE FUNCTION public.consume_calendar_oauth_state(p_state uuid)
          RETURNS TABLE (state_user_id uuid, state_provider text)
          LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
            UPDATE public.calendar_oauth_states SET consumed_at = now()
             WHERE id = p_state AND consumed_at IS NULL
            RETURNING user_id, provider;
          $$;`,
    expect: /an expired state yields nothing/,
  },
  {
    name: 'the consume function stops being single use',
    sql: `CREATE OR REPLACE FUNCTION public.consume_calendar_oauth_state(p_state uuid)
          RETURNS TABLE (state_user_id uuid, state_provider text)
          LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
            SELECT user_id, provider FROM public.calendar_oauth_states
             WHERE id = p_state AND expires_at > now();
          $$;`,
    expect: /a consumed state cannot be used a second time/,
  },
  {
    name: 'authenticated is given SELECT on the states table',
    sql: `GRANT SELECT ON TABLE public.calendar_oauth_states TO authenticated;
          CREATE POLICY "read own" ON public.calendar_oauth_states
            FOR SELECT TO authenticated USING (user_id = auth.uid());`,
    expect: /A cannot read any state, including its own/,
  },
  {
    name: 'the consume function is left executable by anon (the Supabase default)',
    sql: `GRANT EXECUTE ON FUNCTION public.consume_calendar_oauth_state(uuid) TO anon;`,
    expect: /only service_role may execute the consume function/,
  },
]

function main() {
  startCluster()

  runFile(HARNESS)
  check('the isolated harness loads', true)

  runFile(MIGRATION)
  check('the migration applies to a bare cluster', true)

  // Re-runnable: a migration that cannot be applied twice is a migration that
  // cannot be retried after a partial failure.
  runFile(MIGRATION)
  check('the migration is re-runnable', true)

  const baseline = runFile(SUITE)
  const passed = (baseline.out.match(/\bPASS\b/g) ?? []).length
  const failed = (baseline.out.match(/\bFAIL\b/g) ?? []).length
  check(`the suite passes (${passed} checks asserted, ${failed} failed)`,
    passed > 0 && failed === 0 && /all \d+ checks passed/.test(baseline.out),
    baseline.out.slice(-1800))

  if (INJECT) {
    for (const inj of INJECTIONS) {
      // Each injection gets a clean database, applied from the real migration,
      // so one weakening cannot mask or compound another.
      runSql('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;'
        + ' DROP SCHEMA IF EXISTS auth CASCADE;')
      runFile(HARNESS)
      runFile(MIGRATION)
      runSql(inj.sql)
      const r = runFile(SUITE, { expectFail: true })
      const caught = inj.expect.test(
        (r.out.match(/^\s*\d+\s*\|\s*FAIL.*$/gm) ?? []).join('\n'))
      check(`INJECTION caught: ${inj.name}`,
        r.failed && caught,
        `suite ${r.failed ? 'failed' : 'PASSED, which is the bug'}; ` +
        `expected ${inj.expect} among the FAIL rows\n` + r.out.slice(-1800))
    }
  }

  console.log('')
  for (const r of results) {
    console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}`)
    if (!r.pass && r.detail) console.log(r.detail.split('\n').map((l) => `      ${l}`).join('\n'))
  }
  const bads = results.filter((r) => !r.pass).length
  console.log(`\n${results.length - bads}/${results.length} passed`)
  if (!INJECT) {
    console.log('(run with --inject to prove the suite can fail)')
  }
  return bads === 0 ? 0 : 1
}

let codeOut = 1
try {
  codeOut = main()
} catch (e) {
  console.error(e?.message ?? e)
  codeOut = 1
} finally {
  stopCluster()
}
process.exit(codeOut)
