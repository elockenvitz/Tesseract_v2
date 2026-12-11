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

-- ===========================================================================
-- EXTENDED CRITERIA, added 2026-12-11 after the snapshot-side trigger.
--
-- These cover what the brief named and the first fourteen did not: the
-- orphan snapshot, a manual claim, bulk replacement, a true cross-snapshot
-- move, an empty portfolio, permissions under RLS, concurrency, performance
-- and financial basis.
--
-- MEASURED: E1-E12 all PASS. E9 is a NEGATIVE result, recorded deliberately.
-- ===========================================================================

drop schema if exists public cascade;
create schema public;
create extension if not exists pgcrypto;

-- Full column list this time. The first version of E11 omitted `cost_basis`,
-- so the UPDATE that was supposed to move it errored and the assertion passed
-- on a no-op -- a vacuous pass inside a suite written to prove non-vacuity.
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

\i supabase/migrations/20261211210000_holdings_snapshot_totals_derived.sql

\echo ''
\echo '=== E1. ORPHAN SNAPSHOT: the writer claim is discarded on insert ==='
-- The hole. An upload is two PostgREST requests, so request 1 commits the
-- snapshot alone. With only the position triggers this reported
-- "250000000 / 149 with ZERO positions".
insert into public.portfolio_holdings_snapshots
  (id, portfolio_id, snapshot_date, total_market_value, total_positions, organization_id)
values ('aaaaaaaa-0000-4000-8000-00000000000a', '11111111-1111-4111-8111-111111111111',
        '2026-12-01', 250000000, 149, '22222222-2222-4222-8222-222222222222');
select case when total_positions = 0 and total_market_value is null
            then 'PASS E1 orphan reports 0 / NULL; the claim was discarded'
            else 'FAIL E1 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots where id = 'aaaaaaaa-0000-4000-8000-00000000000a';

\echo ''
\echo '=== E2. The positions land and the summary follows ==='
insert into public.portfolio_holdings_positions
  (snapshot_id, portfolio_id, symbol, shares, price, market_value, organization_id)
values ('aaaaaaaa-0000-4000-8000-00000000000a', '11111111-1111-4111-8111-111111111111',
        'AAPL', 10, 10, 100, '22222222-2222-4222-8222-222222222222'),
       ('aaaaaaaa-0000-4000-8000-00000000000a', '11111111-1111-4111-8111-111111111111',
        'MSFT', 10, 20, 200, '22222222-2222-4222-8222-222222222222');
select case when total_positions = 2 and total_market_value = 300
            then 'PASS E2 summary follows the positions to 300 / 2'
            else 'FAIL E2 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots where id = 'aaaaaaaa-0000-4000-8000-00000000000a';

\echo ''
\echo '=== E3. A MANUAL claim on an existing snapshot is overridden ==='
-- Consequence worth knowing: repairing these columns by hand is no longer
-- possible without detaching the trigger. That is the single-owner rule
-- working, and it is why the 14 production rows are left to correct
-- themselves on their next position change rather than being rewritten.
update public.portfolio_holdings_snapshots
   set total_market_value = 999999, total_positions = 999
 where id = 'aaaaaaaa-0000-4000-8000-00000000000a';
select case when total_positions = 2 and total_market_value = 300
            then 'PASS E3 manual claim overridden, still 300 / 2'
            else 'FAIL E3 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots where id = 'aaaaaaaa-0000-4000-8000-00000000000a';

\echo ''
\echo '=== E4. An UNRELATED update recomputes rather than corrupts ==='
update public.portfolio_holdings_snapshots set notes = 'edited'
 where id = 'aaaaaaaa-0000-4000-8000-00000000000a';
select case when total_positions = 2 and total_market_value = 300 and notes = 'edited'
            then 'PASS E4 notes kept, summary still 300 / 2'
            else 'FAIL E4 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots where id = 'aaaaaaaa-0000-4000-8000-00000000000a';

\echo ''
\echo '=== E5. BULK REPLACEMENT: upsert 100, prune 50, one net result ==='
insert into public.portfolio_holdings_snapshots
  (id, portfolio_id, snapshot_date, organization_id)
values ('bbbbbbbb-0000-4000-8000-00000000000b', '33333333-3333-4333-8333-333333333333',
        '2026-12-01', '22222222-2222-4222-8222-222222222222');
insert into public.portfolio_holdings_positions
  (snapshot_id, portfolio_id, symbol, shares, price, market_value, organization_id)
select 'bbbbbbbb-0000-4000-8000-00000000000b', '33333333-3333-4333-8333-333333333333',
       'SYM' || g, 1, g, g, '22222222-2222-4222-8222-222222222222'
  from generate_series(1, 100) g;
insert into public.portfolio_holdings_positions
  (snapshot_id, portfolio_id, symbol, shares, price, market_value, organization_id)
select 'bbbbbbbb-0000-4000-8000-00000000000b', '33333333-3333-4333-8333-333333333333',
       'SYM' || g, 1, 1, 1, '22222222-2222-4222-8222-222222222222'
  from generate_series(51, 150) g
on conflict (snapshot_id, symbol) do update
  set price = excluded.price, market_value = excluded.market_value;
delete from public.portfolio_holdings_positions
 where snapshot_id = 'bbbbbbbb-0000-4000-8000-00000000000b'
   and symbol in (select 'SYM' || g from generate_series(1, 50) g);
select case when total_positions = 100 and total_market_value = 100
            then 'PASS E5 bulk replacement nets 100 / 100'
            else 'FAIL E5 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots where id = 'bbbbbbbb-0000-4000-8000-00000000000b';

\echo ''
\echo '=== E6. A TRUE MOVE between snapshots updates BOTH ==='
-- Nothing does this today; the foreign key permits it, and a trigger reading
-- only the NEW transition table would silently corrupt the source snapshot.
update public.portfolio_holdings_positions
   set snapshot_id = 'aaaaaaaa-0000-4000-8000-00000000000a',
       portfolio_id = '11111111-1111-4111-8111-111111111111',
       symbol = 'MOVED'
 where snapshot_id = 'bbbbbbbb-0000-4000-8000-00000000000b'
   and symbol = 'SYM51';
select case when (select total_positions from public.portfolio_holdings_snapshots
                   where id = 'aaaaaaaa-0000-4000-8000-00000000000a') = 3
             and (select total_positions from public.portfolio_holdings_snapshots
                   where id = 'bbbbbbbb-0000-4000-8000-00000000000b') = 99
            then 'PASS E6 both snapshots updated by the move: 3 and 99'
            else 'FAIL E6 got '
                 || (select total_positions from public.portfolio_holdings_snapshots
                      where id = 'aaaaaaaa-0000-4000-8000-00000000000a')::text
                 || ' and '
                 || (select total_positions from public.portfolio_holdings_snapshots
                      where id = 'bbbbbbbb-0000-4000-8000-00000000000b')::text end;

\echo ''
\echo '=== E7. EMPTY PORTFOLIO: a snapshot that never had positions ==='
insert into public.portfolio_holdings_snapshots
  (id, portfolio_id, snapshot_date, organization_id)
values ('cccccccc-0000-4000-8000-00000000000c', '44444444-4444-4444-8444-444444444444',
        '2026-12-01', '22222222-2222-4222-8222-222222222222');
select case when total_positions = 0 and total_market_value is null
            then 'PASS E7 empty portfolio reports 0 / NULL'
            else 'FAIL E7 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots where id = 'cccccccc-0000-4000-8000-00000000000c';

\echo ''
\echo '=== E8. PERMISSIONS: a plain member maintains the summary under RLS ==='
-- The question SECURITY INVOKER raises. The trigger UPDATEs the snapshot as
-- whoever wrote the position; if the snapshots UPDATE policy were narrower
-- than the positions policies, that UPDATE would match nothing and the
-- summary would go stale WITHOUT an error.
--
-- Production's policies, read from pg_policies on 2026-12-11, are symmetric:
-- both tables scope SELECT/INSERT/UPDATE to
-- `organization_id = current_org_id() OR is_platform_admin()`, and DELETE on
-- both additionally requires an active org admin. So a legitimate position
-- writer can always maintain the summary. Proven rather than read:
alter table public.portfolio_holdings_snapshots enable row level security;
alter table public.portfolio_holdings_positions enable row level security;

create function public.current_org_id() returns uuid language sql stable
  as $$ select nullif(current_setting('app.org', true), '')::uuid $$;

create policy s_sel on public.portfolio_holdings_snapshots for select
  to pg_monitor using (organization_id = public.current_org_id());
create policy s_ins on public.portfolio_holdings_snapshots for insert
  to pg_monitor with check (organization_id = public.current_org_id());
create policy s_upd on public.portfolio_holdings_snapshots for update
  to pg_monitor using (organization_id = public.current_org_id());
create policy p_sel on public.portfolio_holdings_positions for select
  to pg_monitor using (organization_id = public.current_org_id());
create policy p_ins on public.portfolio_holdings_positions for insert
  to pg_monitor with check (organization_id = public.current_org_id());
create policy p_upd on public.portfolio_holdings_positions for update
  to pg_monitor using (organization_id = public.current_org_id());

/*
 * `drop schema public cascade` does NOT drop a role -- roles are
 * cluster-scoped. A second run of this suite in the same cluster hit
 *
 *     ERROR:  role "member_a" already exists
 *
 * and E8 then passed only because the role had survived the previous run,
 * with grants that may or may not have been reapplied. A criterion that
 * passes because of a leftover is not measuring anything. Found by running
 * the suite twice, which is the only way to find it.
 *
 * `reassign owned` before `drop owned`: the role may own nothing yet still
 * hold privileges, and both are needed before the drop succeeds.
 */
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'member_a') then
    execute 'reassign owned by member_a to postgres';
    execute 'drop owned by member_a';
    execute 'drop role member_a';
  end if;
end
$$;

create role member_a login password 'scratch_only' in role pg_monitor;
grant usage on schema public to member_a;
grant select, insert, update, delete on all tables in schema public to member_a;
grant execute on function public.current_org_id() to member_a;

set role member_a;
set app.org = '22222222-2222-4222-8222-222222222222';
insert into public.portfolio_holdings_positions
  (snapshot_id, portfolio_id, symbol, shares, price, market_value, organization_id)
values ('cccccccc-0000-4000-8000-00000000000c', '44444444-4444-4444-8444-444444444444',
        'RLSOK', 1, 42, 42, '22222222-2222-4222-8222-222222222222');
reset role;

select case when total_positions = 1 and total_market_value = 42
            then 'PASS E8 a plain member maintained the summary under RLS'
            else 'FAIL E8 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null')
                 || ' -- the trigger UPDATE was filtered by RLS' end
  from public.portfolio_holdings_snapshots where id = 'cccccccc-0000-4000-8000-00000000000c';

\echo ''
\echo '=== E9. NEGATIVE: a NARROWER snapshot policy breaks it SILENTLY ==='
-- Recorded because it is the one way this design can fail quietly, and the
-- next person changing a holdings policy needs to know. NOT a defect in this
-- migration: production is symmetric today (E8). If that ever changes, the
-- summary goes stale with no error anywhere.
drop policy s_upd on public.portfolio_holdings_snapshots;
create policy s_upd on public.portfolio_holdings_snapshots for update
  to pg_monitor using (false);

set role member_a;
set app.org = '22222222-2222-4222-8222-222222222222';
insert into public.portfolio_holdings_positions
  (snapshot_id, portfolio_id, symbol, shares, price, market_value, organization_id)
values ('cccccccc-0000-4000-8000-00000000000c', '44444444-4444-4444-8444-444444444444',
        'RLSBAD', 1, 58, 58, '22222222-2222-4222-8222-222222222222');
reset role;

select case when total_positions = 1 and total_market_value = 42
            then 'PASS E9 CONFIRMED NEGATIVE: a false UPDATE policy left the '
                 || 'summary stale at 42 and raised no error. Documented, not '
                 || 'fixed -- production policies are symmetric (E8).'
            else 'FAIL E9 unexpected ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots where id = 'cccccccc-0000-4000-8000-00000000000c';

-- Restore, and repair the row E9 deliberately broke, so the closing sweep
-- measures the invariant rather than this test's own leftovers.
drop policy s_upd on public.portfolio_holdings_snapshots;
create policy s_upd on public.portfolio_holdings_snapshots for update
  to pg_monitor using (organization_id = public.current_org_id());
update public.portfolio_holdings_snapshots set notes = notes
 where id = 'cccccccc-0000-4000-8000-00000000000c';

\echo ''
\echo '=== E10. PERFORMANCE: a 1000-row bulk insert ==='
-- Statement level, so this is two aggregations total rather than 1000.
-- Measured at 16.681 ms on the scratch cluster, 2026-12-11.
insert into public.portfolio_holdings_snapshots
  (id, portfolio_id, snapshot_date, organization_id)
values ('dddddddd-0000-4000-8000-00000000000d', '55555555-5555-4555-8555-555555555555',
        '2026-12-01', '22222222-2222-4222-8222-222222222222');
\timing on
insert into public.portfolio_holdings_positions
  (snapshot_id, portfolio_id, symbol, shares, price, market_value, cost_basis, organization_id)
select 'dddddddd-0000-4000-8000-00000000000d', '55555555-5555-4555-8555-555555555555',
       'P' || g, 1, 1, 1, 1, '22222222-2222-4222-8222-222222222222'
  from generate_series(1, 1000) g;
\timing off
select case when total_positions = 1000 and total_market_value = 1000
            then 'PASS E10 1000-row insert derived 1000 / 1000'
            else 'FAIL E10 got ' || coalesce(total_market_value::text,'null')
                 || ' / ' || coalesce(total_positions::text,'null') end
  from public.portfolio_holdings_snapshots where id = 'dddddddd-0000-4000-8000-00000000000d';

\echo ''
\echo '=== E11. FINANCIAL BASIS: market_value only, never price or cost_basis ==='
-- `holdings.price` is COST in this schema and these rows carry both `price`
-- and `cost_basis`. Summing either instead of `market_value` is the recorded
-- cross-surface valuation defect, so the basis is asserted, not assumed.
update public.portfolio_holdings_positions
   set price = 7, cost_basis = 9
 where snapshot_id = 'dddddddd-0000-4000-8000-00000000000d';
select case when total_market_value = 1000
            then 'PASS E11 price->7 and cost_basis->9 moved nothing: the '
                 || 'summary sums market_value ALONE'
            else 'FAIL E11 summary moved to '
                 || coalesce(total_market_value::text,'null')
                 || ' -- it is picking up price or cost_basis' end
  from public.portfolio_holdings_snapshots where id = 'dddddddd-0000-4000-8000-00000000000d';

\echo ''
\echo '=== E11b. ...and that is not vacuous: market_value DOES move it ==='
update public.portfolio_holdings_positions set market_value = 3
 where snapshot_id = 'dddddddd-0000-4000-8000-00000000000d';
select case when total_market_value = 3000
            then 'PASS E11b market_value->3 moved the summary to 3000'
            else 'FAIL E11b got ' || coalesce(total_market_value::text,'null') end
  from public.portfolio_holdings_snapshots where id = 'dddddddd-0000-4000-8000-00000000000d';

\echo ''
\echo '=== Extended invariant sweep ==='
select case when count(*) = 0
            then 'PASS extended invariant holds for every snapshot'
            else 'FAIL ' || count(*) || ' snapshot(s) disagree' end
  from public.portfolio_holdings_snapshots s
  left join (
    select snapshot_id, count(*) n, sum(market_value) v
      from public.portfolio_holdings_positions group by snapshot_id
  ) agg on agg.snapshot_id = s.id
 where s.total_positions is distinct from coalesce(agg.n, 0)
    or s.total_market_value is distinct from agg.v;

-- E12 (two concurrent sessions writing positions to one snapshot) cannot be
-- expressed in a single psql script: it needs two connections interleaved.
-- Run separately, 2026-12-11, two psql sessions against this cluster with
-- session 1 holding its transaction open for 4 seconds:
--
--     PASS E12 concurrent inserts from two sessions: 300 / 2, no lost update
--
-- Session 2 blocked on the row lock the trigger's UPDATE takes on the
-- snapshot, then recomputed after session 1 committed. The command is in the
-- PR for 20261211210000.
