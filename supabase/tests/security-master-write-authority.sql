-- =============================================================================
-- Security master write authority and anon denial
--
-- Guards the RLS posture created by
-- supabase/migrations/20261203030000_security_master_identity_tables.sql.
--
-- RUN THIS AFTER THE MIGRATION IS APPLIED, not before. The tables do not
-- exist in production at the time this file was written, so running it first
-- fails at the first statement with "relation does not exist" -- which is the
-- correct and informative failure, not a false pass.
--
-- ── Why a write-authority test rather than a tenant-isolation test ─────────
--
-- `issuers`, `issuer_names`, `securities` and `security_relationships` are
-- GLOBAL reference data with no `organization_id` -- the documented exception
-- in CLAUDE.md rule 5. There is no tenant boundary to cross, and that is
-- precisely the risk: one bad row is read by every organization.
--
-- A tenant-writable issuer graph is also a cross-tenant inference channel. If
-- org A can insert a `security_relationships` row and observe a unique
-- violation, it learns that someone else already registered that pair. So the
-- correct posture is that NO tenant writes reference data, and this file
-- proves it.
--
-- ── Why the write privileges are GRANTED ──────────────────────────────────
--
-- The migration grants INSERT/UPDATE/DELETE on all four tables to
-- `authenticated` on purpose, so that the POLICY is what denies rather than a
-- missing privilege.
--
-- If the grant were absent, assertions 4 through 9 below would fail with
-- `permission denied for table issuers` and pass for the wrong reason. The
-- policy could then be renamed, inverted or deleted and this suite would stay
-- green. Granting the privilege and denying by policy is what makes these
-- assertions able to observe their own failure mode.
--
-- ── Expected results ──────────────────────────────────────────────────────
--
--   AFTER the migration:   12 PASS, 0 FAIL.
--
--   To prove non-vacuity, replace one write policy's predicate with `true`:
--
--       drop policy issuers_insert_platform_admin on public.issuers;
--       create policy issuers_insert_platform_admin on public.issuers
--         for insert to authenticated with check (true);
--
--   Assertion 4 MUST then fail. Note that DROPPING the policy instead does
--   NOT work as an injection: with RLS enabled and no INSERT policy the
--   default is deny, so dropping it closes the gate harder. Swapping the
--   predicate is the injection that distinguishes grant from policy.
--
-- Everything runs inside a transaction that is ROLLED BACK. No row survives,
-- including the throwaway auth user.
-- =============================================================================

begin;

do $$
declare
  v_plain   uuid := gen_random_uuid();
  v_admin   uuid := gen_random_uuid();
  v_issuer  uuid := gen_random_uuid();
  v_sec_a   uuid := gen_random_uuid();
  v_sec_c   uuid := gen_random_uuid();
  v_count   integer;
  v_pass    integer := 0;
  v_fail    integer := 0;
begin
  raise notice '';
  raise notice '=== Security master write authority ===';

  -- ---------------------------------------------------------------------
  -- Fixture. Two auth users; only one is a platform admin.
  -- ---------------------------------------------------------------------
  insert into auth.users (id, email, encrypted_password, email_confirmed_at,
                          created_at, updated_at, aud, role)
    values (v_plain, 'secmaster-plain@example.test', '', now(), now(), now(),
            'authenticated', 'authenticated'),
           (v_admin, 'secmaster-admin@example.test', '', now(), now(), now(),
            'authenticated', 'authenticated');

  insert into public.platform_admins (user_id) values (v_admin);

  -- Seeded with elevated rights so the assertions below test the POLICY and
  -- not the fixture.
  insert into public.issuers (id, name, country, confidence)
    values (v_issuer, 'Secmaster Test Issuer', 'US', 'verified');
  insert into public.securities (id, issuer_id, class_label, security_class, confidence)
    values (v_sec_a, v_issuer, 'Class A', 'stock', 'verified'),
           (v_sec_c, v_issuer, 'Class C', 'stock', 'verified');

  -- ---------------------------------------------------------------------
  -- 1-3. DENY anon. No grant at all, so this must fail on privilege.
  -- ---------------------------------------------------------------------
  begin
    set local role anon;
    select count(*) into v_count from public.issuers;
    reset role;
    v_fail := v_fail + 1;
    raise notice 'FAIL 1: anon read % issuer row(s)', v_count;
  exception when others then
    reset role;
    v_pass := v_pass + 1;
    raise notice 'PASS 1: anon cannot read issuers (%)', sqlstate;
  end;

  begin
    set local role anon;
    select count(*) into v_count from public.securities;
    reset role;
    v_fail := v_fail + 1;
    raise notice 'FAIL 2: anon read % securities row(s)', v_count;
  exception when others then
    reset role;
    v_pass := v_pass + 1;
    raise notice 'PASS 2: anon cannot read securities (%)', sqlstate;
  end;

  begin
    set local role anon;
    select count(*) into v_count from public.security_relationships;
    reset role;
    v_fail := v_fail + 1;
    raise notice 'FAIL 3: anon read % relationship row(s)', v_count;
  exception when others then
    reset role;
    v_pass := v_pass + 1;
    raise notice 'PASS 3: anon cannot read security_relationships (%)', sqlstate;
  end;

  -- ---------------------------------------------------------------------
  -- 4-6. DENY a plain authenticated user every write on issuers.
  --
  -- INSERT raises. UPDATE and DELETE do NOT raise under RLS -- a false
  -- USING clause makes the rows invisible to the statement, which then
  -- succeeds having touched nothing. So the assertion is on ROW_COUNT,
  -- which is the stronger claim anyway.
  -- ---------------------------------------------------------------------
  begin
    execute format('set local request.jwt.claims = %L',
      json_build_object('sub', v_plain, 'role', 'authenticated')::text);
    set local role authenticated;
    insert into public.issuers (name) values ('Rogue Issuer');
    get diagnostics v_count = row_count;
    reset role;
  exception when others then reset role; v_count := 0;
  end;
  if v_count = 0 then
    v_pass := v_pass + 1;
    raise notice 'PASS 4: a plain user cannot insert an issuer';
  else
    v_fail := v_fail + 1;
    raise notice 'FAIL 4: UNAUTHORIZED WRITE, % issuer row(s) inserted', v_count;
  end if;

  begin
    execute format('set local request.jwt.claims = %L',
      json_build_object('sub', v_plain, 'role', 'authenticated')::text);
    set local role authenticated;
    update public.issuers set name = 'Hijacked' where id = v_issuer;
    get diagnostics v_count = row_count;
    reset role;
  exception when others then reset role; v_count := 0;
  end;
  if v_count = 0 then
    v_pass := v_pass + 1;
    raise notice 'PASS 5: a plain user cannot rename an issuer';
  else
    v_fail := v_fail + 1;
    raise notice 'FAIL 5: UNAUTHORIZED WRITE, % issuer row(s) renamed', v_count;
  end if;

  begin
    execute format('set local request.jwt.claims = %L',
      json_build_object('sub', v_plain, 'role', 'authenticated')::text);
    set local role authenticated;
    delete from public.issuers where id = v_issuer;
    get diagnostics v_count = row_count;
    reset role;
  exception when others then reset role; v_count := 0;
  end;
  if v_count = 0 then
    v_pass := v_pass + 1;
    raise notice 'PASS 6: a plain user cannot delete an issuer';
  else
    v_fail := v_fail + 1;
    raise notice 'FAIL 6: UNAUTHORIZED WRITE, % issuer row(s) deleted', v_count;
  end if;

  -- ---------------------------------------------------------------------
  -- 7-9. DENY a plain authenticated user a write on each other table.
  --
  -- 9 is the inference channel: creating a relationship between two share
  -- classes is how a tenant would learn, or assert, that two listings are
  -- the same security.
  -- ---------------------------------------------------------------------
  begin
    execute format('set local request.jwt.claims = %L',
      json_build_object('sub', v_plain, 'role', 'authenticated')::text);
    set local role authenticated;
    insert into public.securities (issuer_id, security_class)
      values (v_issuer, 'stock');
    get diagnostics v_count = row_count;
    reset role;
  exception when others then reset role; v_count := 0;
  end;
  if v_count = 0 then
    v_pass := v_pass + 1;
    raise notice 'PASS 7: a plain user cannot insert a security';
  else
    v_fail := v_fail + 1;
    raise notice 'FAIL 7: UNAUTHORIZED WRITE, % securities row(s) inserted', v_count;
  end if;

  begin
    execute format('set local request.jwt.claims = %L',
      json_build_object('sub', v_plain, 'role', 'authenticated')::text);
    set local role authenticated;
    insert into public.issuer_names (issuer_id, name, effective_from)
      values (v_issuer, 'Invented Former Name', '2010-01-01');
    get diagnostics v_count = row_count;
    reset role;
  exception when others then reset role; v_count := 0;
  end;
  if v_count = 0 then
    v_pass := v_pass + 1;
    raise notice 'PASS 8: a plain user cannot invent a historical issuer name';
  else
    v_fail := v_fail + 1;
    raise notice 'FAIL 8: UNAUTHORIZED WRITE, % issuer_names row(s) inserted', v_count;
  end if;

  begin
    execute format('set local request.jwt.claims = %L',
      json_build_object('sub', v_plain, 'role', 'authenticated')::text);
    set local role authenticated;
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type)
      values (v_sec_a, v_sec_c, 'same_issuer_different_class');
    get diagnostics v_count = row_count;
    reset role;
  exception when others then reset role; v_count := 0;
  end;
  if v_count = 0 then
    v_pass := v_pass + 1;
    raise notice 'PASS 9: a plain user cannot assert a security relationship';
  else
    v_fail := v_fail + 1;
    raise notice 'FAIL 9: UNAUTHORIZED WRITE, % relationship row(s) inserted', v_count;
  end if;

  -- ---------------------------------------------------------------------
  -- 10. PRESERVE. A plain authenticated user MUST still read. Without
  --     this, every assertion above is satisfied by a table nobody can
  --     reach, and the feature is dead rather than secure.
  -- ---------------------------------------------------------------------
  begin
    execute format('set local request.jwt.claims = %L',
      json_build_object('sub', v_plain, 'role', 'authenticated')::text);
    set local role authenticated;
    select count(*) into v_count from public.issuers where id = v_issuer;
    reset role;
  exception when others then reset role; v_count := -1;
  end;
  if v_count = 1 then
    v_pass := v_pass + 1;
    raise notice 'PASS 10: a plain user still reads reference data';
  else
    v_fail := v_fail + 1;
    raise notice 'FAIL 10: reference read returned %, expected 1', v_count;
  end if;

  -- ---------------------------------------------------------------------
  -- 11-12. PRESERVE. A platform admin CAN write. This is what makes the
  --        gate a gate and not a wall: it says yes to someone.
  -- ---------------------------------------------------------------------
  begin
    execute format('set local request.jwt.claims = %L',
      json_build_object('sub', v_admin, 'role', 'authenticated')::text);
    set local role authenticated;
    insert into public.issuers (name, confidence)
      values ('Admin Created Issuer', 'verified');
    get diagnostics v_count = row_count;
    reset role;
  exception when others then reset role; v_count := 0;
  end;
  if v_count = 1 then
    v_pass := v_pass + 1;
    raise notice 'PASS 11: a platform admin can insert an issuer';
  else
    v_fail := v_fail + 1;
    raise notice 'FAIL 11: the platform admin was BLOCKED, the gate is a wall';
  end if;

  begin
    execute format('set local request.jwt.claims = %L',
      json_build_object('sub', v_admin, 'role', 'authenticated')::text);
    set local role authenticated;
    insert into public.security_relationships
      (from_security_id, to_security_id, relationship_type)
      values (v_sec_a, v_sec_c, 'same_issuer_different_class');
    get diagnostics v_count = row_count;
    reset role;
  exception when others then reset role; v_count := 0;
  end;
  if v_count = 1 then
    v_pass := v_pass + 1;
    raise notice 'PASS 12: a platform admin can assert a relationship';
  else
    v_fail := v_fail + 1;
    raise notice 'FAIL 12: the platform admin was BLOCKED on relationships';
  end if;

  set local request.jwt.claims = '';

  raise notice '';
  raise notice '=== RESULTS: % passed, % failed out of 12 ===', v_pass, v_fail;
  raise notice 'Swap one write policy predicate for true: assertion 4 MUST fail.';
  raise notice 'Dropping the policy instead does NOT inject a failure -- no';
  raise notice 'INSERT policy under RLS means deny, which is a tighter gate.';
  raise notice '';
  raise notice 'This transaction is about to ROLL BACK. Nothing persists.';
end;
$$;

rollback;
