-- ─────────────────────────────────────────────────────────────────────────────
-- Regression: the sector-correction assertion must agree with its own UPDATE
--
-- SCRATCH CLUSTER ONLY. Creates and drops schema `sectortest`.
--   psql -h 127.0.0.1 -U postgres -d postgres -f supabase/tests/sector-correction-assertion.sql
--
-- Pins the defect in 20261215000000_correct_asset_sector_classifications.sql,
-- which 20261219152000_sector_correction_assertion_fix.sql supersedes for
-- production.
--
-- The defect: the UPDATE is guarded on the before-value, so a row holding a
-- classification nobody reviewed -- NULL included -- is deliberately skipped.
-- The assertion then demanded that EVERY row hold the corrected value,
-- counting the rows the UPDATE had just declined to touch. Production carries
-- exactly one such row (a `V` position with a NULL sector), so the assertion
-- aborted and all 13 legitimate corrections rolled back.
--
-- What this test fixes in place:
--   1. the correction still lands for every eligible row
--   2. an ineligible row is left alone and does NOT abort
--   3. the assertion still ABORTS when an eligible row goes uncorrected --
--      without this case the fix would just be a deleted assertion
-- ─────────────────────────────────────────────────────────────────────────────

\set ON_ERROR_STOP on
\timing off

drop schema if exists sectortest cascade;
create schema sectortest;
set search_path = sectortest, public;

create table assets (
  id     uuid primary key default gen_random_uuid(),
  symbol text,
  sector text
);

create table portfolio_holdings_positions (
  id       uuid primary key default gen_random_uuid(),
  asset_id uuid references assets(id),
  sector   text
);

-- The production shape, measured read-only on 2026-12-19: the 13 reviewed
-- symbols at their pre-correction classifications, plus ONE `V` position row
-- whose sector is NULL. That single row is the whole defect.
insert into assets (symbol, sector) values
  ('V',     'Consumer Staples'),
  ('MA',    'Consumer Staples'),
  ('BRK.B', 'Consumer Staples'),
  ('PG',    'Consumer Discretionary'),
  ('KO',    'Consumer Discretionary'),
  ('WMT',   'Consumer Discretionary'),
  ('COST',  'Consumer Discretionary'),
  ('GOOGL', 'Technology'),
  ('META',  'Technology'),
  ('NFLX',  'Technology'),
  ('BLK',   'Financial Services'),
  ('JPM',   'Financial Services'),
  ('SPGI',  'Financial Services');

insert into portfolio_holdings_positions (asset_id, sector)
select id, null from assets where symbol = 'V';
insert into portfolio_holdings_positions (asset_id, sector)
select id, 'Technology' from assets where symbol = 'GOOGL';

-- ── Assertion 1: the ineligible row is skipped, not fatal ───────────────────
--
-- Mirrors the corrective migration's guard and eligibility capture.

-- No `on commit drop` here, unlike the migration: psql runs each statement in
-- its own transaction, so an on-commit-drop temp table would vanish before the
-- next statement could read it. The migration runs inside one transaction
-- where the clause is correct. These die with the session instead.
create temporary table _fix (symbol text primary key, expected_from text, correct_to text);
insert into _fix values
  ('V','Consumer Staples','Financials'), ('MA','Consumer Staples','Financials'),
  ('BRK.B','Consumer Staples','Financials'), ('PG','Consumer Discretionary','Consumer Staples'),
  ('KO','Consumer Discretionary','Consumer Staples'), ('WMT','Consumer Discretionary','Consumer Staples'),
  ('COST','Consumer Discretionary','Consumer Staples'), ('GOOGL','Technology','Communication Services'),
  ('META','Technology','Communication Services'), ('NFLX','Technology','Communication Services'),
  ('BLK','Financial Services','Financials'), ('JPM','Financial Services','Financials'),
  ('SPGI','Financial Services','Financials');

create temporary table _eligible (scope text, row_id uuid, correct_to text);
insert into _eligible
select 'asset', a.id, f.correct_to from assets a join _fix f on f.symbol = a.symbol
where a.sector is not distinct from f.expected_from;
insert into _eligible
select 'position', p.id, f.correct_to
from portfolio_holdings_positions p join assets a on a.id = p.asset_id join _fix f on f.symbol = a.symbol
where p.sector is not distinct from f.expected_from;

do $$
declare n integer;
begin
  select count(*) into n from _eligible where scope = 'position';
  if n <> 1 then
    raise exception 'FAIL 1a: expected exactly 1 ELIGIBLE position row (GOOGL), got %', n;
  end if;

  select count(*) into n
  from portfolio_holdings_positions p
  join assets a on a.id = p.asset_id
  join _fix f on f.symbol = a.symbol
  where p.sector is distinct from f.expected_from
    and p.sector is distinct from f.correct_to;
  if n <> 1 then
    raise exception 'FAIL 1b: expected exactly 1 INELIGIBLE position row (the NULL V), got %', n;
  end if;

  raise notice 'PASS 1. the NULL V position row is ineligible and the GOOGL row is eligible';
end $$;

update assets a set sector = f.correct_to from _fix f
where a.symbol = f.symbol and a.sector is not distinct from f.expected_from;

update portfolio_holdings_positions p set sector = f.correct_to
from _fix f, assets a
where a.id = p.asset_id and a.symbol = f.symbol
  and p.sector is distinct from f.correct_to
  and p.sector is not distinct from f.expected_from;

-- ── Assertion 2: every eligible row was corrected ───────────────────────────

do $$
declare n integer;
begin
  select count(*) into n
  from _eligible e join assets a on a.id = e.row_id
  where e.scope = 'asset' and a.sector is distinct from e.correct_to;
  if n > 0 then
    raise exception 'FAIL 2a: % eligible asset(s) were not corrected', n;
  end if;

  select count(*) into n
  from _eligible e join portfolio_holdings_positions p on p.id = e.row_id
  where e.scope = 'position' and p.sector is distinct from e.correct_to;
  if n > 0 then
    raise exception 'FAIL 2b: % eligible position row(s) were not corrected', n;
  end if;

  select count(*) into n from assets
  where (symbol in ('V','MA','BRK.B','BLK','JPM','SPGI') and sector = 'Financials')
     or (symbol in ('PG','KO','WMT','COST') and sector = 'Consumer Staples')
     or (symbol in ('GOOGL','META','NFLX') and sector = 'Communication Services');
  if n <> 13 then
    raise exception 'FAIL 2c: expected all 13 asset corrections to land, got %', n;
  end if;

  raise notice 'PASS 2. all 13 asset corrections landed and every eligible row holds its target';
end $$;

-- ── Assertion 3: the ineligible row survived untouched ──────────────────────

do $$
declare n integer;
begin
  select count(*) into n
  from portfolio_holdings_positions p join assets a on a.id = p.asset_id
  where a.symbol = 'V' and p.sector is null;
  if n <> 1 then
    raise exception 'FAIL 3: the NULL V position row should be untouched, found % such row(s)', n;
  end if;
  raise notice 'PASS 3. the unreviewed classification was left alone rather than guessed at';
end $$;

-- ── Assertion 4: the assertion is NOT vacuous ───────────────────────────────
--
-- Without this, "the migration passes" would be satisfied by deleting the
-- assertion. Puts an eligible row back to its pre-correction value and
-- confirms the eligibility check catches it.

do $$
declare n integer; caught boolean := false;
begin
  update assets set sector = 'Consumer Staples' where symbol = 'MA';

  select count(*) into n
  from _eligible e join assets a on a.id = e.row_id
  where e.scope = 'asset' and a.sector is distinct from e.correct_to;

  if n = 0 then
    raise exception
      'FAIL 4: an eligible row was reverted and the eligibility check did not '
      'notice. The assertion is vacuous.';
  end if;

  caught := true;
  raise notice 'PASS 4. reverting one eligible row is caught -- % row(s) flagged', n;

  update assets set sector = 'Financials' where symbol = 'MA';
end $$;

drop schema sectortest cascade;

\echo ''
\echo 'sector-correction-assertion: 4/4 PASS'
