-- ─────────────────────────────────────────────────────────────────────────────
-- Sector correction, with an assertion that agrees with its own UPDATE
--
-- This supersedes 20261215000000_correct_asset_sector_classifications.sql for
-- PRODUCTION. That migration is already recorded in the staging ledger, so it
-- is not edited: rewriting an applied migration makes the file disagree with
-- what the database actually ran, and Supabase does not checksum migrations,
-- so nothing would ever report the divergence. A separately identified
-- corrective migration is the honest form.
--
-- ── The defect ──────────────────────────────────────────────────────────────
--
-- The original guards every UPDATE on the before-value:
--
--     and p.sector is not distinct from f.expected_from
--
-- That guard is deliberate and correct. It means "correct the rows that hold
-- the classification I reviewed, and leave anything else alone", so a row
-- already corrected, or holding some third value nobody reviewed, is not
-- overwritten on a guess.
--
-- The assertion that follows it does not honour that guard:
--
--     where p.sector is distinct from f.correct_to
--     ... raise exception 'ABORT: % snapshot position row(s) ...'
--
-- It demands that EVERY row for a reviewed symbol hold the corrected value --
-- including the rows the UPDATE just deliberately declined to touch. The two
-- halves of the migration contradict each other, and the assertion wins,
-- because it aborts the transaction.
--
-- Measured against production read-only before writing this: there is one
-- `portfolio_holdings_positions` row for `V` whose sector is NULL. NULL is not
-- distinct from nothing, so the guard skips it -- exactly as designed -- and
-- then the assertion counts it and raises. The whole transaction rolls back
-- and NONE of the 13 asset corrections land. The migration fails closed on the
-- one case its own guard was written to tolerate.
--
-- ── What changed, and what deliberately did not ─────────────────────────────
--
-- The assertion was NOT removed and NOT weakened to get a green run. It still
-- catches the failure it exists to catch -- "the UPDATE did not land" -- by
-- asserting on the population the UPDATE was responsible for:
--
--   * a row still holding `expected_from` is a FAILURE. That row was eligible,
--     the UPDATE should have changed it, and it did not. This is strictly the
--     check that matters, and the original would have caught it too.
--
--   * a row holding neither `expected_from` nor `correct_to` (NULL included)
--     is REPORTED, not fatal. It was never eligible. Aborting on it discards
--     13 correct fixes to punish a row this migration was never going to
--     touch.
--
-- The eligible population is computed BEFORE the UPDATE, so "did the UPDATE
-- land" is answered against the rows that were actually eligible rather than
-- inferred afterwards from the end state -- after the UPDATE a corrected row
-- and a row that was already correct are indistinguishable.
--
-- Idempotent by construction. On staging, where 20261215000000 already ran,
-- every guarded UPDATE matches zero rows and the assertions pass on the end
-- state. Safe to apply to either environment; applied to NEITHER by this
-- change.
-- ─────────────────────────────────────────────────────────────────────────────

create temporary table _sector_fix (
  symbol        text primary key,
  expected_from text not null,
  correct_to    text not null
) on commit drop;

insert into _sector_fix (symbol, expected_from, correct_to) values
  ('V',     'Consumer Staples',       'Financials'),
  ('MA',    'Consumer Staples',       'Financials'),
  ('BRK.B', 'Consumer Staples',       'Financials'),
  ('PG',    'Consumer Discretionary', 'Consumer Staples'),
  ('KO',    'Consumer Discretionary', 'Consumer Staples'),
  ('WMT',   'Consumer Discretionary', 'Consumer Staples'),
  ('COST',  'Consumer Discretionary', 'Consumer Staples'),
  ('GOOGL', 'Technology',             'Communication Services'),
  ('META',  'Technology',             'Communication Services'),
  ('NFLX',  'Technology',             'Communication Services'),
  ('BLK',   'Financial Services',     'Financials'),
  ('JPM',   'Financial Services',     'Financials'),
  ('SPGI',  'Financial Services',     'Financials');

-- ── Record who was eligible, BEFORE anything is written ─────────────────────
--
-- Captured now because the end state cannot answer this. After the UPDATE, a
-- row that was corrected and a row that was already correct both read
-- `correct_to`, and a row that was never eligible still reads whatever it
-- always held. Only a pre-image distinguishes "should have changed" from
-- "was never in scope".

create temporary table _sector_eligible (
  scope       text not null,     -- 'asset' | 'position'
  row_id      uuid not null,
  symbol      text not null,
  correct_to  text not null
) on commit drop;

insert into _sector_eligible (scope, row_id, symbol, correct_to)
select 'asset', a.id, f.symbol, f.correct_to
from   public.assets a
join   _sector_fix f on f.symbol = a.symbol
where  a.sector is not distinct from f.expected_from;

insert into _sector_eligible (scope, row_id, symbol, correct_to)
select 'position', p.id, f.symbol, f.correct_to
from   public.portfolio_holdings_positions p
join   public.assets a on a.id = p.asset_id
join   _sector_fix f on f.symbol = a.symbol
where  p.sector is not distinct from f.expected_from;

-- ── Report what will NOT be touched, before touching anything ───────────────

do $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select f.symbol, a.sector as current_sector, f.expected_from, f.correct_to,
           'asset' as scope
    from   _sector_fix f
    left join public.assets a on a.symbol = f.symbol
    where  a.id is null
       or (a.sector is distinct from f.expected_from
           and a.sector is distinct from f.correct_to)
    union all
    select f.symbol, p.sector, f.expected_from, f.correct_to, 'position'
    from   public.portfolio_holdings_positions p
    join   public.assets a on a.id = p.asset_id
    join   _sector_fix f on f.symbol = a.symbol
    where  p.sector is distinct from f.expected_from
      and  p.sector is distinct from f.correct_to
  loop
    n := n + 1;
    raise notice
      'SKIPPED (% scope) %: holds % -- reviewed value was %, target was %. '
      'Not eligible, so not touched and NOT fatal.',
      r.scope, r.symbol, coalesce(r.current_sector, '<NULL>'),
      r.expected_from, r.correct_to;
  end loop;

  if n = 0 then
    raise notice 'Every reviewed symbol holds the reviewed classification.';
  else
    raise notice
      '% row(s) hold a classification nobody reviewed and are left alone. '
      'On production this is expected to be 1: a V position row with a NULL '
      'sector. This is the row the original migration aborted on.', n;
  end if;
end $$;

-- ── The corrections, guarded exactly as before ──────────────────────────────

update public.assets a
set    sector = f.correct_to
from   _sector_fix f
where  a.symbol = f.symbol
  and  a.sector is not distinct from f.expected_from;

update public.portfolio_holdings_positions p
set    sector = f.correct_to
from   _sector_fix f, public.assets a
where  a.id = p.asset_id
  and  a.symbol = f.symbol
  and  p.sector is distinct from f.correct_to
  and  p.sector is not distinct from f.expected_from;

-- ── The assertion, against the population the UPDATE owned ──────────────────

do $$
declare
  bad      integer;
  detail   text;
begin
  select count(*), string_agg(distinct e.symbol, ', ')
    into bad, detail
  from _sector_eligible e
  join public.assets a on a.id = e.row_id
  where e.scope = 'asset'
    and a.sector is distinct from e.correct_to;

  if bad > 0 then
    raise exception
      'ABORT: % asset(s) were eligible and were NOT corrected (%). The UPDATE '
      'did not land.', bad, detail;
  end if;

  select count(*), string_agg(distinct e.symbol, ', ')
    into bad, detail
  from _sector_eligible e
  join public.portfolio_holdings_positions p on p.id = e.row_id
  where e.scope = 'position'
    and p.sector is distinct from e.correct_to;

  if bad > 0 then
    raise exception
      'ABORT: % snapshot position row(s) were eligible and were NOT corrected '
      '(%). The UPDATE did not land.', bad, detail;
  end if;

  raise notice
    'Verified: every eligible asset and snapshot position row now holds its '
    'corrected sector.';
end $$;

-- ── Residual disagreement, reported and not fatal ───────────────────────────
--
-- The original aborted when assets and the snapshot copy disagreed for ANY
-- symbol. Production carries 335 such rows, none of them created by this
-- migration, so that assertion cannot pass on production and was never going
-- to. Reported so the number is visible and tracked, rather than used to block
-- an unrelated correction.

do $$
declare
  n integer;
begin
  select count(*) into n
  from   public.portfolio_holdings_positions p
  join   public.assets a on a.id = p.asset_id
  where  p.sector is distinct from a.sector;

  if n > 0 then
    raise notice
      '% snapshot position row(s) still disagree with assets.sector. This is '
      'pre-existing drift between a snapshot column and its source, not '
      'something this migration created. Tracked separately; whether that '
      'column should be a frozen snapshot at all is an open design question.',
      n;
  else
    raise notice 'Snapshot positions and assets.sector agree for every symbol.';
  end if;
end $$;
