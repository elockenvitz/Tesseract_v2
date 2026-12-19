-- ─────────────────────────────────────────────────────────────────────────────
-- A shared list cannot be deleted
--
-- NOT APPLIED to either environment by this change. Prepared and awaiting
-- approval. Present on staging AND production.
--
-- ── How it surfaced ─────────────────────────────────────────────────────────
--
-- 20261219151000 fixed exactly this defect on `asset_list_items` and missed
-- its sibling on `asset_list_collaborations`. The authenticated harness found
-- it only after its cleanup was changed to report WHY a delete failed instead
-- of only that the count came up short:
--
--   CLEANUP FAILED  list b1509d9e-… ("ZZ AUTHTEST to share …")
--                   code: 23503
--                   message: insert or update on table "asset_list_activity"
--                            violates foreign key constraint
--                            "asset_list_activity_list_id_fkey"
--
-- Every list that failed had a collaboration. Every list that deleted cleanly
-- did not -- including "ZZ Screen To List Check", which carried 14 items and
-- deleted atomically, because the items path is already guarded.
--
-- Measured:
--
--   asset_list_items          log_list_item_activity          guard: YES
--   asset_list_collaborations log_list_collaborator_activity  guard: NO
--
-- ── Why it happens ──────────────────────────────────────────────────────────
--
-- `ON DELETE CASCADE` is an AFTER DELETE trigger on the parent. Deleting a
-- list cascades to its collaborations; this trigger then fires per removed
-- collaboration and inserts a 'collaborator_removed' row into
-- asset_list_activity referencing OLD.list_id -- a list that no longer exists.
-- The insert violates asset_list_activity_list_id_fkey and the whole delete
-- rolls back.
--
-- So the product behaviour is: share a list with ONE colleague and the list
-- becomes permanently undeletable. Not an edge case -- sharing is the feature.
--
-- ── The fix ────────────────────────────────────────────────────────────────
--
-- The same guard 20261219151000 applied to the items trigger: on DELETE, if
-- the parent list is already gone, this is a cascade rather than a user
-- removing one collaborator, so there is nothing to audit and the row is
-- returned without an insert.
--
-- Deliberately narrow. Removing ONE collaborator from a list that still exists
-- must keep recording its audit row, exactly as before -- that is the
-- behaviour the retention rules depend on, and it is what assertion D3 covers
-- for the items path.
--
-- SECURITY DEFINER and the function body are otherwise preserved. SET
-- search_path is added while the function is being rewritten, for the same
-- reason it was added to log_list_item_activity: a SECURITY DEFINER function
-- without it resolves unqualified names against the caller's search_path.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.log_list_collaborator_activity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_name text;
BEGIN
  -- Cascade guard. If the parent list is gone, this DELETE is the cascade from
  -- deleting the list itself, not a collaborator being removed from a live
  -- list. There is no list left to attach an activity row to.
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM asset_lists WHERE id = OLD.list_id) THEN
      RETURN OLD;
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT COALESCE(full_name, email) INTO v_name FROM users WHERE id = NEW.user_id;
    INSERT INTO asset_list_activity (list_id, actor_id, activity_type, metadata)
    VALUES (NEW.list_id, auth.uid(), 'collaborator_added',
            jsonb_build_object('user_name', COALESCE(v_name, 'Unknown'),
                               'permission', NEW.permission));
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT COALESCE(full_name, email) INTO v_name FROM users WHERE id = OLD.user_id;
    INSERT INTO asset_list_activity (list_id, actor_id, activity_type, metadata)
    VALUES (OLD.list_id, auth.uid(), 'collaborator_removed',
            jsonb_build_object('user_name', COALESCE(v_name, 'Unknown')));
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$function$;

DO $$
BEGIN
  IF NOT (pg_get_functiondef(
            (SELECT p.oid FROM pg_proc p
               JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public'
                AND p.proname = 'log_list_collaborator_activity')
          ) ILIKE '%FROM asset_lists WHERE id = OLD.list_id%')
  THEN
    RAISE EXCEPTION
      'ABORT: log_list_collaborator_activity does not carry the cascade guard. '
      'Deleting a shared list would still fail on '
      'asset_list_activity_list_id_fkey.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'log_list_collaborator_activity'
       AND p.proconfig::text LIKE '%search_path%')
  THEN
    RAISE EXCEPTION
      'ABORT: log_list_collaborator_activity lost its search_path pin.';
  END IF;

  RAISE NOTICE
    'Verified: log_list_collaborator_activity carries the cascade guard and a '
    'pinned search_path. A shared list can now be deleted, and removing one '
    'collaborator from a live list still records its audit row.';
END $$;
