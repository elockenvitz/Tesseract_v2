-- A committed trade may not contradict the action it claims to be.
--
-- ── Why this is needed at the database, not only in the client ────────────
--
-- `accepted_trades` is the only committed trade in this system, and it is
-- written directly by the client through PostgREST. Its RLS policies gate
-- WHO may insert:
--
--     INSERT  portfolio_in_current_org(portfolio_id)
--         AND user_has_portfolio_execute_authority(portfolio_id)
--
-- Nothing gates WHAT. A caller holding legitimate execute authority can post
-- any (action, delta_shares, price) triple it likes, and `apply_trade_to_
-- holdings` will apply it: that function recomputes NOTHING. It receives
-- `p_target_shares`, `p_delta_shares` and `p_price` and trusts all three,
-- validating only that the price is non-null and positive. It then writes
-- `price = p_price` back onto the holdings row, so a trade priced wrongly
-- re-stamps the carrying price as itself, and moves cash by
-- `(after - before) * p_price`.
--
-- So the client is currently the only place where a trade's financial
-- coherence is checked, and on 2026-11-20 that check did not exist: a
-- recommendation with `action = 'buy'` was committed to production with
-- `delta_shares = -1674` (accepted trade 180dc9cd-97fb-4a22-9835-4b79ac
-- 64434d, MSFT, Tech & Consumer Growth). It is `execution_status =
-- 'complete'` and has never been reverted.
--
-- `src/lib/decisions/accept-sizing.ts` now refuses this in
-- `computeAcceptSizing`, which both the approval preview and
-- `acceptFromInboxToAcceptedTrade` call, so the two surfaces refuse in the
-- same place. This constraint is the same rule at the write boundary, for
-- the paths that do not go through that function and for any future caller.
--
-- ── Why NOT VALID is NOT sufficient, and what the cutoff is for ──────────
--
-- The first draft of this migration used `NOT VALID` alone, on the
-- assumption that it leaves historical rows alone. MEASURED ON A LOCAL
-- POSTGRES 17.11 CLUSTER, that assumption is false:
--
--   ADD CONSTRAINT ... NOT VALID with the violating row present   OK
--   INSERT a new reversed trade                                   refused
--   INSERT a new correct trade                                    OK
--   UPDATE the violating row: set revert_reason, is_active=false  REFUSED
--   UPDATE the violating row: set execution_status='reversed'     REFUSED
--   UPDATE the violating row: rewrite action to 'sell'            OK
--
-- `NOT VALID` only skips the initial validation SCAN. Every subsequent
-- INSERT *and UPDATE* is checked against the predicate, so a row that
-- violates it becomes frozen: the only edit Postgres will accept is one that
-- rewrites the recorded action, which is precisely the alteration of a
-- historical investment record that is not authorized here. Reverting the
-- MSFT trade, annotating it, or marking it reversed would all have been
-- blocked by this constraint.
--
-- So the predicate carries an explicit cutoff. Rows created before the
-- cutoff are exempt and stay fully maintainable -- revertible, annotatable,
-- re-statusable -- while every row created from the cutoff forward is held
-- to the rule, on INSERT and on UPDATE alike.
--
-- The cutoff is a literal timestamp rather than a flag column because it
-- needs no backfill, no application change, and no writer has to remember to
-- set it. It is deliberately readable: anyone can see which rows it governs.
--
-- `NOT VALID` is kept as well. With the cutoff the initial scan would now
-- pass, but declaring it NOT VALID documents that this constraint was added
-- to a table with known pre-existing violations, and leaves
-- `VALIDATE CONSTRAINT` available as the explicit step that asserts the
-- historical rows have been adjudicated.
--
-- ── What it deliberately does NOT catch ───────────────────────────────────
--
-- A NULL `delta_shares` passes. That is not an oversight in the predicate:
-- a CHECK evaluates to NULL and therefore PASSES on a NULL operand, and in
-- this table a NULL delta is a legitimate state -- 4 of production's 56 rows
-- carry no share delta at all, because the trade was recorded without being
-- sized. Those rows cannot contradict a direction they never expressed.
-- Trades that must be sized are gated in the application, not here.
--
-- A delta of exactly 0 also passes, for the same reason: it moves nothing,
-- so it reverses nothing.
--
-- This constraint checks direction ONLY. It cannot see whether the price was
-- the market close or a five-month-old carrying mark -- that is what
-- `price_basis` / `price_as_of` / `price_gated` are for, added by
-- 20261211170000_accepted_trade_price_provenance.sql, WHICH IS NOT YET
-- APPLIED TO PRODUCTION. Direction is the invariant that can be expressed in
-- SQL without a price feed; basis correctness is enforced in the sizing path.

ALTER TABLE public.accepted_trades
  ADD CONSTRAINT accepted_trade_direction_matches_action
  CHECK (
    -- Pre-existing records stay maintainable. See the cutoff note above:
    -- without this, reverting or annotating a violating row is refused.
    created_at < TIMESTAMPTZ '2026-12-20 00:00:00+00'
    OR delta_shares IS NULL
    OR delta_shares = 0
    OR action IS NULL
    OR (action IN ('buy', 'add')   AND delta_shares > 0)
    OR (action IN ('sell', 'trim') AND delta_shares < 0)
    /*
     * Unreachable today and kept deliberately: `accepted_trades` already
     * carries CHECK (action = ANY (ARRAY['buy','sell','add','trim'])), so
     * every permitted value is direction-bearing and the four branches above
     * are exhaustive. If a non-directional action is ever added -- `hold`
     * exists in `decision_requests.requested_action` and could migrate here
     * -- this branch means it is admitted rather than silently refused.
     */
    OR action NOT IN ('buy', 'add', 'sell', 'trim')
  ) NOT VALID;

COMMENT ON CONSTRAINT accepted_trade_direction_matches_action ON public.accepted_trades IS
  'A buy/add may not commit a negative share delta, and a sell/trim may not '
  'commit a positive one. Rows created before 2026-12-20 UTC are exempt so '
  'that pre-existing violations (MSFT 2026-11-20, accepted trade 180dc9cd) '
  'remain revertible and annotatable; a NOT VALID constraint alone would '
  'freeze them, permitting only a rewrite of the recorded action.';
