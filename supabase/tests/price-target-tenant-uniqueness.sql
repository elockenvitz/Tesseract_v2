-- Price target tenant uniqueness: behaviour suite.
--
-- Run against a disposable local PostgreSQL 17 cluster loaded with
--   scripts/sql/isolated/00-harness.sql
--   scripts/sql/price-target-tenancy/10-price-target-objects.sql
-- See scripts/sql/isolated/README.md for the procedure.
--
-- EXPECTED GRID
--
--   before 20261128120000_price_target_tenant_uniqueness.sql
--     T1  FAIL   two organizations cannot both hold MSFT base (plain)
--     T2  FAIL   one user cannot hold MSFT Base in two organizations
--     T3  FAIL   two organizations cannot both hold an MSFT Base target
--     T4..T11 PASS
--     T12 FAIL   (constraint does not exist yet)
--
--   after
--     T1..T12 all PASS
--
-- T1, T2, T3 and T12 are the migration's subject. If they pass BEFORE the
-- migration, the suite is not testing the defect and must not be trusted.
-- Everything else is a regression guard: it must be green in both runs,
-- because the migration is not allowed to change any of it.

\set ON_ERROR_STOP off
\pset pager off

create temporary table if not exists results (
  id int, name text, outcome text, detail text
) on commit preserve rows;
truncate results;
-- The RLS probes below run as `authenticated`, which is not the owner of
-- this temporary table, so it needs explicit write access to record a result.
grant select, insert on results to authenticated;

-- ── Fixtures, written as postgres so RLS is not in the way ────────────
do $$
declare
  v_org_a   uuid := '11111111-1111-1111-1111-111111111111';
  v_org_b   uuid := '22222222-2222-2222-2222-222222222222';
  v_an_a    uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  v_an_b    uuid := 'bbbbbbbb-0000-0000-0000-000000000001';
  v_dual    uuid := 'dddddddd-0000-0000-0000-000000000001';
  v_msft    uuid := '55555555-0000-0000-0000-000000000001';
begin
  insert into public.organizations (id, name) values
    (v_org_a, 'Org A'), (v_org_b, 'Org B')
  on conflict (id) do nothing;

  -- The suite is run twice against the same cluster, once either side of
  -- the migration, so it clears the rows its own checks create. Outcomes
  -- and history cascade from the target.
  --
  -- The one row it does NOT clear is the pre-existing price target
  -- 7777...0001, created on the first run. T9 asserts it is still there
  -- with its original price on the second run, which is how this suite
  -- proves the ALTER TABLE preserved existing data. Recreating it each
  -- run would make T9 pass vacuously.
  if to_regclass('public.analyst_price_targets') is not null then
    delete from public.analyst_price_targets where user_id in (v_an_a, v_an_b, v_dual);
    delete from public.price_targets
     where organization_id in (v_org_a, v_org_b)
       and id <> '77777777-0000-0000-0000-000000000001';
  end if;

  -- The harness mirrors auth.users into public.users with a trigger, and
  -- public.users carries only (id, current_organization_id), so the row is
  -- created by the insert below and then pointed at an organization.
  insert into auth.users (id) values (v_an_a), (v_an_b), (v_dual)
  on conflict (id) do nothing;

  update public.users set current_organization_id = v_org_a where id in (v_an_a, v_dual);
  update public.users set current_organization_id = v_org_b where id = v_an_b;

  insert into public.organization_memberships (organization_id, user_id, status) values
    (v_org_a, v_an_a, 'active'),
    (v_org_b, v_an_b, 'active'),
    (v_org_a, v_dual, 'active'),
    (v_org_b, v_dual, 'active')
  on conflict do nothing;

  insert into public.assets (id, symbol) values (v_msft, 'MSFT')
  on conflict (id) do nothing;

  -- The global default scenario, as production has it: is_default true, no tenant.
  insert into public.scenarios (id, asset_id, name, is_default)
  values ('99999999-0000-0000-0000-000000000001', v_msft, 'Base', true)
  on conflict (id) do nothing;

  -- A pre-existing row, to prove the migration preserves data.
  insert into public.price_targets (id, asset_id, type, price, created_by, organization_id)
  values ('77777777-0000-0000-0000-000000000001', v_msft, 'base', 500, v_an_a, v_org_a)
  on conflict (id) do nothing;
end $$;

-- ── The checks ────────────────────────────────────────────────────────
do $$
declare
  v_org_a   uuid := '11111111-1111-1111-1111-111111111111';
  v_org_b   uuid := '22222222-2222-2222-2222-222222222222';
  v_an_a    uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  v_an_b    uuid := 'bbbbbbbb-0000-0000-0000-000000000001';
  v_dual    uuid := 'dddddddd-0000-0000-0000-000000000001';
  v_msft    uuid := '55555555-0000-0000-0000-000000000001';
  v_base    uuid := '99999999-0000-0000-0000-000000000001';
  v_n       bigint;
  v_txt     text;
  v_id      uuid;
  v_before  bigint;
begin
  ------------------------------------------------------------------ T1
  -- Two organizations each hold an MSFT base target on the plain table.
  begin
    insert into public.price_targets (asset_id, type, price, created_by, organization_id)
    values (v_msft, 'base', 610, v_an_b, v_org_b);
    insert into results values (1, 'two orgs both hold MSFT base (price_targets)', 'PASS', null);
    delete from public.price_targets where organization_id = v_org_b;
  exception when others then
    insert into results values (1, 'two orgs both hold MSFT base (price_targets)', 'FAIL', sqlerrm);
  end;

  ------------------------------------------------------------------ T2
  -- The reachable defect: one person, two organizations, same scenario.
  begin
    insert into public.analyst_price_targets (asset_id, scenario_id, user_id, price, organization_id)
    values (v_msft, v_base, v_dual, 540, v_org_a);
    insert into public.analyst_price_targets (asset_id, scenario_id, user_id, price, organization_id)
    values (v_msft, v_base, v_dual, 505, v_org_b);
    insert into results values (2, 'one user holds MSFT Base in two orgs', 'PASS', null);
  exception when others then
    insert into results values (2, 'one user holds MSFT Base in two orgs', 'FAIL', sqlerrm);
  end;
  delete from public.analyst_price_targets where user_id = v_dual;

  ------------------------------------------------------------------ T3
  -- Two different analysts in two organizations, same asset and scenario.
  begin
    insert into public.analyst_price_targets (asset_id, scenario_id, user_id, price, organization_id)
    values (v_msft, v_base, v_an_a, 540, v_org_a);
    insert into public.analyst_price_targets (asset_id, scenario_id, user_id, price, organization_id)
    values (v_msft, v_base, v_an_b, 505, v_org_b);
    insert into results values (3, 'org A and org B both hold an MSFT Base target', 'PASS', null);
  exception when others then
    insert into results values (3, 'org A and org B both hold an MSFT Base target', 'FAIL', sqlerrm);
  end;

  ------------------------------------------------------------------ T4
  -- Org stamping is not defeated: an explicit organization_id survives.
  select count(*) into v_n from public.analyst_price_targets
   where organization_id is null;
  if v_n = 0 then
    insert into results values (4, 'explicit organization_id survives the org-stamping trigger', 'PASS', null);
  else
    insert into results values (4, 'explicit organization_id survives the org-stamping trigger', 'FAIL',
      v_n || ' tenantless target(s)');
  end if;

  ------------------------------------------------------------------ T5
  -- The outcome trigger creates the row, with the parent's tenant.
  select count(*) into v_n from public.price_target_outcomes o
    join public.analyst_price_targets t on t.id = o.price_target_id
   where o.organization_id = t.organization_id
     and o.target_price is not null and o.target_date is not null;
  if v_n >= 2 then
    insert into results values (5, 'outcome rows auto-created with target_price, target_date and the parent tenant', 'PASS', v_n || ' row(s)');
  else
    insert into results values (5, 'outcome rows auto-created with target_price, target_date and the parent tenant', 'FAIL',
      'only ' || v_n || ' well-formed outcome row(s)');
  end if;

  ------------------------------------------------------------------ T6
  -- A revision is preserved as history, not as a second live row.
  select id into v_id from public.analyst_price_targets
   where user_id = v_an_a and scenario_id = v_base;
  update public.analyst_price_targets set price = 505 where id = v_id;

  select old_value || ' -> ' || new_value into v_txt
    from public.analyst_price_target_history
   where price_target_id = v_id and field_name = 'price';

  if v_txt = '540 -> 505' then
    insert into results values (6, 'superseded assumption retrievable from analyst_price_target_history', 'PASS', v_txt);
  else
    insert into results values (6, 'superseded assumption retrievable from analyst_price_target_history', 'FAIL',
      coalesce(v_txt, 'no history row'));
  end if;

  ------------------------------------------------------------------ T7
  -- One live row per scenario per analyst: the current state stays unambiguous.
  select count(*) into v_n from public.analyst_price_targets
   where user_id = v_an_a and scenario_id = v_base;
  if v_n = 1 then
    insert into results values (7, 'current scenario remains unambiguous (one live row)', 'PASS', null);
  else
    insert into results values (7, 'current scenario remains unambiguous (one live row)', 'FAIL', v_n || ' live rows');
  end if;

  ------------------------------------------------------------------ T8
  -- The revision resets the outcome through the existing trigger.
  select target_price::text into v_txt from public.price_target_outcomes where price_target_id = v_id;
  if v_txt = '505' then
    insert into results values (8, 'outcome follows the revision (update path still works)', 'PASS', null);
  else
    insert into results values (8, 'outcome follows the revision (update path still works)', 'FAIL',
      'outcome target_price = ' || coalesce(v_txt, 'null'));
  end if;

  ------------------------------------------------------------------ T9
  -- Existing data preserved.
  select count(*) into v_n from public.price_targets
   where id = '77777777-0000-0000-0000-000000000001' and price = 500;
  if v_n = 1 then
    insert into results values (9, 'pre-existing price target preserved', 'PASS', null);
  else
    insert into results values (9, 'pre-existing price target preserved', 'FAIL', 'row missing or altered');
  end if;

  ------------------------------------------------------------------ T12
  -- NULLS NOT DISTINCT: tenantless rows must not become unconstrained.
  -- Only meaningful once the migration has run; it is expected to FAIL
  -- before, because the new constraint does not exist yet.
  if exists (select 1 from pg_constraint
              where conname = 'analyst_price_targets_org_scenario_user_key') then
    begin
      insert into public.analyst_price_targets (asset_id, scenario_id, user_id, price, organization_id)
      values (v_msft, v_base, v_an_b, 1, null);
      insert into public.analyst_price_targets (asset_id, scenario_id, user_id, price, organization_id)
      values (v_msft, v_base, v_an_b, 2, null);
      insert into results values (12, 'tenantless rows stay constrained (NULLS NOT DISTINCT)', 'FAIL',
        'two tenantless duplicates were accepted');
    exception when unique_violation then
      insert into results values (12, 'tenantless rows stay constrained (NULLS NOT DISTINCT)', 'PASS', null);
    when others then
      insert into results values (12, 'tenantless rows stay constrained (NULLS NOT DISTINCT)', 'FAIL', sqlerrm);
    end;
    delete from public.analyst_price_targets where organization_id is null;
  else
    insert into results values (12, 'tenantless rows stay constrained (NULLS NOT DISTINCT)', 'FAIL',
      'org-scoped constraint absent (expected before the migration)');
  end if;
end $$;

-- ── RLS checks, run as real authenticated users ───────────────────────
-- Separate transactions, because each needs its own role and claims.

begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-0000-0000-000000000001"}';
insert into results
select 10, 'org B cannot read org A''s analyst target',
       case when count(*) = 0 then 'PASS' else 'FAIL' end,
       case when count(*) = 0 then null else count(*) || ' leaked row(s)' end
  from public.analyst_price_targets
 where organization_id = '11111111-1111-1111-1111-111111111111';
commit;

begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-0000-0000-000000000001"}';
-- Updating another organization's target must affect zero rows.
with attempted as (
  update public.analyst_price_targets set price = 1
   where organization_id = '11111111-1111-1111-1111-111111111111'
  returning 1
)
insert into results
select 11, 'org B cannot update or read org A''s history',
       case when (select count(*) from attempted) = 0
             and (select count(*) from public.analyst_price_target_history h
                   where h.price_target_id in (
                     select id from public.analyst_price_targets
                      where organization_id = '11111111-1111-1111-1111-111111111111')) = 0
            then 'PASS' else 'FAIL' end,
       null;
commit;

-- ── The grid ──────────────────────────────────────────────────────────
select id as "#", outcome, name, coalesce(detail, '') as detail
  from results order by id;

select count(*) filter (where outcome = 'PASS') as passed,
       count(*) filter (where outcome = 'FAIL') as failed
  from results;
