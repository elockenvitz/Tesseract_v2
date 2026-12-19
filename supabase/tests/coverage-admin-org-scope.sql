-- ===========================================================================
-- coverage_admin — the tenant-scope suite
-- ===========================================================================
--
-- What this covers: three policies decided access from `coverage_admin`
-- alone, with no organization predicate, so the flag carried authority
-- across organization boundaries that it was never scoped to carry. The
-- migration adds that predicate; this suite is what proves it.
--
-- Impact detail is kept out of the repository deliberately; see the tracking
-- note named in the migration.
--
-- Every check runs as the ACTUAL role a browser would use -- `anon`, and
-- `authenticated` with forged request.jwt.claims -- against the real
-- migration, on a disposable PostgreSQL 17 cluster seeded by
-- scripts/sql/isolated/00-harness.sql and
-- scripts/sql/isolated/10-coverage-admin-fixture.sql.
--
-- Run it with:  node scripts/test-coverage-admin-org-scope.mjs
--
-- That runner first proves the leak EXISTS against the unmigrated fixture, so
-- a pass here cannot mean "the fixture never leaked", and has an `--inject`
-- mode that weakens the migration and requires these checks to turn red.
--
-- Both halves are asserted, deliberately. A policy that denies everything
-- passes a denial-only suite, and this codebase has already shipped one of
-- those: see docs on the trade-delete paths. So every cross-org denial below
-- is paired with the same-org case still being ALLOWED.
--
-- Results are recorded into a table rather than raised, so one failure does
-- not hide the others. The whole thing runs in a transaction that is rolled
-- back, so even pointed at a real database it leaves nothing.
-- ===========================================================================

BEGIN;

CREATE TABLE _res (
  n      int PRIMARY KEY,
  name   text NOT NULL,
  ok     boolean NOT NULL,
  detail text
);

-- NULL is a failure, not "inconclusive". A comparison against a row that is
-- not there evaluates to NULL, and inserting that into a NOT NULL column
-- would abort the suite instead of reporting which boundary broke.
CREATE FUNCTION public._rec(p_n int, p_name text, p_ok boolean, p_detail text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _res VALUES (p_n, p_name, coalesce(p_ok, false),
    CASE WHEN p_ok IS NULL
         THEN '(assertion evaluated to NULL) ' || coalesce(p_detail, '')
         ELSE p_detail END);
END $$;

-- Run one statement as one role; report what happened instead of aborting.
-- The role switch is inside the function and before the inner block so a
-- failing statement's subtransaction rollback cannot leave the suite running
-- as the wrong role.
CREATE FUNCTION public._try(p_role text, p_sub text, p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE res text;
BEGIN
  -- '{}' and not '' for the anonymous case. The harness's auth.uid() is
  --   nullif(current_setting('request.jwt.claims', true)::json ->> 'sub', '')::uuid
  -- and '' is not valid JSON, so an empty string makes auth.uid() RAISE
  -- rather than return NULL. Every anon assertion would then read as an error
  -- instead of a denial -- which looks like a pass in a suite that only
  -- watches for exceptions, and that is the wrong reason to be green. An
  -- anonymous Supabase request carries claims with no `sub`, which is exactly
  -- what '{}' models.
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_sub IS NULL THEN '{}' ELSE json_build_object('sub', p_sub)::text END,
    true);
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

-- How many rows can this role actually SEE. Separate from _try because a
-- denial here is zero rows, not an error: RLS filters, it does not raise.
-- That distinction is the whole point -- a test that only looks for an
-- exception would call a silent cross-tenant read a pass.
CREATE FUNCTION public._visible(p_role text, p_sub text, p_sql text) RETURNS int
LANGUAGE plpgsql AS $$
DECLARE c int;
BEGIN
  -- See _try for why '{}' rather than ''.
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_sub IS NULL THEN '{}' ELSE json_build_object('sub', p_sub)::text END,
    true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    EXECUTE p_sql INTO c;
  EXCEPTION WHEN OTHERS THEN
    -- -1, never 0. A statement that ERRORED did not see zero rows; it failed
    -- to ask. Collapsing the two would let a broken assertion read as a
    -- successful denial, which is the defect this whole file is about.
    c := -1;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN c;
END $$;

DO $suite$
DECLARE
  ORG_X     uuid := gen_random_uuid();   -- the coverage admin's organization
  ORG_Y     uuid := gen_random_uuid();   -- a different tenant entirely
  U_ADMIN   uuid := gen_random_uuid();   -- coverage_admin, member of ORG_X
  U_X       uuid := gen_random_uuid();   -- plain member of ORG_X
  U_Y       uuid := gen_random_uuid();   -- plain member of ORG_Y
  U_GONE    uuid := gen_random_uuid();   -- removed member of ORG_X
  REQ_X     uuid := gen_random_uuid();
  REQ_Y     uuid := gen_random_uuid();
  REQ_GONE  uuid := gen_random_uuid();
  r text;
  c int;
BEGIN
  INSERT INTO auth.users (id) VALUES (U_ADMIN), (U_X), (U_Y), (U_GONE);
  INSERT INTO public.organizations (id, name, slug)
    VALUES (ORG_X, 'Org X', 'org-x'), (ORG_Y, 'Org Y', 'org-y');

  UPDATE public.users SET coverage_admin = true,  current_organization_id = ORG_X WHERE id = U_ADMIN;
  UPDATE public.users SET coverage_admin = false, current_organization_id = ORG_X WHERE id = U_X;
  UPDATE public.users SET coverage_admin = false, current_organization_id = ORG_Y WHERE id = U_Y;
  UPDATE public.users SET coverage_admin = false, current_organization_id = ORG_X WHERE id = U_GONE;

  INSERT INTO public.organization_memberships (organization_id, user_id, status, is_org_admin) VALUES
    (ORG_X, U_ADMIN, 'active',  true),
    (ORG_X, U_X,     'active',  false),
    (ORG_Y, U_Y,     'active',  false),
    (ORG_X, U_GONE,  'removed', false);

  INSERT INTO public.team_access_requests (id, user_id, request_type, target_id, status) VALUES
    (REQ_X,    U_X,    'team',  gen_random_uuid(), 'pending'),
    (REQ_Y,    U_Y,    'team',  gen_random_uuid(), 'pending'),
    (REQ_GONE, U_GONE, 'team',  gen_random_uuid(), 'pending');

  INSERT INTO public.user_profile_extended (user_id, title) VALUES
    (U_X, 'Analyst, Org X'),
    (U_Y, 'Analyst, Org Y');

  -- ── 1. the helper's own posture ─────────────────────────────────────────

  PERFORM public._rec(1, 'is_coverage_admin_for_user exists',
    EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname = 'is_coverage_admin_for_user'),
    'pg_proc');

  PERFORM public._rec(2, 'the helper is SECURITY DEFINER, so the policy does not read memberships under the caller''s RLS',
    (SELECT p.prosecdef FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'is_coverage_admin_for_user'),
    'prosecdef');

  PERFORM public._rec(3, 'anon CANNOT execute the helper, so it adds no anon-callable definer function',
    NOT has_function_privilege('anon', 'public.is_coverage_admin_for_user(uuid)', 'EXECUTE'),
    'anon EXECUTE');

  PERFORM public._rec(4, 'authenticated CAN execute it, because the policies are evaluated as that role',
    has_function_privilege('authenticated', 'public.is_coverage_admin_for_user(uuid)', 'EXECUTE'),
    'authenticated EXECUTE');

  -- ── 2. the old unscoped policies are GONE, not merely shadowed ──────────
  --
  -- RLS policies are OR-ed together. Leaving the unscoped policy in place
  -- beside a scoped one would grant the union, which is the unscoped set --
  -- so adding a good policy without removing the bad one changes nothing at
  -- all. This is the single most important structural check here.

  PERFORM public._rec(5, 'the unscoped "Admins can view all access requests" policy no longer exists',
    NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                AND tablename = 'team_access_requests'
                AND policyname = 'Admins can view all access requests'),
    'pg_policies');

  PERFORM public._rec(6, 'the unscoped "Admins can update access requests" policy no longer exists',
    NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                AND tablename = 'team_access_requests'
                AND policyname = 'Admins can update access requests'),
    'pg_policies');

  PERFORM public._rec(7, 'no policy on either table still carries a bare coverage_admin EXISTS with no organization predicate',
    NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename IN ('team_access_requests', 'user_profile_extended')
        AND coalesce(qual, '') LIKE '%coverage_admin%'
        AND coalesce(qual, '') NOT LIKE '%is_coverage_admin_for_user%'
    ),
    'qual scan');

  -- ── 3. the LEGITIMATE case still works ──────────────────────────────────
  --
  -- First, because a suite that only proves denial passes when the feature is
  -- broken, and a coverage admin who can no longer administer their own
  -- organization is a broken feature, not a secure one.

  c := public._visible('authenticated', U_ADMIN::text,
    format('SELECT count(*)::int FROM public.team_access_requests WHERE id = %L', REQ_X));
  PERFORM public._rec(10, 'the coverage admin CAN still see a request from their own organization',
    c = 1, format('saw %s rows, expected 1', c));

  c := public._visible('authenticated', U_ADMIN::text,
    format('SELECT count(*)::int FROM public.user_profile_extended WHERE user_id = %L', U_X));
  PERFORM public._rec(11, 'the coverage admin CAN still see an extended profile from their own organization',
    c = 1, format('saw %s rows, expected 1', c));

  r := public._try('authenticated', U_ADMIN::text,
    format('UPDATE public.team_access_requests SET status = ''approved'' WHERE id = %L', REQ_X));
  PERFORM public._rec(12, 'the coverage admin CAN still approve a request from their own organization',
    r = 'ok' AND (SELECT status FROM public.team_access_requests WHERE id = REQ_X) = 'approved',
    format('_try said %s, status is %s', r,
           (SELECT status FROM public.team_access_requests WHERE id = REQ_X)));

  -- ── 4. the CROSS-ORGANIZATION case is denied ────────────────────────────

  c := public._visible('authenticated', U_ADMIN::text,
    format('SELECT count(*)::int FROM public.team_access_requests WHERE id = %L', REQ_Y));
  PERFORM public._rec(20, 'the coverage admin CANNOT see another organization''s access request',
    c = 0, format('saw %s rows, expected 0', c));

  c := public._visible('authenticated', U_ADMIN::text,
    format('SELECT count(*)::int FROM public.user_profile_extended WHERE user_id = %L', U_Y));
  PERFORM public._rec(21, 'the coverage admin CANNOT see another organization''s extended profile',
    c = 0, format('saw %s rows, expected 0', c));

  -- The worst of the three findings: a cross-tenant WRITE to an
  -- access-control record. RLS makes this a silent no-op rather than an
  -- error, so the assertion is on the row's value, not on an exception.
  r := public._try('authenticated', U_ADMIN::text,
    format('UPDATE public.team_access_requests SET status = ''approved'' WHERE id = %L', REQ_Y));
  PERFORM public._rec(22, 'the coverage admin CANNOT approve another organization''s access request',
    (SELECT status FROM public.team_access_requests WHERE id = REQ_Y) = 'pending',
    format('_try said %s, status is now %s', r,
           (SELECT status FROM public.team_access_requests WHERE id = REQ_Y)));

  -- And cannot reach it by re-pointing a row they DO administer at a user
  -- they do not.
  --
  -- The property is real; its CAUSE is not established. Weakening the UPDATE
  -- policy's WITH CHECK to `true` does not make this check fail, so the
  -- clause is not what refuses the re-point. See the note in
  -- scripts/test-coverage-admin-org-scope.mjs on the injection that was
  -- removed for exactly that reason.
  r := public._try('authenticated', U_ADMIN::text,
    format('UPDATE public.team_access_requests SET user_id = %L WHERE id = %L', U_Y, REQ_X));
  PERFORM public._rec(23, 'the coverage admin CANNOT re-point a request at a user outside their organizations',
    (SELECT user_id FROM public.team_access_requests WHERE id = REQ_X) = U_X,
    format('_try said %s, user_id is now %s', r,
           (SELECT user_id FROM public.team_access_requests WHERE id = REQ_X)));

  -- ── 5. membership status is honoured on BOTH sides ──────────────────────

  c := public._visible('authenticated', U_ADMIN::text,
    format('SELECT count(*)::int FROM public.team_access_requests WHERE id = %L', REQ_GONE));
  PERFORM public._rec(30, 'a REMOVED member''s request is not visible, so the predicate checks the subject''s status',
    c = 0, format('saw %s rows, expected 0', c));

  UPDATE public.organization_memberships SET status = 'removed'
    WHERE user_id = U_ADMIN AND organization_id = ORG_X;
  c := public._visible('authenticated', U_ADMIN::text,
    format('SELECT count(*)::int FROM public.team_access_requests WHERE id = %L', REQ_X));
  PERFORM public._rec(31, 'a coverage admin REMOVED from the organization loses the read, so the predicate checks the caller''s status too',
    c = 0, format('saw %s rows, expected 0', c));
  UPDATE public.organization_memberships SET status = 'active'
    WHERE user_id = U_ADMIN AND organization_id = ORG_X;

  UPDATE public.organization_memberships SET expires_at = now() - interval '1 day'
    WHERE user_id = U_ADMIN AND organization_id = ORG_X;
  c := public._visible('authenticated', U_ADMIN::text,
    format('SELECT count(*)::int FROM public.team_access_requests WHERE id = %L', REQ_X));
  PERFORM public._rec(32, 'an EXPIRED membership loses the read as well',
    c = 0, format('saw %s rows, expected 0', c));
  UPDATE public.organization_memberships SET expires_at = NULL
    WHERE user_id = U_ADMIN AND organization_id = ORG_X;

  -- ── 6. nobody else gains anything ───────────────────────────────────────

  c := public._visible('authenticated', U_X::text,
    'SELECT count(*)::int FROM public.team_access_requests');
  PERFORM public._rec(40, 'a plain member still sees ONLY their own request',
    c = 1, format('saw %s rows, expected 1', c));

  c := public._visible('authenticated', U_Y::text,
    format('SELECT count(*)::int FROM public.team_access_requests WHERE id = %L', REQ_X));
  PERFORM public._rec(41, 'a member of the OTHER organization sees nothing of this one',
    c = 0, format('saw %s rows, expected 0', c));

  -- anon is refused at the PRIVILEGE layer, which the migration arranges by
  -- revoking the SELECT grant it holds on production today.
  --
  -- -1 is the expected value here, and the distinction matters. Before the
  -- revoke, anon reached the policy, the policy called
  -- is_coverage_admin_for_user, anon could not execute it, and the query
  -- raised -- an error that a looser assertion would have read as a denial.
  -- With no grant, anon never reaches the policy at all. Both are denials;
  -- only one of them is a denial for the reason we intended.
  PERFORM public._rec(42, 'anon no longer holds SELECT on team_access_requests',
    NOT has_table_privilege('anon', 'public.team_access_requests', 'SELECT'),
    'has_table_privilege');

  PERFORM public._rec(43, 'anon no longer holds SELECT on user_profile_extended',
    NOT has_table_privilege('anon', 'public.user_profile_extended', 'SELECT'),
    'has_table_privilege');

  c := public._visible('anon', NULL,
    'SELECT count(*)::int FROM public.team_access_requests');
  PERFORM public._rec(45, 'an anonymous read of access requests is REFUSED, not merely empty',
    c = -1, format('got %s; -1 means refused, 0 would mean it was allowed to ask and saw nothing', c));

  c := public._visible('anon', NULL,
    'SELECT count(*)::int FROM public.user_profile_extended');
  PERFORM public._rec(46, 'an anonymous read of extended profiles is REFUSED, not merely empty',
    c = -1, format('got %s; -1 means refused', c));

  -- authenticated must keep its grant, or the revoke above has broken the
  -- feature for everybody rather than closed it for anon.
  PERFORM public._rec(47, 'authenticated KEEPS its SELECT grant on both tables',
    has_table_privilege('authenticated', 'public.team_access_requests', 'SELECT')
    AND has_table_privilege('authenticated', 'public.user_profile_extended', 'SELECT'),
    'has_table_privilege');

  -- A user with the flag but NO shared organization is the pure form of the
  -- original defect: on production this user could read everything.
  UPDATE public.organization_memberships SET status = 'removed' WHERE user_id = U_ADMIN;
  c := public._visible('authenticated', U_ADMIN::text,
    'SELECT count(*)::int FROM public.team_access_requests');
  PERFORM public._rec(44, 'coverage_admin with no active membership anywhere reads NOTHING',
    c = 0, format('saw %s rows, expected 0', c));
END $suite$;

\echo ''
\echo '--- coverage_admin tenant-scope suite ---'
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, name,
       CASE WHEN ok THEN '' ELSE coalesce(detail, '') END AS detail
FROM _res ORDER BY n;

DO $gate$
DECLARE f int; t int;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO f, t FROM _res;
  IF t = 0 THEN
    RAISE EXCEPTION 'coverage_admin suite asserted NOTHING';
  END IF;
  -- 25 is the exact number of PERFORM public._rec calls above. A short run
  -- means the DO block aborted part way through, which PostgreSQL would
  -- otherwise report as a clean pass over whatever was recorded before the
  -- abort -- a suite silently asserting half of itself.
  IF t < 25 THEN
    RAISE EXCEPTION 'coverage_admin suite ran only % of its 25 checks; a short run means the block aborted', t;
  END IF;
  IF f > 0 THEN
    RAISE EXCEPTION 'coverage_admin suite: % of % check(s) FAILED', f, t;
  END IF;
  RAISE NOTICE 'coverage_admin suite: all % checks passed', t;
END $gate$;

ROLLBACK;
