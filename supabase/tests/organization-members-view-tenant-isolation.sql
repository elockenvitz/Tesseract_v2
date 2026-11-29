-- =============================================================================
-- organization_members_v — tenant isolation AND the functional cost of
-- `security_invoker = true`
--
-- WHAT THIS IS FOR
--
-- Advisor lint 0010 reports this view as a CRITICAL "Security Definer View":
-- it is owned by `postgres`, carries no `security_invoker` option, and so runs
-- with the owner's rights and bypasses RLS on `organization_memberships`,
-- `users` and `user_profile_extended`.
--
-- docs/audit/production-verification-pack.md listed it among views that are
-- "SAFE: security_invoker = true" and said the opposite case "would be a P0
-- the repository could not see." Measured on production 2026-11-29, the
-- option is NULL. Seven of the eight views that document names do carry it;
-- this one does not. So the pack asserted a control that does not exist.
--
-- The view is nonetheless NOT a cross-tenant leak, because its own body ends
--
--     WHERE om.organization_id = current_org_id() OR is_platform_admin()
--
-- and `current_org_id()` is server-derived: it reads
-- `users.current_organization_id` for `auth.uid()` and requires an ACTIVE,
-- unexpired `organization_memberships` row. It is not a JWT claim, so a caller
-- cannot set it. `anon` holds no grant on the view at all.
--
-- This suite exists because that predicate is now the ONLY control, which
-- makes it exactly the thing a regression test has to pin. Parts A and B prove
-- the isolation. Part C is the measurement that decided NOT to set
-- `security_invoker = true`: the base tables' SELECT policies are strictly
-- narrower than the view's predicate, so the flip keeps the isolation and
-- breaks the feature.
--
-- HOW TO RUN (isolated, no production contact)
--
--   PG=/c/pgsql/bin; D=/tmp/tesseract-omv; URL='postgresql://postgres@127.0.0.1:55433/postgres'
--   "$PG/initdb" -D "$D" -U postgres -A trust -E UTF8 --locale=C
--   "$PG/pg_ctl" -D "$D" -o "-p 55433 -c listen_addresses=127.0.0.1" -w start
--   "$PG/psql" "$URL" -v ON_ERROR_STOP=1 -f scripts/sql/isolated/00-harness.sql
--   "$PG/psql" "$URL" -v ON_ERROR_STOP=1 -f scripts/sql/org-members-view/10-org-members-view-objects.sql
--   "$PG/psql" "$URL" -f supabase/tests/organization-members-view-tenant-isolation.sql
--        -> expect 0 failures, and part C's invoker rows reporting 'definer'
--   "$PG/psql" "$URL" -v ON_ERROR_STOP=1 -f scripts/sql/org-members-view/20-security-invoker-probe.sql
--   "$PG/psql" "$URL" -f supabase/tests/organization-members-view-tenant-isolation.sql
--        -> expect A and B STILL 0 failures, and part C to report the losses
--   "$PG/psql" "$URL" -v ON_ERROR_STOP=1 -f scripts/sql/org-members-view/90-rollback.sql
--
-- Everything runs inside BEGIN … ROLLBACK: nothing commits, and deleting a
-- user in this schema graph is slow enough that a rollback is both safer and
-- faster than teardown.
--
-- NON-VACUITY. A denial-only suite reads green on a dead end, so A1/A2/A3 and
-- C1/C2 assert that a legitimate same-organization member DOES see the rows
-- and the fields. To confirm the cross-org assertions are load-bearing,
-- replace the view's WHERE clause with `WHERE true` inside the transaction and
-- re-run: B1, B2, B4 and B5 must flip to failures. That injection is recorded
-- in the remediation report as having been run.
-- =============================================================================

\set ON_ERROR_STOP off

begin;

-- ── Fixtures ──────────────────────────────────────────────────────────────
-- Fixed uuids so a failure names an actor rather than a random id.
\set orgA  '''aaaaaaaa-0000-4000-8000-000000000001'''
\set orgB  '''bbbbbbbb-0000-4000-8000-000000000001'''
\set uA1   '''11111111-0000-4000-8000-000000000001'''
\set uA2   '''11111111-0000-4000-8000-000000000002'''
\set uSusp '''11111111-0000-4000-8000-000000000003'''
\set uExp  '''11111111-0000-4000-8000-000000000004'''
\set uB1   '''22222222-0000-4000-8000-000000000001'''
\set uPA   '''33333333-0000-4000-8000-000000000001'''
\set uNone '''44444444-0000-4000-8000-000000000001'''

insert into public.organizations (id, name, slug) values
  (:orgA, 'Org A', 'org-a'),
  (:orgB, 'Org B', 'org-b');

insert into auth.users (id) values
  (:uA1), (:uA2), (:uSusp), (:uExp), (:uB1), (:uPA), (:uNone);

update public.users set email = 'a1@orga.example', first_name = 'Ada',  last_name = 'One',
       current_organization_id = :orgA where id = :uA1;
update public.users set email = 'a2@orga.example', first_name = 'Alan', last_name = 'Two',
       current_organization_id = :orgA where id = :uA2;
update public.users set email = 'susp@orga.example', first_name = 'Sue', last_name = 'Pend',
       current_organization_id = :orgA where id = :uSusp;
update public.users set email = 'exp@orga.example',  first_name = 'Ex',  last_name = 'Pired',
       current_organization_id = :orgA where id = :uExp;
update public.users set email = 'b1@orgb.example', first_name = 'Bea',  last_name = 'One',
       current_organization_id = :orgB where id = :uB1;
update public.users set email = 'pa@tesseract.example', first_name = 'Pat', last_name = 'Admin',
       current_organization_id = null where id = :uPA;
-- uNone names org A as its current organization but holds NO membership row.
-- That is the shape that makes current_org_id() null, and it is the one a
-- naive "trust the column" implementation would get wrong.
update public.users set email = 'none@orga.example', current_organization_id = :orgA
  where id = :uNone;

insert into public.organization_memberships
  (organization_id, user_id, status, expires_at, is_org_admin, title, suspended_at, suspension_reason) values
  (:orgA, :uA1,   'active',    null,            true,  'PM',      null, null),
  (:orgA, :uA2,   'active',    null,            false, 'Analyst', null, null),
  (:orgA, :uSusp, 'suspended', null,            false, 'Analyst', now(), 'Left the firm'),
  (:orgA, :uExp,  'active',    now() - interval '1 day', false, 'Analyst', null, null),
  (:orgB, :uB1,   'active',    null,            true,  'PM',      null, null);

insert into public.platform_admins (user_id) values (:uPA);

-- Profile rows for the two ordinary org A members. These are what part C
-- measures: under caller rights, A1 can read only its OWN profile row.
insert into public.user_profile_extended (user_id, user_type, title, sector_focus) values
  (:uA1, 'analyst', 'Portfolio Manager', '["Technology"]'::jsonb),
  (:uA2, 'analyst', 'Senior Analyst',    '["Healthcare"]'::jsonb);

-- A table to collect results, so one grid is printed at the end and a single
-- failure count can gate the run.
create temporary table _r (part text, assertion text, observed text, expected text) on commit drop;
-- The assertions run as `authenticated`, which is the point of the suite, so
-- the collector has to be writable by it. The table is temporary and dropped
-- on commit; nothing here widens a real grant.
grant select, insert on _r to public;

create or replace function pg_temp.assert(p_part text, p_assertion text, p_observed text, p_expected text)
returns void language sql as $$
  insert into _r values (p_part, p_assertion, p_observed, p_expected);
$$;

-- ── PART A: a legitimate same-organization member ─────────────────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-0000-4000-8000-000000000001"}';

select pg_temp.assert('A', 'A1 current_org_id resolves to org A',
  (public.current_org_id() = 'aaaaaaaa-0000-4000-8000-000000000001'::uuid)::text, 'true');

select pg_temp.assert('A', 'A1 sees all four org A membership rows',
  (select count(*)::text from public.organization_members_v), '4');

select pg_temp.assert('A', 'A1 sees zero org B rows',
  (select count(*)::text from public.organization_members_v
   where organization_id = 'bbbbbbbb-0000-4000-8000-000000000001'::uuid), '0');

select pg_temp.assert('A', 'A1 sees a colleague email (the People tab needs it)',
  (select coalesce(max(user_email),'(none)') from public.organization_members_v
   where user_id = '11111111-0000-4000-8000-000000000002'::uuid), 'a2@orga.example');

select pg_temp.assert('A', 'A1 sees the SUSPENDED member row',
  (select count(*)::text from public.organization_members_v where status = 'suspended'), '1');

select pg_temp.assert('A', 'A1 sees the suspension reason, which the admin surfaces render',
  (select coalesce(max(suspension_reason),'(none)') from public.organization_members_v
   where status = 'suspended'), 'Left the firm');

select pg_temp.assert('A', 'A1 sees the org admin flag',
  (select coalesce(bool_or(is_org_admin)::text,'null') from public.organization_members_v
   where user_id = '11111111-0000-4000-8000-000000000001'::uuid), 'true');

-- ── PART B: everyone who must be denied ───────────────────────────────────
set local request.jwt.claims = '{"sub":"22222222-0000-4000-8000-000000000001"}';
select pg_temp.assert('B', 'B1 (other org) sees zero org A rows',
  (select count(*)::text from public.organization_members_v
   where organization_id = 'aaaaaaaa-0000-4000-8000-000000000001'::uuid), '0');
select pg_temp.assert('B', 'B1 sees exactly its own org',
  (select count(*)::text from public.organization_members_v), '1');

set local request.jwt.claims = '{"sub":"44444444-0000-4000-8000-000000000001"}';
select pg_temp.assert('B', 'a user with NO membership sees nothing, despite naming org A',
  (select count(*)::text from public.organization_members_v), '0');
select pg_temp.assert('B', 'that user current_org_id is null',
  coalesce(public.current_org_id()::text, 'null'), 'null');

set local request.jwt.claims = '{"sub":"11111111-0000-4000-8000-000000000003"}';
select pg_temp.assert('B', 'a SUSPENDED member sees nothing',
  (select count(*)::text from public.organization_members_v), '0');

set local request.jwt.claims = '{"sub":"11111111-0000-4000-8000-000000000004"}';
select pg_temp.assert('B', 'an EXPIRED member sees nothing',
  (select count(*)::text from public.organization_members_v), '0');

-- A claims object with no `sub`: the shape `authenticated` has when the token
-- carries no subject. An EMPTY string is not the right model -- Supabase
-- leaves the GUC absent rather than blank, and `''::json` raises.
set local request.jwt.claims = '{}';
select pg_temp.assert('B', 'claims with no subject: auth.uid() null, zero rows',
  (select count(*)::text from public.organization_members_v), '0');
select pg_temp.assert('B', 'claims with no subject: auth.uid() is null',
  coalesce(auth.uid()::text, 'null'), 'null');

-- Anonymous denial is a PRIVILEGE question, not a predicate question: anon
-- holds no grant, so the refusal is 42501 before any policy is consulted.
reset role;
select pg_temp.assert('B', 'anon holds no SELECT privilege on the view',
  has_table_privilege('anon', 'public.organization_members_v', 'SELECT')::text, 'false');
select pg_temp.assert('B', 'authenticated does hold it',
  has_table_privilege('authenticated', 'public.organization_members_v', 'SELECT')::text, 'true');

-- ── PART C: what `security_invoker = true` costs ──────────────────────────
--
-- Run the file once in each posture. The 'posture' row says which one this run
-- measured; the rows after it are the functional assertions that change.
select pg_temp.assert('C', 'posture',
  coalesce((select option_value from pg_options_to_table(
      (select reloptions from pg_class where oid = 'public.organization_members_v'::regclass))
    where option_name = 'security_invoker'), 'definer'),
  'definer (the shipped posture; "true" means the probe is loaded)');

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-0000-4000-8000-000000000001"}';

-- user_profile_extended has an own-row policy and a coverage_admin policy, and
-- NO same-organization policy. Under caller rights the LEFT JOIN therefore
-- yields nothing for a colleague and COALESCE turns it into '[]'.
select pg_temp.assert('C', 'A1 can read a COLLEAGUE profile field (breaks under invoker)',
  (select coalesce(max(sector_focus::text),'(none)') from public.organization_members_v
   where user_id = '11111111-0000-4000-8000-000000000002'::uuid), '["Healthcare"]');

select pg_temp.assert('C', 'A1 can read a colleague profile title (breaks under invoker)',
  (select coalesce(max(profile_title),'(none)') from public.organization_members_v
   where user_id = '11111111-0000-4000-8000-000000000002'::uuid), 'Senior Analyst');

-- organization_memberships' same-org policy carries AND status = 'active', so
-- caller rights hide exactly the rows the suspension columns exist for.
select pg_temp.assert('C', 'the suspended row survives (breaks under invoker)',
  (select count(*)::text from public.organization_members_v where status = 'suspended'), '1');

set local request.jwt.claims = '{"sub":"33333333-0000-4000-8000-000000000001"}';
select pg_temp.assert('C', 'a platform admin sees every org (5 rows)',
  (select count(*)::text from public.organization_members_v), '5');
-- user_profile_extended has no platform-admin policy either, so the ops
-- console loses profile fields under caller rights.
select pg_temp.assert('C', 'a platform admin reads profile fields (breaks under invoker)',
  (select coalesce(max(sector_focus::text),'(none)') from public.organization_members_v
   where user_id = '11111111-0000-4000-8000-000000000001'::uuid), '["Technology"]');

-- ── Results ───────────────────────────────────────────────────────────────
reset role;
select part, assertion, observed, expected,
       case when observed = expected then 'PASS'
            when part = 'C' and assertion = 'posture' then 'INFO'
            else 'FAIL' end as result
from _r order by part, assertion;

select count(*) filter (where observed <> expected and not (part='C' and assertion='posture')) as failures,
       count(*) filter (where observed = expected) as passes
from _r;

rollback;
