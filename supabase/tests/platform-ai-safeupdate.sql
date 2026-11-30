-- Regression: no platform-AI function may issue a WHERE-less UPDATE.
--
-- ─── What this reproduces, and what it cannot ────────────────────────
--
-- Production failure: clicking "Record rotation" in the Ops Portal
-- returned "UPDATE requires a WHERE clause". Cause: the `authenticator`
-- role that PostgREST connects as has `safeupdate` in its
-- session_preload_libraries, so every API request rejects an UPDATE or
-- DELETE with no WHERE clause.
--
-- BE HONEST ABOUT THE LIMIT. `safeupdate` is a loadable library that is
-- not available in the isolated PG 17.11 harness, and there is no way
-- to install it there. So this suite CANNOT reproduce the failure by
-- calling the function and catching the library's error. If it claimed
-- to, it would be the kind of gate this repository keeps finding:
-- green for a reason unrelated to the property.
--
-- Instead it asserts the RULE the library enforces, read off the
-- function definitions the database actually holds. That is a
-- statement-shape assertion, not a runtime one, and it is the right
-- level here because the defect IS the statement's shape: safeupdate
-- rejects at parse time, before any row is touched, so there is no
-- behaviour to observe beyond the shape.
--
-- Assertion 3 adds the substantive behavioural half, which the shape
-- check cannot cover: that the WHERE added by the fix matches exactly
-- ONE row, the canonical one. A WHERE that matched zero rows would
-- satisfy safeupdate and silently return NULL -- an Ops page happily
-- reporting a setting it never stored.
--
-- Run: psql -f supabase/tests/platform-ai-safeupdate.sql
-- Leaves no trace: BEGIN ... ROLLBACK.

\set ON_ERROR_STOP on

begin;

create temporary table _su_results (
  id int, status text, detail text
) on commit drop;

do $$
declare
  v_bad     text;
  v_cnt     int;
  v_id      uuid;
  v_row     public.platform_ai_config;
  v_padmin  uuid;
  v_org     uuid;
  v_before  timestamptz;
  v_rows    int;
begin
  -- ───────────────────────────────────────────────────────────────────
  -- 1. No platform-AI function issues a WHERE-less UPDATE or DELETE.
  -- ───────────────────────────────────────────────────────────────────
  --
  -- Comments are stripped first, so a "where" inside a comment cannot
  -- mask a defect and a commented-out UPDATE cannot raise a false one.
  -- This is the assertion that would have caught the shipped bug.
  with d as (
    select p.proname,
           regexp_replace(
             regexp_replace(lower(pg_get_functiondef(p.oid)), '/\*.*?\*/', ' ', 'gs'),
             '--[^\n]*', ' ', 'g') def
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and (p.proname like '%platform_ai%' or p.proname like 'ops_%ai%')
  ), stmts as (
    select proname,
           unnest(regexp_matches(def, '((?:update|delete\s+from)\s+public\.[^;]*);', 'g')) stmt
      from d
  )
  select string_agg(proname || ': ' || left(regexp_replace(stmt, '\s+', ' ', 'g'), 60), '; ')
    into v_bad
    from stmts
   where stmt not like '% where %'
     and stmt not like '%on conflict%';

  insert into _su_results values (1,
    case when v_bad is null then 'PASS' else 'FAIL' end,
    coalesce('WHERE-less write statements: ' || v_bad,
             'no WHERE-less UPDATE/DELETE in any platform-AI function'));

  -- ───────────────────────────────────────────────────────────────────
  -- 2. The two previously broken functions target the primary key.
  -- ───────────────────────────────────────────────────────────────────
  --
  -- Specifically `id =`, not merely "some WHERE". A predicate on a
  -- non-key column would satisfy assertion 1 while still being able
  -- to match more than one row.
  select count(*) into v_cnt
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('ops_set_platform_ai_config',
                       'ops_record_ai_credential_rotation')
     and pg_get_functiondef(p.oid) ~ 'where\s+c\.id\s*=\s*v_id';

  insert into _su_results values (2,
    case when v_cnt = 2 then 'PASS' else 'FAIL' end,
    format('functions keying the UPDATE on the primary key: %s of 2', v_cnt));

  -- ───────────────────────────────────────────────────────────────────
  -- 3. BEHAVIOUR: rotation updates exactly one row and returns it.
  -- ───────────────────────────────────────────────────────────────────
  --
  -- The half a shape check cannot reach. A WHERE matching zero rows
  -- passes safeupdate and returns NULL, which the Ops page would
  -- render as a successful save.
  v_padmin := gen_random_uuid();
  insert into auth.users (id) values (v_padmin);
  insert into public.organizations (id, name, slug)
    values (gen_random_uuid(), 'SU Probe Org', 'su-probe-org')
    returning id into v_org;
  insert into public.users (id, current_organization_id)
    values (v_padmin, v_org)
    on conflict (id) do update set current_organization_id = v_org;
  insert into public.platform_admins (user_id) values (v_padmin);

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_padmin, 'role', 'authenticated')::text, true);

  select c.id into v_id from public.platform_ai_config c order by c.id limit 1;

  v_row := public.ops_record_ai_credential_rotation();

  insert into _su_results values (3,
    case when v_row.id = v_id and v_row.credential_rotated_at is not null
              and v_row.credential_rotated_by = v_padmin
         then 'PASS' else 'FAIL' end,
    format('rotation returned id=%s (want %s), rotated_at set=%s, actor recorded=%s',
      v_row.id, v_id, v_row.credential_rotated_at is not null,
      v_row.credential_rotated_by = v_padmin));

  -- ───────────────────────────────────────────────────────────────────
  -- 4. Rotation CLEARS the previous proof-of-life.
  -- ───────────────────────────────────────────────────────────────────
  --
  -- After a rotation, an old success timestamp refers to a key that is
  -- no longer deployed. Leaving it would tell an operator the new key
  -- works before anything has used it.
  insert into _su_results values (4,
    case when v_row.credential_last_success_at is null then 'PASS' else 'FAIL' end,
    format('credential_last_success_at after rotation: %s (want null)',
      coalesce(v_row.credential_last_success_at::text, 'null')));

  -- ───────────────────────────────────────────────────────────────────
  -- 5. Rotation is audited, with a checksum.
  -- ───────────────────────────────────────────────────────────────────
  select count(*) into v_cnt
    from public.audit_events
   where action_type = 'platform_ai.credential_rotated'
     and actor_id = v_padmin
     and checksum is not null
     and length(checksum) = 64;

  insert into _su_results values (5,
    case when v_cnt = 1 then 'PASS' else 'FAIL' end,
    format('audited rotation rows with a sha256 checksum: %s (want 1)', v_cnt));

  -- ───────────────────────────────────────────────────────────────────
  -- 6. BEHAVIOUR: model selection works and stays in the allowlist.
  -- ───────────────────────────────────────────────────────────────────
  v_row := public.ops_set_platform_ai_config(null, 'claude-haiku-5-5', null, null);

  insert into _su_results values (6,
    case when v_row.platform_model = 'claude-haiku-5-5' and v_row.id = v_id
         then 'PASS' else 'FAIL' end,
    format('model selection: model=%s id=%s', v_row.platform_model, v_row.id));

  -- ───────────────────────────────────────────────────────────────────
  -- 7. A model OUTSIDE the allowlist is still refused.
  -- ───────────────────────────────────────────────────────────────────
  --
  -- The retired string from the live row. The fix must not have
  -- loosened this.
  begin
    perform public.ops_set_platform_ai_config(null, 'claude-3-5-sonnet-20241022', null, null);
    insert into _su_results values (7, 'FAIL',
      'a retired model outside the allowlist was accepted');
  exception when others then
    insert into _su_results values (7, 'PASS',
      'model outside the allowlist refused: ' || sqlerrm);
  end;

  -- ───────────────────────────────────────────────────────────────────
  -- 8. BEHAVIOUR: budget configuration persists.
  -- ───────────────────────────────────────────────────────────────────
  v_row := public.ops_set_platform_ai_config(null, null, 123.45, null);

  insert into _su_results values (8,
    case when v_row.default_org_monthly_budget_usd = 123.45 then 'PASS' else 'FAIL' end,
    format('default_org_monthly_budget_usd = %s (want 123.45)',
      v_row.default_org_monthly_budget_usd));

  -- ───────────────────────────────────────────────────────────────────
  -- 9. BEHAVIOUR: the global switch can be set, and a null LEAVES IT.
  -- ───────────────────────────────────────────────────────────────────
  --
  -- Both directions matter. The coalesce means a null argument must
  -- preserve the current value: an Ops save that only edits the budget
  -- must not silently switch platform AI on.
  v_row := public.ops_set_platform_ai_config(true, null, null, null);
  v_cnt := case when v_row.platform_ai_enabled then 1 else 0 end;
  v_row := public.ops_set_platform_ai_config(null, null, 99.00, null);

  insert into _su_results values (9,
    case when v_cnt = 1 and v_row.platform_ai_enabled then 'PASS' else 'FAIL' end,
    format('switch set to true=%s; preserved across an unrelated edit=%s',
      v_cnt = 1, v_row.platform_ai_enabled));

  -- ───────────────────────────────────────────────────────────────────
  -- 10. And it can be switched back OFF. (Kill switch still works.)
  -- ───────────────────────────────────────────────────────────────────
  v_row := public.ops_set_platform_ai_config(false, null, null, null);

  insert into _su_results values (10,
    case when v_row.platform_ai_enabled = false then 'PASS' else 'FAIL' end,
    format('switch returned to false: %s', v_row.platform_ai_enabled = false));

  -- ───────────────────────────────────────────────────────────────────
  -- 11. AUTHORIZATION is unchanged: a non-admin still cannot call.
  -- ───────────────────────────────────────────────────────────────────
  --
  -- The fix touched the same functions that carry the admin gate, so
  -- this is re-proven rather than assumed.
  perform set_config('request.jwt.claims',
    json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  begin
    perform public.ops_record_ai_credential_rotation();
    insert into _su_results values (11, 'FAIL',
      'a non-platform-admin recorded a credential rotation');
  exception when others then
    insert into _su_results values (11, 'PASS',
      'non-admin refused: ' || sqlerrm);
  end;

  -- ───────────────────────────────────────────────────────────────────
  -- 12. A denied call has ZERO side effects.
  -- ───────────────────────────────────────────────────────────────────
  select count(*) into v_rows
    from public.audit_events
   where action_type like 'platform_ai.%'
     and actor_id not in (select user_id from public.platform_admins);

  insert into _su_results values (12,
    case when v_rows = 0 then 'PASS' else 'FAIL' end,
    format('audit rows written by non-admins: %s (want 0)', v_rows));
end $$;

select id, status, detail from _su_results order by id;

select count(*) filter (where status = 'PASS') as passed,
       count(*) filter (where status = 'FAIL') as failed,
       count(*) as total
  from _su_results;

do $$
declare v_failed int;
begin
  select count(*) into v_failed from _su_results where status = 'FAIL';
  if v_failed > 0 then
    raise exception 'platform-ai safeupdate suite: % assertion(s) FAILED', v_failed;
  end if;
end $$;

rollback;
