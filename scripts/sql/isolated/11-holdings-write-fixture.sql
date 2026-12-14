-- Production's CURRENT state for the holdings write surface, before the fix.
--
-- Loaded after 00-harness.sql and BEFORE
-- supabase/migrations/20261214010000_holdings_write_portfolio_authority.sql,
-- so the suite can prove a non-member of a portfolio could write its holdings
-- and then prove the migration stops it. A test that only shows the post-fix
-- state cannot distinguish "the fix works" from "the fixture never leaked".
--
-- Copied from the live catalogue, not invented: the column list from
-- information_schema, the policies verbatim from pg_policies, and
-- user_is_portfolio_member reproduced from pg_get_functiondef character for
-- character. Only the columns that bear on authorization are reproduced.

-- ── platform admins ───────────────────────────────────────────────────────
-- The existing policies reference is_platform_admin(), which the harness does
-- not provide. Definer, as on production, because a policy predicate that
-- reads a table must not be evaluated under the caller's own RLS.
CREATE TABLE IF NOT EXISTS public.platform_admins (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = auth.uid());
$$;

-- ── the real org-admin predicate ──────────────────────────────────────────
--
-- 00-harness.sql stubs this as `SELECT false`, commented "not exercised by
-- these suites; fixtures are written as postgres". That is fine for suites
-- that never exercise it, and actively dangerous for this one: the migration
-- under test uses is_active_org_admin_of_current_org() as the administrative
-- escape hatch, so against the stub every "an org admin CAN write" check
-- fails and -- far worse -- every "a non-admin CANNOT write" check passes for
-- the wrong reason. A denial-only suite would have been uniformly green on a
-- predicate hardcoded to false.
--
-- Caught by checks 14 and 15, which are the paired POSITIVE assertions. This
-- is the argument for pairing every denial with a permission, stated as a
-- concrete incident rather than a principle.
--
-- Replaced here with production's definition, verbatim from
-- pg_get_functiondef.
CREATE OR REPLACE FUNCTION public.is_active_org_admin_of_current_org()
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM organization_memberships
    WHERE user_id = auth.uid()
      AND organization_id = current_org_id()
      AND status = 'active'
      AND is_org_admin = true
  );
$function$;

-- ── portfolios ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.portfolios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  team_id uuid
);
ALTER TABLE public.portfolios ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.portfolio_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  portfolio_id uuid NOT NULL REFERENCES public.portfolios(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  is_portfolio_manager boolean DEFAULT false,
  UNIQUE (portfolio_id, user_id)
);
ALTER TABLE public.portfolio_memberships ENABLE ROW LEVEL SECURITY;

-- Referenced by user_is_portfolio_member: administrative impersonation. Kept
-- because dropping it would quietly remove the morph branch from the
-- predicate under test, and that branch is exactly the "preserve
-- administrative workflows" case.
CREATE TABLE IF NOT EXISTS public.morph_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  target_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  is_active boolean DEFAULT true,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '1 hour',
  ended_at timestamptz
);
ALTER TABLE public.morph_sessions ENABLE ROW LEVEL SECURITY;

-- Verbatim from production's pg_get_functiondef.
CREATE OR REPLACE FUNCTION public.user_is_portfolio_member(p_portfolio_id uuid, p_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT
    -- Direct membership
    EXISTS (
      SELECT 1 FROM public.portfolio_memberships pm
      WHERE pm.portfolio_id = p_portfolio_id
        AND pm.user_id = p_user_id
    )
    -- OR the caller is morphing into a user who is a member
    OR EXISTS (
      SELECT 1
      FROM public.morph_sessions ms
      JOIN public.portfolio_memberships pm ON pm.user_id = ms.target_user_id
      WHERE ms.admin_user_id = auth.uid()
        AND ms.is_active = true
        AND ms.expires_at > now()
        AND ms.ended_at IS NULL
        AND pm.portfolio_id = p_portfolio_id
    );
$function$;

-- ── the holdings tables ───────────────────────────────────────────────────
-- organization_id is NULLABLE on both, as on production. Reproduced that way
-- on purpose: a NOT NULL here would hide the fact that a NULL already fails
-- `= current_org_id()`.
CREATE TABLE IF NOT EXISTS public.portfolio_holdings_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  portfolio_id uuid NOT NULL REFERENCES public.portfolios(id) ON DELETE CASCADE,
  snapshot_date date NOT NULL,
  source text NOT NULL DEFAULT 'upload',
  organization_id uuid,
  UNIQUE (portfolio_id, snapshot_date)
);
ALTER TABLE public.portfolio_holdings_snapshots ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.portfolio_holdings_positions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id uuid NOT NULL REFERENCES public.portfolio_holdings_snapshots(id) ON DELETE CASCADE,
  portfolio_id uuid NOT NULL REFERENCES public.portfolios(id) ON DELETE CASCADE,
  symbol text NOT NULL,
  shares numeric NOT NULL,
  organization_id uuid,
  UNIQUE (snapshot_id, symbol)
);
ALTER TABLE public.portfolio_holdings_positions ENABLE ROW LEVEL SECURITY;

-- ── Supabase's default grants ─────────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON public.portfolio_holdings_positions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.portfolio_holdings_snapshots TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.portfolios TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.portfolio_memberships TO authenticated;
GRANT SELECT ON public.portfolio_holdings_positions TO anon;
GRANT SELECT ON public.portfolio_holdings_snapshots TO anon;

-- Supporting read policies, so the suite can look up its own fixture rows as
-- the roles under test. Not the subject of the migration.
DROP POLICY IF EXISTS portfolios_read ON public.portfolios;
CREATE POLICY portfolios_read ON public.portfolios FOR SELECT TO authenticated
  USING (organization_id = current_org_id());

DROP POLICY IF EXISTS portfolio_memberships_read ON public.portfolio_memberships;
CREATE POLICY portfolio_memberships_read ON public.portfolio_memberships FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- ── The policies under test, verbatim as they stand today ─────────────────
--
-- Note what is MISSING from the two write policies and present in DELETE:
-- any test of the portfolio. That asymmetry is the defect.

DROP POLICY IF EXISTS "Holdings positions: org members can read" ON public.portfolio_holdings_positions;
CREATE POLICY "Holdings positions: org members can read"
  ON public.portfolio_holdings_positions FOR SELECT TO authenticated
  USING ((organization_id = current_org_id()) OR is_platform_admin());

DROP POLICY IF EXISTS "Holdings positions: org members can insert" ON public.portfolio_holdings_positions;
CREATE POLICY "Holdings positions: org members can insert"
  ON public.portfolio_holdings_positions FOR INSERT TO authenticated
  WITH CHECK ((organization_id = current_org_id()) OR is_platform_admin());

DROP POLICY IF EXISTS "Holdings positions: org members can update" ON public.portfolio_holdings_positions;
CREATE POLICY "Holdings positions: org members can update"
  ON public.portfolio_holdings_positions FOR UPDATE TO authenticated
  USING ((organization_id = current_org_id()) OR is_platform_admin());

DROP POLICY IF EXISTS "Holdings positions: org admins can delete" ON public.portfolio_holdings_positions;
CREATE POLICY "Holdings positions: org admins can delete"
  ON public.portfolio_holdings_positions FOR DELETE TO authenticated
  USING ((organization_id = current_org_id()) AND is_active_org_admin_of_current_org());

DROP POLICY IF EXISTS "Holdings snapshots: org members can read" ON public.portfolio_holdings_snapshots;
CREATE POLICY "Holdings snapshots: org members can read"
  ON public.portfolio_holdings_snapshots FOR SELECT TO authenticated
  USING ((organization_id = current_org_id()) OR is_platform_admin());

DROP POLICY IF EXISTS "Holdings snapshots: org members can insert" ON public.portfolio_holdings_snapshots;
CREATE POLICY "Holdings snapshots: org members can insert"
  ON public.portfolio_holdings_snapshots FOR INSERT TO authenticated
  WITH CHECK ((organization_id = current_org_id()) OR is_platform_admin());

DROP POLICY IF EXISTS "Holdings snapshots: org members can update" ON public.portfolio_holdings_snapshots;
CREATE POLICY "Holdings snapshots: org members can update"
  ON public.portfolio_holdings_snapshots FOR UPDATE TO authenticated
  USING ((organization_id = current_org_id()) OR is_platform_admin());

DROP POLICY IF EXISTS "Holdings snapshots: org admins can delete" ON public.portfolio_holdings_snapshots;
CREATE POLICY "Holdings snapshots: org admins can delete"
  ON public.portfolio_holdings_snapshots FOR DELETE TO authenticated
  USING ((organization_id = current_org_id()) AND is_active_org_admin_of_current_org());
