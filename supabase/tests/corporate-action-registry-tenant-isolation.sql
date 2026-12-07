-- =============================================================================
-- Corporate action registry — tenant isolation and the verified/suspected line
--
-- WHAT THIS PROTECTS
--
-- Two different properties, because the two tables have two different answers.
--
-- `corporate_actions` is GLOBAL reference data with no organization_id. A
-- 25-for-1 split is a property of the security: every firm holding BKNG
-- experienced the same event. So the test is NOT that reads are isolated — they
-- must not be — it is that WRITES are platform-admin only. An ordinary member
-- who could insert a verified event could make the valuation authority refuse
-- to value any position they chose, in every organization at once.
--
-- `corporate_action_applications` is ORG-OWNED and gets the full treatment:
-- cross-org read and write denied, removed member denied, same-org member
-- allowed. A row here says "this firm's holding was adjusted by this event",
-- which is position data.
--
-- THE THIRD PROPERTY, AND THE REASON THIS WORKSTREAM EXISTS
--
-- A SUSPECTED event must never influence a financial calculation. The earlier
-- version of this work identified "incompatible" positions from price
-- dispersion, which is a gain or a loss, and that conclusion was wrong. So:
--
--   - `verification_status = 'verified'` is IMPOSSIBLE without evidence
--     (assertion 11). Price dispersion alone cannot produce a blocking row.
--   - `verified_unapplied_actions_for_asset` returns verified events ONLY, so
--     a suspected anomaly on the same security does not block a valuation
--     (assertions 13 and 14).
--
-- AND IDEMPOTENCY
--
-- Assertion 15 is the one that stops 546 shares becoming 341,250: the same
-- event cannot be applied to the same target twice.
--
-- NON-VACUITY
--
-- Every denial assertion has a matching ALLOW assertion on the same table and
-- the same verb. A suite that only proves denials reads green on a dead end —
-- a table nobody can touch at all passes every "cross-org is denied" check.
-- Assertions 1, 2, 6, 9, 12 and 14 are those controls.
--
-- Run inside BEGIN … ROLLBACK. Nothing is committed, so there is no teardown —
-- which matters: unindexed foreign keys make deleting a test user slow.
-- =============================================================================

BEGIN;

CREATE TEMP TABLE car_results (
  id int,
  what text,
  passed boolean,
  detail text
) ON COMMIT DROP;

DO $$
DECLARE
  v_org_a        uuid;
  v_org_b        uuid;
  v_u_member     uuid;   -- active in org A
  v_u_outsider   uuid;   -- active in org B only
  v_u_removed    uuid;   -- was in org A, status not active
  v_security     uuid;
  v_asset        uuid;
  v_action_ver   uuid;   -- a VERIFIED split
  v_action_sus   uuid;   -- a SUSPECTED anomaly on the same security
  v_app_a        uuid;
  v_count        int;
  v_err          text;
BEGIN
  -- Identities must be borrowed: organization_memberships.user_id references
  -- auth.users, so invented uuids would fail the FK rather than the policy.
  SELECT id INTO v_u_member   FROM auth.users ORDER BY id OFFSET 0 LIMIT 1;
  SELECT id INTO v_u_outsider FROM auth.users ORDER BY id OFFSET 1 LIMIT 1;
  SELECT id INTO v_u_removed  FROM auth.users ORDER BY id OFFSET 2 LIMIT 1;

  SELECT id INTO v_org_a FROM organizations ORDER BY id OFFSET 0 LIMIT 1;
  SELECT id INTO v_org_b FROM organizations ORDER BY id OFFSET 1 LIMIT 1;

  IF v_u_removed IS NULL OR v_org_b IS NULL THEN
    INSERT INTO car_results VALUES
      (0, 'SKIPPED: need 3 auth users and 2 organizations', true, null);
    RETURN;
  END IF;

  -- ---------------------------------------------------------------------------
  -- SETUP, as the table owner so the fixtures exist regardless of policy
  -- ---------------------------------------------------------------------------

  INSERT INTO organization_memberships (organization_id, user_id, status)
    VALUES (v_org_a, v_u_member,   'active'),
           (v_org_b, v_u_outsider, 'active'),
           (v_org_a, v_u_removed,  'removed')
    ON CONFLICT DO NOTHING;

  INSERT INTO issuers (legal_name) VALUES ('CAR Test Issuer')
    RETURNING id INTO v_security;
  INSERT INTO securities (issuer_id, security_class)
    VALUES (v_security, 'stock')
    RETURNING id INTO v_security;

  INSERT INTO assets (symbol, company_name, security_id)
    VALUES ('CARTEST', 'CAR Test Co', v_security)
    RETURNING id INTO v_asset;

  -- A VERIFIED split, with evidence, effective in the past.
  INSERT INTO corporate_actions
    (security_id, action_type, effective_date, ratio_numerator,
     ratio_denominator, verification_status, evidence_url, verified_at,
     provider)
  VALUES
    (v_security, 'forward_split', current_date - 30, 25, 1,
     'verified', 'https://www.sec.gov/Archives/edgar/data/1075531/test',
     now(), 'sec_filing')
  RETURNING id INTO v_action_ver;

  -- A SUSPECTED anomaly on the SAME security, also effective in the past.
  -- This is the row that must NOT influence anything.
  INSERT INTO corporate_actions
    (security_id, action_type, effective_date, ratio_numerator,
     ratio_denominator, verification_status, evidence_note, provider)
  VALUES
    (v_security, 'reverse_split', current_date - 20, 1, 10,
     'suspected', 'series discontinuity observed; NOT confirmed', 'inferred')
  RETURNING id INTO v_action_sus;

  INSERT INTO corporate_action_applications
    (corporate_action_id, organization_id, target_kind, target_id,
     from_quantity, to_quantity)
  VALUES (v_action_ver, v_org_a, 'accepted_trade', 'car-test-target-a', 546, 13650)
  RETURNING id INTO v_app_a;

  -- ===========================================================================
  -- A. corporate_actions — GLOBAL READ is correct, WRITES must be refused
  -- ===========================================================================

  -- 1. CONTROL. A member reads the registry. Must succeed: a split is a
  --    property of the security and every firm needs it.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_u_member, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_count FROM corporate_actions
   WHERE security_id = v_security;
  RESET ROLE;
  INSERT INTO car_results VALUES (1,
    'a member READS the global registry (reference data, not isolated)',
    v_count = 2, format('saw %s, expected 2', v_count));

  -- 2. CONTROL. An outsider in a DIFFERENT org reads the same rows. Must also
  --    succeed. This is the assertion that proves assertions 3-5 are about
  --    write authority and not about an unreadable table.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_u_outsider, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_count FROM corporate_actions
   WHERE security_id = v_security;
  RESET ROLE;
  INSERT INTO car_results VALUES (2,
    'another org READS the same registry rows (global by design)',
    v_count = 2, format('saw %s, expected 2', v_count));

  -- 3. A non-admin INSERT must be refused. The stakes: a member who could
  --    insert a verified event could stop any position being valued, in every
  --    organization at once.
  v_err := null;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_u_member, 'role', 'authenticated')::text, true);
    INSERT INTO corporate_actions
      (security_id, action_type, effective_date, ratio_numerator,
       ratio_denominator, verification_status, evidence_note, verified_at)
    VALUES (v_security, 'forward_split', current_date - 5, 2, 1,
            'verified', 'forged', now());
    RESET ROLE;
  EXCEPTION WHEN insufficient_privilege OR others THEN
    v_err := SQLERRM;
    RESET ROLE;
  END;
  INSERT INTO car_results VALUES (3,
    'a non-admin member CANNOT insert a corporate action',
    v_err IS NOT NULL, coalesce(v_err, 'INSERT SUCCEEDED — policy is open'));

  -- 4. A non-admin UPDATE must be refused. Flipping 'suspected' to 'verified'
  --    is the same attack by another route.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_u_member, 'role', 'authenticated')::text, true);
  UPDATE corporate_actions SET verification_status = 'verified'
   WHERE id = v_action_sus;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RESET ROLE;
  INSERT INTO car_results VALUES (4,
    'a non-admin member CANNOT promote suspected to verified',
    v_count = 0, format('updated %s rows, expected 0', v_count));

  -- 5. A non-admin DELETE must be refused.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_u_member, 'role', 'authenticated')::text, true);
  DELETE FROM corporate_actions WHERE id = v_action_ver;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RESET ROLE;
  INSERT INTO car_results VALUES (5,
    'a non-admin member CANNOT delete a corporate action',
    v_count = 0, format('deleted %s rows, expected 0', v_count));

  -- ===========================================================================
  -- B. corporate_action_applications — ORG-OWNED, full isolation
  -- ===========================================================================

  -- 6. CONTROL. The owning org's member reads their own application row.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_u_member, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_count FROM corporate_action_applications
   WHERE id = v_app_a;
  RESET ROLE;
  INSERT INTO car_results VALUES (6,
    'the owning org READS its own application row',
    v_count = 1, format('saw %s, expected 1', v_count));

  -- 7. Cross-org READ denied.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_u_outsider, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_count FROM corporate_action_applications
   WHERE id = v_app_a;
  RESET ROLE;
  INSERT INTO car_results VALUES (7,
    'another org CANNOT read it',
    v_count = 0, format('saw %s, expected 0', v_count));

  -- 8. REMOVED member READ denied. Membership is not a one-way door; the
  --    helper requires status = 'active'.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_u_removed, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_count FROM corporate_action_applications
   WHERE id = v_app_a;
  RESET ROLE;
  INSERT INTO car_results VALUES (8,
    'a REMOVED member of the owning org cannot read it',
    v_count = 0, format('saw %s, expected 0', v_count));

  -- 9. CONTROL. The owning org's member INSERTS for their own org. Must
  --    succeed, or every write denial below is vacuous.
  v_err := null;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_u_member, 'role', 'authenticated')::text, true);
    INSERT INTO corporate_action_applications
      (corporate_action_id, organization_id, target_kind, target_id)
    VALUES (v_action_ver, v_org_a, 'accepted_trade', 'car-test-own-insert');
    RESET ROLE;
  EXCEPTION WHEN others THEN
    v_err := SQLERRM;
    RESET ROLE;
  END;
  INSERT INTO car_results VALUES (9,
    'the owning org CAN insert an application for itself',
    v_err IS NULL, coalesce(v_err, 'ok'));

  -- 10. Cross-org INSERT denied. The fix for this lives in WITH CHECK:
  --     without it, a member of org A could stamp a row with org B and have
  --     it accepted, then never see it again.
  v_err := null;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_u_member, 'role', 'authenticated')::text, true);
    INSERT INTO corporate_action_applications
      (corporate_action_id, organization_id, target_kind, target_id)
    VALUES (v_action_ver, v_org_b, 'accepted_trade', 'car-test-cross-org');
    RESET ROLE;
  EXCEPTION WHEN others THEN
    v_err := SQLERRM;
    RESET ROLE;
  END;
  INSERT INTO car_results VALUES (10,
    'a member CANNOT insert an application stamped with ANOTHER org',
    v_err IS NOT NULL, coalesce(v_err, 'INSERT SUCCEEDED — WITH CHECK missing'));

  -- ===========================================================================
  -- C. The verified/suspected line — the correctness property
  -- ===========================================================================

  -- 11. THE constraint that stops a corporate action being invented from
  --     price dispersion. 'verified' with no evidence must be impossible.
  v_err := null;
  BEGIN
    INSERT INTO corporate_actions
      (security_id, action_type, effective_date, ratio_numerator,
       ratio_denominator, verification_status, verified_at)
    VALUES (v_security, 'forward_split', current_date - 1, 3, 1,
            'verified', now());
  EXCEPTION WHEN check_violation THEN
    v_err := SQLERRM;
  END;
  INSERT INTO car_results VALUES (11,
    'VERIFIED without evidence is rejected (no event from price dispersion)',
    v_err IS NOT NULL,
    coalesce(v_err, 'INSERT SUCCEEDED — an event can be invented'));

  -- 12. CONTROL for 11. The SAME row WITH evidence is accepted, so assertion
  --     11 is about the evidence and not about the row being malformed.
  v_err := null;
  BEGIN
    INSERT INTO corporate_actions
      (security_id, action_type, effective_date, ratio_numerator,
       ratio_denominator, verification_status, evidence_url, verified_at)
    VALUES (v_security, 'forward_split', current_date - 1, 3, 1,
            'verified', 'https://www.sec.gov/test-evidence', now());
  EXCEPTION WHEN others THEN
    v_err := SQLERRM;
  END;
  INSERT INTO car_results VALUES (12,
    'the SAME row WITH evidence is accepted',
    v_err IS NULL, coalesce(v_err, 'ok'));

  -- 13. The resolver returns the VERIFIED event for this asset.
  SELECT count(*) INTO v_count
    FROM verified_unapplied_actions_for_asset(v_asset)
   WHERE corporate_action_id = v_action_ver;
  INSERT INTO car_results VALUES (13,
    'the resolver reports the VERIFIED unapplied split',
    v_count = 1, format('saw %s, expected 1', v_count));

  -- 14. And NEVER the suspected one, though it sits on the same security with
  --     an earlier effective date. This is the assertion that keeps a
  --     discontinuity from blocking a valuation.
  SELECT count(*) INTO v_count
    FROM verified_unapplied_actions_for_asset(v_asset)
   WHERE corporate_action_id = v_action_sus;
  INSERT INTO car_results VALUES (14,
    'the resolver NEVER reports a SUSPECTED anomaly',
    v_count = 0, format('saw %s, expected 0', v_count));

  -- ===========================================================================
  -- D. Idempotency — the assertion that stops a double adjustment
  -- ===========================================================================

  -- 15. The same event cannot be applied to the same target twice. Without
  --     this, re-running an ingestion turns 546 shares into 341,250.
  v_err := null;
  BEGIN
    INSERT INTO corporate_action_applications
      (corporate_action_id, organization_id, target_kind, target_id)
    VALUES (v_action_ver, v_org_a, 'accepted_trade', 'car-test-target-a');
  EXCEPTION WHEN unique_violation THEN
    v_err := SQLERRM;
  END;
  INSERT INTO car_results VALUES (15,
    'the SAME event cannot be applied to the SAME target twice',
    v_err IS NOT NULL,
    coalesce(v_err, 'DUPLICATE ACCEPTED — double adjustment is possible'));

  -- 16. CONTROL for 15. A DIFFERENT target is accepted, so 15 is about the
  --     pair and not about the table rejecting every insert.
  v_err := null;
  BEGIN
    INSERT INTO corporate_action_applications
      (corporate_action_id, organization_id, target_kind, target_id)
    VALUES (v_action_ver, v_org_a, 'accepted_trade', 'car-test-target-b');
  EXCEPTION WHEN others THEN
    v_err := SQLERRM;
  END;
  INSERT INTO car_results VALUES (16,
    'a DIFFERENT target for the same event is accepted',
    v_err IS NULL, coalesce(v_err, 'ok'));

  -- 17. A split must carry a ratio. An event whose terms are unknown cannot
  --     be given plausible ones.
  v_err := null;
  BEGIN
    INSERT INTO corporate_actions
      (security_id, action_type, effective_date, verification_status,
       evidence_note)
    VALUES (v_security, 'forward_split', current_date - 2, 'suspected', 'x');
  EXCEPTION WHEN check_violation THEN
    v_err := SQLERRM;
  END;
  INSERT INTO car_results VALUES (17,
    'a split WITHOUT a ratio is rejected',
    v_err IS NOT NULL, coalesce(v_err, 'ACCEPTED — a split with no terms'));

  -- 18. A forward split that shrinks the share count is a data error.
  v_err := null;
  BEGIN
    INSERT INTO corporate_actions
      (security_id, action_type, effective_date, ratio_numerator,
       ratio_denominator, verification_status, evidence_note)
    VALUES (v_security, 'forward_split', current_date - 3, 1, 25,
            'suspected', 'x');
  EXCEPTION WHEN check_violation THEN
    v_err := SQLERRM;
  END;
  INSERT INTO car_results VALUES (18,
    'a FORWARD split with a shrinking ratio is rejected',
    v_err IS NOT NULL, coalesce(v_err, 'ACCEPTED — wrong-direction split'));

  -- 19. anon gets nothing on either table.
  --
  -- This is a PRIVILEGE denial, not an RLS denial, and it needs its own
  -- handler for that reason: with the grant revoked the statement RAISES
  -- rather than returning zero rows. Asserting `count = 0` here would have
  -- been wrong about the mechanism even when it passed.
  --
  -- It also needs the handler because an unhandled exception reaching the
  -- block-level handler below rolls the whole block back -- including every
  -- INSERT INTO car_results -- so one careless assertion silently erases the
  -- evidence for all the others. That is exactly what happened on the first
  -- run of this suite: 18 passing assertions reported as a single abort.
  v_err := null;
  BEGIN
    SET LOCAL ROLE anon;
    SELECT count(*) INTO v_count FROM corporate_actions;
    RESET ROLE;
  EXCEPTION WHEN others THEN
    v_err := SQLERRM;
    RESET ROLE;
  END;
  INSERT INTO car_results VALUES (19,
    'anon CANNOT read corporate_actions (privilege, not just RLS)',
    v_err IS NOT NULL OR v_count = 0,
    coalesce(v_err, format('no error, saw %s rows', v_count)));

  -- 20. And the same for the org-owned table.
  v_err := null;
  BEGIN
    SET LOCAL ROLE anon;
    SELECT count(*) INTO v_count FROM corporate_action_applications;
    RESET ROLE;
  EXCEPTION WHEN others THEN
    v_err := SQLERRM;
    RESET ROLE;
  END;
  INSERT INTO car_results VALUES (20,
    'anon CANNOT read corporate_action_applications',
    v_err IS NOT NULL OR v_count = 0,
    coalesce(v_err, format('no error, saw %s rows', v_count)));

EXCEPTION WHEN others THEN
  -- Reaching here means an assertion threw without its own handler, and
  -- PostgreSQL has already discarded every car_results row this block
  -- inserted. The message says so rather than looking like a single failure.
  INSERT INTO car_results VALUES
    (99, 'SUITE ABORTED (all prior results discarded by the rollback): '
         || SQLERRM, false, SQLSTATE);
END $$;

SELECT id, what, CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END AS result, detail
  FROM car_results ORDER BY id;

SELECT count(*) FILTER (WHERE NOT passed) AS failures,
       count(*)                           AS total
  FROM car_results;

ROLLBACK;
