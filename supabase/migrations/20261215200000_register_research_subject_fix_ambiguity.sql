/**
 * Fix: register_research_subject raised 42702 on every call.
 *
 * ── What a user saw ───────────────────────────────────────────────────────
 *
 * The whole ANT flow worked up to the last click. From the Brightwater PM
 * seat on build 4adf71df: typing `ANT` offered "Add ANT / Not in Tesseract
 * yet", the lookup correctly fell through to the manual form on an
 * unentitled seat, the name and exchange accepted input -- and pressing Add
 * returned "The security could not be added. Try again."
 *
 * Nothing was ever written. `select * from assets where symbol = 'ANT'`
 * returned zero rows after four attempts.
 *
 * ── The cause ─────────────────────────────────────────────────────────────
 *
 *   ERROR: column reference "symbol" is ambiguous
 *   LINE 2:   on conflict (symbol) do nothing
 *   DETAIL: It could refer to either a PL/pgSQL variable or a table column.
 *
 * `RETURNS TABLE (asset_id uuid, symbol text, created boolean, ...)` declares
 * a PL/pgSQL variable for EVERY output column. `symbol` is therefore both a
 * variable and a column of `public.assets`, and `ON CONFLICT (symbol)` cannot
 * be resolved. The function compiled fine and failed on every execution.
 *
 * Reproduced in six lines against a disposable PostgreSQL 17 cluster, with no
 * Supabase and no RLS involved, so the cause is the SQL and nothing else.
 *
 * ── Two fixes, deliberately ───────────────────────────────────────────────
 *
 * 1. `ON CONFLICT ON CONSTRAINT assets_symbol_key` -- names the constraint
 *    rather than the column, so there is no bare reference to be ambiguous.
 *    `assets_symbol_key` is a real UNIQUE constraint (`UNIQUE (symbol)`), not
 *    merely an index, which `ON CONFLICT ON CONSTRAINT` requires.
 *
 * 2. `#variable_conflict use_column` -- removes the CLASS of the error rather
 *    than this instance. `created` and `conflict` are declared the same way,
 *    and a future query referencing either bare would fail identically with
 *    no warning at compile time.
 *
 * ── Why no test caught it ─────────────────────────────────────────────────
 *
 * The component tests mock `supabase.rpc`, so they assert the arguments the
 * client sends and never execute one line of this SQL. The migration was
 * never run against a real Postgres before it was applied -- unlike every
 * other migration in this sequence, which were each proven on a disposable
 * PostgreSQL 17 cluster first. `scripts/test-register-research-subject.mjs`
 * now does that, and it is what proved this fix.
 *
 * ── Posture ───────────────────────────────────────────────────────────────
 *
 * Nothing about authorization, validation, rate limiting, provenance or the
 * returned shape changes. This is `CREATE OR REPLACE` over the same
 * signature, so the REVOKE/GRANT already applied still stand and no grant is
 * re-issued. RLS: unchanged -- `public.assets` is global reference data, the
 * documented CLAUDE.md section 5 exception, and this touches no policy.
 *
 * Rollback: re-apply 20261215190000. The only difference is the two lines
 * above, and reverting them restores a function that fails on every call.
 */

CREATE OR REPLACE FUNCTION public.register_research_subject(
  p_symbol          text,
  p_company_name    text,
  p_exchange        text DEFAULT NULL,
  p_asset_type      text DEFAULT NULL,
  p_currency        text DEFAULT NULL,
  p_mic             text DEFAULT NULL,
  p_isin            text DEFAULT NULL,
  p_identity_source text DEFAULT NULL
)
RETURNS TABLE (
  asset_id   uuid,
  symbol     text,
  created    boolean,
  provisional boolean,
  conflict   text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
/*
 * A column wins any name collision with a variable.
 *
 * `RETURNS TABLE (... symbol text ...)` declares a PL/pgSQL variable called
 * `symbol`, so `ON CONFLICT (symbol)` was ambiguous and the INSERT raised
 * 42702 on EVERY call. The conflict target now names the constraint, which
 * removes the bare reference; this directive removes the whole CLASS of the
 * error, because `created` and `conflict` are declared the same way and a
 * future query that references either bare would fail identically.
 */
#variable_conflict use_column
DECLARE
  v_uid        uuid := auth.uid();
  v_org        uuid;
  v_symbol     text;
  v_name       text;
  v_exchange   text;
  v_type       text;
  v_currency   text;
  v_mic        text;
  v_isin       text;
  v_source     text;
  v_lifecycle  text;
  v_recent     integer;
  v_id         uuid;
  v_existing   public.assets%ROWTYPE;
BEGIN
  /* ── 1. authorization, from server-side data only ──────────────────── */

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated'
      USING HINT = 'register_research_subject requires a signed-in user';
  END IF;

  v_org := public.current_org_id();
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'no_active_organization'
      USING HINT = 'join or select an organization before registering a security';
  END IF;

  /* ── 2. validation ────────────────────────────────────────────────── */

  v_symbol := upper(btrim(coalesce(p_symbol, '')));
  IF v_symbol = '' THEN
    RAISE EXCEPTION 'symbol_required';
  END IF;
  /* Tickers, including class suffixes and the venue-suffixed forms providers
     return: letters, digits, dot, dash, underscore. `CASH_USD` and `BRK.B`
     are both real in this corpus. Anything else is not a ticker. */
  IF v_symbol !~ '^[A-Z0-9][A-Z0-9._-]{0,19}$' THEN
    RAISE EXCEPTION 'symbol_invalid'
      USING HINT = 'a ticker is 1-20 characters of A-Z, 0-9, dot, dash or underscore';
  END IF;

  v_name := btrim(coalesce(p_company_name, ''));
  IF length(v_name) < 2 OR length(v_name) > 200 THEN
    RAISE EXCEPTION 'company_name_invalid'
      USING HINT = 'a company name is 2-200 characters';
  END IF;

  v_exchange := nullif(btrim(coalesce(p_exchange, '')), '');
  IF v_exchange IS NOT NULL AND length(v_exchange) > 64 THEN
    RAISE EXCEPTION 'exchange_invalid';
  END IF;

  /* Mirrors the live CHECK on assets.asset_type. Validated here too so the
     caller gets a named error instead of a constraint violation. */
  v_type := nullif(btrim(coalesce(p_asset_type, '')), '');
  IF v_type IS NOT NULL AND v_type NOT IN (
    'stock','etf','mutual_fund','crypto','forex','commodity',
    'index','bond','warrant','preferred','unknown'
  ) THEN
    RAISE EXCEPTION 'asset_type_invalid';
  END IF;

  v_currency := nullif(upper(btrim(coalesce(p_currency, ''))), '');
  IF v_currency IS NOT NULL AND v_currency !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION 'currency_invalid' USING HINT = 'an ISO 4217 code, three letters';
  END IF;

  v_mic := nullif(upper(btrim(coalesce(p_mic, ''))), '');
  IF v_mic IS NOT NULL AND v_mic !~ '^[A-Z0-9]{4}$' THEN
    RAISE EXCEPTION 'mic_invalid' USING HINT = 'an ISO 10383 code, four characters';
  END IF;

  v_isin := nullif(upper(btrim(coalesce(p_isin, ''))), '');
  IF v_isin IS NOT NULL AND v_isin !~ '^[A-Z]{2}[A-Z0-9]{9}[0-9]$' THEN
    RAISE EXCEPTION 'isin_invalid';
  END IF;

  /*
   * The provenance decides provisional vs verified, and the CALLER cannot
   * claim a provider it did not reach: anything other than the names this
   * function recognises is recorded as a user registration. A client calling
   * this directly therefore cannot label its own row 'eodhd'.
   */
  v_source := lower(nullif(btrim(coalesce(p_identity_source, '')), ''));
  IF v_source IS NULL OR v_source NOT IN ('eodhd') THEN
    v_source    := 'user_provisional';
    v_lifecycle := 'unresolved';
  ELSE
    v_lifecycle := 'active';
  END IF;

  /* ── 3. rate limit, per user, server-side ──────────────────────────── */

  /*
   * Counted off the rows themselves rather than a counters table: the thing
   * being limited IS a row in `assets`, so the row is the record. A user who
   * needs more than ten new securities in a day is doing something this
   * feature was not built for, and should say so.
   */
  SELECT count(*) INTO v_recent
  FROM public.assets a
  WHERE a.created_by = v_uid
    AND a.identity_source = 'user_provisional'
    AND a.created_at > now() - interval '24 hours';

  IF v_recent >= 10 THEN
    RAISE EXCEPTION 'rate_limited'
      USING HINT = 'ten new securities in 24 hours is the limit for one user';
  END IF;

  /* ── 4. idempotent registration ────────────────────────────────────── */

  INSERT INTO public.assets (
    symbol, company_name, exchange, asset_type, currency, mic, isin,
    identity_source, lifecycle_status, created_by
  )
  VALUES (
    v_symbol, v_name, v_exchange, v_type, v_currency, v_mic, v_isin,
    v_source, v_lifecycle, v_uid
  )
  ON CONFLICT ON CONSTRAINT assets_symbol_key DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN QUERY SELECT v_id, v_symbol, true,
                        (v_source = 'user_provisional'), NULL::text;
    RETURN;
  END IF;

  /*
   * Somebody else holds this symbol -- either it was already in the universe,
   * or a concurrent call won the insert. Either way the answer is their row,
   * so the user's idea attaches to the SAME asset rather than to a duplicate.
   */
  SELECT * INTO v_existing FROM public.assets a WHERE a.symbol = v_symbol;

  RETURN QUERY SELECT
    v_existing.id,
    v_existing.symbol,
    false,
    (v_existing.identity_source = 'user_provisional'),
    /*
     * The ambiguous-ticker case, surfaced instead of swallowed. `symbol` is
     * globally unique in this schema, so the same ticker on another venue
     * cannot be stored; saying which venue the held row belongs to is the
     * only honest thing available.
     */
    CASE
      WHEN v_exchange IS NOT NULL
       AND v_existing.exchange IS NOT NULL
       AND upper(v_existing.exchange) <> upper(v_exchange)
      THEN 'symbol_held_by_other_venue:' || v_existing.exchange
      ELSE NULL
    END;
END;
$$;

/*
 * Default function grants make a new function anon-executable -- see
 * `project_supabase_default_function_grants`. Revoke the world, then grant
 * only the role that can hold a uid.
 */
REVOKE ALL ON FUNCTION public.register_research_subject(
  text, text, text, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.register_research_subject(
  text, text, text, text, text, text, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.register_research_subject(
  text, text, text, text, text, text, text, text) TO authenticated;

COMMENT ON FUNCTION public.register_research_subject(
  text, text, text, text, text, text, text, text) IS
  'Registers or resolves a security the local universe does not hold. '
  'Provisional unless a recognised provider vouched for it. Writes no prices, '
  'no sectors and no metrics. See the migration header for the RLS posture '
  'and the two follow-ups it records.';

COMMIT;

/*
 * ── Follow-ups this change deliberately does not make ────────────────────
 *
 * 1. `assets` still carries
 *    `INSERT TO authenticated WITH CHECK (auth.uid() = created_by)`, so the
 *    browser can still write unvalidated rows directly. Revoking it needs
 *    every existing writer audited; this function does not depend on the
 *    policy and does not widen it.
 *
 * 2. `assets_symbol_key` is unique on bare `symbol`, so one ticker cannot
 *    exist on two venues. Exchange-aware identity means migrating that index
 *    and every symbol join above it.
 *
 * ── Rollback ─────────────────────────────────────────────────────────────
 *
 *   DROP FUNCTION IF EXISTS public.register_research_subject(
 *     text, text, text, text, text, text, text, text);
 *
 * Rows it created keep working: they are ordinary `assets` rows, and are
 * identifiable by `identity_source = 'user_provisional'`.
 */
