-- =============================================================================
-- Deleting a populated investment list
--
-- STATUS: LOCALLY IMPLEMENTED AND LOCALLY TESTED. NOT APPLIED ANYWHERE.
--
-- -----------------------------------------------------------------------------
-- THE DEFECT, EXACTLY
-- -----------------------------------------------------------------------------
--
-- An empty list deletes. A list with a single security in it does not: the
-- statement fails and the whole transaction rolls back, so the list is still
-- there and the user is told nothing useful.
--
-- The mechanism, from the live schema (read from production, 2026-12-19):
--
--   asset_list_items.list_id     -> asset_lists(id) ON DELETE CASCADE
--   asset_list_activity.list_id  -> asset_lists(id) ON DELETE CASCADE
--
--   CREATE TRIGGER log_list_item_activity
--     AFTER INSERT OR DELETE ON asset_list_items FOR EACH ROW ...
--
-- Deleting the parent fires PostgreSQL's referential-action trigger, which
-- deletes the child rows. That is an AFTER trigger, so by the time the child
-- rows go, the parent row is already gone from the transaction's view. Each
-- child deletion then fires log_list_item_activity, which INSERTs an
-- asset_list_activity row carrying OLD.list_id -- a foreign key to a parent
-- that no longer exists. Foreign-key violation, rollback, no deletion.
--
-- The audit trigger is not wrong about ordinary removals. It is wrong about
-- the one case where the thing it is writing a note about is itself being
-- destroyed.
--
-- -----------------------------------------------------------------------------
-- THE FIX, AND WHY IT IS THIS ONE
-- -----------------------------------------------------------------------------
--
-- The trigger asks whether the parent list still exists. If it does, this is a
-- user removing a security from a list and the audit row is written exactly as
-- before. If it does not, this deletion is the cascade of the parent's own
-- removal, and there is nothing coherent to write.
--
-- One predicate, in the one function already responsible for this decision.
--
-- What was deliberately NOT done, and why:
--
--   * NOT disabling audit logging, globally or for deletes. Removing a
--     security from a list is exactly the event a firm needs recorded, and the
--     ordinary path is not what is broken.
--
--   * NOT clearing memberships first and then deleting the parent in a second
--     statement. That trades an honest failure for a dishonest success: two
--     statements can be interrupted between them, leaving a list the user was
--     told was deleted, emptied of its contents. The deletion stays atomic.
--
--   * NOT making the foreign key DEFERRABLE. It would let the insert through
--     to the end of the transaction, where it would fail anyway -- the parent
--     is still gone -- just later and with a worse message.
--
--   * NOT changing asset_list_activity.list_id to ON DELETE SET NULL to retain
--     history past the list's death. That is a materially different audit
--     model and is NOT adopted here; see below.
--
-- -----------------------------------------------------------------------------
-- WHAT HAPPENS TO THE AUDIT TRAIL -- READ THIS BEFORE APPROVING
-- -----------------------------------------------------------------------------
--
-- asset_list_activity.list_id is ALREADY ON DELETE CASCADE. So deleting a list
-- already destroys that list's entire activity history, and has always done
-- so. This migration does not change retention by one row: the per-item
-- 'item_removed' records it stops writing would have been deleted by the same
-- cascade, in the same transaction, microseconds later.
--
-- The alternative, if the firm's record-keeping requires that the history of a
-- deleted list survive it:
--
--   ALTER asset_list_activity.list_id to nullable, ON DELETE SET NULL, and
--   denormalize the list's name and organization onto each activity row so an
--   orphaned record still says what it refers to.
--
-- That is a real change in what the product retains and who can read it --
-- orphaned audit rows have no parent to derive tenancy from, so they would
-- need their own organization_id and their own policy. It is NOT in this
-- migration and requires an explicit decision. Flagged for approval.
--
-- -----------------------------------------------------------------------------
-- AUTHORIZATION AND BLAST RADIUS
-- -----------------------------------------------------------------------------
--
-- This migration grants nothing. Who may delete a list is decided by the
-- asset_lists DELETE policy -- owner, inside the organization, per the tenant
-- isolation migration that precedes this one. An unauthorized caller's DELETE
-- matches no row and removes nothing, both before and after.
--
-- Deleting a list removes the list, its membership rows and its activity. It
-- does not touch `assets`, research, holdings, recommendations, decisions, or
-- any other list's membership: nothing else references asset_lists with a
-- destructive referential action.
--
-- The function is additionally given `SET search_path`, which it lacked. It is
-- SECURITY DEFINER, so without a pinned search_path a schema earlier on the
-- caller's path could supply its own `assets` or `list_statuses` and have it
-- read with the definer's authority.
-- =============================================================================

begin;

create or replace function public.log_list_item_activity()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
DECLARE
  v_symbol         text;
  v_from_status    text;
  v_to_status      text;
BEGIN
  -- The parent is gone: this row is being removed by the cascade of its own
  -- list's deletion, not by anyone taking a security off a list. There is no
  -- list left to attach a note to, and asset_list_activity.list_id is a
  -- foreign key to the row that just disappeared -- writing one here is what
  -- made deleting a populated list impossible.
  --
  -- Checked on DELETE only. On INSERT and UPDATE the parent necessarily
  -- exists, and an EXISTS on every insert would be a per-row cost for a
  -- question that cannot be answered any other way.
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM asset_lists WHERE id = OLD.list_id) THEN
      RETURN OLD;
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT symbol INTO v_symbol FROM assets WHERE id = NEW.asset_id;
    INSERT INTO asset_list_activity (list_id, actor_id, activity_type, metadata)
    VALUES (NEW.list_id, auth.uid(), 'item_added', jsonb_build_object(
      'asset_id',     NEW.asset_id,
      'asset_symbol', COALESCE(v_symbol, 'Unknown')
    ));
    RETURN NEW;

  ELSIF TG_OP = 'DELETE' THEN
    SELECT symbol INTO v_symbol FROM assets WHERE id = OLD.asset_id;
    INSERT INTO asset_list_activity (list_id, actor_id, activity_type, metadata)
    VALUES (OLD.list_id, auth.uid(), 'item_removed', jsonb_build_object(
      'asset_id',     OLD.asset_id,
      'asset_symbol', COALESCE(v_symbol, 'Unknown')
    ));
    RETURN OLD;

  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.status_id IS DISTINCT FROM NEW.status_id
       OR OLD.assignee_id IS DISTINCT FROM NEW.assignee_id
       OR OLD.due_date IS DISTINCT FROM NEW.due_date
       OR OLD.is_flagged IS DISTINCT FROM NEW.is_flagged
    THEN
      SELECT symbol INTO v_symbol FROM assets WHERE id = NEW.asset_id;
    END IF;

    IF OLD.status_id IS DISTINCT FROM NEW.status_id THEN
      SELECT name INTO v_from_status FROM list_statuses WHERE id = OLD.status_id;
      SELECT name INTO v_to_status   FROM list_statuses WHERE id = NEW.status_id;
      INSERT INTO asset_list_activity (list_id, actor_id, activity_type, metadata)
      VALUES (NEW.list_id, auth.uid(), 'status_changed', jsonb_build_object(
        'asset_id',        NEW.asset_id,
        'asset_symbol',    COALESCE(v_symbol, 'Unknown'),
        'from_status_id',  OLD.status_id,
        'to_status_id',    NEW.status_id,
        'from_status',     v_from_status,
        'to_status',       v_to_status
      ));
    END IF;

    IF OLD.assignee_id IS DISTINCT FROM NEW.assignee_id THEN
      INSERT INTO asset_list_activity (list_id, actor_id, activity_type, metadata)
      VALUES (NEW.list_id, auth.uid(), 'assignee_changed', jsonb_build_object(
        'asset_id',          NEW.asset_id,
        'asset_symbol',      COALESCE(v_symbol, 'Unknown'),
        'from_assignee_id',  OLD.assignee_id,
        'to_assignee_id',    NEW.assignee_id
      ));
    END IF;

    IF OLD.due_date IS DISTINCT FROM NEW.due_date THEN
      INSERT INTO asset_list_activity (list_id, actor_id, activity_type, metadata)
      VALUES (NEW.list_id, auth.uid(), 'due_date_changed', jsonb_build_object(
        'asset_id',     NEW.asset_id,
        'asset_symbol', COALESCE(v_symbol, 'Unknown'),
        'from',         OLD.due_date,
        'to',           NEW.due_date
      ));
    END IF;

    IF OLD.is_flagged IS DISTINCT FROM NEW.is_flagged THEN
      INSERT INTO asset_list_activity (list_id, actor_id, activity_type, metadata)
      VALUES (NEW.list_id, auth.uid(),
        CASE WHEN NEW.is_flagged THEN 'flagged' ELSE 'unflagged' END,
        jsonb_build_object(
          'asset_id',     NEW.asset_id,
          'asset_symbol', COALESCE(v_symbol, 'Unknown')
        )
      );
    END IF;

    RETURN NEW;
  END IF;

  RETURN NULL;
END;
$function$;

comment on function public.log_list_item_activity() is
  'Audit trail for list membership. Skips the DELETE note when the parent list '
  'is itself being deleted: the note would reference a row that no longer '
  'exists, which is what made deleting a populated list fail outright. '
  'asset_list_activity.list_id is ON DELETE CASCADE, so that history is '
  'removed with the list either way -- this changes no retention.';

commit;
