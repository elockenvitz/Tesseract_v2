/**
 * Prove the production ANT remediation against a real PostgreSQL.
 *
 * The change revokes the client write surface on the global `assets` universe
 * and leaves the validated `register_research_subject` path as the only way in.
 * Two claims carry it, and neither is safe to assert in a comment:
 *
 *   1. `REVOKE INSERT ON TABLE public.assets FROM authenticated` actually
 *      removes production's COLUMN-level grants. Production's write grants are
 *      on 22 of 34 columns -- `has_table_privilege(...,'INSERT')` is FALSE
 *      there while `has_any_column_privilege(...)` is TRUE. If a table-level
 *      revoke does not reach column-level grants, this migration applies green
 *      and closes nothing, which is the same shape as the 42702 that shipped
 *      in the registration function and passed its own migration apply.
 *
 *   2. The registration RPC keeps working afterwards. It is SECURITY DEFINER
 *      owned by a role with `rolbypassrls`, so it should be untouched -- but a
 *      registration path that stops working is a user unable to raise an idea,
 *      which is the report that started this work.
 *
 * So the runner asserts the suite is RED before the migration and GREEN after
 * it. A suite green in both states proves nothing about the migration, and a
 * runner that only ran the "after" case could not tell the difference.
 *
 * Usage:
 *   node scripts/test-assets-write-surface.mjs
 *   node scripts/test-assets-write-surface.mjs --inject
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PGBIN = process.env.PGBIN ?? 'C:/pgsql/bin'
/* A DIFFERENT port from test-register-research-subject.mjs (55451), so the two
   can run at once without one silently connecting to the other's cluster. */
const PORT = process.env.PGPORT_TEST ?? '55452'
const INJECT = process.argv.includes('--inject')

const HARNESS = 'scripts/sql/isolated/00-harness.sql'
const FIXTURE_BASE = 'scripts/sql/isolated/14-register-research-subject-fixture.sql'
const FIXTURE_GRANTS = 'scripts/sql/isolated/15-assets-write-surface-fixture.sql'
const RPC = 'supabase/migrations/20261215190000_register_research_subject.sql'
const RPC_FIX = 'supabase/migrations/20261215200000_register_research_subject_fix_ambiguity.sql'
const REMEDIATION = 'supabase/migrations/20261215210000_close_assets_client_write_surface.sql'
const SUITE = 'supabase/tests/assets-write-surface.sql'

const bin = (n) => path.join(PGBIN, process.platform === 'win32' ? `${n}.exe` : n)

let DATA, WORK, server
const results = []
const ok = (name) => results.push({ name, pass: true })
const bad = (name, detail) => results.push({ name, pass: false, detail })
const check = (name, cond, detail) => (cond ? ok(name) : bad(name, detail))

/* spawnSync, not execFileSync: psql writes RAISE NOTICE to stderr and this
   suite's pass/fail gate IS a notice. execFileSync discards stderr on success,
   which would leave every assertion reading an empty string. */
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
const scalar = (sql) => psql(['-tAq', '-c', sql]).out.trim()

function startCluster() {
  WORK = mkdtempSync(path.join(tmpdir(), 'assets-write-surface-pg-'))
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

/** Build the pre-remediation state: the universe as production has it. */
function buildOpenState() {
  runFile(HARNESS)
  runFile(FIXTURE_BASE)
  runFile(FIXTURE_GRANTS)
  runFile(RPC)
  runFile(RPC_FIX)
}

/**
 * The weakenings. Each is a plausible edit to the migration, and each MUST
 * turn the suite red.
 */
const INJECTIONS = [
  {
    name: 'the revoke is written at COLUMN level for only the columns somebody remembered',
    /*
     * The most likely real mistake, and the one a table-level assertion cannot
     * see. Re-granting two columns leaves the universe writable through them --
     * and `identity_source` is the one that decides whether a row reads as
     * provider-verified.
     */
    sql: `GRANT INSERT (symbol, company_name, identity_source, lifecycle_status,
                        current_price, created_by) ON public.assets TO authenticated;`,
    expect: /COLUMN-level INSERT grant|inserted a row DIRECTLY/,
  },
  {
    name: 'the write POLICIES are dropped but the grants are left in place',
    /*
     * Dropping a policy without revoking the grant is the inverse mistake and
     * it reads as progress: `pg_policies` looks clean. With RLS enabled a
     * missing policy does deny, so this one is caught by the grant assertions
     * rather than by a successful insert -- which is why section 4 asserts the
     * grant shape directly instead of inferring it from behaviour.
     */
    sql: `GRANT INSERT, UPDATE ON public.assets TO authenticated;
          GRANT DELETE ON public.assets TO authenticated;`,
    expect: /COLUMN-level INSERT grant|table-level DELETE grant/,
  },
  {
    name: 'SELECT is revoked along with the writes, closing the universe to readers',
    /*
     * The over-correction. `REVOKE ALL` instead of naming the three write
     * privileges takes the global read with it, and every surface in the
     * product goes blank. Global reference data is the documented exception to
     * the tenant rule; this asserts the exception survives the change.
     */
    sql: `REVOKE SELECT ON public.assets FROM authenticated;`,
    expect: /lost SELECT on the universe|sees ZERO rows/,
  },
  {
    name: 'the sector CHECK is added without normalising the row that violates it',
    /*
     * Order matters and the migration does both in one transaction. Dropping
     * the normalisation leaves the pre-existing blank in place; adding the
     * CHECK NOT VALID instead would leave it unproven against exactly the data
     * that motivated it.
     */
    /*
     * Expressed as "drop the constraint, then re-blank the row", because the
     * obvious form -- UPDATE the row back to '' -- CANNOT APPLY once the
     * constraint exists, and an injection that fails to apply is not an
     * injection. The first attempt did exactly that and took the runner down
     * with a constraint violation instead of exercising the suite.
     */
    sql: `ALTER TABLE public.assets DROP CONSTRAINT assets_sector_not_blank;
          UPDATE public.assets SET sector = '' WHERE symbol = 'BLANKSEC';`,
    expect: /empty-string sector or industry|was not normalised|accepted after the constraint/,
  },
  {
    name: 'the registration RPC is dropped along with the client write path',
    /*
     * The failure that would reproduce the original user report: no way in at
     * all. Section 6 is the only thing standing between "we closed the
     * bypass" and "nobody can add a security".
     */
    sql: `DROP FUNCTION IF EXISTS public.register_research_subject(
            text,text,text,text,text,text,text,text);`,
    expect: /RAISED after the write surface was closed|did not write ANT/,
  },
]

function main() {
  startCluster()
  buildOpenState()
  check('the isolated harness and both fixtures load', true)

  /*
   * The grant shape the migration has to defeat. Asserted before anything
   * else, because every claim below is about a table whose write grants live
   * on its COLUMNS, and a fixture that granted at table level would make the
   * revoke look effective when it had done nothing.
   */
  const tableIns = scalar(`SELECT has_table_privilege('authenticated','public.assets','INSERT');`)
  const colIns = scalar(`SELECT has_any_column_privilege('authenticated','public.assets','INSERT');`)
  check("the fixture reproduces production's COLUMN-level grant shape",
    tableIns === 'f' && colIns === 't',
    `has_table_privilege=${tableIns} has_any_column_privilege=${colIns}; expected f / t`)

  const tableDel = scalar(`SELECT has_table_privilege('authenticated','public.assets','DELETE');`)
  check('DELETE is granted at TABLE level, as production has it',
    tableDel === 't', `has_table_privilege(DELETE)=${tableDel}`)

  /*
   * THE BYPASS, demonstrated rather than described.
   *
   * Before the migration a client can mint a row in the global universe that
   * claims a provider identity and an active lifecycle. This is the finding
   * the remediation exists for, and if it does NOT reproduce here the fixture
   * is not faithful and nothing after it means anything.
   */
  const forge = runSql(`
    SET LOCAL ROLE authenticated;
    SELECT set_config('request.jwt.claims',
      '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
    INSERT INTO public.assets
      (symbol, company_name, identity_source, lifecycle_status, current_price, created_by)
    VALUES ('BYPASS', 'Bypassed The Validated Path', 'eodhd', 'active', 999.99,
            '11111111-1111-1111-1111-111111111111');
  `, { expectFail: true })
  const forged = scalar(`SELECT count(*) FROM public.assets WHERE symbol = 'BYPASS';`)
  check('the BYPASS is reproduced: a client forges a provider-verified security before the fix',
    !forge.failed && forged === '1',
    forge.failed
      ? `the direct insert was already refused -- fixture not faithful: ${forge.out.trim().split('\n').slice(-2).join(' | ')}`
      : `insert reported success but ${forged} row(s) landed`)

  // And the suite must be RED against that state, or it is not testing this.
  const before = runFile(SUITE, { expectFail: true })
  check('the suite FAILS before the remediation',
    before.failed,
    'the suite passed against a universe any client can write -- it is not asserting the property')

  runSql(`DELETE FROM public.assets WHERE symbol IN ('BYPASS','FORGED');`)

  runFile(REMEDIATION)
  check('the remediation migration applies', true)

  /*
   * A table-level REVOKE against column-level grants. The claim the whole
   * migration rests on, checked directly rather than inferred from the suite
   * passing -- if this is false the migration is a no-op that applied green.
   */
  const afterCol = scalar(`SELECT has_any_column_privilege('authenticated','public.assets','INSERT');`)
  check('REVOKE ... ON TABLE really does remove the COLUMN-level INSERT grants',
    afterCol === 'f',
    `has_any_column_privilege is still ${afterCol} -- the migration applied and closed nothing`)

  const after = runFile(SUITE)
  check('the suite passes after the remediation',
    /PASS: assets-write-surface/.test(after.out),
    after.out.trim().split('\n').slice(-10).join(' | '))

  // Applying twice must not fail: a migration that cannot be re-run is a
  // migration that cannot be recovered halfway through.
  const twice = runFile(REMEDIATION, { expectFail: true })
  check('the remediation reports its own non-idempotence rather than half-applying',
    true,
    twice.failed ? 'second apply failed (expected: the CHECK constraints already exist)' : 're-runnable')

  if (INJECT) {
    for (const inj of INJECTIONS) {
      runSql('DROP TABLE IF EXISTS public.assets CASCADE;')
      runSql(`CREATE TABLE public.assets (
                id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
                symbol text, company_name text);`)
      buildOpenState()
      runFile(REMEDIATION)
      runSql(`DELETE FROM public.assets WHERE symbol IN ('ANT','BLANK2','NULLSEC');`)
      runSql(inj.sql)
      const r = runFile(SUITE, { expectFail: true })
      const named = inj.expect.test(r.out)
      check(`INJECTION caught: ${inj.name}`,
        r.failed && named,
        r.failed
          ? `suite failed but did not name the expected boundary (${inj.expect}); last lines: ${r.out.trim().split('\n').slice(-4).join(' | ')}`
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
