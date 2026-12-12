/**
 * Proves the refusals in Restore-StagingFromProduction.ps1 and
 * reset-staging-public.sql actually fire, against an EPHEMERAL LOCAL
 * POSTGRES. Nothing here touches production or staging, and nothing here
 * needs a real credential.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * The procedure's one destructive step empties a schema. Everything standing
 * between that and an accident is a set of refusals, and a refusal nobody has
 * watched refuse is decoration. On 2026-11-15 a CREATE TABLE probe ran against
 * production and returned `[]` with no prompt and no error, which is the exact
 * failure shape this harness exists to rule out.
 *
 * So two databases are built on a throwaway cluster: one shaped like
 * production (migration ledger with 830 rows, 149 assets, 51,740 price rows,
 * a market_data_cache table) and one shaped like staging (no ledger, 10
 * assets, 0 price rows). Login roles named `postgres.<ref>` make the
 * connection strings indistinguishable in form from the real ones.
 *
 * Then each guard is handed the input it exists to reject:
 *
 *   1  missing env var                      -> refuses
 *   2  URI with no password                 -> refuses
 *   3  both URLs the same database          -> refuses
 *   4  target labelled with the PROD ref    -> refuses before connecting
 *   5  target labelled staging but PROD-
 *      SHAPED contents                      -> refuses, and this is the one
 *                                              that matters most
 *   6  source labelled prod but staging-
 *      shaped contents                      -> refuses
 *   7  source production-shaped but far
 *      fewer tables than measured           -> refuses
 *   8  step 5 with no step-4 acceptance      -> refuses
 *   9  genuine prod + genuine staging        -> ACCEPTS (the guard is not
 *                                              simply always-refusing)
 *  10  reset against prod-shaped contents    -> refuses on the ledger
 *  11  reset against prod-shaped contents
 *      WITH -AllowPopulated                  -> still refuses (the ledger
 *                                              check has no override)
 *  12  reset against staging-shaped          -> empties public, KEEPS the
 *                                              schema, and leaves default
 *                                              privileges untouched
 *  13  verify-parity.sql                     -> returns every documented field
 *
 * Run: node scripts/staging/test-restore-guards.mjs
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const PGBIN = process.env.PGBIN ?? 'C:/pgsql/bin'
const PORT = process.env.PGPORT_TEST ?? '55444'
const PS1 = path.join(HERE, 'Restore-StagingFromProduction.ps1')

const PROD_REF = 'wfcebeagznzgeuyysbnt'
const STAGING_REF = 'pdajkwtrrjcqnjsyvyqt'
const PW = 'harness-only-not-a-real-secret'

const bin = n => path.join(PGBIN, process.platform === 'win32' ? `${n}.exe` : n)

let DATA
let WORK
const results = []

function psqlAdmin(db, sql) {
  const r = spawnSync(
    bin('psql'),
    ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', db,
      '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-c', sql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } },
  )
  if (r.status !== 0) throw new Error(`setup failed on ${db}:\n${(r.stdout ?? '') + (r.stderr ?? '')}`)
  return r.stdout ?? ''
}

const url = (user, db) =>
  `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(PW)}@127.0.0.1:${PORT}/${db}`

/* Runs the PowerShell procedure with a given environment and work directory. */
function runPs(args, { prodUrl, stagingUrl, work }) {
  const env = { ...process.env, PGBIN }
  delete env.TQ_PROD_DB_URL
  delete env.TQ_STAGING_DB_URL
  if (prodUrl !== undefined) env.TQ_PROD_DB_URL = prodUrl
  if (stagingUrl !== undefined) env.TQ_STAGING_DB_URL = stagingUrl

  const r = spawnSync('powershell', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1,
    ...args,
    '-SslMode', 'prefer',
    '-WorkDir', work,
  ], { encoding: 'utf8', env, timeout: 180_000 })
  return { ok: r.status === 0, out: ((r.stdout ?? '') + (r.stderr ?? '')) }
}

function freshWork(tag) {
  const w = path.join(WORK, tag)
  mkdirSync(w, { recursive: true })
  return w
}

function expectRefusal(name, args, opts, needle) {
  const { ok, out } = runPs(args, opts)
  const refused = !ok
  const matched = refused && out.includes(needle)
  results.push({ name, ok: matched })
  if (matched) {
    const line = (out.match(/ABORT:[^\r\n]*/) ?? out.match(/REFUSING[^\r\n]*/) ?? [''])[0]
    console.log(`  ok   ${name}\n         [${line.slice(0, 118)}]`)
  } else if (!refused) {
    console.log(`  FAIL ${name}\n         <-- IT SUCCEEDED. The guard does nothing.`)
  } else {
    console.log(`  FAIL ${name}\n         refused, but not on "${needle}":\n         ${out.replace(/\s+/g, ' ').slice(0, 300)}`)
  }
}

function expectSuccess(name, args, opts, needle) {
  const { ok, out } = runPs(args, opts)
  const good = ok && (!needle || out.includes(needle))
  results.push({ name, ok: good })
  console.log(`${good ? '  ok  ' : '  FAIL'} ${name}`)
  if (!good) console.log(`         ${out.replace(/\s+/g, ' ').slice(0, 500)}`)
}

/*
 * The two fixtures. Only the columns the guards actually read are created --
 * this harness tests the refusals, not the schema, and a faithful 305-table
 * copy would make it slow without testing anything more.
 */
function buildFixture(db, { ledgerRows, assets, prices, marketDataCache, tables }) {
  psqlAdmin(db, `
    create extension if not exists pgcrypto;
    do $$ begin
      if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
      if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if;
    end $$;
    grant usage on schema public to anon, authenticated, service_role;

    create schema if not exists auth;
    create schema if not exists storage;
    create schema if not exists cron;
    create table if not exists auth.users (id uuid primary key default gen_random_uuid());
    create table if not exists storage.buckets (
      id text primary key, name text, public boolean default false,
      avif_autodetection boolean default false, file_size_limit bigint,
      allowed_mime_types text[]);
    create table if not exists cron.job (jobid bigserial primary key, jobname text, schedule text, command text);

    create table public.assets (
      id uuid primary key default gen_random_uuid(), symbol text, lifecycle_status text);
    alter table public.assets enable row level security;
    create policy assets_read on public.assets for select to authenticated using (true);

    create table public.price_history_cache (
      id bigserial primary key, symbol text, date date, close numeric);
    alter table public.price_history_cache enable row level security;
    create policy phc_read on public.price_history_cache for select to authenticated using (true);

    insert into public.assets (symbol) select 'SYM' || i from generate_series(1, ${assets}) i;
    insert into public.price_history_cache (symbol, date, close)
      select 'SYM', current_date - i, 1 from generate_series(1, ${prices}) i;
  `)

  if (marketDataCache) {
    psqlAdmin(db, `
      create table public.market_data_cache (k text primary key, v jsonb);
      alter table public.market_data_cache enable row level security;`)
  }

  if (ledgerRows > 0) {
    psqlAdmin(db, `
      create schema supabase_migrations;
      create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
      insert into supabase_migrations.schema_migrations (version)
        select to_char(20250000000000::bigint + i, 'FM99999999999999')
        from generate_series(1, ${ledgerRows}) i;`)
  }

  // Filler tables so the "far fewer tables than measured" threshold can be
  // exercised from both sides.
  if (tables > 0) {
    psqlAdmin(db, `
      do $$ begin
        for i in 1..${tables} loop
          execute format('create table public.filler_%s (id int primary key)', i);
          execute format('alter table public.filler_%s enable row level security', i);
          execute format('create policy p_%s on public.filler_%s for select to authenticated using (true)', i, i);
          execute format('create policy q_%s on public.filler_%s for insert to authenticated with check (true)', i, i);
          execute format('create policy r_%s on public.filler_%s for update to authenticated using (true)', i, i);
        end loop;
      end $$;`)
  }

  // Default privileges on public, so the reset script's "did they change?"
  // assertion has something real to compare.
  psqlAdmin(db, `
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant select on tables to authenticated;`)
}

function teardown() {
  try { execFileSync(bin('pg_ctl'), ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }) } catch { /* down */ }
  for (const d of [DATA, WORK]) {
    if (d) { try { rmSync(d, { recursive: true, force: true }) } catch { /* best effort */ } }
  }
}

try {
  DATA = mkdtempSync(path.join(tmpdir(), 'tq-guards-pg-'))
  WORK = mkdtempSync(path.join(tmpdir(), 'tq-guards-work-'))
  console.log(`\nephemeral postgres in ${DATA} on port ${PORT}`)
  console.log(`work directories under ${WORK}\n`)

  execFileSync(bin('initdb'), ['-D', DATA, '-U', 'postgres', '--auth=trust', '-E', 'UTF8'], { stdio: 'ignore' })
  execFileSync(bin('pg_ctl'), ['-D', DATA, '-o', `-p ${PORT} -h 127.0.0.1`, '-l', path.join(DATA, 'log'), 'start'], { stdio: 'ignore' })

  console.log('fixtures')
  // Login roles named exactly as the Supabase session pooler names them, so a
  // harness connection string is indistinguishable in form from a real one.
  psqlAdmin('postgres', `
    create role "postgres.${PROD_REF}" login superuser password '${PW}';
    create role "postgres.${STAGING_REF}" login superuser password '${PW}';`)
  for (const db of ['prodlike', 'staglike', 'thinprod']) {
    execFileSync(bin('createdb'), ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', db],
      { stdio: 'ignore', env: { ...process.env, PGPASSWORD: 'postgres' } })
  }
  buildFixture('prodlike', { ledgerRows: 830, assets: 149, prices: 2000, marketDataCache: true, tables: 310 })
  buildFixture('staglike', { ledgerRows: 0, assets: 10, prices: 0, marketDataCache: false, tables: 0 })
  // Production-SHAPED but structurally thin: trips the table/policy threshold.
  buildFixture('thinprod', { ledgerRows: 830, assets: 149, prices: 2000, marketDataCache: true, tables: 0 })
  console.log('  ok   prodlike (ledger 830, 149 assets, 2000 price rows, 312 tables)')
  console.log('  ok   staglike (no ledger, 10 assets, 0 price rows)')
  console.log('  ok   thinprod (production-shaped contents, almost no tables)')

  const PROD_URL = url(`postgres.${PROD_REF}`, 'prodlike')
  const STAG_URL = url(`postgres.${STAGING_REF}`, 'staglike')
  const THIN_URL = url(`postgres.${PROD_REF}`, 'thinprod')
  // Same ref the real staging uses, but pointed at production-shaped data.
  const WOLF_URL = url(`postgres.${STAGING_REF}`, 'prodlike')

  console.log('\nenvironment and shape refusals')
  expectRefusal('a missing TQ_STAGING_DB_URL refuses',
    ['-Step', '1'], { prodUrl: PROD_URL, work: freshWork('t1') },
    'TQ_STAGING_DB_URL is not set')

  expectRefusal('a URI with no password refuses',
    ['-Step', '1'],
    { prodUrl: PROD_URL, stagingUrl: `postgresql://postgres.${STAGING_REF}@127.0.0.1:${PORT}/staglike`, work: freshWork('t2') },
    'has no user:password')

  expectRefusal('the same database for both refuses',
    ['-Step', '1'], { prodUrl: PROD_URL, stagingUrl: PROD_URL, work: freshWork('t3') },
    'same database')

  expectRefusal('a target carrying the PRODUCTION ref refuses',
    ['-Step', '1'], { prodUrl: PROD_URL, stagingUrl: url(`postgres.${PROD_REF}`, 'staglike'), work: freshWork('t4') },
    `needs ${STAGING_REF}`)

  console.log('\nthe content-derived refusals -- the ones a label cannot satisfy')
  expectRefusal('a target labelled staging with PRODUCTION contents refuses',
    ['-Step', '1'], { prodUrl: PROD_URL, stagingUrl: WOLF_URL, work: freshWork('t5') },
    'look like PRODUCTION')

  expectRefusal('a source labelled production with staging contents refuses',
    ['-Step', '1'], { prodUrl: url(`postgres.${PROD_REF}`, 'staglike'), stagingUrl: STAG_URL, work: freshWork('t6') },
    'do not look like production')

  expectRefusal('a production-shaped source with too few tables refuses',
    ['-Step', '1'], { prodUrl: THIN_URL, stagingUrl: STAG_URL, work: freshWork('t7') },
    'Refusing to export a schema')

  console.log('\nstep ordering')
  expectRefusal('step 5 without step 4 acceptance refuses',
    ['-Step', '5'], { prodUrl: PROD_URL, stagingUrl: STAG_URL, work: freshWork('t8') },
    'has not completed')

  console.log('\nand it is not simply always refusing')
  const okWork = freshWork('t9')
  expectSuccess('a genuine production source and staging target is ACCEPTED',
    ['-Step', '1'], { prodUrl: PROD_URL, stagingUrl: STAG_URL, work: okWork },
    'target IS staging')

  console.log('\nthe reset script itself')
  const resetSql = path.join(HERE, 'reset-staging-public.sql')
  const runReset = (db, allowPopulated) => {
    const env = { ...process.env, PGPASSWORD: PW }
    if (allowPopulated) env.PGOPTIONS = '-c tq.allow_populated=1'
    const r = spawnSync(bin('psql'), [
      '-h', '127.0.0.1', '-p', PORT, '-U', `postgres.${db === 'prodlike' ? PROD_REF : STAGING_REF}`,
      '-d', db, '-X', '-q', '-f', resetSql,
    ], { encoding: 'utf8', env })
    return { ok: r.status === 0, out: ((r.stdout ?? '') + (r.stderr ?? '')) }
  }

  {
    const { ok, out } = runReset('prodlike', false)
    const good = !ok && /migration-ledger rows/.test(out)
    results.push({ name: 'the reset refuses a database with a migration ledger', ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} the reset refuses a database with a migration ledger`)
    if (!good) console.log(`         ${out.replace(/\s+/g, ' ').slice(0, 300)}`)
  }
  {
    const { ok, out } = runReset('prodlike', true)
    const good = !ok && /migration-ledger rows/.test(out)
    results.push({ name: '-AllowPopulated does NOT bypass the ledger refusal', ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} -AllowPopulated does NOT bypass the ledger refusal`)
    if (!good) console.log(`         ${out.replace(/\s+/g, ' ').slice(0, 300)}`)
  }
  {
    const n = s => (s.match(/-?\d+/) ?? ['x'])[0]
    const OWN = `select
      (select count(*) from pg_class c join pg_namespace s on s.oid=c.relnamespace
         where s.nspname='public' and c.relkind in ('r','v','m','S')
           and not exists (select 1 from pg_depend d where d.objid=c.oid and d.deptype='e'))
      + (select count(*) from pg_proc p join pg_namespace s on s.oid=p.pronamespace
         where s.nspname='public'
           and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e'))`
    const EXT = `select count(*) from pg_proc p join pg_namespace s on s.oid=p.pronamespace
      where s.nspname='public' and exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')`
    const ACL = `select count(*) from pg_default_acl d
      join pg_namespace s on s.oid=d.defaclnamespace where s.nspname='public'`

    const ownBefore = n(psqlAdmin('staglike', OWN))
    const extBefore = n(psqlAdmin('staglike', EXT))
    const aclBefore = n(psqlAdmin('staglike', ACL))
    const { ok, out } = runReset('staglike', false)
    const ownAfter = n(psqlAdmin('staglike', OWN))
    const extAfter = n(psqlAdmin('staglike', EXT))
    const aclAfter = n(psqlAdmin('staglike', ACL))
    const schemaAlive = n(psqlAdmin('staglike', `select count(*) from pg_namespace where nspname='public'`))

    // The fixture installs pgcrypto INTO public on purpose, so this also
    // proves the extension skip: its functions must survive, be reported, and
    // not be mistaken for leftovers.
    const good = ok
      && ownBefore !== '0' && ownAfter === '0'
      && extBefore !== '0' && extAfter === extBefore
      && schemaAlive === '1'
      && aclBefore === aclAfter && aclBefore !== '0'
      && /extension-owned object/.test(out)
    const label = 'the reset empties public, keeps the schema, its default privileges and its extensions'
    results.push({ name: label, ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} ${label}`)
    console.log(`         schema objects ${ownBefore} -> ${ownAfter}   extension-owned ${extBefore} -> ${extAfter}   default-acl ${aclBefore} -> ${aclAfter}   public schema present=${schemaAlive}`)
    if (!good) console.log(`         ${out.replace(/\s+/g, ' ').slice(0, 600)}`)
  }

  console.log('\nverify-parity.sql')
  {
    // Against prodlike, which still has its objects (the reset was refused).
    const r = spawnSync(bin('psql'), [
      '-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'prodlike',
      '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1',
      '-f', path.join(HERE, 'verify-parity.sql'),
    ], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } })
    const line = (r.stdout ?? '').trim()
    const wanted = ['tables', 'columns', 'policies', 'functions', 'indexes', 'triggers', 'types',
      'fingerprint', 'policyprint', 'unconditional', 'anon_definer', 'rls_off', 'nopolicy',
      'defacl_anon_fn', 'net_callers', 'fdw_servers', 'custom_role', 'auth_triggers',
      'buckets', 'public_buckets', 'storage_policies', 'ledger_table']
    const missing = wanted.filter(k => !line.includes(`${k}=`))
    const good = r.status === 0 && missing.length === 0
    results.push({ name: 'verify-parity.sql returns every documented field', ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} verify-parity.sql returns every documented field`)
    if (!good) console.log(`         status=${r.status} missing=${missing.join(', ')}\n         ${((r.stdout ?? '') + (r.stderr ?? '')).slice(0, 400)}`)
    else {
      const unc = (line.match(/unconditional=(\d+)/) ?? [])[1]
      const anon = (line.match(/anon_definer=(\d+)/) ?? [])[1]
      console.log(`         unconditional=${unc} anon_definer=${anon} (fixture values, reported to show the fields are live)`)
    }
  }

  const failed = results.filter(r => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  if (failed.length) {
    console.log('\nFAILED:')
    for (const f of failed) console.log(`  - ${f.name}`)
    process.exitCode = 1
  } else {
    console.log('\nThe restore procedure is PROVEN to refuse:')
    console.log('  a missing or malformed credential, the same database twice, a target')
    console.log('  carrying the production ref, a target whose CONTENTS are production,')
    console.log('  a source whose contents are not, a source too thin to be production,')
    console.log('  and a destructive step run out of order -- while still accepting the')
    console.log('  one correct pairing. The reset keeps the schema and its default')
    console.log('  privileges, and -AllowPopulated cannot talk it past a migration ledger.')
  }
} catch (e) {
  console.error(`\nharness error: ${e.message}`)
  process.exitCode = 1
} finally {
  teardown()
}
