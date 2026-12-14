-- ─────────────────────────────────────────────────────────────────────────
-- Coverage-admin authority becomes ORGANIZATION-SCOPED, resolved against the
-- organization that OWNS the requested resource.
--
-- Supersedes the scoping in 20261214000000. That migration replaced an
-- entirely unscoped `EXISTS(users WHERE coverage_admin)` predicate with
-- `is_coverage_admin_for_user(subject)`, which requires the caller and the
-- SUBJECT to share an active organization. That was a strict improvement and
-- it is applied. It is still not the right rule.
--
-- WHY IT IS NOT THE RIGHT RULE, measured on production 2026-12-14:
--
--   coverage admins                                  2
--   of those, in MORE THAN ONE organization          2  -- all of them
--   requests visible under the shared-org rule       19 of 20
--   visible under a resource-owning-org rule         13
--   rows in genuine excess TODAY                      0
--
-- Zero today, but that is a property of the DATA, not of the rule. A single
-- portfolio request in an organization the admin is not a member of, raised
-- by a subject who shares a DIFFERENT organization with them, is visible
-- immediately. Every coverage admin on the system is multi-organization, so
-- there is no population for whom the loose rule is equivalent to the strict
-- one.
--
-- THE AUTHORITY MOVES. `users.coverage_admin` is a GLOBAL boolean: "coverage
-- admin OF organization X" cannot be expressed with it at all. The canonical
-- organization-scoped mechanism ALREADY EXISTS and is used by nothing:
--
--   org_chart_node_members.is_coverage_admin        per-node grant
--   org_chart_node_members.coverage_admin_blocked   per-node revocation
--   org_chart_nodes.organization_id                 the owning organization
--
-- So no competing source of authority is created here. This migration makes
-- that existing mechanism the authority and leaves the global flag in place,
-- unread by the policies below, for deliberate retirement once its remaining
-- consumers are migrated.
--
-- NOTHING IS GRANTED BY THIS MIGRATION. Measured: `org_chart_node_members`
-- holds 6 rows, ALL belonging to the two global coverage admins, and NONE
-- with `is_coverage_admin = true`. `organization_audit_log` holds 300 rows
-- and ZERO `user.coverage_admin_changed` events, so there is no evidence of
-- how either global grant was made or which organization it was meant for.
-- Both admins do have org-chart membership in exactly ONE organization while
-- belonging to 2 and 4 respectively -- suggestive, but presence in an org
-- chart is not a grant of authority over coverage, and inferring one would be
-- exactly the automatic propagation this must not do.
--
-- Attribution is therefore UNCERTAIN for both, and this FAILS CLOSED: after
-- this migration no one holds coverage-admin authority until it is granted
-- per organization, deliberately, through the node mechanism. That is a
-- deliberate, visible loss of access rather than a silent widening.
-- ─────────────────────────────────────────────────────────────────────────

-- ── 1. Does the CALLER hold coverage-admin authority IN a given org? ──────
--
-- Definer because it reads org_chart_node_members and organization_memberships,
-- which the caller's own RLS would otherwise filter -- a policy subquery runs
-- under the caller's RLS and would silently see nothing. Keyed on auth.uid()
-- internally so it cannot be used to ask about anyone else.
CREATE OR REPLACE FUNCTION public.is_coverage_admin_for_org(p_org uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT p_org IS NOT NULL AND EXISTS (
    SELECT 1
    FROM org_chart_node_members ncm
    JOIN org_chart_nodes n
      ON n.id = ncm.node_id
     AND n.organization_id = p_org
     AND n.is_active IS NOT FALSE
    -- The caller must still be an active, unexpired member of that
    -- organization. A node grant that outlives the membership is not
    -- authority: removed-member access is the case every tenant-isolation
    -- test in this project is required to deny.
    JOIN organization_memberships m
      ON m.user_id = ncm.user_id
     AND m.organization_id = p_org
     AND m.status = 'active'
     AND (m.expires_at IS NULL OR m.expires_at > now())
    WHERE ncm.user_id = auth.uid()
      AND ncm.is_coverage_admin = true
      -- Blocked wins over granted. A revocation that can be defeated by a
      -- second grant elsewhere in the tree is not a revocation.
      AND ncm.coverage_admin_blocked IS NOT TRUE
  );
$$;

COMMENT ON FUNCTION public.is_coverage_admin_for_org(uuid) IS
  'True when the CALLER holds coverage-admin authority in the given '
  'organization, derived from org_chart_node_members.is_coverage_admin on a '
  'node owned by that organization, with coverage_admin_blocked honoured and '
  'an active unexpired organization membership required. Does NOT read '
  'users.coverage_admin: that flag is global and cannot express per-org '
  'authority. Definer so the policy does not read the membership tables '
  'under the caller''s own RLS.';

-- ── 2. Which organization OWNS a team_access_request's target? ────────────
--
-- The table is polymorphic -- request_type + target_id, no organization_id,
-- no foreign key -- so the owning organization has to be resolved per type.
--
-- Resolution measured on production 2026-12-14, all 20 live rows:
--
--   portfolio   14  ->  portfolios.organization_id        14 resolve
--   division     3  ->  org_chart_nodes.organization_id    2 resolve
--   department   2  ->  org_chart_nodes.organization_id    2 resolve
--   team         1  ->  org_chart_nodes.organization_id    1 resolves
--                                                   total 19 of 20
--
-- org_chart_nodes is the canonical organizational hierarchy and its
-- node_type values match request_type exactly (division/department/team), so
-- the join is not a guess. An earlier reading of this concluded that division
-- and department had no table at all; that was wrong -- I looked for tables
-- NAMED `divisions` and `departments` and did not look at the hierarchy.
--
-- Returns NULL when the target resolves to nothing. NULL is NOT "any org":
-- every policy below requires a non-null owner, and
-- is_coverage_admin_for_org(NULL) is false by its first conjunct.
CREATE OR REPLACE FUNCTION public.team_access_request_owner_org(
  p_request_type text,
  p_target_id uuid
)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN p_target_id IS NULL THEN NULL
    WHEN lower(coalesce(p_request_type, '')) = 'portfolio' THEN
      (SELECT p.organization_id FROM portfolios p WHERE p.id = p_target_id)
    WHEN lower(coalesce(p_request_type, '')) IN ('division', 'department', 'team') THEN
      (SELECT n.organization_id FROM org_chart_nodes n WHERE n.id = p_target_id)
    ELSE NULL
  END;
$$;

COMMENT ON FUNCTION public.team_access_request_owner_org(text, uuid) IS
  'The organization owning a team_access_request target, resolved from '
  'portfolios for request_type=portfolio and from org_chart_nodes (the '
  'canonical organizational hierarchy) for division/department/team. NULL '
  'when the target resolves to nothing -- which every caller must treat as '
  'UNAUTHORIZED, never as unrestricted.';

-- Both are created EXECUTABLE BY PUBLIC in PostgreSQL, which in Supabase
-- means anon too. Revoked from PUBLIC first, because revoking from anon
-- alone leaves the PUBLIC grant in place and anon inherits it.
REVOKE ALL ON FUNCTION public.is_coverage_admin_for_org(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_coverage_admin_for_org(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.is_coverage_admin_for_org(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_coverage_admin_for_org(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.team_access_request_owner_org(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.team_access_request_owner_org(text, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.team_access_request_owner_org(text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.team_access_request_owner_org(text, uuid) TO service_role;

-- ── 3. team_access_requests: authority follows the RESOURCE ───────────────
--
-- The subject's organizations no longer appear anywhere in these policies.
-- Sharing an organization with the requester is not authority over the
-- resource they are asking for.
DROP POLICY IF EXISTS "Coverage admins view requests in their organizations"
  ON public.team_access_requests;
DROP POLICY IF EXISTS "Coverage admins update requests in their organizations"
  ON public.team_access_requests;

-- DROP IF EXISTS before each CREATE, including the policies this migration
-- itself creates, so the file is RE-RUNNABLE. A migration that fails its
-- second run cannot be retried after a partial failure, and that is the
-- moment you most need to retry it. The first draft of this file omitted
-- these four and died on "policy ... already exists"; the runner applies the
-- migration twice precisely to catch that.
DROP POLICY IF EXISTS "Coverage admins view requests for resources they administer"
  ON public.team_access_requests;
CREATE POLICY "Coverage admins view requests for resources they administer"
  ON public.team_access_requests
  FOR SELECT
  USING (
    public.is_coverage_admin_for_org(
      public.team_access_request_owner_org(request_type, target_id)
    )
  );

DROP POLICY IF EXISTS "Coverage admins action requests for resources they administer"
  ON public.team_access_requests;
CREATE POLICY "Coverage admins action requests for resources they administer"
  ON public.team_access_requests
  FOR UPDATE
  USING (
    public.is_coverage_admin_for_org(
      public.team_access_request_owner_org(request_type, target_id)
    )
  )
  -- WITH CHECK as well as USING, and deliberately: without it a row could be
  -- UPDATEd out of the caller's authority -- retargeted at another
  -- organization's resource -- and the USING clause would never see the new
  -- values. The fix for a writer-controlled escape goes in WITH CHECK.
  WITH CHECK (
    public.is_coverage_admin_for_org(
      public.team_access_request_owner_org(request_type, target_id)
    )
  );

-- ── 4. Unresolved targets: PRESERVED, never actionable ───────────────────
--
-- One live division request points at a target that exists in neither
-- portfolios nor org_chart_nodes. Under the rule above its owning
-- organization is NULL, so no coverage admin can see or action it -- which is
-- correct: nobody can establish who is entitled to decide it.
--
-- The row is NOT deleted and NOT hidden from everyone. It stays readable by
-- its own author (the pre-existing own-row policy, untouched) and by platform
-- admins, who are the restricted remediation path: they can see it, identify
-- the dangling target, and either repair the target or close the request.
--
-- is_platform_admin() derives from the platform_admins table, which is
-- server-side data and not a caller-controlled JWT claim.
DROP POLICY IF EXISTS "Platform admins view access requests with unresolved targets"
  ON public.team_access_requests;
CREATE POLICY "Platform admins view access requests with unresolved targets"
  ON public.team_access_requests
  FOR SELECT
  USING (
    public.team_access_request_owner_org(request_type, target_id) IS NULL
    AND public.is_platform_admin()
  );

DROP POLICY IF EXISTS "Platform admins remediate access requests with unresolved targets"
  ON public.team_access_requests;
CREATE POLICY "Platform admins remediate access requests with unresolved targets"
  ON public.team_access_requests
  FOR UPDATE
  USING (
    public.team_access_request_owner_org(request_type, target_id) IS NULL
    AND public.is_platform_admin()
  )
  WITH CHECK (public.is_platform_admin());

-- ── 5. user_profile_extended ─────────────────────────────────────────────
--
-- This table has no resource to own -- the subject IS the resource -- so
-- "the organization owning the requested resource" is the organization the
-- subject belongs to. The caller must hold coverage-admin authority in an
-- organization the subject is an ACTIVE member of.
--
-- This is still subject-relative, necessarily. The difference from the
-- superseded rule is that the caller must hold authority IN that specific
-- organization, rather than merely sharing some organization with them.
DROP POLICY IF EXISTS user_profile_extended_select_admin
  ON public.user_profile_extended;

CREATE POLICY user_profile_extended_select_admin
  ON public.user_profile_extended
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM public.organization_memberships subject
      WHERE subject.user_id = user_profile_extended.user_id
        AND subject.status = 'active'
        AND (subject.expires_at IS NULL OR subject.expires_at > now())
        AND public.is_coverage_admin_for_org(subject.organization_id)
    )
  );

-- ── 6. The global flag is now unread by these policies ───────────────────
--
-- Left in place, not dropped: is_coverage_admin() and the frontend still read
-- it, and dropping a column whose consumers are live is a different change.
-- Marked so the next person does not treat it as authoritative.
COMMENT ON COLUMN public.users.coverage_admin IS
  'DEPRECATED, pending retirement. A GLOBAL boolean: it cannot express '
  'per-organization authority, and until 20261214030000 it granted every '
  'holder authority over every organization they shared with a subject. The '
  'authoritative source is now org_chart_node_members.is_coverage_admin, via '
  'is_coverage_admin_for_org(uuid). No policy on team_access_requests or '
  'user_profile_extended reads this column. Remaining consumers: '
  'is_coverage_admin() and the frontend. Do not add new ones.';
