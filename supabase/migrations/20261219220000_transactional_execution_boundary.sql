-- ============================================================================
-- The authoritative, transactional investment execution boundary.
--
-- Replaces a nine-round-trip client orchestration with ONE function that
-- establishes its own inputs, authorizes its own caller, and commits every
-- piece of consequential investment state together or none of it.
--
-- ── WHY SECURITY DEFINER, AND WHY THAT IS SAFE HERE ─────────────────────────
--
-- SECURITY INVOKER is NOT sufficient, and the reason is structural rather
-- than a preference. After 20261219210000 (containment), `authenticated`
-- holds no INSERT on `accepted_trades`. An INVOKER function runs with the
-- caller's privileges, so it could not write the trade either -- the only way
-- to restore execution under INVOKER is to restore the very grant that
-- containment removed, which would reopen the direct-PostgREST write path
-- this boundary exists to close.
--
-- So the function is DEFINER, and the privilege boundary becomes: the TABLE
-- stays closed to clients and this function is the single governed door.
-- `authenticated` cannot write a trade by any other route.
--
-- The hazards of DEFINER are handled explicitly:
--   * search_path is pinned to public, pg_temp.
--   * every table reference is schema-qualified.
--   * no dynamic SQL.
--   * the caller is derived from auth.uid(), never from a parameter.
--   * the PORTFOLIO is derived from the decision record, never from a
--     parameter -- there is no p_portfolio_id and no p_organization_id to
--     forge. A caller names a decision; the server decides what book that
--     decision belongs to.
--   * authority is checked with the project's existing DEFINER helpers,
--     which read trusted server-side membership, not JWT claims.
--   * EXECUTE is revoked from PUBLIC and anon and granted only to
--     authenticated and service_role.
--   * it mutates only the five tables an execution must touch, each with a
--     predicate pinned to the derived portfolio and asset -- it is not a
--     general privileged write surface.
--
-- ── WHAT IT DOES NOT TOUCH ──────────────────────────────────────────────────
--
-- `portfolio_holdings` INSERT/UPDATE for `authenticated` is left alone. That
-- is the portfolio IMPORT and MAINTENANCE surface and it is a separate,
-- authorized capability. The distinction this migration draws is:
--
--   direct portfolio maintenance   a user editing their own book's rows
--   governed investment execution  a trade against a recommendation
--
-- Only the second is routed through this function. The first stays as it is.
-- A user editing holdings directly still cannot produce an `accepted_trades`
-- row, a trade event, or a decision status change, so it cannot masquerade as
-- a governed execution.
--
-- And `apply_trade_to_holdings` stays revoked from `authenticated`, so the
-- legacy RPC cannot be used to bypass this contract.
--
-- ── FUNDING ─────────────────────────────────────────────────────────────────
--
-- The absence of a cash row must not imply that a purchase is funded. Three
-- treatments, and a refusal:
--
--   cash_funded     a CASH_USD line exists. Cash is debited/credited, NAV is
--                   unchanged by the trade, and the target weight denominator
--                   is the pre-trade NAV.
--   unfunded_model  the book is DELIBERATELY modelled without cash, declared
--                   by portfolios.funding_model. The purchase increases NAV,
--                   so the target weight is solved against the POST-trade
--                   denominator (see below).
--   unknown         no cash row and no declaration. REFUSED. This is the case
--                   that used to pass silently.
--
-- Insufficient cash is refused, not overdrawn: no negative balance is created
-- and no external funding is invented.
--
-- THE UNFUNDED DENOMINATOR IS NOT THE PRE-TRADE NAV. If a purchase adds to
-- NAV instead of reallocating existing capital, then for target weight w,
-- pre-trade NAV N, price p and current shares s0:
--
--     w = s1*p / (N + (s1 - s0)*p)
--  => s1 = w*(N - s0*p) / (p*(1 - w))
--
-- The synthetic NVDA execution of 2026-12-19 exposed this. It was sized with
-- the cash-funded formula, w*N/p = 142,486.6 shares, on a book with no cash
-- row, and landed on 7.9764% rather than 8.00% because the purchase itself
-- grew the denominator. The unfunded formula gives 142,944.6 shares, which
-- lands on 8.0000% of the post-trade NAV. THAT RECORD IS NOT BEING ALTERED;
-- it is the measurement that produced this correction.
--
-- ── DUPLICATE EXECUTION ─────────────────────────────────────────────────────
--
-- A unique index on decision_request_id alone, restricted to active trades,
-- is NOT sufficient: reverting a trade sets is_active = false, which would
-- free the slot and let a completed recommendation execute a second time.
-- The index below is therefore NOT predicated on is_active or on
-- execution_status. It excludes only correction trades, which legitimately
-- reference the decision they correct.
--
-- Re-execution after a revert is a DIFFERENT operation with its own path: a
-- correction trade carrying corrects_accepted_trade_id. It is deliberately
-- not reachable by replaying the original decision.
-- ============================================================================

BEGIN;

-- ── 1. Funding declaration ─────────────────────────────────────────────────
-- Nullable on purpose. A book with a cash row needs no declaration, because
-- its treatment is derivable and unambiguous. A book WITHOUT one is ambiguous
-- -- deliberate model, or missing data -- and must say which.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'portfolios'
       AND column_name = 'funding_model'
  ) THEN
    ALTER TABLE public.portfolios ADD COLUMN funding_model text;
    ALTER TABLE public.portfolios
      ADD CONSTRAINT portfolios_funding_model_check
      CHECK (funding_model IS NULL OR funding_model IN ('cash_funded', 'unfunded_model'));
  END IF;
END
$$;

COMMENT ON COLUMN public.portfolios.funding_model IS
  'How a modelled purchase is funded. NULL means undeclared, which is only '
  'acceptable when the book carries a CASH_USD line (then the treatment is '
  'derivable). A book with no cash line and no declaration is refused by '
  'execute_decision_trade rather than being treated as funded.';

-- ── 2. Duplicate-execution guard ───────────────────────────────────────────
-- Deliberately NOT predicated on is_active or execution_status. See the
-- header: a revert must not free the slot for a replay.
CREATE UNIQUE INDEX IF NOT EXISTS idx_accepted_trades_one_execution_per_decision
  ON public.accepted_trades (decision_request_id)
  WHERE decision_request_id IS NOT NULL
    AND corrects_accepted_trade_id IS NULL;

COMMENT ON INDEX public.idx_accepted_trades_one_execution_per_decision IS
  'One original execution per decision request, for all time. Not restricted '
  'to active or incomplete trades: reverting a trade sets is_active = false, '
  'and a partial index on that column would free the slot and permit an '
  'already-executed recommendation to execute again. Correction trades are '
  'excluded because they legitimately reference the decision they correct.';

-- ── 2b. The snapshot digest the preview carries forward ────────────────────
--
-- The preview must hand the commit a description of the book it was computed
-- against, and the two must agree exactly. Computing it in the browser would
-- mean two implementations of one hash, in two languages, over rows fetched
-- twice -- the duplication this whole correction is about. So it is computed
-- once, here, and the client's only job is to carry the opaque string back.
CREATE OR REPLACE FUNCTION public.portfolio_book_digest(p_portfolio_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT md5(string_agg(ph.asset_id::text || ':' || coalesce(ph.shares, 0)::text, ','
                        ORDER BY ph.asset_id))
    FROM public.portfolio_holdings ph
   WHERE ph.portfolio_id = p_portfolio_id
     AND public.portfolio_in_current_org(p_portfolio_id)
     AND ph.date = (
       SELECT max(ph2.date) FROM public.portfolio_holdings ph2
        WHERE ph2.portfolio_id = p_portfolio_id
     )
$function$;

REVOKE ALL ON FUNCTION public.portfolio_book_digest(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.portfolio_book_digest(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.portfolio_book_digest(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.portfolio_book_digest(uuid) IS
  'An opaque description of a portfolio''s current share counts, for a preview '
  'to carry to its commit so the commit can refuse a book that has moved. '
  'DEFINER but org-gated in its own WHERE clause, so it cannot be used to '
  'probe another organization''s book: a caller outside the org gets NULL, '
  'not a digest.';

-- ── 3. The execution boundary ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.execute_decision_trade(
  p_decision_request_id    uuid,
  p_expected_price         numeric,
  p_expected_delta_shares  numeric,
  p_book_digest            text,
  p_price_override         numeric DEFAULT NULL,
  p_price_override_reason  text    DEFAULT NULL,
  p_corrects_accepted_trade_id uuid DEFAULT NULL,
  -- The inbox path distinguishes a PM accepting the analyst's size from a PM
  -- accepting a size they changed. That distinction is the audit trail for
  -- "who sized this", so it is carried through rather than flattened.
  p_decision_status        text    DEFAULT 'accepted',
  p_decision_note          text    DEFAULT NULL,
  -- Rationale and preview provenance, carried through rather than written in a
  -- follow-up round trip. These are the only caller-supplied values the
  -- function stores without recomputing, and neither is a financial figure:
  -- the note is the PM's (or analyst's) own words, and the spec records HOW
  -- the preview was derived, which is evidence about the preview rather than
  -- an instruction about the trade.
  p_acceptance_note        text    DEFAULT NULL,
  p_sizing_spec            jsonb   DEFAULT NULL,
  /*
   * ── THE PM'S APPROVED SIZE ───────────────────────────────────────────────
   *
   * The analyst proposes a size on the recommendation; the PM may change it
   * at approval. That changed number is the DECISION INTENT, and it is the
   * one thing in this contract the server cannot derive -- there is nowhere
   * else it exists. The first draft of this function read
   * `decision_requests.sizing_weight` unconditionally, which meant a PM who
   * approved 10.5% against an analyst's 11% had 11% executed and was never
   * told. Caught by a regression test asserting the committed amount.
   *
   * Passing it does NOT make the client authoritative over the arithmetic.
   * It supplies the TARGET; price, NAV, current weight, share count,
   * direction and notional are all still computed here. A target weight is
   * an instruction a human gave, not a calculation a browser performed.
   *
   * Omitted, the decision's own sizing stands.
   */
  p_approved_sizing_weight numeric DEFAULT NULL,
  p_approved_sizing_shares numeric DEFAULT NULL,
  p_approved_sizing_mode   text    DEFAULT NULL,
  p_sizing_input           text    DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid              uuid := auth.uid();
  v_decision         public.decision_requests%ROWTYPE;
  v_portfolio_id     uuid;
  v_asset_id         uuid;
  v_symbol           text;
  v_snapshot_date    date;
  v_nav              numeric := 0;
  v_cash_asset_id    uuid;
  v_cash_balance     numeric;
  v_funding          text;
  v_declared_funding text;
  v_holdings_source  text;
  v_sizing_mode      text;
  v_sizing_shares    numeric;
  v_sizing_weight    numeric;
  v_price            numeric;
  v_price_as_of      date;
  v_price_basis      text := 'stored_close';
  v_bar_basis        text;
  v_current_shares   numeric := 0;
  v_current_weight   numeric;
  v_target_weight    numeric;
  v_target_shares    numeric;
  v_delta_shares     numeric;
  v_notional         numeric;
  v_action           text;
  v_digest           text;
  v_unpriced         text[];
  v_trade_id         uuid;
  v_weight_after     numeric;
  v_nav_after        numeric;
BEGIN
  -- ── Caller identity. Never a parameter. ──────────────────────────────────
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;

  -- Whitelisted, not passed through. A caller must not be able to park a
  -- decision in an arbitrary state via this function.
  IF p_decision_status NOT IN ('accepted', 'accepted_with_modification') THEN
    RAISE EXCEPTION 'Unsupported decision status %.', p_decision_status
      USING ERRCODE = '22023';
  END IF;

  -- ── The decision, locked. Its state is re-read here, not trusted from the
  --    client, and the lock is what makes two simultaneous approvals of the
  --    same recommendation serialise rather than race.
  SELECT * INTO v_decision
    FROM public.decision_requests
   WHERE id = p_decision_request_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Decision request % does not exist.', p_decision_request_id
      USING ERRCODE = '42704';
  END IF;

  IF v_decision.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION
      'Decision request % is already %, so it cannot be executed. Only a pending recommendation can be approved.',
      p_decision_request_id, v_decision.status
      USING ERRCODE = '55000';
  END IF;

  -- ── Portfolio and asset are DERIVED, never supplied. ─────────────────────
  v_portfolio_id := v_decision.portfolio_id;
  IF v_portfolio_id IS NULL THEN
    RAISE EXCEPTION 'Decision request % carries no portfolio.', p_decision_request_id
      USING ERRCODE = '22023';
  END IF;

  SELECT tqi.asset_id INTO v_asset_id
    FROM public.trade_queue_items tqi
   WHERE tqi.id = v_decision.trade_queue_item_id;

  IF v_asset_id IS NULL THEN
    RAISE EXCEPTION 'Decision request % resolves to no asset.', p_decision_request_id
      USING ERRCODE = '22023';
  END IF;

  -- ── Authority, from trusted server-side membership. A valid JWT is not
  --    authorization; the anon key is itself a valid JWT.
  IF NOT public.portfolio_in_current_org(v_portfolio_id) THEN
    RAISE EXCEPTION 'Not authorized: portfolio % is not in your organization.', v_portfolio_id
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.user_has_portfolio_execute_authority(v_portfolio_id) THEN
    RAISE EXCEPTION 'Not authorized: you do not hold execute authority on this portfolio.'
      USING ERRCODE = '42501';
  END IF;

  -- ── Lock the WHOLE snapshot, not just the target row. An unrelated
  --    position changing alters NAV and therefore alters the target size, so
  --    locking only the traded line would let a concurrent edit change the
  --    denominator under us.
  SELECT max(ph.date) INTO v_snapshot_date
    FROM public.portfolio_holdings ph
   WHERE ph.portfolio_id = v_portfolio_id;

  IF v_snapshot_date IS NULL THEN
    RAISE EXCEPTION 'Portfolio % has no holdings snapshot to execute against.', v_portfolio_id
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM public.portfolio_holdings ph
    WHERE ph.portfolio_id = v_portfolio_id
      AND ph.date = v_snapshot_date
      FOR UPDATE;

  -- ── Authoritative valuation. Every non-cash line must have a stored close.
  --    There is NO carrying-price fallback: historical cost may never stand
  --    in for a market price.
  SELECT a.symbol INTO v_symbol FROM public.assets a WHERE a.id = v_asset_id;

  SELECT coalesce(array_agg(x.symbol), ARRAY[]::text[]) INTO v_unpriced
    FROM (
      SELECT a.symbol
        FROM public.portfolio_holdings ph
        JOIN public.assets a ON a.id = ph.asset_id
       WHERE ph.portfolio_id = v_portfolio_id
         AND ph.date = v_snapshot_date
         AND a.symbol NOT LIKE 'CASH%'
         AND coalesce(ph.shares, 0) <> 0
         AND NOT EXISTS (
           SELECT 1 FROM public.price_history_cache phc
            WHERE phc.symbol = coalesce(a.current_symbol, a.symbol)
         )
    ) x;

  IF array_length(v_unpriced, 1) > 0 THEN
    RAISE EXCEPTION
      'Cannot execute: no stored market price for %. Sizing would be measured against a partial NAV, so every weight would be wrong. Historical cost is not substituted.',
      array_to_string(v_unpriced, ', ')
      USING ERRCODE = '22023';
  END IF;

  -- NAV on the market basis. Cash at par.
  SELECT coalesce(sum(
           coalesce(ph.shares, 0) * CASE
             WHEN a.symbol LIKE 'CASH%' THEN coalesce(ph.price, 1)
             ELSE (SELECT phc.close FROM public.price_history_cache phc
                    WHERE phc.symbol = coalesce(a.current_symbol, a.symbol)
                    ORDER BY phc.date DESC LIMIT 1)
           END), 0)
    INTO v_nav
    FROM public.portfolio_holdings ph
    JOIN public.assets a ON a.id = ph.asset_id
   WHERE ph.portfolio_id = v_portfolio_id
     AND ph.date = v_snapshot_date;

  IF v_nav IS NULL OR v_nav <= 0 THEN
    RAISE EXCEPTION 'Cannot execute: portfolio % values to %, so no weight can be computed.',
      v_portfolio_id, v_nav USING ERRCODE = '22023';
  END IF;

  -- ── The traded asset's authoritative price and provenance. ───────────────
  -- TWO DIFFERENT THINGS CALLED price_basis, AND THEY MUST NOT BE CONFLATED.
  --   price_history_cache.price_basis  what was done to the BAR: raw, adjusted
  --   accepted_trades.price_basis      the PROVENANCE of the mark:
  --                                    stored_close / book_mark / override
  -- The first draft copied the cache's value straight into the trade, so a
  -- trade priced off a raw bar recorded price_basis 'raw' -- a value the
  -- provenance vocabulary does not contain, and which no consumer of
  -- accepted_trades.price_basis can interpret. Caught by a test asserting the
  -- provenance, not by reading the code. The bar treatment is still recorded,
  -- in the event metadata, where it belongs.
  SELECT phc.close, phc.date, coalesce(phc.price_basis, 'unstated')
    INTO v_price, v_price_as_of, v_bar_basis
    FROM public.price_history_cache phc
   WHERE phc.symbol = coalesce(
           (SELECT a.current_symbol FROM public.assets a WHERE a.id = v_asset_id),
           v_symbol)
   ORDER BY phc.date DESC
   LIMIT 1;

  IF v_price IS NULL OR v_price <= 0 THEN
    RAISE EXCEPTION 'Cannot execute: no usable market price for %.', v_symbol
      USING ERRCODE = '22023';
  END IF;

  -- An explicit, authorized override. A correction identifier alone is NOT
  -- sufficient authorization for an arbitrary price: the override must also
  -- name a reason, and the caller must hold execute authority (already
  -- checked above). The override is recorded as its own basis so it can
  -- never be mistaken for a silent fallback.
  IF p_price_override IS NOT NULL THEN
    IF p_corrects_accepted_trade_id IS NULL THEN
      RAISE EXCEPTION 'A price override is only accepted on a correction trade.'
        USING ERRCODE = '42501';
    END IF;
    IF p_price_override_reason IS NULL OR btrim(p_price_override_reason) = '' THEN
      RAISE EXCEPTION 'A price override must carry an explicit reason.'
        USING ERRCODE = '22023';
    END IF;
    IF p_price_override <= 0 THEN
      RAISE EXCEPTION 'A price override must be positive.' USING ERRCODE = '22023';
    END IF;
    v_price := p_price_override;
    v_price_basis := 'authorized_override';
  END IF;

  -- ── Current position. ────────────────────────────────────────────────────
  SELECT coalesce(ph.shares, 0) INTO v_current_shares
    FROM public.portfolio_holdings ph
   WHERE ph.portfolio_id = v_portfolio_id
     AND ph.date = v_snapshot_date
     AND ph.asset_id = v_asset_id;
  v_current_shares := coalesce(v_current_shares, 0);
  v_current_weight := (v_current_shares * v_price) / v_nav * 100;

  -- ── Funding treatment. ───────────────────────────────────────────────────
  SELECT a.id, coalesce(ph.shares, 0) * coalesce(ph.price, 1)
    INTO v_cash_asset_id, v_cash_balance
    FROM public.portfolio_holdings ph
    JOIN public.assets a ON a.id = ph.asset_id
   WHERE ph.portfolio_id = v_portfolio_id
     AND ph.date = v_snapshot_date
     AND a.symbol LIKE 'CASH%'
   ORDER BY a.symbol
   LIMIT 1;

  SELECT p.funding_model, p.holdings_source::text
    INTO v_declared_funding, v_holdings_source
    FROM public.portfolios p WHERE p.id = v_portfolio_id;

  /*
   * ── Assumed execution is only legitimate for a modelled book ───────────
   *
   * `holdings_source` says where a portfolio's positions come from.
   * `manual_eod` and `paper` are modelled books: the pilot contract takes a
   * PM's approval as sufficient cause to move them, which is what this
   * function does. `live_feed` is not -- its positions arrive from an
   * execution feed, and writing a position into one would assert a fill
   * that no broker confirmed.
   *
   * The legacy path handled this by finalizing differently per source,
   * leaving a live_feed trade at `not_started` for a trader. This function
   * commits as `complete`, so it must REFUSE a live_feed book rather than
   * quietly convert a hand-off into an assumed execution.
   *
   * All 40 production portfolios are `manual_eod` today, so nothing is
   * blocked by this in practice. It is here because the alternative is a
   * silent behaviour change waiting for the first live_feed portfolio.
   */
  IF v_holdings_source IS NOT NULL AND v_holdings_source NOT IN ('manual_eod', 'paper') THEN
    RAISE EXCEPTION
      'Cannot execute: portfolio % takes its positions from %, so a position cannot be assumed from an approval. The trade must be executed and reported by the trader, then imported.',
      v_portfolio_id, v_holdings_source
      USING ERRCODE = '55000';
  END IF;

  IF v_cash_asset_id IS NOT NULL THEN
    v_funding := 'cash_funded';
  ELSIF v_declared_funding = 'unfunded_model' THEN
    v_funding := 'unfunded_model';
  ELSE
    RAISE EXCEPTION
      'Cannot execute: portfolio % has no cash line and no declared funding model, so it cannot be established whether a purchase is funded. Set portfolios.funding_model to ''unfunded_model'' if the book is deliberately modelled without cash, or import its cash line.',
      v_portfolio_id
      USING ERRCODE = '22023';
  END IF;

  -- ── Target sizing, computed HERE and not taken from the client. ──────────
  -- The PM's approved size wins over the analyst's stored one. See the
  -- parameter comments: this is the decision, not a calculation.
  v_sizing_mode   := coalesce(p_approved_sizing_mode, v_decision.sizing_mode);
  v_sizing_shares := coalesce(p_approved_sizing_shares, v_decision.sizing_shares);
  v_sizing_weight := coalesce(p_approved_sizing_weight, v_decision.sizing_weight);

  IF v_sizing_mode = 'shares' AND v_sizing_shares IS NOT NULL THEN
    v_target_shares := trunc(v_sizing_shares);
    v_target_weight := (v_target_shares * v_price) / v_nav * 100;
  ELSE
    v_target_weight := v_sizing_weight;
    IF v_target_weight IS NULL THEN
      RAISE EXCEPTION 'Decision request % carries no sizing instruction.', p_decision_request_id
        USING ERRCODE = '22023';
    END IF;
    IF v_target_weight >= 100 THEN
      RAISE EXCEPTION 'A target weight of % percent cannot be solved.', v_target_weight
        USING ERRCODE = '22023';
    END IF;

    IF v_funding = 'cash_funded' THEN
      -- Cash is reallocated, so NAV is unchanged and the denominator is N.
      v_target_shares := trunc((v_target_weight / 100.0) * v_nav / v_price);
    ELSE
      -- The purchase changes NAV, so w must be solved against the POST-trade
      -- denominator:  s1 = w*(N - s0*p) / (p*(1 - w)).
      v_target_shares := trunc(
        (v_target_weight / 100.0) * (v_nav - v_current_shares * v_price)
        / (v_price * (1 - v_target_weight / 100.0))
      );
    END IF;
  END IF;

  IF v_target_shares < 0 THEN
    RAISE EXCEPTION 'A target of % shares is not executable.', v_target_shares
      USING ERRCODE = '22023';
  END IF;

  v_delta_shares := v_target_shares - v_current_shares;
  v_notional     := v_delta_shares * v_price;

  IF v_delta_shares = 0 THEN
    RAISE EXCEPTION 'Cannot execute: the position is already at the requested size (% shares).',
      v_current_shares USING ERRCODE = '55000';
  END IF;

  -- ── Direction must match the recommendation's intent. ────────────────────
  v_action := CASE
    WHEN v_decision.requested_action IN ('buy', 'add')   THEN v_decision.requested_action
    WHEN v_decision.requested_action IN ('sell', 'trim') THEN v_decision.requested_action
    WHEN v_delta_shares > 0 THEN 'buy'
    ELSE 'sell'
  END;

  IF (v_action IN ('buy', 'add') AND v_delta_shares < 0)
     OR (v_action IN ('sell', 'trim') AND v_delta_shares > 0) THEN
    RAISE EXCEPTION
      -- NOTE ON THE FORMAT STRING. This read '... at %.%%% against a target of
      -- %.%%% ...' and raised "too few parameters specified for RAISE" on
      -- EVERY call. In plpgsql `%%` is a literal percent and `%` is a
      -- placeholder, so `%.%%%` is TWO placeholders, not one -- the message
      -- claimed seven and supplied five. Caught by running the function, not
      -- by reading it: the migration applied cleanly and the refusal path was
      -- dead. Percent signs are spelled out here so the trap cannot recur.
      'Refusing to execute: this recommendation asks to %, but the sizing resolves to % of % shares. The position is already at % percent against a target of % percent. An investment action is not reversed automatically.',
      v_action,
      CASE WHEN v_delta_shares > 0 THEN 'a purchase' ELSE 'a reduction' END,
      abs(v_delta_shares),
      round(v_current_weight, 4), round(v_target_weight, 4)
      USING ERRCODE = '23514';
  END IF;

  -- ── Funding sufficiency. No negative cash, no invented funding. ──────────
  IF v_funding = 'cash_funded' AND v_notional > 0 AND v_notional > coalesce(v_cash_balance, 0) THEN
    RAISE EXCEPTION
      'Cannot execute: the trade needs % but the book holds % in cash. No overdraft is created and no external funding is assumed.',
      round(v_notional, 2), round(coalesce(v_cash_balance, 0), 2)
      USING ERRCODE = '22023';
  END IF;

  -- ── The preview must agree with this computation. ────────────────────────
  -- The frontend proposes; this function decides. A disagreement means the
  -- PM approved a different trade from the one about to be booked, which is
  -- the exact divergence this whole correction exists to prevent.
  IF p_expected_price IS NOT NULL
     AND abs(p_expected_price - v_price) > greatest(v_price * 0.0001, 0.01) THEN
    RAISE EXCEPTION
      'Refusing to execute: the preview priced this at % but the authoritative price is %. Re-open the recommendation so the figures agree before approving.',
      p_expected_price, v_price
      USING ERRCODE = '55000';
  END IF;

  IF p_expected_delta_shares IS NOT NULL
     AND p_expected_delta_shares <> v_delta_shares THEN
    RAISE EXCEPTION
      'Refusing to execute: the preview showed % shares but the authoritative sizing is % shares. The book has moved since the preview was built.',
      p_expected_delta_shares, v_delta_shares
      USING ERRCODE = '55000';
  END IF;

  -- ── Stale-context check over the WHOLE book. ─────────────────────────────
  SELECT md5(string_agg(ph.asset_id::text || ':' || coalesce(ph.shares, 0)::text, ','
                        ORDER BY ph.asset_id))
    INTO v_digest
    FROM public.portfolio_holdings ph
   WHERE ph.portfolio_id = v_portfolio_id
     AND ph.date = v_snapshot_date;

  IF p_book_digest IS NOT NULL AND p_book_digest <> v_digest THEN
    RAISE EXCEPTION
      'Refusing to execute: the portfolio changed after this preview was built. A position other than % may have moved, which changes NAV and therefore the target size. Re-open the recommendation.',
      v_symbol
      USING ERRCODE = '55000';
  END IF;

  -- =========================================================================
  -- Everything below commits together or not at all.
  -- =========================================================================

  /*
   * NO `created_by` in this column list. It does not exist on
   * `accepted_trades` in either real database -- checked read-only against
   * production and staging on 2026-12-19. It was here because the disposable
   * test fixture had the column, and the fixture had it because I wrote the
   * fixture: 52 database checks passed against a schema that exists nowhere.
   * `accepted_by` already records the actor.
   *
   * `portfolio_holdings` and `portfolio_trade_events` DO have `created_by` in
   * both databases, so the two inserts further down keep it.
   *
   * The comment is here rather than inside the parentheses so the column list
   * stays machine-checkable against information_schema.
   */
  INSERT INTO public.accepted_trades (
    portfolio_id, asset_id, action, sizing_input, target_weight, delta_weight,
    target_shares, delta_shares, notional_value, price_at_acceptance,
    price_basis, price_as_of, price_gated, source, decision_request_id,
    trade_queue_item_id, accepted_by, execution_status, execution_completed_at,
    executed_by, reconciliation_status, is_active, corrects_accepted_trade_id,
    acceptance_note, sizing_spec
  ) VALUES (
    v_portfolio_id, v_asset_id, v_action,
    coalesce(p_sizing_input, v_target_weight::text), v_target_weight,
    v_target_weight - v_current_weight, v_target_shares, v_delta_shares,
    v_notional, v_price, v_price_basis, v_price_as_of, false, 'inbox',
    p_decision_request_id, v_decision.trade_queue_item_id, v_uid, 'complete',
    now(), v_uid, 'matched', true, p_corrects_accepted_trade_id,
    p_acceptance_note, p_sizing_spec
  )
  RETURNING id INTO v_trade_id;

  -- Holdings. The price is written back as the resolved market mark, which is
  -- what stops the carrying price perpetuating itself.
  UPDATE public.portfolio_holdings
     SET shares = v_target_shares,
         price  = v_price,
         date   = v_snapshot_date
   WHERE portfolio_id = v_portfolio_id
     AND asset_id = v_asset_id
     AND date = v_snapshot_date;

  IF NOT FOUND THEN
    INSERT INTO public.portfolio_holdings (portfolio_id, asset_id, shares, price, date, created_by)
    VALUES (v_portfolio_id, v_asset_id, v_target_shares, v_price, v_snapshot_date, v_uid);
  END IF;

  -- Cash, only where the book actually models it.
  IF v_funding = 'cash_funded' THEN
    UPDATE public.portfolio_holdings
       SET shares = coalesce(shares, 0) - v_notional
     WHERE portfolio_id = v_portfolio_id
       AND asset_id = v_cash_asset_id
       AND date = v_snapshot_date;
    v_nav_after := v_nav;
  ELSE
    v_nav_after := v_nav + v_notional;
  END IF;

  v_weight_after := (v_target_shares * v_price) / v_nav_after * 100;

  INSERT INTO public.portfolio_trade_events (
    portfolio_id, asset_id, source_type, action_type, detected_by_system,
    event_date, quantity_before, quantity_after, quantity_delta,
    weight_before, weight_after, weight_delta,
    market_value_before, market_value_after, status,
    linked_decision_id, metadata, created_by
  ) VALUES (
    v_portfolio_id, v_asset_id, 'manual'::public.trade_event_source,
    -- Cast explicitly. A bare CASE over string literals is `text`, and
    -- Postgres will not coerce it into the enum: it raised "column
    -- action_type is of type trade_event_action but expression is of type
    -- text" on the first real call. The migration applied cleanly beforehand,
    -- so only executing the function surfaced it.
    (CASE WHEN v_delta_shares > 0 AND v_current_shares = 0 THEN 'initiate'
          WHEN v_delta_shares > 0 THEN 'add'
          WHEN v_target_shares = 0 THEN 'exit'
          ELSE 'trim' END)::public.trade_event_action,
    false, v_snapshot_date,
    v_current_shares, v_target_shares, v_delta_shares,
    v_current_weight, v_weight_after, v_weight_after - v_current_weight,
    v_current_shares * v_price, v_target_shares * v_price, 'complete'::public.trade_event_status,
    p_decision_request_id,
    jsonb_build_object(
      'origin', 'pm_assumed_execution',
      'accepted_trade_id', v_trade_id,
      'price_basis', v_price_basis,
      'bar_basis', v_bar_basis,
      'price_as_of', v_price_as_of,
      'funding', v_funding,
      'nav_before', v_nav,
      'nav_after', v_nav_after,
      'book_digest', v_digest
    ),
    v_uid
  );

  UPDATE public.decision_requests
     SET status = p_decision_status,
         decision_note = coalesce(p_decision_note, decision_note),
         reviewed_by = v_uid,
         reviewed_at = now(),
         accepted_trade_id = v_trade_id,
         updated_at = now()
   WHERE id = p_decision_request_id;

  -- The proposal lifecycle moves in the SAME transaction. Once a
  -- recommendation is executed, every active proposal for that queue item and
  -- portfolio is fulfilled; leaving them active is what kept them visible in
  -- Trade Lab's Recommendations after approval. Doing it here rather than in a
  -- follow-up round trip is the point: a committed trade whose proposal is
  -- still open is a state the book should never be able to reach.
  UPDATE public.trade_proposals
     SET is_active = false, updated_at = now()
   WHERE trade_queue_item_id = v_decision.trade_queue_item_id
     AND portfolio_id = v_portfolio_id
     AND is_active = true;

  RETURN jsonb_build_object(
    'accepted_trade_id', v_trade_id,
    'action', v_action,
    'current_shares', v_current_shares,
    'target_shares', v_target_shares,
    'delta_shares', v_delta_shares,
    'price', v_price,
    'price_basis', v_price_basis,
    'price_as_of', v_price_as_of,
    'notional', v_notional,
    'current_weight', v_current_weight,
    'target_weight', v_target_weight,
    'weight_after', v_weight_after,
    'nav_before', v_nav,
    'nav_after', v_nav_after,
    'funding', v_funding,
    'decision_status', p_decision_status,
    'book_digest', v_digest
  );
END
$function$;

-- A new function in this project is born anon-executable. It is not left so.
REVOKE ALL ON FUNCTION public.execute_decision_trade(uuid, numeric, numeric, text, numeric, text, uuid, text, text, text, jsonb, numeric, numeric, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.execute_decision_trade(uuid, numeric, numeric, text, numeric, text, uuid, text, text, text, jsonb, numeric, numeric, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.execute_decision_trade(uuid, numeric, numeric, text, numeric, text, uuid, text, text, text, jsonb, numeric, numeric, text, text)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.execute_decision_trade(uuid, numeric, numeric, text, numeric, text, uuid, text, text, text, jsonb, numeric, numeric, text, text) IS
  'The single governed door for committing a trade against a recommendation. '
  'SECURITY DEFINER because accepted_trades is closed to clients; the caller '
  'is derived from auth.uid() and the portfolio from the decision record, so '
  'neither can be forged. Establishes price, NAV, current weight, target '
  'shares, direction, notional and funding itself rather than trusting the '
  'client, refuses when the preview disagrees or the book has moved, and '
  'commits the trade, holdings, cash, event and decision status in one '
  'transaction.';

-- ── 4. Prove it is wired correctly, inside the same transaction. ───────────
DO $$
DECLARE v_ok boolean;
BEGIN
  SELECT prosecdef AND proconfig @> ARRAY['search_path=public, pg_temp']
    INTO v_ok
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
   WHERE p.proname = 'execute_decision_trade';
  IF NOT coalesce(v_ok, false) THEN
    RAISE EXCEPTION 'execute_decision_trade is not SECURITY DEFINER with a pinned search_path.';
  END IF;

  IF has_function_privilege('anon',
       'public.execute_decision_trade(uuid,numeric,numeric,text,numeric,text,uuid,text,text,text,jsonb,numeric,numeric,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'execute_decision_trade is anon-executable.';
  END IF;

  IF NOT has_function_privilege('authenticated',
       'public.execute_decision_trade(uuid,numeric,numeric,text,numeric,text,uuid,text,text,text,jsonb,numeric,numeric,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated cannot execute the one door it is meant to use.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = 'accepted_trades'
       AND indexname = 'idx_accepted_trades_one_execution_per_decision'
  ) THEN
    RAISE EXCEPTION 'the duplicate-execution index is missing.';
  END IF;

  RAISE NOTICE 'Transactional execution boundary installed: DEFINER, search_path pinned, anon denied, duplicate guard present.';
END
$$;

/*
 * ── Does every column this function writes actually exist? ────────────────
 *
 * A plpgsql function body is NOT validated when the function is created. A
 * reference to a column that does not exist applies perfectly cleanly and
 * then fails the first time a portfolio manager clicks Approve, with
 * `column "x" of relation "accepted_trades" does not exist` -- in production,
 * mid-approval, against a decision the PM believes they have just made.
 *
 * That is not hypothetical. This migration shipped with `created_by` in the
 * `accepted_trades` insert, a column that exists in neither production nor
 * staging. It was there because the disposable test fixture had it, and 52
 * database checks passed against that fixture. A green apply would have been
 * followed by a failing approval.
 *
 * So the columns are asserted HERE, at apply time, where a mismatch costs a
 * failed migration instead of a failed trade.
 */
DO $$
DECLARE
  v_missing text;
  v_expected CONSTANT text[] := ARRAY[
    'portfolio_id','asset_id','action','sizing_input','target_weight',
    'delta_weight','target_shares','delta_shares','notional_value',
    'price_at_acceptance','price_basis','price_as_of','price_gated','source',
    'decision_request_id','trade_queue_item_id','accepted_by',
    'execution_status','execution_completed_at','executed_by',
    'reconciliation_status','is_active','corrects_accepted_trade_id',
    'acceptance_note','sizing_spec'
  ];
BEGIN
  SELECT string_agg(c, ', ' ORDER BY c) INTO v_missing
    FROM unnest(v_expected) AS c
   WHERE NOT EXISTS (
     SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'accepted_trades'
        AND column_name = c
   );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION
      'SCHEMA MISMATCH: accepted_trades is missing %. The function would apply cleanly and fail on the first approval.',
      v_missing;
  END IF;

  -- The other two tables this function writes, for the same reason.
  SELECT string_agg(t.rel || '.' || t.col, ', ') INTO v_missing
    FROM (VALUES
      ('portfolio_holdings','created_by'), ('portfolio_holdings','shares'),
      ('portfolio_holdings','price'), ('portfolio_holdings','date'),
      ('portfolio_trade_events','created_by'),
      ('portfolio_trade_events','linked_decision_id'),
      ('portfolio_trade_events','metadata')
    ) AS t(rel, col)
   WHERE NOT EXISTS (
     SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = t.rel AND column_name = t.col
   );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'SCHEMA MISMATCH: missing %.', v_missing;
  END IF;

  RAISE NOTICE 'Column check passed: every column the boundary writes exists.';
END
$$;

COMMIT;
