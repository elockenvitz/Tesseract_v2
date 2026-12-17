-- ===========================================================================
-- The Ops console's "Invite a member" authority
-- ===========================================================================
--
-- What this covers: a client organization provisioned with zero members could
-- not be given its first member through the product. `create_org_invite` has
-- always accepted any `p_organization_id` and authorized on
-- `can_invite_members()` = `is_platform_admin()`, but the only frontend
-- caller passed the OPERATOR's current organization, and reaching a client
-- org that way requires `set_current_org`, which checks the caller is a
-- member of it. No members, no entry. Kestrel Asset Management sat at 0
-- memberships from 2026-12-12 for that reason.
--
-- The correction is a frontend one -- a control on the Ops client detail page
-- that passes the inspected client's org id -- so there is NO migration and
-- NO new RPC under test. What needs proving is the authorization surface
-- that control now leans on. The founder named the questions:
--
--   1. Can a platform administrator invite into a client org?       (3, 4, 5)
--   2. Can they invite the INITIAL org administrator?                  (5, 6)
--   3. Is an ordinary user actually denied the privileged op?       (7, 8, 9)
--   4. Are invitation / email-matching / acceptance controls intact?
--                                                                (11, 12, 13)
--   5. Does the complete onboarding flow work on an EMPTY org?        (4, 14)
--
-- Every check runs as the ACTUAL role a browser uses -- `authenticated` with
-- forged request.jwt.claims -- on a disposable PostgreSQL 17 cluster seeded
-- by 00-harness.sql and 17-ops-invite-authority-fixture.sql.
--
-- Run it with:  npm run test:ops-invite-authority
--
-- ── Why check 8 exists ────────────────────────────────────────────────────
--
-- Check 7 proves an ordinary user is denied. On its own that is worth little:
-- a user denied because the fixture forgot to grant them EXECUTE looks
-- identical to a user denied by the authority check. Check 8 asserts the
-- ordinary user is denied for their OWN organization, where they are an
-- active member and an org ADMIN -- the one case where "they should be
-- allowed, surely" is most tempting -- and check 9 names the SQLSTATE so the
-- denial is attributable to P0042 and not to a missing grant (which would be
-- 42501) or a bad argument (P0023).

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

-- Counts rows the given seat can actually see. -1 on error, which is
-- distinguishable from a legitimate 0.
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
    n := -1;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN coalesce(n, -1);
END $$;

DO $suite$
DECLARE
  -- ORG_CLIENT reproduces Kestrel's shape: provisioned, ZERO members.
  -- ORG_OTHER is an ordinary firm with its own admin, used to prove the
  -- denial is about authority and not about fixture gaps.
  ORG_CLIENT uuid := gen_random_uuid();
  ORG_OTHER  uuid := gen_random_uuid();

  U_ADMIN    uuid := gen_random_uuid();  -- platform administrator
  U_ORDINARY uuid := gen_random_uuid();  -- ordinary user, org admin of ORG_OTHER
  U_INVITEE  uuid := gen_random_uuid();  -- signs up later and accepts

  INVITEE_EMAIL text := 'first.member@kestrel.example';
  WRONG_EMAIL   text := 'someone.else@kestrel.example';

  got text;
  n int;
  tok uuid;
  admin_flag boolean;
BEGIN
  -- ── fixture ──────────────────────────────────────────────────────────────
  INSERT INTO public.organizations (id, name) VALUES
    (ORG_CLIENT, 'Kestrel Asset Management'),
    (ORG_OTHER,  'Other Firm');

  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (U_ADMIN,    'ops@tesseract.example',  now()),
    (U_ORDINARY, 'analyst@other.example',  now());

  INSERT INTO public.platform_admins (user_id) VALUES (U_ADMIN);

  -- The ordinary user is an ACTIVE ORG ADMIN of their own firm. This is the
  -- strongest form of the denial case.
  INSERT INTO public.organization_memberships
    (organization_id, user_id, status, is_org_admin)
  VALUES (ORG_OTHER, U_ORDINARY, 'active', true);
  UPDATE public.users SET current_organization_id = ORG_OTHER WHERE id = U_ORDINARY;

  -- ── 1-2. the premise: the client org really is empty ─────────────────────
  SELECT count(*) INTO n FROM public.organization_memberships
   WHERE organization_id = ORG_CLIENT;
  PERFORM public._rec(1,
    'the client organization starts with ZERO members (the deadlock premise)',
    n = 0, format('members=%s', n));

  SELECT count(*) INTO n FROM public.organization_invites
   WHERE organization_id = ORG_CLIENT;
  PERFORM public._rec(2,
    'and ZERO invitations, so nothing pre-existing can be riding along',
    n = 0, format('invites=%s', n));

  -- ── 3-6. a platform administrator can invite into a client org ───────────
  got := public._try('authenticated', U_ADMIN, format(
    'SELECT public.create_org_invite(%L::uuid, %L, false, NULL)',
    ORG_CLIENT, INVITEE_EMAIL));
  PERFORM public._rec(3,
    'platform admin CAN create an invitation for an org they are not in',
    got = 'ok', format('result=%s', got));

  SELECT count(*) INTO n FROM public.organization_invites
   WHERE organization_id = ORG_CLIENT AND email = INVITEE_EMAIL;
  PERFORM public._rec(4,
    'the invitation landed against the CLIENT org, not the operator''s own',
    n = 1, format('invites_for_client=%s', n));

  -- The initial administrator case: OrgPeopleTab hardcodes false, so this
  -- flag reaching the row is specific to the new control.
  got := public._try('authenticated', U_ADMIN, format(
    'SELECT public.create_org_invite(%L::uuid, %L, true, NULL)',
    ORG_CLIENT, 'cio@kestrel.example'));
  PERFORM public._rec(5,
    'platform admin CAN invite the INITIAL organization administrator',
    got = 'ok', format('result=%s', got));

  SELECT invited_is_org_admin INTO admin_flag FROM public.organization_invites
   WHERE organization_id = ORG_CLIENT AND email = 'cio@kestrel.example';
  PERFORM public._rec(6,
    'and the admin flag is actually persisted on the invitation row',
    admin_flag IS TRUE, format('invited_is_org_admin=%s', admin_flag));

  -- ── 7-9. an ordinary user is denied ──────────────────────────────────────
  got := public._try('authenticated', U_ORDINARY, format(
    'SELECT public.create_org_invite(%L::uuid, %L, false, NULL)',
    ORG_CLIENT, 'intruder@kestrel.example'));
  PERFORM public._rec(7,
    'ordinary user CANNOT invite into a client organization',
    got <> 'ok', format('result=%s', got));

  -- The tempting case. They are an active member AND an org admin here.
  got := public._try('authenticated', U_ORDINARY, format(
    'SELECT public.create_org_invite(%L::uuid, %L, false, NULL)',
    ORG_OTHER, 'colleague@other.example'));
  PERFORM public._rec(8,
    'ordinary ORG ADMIN cannot invite into their OWN org either -- authority '
    || 'is platform-controlled, exactly as the function documents',
    got <> 'ok', format('result=%s', got));

  PERFORM public._rec(9,
    'and the denial is P0042 (the authority check), not 42501 (a missing '
    || 'grant) or P0023 (a bad argument)',
    got = 'P0042', format('sqlstate=%s', got));

  -- ── 10. anon holds nothing ───────────────────────────────────────────────
  got := public._try('anon', NULL, format(
    'SELECT public.create_org_invite(%L::uuid, %L, false, NULL)',
    ORG_CLIENT, 'anon@kestrel.example'));
  -- 42501 SPECIFICALLY, not merely "denied".
  --
  -- This check first read `got <> 'ok'` and the injection suite caught it:
  -- granting anon EXECUTE did not fail the suite. anon arrives with no JWT
  -- subject, so `auth.uid()` is NULL and the function's own first guard
  -- raises P0001 'Not authenticated' -- a refusal that happens whether or not
  -- anon holds EXECUTE. The check passed for a reason unrelated to the thing
  -- it is named after, which is the defect class this repository keeps
  -- shipping: asserting a consequence instead of its subject.
  --
  -- 42501 is insufficient_privilege, raised by the executor BEFORE the body
  -- runs. Only a missing EXECUTE grant produces it, so this now observes the
  -- grant itself.
  PERFORM public._rec(10,
    'anon cannot execute the function at all -- refused by GRANT (42501), '
    || 'not merely by the NULL-subject guard inside it',
    got = '42501', format('sqlstate=%s', got));

  -- ── 11-13. the acceptance controls are untouched ─────────────────────────
  SELECT token INTO tok FROM public.organization_invites
   WHERE organization_id = ORG_CLIENT AND email = INVITEE_EMAIL;

  -- A different confirmed address holding the token.
  INSERT INTO auth.users (id, email, email_confirmed_at)
  VALUES (U_INVITEE, WRONG_EMAIL, now());

  got := public._try('authenticated', U_INVITEE,
    format('SELECT public.accept_org_invite(%L::uuid)', tok));
  PERFORM public._rec(11,
    'a DIFFERENT address cannot accept the invitation, even holding the token',
    got = 'P0022', format('sqlstate=%s', got));

  -- Same person, now with the invited address but UNCONFIRMED.
  UPDATE auth.users SET email = INVITEE_EMAIL, email_confirmed_at = NULL
   WHERE id = U_INVITEE;
  got := public._try('authenticated', U_INVITEE,
    format('SELECT public.accept_org_invite(%L::uuid)', tok));
  PERFORM public._rec(12,
    'the right address UNCONFIRMED cannot accept it either',
    got = 'P0026', format('sqlstate=%s', got));

  SELECT count(*) INTO n FROM public.organization_memberships
   WHERE organization_id = ORG_CLIENT;
  PERFORM public._rec(13,
    'and neither refusal granted a membership',
    n = 0, format('members=%s', n));

  -- ── 14. the complete onboarding flow, end to end, on an empty org ────────
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = U_INVITEE;
  got := public._try('authenticated', U_INVITEE,
    format('SELECT public.accept_org_invite(%L::uuid)', tok));

  n := public._count_as('authenticated', U_INVITEE, format(
    'SELECT count(*) FROM public.organization_memberships
      WHERE organization_id = %L::uuid AND user_id = %L::uuid AND status = ''active''',
    ORG_CLIENT, U_INVITEE));
  PERFORM public._rec(14,
    'the confirmed invited address CAN accept, and the previously empty '
    || 'organization now has its first active member',
    got = 'ok' AND n = 1, format('accept=%s active_membership=%s', got, n));

  -- ── 15. the browser cannot write the invite table directly ───────────────
  got := public._try('authenticated', U_ADMIN, format(
    'INSERT INTO public.organization_invites (organization_id, email) VALUES (%L::uuid, %L)',
    ORG_CLIENT, 'direct@kestrel.example'));
  PERFORM public._rec(15,
    'even a platform admin cannot INSERT the invite row directly -- the '
    || 'definer function is the only write path',
    got <> 'ok', format('result=%s', got));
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
    RAISE EXCEPTION 'OPS INVITE AUTHORITY SUITE FAILED: % of % checks',
      failed, (SELECT count(*) FROM _res);
  END IF;
END $report$;

ROLLBACK;
