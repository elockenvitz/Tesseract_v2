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
// Two fixtures, in order. The first reproduces production BEFORE
// 20261214000000; the second applies that migration's own objects verbatim so
// the starting point is the rule that actually shipped, not the one before it.
const FIXTURE = 'scripts/sql/isolated/10-coverage-admin-fixture.sql'
// The SHIPPED migration, applied rather than hand-copied. The first attempt
// re-created its policies inside the fixture instead, which left fixture 10's
// pre-fix policies in place beside them -- nine checks failed and check 80
// reported two policies still reading coverage_admin directly. Policies are
// OR-ed, so a stale one beside a correct one is indistinguishable from no fix
// at all. Applying the real file cannot drift from what is deployed.
const MIGRATION_A = 'supabase/migrations/20261214000000_coverage_admin_org_scope.sql'
const FIXTURE_B = 'scripts/sql/isolated/13-coverage-admin-org-scope-fixture.sql'
const MIGRATION = 'supabase/migrations/20261214030000_coverage_admin_org_scoped_authority.sql'
const SUITE = 'supabase/tests/coverage-admin-org-scoped-authority.sql'
const ROLLBACK = 'supabase/release/rollback/20261214030000_coverage_admin_org_scoped_authority_rollback.sql'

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
  PORT_Y uuid := gen_random_uuid();
  saw_requests int;
  saw_profiles int;
  wrote text;
BEGIN
  -- The shipped rule's own scenario: an admin who shares an organization with
  -- the subject, but administers NOTHING in the organization that owns the
  -- requested resource. Under 20261214000000 this is permitted, and that is
  -- precisely what 20261214030000 closes.
  --
  -- ORG_X: the admin's and the subject's SHARED organization.
  -- ORG_Y: owns the requested portfolio. The admin is not a member.
  INSERT INTO auth.users (id) VALUES (U_ADMIN), (U_Y);
  INSERT INTO public.organizations (id, name, slug)
    VALUES (ORG_X, 'Probe X', 'probe-x'), (ORG_Y, 'Probe Y', 'probe-y');
  UPDATE public.users SET coverage_admin = true, current_organization_id = ORG_X WHERE id = U_ADMIN;
  UPDATE public.users SET current_organization_id = ORG_X WHERE id = U_Y;
  -- BOTH are members of X. Only that is what the shipped rule consults.
  INSERT INTO public.organization_memberships (organization_id, user_id, status, is_org_admin)
    VALUES (ORG_X, U_ADMIN, 'active', true), (ORG_X, U_Y, 'active', false);
  -- The resource lives in Y.
  INSERT INTO public.portfolios (id, organization_id, name)
    VALUES (PORT_Y, ORG_Y, 'Probe Y Core');
  INSERT INTO public.team_access_requests (id, user_id, request_type, target_id, status)
    VALUES (REQ_Y, U_Y, 'portfolio', PORT_Y, 'pending');
  INSERT INTO public.user_profile_extended (user_id, title) VALUES (U_Y, 'Analyst, Probe X');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', U_ADMIN)::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO saw_requests FROM public.team_access_requests WHERE id = REQ_Y;
  SELECT count(*) INTO saw_profiles FROM public.user_profile_extended WHERE user_id = U_Y;
  UPDATE public.team_access_requests SET status = 'approved' WHERE id = REQ_Y;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);

  SELECT status INTO wrote FROM public.team_access_requests WHERE id = REQ_Y;

  IF saw_requests <> 1 THEN
    RAISE EXCEPTION 'FIXTURE NOT FAITHFUL: the admin saw % rows for a request whose RESOURCE is in an organization they do not belong to; the shipped rule should show 1', saw_requests;
  END IF;
  IF saw_profiles <> 1 THEN
    RAISE EXCEPTION 'FIXTURE NOT FAITHFUL: cross-org profile read returned % rows, expected the shipped rule to show 1', saw_profiles;
  END IF;
  IF wrote <> 'approved' THEN
    RAISE EXCEPTION 'FIXTURE NOT FAITHFUL: the admin could not approve a request for another organization''s resource; status is %, expected approved', wrote;
  END IF;
  RAISE NOTICE 'PRE-FIX BEHAVIOUR CONFIRMED on the shipped rule: a coverage admin read AND approved a request for a resource owned by an organization they are not a member of, purely because they share a DIFFERENT organization with the requester. The fixture is faithful, so a later pass is meaningful.';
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
/**
 * The weakenings. Each is a plausible mistake somebody could make editing this
 * migration, and each MUST turn the suite red.
 *
 * Note what is NOT here: "remove the grant and check everything is denied."
 * After this migration nobody holds authority until it is granted per
 * organization, so denial is the default and a weakening that produces MORE
 * denial cannot be distinguished from correct behaviour. That is exactly why
 * the suite's allow-side cases are load-bearing, and why several injections
 * below are caught by a CONTROL going red rather than a denial.
 */
const INJECTIONS = [
  {
    name: 'authority falls back to the SUBJECT\'s organizations when the resource does not resolve',
    sql: `DROP POLICY IF EXISTS "Coverage admins view requests for resources they administer"
            ON public.team_access_requests;
          CREATE POLICY "Coverage admins view requests for resources they administer"
            ON public.team_access_requests FOR SELECT
            USING (
              public.is_coverage_admin_for_org(
                public.team_access_request_owner_org(request_type, target_id))
              OR public.is_coverage_admin_for_user(user_id)
            );`,
    expect: /resource in org B|ORPHANED target is invisible|UNKNOWN request_type is invisible/,
  },
  {
    name: 'the old subject-shared-org policy is left in place beside the new one',
    sql: `CREATE POLICY "Coverage admins view requests in their organizations"
            ON public.team_access_requests FOR SELECT
            USING (public.is_coverage_admin_for_user(user_id));`,
    expect: /NO policy still uses the subject-shared-org rule|resource in org B/,
  },
  {
    name: 'the authority predicate reads the GLOBAL users.coverage_admin flag again',
    sql: `CREATE OR REPLACE FUNCTION public.is_coverage_admin_for_org(p_org uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT EXISTS (SELECT 1 FROM users WHERE id = auth.uid() AND coverage_admin = true);
          $$;`,
    expect: /no authority there|not a member of org C/,
  },
  {
    name: 'the authority predicate stops requiring an ACTIVE, unexpired membership',
    sql: `CREATE OR REPLACE FUNCTION public.is_coverage_admin_for_org(p_org uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT p_org IS NOT NULL AND EXISTS (
              SELECT 1 FROM org_chart_node_members ncm
              JOIN org_chart_nodes n ON n.id = ncm.node_id AND n.organization_id = p_org
              WHERE ncm.user_id = auth.uid() AND ncm.is_coverage_admin = true
                AND ncm.coverage_admin_blocked IS NOT TRUE);
          $$;`,
    expect: /EXPIRED membership/,
  },
  {
    name: 'coverage_admin_blocked is no longer honoured',
    sql: `CREATE OR REPLACE FUNCTION public.is_coverage_admin_for_org(p_org uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT p_org IS NOT NULL AND EXISTS (
              SELECT 1 FROM org_chart_node_members ncm
              JOIN org_chart_nodes n ON n.id = ncm.node_id AND n.organization_id = p_org
              JOIN organization_memberships m ON m.user_id = ncm.user_id
                AND m.organization_id = p_org AND m.status = 'active'
                AND (m.expires_at IS NULL OR m.expires_at > now())
              WHERE ncm.user_id = auth.uid() AND ncm.is_coverage_admin = true);
          $$;`,
    expect: /blocked wins/,
  },
  {
    name: 'a NULL organization is treated as authority',
    sql: `CREATE OR REPLACE FUNCTION public.is_coverage_admin_for_org(p_org uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT p_org IS NULL OR EXISTS (
              SELECT 1 FROM org_chart_node_members ncm
              JOIN org_chart_nodes n ON n.id = ncm.node_id AND n.organization_id = p_org
              JOIN organization_memberships m ON m.user_id = ncm.user_id
                AND m.organization_id = p_org AND m.status = 'active'
                AND (m.expires_at IS NULL OR m.expires_at > now())
              WHERE ncm.user_id = auth.uid() AND ncm.is_coverage_admin = true
                AND ncm.coverage_admin_blocked IS NOT TRUE);
          $$;`,
    expect: /NULL organization is never authority|ORPHANED target is invisible|UNKNOWN request_type is invisible/,
  },
  {
    name: 'the resolver returns the SUBJECT\'s org instead of the resource\'s owner',
    sql: `CREATE OR REPLACE FUNCTION public.team_access_request_owner_org(p_request_type text, p_target_id uuid)
          RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT 'aaaa0000-0000-0000-0000-00000000000a'::uuid;
          $$;`,
    expect: /resource in org B|resource in org C|DEPARTMENT request resolving to org B|ORPHANED target is invisible/,
  },
  {
    name: 'the resolver stops consulting org_chart_nodes, so division/department/team all resolve to NULL',
    sql: `CREATE OR REPLACE FUNCTION public.team_access_request_owner_org(p_request_type text, p_target_id uuid)
          RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT CASE WHEN lower(coalesce(p_request_type,'')) = 'portfolio'
              THEN (SELECT p.organization_id FROM portfolios p WHERE p.id = p_target_id)
              ELSE NULL END;
          $$;`,
    // Caught by the ALLOW side: the legitimate division request in org A stops
    // being visible. A denial-only suite would have called this a pass.
    expect: /DIVISION target resolves via org_chart_nodes|DIVISION request resolved through the org chart/,
  },
  /*
   * NOT an injection: "the UPDATE policy loses its WITH CHECK", and not even
   * "its WITH CHECK is made permissive".
   *
   * Both were tried and NEITHER could be made to fail, which is worth knowing
   * because it contradicts the obvious reading of the migration. Measured on
   * the fixture, narrowing the table to a single UPDATE policy with
   * `WITH CHECK (true)`:
   *
   *   52 | DENIED: retargeting ... | t | sqlstate=42501: new row violates
   *      row-level security policy ... | policies: Coverage admins action
   *      requests for resources they administer wc=true
   *
   * A permissive WITH CHECK, and the new row still refused. Making the SELECT
   * policy `USING (true)` as well is what finally let the retarget through
   * (`retargeted=1`). So on this table the SELECT policy's predicate is what
   * guards the NEW row on UPDATE; the UPDATE policy's WITH CHECK is not the
   * enforcer it looks like.
   *
   * THAT MATTERS BEYOND THIS TEST. Anyone "simplifying" the SELECT policy
   * later would remove the escalation protection without touching anything
   * named like an escalation control, and the UPDATE policy would still read
   * as though it covered them. The weakening below is therefore written
   * against the SELECT policy, which is the control that actually holds.
   *
   * An injection nobody can make fail is removed and explained, not left
   * passing -- otherwise the next reader takes it as proof of something it
   * never tested.
   */
  {
    name: 'the SELECT policy is widened, which also opens escalation by retargeting',
    sql: `DROP POLICY IF EXISTS "Coverage admins view requests for resources they administer"
            ON public.team_access_requests;
          CREATE POLICY "Coverage admins view requests for resources they administer"
            ON public.team_access_requests FOR SELECT USING (true);`,
    expect: /retargeting a controlled request|changing request_type to escape|resource in org B|ORPHANED target is invisible/,
  },
  {
    name: 'the platform remediation path drops its unresolved-target condition',
    sql: `DROP POLICY IF EXISTS "Platform admins view access requests with unresolved targets"
            ON public.team_access_requests;
          CREATE POLICY "Platform admins view access requests with unresolved targets"
            ON public.team_access_requests FOR SELECT
            USING (public.is_platform_admin());`,
    expect: /does NOT extend to resolvable requests/,
  },
  {
    name: 'anon regains EXECUTE on the authority predicate',
    sql: `GRANT EXECUTE ON FUNCTION public.is_coverage_admin_for_org(uuid) TO anon;`,
    expect: /anon CANNOT execute is_coverage_admin_for_org/,
  },
  {
    name: 'the user_profile_extended policy stops requiring authority in the subject\'s org',
    sql: `DROP POLICY IF EXISTS user_profile_extended_select_admin ON public.user_profile_extended;
          CREATE POLICY user_profile_extended_select_admin
            ON public.user_profile_extended FOR SELECT
            USING (public.is_coverage_admin_for_user(user_id));`,
    expect: /NO policy still uses the subject-shared-org rule|profile of a user in org C|EXPIRED-membership admin/,
  },
]

function main() {
  startCluster()

  runFile(HARNESS)
  check('the isolated harness loads', true)

  // Two fixtures, in order: the second applies 20261214000000's own objects,
  // so the starting point is the rule that SHIPPED rather than the unscoped
  // one before it. Starting from the unscoped rule would make the probe below
  // prove the wrong thing.
  runFile(FIXTURE)
  runFile(MIGRATION_A)
  runFile(FIXTURE_B)
  check('both fixtures load, reproducing the state AFTER 20261214000000', true)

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
      runFile(MIGRATION_A)
      runFile(FIXTURE_B)
      runFile(MIGRATION)
      runSql(inj.sql)
      const r = runFile(SUITE, { expectFail: true })
      if (process.env.DUMP_INJECTION && inj.name.includes(process.env.DUMP_INJECTION)) {
        process.stderr.write('\n--- injected suite output ---\n' + r.out + '\n')
      }
      const named = inj.expect.test(r.out)
      check(`INJECTION caught: ${inj.name}`,
        r.failed && named,
        r.failed
          ? `suite failed but did not name the expected boundary (${inj.expect})`
          : 'suite PASSED despite the weakening -- the check is decoration')
    }
    // And back to clean, so the final state is the real migration.
    runFile(FIXTURE)
    runFile(MIGRATION_A)
    runFile(FIXTURE_B)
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
