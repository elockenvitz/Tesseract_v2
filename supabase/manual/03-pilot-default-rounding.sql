-- ============================================================================
-- Make a new portfolio's rounding default match the documented pilot policy
-- ============================================================================
--
-- NOT APPLIED BY CLAUDE. Production DDL; runs only through the normal
-- authorized migration process with a human approving this exact statement.
--
-- ── The divergence this closes ──────────────────────────────────────────────
--
-- Two code paths size a trade, and they disagree by construction:
--
--   Trade Lab            reads `portfolios.rounding_config`
--   decision approval    uses `PILOT_ROUNDING`, a hardcoded literal in
--                        `src/lib/decisions/accept-sizing.ts`
--
--   PILOT_ROUNDING                     round_direction: 'toward_zero'
--   portfolios.rounding_config DEFAULT round_direction: 'nearest'
--
-- The column default was set in `20260207000000_add_trade_lab_v3_variants.sql`
-- and is where all 40 current rows got `nearest`. So a NEW pilot portfolio is
-- born rounding `nearest` in Trade Lab while the approval path rounds
-- `toward_zero` on the same book -- which is the documented pilot
-- configuration not being what a new pilot actually gets.
--
-- `accept-sizing.ts` already carries a comment admitting this:
--
--   "No portfolio-level rounding config is read anywhere on this path; when
--    one exists it belongs here rather than as a second literal somewhere
--    else."
--
-- One exists. Reading it is the companion code change; this migration makes
-- the stored value a new portfolio starts from agree with the documented
-- policy, so the two paths cannot disagree on a fresh book.
--
-- ── Scope: FUTURE rows only ─────────────────────────────────────────────────
--
-- `ALTER COLUMN ... SET DEFAULT` changes what a row gets when the column is
-- omitted on INSERT. It does NOT rewrite existing rows -- Postgres does not
-- backfill a changed default -- so all 40 current portfolios keep `nearest`,
-- which is what the instruction requires ("do not globally change all 40").
--
-- Deliberately NOT paired with an UPDATE. Pairing them is the mistake: it
-- would read as one tidy migration and would silently change 38 books outside
-- the approved scope, the personal organization's 9 included.
--
-- ── Verified read-only against production ───────────────────────────────────
--
--   portfolios                                        40 rows
--   round_direction = 'nearest'                       40
--   round_direction = 'toward_zero'                    0
--   asset_rounding_configs (per-asset overrides)       0 rows
--
-- So no per-asset override competes with the default, and nothing currently
-- relies on the default being `nearest` other than by having inherited it.
--
-- ── Compatibility ───────────────────────────────────────────────────────────
--
-- The column stays `JSONB NOT NULL`. The new default is the same object shape
-- with one key's value changed, so every reader that parses
-- `rounding_config` keeps parsing it. `RoundingConfig` in `src/types/trading.ts`
-- types `round_direction` as 'nearest' | 'up' | 'down' | 'toward_zero', and
-- `normalize-sizing.ts` handles all four, so `toward_zero` is a value the
-- application already understands rather than a new one.
--
-- ── Locking and availability ────────────────────────────────────────────────
--
-- `SET DEFAULT` is a catalog-only change. It takes ACCESS EXCLUSIVE on
-- `portfolios` for the duration, but rewrites no rows and does not scan the
-- table, so it is sub-millisecond at any row count. It briefly blocks readers
-- of `portfolios`; at this size that is not a maintenance-window event.
--
-- ── Rollback ────────────────────────────────────────────────────────────────
--
-- The DOWN statement restores the prior default verbatim. Instant, no data
-- change. What rollback does NOT undo: any portfolio CREATED while the new
-- default was in force keeps `toward_zero`, because it is a stored row value
-- by then, not a default. That is the same property every default change has,
-- and it is why the DOWN is accompanied by a query to find such rows rather
-- than a blind UPDATE.
--
-- ============================================================================

begin;

-- Guard: fail if the current default is not the one this migration expects to
-- replace. If somebody already changed it, the reasoning above is stale.
do $$
declare
  cur text;
begin
  select column_default into cur
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'portfolios'
    and column_name = 'rounding_config';

  if cur is null or cur not like '%nearest%' then
    raise exception
      'expected the current default to specify round_direction nearest, found: %', cur;
  end if;
end $$;

alter table portfolios
  alter column rounding_config
  set default '{"lot_size": 1, "min_lot_behavior": "round", "round_direction": "toward_zero"}'::jsonb;

comment on column portfolios.rounding_config is
  'Default lot rounding configuration for this portfolio. round_direction defaults to toward_zero to match the documented pilot policy (PILOT_ROUNDING in src/lib/decisions/accept-sizing.ts); existing rows were deliberately not rewritten.';

-- Post-check: the default changed, and no existing row was rewritten.
do $$
declare
  cur text;
  rewritten int;
begin
  select column_default into cur
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'portfolios'
    and column_name = 'rounding_config';

  if cur is null or cur not like '%toward_zero%' then
    raise exception 'post-check: default was not set, reads: %', cur;
  end if;

  -- Every pre-existing row must still read nearest. A non-zero count here
  -- would mean the migration rewrote data, which it must not.
  select count(*) into rewritten
  from portfolios
  where rounding_config->>'round_direction' <> 'nearest';

  if rewritten <> 0 then
    raise exception
      'post-check: % existing row(s) no longer read nearest; this migration must not rewrite data', rewritten;
  end if;
end $$;

commit;

-- ============================================================================
-- DOWN -- rollback
-- ============================================================================
-- begin;
-- alter table portfolios
--   alter column rounding_config
--   set default '{"lot_size": 1, "min_lot_behavior": "round", "round_direction": "nearest"}'::jsonb;
-- commit;
--
-- Then find any portfolio created while the new default was in force, and
-- decide per row rather than updating blindly:
--
--   select id, name, organization_id, created_at, rounding_config
--   from portfolios
--   where rounding_config->>'round_direction' = 'toward_zero'
--     and id not in (
--       '5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5',
--       'b7764e0d-add9-4a28-902b-5c91574213cc'
--     )
--   order by created_at;
