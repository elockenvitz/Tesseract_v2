/**
 * Prove the Brightwater decision-link + approval-snapshot migration on a
 * disposable PostgreSQL cluster.
 *
 * Same pattern as test-sector-corrections.mjs: initdb a throwaway cluster,
 * build only the tables the migration touches, run the real migration file,
 * assert the end state.
 *
 * ── What is actually being tested ──────────────────────────────────────────
 *
 * Not "does an INSERT insert". The migration's value is in what it refuses:
 *
 *   1. It links the committed trades through their decision request.
 *   2. It writes one approval snapshot per approved decision, at the close of
 *      the APPROVAL day -- not the trade day, which is a different number.
 *   3. It leaves another organization's rows completely alone.
 *   4. It is IDEMPOTENT -- a second run inserts nothing and still passes.
 *   5. It LEAVES ALONE and REPORTS a trade that already carries a direct link
 *      disagreeing with its request, rather than overwriting it.
 *   6. It WARNS, and does not abort, where no cached close exists near the
 *      approval -- a gap is better than an invented price.
 *   7. It ABORTS on a snapshot not stamped at its own approval time.
 *   8. It ABORTS on a snapshot price that matches no cached close.
 *
 * (7) and (8) are the two that matter most: they are the provenance claims.
 * A snapshot that cannot say when its price was seen, or whose price was
 * never observed, is the exact defect that once reported +35.8% on a
 * twenty-minute-old decision.
 *
 * Point PG_BIN at the directory holding initdb/pg_ctl/psql if not on PATH.
 *
 * Usage: node scripts/test-decision-link-and-snapshots.mjs
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const PG_BIN = process.env.PG_BIN || 'C:/pgsql/bin'
const PORT = process.env.PG_PORT || '55441'
const WORK = mkdtempSync(path.join(tmpdir(), 'declink-'))
const DATA = path.join(WORK, 'data')
const MIGRATION =
  'supabase/migrations/20261215120000_brightwater_decision_link_and_approval_snapshots.sql'

const BRIGHTWATER = '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75'
const OTHER_ORG = '11111111-1111-1111-1111-111111111111'

const bin = (n) => path.join(PG_BIN, n)
let server = null
let failures = 0

function psql(sql, { expectFail = false, tuplesOnly = false } = {}) {
  const f = path.join(WORK, `q${Math.random().toString(36).slice(2)}.sql`)
  writeFileSync(f, sql)
  const r = spawnSync(bin('psql'),
    ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'postgres',
      ...(tuplesOnly ? ['-A', '-t'] : []),
      '-v', 'ON_ERROR_STOP=1', '-f', f],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } })
  const text = String(r.stdout ?? '') + String(r.stderr ?? '')
  if (expectFail && r.status === 0) throw new Error('expected this to FAIL:\n' + text)
  if (!expectFail && r.status !== 0) throw new Error('unexpected failure:\n' + text)
  return text
}

/**
 * Run the migration file and return stdout AND stderr together.
 *
 * psql writes NOTICE and WARNING to STDERR. Returning stdout alone makes every
 * assertion on the migration's own `raise notice` output silently false while
 * the text sits plainly in the console -- the mistake the sector harness made
 * first time round.
 */
function runMigration({ expectFail = false } = {}) {
  const r = spawnSync(bin('psql'),
    ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'postgres',
      '-v', 'ON_ERROR_STOP=1', '-f', MIGRATION],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } })
  const text = String(r.stdout ?? '') + String(r.stderr ?? '')
  if (expectFail && r.status === 0) throw new Error('expected the migration to ABORT and it committed:\n' + text)
  if (!expectFail && r.status !== 0) throw new Error('migration failed unexpectedly:\n' + text)
  return text
}

/**
 * One row per line, fields split on '|' and trimmed.
 *
 * psql on Windows emits CRLF, so split('\n') leaves a trailing \r on every
 * line but the last. '2026-10-21\r' !== '2026-10-21' while printing
 * identically, which is a comparison that cannot be trusted to fail honestly.
 *
 * Unaligned tuples-only mode comes from the `-A -t` SWITCHES, not from
 * `\pset`. The meta-commands print "Output format is unaligned." into stdout,
 * which becomes the first "row" -- the first run of this harness read that
 * line as the result of `select version()` and reported eleven false failures
 * while the migration was working correctly.
 */
function rows(sql) {
  const out = psql(sql, { tuplesOnly: true })
  return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    .map((l) => l.split('|').map((s) => s.trim()))
}

function one(sql) {
  const r = rows(sql)
  return r.length ? r[0][0] : null
}

function check(name, cond, detail = '') {
  if (cond) console.log(`  PASS  ${name}`)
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

/**
 * The shape staging held before the fix.
 *
 * Three Brightwater decisions and one belonging to another organization. The
 * trade day is deliberately LATER than the approval day on every row, and the
 * closes differ between the two dates, so a migration that reads the wrong
 * day produces a visibly wrong price rather than an identical one.
 */
const SEED = `
drop table if exists public.decision_price_snapshots;
drop table if exists public.accepted_trades;
drop table if exists public.decision_requests;
drop table if exists public.trade_queue_items;
drop table if exists public.price_history_cache;
drop table if exists public.assets;
drop table if exists public.portfolios;
drop table if exists public.users;

create table public.users (id uuid primary key, email text);
create table public.portfolios (id uuid primary key, name text, organization_id uuid);
create table public.assets (id uuid primary key, symbol text unique, company_name text);
create table public.price_history_cache (
  symbol text, date date, close numeric, primary key (symbol, date)
);
create table public.trade_queue_items (
  id uuid primary key, asset_id uuid references public.assets(id),
  portfolio_id uuid references public.portfolios(id),
  status text, approved_at timestamptz, approved_by uuid references public.users(id),
  deleted_at timestamptz
);
create table public.decision_requests (
  id uuid primary key, trade_queue_item_id uuid references public.trade_queue_items(id),
  status text
);
create table public.accepted_trades (
  id uuid primary key, portfolio_id uuid references public.portfolios(id),
  asset_id uuid references public.assets(id),
  decision_request_id uuid references public.decision_requests(id),
  trade_queue_item_id uuid references public.trade_queue_items(id),
  execution_status text, execution_completed_at timestamptz, is_active boolean default true
);
create table public.decision_price_snapshots (
  id uuid primary key default gen_random_uuid(),
  trade_queue_item_id uuid not null references public.trade_queue_items(id) on delete cascade,
  asset_id uuid not null references public.assets(id),
  portfolio_id uuid references public.portfolios(id),
  snapshot_type text not null check (snapshot_type in ('approval','rejection','cancellation')),
  snapshot_price numeric not null,
  snapshot_at timestamptz not null default now(),
  price_source text not null default 'db_cached'
    check (price_source in ('db_cached','live_quote','manual','backfill')),
  created_at timestamptz not null default now(),
  created_by uuid references public.users(id),
  unique (trade_queue_item_id, snapshot_type)
);

insert into public.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001','pm@demo'),
  ('aaaaaaaa-0000-0000-0000-000000000002','pm2@demo');

insert into public.portfolios (id, name, organization_id) values
  ('bbbbbbbb-0000-0000-0000-000000000001','Brightwater Global Equity','${BRIGHTWATER}'),
  ('bbbbbbbb-0000-0000-0000-000000000002','Someone Else Fund','${OTHER_ORG}');

insert into public.assets (id, symbol, company_name) values
  ('cccccccc-0000-0000-0000-000000000001','AMZN','Amazon.com, Inc.'),
  ('cccccccc-0000-0000-0000-000000000002','JPM','JPMorgan Chase & Co.'),
  ('cccccccc-0000-0000-0000-000000000003','ZZZZ','No Prices Inc.'),
  ('cccccccc-0000-0000-0000-000000000004','TSM','Taiwan Semiconductor');

-- Approval-day and trade-day closes deliberately differ.
insert into public.price_history_cache (symbol, date, close) values
  ('AMZN','2026-10-16', 250.00),   -- Friday before a Monday approval
  ('AMZN','2026-10-21', 262.37),   -- the trade day
  ('JPM', '2026-11-09', 330.11),   -- the approval day
  ('JPM', '2026-11-11', 343.39),   -- the trade day
  ('TSM', '2026-11-10', 400.00),
  ('TSM', '2026-11-12', 405.49);
-- ZZZZ has no closes at all.

insert into public.trade_queue_items
  (id, asset_id, portfolio_id, status, approved_at, approved_by) values
  ('dddddddd-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000001',
   'bbbbbbbb-0000-0000-0000-000000000001','executed','2026-10-19T14:00:00Z',
   'aaaaaaaa-0000-0000-0000-000000000001'),
  ('dddddddd-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000002',
   'bbbbbbbb-0000-0000-0000-000000000001','executed','2026-11-09T14:00:00Z',
   'aaaaaaaa-0000-0000-0000-000000000001'),
  ('dddddddd-0000-0000-0000-000000000003','cccccccc-0000-0000-0000-000000000003',
   'bbbbbbbb-0000-0000-0000-000000000001','executed','2026-11-09T14:00:00Z',
   'aaaaaaaa-0000-0000-0000-000000000001'),
  -- Another organization's decision. Must not be touched.
  ('dddddddd-0000-0000-0000-000000000009','cccccccc-0000-0000-0000-000000000004',
   'bbbbbbbb-0000-0000-0000-000000000002','executed','2026-11-10T14:00:00Z',
   'aaaaaaaa-0000-0000-0000-000000000002');

insert into public.decision_requests (id, trade_queue_item_id, status) values
  ('eeeeeeee-0000-0000-0000-000000000001','dddddddd-0000-0000-0000-000000000001','accepted'),
  ('eeeeeeee-0000-0000-0000-000000000002','dddddddd-0000-0000-0000-000000000002','accepted'),
  ('eeeeeeee-0000-0000-0000-000000000003','dddddddd-0000-0000-0000-000000000003','accepted'),
  ('eeeeeeee-0000-0000-0000-000000000009','dddddddd-0000-0000-0000-000000000009','accepted');

-- Every trade carries ONLY decision_request_id, exactly as staging held them.
insert into public.accepted_trades
  (id, portfolio_id, asset_id, decision_request_id, trade_queue_item_id,
   execution_status, execution_completed_at) values
  ('ffffffff-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000001',
   'cccccccc-0000-0000-0000-000000000001','eeeeeeee-0000-0000-0000-000000000001',
   null,'complete','2026-10-21T15:00:00Z'),
  ('ffffffff-0000-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000001',
   'cccccccc-0000-0000-0000-000000000002','eeeeeeee-0000-0000-0000-000000000002',
   null,'complete','2026-11-11T15:00:00Z'),
  ('ffffffff-0000-0000-0000-000000000003','bbbbbbbb-0000-0000-0000-000000000001',
   'cccccccc-0000-0000-0000-000000000003','eeeeeeee-0000-0000-0000-000000000003',
   null,'complete','2026-11-11T15:00:00Z'),
  ('ffffffff-0000-0000-0000-000000000009','bbbbbbbb-0000-0000-0000-000000000002',
   'cccccccc-0000-0000-0000-000000000004','eeeeeeee-0000-0000-0000-000000000009',
   null,'complete','2026-11-12T15:00:00Z');
`

try {
  console.log(`cluster in ${WORK} on port ${PORT}`)
  startCluster()
  console.log(`PostgreSQL ${one('select version();').split(' ')[1]}`)

  // ── 1 ────────────────────────────────────────────────────────────────────
  console.log('\n[1] The happy path: links set, snapshots written at the approval close')
  psql(SEED)
  const out1 = runMigration()

  check('all three Brightwater trades now carry a direct decision link',
    one(`select count(*) from public.accepted_trades at
         join public.portfolios p on p.id = at.portfolio_id
         where p.organization_id = '${BRIGHTWATER}' and at.trade_queue_item_id is not null;`) === '3')

  // Scoped to the links this migration actually set. Unscoped, the other
  // organization's still-null link counts as a disagreement -- `null is
  // distinct from <uuid>` is true -- and the assertion fails on the row the
  // migration is supposed to leave alone.
  check('each link it set points at the idea its decision request names',
    one(`select count(*) from public.accepted_trades at
         join public.decision_requests dr on dr.id = at.decision_request_id
         join public.portfolios p on p.id = at.portfolio_id
         where p.organization_id = '${BRIGHTWATER}'
           and at.trade_queue_item_id is not null
           and at.trade_queue_item_id is distinct from dr.trade_queue_item_id;`) === '0')

  const snaps = Object.fromEntries(rows(`
    select a.symbol, s.snapshot_price::text, s.snapshot_at::text, s.price_source
    from public.decision_price_snapshots s
    join public.assets a on a.id = s.asset_id
    where s.snapshot_type = 'approval'
    order by a.symbol;`).map((r) => [r[0], r.slice(1)]))

  check('AMZN took the Friday close before its Monday approval, not the trade-day close',
    snaps.AMZN?.[0] === '250.00',
    `got ${JSON.stringify(snaps.AMZN)} -- 262.37 would mean it read the TRADE day`)
  check('JPM took its approval-day close, not the trade-day close',
    snaps.JPM?.[0] === '330.11',
    `got ${JSON.stringify(snaps.JPM)} -- 343.39 would mean it read the TRADE day`)
  check('every snapshot is labelled backfill, not db_cached',
    Object.values(snaps).every((v) => v[2] === 'backfill'),
    JSON.stringify(snaps))
  check('every snapshot is stamped at its own approval time',
    one(`select count(*) from public.decision_price_snapshots s
         join public.trade_queue_items t on t.id = s.trade_queue_item_id
         where s.snapshot_at is distinct from t.approved_at;`) === '0')

  // ── 2 ────────────────────────────────────────────────────────────────────
  console.log('\n[2] A name with no cached close gets a gap, not an invented price')
  check('ZZZZ, which has no closes at all, got no snapshot',
    !('ZZZZ' in snaps), JSON.stringify(Object.keys(snaps)))
  check('the migration reported the gap rather than passing silently',
    /INCOMPLETE: 2 approved decision\(s\) have an approval snapshot, out of 3/.test(out1),
    out1.slice(-700))
  check('and it did NOT abort over it',
    one(`select count(*) from public.decision_price_snapshots;`) === '2')

  // ── 3 ────────────────────────────────────────────────────────────────────
  console.log('\n[3] Another organization is not touched')
  check("the other org's trade still has no direct link",
    one(`select count(*) from public.accepted_trades at
         join public.portfolios p on p.id = at.portfolio_id
         where p.organization_id = '${OTHER_ORG}' and at.trade_queue_item_id is null;`) === '1')
  check("the other org's decision got no snapshot",
    one(`select count(*) from public.decision_price_snapshots s
         join public.trade_queue_items t on t.id = s.trade_queue_item_id
         join public.portfolios p on p.id = t.portfolio_id
         where p.organization_id = '${OTHER_ORG}';`) === '0')

  // ── 4 ────────────────────────────────────────────────────────────────────
  console.log('\n[4] Running it twice changes nothing')
  const out4 = runMigration()
  check('still exactly 2 snapshots after a second run',
    one(`select count(*) from public.decision_price_snapshots;`) === '2')
  check('still exactly 3 linked Brightwater trades',
    one(`select count(*) from public.accepted_trades at
         join public.portfolios p on p.id = at.portfolio_id
         where p.organization_id = '${BRIGHTWATER}' and at.trade_queue_item_id is not null;`) === '3')
  check('the second run still reports its verification',
    /Verified: 3 committed trade\(s\) linked, 2 approval snapshot\(s\)/.test(out4),
    out4.slice(-500))

  // ── 5 ────────────────────────────────────────────────────────────────────
  console.log('\n[5] A direct link that disagrees with its request is reported, not overwritten')
  psql(SEED)
  psql(`update public.accepted_trades
        set trade_queue_item_id = 'dddddddd-0000-0000-0000-000000000002'
        where id = 'ffffffff-0000-0000-0000-000000000001';`)
  const out5 = runMigration()
  check('the disagreeing link is left exactly as it was',
    one(`select trade_queue_item_id from public.accepted_trades
         where id = 'ffffffff-0000-0000-0000-000000000001';`)
      === 'dddddddd-0000-0000-0000-000000000002')
  check('and the migration says so instead of resolving it silently',
    /LEFT ALONE: 1 trade\(s\) already carry a direct link that disagrees/.test(out5),
    out5.slice(-700))

  // ── 6 ────────────────────────────────────────────────────────────────────
  console.log('\n[6] An undated snapshot must ABORT -- a price with no "when" is not evidence')
  psql(SEED)
  // A snapshot already present, stamped now() instead of at the approval:
  // the shape the table's own default produces, and the shape that once
  // reported +35.8% on a twenty-minute-old decision.
  psql(`insert into public.decision_price_snapshots
          (trade_queue_item_id, asset_id, portfolio_id, snapshot_type,
           snapshot_price, price_source)
        values ('dddddddd-0000-0000-0000-000000000001',
                'cccccccc-0000-0000-0000-000000000001',
                'bbbbbbbb-0000-0000-0000-000000000001','approval', 250.00,'db_cached');`)
  const out6 = runMigration({ expectFail: true })
  check('the migration aborts by name on the undated snapshot',
    /ABORT: 1 approval snapshot\(s\) are not stamped at their decision/.test(out6),
    out6.slice(-700))
  check('the abort rolled the decision links back too',
    one(`select count(*) from public.accepted_trades at
         join public.portfolios p on p.id = at.portfolio_id
         where p.organization_id = '${BRIGHTWATER}' and at.trade_queue_item_id is not null;`) === '0',
    'a partial correction committed')

  // ── 7 ────────────────────────────────────────────────────────────────────
  console.log('\n[7] A backfilled price matching no cached close must ABORT')
  psql(SEED)
  psql(`insert into public.decision_price_snapshots
          (trade_queue_item_id, asset_id, portfolio_id, snapshot_type,
           snapshot_price, snapshot_at, price_source)
        values ('dddddddd-0000-0000-0000-000000000001',
                'cccccccc-0000-0000-0000-000000000001',
                'bbbbbbbb-0000-0000-0000-000000000001','approval',
                999.99,'2026-10-19T14:00:00Z','backfill');`)
  const out7 = runMigration({ expectFail: true })
  check('the migration aborts by name on the unobservable price',
    /ABORT: 1 backfilled snapshot price\(s\) do not match any cached close/.test(out7),
    out7.slice(-700))

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
  process.exitCode = failures === 0 ? 0 : 1
} catch (e) {
  console.error('\nHARNESS ERROR:\n' + (e.message || e))
  process.exitCode = 2
} finally {
  stopCluster()
}
