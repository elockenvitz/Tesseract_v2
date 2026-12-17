-- ===========================================================================
-- The Ops console's client portfolio read path
-- ===========================================================================
--
-- What this covers: the platform operator's client detail page showed
-- "Portfolios 0" for a client organization that holds an active portfolio.
-- The page read `portfolios` directly, so the operator's OWN RLS filtered it,
-- and the SELECT policy on that table has no is_platform_admin() disjunct.
-- The symptom is the dangerous kind: correct when you inspect your own firm,
-- blank when you inspect a client's, and silent either way.
--
-- The correction is a frontend one -- call ops_client_portfolios, which was
-- already deployed to staging AND production -- so there is no migration
-- under test. What needs proving is the authorization surface the frontend
-- now depends on. Four questions, which are the four the founder asked for:
--
--   1. Is the platform operator actually authorized by the RPC?       (3, 4)
--   2. Is an ordinary user actually denied?                           (6, 7)
--   3. Does it target the right organization?                        (4, 10)
--   4. Are the results accurate against NONEMPTY client data?            (4)
--
-- and one the founder also asked for, which is easy to forget because it is
-- about what must KEEP working:
--
--   5. Is ordinary same-org portfolio access unaffected?              (8, 9)
--
-- Every check runs as the ACTUAL role a browser uses, `authenticated` with
-- forged request.jwt.claims, on a disposable PostgreSQL 17 cluster seeded by
-- 00-harness.sql, 11-holdings-write-fixture.sql and
-- 16-ops-client-read-path-fixture.sql.
--
-- Run it with:  npm run test:ops-client-read-path
--
-- ── Why check 2 exists ────────────────────────────────────────────────────
--
-- Check 2 asserts the operator's DIRECT read returns nothing. It is the
-- defect itself, asserted as present. Without it, checks 3 and 4 cannot
-- distinguish "the RPC fixes a real confinement" from "the direct read would
-- have worked too and the RPC is decoration". Check 10 is its twin from the
-- other side: the same operator CAN read their own organization directly, so
-- check 2 is not a fixture that simply contains no readable rows.

BEGIN;

CREATE TABLE _res (n int, name text, pass boolean, detail text);

CREATE FUNCTION public._rec(p_n int, p_name text, p_pass boolean, p_detail text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _res VALUES (p_n, p_name, coalesce(p_pass, false), p_detail);
END $$;

-- Runs p_sql as p_role with p_sub's claims and returns 'ok' or the SQLSTATE.
CREATE FUNCTION public._try(p_role text, p_sub uuid, p_sql text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE res text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_sub IS NULL THEN '{}' ELSE json_build_object('sub', p_sub)::text END, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    EXECUTE p_sql;
    res := 'ok';
  EXCEPTION WHEN OTHERS THEN
    res := SQLSTATE;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN res;
END $$;

-- Same, but returns the error MESSAGE rather than the SQLSTATE. Both RAISEs in
-- ops_client_portfolios are plain EXCEPTIONs and therefore share SQLSTATE
-- P0001, so the SQLSTATE alone cannot tell "Platform admin required" from
-- "p_org_id is required" -- and a denial test that cannot name WHICH guard
-- fired is one refactor away from passing on the wrong one.
CREATE FUNCTION public._try_msg(p_role text, p_sub uuid, p_sql text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE res text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_sub IS NULL THEN '{}' ELSE json_build_object('sub', p_sub)::text END, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    EXECUTE p_sql;
    res := 'ok';
  EXCEPTION WHEN OTHERS THEN
    res := SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN res;
END $$;

-- Counts rows the given seat can actually see from the given statement.
CREATE FUNCTION public._count_as(p_role text, p_sub uuid, p_sql text)
RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_sub IS NULL THEN '{}' ELSE json_build_object('sub', p_sub)::text END, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    EXECUTE p_sql INTO n;
  EXCEPTION WHEN OTHERS THEN
    n := -1;  -- distinguishable from a legitimate 0
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN coalesce(n, -1);
END $$;

DO $suite$
DECLARE
  -- ORG_OPERATOR is the platform operator's own firm. ORG_CLIENT is the
  -- client organization they are inspecting -- Kestrel's shape: one active
  -- portfolio, no members of the operator's own.
  ORG_OPERATOR uuid := gen_random_uuid();
  ORG_CLIENT   uuid := gen_random_uuid();
  PF_OPERATOR  uuid := gen_random_uuid();
  PF_CLIENT    uuid := gen_random_uuid();
  PF_DISCARDED uuid := gen_random_uuid();
  U_OPERATOR uuid := gen_random_uuid();  -- platform admin, member of ORG_OPERATOR
  U_CLIENT   uuid := gen_random_uuid();  -- ordinary member of ORG_CLIENT
  n int;
  st text;
  msg text;
  got text;
BEGIN
  INSERT INTO auth.users (id) VALUES (U_OPERATOR), (U_CLIENT);
  INSERT INTO public.organizations (id, name, slug) VALUES
    (ORG_OPERATOR, 'Operator Platform Co', 'operator-platform-co'),
    (ORG_CLIENT,   'Kestrel Asset Management', 'kestrel-asset-management');

  UPDATE public.users SET current_organization_id = ORG_OPERATOR WHERE id = U_OPERATOR;
  UPDATE public.users SET current_organization_id = ORG_CLIENT   WHERE id = U_CLIENT;

  INSERT INTO public.organization_memberships (organization_id, user_id, status) VALUES
    (ORG_OPERATOR, U_OPERATOR, 'active'),
    (ORG_CLIENT,   U_CLIENT,   'active');

  -- The operator is a platform admin. This is the authority the RPC consults,
  -- and it lives in a table no client can write.
  INSERT INTO public.platform_admins (user_id) VALUES (U_OPERATOR);

  -- NONEMPTY client data, which is the condition the founder set: the client
  -- organization holds a real active portfolio. A denial suite run against an
  -- empty client org proves nothing, because every count is 0 either way.
  INSERT INTO public.portfolios (id, name, organization_id, status, is_active) VALUES
    (PF_CLIENT,    'Kestrel Opportunities', ORG_CLIENT,   'active', true),
    (PF_OPERATOR,  'Operator House Fund',   ORG_OPERATOR, 'active', true),
    -- A discarded portfolio in the client org. The RPC has no status filter,
    -- so it returns this too; check 11 pins that rather than leaving it to be
    -- discovered by an operator wondering why a count is 2.
    (PF_DISCARDED, 'Kestrel Wound Down',    ORG_CLIENT,   'discarded', false);

  -- ── 1. the fixture is faithful ──────────────────────────────────────────
  SELECT count(*) INTO n FROM pg_policy
   WHERE polrelid = 'public.portfolios'::regclass AND polcmd::text = 'r';
  PERFORM public._rec(1,
    'portfolios has exactly ONE permissive SELECT policy, as production does',
    n = 1, format('found %s', n));

  -- ── 2. THE DEFECT, asserted as present ──────────────────────────────────
  n := public._count_as('authenticated', U_OPERATOR,
    format('SELECT count(*) FROM public.portfolios WHERE organization_id = %L', ORG_CLIENT));
  PERFORM public._rec(2,
    'DEFECT CONFIRMED: the operator''s DIRECT read of the client org returns 0 rows',
    n = 0, format('rows=%s (the client org holds 2)', n));

  -- ── 3-4. the operator IS authorized, and gets the right org's data ──────
  st := public._try('authenticated', U_OPERATOR,
    format('SELECT count(*) FROM public.ops_client_portfolios(%L)', ORG_CLIENT));
  PERFORM public._rec(3,
    'the platform operator CAN execute ops_client_portfolios',
    st = 'ok', format('status=%s', st));

  n := public._count_as('authenticated', U_OPERATOR,
    format('SELECT count(*) FROM public.ops_client_portfolios(%L) WHERE name = %L',
           ORG_CLIENT, 'Kestrel Opportunities'));
  PERFORM public._rec(4,
    'the RPC returns the client org''s ACTUAL portfolio, by name',
    n = 1, format('matched %s', n));

  -- ── 5. and does not leak the operator's own org into the result ─────────
  n := public._count_as('authenticated', U_OPERATOR,
    format('SELECT count(*) FROM public.ops_client_portfolios(%L) WHERE name = %L',
           ORG_CLIENT, 'Operator House Fund'));
  PERFORM public._rec(5,
    'the RPC targets ONLY the requested org -- the operator''s own fund is absent',
    n = 0, format('leaked %s', n));

  -- ── 6-7. an ordinary user is DENIED, by the right guard ─────────────────
  --
  -- Note the org chosen: U_CLIENT asks about their OWN organization. If the
  -- denial only held for a foreign org it would be RLS doing the work, not the
  -- RPC's authorization check, and the operator-only property would be untested.
  msg := public._try_msg('authenticated', U_CLIENT,
    format('SELECT count(*) FROM public.ops_client_portfolios(%L)', ORG_CLIENT));
  PERFORM public._rec(6,
    'an ordinary member is DENIED the ops RPC even for their OWN org',
    msg = 'Platform admin required', format('message=%s', msg));

  msg := public._try_msg('authenticated', U_CLIENT,
    format('SELECT count(*) FROM public.ops_client_portfolios(%L)', ORG_OPERATOR));
  PERFORM public._rec(7,
    'an ordinary member is DENIED the ops RPC for a foreign org, by the SAME guard',
    msg = 'Platform admin required', format('message=%s', msg));

  -- ── 8-9. ordinary access is UNAFFECTED ──────────────────────────────────
  --
  -- The pair that stops this from being a denial-only suite. If the
  -- correction had been "add is_platform_admin() to the policy" or "revoke
  -- the grant", one of these would catch the collateral damage.
  n := public._count_as('authenticated', U_CLIENT,
    format('SELECT count(*) FROM public.portfolios WHERE organization_id = %L', ORG_CLIENT));
  PERFORM public._rec(8,
    'an ordinary member CAN still read their own org''s active portfolio directly',
    n = 1, format('rows=%s (1 active, 1 discarded and hidden)', n));

  n := public._count_as('authenticated', U_CLIENT,
    format('SELECT count(*) FROM public.portfolios WHERE organization_id = %L', ORG_OPERATOR));
  PERFORM public._rec(9,
    'an ordinary member still CANNOT read a foreign org''s portfolios directly',
    n = 0, format('rows=%s', n));

  -- ── 10. the operator's own org still reads directly ─────────────────────
  n := public._count_as('authenticated', U_OPERATOR,
    format('SELECT count(*) FROM public.portfolios WHERE organization_id = %L', ORG_OPERATOR));
  PERFORM public._rec(10,
    'the operator CAN read their OWN org directly -- so check 2 is confinement, not an empty fixture',
    n = 1, format('rows=%s', n));

  -- ── 11. the RPC ignores status, and that is now documented ──────────────
  n := public._count_as('authenticated', U_OPERATOR,
    format('SELECT count(*) FROM public.ops_client_portfolios(%L)', ORG_CLIENT));
  PERFORM public._rec(11,
    'the RPC returns BOTH client portfolios including the discarded one (no status filter)',
    n = 2, format('rows=%s', n));

  -- ── 12. the NULL guard ──────────────────────────────────────────────────
  msg := public._try_msg('authenticated', U_OPERATOR,
    'SELECT count(*) FROM public.ops_client_portfolios(NULL)');
  PERFORM public._rec(12,
    'a NULL org is rejected by its own named guard, not treated as "all orgs"',
    msg = 'p_org_id is required', format('message=%s', msg));

  -- ── 13. anon cannot execute it at all ───────────────────────────────────
  SELECT has_function_privilege('anon', 'public.ops_client_portfolios(uuid)', 'EXECUTE')::text
    INTO got;
  PERFORM public._rec(13,
    'anon holds NO execute privilege on the ops RPC',
    got = 'false', format('anon_execute=%s', got));

  SELECT has_function_privilege('authenticated', 'public.ops_client_portfolios(uuid)', 'EXECUTE')::text
    INTO got;
  PERFORM public._rec(14,
    'authenticated DOES hold execute -- so check 13 is a revoke, not a missing function',
    got = 'true', format('authenticated_execute=%s', got));
END $suite$;

-- ── report ────────────────────────────────────────────────────────────────
DO $report$
DECLARE r record; failed int;
BEGIN
  FOR r IN SELECT * FROM _res ORDER BY n LOOP
    RAISE NOTICE '%  %. %  %',
      CASE WHEN r.pass THEN 'PASS' ELSE 'FAIL' END, r.n, r.name,
      coalesce('-- ' || r.detail, '');
  END LOOP;
  SELECT count(*) INTO failed FROM _res WHERE NOT pass;
  RAISE NOTICE '';
  RAISE NOTICE '% of % checks passed', (SELECT count(*) FROM _res WHERE pass), (SELECT count(*) FROM _res);
  IF failed > 0 THEN
    RAISE EXCEPTION 'OPS CLIENT READ PATH SUITE FAILED: % of % checks',
      failed, (SELECT count(*) FROM _res);
  END IF;
END $report$;

ROLLBACK;
