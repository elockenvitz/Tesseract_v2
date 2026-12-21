-- ============================================================================
-- TEMPORARY PRODUCTION CONTAINMENT of the accepted-trade execution path.
--
-- This migration REMOVES the ability of signed-in users to commit a trade.
-- It is a deliberate, temporary loss of function, authorized on 2026-12-19,
-- and it STAYS IN PLACE until the corrected execution release is separately
-- approved. The inverse is
-- supabase/release/rollback/20261219210000_contain_accepted_trade_execution_rollback.sql
-- and running it restores the defective path, so it is for an availability
-- emergency, not for second thoughts.
--
-- ── WHY ─────────────────────────────────────────────────────────────────────
--
-- `resolveAcceptSizingBasis` valued every position at its CARRYING price for
-- both the numerator and the denominator of a weight. On Brightwater's NVDA
-- line that turned "add toward 8%" into a SELL of 31,528 shares. Production
-- holds 28 confirmed material cost-basis substitutions ($2,157,117 absolute
-- cash variance) and one direction reversal (accepted trade 180dc9cd, MSFT,
-- a `buy` committed as -1,674 shares). The application fix exists and is
-- verified, but is not released to production.
--
-- ── WHY THREE STATEMENTS AND NOT ONE ────────────────────────────────────────
--
-- Revoking INSERT on accepted_trades alone DOES NOT CONTAIN THE DEFECT.
-- Measured read-only on production 2026-12-19:
--
--   apply_trade_to_holdings(uuid,uuid,numeric,numeric,numeric)
--     prosecdef = false  (SECURITY INVOKER)
--     EXECUTE granted to: authenticated, service_role, postgres
--
-- It recomputes NOTHING. It accepts p_target_shares, p_delta_shares and
-- p_price and trusts all three, validating only that the price is non-null
-- and positive, then moves shares AND cash on those numbers. Because it is
-- SECURITY INVOKER the caller's own RLS applies -- and portfolio_holdings'
-- UPDATE policy is:
--
--   portfolio_in_current_org(portfolio_id)
--     AND (auth.uid() = created_by OR is_active_org_admin_of_current_org())
--
-- which a row owner or an org admin satisfies for their own book. So an
-- authenticated user could call the RPC directly through PostgREST, with
-- arbitrary shares and an arbitrary price, and mutate holdings and cash
-- WITHOUT CREATING AN accepted_trades ROW AT ALL. Statement 2 closes that.
--
-- Statement 3 is cleanup, not containment: anon holds INSERT on
-- accepted_trades (relacl 'anon=arwd/postgres') but all four of the table's
-- policies are TO authenticated, so RLS already denies anon every verb and
-- the grant is inert. It is revoked because an inert grant is one policy
-- change away from being live.
--
-- ── WHAT THIS DELIBERATELY DOES NOT DO ──────────────────────────────────────
--
-- It does not revoke UPDATE or INSERT on portfolio_holdings. A row owner or
-- org admin can therefore still edit their own holdings directly, which is
-- the application's existing manual import and maintenance surface. Closing
-- it would disable legitimate portfolio import, which is explicitly out of
-- scope. THIS IS A RESIDUAL BYPASS AND IT IS NOT CONTAINED BY THIS
-- MIGRATION: 10 of 32 production users own holdings rows, across 40
-- portfolios (1,466 rows, 39 of them CASH_USD). What it costs an actor is
-- that moving shares and cash coherently is now manual, unrecorded, and
-- leaves no accepted_trades row -- it is no longer one RPC call.
--
-- It does not touch SELECT, UPDATE or DELETE on accepted_trades, so reading
-- trades, annotating them, reverting them, reconciling them and every
-- research, recommendation and review surface continue to work. It does not
-- touch service_role, so server-side operations are unaffected. It creates
-- and drops no table, column, index, policy or trigger, and writes no row.
--
-- ── USER-VISIBLE EFFECT ─────────────────────────────────────────────────────
--
-- Approving a recommendation will FAIL with a permission error rather than
-- being hidden or disabled -- there is no feature flag on this path, and
-- adding one would be shipping a frontend change to production, which is not
-- authorized. 33 decision requests are pending on production and all 33
-- become un-approvable. That is the intended posture.
-- ============================================================================

BEGIN;

-- 1. The authorized revoke. Blocks all six application entry points
--    (acceptFromInboxToAcceptedTrade, createCorrectionTrade,
--    bulkPromoteFromSimulation, createAdHocAcceptedTrade,
--    bulkPromoteWithBatch, executeSimVariants), which all funnel through the
--    single insert in createAcceptedTrade, AND any direct PostgREST insert.
REVOKE INSERT ON public.accepted_trades FROM authenticated;

-- 2. The bypass. Without this, containment is a claim and not a fact.
--
--    BOTH revokes are required, and the PUBLIC one is not defensive padding.
--    PostgreSQL grants EXECUTE on a new function to PUBLIC by default, and
--    this project's own history records that a function here is "born
--    anon-executable". Where that default survives, revoking from
--    `authenticated` alone is a NO-OP THAT LOOKS LIKE A SUCCESS: the role
--    still executes the function through PUBLIC. This was reproduced on a
--    disposable PostgreSQL 17.11 cluster -- the revoke applied cleanly and
--    the role called the function immediately afterwards.
--
--    On production the default does NOT survive: proacl is
--    {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres},
--    with no PUBLIC entry, and has_function_privilege('anon', ...) is false
--    (measured 2026-12-19). So line 2b is a no-op HERE. It is kept because a
--    revoke whose correctness depends on an ACL nobody re-checks is the kind
--    of guard this repository has shipped broken before.
REVOKE EXECUTE ON FUNCTION
  public.apply_trade_to_holdings(uuid, uuid, numeric, numeric, numeric)
  FROM authenticated;
REVOKE EXECUTE ON FUNCTION
  public.apply_trade_to_holdings(uuid, uuid, numeric, numeric, numeric)
  FROM PUBLIC;

-- 3. Inert today; revoked so it cannot become live.
REVOKE INSERT ON public.accepted_trades FROM anon;

-- The record of the restriction, where anyone inspecting the table will see
-- it, including a future agent reading the schema rather than this file.
COMMENT ON TABLE public.accepted_trades IS
  'Committed trades. EXECUTION IS TEMPORARILY CONTAINED: INSERT was revoked '
  'from authenticated and anon on 2026-12-19, and EXECUTE on '
  'apply_trade_to_holdings was revoked from authenticated, because the commit '
  'path sized trades at carrying price rather than market and did not check '
  'that a trade''s direction matched its recorded action. SELECT/UPDATE/DELETE '
  'are intact so existing records stay readable and maintainable. Restoring '
  'INSERT requires the corrected execution release and separate approval; the '
  'inverse script is supabase/release/rollback/'
  '20261219210000_contain_accepted_trade_execution_rollback.sql.';

-- Fail the migration if the posture did not actually take. has_table_privilege
-- is correct here and has_any_column_privilege is ALSO checked, because this
-- table's grants are table-level today but a column-level grant would make
-- has_table_privilege answer FALSE on a table that is still writable -- the
-- exact trap assets-write-surface-manifest.json documents.
DO $$
BEGIN
  IF has_table_privilege('authenticated', 'public.accepted_trades', 'INSERT')
     OR has_any_column_privilege('authenticated', 'public.accepted_trades', 'INSERT') THEN
    RAISE EXCEPTION 'CONTAINMENT FAILED: authenticated still holds INSERT on accepted_trades';
  END IF;
  IF has_table_privilege('anon', 'public.accepted_trades', 'INSERT')
     OR has_any_column_privilege('anon', 'public.accepted_trades', 'INSERT') THEN
    RAISE EXCEPTION 'CONTAINMENT FAILED: anon still holds INSERT on accepted_trades';
  END IF;
  IF has_function_privilege('authenticated',
       'public.apply_trade_to_holdings(uuid,uuid,numeric,numeric,numeric)', 'EXECUTE') THEN
    RAISE EXCEPTION 'CONTAINMENT FAILED: authenticated can still execute apply_trade_to_holdings';
  END IF;
  -- And that nothing else was taken away with it.
  IF NOT has_any_column_privilege('authenticated', 'public.accepted_trades', 'SELECT') THEN
    RAISE EXCEPTION 'OVER-REVOKED: authenticated lost SELECT on accepted_trades';
  END IF;
  IF NOT has_any_column_privilege('authenticated', 'public.accepted_trades', 'UPDATE') THEN
    RAISE EXCEPTION 'OVER-REVOKED: authenticated lost UPDATE on accepted_trades';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.accepted_trades', 'INSERT') THEN
    RAISE EXCEPTION 'OVER-REVOKED: service_role lost INSERT on accepted_trades';
  END IF;
  IF NOT has_function_privilege('service_role',
       'public.apply_trade_to_holdings(uuid,uuid,numeric,numeric,numeric)', 'EXECUTE') THEN
    RAISE EXCEPTION 'OVER-REVOKED: service_role lost EXECUTE on apply_trade_to_holdings';
  END IF;
  -- Portfolio import and maintenance must survive untouched.
  IF NOT has_any_column_privilege('authenticated', 'public.portfolio_holdings', 'UPDATE') THEN
    RAISE EXCEPTION 'OVER-REVOKED: authenticated lost UPDATE on portfolio_holdings (import/maintenance)';
  END IF;
  RAISE NOTICE 'Execution contained. accepted_trades INSERT and apply_trade_to_holdings EXECUTE withdrawn from authenticated; SELECT/UPDATE/DELETE, service_role and portfolio import intact.';
END
$$;

COMMIT;
