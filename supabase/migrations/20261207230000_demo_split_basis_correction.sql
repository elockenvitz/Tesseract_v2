-- Restate five Tesseract Demo holdings on the post-split corporate-action basis.
--
-- ── What is wrong, and what this does NOT claim ──────────────────────────────
--
-- Five holding rows carry a share count and a price from BEFORE a forward
-- split, while `price_history_cache` carries the same securities on the
-- post-split basis, because Yahoo adjusts its history retroactively. Nothing
-- in the schema says which basis either side is on, so the product multiplies
-- them together and shows a smaller position with a smaller weight, and every
-- number downstream stays internally consistent. See
-- scripts/audit-price-basis-mismatch.mjs, which reports this and deliberately
-- refuses to correct it.
--
-- The two corporate actions are real and were verified against the issuers'
-- own filings, not inferred from the price gap:
--
--   ServiceNow, Inc. (NOW)       5-for-1 forward split
--     board approved 2025-12-05, record date 2025-12-16,
--     effective 2025-12-17, split-adjusted trading from 2025-12-18
--     (ServiceNow FY2025 Form 10-K)
--
--   Booking Holdings Inc. (BKNG) 25-for-1 forward split
--     announced 2026-02-18 on Form 8-K, record date 2026-03-06,
--     distributed after close 2026-04-02,
--     split-adjusted trading from 2026-04-06
--     (Booking Holdings Form 8-K and Form 10-Q)
--
-- THE PRICE DIVERGENCE IS NOT THE EVIDENCE, AND MUST NEVER BE. A carrying
-- price far from today's close is ordinarily a gain or a loss, which is why the
-- audit script reports and never rejects. Twenty-eight of this book's thirty
-- positions diverge by more than 30% and almost all of it is two years of
-- honest market return: ORCL, NKE and CRM look just as extreme here and have
-- had no split since 2000, 2015 and 2013 respectively. They are untouched.
--
-- The tell that separated these two was NOT the size of the gap. It was that
-- the carrying price divides by the filed ratio into a figure the security has
-- actually traded at: 942.30 / 5 = 188.46 exactly, 4985.00 / 25 = 199.40
-- exactly, both at the column's own scale with nothing to round.
--
-- ── What is preserved ────────────────────────────────────────────────────────
--
-- Economic carrying value, to the cent, per row and in aggregate. Shares are
-- multiplied by the ratio and price and cost are divided by it, so
-- `shares * price` and `shares * cost` are arithmetically identical before and
-- after. This rewrites no investment history: it restates the same position in
-- the units the market now quotes. The assertions below do not take that on
-- trust, they measure it.
--
-- What this is NOT: a blanket basis backfill. `price_history_cache.price_basis`
-- is NOT populated here. Once both sides of a position are post-split there is
-- no incompatibility left to declare, so these rows need no basis metadata at
-- all, and manufacturing a point-in-time provenance that no evidence supports
-- is the opposite of fixing this.
--
-- ── Scope ────────────────────────────────────────────────────────────────────
--
-- Five rows, by primary key, all in organization af5ca65e (Tesseract Demo).
-- The same defect exists in roughly 29 other organizations across eleven
-- symbols, and those are NOT touched: their carrying prices mix a split factor
-- WITH price drift, so no clean ratio recovers them and some are seed
-- placeholders (V and META both carry exactly 100.00). They need evidence per
-- position, not a ratio.
--
-- RLS posture: unchanged. No policy, grant, table, column or function is
-- created, altered or dropped. This migration is pure DML against existing
-- rows, and it reads no data across an organization boundary.

begin;

do $correction$
declare
  v_demo_org   uuid := 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832';
  v_now_asset  uuid := '632778f8-266f-4f30-ae41-b653befe069c';
  v_bkng_asset uuid := '972cf605-9223-4706-a9c8-435589bbddeb';

  -- The authorized five, with the exact state each must be in beforehand.
  -- `op` keys every update on these values as well as the id, so a second run
  -- matches nothing rather than dividing a second time.
  v_expected jsonb := jsonb_build_array(
    jsonb_build_object('id','4957ca57-8141-4152-a870-71da6506cd8d','sym','BKNG','ratio',25,
                       'shares',546.0000,   'price',4985.0000,'cost',4985.00),
    jsonb_build_object('id','a1830af4-5dea-4d78-b2d9-287cd66e7935','sym','BKNG','ratio',25,
                       'shares',546.0000,   'price',4985.0000,'cost',4985.00),
    jsonb_build_object('id','7c9cdc3f-0cb2-4274-a6d0-0df7595f2fc6','sym','NOW','ratio',5,
                       'shares',2526.0000,  'price',942.3000, 'cost',942.30),
    jsonb_build_object('id','dc163999-0182-4060-afe5-03abedd9db1d','sym','NOW','ratio',5,
                       'shares',2526.0000,  'price',942.3000, 'cost',942.30),
    jsonb_build_object('id','9f377796-bcdd-446b-9b9d-f2078ad159a0','sym','NOW','ratio',5,
                       'shares',18572.0000,'price',942.3000, 'cost',942.30)
  );

  e                jsonb;
  v_row            record;
  v_updated        integer;
  v_total          integer := 0;
  v_value_before   numeric := 0;
  v_value_after    numeric := 0;
  v_cost_before    numeric := 0;
  v_cost_after     numeric := 0;
  v_foreign        integer;
  v_scoped         integer;
  v_stale_baseline integer;
  v_baseline_items integer;
begin
  -- 1. Every targeted row must belong to the authorized organization. This is
  --    checked against the rows themselves, not assumed from the id list, so a
  --    transcription error cannot reach another tenant's book.
  select count(*) into v_scoped
  from portfolio_holdings h
  join portfolios p on p.id = h.portfolio_id
  where h.id in (select (x->>'id')::uuid from jsonb_array_elements(v_expected) x)
    and p.organization_id = v_demo_org;

  if v_scoped <> 5 then
    raise exception
      'scope check failed: % of 5 target rows are in organization %. Refusing.',
      v_scoped, v_demo_org;
  end if;

  -- 2. The five must be the COMPLETE set of demo-org holdings for these two
  --    assets. If seeding has since added a row, this correction is no longer
  --    the whole correction and must be re-reviewed rather than half-applied.
  select count(*) into v_foreign
  from portfolio_holdings h
  join portfolios p on p.id = h.portfolio_id
  where p.organization_id = v_demo_org
    and h.asset_id in (v_now_asset, v_bkng_asset)
    and h.id not in (select (x->>'id')::uuid from jsonb_array_elements(v_expected) x);

  if v_foreign <> 0 then
    raise exception
      'completeness check failed: % demo-org NOW/BKNG holding row(s) are outside the authorized five. Refusing.',
      v_foreign;
  end if;

  -- 3. Restate each row, keyed on its exact pre-split state.
  for e in select * from jsonb_array_elements(v_expected)
  loop
    select h.shares, h.price, h.cost into v_row
    from portfolio_holdings h
    where h.id = (e->>'id')::uuid
    for update;

    if not found then
      raise exception 'holding % not found. Refusing.', e->>'id';
    end if;

    v_value_before := v_value_before + (v_row.shares * v_row.price);
    v_cost_before  := v_cost_before  + (v_row.shares * v_row.cost);

    update portfolio_holdings h
       set shares = h.shares * (e->>'ratio')::numeric,
           price  = h.price  / (e->>'ratio')::numeric,
           cost   = h.cost   / (e->>'ratio')::numeric
     where h.id     = (e->>'id')::uuid
       -- Double-application guard: after one run the values no longer match,
       -- so a repeat updates zero rows and the count assertion below fires.
       and h.shares = (e->>'shares')::numeric
       and h.price  = (e->>'price')::numeric
       and h.cost   = (e->>'cost')::numeric;

    get diagnostics v_updated = row_count;
    if v_updated <> 1 then
      raise exception
        'holding % (%): expected exactly 1 row at shares=% price=% cost=%, updated %. Either the row has moved since review or this correction has already been applied. Refusing.',
        e->>'id', e->>'sym', e->>'shares', e->>'price', e->>'cost', v_updated;
    end if;
    v_total := v_total + v_updated;

    select h.shares, h.price, h.cost into v_row
    from portfolio_holdings h where h.id = (e->>'id')::uuid;

    v_value_after := v_value_after + (v_row.shares * v_row.price);
    v_cost_after  := v_cost_after  + (v_row.shares * v_row.cost);
  end loop;

  if v_total <> 5 then
    raise exception 'expected 5 rows restated, got %. Refusing.', v_total;
  end if;

  -- 4. The whole point, measured rather than asserted in a comment.
  if v_value_after <> v_value_before then
    raise exception
      'carrying value NOT preserved: before % after %. Refusing.',
      v_value_before, v_value_after;
  end if;

  if v_cost_after <> v_cost_before then
    raise exception
      'cost basis NOT preserved: before % after %. Refusing.',
      v_cost_before, v_cost_after;
  end if;

  -- 5. The one downstream dependency. `simulations.baseline_holdings` PERSISTS
  --    a copy of the book, so the two auto-created Workbench drafts still hold
  --    546 shares at 4985 and 2526 at 942.30. Their `baseline_total_value` is
  --    unaffected -- carrying value did not change -- but the per-position
  --    shares and price inside the JSON are now on the superseded basis, and
  --    Trade Lab would size against them.
  --
  --    These are `draft`, `private`, and carry no trade drafts at all: the
  --    application creates one on first visit to Trade Lab and will rebuild it
  --    from the corrected book. So removing them discards no work. The guard
  --    below proves that claim instead of trusting it, and fails closed if a
  --    draft has acquired any trade since review.
  select count(*) into v_baseline_items
  from simulation_trades st
  where st.simulation_id in ('b17bd4d2-8893-4e67-9846-931c4180637d',
                             '83d5e518-f61a-49fe-a46d-db757a2ea2ee');

  if v_baseline_items <> 0 then
    raise exception
      'refusing to discard a Trade Lab baseline that now holds % trade draft(s). Re-review.',
      v_baseline_items;
  end if;

  delete from simulations s
   where s.id in ('b17bd4d2-8893-4e67-9846-931c4180637d',
                  '83d5e518-f61a-49fe-a46d-db757a2ea2ee')
     and s.status = 'draft'
     and s.portfolio_id in (select p.id from portfolios p
                             where p.organization_id = v_demo_org);

  get diagnostics v_stale_baseline = row_count;
  if v_stale_baseline <> 2 then
    raise exception
      'expected to discard 2 stale draft baselines, discarded %. Refusing.',
      v_stale_baseline;
  end if;

  raise notice 'restated 5 holdings; carrying value % preserved exactly; cost basis % preserved exactly; discarded 2 stale draft baselines',
    v_value_before, v_cost_before;
end
$correction$;

commit;
