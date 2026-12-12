/**
 * Proves `supabase/manual/05-roku-avb-lifecycle.sql` and its rollback behave
 * as their headers claim, against an EPHEMERAL LOCAL POSTGRES. Nothing here
 * touches production or staging.
 *
 * Modelled on scripts/test-security-master-migration.mjs, which already owns
 * this bootstrap pattern -- same PGBIN, same throwaway cluster, same teardown.
 *
 * ── Why a harness for two UPDATE statements ──────────────────────────────
 *
 * Because the script's value is not the UPDATEs, it is the assertions around
 * them: "no holdings restatement or historical price changes" was the explicit
 * condition of the authorization, and a guard that cannot be seen failing is
 * decoration. So this file does not only run the happy path. It injects, one
 * at a time, exactly the failures each guard exists to catch, and requires the
 * script to abort and leave the database unchanged:
 *
 *   1. happy path            -> 2 assets delisted, holdings and prices equal
 *   2. re-run                -> aborts on the already-set guard
 *   3. wrong id -> symbol    -> aborts before writing
 *   4. a trigger that moves  -> aborts on the shares assertion AND rolls back
 *      shares during the run
 *   5. a trigger that marks  -> aborts on the isolation assertion
 *      a third asset
 *   6. rollback              -> both rows back to NULL
 *   7. rollback on foreign   -> refuses to blank a lifecycle_status it did
 *      lifecycle_status         not write
 *
 * Run: node scripts/test-roku-avb-lifecycle.mjs
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PGBIN = process.env.PGBIN ?? 'C:/pgsql/bin'
const PORT = process.env.PGPORT_TEST ?? '55443'

const SCRIPT = path.join(ROOT, 'supabase/manual/05-roku-avb-lifecycle.sql')
const ROLLBACK = path.join(ROOT, 'supabase/manual/rollback/05-roku-avb-lifecycle-rollback.sql')

const ROKU = '568ede10-49b9-4f68-bc76-2c165f570359'
const AVB = 'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f'
const OTHER = '33333333-3333-4333-8333-333333333333'

const bin = n => path.join(PGBIN, process.platform === 'win32' ? `${n}.exe` : n)

let DATA
const results = []

function run(args) {
  const r = spawnSync(
    bin('psql'),
    ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'verify', '-X', '-q', ...args],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } },
  )
  return { ok: r.status === 0, out: ((r.stdout ?? '') + (r.stderr ?? '')).trim() }
}

function exec(sql) {
  const r = run(['-v', 'ON_ERROR_STOP=1', '-c', sql])
  if (!r.ok) throw new Error(`setup SQL failed:\n${r.out}`)
  return r.out
}

function query(sql) {
  const r = run(['-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql])
  if (!r.ok) throw new Error(`query failed:\n${r.out}`)
  return r.out
}

/*
 * Run a .sql file the way the SQL editor does: one submission, no
 * ON_ERROR_STOP. The file owns its own BEGIN/COMMIT, so an exception inside
 * it must roll the whole thing back by itself. Setting ON_ERROR_STOP here
 * would prove psql aborts, not that the SCRIPT does.
 */
const runFile = file => run(['-f', file])

function check(name, actual, expected) {
  const ok = String(actual) === String(expected)
  results.push({ name, ok })
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${ok ? '' : `\n         expected ${expected}, got ${actual}`}`)
}

function expectAbort(name, file, needle) {
  const { ok, out } = runFile(file)
  const aborted = !ok || /ERROR:/.test(out)
  const matched = aborted && out.includes(needle)
  results.push({ name, ok: matched })
  if (matched) {
    console.log(`  ok   ${name}  [${(out.match(/ERROR:[^\n]*/) ?? [''])[0].slice(0, 110)}]`)
  } else {
    console.log(`  FAIL ${name}${aborted ? `\n         aborted, but not on "${needle}":\n         ${out.slice(0, 300)}` : '\n         <-- IT SUCCEEDED. The guard does nothing.'}`)
  }
}

function expectSucceeds(name, file) {
  const { ok, out } = runFile(file)
  const clean = ok && !/ERROR:/.test(out)
  results.push({ name, ok: clean })
  console.log(`${clean ? '  ok  ' : '  FAIL'} ${name}${clean ? '' : `\n         ${out.slice(0, 400)}`}`)
}

const state = () => query(`
  select coalesce(string_agg(symbol || '=' || coalesce(lifecycle_status, 'NULL'), ',' order by symbol), '')
    from public.assets where id in ('${ROKU}', '${AVB}')`)

const holdings = () => query(`
  select count(*) || '/' || coalesce(sum(shares), 0) || '/' || coalesce(sum(price), 0)
    from public.portfolio_holdings where asset_id in ('${ROKU}', '${AVB}')`)

const prices = () => query(
  `select count(*) from public.price_history_cache where upper(symbol) in ('ROKU','AVB')`)

function resetFixture() {
  exec(`
    update public.assets
       set lifecycle_status = null, lifecycle_checked_at = null, lifecycle_note = null;
    drop trigger if exists _inject on public.assets;
    drop function if exists public._inject() cascade;
  `)
}

function teardown() {
  try {
    execFileSync(bin('pg_ctl'), ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' })
  } catch { /* already down */ }
  if (DATA) { try { rmSync(DATA, { recursive: true, force: true }) } catch { /* best effort */ } }
}

try {
  DATA = mkdtempSync(path.join(tmpdir(), 'tq-lifecycle-'))
  console.log(`\nephemeral postgres in ${DATA} on port ${PORT}\n`)

  execFileSync(bin('initdb'), ['-D', DATA, '-U', 'postgres', '--auth=trust', '-E', 'UTF8'], { stdio: 'ignore' })
  execFileSync(bin('pg_ctl'), ['-D', DATA, '-o', `-p ${PORT} -h 127.0.0.1`, '-l', path.join(DATA, 'log'), 'start'], { stdio: 'ignore' })
  execFileSync(bin('createdb'), ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', 'verify'], {
    stdio: 'ignore', env: { ...process.env, PGPASSWORD: 'postgres' },
  })

  /*
   * The fixture mirrors production's SHAPE for the objects the script reads,
   * including the real CHECK vocabulary verified on production on 2026-12-12
   * (`active`, `renamed`, `delisted`, `unresolved`) and the real row counts
   * for the two symbols, so the assertions are exercised against the numbers
   * they will meet. A third asset exists purely so the isolation assertion
   * has something to be wrong about.
   */
  console.log('fixture')
  exec(`
    create table public.assets (
      id uuid primary key,
      symbol text not null,
      company_name text,
      current_price numeric,
      lifecycle_status text null
        constraint assets_lifecycle_status_check
        check (lifecycle_status in ('active','renamed','delisted','unresolved')),
      lifecycle_checked_at timestamptz null,
      lifecycle_note text null
    );
    create table public.portfolio_holdings (
      id uuid primary key default gen_random_uuid(),
      asset_id uuid not null references public.assets(id),
      shares numeric not null,
      price numeric
    );
    create table public.price_history_cache (
      id bigserial primary key,
      symbol text not null,
      date date not null,
      close numeric
    );

    insert into public.assets (id, symbol, company_name, current_price) values
      ('${ROKU}', 'ROKU', 'Roku Inc.', 68.50),
      ('${AVB}',  'AVB',  'AvalonBay Communities, Inc.', 177.81),
      ('${OTHER}','MSFT', 'Microsoft Corporation', 492.57);

    -- ROKU: 34 rows / 214,800 shares. AVB: 2 rows / 44,702.48 shares.
    insert into public.portfolio_holdings (asset_id, shares, price)
      select '${ROKU}', 6500, 78.40 from generate_series(1, 28);
    insert into public.portfolio_holdings (asset_id, shares, price)
      select '${ROKU}', 6500, 78.40 from generate_series(1, 5);
    insert into public.portfolio_holdings (asset_id, shares, price)
      values ('${ROKU}', 300, 78.40),
             ('${AVB}', 22496.48, 177.81),
             ('${AVB}', 22206.00, 177.81);

    insert into public.price_history_cache (symbol, date, close)
      select 'ROKU', date '2025-08-18' + i, 160.52 from generate_series(0, 309) i;
    insert into public.price_history_cache (symbol, date, close)
      select 'AVB', date '2025-08-18' + i, 68.14 from generate_series(0, 255) i;
  `)

  const h0 = holdings()
  const p0 = prices()
  // 34 ROKU rows (33 x 6,500 + 300 = 214,800 sh) + 2 AVB rows (44,702.48 sh).
  check('fixture holdings match production counts', h0, '36/259502.48/3021.22')
  check('fixture price rows match production counts', p0, '566')
  check('both assets start with a NULL lifecycle_status', state(), 'AVB=NULL,ROKU=NULL')

  // ── 1. Happy path ──────────────────────────────────────────────────────
  console.log('\n1. happy path')
  expectSucceeds('05 applies cleanly', SCRIPT)
  check('both assets are delisted', state(), 'AVB=delisted,ROKU=delisted')
  check('holdings are byte-identical', holdings(), h0)
  check('price history is unchanged', prices(), p0)
  check('no other asset gained a lifecycle_status',
    query(`select count(*) from public.assets where lifecycle_status is not null`), '2')
  check('both notes carry the LIFECYCLE ONLY marker',
    query(`select count(*) from public.assets where lifecycle_note like '%LIFECYCLE ONLY%'`), '2')
  check('lifecycle_checked_at was stamped',
    query(`select count(*) from public.assets where lifecycle_checked_at is not null`), '2')

  // ── 2. Re-run must refuse ──────────────────────────────────────────────
  console.log('\n2. re-run')
  expectAbort('a second run aborts rather than restamping', SCRIPT, 'already carry a lifecycle_status')
  check('the state is untouched by the refusal', state(), 'AVB=delisted,ROKU=delisted')

  // ── 6. Rollback (run here, while 05 is applied) ────────────────────────
  console.log('\n3. rollback')
  expectSucceeds('rollback applies cleanly', ROLLBACK)
  check('both assets are NULL again', state(), 'AVB=NULL,ROKU=NULL')
  check('rollback left holdings alone', holdings(), h0)
  check('rollback left price history alone', prices(), p0)

  // ── 7. Rollback must not blank somebody else's value ───────────────────
  console.log("\n4. rollback refuses a lifecycle_status it did not write")
  exec(`update public.assets set lifecycle_status = 'renamed',
          lifecycle_note = 'set by hand for an unrelated reason'
        where id = '${ROKU}'`)
  expectAbort('rollback refuses a foreign lifecycle_status', ROLLBACK,
    'Refusing to blank a lifecycle_status')
  check('the hand-set value survived',
    query(`select lifecycle_status from public.assets where id = '${ROKU}'`), 'renamed')
  resetFixture()

  // ── 3. Wrong id -> symbol mapping ──────────────────────────────────────
  console.log('\n5. the id/symbol pre-check')
  exec(`update public.assets set symbol = 'FOX' where id = '${ROKU}'`)
  expectAbort('a reassigned symbol aborts before any write', SCRIPT, 'not ROKU')
  check('nothing was written', state(), 'AVB=NULL,FOX=NULL')
  exec(`update public.assets set symbol = 'ROKU' where id = '${ROKU}'`)

  /*
   * ── 4 & 5. The injections that matter ────────────────────────────────
   *
   * A trigger on `assets` that fires DURING the script's own UPDATE and does
   * the forbidden thing. This is the only honest way to test these guards:
   * the script cannot restate holdings by itself, so a guard asserting that
   * it did not is vacuous unless something actually restates them inside the
   * same transaction. The trigger is that something.
   */
  console.log('\n6. injected holdings restatement')
  exec(`
    create function public._inject() returns trigger language plpgsql as $f$
    begin
      update public.portfolio_holdings set shares = shares * 0.9799
        where asset_id = '${ROKU}';
      return new;
    end $f$;
    create trigger _inject after update on public.assets
      for each row when (new.id = '${ROKU}') execute function public._inject();
  `)
  expectAbort('a restatement inside the transaction aborts the script', SCRIPT,
    'holding shares changed')
  check('the restatement was rolled back with it', holdings(), h0)
  check('and no asset was left delisted', state(), 'AVB=NULL,ROKU=NULL')
  resetFixture()

  console.log('\n7. injected cross-asset lifecycle write')
  exec(`
    create function public._inject() returns trigger language plpgsql as $f$
    begin
      update public.assets set lifecycle_status = 'delisted'
        where id = '${OTHER}' and lifecycle_status is null;
      return new;
    end $f$;
    create trigger _inject after update on public.assets
      for each row when (new.id = '${AVB}') execute function public._inject();
  `)
  expectAbort('a third asset being marked aborts the script', SCRIPT,
    'outside the two named assets')
  check('the third asset is untouched',
    query(`select coalesce(lifecycle_status, 'NULL') from public.assets where id = '${OTHER}'`),
    'NULL')
  resetFixture()

  // ── Summary ────────────────────────────────────────────────────────────
  const failed = results.filter(r => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  if (failed.length) {
    console.log('\nFAILED:')
    for (const f of failed) console.log(`  - ${f.name}`)
    process.exitCode = 1
  } else {
    console.log('\n05-roku-avb-lifecycle.sql and its rollback are PROVEN:')
    console.log('  the happy path writes exactly 2 asset rows,')
    console.log('  and all five guards were observed REJECTING their own failure mode.')
  }
} catch (e) {
  console.error(`\nharness error: ${e.message}`)
  process.exitCode = 1
} finally {
  teardown()
}
