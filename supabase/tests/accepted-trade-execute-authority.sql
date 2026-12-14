-- ===========================================================================
-- accepted_trades — the execute-authority suite
-- ===========================================================================
--
-- What this covers: accepted_trades is the committed trade -- the single
-- record saying the firm did this -- so who may create, change and remove one
-- is the most consequential authorization question in the product. The
-- policies rested on portfolio membership; the application's own rule is
-- PM-or-org-admin, and this suite proves the database now enforces it.
--
-- Impact detail is kept out of the repository deliberately; see the note
-- named in the migration.
--
-- Every check runs as the ACTUAL role a browser uses, `authenticated` with
-- forged request.jwt.claims, on a disposable PostgreSQL 17 cluster seeded by
-- 00-harness.sql, 11-holdings-write-fixture.sql and
-- 12-accepted-trades-fixture.sql.
--
-- Run it with:  npm run test:migration-accepted-trade-authority
--
-- ── Both PM sources are exercised ─────────────────────────────────────────
--
-- U_PM_MEMBERSHIP holds PM through portfolio_memberships.is_portfolio_manager.
-- U_PM_TEAM holds it ONLY through portfolio_team.role, and with the
-- capitalised spelling. A predicate honouring one source passes half of these
-- checks and locks out the other half's users.
--
-- ── The column split is tested from both sides ────────────────────────────
--
-- A plain member MUST be able to write the reconciliation fields (check 30)
-- and MUST NOT be able to change the trade itself (checks 31-34). Testing
-- only the denial would let a trigger that blocks everything pass.

BEGIN;

CREATE TABLE _res (n int, name text, pass boolean, detail text);

CREATE FUNCTION public._rec(p_n int, p_name text, p_pass boolean, p_detail text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _res VALUES (p_n, p_name, coalesce(p_pass, false), p_detail);
END $$;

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

DO $suite$
DECLARE
  ORG_A uuid := gen_random_uuid();
  ORG_B uuid := gen_random_uuid();
  PF    uuid := gen_random_uuid();
  PF_B  uuid := gen_random_uuid();
  U_PM_MEMBERSHIP uuid := gen_random_uuid();
  U_PM_TEAM       uuid := gen_random_uuid();
  U_ANALYST       uuid := gen_random_uuid();
  U_ORGADMIN      uuid := gen_random_uuid();
  U_BORG          uuid := gen_random_uuid();
  TR  uuid := gen_random_uuid();
  TR2 uuid := gen_random_uuid();
  st text;
  n int;
  before_txt text;
  before_num numeric;
BEGIN
  INSERT INTO auth.users (id) VALUES
    (U_PM_MEMBERSHIP), (U_PM_TEAM), (U_ANALYST), (U_ORGADMIN), (U_BORG);

  INSERT INTO public.organizations (id, name, slug) VALUES
    (ORG_A, 'Trade org A', 'trade-org-a'), (ORG_B, 'Trade org B', 'trade-org-b');

  UPDATE public.users SET current_organization_id = ORG_A
    WHERE id IN (U_PM_MEMBERSHIP, U_PM_TEAM, U_ANALYST, U_ORGADMIN);
  UPDATE public.users SET current_organization_id = ORG_B WHERE id = U_BORG;

  INSERT INTO public.organization_memberships (organization_id, user_id, status, is_org_admin) VALUES
    (ORG_A, U_PM_MEMBERSHIP, 'active', false),
    (ORG_A, U_PM_TEAM,       'active', false),
    (ORG_A, U_ANALYST,       'active', false),
    (ORG_A, U_ORGADMIN,      'active', true),
    (ORG_B, U_BORG,          'active', false);

  INSERT INTO public.portfolios (id, name, organization_id) VALUES
    (PF, 'Trade portfolio', ORG_A), (PF_B, 'Other org portfolio', ORG_B);

  -- All four ORG_A users are portfolio MEMBERS. Only the two PMs hold
  -- execute authority, and they hold it through DIFFERENT tables.
  INSERT INTO public.portfolio_memberships (portfolio_id, user_id, is_portfolio_manager) VALUES
    (PF, U_PM_MEMBERSHIP, true),
    (PF, U_PM_TEAM,       false),
    (PF, U_ANALYST,       false),
    (PF, U_ORGADMIN,      false);

  INSERT INTO public.portfolio_team (portfolio_id, user_id, role) VALUES
    (PF, U_PM_TEAM, 'Portfolio Manager'),
    (PF, U_ANALYST, 'Analyst');

  INSERT INTO public.accepted_trades
    (id, portfolio_id, action, target_shares, execution_status, reconciliation_status, accepted_by, is_active)
    VALUES
    (TR, PF, 'buy', 100, 'completed', 'pending', U_PM_MEMBERSHIP, true);

  -- ── Posture ─────────────────────────────────────────────────────────────
  PERFORM public._rec(1, 'user_has_portfolio_execute_authority exists and is SECURITY DEFINER',
    (SELECT p.prosecdef FROM pg_proc p
      WHERE p.oid = to_regprocedure('public.user_has_portfolio_execute_authority(uuid)')));

  PERFORM public._rec(2, 'anon CANNOT execute the authority predicate',
    NOT has_function_privilege('anon', 'public.user_has_portfolio_execute_authority(uuid)', 'EXECUTE'));

  PERFORM public._rec(3, 'INSERT and DELETE both require the execute-authority predicate',
    (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'accepted_trades'
        AND cmd IN ('INSERT', 'DELETE')
        AND coalesce(qual, '') || coalesce(with_check, '') LIKE '%user_has_portfolio_execute_authority%') = 2);

  -- "none left without it", not "at least one with it": RLS policies are
  -- OR-ed, so a scoped policy beside an unscoped one changes nothing.
  PERFORM public._rec(4, 'no INSERT or DELETE policy remains WITHOUT the predicate',
    NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'accepted_trades'
        AND cmd IN ('INSERT', 'DELETE')
        AND coalesce(qual, '') || coalesce(with_check, '') NOT LIKE '%user_has_portfolio_execute_authority%'));

  PERFORM public._rec(5, 'the UPDATE policy now tests portfolio_in_current_org on BOTH branches',
    (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'accepted_trades' AND cmd = 'UPDATE'
        AND qual LIKE '%portfolio_in_current_org%'
        AND with_check LIKE '%portfolio_in_current_org%') = 1);

  PERFORM public._rec(6, 'the column-aware trigger is installed BEFORE UPDATE',
    EXISTS (
      SELECT 1 FROM pg_trigger t
      WHERE t.tgrelid = 'public.accepted_trades'::regclass
        AND t.tgname = 'enforce_accepted_trade_execute_authority'
        AND NOT t.tgisinternal));

  -- ── POSITIVE: both PM sources, and the admin branch ─────────────────────
  st := public._try('authenticated', U_PM_MEMBERSHIP,
    format('UPDATE public.accepted_trades SET target_shares = 111 WHERE id = %L', TR));
  PERFORM public._rec(10, 'POSITIVE: PM by MEMBERSHIP can change the trade',
    (SELECT target_shares FROM public.accepted_trades WHERE id = TR) = 111,
    format('try=%s shares=%s', st, (SELECT target_shares FROM public.accepted_trades WHERE id = TR)));

  -- The check that fails if the predicate honours only one PM source.
  st := public._try('authenticated', U_PM_TEAM,
    format('UPDATE public.accepted_trades SET target_shares = 222 WHERE id = %L', TR));
  PERFORM public._rec(11, 'POSITIVE: PM by portfolio_team ROLE ONLY can change the trade',
    (SELECT target_shares FROM public.accepted_trades WHERE id = TR) = 222,
    format('try=%s shares=%s', st, (SELECT target_shares FROM public.accepted_trades WHERE id = TR)));

  st := public._try('authenticated', U_ORGADMIN,
    format('UPDATE public.accepted_trades SET target_shares = 333 WHERE id = %L', TR));
  PERFORM public._rec(12, 'POSITIVE: an ORG ADMIN can change the trade',
    (SELECT target_shares FROM public.accepted_trades WHERE id = TR) = 333,
    format('try=%s shares=%s', st, (SELECT target_shares FROM public.accepted_trades WHERE id = TR)));

  st := public._try('authenticated', U_PM_TEAM,
    format('INSERT INTO public.accepted_trades (id, portfolio_id, action, target_shares, accepted_by) VALUES (%L, %L, ''sell'', 50, %L)',
           TR2, PF, U_PM_TEAM));
  SELECT count(*) INTO n FROM public.accepted_trades WHERE id = TR2;
  PERFORM public._rec(13, 'POSITIVE: a PM can still INSERT a committed trade',
    n = 1, format('try=%s rows=%s', st, n));

  st := public._try('authenticated', U_PM_MEMBERSHIP,
    format('DELETE FROM public.accepted_trades WHERE id = %L', TR2));
  SELECT count(*) INTO n FROM public.accepted_trades WHERE id = TR2;
  PERFORM public._rec(14, 'POSITIVE: a PM can still DELETE a committed trade',
    n = 0, format('try=%s rows=%s, expected 0', st, n));

  st := public._try('authenticated', U_PM_MEMBERSHIP,
    format('UPDATE public.accepted_trades SET is_active = false, reverted_by = %L, revert_reason = ''test'' WHERE id = %L',
           U_PM_MEMBERSHIP, TR));
  PERFORM public._rec(15, 'POSITIVE: a PM can still REVERT a trade',
    (SELECT is_active FROM public.accepted_trades WHERE id = TR) = false,
    format('try=%s is_active=%s', st, (SELECT is_active FROM public.accepted_trades WHERE id = TR)));
  UPDATE public.accepted_trades SET is_active = true, reverted_by = NULL, revert_reason = NULL WHERE id = TR;

  -- ── NEGATIVE: an analyst cannot commit, change or remove a trade ────────
  st := public._try('authenticated', U_ANALYST,
    format('INSERT INTO public.accepted_trades (portfolio_id, action, target_shares, accepted_by) VALUES (%L, ''buy'', 10, %L)',
           PF, U_ANALYST));
  SELECT count(*) INTO n FROM public.accepted_trades WHERE accepted_by = U_ANALYST;
  PERFORM public._rec(20, 'NEGATIVE: an ANALYST (portfolio member, not PM) CANNOT insert a trade',
    n = 0, format('try=%s rows=%s, expected 0', st, n));

  st := public._try('authenticated', U_ANALYST,
    format('DELETE FROM public.accepted_trades WHERE id = %L', TR));
  SELECT count(*) INTO n FROM public.accepted_trades WHERE id = TR;
  PERFORM public._rec(21, 'NEGATIVE: an ANALYST CANNOT delete a trade',
    n = 1, format('try=%s rows=%s, expected the trade to survive', st, n));

  st := public._try('authenticated', U_BORG,
    format('UPDATE public.accepted_trades SET target_shares = 999 WHERE id = %L', TR));
  PERFORM public._rec(22, 'NEGATIVE: another organization''s member CANNOT touch the trade',
    (SELECT target_shares FROM public.accepted_trades WHERE id = TR) = 333,
    format('try=%s shares=%s', st, (SELECT target_shares FROM public.accepted_trades WHERE id = TR)));

  -- A portfolio member whose CURRENT organization has moved on. Portfolio
  -- membership rows outlive organization membership, and the old member
  -- branch of UPDATE/DELETE carried no organization test at all.
  --
  -- The property is real; its CAUSE is the SELECT policy, not the
  -- organization test this migration adds to the UPDATE policy's member
  -- branch. PostgreSQL applies SELECT policies to an UPDATE that reads any
  -- column, and `WHERE id = $1` reads one. See the note on the removed
  -- injection in scripts/test-accepted-trade-authority.mjs.
  UPDATE public.users SET current_organization_id = ORG_B WHERE id = U_PM_MEMBERSHIP;
  st := public._try('authenticated', U_PM_MEMBERSHIP,
    format('UPDATE public.accepted_trades SET target_shares = 998 WHERE id = %L', TR));
  PERFORM public._rec(23, 'NEGATIVE: a PM whose CURRENT ORG moved on CANNOT reach the trade',
    (SELECT target_shares FROM public.accepted_trades WHERE id = TR) = 333,
    format('try=%s shares=%s', st, (SELECT target_shares FROM public.accepted_trades WHERE id = TR)));
  UPDATE public.users SET current_organization_id = ORG_A WHERE id = U_PM_MEMBERSHIP;

  -- ── THE COLUMN SPLIT, from both sides ──────────────────────────────────
  --
  -- This is the pair that keeps reconciliation working while the trade itself
  -- stays PM-only. Testing only the denial would let a trigger that blocks
  -- every update pass.
  st := public._try('authenticated', U_ANALYST,
    format('UPDATE public.accepted_trades SET reconciliation_status = ''matched'', reconciled_at = now(), reconciliation_detail = ''{"ok":true}''::jsonb WHERE id = %L', TR));
  PERFORM public._rec(30, 'POSITIVE: a plain member CAN write the RECONCILIATION fields',
    (SELECT reconciliation_status FROM public.accepted_trades WHERE id = TR) = 'matched',
    format('try=%s status=%s', st,
           (SELECT reconciliation_status FROM public.accepted_trades WHERE id = TR)));

  SELECT target_shares INTO before_num FROM public.accepted_trades WHERE id = TR;
  st := public._try('authenticated', U_ANALYST,
    format('UPDATE public.accepted_trades SET target_shares = 1 WHERE id = %L', TR));
  PERFORM public._rec(31, 'NEGATIVE: a plain member CANNOT change target_shares',
    (SELECT target_shares FROM public.accepted_trades WHERE id = TR) = before_num,
    format('try=%s shares=%s (expected %s)', st,
           (SELECT target_shares FROM public.accepted_trades WHERE id = TR), before_num));

  SELECT action INTO before_txt FROM public.accepted_trades WHERE id = TR;
  st := public._try('authenticated', U_ANALYST,
    format('UPDATE public.accepted_trades SET action = ''sell'' WHERE id = %L', TR));
  PERFORM public._rec(32, 'NEGATIVE: a plain member CANNOT change the action',
    (SELECT action FROM public.accepted_trades WHERE id = TR) = before_txt,
    format('try=%s action=%s (expected %s)', st,
           (SELECT action FROM public.accepted_trades WHERE id = TR), before_txt));

  st := public._try('authenticated', U_ANALYST,
    format('UPDATE public.accepted_trades SET is_active = false WHERE id = %L', TR));
  PERFORM public._rec(33, 'NEGATIVE: a plain member CANNOT revert a trade',
    (SELECT is_active FROM public.accepted_trades WHERE id = TR) = true,
    format('try=%s is_active=%s', st, (SELECT is_active FROM public.accepted_trades WHERE id = TR)));

  -- The mixed update: one permitted column and one protected one in the SAME
  -- statement. It must be refused WHOLE -- a guard that let the reconciliation
  -- half land would be worse than no guard, because the row would then be
  -- half-written with no error.
  SELECT target_shares INTO before_num FROM public.accepted_trades WHERE id = TR;
  st := public._try('authenticated', U_ANALYST,
    format('UPDATE public.accepted_trades SET reconciliation_status = ''broken'', target_shares = 2 WHERE id = %L', TR));
  PERFORM public._rec(34, 'NEGATIVE: a MIXED update (reconciliation + protected column) is refused WHOLE',
    (SELECT target_shares FROM public.accepted_trades WHERE id = TR) = before_num
      AND (SELECT reconciliation_status FROM public.accepted_trades WHERE id = TR) = 'matched',
    format('try=%s shares=%s status=%s', st,
           (SELECT target_shares FROM public.accepted_trades WHERE id = TR),
           (SELECT reconciliation_status FROM public.accepted_trades WHERE id = TR)));

  -- The trigger must not fire for a no-op update by a plain member: writing
  -- the same value is not a change.
  st := public._try('authenticated', U_ANALYST,
    format('UPDATE public.accepted_trades SET target_shares = target_shares WHERE id = %L', TR));
  PERFORM public._rec(35, 'a NO-OP write of a protected column by a plain member is allowed',
    st = 'ok', format('try=%s, expected ok (IS DISTINCT FROM sees no change)', st));

  -- ── SELECT is unchanged ────────────────────────────────────────────────
  PERFORM public._rec(40, 'the SELECT policy is UNCHANGED (team-wide read of the book)',
    EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'accepted_trades' AND cmd = 'SELECT'
        AND qual LIKE '%user_is_portfolio_member%'
        AND qual NOT LIKE '%user_has_portfolio_execute_authority%'));
END $suite$;

SELECT n, CASE WHEN pass THEN 'PASS' ELSE 'FAIL' END AS result, name, detail
FROM _res ORDER BY n;

DO $gate$
DECLARE t int; f int;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE NOT pass) INTO t, f FROM _res;
  IF t = 0 THEN
    RAISE EXCEPTION 'accepted_trades suite recorded NO checks at all';
  END IF;
  -- 23 is the exact number of PERFORM public._rec calls above, counted.
  IF t < 23 THEN
    RAISE EXCEPTION 'accepted_trades suite ran only % of its 23 checks; a short run means the block aborted', t;
  END IF;
  IF f > 0 THEN
    RAISE EXCEPTION 'accepted_trades suite: % of % check(s) FAILED', f, t;
  END IF;
  RAISE NOTICE 'accepted_trades suite: all % checks passed', t;
END $gate$;

ROLLBACK;
