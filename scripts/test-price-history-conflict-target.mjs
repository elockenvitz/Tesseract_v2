#!/usr/bin/env node
/**
 * Prove, against a real PostgreSQL cluster, the claim the price-history fix
 * rests on: a unique index over an EXPRESSION cannot be named as an
 * `ON CONFLICT` target by a bare column list, and an untargeted
 * `ON CONFLICT DO NOTHING` works regardless.
 *
 * ── Why this needs a database ─────────────────────────────────────────────
 *
 * The defect was that migration 20261203020000 replaced
 * `price_history_cache`'s `UNIQUE (symbol, date)` with
 *
 *   create unique index price_history_cache_symbol_date_basis_key
 *     on price_history_cache (symbol, date, coalesce(price_basis, 'unknown'))
 *
 * after which both writers of the table returned 42P10 and the nightly daily
 * closes stopped arriving. Production evidence: the job failed on every run
 * from 2026-12-08, and the newest row in the table was written 2026-12-05
 * 03:11 UTC.
 *
 * Every statement in that chain is a claim about PostgreSQL's index inference
 * rules. A Node test can only restate them and then agree with itself. So this
 * runs the actual migration DDL on a throwaway PG 17 cluster and watches what
 * Postgres does.
 *
 * No Docker. Server binaries live at C:/pgsql/bin on this machine; the cluster
 * listens on loopback, holds nothing real, and is destroyed on the way out.
 * Production is never contacted. Same lifecycle as
 * `scripts/test-calendar-oauth-state.mjs`, reused rather than reinvented.
 *
 * ── Usage ─────────────────────────────────────────────────────────────────
 *
 *   node scripts/test-price-history-conflict-target.mjs
 *
 * There is no `--inject` mode here, and that is deliberate rather than an
 * omission: this suite's non-vacuity is structural. Checks 1 and 2 are the
 * SAME insert differing only in whether it names a target, and they are
 * asserted to disagree -- so if either outcome were being mis-measured, one of
 * them would fail. A run where everything "passes" without the database
 * answering is impossible, because a passing run REQUIRES one statement to
 * raise 42P10 and another to succeed.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const PGBIN = process.env.PGBIN ?? 'C:/pgsql/bin'
const PORT = process.env.PGPORT_TEST ?? '55443'

const bin = (n) => path.join(PGBIN, process.platform === 'win32' ? `${n}.exe` : n)

let DATA, WORK, server
const results = []
const check = (name, cond, detail) => results.push({ name, pass: !!cond, detail })

/** Returns the SQLSTATE when the statement fails, or 'ok' when it succeeds. */
function attempt(sql) {
  const r = spawnSync(
    bin('psql'),
    ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'postgres',
      '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } },
  )
  const out = (r.stdout ?? '') + (r.stderr ?? '')
  if (r.status === 0) return { state: 'ok', out }
  // psql prints `ERROR:  42P10: ...` only with VERBOSITY verbose; by default
  // the SQLSTATE is absent and the message is what identifies the error.
  if (/no unique or exclusion constraint matching/i.test(out)) {
    return { state: '42P10', out }
  }
  return { state: 'error', out }
}

function must(sql) {
  const r = attempt(sql)
  if (r.state !== 'ok') throw new Error(`setup failed:\n${sql}\n--\n${r.out}`)
  return r
}

function scalar(sql) {
  const r = spawnSync(
    bin('psql'),
    ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'postgres',
      '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', sql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } },
  )
  if (r.status !== 0) throw new Error(`scalar failed:\n${sql}\n--\n${r.stderr}`)
  return (r.stdout ?? '').trim()
}

function startCluster() {
  WORK = mkdtempSync(path.join(tmpdir(), 'price-conflict-pg-'))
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
 * The table as production holds it today, reduced to the columns that matter
 * for index inference. `price_basis` nullable, every row NULL, and the unique
 * key an expression -- exactly what was measured on 2026-12-10.
 */
const TABLE = `
  create table price_history_cache (
    id          uuid primary key default gen_random_uuid(),
    symbol      text not null,
    date        date not null,
    close       numeric not null,
    source      text,
    price_basis text,
    created_at  timestamptz not null default now()
  );
  create unique index price_history_cache_symbol_date_basis_key
    on price_history_cache (symbol, date, coalesce(price_basis, 'unknown'));
`

function main() {
  startCluster()
  must(TABLE)
  must(`insert into price_history_cache (symbol, date, close, source)
        values ('MSFT', '2026-12-04', 430.10, 'yahoo_chart_v8')`)

  // ─── 1. The old form. This is what broke. ────────────────────────────────
  const targeted = attempt(`
    insert into price_history_cache (symbol, date, close, source)
    values ('MSFT', '2026-12-04', 999.99, 'yahoo_chart_v8')
    on conflict (symbol, date) do update set close = excluded.close`)
  check(
    '1. ON CONFLICT (symbol, date) is refused with 42P10',
    targeted.state === '42P10',
    `got ${targeted.state}: ${targeted.out.trim().slice(0, 200)}`,
  )

  // ─── 2. Naming the COLUMN price_basis does not help either. ──────────────
  //
  // This is the fix somebody would reach for first, and it does not work: the
  // index's third key is `coalesce(price_basis, 'unknown')`, not the column.
  const withBasis = attempt(`
    insert into price_history_cache (symbol, date, close, source)
    values ('MSFT', '2026-12-04', 999.99, 'yahoo_chart_v8')
    on conflict (symbol, date, price_basis) do nothing`)
  check(
    '2. ON CONFLICT (symbol, date, price_basis) is ALSO refused -- the obvious fix is wrong',
    withBasis.state === '42P10',
    `got ${withBasis.state}: ${withBasis.out.trim().slice(0, 200)}`,
  )

  // ─── 3. The untargeted form, which is what shipped. ──────────────────────
  const untargeted = attempt(`
    insert into price_history_cache (symbol, date, close, source)
    values ('MSFT', '2026-12-04', 999.99, 'yahoo_chart_v8')
    on conflict do nothing`)
  check(
    '3. ON CONFLICT DO NOTHING (no target) succeeds',
    untargeted.state === 'ok',
    `got ${untargeted.state}: ${untargeted.out.trim().slice(0, 200)}`,
  )

  // ─── 4. ...and left the stored observation alone. ────────────────────────
  check(
    '4. the existing close was NOT overwritten (insert-only semantics hold)',
    scalar(`select close from price_history_cache
             where symbol='MSFT' and date='2026-12-04'`) === '430.10',
    `close is now ${scalar(`select close from price_history_cache where symbol='MSFT' and date='2026-12-04'`)}`,
  )
  check(
    '4b. and no duplicate row was created',
    scalar(`select count(*) from price_history_cache
             where symbol='MSFT' and date='2026-12-04'`) === '1',
    'a second row exists for the same (symbol, date)',
  )

  // ─── 5. A NEW date still inserts. The fix must not break the main case. ──
  const fresh = attempt(`
    insert into price_history_cache (symbol, date, close, source)
    values ('MSFT', '2026-12-09', 441.25, 'yahoo_chart_v8')
    on conflict do nothing`)
  check(
    '5. a bar for a date not yet stored is inserted',
    fresh.state === 'ok' &&
      scalar(`select count(*) from price_history_cache where symbol='MSFT'`) === '2',
    `state ${fresh.state}, rows ${scalar(`select count(*) from price_history_cache where symbol='MSFT'`)}`,
  )

  // ─── 6. The constraint the migration wanted is still enforced. ───────────
  //
  // Worth asserting because it is the reason the expression index exists, and
  // because DO NOTHING must not be mistaken for "uniqueness is off".
  const dupNoTarget = attempt(`
    insert into price_history_cache (symbol, date, close, source)
    values ('MSFT', '2026-12-09', 1.00, 'yahoo_chart_v8')`)
  check(
    '6. an unlabelled duplicate is still REJECTED without ON CONFLICT',
    dupNoTarget.state === 'error' && /duplicate key/i.test(dupNoTarget.out),
    `got ${dupNoTarget.state}: ${dupNoTarget.out.trim().slice(0, 200)}`,
  )

  // ─── 7. Two bases coexist, which is what the migration bought. ───────────
  const other = attempt(`
    insert into price_history_cache (symbol, date, close, source, price_basis)
    values ('MSFT', '2026-12-09', 441.25, 'yahoo_chart_v8', 'split_adjusted')`)
  check(
    '7. the same (symbol, date) on a DIFFERENT basis is allowed',
    other.state === 'ok',
    `got ${other.state}: ${other.out.trim().slice(0, 200)}`,
  )

  // ─── 8. The two forms genuinely disagree. ────────────────────────────────
  //
  // This is the structural non-vacuity check. Checks 1 and 3 are the same
  // statement differing only in the conflict clause; if this suite were
  // somehow not reaching the database, they could not have different outcomes.
  check(
    '8. targeted and untargeted outcomes DIFFER, so the database really answered',
    targeted.state !== untargeted.state,
    `both reported ${targeted.state}`,
  )
}

let failed = 0
try {
  main()
} catch (e) {
  console.error(`HARNESS ERROR: ${e.message}`)
  failed = 1
} finally {
  stopCluster()
}

for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}`)
  if (!r.pass) console.log(`      ${r.detail}`)
}
const bad = results.filter((r) => !r.pass).length
console.log(`\n${results.length - bad}/${results.length} checks passed`)
if (results.length === 0) {
  console.error('FAIL: zero checks asserted. A suite that asserts nothing cannot pass.')
  process.exit(1)
}
process.exit(bad > 0 || failed ? 1 : 0)
