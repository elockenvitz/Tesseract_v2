/*
 * Proves scripts/staging/grant-staging-platform-admin.sql is not decoration:
 * it succeeds on a staging-shaped database, refuses a production-shaped one,
 * is idempotent, and its effective-access check CATCHES a sabotaged
 * is_platform_admin() that a row-existence check would call a success.
 *
 * Ephemeral local cluster. Nothing touches either Supabase project.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const PGBIN = process.env.PGBIN ?? 'C:/pgsql/bin'
const PORT = 55446
const DATA = path.join(mkdtempSync(path.join(tmpdir(), 'pa-')), 'data')
const SQL = process.argv[2] ?? path.join(import.meta.dirname, 'grant-staging-platform-admin.sql')
const UUID = '9dfa436a-7032-42ee-b2cb-0645bf3362d1'
const EMAIL = 'elockenvitz@yahoo.com'
const bin = n => path.join(PGBIN, n)
const results = []

const psql = (db, sql, { expectFail = false } = {}) => {
  const f = path.join(path.dirname(DATA), `q-${Math.random().toString(36).slice(2)}.sql`)
  writeFileSync(f, sql, 'utf8')
  try {
    const out = execFileSync(bin('psql'), ['-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1',
      '-p', String(PORT), '-U', 'postgres', '-d', db, '-f', f],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    if (expectFail) throw new Error(`EXPECTED A REFUSAL, got success:\n${out}`)
    return out
  } catch (e) {
    if (expectFail && e.message.startsWith('EXPECTED')) throw e
    if (expectFail) return `${e.stdout ?? ''}${e.stderr ?? ''}`
    throw new Error(`${e.stdout ?? ''}${e.stderr ?? ''}`)
  }
}
const runFile = db => {
  const r = spawnSync(bin('psql'), ['-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1',
    '-p', String(PORT), '-U', 'postgres', '-d', db, '-f', SQL], { encoding: 'utf8' })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
  return { ok: r.status === 0, refused: r.status !== 0, out }
}
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}`)
  if (detail) console.log(`         ${detail.replace(/\s+/g, ' ').trim().slice(0, 240)}`)
}

// The schema both fixtures share: Supabase's auth.uid(), the table, its RLS,
// and the definer function every policy depends on.
const roles = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;`
const schema = `
  create schema auth;
  create table auth.users (id uuid primary key, email text not null);
  create function auth.uid() returns uuid language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
  create table public.platform_admins (
    user_id uuid not null primary key references auth.users(id) on delete cascade,
    created_at timestamptz not null default now());
  create function public.is_platform_admin() returns boolean
    language sql stable security definer set search_path to 'public' as $$
    select exists (select 1 from platform_admins where user_id = auth.uid()) $$;
  alter table public.platform_admins enable row level security;
  create policy platform_admins_select on public.platform_admins for select to authenticated using (is_platform_admin());
  create policy platform_admins_insert on public.platform_admins for insert to authenticated with check (is_platform_admin());
  create policy platform_admins_update on public.platform_admins for update to authenticated using (is_platform_admin());
  create policy platform_admins_delete on public.platform_admins for delete to authenticated using (is_platform_admin());
  grant usage on schema auth to anon, authenticated, service_role;
  grant select, insert, update, delete on public.platform_admins to anon, authenticated, service_role;
  grant execute on function public.is_platform_admin() to anon, authenticated, service_role;
  grant select on auth.users to authenticated, service_role;`

try {
  execFileSync(bin('initdb'), ['-D', DATA, '-U', 'postgres', '--auth=trust', '-E', 'UTF8'], { stdio: 'ignore' })
  execFileSync(bin('pg_ctl'), ['-D', DATA, '-o', `-p ${PORT} -h 127.0.0.1`,
    '-l', path.join(DATA, 'log'), 'start'], { stdio: 'ignore' })

  psql('postgres', roles)
  for (const db of ['staglike', 'prodlike', 'sabotaged']) {
    psql('postgres', `create database ${db};`)
  }
  psql('staglike', schema)
  psql('staglike', `insert into auth.users values ('${UUID}', '${EMAIL}');`)

  // ── staging shape: must succeed, and must really grant access ──────────
  const r1 = runFile('staglike')
  const granted = psql('staglike', `select count(*) from public.platform_admins where user_id = '${UUID}';`)
  check('succeeds on a staging-shaped database and inserts the row',
    r1.ok && /^1$/m.test(granted) && /VERIFIED/.test(r1.out),
    r1.ok ? (r1.out.match(/NOTICE:[^\n]*/g) ?? []).join(' | ') : r1.out)

  const r2 = runFile('staglike')
  const after = psql('staglike', `select count(*) from public.platform_admins;`)
  check('is idempotent: a second run grants nothing new and still verifies',
    r2.ok && /^1$/m.test(after) && /already there/.test(r2.out),
    (r2.out.match(/NOTICE:[^\n]*/g) ?? []).join(' | '))

  // ── production shape: 32 users, this uuid absent, 3 admins already ─────
  psql('prodlike', schema)
  psql('prodlike', `
    insert into auth.users
    select ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'user' || g || '@example.test'
    from generate_series(1, 32) g;
    insert into public.platform_admins (user_id)
    select id from auth.users limit 3;`)
  const r3 = runFile('prodlike')
  const prodUntouched = psql('prodlike', `select count(*) from public.platform_admins;`)
  check('REFUSES a production-shaped database and grants nothing',
    r3.refused && /ABORT/.test(r3.out) && /^3$/m.test(prodUntouched),
    (r3.out.match(/ABORT[^\n]*/g) ?? ['(no ABORT line)'])[0])

  // ── the row lands but is_platform_admin() is false: the failure mode a
  //    row-existence check would call a success ────────────────────────────
  psql('sabotaged', schema)
  psql('sabotaged', `insert into auth.users values ('${UUID}', '${EMAIL}');`)
  psql('sabotaged', `
    create or replace function public.is_platform_admin() returns boolean
      language sql stable security definer set search_path to 'public' as $$ select false $$;`)
  const r4 = runFile('sabotaged')
  const sabotagedRows = psql('sabotaged', `select count(*) from public.platform_admins;`)
  check('CATCHES a row that exists while is_platform_admin() stays false, and rolls it back',
    r4.refused && /is_platform_admin\(\) returned false/.test(r4.out) && /^0$/m.test(sabotagedRows),
    (r4.out.match(/ABORT[^\n]*/g) ?? ['(no ABORT line)'])[0])

  // ── and the deadlock itself: authenticated cannot bootstrap ────────────
  psql('staglike', `delete from public.platform_admins;`)
  const r5 = psql('staglike', `
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${UUID}","role":"authenticated"}', false);
    insert into public.platform_admins (user_id) values ('${UUID}');`, { expectFail: true })
  check('the bootstrap deadlock is real: authenticated cannot insert the first row',
    /row-level security|violates row-level security/i.test(r5),
    (r5.match(/ERROR:[^\n]*/g) ?? ['(no ERROR line)'])[0])
} finally {
  try { execFileSync(bin('pg_ctl'), ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }) } catch {}
  try { rmSync(path.dirname(DATA), { recursive: true, force: true }) } catch {}
}

const passed = results.filter(r => r.ok).length
console.log(`\n${passed}/${results.length} checks passed`)
if (passed !== results.length) {
  console.log('FAILED:')
  for (const r of results.filter(r => !r.ok)) console.log(`  - ${r.name}`)
  process.exit(1)
}
