-- ===========================================================================
-- Holdings writes — the portfolio-authority suite
-- ===========================================================================
--
-- What this covers: the INSERT and UPDATE policies on both holdings tables
-- scoped writes to the organization and carried no test of the portfolio.
-- Holdings drive every weight and exposure figure the product shows, so this
-- suite is what proves write authority is now stated precisely.
--
-- Impact detail is kept out of the repository deliberately; see the note
-- named in the migration.
--
-- Every check runs as the ACTUAL role a browser uses -- `anon`, and
-- `authenticated` with forged request.jwt.claims -- against the real
-- migration, on a disposable PostgreSQL 17 cluster seeded by
-- scripts/sql/isolated/00-harness.sql and
-- scripts/sql/isolated/11-holdings-write-fixture.sql.
--
-- Run it with:  npm run test:migration-holdings-write-authority
--
-- The runner first proves a NON-MEMBER could write, against the unmigrated
-- fixture, so a pass here cannot mean "the fixture never leaked". It has an
-- --inject mode that weakens the migration and requires these checks to turn
-- red.
--
-- ── Why every denial is paired with a permission ──────────────────────────
--
-- A policy that denies everything passes a denial-only suite. This repository
-- has shipped one of those. So each "cannot write" check below sits next to a
-- "the legitimate writer still can" check, and the suite fails if the feature
-- has been broken as readily as if the hole were still open.
--
-- ── Why writes are asserted on the ROW, not on an exception ───────────────
--
-- An RLS denial on UPDATE is a silent no-op: the statement succeeds having
-- matched nothing. A test that only watches for an error passes while the
-- write goes through. INSERT does raise, but asserting the row keeps both
-- verbs honest in the same way.

BEGIN;

CREATE TABLE _res (n int, name text, pass boolean, detail text);

CREATE FUNCTION public._rec(p_n int, p_name text, p_pass boolean, p_detail text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  -- NULL counts as a failure. A three-valued predicate returning NULL is a
  -- question that was not answered.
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
  PF_1  uuid := gen_random_uuid();   -- ORG_A, has members
  PF_2  uuid := gen_random_uuid();   -- ORG_A, has members (a DIFFERENT set)
  PF_ORPHAN uuid := gen_random_uuid();  -- ORG_A, NO members
  PF_B  uuid := gen_random_uuid();   -- ORG_B
  U_MEMBER   uuid := gen_random_uuid();  -- ORG_A, member of PF_1
  U_PM       uuid := gen_random_uuid();  -- ORG_A, PORTFOLIO MANAGER of PF_1
  U_OTHER    uuid := gen_random_uuid();  -- ORG_A, member of PF_2 only
  U_ORGADMIN uuid := gen_random_uuid();  -- ORG_A, active org admin, no portfolios
  U_BORG     uuid := gen_random_uuid();  -- ORG_B
  U_PLATFORM uuid := gen_random_uuid();  -- platform admin
  U_MORPHER  uuid := gen_random_uuid();  -- ORG_A, morphs into U_MEMBER
  SNAP_1 uuid := gen_random_uuid();
  SNAP_ORPHAN uuid := gen_random_uuid();
  POS_1 uuid := gen_random_uuid();
  POS_ORPHAN uuid := gen_random_uuid();
  st text;
  n int;
  -- Captured immediately BEFORE each attempted write, so an "unchanged"
  -- assertion compares against what was actually there rather than against a
  -- value an earlier check was supposed to have left behind. The first
  -- version of this file hardcoded those expectations and one real failure
  -- (check 15) cascaded into a second, unrelated-looking one (check 23).
  before_num numeric;
  before_pf uuid;
BEGIN
  INSERT INTO auth.users (id) VALUES
    (U_MEMBER), (U_PM), (U_OTHER), (U_ORGADMIN), (U_BORG), (U_PLATFORM), (U_MORPHER);

  INSERT INTO public.organizations (id, name, slug) VALUES
    (ORG_A, 'Org A', 'org-a'), (ORG_B, 'Org B', 'org-b');

  UPDATE public.users SET current_organization_id = ORG_A
    WHERE id IN (U_MEMBER, U_PM, U_OTHER, U_ORGADMIN, U_MORPHER, U_PLATFORM);
  UPDATE public.users SET current_organization_id = ORG_B WHERE id = U_BORG;

  INSERT INTO public.organization_memberships (organization_id, user_id, status, is_org_admin) VALUES
    (ORG_A, U_MEMBER,   'active', false),
    (ORG_A, U_PM,       'active', false),
    (ORG_A, U_OTHER,    'active', false),
    (ORG_A, U_ORGADMIN, 'active', true),
    (ORG_A, U_MORPHER,  'active', false),
    (ORG_A, U_PLATFORM, 'active', false),
    (ORG_B, U_BORG,     'active', false);

  INSERT INTO public.platform_admins (user_id) VALUES (U_PLATFORM);

  INSERT INTO public.portfolios (id, name, organization_id) VALUES
    (PF_1, 'Portfolio 1', ORG_A),
    (PF_2, 'Portfolio 2', ORG_A),
    (PF_ORPHAN, 'Orphan portfolio', ORG_A),
    (PF_B, 'Portfolio B', ORG_B);

  INSERT INTO public.portfolio_memberships (portfolio_id, user_id, is_portfolio_manager) VALUES
    (PF_1, U_MEMBER, false),
    (PF_1, U_PM,     true),
    (PF_2, U_OTHER,  false);

  -- An ACTIVE, unexpired morph session into a portfolio member. This is the
  -- administrative-impersonation path the predicate already honours.
  INSERT INTO public.morph_sessions (admin_user_id, target_user_id, is_active, expires_at)
    VALUES (U_MORPHER, U_MEMBER, true, now() + interval '1 hour');

  INSERT INTO public.portfolio_holdings_snapshots (id, portfolio_id, snapshot_date, organization_id) VALUES
    (SNAP_1,      PF_1,      current_date, ORG_A),
    (SNAP_ORPHAN, PF_ORPHAN, current_date, ORG_A);

  INSERT INTO public.portfolio_holdings_positions (id, snapshot_id, portfolio_id, symbol, shares, organization_id) VALUES
    (POS_1,      SNAP_1,      PF_1,      'AAPL', 100, ORG_A),
    (POS_ORPHAN, SNAP_ORPHAN, PF_ORPHAN, 'MSFT', 200, ORG_A);

  -- ── Posture ─────────────────────────────────────────────────────────────
  PERFORM public._rec(1, 'the unscoped write policies are GONE from both tables',
    NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND policyname IN ('Holdings positions: org members can insert',
                           'Holdings positions: org members can update',
                           'Holdings snapshots: org members can insert',
                           'Holdings snapshots: org members can update')));

  -- Every remaining write policy must mention the portfolio predicate. A
  -- scoped policy added BESIDE an unscoped one changes nothing, because RLS
  -- policies are OR-ed -- so the test is "none left without it", not "at
  -- least one with it".
  PERFORM public._rec(2, 'every INSERT/UPDATE policy on both tables tests portfolio authority',
    NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename IN ('portfolio_holdings_positions', 'portfolio_holdings_snapshots')
        AND cmd IN ('INSERT', 'UPDATE')
        AND coalesce(qual, '') || coalesce(with_check, '') NOT LIKE '%user_is_portfolio_member%'));

  PERFORM public._rec(3, 'both UPDATE policies carry a WITH CHECK, not just a USING',
    (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename IN ('portfolio_holdings_positions', 'portfolio_holdings_snapshots')
        AND cmd = 'UPDATE' AND with_check IS NOT NULL) = 2);

  PERFORM public._rec(4, 'the DELETE policies are UNCHANGED (org admin only)',
    (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename IN ('portfolio_holdings_positions', 'portfolio_holdings_snapshots')
        AND cmd = 'DELETE'
        AND qual LIKE '%is_active_org_admin_of_current_org%') = 2);

  PERFORM public._rec(5, 'the SELECT policies are UNCHANGED (organization-wide read)',
    (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename IN ('portfolio_holdings_positions', 'portfolio_holdings_snapshots')
        AND cmd = 'SELECT'
        AND coalesce(qual, '') NOT LIKE '%user_is_portfolio_member%') = 2);

  -- ── POSITIVE: legitimate writers still work ─────────────────────────────
  st := public._try('authenticated', U_MEMBER,
    format('UPDATE public.portfolio_holdings_positions SET shares = 111 WHERE id = %L', POS_1));
  PERFORM public._rec(10, 'POSITIVE: a portfolio MEMBER can still update their portfolio''s position',
    (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1) = 111,
    format('try=%s shares=%s', st, (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1)));

  st := public._try('authenticated', U_PM,
    format('UPDATE public.portfolio_holdings_positions SET shares = 222 WHERE id = %L', POS_1));
  PERFORM public._rec(11, 'POSITIVE: the PORTFOLIO MANAGER can still update it',
    (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1) = 222,
    format('try=%s shares=%s', st, (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1)));

  st := public._try('authenticated', U_MEMBER,
    format('INSERT INTO public.portfolio_holdings_positions (snapshot_id, portfolio_id, symbol, shares, organization_id) VALUES (%L, %L, ''NVDA'', 5, %L)',
           SNAP_1, PF_1, ORG_A));
  SELECT count(*) INTO n FROM public.portfolio_holdings_positions
    WHERE portfolio_id = PF_1 AND symbol = 'NVDA';
  PERFORM public._rec(12, 'POSITIVE: a portfolio member can still INSERT a position',
    n = 1, format('try=%s rows=%s', st, n));

  st := public._try('authenticated', U_MEMBER,
    format('INSERT INTO public.portfolio_holdings_snapshots (portfolio_id, snapshot_date, organization_id) VALUES (%L, %L, %L)',
           PF_1, current_date + 1, ORG_A));
  SELECT count(*) INTO n FROM public.portfolio_holdings_snapshots
    WHERE portfolio_id = PF_1 AND snapshot_date = current_date + 1;
  PERFORM public._rec(13, 'POSITIVE: a portfolio member can still INSERT a snapshot',
    n = 1, format('try=%s rows=%s', st, n));

  -- The administrative escape hatch: an org admin who sits on no portfolio.
  -- This is the operational-upload workflow, and removing it would be a
  -- regression dressed as a fix.
  st := public._try('authenticated', U_ORGADMIN,
    format('UPDATE public.portfolio_holdings_positions SET shares = 333 WHERE id = %L', POS_1));
  PERFORM public._rec(14, 'POSITIVE: an ORG ADMIN on no portfolio can still write holdings',
    (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1) = 333,
    format('try=%s shares=%s', st, (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1)));

  -- The orphan portfolio: no members, and here the org DOES have an admin, so
  -- the escape hatch is what keeps it writable. On production the one orphan
  -- portfolio sits in an organization with no active admins, which is why it
  -- becomes unwritable there -- correctly, and documented.
  st := public._try('authenticated', U_ORGADMIN,
    format('UPDATE public.portfolio_holdings_positions SET shares = 444 WHERE id = %L', POS_ORPHAN));
  PERFORM public._rec(15, 'POSITIVE: an org admin can write an ORPHAN portfolio (no members)',
    (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_ORPHAN) = 444,
    format('try=%s shares=%s', st, (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_ORPHAN)));

  st := public._try('authenticated', U_PLATFORM,
    format('UPDATE public.portfolio_holdings_positions SET shares = 555 WHERE id = %L', POS_1));
  PERFORM public._rec(16, 'POSITIVE: a PLATFORM admin can still write holdings',
    (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1) = 555,
    format('try=%s shares=%s', st, (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1)));

  -- Administrative impersonation, which user_is_portfolio_member already
  -- honours. Asserted so a later rewrite of the predicate cannot silently
  -- drop the morph branch.
  st := public._try('authenticated', U_MORPHER,
    format('UPDATE public.portfolio_holdings_positions SET shares = 666 WHERE id = %L', POS_1));
  PERFORM public._rec(17, 'POSITIVE: an ACTIVE MORPH session into a member can write',
    (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1) = 666,
    format('try=%s shares=%s', st, (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1)));

  -- ── NEGATIVE: the hole is closed ────────────────────────────────────────
  --
  -- U_OTHER is an ACTIVE member of ORG_A in good standing, and a member of
  -- PF_2. Before the migration this update succeeded. That is the defect.
  SELECT shares INTO before_num FROM public.portfolio_holdings_positions WHERE id = POS_1;
  st := public._try('authenticated', U_OTHER,
    format('UPDATE public.portfolio_holdings_positions SET shares = 999 WHERE id = %L', POS_1));
  PERFORM public._rec(20, 'NEGATIVE: a same-org NON-MEMBER of the portfolio CANNOT update its position',
    (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1) = before_num,
    format('try=%s shares=%s (expected %s, unchanged)', st,
           (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1), before_num));

  st := public._try('authenticated', U_OTHER,
    format('INSERT INTO public.portfolio_holdings_positions (snapshot_id, portfolio_id, symbol, shares, organization_id) VALUES (%L, %L, ''TSLA'', 7, %L)',
           SNAP_1, PF_1, ORG_A));
  SELECT count(*) INTO n FROM public.portfolio_holdings_positions
    WHERE portfolio_id = PF_1 AND symbol = 'TSLA';
  PERFORM public._rec(21, 'NEGATIVE: a same-org non-member CANNOT insert a position',
    n = 0, format('try=%s rows=%s, expected 0', st, n));

  st := public._try('authenticated', U_OTHER,
    format('INSERT INTO public.portfolio_holdings_snapshots (portfolio_id, snapshot_date, organization_id) VALUES (%L, %L, %L)',
           PF_1, current_date + 2, ORG_A));
  SELECT count(*) INTO n FROM public.portfolio_holdings_snapshots
    WHERE portfolio_id = PF_1 AND snapshot_date = current_date + 2;
  PERFORM public._rec(22, 'NEGATIVE: a same-org non-member CANNOT insert a snapshot',
    n = 0, format('try=%s rows=%s, expected 0', st, n));

  -- The orphan case from the other side: a plain member cannot write it just
  -- by being in the organization.
  SELECT shares INTO before_num FROM public.portfolio_holdings_positions WHERE id = POS_ORPHAN;
  st := public._try('authenticated', U_OTHER,
    format('UPDATE public.portfolio_holdings_positions SET shares = 888 WHERE id = %L', POS_ORPHAN));
  PERFORM public._rec(23, 'NEGATIVE: a plain org member CANNOT write an orphan portfolio',
    (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_ORPHAN) = before_num,
    format('try=%s shares=%s (expected %s, unchanged)', st,
           (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_ORPHAN), before_num));

  -- Cross-organization, which the organization test already covered. Kept so
  -- that a future edit cannot remove the organization half of the AND without
  -- a check noticing.
  SELECT shares INTO before_num FROM public.portfolio_holdings_positions WHERE id = POS_1;
  st := public._try('authenticated', U_BORG,
    format('UPDATE public.portfolio_holdings_positions SET shares = 777 WHERE id = %L', POS_1));
  PERFORM public._rec(24, 'NEGATIVE: another organization''s member CANNOT write',
    (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1) = before_num,
    format('try=%s shares=%s (expected %s)', st,
           (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1), before_num));

  -- Re-pointing a row the caller MAY write at a portfolio they may not. This
  -- is what the explicit WITH CHECK on UPDATE is for.
  SELECT portfolio_id INTO before_pf FROM public.portfolio_holdings_positions WHERE id = POS_1;
  st := public._try('authenticated', U_MEMBER,
    format('UPDATE public.portfolio_holdings_positions SET portfolio_id = %L WHERE id = %L', PF_2, POS_1));
  PERFORM public._rec(25, 'NEGATIVE: a writer CANNOT re-point a position at a portfolio they may not write',
    (SELECT portfolio_id FROM public.portfolio_holdings_positions WHERE id = POS_1) = before_pf
      AND before_pf = PF_1,
    format('try=%s portfolio=%s (expected %s)', st,
           (SELECT portfolio_id FROM public.portfolio_holdings_positions WHERE id = POS_1), before_pf));

  -- An EXPIRED morph session must not confer authority.
  UPDATE public.morph_sessions SET expires_at = now() - interval '1 minute'
    WHERE admin_user_id = U_MORPHER;
  SELECT shares INTO before_num FROM public.portfolio_holdings_positions WHERE id = POS_1;
  st := public._try('authenticated', U_MORPHER,
    format('UPDATE public.portfolio_holdings_positions SET shares = 1000 WHERE id = %L', POS_1));
  PERFORM public._rec(26, 'NEGATIVE: an EXPIRED morph session confers nothing',
    (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1) = before_num,
    format('try=%s shares=%s (expected %s)', st,
           (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1), before_num));
  UPDATE public.morph_sessions SET expires_at = now() + interval '1 hour'
    WHERE admin_user_id = U_MORPHER;

  -- A REMOVED org member keeps their portfolio_memberships row, so this is
  -- the check that proves the organization half of the AND still does work.
  UPDATE public.organization_memberships SET status = 'removed'
    WHERE user_id = U_MEMBER AND organization_id = ORG_A;
  SELECT shares INTO before_num FROM public.portfolio_holdings_positions WHERE id = POS_1;
  st := public._try('authenticated', U_MEMBER,
    format('UPDATE public.portfolio_holdings_positions SET shares = 1001 WHERE id = %L', POS_1));
  PERFORM public._rec(27, 'NEGATIVE: a REMOVED org member with a live portfolio_memberships row CANNOT write',
    (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1) = before_num,
    format('try=%s shares=%s (expected %s)', st,
           (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1), before_num));
  UPDATE public.organization_memberships SET status = 'active'
    WHERE user_id = U_MEMBER AND organization_id = ORG_A;

  -- ── anon ────────────────────────────────────────────────────────────────
  SELECT shares INTO before_num FROM public.portfolio_holdings_positions WHERE id = POS_1;
  st := public._try('anon', NULL,
    format('UPDATE public.portfolio_holdings_positions SET shares = 1002 WHERE id = %L', POS_1));
  PERFORM public._rec(30, 'anon cannot write holdings',
    (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1) = before_num,
    format('try=%s shares=%s (expected %s)', st,
           (SELECT shares FROM public.portfolio_holdings_positions WHERE id = POS_1), before_num));
END $suite$;

SELECT n, CASE WHEN pass THEN 'PASS' ELSE 'FAIL' END AS result, name, detail
FROM _res ORDER BY n;

DO $gate$
DECLARE t int; f int;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE NOT pass) INTO t, f FROM _res;
  IF t = 0 THEN
    RAISE EXCEPTION 'holdings write suite recorded NO checks at all';
  END IF;
  -- 22 is the exact number of PERFORM public._rec calls above, counted rather
  -- than estimated -- the first version of this gate said 24 and failed a
  -- clean run for a reason that had nothing to do with the migration.
  -- A short run means the DO block aborted part way, which PostgreSQL would
  -- otherwise report as a clean pass over whatever was recorded first.
  IF t < 22 THEN
    RAISE EXCEPTION 'holdings write suite ran only % of its 22 checks; a short run means the block aborted', t;
  END IF;
  IF f > 0 THEN
    RAISE EXCEPTION 'holdings write suite: % of % check(s) FAILED', f, t;
  END IF;
  RAISE NOTICE 'holdings write suite: all % checks passed', t;
END $gate$;

ROLLBACK;
