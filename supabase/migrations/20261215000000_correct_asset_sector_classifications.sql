-- Correct 13 wrong sector classifications on public.assets.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- WHY
-- ─────────────────────────────────────────────────────────────────────────────
--
-- ACT AI found this unprompted on 2026-12-14, asked "how are the books doing":
--
--     "$V is tagged Consumer Staples and $PG Consumer Discretionary. My read
--      is that these are mislabelled, so the sector view is somewhat
--      unreliable."
--
-- It was right, and the problem is wider than the two names it happened to
-- see. Visa and Mastercard are tagged Consumer Staples. So is Berkshire
-- Hathaway. Procter & Gamble, Coca-Cola, Walmart and Costco are tagged
-- Consumer Discretionary. Every portfolio sector breakdown in the product is
-- wrong by those weights.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- WHICH FRAMEWORK, AND WHY IT IS NOT A JUDGEMENT CALL
-- ─────────────────────────────────────────────────────────────────────────────
--
-- The instruction was to use ONE authoritative framework and not mix
-- incompatible ones. The codebase already settles which:
--
--   src/components/trading/SectorExposureChart.tsx  SECTOR_COLORS
--   src/components/onboarding/SetupWizard.tsx       SECTOR_OPTIONS
--
-- Both enumerate GICS's eleven sectors under their common short names --
-- Technology, Healthcare, Financials, Consumer Discretionary, Consumer
-- Staples, Industrials, Energy, Utilities, Materials, Real Estate,
-- Communication Services. That is the app's own declared vocabulary, so this
-- migration aligns the DATA to it rather than inventing a taxonomy.
--
-- Note "Financials", not "Financial Services". The database currently holds
-- "Financial Services" for BLK, JPM and SPGI, and that string is NOT a key in
-- SECTOR_COLORS -- so those rows already render with no colour and fall to
-- "Other" in the exposure chart. That is a live rendering defect, not only a
-- labelling one, and three of the rows below fix it.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- EVERY CORRECTION, WITH ITS SOURCE
-- ─────────────────────────────────────────────────────────────────────────────
--
-- Verified 2026-12-15 against the GICS structure and the published 2023
-- revision. Sources recorded in docs/security/../sector-classification-
-- corrections.md alongside this file.
--
--   V      Consumer Staples        -> Financials            2023 GICS: Data
--   MA     Consumer Staples        -> Financials            Processing &
--          Outsourced Services was discontinued; V and MA moved to the new
--          Transaction & Payment Processing Services sub-industry under
--          Financials, effective after the close on 2023-03-17. Financials'
--          S&P 500 weight rose 2.7pts and Information Technology's fell
--          3.2pts on that change.
--
--   BRK.B  Consumer Staples        -> Financials            Multi-Sector
--          Holdings. An insurance and holding company; it has never been a
--          consumer staple under any framework.
--
--   PG     Consumer Discretionary  -> Consumer Staples      Household
--          Products.
--   KO     Consumer Discretionary  -> Consumer Staples      Beverages.
--   WMT    Consumer Discretionary  -> Consumer Staples      Consumer Staples
--   COST   Consumer Discretionary  -> Consumer Staples      Merchandise
--          Retail / hypermarkets. Both were already Consumer Staples BEFORE
--          the 2023 revision; the revision moved Target, Dollar General and
--          Dollar Tree in to join them. So these two are wrong under the old
--          structure and the new one alike.
--
--   GOOGL  Technology              -> Communication Services  Interactive
--   META   Technology              -> Communication Services  Media &
--          Services, since the 2018 GICS restructure created the sector.
--   NFLX   Technology              -> Communication Services  Entertainment.
--
--   BLK    Financial Services      -> Financials            Vocabulary
--   JPM    Financial Services      -> Financials            alignment. The
--   SPGI   Financial Services      -> Financials            classification
--          was already right; the STRING was not a key the chart knows.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- WHAT IS DELIBERATELY NOT CHANGED
-- ─────────────────────────────────────────────────────────────────────────────
--
-- The other 25 rows were each checked and are correct: AMZN and HD as
-- Consumer Discretionary, XOM Energy, NEE Utilities, LIN and SHW Materials,
-- CAT/DE/GE/HON Industrials, ABBV/DHR/LLY/TMO/UNH Healthcare, and
-- AAPL/ADBE/AMD/ASML/AVGO/CRM/MSFT/NOW/NVDA/TSM Technology. The instruction
-- was not to assume every label is wrong, and most are not.
--
-- `exchange = 'Unknown'` and `industry IS NULL` are left alone. Those are
-- visible placeholders rather than confident wrong claims, and inventing
-- values for them would put an untraceable figure in front of a client.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- SAFETY
-- ─────────────────────────────────────────────────────────────────────────────
--
-- `public.assets` carries no organization_id. It is global reference data --
-- the documented ownership exception -- so this adds no tenant-scoped rows,
-- touches no policy and widens no grant.
--
-- The update is guarded on the BEFORE value, not only the symbol. A row whose
-- sector is not what was reviewed is left untouched and REPORTED, because a
-- blind overwrite would silently discard a correction somebody else made.
-- That also makes the migration idempotent: a second run matches nothing and
-- changes nothing.
--
-- STAGING ONLY. The production rows are wrong in the same way and are NOT
-- corrected here; see the unapplied remediation proposal in
-- docs/production-sector-remediation.md.

begin;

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

-- Report anything that will NOT be touched, before touching anything. A
-- symbol absent from `assets`, or holding a value other than the one
-- reviewed, is surfaced here rather than silently skipped.
do $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select f.symbol, f.expected_from, f.correct_to, a.sector as actual_now
    from _sector_fix f
    left join public.assets a on a.symbol = f.symbol
    where a.symbol is null
       or (a.sector is distinct from f.expected_from
           and a.sector is distinct from f.correct_to)
  loop
    n := n + 1;
    raise warning 'sector fix SKIPPED for %: expected "%", found "%"',
      r.symbol, r.expected_from, coalesce(r.actual_now, '<no such asset>');
  end loop;

  if n = 0 then
    raise notice 'All 13 reviewed rows are in the expected before-state or already corrected.';
  else
    raise warning '% row(s) were skipped and remain unchanged. Review before re-running.', n;
  end if;
end $$;

update public.assets a
set    sector = f.correct_to
from   _sector_fix f
where  a.symbol = f.symbol
  and  a.sector is distinct from f.correct_to
  and  a.sector is not distinct from f.expected_from;

-- Prove the end state rather than trusting the row count. Every reviewed
-- symbol that EXISTS must now hold its corrected value; anything else aborts
-- the transaction, so a partial correction cannot commit.
do $$
declare
  bad integer;
begin
  select count(*) into bad
  from _sector_fix f
  join public.assets a on a.symbol = f.symbol
  where a.sector is distinct from f.correct_to;

  if bad > 0 then
    raise exception 'ABORT: % reviewed asset(s) do not hold the corrected sector.', bad;
  end if;

  raise notice 'Verified: every reviewed asset present in public.assets holds its corrected sector.';
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- THE SECOND COPY -- without this, Trade Lab keeps showing the wrong sectors
-- ─────────────────────────────────────────────────────────────────────────────
--
-- `public.assets.sector` is not the only stored sector. `portfolio_holdings_
-- positions` is a BASE TABLE with its own `sector` text column, and
-- src/lib/services/pro-forma-baseline-service.ts:160 selects it directly:
--
--     .from('portfolio_holdings_positions')
--     .select('asset_id, symbol, shares, price, market_value, weight_pct, sector')
--
-- That feeds the pro-forma baseline, which feeds PortfolioImpactView, which
-- renders SectorExposureChart. So TRADE LAB'S SECTOR EXPOSURE CHART READS THIS
-- COPY, not assets.sector. Correcting assets alone would have left Trade Lab
-- showing Visa as a consumer staple while the Portfolio view showed it as a
-- financial -- a fix that looks applied and is not.
--
-- Whether this column SHOULD be a frozen snapshot is a real design question and
-- is deliberately not settled here. The narrow argument for correcting it: on
-- staging every one of these 20 rows was written by the seeder FROM
-- assets.sector, so it is a derived copy of the value being corrected, not an
-- independent historical observation. Freezing shares and price at snapshot
-- time is the point of a snapshot; freezing a GICS label that was wrong when it
-- was copied preserves an error, not history.
--
-- Guarded on the before-value exactly as above, so a row already corrected, or
-- holding something else, is left alone.

update public.portfolio_holdings_positions p
set    sector = f.correct_to
from   _sector_fix f, public.assets a
where  a.id = p.asset_id
  and  a.symbol = f.symbol
  and  p.sector is distinct from f.correct_to
  and  p.sector is not distinct from f.expected_from;

do $$
declare
  bad integer;
begin
  select count(*) into bad
  from public.portfolio_holdings_positions p
  join public.assets a on a.id = p.asset_id
  join _sector_fix f on f.symbol = a.symbol
  where p.sector is distinct from f.correct_to;

  if bad > 0 then
    raise exception 'ABORT: % snapshot position row(s) still hold a wrong sector.', bad;
  end if;

  raise notice 'Verified: snapshot positions agree with the corrected asset sectors.';
end $$;

-- assets and the snapshot copy must not disagree for ANY symbol once this is
-- done, not only the reviewed ones. A disagreement is how the two drifted
-- apart in the first place -- production carries 335 such rows -- so it is
-- reported here rather than discovered later from a chart that looks wrong.
do $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select a.symbol, a.sector as assets_sector, p.sector as snapshot_sector, count(*) as rows
    from public.portfolio_holdings_positions p
    join public.assets a on a.id = p.asset_id
    where p.sector is distinct from a.sector
    group by a.symbol, a.sector, p.sector
  loop
    n := n + 1;
    raise warning 'sector DISAGREEMENT on % (% rows): assets="%", snapshot="%"',
      r.symbol, r.rows, coalesce(r.assets_sector, '<null>'), coalesce(r.snapshot_sector, '<null>');
  end loop;

  if n = 0 then
    raise notice 'assets and portfolio_holdings_positions agree on every symbol.';
  else
    raise warning '% symbol(s) disagree between assets and the snapshot copy.', n;
  end if;
end $$;

-- Every sector string now in the table must be one the app can render.
-- SECTOR_COLORS is the authority; an unknown string falls through to "Other"
-- in the exposure chart, which is how "Financial Services" went unnoticed.
do $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select distinct a.sector
    from public.assets a
    where a.sector is not null
      and a.sector not in (
        'Technology','Healthcare','Financials','Consumer Discretionary',
        'Consumer Staples','Industrials','Energy','Utilities','Materials',
        'Real Estate','Communication Services','Cash','Other'
      )
  loop
    n := n + 1;
    raise warning 'sector "%" is not a key in SECTOR_COLORS and will render as Other.', r.sector;
  end loop;

  if n = 0 then
    raise notice 'Every sector in public.assets is a key the exposure chart knows.';
  end if;
end $$;

commit;
