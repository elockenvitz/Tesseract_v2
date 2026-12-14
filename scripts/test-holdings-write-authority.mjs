#!/usr/bin/env node
/**
 * Prove a same-organization non-member could write another portfolio's
 * holdings, then prove the migration stops it — on a disposable PostgreSQL 17
 * cluster.
 *
 * Same shape as scripts/test-coverage-admin-org-scope.mjs, deliberately: that
 * runner is proven, and a second security suite is not the place to invent a
 * second harness.
 *
 *   1. load the harness and a fixture reproducing the CURRENT policies,
 *   2. PROVE the pre-fix behaviour -- a member of Portfolio 2 rewriting
 *      Portfolio 1's shares -- and fail if it is absent, because that means
 *      the fixture is not faithful and nothing after it means anything,
 *   3. apply the real migration, twice, to prove re-runnability,
 *   4. run supabase/tests/holdings-write-portfolio-authority.sql.
 *
 * --inject then weakens the migration one way at a time and requires the
 * suite to go red each time.
 *
 *   node scripts/test-holdings-write-authority.mjs
 *   node scripts/test-holdings-write-authority.mjs --inject
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PGBIN = process.env.PGBIN ?? 'C:/pgsql/bin'
const PORT = process.env.PGPORT_TEST ?? '55444'
const INJECT = process.argv.includes('--inject')

const HARNESS = 'scripts/sql/isolated/00-harness.sql'
const FIXTURE = 'scripts/sql/isolated/11-holdings-write-fixture.sql'
const MIGRATION = 'supabase/migrations/20261214010000_holdings_write_portfolio_authority.sql'
const SUITE = 'supabase/tests/holdings-write-portfolio-authority.sql'

const bin = (n) => path.join(PGBIN, process.platform === 'win32' ? `${n}.exe` : n)

let DATA, WORK, server
const results = []
const check = (name, cond, detail) => results.push({ name, pass: Boolean(cond), detail })

// spawnSync and not execFileSync: the suite's pass/fail gate is a RAISE
// NOTICE, which goes to stderr, and execFileSync discards stderr on success.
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
  WORK = mkdtempSync(path.join(tmpdir(), 'holdings-pg-'))
  DATA = path.join(WORK, 'data')
  const pw = path.join(WORK, 'pw.txt')
  writeFileSync(pw, 'postgres')
  execFileSync(bin('initdb'),
    ['-D', DATA, '-U', 'postgres', '--pwfile', pw, '-E', 'UTF8', '--no-sync'],
    { stdio: 'ignore' })
  server = spawn(bin('postgres'),
    ['-D', DATA, '-p', PORT, '-h', '127.0.0.1',
      '-c', 'fsync=off', '-c', 'full_page_writes=off'],
    { stdio: 'ignore' })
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
  try { execFileSync(bin('pg_ctl'), ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }) } catch { /* ok */ }
  try { rmSync(WORK, { recursive: true, force: true, maxRetries: 5 }) } catch { /* windows */ }
}

/*
 * The pre-fix behaviour. A member of one portfolio rewrites another
 * portfolio's shares, in the same organization. Rolled back so its fixture
 * rows do not collide with the suite's own a few statements later.
 */
const PREFIX_PROBE = `
BEGIN;
DO $probe$
DECLARE
  ORG uuid := gen_random_uuid();
  PF_1 uuid := gen_random_uuid();
  PF_2 uuid := gen_random_uuid();
  U_OTHER uuid := gen_random_uuid();
  SNAP uuid := gen_random_uuid();
  POS uuid := gen_random_uuid();
  got numeric;
  inserted int;
BEGIN
  INSERT INTO auth.users (id) VALUES (U_OTHER);
  INSERT INTO public.organizations (id, name, slug) VALUES (ORG, 'Probe org', 'probe-org');
  UPDATE public.users SET current_organization_id = ORG WHERE id = U_OTHER;
  INSERT INTO public.organization_memberships (organization_id, user_id, status)
    VALUES (ORG, U_OTHER, 'active');
  INSERT INTO public.portfolios (id, name, organization_id) VALUES
    (PF_1, 'Probe 1', ORG), (PF_2, 'Probe 2', ORG);
  -- U_OTHER is a member of PF_2 ONLY. They have no relationship to PF_1.
  INSERT INTO public.portfolio_memberships (portfolio_id, user_id) VALUES (PF_2, U_OTHER);
  INSERT INTO public.portfolio_holdings_snapshots (id, portfolio_id, snapshot_date, organization_id)
    VALUES (SNAP, PF_1, current_date, ORG);
  INSERT INTO public.portfolio_holdings_positions (id, snapshot_id, portfolio_id, symbol, shares, organization_id)
    VALUES (POS, SNAP, PF_1, 'AAPL', 100, ORG);

  PERFORM set_config('request.jwt.claims', json_build_object('sub', U_OTHER)::text, true);
  SET LOCAL ROLE authenticated;
  UPDATE public.portfolio_holdings_positions SET shares = 999 WHERE id = POS;
  INSERT INTO public.portfolio_holdings_positions (snapshot_id, portfolio_id, symbol, shares, organization_id)
    VALUES (SNAP, PF_1, 'TSLA', 42, ORG);
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);

  SELECT shares INTO got FROM public.portfolio_holdings_positions WHERE id = POS;
  SELECT count(*) INTO inserted FROM public.portfolio_holdings_positions
    WHERE portfolio_id = PF_1 AND symbol = 'TSLA';

  IF got <> 999 THEN
    RAISE EXCEPTION 'FIXTURE NOT FAITHFUL: the non-member UPDATE left shares at %, expected the pre-fix behaviour to show 999', got;
  END IF;
  IF inserted <> 1 THEN
    RAISE EXCEPTION 'FIXTURE NOT FAITHFUL: the non-member INSERT produced % rows, expected 1', inserted;
  END IF;
  RAISE NOTICE 'PRE-FIX BEHAVIOUR CONFIRMED on the unmigrated fixture: a member of one portfolio rewrote ANOTHER portfolio''s shares and inserted a new position into it, same organization.';
END $probe$;
ROLLBACK;
`

const INJECTIONS = [
  {
    name: 'the old unscoped INSERT policy is left in place beside the new one',
    sql: `CREATE POLICY "Holdings positions: org members can insert"
            ON public.portfolio_holdings_positions FOR INSERT TO authenticated
            WITH CHECK ((organization_id = current_org_id()) OR is_platform_admin());`,
    expect: /are GONE from both tables|tests portfolio authority|CANNOT insert a position/,
  },
  {
    name: 'the old unscoped UPDATE policy is left in place beside the new one',
    sql: `CREATE POLICY "Holdings positions: org members can update"
            ON public.portfolio_holdings_positions FOR UPDATE TO authenticated
            USING ((organization_id = current_org_id()) OR is_platform_admin());`,
    expect: /are GONE from both tables|tests portfolio authority|NON-MEMBER of the portfolio CANNOT/,
  },
  {
    name: 'the UPDATE policy loses its WITH CHECK, so a row can be re-pointed',
    sql: `DROP POLICY "Holdings positions: portfolio writers can update"
            ON public.portfolio_holdings_positions;
          CREATE POLICY "Holdings positions: portfolio writers can update"
            ON public.portfolio_holdings_positions FOR UPDATE TO authenticated
            USING ((organization_id = current_org_id()
                    AND (public.user_is_portfolio_member(portfolio_id)
                         OR public.is_active_org_admin_of_current_org()))
                   OR public.is_platform_admin())
            WITH CHECK (true);`,
    expect: /carry a WITH CHECK|re-point a position/,
  },
  {
    name: 'the organization half of the AND is dropped, so a stale membership reaches across orgs',
    sql: `DROP POLICY "Holdings positions: portfolio writers can update"
            ON public.portfolio_holdings_positions;
          CREATE POLICY "Holdings positions: portfolio writers can update"
            ON public.portfolio_holdings_positions FOR UPDATE TO authenticated
            USING (public.user_is_portfolio_member(portfolio_id) OR public.is_platform_admin())
            WITH CHECK (public.user_is_portfolio_member(portfolio_id) OR public.is_platform_admin());`,
    expect: /REMOVED org member|another organization's member CANNOT write/,
  },
  {
    name: 'the org-admin escape hatch is removed, breaking the operational upload workflow',
    sql: `DROP POLICY "Holdings positions: portfolio writers can update"
            ON public.portfolio_holdings_positions;
          CREATE POLICY "Holdings positions: portfolio writers can update"
            ON public.portfolio_holdings_positions FOR UPDATE TO authenticated
            USING ((organization_id = current_org_id()
                    AND public.user_is_portfolio_member(portfolio_id))
                   OR public.is_platform_admin())
            WITH CHECK ((organization_id = current_org_id()
                         AND public.user_is_portfolio_member(portfolio_id))
                        OR public.is_platform_admin());`,
    expect: /ORG ADMIN on no portfolio can still write|org admin can write an ORPHAN/,
  },
  {
    name: 'the DELETE policy is widened to any org member',
    sql: `DROP POLICY "Holdings positions: org admins can delete"
            ON public.portfolio_holdings_positions;
          CREATE POLICY "Holdings positions: org admins can delete"
            ON public.portfolio_holdings_positions FOR DELETE TO authenticated
            USING (organization_id = current_org_id());`,
    expect: /DELETE policies are UNCHANGED/,
  },
  {
    name: 'the SELECT policy is narrowed, which this migration must NOT do',
    sql: `DROP POLICY "Holdings positions: org members can read"
            ON public.portfolio_holdings_positions;
          CREATE POLICY "Holdings positions: org members can read"
            ON public.portfolio_holdings_positions FOR SELECT TO authenticated
            USING (organization_id = current_org_id()
                   AND public.user_is_portfolio_member(portfolio_id));`,
    expect: /SELECT policies are UNCHANGED/,
  },
]

function main() {
  startCluster()

  runFile(HARNESS)
  check('the isolated harness loads', true)

  runFile(FIXTURE)
  check('the fixture reproduces the current holdings policies', true)

  const probe = runSql(PREFIX_PROBE)
  check('the cross-portfolio WRITE is REPRODUCED before the migration',
    /PRE-FIX BEHAVIOUR CONFIRMED/.test(probe.out),
    probe.out.trim().split('\n').slice(-3).join(' | '))

  runFile(MIGRATION)
  check('the migration applies to the fixture', true)

  runFile(MIGRATION)
  check('the migration is re-runnable', true)

  const suite = runFile(SUITE)
  check('the suite passes against the migrated schema',
    /all \d+ checks passed/.test(suite.out),
    suite.out.trim().split('\n').slice(-8).join(' | '))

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
  results.push({ name: 'runner completed', pass: false, detail: String(e?.message ?? e) })
} finally {
  stopCluster()
}

console.log('\n--- holdings writes: portfolio authority ---')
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
