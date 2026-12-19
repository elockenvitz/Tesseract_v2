/**
 * Prove register_research_subject against a real PostgreSQL, not a mock.
 *
 * This exists because the function shipped broken and nothing in the
 * repository could see it. Every component test mocks `supabase.rpc`, so they
 * assert the arguments the client SENDS and never execute one line of the SQL.
 * `ON CONFLICT (symbol)` raised 42702 on every single call -- `RETURNS TABLE
 * (... symbol text ...)` declares a PL/pgSQL variable of that name -- and the
 * user saw "The security could not be added. Try again." with nothing written.
 *
 * So the FIRST thing this runner does, before applying the fix, is reproduce
 * that failure against the unfixed migration. A run where the original does
 * NOT fail means the fixture is not faithful and nothing after it means
 * anything, so that case is reported as a failure.
 *
 * Usage:
 *   node scripts/test-register-research-subject.mjs
 *   node scripts/test-register-research-subject.mjs --inject
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PGBIN = process.env.PGBIN ?? 'C:/pgsql/bin'
const PORT = process.env.PGPORT_TEST ?? '55451'
const INJECT = process.argv.includes('--inject')

const HARNESS = 'scripts/sql/isolated/00-harness.sql'
const FIXTURE = 'scripts/sql/isolated/14-register-research-subject-fixture.sql'
const ORIGINAL = 'supabase/migrations/20261215190000_register_research_subject.sql'
const FIX = 'supabase/migrations/20261215200000_register_research_subject_fix_ambiguity.sql'
const SUITE = 'supabase/tests/register-research-subject.sql'

const bin = (n) => path.join(PGBIN, process.platform === 'win32' ? `${n}.exe` : n)

let DATA, WORK, server
const results = []
const ok = (name) => results.push({ name, pass: true })
const bad = (name, detail) => results.push({ name, pass: false, detail })
const check = (name, cond, detail) => (cond ? ok(name) : bad(name, detail))

/**
 * spawnSync and not execFileSync: psql writes RAISE NOTICE to stderr, and this
 * suite's pass/fail gate IS a notice. execFileSync discards stderr on success,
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
  WORK = mkdtempSync(path.join(tmpdir(), 'register-subject-pg-'))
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
 * The shipped defect, as a probe.
 *
 * Deliberately reported as a failure when it does NOT fire: the whole value of
 * this runner is that it can observe the error that reached a user, and a
 * fixture in which `ON CONFLICT (symbol)` resolves cleanly is a fixture whose
 * `assets` table does not carry a column called `symbol`.
 */
const DEFECT_PROBE = `
DO $probe$
DECLARE v_err text; v_state text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
  BEGIN
    PERFORM public.register_research_subject('ANT', 'Anthropic, PBC', 'NASDAQ');
    RAISE EXCEPTION 'FIXTURE NOT FAITHFUL: the unfixed function SUCCEEDED, so the ambiguity it shipped with cannot be observed here';
  EXCEPTION WHEN ambiguous_column THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
    RAISE NOTICE 'SHIPPED DEFECT REPRODUCED: % (sqlstate %)', v_err, v_state;
  END;
END $probe$;
`

/**
 * The weakenings. Each is a plausible edit, and each MUST turn the suite red.
 */
const INJECTIONS = [
  {
    name: 'the conflict target goes back to the bare column name',
    sql: `CREATE OR REPLACE FUNCTION public.register_research_subject(
            p_symbol text, p_company_name text, p_exchange text DEFAULT NULL,
            p_asset_type text DEFAULT NULL, p_currency text DEFAULT NULL,
            p_mic text DEFAULT NULL, p_isin text DEFAULT NULL,
            p_identity_source text DEFAULT NULL)
          RETURNS TABLE (asset_id uuid, symbol text, created boolean,
                         provisional boolean, conflict text)
          LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
          DECLARE v_id uuid;
          BEGIN
            INSERT INTO public.assets (symbol, company_name, created_by)
            VALUES (upper(p_symbol), p_company_name, auth.uid())
            ON CONFLICT (symbol) DO NOTHING
            RETURNING id INTO v_id;
            RETURN QUERY SELECT v_id, upper(p_symbol), true, true, NULL::text;
          END $f$;`,
    expect: /RAISED|ambiguous/,
  },
  {
    /*
     * The FUNCTION has to be weakened, not the data.
     *
     * The first version of this injection UPDATEd `assets` to set
     * identity_source = 'bloomberg' on an existing row. It proved nothing: the
     * suite registers FAKE1 itself on every run, so the row the injection
     * touched was replaced before the check ran, and the suite passed. An
     * injection that leaves the code intact is not an injection.
     */
    name: 'the provenance rule trusts the identity_source the CALLER supplies',
    sql: `CREATE OR REPLACE FUNCTION public.register_research_subject(
            p_symbol text, p_company_name text, p_exchange text DEFAULT NULL,
            p_asset_type text DEFAULT NULL, p_currency text DEFAULT NULL,
            p_mic text DEFAULT NULL, p_isin text DEFAULT NULL,
            p_identity_source text DEFAULT NULL)
          RETURNS TABLE (asset_id uuid, symbol text, created boolean,
                         provisional boolean, conflict text)
          LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
          #variable_conflict use_column
          DECLARE v_id uuid; v_src text;
          BEGIN
            IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
            IF public.current_org_id() IS NULL THEN
              RAISE EXCEPTION 'no_active_organization'; END IF;
            v_src := coalesce(nullif(btrim(p_identity_source), ''), 'user_provisional');
            INSERT INTO public.assets (symbol, company_name, exchange,
                                       identity_source, lifecycle_status, created_by)
            VALUES (upper(p_symbol), p_company_name, p_exchange,
                    v_src, 'unresolved', auth.uid())
            ON CONFLICT ON CONSTRAINT assets_symbol_key DO NOTHING
            RETURNING id INTO v_id;
            RETURN QUERY SELECT v_id, upper(p_symbol), v_id IS NOT NULL,
                                (v_src = 'user_provisional'), NULL::text;
          END $f$;`,
    expect: /a caller claiming identity_source=bloomberg got/,
  },
  {
    name: 'the rate limit counts provider-resolved rows too, so the cap arrives early',
    sql: `INSERT INTO public.assets (symbol, company_name, identity_source, created_by)
          SELECT 'PAD' || g, 'Padding ' || g, 'user_provisional',
                 '22222222-2222-2222-2222-222222222222'
            FROM generate_series(1, 12) g;`,
    expect: /rate limited by the first user|rate_limited/,
  },
  {
    name: 'anon is granted EXECUTE (the PostgreSQL default for a new function)',
    sql: `GRANT EXECUTE ON FUNCTION public.register_research_subject(
            text,text,text,text,text,text,text,text) TO anon;`,
    expect: /anon can EXECUTE/,
  },
]

function main() {
  startCluster()

  runFile(HARNESS)
  check('the isolated harness loads', true)

  runFile(FIXTURE)
  check('the fixture reproduces the live assets shape', true)

  // The constraint the fix depends on must be a CONSTRAINT, not just an index,
  // or `ON CONFLICT ON CONSTRAINT` would not compile and the fixture would be
  // quietly wrong in the one way that matters.
  const con = runSql(`SELECT contype FROM pg_constraint WHERE conname = 'assets_symbol_key';`)
  check("assets_symbol_key is a UNIQUE CONSTRAINT in the fixture, as it is live",
    /\bu\b/.test(con.out), con.out.trim())

  runFile(ORIGINAL)
  check('the ORIGINAL migration applies (it compiled fine -- that was the problem)', true)

  const defect = runSql(DEFECT_PROBE)
  check('the shipped 42702 ambiguity is REPRODUCED before the fix',
    /SHIPPED DEFECT REPRODUCED/.test(defect.out),
    defect.out.trim().split('\n').slice(-3).join(' | '))

  // And the suite must be red against the original, or it is not testing this.
  const before = runFile(SUITE, { expectFail: true })
  check('the suite FAILS against the original migration',
    before.failed, 'the suite passed against a function that raises on every call')

  runFile(FIX)
  check('the fix applies', true)

  runFile(FIX)
  check('the fix is re-runnable', true)

  const after = runFile(SUITE)
  check('the suite passes against the fixed function',
    /PASS: register-research-subject/.test(after.out),
    after.out.trim().split('\n').slice(-8).join(' | '))

  if (INJECT) {
    for (const inj of INJECTIONS) {
      // Reset to a known-good state before each weakening, so one injection
      // cannot mask or amplify the next.
      runSql('DROP TABLE IF EXISTS public.assets CASCADE;')
      runSql(`CREATE TABLE public.assets (
                id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
                symbol text, company_name text);`)
      runFile(FIXTURE)
      runFile(ORIGINAL)
      runFile(FIX)
      runSql(inj.sql)
      const r = runFile(SUITE, { expectFail: true })
      const named = inj.expect.test(r.out)
      check(`INJECTION caught: ${inj.name}`,
        r.failed && named,
        r.failed
          ? `suite failed but did not name the expected boundary (${inj.expect})`
          : 'suite PASSED despite the weakening -- the check is decoration')
    }
  }
}

try {
  main()
} catch (e) {
  bad('runner completed', String(e && e.message ? e.message : e))
} finally {
  stopCluster()
}

const failed = results.filter((r) => !r.pass)
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : `\n      ${r.detail ?? ''}`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
if (!INJECT) {
  console.log('Run with --inject to prove each check fails when it should.')
}
process.exit(failed.length === 0 ? 0 : 1)
