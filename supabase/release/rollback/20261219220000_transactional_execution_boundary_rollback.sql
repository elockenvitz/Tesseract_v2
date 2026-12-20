-- ============================================================================
-- Rollback for 20261219220000_transactional_execution_boundary.sql
--
-- WHAT THIS DOES NOT DO, AND WHY.
--
-- It drops the two new functions and the duplicate-execution index. It does
-- NOT restore `authenticated`'s INSERT on accepted_trades or its EXECUTE on
-- apply_trade_to_holdings. Those were removed by the CONTAINMENT migration
-- (20261219210000), which has its own rollback script.
--
-- So running this alone leaves the system with NO execution path: the table
-- stays closed and the governed door is gone. That is deliberate. Rolling
-- back a safety boundary should not silently reopen the hole it replaced --
-- if execution must be restored, that is a decision to make explicitly by
-- running the containment rollback, not a side effect of withdrawing this
-- change.
--
-- The order to withdraw the whole correction is therefore:
--   1. this script          (remove the new boundary)
--   2. the containment rollback (consciously reopen direct writes)
--
-- WHAT IT PRESERVES.
--
-- Every record. No accepted trade, holdings row, trade event, decision or
-- proposal written through the boundary is touched. `portfolios.funding_model`
-- is left in place: it is a declaration about how a book is modelled, it is
-- additive and nullable, and dropping it would discard information a human
-- entered. A later migration can remove it if it is genuinely unwanted.
-- ============================================================================

BEGIN;

/*
 * The FULL signature, all fifteen arguments.
 *
 * This read `uuid, numeric, numeric, text, numeric, text, uuid, text, text,
 * text, jsonb` -- the eleven the function had before the PM-approved sizing
 * arguments were added. `DROP FUNCTION IF EXISTS` with a signature that
 * matches nothing is a SILENT NO-OP: it returns success, the rollback reports
 * clean, and the function is still there with its grants intact. The
 * assertion block at the end of this file exists because of that: a rollback
 * that cannot observe its own failure is not a rollback.
 */
DROP FUNCTION IF EXISTS public.execute_decision_trade(
  uuid, numeric, numeric, text, numeric, text, uuid, text, text, text, jsonb,
  numeric, numeric, text, text);

DROP FUNCTION IF EXISTS public.portfolio_book_digest(uuid);

DROP INDEX IF EXISTS public.idx_accepted_trades_one_execution_per_decision;

COMMENT ON COLUMN public.portfolios.funding_model IS
  'How a modelled purchase is funded: cash_funded or unfunded_model. Retained '
  'after the execution boundary was rolled back because it records a human '
  'declaration about the book, not machinery. Currently read by nothing.';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'execute_decision_trade'
  ) THEN
    RAISE EXCEPTION 'ROLLBACK INCOMPLETE: execute_decision_trade still exists.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname = 'public'
       AND indexname = 'idx_accepted_trades_one_execution_per_decision'
  ) THEN
    RAISE EXCEPTION 'ROLLBACK INCOMPLETE: the duplicate-execution index still exists.';
  END IF;

  -- The records must survive the rollback.
  IF NOT EXISTS (SELECT 1 FROM public.accepted_trades) THEN
    RAISE EXCEPTION 'ROLLBACK DESTROYED DATA: accepted_trades is empty.';
  END IF;

  RAISE NOTICE 'Execution boundary withdrawn. accepted_trades remains CLOSED to clients; run the containment rollback to reopen direct writes.';
END
$$;

COMMIT;
