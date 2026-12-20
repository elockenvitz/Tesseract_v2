-- =============================================================================
-- accepted_trades price provenance — TRIGGER BEHAVIOUR test
--
-- Companion to accepted-trade-price-provenance-constraint.sql, and the proof
-- for 20261220150000_price_provenance_guards_writes_not_annotations.sql.
--
-- ── WHAT IS BEING PROVED, AND WHY IT NEEDED PROVING ─────────────────────────
--
-- 20261211170000 enforces price provenance with a CHECK marked NOT VALID.
-- NOT VALID means existing rows are not scanned at apply time -- but a CHECK is
-- re-evaluated on EVERY UPDATE, against the WHOLE row. So on a table whose
-- historical rows carry a positive price, a position move and no provenance,
-- that constraint silently turns those rows READ-ONLY: annotating or reverting
-- them is refused even though neither statement touches a price column.
--
-- On production that is 52 of 56 accepted trades, measured read-only on
-- 2026-12-20. It directly contradicts the execution containment release, which
-- deliberately RETAINED UPDATE so those records stay annotatable and
-- revertible. Staging is unaffected (all 17 of its trades already carry a
-- non-null price_basis), which is why the defect was nearly missed.
--
-- 20261220150000 replaces the CHECK with a BEFORE INSERT OR UPDATE trigger
-- that enforces on INSERT always, and on UPDATE only when a column the
-- invariant reads has changed.
--
-- The two assertions that matter are in TENSION, and both are checked here:
--   * a historical row with no provenance must stay MAINTAINABLE
--   * that row must NOT become a route to writing a price with no provenance
--
-- A fix that only satisfied the first would be a hole, not a fix.
--
-- ── RUN IT AGAINST A BARE, ISOLATED CLUSTER. NEVER AGAINST PRODUCTION ──────
--
--   pg_ctl -D <scratch-data-dir> -o "-p 5599" start
--   psql -h 127.0.0.1 -p 5599 -U postgres -d postgres \
--     -f supabase/tests/accepted-trade-price-provenance-trigger.sql
--
-- Exits with a FAIL line for anything that did not behave as stated. Read the
-- tally at the bottom; a silent run is not a pass.
-- =============================================================================

\set ON_ERROR_STOP 0

drop schema if exists public cascade;
create schema public;

create table public.accepted_trades (
  id uuid primary key default gen_random_uuid(),
  portfolio_id uuid not null,
  price_at_acceptance numeric null,
  target_shares integer null,
  delta_shares integer null,
  acceptance_note text null,
  revert_reason text null,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.results (n text, outcome text);
create or replace function public.pass(n text, msg text) returns void language sql as
  $$ insert into public.results values (n, 'PASS ' || msg) $$;
create or replace function public.fail(n text, msg text) returns void language sql as
  $$ insert into public.results values (n, 'FAIL ' || msg) $$;

-- The historical row: priced, moves a position, provenance unknown. Inserted
-- BEFORE the invariant exists, exactly as production's 52 rows predate it.
insert into public.accepted_trades (id, portfolio_id, price_at_acceptance, target_shares, delta_shares)
values ('0f0f0f0f-0000-0000-0000-0000000000f1', '55555555-5555-5555-5555-555555555555', 186.50, 100, 100);

\echo '=== applying 20261211170000 (adds the columns and the CHECK) ==='
\i 'supabase/migrations/20261211170000_accepted_trade_price_provenance.sql'

-- T1: reproduce the defect, so the fix is shown to fix something real.
do $$
begin
  begin
    update public.accepted_trades set acceptance_note = 'reviewed'
     where id = '0f0f0f0f-0000-0000-0000-0000000000f1';
    perform public.fail('T1', 'the CHECK allowed an annotation; the defect this migration corrects did not reproduce, so the rest of this suite proves nothing');
  exception when check_violation then
    perform public.pass('T1', 'defect reproduced: the CHECK refuses an annotation that touches no price column');
  end;
end $$;

\echo '=== applying 20261220150000 (swaps the CHECK for the trigger) ==='
\i 'supabase/migrations/20261220150000_price_provenance_guards_writes_not_annotations.sql'

do $$
declare v_n int;
begin
  -- T2: the swap itself.
  select count(*) into v_n from pg_constraint
   where conname = 'accepted_trades_price_provenance'
     and conrelid = 'public.accepted_trades'::regclass;
  if v_n = 0 then perform public.pass('T2', 'the CHECK constraint is gone');
  else perform public.fail('T2', 'the CHECK constraint is still present'); end if;

  select count(*) into v_n from pg_trigger
   where tgname = 'accepted_trade_price_provenance_trg'
     and tgrelid = 'public.accepted_trades'::regclass and not tgisinternal;
  if v_n = 1 then perform public.pass('T3', 'the replacement trigger is installed');
  else perform public.fail('T3', 'the trigger is absent, so the invariant is UNENFORCED'); end if;

  -- T4: maintenance is restored. This is the point of the migration.
  begin
    update public.accepted_trades set acceptance_note = 'reviewed 2026-12-20'
     where id = '0f0f0f0f-0000-0000-0000-0000000000f1';
    perform public.pass('T4', 'a historical row with no provenance can be ANNOTATED again');
  exception when others then
    perform public.fail('T4', 'annotation still refused: ' || SQLERRM);
  end;

  begin
    update public.accepted_trades set is_active = false, revert_reason = 'contaminated price'
     where id = '0f0f0f0f-0000-0000-0000-0000000000f1';
    perform public.pass('T5', 'a historical row with no provenance can be REVERTED again');
  exception when others then
    perform public.fail('T5', 'revert still refused: ' || SQLERRM);
  end;

  -- T6: NON-VACUITY. A new priced, position-moving trade with no provenance
  -- must still be refused, or the trigger is decoration.
  begin
    insert into public.accepted_trades (portfolio_id, price_at_acceptance, target_shares, delta_shares)
    values ('55555555-5555-5555-5555-555555555555', 200.00, 5, 5);
    perform public.fail('T6', 'a NEW priced trade with no provenance was ACCEPTED; the trigger is vacuous');
  exception when check_violation then
    perform public.pass('T6', 'a NEW priced trade with no provenance is still REFUSED');
  end;

  -- T7: THE HOLE A BLANKET EXEMPTION WOULD HAVE OPENED. The historical row must
  -- not become a route to writing a price with no provenance.
  begin
    update public.accepted_trades set price_at_acceptance = 999.00
     where id = '0f0f0f0f-0000-0000-0000-0000000000f1';
    perform public.fail('T7', 'a PRICE was written onto the historical row with no provenance; the exemption is a hole');
  exception when check_violation then
    perform public.pass('T7', 'writing a price onto the historical row is still REFUSED');
  end;

  -- T8: changing the share count is a price-relevant write and is re-validated.
  begin
    update public.accepted_trades set delta_shares = 7
     where id = '0f0f0f0f-0000-0000-0000-0000000000f1';
    perform public.fail('T8', 'delta_shares was changed on a provenance-less priced row without re-validation');
  exception when check_violation then
    perform public.pass('T8', 'changing delta_shares on that row is re-validated and REFUSED');
  end;

  -- T9: a legitimate provenance-carrying trade must still be accepted, or the
  -- trigger has broken the feature instead of guarding it.
  begin
    insert into public.accepted_trades (portfolio_id, price_at_acceptance, target_shares, delta_shares, price_basis, price_as_of)
    values ('55555555-5555-5555-5555-555555555555', 200.00, 5, 5, 'stored_close', now());
    perform public.pass('T9', 'a new trade WITH stored_close provenance is accepted');
  exception when others then
    perform public.fail('T9', 'a legitimate provenance-carrying trade was refused: ' || SQLERRM);
  end;

  -- T10: a book_mark must be undated and gated, as before the swap.
  begin
    insert into public.accepted_trades (portfolio_id, price_at_acceptance, target_shares, delta_shares, price_basis, price_as_of, price_gated)
    values ('55555555-5555-5555-5555-555555555555', 200.00, 5, 5, 'book_mark', now(), true);
    perform public.fail('T10', 'a DATED book_mark was accepted; the book_mark rule was lost in the swap');
  exception when check_violation then
    perform public.pass('T10', 'a dated book_mark is still REFUSED');
  end;

  begin
    insert into public.accepted_trades (portfolio_id, price_at_acceptance, target_shares, delta_shares, price_basis, price_gated)
    values ('55555555-5555-5555-5555-555555555555', 200.00, 5, 5, 'book_mark', true);
    perform public.pass('T11', 'an undated, gated book_mark is accepted');
  exception when others then
    perform public.fail('T11', 'a valid book_mark was refused: ' || SQLERRM);
  end;

  -- T12: the exempt shapes still pass untouched.
  begin
    insert into public.accepted_trades (portfolio_id, price_at_acceptance, target_shares, delta_shares)
    values ('55555555-5555-5555-5555-555555555555', null, 5, 5);
    perform public.pass('T12', 'an unpriced trade is exempt, as before');
  exception when others then
    perform public.fail('T12', 'an unpriced trade was refused: ' || SQLERRM);
  end;
end $$;

\echo '=== TALLY ==='
select case when outcome like 'PASS%' then 'PASS' else 'FAIL' end as k, count(*)
  from public.results group by 1 order by 1;

\echo '=== ANY FAILURES (empty is the only acceptable result) ==='
select n, outcome from public.results where outcome not like 'PASS%' order by n;
