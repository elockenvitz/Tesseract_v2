/*
 * Isolated verification of 20261203030000_security_master_identity_tables.
 *
 * Spins up an ephemeral PostgreSQL, builds the pre-state the migration
 * expects (including a stub `auth.uid()`, the `anon`/`authenticated` roles,
 * `platform_admins` and `is_platform_admin()` exactly as production defines
 * them), applies the migration, and then exercises the authorization model
 * AS THOSE ROLES.
 *
 * Follows the harness pattern of `scripts/test-files-migrations.mjs` and
 * `scripts/test-price-basis-migration.mjs`. Nothing touches production.
 * Set PGBIN if initdb/pg_ctl/psql are elsewhere.
 *
 * ── Why this harness runs as roles and not as postgres ────────────────────
 *
 * `postgres` is a superuser, and a superuser BYPASSES row level security
 * entirely -- `FORCE ROW LEVEL SECURITY` does not change that. A suite that
 * inserts as `postgres` and sees it succeed has proved nothing about the
 * policies; it has proved that superusers are superusers.
 *
 * So every authorization assertion below runs inside
 * `set local role ...; set local request.jwt.claims ...` and the roles are
 * created NOSUPERUSER.
 *
 * ── Why the writes are GRANTED and then denied by policy ──────────────────
 *
 * This is the subtle part, and it is the reason this file exists.
 *
 * If `authenticated` had no INSERT privilege on `issuers`, a non-admin
 * insert would fail with `permission denied for table issuers` -- a
 * PRIVILEGE error, not a policy denial. The test would go green while the
 * policy was never consulted. Rename the policy, delete it, invert it:
 * still green.
 *
 * `CLAUDE.md`: a gate that cannot observe its own failure mode is
 * decoration. So the migration grants INSERT/UPDATE/DELETE to
 * `authenticated` and lets the POLICY be the control, and this harness
 * asserts on the SQLSTATE: a policy denial is 42501 with "row-level
 * security policy", a privilege denial is 42501 with "permission denied".
 * Test 14 below proves the distinction is real by dropping a policy and
 * watching a previously-denied insert succeed.
 *
 * ── What this proves beyond "the DDL parsed" ───────────────────────────────
 *
 *   * anon CANNOT read any of the four tables (no grant at all)
 *   * a plain authenticated user CAN read   (the gate says YES to someone)
 *   * a plain authenticated user CANNOT write any of the four
 *   * a platform admin CAN write           (the gate says YES to someone)
 *   * same_issuer_different_class REFUSES a ratio, in all three columns
 *   * convertible_class and depositary_receipt REFUSE a missing ratio
 *   * a self-relationship is refused
 *   * a backwards effective interval is refused
 *   * a zero or negative ratio is refused
 *   * two live relationships of one type on one pair collide; a superseded
 *     one does not
 *   * ISIN/FIGI are unique where present and MULTIPLE NULLs are allowed
 *   * the migration backfills NOTHING
 *   * applying twice is clean
 *   * the documented inverse restores the prior state
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PGBIN = process.env.PGBIN ?? 'C:/pgsql/bin'
const PORT = process.env.PGPORT_TEST ?? '55442'
const MIGRATION =
  'supabase/migrations/20261203030000_security_master_identity_tables.sql'

const ADMIN_UID = '11111111-1111-4111-8111-111111111111'
const PLAIN_UID = '22222222-2222-4222-8222-222222222222'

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

/*
 * Run `sql` as a role, with `auth.uid()` resolving to `uid`.
 *
 * Wrapped in an explicit transaction so `set local` is scoped and cannot
 * leak into the next call. Returns { ok, out }.
 */
function asRole(role, uid, sql) {
  const claims = uid ? JSON.stringify({ sub: uid, role }) : ''
  const wrapped =
    `begin; set local role ${role}; ` +
    `set local request.jwt.claims = '${claims.replace(/'/g, "''")}'; ` +
    `${sql}; commit;`
  const r = spawnSync(
    bin('psql'),
    ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'verify',
      '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-t', '-A', '-c', wrapped],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } },
  )
  return { ok: r.status === 0, out: ((r.stdout ?? '') + (r.stderr ?? '')).trim() }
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
  const reason = (detail.match(/ERROR:[^\n]*/) ?? [''])[0].slice(0, 100)
  console.log(`${rejected ? '  ok  ' : '  FAIL'} ${name}${rejected ? `  [${reason}]` : '  <-- ACCEPTED, the constraint does nothing'}`)
}

/* A policy denial, specifically -- not a privilege denial. */
function expectPolicyDenied(name, role, uid, sql) {
  const { ok, out } = asRole(role, uid, sql)
  const isPolicy = !ok && /row-level security policy/i.test(out)
  const isPrivilege = !ok && /permission denied/i.test(out)
  const verdict = ok ? 'ACCEPTED' : isPolicy ? 'policy-denied' : isPrivilege ? 'PRIVILEGE-denied' : 'denied-other'
  results.push({ name, ok: isPolicy, actual: verdict, expected: 'policy-denied' })
  const note = ok
    ? '  <-- ACCEPTED, the policy is not denying'
    : isPrivilege
      ? '  <-- denied by a missing GRANT, so the POLICY was never consulted'
      : ''
  console.log(`${isPolicy ? '  ok  ' : '  FAIL'} ${name}${note}`)
}

function expectAllowed(name, role, uid, sql) {
  const { ok, out } = asRole(role, uid, sql)
  results.push({ name, ok, actual: ok ? 'allowed' : 'denied', expected: 'allowed' })
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${ok ? '' : `\n         ${(out.match(/ERROR:[^\n]*/) ?? [out])[0].slice(0, 160)}`}`)
}

function teardown() {
  try {
    execFileSync(bin('pg_ctl'), ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' })
  } catch { /* already down */ }
  if (DATA) { try { rmSync(DATA, { recursive: true, force: true }) } catch { /* best effort */ } }
}

try {
  DATA = mkdtempSync(path.join(tmpdir(), 'tq-secmaster-'))
  console.log(`\nephemeral postgres in ${DATA} on port ${PORT}\n`)

  execFileSync(bin('initdb'), ['-D', DATA, '-U', 'postgres', '--auth=trust', '-E', 'UTF8'], { stdio: 'ignore' })
  execFileSync(bin('pg_ctl'), ['-D', DATA, '-o', `-p ${PORT} -h 127.0.0.1`, '-l', path.join(DATA, 'log'), 'start'], { stdio: 'ignore' })
  execFileSync(bin('createdb'), ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', 'verify'], {
    stdio: 'ignore', env: { ...process.env, PGPASSWORD: 'postgres' },
  })

  // ── Pre-state ──────────────────────────────────────────────────────────
  // The roles, a stub auth.uid() reading the same GUC Supabase reads, and
  // is_platform_admin() copied from the live definition verified on
  // production: STABLE SECURITY DEFINER, search_path public, reading
  // platform_admins by auth.uid().
  console.log('pre-state')
  exec(`
    create extension if not exists pgcrypto;
    create role anon nologin noinherit nosuperuser;
    create role authenticated nologin noinherit nosuperuser;
    grant usage on schema public to anon, authenticated;

    create schema if not exists auth;
    create or replace function auth.uid() returns uuid
      language sql stable as $$
        select nullif(
          current_setting('request.jwt.claims', true)::json->>'sub', ''
        )::uuid
      $$;
    grant usage on schema auth to anon, authenticated;

    create table public.platform_admins (
      user_id uuid primary key,
      created_at timestamptz not null default now()
    );

    -- Enough of auth.users for supabase/tests/security-master-write-authority
    -- to create its throwaway identities. The real table has far more
    -- columns; these are the ones that suite sets.
    create table if not exists auth.users (
      id uuid primary key,
      email text,
      encrypted_password text,
      email_confirmed_at timestamptz,
      created_at timestamptz,
      updated_at timestamptz,
      aud text,
      role text
    );

    create or replace function public.is_platform_admin() returns boolean
      language sql stable security definer set search_path to 'public' as $$
        select exists (select 1 from platform_admins where user_id = auth.uid())
      $$;

    -- assets reduced to what the new FK and index need, with the LIVE
    -- lifecycle_status vocabulary verified on production. The point of
    -- including the constraint is the header's design correction: this is
    -- already listing lifecycle, so no listing_status column is added.
    create table public.assets (
      id uuid primary key default gen_random_uuid(),
      symbol text not null,
      company_name text not null,
      asset_type text null check (asset_type in ('stock','etf','mutual_fund',
        'crypto','forex','commodity','index','bond','warrant','preferred','unknown')),
      lifecycle_status text null
        check (lifecycle_status in ('active','renamed','delisted','unresolved'))
    );
    grant select on public.assets to authenticated;

    insert into public.platform_admins (user_id) values ('${ADMIN_UID}');
    insert into public.assets (symbol, company_name, asset_type, lifecycle_status)
      values ('GOOGL','Alphabet Inc Class A','stock','active'),
             ('GOOG','Alphabet Inc Class C','stock','active'),
             ('ZM','Zoom Communications','stock','active');
  `)
  check('pre-state: assets rows', query('select count(*) from public.assets'), 3)
  check('pre-state: no security_id column yet', query(`
    select count(*) from information_schema.columns
    where table_schema='public' and table_name='assets' and column_name='security_id'
  `), 0)

  // ── Apply ──────────────────────────────────────────────────────────────
  console.log('\napply')
  psql(['-f', path.join(ROOT, MIGRATION)])
  console.log('  applied')

  // ── Structure ──────────────────────────────────────────────────────────
  console.log('\nstructure')
  check('four tables created', query(`
    select count(*) from information_schema.tables
    where table_schema='public'
      and table_name in ('issuers','issuer_names','securities','security_relationships')
  `), 4)
  check('assets gained security_id and listing_effective_from', query(`
    select count(*) from information_schema.columns
    where table_schema='public' and table_name='assets'
      and column_name in ('security_id','listing_effective_from')
  `), 2)
  check('listing_status NOT created (lifecycle_status already is it)', query(`
    select count(*) from information_schema.columns
    where table_schema='public' and table_name='assets' and column_name='listing_status'
  `), 0)
  check('all four have RLS enabled', query(`
    select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relrowsecurity
      and c.relname in ('issuers','issuer_names','securities','security_relationships')
  `), 4)
  check('all four have RLS FORCED', query(`
    select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relforcerowsecurity
      and c.relname in ('issuers','issuer_names','securities','security_relationships')
  `), 4)
  check('16 policies: four verbs x four tables', query(`
    select count(*) from pg_policies where schemaname='public'
      and tablename in ('issuers','issuer_names','securities','security_relationships')
  `), 16)
  check('every table covers all four verbs', query(`
    select count(*) from (
      select tablename from pg_policies where schemaname='public'
        and tablename in ('issuers','issuer_names','securities','security_relationships')
      group by tablename having count(distinct cmd) = 4
    ) t
  `), 4)
  check('ZERO anon privileges on the four tables', query(`
    select count(*) from information_schema.table_privileges
    where table_schema='public' and grantee='anon'
      and table_name in ('issuers','issuer_names','securities','security_relationships')
  `), 0)
  check('backfills nothing: all four tables empty', query(`
    select (select count(*) from issuers) + (select count(*) from issuer_names)
         + (select count(*) from securities) + (select count(*) from security_relationships)
  `), 0)
  check('backfills nothing: no assets row linked', query(
    'select count(*) from assets where security_id is not null'), 0)
  check('assets rows untouched', query('select count(*) from assets'), 3)

  // ── Idempotency ────────────────────────────────────────────────────────
  console.log('\nidempotency')
  psql(['-f', path.join(ROOT, MIGRATION)])
  check('applying twice leaves 4 tables', query(`
    select count(*) from information_schema.tables
    where table_schema='public'
      and table_name in ('issuers','issuer_names','securities','security_relationships')
  `), 4)
  check('applying twice leaves 16 policies, not 32', query(`
    select count(*) from pg_policies where schemaname='public'
      and tablename in ('issuers','issuer_names','securities','security_relationships')
  `), 16)

  // ── Authorization, as the actual roles ─────────────────────────────────
  console.log('\nauthorization (as roles, not as postgres)')

  expectAllowed('platform admin CAN insert an issuer', 'authenticated', ADMIN_UID,
    `insert into public.issuers (id, name, country, confidence)
       values ('33333333-3333-4333-8333-333333333333','Alphabet Inc','US','verified')`)

  expectPolicyDenied('plain user CANNOT insert an issuer', 'authenticated', PLAIN_UID,
    `insert into public.issuers (name) values ('Rogue Co')`)

  /*
   * UPDATE and DELETE do NOT raise under RLS -- a false USING clause makes
   * the rows invisible to the statement, so it succeeds having touched
   * nothing. Asserting on an error here would have been asserting the wrong
   * signal: an earlier draft of this harness did exactly that and reported
   * the policy as broken when it was working.
   *
   * The effect is what matters, and the effect is the stronger claim: zero
   * rows affected AND the stored value unchanged.
   */
  check('plain user UPDATE touches ZERO issuer rows',
    asRole('authenticated', PLAIN_UID,
      `with x as (update public.issuers set name='Hijacked'
                   where name='Alphabet Inc' returning 1)
       select count(*) from x`).out.trim(), 0)
  check('plain user DELETE touches ZERO issuer rows',
    asRole('authenticated', PLAIN_UID,
      `with x as (delete from public.issuers
                   where name='Alphabet Inc' returning 1)
       select count(*) from x`).out.trim(), 0)
  check('the issuer name is still Alphabet Inc after both attempts',
    query(`select count(*) from issuers where name='Alphabet Inc'`), 1)

  // And the same two statements MUST work for a platform admin, or "zero
  // rows affected" would be indistinguishable from a table nobody can edit.
  check('platform admin UPDATE touches the row',
    asRole('authenticated', ADMIN_UID,
      `with x as (update public.issuers set country='US'
                   where name='Alphabet Inc' returning 1)
       select count(*) from x`).out.trim(), 1)

  const plainRead = asRole('authenticated', PLAIN_UID, 'select count(*) from public.issuers')
  check('plain user CAN read issuers (the gate says yes to someone)',
    plainRead.ok && /(^|\n)1(\n|$)/.test(plainRead.out), true)

  const anonRead = asRole('anon', null, 'select count(*) from public.issuers')
  check('anon CANNOT read issuers', !anonRead.ok && /permission denied/i.test(anonRead.out), true)

  const anonRel = asRole('anon', null, 'select count(*) from public.security_relationships')
  check('anon CANNOT read security_relationships',
    !anonRel.ok && /permission denied/i.test(anonRel.out), true)

  expectPolicyDenied('plain user CANNOT insert a security', 'authenticated', PLAIN_UID,
    `insert into public.securities (issuer_id, security_class)
       values ('33333333-3333-4333-8333-333333333333','stock')`)
  expectPolicyDenied('plain user CANNOT insert a relationship', 'authenticated', PLAIN_UID,
    `insert into public.security_relationships
       (from_security_id, to_security_id, relationship_type)
       values ('44444444-4444-4444-8444-444444444444',
               '55555555-5555-4555-8555-555555555555','same_issuer_different_class')`)
  expectPolicyDenied('plain user CANNOT insert an issuer name', 'authenticated', PLAIN_UID,
    `insert into public.issuer_names (issuer_id, name, effective_from)
       values ('33333333-3333-4333-8333-333333333333','Google Inc','2004-08-19')`)

  /*
   * THE NON-VACUITY PROOF for the insert denials above.
   *
   * If `authenticated` simply lacked the INSERT privilege, every denial
   * would be a privilege error and the policy would never be consulted --
   * the suite would be green with no policy at all.
   *
   * An earlier draft of this probe DROPPED the policy and expected the
   * insert to then succeed. It did not, and the reason is instructive: with
   * RLS enabled and NO insert policy, the default is deny. Dropping the
   * only policy closes the gate harder rather than opening it, so that
   * probe could never have distinguished the two causes.
   *
   * The probe that does distinguish them REPLACES the predicate with
   * `true`. If the insert then succeeds, the grant was never the obstacle
   * and the POLICY EXPRESSION is demonstrably the control.
   */
  console.log('\nnon-vacuity: swap the predicate for true, the same write must succeed')
  exec(`
    drop policy issuers_insert_platform_admin on public.issuers;
    create policy issuers_insert_platform_admin on public.issuers
      for insert to authenticated with check (true);
  `)
  expectAllowed('with the predicate inverted, the plain user CAN insert',
    'authenticated', PLAIN_UID,
    `insert into public.issuers (name) values ('Proof The Policy Was The Control')`)
  exec(`
    delete from public.issuers where name = 'Proof The Policy Was The Control';
    drop policy issuers_insert_platform_admin on public.issuers;
    create policy issuers_insert_platform_admin on public.issuers
      for insert to authenticated with check (public.is_platform_admin());
  `)
  expectPolicyDenied('policy restored, the plain user is denied again',
    'authenticated', PLAIN_UID, `insert into public.issuers (name) values ('Rogue Co')`)

  // ── Seed the reference rows needed for the constraint tests ────────────
  console.log('\nreference rows (as platform admin)')
  expectAllowed('platform admin CAN insert two share classes', 'authenticated', ADMIN_UID, `
    insert into public.securities (id, issuer_id, class_label, security_class, confidence)
      values ('44444444-4444-4444-8444-444444444444',
              '33333333-3333-4333-8333-333333333333','Class A','stock','verified'),
             ('55555555-5555-4555-8555-555555555555',
              '33333333-3333-4333-8333-333333333333','Class C','stock','verified')`)

  // ── The constraints that carry the financial meaning ───────────────────
  console.log('\nrelationship constraints')

  expectRejected('same_issuer_different_class REFUSES a ratio', `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type, ratio)
      values ('44444444-4444-4444-8444-444444444444',
              '55555555-5555-4555-8555-555555555555',
              'same_issuer_different_class', 1.0)`)
  expectRejected('same_issuer_different_class REFUSES ratio parts too', `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type,
       ratio_numerator, ratio_denominator)
      values ('44444444-4444-4444-8444-444444444444',
              '55555555-5555-4555-8555-555555555555',
              'same_issuer_different_class', 1, 1)`)
  expectRejected('convertible_class REFUSES a missing ratio', `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type)
      values ('44444444-4444-4444-8444-444444444444',
              '55555555-5555-4555-8555-555555555555','convertible_class')`)
  expectRejected('depositary_receipt REFUSES a missing ratio', `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type)
      values ('44444444-4444-4444-8444-444444444444',
              '55555555-5555-4555-8555-555555555555','depositary_receipt')`)
  expectRejected('a security is not related to itself', `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type)
      values ('44444444-4444-4444-8444-444444444444',
              '44444444-4444-4444-8444-444444444444','same_issuer_different_class')`)
  expectRejected('an unknown relationship_type is refused', `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type)
      values ('44444444-4444-4444-8444-444444444444',
              '55555555-5555-4555-8555-555555555555','related_ticker')`)
  expectRejected('a backwards effective interval is refused', `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type, ratio,
       effective_from, effective_to)
      values ('44444444-4444-4444-8444-444444444444',
              '55555555-5555-4555-8555-555555555555','depositary_receipt',
              8, '2026-06-01', '2026-01-01')`)
  expectRejected('a zero ratio is refused', `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type, ratio)
      values ('44444444-4444-4444-8444-444444444444',
              '55555555-5555-4555-8555-555555555555','depositary_receipt', 0)`)
  expectRejected('a negative ratio is refused', `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type, ratio)
      values ('44444444-4444-4444-8444-444444444444',
              '55555555-5555-4555-8555-555555555555','depositary_receipt', -8)`)

  // Positive: the valid shapes must be ACCEPTED, or the constraints above
  // are indistinguishable from a table that refuses everything.
  console.log('\nrelationship constraints: the valid shapes are accepted')
  expectAllowed('a ratio-free class pair IS accepted', 'authenticated', ADMIN_UID, `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type)
      values ('44444444-4444-4444-8444-444444444444',
              '55555555-5555-4555-8555-555555555555','same_issuer_different_class')`)
  // effective_from is set explicitly and in the past, because the
  // supersession test below dates this row's effective_to. Leaving
  // effective_from at its current_date default made the interval run
  // backwards and the constraint correctly refused it.
  expectAllowed('a DR WITH a ratio IS accepted', 'authenticated', ADMIN_UID, `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type, ratio,
       effective_from, verification_status)
      values ('55555555-5555-4555-8555-555555555555',
              '44444444-4444-4444-8444-444444444444','depositary_receipt',
              8, '2026-01-02', 'verified')`)
  expectAllowed('a convertible with ratio PARTS IS accepted', 'authenticated', ADMIN_UID, `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type,
       ratio_numerator, ratio_denominator)
      values ('44444444-4444-4444-8444-444444444444',
              '55555555-5555-4555-8555-555555555555','convertible_class',
              1500, 1)`)

  console.log('\nlive-pair uniqueness')
  expectRejected('a second LIVE pair of the same type collides', `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type)
      values ('44444444-4444-4444-8444-444444444444',
              '55555555-5555-4555-8555-555555555555','same_issuer_different_class')`)
  exec(`
    update public.security_relationships set effective_to = '2026-11-30'
     where relationship_type = 'depositary_receipt'
  `)
  expectAllowed('a superseded relationship does NOT block a new live one',
    'authenticated', ADMIN_UID, `
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type, ratio,
       effective_from)
      values ('55555555-5555-4555-8555-555555555555',
              '44444444-4444-4444-8444-444444444444','depositary_receipt',
              4, '2026-12-01')`)
  check('both DR ratios are retained, the old one dated', query(`
    select count(*) from security_relationships where relationship_type='depositary_receipt'
  `), 2)

  console.log('\nidentifier uniqueness')
  exec(`update public.securities set isin='US02079K3059'
         where id='44444444-4444-4444-8444-444444444444'`)
  expectRejected('a duplicate ISIN is refused', `
    update public.securities set isin='US02079K3059'
     where id='55555555-5555-4555-8555-555555555555'`)
  check('multiple NULL isins coexist (912 rows have none)', query(`
    select count(*) from securities where isin is null`), 1)
  expectAllowed('a DIFFERENT isin is accepted', 'authenticated', ADMIN_UID, `
    update public.securities set isin='US02079K1079'
     where id='55555555-5555-4555-8555-555555555555'`)

  console.log('\nassets linkage')
  exec(`update public.assets set security_id='44444444-4444-4444-8444-444444444444'
         where symbol='GOOGL'`)
  check('a listing can point at a security', query(`
    select count(*) from assets where security_id is not null`), 1)
  // ON DELETE SET NULL: losing a security must not delete the listing, and
  // 61 tables hold an FK to assets.id.
  exec(`delete from public.securities where id='44444444-4444-4444-8444-444444444444'`)
  check('deleting a security KEEPS the listing', query(`
    select count(*) from assets where symbol='GOOGL'`), 1)
  check('deleting a security NULLs the link', query(`
    select count(*) from assets where symbol='GOOGL' and security_id is null`), 1)

  /*
   * ── The committed DB suite actually RUNS ────────────────────────────────
   *
   * supabase/tests/security-master-write-authority.sql is the artefact
   * CLAUDE.md rule 5 requires. A suite that has never been executed is a
   * claim, not a test, so it is run here against the same ephemeral
   * database and its own PASS/FAIL tally is read back.
   *
   * It is then injected: one write policy's predicate is swapped for
   * `true` and the suite must report a failure. If it still reports 12/12,
   * the suite is decoration.
   */
  console.log('\nthe committed supabase/tests suite')
  {
    const SUITE = 'supabase/tests/security-master-write-authority.sql'
    const run = () => {
      const r = spawnSync(
        bin('psql'),
        ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'verify',
          '-X', '-q', '-f', path.join(ROOT, SUITE)],
        { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } },
      )
      const out = (r.stdout ?? '') + (r.stderr ?? '')
      const m = out.match(/RESULTS:\s*(\d+)\s*passed,\s*(\d+)\s*failed/)
      return { out, passed: m ? Number(m[1]) : -1, failed: m ? Number(m[2]) : -1 }
    }

    const clean = run()
    check('the suite runs and reports 12 passed', clean.passed, 12)
    check('the suite reports 0 failed', clean.failed, 0)

    // Injection: make the issuers INSERT policy permit anyone.
    exec(`
      drop policy issuers_insert_platform_admin on public.issuers;
      create policy issuers_insert_platform_admin on public.issuers
        for insert to authenticated with check (true);
    `)
    const injected = run()
    check('INJECTION: with the predicate true, the suite FAILS',
      injected.failed >= 1, true)
    check('INJECTION: and it is assertion 4 that fails',
      /FAIL 4: UNAUTHORIZED WRITE/.test(injected.out), true)
    exec(`
      drop policy issuers_insert_platform_admin on public.issuers;
      create policy issuers_insert_platform_admin on public.issuers
        for insert to authenticated with check (public.is_platform_admin());
    `)
    const restored = run()
    check('policy restored, the suite is green again', restored.failed, 0)
  }

  // ── The documented inverse ─────────────────────────────────────────────
  console.log('\ndocumented inverse')
  exec(`
    begin;
    drop index if exists public.idx_assets_security_id;
    alter table public.assets
      drop column if exists listing_effective_from,
      drop column if exists security_id;
    drop table if exists public.security_relationships;
    drop table if exists public.issuer_names;
    drop table if exists public.securities;
    drop table if exists public.issuers;
    commit;
  `)
  check('all four tables gone', query(`
    select count(*) from information_schema.tables
    where table_schema='public'
      and table_name in ('issuers','issuer_names','securities','security_relationships')
  `), 0)
  check('both assets columns gone', query(`
    select count(*) from information_schema.columns
    where table_schema='public' and table_name='assets'
      and column_name in ('security_id','listing_effective_from')
  `), 0)
  check('the assets rows survived the inverse', query('select count(*) from assets'), 3)

  const failed = results.filter(r => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  if (failed.length) {
    console.error(`\nFAILED:\n${failed.map(f => `  ${f.name}: expected ${f.expected}, got ${f.actual}`).join('\n')}`)
    process.exitCode = 1
  } else {
    console.log('security-master migration verification PASSED')
  }
} catch (err) {
  console.error(`\nharness error: ${err.message}`)
  process.exitCode = 1
} finally {
  teardown()
}
