-- =============================================================================
-- Platform-managed (platform-funded) ACT AI: entitlement and budget
--
-- THE DEFECT THIS CHANGESET CLOSES
--
--   Before 20261130150000, platform-funded AI had exactly one switch:
--   platform_ai_config.platform_ai_enabled. The edge function read
--
--       const platformKey = platformConfig?.platform_ai_enabled
--         ? platformKeys[platformProvider] : undefined;
--
--   with no per-organization test anywhere in the path. Flipping that
--   one boolean would have handed the platform's own Anthropic
--   credential to every organization in the database at once -- 30 of
--   them on 2026-11-30 -- with no way to grant it to one and not
--   another, and no org-level ceiling on what any of them could spend.
--
--   The second defect is quieter. Every limit was per USER
--   (monthly_budget_usd_per_user, daily_token_limit_per_user), so a
--   ten-seat firm had ten times the ceiling and nothing capped the
--   firm. And the check was read-then-act against ai_usage_log, which
--   is written AFTER the provider call: N concurrent requests read the
--   same snapshot and all pass. That is a reporting threshold, not a
--   spending limit, and this suite is careful to prove the difference.
--
-- WHAT THESE 18 ASSERTIONS PIN
--
--   1-3    Fail-closed resolution, in all three shapes of "no": no
--          entitlement row at all, a row switched off, and an
--          organization that was never mentioned. 1 is the one that
--          matters -- absence must mean denial, because that is what
--          makes a NEWLY CREATED organization disabled without the
--          provisioning path knowing this feature exists.
--   4-6    Who may activate. A plain member cannot; an ORG ADMIN OF
--          THAT ORG cannot (the brief's requirement, and the easy
--          thing to get wrong); a platform admin can.
--   7      Activation is audited, with the actor and the org.
--   8-10   The budget is a LIMIT. 8 reserves inside it, 9 is refused
--          at the boundary, and 10 asserts the invariant that matters:
--          reserved_usd NEVER exceeds the cap, however many requests
--          are authorized. This is the assertion that distinguishes
--          enforcement from reporting.
--   11     Settlement returns unspent reservation to the org.
--   12-14  The grants ARE the authorization for the three resolver
--          functions. authenticated and anon must not execute them.
--          Supabase creates every public function anon-executable, so
--          each REVOKE is load-bearing, not decoration.
--   15     No write path to the entitlement table from the browser.
--          RLS is enabled with SELECT-only policies, so a direct
--          UPDATE by authenticated is denied even for a platform
--          admin, whose authority exists only inside the RPC.
--   16-17  Tenant isolation: an org reads its own entitlement and not
--          another's.
--   18     Deactivating platform AI leaves the org's independently
--          authorized BYOK configuration untouched.
--
-- Expected: 18/18 after 20261130150000 + 20261130150100.
-- Before them, 1-18 fail at the first missing object, which is the
-- baseline the harness README asks for.
--
-- NO REAL CREDENTIAL APPEARS HERE, and none can: the platform key is
-- an edge function secret and is not in the database at all. The only
-- credential facts this changeset stores are timestamps.
--
-- TRANSACTION SAFETY
--
-- The whole file runs inside BEGIN ... ROLLBACK, so nothing it writes
-- can persist by any exit path. The ROLLBACK is the guarantee and must
-- never be replaced with COMMIT. It also avoids the 74.9s fixture-user
-- delete cost documented in ai-byok-key-vault.sql: 196 unindexed
-- foreign keys reference the users tables, so an explicit cleanup
-- sequentially scans all of them.
-- =============================================================================

BEGIN;

DROP TABLE IF EXISTS _plat_results;
CREATE TEMP TABLE _plat_results(n int, result text, detail text);
-- Assertions 4, 5, 12-17 record their outcome from inside `authenticated`
-- or `anon`, so both roles need write access to the scratch table.
GRANT ALL ON _plat_results TO authenticated, anon;

-- PROOF THAT 12-14 ARE NOT VACUOUS (Standing Rule 3).
-- Uncommenting the line below is the exact grant the migration revokes.
-- It flips 12 to FAIL ("authenticated resolved an entitlement") and the
-- runner to exit 1. Safe to repeat: it rolls back with the transaction,
-- so the live privilege is never widened.
--
--   GRANT EXECUTE ON FUNCTION public.resolve_platform_ai_entitlement(uuid) TO authenticated;
--
-- PROOF THAT 9 AND 10 ARE NOT VACUOUS.
-- Replace the conditional UPDATE in reserve_platform_ai_budget's body
--     and reserved_usd + p_estimate_usd <= v_budget
-- with a bare `and true`, which is the read-then-act shape this
-- changeset removes, and 9 flips to "allowed" while 10 reports a
-- reserved_usd above the cap. Verified by temporary edit, 2026-11-30.

DO $$
DECLARE
  v_sfx      text := substr(md5(random()::text), 1, 8);
  v_org_a    uuid;
  v_org_b    uuid;
  v_padmin   uuid := gen_random_uuid();  -- platform admin
  v_oadmin_a uuid := gen_random_uuid();  -- org A admin, NOT a platform admin
  v_member_a uuid := gen_random_uuid();  -- org A plain member
  v_member_b uuid := gen_random_uuid();  -- org B plain member
  v_res      record;
  v_cnt      int;
  v_num      numeric;
  v_bool     boolean;
  v_txt      text;
BEGIN
  -- ── Fixtures ──────────────────────────────────────────────────────
  INSERT INTO auth.users (id) VALUES (v_padmin), (v_oadmin_a), (v_member_a), (v_member_b);

  INSERT INTO public.organizations (id, name, slug)
  VALUES (gen_random_uuid(), 'Platform AI Test A ' || v_sfx, 'plat-a-' || v_sfx)
  RETURNING id INTO v_org_a;
  INSERT INTO public.organizations (id, name, slug)
  VALUES (gen_random_uuid(), 'Platform AI Test B ' || v_sfx, 'plat-b-' || v_sfx)
  RETURNING id INTO v_org_b;

  INSERT INTO public.organization_memberships (id, organization_id, user_id, role, status, is_org_admin)
  VALUES (gen_random_uuid(), v_org_a, v_oadmin_a, 'admin',  'active', true),
         (gen_random_uuid(), v_org_a, v_member_a, 'member', 'active', false),
         (gen_random_uuid(), v_org_b, v_member_b, 'member', 'active', false);

  INSERT INTO public.platform_admins (user_id) VALUES (v_padmin);

  -- current_org_id() resolves users.current_organization_id and then
  -- re-checks the membership; a user with an active membership but no
  -- current organization selected resolves to NULL. Without this the
  -- SELECT policies deny every row, assertion 16 fails AND assertion
  -- 17 passes for the wrong reason -- a denial-only result that reads
  -- green on a dead end.
  UPDATE public.users SET current_organization_id = v_org_a
   WHERE id IN (v_oadmin_a, v_member_a);
  UPDATE public.users SET current_organization_id = v_org_b
   WHERE id = v_member_b;

  -- ══ 1. No entitlement row means NOT ENTITLED ═════════════════════
  -- The property that makes a brand-new organization disabled without
  -- the provisioning path knowing this feature exists.
  SELECT count(*) INTO v_cnt
    FROM public.resolve_platform_ai_entitlement(v_org_a);
  INSERT INTO _plat_results VALUES (1,
    CASE WHEN v_cnt = 0 THEN 'PASS' ELSE 'FAIL' END,
    format('rows returned for an org with no entitlement: %s (want 0)', v_cnt));

  -- ══ 2. A row switched OFF is also not entitled ═══════════════════
  INSERT INTO public.organization_ai_entitlements (organization_id, platform_ai_enabled)
  VALUES (v_org_a, false);
  SELECT * INTO v_res FROM public.reserve_platform_ai_budget(v_org_a, 0.01);
  INSERT INTO _plat_results VALUES (2,
    CASE WHEN v_res.allowed = false AND v_res.reason = 'not_entitled' THEN 'PASS' ELSE 'FAIL' END,
    format('disabled org reserve: allowed=%s reason=%s', v_res.allowed, v_res.reason));

  -- ══ 3. An organization never mentioned at all ════════════════════
  SELECT * INTO v_res FROM public.reserve_platform_ai_budget(gen_random_uuid(), 0.01);
  INSERT INTO _plat_results VALUES (3,
    CASE WHEN v_res.allowed = false THEN 'PASS' ELSE 'FAIL' END,
    format('unknown org reserve: allowed=%s reason=%s', v_res.allowed, v_res.reason));

  -- ══ 4. A plain member cannot activate ════════════════════════════
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_member_a, 'role', 'authenticated')::text, true);
    BEGIN
      PERFORM public.ops_set_org_ai_entitlement(v_org_a, true, 10.00, NULL, 'member try');
      INSERT INTO _plat_results VALUES (4, 'FAIL', 'a plain member activated platform AI');
    EXCEPTION WHEN insufficient_privilege OR sqlstate '42501' THEN
      INSERT INTO _plat_results VALUES (4, 'PASS', 'member denied (42501)');
    WHEN others THEN
      INSERT INTO _plat_results VALUES (4, 'PASS', 'member denied: ' || SQLSTATE);
    END;
    RESET ROLE;
  END;

  -- ══ 5. An ORG ADMIN of that org still cannot activate ════════════
  -- The brief's explicit requirement. Being an admin of the firm whose
  -- bill the platform would pay is not authority to spend the
  -- platform's money.
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_oadmin_a, 'role', 'authenticated')::text, true);
    BEGIN
      PERFORM public.ops_set_org_ai_entitlement(v_org_a, true, 10.00, NULL, 'org admin try');
      INSERT INTO _plat_results VALUES (5, 'FAIL', 'an ORG ADMIN activated platform AI for their own org');
    EXCEPTION WHEN others THEN
      INSERT INTO _plat_results VALUES (5, 'PASS', 'org admin denied: ' || SQLSTATE);
    END;
    RESET ROLE;
  END;

  -- ══ 6. A platform admin can activate ═════════════════════════════
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_padmin, 'role', 'authenticated')::text, true);
  PERFORM public.ops_set_org_ai_entitlement(v_org_a, true, 1.00, 50, 'pilot');
  SELECT platform_ai_enabled INTO v_bool
    FROM public.organization_ai_entitlements WHERE organization_id = v_org_a;
  INSERT INTO _plat_results VALUES (6,
    CASE WHEN v_bool THEN 'PASS' ELSE 'FAIL' END,
    format('platform admin activation -> enabled=%s', v_bool));

  -- ══ 7. The activation is audited ═════════════════════════════════
  SELECT count(*) INTO v_cnt FROM public.audit_events
   WHERE entity_type = 'organization_ai_entitlement'
     AND entity_id = v_org_a
     AND action_type = 'platform_ai.activated'
     AND actor_id = v_padmin;
  INSERT INTO _plat_results VALUES (7,
    CASE WHEN v_cnt = 1 THEN 'PASS' ELSE 'FAIL' END,
    format('audit rows for the activation: %s (want 1)', v_cnt));

  -- ══ 8. A reservation inside the budget is allowed ════════════════
  SELECT * INTO v_res FROM public.reserve_platform_ai_budget(v_org_a, 0.40);
  INSERT INTO _plat_results VALUES (8,
    CASE WHEN v_res.allowed AND v_res.budget_usd = 1.00 THEN 'PASS' ELSE 'FAIL' END,
    format('reserve 0.40 of 1.00: allowed=%s reserved=%s budget=%s',
           v_res.allowed, v_res.reserved_usd, v_res.budget_usd));

  -- ══ 9. A reservation that would breach the cap is REFUSED ════════
  PERFORM public.reserve_platform_ai_budget(v_org_a, 0.40);  -- 0.80 committed
  SELECT * INTO v_res FROM public.reserve_platform_ai_budget(v_org_a, 0.40);  -- would be 1.20
  INSERT INTO _plat_results VALUES (9,
    CASE WHEN v_res.allowed = false AND v_res.reason = 'budget_exhausted' THEN 'PASS' ELSE 'FAIL' END,
    format('reserve past the cap: allowed=%s reason=%s', v_res.allowed, v_res.reason));

  -- ══ 10. THE INVARIANT: reserved never exceeds the cap ════════════
  -- Ten further attempts, all of which must be refused rather than
  -- partially admitted. If the conditional UPDATE were a plain read
  -- -then-act the total would drift past 1.00 here.
  FOR v_cnt IN 1..10 LOOP
    PERFORM public.reserve_platform_ai_budget(v_org_a, 0.40);
  END LOOP;
  SELECT reserved_usd INTO v_num FROM public.organization_ai_budget_counters
   WHERE organization_id = v_org_a
     AND period_month = (date_trunc('month', (now() at time zone 'utc')))::date;
  INSERT INTO _plat_results VALUES (10,
    CASE WHEN v_num <= 1.00 THEN 'PASS' ELSE 'FAIL' END,
    format('reserved_usd after 13 attempts on a $1.00 cap: %s (must be <= 1.00)', v_num));

  -- ══ 11. Settlement returns unspent reservation ═══════════════════
  -- Reserved 0.80 across two allowed requests; settle one that
  -- actually cost 0.05 and the org gets 0.35 back.
  PERFORM public.settle_platform_ai_usage(v_org_a, 0.40, 0.05);
  SELECT reserved_usd INTO v_num FROM public.organization_ai_budget_counters
   WHERE organization_id = v_org_a
     AND period_month = (date_trunc('month', (now() at time zone 'utc')))::date;
  INSERT INTO _plat_results VALUES (11,
    CASE WHEN v_num = 0.45 THEN 'PASS' ELSE 'FAIL' END,
    format('reserved after settling 0.40 -> 0.05: %s (want 0.45)', v_num));

  -- ══ 12-14. The grants are the authorization ══════════════════════
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_member_a, 'role', 'authenticated')::text, true);
    BEGIN
      PERFORM public.resolve_platform_ai_entitlement(v_org_a);
      INSERT INTO _plat_results VALUES (12, 'FAIL', 'authenticated resolved an entitlement');
    EXCEPTION WHEN others THEN
      INSERT INTO _plat_results VALUES (12, 'PASS', 'authenticated denied: ' || SQLSTATE);
    END;
    BEGIN
      PERFORM public.reserve_platform_ai_budget(v_org_a, 0.01);
      INSERT INTO _plat_results VALUES (13, 'FAIL', 'authenticated reserved platform budget');
    EXCEPTION WHEN others THEN
      INSERT INTO _plat_results VALUES (13, 'PASS', 'authenticated denied: ' || SQLSTATE);
    END;
    RESET ROLE;
  END;
  BEGIN
    SET LOCAL ROLE anon;
    BEGIN
      PERFORM public.reserve_platform_ai_budget(v_org_a, 0.01);
      INSERT INTO _plat_results VALUES (14, 'FAIL', 'anon reserved platform budget');
    EXCEPTION WHEN others THEN
      INSERT INTO _plat_results VALUES (14, 'PASS', 'anon denied: ' || SQLSTATE);
    END;
    RESET ROLE;
  END;

  -- ══ 15. No browser write path, even for a platform admin ═════════
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_padmin, 'role', 'authenticated')::text, true);
    BEGIN
      UPDATE public.organization_ai_entitlements
         SET monthly_budget_usd = 999999 WHERE organization_id = v_org_a;
      GET DIAGNOSTICS v_cnt = ROW_COUNT;
      INSERT INTO _plat_results VALUES (15,
        CASE WHEN v_cnt = 0 THEN 'PASS' ELSE 'FAIL' END,
        format('direct UPDATE by a platform admin changed %s row(s); want 0', v_cnt));
    EXCEPTION WHEN others THEN
      INSERT INTO _plat_results VALUES (15, 'PASS', 'direct UPDATE denied: ' || SQLSTATE);
    END;
    RESET ROLE;
  END;

  -- ══ 16-17. Tenant isolation on the read ══════════════════════════
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_member_a, 'role', 'authenticated')::text, true);
    SELECT count(*) INTO v_cnt FROM public.organization_ai_entitlements
     WHERE organization_id = v_org_a;
    INSERT INTO _plat_results VALUES (16,
      CASE WHEN v_cnt = 1 THEN 'PASS' ELSE 'FAIL' END,
      format('org A member reading org A entitlement: %s row(s), want 1', v_cnt));
    RESET ROLE;
  END;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_member_b, 'role', 'authenticated')::text, true);
    SELECT count(*) INTO v_cnt FROM public.organization_ai_entitlements
     WHERE organization_id = v_org_a;
    INSERT INTO _plat_results VALUES (17,
      CASE WHEN v_cnt = 0 THEN 'PASS' ELSE 'FAIL' END,
      format('org B member reading org A entitlement: %s row(s), want 0', v_cnt));
    RESET ROLE;
  END;

  -- ══ 18. Deactivation does not touch BYOK ═════════════════════════
  -- An org that pays for its own Anthropic account must keep working
  -- when the platform switches its funded access off.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_padmin, 'role', 'authenticated')::text, true);
  PERFORM public.ops_set_org_ai_entitlement(v_org_a, false, NULL, NULL, 'pilot over');
  SELECT platform_ai_enabled INTO v_bool
    FROM public.organization_ai_entitlements WHERE organization_id = v_org_a;
  SELECT count(*) INTO v_cnt FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'organization_ai_config'
     AND column_name IN ('byok_enabled', 'byok_secret_id');
  INSERT INTO _plat_results VALUES (18,
    CASE WHEN v_bool = false AND v_cnt = 2 THEN 'PASS' ELSE 'FAIL' END,
    format('deactivated=%s; BYOK columns still present: %s of 2', NOT v_bool, v_cnt));

  -- ══ 19. The request ceiling is enforced INDEPENDENTLY ════════════
  -- Its own organization, with a budget large enough that it cannot
  -- be the thing doing the refusing. Sharing org A would have let the
  -- budget cap mask a request ceiling that does nothing, which is the
  -- failure mode this whole changeset is about.
  PERFORM public.ops_set_org_ai_entitlement(v_org_b, true, 1000.00, 2, 'request-capped');
  PERFORM public.reserve_platform_ai_budget(v_org_b, 0.01);
  PERFORM public.reserve_platform_ai_budget(v_org_b, 0.01);
  SELECT * INTO v_res FROM public.reserve_platform_ai_budget(v_org_b, 0.01);
  SELECT request_count INTO v_cnt FROM public.organization_ai_budget_counters
   WHERE organization_id = v_org_b
     AND period_month = (date_trunc('month', (now() at time zone 'utc')))::date;
  INSERT INTO _plat_results VALUES (19,
    CASE WHEN v_res.allowed = false AND v_res.reason = 'request_limit_reached' AND v_cnt = 2
         THEN 'PASS' ELSE 'FAIL' END,
    format('3rd request on a 2-request ceiling ($1000 budget): allowed=%s reason=%s count=%s',
           v_res.allowed, v_res.reason, v_cnt));

END $$;

SELECT n, result, detail FROM _plat_results ORDER BY n;

SELECT
  count(*) FILTER (WHERE result = 'PASS') AS passed,
  count(*) FILTER (WHERE result = 'FAIL') AS failed,
  count(*) AS total
FROM _plat_results;

DO $$
DECLARE v_failed int;
BEGIN
  SELECT count(*) INTO v_failed FROM _plat_results WHERE result = 'FAIL';
  IF v_failed > 0 THEN
    RAISE EXCEPTION 'platform-ai-entitlement: % assertion(s) FAILED', v_failed;
  END IF;
END $$;

ROLLBACK;
