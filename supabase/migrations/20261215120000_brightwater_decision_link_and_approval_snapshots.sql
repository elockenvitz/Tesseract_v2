-- Brightwater: give the committed trades their direct decision link, and give
-- the approved decisions the price they were approved at.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHAT WAS WRONG
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Outcomes opened on a red CRITICAL banner reading
--
--   "Trade matching problem: approved decisions have no matched trades.
--    9 decisions unmatched after 30+ days."
--
-- and three further rows reading STALLED / "Not executed, capital not
-- deployed". Every one of those decisions has a committed trade sitting at
-- execution_status = 'complete' with an execution_completed_at. The page was
-- wrong about all twelve, and it was the first thing a PM saw.
--
-- Two separate facts about the data caused it.
--
-- 1. THE DIRECT DECISION LINK WAS NEVER SET.
--
--    `accepted_trades` can reach its decision two ways: `trade_queue_item_id`
--    directly, or `decision_request_id` -> `decision_requests` ->
--    `trade_queue_item_id`. The application's approval path sets BOTH; every
--    one of production's 56 accepted trades carries both. The Brightwater
--    seeder set only `decision_request_id`.
--
--    `outcomes_payload` finds a decision's committed trade with
--    `at.trade_queue_item_id = ANY(decision ids)`. With that column null on
--    all 16 rows the slice came back empty, so Outcomes saw no committed
--    trades, no acceptance notes and no executions at all. Reading one link
--    and not the other is a frontend defect, fixed separately; writing one
--    link and not the other is this one. A fixture in a shape the application
--    never produces will keep finding bugs that are not there and hiding ones
--    that are.
--
-- 2. NO APPROVAL PRICE WAS EVER RECORDED.
--
--    `decision_price_snapshots` is what Outcomes measures a decision against.
--    Brightwater held ZERO rows of snapshot_type 'approval', so
--    move_since_decision_pct was null on all 16 and the RETURN column read
--    "—" on every line. Sixteen executed decisions, not one measurable
--    outcome. Nothing in any seeder writes this table.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHAT THIS DOES, AND WHAT IT REFUSES TO DO
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Scoped to ONE organization: 456942a9-d8d9-4ac7-abd2-6fc72a6c5a75,
-- Brightwater, the demonstration tenant. Staging is restored from production
-- and carries thirty organizations' rows; those are not this migration's
-- business and it cannot reach them.
--
-- The price is the stored close as of the APPROVAL day -- not the trade day.
-- The two differ by the execution lag, and that difference is the delay cost,
-- which the page reports separately and must keep separate. `snapshot_at` is
-- set to the approval timestamp rather than left to now(): the column
-- defaults to now(), and a row written today carrying an October price looks
-- fresh while being two months stale. That exact confusion once reported
-- +35.8% on a twenty-minute-old decision.
--
-- `price_source` is 'backfill', which is the table's own CHECK vocabulary for
-- exactly this: a snapshot reconstructed afterwards rather than captured by
-- the approval path at the moment of approval. It is not labelled 'db_cached'
-- -- these were not read from a cache at decision time, and saying so would
-- misrepresent when the price was seen.
--
-- It does NOT invent a price. Only a close that actually exists in
-- `price_history_cache` within five days before the approval is used; a
-- decision with no such close gets no snapshot and is reported, not filled in.
--
-- It does NOT assert an execution price or a dollar P&L. `price_at_acceptance`
-- on these rows is a dated 'stored_close' with a `price_as_of`, but those
-- provenance columns exist on staging and not on production, so no read path
-- can check them in both places. P&L stays blank rather than resting on a
-- price that cannot prove it was observed -- 19 of 50 priced trades in the
-- last audit were sized against a price that never was.
--
-- No schema change. No policy or grant change. Two tables, one tenant.

begin;

-- ── 1. The direct decision link ────────────────────────────────────────────
--
-- Only where the row has a decision request that names an idea, only where the
-- direct column is currently null, and only inside the demo tenant. A row that
-- already carries a direct link is left exactly as it is, including one that
-- disagrees with its request -- resolving that disagreement is a different
-- decision and this migration is not the place to make it silently.

do $$
declare
  v_conflict int;
begin
  select count(*) into v_conflict
  from   public.accepted_trades at
  join   public.portfolios p  on p.id = at.portfolio_id
  join   public.decision_requests dr on dr.id = at.decision_request_id
  where  p.organization_id = '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75'
    and  at.trade_queue_item_id is not null
    and  dr.trade_queue_item_id is not null
    and  at.trade_queue_item_id is distinct from dr.trade_queue_item_id;

  if v_conflict > 0 then
    raise warning 'LEFT ALONE: % trade(s) already carry a direct link that disagrees with their decision request. Not touched.', v_conflict;
  end if;
end $$;

update public.accepted_trades at
set    trade_queue_item_id = dr.trade_queue_item_id
from   public.decision_requests dr,
       public.portfolios p
where  dr.id = at.decision_request_id
  and  p.id  = at.portfolio_id
  and  p.organization_id = '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75'
  and  at.trade_queue_item_id is null
  and  dr.trade_queue_item_id is not null;

-- ── 2. The approval price ──────────────────────────────────────────────────
--
-- `distinct on` picks the newest close on or before the approval day within a
-- five-day window, so a Monday approval takes the preceding Friday's close
-- rather than nothing. The window is short on purpose: a price from a week
-- earlier is not what the PM was looking at.

insert into public.decision_price_snapshots
  (trade_queue_item_id, asset_id, portfolio_id, snapshot_type,
   snapshot_price, snapshot_at, price_source, created_by, created_at)
select distinct on (tqi.id)
       tqi.id,
       tqi.asset_id,
       tqi.portfolio_id,
       'approval',
       pc.close,
       tqi.approved_at,
       'backfill',
       tqi.approved_by,
       tqi.approved_at
from   public.trade_queue_items tqi
join   public.portfolios p on p.id = tqi.portfolio_id
join   public.assets a     on a.id = tqi.asset_id
join   public.price_history_cache pc
       on pc.symbol = a.symbol
      and pc.date between tqi.approved_at::date - 5 and tqi.approved_at::date
where  p.organization_id = '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75'
  and  tqi.deleted_at is null
  and  tqi.approved_at is not null
  and  tqi.status in ('approved', 'executed')
  and  pc.close is not null
  and  pc.close > 0
order  by tqi.id, pc.date desc
on conflict (trade_queue_item_id, snapshot_type) do nothing;

-- ── 3. Verify, and refuse to commit a half-done job ────────────────────────

do $$
declare
  v_trades        int;
  v_linked        int;
  v_approved      int;
  v_snapshots     int;
  v_undated       int;
  v_price_mismatch int;
begin
  select count(*), count(at.trade_queue_item_id)
    into v_trades, v_linked
  from   public.accepted_trades at
  join   public.portfolios p on p.id = at.portfolio_id
  where  p.organization_id = '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75';

  if v_linked <> v_trades then
    raise exception 'ABORT: % of % committed trade(s) still have no direct decision link.',
      v_trades - v_linked, v_trades;
  end if;

  select count(*) into v_approved
  from   public.trade_queue_items tqi
  join   public.portfolios p on p.id = tqi.portfolio_id
  where  p.organization_id = '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75'
    and  tqi.deleted_at is null
    and  tqi.approved_at is not null
    and  tqi.status in ('approved', 'executed');

  select count(*) into v_snapshots
  from   public.decision_price_snapshots s
  join   public.trade_queue_items tqi on tqi.id = s.trade_queue_item_id
  join   public.portfolios p on p.id = tqi.portfolio_id
  where  p.organization_id = '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75'
    and  s.snapshot_type = 'approval';

  if v_snapshots < v_approved then
    -- Not fatal: a name with no cached close near its approval genuinely
    -- cannot be given one, and inventing a price would be worse than a gap.
    raise warning 'INCOMPLETE: % approved decision(s) have an approval snapshot, out of %. The rest had no cached close within five days of approval.',
      v_snapshots, v_approved;
  else
    raise notice 'All % approved decision(s) carry an approval snapshot.', v_approved;
  end if;

  -- Every snapshot must be dated at its own approval, not at now().
  select count(*) into v_undated
  from   public.decision_price_snapshots s
  join   public.trade_queue_items tqi on tqi.id = s.trade_queue_item_id
  join   public.portfolios p on p.id = tqi.portfolio_id
  where  p.organization_id = '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75'
    and  s.snapshot_type = 'approval'
    and  s.snapshot_at is distinct from tqi.approved_at;

  if v_undated > 0 then
    raise exception 'ABORT: % approval snapshot(s) are not stamped at their decision''s approval time. A snapshot that cannot say when the price was seen is worse than none.', v_undated;
  end if;

  -- And every price must still equal a close that exists in the cache.
  select count(*) into v_price_mismatch
  from   public.decision_price_snapshots s
  join   public.trade_queue_items tqi on tqi.id = s.trade_queue_item_id
  join   public.portfolios p on p.id = tqi.portfolio_id
  join   public.assets a on a.id = s.asset_id
  where  p.organization_id = '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75'
    and  s.snapshot_type = 'approval'
    and  s.price_source = 'backfill'
    and  not exists (
      select 1 from public.price_history_cache pc
      where pc.symbol = a.symbol
        and pc.date between s.snapshot_at::date - 5 and s.snapshot_at::date
        and round(pc.close::numeric, 6) = round(s.snapshot_price::numeric, 6)
    );

  if v_price_mismatch > 0 then
    raise exception 'ABORT: % backfilled snapshot price(s) do not match any cached close near their date. The provenance claim would be false.', v_price_mismatch;
  end if;

  raise notice 'Verified: % committed trade(s) linked, % approval snapshot(s), all dated at approval and all matching a cached close.',
    v_trades, v_snapshots;
end $$;

commit;
