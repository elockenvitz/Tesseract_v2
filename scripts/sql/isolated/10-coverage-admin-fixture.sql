-- Production's CURRENT state for the coverage_admin surface, before the fix.
--
-- Loaded after 00-harness.sql and BEFORE
-- supabase/migrations/20261214000000_coverage_admin_org_scope.sql, so the
-- suite can prove the cross-organization leak exists and then prove the
-- migration closes it. A test that only shows the post-fix state cannot
-- distinguish "the fix works" from "the fixture never leaked".
--
-- Every object below is copied from the live catalogue, not invented: the
-- column list from information_schema, the policies verbatim from
-- pg_policies. Only the columns the policies and the suite actually touch are
-- reproduced; the rest of user_profile_extended's columns do not bear on
-- authorization.

-- `coverage_admin` lives on the harness's existing public.users.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS coverage_admin boolean DEFAULT false;

-- Production has no org admin flag in the harness's membership table.
ALTER TABLE public.organization_memberships
  ADD COLUMN IF NOT EXISTS is_org_admin boolean DEFAULT false;

CREATE TABLE IF NOT EXISTS public.team_access_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  request_type varchar NOT NULL,
  target_id uuid NOT NULL,
  target_name varchar,
  requested_role varchar,
  reason text,
  status varchar DEFAULT 'pending',
  reviewed_by uuid REFERENCES public.users(id),
  reviewed_at timestamptz,
  review_notes text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.user_profile_extended (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title varchar,
  user_type varchar,
  strategy_description text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

ALTER TABLE public.team_access_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_profile_extended ENABLE ROW LEVEL SECURITY;

-- Supabase's default grants. `anon` holds SELECT on production too; it is
-- reproduced so the suite can show that RLS, not the grant, is what denies an
-- anonymous caller.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.team_access_requests TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_profile_extended TO authenticated;
GRANT SELECT ON public.team_access_requests TO anon;
GRANT SELECT ON public.user_profile_extended TO anon;

-- ── the policies as production has them TODAY ─────────────────────────────
--
-- Note what is missing from the three "Admins" policies: any mention of an
-- organization.

DROP POLICY IF EXISTS "Users can view own access requests" ON public.team_access_requests;
CREATE POLICY "Users can view own access requests"
  ON public.team_access_requests FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can create own access requests" ON public.team_access_requests;
CREATE POLICY "Users can create own access requests"
  ON public.team_access_requests FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can cancel own pending requests" ON public.team_access_requests;
CREATE POLICY "Users can cancel own pending requests"
  ON public.team_access_requests FOR UPDATE
  USING (auth.uid() = user_id AND status::text = 'pending');

DROP POLICY IF EXISTS "Admins can view all access requests" ON public.team_access_requests;
CREATE POLICY "Admins can view all access requests"
  ON public.team_access_requests FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM users
    WHERE users.id = auth.uid() AND users.coverage_admin = true
  ));

DROP POLICY IF EXISTS "Admins can update access requests" ON public.team_access_requests;
CREATE POLICY "Admins can update access requests"
  ON public.team_access_requests FOR UPDATE
  USING (EXISTS (
    SELECT 1 FROM users
    WHERE users.id = auth.uid() AND users.coverage_admin = true
  ));

DROP POLICY IF EXISTS user_profile_extended_select_own ON public.user_profile_extended;
CREATE POLICY user_profile_extended_select_own
  ON public.user_profile_extended FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS user_profile_extended_insert_own ON public.user_profile_extended;
CREATE POLICY user_profile_extended_insert_own
  ON public.user_profile_extended FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS user_profile_extended_update_own ON public.user_profile_extended;
CREATE POLICY user_profile_extended_update_own
  ON public.user_profile_extended FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS user_profile_extended_select_admin ON public.user_profile_extended;
CREATE POLICY user_profile_extended_select_admin
  ON public.user_profile_extended FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM users
    WHERE users.id = auth.uid() AND users.coverage_admin = true
  ));

-- `users` needs RLS on for the inline EXISTS subqueries above to be a fair
-- reproduction: on production that subquery runs under the caller's RLS and
-- is satisfied by "Users can read their own profile".
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
GRANT SELECT, UPDATE ON public.users TO authenticated;

DROP POLICY IF EXISTS "Users can read their own profile" ON public.users;
CREATE POLICY "Users can read their own profile"
  ON public.users FOR SELECT
  USING (auth.uid() = id);

DROP POLICY IF EXISTS "Users can read users in current org" ON public.users;
CREATE POLICY "Users can read users in current org"
  ON public.users FOR SELECT
  USING (auth.uid() = id OR EXISTS (
    SELECT 1 FROM organization_memberships om
    WHERE om.user_id = users.id
      AND om.organization_id = current_org_id()
      AND om.status = 'active'
  ));

ALTER TABLE public.organization_memberships ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.organization_memberships TO authenticated;

-- Production's two user-facing SELECT policies, verbatim from pg_policies.
-- (Its third, `Platform admins can read all memberships`, needs
-- is_platform_admin() and platform_admins, which the harness does not model
-- and which bears on nothing here.)
--
-- These are DELIBERATELY NARROW, and notice HOW: the org-wide one routes
-- through `current_org_id()`, a SECURITY DEFINER function, and not through a
-- correlated subquery on organization_memberships itself.
--
-- That is not a style choice. My first attempt at this fixture wrote the
-- obvious-looking correlated subquery and the cluster answered
-- `infinite recursion detected in policy for relation
-- "organization_memberships"` -- a policy on a table cannot query that same
-- table under RLS. It is also the reason the migration's predicate is a
-- definer function: a policy that needs to know about memberships has no
-- other honest way to ask.
--
-- The consequence for this suite is the important part. A caller can see only
-- their CURRENT org's memberships, so a bare EXISTS over
-- organization_memberships inside a policy would answer a narrower question
-- than it appears to -- which is exactly the trap
-- is_coverage_admin_for_user() steps around by being definer.
DROP POLICY IF EXISTS "Users can read own memberships" ON public.organization_memberships;
CREATE POLICY "Users can read own memberships"
  ON public.organization_memberships FOR SELECT
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "Users can view current org memberships" ON public.organization_memberships;
CREATE POLICY "Users can view current org memberships"
  ON public.organization_memberships FOR SELECT
  USING (organization_id = current_org_id() AND status = 'active');
