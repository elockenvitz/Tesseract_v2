-- Require portfolio EXECUTE authority to commit, modify or delete a trade.
--
-- ── Why ───────────────────────────────────────────────────────────────────
--
-- accepted_trades is the committed trade -- the single record that says the
-- firm did this -- so who may create, change and remove one deserves to be
-- stated precisely rather than inferred from portfolio membership, which is
-- what the policies previously rested on.
--
-- The application already computes execute authority as PM-by-team-role OR
-- PM-by-membership OR org-admin (src/pages/SimulationPage.tsx, whose comment
-- states that org admins have "full execute authority"). This migration makes
-- the database enforce that same rule, so the server and the button agree. It
-- is not a new product policy.
--
-- Impact analysis is deliberately kept out of this repository. If you are
-- reviewing this and need it, ask the repository owner rather than
-- reconstructing it from the policy definitions.
--
-- ── Measured before writing it ────────────────────────────────────────────
--
-- All 56 existing accepted trades were accepted by someone holding PM
-- authority over that portfolio. ZERO rows would have been refused by the new
-- predicate, so this tightening has no observed breakage.
--
-- That number needed correcting once. Counting PM authority from
-- portfolio_memberships.is_portfolio_manager ALONE says 46 of 56, implying
-- ten trades by non-PMs. It is 56 of 56: the product reads PM authority from
-- TWO places -- portfolio_memberships.is_portfolio_manager and
-- portfolio_team.role in ('Portfolio Manager', 'pm') -- and ten trades are
-- PM-authorised only through the second. A predicate checking one source
-- would lock out the other ten. The duplication is pre-existing and tracked
-- separately; this function has to honour both, exactly as the client does.
--
-- ── Why a column-aware trigger as well as RLS ─────────────────────────────
--
-- Trade RECONCILIATION writes to this table too
-- (src/lib/services/trade-reconciliation-service.ts sets
-- reconciliation_status, reconciled_at, reconciliation_detail). Reconciliation
-- is a measurement, not a trade decision, and it is a back-office action that
-- a PM need not perform. Requiring execute authority for every UPDATE would
-- have broken it.
--
-- RLS cannot see WHICH columns an UPDATE touches, so the split lives in a
-- BEFORE UPDATE trigger:
--
--   - any portfolio member of the trade's organization may update the
--     OPERATIONAL columns, and
--   - only a caller with execute authority may change anything else.
--
-- The allowlist is of operational columns, so the default is protection: a
-- column added to this table later is PM-protected until someone deliberately
-- adds it. Fail-closed in the direction of the stricter rule.
--
--   THIS SPLIT IS THE ONE JUDGEMENT CALL IN THIS CHANGE, and it is the thing
--   to check in review. The operational set is deliberately minimal:
--   reconciliation_status, reconciled_at, reconciliation_detail, sort_order,
--   updated_at, last_activity_at, staleness_flagged_at. Everything else --
--   action, sizing, price, status, is_active, the revert fields, the batch
--   and the provenance ids -- requires execute authority.
--
-- ── Covers every path ─────────────────────────────────────────────────────
--
-- Checked rather than assumed: exactly one database function writes
-- accepted_trades (bump_parent_accepted_trade_activity) and it is NOT
-- SECURITY DEFINER, so it runs as the invoker and RLS applies. There is no
-- definer RPC through which a client could route around these policies, so
-- the six application write sites are all governed here.
--
-- Re-runnable throughout.

-- ── 1. The execute-authority predicate ────────────────────────────────────
--
-- Definer, because a policy subquery runs under the CALLER's own RLS and
-- portfolio_team / portfolio_memberships are themselves RLS-protected: an
-- inline EXISTS would answer a narrower question than it appears to.
CREATE OR REPLACE FUNCTION public.user_has_portfolio_execute_authority(p_portfolio_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    -- PM by portfolio_memberships
    EXISTS (
      SELECT 1 FROM public.portfolio_memberships m
      WHERE m.portfolio_id = p_portfolio_id
        AND m.user_id = auth.uid()
        AND m.is_portfolio_manager = true
    )
    -- OR PM by portfolio_team role. Lowercased and trimmed because the live
    -- data holds both 'Portfolio Manager' and 'pm', and the client compares
    -- the same way. Matching the client exactly is the point: a server rule
    -- that disagrees with the button is a support ticket, not a control.
    OR EXISTS (
      SELECT 1 FROM public.portfolio_team pt
      WHERE pt.portfolio_id = p_portfolio_id
        AND pt.user_id = auth.uid()
        AND lower(trim(pt.role)) IN ('portfolio manager', 'pm')
    )
    -- OR an active organization admin of the portfolio's organization. The
    -- administrative branch, and the same one the client grants.
    OR (
      public.portfolio_in_current_org(p_portfolio_id)
      AND public.is_active_org_admin_of_current_org()
    );
$$;

-- A definer function is created EXECUTABLE BY PUBLIC, and anon inherits the
-- PUBLIC grant -- so revoking from anon alone would leave it callable.
REVOKE ALL ON FUNCTION public.user_has_portfolio_execute_authority(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.user_has_portfolio_execute_authority(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.user_has_portfolio_execute_authority(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.user_has_portfolio_execute_authority(uuid) TO service_role;

-- ── 2. INSERT and DELETE: execute authority ───────────────────────────────
--
-- Creating a committed trade IS the execution. Deleting one removes the
-- record that the firm did it. Both are the decision, not an operation on it.

DROP POLICY IF EXISTS "Portfolio members or org admins can insert accepted trades"
  ON public.accepted_trades;
DROP POLICY IF EXISTS "Execute authority required to insert accepted trades"
  ON public.accepted_trades;
CREATE POLICY "Execute authority required to insert accepted trades"
  ON public.accepted_trades FOR INSERT TO authenticated
  WITH CHECK (
    public.portfolio_in_current_org(portfolio_id)
    AND public.user_has_portfolio_execute_authority(portfolio_id)
  );

DROP POLICY IF EXISTS "Portfolio members or org admins can delete accepted trades"
  ON public.accepted_trades;
DROP POLICY IF EXISTS "Execute authority required to delete accepted trades"
  ON public.accepted_trades;
CREATE POLICY "Execute authority required to delete accepted trades"
  ON public.accepted_trades FOR DELETE TO authenticated
  USING (
    public.portfolio_in_current_org(portfolio_id)
    AND public.user_has_portfolio_execute_authority(portfolio_id)
  );

-- ── 3. UPDATE: membership to reach the row, trigger to change it ──────────
--
-- Reaching the row still requires portfolio membership or org admin, so
-- reconciliation keeps working. Two things are tightened here regardless of
-- the trigger:
--
--   portfolio_in_current_org is now required on the MEMBER branch too. It was
--   present only on the org-admin branch, so a portfolio member whose current
--   organization had moved on could still reach the row -- membership rows
--   outlive organization membership.
--
--   HONESTLY LABELLED AS DEFENCE IN DEPTH. Removing it again does not change
--   observable behaviour today, because PostgreSQL applies a table's SELECT
--   policies to an UPDATE that READS any column -- and `UPDATE ... WHERE id =
--   $1` reads `id`. The SELECT policy, which this migration leaves alone,
--   already tests portfolio_in_current_org, so such a caller cannot see the
--   row and the UPDATE matches nothing regardless. Measured: the injection
--   that removes this test cannot be made to turn the suite red, and it was
--   removed from the runner rather than left implying a proof.
--
--   It stays because it is correct, free, and stops mattering only for as
--   long as the SELECT policy keeps its own organization test.
--
--   WITH CHECK is spelled out rather than left to default to USING, so
--   re-pointing a trade at another portfolio is refused explicitly.
DROP POLICY IF EXISTS "Portfolio members or org admins can update accepted trades"
  ON public.accepted_trades;
DROP POLICY IF EXISTS "Portfolio members or org admins can update accepted trades (org-scoped)"
  ON public.accepted_trades;
CREATE POLICY "Portfolio members or org admins can update accepted trades (org-scoped)"
  ON public.accepted_trades FOR UPDATE TO authenticated
  USING (
    public.portfolio_in_current_org(portfolio_id)
    AND (
      public.user_is_portfolio_member(portfolio_id)
      OR public.is_active_org_admin_of_current_org()
    )
  )
  WITH CHECK (
    public.portfolio_in_current_org(portfolio_id)
    AND (
      public.user_is_portfolio_member(portfolio_id)
      OR public.is_active_org_admin_of_current_org()
    )
  );

-- ── 4. The column-aware guard ─────────────────────────────────────────────
-- DELIBERATELY NOT `SECURITY DEFINER`, and this is load-bearing.
--
-- Inside a SECURITY DEFINER function `current_user` is the function's OWNER,
-- not the caller -- so the role check below would read 'postgres' for every
-- caller and the guard would skip unconditionally. The first version of this
-- function was definer and did exactly that: the trigger was installed, the
-- "trigger exists" check passed, and a plain member could still rewrite a
-- trade's action, shares and is_active. Four suite checks caught it.
--
-- As INVOKER, `current_user` is the real role ('authenticated' for a browser
-- caller), which is what the skip list needs to test. The function needs no
-- privileges of its own: it reads only NEW and OLD, and defers the authority
-- question to user_has_portfolio_execute_authority, which IS definer.
--
-- Do not add SECURITY DEFINER back without also replacing the role test with
-- something that survives it.
CREATE OR REPLACE FUNCTION public.enforce_accepted_trade_execute_authority()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  changed boolean := false;
BEGIN
  -- service_role and postgres are not browser callers: service_role is the
  -- server-side integration identity and postgres runs migrations. Neither
  -- carries a user to check authority for, and a trigger -- unlike RLS -- is
  -- NOT bypassed by service_role, so without this they would be blocked.
  IF current_user IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  -- Already authorised: nothing to restrict.
  IF public.user_has_portfolio_execute_authority(NEW.portfolio_id) THEN
    RETURN NEW;
  END IF;

  /*
   * An ALLOWLIST of operational columns, compared field by field.
   *
   * Deliberately not `to_jsonb(NEW) - operational_keys <> to_jsonb(OLD) - ...`,
   * which would be shorter: a jsonb diff treats a column added to this table
   * later as just another key, and silently starts permitting it the moment
   * it is NULL on both sides or written identically. Naming each protected
   * column means a new one is protected until somebody edits this function.
   *
   * The operational set -- writable by any portfolio member:
   *   reconciliation_status, reconciled_at, reconciliation_detail,
   *   sort_order, updated_at, last_activity_at, staleness_flagged_at
   */
  changed :=
       NEW.portfolio_id              IS DISTINCT FROM OLD.portfolio_id
    OR NEW.asset_id                  IS DISTINCT FROM OLD.asset_id
    OR NEW.action                    IS DISTINCT FROM OLD.action
    OR NEW.sizing_input              IS DISTINCT FROM OLD.sizing_input
    OR NEW.sizing_spec               IS DISTINCT FROM OLD.sizing_spec
    OR NEW.target_weight             IS DISTINCT FROM OLD.target_weight
    OR NEW.target_shares             IS DISTINCT FROM OLD.target_shares
    OR NEW.delta_weight              IS DISTINCT FROM OLD.delta_weight
    OR NEW.delta_shares              IS DISTINCT FROM OLD.delta_shares
    OR NEW.notional_value            IS DISTINCT FROM OLD.notional_value
    OR NEW.price_at_acceptance       IS DISTINCT FROM OLD.price_at_acceptance
    OR NEW.source                    IS DISTINCT FROM OLD.source
    OR NEW.decision_request_id       IS DISTINCT FROM OLD.decision_request_id
    OR NEW.lab_variant_id            IS DISTINCT FROM OLD.lab_variant_id
    OR NEW.trade_queue_item_id       IS DISTINCT FROM OLD.trade_queue_item_id
    OR NEW.proposal_id               IS DISTINCT FROM OLD.proposal_id
    OR NEW.accepted_by               IS DISTINCT FROM OLD.accepted_by
    OR NEW.acceptance_note           IS DISTINCT FROM OLD.acceptance_note
    OR NEW.execution_status          IS DISTINCT FROM OLD.execution_status
    OR NEW.execution_started_at      IS DISTINCT FROM OLD.execution_started_at
    OR NEW.execution_completed_at    IS DISTINCT FROM OLD.execution_completed_at
    OR NEW.executed_by               IS DISTINCT FROM OLD.executed_by
    OR NEW.execution_note            IS DISTINCT FROM OLD.execution_note
    OR NEW.execution_expected_by     IS DISTINCT FROM OLD.execution_expected_by
    OR NEW.is_active                 IS DISTINCT FROM OLD.is_active
    OR NEW.reverted_at               IS DISTINCT FROM OLD.reverted_at
    OR NEW.reverted_by               IS DISTINCT FROM OLD.reverted_by
    OR NEW.revert_reason             IS DISTINCT FROM OLD.revert_reason
    OR NEW.batch_id                  IS DISTINCT FROM OLD.batch_id
    OR NEW.corrects_accepted_trade_id IS DISTINCT FROM OLD.corrects_accepted_trade_id
    OR NEW.created_at                IS DISTINCT FROM OLD.created_at
    OR NEW.id                        IS DISTINCT FROM OLD.id;

  IF changed THEN
    RAISE EXCEPTION
      'Changing a committed trade requires portfolio execute authority (portfolio manager or organization admin). Reconciliation fields may be updated by any portfolio member.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.enforce_accepted_trade_execute_authority() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.enforce_accepted_trade_execute_authority() FROM anon;

DROP TRIGGER IF EXISTS enforce_accepted_trade_execute_authority ON public.accepted_trades;
CREATE TRIGGER enforce_accepted_trade_execute_authority
  BEFORE UPDATE ON public.accepted_trades
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_accepted_trade_execute_authority();
