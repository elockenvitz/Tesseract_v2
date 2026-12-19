#!/usr/bin/env node
/**
 * Prove the coverage_admin cross-organization leak exists, then prove the
 * migration closes it -- for real, on a disposable PostgreSQL 17 cluster.
 *
 * ── Why it runs in this order ──────────────────────────────────────────────
 *
 * A suite that only checks the post-migration state cannot tell "the fix
 * works" from "the fixture never leaked in the first place". So this runner:
 *
 *   1. loads the harness and a fixture that reproduces production's CURRENT
 *      policies verbatim,
 *   2. PROVES the leak -- a coverage admin in org X reading and APPROVING an
 *      org Y access request -- and fails if the leak is absent, because that
 *      would mean the fixture is not a faithful reproduction and every later
 *      result is meaningless,
 *   3. applies the real migration,
 *   4. runs supabase/tests/coverage-admin-org-scope.sql, which must pass.
 *
 * `--inject` then weakens the migration one way at a time and requires the
 * suite to go red each time (CLAUDE.md standing rule 3).
 *
 * No Docker: PostgreSQL 17 server binaries live at C:/pgsql/bin on this
 * machine. The cluster listens on loopback only, holds no real data, and is
 * destroyed on the way out. Production is never contacted.
 *
 * ── Usage ──────────────────────────────────────────────────────────────────
 *
 *   node scripts/test-coverage-admin-org-scope.mjs
 *   node scripts/test-coverage-admin-org-scope.mjs --inject
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PGBIN = process.env.PGBIN ?? 'C:/pgsql/bin'
const PORT = process.env.PGPORT_TEST ?? '55443'
const INJECT = process.argv.includes('--inject')

const HARNESS = 'scripts/sql/isolated/00-harness.sql'
const FIXTURE = 'scripts/sql/isolated/10-coverage-admin-fixture.sql'
const MIGRATION = 'supabase/migrations/20261214000000_coverage_admin_org_scope.sql'
const SUITE = 'supabase/tests/coverage-admin-org-scope.sql'
const ROLLBACK = 'supabase/release/rollback/20261214000000_coverage_admin_org_scope_rollback.sql'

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
  if (expectFail) return { failed: r.status !== 0, out }
  if (r.status !== 0) throw new Error(`psql failed (status ${r.status}):\n${out}`)
  return { failed: false, out }
}

const runFile = (rel, opts) => psql(['-q', '-f', path.join(ROOT, rel)], opts)
const runSql = (sql, opts) => psql(['-q', '-c', sql], opts)

function startCluster() {
  WORK = mkdtempSync(path.join(tmpdir(), 'cov-admin-pg-'))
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
 * Reproduce the production defect against the UNMIGRATED fixture.
 *
 * Deliberately printed as a leak report rather than a pass: this step
 * succeeding is the vulnerability, and the runner fails if it does NOT
 * succeed, because an absent leak means the fixture is not faithful and
 * nothing downstream of it means anything.
 */
const LEAK_PROBE = `
BEGIN;
DO $probe$
DECLARE
  ORG_X uuid := gen_random_uuid();
  ORG_Y uuid := gen_random_uuid();
  U_ADMIN uuid := gen_random_uuid();
  U_Y uuid := gen_random_uuid();
  REQ_Y uuid := gen_random_uuid();
  saw_requests int;
  saw_profiles int;
  wrote text;
BEGIN
  INSERT INTO auth.users (id) VALUES (U_ADMIN), (U_Y);
  INSERT INTO public.organizations (id, name, slug)
    VALUES (ORG_X, 'Org X', 'org-x'), (ORG_Y, 'Org Y', 'org-y');
  UPDATE public.users SET coverage_admin = true, current_organization_id = ORG_X WHERE id = U_ADMIN;
  UPDATE public.users SET current_organization_id = ORG_Y WHERE id = U_Y;
  INSERT INTO public.organization_memberships (organization_id, user_id, status, is_org_admin)
    VALUES (ORG_X, U_ADMIN, 'active', true), (ORG_Y, U_Y, 'active', false);
  INSERT INTO public.team_access_requests (id, user_id, request_type, target_id, status)
    VALUES (REQ_Y, U_Y, 'team', gen_random_uuid(), 'pending');
  INSERT INTO public.user_profile_extended (user_id, title) VALUES (U_Y, 'Analyst, Org Y');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', U_ADMIN)::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO saw_requests FROM public.team_access_requests WHERE id = REQ_Y;
  SELECT count(*) INTO saw_profiles FROM public.user_profile_extended WHERE user_id = U_Y;
  UPDATE public.team_access_requests SET status = 'approved' WHERE id = REQ_Y;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);

  SELECT status INTO wrote FROM public.team_access_requests WHERE id = REQ_Y;

  IF saw_requests <> 1 THEN
    RAISE EXCEPTION 'FIXTURE NOT FAITHFUL: cross-org request read returned % rows, expected the leak to show 1', saw_requests;
  END IF;
  IF saw_profiles <> 1 THEN
    RAISE EXCEPTION 'FIXTURE NOT FAITHFUL: cross-org profile read returned % rows, expected the leak to show 1', saw_profiles;
  END IF;
  IF wrote <> 'approved' THEN
    RAISE EXCEPTION 'FIXTURE NOT FAITHFUL: cross-org approve left status %, expected the leak to show approved', wrote;
  END IF;
  RAISE NOTICE 'PRE-FIX BEHAVIOUR CONFIRMED on the unmigrated fixture: cross-organization read and write both succeeded, so the fixture is faithful and a later pass is meaningful.';
END $probe$;
-- Rolled back, so the probe's organizations and users do not collide with the
-- suite's own fixture a few statements later. Found the hard way: run through
-- psql -c this DO block auto-commits, and the suite then died on
-- organizations_slug_key rather than on anything it was testing.
ROLLBACK;
`

/**
 * The weakenings. Each is a plausible mistake somebody could make editing the
 * migration, and each MUST turn the suite red.
 */
const INJECTIONS = [
  {
    name: 'the old unscoped SELECT policy is left in place beside the new one',
    sql: `CREATE POLICY "Admins can view all access requests"
            ON public.team_access_requests FOR SELECT
            USING (EXISTS (SELECT 1 FROM users
                           WHERE users.id = auth.uid() AND users.coverage_admin = true));`,
    expect: /no longer exists|CANNOT see another organization/,
  },
  {
    name: 'the helper stops requiring a SHARED organization',
    sql: `CREATE OR REPLACE FUNCTION public.is_coverage_admin_for_user(p_subject_user_id uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT EXISTS (SELECT 1 FROM users me
                           WHERE me.id = auth.uid() AND me.coverage_admin = true);
          $$;`,
    expect: /CANNOT see another organization/,
  },
  {
    name: "the helper stops checking the CALLER's membership status",
    sql: `CREATE OR REPLACE FUNCTION public.is_coverage_admin_for_user(p_subject_user_id uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT EXISTS (
              SELECT 1 FROM users me
              JOIN organization_memberships mine ON mine.user_id = me.id
              JOIN organization_memberships theirs
                ON theirs.organization_id = mine.organization_id
               AND theirs.user_id = p_subject_user_id
               AND theirs.status = 'active'
              WHERE me.id = auth.uid() AND me.coverage_admin = true);
          $$;`,
    expect: /REMOVED from the organization|EXPIRED membership|no active membership/,
  },
  {
    name: "the helper stops checking the SUBJECT's membership status",
    sql: `CREATE OR REPLACE FUNCTION public.is_coverage_admin_for_user(p_subject_user_id uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT EXISTS (
              SELECT 1 FROM users me
              JOIN organization_memberships mine
                ON mine.user_id = me.id AND mine.status = 'active'
               AND (mine.expires_at IS NULL OR mine.expires_at > now())
              JOIN organization_memberships theirs
                ON theirs.organization_id = mine.organization_id
               AND theirs.user_id = p_subject_user_id
              WHERE me.id = auth.uid() AND me.coverage_admin = true);
          $$;`,
    expect: /REMOVED member's request is not visible|REMOVED member/,
  },
  /*
   * REMOVED, deliberately, rather than left failing or quietly deleted:
   *
   *   'the UPDATE policy loses its WITH CHECK, so a row can be re-pointed'
   *
   * It does not fail. Weakening the UPDATE policy to `WITH CHECK (true)` and
   * attempting the re-point -- setting a request's user_id to a user in
   * another organization -- still raises
   * `42501 new row violates row-level security policy`. Measured on this
   * cluster with relforcerowsecurity = false, zero user triggers, and that
   * policy confirmed present in pg_policies carrying check_expr = true. So
   * something else in the policy set refuses it, and I did not isolate what.
   *
   * An injection that cannot be made to fail is not a proof of anything, and
   * keeping it would assert that the WITH CHECK clause is load-bearing when I
   * could not show that it is. The clause stays in the migration -- it is
   * correct, free, and states the intended invariant -- but it is labelled
   * there as belt-and-braces rather than as the control.
   *
   * Suite check 23 still asserts the cross-organization re-point is refused.
   * That property is real and tested; only its attribution was wrong.
   */
  {
    name: 'the helper is left executable by anon (the PostgreSQL default)',
    sql: `GRANT EXECUTE ON FUNCTION public.is_coverage_admin_for_user(uuid) TO anon;`,
    expect: /anon CANNOT execute the helper/,
  },
  {
    name: 'the scoped policy is dropped and nothing replaces it, breaking the FEATURE',
    sql: `DROP POLICY "Coverage admins view requests in their organizations"
            ON public.team_access_requests;`,
    expect: /CAN still see a request from their own organization/,
  },
]

function main() {
  startCluster()

  runFile(HARNESS)
  check('the isolated harness loads', true)

  runFile(FIXTURE)
  check("the fixture reproduces production's current policies", true)

  // Step 2: the leak must be present, or nothing below is meaningful.
  const leak = runSql(LEAK_PROBE)
  check('the cross-organization leak is REPRODUCED before the migration',
    /PRE-FIX BEHAVIOUR CONFIRMED/.test(leak.out),
    leak.out.trim().split('\n').slice(-3).join(' | '))

  runFile(MIGRATION)
  check('the migration applies to the fixture', true)

  // A migration that cannot be applied twice is a migration that cannot be
  // re-run after a partial failure.
  runFile(MIGRATION)
  check('the migration is re-runnable', true)

  const suite = runFile(SUITE)
  check('the suite passes against the migrated schema',
    /all \d+ checks passed/.test(suite.out),
    suite.out.trim().split('\n').slice(-6).join(' | '))

  /*
   * The rollback is part of the production remediation package, so it is
   * tested here rather than trusted. An untested rollback in a runbook is
   * decoration, and the moment it gets used is the worst possible moment to
   * discover it does not work.
   *
   * Two things are asserted, and the second matters more than the first:
   *   - the three original policies are back and the helper is gone, and
   *   - the PRE-FIX BEHAVIOUR RETURNS.
   *
   * The second is the real test of a true inverse. Restoring policy names
   * proves only that something called the right thing exists; restoring the
   * behaviour proves the predicate inside it is the original one. It is also
   * the honest statement of what the rollback costs: running it reopens the
   * gap, and this check is what demonstrates that rather than asserting it.
   */
  const rolled = runFile(ROLLBACK)
  check('the rollback applies and self-verifies',
    /Rollback complete/.test(rolled.out),
    rolled.out.trim().split('\n').slice(-3).join(' | '))

  runFile(ROLLBACK)
  check('the rollback is re-runnable', true)

  const reopened = runSql(LEAK_PROBE)
  check('after rollback the PRE-FIX behaviour returns, proving a true inverse',
    /PRE-FIX BEHAVIOUR CONFIRMED/.test(reopened.out),
    reopened.out.trim().split('\n').slice(-3).join(' | '))

  // Forward fix over a rolled-back database, which is the recommended
  // recovery path in the rollback file's own header. Asserted so that advice
  // is not merely plausible.
  runFile(MIGRATION)
  const reapplied = runFile(SUITE)
  check('the migration can be re-applied over a rolled-back database',
    /all \d+ checks passed/.test(reapplied.out),
    reapplied.out.trim().split('\n').slice(-6).join(' | '))

  if (INJECT) {
    for (const inj of INJECTIONS) {
      // Reset to a known-good state before each weakening, so one injection
      // cannot mask or amplify the next.
      runFile(FIXTURE)
      runFile(MIGRATION)
      runSql(inj.sql)
      const r = runFile(SUITE, { expectFail: true })
      const named = inj.expect.test(r.out)
      check(`INJECTION caught: ${inj.name}`,
        r.failed && named,
        r.failed
          ? `suite failed but did not name the expected boundary (${inj.expect})`
          : 'suite PASSED despite the weakening -- the check is decoration')
    }
    // And back to clean, so the final state is the real migration.
    runFile(FIXTURE)
    runFile(MIGRATION)
    const again = runFile(SUITE)
    check('the suite passes again once every weakening is reverted',
      /all \d+ checks passed/.test(again.out), 'final clean run')
  }
}

let code = 0
try {
  main()
} catch (e) {
  bad('runner completed', String(e?.message ?? e))
} finally {
  stopCluster()
}

console.log('\n--- coverage_admin org-scope: migration + suite ---')
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}`)
  if (!r.pass && r.detail) console.log(`      ${r.detail}`)
}
const failed = results.filter((r) => !r.pass).length
if (results.length === 0) {
  console.log('\nFAIL: the runner asserted NOTHING.')
  code = 1
} else if (failed > 0) {
  console.log(`\nFAIL: ${failed} of ${results.length} check(s) failed.`)
  code = 1
} else {
  console.log(`\nPASS: ${results.length} check(s).`)
  if (!INJECT) console.log('Run with --inject to prove the suite fails when the migration is weakened.')
}
process.exit(code)
