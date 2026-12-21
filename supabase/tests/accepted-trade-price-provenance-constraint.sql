-- =============================================================================
-- accepted_trades price provenance — CONSTRAINT BEHAVIOUR test
--
-- ── PARTLY SUPERSEDED, 2026-12-20 ───────────────────────────────────────────
--
-- 20261220150000_price_provenance_guards_writes_not_annotations.sql REPLACES
-- the CHECK constraint this file tests with a BEFORE INSERT OR UPDATE trigger.
-- After that migration, CRITERION 2 (the constraint exists and is NOT VALID)
-- and CRITERION 9 (VALIDATE must fail) no longer describe the shipped
-- mechanism -- there is no constraint left to inspect or validate. Every
-- BEHAVIOURAL criterion in this file still holds, because the trigger enforces
-- the same predicate.
--
-- Why it was replaced: a CHECK is re-evaluated on every UPDATE, against the
-- whole row, so it made any historical trade with a positive price, a position
-- move and no provenance READ-ONLY -- blocking the annotation and revert that
-- the execution containment release deliberately preserved. On production that
-- is 52 of 56 trades.
--
-- The trigger's behaviour, including that it still refuses a price written
-- onto such a row, is proved by:
--   supabase/tests/accepted-trade-price-provenance-trigger.sql
--
-- This file is kept, not deleted: it is the record of what the constraint
-- actually did, and its CRITERION 9 is the evidence that NOT VALID was
-- load-bearing rather than decoration.
--
-- Proves what `20261211170000_accepted_trade_price_provenance.sql` actually
-- does, by applying it and inserting rows. Not an RLS suite, and deliberately
-- not in the `_sec_results` house style: the subject is a CHECK constraint on
-- an unapplied migration, not a policy on a live table.
--
-- ── RUN IT AGAINST A BARE, ISOLATED CLUSTER. NEVER AGAINST PRODUCTION ──────
--
-- The first statement is `drop schema public cascade`. That is safe only on a
-- scratch cluster and catastrophic anywhere else. It builds its own
-- `accepted_trades` with the columns the constraint reads, typed from
-- production's `information_schema` on 2026-12-11: price_at_acceptance numeric
-- NULL, target_shares integer NULL, delta_shares integer NULL, portfolio_id
-- uuid NOT NULL, created_at timestamptz NOT NULL, id uuid NOT NULL.
--
--   pg_ctl -D <scratch-data-dir> -o "-p 5599" start
--   psql -h 127.0.0.1 -p 5599 -U postgres -d postgres \
--     -f supabase/tests/accepted-trade-price-provenance-constraint.sql
--
-- ── WHY THIS EXISTS: the constraint did not work, and 17 unit tests agreed
--
-- `src/lib/services/__tests__/accepted-trade-price-provenance.test.ts` has 17
-- cases, and all of them passed against a constraint that accepted the exact
-- row it was written to reject. Every one read the SQL TEXT -- `not valid` was
-- there, the column names were there, no UPDATE was there. All true.
--
-- And with a NULL `price_basis`, `price_basis in ('live_quote', ...)`
-- evaluates to NULL, so the expression came out
-- `false or false or false or NULL` = NULL. A CHECK constraint PASSES on NULL.
--
-- Measured here, BEFORE the fix:
--
--   CRITERION 6 (priced, moves a position, no basis)       INSERT 0 1
--   CRITERION 9 (VALIDATE on a provenance-less table)      ALTER TABLE
--
-- Both should have failed. After putting `price_basis is not null` ahead of
-- the set membership:
--
--   CRITERION 6   ERROR: violates check constraint
--   CRITERION 9   ERROR: check constraint ... is violated by some row
--
-- Criterion 9 is what makes `NOT VALID` load-bearing rather than decorative.
-- It now genuinely refuses to validate while historical rows carry unknown
-- provenance -- which is the entire reason those 52 rows are left alone
-- instead of backfilled with an invented basis.
--
-- 9 criteria, 14 inserts. Measured on 2026-12-11 against PostgreSQL 17.11:
-- 7 accepted (the historical row, the 3 exempt shapes, the 3 valid bases),
-- 7 rejected, and VALIDATE refused -- so `grep -c "^INSERT 0 1"` is 7 and
-- `grep -c "violates check constraint|is violated by some row"` is 8.
-- =============================================================================

\set ON_ERROR_STOP off

drop schema if exists public cascade;
create schema public;

create table public.accepted_trades (
  id uuid primary key default gen_random_uuid(),
  portfolio_id uuid not null,
  created_at timestamptz not null default now(),
  price_at_acceptance numeric null,
  target_shares integer null,
  delta_shares integer null
);

-- ── A PRE-EXISTING VIOLATING ROW ──────────────────────────────────────────
-- A priced, position-moving trade with no provenance: exactly the 52 rows
-- that stand in production today. It must SURVIVE the migration.
insert into public.accepted_trades
  (portfolio_id, price_at_acceptance, target_shares)
values
  ('11111111-1111-1111-1111-111111111111', 250.00, 100);

select 'historical rows before migration' as step, count(*) from public.accepted_trades;

\echo '=== applying the migration ==='
\i 'C:/dev/_wt-cta/supabase/migrations/20261211170000_accepted_trade_price_provenance.sql'

\echo '=== CRITERION 1: the historical row survives, provenance still unknown ==='
select 'historical row survived' as step,
       count(*) filter (where price_basis is null
                          and price_as_of is null
                          and price_gated is null) as unknown_provenance_rows,
       count(*) as total
  from public.accepted_trades;

\echo '=== CRITERION 2: the constraint exists and is NOT VALID ==='
select conname, convalidated
  from pg_constraint
 where conrelid = 'public.accepted_trades'::regclass
   and conname = 'accepted_trades_price_provenance';

\echo '=== CRITERION 3: the three columns exist, all nullable ==='
select column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema='public' and table_name='accepted_trades'
   and column_name in ('price_basis','price_as_of','price_gated')
 order by column_name;

\echo '=== CRITERION 4: the partial index exists ==='
select indexname, indexdef
  from pg_indexes
 where schemaname='public' and indexname='accepted_trades_price_gated_idx';

\echo '=== CRITERION 5: EXEMPT SHAPES must all be ACCEPTED ==='
\echo '--- 5a: no price at all (price_at_acceptance null)'
insert into public.accepted_trades (portfolio_id, target_shares)
values ('22222222-2222-2222-2222-222222222222', 50);

\echo '--- 5b: a non-positive price'
insert into public.accepted_trades (portfolio_id, price_at_acceptance, target_shares)
values ('22222222-2222-2222-2222-222222222222', 0, 50);

\echo '--- 5c: moves no position (both share fields null)'
insert into public.accepted_trades (portfolio_id, price_at_acceptance)
values ('22222222-2222-2222-2222-222222222222', 250.00);

\echo '=== CRITERION 6: a priced, position-moving trade with NO basis must be REJECTED ==='
insert into public.accepted_trades (portfolio_id, price_at_acceptance, delta_shares)
values ('33333333-3333-3333-3333-333333333333', 250.00, 10);

\echo '=== CRITERION 7: the three valid bases ==='
\echo '--- 7a: live_quote with a date -> ACCEPT'
insert into public.accepted_trades
  (portfolio_id, price_at_acceptance, delta_shares, price_basis, price_as_of, price_gated)
values ('44444444-4444-4444-4444-444444444444', 250.00, 10, 'live_quote', now(), false);

\echo '--- 7b: stored_close with a date -> ACCEPT'
insert into public.accepted_trades
  (portfolio_id, price_at_acceptance, delta_shares, price_basis, price_as_of, price_gated)
values ('44444444-4444-4444-4444-444444444444', 250.00, 10, 'stored_close', now(), false);

\echo '--- 7c: book_mark with NO date and gated true -> ACCEPT'
insert into public.accepted_trades
  (portfolio_id, price_at_acceptance, delta_shares, price_basis, price_as_of, price_gated)
values ('44444444-4444-4444-4444-444444444444', 250.00, 10, 'book_mark', null, true);

\echo '=== CRITERION 8: the REJECTIONS that make the constraint non-vacuous ==='
\echo '--- 8a: an unknown basis -> REJECT'
insert into public.accepted_trades
  (portfolio_id, price_at_acceptance, delta_shares, price_basis, price_as_of, price_gated)
values ('55555555-5555-5555-5555-555555555555', 250.00, 10, 'vibes', now(), false);

\echo '--- 8b: live_quote with NO date -> REJECT (an undated quote is not provenance)'
insert into public.accepted_trades
  (portfolio_id, price_at_acceptance, delta_shares, price_basis, price_as_of, price_gated)
values ('55555555-5555-5555-5555-555555555555', 250.00, 10, 'live_quote', null, false);

\echo '--- 8c: stored_close with NO date -> REJECT'
insert into public.accepted_trades
  (portfolio_id, price_at_acceptance, delta_shares, price_basis, price_as_of, price_gated)
values ('55555555-5555-5555-5555-555555555555', 250.00, 10, 'stored_close', null, false);

\echo '--- 8d: book_mark WITH a date -> REJECT (a book mark has no observation time)'
insert into public.accepted_trades
  (portfolio_id, price_at_acceptance, delta_shares, price_basis, price_as_of, price_gated)
values ('55555555-5555-5555-5555-555555555555', 250.00, 10, 'book_mark', now(), true);

\echo '--- 8e: book_mark with gated FALSE -> REJECT (a book mark always waived a rule)'
insert into public.accepted_trades
  (portfolio_id, price_at_acceptance, delta_shares, price_basis, price_as_of, price_gated)
values ('55555555-5555-5555-5555-555555555555', 250.00, 10, 'book_mark', null, false);

\echo '--- 8f: book_mark with gated NULL -> REJECT'
insert into public.accepted_trades
  (portfolio_id, price_at_acceptance, delta_shares, price_basis, price_as_of, price_gated)
values ('55555555-5555-5555-5555-555555555555', 250.00, 10, 'book_mark', null, null);

\echo '=== FINAL TALLY ==='
select coalesce(price_basis, '(none)') as basis, count(*)
  from public.accepted_trades
 group by 1 order by 1;

\echo '=== CRITERION 9: VALIDATE must FAIL while the historical row stands ==='
\echo 'This is the proof that NOT VALID is load-bearing, not decoration.'
alter table public.accepted_trades
  validate constraint accepted_trades_price_provenance;
