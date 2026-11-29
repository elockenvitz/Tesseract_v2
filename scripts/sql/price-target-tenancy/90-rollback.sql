-- Rollback for 20261128120000_price_target_tenant_uniqueness.sql.
--
-- Restores the two global uniqueness keys. This is only safe while no
-- tenant has started relying on the wider key: once two organizations hold
-- the same (asset_id, type), or one user holds the same
-- (scenario_id, user_id) in two organizations, these statements will fail
-- on the duplicates. That failure is correct, not a bug in the rollback.
-- Those rows are the reason the migration exists, and silently deleting
-- somebody's price target to restore a constraint would be worse than
-- leaving the constraint as it is.
--
-- The guard below names the offending rows instead of failing with an
-- opaque unique violation, so whoever runs this can decide.

begin;

do $$
declare
  v_pt  bigint;
  v_apt bigint;
begin
  select count(*) into v_pt from (
    select asset_id, type from public.price_targets
    group by asset_id, type having count(*) > 1
  ) d;

  select count(*) into v_apt from (
    select scenario_id, user_id from public.analyst_price_targets
    group by scenario_id, user_id having count(*) > 1
  ) d;

  if v_pt > 0 or v_apt > 0 then
    raise exception
      'Cannot restore the global keys: % (asset_id, type) group(s) and % (scenario_id, user_id) group(s) now hold more than one row. These belong to different organizations. Resolve them deliberately before rolling back.',
      v_pt, v_apt;
  end if;
end $$;

alter table public.analyst_price_targets
  drop constraint if exists analyst_price_targets_org_scenario_user_key;
alter table public.analyst_price_targets
  add constraint analyst_price_targets_scenario_id_user_id_key
  unique (scenario_id, user_id);

alter table public.price_targets
  drop constraint if exists price_targets_org_asset_type_key;
alter table public.price_targets
  add constraint price_targets_asset_id_type_key
  unique (asset_id, type);

commit;

select 'rolled back to global price target uniqueness' as status;
