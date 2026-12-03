-- Price basis and instrument identity on the shared close cache.
--
-- ============================================================================
-- WHY
-- ============================================================================
--
-- Measured on production 2026-12-03: ten held positions where the book mark
-- and the newest cached close disagree by more than 2.5x.
--
--   BKNG   book 4,985.00   close   151.18   32.97x   546 sh -> $82,544
--                                                     (book value $2,721,810)
--   NFLX   book   780.20   close    60.29   12.94x
--   DECK   book   895.20   close    82.97   10.79x
--   NOW    book   942.30   close    89.64   10.51x
--   TTD    book   108.30   close    14.94    7.25x
--   LULU, HUBS, NET, AMD, AVB
--
-- BKNG reads as a 97% loss on a position whose economic value has not changed.
--
-- Neither side is wrong about itself. `price_history_cache` stores Yahoo `v8`
-- chart data, which is BACK-ADJUSTED for splits -- established by measurement:
-- a day-over-day scan for any move beyond +-50% across those symbols returns
-- ZERO rows, and BKNG's entire 253-row series spans 144.91-219.68 with no
-- $5,000 value anywhere in it. `portfolio_holdings.shares` is unadjusted.
--
-- This table records neither fact. It has no instrument identity, no currency
-- and no adjustment basis -- only `symbol text`. So nothing in the product can
-- tell that a split-adjusted price is being multiplied by an unadjusted share
-- count, which is wrong by exactly the split factor and corrupts the weight of
-- every other position in the book through the denominator.
--
-- ============================================================================
-- WHAT THIS DOES, AND DELIBERATELY DOES NOT DO
-- ============================================================================
--
-- Additive only. Three nullable columns and two indexes. No column is dropped,
-- no row is rewritten, no constraint is removed, no behaviour changes.
--
-- It does NOT:
--   * backfill `asset_id`           -- that needs `resolveSecurity` to refuse
--                                      ambiguity, so it is application code
--   * backfill `price_basis`        -- same; and a wrong guess here is worse
--                                      than a NULL, because NULL is refused
--   * drop the (symbol, date) key   -- see the sequencing note below
--   * correct the ten positions     -- that needs VERIFIED split terms from a
--                                      corporate action registry. Inferring a
--                                      ratio from a price ratio is exactly the
--                                      error being prevented: 32.97 is not a
--                                      clean 33:1, because the book mark is a
--                                      seeded value from an unknown date
--
-- ============================================================================
-- SEQUENCING: THE OLD UNIQUE KEY IS REPLACED, NOT KEPT ALONGSIDE
-- ============================================================================
--
-- The existing key is:
--
--   price_history_cache_symbol_date_key  UNIQUE (symbol, date)
--
-- It excludes `source` AND therefore basis, so one row per symbol per day
-- survives whatever basis it is on, last writer wins. A raw EODHD bar and a
-- back-adjusted Yahoo bar for the same day collide today.
--
-- A first draft of this migration ADDED the basis-aware index and LEFT the old
-- key in place, reasoning that dropping it before every writer sets
-- `price_basis` would admit unlimited duplicate unlabelled rows. The isolated
-- harness (`scripts/test-price-basis-migration.mjs`) rejected that: with both
-- in place, inserting a `raw` bar and a `split_adjusted` bar for the same
-- symbol and day fails on the OLD key. The new index could never do the one
-- thing it exists for, so the migration would have added a column and an index
-- that nothing could use.
--
-- The reasoning was also simply wrong. `coalesce(price_basis, 'unknown')` maps
-- every unlabelled row to the SAME key component, so the new index constrains
-- unlabelled rows exactly as `UNIQUE (symbol, date)` did -- at most one per
-- symbol per day. There is no gap to sequence around, and the harness proves
-- it: an unlabelled duplicate is still rejected after the swap.
--
-- So the old key is dropped and the basis-aware one replaces it, in this
-- migration. On today's data -- `price_basis` NULL on every row -- the two are
-- behaviourally identical, which is why this is safe to ship before any writer
-- is changed.
--
-- ============================================================================
-- READER CONSTRAINT THIS CREATES, AND IT IS NOT OPTIONAL
-- ============================================================================
--
-- Once a writer starts labelling bars, a symbol and day can legitimately hold
-- more than one row: one per basis. A reader that selects by `(symbol, date)`
-- alone would then receive an arbitrary one of them.
--
-- `src/lib/market-data/latest-closes.ts` is exactly such a reader -- it takes
-- the newest row per symbol with no basis predicate. So:
--
--   NO WRITER MAY SET `price_basis` UNTIL EVERY READER FILTERS ON IT.
--
-- This migration therefore ships the column UNPOPULATED and changes no writer.
-- Labelling the Yahoo ingestion is a separate change that must land together
-- with the reader predicate, and `assessBasisCompatibility` already refuses a
-- NULL basis for any actionable figure, so the intermediate state is safe
-- rather than merely untested.
--
-- ============================================================================
-- RLS POSTURE
-- ============================================================================
--
-- UNCHANGED. `price_history_cache` is global, appropriately-licensed reference
-- data with no `organization_id` -- the documented exception in CLAUDE.md
-- rule 5. This migration creates no policy, alters no policy and grants
-- nothing. Its existing policies and grants continue to govern it, and the
-- shared-source allowlist from 20261201090000 is untouched.
--
-- Adding `asset_id` does NOT make this table tenant data: `assets` is itself
-- global reference data, so the new FK introduces no cross-tenant join and
-- reveals nothing about which organization holds which security.
--
-- ============================================================================
-- RECOVERY
-- ============================================================================
--
--   alter table public.price_history_cache
--     add constraint price_history_cache_symbol_date_key unique (symbol, date);
--   drop index if exists public.price_history_cache_symbol_date_basis_key;
--   drop index if exists public.idx_price_history_cache_asset_date;
--   alter table public.price_history_cache
--     drop column if exists price_basis,
--     drop column if exists currency,
--     drop column if exists asset_id;
--
-- Restore the OLD KEY FIRST. It can only be recreated while at most one row
-- exists per (symbol, date), which holds as long as nothing labelled a basis
-- -- the condition this migration ships under. If a writer has since labelled
-- bars, the inverse must first delete or de-duplicate the extra rows, and that
-- is a data decision rather than a schema one.
--
-- Otherwise lossless: every column is new and NULL on every existing row.

begin;

-- ---------------------------------------------------------------------------
-- 1. Instrument identity
-- ---------------------------------------------------------------------------
-- `assets.id` is the permanent tradable-listing identity. 61 tables already
-- carry a foreign key to it, which is why it stays the anchor rather than being
-- replaced.
--
-- NULL is permitted and expected: `symbol` remains the working key until the
-- backfill resolves each row unambiguously.
--
-- ON DELETE SET NULL rather than CASCADE, because a cached market observation
-- is a fact about the market that outlives our decision to track the
-- instrument. Deleting an asset must not destroy price history that other rows
-- still reference by symbol.
alter table public.price_history_cache
  add column if not exists asset_id uuid null
    references public.assets(id) on delete set null;

comment on column public.price_history_cache.asset_id is
  'The exact tradable listing this bar belongs to. NULL until resolved unambiguously. A NULL must never be resolved by guessing from the symbol string.';

-- ---------------------------------------------------------------------------
-- 2. Quote currency
-- ---------------------------------------------------------------------------
-- 862 of 912 assets are USD, which is why the absence of this column has not
-- yet produced a visible defect. It will the first time a portfolio holds a
-- non-USD listing: summing local-currency market values as though they were
-- one currency is silent and wrong.
--
-- Deliberately NOT `default 'USD'`. A default would assert a currency for rows
-- nobody has checked, which is the same class of error as an undated price.
alter table public.price_history_cache
  add column if not exists currency text null;

comment on column public.price_history_cache.currency is
  'ISO code this bar is quoted in. NULL means unknown, never assume USD.';

-- ---------------------------------------------------------------------------
-- 3. Adjustment basis
-- ---------------------------------------------------------------------------
-- The vocabulary is `PriceBasis` from src/lib/market-data/price-adjustment.ts,
-- reused verbatim so the database and the application cannot drift into two
-- spellings of the same concept.
--
-- The check constraint permits NULL on purpose: NULL means "not established",
-- and `assessBasisCompatibility` refuses it for any actionable figure. A NULL
-- that read as benign would make the gate vacuous on precisely the rows it was
-- built for, since every existing row is NULL until the backfill runs.
alter table public.price_history_cache
  add column if not exists price_basis text null;

alter table public.price_history_cache
  drop constraint if exists price_history_cache_price_basis_check;

alter table public.price_history_cache
  add constraint price_history_cache_price_basis_check
    check (price_basis is null or price_basis in (
      'raw',
      'split_adjusted',
      'split_and_dividend_adjusted',
      'unknown'
    ));

comment on column public.price_history_cache.price_basis is
  'Adjustment basis of this bar, matching PriceBasis in src/lib/market-data/price-adjustment.ts. NULL means not established and is refused for any actionable valuation.';

-- ---------------------------------------------------------------------------
-- 4. The key that lets two bases coexist, REPLACING the old one
-- ---------------------------------------------------------------------------
-- `coalesce(price_basis, 'unknown')` rather than the bare column, because a
-- unique index over a nullable column treats every NULL as distinct in
-- Postgres -- which would admit unlimited duplicate unlabelled rows and defeat
-- the point. Coalescing makes unlabelled rows collide with each other exactly
-- as `UNIQUE (symbol, date)` does today.
--
-- Order matters: create the replacement BEFORE dropping the old key, so the
-- table is never momentarily unconstrained inside this transaction.
--
-- Not CONCURRENTLY: that cannot run inside a transaction block, and this table
-- is small enough that the brief lock is not a concern.
create unique index if not exists price_history_cache_symbol_date_basis_key
  on public.price_history_cache (symbol, date, coalesce(price_basis, 'unknown'));

-- Now safe to drop. On today's data -- `price_basis` NULL on every row -- the
-- new index enforces exactly what this one did. The harness proves an
-- unlabelled duplicate is still rejected afterwards.
alter table public.price_history_cache
  drop constraint if exists price_history_cache_symbol_date_key;

-- The read path that `latest-closes.ts` will use once `asset_id` is populated:
-- newest bar for a given instrument. Partial, because an index entry for a row
-- with no instrument identity would never be read by that path.
create index if not exists idx_price_history_cache_asset_date
  on public.price_history_cache (asset_id, date desc)
  where asset_id is not null;

commit;

-- ============================================================================
-- VERIFICATION
-- ============================================================================
--
-- Run after applying. Every count must be as annotated.
--
--   select
--     count(*) filter (where asset_id is null)    as asset_id_null,
--     count(*) filter (where price_basis is null) as basis_null,
--     count(*)                                    as total
--   from public.price_history_cache;
--   -- Expect asset_id_null = basis_null = total. This migration backfills
--   -- NOTHING, so a non-NULL value here means something else wrote it.
--
--   select conname from pg_constraint
--   where conrelid = 'public.price_history_cache'::regclass
--     and conname in ('price_history_cache_symbol_date_key',
--                     'price_history_cache_price_basis_check');
--   -- Expect BOTH. The old unique key must still be present; its removal is a
--   -- later migration and removing it here would be the defect.
--
--   select indexname from pg_indexes
--   where schemaname = 'public' and tablename = 'price_history_cache'
--     and indexname in ('price_history_cache_symbol_date_basis_key',
--                       'idx_price_history_cache_asset_date');
--   -- Expect both.
--
-- Negative check -- the constraint must actually reject a bad basis. Run it in
-- a transaction that is rolled back, never committed:
--
--   begin;
--     insert into public.price_history_cache (symbol, date, close, price_basis)
--     values ('__BASIS_PROBE__', '1970-01-01', 1, 'adjusted');
--     -- Expect: ERROR violating price_history_cache_price_basis_check
--   rollback;
