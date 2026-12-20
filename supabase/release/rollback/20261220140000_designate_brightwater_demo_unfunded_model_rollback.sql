-- Undo 20261220140000: return the Brightwater demonstration portfolio's
-- funding treatment to undeclared.
--
-- After this runs, target-weight approvals on that book are REFUSED again by
-- the execution boundary ("has no cash line and no declared funding
-- treatment"). That is the fail-closed state, not a broken one -- but it does
-- mean the demonstration cannot approve a weight target until the declaration
-- is restored.
--
-- Restores the exact pre-image measured on staging on 2026-12-20:
--   funding_model = NULL
--
-- It touches ONE column on ONE row and nothing else. No cash row is removed,
-- no holding, balance, trade, decision or execution record changes.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_portfolio CONSTANT uuid := '30672fe3-6d6e-4e62-99f6-dd81d6d58755';
  v_org       CONSTANT uuid := '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75';
  v_rows      int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.portfolios WHERE id = v_portfolio) THEN
    RAISE NOTICE 'Portfolio % is not present in this database; nothing to undo.', v_portfolio;
    RETURN;
  END IF;

  UPDATE public.portfolios
     SET funding_model = NULL
   WHERE id = v_portfolio
     AND organization_id = v_org;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'EXPECTED EXACTLY ONE ROW, UPDATED %.', v_rows;
  END IF;
END
$$;

-- Non-vacuity: this must FAIL if the declaration is still in place. A rollback
-- that reports success while leaving the thing it claims to remove is the
-- defect class this project keeps finding, so the check is asserted rather
-- than assumed.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.portfolios
     WHERE id = '30672fe3-6d6e-4e62-99f6-dd81d6d58755'::uuid
       AND funding_model IS NOT NULL
  ) THEN
    RAISE EXCEPTION
      'ROLLBACK INCOMPLETE: the Brightwater portfolio still carries a funding_model.';
  END IF;
  RAISE NOTICE 'Rolled back: funding_model is NULL again. Weight-target approvals on this book are refused until it is redeclared.';
END
$$;

COMMIT;
