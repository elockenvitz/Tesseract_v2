-- Scope the three coverage_admin policies to the caller's own organizations.
--
-- ── Why ───────────────────────────────────────────────────────────────────
--
-- Three policies decided access from `coverage_admin` alone, with no
-- organization predicate:
--
--   team_access_requests  "Admins can view all access requests"    SELECT
--   team_access_requests  "Admins can update access requests"      UPDATE
--   user_profile_extended user_profile_extended_select_admin       SELECT
--
-- `coverage_admin` is a single global boolean on `users`. The policy names
-- say "Admins"; they do not say which organization's admins, and the
-- predicate did not ask. The UPDATE policy governed a write to an
-- access-control record, so it mattered most of the three.
--
-- The flag is also not platform-held -- it is grantable at organization
-- level -- so it cannot carry cross-organization authority on its own.
--
-- The authority analysis, the affected-row counts and the reachability
-- detail are NOT in this repository, deliberately. They live in the local
-- security triage note held outside version control. If you are reviewing
-- this migration and need them, ask the repository owner rather than
-- reconstructing them from the policy definitions.
--
-- ── What this migration does, and what it deliberately does not ───────────
--
-- It adds the organization predicate the policy names already imply, routed
-- through the subject's own membership because NEITHER table has an
-- organization_id column -- which is exactly why the original policies took
-- the shortcut.
--
-- It does NOT narrow the grant path. Once the three consumers are org-scoped,
-- holding the flag grants only same-org authority, and an org admin granting
-- themselves same-org authority is equivalent to being an org admin, which
-- they already are. Narrowing the grant as well is correct and is a separate,
-- lower-urgency change; bundling it here would make this harder to review and
-- harder to revert.
--
-- Re-runnable: every statement is DROP-then-CREATE or OR REPLACE.

-- ── the predicate, as a SECURITY DEFINER helper ───────────────────────────
--
-- Definer, and not a bare EXISTS subquery in the policy, for a reason this
-- codebase has already paid for once: a policy subquery runs under the
-- CALLER's RLS. Reading organization_memberships from inside a policy would
-- be filtered by organization_memberships' own policies, so the predicate
-- would silently answer a narrower question than it appears to ask, and would
-- change meaning whenever that table's policies changed.
--
-- Both membership rows are checked for `status = 'active'` AND unexpired. A
-- removed or expired member must not keep cross-reading their old colleagues,
-- and a coverage admin must not keep reading an organization they have left.
CREATE OR REPLACE FUNCTION public.is_coverage_admin_for_user(p_subject_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM users me
    JOIN organization_memberships mine
      ON mine.user_id = me.id
     AND mine.status = 'active'
     AND (mine.expires_at IS NULL OR mine.expires_at > now())
    JOIN organization_memberships theirs
      ON theirs.organization_id = mine.organization_id
     AND theirs.user_id = p_subject_user_id
     AND theirs.status = 'active'
     AND (theirs.expires_at IS NULL OR theirs.expires_at > now())
    WHERE me.id = auth.uid()
      AND me.coverage_admin = true
  );
$$;

COMMENT ON FUNCTION public.is_coverage_admin_for_user(uuid) IS
  'True when the CALLER holds coverage_admin and shares an active, unexpired '
  'organization membership with the subject user. Replaces the unscoped '
  'EXISTS(users WHERE coverage_admin) predicate that let any coverage admin '
  'read and update every organization''s records. Definer so the policy does '
  'not read organization_memberships under the caller''s own RLS.';

-- A definer function is created EXECUTABLE BY PUBLIC in PostgreSQL, which in
-- Supabase means anon and authenticated both get it. Revoked explicitly:
--
--  - anon, because an anon-callable definer function taking a caller-supplied
--    id is the existence-oracle class already tracked in
--    docs/security/security-posture-exemptions.json, whose ratchet is AT its
--    declared limit. Adding one would fail sec:posture, correctly.
--  - PUBLIC first, because revoking from anon alone leaves the PUBLIC grant
--    in place and anon inherits it.
--
-- authenticated keeps EXECUTE because the policies above are evaluated as
-- that role. It is keyed on auth.uid() internally, so a caller learns only
-- whether they themselves are a coverage admin sharing an org with the
-- subject -- which they could determine from their own memberships anyway.
REVOKE ALL ON FUNCTION public.is_coverage_admin_for_user(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_coverage_admin_for_user(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.is_coverage_admin_for_user(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_coverage_admin_for_user(uuid) TO service_role;

-- ── anon's SELECT grant on the two tables ─────────────────────────────────
--
-- Revoked, and this is part of THIS change rather than an adjacent tidy-up.
--
-- RLS evaluates every policy applicable to the caller, so an anonymous SELECT
-- on these tables now invokes is_coverage_admin_for_user -- which anon cannot
-- execute, by the revoke above. The result would be
-- `permission denied for function is_coverage_admin_for_user` where today
-- anon silently gets zero rows. Measured on the isolated cluster: the suite's
-- anon checks returned an error rather than an empty set until this revoke
-- was added.
--
-- An error is a HARDER denial than an empty set, so this is not a security
-- regression -- but it is an observable behaviour change (PostgREST would
-- answer 403 rather than `[]`), and leaving it implicit would mean the first
-- person to see that error has to rediscover why.
--
-- Removing the grant is the better of the two fixes. Neither table has any
-- anonymous use: an access request is raised by a signed-in user about
-- themselves, and an extended profile belongs to one. With no grant the
-- policy is never reached, so anon is refused at the privilege layer, which
-- is where an unauthenticated caller should be refused.
--
-- The alternative -- granting anon EXECUTE on the helper -- was rejected. It
-- would add an anon-callable SECURITY DEFINER function taking a
-- caller-supplied id, which is the existence-oracle class tracked in
-- docs/security/security-posture-exemptions.json whose ratchet is already at
-- its declared limit of 16. sec:posture would fail, and it would be right to.
REVOKE SELECT ON TABLE public.team_access_requests FROM anon;
REVOKE SELECT ON TABLE public.user_profile_extended FROM anon;

-- ── team_access_requests ──────────────────────────────────────────────────
--
-- Scoped through `user_id`: the requester. A coverage admin may see and act on
-- a request raised by somebody in one of their own organizations.
DROP POLICY IF EXISTS "Admins can view all access requests" ON public.team_access_requests;
DROP POLICY IF EXISTS "Coverage admins view requests in their organizations" ON public.team_access_requests;
CREATE POLICY "Coverage admins view requests in their organizations"
  ON public.team_access_requests
  FOR SELECT
  USING (public.is_coverage_admin_for_user(user_id));

-- WITH CHECK as well as USING, which the original had not got.
--
-- Stated explicitly so the intended invariant is written down: both the row
-- you change and the row you leave behind must belong to someone you
-- administer.
--
-- HONESTLY LABELLED AS BELT-AND-BRACES, because I could not demonstrate it
-- doing independent work. Weakening it to `WITH CHECK (true)` on an isolated
-- cluster and then attempting the re-point -- setting a request's `user_id`
-- to a user in another organization -- still fails with
-- `42501 new row violates row-level security policy`, with no forced RLS
-- (relforcerowsecurity = false) and no user triggers on the table. Something
-- else in the policy set refuses it and I did not isolate what.
--
-- So: the clause is correct, it is free, and the invariant it states is the
-- one we want. What it is NOT is the thing currently stopping the attack, and
-- the injection that would have claimed otherwise was removed from
-- scripts/test-coverage-admin-org-scope.mjs rather than left in to imply a
-- proof that does not exist. The suite still asserts the re-point is refused
-- (check 23); it just does not attribute that to this clause.
DROP POLICY IF EXISTS "Admins can update access requests" ON public.team_access_requests;
DROP POLICY IF EXISTS "Coverage admins update requests in their organizations" ON public.team_access_requests;
CREATE POLICY "Coverage admins update requests in their organizations"
  ON public.team_access_requests
  FOR UPDATE
  USING (public.is_coverage_admin_for_user(user_id))
  WITH CHECK (public.is_coverage_admin_for_user(user_id));

-- ── user_profile_extended ─────────────────────────────────────────────────
--
-- Name kept, because it is referenced in the security documentation and a
-- rename would read as a new policy rather than a corrected one.
DROP POLICY IF EXISTS user_profile_extended_select_admin ON public.user_profile_extended;
CREATE POLICY user_profile_extended_select_admin
  ON public.user_profile_extended
  FOR SELECT
  USING (public.is_coverage_admin_for_user(user_id));
