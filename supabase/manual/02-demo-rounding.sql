-- ============================================================================
-- Set the two Tesseract Demo portfolios to toward_zero rounding
-- ============================================================================
--
-- NOT APPLIED BY CLAUDE. This is production DML and runs only through the
-- normal authorized migration process, with a human approving this exact
-- statement. The MCP connection used to verify everything below is read-only
-- (`transaction_read_only` = on, confirmed by reading it, never by attempting
-- a write).
--
-- ── Why only these two ──────────────────────────────────────────────────────
--
-- All 40 production portfolios store `round_direction: "nearest"`, inherited
-- from the column default added in 20260207000000. #386 makes the sizing
-- engine honour whatever is configured, so until a row changes, nothing
-- changes. The approved scope is the two Tesseract Demo portfolios ONLY.
--
-- Explicitly NOT touched:
--   - the 9 portfolios in `Tesseract` (4b4713e8-d5da-4dc9-a465-c06a71248a12),
--     the personal organization. Separate approval required, per instruction.
--   - the other 29 organizations' portfolios.
--
-- The WHERE clause is keyed on BOTH the organization id and the two explicit
-- portfolio ids, so a mistyped organization cannot widen it and a renamed
-- portfolio cannot narrow it. It is not keyed on `name`, which is mutable.
--
-- ── Identifiers, verified read-only against production ──────────────────────
--
--   organization  Tesseract Demo   af5ca65e-e645-4ec9-8d78-f7ead9ec6832
--                 (exactly 2 portfolios; confirmed by count)
--
--   portfolio     Concentrated Quality   5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5
--                 created 2026-11-29 18:30:59.168336+00
--   portfolio     Global Equity Core     b7764e0d-add9-4a28-902b-5c91574213cc
--                 created 2026-11-29 18:30:58.747249+00
--
-- ── Before and after ────────────────────────────────────────────────────────
--
--   BEFORE (both rows, identical):
--     {"lot_size": 1, "round_direction": "nearest", "min_lot_behavior": "round"}
--
--   AFTER (both rows):
--     {"lot_size": 1, "round_direction": "toward_zero", "min_lot_behavior": "round"}
--
-- Only `round_direction` changes. `lot_size` and `min_lot_behavior` are
-- preserved by using `jsonb_set` rather than writing a whole new object: a
-- replacement literal would silently drop any key added to these rows between
-- now and the apply.
--
-- ── What this does NOT do ───────────────────────────────────────────────────
--
-- It does not touch `accepted_trades`, `portfolio_holdings`, or any other
-- record of a committed or executed quantity. Rounding configuration is read
-- when a trade is SIZED; it is not re-applied to history. Every previously
-- committed and executed quantity stays exactly as recorded.
--
-- It also does not change `asset_rounding_configs`, which is empty (0 rows),
-- so no per-asset override competes with this.
--
-- ── Expected effect, with the arithmetic ────────────────────────────────────
--
-- `toward_zero` truncates toward zero for both signs; `nearest` rounds half
-- away from zero. On whole-share lots (lot_size 1) the two differ whenever the
-- unrounded quantity has a fractional part at or above 0.5:
--
--   buy  246.7 shares   nearest -> 247    toward_zero -> 246   (1 fewer bought)
--   sell -246.7 shares  nearest -> -247   toward_zero -> -246  (1 fewer sold)
--
-- So the position moves slightly less than the target in both directions,
-- which is the conservative reading of a target and the reason toward_zero was
-- specified. An explicitly authorized FULL EXIT is unaffected: #386 bypasses
-- rounding entirely for a full liquidation, so no residual share is left
-- behind regardless of direction.
--
-- ── Locking and availability ────────────────────────────────────────────────
--
-- A two-row UPDATE on a 40-row table by primary key. It takes a ROW EXCLUSIVE
-- lock on `portfolios` and row locks on two rows. Sub-millisecond. It blocks
-- nothing a reader does and needs no maintenance window.
--
-- ── Rollback ────────────────────────────────────────────────────────────────
--
-- The DOWN statement at the bottom restores `nearest` on exactly these two
-- rows, is keyed identically, and is equally instant. There is no data loss to
-- recover from: the only field written is one JSON key whose prior value is
-- recorded above in this file. Reversible without a backup.
--
-- ============================================================================

begin;

-- Guard 1: fail loudly if the two rows are not where this migration expects.
-- Without this an id typo would update 0 rows and report success.
do $$
declare
  n int;
begin
  select count(*) into n
  from portfolios
  where organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
    and id in (
      '5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5',
      'b7764e0d-add9-4a28-902b-5c91574213cc'
    );
  if n <> 2 then
    raise exception
      'expected exactly 2 Tesseract Demo portfolios, found %. Refusing to proceed.', n;
  end if;
end $$;

-- Guard 2: fail loudly if the BEFORE value is not what was reviewed. If
-- somebody has already changed these rows, this migration's recorded
-- before/after is wrong and a human should look rather than have it
-- overwritten.
do $$
declare
  n int;
begin
  select count(*) into n
  from portfolios
  where id in (
      '5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5',
      'b7764e0d-add9-4a28-902b-5c91574213cc'
    )
    and rounding_config->>'round_direction' = 'nearest';
  if n <> 2 then
    raise exception
      'expected both rows to read round_direction=nearest, % do. Refusing to proceed.', n;
  end if;
end $$;

-- The change itself. `jsonb_set` so lot_size and min_lot_behavior survive.
update portfolios
set rounding_config = jsonb_set(
      rounding_config,
      '{round_direction}',
      '"toward_zero"'::jsonb,
      true
    )
where organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and id in (
    '5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5',
    'b7764e0d-add9-4a28-902b-5c91574213cc'
  );

-- Guard 3: prove the AFTER state before committing, and prove the blast
-- radius. If any other portfolio reads toward_zero, this transaction touched
-- something it should not have.
do $$
declare
  changed int;
  leaked  int;
begin
  select count(*) into changed
  from portfolios
  where id in (
      '5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5',
      'b7764e0d-add9-4a28-902b-5c91574213cc'
    )
    and rounding_config->>'round_direction' = 'toward_zero'
    and rounding_config->>'lot_size' = '1'
    and rounding_config->>'min_lot_behavior' = 'round';

  select count(*) into leaked
  from portfolios
  where rounding_config->>'round_direction' = 'toward_zero'
    and id not in (
      '5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5',
      'b7764e0d-add9-4a28-902b-5c91574213cc'
    );

  if changed <> 2 then
    raise exception 'post-check: expected 2 rows at toward_zero with lot_size and min_lot_behavior intact, found %', changed;
  end if;
  if leaked <> 0 then
    raise exception 'post-check: % portfolio(s) outside the approved scope read toward_zero', leaked;
  end if;
end $$;

commit;

-- ============================================================================
-- DOWN -- rollback. Run this statement alone to revert.
-- ============================================================================
-- begin;
-- update portfolios
-- set rounding_config = jsonb_set(
--       rounding_config, '{round_direction}', '"nearest"'::jsonb, true
--     )
-- where organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
--   and id in (
--     '5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5',
--     'b7764e0d-add9-4a28-902b-5c91574213cc'
--   );
-- commit;
