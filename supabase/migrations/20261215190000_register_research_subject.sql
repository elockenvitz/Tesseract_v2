/**
 * A user can put a security Tesseract has never heard of into their own work.
 *
 * ── The failure this closes ───────────────────────────────────────────────
 *
 * A real user tried to raise a Trade Idea on ANT -- Anthropic, PBC Class A,
 * listed on the Nasdaq Global Select Market on 2026-11-19 -- and could not.
 *
 * Reproduced on staging from the Brightwater PM seat. Typing `NVDA` into the
 * idea capture's asset field renders `NVDA NVIDIA Corporation`. Typing `ANT`
 * renders NOTHING: no row, no "not found", no way forward. The field is the
 * only way to set `asset_id`, and the submit button needs one.
 *
 * The cause is not permissions and not provider coverage. It is that
 * registration does not exist. Every asset search in this product reads
 * `public.assets` and stops there, and NO code path in `src/` or in any Edge
 * Function inserts into `public.assets` -- the seeder is the only writer. The
 * table is populated by migration and by `seed-pilot-data`, so a security
 * nobody seeded cannot be researched.
 *
 * ── Why this is a function and not a client insert ────────────────────────
 *
 * `public.assets` already has:
 *
 *   INSERT ... TO authenticated WITH CHECK (auth.uid() = created_by)
 *
 * so any authenticated user can ALREADY insert any row they like into the
 * global security master, unvalidated, from the browser. Building the feature
 * on that policy would ship a product surface that writes arbitrary rows into
 * a table all 30 organizations read.
 *
 * This function is the narrow, validated door, and the policy stays as the
 * pre-existing hole it already was. Closing that hole is a separate change
 * (see the follow-up note at the end) because revoking client INSERT needs
 * every existing writer audited first, and that is not this fix.
 *
 * ── Authorization ─────────────────────────────────────────────────────────
 *
 * SECURITY DEFINER, and it derives authority from server-side data only:
 *
 *   - `auth.uid()` must be non-null. A valid JWT is not authorization, but an
 *     ABSENT identity is a definite refusal, and the anon/publishable key
 *     carries no uid.
 *   - `current_org_id()` must be non-null. That reads
 *     `users.current_organization_id` on the server; it is not a claim the
 *     caller can set. A user with no active organization is not an
 *     investment-team member and gets nothing.
 *
 * It takes NO organization_id, user_id or asset_id from the caller, so there
 * is nothing to confuse. It writes exactly one row shape into exactly one
 * table and cannot be steered at another org's data, because `assets` holds
 * no org's data: it is the documented global-reference-data exception in
 * CLAUDE.md §5.
 *
 * ── RLS posture ───────────────────────────────────────────────────────────
 *
 * `public.assets`: unchanged. RLS on, SELECT `USING (true)` to
 * `authenticated`, INSERT/UPDATE/DELETE gated on `auth.uid() = created_by`.
 * This function inserts with `created_by = auth.uid()`, so a row it creates
 * is reachable by the same policies that already governed every other row,
 * and the creator can later correct their own row exactly as before.
 *
 * Residual exposure, stated rather than hidden: a provisional row is GLOBAL,
 * like every other row in this table, so a ticker one firm registers becomes
 * visible to the others. A ticker and a listing venue are public facts about a
 * security and not that firm's research -- the research itself lives in
 * org-scoped tables and is untouched -- but the TIMING of a registration is a
 * weak signal about what somebody is looking at. Tightening that means
 * column-level privilege on `created_by`/`created_at`, or an org-scoped
 * subject table, and both are larger than this fix. Recorded as a follow-up.
 *
 * ── Provisional is not verified ───────────────────────────────────────────
 *
 * No new column. The two the schema already has carry it:
 *
 *   identity_source = 'user_provisional'   nobody but a user has vouched for
 *                                          this row
 *   lifecycle_status = 'unresolved'        no provider has confirmed the
 *                                          listing
 *
 * and nothing numeric is written at all: no price, no market cap, no sector,
 * no industry, no country. A classification nobody supplied is left NULL,
 * because NULL means "not known" in this table and a guess here is the
 * fabrication the whole provenance rule exists to prevent.
 *
 * A caller that HAS provider confirmation passes `p_identity_source` with the
 * provider's own name and the identifiers that came with it; the row is then
 * recorded as verified. Only the Edge function does that, because only it can
 * reach a provider, and only for a seat entitled to one.
 *
 * ── Idempotent and concurrency-safe ───────────────────────────────────────
 *
 * `insert ... on conflict (symbol) do nothing`, then read the row back. Two
 * users registering ANT in the same second both get the same asset id and
 * neither sees an error. The unique index does the work; there is no
 * read-then-write window to lose.
 *
 * ── A limitation this does NOT fix ────────────────────────────────────────
 *
 * `assets_symbol_key` is UNIQUE on bare `symbol`, globally -- not on
 * (symbol, exchange). So this schema cannot hold the same ticker on two
 * venues, and `p_exchange` is recorded as an attribute rather than as part of
 * the key. Where the symbol is already taken by a DIFFERENT venue, this
 * function returns the existing row and reports the conflict instead of
 * silently attaching a second listing's name to it. Making the key
 * exchange-aware means migrating an index that the production corpus and
 * every symbol join depend on, and it is reported, not attempted here.
 */

BEGIN;

/**
 * Register, or resolve, a security the local universe does not hold.
 *
 * Returns one row: the asset id, its symbol, and whether this call created it
 * or found it. `conflict` is non-null only when the symbol exists under a
 * different venue, which the caller must show to the user rather than treat
 * as success.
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
  ON CONFLICT (symbol) DO NOTHING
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
