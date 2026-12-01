-- =============================================================================
-- price_history_cache shared-source allowlist — security regression test
--
-- Proves the boundary that
-- supabase/migrations/20261201090000_price_history_cache_shared_source_allowlist.sql
-- establishes, and proves it does not take away the write the product depends
-- on.
--
-- THIS SUITE ATTEMPTS UNAUTHORIZED PERSISTENCE. That is the requirement: a
-- test that merely asserts `mayPersistToSharedCache` exists would pass today,
-- while that function has zero callers and the guard is therefore decoration.
-- Each assertion below issues a real INSERT or UPDATE and asserts on what the
-- database does with it.
--
-- RUN IT INSIDE BEGIN ... ROLLBACK, and preferably against the isolated local
-- cluster rather than production. Never test a write protection by writing to
-- production: a silent success proves nothing and a silent success is exactly
-- what happened here on 2026-11-15.
--
-- THE PROPERTY UNDER TEST
--
--   `service_role` is the SOLE writer of this table (no insert/update/delete
--   policy exists, so RLS denies every client write) and `service_role`
--   BYPASSES RLS. So RLS cannot constrain the only writer that matters.
--   A CHECK constraint is not bypassed by `service_role`, by `BYPASSRLS`, or
--   by any grant. Assertions 3 and 4 are the ones that prove that, and they
--   are the reason this is a constraint rather than a policy.
--
-- WHAT MUST PASS BOTH BEFORE AND AFTER: assertions 1 and 7. They are the "did
-- we break the product" side. `yahoo-chart-proxy` writes this table on every
-- successful chart fetch, and if assertion 1 ever fails, charts stop caching.
--
-- WHAT IS EXPECTED TO FAIL BEFORE THE MIGRATION: assertions 2, 3, 4, 5 and 6.
-- Run the suite once without the constraint to see them fail -- a guard that
-- has never been observed rejecting a row is an assumption, not a gate.
-- =============================================================================

begin;

-- ---------------------------------------------------------------------------
-- Fixtures. Dates are computed from a SINGLE clock reading, never literals:
-- a date literal in a fixture is a time bomb, and one has already blocked a
-- production deploy here overnight. One reading, so there is no 1ms race.
-- ---------------------------------------------------------------------------
create temporary table _t_clock as select current_date as today;

create temporary table _t_results (
  n        int,
  name     text,
  expected text,
  actual   text,
  passed   boolean
);

-- A BYPASSRLS role, which is what `service_role` is. Assertions 3 and 4 run as
-- this role to prove the constraint is not an RLS artifact.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = '_t_bypassrls_writer') then
    create role _t_bypassrls_writer bypassrls;
  end if;
end $$;

grant usage on schema public to _t_bypassrls_writer;
grant select, insert, update, delete on public.price_history_cache to _t_bypassrls_writer;
-- The role reads the shared clock fixture inside assertions 3 and 4. Without
-- this it fails with "permission denied for table _t_clock", which looks like
-- the constraint firing and is not.
grant select on _t_clock to _t_bypassrls_writer;

-- ---------------------------------------------------------------------------
-- 1. THE PRODUCT MUST KEEP WORKING.
--    An authorized Yahoo write succeeds. This is `yahoo-chart-proxy`'s write
--    on every successful fetch; if this fails, charts stop caching.
-- ---------------------------------------------------------------------------
do $$
declare ok boolean := false;
begin
  begin
    insert into public.price_history_cache (symbol, date, close, source)
    select '_T_ALLOW', (select today from _t_clock), 100.00, 'yahoo_chart_v8_edge';
    ok := true;
  exception when check_violation then ok := false;
  end;
  insert into _t_results values (
    1, 'authorized yahoo_chart_v8_edge INSERT succeeds',
    'inserted', case when ok then 'inserted' else 'REJECTED' end, ok);
end $$;

-- ---------------------------------------------------------------------------
-- 2. THE LEAK, ATTEMPTED DIRECTLY.
--    An EODHD-sourced row must be refused.
-- ---------------------------------------------------------------------------
do $$
declare rejected boolean := false;
begin
  begin
    insert into public.price_history_cache (symbol, date, close, source)
    select '_T_EODHD', (select today from _t_clock), 101.00, 'eodhd_eod';
  exception when check_violation then rejected := true;
  end;
  insert into _t_results values (
    2, 'eodhd_eod INSERT is refused',
    'rejected', case when rejected then 'rejected' else 'ACCEPTED -- LEAK' end,
    rejected);
end $$;

-- ---------------------------------------------------------------------------
-- 3. THE SAME WRITE AS A BYPASSRLS ROLE.
--    This is the assertion that justifies the whole design choice. If a
--    policy had been used instead of a constraint, this would succeed.
-- ---------------------------------------------------------------------------
do $$
declare rejected boolean := false;
begin
  set local role _t_bypassrls_writer;
  begin
    insert into public.price_history_cache (symbol, date, close, source)
    select '_T_EODHD_SR', (select today from _t_clock), 102.00, 'eodhd_eod';
  exception when check_violation then rejected := true;
  end;
  reset role;
  insert into _t_results values (
    3, 'eodhd_eod INSERT is refused even for a BYPASSRLS role',
    'rejected', case when rejected then 'rejected' else 'ACCEPTED -- LEAK' end,
    rejected);
end $$;

-- ---------------------------------------------------------------------------
-- 4. LAUNDERING AN AUTHORIZED ROW INTO A FORBIDDEN ONE.
--    A constraint that only fires on INSERT would let a writer insert as
--    yahoo and then UPDATE the source. CHECK fires on UPDATE too; prove it,
--    as the BYPASSRLS role.
-- ---------------------------------------------------------------------------
do $$
declare rejected boolean := false;
begin
  set local role _t_bypassrls_writer;
  begin
    update public.price_history_cache
       set source = 'eodhd_eod'
     where symbol = '_T_ALLOW';
  exception when check_violation then rejected := true;
  end;
  reset role;
  insert into _t_results values (
    4, 'UPDATE relabelling an existing row to eodhd is refused',
    'rejected', case when rejected then 'rejected' else 'ACCEPTED -- LEAK' end,
    rejected);
end $$;

-- ---------------------------------------------------------------------------
-- 5. AN UNLABELLED ROW.
--    NULL source cannot be shown to be authorized, so it fails closed rather
--    than slipping through the LIKE, which would evaluate to NULL and admit.
-- ---------------------------------------------------------------------------
do $$
declare rejected boolean := false;
begin
  begin
    insert into public.price_history_cache (symbol, date, close, source)
    select '_T_NULLSRC', (select today from _t_clock), 103.00, null;
  exception when check_violation or not_null_violation then rejected := true;
  end;
  insert into _t_results values (
    5, 'NULL source INSERT is refused (fails closed)',
    'rejected', case when rejected then 'rejected' else 'ACCEPTED -- LEAK' end,
    rejected);
end $$;

-- ---------------------------------------------------------------------------
-- 6. A NEAR MISS.
--    Proves the match is a genuine prefix test and not a substring one. A
--    source that merely CONTAINS "yahoo" must not be admitted, or any
--    provider could launder itself in by naming itself "eodhd_via_yahoo".
-- ---------------------------------------------------------------------------
do $$
declare rejected boolean := false;
begin
  begin
    insert into public.price_history_cache (symbol, date, close, source)
    select '_T_NEARMISS', (select today from _t_clock), 104.00, 'eodhd_via_yahoo';
  exception when check_violation then rejected := true;
  end;
  insert into _t_results values (
    6, 'a source merely CONTAINING yahoo is refused',
    'rejected', case when rejected then 'rejected' else 'ACCEPTED -- LEAK' end,
    rejected);
end $$;

-- ---------------------------------------------------------------------------
-- 7. THE OTHER AUTHORIZED TAGS STILL WORK.
--    Three Yahoo source tags exist in production. All three must remain
--    writable, or a historical writer breaks.
-- ---------------------------------------------------------------------------
do $$
declare ok_count int := 0;
begin
  begin
    insert into public.price_history_cache (symbol, date, close, source)
    select '_T_TAG1', (select today from _t_clock), 105.00, 'yahoo_chart_v8';
    ok_count := ok_count + 1;
  exception when check_violation then null;
  end;
  begin
    insert into public.price_history_cache (symbol, date, close, source)
    select '_T_TAG2', (select today from _t_clock), 106.00, 'yahoo_finance';
    ok_count := ok_count + 1;
  exception when check_violation then null;
  end;
  insert into _t_results values (
    7, 'all existing yahoo source tags remain writable',
    '2 inserted', ok_count || ' inserted', ok_count = 2);
end $$;

-- ---------------------------------------------------------------------------
-- Report
-- ---------------------------------------------------------------------------
select n,
       case when passed then 'PASS' else 'FAIL' end as result,
       name,
       'expected=' || expected || ' actual=' || actual as detail
from _t_results
order by n;

select count(*) filter (where passed)       as passed,
       count(*) filter (where not passed)   as failed,
       case when count(*) filter (where not passed) = 0
            then 'SUITE PASSED' else 'SUITE FAILED' end as verdict
from _t_results;

rollback;
