#!/usr/bin/env node
/**
 * Prove the pre-change behaviour on accepted_trades, then
 * prove the migration enforces execute authority -- on a disposable PostgreSQL 17 cluster.
 *
 * Same shape as the two security runners before it, deliberately.
 *
 *   node scripts/test-accepted-trade-authority.mjs
 *   node scripts/test-accepted-trade-authority.mjs --inject
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PGBIN = process.env.PGBIN ?? 'C:/pgsql/bin'
const PORT = process.env.PGPORT_TEST ?? '55445'
const INJECT = process.argv.includes('--inject')

const HARNESS = 'scripts/sql/isolated/00-harness.sql'
// 11 brings portfolios, portfolio_memberships, morph_sessions,
// platform_admins, the real is_active_org_admin_of_current_org and
// user_is_portfolio_member. 12 adds portfolio_team and accepted_trades.
const FIXTURES = [
  'scripts/sql/isolated/11-holdings-write-fixture.sql',
  'scripts/sql/isolated/12-accepted-trades-fixture.sql',
]
const MIGRATION = 'supabase/migrations/20261214020000_accepted_trade_execute_authority.sql'
const SUITE = 'supabase/tests/accepted-trade-execute-authority.sql'

const bin = (n) => path.join(PGBIN, process.platform === 'win32' ? `${n}.exe` : n)

let DATA, WORK, server
const results = []
const check = (name, cond, detail) => results.push({ name, pass: Boolean(cond), detail })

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
const loadFixtures = () => { for (const f of FIXTURES) runFile(f) }

function startCluster() {
  WORK = mkdtempSync(path.join(tmpdir(), 'trades-pg-'))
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
 * The pre-fix behaviour: an ANALYST -- a portfolio member who is not a PM --
 * commits a trade, rewrites an existing one's action and share count, and
 * deletes one. All three succeeded before this migration.
 */
const PREFIX_PROBE = `
BEGIN;
DO $probe$
DECLARE
  ORG uuid := gen_random_uuid();
  PF uuid := gen_random_uuid();
  U_PM uuid := gen_random_uuid();
  U_ANALYST uuid := gen_random_uuid();
  TR uuid := gen_random_uuid();
  TR_DEL uuid := gen_random_uuid();
  inserted int; survived int; got numeric;
BEGIN
  INSERT INTO auth.users (id) VALUES (U_PM), (U_ANALYST);
  INSERT INTO public.organizations (id, name, slug) VALUES (ORG, 'Probe trades', 'probe-trades');
  UPDATE public.users SET current_organization_id = ORG WHERE id IN (U_PM, U_ANALYST);
  INSERT INTO public.organization_memberships (organization_id, user_id, status)
    VALUES (ORG, U_PM, 'active'), (ORG, U_ANALYST, 'active');
  INSERT INTO public.portfolios (id, name, organization_id) VALUES (PF, 'Probe pf', ORG);
  INSERT INTO public.portfolio_memberships (portfolio_id, user_id, is_portfolio_manager)
    VALUES (PF, U_PM, true), (PF, U_ANALYST, false);
  INSERT INTO public.portfolio_team (portfolio_id, user_id, role)
    VALUES (PF, U_ANALYST, 'Analyst');
  INSERT INTO public.accepted_trades (id, portfolio_id, action, target_shares, accepted_by)
    VALUES (TR, PF, 'buy', 100, U_PM), (TR_DEL, PF, 'buy', 5, U_PM);

  PERFORM set_config('request.jwt.claims', json_build_object('sub', U_ANALYST)::text, true);
  SET LOCAL ROLE authenticated;
  INSERT INTO public.accepted_trades (portfolio_id, action, target_shares, accepted_by)
    VALUES (PF, 'sell', 77, U_ANALYST);
  UPDATE public.accepted_trades SET action = 'sell', target_shares = 999 WHERE id = TR;
  DELETE FROM public.accepted_trades WHERE id = TR_DEL;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);

  SELECT count(*) INTO inserted FROM public.accepted_trades WHERE accepted_by = U_ANALYST;
  SELECT target_shares INTO got FROM public.accepted_trades WHERE id = TR;
  SELECT count(*) INTO survived FROM public.accepted_trades WHERE id = TR_DEL;

  IF inserted <> 1 THEN
    RAISE EXCEPTION 'FIXTURE NOT FAITHFUL: the analyst INSERT produced % rows, expected 1', inserted;
  END IF;
  IF got <> 999 THEN
    RAISE EXCEPTION 'FIXTURE NOT FAITHFUL: the analyst UPDATE left shares at %, expected 999', got;
  END IF;
  IF survived <> 0 THEN
    RAISE EXCEPTION 'FIXTURE NOT FAITHFUL: the analyst DELETE left % rows, expected 0', survived;
  END IF;
  RAISE NOTICE 'PRE-FIX BEHAVIOUR CONFIRMED on the unmigrated fixture: a portfolio member who is not a PM committed a trade, rewrote another trade''s action and shares, and deleted a third.';
END $probe$;
ROLLBACK;
`

const INJECTIONS = [
  {
    name: 'the old membership-only INSERT policy is left beside the new one',
    sql: `CREATE POLICY "Portfolio members or org admins can insert accepted trades"
            ON public.accepted_trades FOR INSERT TO authenticated
            WITH CHECK (user_is_portfolio_member(portfolio_id)
                        OR (portfolio_in_current_org(portfolio_id) AND is_active_org_admin_of_current_org()));`,
    expect: /remains WITHOUT the predicate|CANNOT insert a trade/,
  },
  {
    name: 'the old membership-only DELETE policy is left beside the new one',
    sql: `CREATE POLICY "Portfolio members or org admins can delete accepted trades"
            ON public.accepted_trades FOR DELETE TO authenticated
            USING (user_is_portfolio_member(portfolio_id)
                   OR (portfolio_in_current_org(portfolio_id) AND is_active_org_admin_of_current_org()));`,
    expect: /remains WITHOUT the predicate|CANNOT delete a trade/,
  },
  {
    name: 'the predicate honours only portfolio_memberships, losing PM-by-team-role',
    sql: `CREATE OR REPLACE FUNCTION public.user_has_portfolio_execute_authority(p_portfolio_id uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT EXISTS (
              SELECT 1 FROM public.portfolio_memberships m
              WHERE m.portfolio_id = p_portfolio_id AND m.user_id = auth.uid()
                AND m.is_portfolio_manager = true)
            OR (public.portfolio_in_current_org(p_portfolio_id)
                AND public.is_active_org_admin_of_current_org());
          $$;`,
    expect: /PM by portfolio_team ROLE ONLY/,
  },
  {
    name: 'the predicate honours only portfolio_team, losing PM-by-membership',
    sql: `CREATE OR REPLACE FUNCTION public.user_has_portfolio_execute_authority(p_portfolio_id uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT EXISTS (
              SELECT 1 FROM public.portfolio_team pt
              WHERE pt.portfolio_id = p_portfolio_id AND pt.user_id = auth.uid()
                AND lower(trim(pt.role)) IN ('portfolio manager', 'pm'))
            OR (public.portfolio_in_current_org(p_portfolio_id)
                AND public.is_active_org_admin_of_current_org());
          $$;`,
    expect: /PM by MEMBERSHIP can change the trade/,
  },
  {
    name: 'the predicate stops lowercasing the role, so "Portfolio Manager" no longer matches',
    sql: `CREATE OR REPLACE FUNCTION public.user_has_portfolio_execute_authority(p_portfolio_id uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT EXISTS (
              SELECT 1 FROM public.portfolio_memberships m
              WHERE m.portfolio_id = p_portfolio_id AND m.user_id = auth.uid()
                AND m.is_portfolio_manager = true)
            OR EXISTS (
              SELECT 1 FROM public.portfolio_team pt
              WHERE pt.portfolio_id = p_portfolio_id AND pt.user_id = auth.uid()
                AND pt.role IN ('portfolio manager', 'pm'))
            OR (public.portfolio_in_current_org(p_portfolio_id)
                AND public.is_active_org_admin_of_current_org());
          $$;`,
    expect: /PM by portfolio_team ROLE ONLY/,
  },
  {
    name: 'the org-admin branch is removed, breaking administrative workflows',
    sql: `CREATE OR REPLACE FUNCTION public.user_has_portfolio_execute_authority(p_portfolio_id uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT EXISTS (
              SELECT 1 FROM public.portfolio_memberships m
              WHERE m.portfolio_id = p_portfolio_id AND m.user_id = auth.uid()
                AND m.is_portfolio_manager = true)
            OR EXISTS (
              SELECT 1 FROM public.portfolio_team pt
              WHERE pt.portfolio_id = p_portfolio_id AND pt.user_id = auth.uid()
                AND lower(trim(pt.role)) IN ('portfolio manager', 'pm'));
          $$;`,
    expect: /an ORG ADMIN can change the trade/,
  },
  {
    name: 'the column trigger is dropped, so a plain member can rewrite the trade',
    sql: `DROP TRIGGER enforce_accepted_trade_execute_authority ON public.accepted_trades;`,
    expect: /trigger is installed|CANNOT change target_shares|CANNOT change the action/,
  },
  {
    name: 'the trigger protects nothing, letting a protected column through',
    sql: `CREATE OR REPLACE FUNCTION public.enforce_accepted_trade_execute_authority()
          RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
          BEGIN
            RETURN NEW;
          END $$;`,
    expect: /CANNOT change target_shares|CANNOT change the action|CANNOT revert/,
  },
  {
    name: 'the trigger blocks EVERYTHING, breaking reconciliation',
    sql: `CREATE OR REPLACE FUNCTION public.enforce_accepted_trade_execute_authority()
          RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
          BEGIN
            IF current_user IN ('service_role', 'postgres', 'supabase_admin') THEN RETURN NEW; END IF;
            IF public.user_has_portfolio_execute_authority(NEW.portfolio_id) THEN RETURN NEW; END IF;
            RAISE EXCEPTION 'nope' USING ERRCODE = '42501';
          END $$;`,
    expect: /CAN write the RECONCILIATION fields/,
  },
  /*
   * REMOVED, with the mechanism identified rather than left a mystery:
   *
   *   'the UPDATE policy loses portfolio_in_current_org on the member branch'
   *
   * It does not fail, and the reason is instructive. PostgreSQL applies the
   * table's SELECT policies to an UPDATE that READS any column -- and
   * `UPDATE ... WHERE id = $1` reads `id`. The SELECT policy here is
   * unchanged by this migration and already tests
   * portfolio_in_current_org(portfolio_id), so a caller whose current
   * organization has moved on cannot see the row and the UPDATE matches
   * nothing, whatever the UPDATE policy says.
   *
   * So suite check 23 is real -- a PM whose current organization moved on
   * genuinely cannot reach the trade -- but its cause is the SELECT policy,
   * not the organization test added to the UPDATE policy's member branch.
   *
   * That test stays in the migration as defence in depth: it is correct, it
   * is free, and it stops mattering only for as long as the SELECT policy
   * keeps its own organization test. It is labelled there as such rather than
   * as the control, and no injection claims to prove it, because an injection
   * that cannot be made to fail proves nothing.
   */
]

function main() {
  startCluster()

  runFile(HARNESS)
  check('the isolated harness loads', true)

  loadFixtures()
  check('the fixtures reproduce the current accepted_trades policies', true)

  const probe = runSql(PREFIX_PROBE)
  check('a non-PM committing, rewriting and deleting a trade is REPRODUCED before the migration',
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
      loadFixtures()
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
    loadFixtures()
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

console.log('\n--- accepted_trades: execute authority ---')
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
