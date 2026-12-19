-- ROLLBACK for 20261214000000_coverage_admin_org_scope.sql
--
-- ⚠ READ THIS BEFORE RUNNING IT.
--
-- This is a true inverse, which means it REINSTATES the three unscoped
-- policies. Running it returns production to the exact posture the migration
-- exists to remove: `coverage_admin` decides access with no organization
-- predicate, on two tables, one of them for a write.
--
-- It is therefore for an AVAILABILITY EMERGENCY -- the fix has broken a
-- workflow that must work right now and cannot wait for a forward fix -- and
-- not for second thoughts about the change. If you are running this, the
-- vulnerability is open again from the moment it commits, and a forward fix
-- becomes urgent rather than expedited.
--
-- Prefer a forward fix. The migration is re-runnable, so a corrected version
-- can be applied over it without going through this file.
--
-- ── What it restores ──────────────────────────────────────────────────────
--
--   1. The three original policies, verbatim as read from pg_policies before
--      the change.
--   2. anon's SELECT grant on both tables.
--   3. Removes public.is_coverage_admin_for_user(uuid).
--
-- ── Order ─────────────────────────────────────────────────────────────────
--
-- The new policies are dropped BEFORE the helper, because they reference it
-- and PostgreSQL will refuse to drop a function a live policy depends on.
-- Doing it the other way round fails at the DROP FUNCTION and leaves the
-- database half-rolled-back, which in an emergency is the worst outcome
-- available.
--
-- Re-runnable, like the migration it inverts.

BEGIN;

-- ── 1. Remove the scoped policies ─────────────────────────────────────────
DROP POLICY IF EXISTS "Coverage admins view requests in their organizations"
  ON public.team_access_requests;
DROP POLICY IF EXISTS "Coverage admins update requests in their organizations"
  ON public.team_access_requests;
DROP POLICY IF EXISTS user_profile_extended_select_admin
  ON public.user_profile_extended;

-- ── 2. Remove the helper, now that nothing references it ──────────────────
DROP FUNCTION IF EXISTS public.is_coverage_admin_for_user(uuid);

-- ── 3. Restore the original policies, verbatim ────────────────────────────
--
-- Reproduced exactly as pg_policies reported them before the change, down to
-- the absence of a WITH CHECK on the UPDATE policy. A rollback that "improves"
-- what it restores is not a rollback -- it is a third state nobody has
-- reviewed, and in an emergency that is the last thing anyone needs.
--
-- The two DROP IF EXISTS below are not decoration. The header of this file
-- claimed it was re-runnable; it was not, and the isolated-cluster runner
-- caught it on the second pass with
-- `policy "Admins can view all access requests" ... already exists`. A
-- rollback that fails the second time you run it is a rollback that fails
-- exactly when someone is retrying it under pressure.
DROP POLICY IF EXISTS "Admins can view all access requests"
  ON public.team_access_requests;
DROP POLICY IF EXISTS "Admins can update access requests"
  ON public.team_access_requests;

CREATE POLICY "Admins can view all access requests"
  ON public.team_access_requests FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM users
    WHERE users.id = auth.uid() AND users.coverage_admin = true
  ));

CREATE POLICY "Admins can update access requests"
  ON public.team_access_requests FOR UPDATE
  USING (EXISTS (
    SELECT 1 FROM users
    WHERE users.id = auth.uid() AND users.coverage_admin = true
  ));

CREATE POLICY user_profile_extended_select_admin
  ON public.user_profile_extended FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM users
    WHERE users.id = auth.uid() AND users.coverage_admin = true
  ));

-- ── 4. Restore anon's SELECT grants ───────────────────────────────────────
--
-- Restored for fidelity, not because anything needs them. Neither table has
-- any anonymous use. If you are rolling back and want to leave these revoked,
-- that is safe and is the better choice -- comment out these two lines. They
-- are here so the default is a faithful inverse rather than a judgement call
-- made under pressure.
GRANT SELECT ON TABLE public.team_access_requests TO anon;
GRANT SELECT ON TABLE public.user_profile_extended TO anon;

-- ── 5. Prove the rollback landed ──────────────────────────────────────────
--
-- Inside the transaction, so a rollback that did not actually restore the
-- original state aborts instead of committing a half-reverted database.
DO $gate$
DECLARE missing int; helper int;
BEGIN
  SELECT 3 - count(*) INTO missing
  FROM pg_policies
  WHERE schemaname = 'public'
    AND ((tablename = 'team_access_requests'
          AND policyname IN ('Admins can view all access requests',
                             'Admins can update access requests'))
      OR (tablename = 'user_profile_extended'
          AND policyname = 'user_profile_extended_select_admin'));

  IF missing <> 0 THEN
    RAISE EXCEPTION 'rollback incomplete: % of the 3 original policies are missing', missing;
  END IF;

  SELECT count(*) INTO helper
  FROM pg_proc f JOIN pg_namespace n ON n.oid = f.pronamespace
  WHERE n.nspname = 'public' AND f.proname = 'is_coverage_admin_for_user';

  IF helper <> 0 THEN
    RAISE EXCEPTION 'rollback incomplete: is_coverage_admin_for_user still exists';
  END IF;

  RAISE NOTICE 'Rollback complete. The three unscoped policies are BACK IN PLACE and the tenant-isolation gap is OPEN again. A forward fix is now urgent.';
END $gate$;

COMMIT;
