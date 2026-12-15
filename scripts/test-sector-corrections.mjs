/**
 * Prove the sector-correction migration on a disposable PostgreSQL cluster.
 *
 * Same pattern as test-accepted-trade-authority.mjs: initdb a throwaway
 * cluster, build the one table the migration touches, run the real migration
 * file, then assert the end state.
 *
 * ── What is actually being tested ────────────────────────────────────────
 *
 * Not "does an UPDATE update". The migration's value is in its REFUSALS, and
 * those are what these cases exercise:
 *
 *   1. It corrects the 13 reviewed rows.
 *   2. It leaves the other 25 alone.
 *   3. It is IDEMPOTENT -- a second run changes nothing and still passes.
 *   4. It SKIPS and REPORTS a row whose current value is not the one that was
 *      reviewed, instead of overwriting somebody else's correction.
 *   5. It ABORTS rather than committing a partial correction.
 *   6. It WARNS about any sector string the exposure chart cannot render.
 *
 * Point PG_BIN at the directory holding initdb/pg_ctl/psql if not on PATH.
 *
 * Usage: node scripts/test-sector-corrections.mjs
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const PG_BIN = process.env.PG_BIN || 'C:/pgsql/bin'
const PORT = process.env.PG_PORT || '55439'
const WORK = mkdtempSync(path.join(tmpdir(), 'sectorfix-'))
const DATA = path.join(WORK, 'data')
const MIGRATION = 'supabase/migrations/20261215000000_correct_asset_sector_classifications.sql'

const bin = (n) => path.join(PG_BIN, n)
let server = null
let failures = 0

function psql(sql, { expectFail = false } = {}) {
  const f = path.join(WORK, `q${Math.random().toString(36).slice(2)}.sql`)
  writeFileSync(f, sql)
  try {
    const out = execFileSync(bin('psql'),
      ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'postgres',
        '-v', 'ON_ERROR_STOP=1', '-f', f],
      { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } })
    if (expectFail) throw new Error('expected this to FAIL and it succeeded')
    return out
  } catch (e) {
    if (expectFail) return String(e.stdout || '') + String(e.stderr || '')
    throw e
  }
}

/**
 * Run a .sql file and return stdout AND stderr together.
 *
 * psql writes NOTICE and WARNING to STDERR, not stdout. The first version of
 * this harness returned stdout alone and reported five false failures: the
 * migration's `raise notice`/`raise warning` output was plainly there in the
 * console and invisible to every regex. Merging the streams is the fix, and
 * it is the reason this comment exists -- a harness that cannot see the thing
 * it asserts on is indistinguishable from a broken migration.
 */
function psqlFile(file, { expectFail = false } = {}) {
  const r = spawnSync(bin('psql'),
    ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'postgres',
      '-v', 'ON_ERROR_STOP=1', '-f', file],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } })
  const text = String(r.stdout ?? '') + String(r.stderr ?? '')
  const ok = r.status === 0
  if (expectFail && ok) throw new Error('expected the migration to ABORT and it committed:\n' + text)
  if (!expectFail && !ok) throw new Error('migration failed unexpectedly:\n' + text)
  return text
}

function check(name, cond, detail = '') {
  if (cond) { console.log(`  PASS  ${name}`) }
  else { failures++; console.log(`  FAIL  ${name}${detail ? `\n          ${detail}` : ''}`) }
}

function startCluster() {
  const pw = path.join(WORK, 'pw')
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
      execFileSync('cmd', ['/c', 'ping -n 2 127.0.0.1 >NUL'], { stdio: 'ignore' })
    }
  }
}

function stopCluster() {
  try { server?.kill() } catch { /* gone */ }
  try { execFileSync(bin('pg_ctl'), ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }) } catch { /* ok */ }
  try { rmSync(WORK, { recursive: true, force: true, maxRetries: 5 }) } catch { /* windows */ }
}

/** The universe exactly as staging held it before the correction. */
const SEED = `
create schema if not exists public;
drop table if exists public.assets;
create table public.assets (
  id uuid primary key default gen_random_uuid(),
  symbol text unique not null,
  company_name text,
  sector text,
  industry text,
  current_price numeric
);
drop table if exists public.portfolio_holdings_positions;
create table public.portfolio_holdings_positions (
  id uuid primary key default gen_random_uuid(),
  snapshot_id uuid,
  asset_id uuid,
  symbol text,
  shares numeric,
  price numeric,
  market_value numeric,
  weight_pct numeric,
  sector text
);
insert into public.assets (symbol, company_name, sector) values
  ('AAPL','Apple Inc.','Technology'),
  ('ABBV','AbbVie Inc.','Healthcare'),
  ('ADBE','Adobe Inc.','Technology'),
  ('AMD','Advanced Micro Devices, Inc.','Technology'),
  ('AMZN','Amazon.com, Inc.','Consumer Discretionary'),
  ('ASML','ASML Holding N.V.','Technology'),
  ('AVGO','Broadcom Inc.','Technology'),
  ('BLK','BlackRock, Inc.','Financial Services'),
  ('BRK.B','Berkshire Hathaway Inc.','Consumer Staples'),
  ('CAT','Caterpillar Inc.','Industrials'),
  ('COST','Costco Wholesale Corporation','Consumer Discretionary'),
  ('CRM','Salesforce, Inc.','Technology'),
  ('DE','Deere & Company','Industrials'),
  ('DHR','Danaher Corporation','Healthcare'),
  ('GE','General Electric Company','Industrials'),
  ('GOOGL','Alphabet Inc.','Technology'),
  ('HD','The Home Depot, Inc.','Consumer Discretionary'),
  ('HON','Honeywell International Inc.','Industrials'),
  ('JPM','JPMorgan Chase & Co.','Financial Services'),
  ('KO','The Coca-Cola Company','Consumer Discretionary'),
  ('LIN','Linde plc','Materials'),
  ('LLY','Eli Lilly and Company','Healthcare'),
  ('MA','Mastercard Incorporated','Consumer Staples'),
  ('META','Meta Platforms, Inc.','Technology'),
  ('MSFT','Microsoft Corporation','Technology'),
  ('NEE','NextEra Energy, Inc.','Utilities'),
  ('NFLX','Netflix, Inc.','Technology'),
  ('NOW','ServiceNow, Inc.','Technology'),
  ('NVDA','NVIDIA Corporation','Technology'),
  ('PG','The Procter & Gamble Company','Consumer Discretionary'),
  ('SHW','The Sherwin-Williams Company','Materials'),
  ('SPGI','S&P Global Inc.','Financial Services'),
  ('TMO','Thermo Fisher Scientific Inc.','Healthcare'),
  ('TSM','Taiwan Semiconductor','Technology'),
  ('UNH','UnitedHealth Group Incorporated','Healthcare'),
  ('V','Visa Inc.','Consumer Staples'),
  ('WMT','Walmart Inc.','Consumer Discretionary'),
  ('XOM','Exxon Mobil Corporation','Energy');

-- The snapshot copy, written from assets.sector at seed time exactly as
-- staging's was: 20 rows that agree with assets and are therefore wrong in the
-- same seven places.
insert into public.portfolio_holdings_positions (asset_id, symbol, shares, sector)
select a.id, a.symbol, 1000, a.sector
from public.assets a
where a.symbol in ('AAPL','AMZN','ASML','AVGO','CAT','COST','GOOGL','HD','JPM','LIN',
                   'LLY','META','MSFT','NFLX','NVDA','PG','SHW','TSM','UNH','V');
`

const EXPECTED = {
  V: 'Financials', MA: 'Financials', 'BRK.B': 'Financials',
  PG: 'Consumer Staples', KO: 'Consumer Staples',
  WMT: 'Consumer Staples', COST: 'Consumer Staples',
  GOOGL: 'Communication Services', META: 'Communication Services',
  NFLX: 'Communication Services',
  BLK: 'Financials', JPM: 'Financials', SPGI: 'Financials',
}

/** The 25 that must NOT move. */
const UNTOUCHED = {
  AAPL: 'Technology', ABBV: 'Healthcare', ADBE: 'Technology', AMD: 'Technology',
  AMZN: 'Consumer Discretionary', ASML: 'Technology', AVGO: 'Technology',
  CAT: 'Industrials', CRM: 'Technology', DE: 'Industrials', DHR: 'Healthcare',
  GE: 'Industrials', HD: 'Consumer Discretionary', HON: 'Industrials',
  LIN: 'Materials', LLY: 'Healthcare', MSFT: 'Technology', NEE: 'Utilities',
  NOW: 'Technology', NVDA: 'Technology', SHW: 'Materials', TMO: 'Healthcare',
  TSM: 'Technology', UNH: 'Healthcare', XOM: 'Energy',
}

function sectors() {
  const out = execFileSync(bin('psql'),
    ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'postgres', '-At', '-F', '|',
      '-c', 'select symbol, coalesce(sector, $$<null>$$) from public.assets order by symbol'],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } })
  /*
   * Split on /\r?\n/ and trim each field.
   *
   * psql on Windows emits CRLF, so `split('\n')` leaves a trailing \r on every
   * line but the last. The first version of this harness did exactly that and
   * reported seven false failures where the printed value looked character-
   * for-character correct: 'Consumer Discretionary\r' !== 'Consumer
   * Discretionary', and the \r is invisible in a console log. A comparison
   * that cannot be trusted to fail honestly is worse than no comparison.
   */
  return Object.fromEntries(
    out.split(/\r?\n/).filter(Boolean).map(l => l.split('|').map(s => s.trim())),
  )
}

try {
  console.log('Starting a disposable PostgreSQL cluster...')
  startCluster()
  console.log(`PostgreSQL: ${execFileSync(bin('psql'), ['-h','127.0.0.1','-p',PORT,'-U','postgres','-d','postgres','-At','-c','select version()'], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } }).split(',')[0]}`)

  // ── 1. the happy path ───────────────────────────────────────────────────
  console.log('\n[1] Correcting the 13 reviewed rows')
  psql(SEED)
  const out1 = psqlFile(MIGRATION)
  const after = sectors()
  let allFixed = true
  for (const [sym, want] of Object.entries(EXPECTED)) {
    if (after[sym] !== want) { allFixed = false; console.log(`        ${sym}: got "${after[sym]}", want "${want}"`) }
  }
  check('all 13 reviewed rows hold their corrected sector', allFixed)
  check('the migration says it verified the end state',
    /Verified: every reviewed asset/.test(out1), out1.slice(-400))
  check('no unrenderable sector string remains',
    /Every sector in public.assets is a key the exposure chart knows/.test(out1), out1.slice(-400))

  let allKept = true
  for (const [sym, want] of Object.entries(UNTOUCHED)) {
    if (after[sym] !== want) { allKept = false; console.log(`        ${sym}: moved to "${after[sym]}", should stay "${want}"`) }
  }
  check('the other 25 rows are untouched', allKept)
  check('"Financial Services" is gone from the table',
    !Object.values(after).includes('Financial Services'))

  // ── 2. idempotence ──────────────────────────────────────────────────────
  console.log('\n[2] Running it a second time, unchanged')
  const out2 = psqlFile(MIGRATION)
  const after2 = sectors()
  check('a second run changes nothing',
    JSON.stringify(after) === JSON.stringify(after2))
  check('a second run still passes its own verification',
    /Verified: every reviewed asset/.test(out2))
  check('a second run reports the rows as already corrected',
    /already corrected/.test(out2), out2.slice(-300))

  // ── 3. it refuses to overwrite a value it did not review ────────────────
  console.log('\n[3] A row somebody else already changed to a THIRD value')
  psql(SEED)
  psql(`update public.assets set sector = 'Real Estate' where symbol = 'V';`)
  const out3 = psqlFile(MIGRATION, { expectFail: true })
  check('it ABORTS rather than committing a partial correction',
    /ABORT: 1 reviewed asset/.test(out3), out3.slice(-500))
  check('it names the row it skipped and what it found',
    /sector fix SKIPPED for V: expected "Consumer Staples", found "Real Estate"/.test(out3),
    out3.slice(-700))
  check('V is left at the value it found, not overwritten',
    sectors()['V'] === 'Real Estate', `V is now "${sectors()['V']}"`)
  check('the abort rolled back the OTHER 12 corrections too',
    sectors()['PG'] === 'Consumer Discretionary',
    `PG is "${sectors()['PG']}" -- a partial correction committed`)

  // ── 4. a missing symbol ─────────────────────────────────────────────────
  console.log('\n[4] A reviewed symbol that is not in the universe at all')
  psql(SEED)
  psql(`delete from public.assets where symbol = 'NFLX';`)
  const out4 = psqlFile(MIGRATION)
  check('it reports the absent symbol',
    /sector fix SKIPPED for NFLX.*<no such asset>/.test(out4), out4.slice(-600))
  check('it still corrects the other 12 and commits',
    sectors()['V'] === 'Financials' && sectors()['PG'] === 'Consumer Staples')

  // ── 5. the chart-vocabulary warning is not decoration ───────────────────
  console.log('\n[5] An unrenderable sector string already in the table')
  psql(SEED)
  psql(`update public.assets set sector = 'Telecommunications' where symbol = 'XOM';`)
  const out5 = psqlFile(MIGRATION)
  check('it warns that the string will render as Other',
    /sector "Telecommunications" is not a key in SECTOR_COLORS/.test(out5),
    out5.slice(-600))
  check('it still commits -- the warning is a report, not a gate',
    sectors()['V'] === 'Financials')

  // ── 6. the second copy, which is what Trade Lab actually reads ──────────
  console.log('\n[6] The portfolio_holdings_positions snapshot copy')
  psql(SEED)
  const out6 = psqlFile(MIGRATION)
  const snap = Object.fromEntries(
    execFileSync(bin('psql'),
      ['-h','127.0.0.1','-p',PORT,'-U','postgres','-d','postgres','-At','-F','|',
        '-c','select symbol, coalesce(sector,$$<null>$$) from public.portfolio_holdings_positions order by symbol'],
      { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } })
      .split(/\r?\n/).filter(Boolean).map(l => l.split('|').map(s => s.trim())))
  check('the snapshot copy is corrected for the 7 wrong symbols it holds',
    snap['V'] === 'Financials' && snap['JPM'] === 'Financials' &&
    snap['PG'] === 'Consumer Staples' && snap['COST'] === 'Consumer Staples' &&
    snap['GOOGL'] === 'Communication Services' && snap['META'] === 'Communication Services' &&
    snap['NFLX'] === 'Communication Services',
    JSON.stringify({ V: snap['V'], JPM: snap['JPM'], PG: snap['PG'], COST: snap['COST'],
      GOOGL: snap['GOOGL'], META: snap['META'], NFLX: snap['NFLX'] }))
  check('snapshot rows for correctly-labelled symbols are untouched',
    snap['AAPL'] === 'Technology' && snap['AMZN'] === 'Consumer Discretionary' &&
    snap['LLY'] === 'Healthcare' && snap['CAT'] === 'Industrials')
  check('it reports that the two copies now agree',
    /assets and portfolio_holdings_positions agree on every symbol/.test(out6),
    out6.slice(-500))

  /*
   * The injection that matters. Before the snapshot section was added, the
   * migration passed every check above while leaving this table stale -- and
   * Trade Lab reads this table, not assets. So prove the new verification
   * actually observes a stale row: leave ONE snapshot row at its wrong value
   * where the before-value guard will not match it, and require the abort.
   */
  console.log('\n[7] A snapshot row the guard cannot match must ABORT, not pass')
  psql(SEED)
  psql(`update public.portfolio_holdings_positions set sector = 'Real Estate' where symbol = 'V';`)
  const out7 = psqlFile(MIGRATION, { expectFail: true })
  check('a snapshot row holding an unreviewed value aborts the migration',
    /ABORT: 1 snapshot position row\(s\) still hold a wrong sector/.test(out7),
    out7.slice(-600))
  check('the abort rolled back the asset corrections as well',
    sectors()['V'] === 'Consumer Staples',
    `assets.V is "${sectors()['V']}" -- a partial correction committed`)

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
  process.exitCode = failures === 0 ? 0 : 1
} catch (e) {
  console.error('\nHARNESS ERROR:\n' + (e.message || e))
  process.exitCode = 2
} finally {
  stopCluster()
}
