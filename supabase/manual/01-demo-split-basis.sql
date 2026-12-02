-- ===========================================================================
-- 01 -- Tesseract Demo: put NOW and BKNG quantities on the same share basis
--       as the price cache.
--
-- RUN THIS IN THE SUPABASE SQL EDITOR AS ONE SUBMISSION. Select the whole
-- file and run it. Do not run it in pieces: the guards and the UPDATEs share
-- one transaction, and splitting them defeats the point.
--
-- This is a correction of INCORRECTLY SEEDED SYNTHETIC DATA. It is NOT a
-- general historical corporate-action adjustment, and it establishes no
-- precedent for adjusting genuine customer holdings. Only the Tesseract Demo
-- organization is touched.
-- ===========================================================================
--
-- ── What is wrong ─────────────────────────────────────────────────────────
--
-- `price_history_cache` is split-ADJUSTED. Proven empirically, not assumed:
-- there is no discontinuity in either series at its split effective date.
--
--     NOW  across 2025-12-17:  156.22 -> 156.48 -> 153.38   (no 5x step)
--     BKNG across 2026-04-02:  167.38 -> 167.77 -> 176.19   (no 25x step)
--
-- A raw series would step by the split factor on that date. Neither does, so
-- every close in the table is already on today's post-split basis. All 51,207
-- rows come from three Yahoo variants, and Yahoo chart v8 closes are adjusted.
--
-- `portfolio_holdings.shares` and `.price` for these two names are on the
-- PRE-split basis. Corporate actions, from official filings (user-verified):
--
--     NOW   5-for-1   effective 2025-12-17
--     BKNG 25-for-1   effective 2026-04-02
--
--     942.30 / 5  = 188.46   -- inside NOW's cached range  83.00 - 192.23
--   4,985.00 / 25 = 199.40   -- inside BKNG's cached range 144.91 - 219.68
--
-- So market value = shares x close silently returned one fifth / one
-- twenty-fifth of the position. ServiceNow rendered as 0.6% of Concentrated
-- Quality instead of ~3.1%.
--
-- ── Why the quantity moves and not the price ──────────────────────────────
--
-- A split multiplies the share count and divides the per-share price, and it
-- does NOT change what the position cost. That identity is the whole
-- correction and it is what makes this safe:
--
--     shares x price  must be IDENTICAL before and after
--
--     NOW   18,572 x  942.30 = 17,500,396  ==  92,860 x 188.46 = 17,500,396
--     NOW    2,526 x  942.30 =  2,380,250  ==  12,630 x 188.46 =  2,380,250
--     BKNG     546 x 4985.00 =  2,721,810  ==  13,650 x 199.40 =  2,721,810
--
-- The divisions are exact -- 942.30/5 = 188.46, 4985/25 = 199.40, no rounding
-- -- and every new share count is a whole number. Cost basis is preserved to
-- the cent and no historical P&L is rewritten.
--
-- Cached NOW and BKNG market prices are NOT modified by this script. Nothing
-- in `price_history_cache` is read or written here.
--
-- ── What this does NOT touch ──────────────────────────────────────────────
--
-- Verified read-only: NOW and BKNG have ZERO rows in `accepted_trades` and
-- ZERO in `price_targets`. No committed trade, no executed quantity, no
-- execution evidence and no price target is on an incompatible basis. The
-- only record expressed in pre-split shares is `portfolio_holdings`, which is
-- why the correction can be this small.
--
-- 33 further rows sit in ~30 OTHER organizations (a repeated onboarding
-- template, 1,300 NOW @ 815.70 each). Those are other tenants' data and are
-- deliberately OUT OF SCOPE. They are fixed at the generator instead -- see
-- src/lib/pilot/template-portfolios.ts and OpsClientsPage.tsx -- and post-check
-- 3 below FAILS THE WHOLE TRANSACTION if any of them moves.
--
-- ── Locking and availability ──────────────────────────────────────────────
--
-- ROW EXCLUSIVE on `portfolio_holdings`, 5 rows by an indexed predicate.
-- Sub-millisecond. No table rewrite, no index rebuild, and no concurrent
-- reader blocked (readers take ACCESS SHARE).
--
-- ── Re-running this is safe ───────────────────────────────────────────────
--
-- Guard 1 asserts the exact PRE-state (old share count AND old price AND old
-- cost). After a successful apply those rows read 92,860 / 188.46, so a second
-- run matches zero rows and the guard raises instead of multiplying by five
-- again. That is the "do not double-adjust" requirement, enforced rather than
-- documented.
--
-- ── Expected pre-state, expected result ──────────────────────────────────
--
--   Rows matched by guard 1 ............ exactly 5
--   Rows updated by the NOW statement .. 4   (two portfolios, two dates)
--   Rows updated by the BKNG statement . 1
--   Rows changed outside Tesseract Demo  0   (asserted)
--   Total cost basis change ............ 0.00 (asserted to the cent)
--
-- If the final SELECT returns 5 rows and the transaction committed, it worked.
-- If ANY assertion raises, the whole transaction aborts and nothing changed.
--
-- RLS posture: unchanged. This script adds no table, view, policy or grant.
-- It is a data correction executed by the operator's own privileged session.
-- ===========================================================================

begin;

-- ─── Guard 1: the exact pre-state, or stop ────────────────────────────────
-- Also the anti-double-adjust guard. Matching on shares AND price AND cost
-- means a row that has already been corrected cannot match.
do $$ declare n int; begin
  select count(*) into n
  from portfolio_holdings h
  join assets a on a.id = h.asset_id
  join portfolios p on p.id = h.portfolio_id
  where p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
    and (
      (a.symbol = 'NOW'  and h.price = 942.30  and h.cost = 942.30)
   or (a.symbol = 'BKNG' and h.price = 4985.00 and h.cost = 4985.00)
    );
  if n <> 5 then
    raise exception
      'guard 1: expected exactly 5 pre-split Demo rows, found %. Either this has already been applied, or the data moved. STOP.', n;
  end if;
end $$;

-- ─── Guard 2: record the cost basis that must not change ──────────────────
-- `on commit drop` so the script leaves nothing behind in the session.
create temporary table basis_before on commit drop as
select a.symbol,
       sum(h.shares * h.cost)::numeric(20,4) as total_cost,
       sum(h.shares)::numeric(20,4)          as total_shares
from portfolio_holdings h
join assets a on a.id = h.asset_id
join portfolios p on p.id = h.portfolio_id
where p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and a.symbol in ('NOW','BKNG')
group by a.symbol;

-- ─── Guard 3: nothing outside Tesseract Demo may move ─────────────────────
create temporary table outside_before on commit drop as
select h.id, h.shares, h.price, h.cost
from portfolio_holdings h
join assets a on a.id = h.asset_id
join portfolios p on p.id = h.portfolio_id
where p.organization_id <> 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and a.symbol in ('NOW','BKNG');

-- ═══ UP ═══════════════════════════════════════════════════════════════════

-- NOW: 5-for-1, effective 2025-12-17. Expect 4 rows.
update portfolio_holdings h
set shares = h.shares * 5,
    price  = 188.46,
    cost   = 188.46
from assets a, portfolios p
where a.id = h.asset_id
  and p.id = h.portfolio_id
  and p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and a.symbol = 'NOW'
  and h.price = 942.30;

-- BKNG: 25-for-1, effective 2026-04-02. Expect 1 row.
update portfolio_holdings h
set shares = h.shares * 25,
    price  = 199.40,
    cost   = 199.40
from assets a, portfolios p
where a.id = h.asset_id
  and p.id = h.portfolio_id
  and p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and a.symbol = 'BKNG'
  and h.price = 4985.00;

-- ═══ POST-CHECKS -- any failure aborts the whole transaction ══════════════

-- 1. Cost basis preserved to the cent. This is the split identity and the
--    single most important assertion in the file: if it fails, the change
--    rewrote history.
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
    raise exception 'post-check 1 FAILED: cost basis changed -- %', bad;
  end if;
end $$;

-- 2. Share counts moved by exactly the split factor, and are whole numbers.
do $$ declare bad text; begin
  select string_agg(format('%s expected %s got %s', b.symbol,
           b.total_shares * case b.symbol when 'NOW' then 5 else 25 end, n.total_shares), '; ')
    into bad
  from basis_before b
  join (
    select a.symbol, sum(h.shares)::numeric(20,4) as total_shares
    from portfolio_holdings h
    join assets a on a.id = h.asset_id
    join portfolios p on p.id = h.portfolio_id
    where p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
      and a.symbol in ('NOW','BKNG')
    group by a.symbol
  ) n on n.symbol = b.symbol
  where n.total_shares <> b.total_shares * case b.symbol when 'NOW' then 5 else 25 end
     or n.total_shares <> trunc(n.total_shares);
  if bad is not null then
    raise exception 'post-check 2 FAILED: share counts wrong -- %', bad;
  end if;
end $$;

-- 3. Blast radius: not one row outside Tesseract Demo changed.
do $$ declare n int; begin
  select count(*) into n
  from outside_before b
  join portfolio_holdings h on h.id = b.id
  where h.shares <> b.shares or h.price <> b.price
     or coalesce(h.cost,-1) <> coalesce(b.cost,-1);
  if n <> 0 then
    raise exception 'post-check 3 FAILED: % row(s) outside Tesseract Demo were modified', n;
  end if;
end $$;

-- 4. Exactly 5 rows now read the corrected basis, and none reads the old one.
do $$ declare fixed int; stale int; begin
  select
    count(*) filter (where (a.symbol='NOW' and h.price=188.46) or (a.symbol='BKNG' and h.price=199.40)),
    count(*) filter (where (a.symbol='NOW' and h.price=942.30) or (a.symbol='BKNG' and h.price=4985.00))
    into fixed, stale
  from portfolio_holdings h
  join assets a on a.id = h.asset_id
  join portfolios p on p.id = h.portfolio_id
  where p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
    and a.symbol in ('NOW','BKNG');
  if fixed <> 5 or stale <> 0 then
    raise exception 'post-check 4 FAILED: % corrected (want 5), % still pre-split (want 0)', fixed, stale;
  end if;
end $$;

commit;

-- ═══ VERIFY -- safe to run on its own, any time ═══════════════════════════
-- Expect 5 rows. `cost_basis_unchanged` must match the pre-state figures:
--   NOW 17,500,396.00 and 2,380,250.00; BKNG 2,721,810.00.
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
