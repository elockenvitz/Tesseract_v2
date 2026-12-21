-- ============================================================================
-- A committed trade may not reverse the action it is recorded as.
--
-- `accepted_trades` is the only committed trade in this system, and it is
-- written directly by the client through PostgREST. Its RLS policies gate
-- WHO may insert, never WHAT:
--
--     INSERT  portfolio_in_current_org(portfolio_id)
--         AND user_has_portfolio_execute_authority(portfolio_id)
--
-- `apply_trade_to_holdings` recomputes nothing -- it accepts p_target_shares,
-- p_delta_shares and p_price and trusts all three, validating only that the
-- price is non-null and positive, then moves shares and cash on those
-- numbers. So before this constraint the client was the only place a trade's
-- financial coherence was checked, and on 2026-11-20 production recorded a
-- decision whose requested_action was 'buy' as delta_shares -1674 (accepted
-- trade 180dc9cd-97fb-4a22-9835-4b79ac64434d, MSFT, organization "QA
-- Lifecycle Validation", execution_status 'complete', never reverted).
--
-- This constraint checks DIRECTION ONLY. It cannot see whether the price was
-- the market close or a five-month-old carrying mark -- that is what
-- `price_basis` / `price_as_of` / `price_gated` are for, added by
-- 20261211170000_accepted_trade_price_provenance.sql, WHICH IS NOT YET
-- APPLIED TO PRODUCTION. Direction is the invariant expressible in SQL
-- without a price feed; basis correctness is enforced in the sizing path.
--
-- ── WHY THE GRANDFATHER CLAUSE NAMES A PRIMARY KEY, NOT A DATE ──────────────
--
-- The first draft of this migration exempted historical rows with
--
--     created_at < TIMESTAMPTZ '2026-12-20 00:00:00+00'
--
-- THAT IS BYPASSABLE AND WAS REJECTED. Measured read-only on production
-- 2026-12-19: accepted_trades.created_at has DEFAULT now(), but
--
--   * there is no column-level ACL on created_at (pg_attribute.attacl null),
--   * no BEFORE trigger pins it -- the five triggers on this table are
--     accepted_trade_committed_notification (AFTER),
--     accepted_trade_status_notification (AFTER),
--     enforce_accepted_trade_execute_authority (BEFORE, an execute-authority
--     allowlist that does not touch created_at),
--     trg_accepted_trades_bump_activity (BEFORE) and
--     trg_assert_simulation_sizing_resolved (BEFORE),
--
-- while `authenticated` holds table-wide INSERT and UPDATE (relacl
-- 'authenticated=arwd/postgres', no column restrictions). A DEFAULT is only
-- what the column receives when the writer says nothing. A client can
-- therefore INSERT a brand-new reversed trade carrying created_at
-- '2026-01-01' and satisfy the predicate, or UPDATE an existing row's
-- created_at backwards and then reverse it. The cutoff would have been a date
-- the writer chooses.
--
-- `id` is the primary key. A new row cannot claim
-- 180dc9cd-97fb-4a22-9835-4b79ac64434d, because a second row carrying that id
-- is refused by accepted_trades_pkey before this constraint is ever
-- consulted. The exemption is therefore UNFORGEABLE in the way a timestamp is
-- not, and it names the one grandfathered record explicitly instead of
-- inferring a whole class of them from mutable data.
--
-- ── WHY THE CONSTRAINT IS VALID AND NOT `NOT VALID` ─────────────────────────
--
-- Because the exemption is by identity, EVERY existing row satisfies the
-- predicate, so there is nothing to skip. The constraint is created VALID:
-- enforced AND proven against the data, rather than asserted over an
-- unscanned table.
--
-- This also removes the defect the first draft carried. `NOT VALID` skips
-- only the initial validation SCAN; every later UPDATE to a violating row is
-- still checked. Measured on a disposable PostgreSQL 17.11 cluster, under
-- `NOT VALID` alone:
--
--   UPDATE the violating row: set revert_reason, is_active = false   REFUSED
--   UPDATE the violating row: set execution_status = 'reversed'      REFUSED
--   UPDATE the violating row: rewrite action to 'sell'               ACCEPTED
--
-- That is precisely inverted. It froze the one record a desk might need to
-- annotate or revert, and the only edit Postgres would accept was a rewrite
-- of its recorded action -- an alteration of a historical investment record,
-- which is not authorized. Under the identity exemption the first disjunct is
-- true for that row forever, so annotation, reversion and re-statusing all
-- remain possible while its recorded action stays exactly as history has it.
--
-- ── SCOPE ───────────────────────────────────────────────────────────────────
--
-- Production violators: exactly 1, named above (measured 2026-12-19).
-- Staging violators:    0 of 17 sized trades (measured 2026-12-19).
-- The same file therefore applies unchanged to both, and the id clause simply
-- matches nothing on staging.
--
-- DELIBERATELY ALLOWED: a NULL delta (a CHECK passes on NULL, and 4 of
-- production's 56 rows are legitimately unsized), a zero delta, a new
-- position, a close to zero, and any non-directional action.
-- `accepted_trades` already carries
-- CHECK (action = ANY (ARRAY['buy','sell','add','trim'])), so every permitted
-- value is direction-bearing and the four directional branches are
-- exhaustive. The final NOT IN branch is unreachable today and is kept so
-- that a non-directional action such as `hold` -- which exists in
-- decision_requests.requested_action and could migrate here -- is admitted
-- rather than silently refused.
--
-- RLS: UNCHANGED. No policy, grant, ownership or row moves.
--
-- ROLLBACK: ALTER TABLE public.accepted_trades
--             DROP CONSTRAINT accepted_trade_direction_matches_action;
-- ============================================================================

BEGIN;

ALTER TABLE public.accepted_trades
  ADD CONSTRAINT accepted_trade_direction_matches_action
  CHECK (
    -- The one grandfathered production record, exempt by primary key.
    -- Unforgeable: a second row carrying this id cannot exist.
    id = '180dc9cd-97fb-4a22-9835-4b79ac64434d'::uuid

    -- Not a directional assertion at all.
    OR delta_shares IS NULL
    OR delta_shares = 0
    OR action IS NULL

    -- A trade that increases the position must buy shares.
    OR (action IN ('buy', 'add') AND delta_shares > 0)

    -- A trade that reduces the position must sell shares.
    OR (action IN ('sell', 'trim') AND delta_shares < 0)

    -- Unreachable while the action CHECK stands; kept so a non-directional
    -- action is not refused by omission.
    OR action NOT IN ('buy', 'add', 'sell', 'trim')
  );

COMMENT ON CONSTRAINT accepted_trade_direction_matches_action
  ON public.accepted_trades IS
  'A committed trade may not reverse the action it is recorded as: buy/add '
  'must carry a positive delta_shares, sell/trim a negative one. Enforced at '
  'the database because accepted_trades is client-writable through PostgREST '
  'and apply_trade_to_holdings recomputes nothing. One historical row is '
  'exempt by primary key (180dc9cd-97fb-4a22-9835-4b79ac64434d, a buy '
  'committed as -1674 MSFT shares on 2026-11-20) so that it stays annotatable '
  'and revertible without its recorded action being rewritten. The exemption '
  'is by id and not by created_at because created_at is client-settable.';

-- Prove the constraint refuses what it exists to refuse, inside the same
-- transaction that created it. A migration that adds a CHECK and never
-- exercises it has proven only that the SQL parsed.
DO $$
DECLARE
  v_portfolio uuid;
  v_asset     uuid;
  v_refused   boolean := false;
BEGIN
  SELECT portfolio_id, asset_id INTO v_portfolio, v_asset
    FROM public.accepted_trades LIMIT 1;

  IF v_portfolio IS NULL THEN
    RAISE NOTICE 'No existing trade to borrow a portfolio from; self-test skipped.';
    RETURN;
  END IF;

  BEGIN
    INSERT INTO public.accepted_trades (portfolio_id, asset_id, action, delta_shares)
    VALUES (v_portfolio, v_asset, 'buy', -1);
  EXCEPTION
    WHEN check_violation THEN
      v_refused := true;
    WHEN others THEN
      -- Another guard (a trigger, a NOT NULL) fired first. That is not a
      -- failure of THIS constraint, but it means the self-test proved
      -- nothing, so say so rather than reporting success.
      RAISE NOTICE 'Self-test inconclusive: a different guard refused the probe first (%).', SQLERRM;
      RETURN;
  END;

  IF NOT v_refused THEN
    RAISE EXCEPTION 'CONSTRAINT IS VACUOUS: a buy with delta_shares -1 was accepted.';
  END IF;

  RAISE NOTICE 'Direction invariant verified: a reversed buy was refused by the constraint.';
END
$$;

-- The probe either raised or was rolled back by its exception handler, so no
-- row survives it. Assert that, in case a future edit changes the handler and
-- leaves the probe behind.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.accepted_trades
              WHERE action = 'buy' AND delta_shares = -1) THEN
    RAISE EXCEPTION 'SELF-TEST LEAKED A ROW: the probe trade was persisted.';
  END IF;
END
$$;

COMMIT;
