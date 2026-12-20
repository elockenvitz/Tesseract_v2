-- Undo 20261219200000: drop the accepted-trade direction invariant.
--
-- Written 2026-12-20 during the manifest C preflight, which found manifest C's
-- first entry to be the only migration in the permanent execution release with
-- no recovery artifact. The other three had one; this one was missed.
--
-- ── WHAT 20261219200000 DOES ────────────────────────────────────────────────
--
-- Exactly one schema change: it adds a single CHECK constraint,
-- `accepted_trade_direction_matches_action`, to public.accepted_trades, which
-- requires a buy/add to carry positive delta_shares and a sell/trim negative.
-- No columns, no functions, no triggers, no data. So the undo is one statement,
-- and unlike most rollbacks in this directory it is genuinely complete: after
-- running it, the table is in exactly the state it was in beforehand.
--
-- ── WHAT RUNNING THIS COSTS ─────────────────────────────────────────────────
--
-- The invariant is the only thing standing between the accepted-trade record
-- and another row like `180dc9cd-97fb-4a22-9835-4b79ac64434d`, the QA MSFT
-- trade whose action and share movement disagree. That row is the reason the
-- constraint exists, and it is explicitly exempted by id so the constraint can
-- be added without freezing it.
--
-- Dropping the constraint does NOT reopen a write path. Direction is also
-- enforced inside public.execute_decision_trade, which derives the action from
-- the sign of the share delta rather than trusting a caller, and after the
-- containment release no signed-in user can insert into accepted_trades at
-- all. So this rollback widens what the TABLE will accept, not what the
-- APPLICATION will write. The constraint is defence in depth for the
-- service_role path and for any future direct writer.
--
-- ── BEFORE RUNNING THIS ON PRODUCTION ───────────────────────────────────────
--
-- Prefer rolling back the boundary (20261219220000) over rolling back this
-- file. The boundary is what commits trades; this is what checks their shape.
-- Dropping the check while leaving the boundary in place removes a safety net
-- from a live write path, which is the wrong half to give up.
--
-- If the reason to roll back is that a legitimate trade is being refused,
-- do not drop the constraint -- read its definition first. A refusal almost
-- certainly means the caller sent a direction that disagrees with its own
-- share delta, which is the defect the constraint exists to catch.
-- ============================================================================

BEGIN;

ALTER TABLE public.accepted_trades
  DROP CONSTRAINT IF EXISTS accepted_trade_direction_matches_action;

-- Fail closed if the drop did not take effect, rather than reporting success
-- on a no-op. `IF EXISTS` makes the statement above silent when the constraint
-- is absent, which is correct for re-running but useless as evidence.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.accepted_trades'::regclass
      AND conname  = 'accepted_trade_direction_matches_action'
  ) THEN
    RAISE EXCEPTION 'accepted_trade_direction_matches_action is still present after the drop';
  END IF;
  RAISE NOTICE 'accepted_trade_direction_matches_action dropped; table accepts any direction again';
END $$;

COMMIT;
