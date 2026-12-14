-- The CURRENT state of the accepted_trades authorization surface, before the
-- fix.
--
-- Loaded after 00-harness.sql and 11-holdings-write-fixture.sql (which brings
-- portfolios, portfolio_memberships, morph_sessions, platform_admins, the
-- real is_active_org_admin_of_current_org and user_is_portfolio_member), and
-- BEFORE
-- supabase/migrations/20261214020000_accepted_trade_execute_authority.sql.
--
-- Every function below is reproduced from pg_get_functiondef character for
-- character. Only the columns that bear on authorization, plus the ones the
-- column-aware trigger protects, are reproduced.

-- ── portfolio_team: the SECOND source of PM authority ─────────────────────
--
-- Reproduced because it is load-bearing and easy to miss. The product reads
-- PM authority from both portfolio_memberships.is_portfolio_manager AND
-- portfolio_team.role, and ten of the live accepted trades are PM-authorised
-- only through this table. A fixture with just portfolio_memberships would
-- let a predicate that checks one source look correct.
--
-- The role column holds mixed casing on production -- 'Portfolio Manager',
-- 'pm', 'Analyst', 'analyst', 'cio', 'Support' -- which is why the predicate
-- lowercases and trims. The fixture carries that mixture on purpose.
CREATE TABLE IF NOT EXISTS public.portfolio_team (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  portfolio_id uuid NOT NULL REFERENCES public.portfolios(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text,
  UNIQUE (portfolio_id, user_id)
);
ALTER TABLE public.portfolio_team ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.portfolio_team TO authenticated;

DROP POLICY IF EXISTS portfolio_team_read_own ON public.portfolio_team;
CREATE POLICY portfolio_team_read_own ON public.portfolio_team FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- Verbatim from production.
CREATE OR REPLACE FUNCTION public.portfolio_in_current_org(p_portfolio_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM portfolios
    WHERE id = p_portfolio_id
      AND organization_id = current_org_id()
  );
$function$;

-- ── accepted_trades ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.accepted_trades (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  portfolio_id uuid NOT NULL REFERENCES public.portfolios(id) ON DELETE CASCADE,
  asset_id uuid,
  action text,
  sizing_input jsonb,
  sizing_spec jsonb,
  target_weight numeric,
  target_shares numeric,
  delta_weight numeric,
  delta_shares numeric,
  notional_value numeric,
  price_at_acceptance numeric,
  source text,
  decision_request_id uuid,
  lab_variant_id uuid,
  trade_queue_item_id uuid,
  proposal_id uuid,
  accepted_by uuid REFERENCES auth.users(id),
  acceptance_note text,
  execution_status text,
  execution_started_at timestamptz,
  execution_completed_at timestamptz,
  executed_by uuid REFERENCES auth.users(id),
  execution_note text,
  reconciliation_status text,
  reconciled_at timestamptz,
  reconciliation_detail jsonb,
  sort_order integer,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  is_active boolean DEFAULT true,
  reverted_at timestamptz,
  reverted_by uuid REFERENCES auth.users(id),
  revert_reason text,
  batch_id uuid,
  last_activity_at timestamptz,
  staleness_flagged_at timestamptz,
  corrects_accepted_trade_id uuid,
  execution_expected_by timestamptz
);
ALTER TABLE public.accepted_trades ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.accepted_trades TO authenticated;

-- ── The policies under test, verbatim as they stand today ─────────────────
--
-- Note that the MEMBER branch of UPDATE and DELETE carries no
-- portfolio_in_current_org test, while SELECT does. That asymmetry is
-- reproduced exactly, because the migration closes it and a fixture that
-- quietly fixed it first would make the relevant checks pass for free.

DROP POLICY IF EXISTS "Accepted trades: org-scoped" ON public.accepted_trades;
CREATE POLICY "Accepted trades: org-scoped"
  ON public.accepted_trades FOR SELECT TO authenticated
  USING (portfolio_in_current_org(portfolio_id)
         AND (user_is_portfolio_member(portfolio_id) OR is_active_org_admin_of_current_org()));

DROP POLICY IF EXISTS "Portfolio members or org admins can insert accepted trades" ON public.accepted_trades;
CREATE POLICY "Portfolio members or org admins can insert accepted trades"
  ON public.accepted_trades FOR INSERT TO authenticated
  WITH CHECK (user_is_portfolio_member(portfolio_id)
              OR (portfolio_in_current_org(portfolio_id) AND is_active_org_admin_of_current_org()));

DROP POLICY IF EXISTS "Portfolio members or org admins can update accepted trades" ON public.accepted_trades;
CREATE POLICY "Portfolio members or org admins can update accepted trades"
  ON public.accepted_trades FOR UPDATE TO authenticated
  USING (user_is_portfolio_member(portfolio_id)
         OR (portfolio_in_current_org(portfolio_id) AND is_active_org_admin_of_current_org()));

DROP POLICY IF EXISTS "Portfolio members or org admins can delete accepted trades" ON public.accepted_trades;
CREATE POLICY "Portfolio members or org admins can delete accepted trades"
  ON public.accepted_trades FOR DELETE TO authenticated
  USING (user_is_portfolio_member(portfolio_id)
         OR (portfolio_in_current_org(portfolio_id) AND is_active_org_admin_of_current_org()));
