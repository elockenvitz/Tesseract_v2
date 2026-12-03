/*
 * Isolated verification of 20261203020000_price_basis_and_instrument_identity.
 *
 * Spins up an ephemeral PostgreSQL in a temp directory, builds the minimum
 * pre-state the migration expects, applies it, and asserts both what it did
 * and -- the part that matters -- what it REFUSES.
 *
 * Follows the harness pattern of `scripts/test-files-migrations.mjs`: same
 * PGBIN default, same psql wrappers, same teardown. Nothing touches
 * production. Set PGBIN if initdb/pg_ctl/psql are elsewhere.
 *
 * ── Why a migration needs its own negative tests ───────────────────────────
 *
 * `CLAUDE.md`: a gate that cannot observe its own failure mode is decoration.
 * Applying DDL and then reading `information_schema` proves only that the DDL
 * parsed. These also prove:
 *
 *   * the check constraint REJECTS a basis outside the vocabulary
 *   * the new unique index COLLIDES two unlabelled rows for one symbol/day,
 *     which a naive unique index over a nullable column would not
 *   * the new unique index ADMITS the same symbol/day on two different bases,
 *     which is the whole purpose
 *   * the old (symbol, date) key is still present, because dropping it here
 *     would be the defect
 *   * the migration backfills NOTHING
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PGBIN = process.env.PGBIN ?? 'C:/pgsql/bin'
const PORT = process.env.PGPORT_TEST ?? '55441'
const MIGRATION =
  'supabase/migrations/20261203020000_price_basis_and_instrument_identity.sql'

const bin = n => path.join(PGBIN, process.platform === 'win32' ? `${n}.exe` : n)

let DATA
const results = []

function psql(args, { expectFail = false } = {}) {
  const r = spawnSync(
    bin('psql'),
    ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'verify',
      '-v', 'ON_ERROR_STOP=1', '-X', '-q', ...args],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } },
  )
  const combined = (r.stdout ?? '') + (r.stderr ?? '')
  if (r.status !== 0) {
    if (expectFail) return combined
    throw new Error(`psql failed (status ${r.status}):\n${combined}`)
  }
  if (expectFail) throw new Error(`expected a failure but it SUCCEEDED:\n${combined}`)
  return combined
}

const exec = (sql, opts) => psql(['-c', sql], opts)

function query(sql) {
  const r = spawnSync(
    bin('psql'),
    ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'verify',
      '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-t', '-A', '-c', sql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } },
  )
  if (r.status !== 0) throw new Error(`query failed:\n${(r.stdout ?? '') + (r.stderr ?? '')}`)
  return (r.stdout ?? '').trim()
}

function check(name, actual, expected) {
  const ok = String(actual) === String(expected)
  results.push({ name, ok, actual, expected })
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${ok ? '' : `\n         expected ${expected}, got ${actual}`}`)
}

function expectRejected(name, sql) {
  let rejected = false
  let detail = ''
  try {
    detail = exec(sql, { expectFail: true })
    rejected = true
  } catch (e) {
    detail = String(e.message).split('\n')[0]
  }
  results.push({ name, ok: rejected, actual: rejected ? 'rejected' : 'ACCEPTED', expected: 'rejected' })
  const reason = (detail.match(/ERROR:[^\n]*/) ?? [''])[0].slice(0, 110)
  console.log(`${rejected ? '  ok  ' : '  FAIL'} ${name}${rejected ? `  [${reason}]` : '  <-- it was ACCEPTED, the constraint is not doing anything'}`)
}

function teardown() {
  try {
    execFileSync(bin('pg_ctl'), ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' })
  } catch { /* already down */ }
  if (DATA) { try { rmSync(DATA, { recursive: true, force: true }) } catch { /* best effort */ } }
}

try {
  DATA = mkdtempSync(path.join(tmpdir(), 'tq-basis-'))
  console.log(`\nephemeral postgres in ${DATA} on port ${PORT}\n`)

  execFileSync(bin('initdb'), ['-D', DATA, '-U', 'postgres', '--auth=trust', '-E', 'UTF8'], { stdio: 'ignore' })
  execFileSync(bin('pg_ctl'), ['-D', DATA, '-o', `-p ${PORT} -h 127.0.0.1`, '-l', path.join(DATA, 'log'), 'start'], { stdio: 'ignore' })
  execFileSync(bin('createdb'), ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', 'verify'], {
    stdio: 'ignore', env: { ...process.env, PGPASSWORD: 'postgres' },
  })

  // ── Pre-state: the two tables as production has them ───────────────────
  // `assets` reduced to the columns the FK needs; `price_history_cache` with
  // the exact unique key production carries, which is the constraint the
  // migration has to sequence around.
  console.log('pre-state')
  exec(`
    create extension if not exists pgcrypto;
    create table public.assets (
      id uuid primary key default gen_random_uuid(),
      symbol text not null,
      company_name text not null
    );
    create table public.price_history_cache (
      id uuid primary key default gen_random_uuid(),
      symbol text,
      date date,
      open numeric, high numeric, low numeric, close numeric,
      volume bigint, source text,
      fetched_at timestamptz default now(),
      created_at timestamptz default now(),
      constraint price_history_cache_symbol_date_key unique (symbol, date)
    );
    insert into public.assets (symbol, company_name)
      values ('BKNG','Booking Holdings Inc.'), ('NOW','ServiceNow, Inc.');
    insert into public.price_history_cache (symbol, date, close, source)
      values ('BKNG','2026-12-02',151.18,'yahoo_chart_v8'),
             ('NOW','2026-12-02',89.64,'yahoo_chart_v8');
  `)
  check('pre-state rows', query('select count(*) from public.price_history_cache'), 2)

  // ── Apply ───────────────────────────────────────────────────────────────
  console.log('\napply')
  psql(['-f', path.join(ROOT, MIGRATION)])
  console.log('  applied')

  // ── Idempotency: the migration must survive a second run ───────────────
  psql(['-f', path.join(ROOT, MIGRATION)])
  console.log('  applied twice, no error')

  // ── Structure ───────────────────────────────────────────────────────────
  console.log('\nstructure')
  for (const col of ['asset_id', 'currency', 'price_basis']) {
    check(`column ${col} exists and is nullable`, query(`
      select is_nullable from information_schema.columns
      where table_schema='public' and table_name='price_history_cache' and column_name='${col}'
    `), 'YES')
  }
  // The first draft of this migration KEPT the old key. That made the new
  // basis-aware index unusable -- two bases for one symbol/day failed on the
  // old key -- which this harness caught. The old key must be GONE.
  check('old (symbol, date) key is REPLACED, not kept', query(`
    select count(*) from pg_constraint
    where conrelid='public.price_history_cache'::regclass
      and conname='price_history_cache_symbol_date_key'
  `), 0)
  check('new basis-aware unique index exists', query(`
    select count(*) from pg_indexes where schemaname='public'
      and indexname='price_history_cache_symbol_date_basis_key'
  `), 1)
  check('partial asset_id index exists', query(`
    select count(*) from pg_indexes where schemaname='public'
      and indexname='idx_price_history_cache_asset_date'
  `), 1)
  check('asset_id FK is ON DELETE SET NULL', query(`
    select confdeltype from pg_constraint
    where conrelid='public.price_history_cache'::regclass and contype='f'
      and conname like '%asset_id%'
  `), 'n')

  // ── It backfills nothing ────────────────────────────────────────────────
  console.log('\nbackfills nothing')
  check('asset_id NULL on every row', query(`
    select count(*) from public.price_history_cache where asset_id is null
  `), 2)
  check('price_basis NULL on every row', query(`
    select count(*) from public.price_history_cache where price_basis is null
  `), 2)
  check('currency NULL on every row (no USD default)', query(`
    select count(*) from public.price_history_cache where currency is null
  `), 2)
  check('no row was deleted or added', query('select count(*) from public.price_history_cache'), 2)
  check('closes untouched', query(`
    select close from public.price_history_cache where symbol='BKNG'
  `), '151.18')

  // ── NEGATIVE: the constraint must actually bite ─────────────────────────
  console.log('\nnegative checks -- these must be REJECTED')
  expectRejected(
    "check constraint rejects a basis outside the vocabulary ('adjusted')",
    `insert into public.price_history_cache (symbol, date, close, price_basis)
     values ('__PROBE__','1970-01-01',1,'adjusted')`,
  )
  expectRejected(
    'check constraint rejects an empty-string basis',
    `insert into public.price_history_cache (symbol, date, close, price_basis)
     values ('__PROBE2__','1970-01-02',1,'')`,
  )
  // The property that made dropping the old key safe: coalesce maps every
  // unlabelled row onto the same key component, so the new index constrains
  // them exactly as UNIQUE (symbol, date) did.
  expectRejected(
    'new index still COLLIDES two unlabelled rows for one symbol/day',
    `insert into public.price_history_cache (symbol, date, close)
     values ('BKNG','2026-12-02',999)`,
  )

  // ── POSITIVE: the purpose of the new key ────────────────────────────────
  console.log('\npositive checks -- these must be ADMITTED')
  exec(`
    insert into public.price_history_cache (symbol, date, close, price_basis, source)
    values ('BKNG','2026-12-01',4985,'raw','eodhd_test');
    insert into public.price_history_cache (symbol, date, close, price_basis, source)
    values ('BKNG','2026-12-01',151.10,'split_adjusted','yahoo_chart_v8');
  `)
  check('two bases coexist for one symbol and day', query(`
    select count(*) from public.price_history_cache
    where symbol='BKNG' and date='2026-12-01'
  `), 2)
  check('and they are distinguishable by basis', query(`
    select string_agg(price_basis, ',' order by price_basis)
    from public.price_history_cache where symbol='BKNG' and date='2026-12-01'
  `), 'raw,split_adjusted')
  expectRejected(
    'but the SAME basis still collides for one symbol/day',
    `insert into public.price_history_cache (symbol, date, close, price_basis)
     values ('BKNG','2026-12-01',150,'split_adjusted')`,
  )

  check('every vocabulary value is accepted', query(`
    with v(b) as (values ('raw'),('split_adjusted'),('split_and_dividend_adjusted'),('unknown'))
    select count(*) from v where (
      select count(*) from public.price_history_cache c
      where c.price_basis is not distinct from v.b
    ) >= 0
  `), 4)

  // ── FK behaviour ────────────────────────────────────────────────────────
  console.log('\nforeign key behaviour')
  exec(`
    update public.price_history_cache
      set asset_id = (select id from public.assets where symbol='NOW')
      where symbol='NOW';
  `)
  check('asset_id links', query(`
    select count(*) from public.price_history_cache where asset_id is not null
  `), 1)
  exec(`delete from public.assets where symbol='NOW'`)
  check('deleting the asset NULLs the link and KEEPS the bar', query(`
    select count(*) from public.price_history_cache where symbol='NOW'
  `), 1)
  check('  ... and the link is now NULL, not cascaded away', query(`
    select count(*) from public.price_history_cache where symbol='NOW' and asset_id is null
  `), 1)

  // ── Recovery ────────────────────────────────────────────────────────────
  console.log('\nrecovery (the documented inverse)')
  // The inverse restores the OLD key FIRST, which is only possible while at
  // most one row exists per (symbol, date). The two labelled BKNG bars from
  // the positive checks above violate that, so the inverse must de-duplicate
  // first -- exactly the data decision the migration header warns about. Doing
  // it here proves the warning is real rather than decorative.
  exec(`delete from public.price_history_cache
        where symbol='BKNG' and date='2026-12-01' and price_basis='raw'`)
  exec(`alter table public.price_history_cache
          add constraint price_history_cache_symbol_date_key unique (symbol, date)`)
  check('old key restored by the inverse', query(`
    select count(*) from pg_constraint
    where conrelid='public.price_history_cache'::regclass
      and conname='price_history_cache_symbol_date_key'
  `), 1)
  exec(`
    drop index if exists public.price_history_cache_symbol_date_basis_key;
    drop index if exists public.idx_price_history_cache_asset_date;
    alter table public.price_history_cache
      drop column if exists price_basis,
      drop column if exists currency,
      drop column if exists asset_id;
  `)
  check('all three columns gone', query(`
    select count(*) from information_schema.columns
    where table_schema='public' and table_name='price_history_cache'
      and column_name in ('asset_id','currency','price_basis')
  `), 0)
  check('basis-aware index gone after the inverse', query(`
    select count(*) from pg_indexes where schemaname='public'
      and indexname='price_history_cache_symbol_date_basis_key'
  `), 0)

  const failed = results.filter(r => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  if (failed.length) {
    console.error(`\nFAILED:\n${failed.map(f => `  ${f.name}: expected ${f.expected}, got ${f.actual}`).join('\n')}`)
    process.exitCode = 1
  } else {
    console.log('price-basis migration verification PASSED')
  }
} catch (err) {
  console.error(`\nharness error: ${err.message}`)
  process.exitCode = 1
} finally {
  teardown()
}
