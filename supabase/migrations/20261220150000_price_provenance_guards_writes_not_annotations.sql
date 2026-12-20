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

-- Refuse to run before the thing it corrects exists. Applying this first would
-- leave the table with a trigger and no constraint to have replaced, and the
-- ordering mistake would be invisible afterwards.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'accepted_trades'
       AND column_name = 'price_basis'
  ) THEN
    RAISE EXCEPTION
      'OUT OF ORDER: accepted_trades.price_basis does not exist. 20261211170000 must be applied before this migration.';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.enforce_accepted_trade_price_provenance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_price_write boolean;
BEGIN
  -- On UPDATE, decide whether this statement is a price write at all. Every
  -- column named here is one the predicate below reads; nothing else can
  -- change the predicate's value, so nothing else needs re-validating.
  IF TG_OP = 'UPDATE' THEN
    v_price_write :=
         NEW.price_at_acceptance IS DISTINCT FROM OLD.price_at_acceptance
      OR NEW.price_basis         IS DISTINCT FROM OLD.price_basis
      OR NEW.price_as_of         IS DISTINCT FROM OLD.price_as_of
      OR NEW.price_gated         IS DISTINCT FROM OLD.price_gated
      OR NEW.target_shares       IS DISTINCT FROM OLD.target_shares
      OR NEW.delta_shares        IS DISTINCT FROM OLD.delta_shares;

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
  'a column the invariant reads has changed. Replaces the CHECK constraint '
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

  RAISE NOTICE 'Price provenance now enforced by trigger on INSERT and on price-writing UPDATEs. Annotating and reverting a historical trade no longer requires provenance it never had.';
END
$$;

COMMIT;
