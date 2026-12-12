-- ===========================================================================
-- 05 -- Record ROKU and AVB as delisted. LIFECYCLE ONLY.
--
-- RUN AS ONE SUBMISSION in the Supabase SQL editor against wfcebeagznzgeuyysbnt.
--
-- Authorized 2026-12-12: "Apply the documented ROKU and AVB lifecycle updates
-- after verifying the exact affected rows and corporate-event evidence. No
-- holdings restatement or historical price changes."
--
-- This script therefore writes to exactly three columns of exactly two rows of
-- `public.assets` and asserts that nothing else moved. It does not touch
-- `portfolio_holdings`, `price_history_cache`, `corporate_actions` or any
-- quantity, price or cost basis.
--
-- ── The evidence, which was verified and not inferred ─────────────────────
--
-- ROKU (asset 568ede10-49b9-4f68-bc76-2c165f570359, "Roku Inc.")
--   Fox completed its acquisition of Roku on 2026-11-06. Roku asked Nasdaq to
--   halt the Class A shares before the 2026-11-09 open and then filed to
--   deregister. Each eligible share converted into 0.9799 FOX Class A shares
--   plus $95.30 in cash.
--   Measured against the provider on 2026-12-11: ROKU's last regular session
--   is 2026-11-06 21:00 UTC against a 2026-12-11 20:12 UTC control (AAPL) --
--   35 days apart, with the provider still answering for ROKU and still
--   quoting 160.52. Stored history: 310 rows, 2025-08-18 to 2026-11-09, and
--   nothing after. There are no sessions left to fetch.
--   Recorded in scripts/market-data-exceptions.mjs on 2026-12-11.
--
-- AVB (asset d1c3e94d-49fb-40e5-b197-c1da14f6fe7f, "AvalonBay Communities, Inc.")
--   Delisted on or about 2026-08-14. The provider carries it as `AVB:DL` with
--   a final price of 184.06 on that date and no session after it.
--   Stored history: 256 rows, 2025-08-18 to 2026-08-24, last close 68.14.
--   Recorded in scripts/market-data-exceptions.mjs on 2026-11-07.
--
-- ── Affected rows, counted on production 2026-12-12 ──────────────────────
--
--   assets                 2 rows updated (one per symbol)
--   portfolio_holdings     0 rows updated. For context, NOT for change:
--                          ROKU 34 rows / 29 portfolios / 214,800 shares,
--                               of which 1 row (300 sh) is the Tesseract
--                               tenant and 33 are the seeded demo corpus;
--                          AVB  2 rows / 1 portfolio / 44,702.48 shares,
--                               all in Tesseract's "Vision Fund 10K".
--   price_history_cache    0 rows updated.
--
-- ── Two things this does NOT fix, stated so nobody assumes otherwise ──────
--
-- 1. `public.assets` holds ONE row per symbol, shared by every organization.
--    So this is global: it is not possible to mark ROKU delisted for the demo
--    tenants and leave it active for the Tesseract tenant. A per-tenant answer
--    would require a holdings restatement, which was explicitly excluded.
--
-- 2. THE VALUATION STAYS WRONG. ROKU falls through to the undated
--    `assets.current_price` of 68.50 against a terminal 160.52 -- a 57%
--    understatement of a held position. Marking the asset delisted removes it
--    from the freshness universe (`heldSymbols()` excludes delisted names) and
--    from the price backfill; it does not restate the position. The honest fix
--    is a `corporate_actions` row plus reconciliation, and that needs its own
--    approval. Until then the number on screen is still understated, and the
--    position is now also excluded from the check that was complaining about
--    it. That trade is the direct consequence of "no holdings restatement" and
--    is the reason this file says so twice.
--
-- Reversible by rollback/05-roku-avb-lifecycle-rollback.sql, which restores
-- all three columns to NULL. No data is destroyed; the columns are NULL today.
-- ===========================================================================

begin;

-- ── Pre-conditions. Any mismatch aborts before the write. ────────────────
do $$
declare
  v_roku_symbol text;
  v_avb_symbol  text;
  v_already     int;
begin
  select symbol into v_roku_symbol from public.assets
    where id = '568ede10-49b9-4f68-bc76-2c165f570359';
  select symbol into v_avb_symbol from public.assets
    where id = 'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f';

  if v_roku_symbol is distinct from 'ROKU' then
    raise exception 'ABORT: 568ede10... is %, not ROKU', coalesce(v_roku_symbol, '(no row)');
  end if;
  if v_avb_symbol is distinct from 'AVB' then
    raise exception 'ABORT: d1c3e94d... is %, not AVB', coalesce(v_avb_symbol, '(no row)');
  end if;

  -- Both are NULL on production as measured 2026-12-12. A non-NULL value means
  -- somebody has already acted and this script's premise is stale.
  select count(*) into v_already from public.assets
   where id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f')
     and lifecycle_status is not null;
  if v_already > 0 then
    raise exception 'ABORT: % of the 2 assets already carry a lifecycle_status. Re-verify before writing.', v_already;
  end if;

  -- The value has to be in the live CHECK vocabulary. Asserted rather than
  -- trusted: src/types/database.ts has carried a wrong vocabulary for this
  -- column before, so the database is the only authority worth asking.
  if not exists (
    select 1 from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public' and t.relname = 'assets'
       and c.conname like '%lifecycle%'
       and pg_get_constraintdef(c.oid) like '%''delisted''%'
  ) then
    raise exception 'ABORT: assets.lifecycle_status CHECK does not permit ''delisted''.';
  end if;
end $$;

-- ── Capture the blast-radius baseline inside the transaction. ────────────
create temporary table _05_baseline on commit drop as
select
  (select count(*) from public.portfolio_holdings ph
     where ph.asset_id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                           'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f'))        as holding_rows,
  (select coalesce(sum(ph.shares), 0) from public.portfolio_holdings ph
     where ph.asset_id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                           'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f'))        as holding_shares,
  (select coalesce(sum(ph.price), 0) from public.portfolio_holdings ph
     where ph.asset_id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                           'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f'))        as holding_price_sum,
  (select count(*) from public.price_history_cache
     where upper(symbol) in ('ROKU', 'AVB'))                               as price_rows,
  (select count(*) from public.assets)                                     as assets_total,
  (select count(*) from public.assets where lifecycle_status is not null)  as assets_with_lifecycle;

-- ── The write. Three columns, two rows. ─────────────────────────────────
update public.assets
   set lifecycle_status   = 'delisted',
       lifecycle_checked_at = now(),
       lifecycle_note     = 'Acquired by Fox; merger completed 2026-11-06. '
                            'Nasdaq halted the Class A shares before the '
                            '2026-11-09 open and Roku filed to deregister. '
                            'Each eligible share converted into 0.9799 FOX '
                            'Class A shares plus $95.30 cash. Terminal '
                            'observed close 160.52 (2026-11-06). LIFECYCLE '
                            'ONLY: no holdings restatement and no price '
                            'history change was authorized, so the position '
                            'is still valued off the undated current_price '
                            'of 68.50 and remains understated.'
 where id = '568ede10-49b9-4f68-bc76-2c165f570359';

update public.assets
   set lifecycle_status   = 'delisted',
       lifecycle_checked_at = now(),
       lifecycle_note     = 'Delisted on or about 2026-08-14. The provider '
                            'carries it as AVB:DL with a final price of '
                            '184.06 on that date and no session after it. '
                            'LIFECYCLE ONLY: no holdings restatement and no '
                            'price history change was authorized. The stored '
                            'series (256 rows, 2025-08-18 to 2026-08-24, '
                            'roughly 57-194 with one 184.06 row in the '
                            'middle) is separately implausible against a '
                            '52-week range of 160-216 and is NOT corrected '
                            'here.'
 where id = 'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f';

-- ── Post-conditions. Both families: the intended change AND the blast radius.
do $$
declare
  b record;
  v_changed int;
begin
  select * into b from _05_baseline;

  select count(*) into v_changed from public.assets
   where id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f')
     and lifecycle_status = 'delisted'
     and lifecycle_checked_at is not null
     and lifecycle_note is not null;
  if v_changed <> 2 then
    raise exception 'ABORT: expected 2 assets delisted, found %', v_changed;
  end if;

  -- Isolation: no OTHER asset gained a lifecycle_status.
  if (select count(*) from public.assets where lifecycle_status is not null)
     <> b.assets_with_lifecycle + 2 then
    raise exception 'ABORT: lifecycle_status changed on rows outside the two named assets.';
  end if;
  if (select count(*) from public.assets) <> b.assets_total then
    raise exception 'ABORT: the assets row count moved. Nothing here inserts or deletes.';
  end if;

  -- The explicit "no holdings restatement, no price change" guarantee.
  if (select count(*) from public.portfolio_holdings ph
        where ph.asset_id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                              'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f'))
     <> b.holding_rows then
    raise exception 'ABORT: holding row count changed.';
  end if;
  if (select coalesce(sum(ph.shares), 0) from public.portfolio_holdings ph
        where ph.asset_id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                              'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f'))
     <> b.holding_shares then
    raise exception 'ABORT: holding shares changed. This script must not restate holdings.';
  end if;
  if (select coalesce(sum(ph.price), 0) from public.portfolio_holdings ph
        where ph.asset_id in ('568ede10-49b9-4f68-bc76-2c165f570359',
                              'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f'))
     <> b.holding_price_sum then
    raise exception 'ABORT: holding price changed. This script must not restate holdings.';
  end if;
  if (select count(*) from public.price_history_cache
        where upper(symbol) in ('ROKU', 'AVB')) <> b.price_rows then
    raise exception 'ABORT: price history row count changed.';
  end if;

  raise notice '05 OK: ROKU and AVB marked delisted. Holdings and price history untouched.';
end $$;

commit;

-- ── Verification to run after the commit ────────────────────────────────
-- select symbol, lifecycle_status, lifecycle_checked_at, left(lifecycle_note, 60)
--   from public.assets
--  where id in ('568ede10-49b9-4f68-bc76-2c165f570359',
--               'd1c3e94d-49fb-40e5-b197-c1da14f6fe7f');
--
-- Then run `npm run audit:market-data-freshness` (or whatever the current
-- freshness command is) and confirm ROKU and AVB no longer appear as
-- ingestion failures AND no longer appear as applied exceptions -- the
-- exception list fails when an entry is no longer needed, which is how it
-- tells you this script worked. Both entries in
-- scripts/market-data-exceptions.mjs become removable once this is applied;
-- removing them is a separate PR.
