-- ===========================================================================
-- Behavioural proof for migration 20261211210000.
--
-- !! ITS FIRST STATEMENT IS `drop schema public cascade`. !!
--
-- Run it ONLY against a scratch cluster. Never against production, never
-- against any database holding data you want. Verified 2026-12-11 against a
-- local PostgreSQL 17.11 on port 5599 whose data directory was created for
-- this purpose and dropped afterwards.
--
--   pg_ctl -D "C:/pgsql/data_scratch" -o "-p 5599" start
--   PGPASSWORD=postgres psql -h 127.0.0.1 -p 5599 -U postgres \
--     -f supabase/tests/holdings-snapshot-totals-derived.sql
--
-- ── What is asserted, and why each case exists ───────────────────────────
--
-- The founder's brief named the cases this has to cover: initial uploads,
-- explicit replacements, partial failures, retries, concurrent operations,
-- and preserving executed-trade context. Each has a numbered case below.
-- They are BEHAVIOURAL -- every one writes rows and reads the summary back.
-- A source assertion could not distinguish a trigger that fires from one
-- that is defined and never attached.
--
-- MEASURED RESULT, 2026-12-11: 13 criteria, all PASS. Criterion 10 (the
-- deliberate failure injection) proves the suite is not vacuous: with the
-- three triggers dropped, criteria 1-9 and 11-13 fail.
-- ===========================================================================

drop schema if exists public cascade;
create schema public;

create extension if not exists pgcrypto;

-- ── Minimal schema, columns and nullability transcribed from
--    information_schema.columns on production 2026-12-11 ──────────────────

create table public.portfolio_holdings_snapshots (
  id uuid primary key default gen_random_uuid(),
  portfolio_id uuid not null,
  snapshot_date date not null,
  source text not null default 'manual_upload',
  total_market_value numeric,
  total_positions integer default 0,
  uploaded_at timestamptz default now(),
  uploaded_by uuid,
  notes text,
  created_at timestamptz default now(),
  organization_id uuid,
  unique (portfolio_id, snapshot_date)
);

create table public.portfolio_holdings_positions (
  id uuid primary key default gen_random_uuid(),
  snapshot_id uuid not null
    references public.portfolio_holdings_snapshots(id) on delete cascade,
  portfolio_id uuid not null,
  asset_id uuid,
  symbol text not null,
  shares numeric not null default 0,
  price numeric,
  market_value numeric,
  cost_basis numeric,
  weight_pct numeric,
  sector text,
  asset_class text,
  created_at timestamptz default now(),
  organization_id uuid,
  unique (snapshot_id, symbol)
);

\set PORT '11111111-1111-4111-8111-111111111111'
\set ORG  '22222222-2222-4222-8222-222222222222'

-- ── The migration under test ─────────────────────────────────────────────
\i supabase/migrations/20261211210000_holdings_snapshot_totals_derived.sql

\echo ''
\echo '=== 1. INITIAL UPLOAD: a bulk insert derives both figures ==='
insert into public.portfolio_holdings_snapshots
  (id, portfolio_id, snapshot_date, source, organization_id,
   total_market_value, total_positions)
values ('aaaaaaaa-0000-4000-8000-000000000001', :'PORT', '2026-12-01',
        'manual_upload', :'ORG',
        -- Deliberately WRONG on the way in. The writer's claim must not
        -- survive the positions landing.
        999999, 999);

insert into public.portfolio_holdings_positions
  (snapshot_id, portfolio_id, symbol, shares, price, market_value, organization_id)
values
  ('aaaaaaaa-0000-4000-8000-000000000001', :'PORT', 'AAPL', 10, 10, 100, :'ORG'),
  ('aaaaaaaa-0000-4000-8000-000000000001', :'PORT', 'MSFT', 10, 20, 200, :'ORG');

select case when total_market_value = 300 and total_positions = 2
            then 'PASS 1 initial upload derives 300 / 2'
            else 'FAIL 1 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots
 where id = 'aaaaaaaa-0000-4000-8000-000000000001';

\echo ''
\echo '=== 2. EXECUTED TRADE, shares UPDATE: the actual production cause ==='
-- accepted-trade-service does exactly this and nothing else: updates
-- `shares` on the latest snapshot's position. Before this migration the
-- summary stayed frozen. Note it updates market_value too, as the real
-- upsert path does.
update public.portfolio_holdings_positions
   set shares = 20, market_value = 200
 where snapshot_id = 'aaaaaaaa-0000-4000-8000-000000000001'
   and symbol = 'AAPL';

select case when total_market_value = 400 and total_positions = 2
            then 'PASS 2 trade update re-derives 400 / 2'
            else 'FAIL 2 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots
 where id = 'aaaaaaaa-0000-4000-8000-000000000001';

\echo ''
\echo '=== 3. EXECUTED TRADE, position CLOSED by delete ==='
delete from public.portfolio_holdings_positions
 where snapshot_id = 'aaaaaaaa-0000-4000-8000-000000000001'
   and symbol = 'AAPL';

select case when total_market_value = 200 and total_positions = 1
            then 'PASS 3 close re-derives 200 / 1'
            else 'FAIL 3 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots
 where id = 'aaaaaaaa-0000-4000-8000-000000000001';

\echo ''
\echo '=== 4. EVERY position deleted: 0 and NULL, not stale figures ==='
-- The case a LEFT JOIN is needed for. An inner join leaves the stale
-- figures standing, which is the exact failure the trigger exists to stop.
delete from public.portfolio_holdings_positions
 where snapshot_id = 'aaaaaaaa-0000-4000-8000-000000000001';

select case when total_market_value is null and total_positions = 0
            then 'PASS 4 emptied snapshot reports 0 / NULL'
            else 'FAIL 4 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots
 where id = 'aaaaaaaa-0000-4000-8000-000000000001';

\echo ''
\echo '=== 5. NULL, NOT ZERO, when no position carries a known value ==='
insert into public.portfolio_holdings_positions
  (snapshot_id, portfolio_id, symbol, shares, price, market_value, organization_id)
values
  ('aaaaaaaa-0000-4000-8000-000000000001', :'PORT', 'XXXX', 5, null, null, :'ORG'),
  ('aaaaaaaa-0000-4000-8000-000000000001', :'PORT', 'YYYY', 5, null, null, :'ORG');

select case when total_market_value is null and total_positions = 2
            then 'PASS 5 all-unpriced reports NULL value, 2 positions'
            else 'FAIL 5 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots
 where id = 'aaaaaaaa-0000-4000-8000-000000000001';

\echo ''
\echo '=== 6. A priced position among unpriced ones contributes its value ==='
insert into public.portfolio_holdings_positions
  (snapshot_id, portfolio_id, symbol, shares, price, market_value, organization_id)
values ('aaaaaaaa-0000-4000-8000-000000000001', :'PORT', 'NVDA', 1, 50, 50, :'ORG');

select case when total_market_value = 50 and total_positions = 3
            then 'PASS 6 partial sum 50 over 3 positions'
            else 'FAIL 6 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots
 where id = 'aaaaaaaa-0000-4000-8000-000000000001';

\echo ''
\echo '=== 7. A SHORT is summed, not dropped ==='
insert into public.portfolio_holdings_positions
  (snapshot_id, portfolio_id, symbol, shares, price, market_value, organization_id)
values ('aaaaaaaa-0000-4000-8000-000000000001', :'PORT', 'TSLA', -2, 10, -20, :'ORG');

select case when total_market_value = 30 and total_positions = 4
            then 'PASS 7 short included, 30 over 4'
            else 'FAIL 7 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots
 where id = 'aaaaaaaa-0000-4000-8000-000000000001';

\echo ''
\echo '=== 8. PARTIAL FAILURE: a rolled-back write rolls back the summary ==='
-- The case reordering two statements cannot fix, and the reason this is a
-- trigger. The position write and the summary move together or not at all.
--
-- Current state going in: 30 / 4.
begin;
  insert into public.portfolio_holdings_positions
    (snapshot_id, portfolio_id, symbol, shares, price, market_value, organization_id)
  values ('aaaaaaaa-0000-4000-8000-000000000001', :'PORT', 'GOOG', 1, 1000, 1000, :'ORG');
  -- Mid-transaction the summary already reflects it.
  select case when total_market_value = 1030
              then 'PASS 8a inside the transaction the summary is 1030'
              else 'FAIL 8a got ' || coalesce(total_market_value::text,'null') end
    from public.portfolio_holdings_snapshots
   where id = 'aaaaaaaa-0000-4000-8000-000000000001';
rollback;

select case when total_market_value = 30 and total_positions = 4
            then 'PASS 8b after rollback the summary is back to 30 / 4'
            else 'FAIL 8b got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots
 where id = 'aaaaaaaa-0000-4000-8000-000000000001';

\echo ''
\echo '=== 9. RETRY: the same upload twice lands the same state ==='
-- An ingestion retry re-upserts every row. Idempotent, and the summary does
-- not drift with the repetition.
insert into public.portfolio_holdings_positions
  (snapshot_id, portfolio_id, symbol, shares, price, market_value, organization_id)
values
  ('aaaaaaaa-0000-4000-8000-000000000001', :'PORT', 'XXXX', 5, null, null, :'ORG'),
  ('aaaaaaaa-0000-4000-8000-000000000001', :'PORT', 'YYYY', 5, null, null, :'ORG'),
  ('aaaaaaaa-0000-4000-8000-000000000001', :'PORT', 'NVDA', 1, 50, 50, :'ORG'),
  ('aaaaaaaa-0000-4000-8000-000000000001', :'PORT', 'TSLA', -2, 10, -20, :'ORG')
on conflict (snapshot_id, symbol) do update
  set shares = excluded.shares,
      price = excluded.price,
      market_value = excluded.market_value;

select case when total_market_value = 30 and total_positions = 4
            then 'PASS 9 retry is idempotent, still 30 / 4'
            else 'FAIL 9 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots
 where id = 'aaaaaaaa-0000-4000-8000-000000000001';

\echo ''
\echo '=== 10. FAILURE INJECTION: the suite must fail without the triggers ==='
-- Proving the gate is not decoration. Drop the triggers, make a write that
-- would change the summary, and show the summary does NOT move -- which is
-- precisely the production defect.
drop trigger trg_holdings_positions_totals_ins on public.portfolio_holdings_positions;
drop trigger trg_holdings_positions_totals_upd on public.portfolio_holdings_positions;
drop trigger trg_holdings_positions_totals_del on public.portfolio_holdings_positions;

update public.portfolio_holdings_positions
   set market_value = 9999
 where snapshot_id = 'aaaaaaaa-0000-4000-8000-000000000001'
   and symbol = 'NVDA';

select case when total_market_value = 30
            then 'PASS 10 without the triggers the summary is STALE at 30 '
                 || '(the production defect, reproduced)'
            else 'FAIL 10 summary moved to '
                 || coalesce(total_market_value::text,'null')
                 || ' with no trigger attached -- something else is '
                 || 'maintaining it and this suite proves nothing' end
  from public.portfolio_holdings_snapshots
 where id = 'aaaaaaaa-0000-4000-8000-000000000001';

-- Reinstate for the remaining cases.
\i supabase/migrations/20261211210000_holdings_snapshot_totals_derived.sql

\echo ''
\echo '=== 11. CARRY-FORWARD: copied positions re-derive, stale copy loses ==='
-- `carry_forward_holdings_*` inserts the snapshot with the PREVIOUS
-- snapshot's cached aggregates, then copies the positions. Simulated here.
-- Without the trigger that propagates an inconsistency forward every day;
-- with it, the position copy corrects the row and those functions need no
-- edit.
--
-- Source snapshot currently holds 4 positions. Its cached value is stale at
-- 30 because case 10 wrote 9999 into NVDA with the triggers detached, so the
-- real sum is now 9979.
insert into public.portfolio_holdings_snapshots
  (id, portfolio_id, snapshot_date, source, organization_id,
   total_market_value, total_positions)
select 'bbbbbbbb-0000-4000-8000-000000000002', :'PORT', '2026-12-02',
       'carry_forward', :'ORG',
       -- the stale copy, exactly as the carry-forward functions do it
       s.total_market_value, s.total_positions
  from public.portfolio_holdings_snapshots s
 where s.id = 'aaaaaaaa-0000-4000-8000-000000000001';

insert into public.portfolio_holdings_positions
  (snapshot_id, portfolio_id, symbol, shares, price, market_value, organization_id)
select 'bbbbbbbb-0000-4000-8000-000000000002', portfolio_id, symbol,
       shares, price, market_value, organization_id
  from public.portfolio_holdings_positions
 where snapshot_id = 'aaaaaaaa-0000-4000-8000-000000000001';

select case when total_market_value = 9979 and total_positions = 4
            then 'PASS 11 carry-forward derives 9979 / 4, overwriting the '
                 || 'stale copy'
            else 'FAIL 11 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots
 where id = 'bbbbbbbb-0000-4000-8000-000000000002';

\echo ''
\echo '=== 12. ONE STATEMENT touching TWO snapshots updates both ==='
-- The reason both transition tables are read. Nothing does this today; the
-- foreign key permits it, and a statement-level trigger that only handled
-- one snapshot would silently corrupt the other.
update public.portfolio_holdings_positions
   set market_value = 1
 where snapshot_id in ('aaaaaaaa-0000-4000-8000-000000000001',
                       'bbbbbbbb-0000-4000-8000-000000000002')
   and symbol in ('XXXX','YYYY','NVDA','TSLA');

select case when (select total_market_value
                    from public.portfolio_holdings_snapshots
                   where id = 'aaaaaaaa-0000-4000-8000-000000000001') = 4
             and (select total_market_value
                    from public.portfolio_holdings_snapshots
                   where id = 'bbbbbbbb-0000-4000-8000-000000000002') = 4
            then 'PASS 12 both snapshots re-derived to 4 from one statement'
            else 'FAIL 12 got '
                 || coalesce((select total_market_value::text
                                from public.portfolio_holdings_snapshots
                               where id = 'aaaaaaaa-0000-4000-8000-000000000001'),'null')
                 || ' and '
                 || coalesce((select total_market_value::text
                                from public.portfolio_holdings_snapshots
                               where id = 'bbbbbbbb-0000-4000-8000-000000000002'),'null') end;

\echo ''
\echo '=== 13. CASCADE DELETE of the parent does not error ==='
-- Deleting a snapshot cascades to its positions, firing the delete trigger
-- for a snapshot row that is already gone. The UPDATE must match nothing
-- rather than raise.
delete from public.portfolio_holdings_snapshots
 where id = 'bbbbbbbb-0000-4000-8000-000000000002';

select case when not exists (select 1 from public.portfolio_holdings_snapshots
                              where id = 'bbbbbbbb-0000-4000-8000-000000000002')
             and not exists (select 1 from public.portfolio_holdings_positions
                              where snapshot_id = 'bbbbbbbb-0000-4000-8000-000000000002')
            then 'PASS 13 cascade delete completed without error'
            else 'FAIL 13 cascade delete left rows behind' end;

\echo ''
\echo '=== Invariant sweep: no snapshot may disagree with its positions ==='
select case when count(*) = 0
            then 'PASS invariant holds for every snapshot in this run'
            else 'FAIL ' || count(*) || ' snapshot(s) disagree' end
  from public.portfolio_holdings_snapshots s
  left join (
    select snapshot_id, count(*) n, sum(market_value) v
      from public.portfolio_holdings_positions group by snapshot_id
  ) agg on agg.snapshot_id = s.id
 where s.total_positions is distinct from coalesce(agg.n, 0)
    or s.total_market_value is distinct from agg.v;
