-- ===========================================================================
-- calendar_oauth_states — the authorization suite
-- ===========================================================================
--
-- The defect this covers: `calendar-oauth-callback` runs at verify_jwt false
-- and used to read `userId` out of a base64 `state` parameter, then write
-- calendar tokens against that id under service_role. Anyone could name any
-- user. The fix moves the answer into a row that only the signed-in user can
-- create, for themselves, once, inside an expiry window.
--
-- Every check below runs as the ACTUAL role a browser or an Edge Function
-- would use -- `anon`, `authenticated` with forged request.jwt.claims, and
-- `service_role` -- against the real migration, on a disposable PostgreSQL 17
-- cluster seeded by scripts/sql/isolated/00-harness.sql.
--
-- Run it with:  node scripts/test-calendar-oauth-state.mjs
--
-- That runner also has an `--inject` mode which weakens the migration on
-- purpose and shows these checks turning red, because a suite nobody has seen
-- fail is decoration (CLAUDE.md standing rule 3).
--
-- Results are recorded into a table rather than raised, so one failure does
-- not hide the other twenty-five. The whole thing runs inside a transaction
-- that is rolled back, so even pointed at a real database it leaves nothing.
-- ===========================================================================

BEGIN;

CREATE TABLE _res (
  n      int PRIMARY KEY,
  name   text NOT NULL,
  ok     boolean NOT NULL,
  detail text
);

-- Record one result. This is a function and not a bare INSERT for one reason,
-- learned from the injection run below: a SQL assertion can evaluate to NULL
-- rather than false (a comparison against a row that is not there), and
-- inserting NULL into a NOT NULL column ABORTS the suite instead of reporting
-- a failure. The suite then exits non-zero for the wrong reason and says
-- nothing useful about which boundary broke. NULL is not "inconclusive" here.
-- It is a failure, and it is recorded as one.
CREATE FUNCTION public._rec(p_n int, p_name text, p_ok boolean, p_detail text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _res VALUES (p_n, p_name, coalesce(p_ok, false),
    CASE WHEN p_ok IS NULL
         THEN '(assertion evaluated to NULL) ' || coalesce(p_detail, '')
         ELSE p_detail END);
END $$;

-- Runs one statement as one role and reports what happened, rather than
-- aborting the suite.
--
-- The role switch happens INSIDE this function, before the inner block, so
-- that a failing statement's subtransaction rollback cannot revert it and
-- leave the suite running as the wrong role. Every result is recorded at the
-- outer (superuser) level, because `authenticated` holds no privilege on
-- `_res` either.
CREATE FUNCTION public._try(p_role text, p_sub text, p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE res text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_sub IS NULL THEN '' ELSE json_build_object('sub', p_sub)::text END,
    true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    EXECUTE p_sql;
    res := 'ok';
  EXCEPTION WHEN OTHERS THEN
    res := SQLSTATE;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN res;
END $$;

DO $suite$
DECLARE
  U_A uuid := gen_random_uuid();       -- the user who starts a flow
  U_B uuid := gen_random_uuid();       -- the user an attacker would like to name
  S_A uuid := gen_random_uuid();       -- A's state, valid, consumed by the callback
  S_PROBE_AUTH uuid := gen_random_uuid(); -- target for "authenticated cannot consume"
  S_PROBE_ANON uuid := gen_random_uuid(); -- target for "anon cannot consume"
  S_OLD uuid := gen_random_uuid();     -- an expired state
  S_ANCIENT uuid := gen_random_uuid(); -- expired long enough to be pruned
  r text;
  got_user uuid;
  got_provider text;
  rowcount int;
BEGIN
  INSERT INTO auth.users (id) VALUES (U_A), (U_B);

  -- ── 1. the table's own posture ───────────────────────────────────────────

  PERFORM public._rec(1, 'RLS is enabled on calendar_oauth_states',
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.calendar_oauth_states'::regclass),
    'relrowsecurity');

  PERFORM public._rec(2, 'exactly one policy, and it is FOR INSERT',
    (SELECT count(*) = 1 AND bool_and(cmd = 'INSERT') FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'calendar_oauth_states'),
    (SELECT coalesce(string_agg(policyname || '/' || cmd, ', '), '(none)')
       FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'calendar_oauth_states'));

  PERFORM public._rec(3, 'anon holds no privilege on the table at all',
    NOT has_table_privilege('anon', 'public.calendar_oauth_states', 'SELECT')
    AND NOT has_table_privilege('anon', 'public.calendar_oauth_states', 'INSERT')
    AND NOT has_table_privilege('anon', 'public.calendar_oauth_states', 'UPDATE')
    AND NOT has_table_privilege('anon', 'public.calendar_oauth_states', 'DELETE'),
    'has_table_privilege(anon, ...)');

  PERFORM public._rec(4, 'authenticated holds INSERT and nothing else',
    has_table_privilege('authenticated', 'public.calendar_oauth_states', 'INSERT')
    AND NOT has_table_privilege('authenticated', 'public.calendar_oauth_states', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.calendar_oauth_states', 'UPDATE')
    AND NOT has_table_privilege('authenticated', 'public.calendar_oauth_states', 'DELETE'),
    'has_table_privilege(authenticated, ...)');

  -- The Edge Function's own credential is deliberately shut out of the table.
  -- Its only route is the consume function, which cannot read a state without
  -- spending it.
  PERFORM public._rec(5, 'service_role holds no direct table privilege either',
    NOT has_table_privilege('service_role', 'public.calendar_oauth_states', 'SELECT')
    AND NOT has_table_privilege('service_role', 'public.calendar_oauth_states', 'UPDATE')
    AND NOT has_table_privilege('service_role', 'public.calendar_oauth_states', 'DELETE'),
    'has_table_privilege(service_role, ...)');

  PERFORM public._rec(6, 'only service_role may execute the consume function',
    has_function_privilege('service_role', 'public.consume_calendar_oauth_state(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.consume_calendar_oauth_state(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.consume_calendar_oauth_state(uuid)', 'EXECUTE'),
    'has_function_privilege(...)');

  -- ── 2. the browser's half, as `authenticated` ────────────────────────────

  r := public._try('authenticated', U_A::text, format(
    'INSERT INTO public.calendar_oauth_states (id, user_id, provider) VALUES (%L, %L, %L)',
    S_A, U_A, 'google'));
  PERFORM public._rec(7, 'A can start a flow for A', r = 'ok', r);

  -- THE defect, stated as a check. An attacker wants somebody else's id in
  -- this column; the policy's WITH CHECK is what refuses.
  r := public._try('authenticated', U_A::text, format(
    'INSERT INTO public.calendar_oauth_states (id, user_id, provider) VALUES (%L, %L, %L)',
    gen_random_uuid(), U_B, 'google'));
  PERFORM public._rec(8, 'A CANNOT start a flow naming B', r = '42501', r);

  -- A pending state is a bearer token for the length of the flow, so even its
  -- owner must not be able to read it back.
  r := public._try('authenticated', U_A::text,
    'SELECT * FROM public.calendar_oauth_states');
  PERFORM public._rec(9, 'A cannot read any state, including its own', r = '42501', r);

  r := public._try('authenticated', U_A::text, format(
    'UPDATE public.calendar_oauth_states SET consumed_at = NULL WHERE id = %L', S_A));
  PERFORM public._rec(10, 'A cannot un-consume or otherwise update a state',
    r = '42501', r);

  r := public._try('authenticated', U_A::text, format(
    'DELETE FROM public.calendar_oauth_states WHERE id = %L', S_A));
  PERFORM public._rec(11, 'A cannot delete a state', r = '42501', r);

  -- The WITH CHECK bounds the lifetime too, so a client cannot mint a state
  -- that stays valid for a year.
  r := public._try('authenticated', U_A::text, format(
    'INSERT INTO public.calendar_oauth_states (id, user_id, provider, expires_at) '
    'VALUES (%L, %L, %L, now() + interval ''365 days'')',
    gen_random_uuid(), U_A, 'google'));
  PERFORM public._rec(12, 'A cannot mint a long-lived state', r = '42501', r);

  r := public._try('authenticated', U_A::text, format(
    'INSERT INTO public.calendar_oauth_states (id, user_id, provider) VALUES (%L, %L, %L)',
    gen_random_uuid(), U_A, 'apple'));
  PERFORM public._rec(13, 'an unsupported provider is refused by the CHECK',
    r = '23514', r);

  -- Its own throwaway state, not S_A. When this gate is weakened the call
  -- SUCCEEDS, and succeeding means consuming -- so pointing it at S_A would
  -- make every later check fail as collateral and bury which boundary
  -- actually broke. The injection run found exactly that.
  INSERT INTO public.calendar_oauth_states (id, user_id, provider)
  VALUES (S_PROBE_AUTH, U_A, 'google');
  r := public._try('authenticated', U_A::text, format(
    'SELECT public.consume_calendar_oauth_state(%L)', S_PROBE_AUTH));
  PERFORM public._rec(14, 'authenticated cannot call the consume function',
    r = '42501', r);

  -- ── 3. `anon` ────────────────────────────────────────────────────────────

  r := public._try('anon', NULL, format(
    'INSERT INTO public.calendar_oauth_states (id, user_id, provider) VALUES (%L, %L, %L)',
    gen_random_uuid(), U_A, 'google'));
  PERFORM public._rec(15, 'anon cannot start a flow for anyone', r = '42501', r);

  r := public._try('anon', NULL, 'SELECT * FROM public.calendar_oauth_states');
  PERFORM public._rec(16, 'anon cannot read states', r = '42501', r);

  INSERT INTO public.calendar_oauth_states (id, user_id, provider)
  VALUES (S_PROBE_ANON, U_A, 'google');
  r := public._try('anon', NULL, format(
    'SELECT public.consume_calendar_oauth_state(%L)', S_PROBE_ANON));
  PERFORM public._rec(17, 'anon cannot call the consume function', r = '42501', r);

  -- ── 4. the callback's half, as `service_role` ────────────────────────────

  SET LOCAL ROLE service_role;
  SELECT c.state_user_id, c.state_provider INTO got_user, got_provider
    FROM public.consume_calendar_oauth_state(S_A) c;
  RESET ROLE;

  PERFORM public._rec(18, 'the callback learns WHO started the flow from the row',
    got_user = U_A, format('got %s, want %s', got_user, U_A));
  PERFORM public._rec(19, 'the callback learns WHICH provider from the row',
    got_provider = 'google', format('got %s', got_provider));

  -- Single use. This is the replay an attacker who intercepted the redirect
  -- would attempt.
  SET LOCAL ROLE service_role;
  SELECT count(*)::int INTO rowcount FROM public.consume_calendar_oauth_state(S_A);
  RESET ROLE;
  PERFORM public._rec(20, 'a consumed state cannot be used a second time',
    rowcount = 0, format('rows=%s', rowcount));

  -- An id that was never issued.
  SET LOCAL ROLE service_role;
  SELECT count(*)::int INTO rowcount
    FROM public.consume_calendar_oauth_state(gen_random_uuid());
  RESET ROLE;
  PERFORM public._rec(21, 'an unknown state yields nothing', rowcount = 0,
    format('rows=%s', rowcount));

  -- Expiry. Inserted as the superuser so the policy's lifetime bound is not
  -- in the way; what is under test here is the function's clock check, which
  -- reads the DATABASE clock and not a caller's.
  INSERT INTO public.calendar_oauth_states (id, user_id, provider, created_at, expires_at)
  VALUES (S_OLD, U_A, 'microsoft', now() - interval '2 hours', now() - interval '1 hour');

  SET LOCAL ROLE service_role;
  SELECT count(*)::int INTO rowcount FROM public.consume_calendar_oauth_state(S_OLD);
  RESET ROLE;
  PERFORM public._rec(22, 'an expired state yields nothing', rowcount = 0,
    format('rows=%s', rowcount));

  PERFORM public._rec(23, 'an expired state is left unconsumed, not marked used',
    (SELECT consumed_at IS NULL FROM public.calendar_oauth_states WHERE id = S_OLD),
    'consumed_at');

  -- Housekeeping: nothing schedules this table, so the consume function
  -- prunes rows that expired more than a day ago.
  INSERT INTO public.calendar_oauth_states (id, user_id, provider, created_at, expires_at)
  VALUES (S_ANCIENT, U_A, 'google', now() - interval '40 days', now() - interval '39 days');

  SET LOCAL ROLE service_role;
  PERFORM public.consume_calendar_oauth_state(gen_random_uuid());
  RESET ROLE;

  PERFORM public._rec(24, 'a long-expired state is pruned',
    NOT EXISTS (SELECT 1 FROM public.calendar_oauth_states WHERE id = S_ANCIENT),
    'prune');
  PERFORM public._rec(25, 'the prune leaves a merely-expired state alone',
    EXISTS (SELECT 1 FROM public.calendar_oauth_states WHERE id = S_OLD),
    'prune window');

  -- Cascade: deleting the user takes their pending states with them.
  DELETE FROM auth.users WHERE id = U_A;
  PERFORM public._rec(26, 'states are removed when the user is deleted',
    NOT EXISTS (SELECT 1 FROM public.calendar_oauth_states WHERE user_id = U_A),
    'fk cascade');
END $suite$;

\echo ''
\echo '--- calendar_oauth_states authorization suite ---'
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, name,
       CASE WHEN ok THEN '' ELSE coalesce(detail, '') END AS detail
FROM _res ORDER BY n;

DO $gate$
DECLARE f int; t int;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO f, t FROM _res;
  IF t = 0 THEN
    RAISE EXCEPTION 'calendar_oauth_states suite asserted NOTHING';
  END IF;
  IF f > 0 THEN
    RAISE EXCEPTION 'calendar_oauth_states suite: % of % check(s) FAILED', f, t;
  END IF;
  RAISE NOTICE 'calendar_oauth_states suite: all % checks passed', t;
END $gate$;

ROLLBACK;
