-- What register_research_subject must do, executed against a real Postgres.
--
-- This suite exists because the function shipped broken. Every component test
-- mocks `supabase.rpc`, so they assert the arguments the client SENDS and
-- never execute one line of this SQL. `ON CONFLICT (symbol)` raised 42702 on
-- every call -- `RETURNS TABLE (... symbol text ...)` declares a PL/pgSQL
-- variable of that name -- and nothing in the repository could see it.
--
-- Run through scripts/test-register-research-subject.mjs, which builds a
-- disposable cluster, loads 00-harness.sql and the fixture, applies the
-- migrations in order, and runs this.
--
-- Reports PASS/FAIL as a NOTICE, which the runner greps. A failure also
-- raises, so a non-zero exit status and the notice agree.

\set ON_ERROR_STOP on

DO $suite$
DECLARE
  u_a        uuid := '11111111-1111-1111-1111-111111111111';
  u_b        uuid := '22222222-2222-2222-2222-222222222222';
  u_noorg    uuid := '33333333-3333-3333-3333-333333333333';
  r          record;
  r2         record;
  fails      text[] := ARRAY[]::text[];
  n          integer;
  v_err      text;
  v_id1      uuid;
  v_id2      uuid;

  PROCEDURE_NOTE text := 'see the migration header';
BEGIN
  -- Helper: assert
  --
  -- Collected rather than raised one at a time, so one run reports every
  -- failure instead of stopping at the first.

  /* ── 1. The regression itself: it executes at all ──────────────────── */

  PERFORM set_config('request.jwt.claims',
                     json_build_object('sub', u_a, 'role', 'authenticated')::text, true);
  BEGIN
    SELECT * INTO r FROM public.register_research_subject('ANT', 'Anthropic, PBC', 'NASDAQ');
    IF r.asset_id IS NULL THEN
      fails := fails || 'registering ANT returned a null asset_id'::text;
    END IF;
    IF r.created IS NOT TRUE THEN
      fails := fails || 'registering a brand new symbol did not report created=true'::text;
    END IF;
    IF r.symbol <> 'ANT' THEN
      fails := fails || format('returned symbol was %L, expected ANT', r.symbol);
    END IF;
    v_id1 := r.asset_id;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    fails := fails || format('registering ANT RAISED: %s (sqlstate %s)', v_err, SQLSTATE);
  END;

  /* ── 2. The row it wrote, and what it did NOT write ────────────────── */

  IF v_id1 IS NOT NULL THEN
    SELECT * INTO r2 FROM public.assets WHERE id = v_id1;
    IF r2.identity_source <> 'user_provisional' THEN
      fails := fails || format('identity_source was %L, expected user_provisional', r2.identity_source);
    END IF;
    IF r2.lifecycle_status <> 'unresolved' THEN
      fails := fails || format('lifecycle_status was %L, expected unresolved', r2.lifecycle_status);
    END IF;
    IF r2.created_by <> u_a THEN
      fails := fails || 'created_by is not the caller'::text;
    END IF;
    -- The provenance rule. A row nothing verified must carry no market data.
    IF r2.current_price IS NOT NULL OR r2.sector IS NOT NULL
       OR r2.industry IS NOT NULL OR r2.market_cap IS NOT NULL
       OR r2.country IS NOT NULL THEN
      fails := fails || 'a provisional row carries a price, sector, industry, country or market cap'::text;
    END IF;
  END IF;

  /* ── 3. Idempotent: a second call returns the SAME row ─────────────── */

  SELECT * INTO r FROM public.register_research_subject('ANT', 'Anthropic, PBC', 'NASDAQ');
  IF r.asset_id IS DISTINCT FROM v_id1 THEN
    fails := fails || 'a repeat registration returned a different asset id'::text;
  END IF;
  IF r.created IS NOT FALSE THEN
    fails := fails || 'a repeat registration reported created=true'::text;
  END IF;
  SELECT count(*) INTO n FROM public.assets WHERE symbol = 'ANT';
  IF n <> 1 THEN
    fails := fails || format('%s rows hold the symbol ANT, expected 1', n);
  END IF;

  /* ── 4. Another ORG registering the same ticker gets the same row ──── */

  PERFORM set_config('request.jwt.claims',
                     json_build_object('sub', u_b, 'role', 'authenticated')::text, true);
  SELECT * INTO r FROM public.register_research_subject('ANT', 'Anthropic, PBC', 'NASDAQ');
  IF r.asset_id IS DISTINCT FROM v_id1 THEN
    fails := fails || 'a second organization got a DUPLICATE row for the same ticker'::text;
  END IF;

  /* ── 5. The ambiguous ticker across venues is REPORTED, not swallowed ─ */

  SELECT * INTO r FROM public.register_research_subject('BARC', 'Barclays Bank Delaware', 'NASDAQ');
  IF r.conflict IS NULL THEN
    fails := fails || 'registering a ticker held by another venue reported no conflict'::text;
  ELSIF r.conflict NOT LIKE 'symbol_held_by_other_venue:%' THEN
    fails := fails || format('conflict was %L, expected symbol_held_by_other_venue:...', r.conflict);
  END IF;
  -- And it must NOT have overwritten the held row's name with the new one.
  SELECT company_name INTO v_err FROM public.assets WHERE symbol = 'BARC';
  IF v_err <> 'Barclays PLC' THEN
    fails := fails || format('the held BARC row was renamed to %L', v_err);
  END IF;

  /* ── 6. A caller cannot label its own row verified ──────────────────── */

  SELECT * INTO r FROM public.register_research_subject(
    'FAKE1', 'Totally Verified Inc', 'NASDAQ', NULL, NULL, NULL, NULL, 'bloomberg');
  SELECT identity_source INTO v_err FROM public.assets WHERE id = r.asset_id;
  IF v_err <> 'user_provisional' THEN
    fails := fails || format('a caller claiming identity_source=bloomberg got %L', v_err);
  END IF;
  IF r.provisional IS NOT TRUE THEN
    fails := fails || 'a row from an unrecognised provenance did not report provisional=true'::text;
  END IF;

  -- ...but a recognised one IS honoured.
  SELECT * INTO r FROM public.register_research_subject(
    'FAKE2', 'Resolved Holdings', 'NASDAQ', 'stock', 'USD', 'XNAS', NULL, 'eodhd');
  SELECT identity_source INTO v_err FROM public.assets WHERE id = r.asset_id;
  IF v_err <> 'eodhd' THEN
    fails := fails || format('a provider-resolved row got identity_source %L', v_err);
  END IF;
  IF r.provisional IS NOT FALSE THEN
    fails := fails || 'a provider-resolved row reported provisional=true'::text;
  END IF;

  /* ── 7. Validation, each by its own name ────────────────────────────── */

  BEGIN
    PERFORM public.register_research_subject('not a ticker at all', 'Something Ltd');
    fails := fails || 'an invalid ticker was accepted'::text;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err <> 'symbol_invalid' THEN
      fails := fails || format('an invalid ticker raised %L, expected symbol_invalid', v_err);
    END IF;
  END;

  BEGIN
    PERFORM public.register_research_subject('OK1', 'X');
    fails := fails || 'a one-character company name was accepted'::text;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err <> 'company_name_invalid' THEN
      fails := fails || format('a short name raised %L, expected company_name_invalid', v_err);
    END IF;
  END;

  BEGIN
    PERFORM public.register_research_subject('OK2', 'Fine Name Ltd', NULL, 'equity');
    fails := fails || 'an asset_type outside the live CHECK list was accepted'::text;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err <> 'asset_type_invalid' THEN
      fails := fails || format('a bad asset_type raised %L, expected asset_type_invalid', v_err);
    END IF;
  END;

  BEGIN
    PERFORM public.register_research_subject('OK3', 'Fine Name Ltd', NULL, NULL, 'DOLLARS');
    fails := fails || 'a seven-letter currency was accepted'::text;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err <> 'currency_invalid' THEN
      fails := fails || format('a bad currency raised %L, expected currency_invalid', v_err);
    END IF;
  END;

  /* ── 8. Authorization, from server-side data only ───────────────────── */

  PERFORM set_config('request.jwt.claims',
                     json_build_object('sub', u_noorg, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.register_research_subject('NOORG', 'No Org Industries');
    fails := fails || 'a signed-in user with NO active membership was allowed to register'::text;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err <> 'no_active_organization' THEN
      fails := fails || format('an unaffiliated user raised %L, expected no_active_organization', v_err);
    END IF;
  END;

  -- Faithful to PostgREST: an unauthenticated request carries the ANON JWT,
  -- which is a valid JSON object with a role and NO sub. An empty string is
  -- not valid JSON and auth.uid() raises 22P02 on it rather than returning
  -- null, which would have tested the harness instead of the function.
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  BEGIN
    PERFORM public.register_research_subject('ANON1', 'Anonymous Holdings');
    fails := fails || 'a caller with no JWT at all was allowed to register'::text;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err <> 'not_authenticated' THEN
      fails := fails || format('a signed-out caller raised %L, expected not_authenticated', v_err);
    END IF;
  END;

  /* ── 9. The rate limit, counted off the rows themselves ─────────────── */

  PERFORM set_config('request.jwt.claims',
                     json_build_object('sub', u_a, 'role', 'authenticated')::text, true);
  -- u_a holds exactly ONE provisional row at this point: ANT. Everything from
  -- section 4 onward ran as u_b, which is the point of switching seats -- and
  -- getting this count wrong is how the first run of this suite reported a
  -- rate-limit failure that was arithmetic in the TEST, not behaviour in the
  -- function. Nine more reaches ten. Asserted rather than assumed, below.
  SELECT count(*) INTO n FROM public.assets
   WHERE created_by = u_a AND identity_source = 'user_provisional';
  IF n <> 1 THEN
    fails := fails || format('u_a holds %s provisional rows before the rate-limit block, expected 1', n);
  END IF;
  FOR n IN 1..9 LOOP
    PERFORM public.register_research_subject('RL' || n, 'Rate Limit Co ' || n);
  END LOOP;
  BEGIN
    PERFORM public.register_research_subject('RL99', 'One Too Many Ltd');
    fails := fails || 'the eleventh provisional security in 24 hours was accepted'::text;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err <> 'rate_limited' THEN
      fails := fails || format('the eleventh registration raised %L, expected rate_limited', v_err);
    END IF;
  END;

  -- The limit is PER USER, not global: the other org's analyst is unaffected.
  PERFORM set_config('request.jwt.claims',
                     json_build_object('sub', u_b, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.register_research_subject('OTHERUSER', 'Different Seat Ltd');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    fails := fails || format('another user was rate limited by the first user''s rows: %s', v_err);
  END;

  /* ── 10. anon cannot execute it ─────────────────────────────────────── */

  IF has_function_privilege('anon',
       'public.register_research_subject(text,text,text,text,text,text,text,text)',
       'EXECUTE') THEN
    fails := fails || 'anon can EXECUTE register_research_subject'::text;
  END IF;
  IF NOT has_function_privilege('authenticated',
       'public.register_research_subject(text,text,text,text,text,text,text,text)',
       'EXECUTE') THEN
    fails := fails || 'authenticated CANNOT execute register_research_subject'::text;
  END IF;

  /* ── report ─────────────────────────────────────────────────────────── */

  IF array_length(fails, 1) IS NULL THEN
    RAISE NOTICE 'PASS: register-research-subject, all checks green';
  ELSE
    RAISE NOTICE 'FAIL: register-research-subject, % failure(s)', array_length(fails, 1);
    FOREACH v_err IN ARRAY fails LOOP
      RAISE NOTICE '  - %', v_err;
    END LOOP;
    RAISE EXCEPTION 'register-research-subject suite FAILED with % failure(s)',
      array_length(fails, 1);
  END IF;
END
$suite$;
