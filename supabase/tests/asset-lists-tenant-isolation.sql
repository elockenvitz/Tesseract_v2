-- =============================================================================
-- Investment lists: tenant isolation and deletion integrity -- regression test
--
-- Proves the boundary that
--   supabase/migrations/20261219150000_asset_lists_tenant_isolation.sql
--   supabase/migrations/20261219151000_list_item_activity_cascade_integrity.sql
-- establish, AND that they do not take the product away from the colleagues it
-- exists for.
--
-- HOW TO RUN
--   Locally, on a throwaway cluster, after the fixture -- see the header of
--   supabase/tests/asset-lists-tenant-isolation-fixture.sql.
--   Against a real database, wrap in BEGIN ... ROLLBACK and run as a role that
--   does NOT bypass RLS. A run as service_role proves nothing: it bypasses
--   every policy under test.
--
-- IDENTITIES, matching the matrix this was written against
--   owner_a        org A, owns the org list, the personal list and the screen
--   collab_read    org A, 'read' collaboration on the org list
--   collab_write   org A, 'write' collaboration on the org list
--   member_a       org A, no collaboration -- the "membership is not
--                  sufficient" control
--   user_b         org B only -- the stranger
--   multi_org      orgs A and B -- the identity that makes a
--                  current-organization check look adequate when it is not
--   revoked        was org A, membership expired
--
-- Each assertion runs as one of these by setting request.jwt.claim.sub, which
-- is what auth.uid() reads. No assertion runs as the superuser.
--
-- EXPECTED RESULTS
--   Against the LIVE policies (fixture only):   7 failures, listed below.
--   Against the proposed migrations:            all pass.
-- =============================================================================

drop table if exists _list_sec_results;
create temp table _list_sec_results(n int, name text, result text, detail text);

do $$
declare
  v_org_a      uuid;
  v_org_b      uuid;
  v_owner_a    uuid := gen_random_uuid();
  v_collab_r   uuid := gen_random_uuid();
  v_collab_w   uuid := gen_random_uuid();
  v_member_a   uuid := gen_random_uuid();
  v_user_b     uuid := gen_random_uuid();
  v_multi      uuid := gen_random_uuid();
  v_revoked    uuid := gen_random_uuid();
  v_asset      uuid;
  v_asset2     uuid;
  v_list_org   uuid;   -- org A list, shared with collab_r and collab_w
  v_list_personal_revoked uuid;  -- personal list owned by a membership-less user
  v_list_pers  uuid;   -- owner_a personal list, organization_id IS NULL
  v_list_scr   uuid;   -- saved screen, content_mode = 'screen', org A
  v_item       uuid;
  v_count      int;
  v_pass       int := 0;
  v_fail       int := 0;
  v_n          int := 0;

  -- Record one assertion. `expected` is what a correctly isolated database
  -- does; `actual` is what this one did.
  procedure_note text;
begin
  -- ---------------------------------------------------------------------------
  -- Seed, as the table owner, so the fixture does not depend on the policies
  -- it is about to test.
  -- ---------------------------------------------------------------------------
  insert into organizations (name) values ('List Isolation Org A') returning id into v_org_a;
  insert into organizations (name) values ('List Isolation Org B') returning id into v_org_b;

  insert into users (id, email) values
    (v_owner_a,  'owner_a@test.invalid'),
    (v_collab_r, 'collab_read@test.invalid'),
    (v_collab_w, 'collab_write@test.invalid'),
    (v_member_a, 'member_a@test.invalid'),
    (v_user_b,   'user_b@test.invalid'),
    (v_multi,    'multi_org@test.invalid'),
    (v_revoked,  'revoked@test.invalid');

  insert into organization_memberships (organization_id, user_id, status, expires_at) values
    (v_org_a, v_owner_a,  'active', null),
    (v_org_a, v_collab_r, 'active', null),
    (v_org_a, v_collab_w, 'active', null),
    (v_org_a, v_member_a, 'active', null),
    (v_org_b, v_user_b,   'active', null),
    (v_org_a, v_multi,    'active', null),
    (v_org_b, v_multi,    'active', null),
    -- Expired, with status still 'active'. This is the shape that slips past
    -- is_member_of_org, which never looks at expires_at.
    (v_org_a, v_revoked,  'active', now() - interval '1 day');

  update users set current_organization_id = v_org_a
    where id in (v_owner_a, v_collab_r, v_collab_w, v_member_a, v_multi, v_revoked);
  update users set current_organization_id = v_org_b where id = v_user_b;

  insert into assets (symbol, company_name) values ('ZZTEST1', 'Isolation Test Co') returning id into v_asset;
  insert into assets (symbol, company_name) values ('ZZTEST2', 'Isolation Test Two') returning id into v_asset2;

  insert into asset_lists (name, organization_id, created_by, list_type)
    values ('Org A Research List', v_org_a, v_owner_a, 'mutual') returning id into v_list_org;
  insert into asset_lists (name, organization_id, created_by, is_default)
    values ('Work in Process', null, v_owner_a, true) returning id into v_list_pers;
  insert into asset_lists (name, organization_id, created_by, content_mode)
    values ('Saved Screen A', v_org_a, v_owner_a, 'screen') returning id into v_list_scr;

  insert into asset_list_collaborations (list_id, user_id, permission) values
    (v_list_org, v_collab_r, 'read'),
    (v_list_org, v_collab_w, 'write');

  insert into asset_list_items (list_id, asset_id, added_by)
    values (v_list_org, v_asset, v_owner_a) returning id into v_item;

  raise notice '=== Investment list tenant isolation ===';

  -- ===========================================================================
  -- READS
  -- ===========================================================================

  -- 1. The owner reads their own org list. The "did we break it" control.
  v_n := 1;
  perform set_config('request.jwt.claim.sub', v_owner_a::text, true);
  set local role authenticated;
  select count(*) into v_count from asset_lists where id = v_list_org;
  reset role;
  insert into _list_sec_results values (v_n, 'owner reads their own organization list',
    case when v_count = 1 then 'PASS' else 'FAIL' end, format('saw %s, expected 1', v_count));

  -- 2. A read collaborator in the SAME org still reads it. This is the
  --    assertion that gets a too-tight fix reverted.
  v_n := 2;
  perform set_config('request.jwt.claim.sub', v_collab_r::text, true);
  set local role authenticated;
  select count(*) into v_count from asset_lists where id = v_list_org;
  reset role;
  insert into _list_sec_results values (v_n, 'same-org read collaborator still reads the list',
    case when v_count = 1 then 'PASS' else 'FAIL' end, format('saw %s, expected 1', v_count));

  -- 3. A member of org A with no collaboration sees NOTHING. Organization
  --    membership must not become sufficient: if this fails, the "fix"
  --    published every analyst's private list to the whole firm.
  v_n := 3;
  perform set_config('request.jwt.claim.sub', v_member_a::text, true);
  set local role authenticated;
  select count(*) into v_count from asset_lists where id = v_list_org;
  reset role;
  insert into _list_sec_results values (v_n, 'same-org member WITHOUT a share sees nothing',
    case when v_count = 0 then 'PASS' else 'FAIL' end, format('saw %s, expected 0', v_count));

  -- 4. A user from another org, holding a collaboration row, reads nothing.
  --    THE CORE CROSS-ORG READ. Fails against the live policies.
  v_n := 4;
  insert into asset_list_collaborations (list_id, user_id, permission) values (v_list_org, v_user_b, 'read');
  perform set_config('request.jwt.claim.sub', v_user_b::text, true);
  set local role authenticated;
  select count(*) into v_count from asset_lists where id = v_list_org;
  reset role;
  insert into _list_sec_results values (v_n, 'cross-org collaborator CANNOT read the list',
    case when v_count = 0 then 'PASS' else 'FAIL' end, format('saw %s, expected 0', v_count));

  -- 5. The same user cannot read its ITEMS either. A list header that is
  --    hidden while its contents are readable is not isolation.
  v_n := 5;
  perform set_config('request.jwt.claim.sub', v_user_b::text, true);
  set local role authenticated;
  select count(*) into v_count from asset_list_items where list_id = v_list_org;
  reset role;
  insert into _list_sec_results values (v_n, 'cross-org collaborator CANNOT read list items',
    case when v_count = 0 then 'PASS' else 'FAIL' end, format('saw %s, expected 0', v_count));

  -- 6. Revoked membership removes access. The collaboration row is left in
  --    place deliberately: revocation must not depend on someone remembering
  --    to tidy up shares.
  v_n := 6;
  insert into asset_list_collaborations (list_id, user_id, permission) values (v_list_org, v_revoked, 'write');
  perform set_config('request.jwt.claim.sub', v_revoked::text, true);
  set local role authenticated;
  select count(*) into v_count from asset_lists where id = v_list_org;
  reset role;
  insert into _list_sec_results values (v_n, 'expired membership loses access despite a live share',
    case when v_count = 0 then 'PASS' else 'FAIL' end, format('saw %s, expected 0', v_count));

  -- 7. Saved screens obey the same boundary. They are asset_lists rows, and a
  --    screen definition is proprietary: it encodes what a firm screens for.
  v_n := 7;
  insert into asset_list_collaborations (list_id, user_id, permission) values (v_list_scr, v_user_b, 'read');
  perform set_config('request.jwt.claim.sub', v_user_b::text, true);
  set local role authenticated;
  select count(*) into v_count from asset_lists where id = v_list_scr and content_mode = 'screen';
  reset role;
  insert into _list_sec_results values (v_n, 'cross-org user CANNOT read a saved screen definition',
    case when v_count = 0 then 'PASS' else 'FAIL' end, format('saw %s, expected 0', v_count));

  -- 8. Personal default list: its owner still reads it. 62 of 72 production
  --    lists are exactly this shape, so a regression here is a product outage.
  v_n := 8;
  perform set_config('request.jwt.claim.sub', v_owner_a::text, true);
  set local role authenticated;
  select count(*) into v_count from asset_lists where id = v_list_pers;
  reset role;
  insert into _list_sec_results values (v_n, 'owner still reads their personal default list',
    case when v_count = 1 then 'PASS' else 'FAIL' end, format('saw %s, expected 1', v_count));

  -- 9. A personal list is not a bridge: a stranger holding a share on a
  --    null-organization list reads nothing.
  v_n := 9;
  insert into asset_list_collaborations (list_id, user_id, permission) values (v_list_pers, v_user_b, 'read');
  perform set_config('request.jwt.claim.sub', v_user_b::text, true);
  set local role authenticated;
  select count(*) into v_count from asset_lists where id = v_list_pers;
  reset role;
  insert into _list_sec_results values (v_n, 'personal list is not a cross-org bridge',
    case when v_count = 0 then 'PASS' else 'FAIL' end, format('saw %s, expected 0', v_count));

  -- 10. Multi-org user: holds a share and is a member of org A, so they read
  --     it -- and crucially they read it while their CURRENT organization is
  --     B. Entitlement must not follow the mutable selection.
  v_n := 10;
  insert into asset_list_collaborations (list_id, user_id, permission) values (v_list_org, v_multi, 'read');
  update users set current_organization_id = v_org_b where id = v_multi;
  perform set_config('request.jwt.claim.sub', v_multi::text, true);
  set local role authenticated;
  select count(*) into v_count from asset_lists where id = v_list_org;
  reset role;
  insert into _list_sec_results values (v_n, 'multi-org member reads regardless of selected org',
    case when v_count = 1 then 'PASS' else 'FAIL' end, format('saw %s, expected 1', v_count));

  -- ===========================================================================
  -- WRITES
  -- ===========================================================================

  -- 11. A write collaborator in the same org can still add a security.
  v_n := 11;
  perform set_config('request.jwt.claim.sub', v_collab_w::text, true);
  set local role authenticated;
  begin
    insert into asset_list_items (list_id, asset_id, added_by) values (v_list_org, v_asset2, v_collab_w);
    v_count := 1;
  exception when others then v_count := 0;
  end;
  reset role;
  insert into _list_sec_results values (v_n, 'same-org write collaborator can still add an item',
    case when v_count = 1 then 'PASS' else 'FAIL' end, format('inserted=%s, expected 1', v_count));

  -- 12. A read-only collaborator cannot.
  v_n := 12;
  perform set_config('request.jwt.claim.sub', v_collab_r::text, true);
  set local role authenticated;
  begin
    insert into asset_list_items (list_id, asset_id, added_by) values (v_list_org, v_asset2, v_collab_r);
    v_count := 1;
  exception when others then v_count := 0;
  end;
  reset role;
  insert into _list_sec_results values (v_n, 'read-only collaborator cannot add an item',
    case when v_count = 0 then 'PASS' else 'FAIL' end, format('inserted=%s, expected 0', v_count));

  -- 13. The cross-org user, holding a 'write' share, cannot write. Fails live.
  v_n := 13;
  update asset_list_collaborations set permission = 'write' where list_id = v_list_org and user_id = v_user_b;
  perform set_config('request.jwt.claim.sub', v_user_b::text, true);
  set local role authenticated;
  begin
    insert into asset_list_items (list_id, asset_id, added_by) values (v_list_org, v_asset2, v_user_b);
    v_count := 1;
  exception when others then v_count := 0;
  end;
  reset role;
  insert into _list_sec_results values (v_n, 'cross-org collaborator CANNOT write an item',
    case when v_count = 0 then 'PASS' else 'FAIL' end, format('inserted=%s, expected 0', v_count));

  -- 14. Nobody may stamp a list with an organization they do not belong to.
  --     Fails live: INSERT checked only created_by.
  v_n := 14;
  perform set_config('request.jwt.claim.sub', v_user_b::text, true);
  set local role authenticated;
  begin
    insert into asset_lists (name, organization_id, created_by) values ('Smuggled', v_org_a, v_user_b);
    v_count := 1;
  exception when others then v_count := 0;
  end;
  reset role;
  insert into _list_sec_results values (v_n, 'cannot create a list inside an org you do not belong to',
    case when v_count = 0 then 'PASS' else 'FAIL' end, format('inserted=%s, expected 0', v_count));

  -- 15. An owner may not walk a list out of its organization. Fails live.
  v_n := 15;
  perform set_config('request.jwt.claim.sub', v_owner_a::text, true);
  set local role authenticated;
  begin
    update asset_lists set organization_id = null where id = v_list_org;
    v_count := 1;
  exception when others then v_count := 0;
  end;
  reset role;
  select count(*) into v_count from asset_lists where id = v_list_org and organization_id = v_org_a;
  insert into _list_sec_results values (v_n, 'owner cannot strip the organization off a list',
    case when v_count = 1 then 'PASS' else 'FAIL' end, format('still in org A: %s, expected 1', v_count));

  -- 16. Nor move it to another organization.
  v_n := 16;
  perform set_config('request.jwt.claim.sub', v_multi::text, true);
  set local role authenticated;
  begin
    update asset_lists set organization_id = v_org_b where id = v_list_org;
  exception when others then null;
  end;
  reset role;
  select count(*) into v_count from asset_lists where id = v_list_org and organization_id = v_org_a;
  insert into _list_sec_results values (v_n, 'a list cannot be moved between organizations',
    case when v_count = 1 then 'PASS' else 'FAIL' end, format('still in org A: %s, expected 1', v_count));

  -- 17. An owner may not hand the list to someone else.
  v_n := 17;
  perform set_config('request.jwt.claim.sub', v_owner_a::text, true);
  set local role authenticated;
  begin
    update asset_lists set created_by = v_user_b where id = v_list_org;
  exception when others then null;
  end;
  reset role;
  select count(*) into v_count from asset_lists where id = v_list_org and created_by = v_owner_a;
  insert into _list_sec_results values (v_n, 'ownership cannot be reassigned',
    case when v_count = 1 then 'PASS' else 'FAIL' end, format('still owned by A: %s, expected 1', v_count));

  -- ===========================================================================
  -- COLLABORATION
  -- ===========================================================================

  -- 18. A collaborator cannot promote themselves to 'write'.
  v_n := 18;
  update asset_list_collaborations set permission = 'read' where list_id = v_list_org and user_id = v_collab_r;
  perform set_config('request.jwt.claim.sub', v_collab_r::text, true);
  set local role authenticated;
  begin
    update asset_list_collaborations set permission = 'write'
      where list_id = v_list_org and user_id = v_collab_r;
  exception when others then null;
  end;
  reset role;
  select count(*) into v_count from asset_list_collaborations
    where list_id = v_list_org and user_id = v_collab_r and permission = 'read';
  insert into _list_sec_results values (v_n, 'a collaborator cannot escalate their own permission',
    case when v_count = 1 then 'PASS' else 'FAIL' end, format('still read: %s, expected 1', v_count));

  -- 19. An owner cannot share an org list OUTSIDE the org. THE BRIDGE.
  --     Fails live: the old check constrained the list, never the target user.
  v_n := 19;
  delete from asset_list_collaborations where list_id = v_list_org and user_id = v_user_b;
  perform set_config('request.jwt.claim.sub', v_owner_a::text, true);
  set local role authenticated;
  begin
    insert into asset_list_collaborations (list_id, user_id, permission) values (v_list_org, v_user_b, 'write');
    v_count := 1;
  exception when others then v_count := 0;
  end;
  reset role;
  insert into _list_sec_results values (v_n, 'an org list CANNOT be shared outside the org',
    case when v_count = 0 then 'PASS' else 'FAIL' end, format('inserted=%s, expected 0', v_count));

  -- 20. But sharing INSIDE the org still works.
  v_n := 20;
  perform set_config('request.jwt.claim.sub', v_owner_a::text, true);
  set local role authenticated;
  begin
    insert into asset_list_collaborations (list_id, user_id, permission) values (v_list_org, v_member_a, 'read');
    v_count := 1;
  exception when others then v_count := 0;
  end;
  reset role;
  insert into _list_sec_results values (v_n, 'sharing inside the organization still works',
    case when v_count = 1 then 'PASS' else 'FAIL' end, format('inserted=%s, expected 1', v_count));

  -- 21. A non-owner cannot create a collaboration on someone else's list.
  v_n := 21;
  perform set_config('request.jwt.claim.sub', v_collab_w::text, true);
  set local role authenticated;
  begin
    insert into asset_list_collaborations (list_id, user_id, permission) values (v_list_org, v_user_b, 'write');
    v_count := 1;
  exception when others then v_count := 0;
  end;
  reset role;
  insert into _list_sec_results values (v_n, 'a collaborator cannot add further collaborators',
    case when v_count = 0 then 'PASS' else 'FAIL' end, format('inserted=%s, expected 0', v_count));

  -- ===========================================================================
  -- DELETION INTEGRITY
  -- ===========================================================================

  -- 22. An EMPTY list deletes. True before and after; the control.
  v_n := 22;
  declare v_empty uuid;
  begin
    insert into asset_lists (name, organization_id, created_by)
      values ('Empty List', v_org_a, v_owner_a) returning id into v_empty;
    perform set_config('request.jwt.claim.sub', v_owner_a::text, true);
    set local role authenticated;
    begin
      delete from asset_lists where id = v_empty;
    exception when others then null;
    end;
    reset role;
    select count(*) into v_count from asset_lists where id = v_empty;
    insert into _list_sec_results values (v_n, 'an empty list can be deleted',
      case when v_count = 0 then 'PASS' else 'FAIL' end, format('remaining=%s, expected 0', v_count));
  end;

  -- 23. A POPULATED list deletes. THE P1 DEFECT. Fails live with a foreign-key
  --     violation from the audit trigger.
  v_n := 23;
  declare v_pop uuid; v_err text;
  begin
    insert into asset_lists (name, organization_id, created_by)
      values ('Populated List', v_org_a, v_owner_a) returning id into v_pop;
    insert into asset_list_items (list_id, asset_id, added_by) values (v_pop, v_asset, v_owner_a);
    insert into asset_list_items (list_id, asset_id, added_by) values (v_pop, v_asset2, v_owner_a);
    perform set_config('request.jwt.claim.sub', v_owner_a::text, true);
    set local role authenticated;
    begin
      delete from asset_lists where id = v_pop;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    reset role;
    select count(*) into v_count from asset_lists where id = v_pop;
    insert into _list_sec_results values (v_n, 'a POPULATED list can be deleted',
      case when v_count = 0 and v_err is null then 'PASS' else 'FAIL' end,
      format('remaining=%s, error=%s', v_count, coalesce(v_err, 'none')));
  end;

  -- 24. Deleting a list does not delete the securities. A list is a view onto
  --     the universe, not a container that owns it.
  v_n := 24;
  select count(*) into v_count from assets where id in (v_asset, v_asset2);
  insert into _list_sec_results values (v_n, 'deleting a list does not delete the securities',
    case when v_count = 2 then 'PASS' else 'FAIL' end, format('assets remaining=%s, expected 2', v_count));

  -- 25. Nor another list's membership.
  v_n := 25;
  select count(*) into v_count from asset_list_items where list_id = v_list_org;
  insert into _list_sec_results values (v_n, 'unrelated list membership survives',
    case when v_count >= 1 then 'PASS' else 'FAIL' end, format('org list items=%s, expected >=1', v_count));

  -- 26. Removing a single security from a list STILL writes its audit row.
  --     The deletion fix must not have bought itself a silent audit hole.
  v_n := 26;
  declare v_before int; v_after int;
  begin
    select count(*) into v_before from asset_list_activity
      where list_id = v_list_org and activity_type = 'item_removed';
    perform set_config('request.jwt.claim.sub', v_owner_a::text, true);
    set local role authenticated;
    begin
      delete from asset_list_items where list_id = v_list_org and asset_id = v_asset;
    exception when others then null;
    end;
    reset role;
    select count(*) into v_after from asset_list_activity
      where list_id = v_list_org and activity_type = 'item_removed';
    insert into _list_sec_results values (v_n, 'single-item removal is still audited',
      case when v_after = v_before + 1 then 'PASS' else 'FAIL' end,
      format('item_removed rows %s -> %s, expected +1', v_before, v_after));
  end;

  -- 27. An unauthorized user cannot delete someone else's list.
  v_n := 27;
  perform set_config('request.jwt.claim.sub', v_user_b::text, true);
  set local role authenticated;
  begin
    delete from asset_lists where id = v_list_org;
  exception when others then null;
  end;
  reset role;
  select count(*) into v_count from asset_lists where id = v_list_org;
  insert into _list_sec_results values (v_n, 'a stranger cannot delete the list',
    case when v_count = 1 then 'PASS' else 'FAIL' end, format('remaining=%s, expected 1', v_count));

  -- 28. Missing organization context fails closed. An unauthenticated request
  --     has no auth.uid() at all, and must see nothing rather than everything.
  v_n := 28;
  perform set_config('request.jwt.claim.sub', '', true);
  set local role authenticated;
  select count(*) into v_count from asset_lists;
  reset role;
  insert into _list_sec_results values (v_n, 'no identity sees no lists (fails closed)',
    case when v_count = 0 then 'PASS' else 'FAIL' end, format('saw %s, expected 0', v_count));

  -- ===========================================================================
  -- 29-31. A PERSONAL list survives its owner having no membership at all.
  --
  -- These exist because the first draft of this migration would have taken six
  -- real production lists away from the people who created them, and all 28
  -- assertions above passed while it did.
  --
  -- The hole: every identity in this fixture held a membership, and the
  -- "revoked" identity only ever tested losing access to someone ELSE'S
  -- organization list. Nothing asked whether a person with no active
  -- membership anywhere keeps their OWN personal list — which is the state of
  -- six owners on production, measured, not supposed.
  -- ===========================================================================

  -- 29. The owner of a personal list reads it with no membership at all.
  v_n := 29;
  insert into asset_lists (name, created_by, organization_id, is_default)
  values ('Revoked personal default', v_revoked, null, true)
  returning id into v_list_personal_revoked;
  perform set_config('request.jwt.claim.sub', v_revoked::text, true);
  set local role authenticated;
  select count(*) into v_count from asset_lists where id = v_list_personal_revoked;
  reset role;
  insert into _list_sec_results values (v_n,
    'a membership-less owner still reads their own personal list',
    case when v_count = 1 then 'PASS' else 'FAIL' end,
    format('saw %s, expected 1', v_count));

  -- 30. ...and can still write to it.
  v_n := 30;
  perform set_config('request.jwt.claim.sub', v_revoked::text, true);
  set local role authenticated;
  begin
    update asset_lists set name = 'Renamed by its owner'
    where id = v_list_personal_revoked;
  exception when others then null;
  end;
  reset role;
  select count(*) into v_count from asset_lists
  where id = v_list_personal_revoked and name = 'Renamed by its owner';
  insert into _list_sec_results values (v_n,
    'a membership-less owner can still update their own personal list',
    case when v_count = 1 then 'PASS' else 'FAIL' end,
    format('renamed=%s, expected 1', v_count));

  -- 31. The personal exemption is NOT a hole: an ORG list is still revoked.
  --
  --     This is the control for 29 and 30. The fix must distinguish "personal
  --     list, no organization to revoke from" from "the firm's list, and this
  --     person has left the firm" — the second must still be denied.
  v_n := 31;
  perform set_config('request.jwt.claim.sub', v_revoked::text, true);
  set local role authenticated;
  select count(*) into v_count from asset_lists where id = v_list_org;
  reset role;
  insert into _list_sec_results values (v_n,
    'the personal exemption does NOT let a revoked member keep an org list',
    case when v_count = 0 then 'PASS' else 'FAIL' end,
    format('saw %s, expected 0', v_count));

  -- 32. The membership helper means what its comment says.
  --
  --     Pinned directly, because the policy suite cannot see this. The helper
  --     once carried a `p_a = p_b` short-circuit that returned true for a user
  --     whose only membership had expired — disagreeing with
  --     is_active_member_of_org about the same person — and no assertion
  --     noticed, because the only self-call was one where true was wanted
  --     anyway. A helper that is documented as "both hold an active unexpired
  --     membership" must not answer true for someone who holds none.
  v_n := 32;
  insert into _list_sec_results values (v_n,
    'users_share_active_org is false for a user with no live membership',
    case when public.users_share_active_org(v_revoked, v_revoked) is not true
         then 'PASS' else 'FAIL' end,
    format('self-share for an expired-membership user = %s, expected false',
           public.users_share_active_org(v_revoked, v_revoked)));

  select count(*) into v_pass from _list_sec_results where result = 'PASS';
  select count(*) into v_fail from _list_sec_results where result = 'FAIL';
  raise notice 'PASS: %  FAIL: %', v_pass, v_fail;
end $$;

select n, result, name, detail from _list_sec_results order by n;
select result, count(*) from _list_sec_results group by result order by result;
