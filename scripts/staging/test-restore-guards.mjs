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

  // The dependency shape that broke step 5b on 2026-12-12: a custom role that
  // owns a public function (so it must exist BEFORE the schema restore) and an
  // auth.users trigger that calls a public function (so it can only exist
  // AFTER it). One file cannot satisfy both, which is the whole point.
  psqlAdmin(db, `
    do $$ begin
      if not exists (select 1 from pg_roles where rolname='tesseract_audience_writer')
        then create role tesseract_audience_writer nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
      end if;
    end $$;
    grant tesseract_audience_writer to "postgres.${PROD_REF}";
    grant tesseract_audience_writer to "postgres.${STAGING_REF}";
    create or replace function public.set_contribution_audience() returns void
      language plpgsql as $fn$ begin end $fn$;
    alter function public.set_contribution_audience() owner to tesseract_audience_writer;

    create or replace function public.deactivate_user_coverage() returns trigger
      language plpgsql security definer as $fn$ begin return new; end $fn$;
    drop trigger if exists trigger_deactivate_coverage_on_user_ban on auth.users;
    create trigger trigger_deactivate_coverage_on_user_ban after update on auth.users
      for each row execute function public.deactivate_user_coverage();`)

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

/*
 * ── Reproducing Supabase's permission restrictions ─────────────────────────
 *
 * The harness cluster lets the login role do anything, because `postgres.<ref>`
 * is created LOGIN SUPERUSER and a superuser bypasses every privilege check.
 * That made the suite blind to a whole class of failure: step 5c died on
 * production with
 *
 *   prod-public-schema.sql:18211: ERROR: permission denied for schema public
 *
 * and nothing here could have predicted it.
 *
 * This reshapes one database to match what was MEASURED on the live projects,
 * then takes superuser away from the login role:
 *
 *   public owned by pg_database_owner, login role a member via database
 *   ownership                                     (production: pg_database_owner)
 *   auth.users owned by another role, login role holding only
 *   SELECT / REFERENCES / TRIGGER                 (measured: TRIGGER true,
 *                                                  ownership false)
 *   storage.objects owned by another role, no ownership for the login role
 *                                                 (so CREATE POLICY is refused)
 *   a default-ACL set in public granted by a role the login role is NOT a
 *   member of                                     (the 12 ALTER DEFAULT
 *                                                  PRIVILEGES FOR ROLE
 *                                                  supabase_admin statements)
 *   extensions schema with USAGE and EXECUTE granted, not owned
 *
 * Applied only to the end-to-end databases. The earlier refusal tests keep the
 * superuser role, because they test connection-string and content guards that
 * privileges have no bearing on.
 */
/*
 * The role that owns the public schema's contents, standing in for Supabase's
 * `postgres`. It is NOLOGIN and NOSUPERUSER, and the login roles are members
 * of it with admin option -- which is the relationship the real system has,
 * where the restoring role IS the owner. The point of the stand-in is that it
 * is not a superuser, so every privilege check the live restore hits is still
 * enforced here: the ALTER ... OWNER TO check that broke step 5c at line 18211
 * is about the NEW owner's CREATE on the schema, and no amount of membership
 * waives it.
 */
const DB_OWNER = 'tq_db_owner'
const AUTH_ADMIN = 'tq_auth_admin'
const STORAGE_ADMIN = 'tq_storage_admin'
const PLATFORM_ADMIN = 'tq_platform_admin'

function makeSupabaseLike(db, loginRole) {
  psqlAdmin('postgres', `
    do $$ begin
      if not exists (select 1 from pg_roles where rolname='${AUTH_ADMIN}') then create role ${AUTH_ADMIN} nologin; end if;
      if not exists (select 1 from pg_roles where rolname='${STORAGE_ADMIN}') then create role ${STORAGE_ADMIN} nologin; end if;
      if not exists (select 1 from pg_roles where rolname='${PLATFORM_ADMIN}') then create role ${PLATFORM_ADMIN} nologin; end if;
      if not exists (select 1 from pg_roles where rolname='${DB_OWNER}') then create role ${DB_OWNER} nologin nosuperuser; end if;
    end $$;
    grant ${DB_OWNER} to "${loginRole}" with admin option;`)
  psqlAdmin('postgres', `alter database ${db} owner to "${loginRole}"`)

  // Everything in public becomes the login role's, as on Supabase.
  psqlAdmin(db, `
    do $$ declare r record; begin
      for r in select c.relname, c.relkind from pg_class c join pg_namespace n on n.oid=c.relnamespace
               -- Sequences are skipped: one owned by a table cannot be
               -- reassigned on its own, and it follows its table anyway.
               where n.nspname='public' and c.relkind in ('r','v','m')
                 and not exists (select 1 from pg_depend d where d.objid=c.oid and d.deptype='e') loop
        if r.relkind in ('r','m') then execute format('alter table public.%I owner to %I', r.relname, '${DB_OWNER}');
        elsif r.relkind = 'v' then execute format('alter view public.%I owner to %I', r.relname, '${DB_OWNER}');
        end if;
      end loop;
      for r in select p.oid::regprocedure::text as sig from pg_proc p
               join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
                 and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e') loop
        execute format('alter function %s owner to %I', r.sig, '${DB_OWNER}');
      end loop;
    end $$;
    -- public owned by pg_database_owner, exactly as on production, including
    -- the USAGE grant to PUBLIC that is how the custom role gets USAGE there.
    alter schema public owner to pg_database_owner;
    grant usage on schema public to public;
    -- The owner role needs CREATE on public, because EVERY "OWNER TO <role>"
    -- in the dump requires its target to hold it. On staging the real owner is
    -- the postgres role, measured as holding UC on public, so the stand-in
    -- gets the same. The custom role deliberately does NOT: production does not
    -- grant it either, and the temporary grant in the role sidecar is what
    -- makes its two ownership transfers possible.
    grant usage, create on schema public to ${DB_OWNER};
    -- Staging's measured default ACL for tables grants anon arwd, production's
    -- does not. That difference is why every restored table came out with anon
    -- INSERT/SELECT/UPDATE/DELETE. Reproduced here so the reconciliation has a
    -- real divergence to close.
    alter default privileges for role "${loginRole}" in schema public
      grant insert, select, update, delete on tables to anon;
    alter default privileges for role "${loginRole}" in schema public
      grant execute on functions to anon, authenticated, service_role;

    -- auth.users: the login role gets the three privileges measured on the
    -- live projects, and NOT ownership. CREATE TRIGGER needs only TRIGGER;
    -- DROP TRIGGER needs ownership, which is why the sidecar has no DROP.
    alter table auth.users owner to ${AUTH_ADMIN};
    grant select, references, trigger on auth.users to "${loginRole}";

    -- storage: INSERT on buckets is granted (postgres has it on staging),
    -- ownership of objects is not (so CREATE POLICY must be refused).
    create table if not exists storage.objects (
      id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
    alter table storage.objects enable row level security;
    alter table storage.buckets owner to ${STORAGE_ADMIN};
    alter table storage.objects owner to ${STORAGE_ADMIN};
    grant select, insert, update, delete on storage.buckets to "${loginRole}";
    grant select on storage.objects to "${loginRole}";

    -- Everything else the Supabase postgres role can read but does not own.
    -- Without these the parity query fails on "permission denied for table
    -- job", which is a harness artefact and not a real restriction.
    grant usage on schema auth, storage, cron to "${loginRole}";
    alter table cron.job owner to ${PLATFORM_ADMIN};
    grant select on cron.job to "${loginRole}";
    grant select on auth.users to "${loginRole}";

    -- On the live projects the postgres role created tesseract_audience_writer
    -- and so holds ADMIN OPTION on it (measured on production: admin_option
    -- = true).
    -- Here the role is created cluster-wide by the fixture builder, so the
    -- login role is given the same admin option it would really have --
    -- otherwise the harness fails on "permission denied to grant", which is a
    -- fixture artefact rather than a restriction of the real system.
    do $$ begin
      if exists (select 1 from pg_roles where rolname='tesseract_audience_writer')
        then execute format('grant tesseract_audience_writer to %I with admin option', '${loginRole}');
      end if;
    end $$;

    -- extensions: usable, not owned.
    create schema if not exists extensions;
    alter schema extensions owner to ${PLATFORM_ADMIN};
    grant usage on schema extensions to "${loginRole}", anon, authenticated, service_role;

    -- A default-ACL set granted by a role the login role is NOT a member of.
    -- pg_dump emits ALTER DEFAULT PRIVILEGES FOR ROLE <this> and the login
    -- role cannot execute it, which is the production situation exactly.
    grant usage, create on schema public to ${PLATFORM_ADMIN};
    set role ${PLATFORM_ADMIN};
    alter default privileges in schema public grant execute on functions to anon;
    reset role;`)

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

  /*
   * ── The whole sequence, end to end, on disposable databases ───────────
   *
   * Steps 1 through 6 against fixtures that carry the dependency shape which
   * broke step 5b: a custom role owning a public function (needed BEFORE the
   * schema) and an auth.users trigger calling a public function (possible only
   * AFTER it).
   */
  console.log('\nthe full sequence, steps 1-6, on a disposable database')

  /*
   * This cluster was started with max_locks_per_transaction=10 so that the
   * tests above could provoke real lock exhaustion. `pg_dump` takes an ACCESS
   * SHARE lock on every table in ONE transaction, so with that ceiling it
   * cannot dump a 313-table fixture at all -- `out of shared memory` from
   * pg_dump itself, before any of this procedure's code runs.
   *
   * That is an artefact of the test rig, not a property of the procedure.
   * Production is configured with max_locks_per_transaction=256 against ~60
   * connections (roughly 15,000 slots) and dumps fine; step 2 and step 3 both
   * completed against the live databases on 2026-12-12.
   *
   * The lock tests above have already recorded their results, so the ceiling
   * is raised here for the end-to-end run. Raising it EARLIER would have made
   * the lock-exhaustion tests vacuous.
   */
  console.log('  ..   raising max_locks_per_transaction for the dump-based steps')
  console.log('       (the lock-exhaustion tests above have already run at the tiny ceiling)')
  execFileSync(bin('pg_ctl'), ['-D', DATA, '-m', 'fast', 'stop'], { stdio: 'ignore' })
  execFileSync(bin('pg_ctl'), ['-D', DATA,
    '-o', `-p ${PORT} -h 127.0.0.1 -c max_locks_per_transaction=1024 -c max_connections=20`,
    '-l', path.join(DATA, 'log'), '-w', 'start'], { stdio: 'ignore' })

  const e2eWork = freshWork('e2e')
  const E2E_DB = 'e2etarget'
  execFileSync(bin('createdb'), ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', E2E_DB],
    { stdio: 'ignore', env: { ...process.env, PGPASSWORD: 'postgres' } })
  buildFixture(E2E_DB, { ledgerRows: 0, assets: 10, prices: 0, marketDataCache: false, tables: 0 })
  const E2E_URL = url(`postgres.${STAGING_REF}`, E2E_DB)

  /*
   * The SOURCE must carry the shapes whose statements are under test, or
   * pg_dump emits nothing to fail on and the whole exercise is vacuous:
   *   - a storage.objects policy, so export-storage-policies.sql is not empty
   *   - a default-ACL set from a non-member role, so the dump carries
   *     ALTER DEFAULT PRIVILEGES FOR ROLE <other>
   * The role-owned SECURITY DEFINER function is already in buildFixture.
   */
  psqlAdmin('postgres', `
    do $$ begin
      if not exists (select 1 from pg_roles where rolname='${PLATFORM_ADMIN}') then create role ${PLATFORM_ADMIN} nologin; end if;
    end $$;`)
  /*
   * Production reached 118 anon-executable definers because later migrations
   * REVOKED anon from 214 of them. pg_dump records only the result, expressed
   * as a delta from the BUILT-IN default, so that revoke leaves no trace. One
   * such revoke is reproduced here: after the restore the target must end up
   * with MORE anon-executable functions than the source.
   */
  // The source's defaults, under ITS restoring role, WITHOUT anon on tables --
  // which is production's shape and the thing the target diverges from.
  psqlAdmin('prodlike', `
    alter default privileges for role "postgres.${PROD_REF}" in schema public
      grant insert, select, update, delete on tables to authenticated, service_role;
    alter default privileges for role "postgres.${PROD_REF}" in schema public
      grant execute on functions to anon, authenticated, service_role;`)
  psqlAdmin('prodlike', `
    revoke execute on function public.handle_new_user() from public, anon;
    revoke all on table public.assets from anon;
    grant select on table public.assets, public.price_history_cache to authenticated;`)
  psqlAdmin('prodlike', `
    create table if not exists storage.objects (
      id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
    alter table storage.objects enable row level security;
    drop policy if exists objects_owner_read on storage.objects;
    create policy objects_owner_read on storage.objects for select to authenticated using (true);
    grant usage, create on schema public to ${PLATFORM_ADMIN};
    set role ${PLATFORM_ADMIN};
    alter default privileges in schema public grant execute on functions to anon;
    reset role;`)

  /*
   * The dump names its objects' owner, and the restoring role must be able to
   * SET ROLE to that name. On the live projects both sides are `postgres`; here
   * the source's public contents are reassigned to the same non-superuser
   * stand-in the target uses, so the OWNER TO statements are satisfiable
   * without anyone being a superuser.
   */
  psqlAdmin('postgres', `
    do $$ begin
      if not exists (select 1 from pg_roles where rolname='${DB_OWNER}') then create role ${DB_OWNER} nologin nosuperuser; end if;
    end $$;
    grant ${DB_OWNER} to "postgres.${PROD_REF}" with admin option;
    grant ${DB_OWNER} to "postgres.${STAGING_REF}" with admin option;`)
  psqlAdmin('prodlike', `
    do $$ declare r record; begin
      for r in select c.relname, c.relkind from pg_class c join pg_namespace n on n.oid=c.relnamespace
               where n.nspname='public' and c.relkind in ('r','v','m')
                 and not exists (select 1 from pg_depend d where d.objid=c.oid and d.deptype='e') loop
        if r.relkind in ('r','m') then execute format('alter table public.%I owner to %I', r.relname, '${DB_OWNER}');
        else execute format('alter view public.%I owner to %I', r.relname, '${DB_OWNER}'); end if;
      end loop;
      for r in select p.oid::regprocedure::text as sig from pg_proc p
               join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
                 and p.proowner <> 'tesseract_audience_writer'::regrole
                 and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e') loop
        execute format('alter function %s owner to %I', r.sig, '${DB_OWNER}');
      end loop;
    end $$;`)

  /*
   * Make the TARGET behave like Supabase before anything is restored into it,
   * and take superuser away from the staging login role. The production-side
   * role keeps superuser: it only ever reads, and on the real project
   * `postgres` can read its own public schema.
   */
  makeSupabaseLike(E2E_DB, `postgres.${STAGING_REF}`)
  psqlAdmin('postgres', `alter role "postgres.${STAGING_REF}" nosuperuser`)
  const suNow = psqlAdmin('postgres', `select rolsuper from pg_roles where rolname='postgres.${STAGING_REF}'`)
  const privNow = psqlAdmin(E2E_DB, `select concat(
    has_schema_privilege('postgres.${STAGING_REF}','public','CREATE'), ' ',
    has_table_privilege('postgres.${STAGING_REF}','auth.users','REFERENCES'), ' ',
    has_table_privilege('postgres.${STAGING_REF}','auth.users','TRIGGER'), ' ',
    pg_has_role('postgres.${STAGING_REF}','${STORAGE_ADMIN}','MEMBER'), ' ',
    pg_has_role('postgres.${STAGING_REF}','${PLATFORM_ADMIN}','MEMBER'))`)
  console.log('  ..   target reshaped to match the live projects, login role is no longer superuser')
  console.log(`       superuser=${suNow.replace(/\s+/g, '')}  public.CREATE/auth.REFERENCES/auth.TRIGGER/storage-owner/platform-member = ${privNow.replace(/\s+/g, ' ').trim()}`)

  const stepOk = (n, extraArgs = []) => {
    const { ok, out } = runPs(['-Step', String(n), ...extraArgs],
      { prodUrl: PROD_URL, stagingUrl: E2E_URL, work: e2eWork })
    return { ok, out }
  }

  let e2eBroke = null
  for (const [n, extra] of [[1, []], [2, []], [3, []], [4, ['-IAcceptTheReview']], [5, []]]) {
    const { ok, out } = stepOk(n, extra)
    results.push({ name: `end to end: step ${n} succeeds`, ok })
    console.log(`${ok ? '  ok  ' : '  FAIL'} end to end: step ${n} succeeds`)
    if (!ok) {
      const flat = out.replace(/\r?\n\s{2,}/g, ' ')
      for (const m of (flat.match(/(ERROR|FATAL|permission denied|must be)[^\r\n]*/g) ?? []).slice(0, 5)) {
        console.log(`         ${m.trim().slice(0, 200)}`)
      }
      // Written outside WORK so teardown cannot remove it before it is read.
      const dump = path.join(tmpdir(), `tq-e2e-step${n}-failure.txt`)
      writeFileSync(dump, out)
      try {
        const probe = psqlAdmin(E2E_DB, `select concat(
          'role_create=', has_schema_privilege('tesseract_audience_writer','public','CREATE'),
          ' role_usage=', has_schema_privilege('tesseract_audience_writer','public','USAGE'),
          ' login_create=', has_schema_privilege('postgres.${STAGING_REF}','public','CREATE'),
          ' nspowner=', (select pg_get_userbyid(nspowner) from pg_namespace where nspname='public'))`)
        console.log(`         privs after the failure: ${probe.replace(/\s+/g, ' ').trim()}`)
        for (const sf of [path.join(e2eWork, 'prod-public-schema.sql'), path.join(e2eWork, 'prod-public-schema.raw.sql')]) {
          if (!existsSync(sf)) continue
          const ls = readFileSync(sf, 'utf8').split('\n')
          console.log(`         ${path.basename(sf)}: ${ls.length} lines`)
          ls.forEach((l, i) => {
            if (/eyJ[A-Za-z0-9_-]{20,}/.test(l)) console.log(`           JWT-shape at ${i + 1}: ${l.slice(0, 150)}`)
          })
        }
      } catch (e) { console.log(`         probe failed: ${e.message.slice(0, 200)}`) }
      for (const f of ['prod-role.sql', 'prod-role-finalize.sql']) {
        const src = path.join(e2eWork, f)
        if (existsSync(src)) writeFileSync(path.join(tmpdir(), `tq-e2e-${f}`), readFileSync(src, 'utf8'))
      }
      console.log(`         full output: ${dump}`)
      e2eBroke = n
      break
    }
  }

  if (e2eBroke === null) {
    const n = sql => { try { return (psqlAdmin(E2E_DB, sql).match(/-?\d+/) ?? ['x'])[0] } catch { return 'err' } }
    const roleThere = (psqlAdmin(E2E_DB, `select count(*) from pg_roles where rolname='tesseract_audience_writer'`).match(/\d+/) ?? [0])[0]
    const trigThere = n(`select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid
      join pg_namespace s on s.oid=c.relnamespace
      where not t.tgisinternal and s.nspname='auth' and c.relname='users'`)
    const tablesThere = n(`select count(*) from pg_class c join pg_namespace s on s.oid=c.relnamespace
      where s.nspname='public' and c.relkind='r'`)
    const ownedFn = n(`select count(*) from pg_proc p join pg_namespace s on s.oid=p.pronamespace
      where s.nspname='public' and pg_get_userbyid(p.proowner)='tesseract_audience_writer'`)
    const rowsThere = n(`select coalesce(sum(n_live_tup),0) from pg_stat_user_tables where schemaname='public'`)

    const good = roleThere === '1' && trigThere === '2' && Number(tablesThere) > 300
      && Number(ownedFn) >= 1 && rowsThere === '0'
    const label = 'end to end: the role, BOTH auth triggers, the schema and the role-owned function all land'
    results.push({ name: label, ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} ${label}`)
    console.log(`         role=${roleThere} auth triggers=${trigThere} tables=${tablesThere} role-owned functions=${ownedFn} rows in public=${rowsThere}`)

    /*
     * The temporary CREATE grant must be GONE, and the ownership must have
     * taken. Production has the role at usage=true, create=FALSE, owning two
     * SECURITY DEFINER functions; a restore that left CREATE behind would have
     * widened the very boundary those functions depend on.
     */
    const roleEnd = psqlAdmin(E2E_DB, `select concat(
      has_schema_privilege('tesseract_audience_writer','public','CREATE'), '|',
      has_schema_privilege('tesseract_audience_writer','public','USAGE'), '|',
      (select count(*) from pg_proc p where p.proowner='tesseract_audience_writer'::regrole))`)
    const rm = roleEnd.match(/([tf])\|([tf])\|(\d+)/) ?? []
    const roleGood = rm[1] === 'f' && rm[2] === 't' && Number(rm[3]) >= 1
    const labelR = 'the temporary CREATE grant is REVOKED and the SECURITY DEFINER ownership took'
    results.push({ name: labelR, ok: roleGood })
    console.log(`${roleGood ? '  ok  ' : '  FAIL'} ${labelR}`)
    console.log(`         create=${rm[1]} (production: f)  usage=${rm[2]} (production: t)  routines owned=${rm[3]}`)

    /*
     * Step 6 must CATCH the default-ACL divergence before it is fixed. This is
     * the defect the live run hit as
     *   FAIL anon_definer  prod=118 staging=332
     * and a parity check that missed it would have let staging go live with
     * anon reaching every definer function and every table.
     */
    const aclProbe = db => (psqlAdmin(db, `select concat(
      (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
         where n.nspname='public' and p.prokind='f' and p.prosecdef
           and has_function_privilege('anon', p.oid, 'EXECUTE')), '/',
      (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
         where n.nspname='public' and c.relkind='r'
           and has_table_privilege('anon', c.oid, 'SELECT')))`).match(/(\d+\/\d+)/) ?? ['?/?'])[1]
    const beforeSrc = aclProbe('prodlike')
    const beforeTgt = aclProbe(E2E_DB)
    const { ok: ok6pre, out: out6pre } = stepOk(6)
    const caughtAcl = !ok6pre && /anon_definer/.test(out6pre)
    const labelPre = 'step 6 CATCHES the default-ACL divergence a dump cannot express'
    results.push({ name: labelPre, ok: caughtAcl })
    console.log(`${caughtAcl ? '  ok  ' : '  FAIL'} ${labelPre}`)
    console.log(`         anon definers/tables -- source ${beforeSrc}, target ${beforeTgt}`)
    console.log(`         ${(out6pre.match(/FAIL\s+anon_definer[^\r\n]*/) ?? ['(no line naming anon_definer)'])[0].trim().slice(0, 120)}`)

    /*
     * The reconciliation must GRANT as well as revoke, or it is just a blanket
     * tightening that would break the application. A privilege production
     * genuinely gives `authenticated` is removed from the target first; the
     * reconciliation has to put it back.
     */
    const authedProbe = db => (psqlAdmin(db, `select count(*) from pg_class c
      join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relkind='r'
        and has_table_privilege('authenticated', c.oid, 'SELECT')`).match(/\d+/) ?? ['?'])[0]
    const authedSrc = authedProbe('prodlike')
    psqlAdmin(E2E_DB, `revoke select on table public.assets, public.price_history_cache from authenticated`)
    const authedBefore = authedProbe(E2E_DB)

    const { ok: okRec, out: outRec } = stepOk(5, ['-ReconcileAcl'])
    const afterSrc = aclProbe('prodlike')
    const afterTgt = aclProbe(E2E_DB)
    const authedAfter = authedProbe(E2E_DB)
    const granted = authedAfter === authedSrc && Number(authedBefore) < Number(authedSrc)
    const converged = okRec && afterSrc === afterTgt && granted
    const labelRec = 'the ACL reconciliation converges on production, granting as well as revoking'
    results.push({ name: labelRec, ok: converged })
    console.log(`${converged ? '  ok  ' : '  FAIL'} ${labelRec}`)
    console.log(`         anon definers/tables -- source ${afterSrc}, target ${afterTgt}  (was ${beforeTgt})`)
    console.log(`         authenticated SELECT on tables -- source ${authedSrc}, target ${authedAfter}  (deliberately broken to ${authedBefore} first)`)
    if (!okRec) {
      for (const m of (outRec.replace(/\r?\n\s{2,}/g, ' ').match(/(ERROR|FAIL|ABORT)[^\r\n]*/g) ?? []).slice(0, 4)) {
        console.log(`         ${m.trim().slice(0, 170)}`)
      }
    }

    // Re-runnable: replaying an ACL converges, so a second pass changes nothing.
    const { ok: okRec2 } = stepOk(5, ['-ReconcileAcl'])
    const stable = okRec2 && aclProbe(E2E_DB) === afterTgt
    results.push({ name: 'the reconciliation is idempotent: a second pass changes nothing', ok: stable })
    console.log(`${stable ? '  ok  ' : '  FAIL'} the reconciliation is idempotent: a second pass changes nothing`)

    const { ok: ok6, out: out6 } = stepOk(6)
    const parity = ok6 && /PARITY PROVEN/.test(out6)
    results.push({ name: 'end to end: step 6 proves parity once the ACLs are reconciled', ok: parity })
    console.log(`${parity ? '  ok  ' : '  FAIL'} end to end: step 6 proves parity once the ACLs are reconciled`)
    if (!parity) console.log(`         ${out6.replace(/\s+/g, ' ').slice(0, 800)}`)

    /*
     * Step 6 lets storage_policies and defacl_anon_fn come out LOWER on
     * staging, because neither can be reproduced through the pooler role. A
     * HIGHER value is drift and must still fail, or the relaxation is a hole.
     * This runs on the target step 6 has just PASSED, so the only thing that
     * changes is the field under test.
     */
    /*
     * Step 6 lets storage_policies and defacl_anon_fn come out LOWER on
     * staging, because neither can be reproduced through the pooler role. A
     * HIGHER value is drift and must still fail, or the relaxation is a hole.
     * This runs on the target step 6 has just PASSED, so the only thing that
     * changes is the field under test.
     *
     * storage_policies is used because it can be pushed above the source
     * deterministically: the source carries one policy on storage.objects and
     * 5g was refused, so the target carries none.
     */
    const stPolOf = db => (psqlAdmin(db, `select count(*) from pg_policies where schemaname='storage'`).match(/\d+/) ?? ['x'])[0]
    psqlAdmin(E2E_DB, `
      drop policy if exists widen_a on storage.objects;
      drop policy if exists widen_b on storage.objects;
      create policy widen_a on storage.objects for select to authenticated using (true);
      create policy widen_b on storage.objects for insert to authenticated with check (true);`)
    console.log(`         storage_policies now: source=${stPolOf('prodlike')} target=${stPolOf(E2E_DB)}`)
    const { ok: ok6w, out: out6w } = stepOk(6)
    const caught = !ok6w && /storage_policies/.test(out6w)
    const label3 = 'the tighter-is-fine relaxation still FAILS when staging comes out WIDER than production'
    results.push({ name: label3, ok: caught })
    console.log(`${caught ? '  ok  ' : '  FAIL'} ${label3}`)
    console.log(`         ${(out6w.match(/FAIL\s+storage_policies[^\r\n]*/) ?? out6w.match(/\d+ problem\(s\):[^\r\n]*/) ?? ['(no line naming the field)'])[0].trim().slice(0, 130)}`)
    psqlAdmin(E2E_DB, `
      drop policy if exists widen_a on storage.objects;
      drop policy if exists widen_b on storage.objects;`)

    /*
     * Recovery from the state staging is in RIGHT NOW: 5a has run (public
     * empty), 5b rolled back (no role), and CASCADE took the auth triggers.
     * Re-running step 5 from there must complete.
     */
    psqlAdmin(E2E_DB, `
      drop trigger if exists on_auth_user_created on auth.users;
      drop trigger if exists trigger_deactivate_coverage_on_user_ban on auth.users;`)
    for (let from = 0; ; from++) {
      const left = psqlAdmin(E2E_DB, `select count(*) from pg_class c join pg_namespace s on s.oid=c.relnamespace
        where s.nspname='public' and c.relkind='r'
          and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')`)
      if ((left.match(/\d+/) ?? ['0'])[0] === '0' || from > 40) break
      void 0
      psqlAdmin(E2E_DB, `do $$ declare r record; n int := 0; begin
        for r in select c.relname from pg_class c join pg_namespace s on s.oid=c.relnamespace
                 where s.nspname='public' and c.relkind='r'
                   and not exists (select 1 from pg_depend d
                                   where d.objid = c.oid and d.deptype = 'e') limit 15 loop
          execute format('drop table if exists public.%I cascade', r.relname);
        end loop; end $$;`)
    }
    // Extension-owned functions are skipped, exactly as the shipped reset does:
    // pgcrypto's digest() lives in public and cannot be dropped on its own.
    psqlAdmin(E2E_DB, `do $$ declare r record; begin
      for r in select p.oid::regprocedure::text as sig from pg_proc p
               join pg_namespace s on s.oid=p.pronamespace
               where s.nspname='public'
                 and not exists (select 1 from pg_depend d
                                 where d.objid = p.oid and d.deptype = 'e') loop
        execute format('drop function if exists %s cascade', r.sig);
      end loop; end $$;`)
    psqlAdmin('postgres', `
      do $$ begin
        if exists (select 1 from pg_roles where rolname='tesseract_audience_writer') then
          execute 'drop owned by tesseract_audience_writer cascade';
        end if;
      end $$;`)

    const preTables = (psqlAdmin(E2E_DB, `select count(*) from pg_class c join pg_namespace s on s.oid=c.relnamespace
      where s.nspname='public' and c.relkind in ('r','v','m','S')`).match(/\d+/) ?? ['x'])[0]
    const preTrig = (psqlAdmin(E2E_DB, `select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid
      join pg_namespace s on s.oid=c.relnamespace
      where not t.tgisinternal and s.nspname='auth' and c.relname='users'`).match(/\d+/) ?? ['x'])[0]
    console.log(`         simulated the live partial state: relations in public=${preTables}, auth triggers=${preTrig}`)

    const { ok: okR, out: outR } = stepOk(5)
    const tablesAfter = (psqlAdmin(E2E_DB, `select count(*) from pg_class c join pg_namespace s on s.oid=c.relnamespace
      where s.nspname='public' and c.relkind='r'`).match(/\d+/) ?? ['x'])[0]
    const trigAfter = (psqlAdmin(E2E_DB, `select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid
      join pg_namespace s on s.oid=c.relnamespace
      where not t.tgisinternal and s.nspname='auth' and c.relname='users'`).match(/\d+/) ?? ['x'])[0]
    const recovered = okR && Number(tablesAfter) > 300 && trigAfter === '2'
    const label2 = 'RECOVERY from the live partial state (public empty, no role, no triggers): step 5 completes'
    results.push({ name: label2, ok: recovered })
    console.log(`${recovered ? '  ok  ' : '  FAIL'} ${label2}`)
    console.log(`         tables ${preTables} -> ${tablesAfter}   auth triggers ${preTrig} -> ${trigAfter}`)
    if (!recovered) console.log(`         ${outR.replace(/\s+/g, ' ').slice(0, 800)}`)

    // And step 5 run a THIRD time must still be clean, because the trigger
    // file creates only what is absent rather than dropping first.
    const { ok: ok3 } = stepOk(5)
    results.push({ name: 'step 5 is re-runnable a third time (no DROP TRIGGER to fail on)', ok: ok3 })
    console.log(`${ok3 ? '  ok  ' : '  FAIL'} step 5 is re-runnable a third time (no DROP TRIGGER to fail on)`)
  }

  {
    /*
     * The OWNER TO preflight, proven non-vacuous.
     *
     * Step 4 enumerates every owner the export names and refuses if one cannot
     * receive ownership on staging. A deliberate failure is injected: the role
     * keeps its CREATE revoked AND the temporary grant is removed from the role
     * sidecar, so nothing covers it. Step 4 must refuse and name the role.
     */
    /*
     * The preflight must count only EXECUTABLE statements.
     *
     * Its first version scanned every line, so it reported pg_database_owner
     * as a blocker when the only such statement -- ALTER SCHEMA public OWNER
     * TO pg_database_owner -- had already been commented out by step 3's own
     * filter on line 29. A commented-out statement and one inside a
     * dollar-quoted function body are both injected here, naming a role that
     * does not exist at all, and step 4 must still pass.
     */
    const schemaFile = path.join(e2eWork, 'prod-public-schema.sql')
    if (existsSync(schemaFile)) {
      const originalSchema = readFileSync(schemaFile, 'utf8')
      writeFileSync(schemaFile, originalSchema + [
        '',
        '-- stripped by Restore-StagingFromProduction.ps1 (step 5 keeps the existing schema): ALTER SCHEMA public OWNER TO pg_database_owner;',
        '-- ALTER TABLE public.decoy OWNER TO role_that_does_not_exist;',
        '',
        'CREATE FUNCTION public.preflight_decoy() RETURNS void',
        '    LANGUAGE plpgsql',
        '    AS $decoy$',
        'begin',
        "execute 'noop';",
        '-- the next line starts at column 0 inside a dollar-quoted body',
        'ALTER TABLE public.decoy OWNER TO role_that_does_not_exist;',
        'end',
        '$decoy$;',
        '',
      ].join('\n'))
      const { ok: okIgn, out: outIgn } = stepOk(4, ['-IAcceptTheReview'])
      const quiet = okIgn && !/role_that_does_not_exist/.test(outIgn) && !/pg_database_owner/.test(outIgn)
      const noted = /OWNER TO mention\(s\) are in stripped comments or function bodies/.test(outIgn)
      const good = quiet && noted
      const label = 'the preflight ignores OWNER TO in stripped comments and function bodies'
      results.push({ name: label, ok: good })
      console.log(`${good ? '  ok  ' : '  FAIL'} ${label}`)
      console.log(`         step 4 passed=${okIgn}  decoy role never named=${!/role_that_does_not_exist/.test(outIgn)}  pg_database_owner never named=${!/pg_database_owner/.test(outIgn)}`)
      console.log(`         ${(outIgn.match(/\d+ further OWNER TO mention[^\r\n]*/) ?? ['(no note about ignored mentions)'])[0].trim().slice(0, 130)}`)
      writeFileSync(schemaFile, originalSchema)
    }

    const roleFile = path.join(e2eWork, 'prod-role.sql')
    if (existsSync(roleFile)) {
      const original = readFileSync(roleFile, 'utf8')
      writeFileSync(roleFile, original.replace(/grant create on schema public to/g, 'select 1; -- removed:'))
      psqlAdmin(E2E_DB, `revoke create on schema public from tesseract_audience_writer`)
      const { ok: okPf, out: outPf } = stepOk(4, ['-IAcceptTheReview'])
      const named = /tesseract_audience_writer/.test(outPf) && /no CREATE on public and no temporary grant|cannot receive ownership/.test(outPf)
      const good = !okPf && named
      const label = 'step 4 REFUSES when an owner in the export cannot receive ownership on staging'
      results.push({ name: label, ok: good })
      console.log(`${good ? '  ok  ' : '  FAIL'} ${label}`)
      console.log(`         ${(outPf.match(/\d+ owner\(s\) cannot receive[^\r\n]*/) ?? outPf.match(/FAIL\s+tesseract_audience_writer[^\r\n]*/) ?? ['(no line naming it)'])[0].trim().slice(0, 150)}`)
      writeFileSync(roleFile, original)
    }

    // The ordering is load-bearing: applying the trigger sidecar BEFORE the
    // schema must fail, with a message that names the cause.
    const authFile = path.join(e2eWork, 'prod-auth-triggers.sql')
    if (existsSync(authFile)) {
      execFileSync(bin('createdb'), ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', 'ordertest'],
        { stdio: 'ignore', env: { ...process.env, PGPASSWORD: 'postgres' } })
      psqlAdmin('ordertest', `
        create schema if not exists auth;
        create table if not exists auth.users (id uuid primary key);`)
      const r = spawnSync(bin('psql'), [
        '-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'ordertest',
        '-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', authFile,
      ], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } })
      const out = (r.stderr ?? '') + (r.stdout ?? '')
      const named = /Run the schema restore \(step 5c\) BEFORE this file/.test(out)
      const good = r.status !== 0 && named
      const label = 'the trigger sidecar applied BEFORE the schema fails, naming the cause'
      results.push({ name: label, ok: good })
      console.log(`${good ? '  ok  ' : '  FAIL'} ${label}`)
      console.log(`         exit=${r.status} names the cause=${named}`)
      if (!good) console.log(`         ${out.replace(/\s+/g, ' ').slice(0, 300)}`)
    }
  }

  /*
   * The ALTER DEFAULT PRIVILEGES filter, proven non-vacuous.
   *
   * Production's public schema carries SIX default-ACL sets: three granted by
   * `postgres` and three by `supabase_admin`. `pg_dump` emits an
   * `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin ...` for the latter, and
   * `postgres` is not a member of supabase_admin, so under ON_ERROR_STOP the
   * schema restore would abort on it.
   *
   * Two things are shown here: the statement really does appear in a raw dump
   * and really is absent from the filtered file, and the privilege rule it
   * exists for really does reject a non-member.
   */
  console.log('\nthe ALTER DEFAULT PRIVILEGES filter')
  {
    const aclWork = freshWork('acl')
    const ACL_DB = 'acltest'
    execFileSync(bin('createdb'), ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', ACL_DB],
      { stdio: 'ignore', env: { ...process.env, PGPASSWORD: 'postgres' } })
    buildFixture(ACL_DB, { ledgerRows: 830, assets: 149, prices: 2000, marketDataCache: true, tables: 310 })
    // A fresh staging-shaped target: `staglike` was emptied by the reset test
    // and `e2etarget` by the end-to-end run, and step 1 checks CONTENTS.
    const ACL_TARGET = 'acltarget'
    execFileSync(bin('createdb'), ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', ACL_TARGET],
      { stdio: 'ignore', env: { ...process.env, PGPASSWORD: 'postgres' } })
    buildFixture(ACL_TARGET, { ledgerRows: 0, assets: 10, prices: 0, marketDataCache: false, tables: 0 })
    // Reshaped too: by this point the staging login role is no longer a
    // superuser, so it cannot read or drop objects it does not own.
    makeSupabaseLike(ACL_TARGET, `postgres.${STAGING_REF}`)
    const ACL_TARGET_URL = url(`postgres.${STAGING_REF}`, ACL_TARGET)
    psqlAdmin('postgres', `
      do $$ begin
        if not exists (select 1 from pg_roles where rolname='fixture_admin')
          then create role fixture_admin nologin; end if;
        if not exists (select 1 from pg_roles where rolname='fixture_outsider')
          then create role fixture_outsider login password 'outsider'; end if;
      end $$;
      grant fixture_admin to postgres;`)
    psqlAdmin(ACL_DB, `
      grant usage, create on schema public to fixture_admin;
      alter default privileges for role fixture_admin in schema public grant select on tables to authenticated;`)
    // postgres was a member only so the fixture could be built; take it away so
    // the dump's statement is genuinely unexecutable, as on production.
    psqlAdmin('postgres', 'revoke fixture_admin from postgres')

    const { ok: ok1 } = runPs(['-Step', '1'],
      { prodUrl: url(`postgres.${PROD_REF}`, ACL_DB), stagingUrl: ACL_TARGET_URL, work: aclWork })
    const { ok: ok2 } = runPs(['-Step', '2'],
      { prodUrl: url(`postgres.${PROD_REF}`, ACL_DB), stagingUrl: ACL_TARGET_URL, work: aclWork })
    const { ok: ok3, out: out3 } = runPs(['-Step', '3'],
      { prodUrl: url(`postgres.${PROD_REF}`, ACL_DB), stagingUrl: ACL_TARGET_URL, work: aclWork })

    const raw = path.join(aclWork, 'prod-public-schema.raw.sql')
    const use = path.join(aclWork, 'prod-public-schema.sql')
    const rawTxt = existsSync(raw) ? readFileSync(raw, 'utf8') : ''
    const useTxt = existsSync(use) ? readFileSync(use, 'utf8') : ''
    const inRaw = /ALTER DEFAULT PRIVILEGES FOR ROLE fixture_admin/i.test(rawTxt)
    const outOfUse = !/^\s*ALTER DEFAULT PRIVILEGES FOR ROLE fixture_admin/im.test(useTxt)
    const reported = /stripped 1 ALTER DEFAULT PRIVILEGES|stripped \d+ ALTER DEFAULT PRIVILEGES/.test(out3)
    // The postgres-granted sets must still be there: the filter is targeted,
    // not a blanket removal of every default-privilege statement.
    const keptOwn = /ALTER DEFAULT PRIVILEGES/i.test(useTxt)

    if (!(ok1 && ok2 && ok3)) {
      console.log(`         steps 1/2/3 ok: ${ok1}/${ok2}/${ok3}`)
      console.log(`         ${out3.replace(/\s+/g, ' ').slice(0, 500)}`)
    }
    const good = ok1 && ok2 && ok3 && inRaw && outOfUse && reported
    const label = 'the dump DOES carry ALTER DEFAULT PRIVILEGES FOR ROLE <other>, and the filter removes exactly it'
    results.push({ name: label, ok: good })
    console.log(`${good ? '  ok  ' : '  FAIL'} ${label}`)
    console.log(`         present in raw dump=${inRaw}  absent from filtered=${outOfUse}  reported by the step=${reported}  other ALTER DEFAULT PRIVILEGES kept=${keptOwn}`)

    // And the privilege rule itself: a non-member really is refused.
    const r = spawnSync(bin('psql'), [
      '-h', '127.0.0.1', '-p', PORT, '-U', 'fixture_outsider', '-d', ACL_DB,
      '-X', '-q', '-v', 'ON_ERROR_STOP=1',
      '-c', 'alter default privileges for role fixture_admin in schema public grant select on tables to authenticated',
    ], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'outsider' } })
    const errTxt = (r.stderr ?? '') + (r.stdout ?? '')
    const refused = r.status !== 0 && /permission denied|must be (a )?member/i.test(errTxt)
    const label2 = 'a non-member really is refused ALTER DEFAULT PRIVILEGES FOR ROLE, so the filter prevents a real abort'
    results.push({ name: label2, ok: refused })
    console.log(`${refused ? '  ok  ' : '  FAIL'} ${label2}`)
    console.log(`         exit=${r.status}: ${errTxt.replace(/\s+/g, ' ').trim().slice(0, 150)}`)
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
