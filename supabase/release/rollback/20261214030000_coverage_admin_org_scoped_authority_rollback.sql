-- ─────────────────────────────────────────────────────────────────────────
-- ROLLBACK for 20261214030000 — coverage-admin organization-scoped authority
--
-- READ THIS BEFORE RUNNING IT.
--
-- This is a TRUE INVERSE. It restores the state after 20261214000000: the
-- three policies that decide access from `is_coverage_admin_for_user`, the
-- SUBJECT-shared-organization rule. Running it means a coverage admin can
-- once again read and action a request for a resource owned by an
-- organization they hold no authority in, provided they share any
-- organization with the requester. Every coverage admin on the system is
-- multi-organization, so that is not a hypothetical population.
--
-- It is for an availability emergency -- coverage administration is blocked
-- and cannot wait for a forward fix -- and NOT for second thoughts about the
-- change.
--
-- PREFER A FORWARD FIX. The migration is re-runnable, so a corrected version
-- can be applied over it without touching this file. That path is tested:
-- the runner applies the migration over a rolled-back database and requires
-- the suite to pass.
--
-- EXPECT THIS TO BE NEEDED. The migration grants nobody authority, because
-- attribution of the two existing global grants could not be established --
-- `organization_audit_log` holds zero `user.coverage_admin_changed` events.
-- The INTENDED recovery is to grant authority per organization through
-- org_chart_node_members.is_coverage_admin, not to roll back. Rolling back
-- restores access by restoring the defect.
-- ─────────────────────────────────────────────────────────────────────────

-- ── Restore the post-20261214000000 policies ─────────────────────────────
DROP POLICY IF EXISTS "Coverage admins view requests for resources they administer"
  ON public.team_access_requests;
DROP POLICY IF EXISTS "Coverage admins action requests for resources they administer"
  ON public.team_access_requests;
DROP POLICY IF EXISTS "Platform admins view access requests with unresolved targets"
  ON public.team_access_requests;
DROP POLICY IF EXISTS "Platform admins remediate access requests with unresolved targets"
  ON public.team_access_requests;

-- DROP before CREATE on every one, so this file is RE-RUNNABLE. The first
-- draft of the 20261214000000 rollback was not, and failed its second pass on
-- `policy ... already exists` -- which is exactly when someone is retrying it
-- under pressure.
DROP POLICY IF EXISTS "Coverage admins view requests in their organizations"
  ON public.team_access_requests;
CREATE POLICY "Coverage admins view requests in their organizations"
  ON public.team_access_requests
  FOR SELECT
  USING (public.is_coverage_admin_for_user(user_id));

DROP POLICY IF EXISTS "Coverage admins update requests in their organizations"
  ON public.team_access_requests;
CREATE POLICY "Coverage admins update requests in their organizations"
  ON public.team_access_requests
  FOR UPDATE
  USING (public.is_coverage_admin_for_user(user_id))
  WITH CHECK (public.is_coverage_admin_for_user(user_id));

DROP POLICY IF EXISTS user_profile_extended_select_admin
  ON public.user_profile_extended;
CREATE POLICY user_profile_extended_select_admin
  ON public.user_profile_extended
  FOR SELECT
  USING (public.is_coverage_admin_for_user(user_id));

-- ── Remove the objects this migration introduced ─────────────────────────
--
-- Dropped AFTER the policies above stop referencing them. The reverse order
-- would fail on a dependency, and failing half way through a rollback is the
-- worst available outcome.
DROP FUNCTION IF EXISTS public.is_coverage_admin_for_org(uuid);
DROP FUNCTION IF EXISTS public.team_access_request_owner_org(text, uuid);

-- Restore the column comment to something that does not claim retirement.
COMMENT ON COLUMN public.users.coverage_admin IS
  'Global coverage-admin flag. Scoped to the subject''s shared organization '
  'by 20261214000000. NOT organization-scoped: a holder has authority over '
  'every organization they share with a subject, regardless of which '
  'organization owns the resource being requested.';

-- ── Self-verification ────────────────────────────────────────────────────
--
-- A rollback that exits 0 without having done anything is worse than one that
-- fails loudly, because it is believed.
DO $verify$
DECLARE
  v_new_policies int;
  v_old_policies int;
  v_funcs int;
BEGIN
  SELECT count(*) INTO v_new_policies FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'team_access_requests'
     AND policyname IN (
       'Coverage admins view requests for resources they administer',
       'Coverage admins action requests for resources they administer',
       'Platform admins view access requests with unresolved targets',
       'Platform admins remediate access requests with unresolved targets');
  IF v_new_policies <> 0 THEN
    RAISE EXCEPTION 'Rollback incomplete: % of the new policies remain', v_new_policies;
  END IF;

  SELECT count(*) INTO v_old_policies FROM pg_policies
   WHERE schemaname = 'public'
     AND ((tablename = 'team_access_requests'
           AND policyname IN ('Coverage admins view requests in their organizations',
                              'Coverage admins update requests in their organizations'))
       OR (tablename = 'user_profile_extended'
           AND policyname = 'user_profile_extended_select_admin'));
  IF v_old_policies <> 3 THEN
    RAISE EXCEPTION 'Rollback incomplete: expected the 3 restored policies, found %', v_old_policies;
  END IF;

  -- Restoring a policy NAME proves only that something with the right name
  -- exists. Assert the predicate inside it is the subject-shared-org rule.
  IF EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename IN ('team_access_requests', 'user_profile_extended')
       AND policyname IN ('Coverage admins view requests in their organizations',
                          'Coverage admins update requests in their organizations',
                          'user_profile_extended_select_admin')
       AND coalesce(qual, '') NOT LIKE '%is_coverage_admin_for_user%'
  ) THEN
    RAISE EXCEPTION 'Rollback incomplete: a restored policy does not consult is_coverage_admin_for_user';
  END IF;

  SELECT count(*) INTO v_funcs FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname IN ('is_coverage_admin_for_org', 'team_access_request_owner_org');
  IF v_funcs <> 0 THEN
    RAISE EXCEPTION 'Rollback incomplete: % of the new functions remain', v_funcs;
  END IF;

  RAISE NOTICE 'Rollback complete: the subject-shared-organization rule is restored and the organization-scoped objects are gone. THE GAP THIS MIGRATION CLOSED IS OPEN AGAIN.';
END $verify$;
