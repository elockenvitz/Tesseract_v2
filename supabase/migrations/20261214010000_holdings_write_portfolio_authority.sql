-- Require portfolio authority to WRITE portfolio holdings.
--
-- ── Why ───────────────────────────────────────────────────────────────────
--
-- The INSERT and UPDATE policies on both holdings tables scoped writes to the
-- caller's current organization and no further -- they carried no test of the
-- portfolio the row belongs to. Holdings are the basis of every weight,
-- exposure and active-risk figure the product shows, so write authority over
-- them is worth stating precisely rather than inferring from organization
-- membership.
--
-- Impact analysis is deliberately kept out of this repository; it is in the
-- local security triage note. If you are reviewing this and need it, ask the
-- repository owner rather than reconstructing it from the policy definitions.
--
-- The DELETE policies were already restricted to active organization admins
-- and are left exactly as they are.
--
-- The SELECT policies are also left alone, deliberately. Organization-wide
-- READ of holdings is what the dashboards, asset weights and exposure views
-- are built on; narrowing it is a product decision with a wide blast radius,
-- not a security fix, and bundling it here would make this unreviewable.
-- Write authority is the part that was missing.
--
-- ── The predicate ─────────────────────────────────────────────────────────
--
--   (organization_id = current_org_id()
--    AND (user_is_portfolio_member(portfolio_id)
--         OR is_active_org_admin_of_current_org()))
--   OR is_platform_admin()
--
-- Three deliberate choices:
--
--  1. public.user_is_portfolio_member(uuid, uuid DEFAULT auth.uid()) is the
--     table's own existing permission predicate -- already SECURITY DEFINER,
--     already used by accepted_trades, and it already honours an active morph
--     session, so administrative impersonation keeps working. Reusing it
--     beats inventing a second notion of portfolio access that can drift from
--     the first.
--
--  2. The organization test is KEPT and ANDed, not replaced. Portfolio
--     membership alone would let a stale membership row reach across an
--     organization boundary. Both must hold.
--
--  3. is_active_org_admin_of_current_org() is an explicit escape hatch, so an
--     organization admin can still perform operational holdings uploads for
--     portfolios they do not personally sit on. That is a real workflow and
--     removing it would be a regression dressed as a fix.
--
-- ── Measured before writing this ──────────────────────────────────────────
--
-- 32 portfolios currently hold positions. 31 of them have at least one
-- portfolio_memberships row, so the new predicate leaves their writers
-- unaffected.
--
-- ONE does not: a portfolio with 36 positions whose organization also has
-- ZERO active organization admins. After this change no client-path caller
-- can write that portfolio's holdings.
--
-- That is the correct outcome rather than a casualty. A portfolio with no
-- members, in an organization with no admins, has no legitimate writer; what
-- changes is that the database now says so instead of accepting writes from
-- anyone who happens to share the organization. Granting membership, or
-- making someone an organization admin, restores write access immediately --
-- and either of those is an authorization decision that ought to be made
-- explicitly. docs/security/holdings-write-authority.md names the portfolio
-- and carries the query that finds any others as the data grows.
--
-- Also measured: neither table has a row with a NULL portfolio_id, so the
-- predicate is never evaluated against a NULL portfolio. organization_id IS
-- nullable on both, but a NULL there already fails `= current_org_id()`
-- today, so this change does not alter the behaviour of such a row.
--
-- ── Not in scope ──────────────────────────────────────────────────────────
--
-- supabase/functions/holdings-api is service_role and therefore bypasses RLS
-- entirely. It authenticates a hashed API key and already rejects a portfolio
-- whose organization differs from the key's, so it is organization-scoped but
-- NOT portfolio-scoped -- the same gap, reachable only by a holder of that
-- organization's own integration key. Defensible for an integration
-- credential and out of scope here; recorded in the doc as a follow-up so it
-- is not mistaken for something this migration covered.
--
-- Re-runnable: every policy is dropped by name before being recreated.

-- ── portfolio_holdings_positions ──────────────────────────────────────────

DROP POLICY IF EXISTS "Holdings positions: org members can insert"
  ON public.portfolio_holdings_positions;
DROP POLICY IF EXISTS "Holdings positions: portfolio writers can insert"
  ON public.portfolio_holdings_positions;
CREATE POLICY "Holdings positions: portfolio writers can insert"
  ON public.portfolio_holdings_positions FOR INSERT TO authenticated
  WITH CHECK (
    (
      organization_id = current_org_id()
      AND (
        public.user_is_portfolio_member(portfolio_id)
        OR public.is_active_org_admin_of_current_org()
      )
    )
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "Holdings positions: org members can update"
  ON public.portfolio_holdings_positions;
DROP POLICY IF EXISTS "Holdings positions: portfolio writers can update"
  ON public.portfolio_holdings_positions;
-- USING and WITH CHECK both, and spelled out rather than left to default.
-- An UPDATE policy with no WITH CHECK reuses USING, which happens to be right
-- here -- but "happens to be right" is how the coverage_admin UPDATE policy
-- was described too. The invariant wanted is that the row you change and the
-- row you leave behind BOTH belong to a portfolio you may write.
CREATE POLICY "Holdings positions: portfolio writers can update"
  ON public.portfolio_holdings_positions FOR UPDATE TO authenticated
  USING (
    (
      organization_id = current_org_id()
      AND (
        public.user_is_portfolio_member(portfolio_id)
        OR public.is_active_org_admin_of_current_org()
      )
    )
    OR public.is_platform_admin()
  )
  WITH CHECK (
    (
      organization_id = current_org_id()
      AND (
        public.user_is_portfolio_member(portfolio_id)
        OR public.is_active_org_admin_of_current_org()
      )
    )
    OR public.is_platform_admin()
  );

-- ── portfolio_holdings_snapshots ──────────────────────────────────────────

DROP POLICY IF EXISTS "Holdings snapshots: org members can insert"
  ON public.portfolio_holdings_snapshots;
DROP POLICY IF EXISTS "Holdings snapshots: portfolio writers can insert"
  ON public.portfolio_holdings_snapshots;
CREATE POLICY "Holdings snapshots: portfolio writers can insert"
  ON public.portfolio_holdings_snapshots FOR INSERT TO authenticated
  WITH CHECK (
    (
      organization_id = current_org_id()
      AND (
        public.user_is_portfolio_member(portfolio_id)
        OR public.is_active_org_admin_of_current_org()
      )
    )
    OR public.is_platform_admin()
  );

DROP POLICY IF EXISTS "Holdings snapshots: org members can update"
  ON public.portfolio_holdings_snapshots;
DROP POLICY IF EXISTS "Holdings snapshots: portfolio writers can update"
  ON public.portfolio_holdings_snapshots;
CREATE POLICY "Holdings snapshots: portfolio writers can update"
  ON public.portfolio_holdings_snapshots FOR UPDATE TO authenticated
  USING (
    (
      organization_id = current_org_id()
      AND (
        public.user_is_portfolio_member(portfolio_id)
        OR public.is_active_org_admin_of_current_org()
      )
    )
    OR public.is_platform_admin()
  )
  WITH CHECK (
    (
      organization_id = current_org_id()
      AND (
        public.user_is_portfolio_member(portfolio_id)
        OR public.is_active_org_admin_of_current_org()
      )
    )
    OR public.is_platform_admin()
  );
