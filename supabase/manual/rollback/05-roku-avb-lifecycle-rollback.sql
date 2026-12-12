-- ===========================================================================
-- Rollback for 05-roku-avb-lifecycle.sql.
--
-- RUN AS ONE SUBMISSION in the Supabase SQL editor against wfcebeagznzgeuyysbnt.
--
-- Restores `lifecycle_status`, `lifecycle_checked_at` and `lifecycle_note` to
-- NULL on the two named assets, which is the state production was measured in
-- on 2026-12-12. Nothing is destroyed by this: the three columns held NULL
-- before `05` ran, so NULL is the original value and not a loss.
--
-- It refuses to run if the rows do not look like `05`'s output, so it cannot
-- be used to blank a lifecycle_status that somebody set deliberately for
-- another reason.
--
-- It does NOT touch holdings or price history, and asserts that too -- `05`
-- did not change them, so a rollback that did would be introducing the very
-- restatement both files exclude.
-- ===========================================================================

begin;

do $$
declare
  v_ok int;
begin
  select count(*) into v_ok from public.assets
   where id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f')
     and lifecycle_status = 'delisted'
     and lifecycle_note like '%LIFECYCLE ONLY%';
  if v_ok <> 2 then
    raise exception
      'ABORT: expected 2 rows carrying 05''s own lifecycle_note, found %. '
      'Refusing to blank a lifecycle_status this script did not write.', v_ok;
  end if;
end $$;

create temporary table _05r_baseline on commit drop as
select
  (select count(*) from public.portfolio_holdings ph
     where ph.asset_id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                           'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f'))  as holding_rows,
  (select coalesce(sum(ph.shares), 0) from public.portfolio_holdings ph
     where ph.asset_id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                           'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f'))  as holding_shares,
  (select count(*) from public.price_history_cache
     where upper(symbol) in ('ROKU', 'AVB'))                         as price_rows,
  (select count(*) from public.assets where lifecycle_status is not null)
                                                                     as assets_with_lifecycle;

update public.assets
   set lifecycle_status     = null,
       lifecycle_checked_at = null,
       lifecycle_note       = null
 where id in ('568ede10-49b9-4f68-bc76-2c165f570359',
              'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f');

do $$
declare
  b record;
begin
  select * into b from _05r_baseline;

  if (select count(*) from public.assets
       where id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                    'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f')
         and (lifecycle_status is not null
              or lifecycle_checked_at is not null
              or lifecycle_note is not null)) <> 0 then
    raise exception 'ABORT: the two assets did not come back to NULL.';
  end if;

  if (select count(*) from public.assets where lifecycle_status is not null)
     <> b.assets_with_lifecycle - 2 then
    raise exception 'ABORT: lifecycle_status changed on rows outside the two named assets.';
  end if;

  if (select count(*) from public.portfolio_holdings ph
        where ph.asset_id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                              'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f'))
     <> b.holding_rows then
    raise exception 'ABORT: holding row count changed.';
  end if;
  if (select coalesce(sum(ph.shares), 0) from public.portfolio_holdings ph
        where ph.asset_id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                              'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f'))
     <> b.holding_shares then
    raise exception 'ABORT: holding shares changed.';
  end if;
  if (select count(*) from public.price_history_cache
        where upper(symbol) in ('ROKU', 'AVB')) <> b.price_rows then
    raise exception 'ABORT: price history row count changed.';
  end if;

  raise notice '05 rollback OK: both assets back to NULL. Holdings and price history untouched.';
end $$;

commit;
