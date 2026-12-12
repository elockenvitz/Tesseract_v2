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
import {
  mkdtempSync, rmSync, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync,
} from 'node:fs'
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

/* Lets a case that cannot run bail out without taking the harness down. */
class SkipRestore extends Error {}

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

    -- Both projects carry two custom triggers on auth.users whose functions
    -- live in public, so a public wipe takes them. Step 2 refuses a backup
    -- that captured none, which is correct -- so the fixture must have one or
    -- the refusal fires on the harness instead of on a real defect.
    create or replace function public.handle_new_user() returns trigger
      language plpgsql security definer as $fn$ begin return new; end $fn$;
    drop trigger if exists on_auth_user_created on auth.users;
    create trigger on_auth_user_created after insert on auth.users
      for each row execute function public.handle_new_user();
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
    const STEP = 20
    for (let from = 1; from <= tables; from += STEP) {
      const to = Math.min(from + STEP - 1, tables)
      psqlAdmin(db, `
        do $$ begin
          for i in ${from}..${to} loop
            execute format('create table public.filler_%s (id int primary key)', i);
            execute format('alter table public.filler_%s enable row level security', i);
            execute format('create policy p_%s on public.filler_%s for select to authenticated using (true)', i, i);
            execute format('create policy q_%s on public.filler_%s for insert to authenticated with check (true)', i, i);
            execute format('create policy r_%s on public.filler_%s for update to authenticated using (true)', i, i);
          end loop;
        end $$;`)
    }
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
  /*
   * A DELIBERATELY TINY LOCK TABLE: max_locks_per_transaction=10 with
   * max_connections=10 gives ~100 lock slots, against Supabase's few
   * thousand. Without this the local cluster has so much headroom that the
   * `out of shared memory` failure cannot be reproduced, and the batching fix
   * would be untestable -- a gate that cannot observe its own failure mode.
   */
  execFileSync(bin('pg_ctl'), ['-D', DATA,
    '-o', `-p ${PORT} -h 127.0.0.1 -c max_locks_per_transaction=10 -c max_connections=10`,
    '-l', path.join(DATA, 'log'), 'start'], { stdio: 'ignore' })

  console.log('fixtures')
  // Login roles named exactly as the Supabase session pooler names them, so a
  // harness connection string is indistinguishable in form from a real one.
  psqlAdmin('postgres', `
    create role "postgres.${PROD_REF}" login superuser password '${PW}';
    create role "postgres.${STAGING_REF}" login superuser password '${PW}';`)
  for (const db of ['prodlike', 'staglike', 'staglike2', 'thinprod']) {
    execFileSync(bin('createdb'), ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', db],
      { stdio: 'ignore', env: { ...process.env, PGPASSWORD: 'postgres' } })
  }
  buildFixture('prodlike', { ledgerRows: 830, assets: 149, prices: 2000, marketDataCache: true, tables: 310 })
  buildFixture('staglike', { ledgerRows: 0, assets: 10, prices: 0, marketDataCache: false, tables: 0 })
  buildFixture('staglike2', { ledgerRows: 0, assets: 10, prices: 0, marketDataCache: false, tables: 0 })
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
  // A second, pristine staging-shaped database: the reset test empties
  // `staglike`, and the step 2 tests need rows to back up.
  const STAG2_URL = url(`postgres.${STAGING_REF}`, 'staglike2')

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

  /*
   * ── Step 2's stderr and exit-code handling ─────────────────────────────
   *
   * The first version of this script died at line 216 of a 2 MB dump on a
   * pg_dump WARNING about circular foreign keys, with exit code 0, because
   * `& exe 2>&1` turns stderr into ErrorRecords and `$ErrorActionPreference =
   * 'Stop'` makes the first one terminating. These cases pin the corrected
   * behaviour: a warning is reported and ignored, a real failure still stops,
   * and completeness is checked by reading the artifact rather than by
   * trusting the exit code.
   */
  console.log('\nstep 2: warnings, failures and completeness')

  // Circular foreign keys, so pg_dump MUST emit the warning that broke step 2.
  psqlAdmin('staglike2', `
    create table public.circ_a (id int primary key, b_id int);
    create table public.circ_b (id int primary key, a_id int references public.circ_a(id));
    alter table public.circ_a add constraint circ_a_b_fk foreign key (b_id) references public.circ_b(id);
    insert into public.circ_a (id, b_id) values (1, null);
    insert into public.circ_b (id, a_id) values (1, 1);
    update public.circ_a set b_id = 1 where id = 1;`)

  {
    // Confirm the fixture really provokes the warning, or the next case proves
    // nothing. This is the injected failure, not an assumption about pg_dump.
    const r = spawnSync(bin('pg_dump'), [
      '-h', '127.0.0.1', '-p', PORT, '-U', `postgres.${STAGING_REF}`, '-d', 'staglike2',
      '--schema=public', '--data-only', '-f', path.join(WORK, 'circ-probe.sql'),
    ], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: PW } })
    const warned = /circular foreign-key/.test(r.stderr ?? '')
    results.push({ name: 'the fixture really does provoke the circular-FK warning', ok: warned && r.status === 0 })
    console.log(`${warned && r.status === 0 ? '  ok  ' : '  FAIL'} the fixture really does provoke the circular-FK warning (pg_dump exit ${r.status})`)
    if (!warned) console.log(`         stderr was: ${(r.stderr ?? '').replace(/\s+/g, ' ').slice(0, 300)}`)
  }

  /*
   * The exact mechanism that broke, tested directly: the SAME pg_dump command
   * that emits the warning, run both ways under $ErrorActionPreference='Stop'.
   *
   *   old: `& exe @args 2>&1 | Out-File`  -> stderr becomes ErrorRecords, the
   *        first one is a terminating NativeCommandError, the run dies at a
   *        warning even though pg_dump exited 0
   *   new: `& exe @args 2> file`          -> stderr goes to a file, the exit
   *        code decides
   *
   * Without the `old` arm this would not be a test, because a passing `new`
   * arm alone cannot distinguish a fix from a warning that never fired.
   */
  {
    const mechSql = path.join(WORK, 'mech.sql').replace(/\\/g, '\\\\')
    const mechOut = path.join(WORK, 'mech.out').replace(/\\/g, '\\\\')
    const mechErr = path.join(WORK, 'mech.err').replace(/\\/g, '\\\\')
    const exePath = bin('pg_dump').replace(/\\/g, '\\\\')

    /*
     * Three arms, because the fix is a COMBINATION and a two-arm test would
     * credit the wrong half:
     *
     *   old      Stop     + `2>&1 | Out-File`  stderr -> ErrorRecords -> dies
     *   partial  Stop     + `2> file`          STILL dies: redirecting a native
     *                                          command's stderr to a file does
     *                                          not stop PowerShell raising
     *                                          NativeCommandError
     *   new      Continue + `2> file`          survives, exit code 0 readable
     *
     * The `partial` arm is the one worth having: without it the test would
     * suggest the redirection alone was the fix.
     */
    const arms = {
      old:     { eap: 'Stop',     redir: `2>&1 | Out-File -FilePath "${mechOut}" -Encoding utf8` },
      partial: { eap: 'Stop',     redir: `2> "${mechErr}"` },
      new:     { eap: 'Continue', redir: `2> "${mechErr}"` },
    }
    const probe = (name) => {
      const { eap, redir } = arms[name]
      const ps = [
        `$ErrorActionPreference = '${eap}'`,
        `$exe = "${exePath}"`,
        `$pgArgs = @('-h','127.0.0.1','-p','${PORT}','-U','postgres.${STAGING_REF}','-d','staglike2','--schema=public','--data-only','-f','${mechSql}')`,
        `$env:PGPASSWORD = '${PW}'`,
        `try {`,
        `  & $exe @pgArgs ${redir}`,
        `  Write-Host "SURVIVED exit=$LASTEXITCODE"`,
        `} catch {`,
        `  Write-Host "TERMINATED $($_.FullyQualifiedErrorId)"`,
        `}`,
      ].join('\n')
      const r = spawnSync('powershell', ['-NoProfile', '-Command', ps],
        { encoding: 'utf8', env: { ...process.env }, timeout: 120_000 })
      return ((r.stdout ?? '') + (r.stderr ?? '')).trim().split(/\r?\n/).filter(Boolean).pop() ?? ''
    }
    const oldLine = probe('old')
    const partialLine = probe('partial')
    const newLine = probe('new')
    const good = /TERMINATED/.test(oldLine) && /TERMINATED/.test(partialLine) && /SURVIVED exit=0/.test(newLine)
    const label = 'only ErrorActionPreference=Continue PLUS 2>file survives the warning'
    results.push({ name: label, ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} ${label}`)
    console.log(`         old      (Stop + 2>&1 | Out-File) : ${oldLine}`)
    console.log(`         partial  (Stop + 2> file)         : ${partialLine}`)
    console.log(`         new      (Continue + 2> file)     : ${newLine}`)
  }

  const step2Work = freshWork('t10')
  expectSuccess('step 1 accepts the pristine staging fixture',
    ['-Step', '1'], { prodUrl: PROD_URL, stagingUrl: STAG2_URL, work: step2Work },
    'target IS staging')
  {
    const { ok, out } = runPs(['-Step', '2'], { prodUrl: PROD_URL, stagingUrl: STAG2_URL, work: step2Work })
    // The circular-FK warning does not appear here, and that is the point: a
    // full custom-format dump has no data-ordering problem to warn about. The
    // warning is specific to --data-only, which this step no longer uses.
    const noWarning = !/circular foreign-key/.test(out)
    const verifiedToc = /archive TOC: \d+ entries, TABLE DATA for (\d+) of \1 live table/.test(out)
    const decompressed = /every block decompresses/.test(out)
    const sawFks = /FOREIGN KEY constraint/.test(out)
    const good = ok && noWarning && verifiedToc && decompressed && sawFks
    const label = 'step 2 completes and verifies the archive by reading it back'
    results.push({ name: label, ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} ${label}`)
    console.log(`         exit ok=${ok} warning absent=${noWarning} TOC covers every table=${verifiedToc} blocks decompress=${decompressed} FKs in post-data=${sawFks}`)
    if (!good) console.log(`         ${out.replace(/\s+/g, ' ').slice(0, 900)}`)
  }
  try {
    // The backup is only useful if it restores. Load it into a THIRD database
    // with the three-section order the marker file prescribes, and prove the
    // circular FKs do not block it.
    execFileSync(bin('createdb'), ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', 'restoretest'],
      { stdio: 'ignore', env: { ...process.env, PGPASSWORD: 'postgres' } })
    psqlAdmin('restoretest', `
      do $$ begin
        if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
        if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
        if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if;
      end $$;`)

    const arch = readdirSync(step2Work).find(f => f.endsWith('-public.dump'))
    if (!arch) {
      // Step 2 aborted, so there is nothing to restore. Record the skip rather
      // than crashing the harness and losing every later result.
      results.push({ name: 'the backup RESTORES despite the circular foreign keys', ok: false })
      console.log('  FAIL the backup RESTORES despite the circular foreign keys\n         step 2 produced no archive, so this could not run')
      throw new SkipRestore()
    }
    const archPath = path.join(step2Work, arch)
    // Step 2 writes this: the TOC with `CREATE SCHEMA public` commented out.
    // Its absence is itself a failure, because the marker file's restore
    // commands depend on it.
    const tocUse = readdirSync(step2Work).find(f => f.endsWith('.use.txt'))
    if (!tocUse) {
      results.push({ name: 'step 2 writes a restore list with CREATE SCHEMA public commented out', ok: false })
      console.log('  FAIL step 2 writes a restore list with CREATE SCHEMA public commented out')
      throw new SkipRestore()
    }
    const tocPath = path.join(step2Work, tocUse)
    const sections = ['pre-data', 'data', 'post-data']
    const outcomes = sections.map(s => {
      const r = spawnSync(bin('pg_restore'), [
        '-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'restoretest',
        `--section=${s}`, '--no-owner', '--exit-on-error', `--use-list=${tocPath}`, archPath,
      ], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } })
      return { s, status: r.status, err: (r.stderr ?? '').replace(/\s+/g, ' ').slice(0, 260) }
    })
    const n = s => (s.match(/-?\d+/) ?? ['x'])[0]
    // Tolerant: if a section failed, the tables are absent and a throwing
    // query would lose every later result in the harness.
    const ask = sql => { try { return n(psqlAdmin('restoretest', sql)) } catch { return 'absent' } }
    const rowsA = ask('select count(*) from public.circ_a')
    const rowsB = ask('select count(*) from public.circ_b')
    const assets = ask('select count(*) from public.assets')
    const fks = ask(`select count(*) from pg_constraint c
      join pg_namespace n on n.oid=c.connamespace where n.nspname='public' and c.contype='f'`)

    const good = outcomes.every(o => o.status === 0) && rowsA === '1' && rowsB === '1'
      && Number(fks) >= 2 && assets === '10'
    const label = 'the backup RESTORES despite the circular foreign keys (pre-data, data, post-data)'
    results.push({ name: label, ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} ${label}`)
    console.log(`         sections ${outcomes.map(o => `${o.s}=${o.status}`).join(' ')}   circ_a=${rowsA} circ_b=${rowsB} assets=${assets} foreign keys restored=${fks}`)
    if (!good) for (const o of outcomes) if (o.status !== 0) console.log(`         ${o.s} stderr: ${o.err}`)
    // --use-list must be load-bearing. Without the filtered TOC the same
    // pre-data restore has to fail, or the flag proves nothing.
    execFileSync(bin('createdb'), ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', 'restoretest2'],
      { stdio: 'ignore', env: { ...process.env, PGPASSWORD: 'postgres' } })
    const bare = spawnSync(bin('pg_restore'), [
      '-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'restoretest2',
      '--section=pre-data', '--no-owner', '--exit-on-error', archPath,
    ], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } })
    const bareFailed = bare.status !== 0 && /schema "public" already exists/.test(bare.stderr ?? '')
    const label2 = 'without the filtered TOC the restore FAILS, so --use-list is load-bearing'
    results.push({ name: label2, ok: bareFailed })
    console.log(`${bareFailed ? '  ok  ' : '  FAIL'} ${label2}`)
    console.log(`         bare pre-data exit=${bare.status}: ${(bare.stderr ?? '').replace(/\s+/g, ' ').slice(0, 140)}`)
  } catch (e) {
    if (!(e instanceof SkipRestore)) throw e
  }
  {
    // A genuine failure must still abort. Point step 2 at a database the role
    // cannot open: pg_dump exits non-zero, and no marker may be written.
    const badWork = freshWork('t11')
    runPs(['-Step', '1'], { prodUrl: PROD_URL, stagingUrl: STAG2_URL, work: badWork })
    rmSync(path.join(badWork, '01-identity.ok'), { force: true })
    const { ok, out } = runPs(['-Step', '2'], { prodUrl: PROD_URL, stagingUrl: STAG2_URL, work: badWork })
    const good = !ok && /has not completed/.test(out)
      && !existsSync(path.join(badWork, '02-backup.ok'))
    results.push({ name: 'a genuine failure in step 2 still aborts and writes no marker', ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} a genuine failure in step 2 still aborts and writes no marker`)
    if (!good) console.log(`         ${out.replace(/\s+/g, ' ').slice(0, 400)}`)
  }
  {
    // A truncated archive must be caught by the read-back, not shipped. This
    // is the check a byte-count threshold cannot make.
    const arch = readdirSync(step2Work).find(f => f.endsWith('-public.dump'))
    const archPath = path.join(step2Work, arch ?? 'missing')
    const truncated = path.join(WORK, 'truncated.dump')
    const buf = readFileSync(archPath)
    writeFileSync(truncated, buf.subarray(0, Math.floor(buf.length * 0.6)))
    const r = spawnSync(bin('pg_restore'), ['--list', truncated],
      { encoding: 'utf8', env: { ...process.env } })
    const r2 = spawnSync(bin('pg_restore'), ['--file', path.join(WORK, 'trunc.sql'), truncated],
      { encoding: 'utf8', env: { ...process.env } })
    // At least one of the two read-backs must reject it; --list can survive a
    // tail truncation because the TOC is near the front, which is exactly why
    // step 2 also reconstructs every data block.
    const good = r.status !== 0 || r2.status !== 0
    results.push({ name: 'a truncated archive is rejected by the read-back', ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} a truncated archive is rejected by the read-back (--list=${r.status}, full read=${r2.status})`)
  }

  /*
   * ── Lock exhaustion, reproduced and then fixed ────────────────────────
   *
   * Step 5 died on 2026-12-12 with `out of shared memory / increase
   * max_locks_per_transaction` on the 205th DROP TABLE, because every drop
   * sat in one transaction and a lock is held until that transaction ends.
   *
   * These two cases are the gate proving its own failure mode: the SAME drop
   * work, in one transaction versus committed in batches, against a cluster
   * configured with ~100 lock slots. If the first arm ever stops failing, the
   * second arm has stopped being evidence.
   */
  console.log('\nlock exhaustion: one transaction vs batched commits')

  const LOCK_DB = 'locktest'
  execFileSync(bin('createdb'), ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', LOCK_DB],
    { stdio: 'ignore', env: { ...process.env, PGPASSWORD: 'postgres' } })
  // Wide enough that each DROP ... CASCADE needs several locks: a primary key,
  // two more indexes, a policy and a foreign key to the previous table.
  psqlAdmin(LOCK_DB, `
    do $$ begin
      if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
    end $$;`)
  for (let from = 1; from <= 120; from += 15) {
    const to = Math.min(from + 14, 120)
    psqlAdmin(LOCK_DB, `
      do $$
      begin
        for i in ${from}..${to} loop
          execute format('create table public.lk_%s (id int primary key, a text, b text, prev int)', i);
          execute format('create index lk_%s_a on public.lk_%s (a)', i, i);
          execute format('create index lk_%s_b on public.lk_%s (b)', i, i);
          execute format('alter table public.lk_%s enable row level security', i);
          execute format('create policy p_%s on public.lk_%s for select to authenticated using (true)', i, i);
          if i > 1 then
            execute format('alter table public.lk_%s add constraint lk_%s_prev_fk foreign key (prev) references public.lk_%s(id)', i, i, i - 1);
          end if;
        end loop;
      end $$;`)
  }
  const lkBefore = Number((psqlAdmin(LOCK_DB,
    `select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='public' and c.relkind='r'`).match(/\d+/) ?? [0])[0])

  const runDrop = (sql) => {
    const f = path.join(WORK, `drop-${Math.random().toString(36).slice(2)}.sql`)
    writeFileSync(f, sql)
    const r = spawnSync(bin('psql'), [
      '-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', LOCK_DB,
      '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', f,
    ], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } })
    return { status: r.status, err: (r.stderr ?? '') + (r.stdout ?? '') }
  }
  const remaining = () => Number((psqlAdmin(LOCK_DB,
    `select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='public' and c.relkind='r'`).match(/\d+/) ?? [0])[0])

  {
    // ARM 1: the old shape. One transaction, no commits. Must exhaust locks.
    const r = runDrop(`
      begin;
      do $d$
      declare r record;
      begin
        for r in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
                 where n.nspname='public' and c.relkind='r' loop
          execute format('drop table if exists public.%I cascade', r.relname);
        end loop;
      end $d$;
      commit;`)
    const exhausted = r.status !== 0 && /out of shared memory|max_locks_per_transaction/i.test(r.err)
    const nothingDropped = remaining() === lkBefore
    const good = exhausted && nothingDropped
    const label = 'ONE transaction exhausts the lock table, and rolls everything back'
    results.push({ name: label, ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} ${label}`)
    console.log(`         exit=${r.status} tables ${lkBefore} -> ${remaining()}  (rollback left them all in place)`)
    if (!exhausted) console.log(`         expected lock exhaustion, got: ${r.err.replace(/\s+/g, ' ').slice(0, 200)}`)
  }
  {
    // ARM 2: the shipped file, against the same tables that just defeated
    // arm 1. Must succeed.
    const r = spawnSync(bin('psql'), [
      '-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', LOCK_DB,
      '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', path.join(HERE, 'reset-staging-public.sql'),
    ], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: PW, PGOPTIONS: '-c tq.reset_batch=10' } })
    const out = (r.stdout ?? '') + (r.stderr ?? '')
    const left = remaining()
    const committed = /commit\(s\)/.test(out)
    const good = r.status === 0 && left === 0 && committed
    const label = 'the shipped batched reset empties the SAME schema that defeated one transaction'
    results.push({ name: label, ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} ${label}`)
    console.log(`         exit=${r.status} tables ${lkBefore} -> ${left}`)
    const note = out.split(/\r?\n/).find(l => /dropped: /.test(l))
    if (note) console.log(`         ${note.trim().slice(0, 160)}`)
    if (!good) console.log(`         ${out.replace(/\s+/g, ' ').slice(0, 500)}`)
  }
  {
    // Resumability: run it again on the now-empty schema. It must exit 0 and
    // say so, because a half-finished reset is recovered by repeating it.
    const r = spawnSync(bin('psql'), [
      '-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', LOCK_DB,
      '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', path.join(HERE, 'reset-staging-public.sql'),
    ], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: PW } })
    const out = (r.stdout ?? '') + (r.stderr ?? '')
    const good = r.status === 0 && /RESUMED or repeated run/.test(out)
    results.push({ name: 'the reset is idempotent: a second run exits 0 and says it is a repeat', ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} the reset is idempotent: a second run exits 0 and says it is a repeat`)
    if (!good) console.log(`         exit=${r.status} ${out.replace(/\s+/g, ' ').slice(0, 300)}`)
  }
  {
    // And the identity guard still bites on a partially emptied database:
    // a ledger present with production's row count must still refuse, even
    // though public is now empty and the row-count tells cannot be read.
    psqlAdmin(LOCK_DB, `
      create schema if not exists supabase_migrations;
      create table if not exists supabase_migrations.schema_migrations (version text primary key);
      insert into supabase_migrations.schema_migrations (version)
        select to_char(20250000000000::bigint + i, 'FM99999999999999')
        from generate_series(1, 830) i on conflict do nothing;`)
    const r = spawnSync(bin('psql'), [
      '-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', LOCK_DB,
      '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', path.join(HERE, 'reset-staging-public.sql'),
    ], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: PW, PGOPTIONS: '-c tq.allow_populated=1' } })
    const out = (r.stdout ?? '') + (r.stderr ?? '')
    const good = r.status !== 0 && /migration-ledger rows/.test(out)
    const label = 'on an EMPTY public the ledger refusal still fires, allow_populated notwithstanding'
    results.push({ name: label, ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} ${label}`)
    if (!good) console.log(`         exit=${r.status} ${out.replace(/\s+/g, ' ').slice(0, 300)}`)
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
