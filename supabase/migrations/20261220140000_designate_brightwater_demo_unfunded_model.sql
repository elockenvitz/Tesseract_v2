-- Declare the synthetic Brightwater Global Equity demonstration portfolio an
-- unfunded model, so target-weight approvals on it resolve against the
-- post-trade denominator instead of being refused.
--
-- ── WHY A DECLARATION IS NEEDED AT ALL ───────────────────────────────────────
--
-- 20261219220000 added portfolios.funding_model and made the execution
-- boundary FAIL CLOSED when it is NULL and the book has no cash line. That is
-- deliberate: with no cash row, a book is either
--
--   * a model portfolio, where a purchase ADDS capital and 8% must be solved
--     against the total the trade creates:  s1 = w(N - s0*p) / (p(1-w))
--   * or a real book whose cash row was never imported, where sizing against
--     a NAV that excludes cash is simply wrong
--
-- and nothing in the holdings distinguishes them. On the real Brightwater book
-- the two treatments differ by 458 shares on a single 8% NVDA target (5,263 vs
-- 5,721), so guessing is not available. The boundary refuses with
-- "has no cash line and no declared funding treatment" until someone decides.
--
-- ── WHAT THIS CHANGES, AND WHAT IT DOES NOT ─────────────────────────────────
--
-- It writes ONE column on ONE row. It creates no cash row, moves no shares, no
-- cash and no balances, touches no holding, trade, decision or execution
-- record, and reclassifies nothing else.
--
-- ── IT CANNOT CLASSIFY A PRODUCTION PORTFOLIO ───────────────────────────────
--
-- Measured read-only on production (wfcebeagznzgeuyysbnt) on 2026-12-20:
-- portfolio 30672fe3-6d6e-4e62-99f6-dd81d6d58755 and organization
-- 456942a9-d8d9-4ac7-abd2-6fc72a6c5a75 DO NOT EXIST there. Brightwater is the
-- staging demonstration corpus. So on production this migration matches no row
-- and is a no-op by construction -- not by a flag, an environment variable or
-- a promise, but because the row it names is not there.
--
-- The seven cashless PRODUCTION portfolios are deliberately left NULL. Their
-- funding treatment is a decision for their owners, and until it is made,
-- target-weight approvals on them are refused. That refusal is the correct
-- behaviour, not a defect to be cleared by classifying them.
--
-- ── THE GUARDS, AND WHY EACH ONE ────────────────────────────────────────────
--
--   absent      -> NOTICE and do nothing. This is production's path.
--   wrong org   -> REFUSE. The id is pinned, but an id alone does not prove
--                  which tenant's book it is; the org is asserted too.
--   has cash    -> REFUSE. A book with a cash line is not a model, and calling
--                  it one would change how every future target is sized.
--   already set -> REFUSE unless it already reads unfunded_model, in which
--                  case the migration is idempotent and says so. An existing
--                  cash_funded declaration is somebody's decision and is not
--                  silently overwritten.
--   not exactly
--   one row     -> REFUSE. Asserted after the UPDATE, from its own row count.
--
-- ROLLBACK: supabase/release/rollback/
--   20261220140000_designate_brightwater_demo_unfunded_model_rollback.sql
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_portfolio CONSTANT uuid := '30672fe3-6d6e-4e62-99f6-dd81d6d58755';
  v_org       CONSTANT uuid := '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75';
  v_found_org uuid;
  v_name      text;
  v_prior     text;
  v_cash      int;
  v_rows      int;
BEGIN
  SELECT organization_id, name, funding_model
    INTO v_found_org, v_name, v_prior
    FROM public.portfolios
   WHERE id = v_portfolio;

  IF NOT FOUND THEN
    RAISE NOTICE
      'Portfolio % is not present in this database; nothing to declare. This is the expected path on production, where the Brightwater demonstration corpus does not exist.',
      v_portfolio;
    RETURN;
  END IF;

  IF v_found_org IS DISTINCT FROM v_org THEN
    RAISE EXCEPTION
      'IDENTITY MISMATCH: portfolio % belongs to organization %, not the expected Brightwater organization %. Refusing to declare a funding treatment for a book this migration was not authorized to touch.',
      v_portfolio, v_found_org, v_org;
  END IF;

  SELECT count(*) INTO v_cash
    FROM public.portfolio_holdings h
    JOIN public.assets a ON a.id = h.asset_id
   WHERE h.portfolio_id = v_portfolio
     AND a.current_symbol IN ('CASH_USD', 'CASH', 'USD');

  IF v_cash > 0 THEN
    RAISE EXCEPTION
      'NOT A MODEL PORTFOLIO: % ("%") holds % cash row(s). A book with a cash line is funded from inside itself, and declaring it an unfunded model would change how every future target weight on it is sized. Refusing.',
      v_portfolio, v_name, v_cash;
  END IF;

  IF v_prior = 'unfunded_model' THEN
    RAISE NOTICE
      'Portfolio % ("%") is already declared unfunded_model. Nothing to do.',
      v_portfolio, v_name;
    RETURN;
  END IF;

  IF v_prior IS NOT NULL THEN
    RAISE EXCEPTION
      'ALREADY DECLARED: portfolio % ("%") carries funding_model=%. That is a recorded decision by its owner and this migration will not overwrite it.',
      v_portfolio, v_name, v_prior;
  END IF;

  RAISE NOTICE
    'Prior value captured: portfolio % ("%", org %) had funding_model = NULL, holdings_source = %, % cash row(s).',
    v_portfolio, v_name, v_found_org,
    (SELECT holdings_source FROM public.portfolios WHERE id = v_portfolio), v_cash;

  UPDATE public.portfolios
     SET funding_model = 'unfunded_model'
   WHERE id = v_portfolio
     AND organization_id = v_org
     AND funding_model IS NULL;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION
      'EXPECTED EXACTLY ONE ROW, UPDATED %. Refusing to leave an ambiguous classification behind.', v_rows;
  END IF;

  RAISE NOTICE
    'Declared: portfolio % ("%") funding_model = unfunded_model. No cash row created, no holding, balance, trade or decision touched.',
    v_portfolio, v_name;
END
$$;

-- ── Nothing else may have been reclassified ─────────────────────────────────
--
-- Asserted from the table rather than from the UPDATE's own row count, because
-- the point is the state of the database, not the statement's self-report. On
-- production this passes with zero classified portfolios, which is the
-- required posture there.
DO $$
DECLARE
  v_classified int;
  v_unexpected text;
BEGIN
  SELECT count(*) INTO v_classified
    FROM public.portfolios WHERE funding_model IS NOT NULL;

  SELECT string_agg(id::text || ' (' || coalesce(name, '?') || ') = ' || funding_model, ', ')
    INTO v_unexpected
    FROM public.portfolios
   WHERE funding_model IS NOT NULL
     AND id <> '30672fe3-6d6e-4e62-99f6-dd81d6d58755'::uuid;

  IF v_unexpected IS NOT NULL THEN
    RAISE EXCEPTION
      'UNAUTHORIZED CLASSIFICATION: these portfolios carry a funding_model and were not authorized by this migration: %.',
      v_unexpected;
  END IF;

  RAISE NOTICE
    'Classification check passed: % portfolio(s) carry a funding_model, and none of them is unauthorized.',
    v_classified;
END
$$;

COMMENT ON COLUMN public.portfolios.funding_model IS
  'How a target weight is funded on this book. cash_funded: the purchase is '
  'paid from the portfolio''s own cash line, so NAV is unchanged and the '
  'target solves as w*N/p. unfunded_model: the book holds no cash and a '
  'purchase ADDS capital, so the target must solve against the post-trade '
  'denominator, s1 = w(N - s0*p) / (p(1-w)). NULL means undeclared, and the '
  'execution boundary FAILS CLOSED on a cashless book rather than guessing -- '
  'on the Brightwater book the two treatments differ by 458 shares on one 8% '
  'target. The seven cashless production portfolios are deliberately NULL: '
  'their funding treatment is their owners'' decision to record, and approvals '
  'on them are refused until it is made.';

COMMIT;
