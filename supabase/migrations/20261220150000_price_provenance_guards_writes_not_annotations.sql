-- Make the price-provenance invariant guard PRICE WRITES instead of every
-- update, so a legacy trade can still be annotated and reverted.
--
-- ── THE DEFECT, MEASURED NOT REASONED ───────────────────────────────────────
--
-- 20261211170000 adds `accepted_trades_price_provenance` as a CHECK marked
-- NOT VALID. NOT VALID means existing rows are not scanned at apply time --
-- but a CHECK is still re-evaluated on EVERY UPDATE of a row, and it is
-- re-evaluated against the WHOLE row, not against the columns that changed.
--
-- So on a table whose historical rows carry a positive price, a position move
-- and no provenance, the constraint silently converts those rows into
-- READ-ONLY rows. Reproduced on an isolated PostgreSQL 17.11 cluster against a
-- production-shaped row:
--
--   update accepted_trades set acceptance_note = 'reviewed 2026-12-20' ...
--     ERROR: new row for relation "accepted_trades" violates check constraint
--            "accepted_trades_price_provenance"
--   update accepted_trades set is_active = false, revert_reason = '...' ...
--     ERROR: ... same
--
-- Neither statement touches a price column. Both are refused.
--
-- ── WHY THAT MATTERS HERE, SPECIFICALLY ─────────────────────────────────────
--
-- 20261211170000 has never been applied to production, and the production
-- hotfix sequence has to apply it before the execution boundary, because the
-- boundary writes price_basis / price_as_of / price_gated and will not apply
-- without them. Measured read-only on production on 2026-12-20: of 56 accepted
-- trades, 52 carry a positive price_at_acceptance AND a position move, and
-- none of them can carry provenance, because the columns do not exist there
-- yet. All 52 would become un-annotatable and un-revertible the moment
-- 20261211170000 lands.
--
-- That directly contradicts what the containment release promises in writing:
-- "SELECT, UPDATE and DELETE on accepted_trades for authenticated, so reading,
-- annotating, reverting and reconciling existing records all continue --
-- including maintenance of 180dc9cd." Containment deliberately kept UPDATE for
-- exactly this. A constraint that blocks the update makes the retained
-- privilege useless.
--
-- Staging is NOT affected and that is why this was nearly missed: all 17
-- staging trades already carry a non-null price_basis, so zero rows are
-- blocked there. The defect is production-only and would have surfaced the
-- first time somebody tried to annotate a contaminated trade.
--
-- ── THE FIX, AND WHY NOT THE OBVIOUS ONES ───────────────────────────────────
--
-- The invariant itself is right: a priced trade that moves a position must say
-- where its price came from. What is wrong is WHEN it is evaluated.
--
-- Rejected: backfilling price_basis on the 52 rows. That is modifying
--   historical investment records to satisfy a constraint, which is explicitly
--   not authorized -- and it would also be a fabrication, since the provenance
--   of those prices is exactly what is unknown.
--
-- Rejected: exempting the 52 rows by primary key, the way 180dc9cd is exempted
--   in the direction invariant. Unforgeable, and precedented -- but it would
--   write 52 production trade identifiers into the repository, and it fixes
--   only the rows that exist today. A row contaminated tomorrow by some other
--   path would be blocked again.
--
-- Rejected: a grandfather TABLE consulted by the constraint. A CHECK
--   constraint cannot contain a subquery, so this is not available at all.
--
-- Adopted: enforce on INSERT always, and on UPDATE only when a column the
-- invariant actually reads has changed. An annotation, a revert, a
-- reconciliation or a sort-order change is not a price write and is not
-- re-validated. Any attempt to WRITE a price, a provenance field or a share
-- count on a legacy row still has to satisfy the invariant in full -- so the
-- row cannot be quietly "fixed" into a priced state without provenance, which
-- is the hole a blanket exemption would have opened.
--
-- A trigger, not a CHECK, because only a trigger can see OLD and NEW.
--
-- ROLLBACK: supabase/release/rollback/
--   20261220150000_price_provenance_guards_writes_not_annotations_rollback.sql
-- ============================================================================

BEGIN;

-- ── Self-provisioning, so production applies ONE file and not two ───────────
--
-- An earlier draft of this file REFUSED to run unless price_basis already
-- existed, on the reasoning that 20261211170000 must come first. That ordering
-- is the problem, not the solution.
--
-- scripts/release/run-release.mjs applies one file per transaction, in a loop.
-- Applying 20261211170000 and then this file therefore commits the defective
-- CHECK, and only afterwards removes it. Between those two commits every one
-- of production's 52 contaminated trades is read-only. If this file then
-- failed -- a lock timeout, a dropped connection, a statement timeout --
-- production would STAY that way, with annotation and revert blocked and no
-- automatic path back.
--
-- So this file now carries everything 20261211170000 does EXCEPT the CHECK:
-- the three columns, their three comments, and the price_gated index. On
-- production the manifest lists this version alone. The columns, the comments,
-- the index and the trigger all arrive inside this one BEGIN/COMMIT, and the
-- blocking CHECK is never created there at all -- there is no instant in which
-- historical maintenance is blocked, because the thing that blocks it is never
-- committed.
--
-- On staging, and on any database built by replaying the whole migration
-- history, 20261211170000 has already run: these statements are no-ops and the
-- DROP CONSTRAINT further down removes the CHECK that file created. Every
-- statement in this section is idempotent for that reason, and the migration
-- is safe to apply to a database in either shape.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'accepted_trades'
       AND column_name = 'price_basis'
  ) THEN
    RAISE NOTICE 'Provenance columns already present (20261211170000 has run here); this migration will swap the CHECK for the trigger.';
  ELSE
    RAISE NOTICE 'Provenance columns absent (20261211170000 has NOT run here); this migration will create them and enforce the invariant by trigger, without ever creating the CHECK.';
  END IF;
END
$$;

ALTER TABLE public.accepted_trades
  ADD COLUMN IF NOT EXISTS price_basis text NULL,
  ADD COLUMN IF NOT EXISTS price_as_of timestamptz NULL,
  ADD COLUMN IF NOT EXISTS price_gated boolean NULL;

-- Verbatim from 20261211170000, so the two paths leave identical metadata.
COMMENT ON COLUMN public.accepted_trades.price_basis IS
  'Our price ladder for price_at_acceptance: live_quote | stored_close | book_mark. NULL means the trade was committed before provenance was persisted (on or before 2026-12-11). Never invent a value here.';
COMMENT ON COLUMN public.accepted_trades.price_as_of IS
  'When price_at_acceptance was TRUE, not when it was read. NULL by construction for a book_mark, because portfolio_holdings records no such date.';
COMMENT ON COLUMN public.accepted_trades.price_gated IS
  'TRUE when the price was usable only because the caller waived a staleness rule. Always TRUE for a book mark.';

CREATE INDEX IF NOT EXISTS accepted_trades_price_gated_idx
  ON public.accepted_trades (portfolio_id, created_at DESC)
  WHERE price_gated IS TRUE;

CREATE OR REPLACE FUNCTION public.enforce_accepted_trade_price_provenance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_price_write boolean;
BEGIN
  -- On UPDATE, decide whether this statement restates the trade's economics.
  --
  -- The first six columns are the ones the predicate below actually reads, so
  -- a change to any of them can change the predicate's value.
  --
  -- notional_value, target_weight and delta_weight are not read by the
  -- predicate, and an earlier version of this trigger therefore left them out.
  -- That was a hole, found by the §2 acceptance harness and confirmed against
  -- the application: `updateAcceptedTradeSizing`
  -- (src/lib/services/accepted-trade-service.ts) updates exactly this set --
  -- sizing_input, action, target_weight, target_shares, delta_weight,
  -- delta_shares, notional_value -- and writes no provenance field at all. So
  -- a caller could restate the notional and the weights of a trade whose price
  -- provenance is unknown, leaving its recorded economics different from the
  -- economics anyone could verify. The CHECK this replaces blocked that, by
  -- blocking everything; losing it was a real loss of governance, not a
  -- harmless side effect of being more precise.
  --
  -- notional = price x quantity and weight is quantity expressed against NAV,
  -- so these three are the price restated in other units. They are re-validated
  -- for the same reason the price itself is.
  --
  -- Deliberately NOT here: acceptance_note, is_active, reverted_at,
  -- revert_reason, reconciliation_status, reconciliation_detail, updated_at,
  -- execution_status, batch_id. Annotation, revert, reinstatement and
  -- reconciliation are the maintenance this correction exists to preserve.
  -- `action` is governed separately and more strictly by the direction
  -- invariant in 20261219200000, which is a VALID CHECK over the whole row.
  IF TG_OP = 'UPDATE' THEN
    v_price_write :=
         NEW.price_at_acceptance IS DISTINCT FROM OLD.price_at_acceptance
      OR NEW.price_basis         IS DISTINCT FROM OLD.price_basis
      OR NEW.price_as_of         IS DISTINCT FROM OLD.price_as_of
      OR NEW.price_gated         IS DISTINCT FROM OLD.price_gated
      OR NEW.target_shares       IS DISTINCT FROM OLD.target_shares
      OR NEW.delta_shares        IS DISTINCT FROM OLD.delta_shares
      OR NEW.notional_value      IS DISTINCT FROM OLD.notional_value
      OR NEW.target_weight       IS DISTINCT FROM OLD.target_weight
      OR NEW.delta_weight        IS DISTINCT FROM OLD.delta_weight;

    IF NOT v_price_write THEN
      -- An annotation, a revert, a reconciliation, a sort order. Not a price
      -- write, so the historical row stays maintainable.
      RETURN NEW;
    END IF;
  END IF;

  -- The invariant, identical in meaning to the constraint it replaces.
  -- Exempt: the shapes the application gate passes through on purpose.
  IF NEW.price_at_acceptance IS NULL
     OR NEW.price_at_acceptance <= 0
     OR (NEW.target_shares IS NULL AND NEW.delta_shares IS NULL)
  THEN
    RETURN NEW;
  END IF;

  -- Constrained: a positive price on a trade that moves a position.
  -- `is not null` FIRST and deliberately: `price_basis in (...)` on a NULL
  -- basis evaluates to NULL, and the CHECK this replaces PASSED on NULL for
  -- exactly that reason until it was corrected. Three-valued logic does not
  -- announce itself in source.
  IF NEW.price_basis IS NOT NULL
     AND NEW.price_basis IN ('live_quote', 'stored_close', 'book_mark')
     -- Anything but a book mark must say when the price was true.
     AND (NEW.price_basis = 'book_mark' OR NEW.price_as_of IS NOT NULL)
     -- A book mark is undated by construction, and always gated.
     AND (NEW.price_basis <> 'book_mark'
          OR (NEW.price_as_of IS NULL AND NEW.price_gated IS TRUE))
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION
    'PRICE PROVENANCE REQUIRED: trade % carries price_at_acceptance % and moves a position, but price_basis=%, price_as_of=%, price_gated=%. A priced trade that moves a position must record where its price came from (live_quote, stored_close or book_mark; a book_mark is undated and always gated).',
    NEW.id, NEW.price_at_acceptance, coalesce(NEW.price_basis, 'NULL'),
    coalesce(NEW.price_as_of::text, 'NULL'), coalesce(NEW.price_gated::text, 'NULL')
    USING ERRCODE = 'check_violation';
END
$fn$;

COMMENT ON FUNCTION public.enforce_accepted_trade_price_provenance() IS
  'Enforces the price-provenance invariant on INSERT, and on UPDATE only when '
  'the statement restates the trade economics: price_at_acceptance, '
  'price_basis, price_as_of, price_gated, target_shares, delta_shares, '
  'notional_value, target_weight or delta_weight. Annotation, revert, '
  'reinstatement and reconciliation are not re-validated, so a historical '
  'trade with no provenance stays maintainable. Replaces the CHECK constraint '
  'accepted_trades_price_provenance, which re-evaluated the whole row on every '
  'UPDATE and therefore made historical trades with no provenance read-only -- '
  'blocking the annotation and revert that the execution containment release '
  'deliberately preserved. Raises check_violation so callers that already '
  'handle 23514 keep working.';

DROP TRIGGER IF EXISTS accepted_trade_price_provenance_trg ON public.accepted_trades;
CREATE TRIGGER accepted_trade_price_provenance_trg
  BEFORE INSERT OR UPDATE ON public.accepted_trades
  FOR EACH ROW EXECUTE FUNCTION public.enforce_accepted_trade_price_provenance();

-- The constraint goes only now that the trigger is in place, so there is no
-- instant in which the invariant is unenforced.
ALTER TABLE public.accepted_trades
  DROP CONSTRAINT IF EXISTS accepted_trades_price_provenance;

-- ── Prove the swap landed, and that it is not vacuous ───────────────────────
DO $$
DECLARE
  v_cols integer;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'accepted_trades_price_provenance'
       AND conrelid = 'public.accepted_trades'::regclass
  ) THEN
    RAISE EXCEPTION 'SWAP INCOMPLETE: the CHECK constraint is still present.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgname = 'accepted_trade_price_provenance_trg'
       AND tgrelid = 'public.accepted_trades'::regclass
       AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'SWAP INCOMPLETE: the replacement trigger is absent, so the invariant is now UNENFORCED.';
  END IF;

  -- The self-provisioned half. On production this is the only statement that
  -- proves the columns the boundary writes actually exist; without it, a
  -- silently skipped ALTER would surface later as a failing execution.
  SELECT count(*) INTO v_cols
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'accepted_trades'
     AND column_name IN ('price_basis', 'price_as_of', 'price_gated');
  IF v_cols <> 3 THEN
    RAISE EXCEPTION
      'PROVISION INCOMPLETE: expected 3 provenance columns on accepted_trades, found %. The execution boundary writes all three and would fail at run time.',
      v_cols;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class
     WHERE relname = 'accepted_trades_price_gated_idx' AND relkind = 'i'
  ) THEN
    RAISE EXCEPTION 'PROVISION INCOMPLETE: accepted_trades_price_gated_idx is absent.';
  END IF;

  RAISE NOTICE 'Price provenance now enforced by trigger on INSERT and on price-writing UPDATEs. Annotating and reverting a historical trade no longer requires provenance it never had.';
END
$$;

COMMIT;
