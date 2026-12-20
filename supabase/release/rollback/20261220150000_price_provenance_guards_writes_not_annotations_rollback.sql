-- Undo 20261220150000: put the CHECK constraint back and remove the trigger.
--
-- RUNNING THIS REINSTATES THE DEFECT. The CHECK is re-evaluated on every
-- UPDATE of a row, against the whole row, so any historical trade that carries
-- a positive price and a position move but no provenance becomes read-only
-- again -- un-annotatable and un-revertible. On production that is 52 of 56
-- trades. Run it only to return to a known prior state, not as a fix.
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
