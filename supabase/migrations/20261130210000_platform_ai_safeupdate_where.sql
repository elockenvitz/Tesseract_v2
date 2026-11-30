-- Corrective: the two Ops RPCs that issue a WHERE-less UPDATE.
--
-- ─── The production failure ──────────────────────────────────────────
--
-- Clicking "Record rotation" in the Ops Portal returned:
--
--     UPDATE requires a WHERE clause
--
-- ─── Root cause, measured ────────────────────────────────────────────
--
-- `pg_db_role_setting` carries this for the `authenticator` role:
--
--     authenticator => session_preload_libraries=supautils, safeupdate
--                      statement_timeout=8s lock_timeout=8s
--
-- `authenticator` is the role PostgREST connects as before switching
-- to `authenticated`. So `safeupdate` is preloaded for EVERY request
-- that arrives through the API, and it rejects an UPDATE or DELETE
-- with no WHERE clause. It is a statement-level hook, not a privilege
-- check, so SECURITY DEFINER does not exempt it: the function runs as
-- its owner but in the caller's SESSION, where the library is loaded.
--
-- ─── Why this shipped, which is the part worth keeping ───────────────
--
-- Three separate verification routes all passed, and each missed it
-- for its own reason. None of them was careless; they were measuring
-- the wrong thing.
--
--   1. The isolated PG 17.11 harness has no `safeupdate` library at
--      all, so a WHERE-less UPDATE simply succeeds there. 19/19
--      assertions passed, honestly, against a database that could not
--      express this rule.
--   2. The read-only MCP connection is `supabase_read_only_user`,
--      which has no role setting, so `safeupdate` is not loaded. From
--      that session the extension reads as NOT INSTALLED -- so even
--      an inspection of production would have said the rule was absent.
--   3. The SQL Editor does not connect as `authenticator` either, so
--      applying the migration ran CREATE FUNCTION and never executed
--      the UPDATE. "Success. No rows returned" was true and told us
--      nothing about whether the function could run.
--
-- The transferable lesson: a SECURITY DEFINER function's behaviour
-- depends on the SESSION that calls it, and the only session that
-- matters for an API-reachable RPC is the one PostgREST opens. Testing
-- an RPC by any other route tests a different thing.
--
-- ─── What this migration changes ─────────────────────────────────────
--
-- Both affected UPDATEs now target the canonical row by primary key.
-- `platform_ai_config` is a singleton: PK `id`, one row, sentinel
-- 00000000-0000-0000-0000-000000000001, and no constraint enforcing
-- singularity. The id is resolved at call time rather than hardcoded,
-- so the functions stay correct if that sentinel ever changes, and
-- deterministically pick one row if a second ever appears.
--
-- The safe-update protection is NOT disabled, bypassed, or worked
-- around. It was right and the functions were wrong.
--
-- Everything else is carried over verbatim: the is_platform_admin()
-- gate and its position before any write, the allowlist validation,
-- the audit_events insert with its checksum, SECURITY DEFINER with a
-- pinned search_path, and the grants (CREATE OR REPLACE preserves
-- existing privileges, and the grants are restated at the end to make
-- that explicit rather than assumed).
--
-- NOT changed, because it does not have the defect: the three other
-- UPDATE sites were each verified against their DEPLOYED definitions
-- with a comment-stripped scan. `record_platform_ai_success` has a
-- WHERE (its rate-limit predicate), `reserve_platform_ai_budget` and
-- `settle_platform_ai_usage` both key on organization_id, and
-- `ops_set_org_ai_entitlement` uses INSERT ... ON CONFLICT DO UPDATE,
-- which safeupdate does not flag.

begin;

-- ─────────────────────────────────────────────────────────────────────
-- ops_set_platform_ai_config
-- ─────────────────────────────────────────────────────────────────────

create or replace function public.ops_set_platform_ai_config(
  p_platform_ai_enabled boolean default null,
  p_platform_model      text    default null,
  p_default_org_monthly_budget_usd numeric default null,
  p_max_tokens_per_request integer default null
)
returns public.platform_ai_config
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_before jsonb;
  v_row public.platform_ai_config;
  v_id uuid;
begin
  if not public.is_platform_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  -- The canonical row's primary key, resolved before anything is
  -- written. `order by id` makes the choice deterministic rather than
  -- whatever the heap returns first.
  select c.id into v_id
    from public.platform_ai_config c
   order by c.id
   limit 1;

  if v_id is null then
    -- Fail loudly. A silent no-op here would have the Ops page report
    -- a saved setting that was never stored.
    raise exception 'platform_ai_config has no row to update'
      using errcode = 'P0002';
  end if;

  select to_jsonb(c) into v_before
    from public.platform_ai_config c
   where c.id = v_id;

  -- A model outside the allowlist is refused here rather than at the
  -- provider. Picking a retired model is the exact failure that was
  -- sitting in the live row, and it presents as a broken feature
  -- rather than a bad setting.
  if p_platform_model is not null and not exists (
    select 1 from public.platform_ai_config c
     where c.id = v_id
       and p_platform_model = any (c.platform_model_allowlist)
  ) then
    raise exception 'model % is not in the supported allowlist', p_platform_model
      using errcode = '22023';
  end if;

  -- THE FIX: `where c.id = v_id`. Previously this had no WHERE clause
  -- and safeupdate rejected the statement before it ran.
  update public.platform_ai_config c set
    platform_ai_enabled = coalesce(p_platform_ai_enabled, c.platform_ai_enabled),
    platform_model      = coalesce(p_platform_model, c.platform_model),
    default_org_monthly_budget_usd =
      coalesce(p_default_org_monthly_budget_usd, c.default_org_monthly_budget_usd),
    max_tokens_per_request = coalesce(p_max_tokens_per_request, c.max_tokens_per_request),
    updated_at = now()
   where c.id = v_id
  returning * into v_row;

  insert into public.audit_events (
    actor_id, actor_type, entity_type, entity_id,
    action_type, action_category, from_state, to_state, metadata,
    checksum
  ) values (
    v_actor, 'user', 'platform_ai_config', v_row.id,
    'platform_ai.config_changed', 'state_change', v_before, to_jsonb(v_row),
    jsonb_build_object('source', 'ops_portal'),
    encode(extensions.digest(convert_to(jsonb_build_object(
      'occurred_at', now(), 'actor_id', v_actor, 'actor_type', 'user',
      'entity_type', 'platform_ai_config', 'entity_id', v_row.id,
      'action_type', 'platform_ai.config_changed',
      'from_state', v_before, 'to_state', to_jsonb(v_row), 'org_id', null
    )::text, 'UTF8'), 'sha256'), 'hex')
  );
  /*
   * org_id is deliberately left NULL: this is a PLATFORM-level change
   * belonging to no organization. The SELECT policy is
   * `org_id = current_org_id() OR is_platform_admin()`, so a
   * null-org row is still readable -- by platform admins only, which
   * is exactly the right audience for it.
   */

  return v_row;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────
-- ops_record_ai_credential_rotation
-- ─────────────────────────────────────────────────────────────────────

create or replace function public.ops_record_ai_credential_rotation()
returns public.platform_ai_config
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_row public.platform_ai_config;
  v_id uuid;
begin
  if not public.is_platform_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  select c.id into v_id
    from public.platform_ai_config c
   order by c.id
   limit 1;

  if v_id is null then
    raise exception 'platform_ai_config has no row to update'
      using errcode = 'P0002';
  end if;

  -- Records THAT a rotation happened, never any part of the key. The
  -- key is an edge function secret and never travels through the
  -- database, the browser or this function. Clearing
  -- credential_last_success_at is deliberate: after a rotation, the
  -- previous proof that a key worked no longer refers to the key now
  -- deployed, and Ops must show "configured, not yet proven".
  --
  -- THE FIX: `where c.id = v_id`.
  update public.platform_ai_config c
     set credential_rotated_at = now(),
         credential_rotated_by = v_actor,
         credential_last_success_at = null,
         updated_at = now()
   where c.id = v_id
  returning * into v_row;

  insert into public.audit_events (
    actor_id, actor_type, entity_type, entity_id,
    action_type, action_category, metadata, checksum
  ) values (
    v_actor, 'user', 'platform_ai_config', v_row.id,
    'platform_ai.credential_rotated', 'system',
    jsonb_build_object('source', 'ops_portal'),
    encode(extensions.digest(convert_to(jsonb_build_object(
      'occurred_at', now(), 'actor_id', v_actor, 'actor_type', 'user',
      'entity_type', 'platform_ai_config', 'entity_id', v_row.id,
      'action_type', 'platform_ai.credential_rotated',
      'from_state', null, 'to_state', null, 'org_id', null
    )::text, 'UTF8'), 'sha256'), 'hex')
  );

  return v_row;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────
-- Grants, restated
-- ─────────────────────────────────────────────────────────────────────
--
-- CREATE OR REPLACE preserves a function's existing privileges, so
-- these are not strictly required. They are restated because the
-- grant IS the authorization for this family of functions, and a
-- reader of this migration should not have to infer that the two
-- functions it rewrites kept theirs. Supabase also grants EXECUTE to
-- PUBLIC on function creation, so the revokes stay load-bearing.

revoke all on function public.ops_set_platform_ai_config(boolean, text, numeric, integer) from public, anon;
revoke all on function public.ops_record_ai_credential_rotation() from public, anon;
grant execute on function public.ops_set_platform_ai_config(boolean, text, numeric, integer) to authenticated, service_role;
grant execute on function public.ops_record_ai_credential_rotation() to authenticated, service_role;

commit;
