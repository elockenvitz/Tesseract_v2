-- Production's state AFTER 20261214000000 and BEFORE 20261214030000.
--
-- Loaded after 00-harness.sql and 10-coverage-admin-fixture.sql, so the suite
-- begins from the rule that actually shipped -- `is_coverage_admin_for_user`,
-- the shared-organization rule -- and can prove the cross-organization
-- visibility it permits BEFORE the new migration closes it. A suite that only
-- shows the post-fix state cannot distinguish "the fix works" from "the
-- fixture never leaked".
--
-- Every object is copied from the live catalogue, not invented: column lists
-- from information_schema, policies verbatim from pg_policies.

-- ── Columns the harness's org-chart tables do not yet carry ───────────────
--
-- These exist in production and are the canonical organization-scoped
-- coverage mechanism. Measured there: 6 member rows, ALL belonging to the two
-- global coverage admins, and ZERO with is_coverage_admin = true. The
-- mechanism is fully wired and entirely unused.
ALTER TABLE public.org_chart_nodes
  ADD COLUMN IF NOT EXISTS coverage_admin_override boolean;
ALTER TABLE public.org_chart_node_members
  ADD COLUMN IF NOT EXISTS is_coverage_admin boolean DEFAULT false;
ALTER TABLE public.org_chart_node_members
  ADD COLUMN IF NOT EXISTS coverage_admin_blocked boolean DEFAULT false;

-- Memberships can expire in production. The harness's table has status but
-- not expires_at, and an expired grant is one of the cases under test.
ALTER TABLE public.organization_memberships
  ADD COLUMN IF NOT EXISTS expires_at timestamptz;

-- ── portfolios, the other target type ────────────────────────────────────
--
-- Only the two columns authorization touches. 14 of the 20 live requests are
-- request_type='portfolio' and resolve through this table.
CREATE TABLE IF NOT EXISTS public.portfolios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text
);
ALTER TABLE public.portfolios ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.portfolios TO authenticated;

-- ── is_platform_admin(), the restricted remediation path ─────────────────
--
-- Production derives this from the platform_admins TABLE -- server-side data,
-- never a caller-controlled JWT claim. Reproduced with the same shape so the
-- suite exercises the real predicate rather than a stub that is always false,
-- which would make the unresolved-target cases pass for the wrong reason.
CREATE TABLE IF NOT EXISTS public.platform_admins (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE
);
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (SELECT 1 FROM platform_admins WHERE user_id = auth.uid());
$$;
REVOKE ALL ON FUNCTION public.is_platform_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_platform_admin() TO authenticated;

-- ── The shipped rule is NOT reproduced here ──────────────────────────────
--
-- 20261214000000 is APPLIED by the runner between fixture 10 and this file,
-- so the starting state is the real deployed rule rather than a copy of it.
--
-- The first version of this fixture re-created that migration's function and
-- policies by hand. That left fixture 10's PRE-fix policies in place beside
-- them, because only the migration itself drops those -- and policies are
-- OR-ed, so the loose one still granted everything. Nine checks failed and
-- check 80 reported two policies still reading coverage_admin directly. A
-- hand copy of a migration is also free to drift from the migration.
--
-- ─────────────────────────────────────────────────────────────────────────
-- DATA. Shaped to reproduce the production situation that makes the loose
-- rule wrong: EVERY coverage admin is multi-organization.
--
--   ORG A  "Northwind"   -- the admin's own organization
--   ORG B  "Ridgeline"   -- the admin is also a member, but administers
--                           nothing there
--   ORG C  "Falkirk"     -- the admin is not a member at all
-- ─────────────────────────────────────────────────────────────────────────
INSERT INTO public.organizations (id, name) VALUES
  ('aaaa0000-0000-0000-0000-00000000000a', 'Northwind'),
  ('aaaa0000-0000-0000-0000-00000000000b', 'Ridgeline'),
  ('aaaa0000-0000-0000-0000-00000000000c', 'Falkirk')
ON CONFLICT (id) DO NOTHING;

INSERT INTO auth.users (id) VALUES
  ('1111aaaa-0000-0000-0000-000000000001'),  -- admin, orgs A + B
  ('1111aaaa-0000-0000-0000-000000000002'),  -- subject, orgs A + B
  ('1111aaaa-0000-0000-0000-000000000003'),  -- subject, org C only
  ('1111aaaa-0000-0000-0000-000000000004'),  -- platform admin
  ('1111aaaa-0000-0000-0000-000000000005'),  -- admin whose membership EXPIRED
  ('1111aaaa-0000-0000-0000-000000000006')   -- plain member of org A
ON CONFLICT (id) DO NOTHING;

-- UPDATE, not INSERT: the harness mirrors auth.users into public.users with
-- an AFTER INSERT trigger, so the rows already exist by the time we get here.
-- It also has no `email` column -- only the columns authorization touches.
--
-- BOTH the admin and the expired-membership user keep coverage_admin = true.
-- That is deliberate and is what makes check 80 meaningful: if the global flag
-- still conferred anything, the denials below could not hold.
UPDATE public.users SET coverage_admin = true,
  current_organization_id = 'aaaa0000-0000-0000-0000-00000000000a'
 WHERE id = '1111aaaa-0000-0000-0000-000000000001';
UPDATE public.users SET coverage_admin = false,
  current_organization_id = 'aaaa0000-0000-0000-0000-00000000000a'
 WHERE id = '1111aaaa-0000-0000-0000-000000000002';
UPDATE public.users SET coverage_admin = false,
  current_organization_id = 'aaaa0000-0000-0000-0000-00000000000c'
 WHERE id = '1111aaaa-0000-0000-0000-000000000003';
UPDATE public.users SET coverage_admin = false
 WHERE id = '1111aaaa-0000-0000-0000-000000000004';
UPDATE public.users SET coverage_admin = true,
  current_organization_id = 'aaaa0000-0000-0000-0000-00000000000a'
 WHERE id = '1111aaaa-0000-0000-0000-000000000005';
UPDATE public.users SET coverage_admin = false,
  current_organization_id = 'aaaa0000-0000-0000-0000-00000000000a'
 WHERE id = '1111aaaa-0000-0000-0000-000000000006';

INSERT INTO public.platform_admins (user_id) VALUES
  ('1111aaaa-0000-0000-0000-000000000004')
ON CONFLICT (user_id) DO NOTHING;

-- MULTI-ORGANIZATION, which is the whole point: the admin belongs to A and B.
INSERT INTO public.organization_memberships
  (id, organization_id, user_id, status, expires_at) VALUES
  ('bbbb0000-0000-0000-0000-000000000001', 'aaaa0000-0000-0000-0000-00000000000a', '1111aaaa-0000-0000-0000-000000000001', 'active', NULL),
  ('bbbb0000-0000-0000-0000-000000000002', 'aaaa0000-0000-0000-0000-00000000000b', '1111aaaa-0000-0000-0000-000000000001', 'active', NULL),
  -- the subject shares BOTH A and B with the admin
  ('bbbb0000-0000-0000-0000-000000000003', 'aaaa0000-0000-0000-0000-00000000000a', '1111aaaa-0000-0000-0000-000000000002', 'active', NULL),
  ('bbbb0000-0000-0000-0000-000000000004', 'aaaa0000-0000-0000-0000-00000000000b', '1111aaaa-0000-0000-0000-000000000002', 'active', NULL),
  -- a subject in C only, where the admin has no membership
  ('bbbb0000-0000-0000-0000-000000000005', 'aaaa0000-0000-0000-0000-00000000000c', '1111aaaa-0000-0000-0000-000000000003', 'active', NULL),
  -- EXPIRED membership in A, with a live node grant: authority must not
  -- outlive the membership
  ('bbbb0000-0000-0000-0000-000000000006', 'aaaa0000-0000-0000-0000-00000000000a', '1111aaaa-0000-0000-0000-000000000005', 'active', now() - interval '1 day'),
  ('bbbb0000-0000-0000-0000-000000000007', 'aaaa0000-0000-0000-0000-00000000000a', '1111aaaa-0000-0000-0000-000000000006', 'active', NULL),
  -- MEMBER must be an ACTIVE member of org C, because the blocked-grant case
  -- is tested there. Without this row the membership join already fails and
  -- the denial proves nothing about coverage_admin_blocked -- confirmed by
  -- injection: removing the blocked condition left the suite green.
  ('bbbb0000-0000-0000-0000-000000000008', 'aaaa0000-0000-0000-0000-00000000000c', '1111aaaa-0000-0000-0000-000000000006', 'active', NULL)
ON CONFLICT (id) DO NOTHING;

-- Org chart: one node per organization.
INSERT INTO public.org_chart_nodes
  (id, organization_id, node_type, name, is_active) VALUES
  ('cccc0000-0000-0000-0000-00000000000a', 'aaaa0000-0000-0000-0000-00000000000a', 'division',   'Equities A',  true),
  ('cccc0000-0000-0000-0000-00000000000b', 'aaaa0000-0000-0000-0000-00000000000b', 'department', 'Credit B',    true),
  ('cccc0000-0000-0000-0000-00000000000c', 'aaaa0000-0000-0000-0000-00000000000c', 'team',       'Macro C',     true)
ON CONFLICT (id) DO NOTHING;

-- THE GRANT, and only in org A. The admin is a member of B too but holds no
-- coverage authority there -- the exact distinction the new rule turns on.
INSERT INTO public.org_chart_node_members
  (id, node_id, user_id, role, is_coverage_admin, coverage_admin_blocked) VALUES
  ('dddd0000-0000-0000-0000-000000000001', 'cccc0000-0000-0000-0000-00000000000a', '1111aaaa-0000-0000-0000-000000000001', 'lead', true,  false),
  -- present in B's chart, but NOT a coverage admin there
  ('dddd0000-0000-0000-0000-000000000002', 'cccc0000-0000-0000-0000-00000000000b', '1111aaaa-0000-0000-0000-000000000001', 'member', false, false),
  -- granted AND blocked: blocked must win
  ('dddd0000-0000-0000-0000-000000000003', 'cccc0000-0000-0000-0000-00000000000c', '1111aaaa-0000-0000-0000-000000000006', 'lead', true,  true),
  -- live grant in A, but this user's membership has EXPIRED
  ('dddd0000-0000-0000-0000-000000000004', 'cccc0000-0000-0000-0000-00000000000a', '1111aaaa-0000-0000-0000-000000000005', 'lead', true,  false)
ON CONFLICT (id) DO NOTHING;

-- Portfolios, one per organization.
INSERT INTO public.portfolios (id, organization_id, name) VALUES
  ('eeee0000-0000-0000-0000-00000000000a', 'aaaa0000-0000-0000-0000-00000000000a', 'Northwind Core'),
  ('eeee0000-0000-0000-0000-00000000000b', 'aaaa0000-0000-0000-0000-00000000000b', 'Ridgeline Core'),
  ('eeee0000-0000-0000-0000-00000000000c', 'aaaa0000-0000-0000-0000-00000000000c', 'Falkirk Core')
ON CONFLICT (id) DO NOTHING;

-- ── The requests ─────────────────────────────────────────────────────────
INSERT INTO public.team_access_requests
  (id, user_id, request_type, target_id, target_name, status) VALUES
  -- R1 legitimate: resource in A, where the admin holds authority
  ('ffff0000-0000-0000-0000-000000000001', '1111aaaa-0000-0000-0000-000000000002',
   'portfolio', 'eeee0000-0000-0000-0000-00000000000a', 'Northwind Core', 'pending'),
  -- R2 THE LEAK: resource in B. The admin shares org B with this subject, so
  -- the SHIPPED rule shows it -- but the admin administers nothing in B.
  ('ffff0000-0000-0000-0000-000000000002', '1111aaaa-0000-0000-0000-000000000002',
   'portfolio', 'eeee0000-0000-0000-0000-00000000000b', 'Ridgeline Core', 'pending'),
  -- R3 resource in C, subject in C. No shared org, so denied under both rules.
  ('ffff0000-0000-0000-0000-000000000003', '1111aaaa-0000-0000-0000-000000000003',
   'portfolio', 'eeee0000-0000-0000-0000-00000000000c', 'Falkirk Core', 'pending'),
  -- R4 a DIVISION target in A, resolved through org_chart_nodes
  ('ffff0000-0000-0000-0000-000000000004', '1111aaaa-0000-0000-0000-000000000002',
   'division', 'cccc0000-0000-0000-0000-00000000000a', 'Equities A', 'pending'),
  -- R5 a DEPARTMENT target in B: resolves, but the admin has no authority there
  ('ffff0000-0000-0000-0000-000000000005', '1111aaaa-0000-0000-0000-000000000002',
   'department', 'cccc0000-0000-0000-0000-00000000000b', 'Credit B', 'pending'),
  -- R6 ORPHAN: target exists in neither portfolios nor org_chart_nodes.
  -- Production has exactly one of these.
  ('ffff0000-0000-0000-0000-000000000006', '1111aaaa-0000-0000-0000-000000000002',
   'division', '00000000-dead-0000-0000-000000000000', 'Vanished Division', 'pending'),
  -- R7 an unknown request_type, which must resolve to NULL rather than to
  -- "any organization"
  ('ffff0000-0000-0000-0000-000000000007', '1111aaaa-0000-0000-0000-000000000002',
   'spaceship', 'eeee0000-0000-0000-0000-00000000000a', 'Not a real type', 'pending')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.user_profile_extended (id, user_id, user_type) VALUES
  ('a0a00000-0000-0000-0000-000000000002', '1111aaaa-0000-0000-0000-000000000002', 'investor'),
  ('a0a00000-0000-0000-0000-000000000003', '1111aaaa-0000-0000-0000-000000000003', 'investor')
ON CONFLICT (id) DO NOTHING;
