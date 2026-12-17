-- The Ops console's client read path, as production actually has it.
--
-- Loaded after 00-harness.sql and 11-holdings-write-fixture.sql, which bring
-- organizations, organization_memberships, current_org_id(), the real
-- is_active_org_admin_of_current_org(), platform_admins and
-- is_platform_admin(), plus a `portfolios` table.
--
-- There is NO migration under test here. The defect is in the frontend: the
-- Ops client detail page read `portfolios` directly instead of calling the
-- platform-admin RPC that already exists. So this fixture reproduces the
-- production authorization surface exactly, and the suite proves four things
-- about it -- that the direct read really is confined, that the RPC really is
-- authorized, that an ordinary user really is denied, and that ordinary
-- same-org access is unaffected.
--
-- Everything below was copied from the live catalogue on 2026-12-16, not
-- invented: the policy expression verbatim from pg_get_expr(polqual), the
-- function body verbatim from pg_proc.prosrc, and the grants from
-- has_function_privilege. Both environments agree.

-- ── teams ─────────────────────────────────────────────────────────────────
-- The production SELECT policy on portfolios has a team_id branch that
-- subqueries `teams`. Reproduced so the policy under test is the whole
-- policy: dropping the branch would make the confinement look tighter than it
-- is, and a test must not flatter the thing it is testing.
CREATE TABLE IF NOT EXISTS public.teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text,
  organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE
);
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.teams TO authenticated;

-- ── portfolios: production's columns and its ONE select policy ─────────────
--
-- 11-holdings-write-fixture.sql creates portfolios without `status` and with
-- a simplified `portfolios_read`. Production has a status column and a single
-- permissive SELECT policy granted to `authenticated`. Measured: exactly one
-- SELECT policy, no second permissive policy that could OR in a wider
-- predicate. That matters -- PostgreSQL ORs permissive policies together, so
-- a diagnosis of "this read is confined" is only sound if you have counted
-- them.
ALTER TABLE public.portfolios ADD COLUMN IF NOT EXISTS status text DEFAULT 'active';
ALTER TABLE public.portfolios ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT true;
ALTER TABLE public.portfolios ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();

DROP POLICY IF EXISTS portfolios_read ON public.portfolios;
DROP POLICY IF EXISTS "Org members can view portfolios in current org" ON public.portfolios;

-- VERBATIM. Note what is absent: there is no is_platform_admin() disjunct.
-- The holdings tables have one on their read policies
-- ("(organization_id = current_org_id()) OR is_platform_admin()"); this table
-- does not, and that asymmetry is the whole defect.
CREATE POLICY "Org members can view portfolios in current org"
  ON public.portfolios FOR SELECT TO authenticated
  USING (
    (((organization_id = current_org_id()) OR (team_id IN ( SELECT teams.id
       FROM teams
      WHERE (teams.organization_id = current_org_id())))) AND ((status <> 'discarded'::text) OR is_active_org_admin_of_current_org()))
  );

-- ── the RPC the page should have been calling all along ───────────────────
--
-- VERBATIM from pg_proc.prosrc on BOTH staging and production. It is already
-- deployed to both, which is why the correction needs no migration.
CREATE OR REPLACE FUNCTION public.ops_client_portfolios(p_org_id uuid)
RETURNS TABLE(id uuid, name text, is_active boolean, created_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Platform admin required';
  END IF;

  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'p_org_id is required';
  END IF;

  RETURN QUERY
  SELECT p.id, p.name, p.is_active, p.created_at
  FROM portfolios p
  WHERE p.organization_id = p_org_id
  ORDER BY p.name;
END;
$function$;

-- Production's grants: executable by `authenticated`, NOT by `anon`.
-- Stated explicitly because a Supabase function is born anon-executable, so
-- the absence of a REVOKE is not the same as the absence of the grant.
REVOKE ALL ON FUNCTION public.ops_client_portfolios(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ops_client_portfolios(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.ops_client_portfolios(uuid) TO authenticated;
