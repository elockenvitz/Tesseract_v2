#!/usr/bin/env node
/*
 * Test the ACTUAL demo split-basis correction migration against a disposable
 * PostgreSQL database.
 *
 * This executes the real migration file -- no mock, no re-implementation, no
 * assertion on its source text. It builds the five production rows with their
 * exact values, scale and triggers, runs the file, and inspects the rows.
 *
 * Every guard in the migration is then proven NON-VACUOUS by deliberately
 * creating the state it exists to refuse and showing the migration abort. A
 * guard that has never been seen to fire is decoration.
 *
 * Usage:  node scripts/release/test/test-split-correction.mjs
 * Needs:  a local PostgreSQL on SPLIT_TEST_PORT (default 5433)
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const PG = process.env.SPLIT_TEST_PGBIN ?? 'C:/pgsql/bin'
const PORT = process.env.SPLIT_TEST_PORT ?? '5433'
const SUPER = process.env.SPLIT_TEST_SUPERUSER ?? 'postgres'
const REPO = process.cwd()
const MIGRATION = resolve(
  REPO, 'supabase/migrations/20261207230000_demo_split_basis_correction.sql')

const DEMO_ORG = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
const OTHER_ORG = '11111111-1111-4111-8111-111111111111'
const NOW_ASSET = '632778f8-266f-4f30-ae41-b653befe069c'
const BKNG_ASSET = '972cf605-9223-4706-a9c8-435589bbddeb'
const GEC = 'b7764e0d-add9-4a28-902b-5c91574213cc'
const CQ = '5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5'
const SIM_GEC = 'b17bd4d2-8893-4e67-9846-931c4180637d'
const SIM_CQ = '83d5e518-f61a-49fe-a46d-db757a2ea2ee'

/* The five authorized rows, exactly as production holds them. */
const FIVE = [
  { id: '4957ca57-8141-4152-a870-71da6506cd8d', pf: GEC, asset: BKNG_ASSET, date: '2026-11-29', shares: '546.0000', price: '4985.0000', cost: '4985.00', ratio: 25 },
  { id: 'a1830af4-5dea-4d78-b2d9-287cd66e7935', pf: GEC, asset: BKNG_ASSET, date: '2026-11-30', shares: '546.0000', price: '4985.0000', cost: '4985.00', ratio: 25 },
  { id: '7c9cdc3f-0cb2-4274-a6d0-0df7595f2fc6', pf: GEC, asset: NOW_ASSET, date: '2026-11-29', shares: '2526.0000', price: '942.3000', cost: '942.30', ratio: 5 },
  { id: 'dc163999-0182-4060-afe5-03abedd9db1d', pf: GEC, asset: NOW_ASSET, date: '2026-11-30', shares: '2526.0000', price: '942.3000', cost: '942.30', ratio: 5 },
  { id: '9f377796-bcdd-446b-9b9d-f2078ad159a0', pf: CQ, asset: NOW_ASSET, date: '2026-11-29', shares: '18572.0000', price: '942.3000', cost: '942.30', ratio: 5 },
]

let pass = 0
let fail = 0
const failures = []

function check(label, ok, detail = '') {
  if (ok) { pass += 1; console.log(`  PASS  ${label}`) }
  else {
    fail += 1; failures.push(label)
    console.log(`  FAIL  ${label}${detail ? `\n          ${detail}` : ''}`)
  }
}

function psql(db, args, opts = {}) {
  return execFileSync(`${PG}/psql.exe`,
    ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1',
      '-p', PORT, '-U', SUPER, '-d', db, ...args],
    { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 120_000, ...opts }).trim()
}
function q(db, statement) { return psql(db, ['-c', statement]) }

/** Run the real migration file. Returns {ok, err}. */
function applyMigration(db) {
  try {
    const out = psql(db, ['-f', MIGRATION])
    return { ok: true, out }
  } catch (err) {
    return {
      ok: false,
      err: `${err.stderr ?? ''}${err.stdout ?? ''}`.trim(),
    }
  }
}

/* ── Fixture ───────────────────────────────────────────────────────────────
 *
 * Only what the migration touches or reads, at production's own scale. The
 * `updated_at` trigger is included because production has one and a BEFORE
 * UPDATE trigger is exactly the kind of thing that can rewrite a value out
 * from under an assertion.
 */
const SCHEMA = `
create table organizations (
  id uuid primary key,
  name text not null
);

create table portfolios (
  id uuid primary key,
  organization_id uuid not null references organizations(id),
  name text not null
);

create table assets (
  id uuid primary key,
  symbol text not null,
  company_name text
);

create table portfolio_holdings (
  id uuid primary key,
  portfolio_id uuid not null references portfolios(id),
  asset_id uuid not null references assets(id),
  shares numeric(15,4) not null,
  price  numeric(12,4) not null,
  cost   numeric(15,2) not null,
  date date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz default now()
);

create table simulations (
  id uuid primary key,
  portfolio_id uuid not null references portfolios(id),
  name text not null,
  status text not null,
  baseline_holdings jsonb,
  baseline_total_value numeric,
  updated_at timestamptz default now()
);

create table simulation_trades (
  id uuid primary key default gen_random_uuid(),
  simulation_id uuid not null references simulations(id),
  asset_id uuid not null references assets(id)
);

create or replace function update_updated_at_column() returns trigger as $t$
begin new.updated_at = now(); return new; end
$t$ language plpgsql;

create trigger update_portfolio_holdings_updated_at
  before update on portfolio_holdings
  for each row execute function update_updated_at_column();

create trigger simulations_updated_at
  before update on simulations
  for each row execute function update_updated_at_column();
`

function seed(db) {
  q(db, `insert into organizations (id, name) values
    ('${DEMO_ORG}', 'Tesseract Demo'),
    ('${OTHER_ORG}', 'Some Other Tenant')`)
  q(db, `insert into portfolios (id, organization_id, name) values
    ('${GEC}', '${DEMO_ORG}', 'Global Equity Core'),
    ('${CQ}',  '${DEMO_ORG}', 'Concentrated Quality')`)
  q(db, `insert into assets (id, symbol, company_name) values
    ('${NOW_ASSET}',  'NOW',  'ServiceNow, Inc.'),
    ('${BKNG_ASSET}', 'BKNG', 'Booking Holdings Inc.')`)
  for (const r of FIVE) {
    q(db, `insert into portfolio_holdings (id, portfolio_id, asset_id, shares, price, cost, date)
           values ('${r.id}', '${r.pf}', '${r.asset}', ${r.shares}, ${r.price}, ${r.cost}, '${r.date}')`)
  }
  q(db, `insert into simulations (id, portfolio_id, name, status, baseline_total_value, baseline_holdings) values
    ('${SIM_GEC}', '${GEC}', 'Workbench', 'draft', 250001554.44900003,
      '[{"symbol":"BKNG","shares":546,"price":4985,"value":2721810},
        {"symbol":"NOW","shares":2526,"price":942.3,"value":2380249.8}]'::jsonb),
    ('${SIM_CQ}', '${CQ}', 'Workbench', 'draft', 250000495.25770003,
      '[{"symbol":"NOW","shares":18572,"price":942.3,"value":17500395.6}]'::jsonb)`)
}

function freshDb(label) {
  const db = `split_test_${label}_${Date.now().toString(36)}`
  q('postgres', `create database ${db}`)
  psql(db, ['-c', SCHEMA])
  seed(db)
  return db
}

const created = []
function newDb(label) { const d = freshDb(label); created.push(d); return d }

console.log('\ntesting supabase/migrations/20261207230000_demo_split_basis_correction.sql')
console.log(`against PostgreSQL on port ${PORT}\n`)
console.log(`server: ${q('postgres', 'select version()').split(',')[0]}\n`)

/* ── 1. The happy path ──────────────────────────────────────────────────── */
console.log('the correction restates exactly the five authorized rows:')
{
  const db = newDb('happy')
  const before = q(db, `select sum(shares*price)::text || '|' || sum(shares*cost)::text
                        from portfolio_holdings`)
  const res = applyMigration(db)
  check('the migration applies cleanly', res.ok, res.err)

  const after = q(db, `select sum(shares*price)::text || '|' || sum(shares*cost)::text
                       from portfolio_holdings`)
  check('aggregate carrying value and cost basis are byte-identical',
    after === before, `before ${before}  after ${after}`)

  for (const r of FIVE) {
    const got = q(db, `select shares::text || '|' || price::text || '|' || cost::text
                       from portfolio_holdings where id = '${r.id}'`)
    const want = [
      (Number(r.shares) * r.ratio).toFixed(4),
      (Number(r.price) / r.ratio).toFixed(4),
      (Number(r.cost) / r.ratio).toFixed(2),
    ].join('|')
    check(`${r.id.slice(0, 8)} is ${want.split('|')[0]} @ ${want.split('|')[1]}`,
      got === want, `got ${got}  want ${want}`)

    const rowValue = q(db, `select (shares*price)::text from portfolio_holdings where id='${r.id}'`)
    const wantValue = (Number(r.shares) * Number(r.price)).toFixed(8)
    check(`${r.id.slice(0, 8)} per-row carrying value unchanged`,
      Number(rowValue) === Number(wantValue), `got ${rowValue} want ${wantValue}`)
  }

  check('no holding row outside the five was touched',
    q(db, `select count(*) from portfolio_holdings
           where updated_at is distinct from null
             and id not in (${FIVE.map(r => `'${r.id}'`).join(',')})`) === '0')

  check('both stale draft baselines are discarded',
    q(db, 'select count(*) from simulations') === '0')
}

/* ── 2. Double application ─────────────────────────────────────────────── */
console.log('\na second run cannot divide a second time:')
{
  const db = newDb('twice')
  const first = applyMigration(db)
  check('first run succeeds', first.ok, first.err)

  const snapshot = q(db, `select string_agg(id::text || ':' || shares::text || ':' || price::text, ',' order by id)
                          from portfolio_holdings`)
  const second = applyMigration(db)
  check('second run ABORTS', !second.ok,
    second.ok ? 'it succeeded, which would halve the prices again' : '')
  check('the abort names already-applied as a cause',
    !second.ok && /already been applied/i.test(second.err),
    second.err?.slice(0, 300))
  check('no row changed on the refused second run',
    q(db, `select string_agg(id::text || ':' || shares::text || ':' || price::text, ',' order by id)
           from portfolio_holdings`) === snapshot)
}

/* ── 3. Scope guard ────────────────────────────────────────────────────── */
console.log('\nit refuses when a target row is not in the authorized organization:')
{
  const db = newDb('scope')
  // Move one target portfolio to another tenant: the id list is unchanged, so
  // only a check against the ROWS can catch this.
  q(db, `update portfolios set organization_id = '${OTHER_ORG}' where id = '${CQ}'`)
  const res = applyMigration(db)
  check('the migration ABORTS', !res.ok, res.ok ? 'it wrote to another tenant' : '')
  check('the abort names the scope check',
    !res.ok && /scope check failed/i.test(res.err), res.err?.slice(0, 300))
  check('the demo-org rows are untouched',
    q(db, `select count(*) from portfolio_holdings where price = 4985.0000`) === '2')
}

/* ── 4. Completeness guard ─────────────────────────────────────────────── */
console.log('\nit refuses when seeding has added a sixth demo-org row for these assets:')
{
  const db = newDb('sixth')
  q(db, `insert into portfolio_holdings (id, portfolio_id, asset_id, shares, price, cost, date)
         values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '${GEC}', '${NOW_ASSET}',
                 100.0000, 942.3000, 942.30, '2026-12-01')`)
  const res = applyMigration(db)
  check('the migration ABORTS', !res.ok, res.ok ? 'it half-applied the correction' : '')
  check('the abort names the completeness check',
    !res.ok && /completeness check failed/i.test(res.err), res.err?.slice(0, 300))
  check('nothing was restated',
    q(db, `select count(*) from portfolio_holdings where price = 942.3000`) === '4')
}

/* ── 5. Baseline guard ─────────────────────────────────────────────────── */
console.log('\nit refuses to discard a Trade Lab baseline that now holds work:')
{
  const db = newDb('baseline')
  q(db, `insert into simulation_trades (simulation_id, asset_id)
         values ('${SIM_GEC}', '${NOW_ASSET}')`)
  const res = applyMigration(db)
  check('the migration ABORTS', !res.ok, res.ok ? 'it destroyed a user draft' : '')
  check('the abort names the baseline it would have discarded',
    !res.ok && /Trade Lab baseline/i.test(res.err), res.err?.slice(0, 300))
  check('the trade draft survives',
    q(db, 'select count(*) from simulation_trades') === '1')
  check('the holdings were rolled back too, so the correction is all-or-nothing',
    q(db, `select count(*) from portfolio_holdings where price = 4985.0000`) === '2')
}

/* ── 6. Atomicity ──────────────────────────────────────────────────────── */
console.log('\nthe correction is atomic:')
{
  const db = newDb('atomic')
  // Make the LAST row unmatchable. Rows 1-4 would already have been restated
  // by the time the loop reaches it.
  q(db, `update portfolio_holdings set shares = 18573.0000 where id = '${FIVE[4].id}'`)
  const res = applyMigration(db)
  check('the migration ABORTS on the fifth row', !res.ok, res.ok ? 'it partially applied' : '')
  // Only row 5's SHARES were perturbed, so all five prices should still read
  // at their original values -- including the four the loop had already
  // restated before it reached the fifth and aborted.
  check('the four already-restated rows are rolled back',
    q(db, `select count(*) from portfolio_holdings
           where price in (4985.0000, 942.3000)`) === '5',
    q(db, `select string_agg(id::text || '=' || price::text, ' ' order by id) from portfolio_holdings`))
  check('the baselines are NOT left discarded',
    q(db, 'select count(*) from simulations') === '2')
}

/* ── 7. Through the REAL runner, with the narrow manifest ───────────────── */
console.log('\nthe real runner honours the narrow manifest end to end:')
{
  const db = `split_runner_${Date.now().toString(36)}`
  created.push(db)
  q('postgres', `create database ${db}`)
  psql(db, ['-f', resolve(REPO, 'scripts/release/test/prerequisites.sql')])
  // The runner refuses a database that does not look like production. Seed
  // the manifest's own known-applied anchors so it recognises this one --
  // which is itself worth noting: that check is live, and it fired on the
  // first attempt here before these two rows existed.
  q(db, `insert into supabase_migrations.schema_migrations (version)
         values ('20261203030000'), ('20261207120000')`)
  q(db, `insert into organizations (id, name) values
    ('${DEMO_ORG}', 'Tesseract Demo'), ('${OTHER_ORG}', 'Other')`)
  q(db, `insert into portfolios (id, organization_id, name) values
    ('${GEC}', '${DEMO_ORG}', 'Global Equity Core'),
    ('${CQ}',  '${DEMO_ORG}', 'Concentrated Quality')`)
  q(db, `insert into assets (id, symbol) values
    ('${NOW_ASSET}', 'NOW'), ('${BKNG_ASSET}', 'BKNG')`)
  for (const r of FIVE) {
    q(db, `insert into portfolio_holdings (id, portfolio_id, asset_id, shares, price, cost, date)
           values ('${r.id}','${r.pf}','${r.asset}',${r.shares},${r.price},${r.cost},'${r.date}')`)
  }
  q(db, `insert into simulations (id, portfolio_id, name, status) values
    ('${SIM_GEC}', '${GEC}', 'Workbench', 'draft'),
    ('${SIM_CQ}',  '${CQ}',  'Workbench', 'draft')`)

  const runner = (env = {}) => {
    try {
      return {
        code: 0,
        out: execFileSync(process.execPath, [resolve(REPO, 'scripts/release/run-release.mjs')], {
          encoding: 'utf8', timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            RELEASE_REPO_ROOT: REPO,
            RELEASE_MANIFEST: 'supabase/release/demo-split-correction-manifest.json',
            RELEASE_PSQL: `${PG}/psql.exe`,
            RELEASE_PGHOST: 'localhost',
            RELEASE_PGPORT: PORT,
            RELEASE_PGUSER: SUPER,
            RELEASE_PGDATABASE: db,
            RELEASE_DRY_RUN: '1',
            ...env,
          },
        }),
      }
    } catch (err) {
      return { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` }
    }
  }

  const dry = runner()
  check('dry run succeeds', dry.code === 0, dry.out.slice(-600))
  check('dry run acts on exactly ONE version, not twelve',
    /1 versions?\b/.test(dry.out) || /\b1 version\b/.test(dry.out),
    dry.out.split('\n').filter(l => /manifest:/.test(l)).join(' | '))
  check('dry run wrote nothing to the holdings',
    q(db, 'select count(*) from portfolio_holdings where price = 4985.0000') === '2')
  check('dry run recorded no history row',
    q(db, `select count(*) from supabase_migrations.schema_migrations
           where version = '20261207230000'`) === '0')

  const exec = runner({ RELEASE_DRY_RUN: '0' })
  check('execute run succeeds', exec.code === 0, exec.out.slice(-900))
  check('the five rows are restated',
    q(db, `select count(*) from portfolio_holdings
           where (shares = 13650.0000 and price = 199.4000)
              or (shares = 12630.0000 and price = 188.4600)
              or (shares = 92860.0000 and price = 188.4600)`) === '5')
  check('aggregate carrying value is exactly 27704515.20',
    q(db, 'select round(sum(shares*price),2)::text from portfolio_holdings') === '27704515.20')
  check('the history row is recorded',
    q(db, `select count(*) from supabase_migrations.schema_migrations
           where version = '20261207230000'`) === '1')
  // Name the versions rather than count them. A count would also pass if the
  // runner had recorded some other version in place of one of the anchors,
  // which is the mistake this whole release mechanism exists to prevent.
  check('no version OTHER than the manifest entry was recorded',
    q(db, `select string_agg(version, ',' order by version)
           from supabase_migrations.schema_migrations`)
      === '20261203030000,20261207120000,20261207230000',
    q(db, `select string_agg(version, ',' order by version)
           from supabase_migrations.schema_migrations`))

  // A re-run exits 0, because the version is already recorded and there is
  // genuinely nothing to do -- that is correct, and it is NOT the same thing
  // as being safe. The property that matters is that the second run does not
  // divide the prices a second time, so assert the ROWS, not the exit code.
  const snapshot = q(db, `select string_agg(id::text || ':' || shares::text || ':' ||
                                            price::text || ':' || cost::text, ',' order by id)
                          from portfolio_holdings`)
  const again = runner({ RELEASE_DRY_RUN: '0' })
  check('a re-run reports the version as already recorded',
    /already recorded|skip/i.test(again.out), again.out.slice(-400))
  check('a re-run leaves every value untouched -- no second division',
    q(db, `select string_agg(id::text || ':' || shares::text || ':' ||
                             price::text || ':' || cost::text, ',' order by id)
           from portfolio_holdings`) === snapshot)
  check('a re-run still totals exactly 27704515.20',
    q(db, 'select round(sum(shares*price),2)::text from portfolio_holdings') === '27704515.20')
  check('a re-run records no duplicate history row',
    q(db, `select count(*) from supabase_migrations.schema_migrations
           where version = '20261207230000'`) === '1')

  // And prove the migration ITSELF would refuse, independently of the runner
  // skipping it -- so the safety does not rest on the history row alone.
  const direct = applyMigration(db)
  check('the migration file refuses to run against already-corrected rows',
    !direct.ok, direct.ok ? 'it divided a second time' : '')
  check('values survive that direct second attempt',
    q(db, 'select round(sum(shares*price),2)::text from portfolio_holdings') === '27704515.20')
}

/* ── 8. The manifest checksum guard ────────────────────────────────────── */
console.log('\nthe manifest refuses a migration file that changed after freezing:')
{
  const db = `split_tamper_${Date.now().toString(36)}`
  created.push(db)
  q('postgres', `create database ${db}`)
  psql(db, ['-f', resolve(REPO, 'scripts/release/test/prerequisites.sql')])

  const original = readFileSync(MIGRATION, 'utf8')
  try {
    writeFileSync(MIGRATION, `${original}\n-- tampered\n`)
    let res
    try {
      execFileSync(process.execPath, [resolve(REPO, 'scripts/release/run-release.mjs')], {
        encoding: 'utf8', timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          RELEASE_REPO_ROOT: REPO,
          RELEASE_MANIFEST: 'supabase/release/demo-split-correction-manifest.json',
          RELEASE_PSQL: `${PG}/psql.exe`,
          RELEASE_PGHOST: 'localhost', RELEASE_PGPORT: PORT,
          RELEASE_PGUSER: SUPER, RELEASE_PGDATABASE: db, RELEASE_DRY_RUN: '1',
        },
      })
      res = { code: 0, out: '' }
    } catch (err) {
      res = { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` }
    }
    check('the runner ABORTS on a checksum mismatch', res.code !== 0,
      res.code === 0 ? 'a modified migration was accepted' : '')
    check('the abort names the checksum', /checksum mismatch/i.test(res.out),
      res.out.slice(-400))
  } finally {
    writeFileSync(MIGRATION, original)
  }
  check('the migration file is restored byte-for-byte',
    readFileSync(MIGRATION, 'utf8') === original)
}

/* ── Teardown ──────────────────────────────────────────────────────────── */
for (const db of created) {
  try { q('postgres', `drop database if exists ${db} with (force)`) } catch { /* best effort */ }
}

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) {
  console.log('\nfailures:')
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
console.log('\nPASS: the correction preserves carrying value and cost exactly, and every')
console.log('guard was shown to fire on the state it exists to refuse.')
