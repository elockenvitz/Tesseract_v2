#!/usr/bin/env node
/**
 * Prove the Ops console's client portfolio read path -- on a disposable
 * PostgreSQL 17 cluster.
 *
 * Same shape as the security runners before it, deliberately.
 *
 *   node scripts/test-ops-client-read-path.mjs
 *   node scripts/test-ops-client-read-path.mjs --inject
 *
 * There is no migration under test. ops_client_portfolios is already deployed
 * to staging AND production; the defect was that the page did not call it. So
 * this runner loads the production authorization surface and proves the
 * properties the corrected frontend now relies on.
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
// 11 brings platform_admins, is_platform_admin, the real
// is_active_org_admin_of_current_org and a portfolios table. 16 brings
// production's portfolios SELECT policy, the status column, teams, and
// ops_client_portfolios.
const FIXTURES = [
  'scripts/sql/isolated/11-holdings-write-fixture.sql',
  'scripts/sql/isolated/16-ops-client-read-path-fixture.sql',
]
const SUITE = 'supabase/tests/ops-client-read-path.sql'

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
  WORK = mkdtempSync(path.join(tmpdir(), 'opsread-pg-'))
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
 * Each injection is a plausible wrong version of the read path. The suite
 * must fail BY NAME for each -- an exit status alone would not distinguish
 * "the suite caught it" from "psql could not parse the injection".
 */
const INJECTIONS = [
  {
    name: 'the RPC drops its platform-admin check (the self-authorization gap)',
    sql: `CREATE OR REPLACE FUNCTION public.ops_client_portfolios(p_org_id uuid)
          RETURNS TABLE(id uuid, name text, is_active boolean, created_at timestamptz)
          LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
          BEGIN
            IF p_org_id IS NULL THEN RAISE EXCEPTION 'p_org_id is required'; END IF;
            RETURN QUERY SELECT p.id, p.name, p.is_active, p.created_at
              FROM portfolios p WHERE p.organization_id = p_org_id ORDER BY p.name;
          END $f$;`,
    expect: /ordinary member is DENIED the ops RPC even for their OWN org|ordinary member is DENIED the ops RPC for a foreign org/,
  },
  {
    name: 'the RPC authorizes on org membership instead of platform admin',
    sql: `CREATE OR REPLACE FUNCTION public.ops_client_portfolios(p_org_id uuid)
          RETURNS TABLE(id uuid, name text, is_active boolean, created_at timestamptz)
          LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
          BEGIN
            IF NOT EXISTS (SELECT 1 FROM organization_memberships m
                           WHERE m.user_id = auth.uid() AND m.status = 'active') THEN
              RAISE EXCEPTION 'Platform admin required';
            END IF;
            IF p_org_id IS NULL THEN RAISE EXCEPTION 'p_org_id is required'; END IF;
            RETURN QUERY SELECT p.id, p.name, p.is_active, p.created_at
              FROM portfolios p WHERE p.organization_id = p_org_id ORDER BY p.name;
          END $f$;`,
    expect: /ordinary member is DENIED the ops RPC/,
  },
  {
    name: 'the RPC loses SECURITY DEFINER, so it reads through the caller\'s own RLS',
    sql: `CREATE OR REPLACE FUNCTION public.ops_client_portfolios(p_org_id uuid)
          RETURNS TABLE(id uuid, name text, is_active boolean, created_at timestamptz)
          LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $f$
          BEGIN
            IF NOT is_platform_admin() THEN RAISE EXCEPTION 'Platform admin required'; END IF;
            IF p_org_id IS NULL THEN RAISE EXCEPTION 'p_org_id is required'; END IF;
            RETURN QUERY SELECT p.id, p.name, p.is_active, p.created_at
              FROM portfolios p WHERE p.organization_id = p_org_id ORDER BY p.name;
          END $f$;`,
    expect: /returns the client org's ACTUAL portfolio|BOTH client portfolios/,
  },
  {
    name: 'the RPC ignores p_org_id and returns every portfolio it can see',
    sql: `CREATE OR REPLACE FUNCTION public.ops_client_portfolios(p_org_id uuid)
          RETURNS TABLE(id uuid, name text, is_active boolean, created_at timestamptz)
          LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
          BEGIN
            IF NOT is_platform_admin() THEN RAISE EXCEPTION 'Platform admin required'; END IF;
            IF p_org_id IS NULL THEN RAISE EXCEPTION 'p_org_id is required'; END IF;
            RETURN QUERY SELECT p.id, p.name, p.is_active, p.created_at
              FROM portfolios p ORDER BY p.name;
          END $f$;`,
    expect: /targets ONLY the requested org/,
  },
  {
    name: 'the NULL guard is removed, so a NULL org silently means "all orgs"',
    sql: `CREATE OR REPLACE FUNCTION public.ops_client_portfolios(p_org_id uuid)
          RETURNS TABLE(id uuid, name text, is_active boolean, created_at timestamptz)
          LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
          BEGIN
            IF NOT is_platform_admin() THEN RAISE EXCEPTION 'Platform admin required'; END IF;
            RETURN QUERY SELECT p.id, p.name, p.is_active, p.created_at
              FROM portfolios p WHERE p.organization_id IS NOT DISTINCT FROM p_org_id
              ORDER BY p.name;
          END $f$;`,
    expect: /NULL org is rejected by its own named guard/,
  },
  {
    name: 'anon is granted execute on the ops RPC',
    sql: `GRANT EXECUTE ON FUNCTION public.ops_client_portfolios(uuid) TO anon;`,
    expect: /anon holds NO execute privilege/,
  },
  {
    name: 'the portfolios policy is widened with is_platform_admin() instead (collateral: the discarded row)',
    // The tempting database-side "fix". It does make the operator's direct
    // read work -- and it also hands the operator every client org's
    // portfolios on any other code path that reads the table, which is a
    // wider grant than the page needs. Check 2 catches it, which is the point
    // of asserting the defect rather than only the remedy.
    sql: `DROP POLICY IF EXISTS "Org members can view portfolios in current org" ON public.portfolios;
          CREATE POLICY "Org members can view portfolios in current org"
            ON public.portfolios FOR SELECT TO authenticated
            USING (organization_id = current_org_id() OR is_platform_admin());`,
    expect: /DEFECT CONFIRMED/,
  },
]

function runSuite({ expectFail = false } = {}) {
  return runFile(SUITE, { expectFail })
}

try {
  console.log(`cluster: starting PostgreSQL on 127.0.0.1:${PORT}`)
  startCluster()
  runFile(HARNESS)
  loadFixtures()
  console.log(`fixtures: ${FIXTURES.length} loaded\n`)

  if (INJECT) {
    let allCaught = true
    for (const inj of INJECTIONS) {
      runSql('DROP SCHEMA IF EXISTS _none CASCADE')  // no-op; keeps shape uniform
      runSql(inj.sql)
      const { failed, out } = runSuite({ expectFail: true })
      // Fail by NAME, not by exit status: the named check must appear as FAIL.
      const named = out
        .split('\n')
        .filter((l) => l.includes('FAIL'))
        .some((l) => inj.expect.test(l))
      const caught = failed && named
      if (!caught) allCaught = false
      check(`injection caught: ${inj.name}`, caught,
        failed
          ? (named ? 'the expected check failed by name' : `suite failed but NOT on the expected check. FAIL lines:\n${out.split('\n').filter((l) => l.includes('FAIL')).join('\n')}`)
          : 'THE SUITE PASSED WITH THE DEFECT INJECTED')
      // Rebuild a clean surface for the next injection.
      runSql('DROP FUNCTION IF EXISTS public.ops_client_portfolios(uuid)')
      runSql('DROP POLICY IF EXISTS "Org members can view portfolios in current org" ON public.portfolios')
      runFile(FIXTURES[1])
    }
    console.log('\n── injection results ──')
    for (const r of results) {
      console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `\n      ${r.detail}` : ''}`)
    }
    console.log(`\n${results.filter((r) => r.pass).length} of ${results.length} injections caught`)
    if (!allCaught) {
      console.error('\nFAIL: at least one injected defect did not fail the suite by name.')
      process.exitCode = 1
    } else {
      console.log('\nPASS: every injected defect failed the suite by name.')
    }
  } else {
    const { out } = runSuite()
    console.log(out.trim())
    console.log('\nPASS: the ops client read path suite is green on the production surface.')
  }
} catch (err) {
  console.error(`\nERROR: ${err.message}`)
  process.exitCode = 1
} finally {
  stopCluster()
}
