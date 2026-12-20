-- Undo 20261220150000: put the CHECK constraint back and remove the trigger.
--
-- RUNNING THIS REINSTATES THE DEFECT. The CHECK is re-evaluated on every
-- UPDATE of a row, against the whole row, so any historical trade that carries
-- a positive price and a position move but no provenance becomes read-only
-- again -- un-annotatable and un-revertible. On production that is 52 of 56
-- trades. Run it only to return to a known prior state, not as a fix.
--
-- ── WHAT THIS DOES *NOT* UNDO, AND WHY ──────────────────────────────────────
--
-- 20261220150000 also creates price_basis, price_as_of and price_gated, their
-- comments, and accepted_trades_price_gated_idx, so that production can apply
-- one file instead of two and never commit the blocking CHECK. This rollback
-- leaves all of that in place, deliberately:
--
--   * Dropping the three columns would DESTROY the provenance recorded for
--     every trade committed through the execution boundary since the release.
--     That is data loss, not a rollback.
--   * The columns are additive and nullable. Nothing is harmed by their
--     presence, and 20261211170000 would recreate them with
--     `add column if not exists` anyway.
--
-- So the reachable prior state is "the CHECK is in force and the columns
-- exist" -- which is exactly the state 20261211170000 leaves behind. If the
-- intent is to return production to its true pre-release shape, with no
-- provenance columns at all, that is a separate, destructive operation and it
-- needs its own authorization; it is not this file.
--
-- ON PRODUCTION, READ THIS FIRST: restoring the CHECK while the 52
-- contaminated trades are still contaminated re-freezes them. If the goal is
-- to back out the release, prefer rolling back the EXECUTION BOUNDARY
-- (20261219220000) and leaving this correction in place -- the boundary is
-- what writes provenance; this file is what keeps the historical record
-- maintainable. Rolling back the wrong one of the two is how containment's
-- written promise gets broken a second time.
-- ============================================================================

BEGIN;

-- The constraint is restored BEFORE the trigger is dropped, so the invariant
-- is never unenforced in between. NOT VALID, exactly as 20261211170000 wrote
-- it, so existing rows are not scanned.
ALTER TABLE public.accepted_trades
  DROP CONSTRAINT IF EXISTS accepted_trades_price_provenance;

ALTER TABLE public.accepted_trades
  ADD CONSTRAINT accepted_trades_price_provenance CHECK (
    price_at_acceptance is null
    or price_at_acceptance <= 0
    or (target_shares is null and delta_shares is null)
    or (
      price_basis is not null
      and price_basis in ('live_quote', 'stored_close', 'book_mark')
      and (price_basis = 'book_mark' or price_as_of is not null)
      and (price_basis <> 'book_mark' or (price_as_of is null and price_gated is true))
    )
  ) not valid;

DROP TRIGGER IF EXISTS accepted_trade_price_provenance_trg ON public.accepted_trades;
DROP FUNCTION IF EXISTS public.enforce_accepted_trade_price_provenance();

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgname = 'accepted_trade_price_provenance_trg'
       AND tgrelid = 'public.accepted_trades'::regclass
       AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'ROLLBACK INCOMPLETE: the trigger is still present.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'accepted_trades_price_provenance'
       AND conrelid = 'public.accepted_trades'::regclass
  ) THEN
    RAISE EXCEPTION 'ROLLBACK INCOMPLETE: the CHECK constraint was not restored, so the invariant is UNENFORCED.';
  END IF;

  RAISE NOTICE 'Rolled back to the CHECK constraint. Historical trades without provenance are read-only again.';
END
$$;

COMMIT;
