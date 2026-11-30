-- Platform-managed ACT AI: resolution, atomic budget, and Ops writes.
--
-- Two function classes with two different authorization models, kept
-- deliberately separate:
--
--   resolve_* / reserve_* / settle_*  -> service_role ONLY.
--     Called by the ai-chat edge function. These carry no auth.uid()
--     check because service_role carries no user identity; THE GRANT
--     IS THE AUTHORIZATION, exactly as for resolve_org_ai_config.
--     That makes the REVOKEs load-bearing, not belt-and-braces, and
--     it is why none of these may ever be added to REVIEWED_RPCS: no
--     frontend may call them.
--
--   ops_*  -> authenticated, gated on is_platform_admin() INSIDE.
--     Called by the Ops Portal. Authority is derived from the
--     platform_admins table via is_platform_admin(), never from a JWT
--     claim and never from an argument.
--
-- A note on what is NOT here: no function returns the Anthropic
-- credential, or any part of it, to any caller. The platform key is
-- an edge function secret and is not in the database. The only
-- credential facts in the database are timestamps.

begin;

-- ─────────────────────────────────────────────────────────────────────
-- Resolution (service_role only)
-- ─────────────────────────────────────────────────────────────────────

create or replace function public.resolve_platform_ai_entitlement(p_org_id uuid)
returns table (
  platform_ai_enabled   boolean,
  monthly_budget_usd    numeric,
  monthly_request_limit integer,
  model_allowlist       text[]
)
language sql
security definer
set search_path = public, pg_temp
stable
as $$
  -- No row means disabled: the join simply returns nothing, and the
  -- caller must treat an empty result as "not entitled". It does.
  select
    e.platform_ai_enabled,
    coalesce(e.monthly_budget_usd, c.default_org_monthly_budget_usd),
    e.monthly_request_limit,
    coalesce(e.model_allowlist, c.platform_model_allowlist)
  from public.organization_ai_entitlements e
  cross join public.platform_ai_config c
  where e.organization_id = p_org_id
  limit 1;
$$;

-- ─────────────────────────────────────────────────────────────────────
-- Atomic reservation (service_role only)
-- ─────────────────────────────────────────────────────────────────────

create or replace function public.reserve_platform_ai_budget(
  p_org_id       uuid,
  p_estimate_usd numeric
)
returns table (
  allowed      boolean,
  reason       text,
  reserved_usd numeric,
  budget_usd   numeric
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_enabled   boolean;
  v_budget    numeric;
  v_req_limit integer;
  v_period    date := (date_trunc('month', (now() at time zone 'utc')))::date;
  v_new       numeric;
  v_current   numeric;
begin
  if p_estimate_usd is null or p_estimate_usd < 0 then
    return query select false, 'invalid_estimate'::text, 0::numeric, 0::numeric;
    return;
  end if;

  select e.platform_ai_enabled,
         coalesce(e.monthly_budget_usd, c.default_org_monthly_budget_usd),
         e.monthly_request_limit
    into v_enabled, v_budget, v_req_limit
    from public.organization_ai_entitlements e
    cross join public.platform_ai_config c
   where e.organization_id = p_org_id;

  -- Fails closed on BOTH shapes of "no": no entitlement row at all,
  -- and a row that has been switched off.
  if not found or v_enabled is not true then
    return query select false, 'not_entitled'::text, 0::numeric, 0::numeric;
    return;
  end if;

  insert into public.organization_ai_budget_counters (organization_id, period_month)
  values (p_org_id, v_period)
  on conflict (organization_id, period_month) do nothing;

  -- THE atomic step. The WHERE clause both tests the cap and takes the
  -- row lock, so two concurrent requests cannot both read the same
  -- pre-spend total and both pass. Under READ COMMITTED the second
  -- UPDATE blocks on the first, then re-evaluates this predicate
  -- against the newly committed row, so the cap holds.
  --
  -- This is what makes the monthly budget a LIMIT rather than a
  -- reporting threshold. See the migration header for what it still
  -- does not bound.
  -- Every column reference is alias-qualified because this function
  -- RETURNS TABLE (..., reserved_usd numeric, ...), which puts an OUT
  -- variable of that exact name in scope. Unqualified, `reserved_usd`
  -- is ambiguous and PL/pgSQL refuses the statement at run time, not
  -- at create time: the function was created clean and failed on its
  -- first real call.
  update public.organization_ai_budget_counters c
     set reserved_usd    = c.reserved_usd + p_estimate_usd,
         request_count   = c.request_count + 1,
         unsettled_count = c.unsettled_count + 1,
         updated_at      = now()
   where c.organization_id = p_org_id
     and c.period_month    = v_period
     and c.reserved_usd + p_estimate_usd <= v_budget
     -- The request ceiling rides on the SAME statement as the money
     -- ceiling, so it is atomic for free. A second statement would
     -- have reintroduced exactly the read-then-act race this function
     -- exists to remove.
     and (v_req_limit is null or c.request_count < v_req_limit)
  returning c.reserved_usd into v_new;

  if v_new is null then
    select b.reserved_usd, b.request_count into v_current, v_req_limit
      from public.organization_ai_budget_counters b
     where b.organization_id = p_org_id and b.period_month = v_period;
    -- Name which ceiling was hit. "Denied" with no reason is what
    -- makes an entitlement problem take a day to diagnose.
    return query select false,
      case when coalesce(v_current, 0) + p_estimate_usd > v_budget
           then 'budget_exhausted' else 'request_limit_reached' end::text,
      coalesce(v_current, 0::numeric), v_budget;
    return;
  end if;

  return query select true, 'ok'::text, v_new, v_budget;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────
-- Settlement (service_role only)
-- ─────────────────────────────────────────────────────────────────────

create or replace function public.settle_platform_ai_usage(
  p_org_id       uuid,
  p_estimate_usd numeric,
  p_actual_usd   numeric
)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  -- Releases the estimate and books the actual in one statement. A
  -- request that cost less than estimated returns the difference to
  -- the org's budget immediately; one that cost more consumes it.
  --
  -- greatest(...,0) guards the arithmetic, not the accounting: a
  -- double settle would otherwise drive the reservation negative and
  -- quietly hand the org free budget.
  update public.organization_ai_budget_counters
     set reserved_usd    = greatest(0, reserved_usd - p_estimate_usd + coalesce(p_actual_usd, 0)),
         actual_usd      = actual_usd + coalesce(p_actual_usd, 0),
         unsettled_count = greatest(0, unsettled_count - 1),
         updated_at      = now()
   where organization_id = p_org_id
     and period_month    = (date_trunc('month', (now() at time zone 'utc')))::date;
$$;

-- ─────────────────────────────────────────────────────────────────────
-- Credential liveness (service_role only)
-- ─────────────────────────────────────────────────────────────────────

create or replace function public.record_platform_ai_success()
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  -- Stamped after a platform-funded call actually succeeds, which is
  -- the ONLY honest evidence that a working key is deployed. Without
  -- it the Ops page could only report "a model is chosen", and an
  -- operator would read that as "the credential works".
  --
  -- Rate-limited to once an hour INSIDE the statement rather than in
  -- the caller: at one write per request this would be a hot row on
  -- a single-row table, and every AI request in the platform would
  -- serialise behind its lock. The predicate means the common case
  -- matches zero rows and takes no lock at all.
  update public.platform_ai_config
     set credential_last_success_at = now()
   where credential_last_success_at is null
      or credential_last_success_at < now() - interval '1 hour';
$$;

revoke all on function public.record_platform_ai_success() from public, anon, authenticated;
grant execute on function public.record_platform_ai_success() to service_role;

-- ─────────────────────────────────────────────────────────────────────
-- Ops writes (authenticated, platform admins only)
-- ─────────────────────────────────────────────────────────────────────

create or replace function public.ops_set_org_ai_entitlement(
  p_org_id              uuid,
  p_enabled             boolean,
  p_monthly_budget_usd  numeric default null,
  p_monthly_request_limit integer default null,
  p_notes               text    default null
)
returns public.organization_ai_entitlements
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_before jsonb;
  v_row public.organization_ai_entitlements;
begin
  -- Authority comes from platform_admins via is_platform_admin(),
  -- which reads server-side data. It is NOT derived from a JWT claim,
  -- and p_org_id is NOT evidence of anything: it is the thing being
  -- authorized, not the authorization.
  if not public.is_platform_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  if p_org_id is null then
    raise exception 'organization id is required' using errcode = '22023';
  end if;

  select to_jsonb(e) into v_before
    from public.organization_ai_entitlements e
   where e.organization_id = p_org_id;

  insert into public.organization_ai_entitlements as t (
    organization_id, platform_ai_enabled, monthly_budget_usd,
    monthly_request_limit, notes,
    activated_at, activated_by, deactivated_at, deactivated_by
  ) values (
    p_org_id, coalesce(p_enabled, false), p_monthly_budget_usd,
    p_monthly_request_limit, p_notes,
    case when p_enabled then now() end,
    case when p_enabled then v_actor end,
    case when not coalesce(p_enabled, false) then now() end,
    case when not coalesce(p_enabled, false) then v_actor end
  )
  on conflict (organization_id) do update set
    platform_ai_enabled = coalesce(p_enabled, false),
    monthly_budget_usd  = p_monthly_budget_usd,
    monthly_request_limit = p_monthly_request_limit,
    notes               = coalesce(p_notes, t.notes),
    -- Keep the ORIGINAL activation stamp when re-saving an already
    -- active entitlement, so "active since" stays true across a budget
    -- edit. Only a genuine off -> on transition restamps it.
    activated_at   = case when p_enabled and not t.platform_ai_enabled then now()
                          when p_enabled then t.activated_at end,
    activated_by   = case when p_enabled and not t.platform_ai_enabled then v_actor
                          when p_enabled then t.activated_by end,
    deactivated_at = case when not coalesce(p_enabled, false) and t.platform_ai_enabled then now()
                          when not coalesce(p_enabled, false) then t.deactivated_at end,
    deactivated_by = case when not coalesce(p_enabled, false) and t.platform_ai_enabled then v_actor
                          when not coalesce(p_enabled, false) then t.deactivated_by end,
    updated_at = now()
  returning * into v_row;

  -- Reuse the existing audit table rather than inventing a second
  -- one. Every administrative change to who may spend platform money
  -- lands here with the actor, the org and both states.
  /*
   * `action_category` is CHECK-constrained to a fixed vocabulary that
   * does NOT include 'admin', and `checksum` is NOT NULL with no
   * default. Both were verified against the live catalog on
   * 2026-11-30. Getting either wrong does not degrade the audit trail
   * -- it raises, and because this INSERT is in the same transaction
   * as the entitlement write, the activation itself fails. An
   * administrator could not switch any organization on.
   *
   * The checksum mirrors `record_process_event`, the canonical writer:
   * a sha256 over the identifying fields, so a row cannot be edited
   * afterwards without detection. `digest` lives in the `extensions`
   * schema and this function pins search_path to public, so it must be
   * schema-qualified or it resolves to nothing.
   */
  insert into public.audit_events (
    actor_id, actor_type, entity_type, entity_id, entity_display_name,
    action_type, action_category, from_state, to_state, org_id, metadata,
    checksum
  ) values (
    v_actor, 'user', 'organization_ai_entitlement', p_org_id,
    (select name from public.organizations where id = p_org_id),
    case when coalesce(p_enabled, false) then 'platform_ai.activated'
         else 'platform_ai.deactivated' end,
    'state_change', v_before, to_jsonb(v_row), p_org_id,
    jsonb_build_object('source', 'ops_portal'),
    encode(extensions.digest(convert_to(jsonb_build_object(
      'occurred_at', now(), 'actor_id', v_actor, 'actor_type', 'user',
      'entity_type', 'organization_ai_entitlement', 'entity_id', p_org_id,
      'action_type', case when coalesce(p_enabled, false)
                          then 'platform_ai.activated'
                          else 'platform_ai.deactivated' end,
      'from_state', v_before, 'to_state', to_jsonb(v_row), 'org_id', p_org_id
    )::text, 'UTF8'), 'sha256'), 'hex')
  );

  return v_row;
end;
$$;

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
begin
  if not public.is_platform_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  select to_jsonb(c) into v_before from public.platform_ai_config c limit 1;

  -- A model outside the allowlist is refused here rather than at the
  -- provider. Picking a retired model is the exact failure that is
  -- already sitting in the live row, and it presents as a broken
  -- feature rather than a bad setting.
  if p_platform_model is not null and not exists (
    select 1 from public.platform_ai_config c
     where p_platform_model = any (c.platform_model_allowlist)
  ) then
    raise exception 'model % is not in the supported allowlist', p_platform_model
      using errcode = '22023';
  end if;

  update public.platform_ai_config set
    platform_ai_enabled = coalesce(p_platform_ai_enabled, platform_ai_enabled),
    platform_model      = coalesce(p_platform_model, platform_model),
    default_org_monthly_budget_usd =
      coalesce(p_default_org_monthly_budget_usd, default_org_monthly_budget_usd),
    max_tokens_per_request = coalesce(p_max_tokens_per_request, max_tokens_per_request),
    updated_at = now()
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

create or replace function public.ops_record_ai_credential_rotation()
returns public.platform_ai_config
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_row public.platform_ai_config;
begin
  if not public.is_platform_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  -- Records THAT a rotation happened, never any part of the key. The
  -- key is set with `supabase secrets set` and never travels through
  -- the database, the browser or this function.
  update public.platform_ai_config
     set credential_rotated_at = now(),
         credential_rotated_by = v_actor,
         credential_last_success_at = null,
         updated_at = now()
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

create or replace function public.ops_list_org_ai_entitlements()
returns table (
  organization_id     uuid,
  organization_name   text,
  platform_ai_enabled boolean,
  monthly_budget_usd  numeric,
  monthly_request_limit integer,
  activated_at        timestamptz,
  notes               text,
  reserved_usd        numeric,
  actual_usd          numeric,
  request_count       integer,
  unsettled_count     integer,
  member_count        bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  -- Every organization, not only entitled ones, so Ops can activate
  -- one that has no row yet. A null entitlement reads as disabled,
  -- which is exactly what it means.
  return query
  select
    o.id,
    o.name,
    coalesce(e.platform_ai_enabled, false),
    coalesce(e.monthly_budget_usd, c.default_org_monthly_budget_usd),
    e.monthly_request_limit,
    e.activated_at,
    e.notes,
    coalesce(b.reserved_usd, 0::numeric),
    coalesce(b.actual_usd, 0::numeric),
    coalesce(b.request_count, 0),
    coalesce(b.unsettled_count, 0),
    (select count(*) from public.organization_memberships m
      where m.organization_id = o.id and m.status = 'active')
  from public.organizations o
  cross join public.platform_ai_config c
  left join public.organization_ai_entitlements e on e.organization_id = o.id
  left join public.organization_ai_budget_counters b
    on b.organization_id = o.id
   and b.period_month = (date_trunc('month', (now() at time zone 'utc')))::date
  order by coalesce(e.platform_ai_enabled, false) desc, o.name;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────
-- Grants
-- ─────────────────────────────────────────────────────────────────────
--
-- Supabase grants EXECUTE on every new public function to PUBLIC by
-- default, so a function is born anon-executable. Each revoke below is
-- the authorization control itself, not a precaution.

revoke all on function public.resolve_platform_ai_entitlement(uuid) from public, anon, authenticated;
revoke all on function public.reserve_platform_ai_budget(uuid, numeric) from public, anon, authenticated;
revoke all on function public.settle_platform_ai_usage(uuid, numeric, numeric) from public, anon, authenticated;
grant execute on function public.resolve_platform_ai_entitlement(uuid) to service_role;
grant execute on function public.reserve_platform_ai_budget(uuid, numeric) to service_role;
grant execute on function public.settle_platform_ai_usage(uuid, numeric, numeric) to service_role;

revoke all on function public.ops_set_org_ai_entitlement(uuid, boolean, numeric, integer, text) from public, anon;
revoke all on function public.ops_set_platform_ai_config(boolean, text, numeric, integer) from public, anon;
revoke all on function public.ops_record_ai_credential_rotation() from public, anon;
revoke all on function public.ops_list_org_ai_entitlements() from public, anon;
grant execute on function public.ops_set_org_ai_entitlement(uuid, boolean, numeric, integer, text) to authenticated, service_role;
grant execute on function public.ops_set_platform_ai_config(boolean, text, numeric, integer) to authenticated, service_role;
grant execute on function public.ops_record_ai_credential_rotation() to authenticated, service_role;
grant execute on function public.ops_list_org_ai_entitlements() to authenticated, service_role;

commit;
