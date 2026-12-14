-- ===========================================================================
-- coverage_admin — ORGANIZATION-SCOPED authority
-- ===========================================================================
--
-- What this covers: 20261214000000 scoped three policies to "the caller and
-- the SUBJECT share an active organization". That is not authority over the
-- resource being requested. 20261214030000 resolves authority against the
-- organization that OWNS the target, from the canonical org-chart mechanism.
--
-- Every check runs as the ACTUAL role a browser uses -- `anon`, and
-- `authenticated` with forged request.jwt.claims -- against the real
-- migration, on a disposable PostgreSQL 17 cluster seeded by 00-harness.sql,
-- 10-coverage-admin-fixture.sql and 13-coverage-admin-org-scope-fixture.sql.
--
-- Run it with:  node scripts/test-coverage-admin-org-scoped-authority.mjs
--
-- That runner first proves the cross-organization visibility EXISTS against
-- the shipped rule, so a pass here cannot mean "the fixture never leaked",
-- and has an `--inject` mode requiring these checks to turn red.
--
-- BOTH HALVES ARE ASSERTED. A policy that denies everything passes a
-- denial-only suite, and this codebase has shipped one of those. After this
-- migration nobody holds authority until it is granted per organization, so
-- "everything is denied" is the EXPECTED production state on day one -- which
-- makes the allow-side cases load-bearing rather than decorative. Every
-- denial below is paired with the legitimate case still being ALLOWED.
--
-- Results go into a table rather than being raised, so one failure does not
-- hide the others. The whole thing runs in a transaction that is rolled back.
--
-- Fixture cast:
--   ADMIN     ...0001  coverage admin IN ORG A; also a member of ORG B
--   SUBJECT   ...0002  member of A and B
--   OUTSIDER  ...0003  member of C only
--   PLATFORM  ...0004  platform admin, member of nothing
--   EXPIRED   ...0005  live node grant in A, EXPIRED membership
--   MEMBER    ...0006  plain member of A; granted AND blocked in C
-- ===========================================================================

BEGIN;

CREATE TABLE _res (
  n      int PRIMARY KEY,
  name   text NOT NULL,
  ok     boolean NOT NULL,
  detail text
);

-- NULL is a failure, not "inconclusive".
CREATE FUNCTION public._rec(p_n int, p_name text, p_ok boolean, p_detail text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _res VALUES (p_n, p_name, coalesce(p_ok, false),
    CASE WHEN p_ok IS NULL
         THEN '(assertion evaluated to NULL) ' || coalesce(p_detail, '')
         ELSE p_detail END);
END $$;

CREATE FUNCTION public._try(p_role text, p_sub text, p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE res text;
BEGIN
  -- '{}' not '' for the anonymous case: '' is not valid JSON, so auth.uid()
  -- would RAISE and every anon assertion would read as an error rather than a
  -- denial -- green for the wrong reason.
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_sub IS NULL THEN '{}' ELSE json_build_object('sub', p_sub)::text END,
    true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    EXECUTE p_sql;
    res := 'ok';
  EXCEPTION WHEN OTHERS THEN
    -- SQLSTATE *and* the message. A bare SQLSTATE cost an hour: 42501 is both
    -- "insufficient privilege" and "new row violates row-level security
    -- policy", and knowing which one it was is the whole diagnosis.
    res := SQLSTATE || ': ' || SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN res;
END $$;

-- How many rows this role can SEE. Separate from _try because a denial here
-- is zero rows, not an error: RLS filters, it does not raise.
CREATE FUNCTION public._visible(p_role text, p_sub text, p_sql text) RETURNS int
LANGUAGE plpgsql AS $$
DECLARE c int;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_sub IS NULL THEN '{}' ELSE json_build_object('sub', p_sub)::text END,
    true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    EXECUTE 'SELECT count(*) FROM (' || p_sql || ') _q' INTO c;
  EXCEPTION WHEN OTHERS THEN
    c := -1;   -- an error is NOT zero rows; -1 makes the difference visible
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN c;
END $$;

DO $suite$
DECLARE
  ADMIN    constant text := '1111aaaa-0000-0000-0000-000000000001';
  SUBJECT  constant text := '1111aaaa-0000-0000-0000-000000000002';
  OUTSIDER constant text := '1111aaaa-0000-0000-0000-000000000003';
  PLATFORM constant text := '1111aaaa-0000-0000-0000-000000000004';
  EXPIRED  constant text := '1111aaaa-0000-0000-0000-000000000005';
  MEMBERU  constant text := '1111aaaa-0000-0000-0000-000000000006';
  ORG_A    constant text := 'aaaa0000-0000-0000-0000-00000000000a';
  ORG_B    constant text := 'aaaa0000-0000-0000-0000-00000000000b';
  ORG_C    constant text := 'aaaa0000-0000-0000-0000-00000000000c';
  R_A      constant text := 'ffff0000-0000-0000-0000-000000000001';
  R_B      constant text := 'ffff0000-0000-0000-0000-000000000002';
  R_C      constant text := 'ffff0000-0000-0000-0000-000000000003';
  R_DIV_A  constant text := 'ffff0000-0000-0000-0000-000000000004';
  R_DEP_B  constant text := 'ffff0000-0000-0000-0000-000000000005';
  R_ORPHAN constant text := 'ffff0000-0000-0000-0000-000000000006';
  R_UNKNOWN constant text := 'ffff0000-0000-0000-0000-000000000007';
  v int;
  pol text;
  s text;
BEGIN

-- ── 1-6  POSTURE ────────────────────────────────────────────────────────
PERFORM public._rec(1, 'is_coverage_admin_for_org exists and is SECURITY DEFINER',
  EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname='public' AND p.proname='is_coverage_admin_for_org'
            AND p.prosecdef), NULL);

PERFORM public._rec(2, 'team_access_request_owner_org exists and is SECURITY DEFINER',
  EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname='public' AND p.proname='team_access_request_owner_org'
            AND p.prosecdef), NULL);

-- anon must not be able to call either: a definer function taking a
-- caller-supplied id, callable by anon, is an existence oracle.
PERFORM public._rec(3, 'anon CANNOT execute is_coverage_admin_for_org',
  NOT has_function_privilege('anon', 'public.is_coverage_admin_for_org(uuid)', 'EXECUTE'), NULL);
PERFORM public._rec(4, 'anon CANNOT execute team_access_request_owner_org',
  NOT has_function_privilege('anon', 'public.team_access_request_owner_org(text,uuid)', 'EXECUTE'), NULL);
PERFORM public._rec(5, 'authenticated CAN execute is_coverage_admin_for_org',
  has_function_privilege('authenticated', 'public.is_coverage_admin_for_org(uuid)', 'EXECUTE'), NULL);

-- NO policy on either table may still consult the subject-shared-org rule.
-- Policies are OR-ed, so "none left" is the assertion, not "one exists".
SELECT count(*) INTO v FROM pg_policies
 WHERE schemaname='public'
   AND tablename IN ('team_access_requests','user_profile_extended')
   AND (coalesce(qual,'') LIKE '%is_coverage_admin_for_user%'
     OR coalesce(with_check,'') LIKE '%is_coverage_admin_for_user%');
PERFORM public._rec(6, 'NO policy still uses the subject-shared-org rule',
  v = 0, 'policies still using it: ' || v);

-- ── 10-15  THE RESOURCE-OWNER RESOLVER ──────────────────────────────────
PERFORM public._rec(10, 'resolver: a portfolio target resolves to its owning org',
  public.team_access_request_owner_org('portfolio', 'eeee0000-0000-0000-0000-00000000000a') = ORG_A::uuid,
  NULL);
PERFORM public._rec(11, 'resolver: a DIVISION target resolves via org_chart_nodes',
  public.team_access_request_owner_org('division', 'cccc0000-0000-0000-0000-00000000000a') = ORG_A::uuid,
  NULL);
PERFORM public._rec(12, 'resolver: a DEPARTMENT target resolves via org_chart_nodes',
  public.team_access_request_owner_org('department', 'cccc0000-0000-0000-0000-00000000000b') = ORG_B::uuid,
  NULL);
PERFORM public._rec(13, 'resolver: a TEAM target resolves via org_chart_nodes',
  public.team_access_request_owner_org('team', 'cccc0000-0000-0000-0000-00000000000c') = ORG_C::uuid,
  NULL);
-- An orphan must be NULL, and NULL must not mean "any org".
PERFORM public._rec(14, 'resolver: an ORPHANED target resolves to NULL',
  public.team_access_request_owner_org('division', '00000000-dead-0000-0000-000000000000') IS NULL,
  NULL);
PERFORM public._rec(15, 'resolver: an UNKNOWN request_type resolves to NULL',
  public.team_access_request_owner_org('spaceship', 'eeee0000-0000-0000-0000-00000000000a') IS NULL,
  NULL);

-- ── 20-25  THE AUTHORITY PREDICATE ──────────────────────────────────────
-- Evaluated through _visible so auth.uid() is the forged subject, not the
-- suite's own session.
v := public._visible('authenticated', ADMIN,
  format('SELECT 1 WHERE public.is_coverage_admin_for_org(%L)', ORG_A));
PERFORM public._rec(20, 'ALLOWED: the admin holds authority in org A, where granted',
  v = 1, 'rows=' || v);

v := public._visible('authenticated', ADMIN,
  format('SELECT 1 WHERE public.is_coverage_admin_for_org(%L)', ORG_B));
PERFORM public._rec(21, 'DENIED: the admin is a MEMBER of org B but holds no authority there',
  v = 0, 'rows=' || v);

v := public._visible('authenticated', ADMIN,
  format('SELECT 1 WHERE public.is_coverage_admin_for_org(%L)', ORG_C));
PERFORM public._rec(22, 'DENIED: the admin is not a member of org C at all',
  v = 0, 'rows=' || v);

-- Authority must not outlive the membership.
v := public._visible('authenticated', EXPIRED,
  format('SELECT 1 WHERE public.is_coverage_admin_for_org(%L)', ORG_A));
PERFORM public._rec(23, 'DENIED: a live node grant with an EXPIRED membership',
  v = 0, 'rows=' || v);

-- Blocked must beat granted.
v := public._visible('authenticated', MEMBERU,
  format('SELECT 1 WHERE public.is_coverage_admin_for_org(%L)', ORG_C));
PERFORM public._rec(24, 'DENIED: granted AND coverage_admin_blocked -- blocked wins',
  v = 0, 'rows=' || v);

-- NULL org is never authority.
v := public._visible('authenticated', ADMIN,
  'SELECT 1 WHERE public.is_coverage_admin_for_org(NULL)');
PERFORM public._rec(25, 'DENIED: a NULL organization is never authority',
  v = 0, 'rows=' || v);

-- ── 30-37  team_access_requests SELECT ──────────────────────────────────
v := public._visible('authenticated', ADMIN,
  format('SELECT 1 FROM public.team_access_requests WHERE id=%L', R_A));
PERFORM public._rec(30, 'ALLOWED: admin sees a request for a resource in org A',
  v = 1, 'rows=' || v);

-- THE CASE THIS MIGRATION EXISTS FOR. The admin shares org B with this
-- subject, so the shipped rule showed it. They administer nothing in B.
v := public._visible('authenticated', ADMIN,
  format('SELECT 1 FROM public.team_access_requests WHERE id=%L', R_B));
PERFORM public._rec(31, 'DENIED: a request for a resource in org B, where the admin has no authority',
  v = 0, 'rows=' || v);

v := public._visible('authenticated', ADMIN,
  format('SELECT 1 FROM public.team_access_requests WHERE id=%L', R_C));
PERFORM public._rec(32, 'DENIED: a request for a resource in org C',
  v = 0, 'rows=' || v);

v := public._visible('authenticated', ADMIN,
  format('SELECT 1 FROM public.team_access_requests WHERE id=%L', R_DIV_A));
PERFORM public._rec(33, 'ALLOWED: a DIVISION request resolved through the org chart to org A',
  v = 1, 'rows=' || v);

v := public._visible('authenticated', ADMIN,
  format('SELECT 1 FROM public.team_access_requests WHERE id=%L', R_DEP_B));
PERFORM public._rec(34, 'DENIED: a DEPARTMENT request resolving to org B',
  v = 0, 'rows=' || v);

-- Orphan: not actionable by any coverage admin, and NOT deleted.
v := public._visible('authenticated', ADMIN,
  format('SELECT 1 FROM public.team_access_requests WHERE id=%L', R_ORPHAN));
PERFORM public._rec(35, 'DENIED: an ORPHANED target is invisible to the coverage admin',
  v = 0, 'rows=' || v);

v := public._visible('authenticated', ADMIN,
  format('SELECT 1 FROM public.team_access_requests WHERE id=%L', R_UNKNOWN));
PERFORM public._rec(36, 'DENIED: an UNKNOWN request_type is invisible to the coverage admin',
  v = 0, 'rows=' || v);

-- The subject still sees their own request, orphan or not: PRESERVED, not
-- hidden from everyone. Without this the records would be unauditable.
v := public._visible('authenticated', SUBJECT,
  format('SELECT 1 FROM public.team_access_requests WHERE id=%L', R_ORPHAN));
PERFORM public._rec(37, 'ALLOWED: the requester still sees their own orphaned request',
  v = 1, 'rows=' || v);

-- ── 40-43  THE RESTRICTED REMEDIATION PATH ──────────────────────────────
v := public._visible('authenticated', PLATFORM,
  format('SELECT 1 FROM public.team_access_requests WHERE id=%L', R_ORPHAN));
PERFORM public._rec(40, 'ALLOWED: a platform admin sees the orphaned request, to remediate it',
  v = 1, 'rows=' || v);

-- The remediation path is for UNRESOLVED targets only. A platform admin must
-- not thereby acquire a view of every organization's resolvable requests.
v := public._visible('authenticated', PLATFORM,
  format('SELECT 1 FROM public.team_access_requests WHERE id=%L', R_A));
PERFORM public._rec(41, 'DENIED: the platform path does NOT extend to resolvable requests',
  v = 0, 'rows=' || v);

s := public._try('authenticated', PLATFORM,
  format('UPDATE public.team_access_requests SET status=''closed'' WHERE id=%L', R_ORPHAN));
v := (SELECT count(*) FROM public.team_access_requests
       WHERE id = R_ORPHAN::uuid AND status = 'closed');
PERFORM public._rec(42, 'ALLOWED: a platform admin can close an orphaned request',
  s = 'ok' AND v = 1, 'sqlstate=' || s || ' closed=' || v);
UPDATE public.team_access_requests SET status='pending' WHERE id = R_ORPHAN::uuid;

v := public._visible('authenticated', OUTSIDER,
  format('SELECT 1 FROM public.team_access_requests WHERE id=%L', R_ORPHAN));
PERFORM public._rec(43, 'DENIED: an ordinary user does not see someone else''s orphaned request',
  v = 0, 'rows=' || v);

-- ── 50-53  UPDATE, AND PRIVILEGE ESCALATION ─────────────────────────────
s := public._try('authenticated', ADMIN,
  format('UPDATE public.team_access_requests SET status=''approved'' WHERE id=%L', R_A));
v := (SELECT count(*) FROM public.team_access_requests
       WHERE id = R_A::uuid AND status = 'approved');
PERFORM public._rec(50, 'ALLOWED: admin actions a request in the org they administer',
  s = 'ok' AND v = 1, 'sqlstate=' || s || ' approved=' || v);
UPDATE public.team_access_requests SET status='pending' WHERE id = R_A::uuid;

s := public._try('authenticated', ADMIN,
  format('UPDATE public.team_access_requests SET status=''approved'' WHERE id=%L', R_B));
v := (SELECT count(*) FROM public.team_access_requests
       WHERE id = R_B::uuid AND status = 'approved');
PERFORM public._rec(51, 'DENIED: admin cannot action a request in an org they do not administer',
  v = 0, 'sqlstate=' || s || ' approved=' || v);

-- ESCALATION BY RETARGETING. Take a request the admin legitimately controls
-- and point it at another organization's resource. USING passes on the OLD
-- row; only WITH CHECK sees the new values. Without it the admin would own a
-- row in an organization they have no authority over.
s := public._try('authenticated', ADMIN,
  format('UPDATE public.team_access_requests SET target_id=%L WHERE id=%L',
         'eeee0000-0000-0000-0000-00000000000b', R_A));
v := (SELECT count(*) FROM public.team_access_requests
       WHERE id = R_A::uuid
         AND target_id = 'eeee0000-0000-0000-0000-00000000000b'::uuid);
-- The UPDATE policies in force, reported alongside the result. Without this
-- the failure reads as "42501" and says nothing about WHICH check refused.
SELECT coalesce(string_agg(policyname || ' wc=' || coalesce(with_check, '<none>'), ' ;; '), '<no UPDATE policies>')
  INTO pol
  FROM pg_policies
 WHERE schemaname = 'public' AND tablename = 'team_access_requests'
   AND cmd IN ('UPDATE', 'ALL');
PERFORM public._rec(52, 'DENIED: retargeting a controlled request at another org''s resource',
  v = 0, 'sqlstate=' || s || ' retargeted=' || v || ' | policies: ' || pol);
-- Restore the target. Check 53 updates the SAME row, and its policy's USING
-- reads the CURRENT target_id: if a retarget ever succeeds, R_A is left
-- pointing at org B and check 53 then denies for the wrong reason -- it would
-- report 0 rows because the admin lost authority over the row, not because
-- request_type was refused. Observed while diagnosing this, with 53 passing
-- on a database where 52 had just been breached.
UPDATE public.team_access_requests
   SET target_id = 'eeee0000-0000-0000-0000-00000000000a'::uuid
 WHERE id = R_A::uuid;

-- And the same by changing request_type, which changes which table the
-- resolver consults and therefore which organization owns the row.
s := public._try('authenticated', ADMIN,
  format('UPDATE public.team_access_requests SET request_type=''spaceship'' WHERE id=%L', R_A));
v := (SELECT count(*) FROM public.team_access_requests
       WHERE id = R_A::uuid AND request_type = 'spaceship');
PERFORM public._rec(53, 'DENIED: changing request_type to escape the resolver',
  v = 0, 'sqlstate=' || s || ' changed=' || v);

-- ── 60-62  user_profile_extended ────────────────────────────────────────
v := public._visible('authenticated', ADMIN,
  format('SELECT 1 FROM public.user_profile_extended WHERE user_id=%L', SUBJECT));
PERFORM public._rec(60, 'ALLOWED: admin reads the profile of a subject in an org they administer',
  v = 1, 'rows=' || v);

v := public._visible('authenticated', ADMIN,
  format('SELECT 1 FROM public.user_profile_extended WHERE user_id=%L', OUTSIDER));
PERFORM public._rec(61, 'DENIED: admin cannot read the profile of a user in org C',
  v = 0, 'rows=' || v);

v := public._visible('authenticated', EXPIRED,
  format('SELECT 1 FROM public.user_profile_extended WHERE user_id=%L', SUBJECT));
PERFORM public._rec(62, 'DENIED: an EXPIRED-membership admin cannot read a profile',
  v = 0, 'rows=' || v);

-- ── 70-71  anon ─────────────────────────────────────────────────────────
v := public._visible('anon', NULL, 'SELECT 1 FROM public.team_access_requests');
PERFORM public._rec(70, 'anon reads NO access requests',
  v <= 0, 'rows=' || v);
v := public._visible('anon', NULL, 'SELECT 1 FROM public.user_profile_extended');
PERFORM public._rec(71, 'anon reads NO extended profiles',
  v <= 0, 'rows=' || v);

-- ── 80  THE GLOBAL FLAG IS NO LONGER AUTHORITY ──────────────────────────
-- The decisive one. EXPIRED and ADMIN both carry users.coverage_admin = true.
-- If the flag still conferred anything, the checks above would not hold. This
-- asserts the column is unread by any policy on these two tables.
SELECT count(*) INTO v FROM pg_policies
 WHERE schemaname='public'
   AND tablename IN ('team_access_requests','user_profile_extended')
   AND (coalesce(qual,'') LIKE '%coverage_admin%'
     OR coalesce(with_check,'') LIKE '%coverage_admin%')
   AND coalesce(qual,'') NOT LIKE '%is_coverage_admin_for_org%'
   AND coalesce(with_check,'') NOT LIKE '%is_coverage_admin_for_org%';
PERFORM public._rec(80, 'NO policy reads coverage_admin except through the org-scoped predicate',
  v = 0, 'policies=' || v);

END $suite$;

SELECT n, name, ok, detail FROM _res ORDER BY n;

DO $gate$
DECLARE f int; t int;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO f, t FROM _res;
  IF t = 0 THEN
    RAISE EXCEPTION 'coverage org-scope suite asserted NOTHING';
  END IF;
  -- 35 is the exact number of _rec calls above. A short run means the DO
  -- block aborted part way, which PostgreSQL would otherwise report as a
  -- clean pass over whatever was recorded before the abort.
  IF t < 35 THEN
    RAISE EXCEPTION 'coverage org-scope suite ran only % of its 35 checks; a short run means the block aborted', t;
  END IF;
  IF f > 0 THEN
    RAISE EXCEPTION 'coverage org-scope suite: % of % check(s) FAILED', f, t;
  END IF;
  RAISE NOTICE 'coverage org-scope suite: all % checks passed', t;
END $gate$;

ROLLBACK;
