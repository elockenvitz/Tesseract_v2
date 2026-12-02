-- ===========================================================================
-- ROLLBACK for 01-demo-split-basis.sql
--
-- RUN AS ONE SUBMISSION in the Supabase SQL editor.
--
-- Exact inverse of the correction, with the same guard shape. Divides the
-- share counts back down and restores the pre-split prices, so the cost basis
-- is again preserved to the cent.
--
-- The guard matches on the CORRECTED state, so running this twice raises
-- rather than dividing by five a second time.
--
-- Expected: 5 rows matched, 4 NOW rows and 1 BKNG row restored, cost basis
-- unchanged, nothing outside Tesseract Demo touched.
-- ===========================================================================

begin;

-- ─── Guard: the exact corrected state, or stop ────────────────────────────
do $$ declare n int; begin
  select count(*) into n
  from portfolio_holdings h
  join assets a on a.id = h.asset_id
  join portfolios p on p.id = h.portfolio_id
  where p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
    and (
      (a.symbol = 'NOW'  and h.price = 188.46 and h.cost = 188.46)
   or (a.symbol = 'BKNG' and h.price = 199.40 and h.cost = 199.40)
    );
  if n <> 5 then
    raise exception
      'rollback guard: expected exactly 5 corrected Demo rows, found %. The correction may not have been applied, or the data moved. STOP.', n;
  end if;
end $$;

create temporary table basis_before on commit drop as
select a.symbol, sum(h.shares * h.cost)::numeric(20,4) as total_cost
from portfolio_holdings h
join assets a on a.id = h.asset_id
join portfolios p on p.id = h.portfolio_id
where p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and a.symbol in ('NOW','BKNG')
group by a.symbol;

create temporary table outside_before on commit drop as
select h.id, h.shares, h.price, h.cost
from portfolio_holdings h
join assets a on a.id = h.asset_id
join portfolios p on p.id = h.portfolio_id
where p.organization_id <> 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and a.symbol in ('NOW','BKNG');

-- ═══ DOWN ═════════════════════════════════════════════════════════════════

-- NOW: undo 5-for-1. Expect 4 rows.
update portfolio_holdings h
set shares = h.shares / 5,
    price  = 942.30,
    cost   = 942.30
from assets a, portfolios p
where a.id = h.asset_id
  and p.id = h.portfolio_id
  and p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and a.symbol = 'NOW'
  and h.price = 188.46;

-- BKNG: undo 25-for-1. Expect 1 row.
update portfolio_holdings h
set shares = h.shares / 25,
    price  = 4985.00,
    cost   = 4985.00
from assets a, portfolios p
where a.id = h.asset_id
  and p.id = h.portfolio_id
  and p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and a.symbol = 'BKNG'
  and h.price = 199.40;

-- ═══ POST-CHECKS ══════════════════════════════════════════════════════════

-- Cost basis still preserved: the inverse must also be value-neutral.
do $$ declare bad text; begin
  select string_agg(format('%s: cost %s -> %s', b.symbol, b.total_cost, n.total_cost), '; ')
    into bad
  from basis_before b
  join (
    select a.symbol, sum(h.shares * h.cost)::numeric(20,4) as total_cost
    from portfolio_holdings h
    join assets a on a.id = h.asset_id
    join portfolios p on p.id = h.portfolio_id
    where p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
      and a.symbol in ('NOW','BKNG')
    group by a.symbol
  ) n on n.symbol = b.symbol
  where b.total_cost <> n.total_cost;
  if bad is not null then
    raise exception 'rollback post-check FAILED: cost basis changed -- %', bad;
  end if;
end $$;

-- Share counts came back as whole numbers.
do $$ declare bad int; begin
  select count(*) into bad
  from portfolio_holdings h
  join assets a on a.id = h.asset_id
  join portfolios p on p.id = h.portfolio_id
  where p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
    and a.symbol in ('NOW','BKNG')
    and h.shares <> trunc(h.shares);
  if bad <> 0 then
    raise exception 'rollback post-check FAILED: % row(s) have fractional shares', bad;
  end if;
end $$;

-- Blast radius, again.
do $$ declare n int; begin
  select count(*) into n
  from outside_before b
  join portfolio_holdings h on h.id = b.id
  where h.shares <> b.shares or h.price <> b.price
     or coalesce(h.cost,-1) <> coalesce(b.cost,-1);
  if n <> 0 then
    raise exception 'rollback post-check FAILED: % row(s) outside Tesseract Demo were modified', n;
  end if;
end $$;

commit;

-- ═══ VERIFY ═══════════════════════════════════════════════════════════════
-- Expect 5 rows back at 942.30 / 4985.00, cost basis unchanged.
select p.name as portfolio, a.symbol, h.date,
       h.shares::numeric(14,0)            as shares_after,
       h.price                            as price_after,
       (h.shares * h.cost)::numeric(16,2) as cost_basis_unchanged
from portfolio_holdings h
join assets a on a.id = h.asset_id
join portfolios p on p.id = h.portfolio_id
where p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and a.symbol in ('NOW','BKNG')
order by p.name, a.symbol, h.date;
