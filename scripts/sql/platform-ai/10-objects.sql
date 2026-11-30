-- Objects the platform-managed AI changeset depends on that
-- `scripts/sql/isolated/00-harness.sql` does not already provide.
--
-- Transcribed from the live catalogue on 2026-11-30 via
-- pg_get_functiondef() and information_schema, NOT invented. The
-- harness README is right that a subset drifts, so each object below
-- is reduced to the columns the changeset actually touches, and the
-- preconditions block fails loudly rather than letting a test pass
-- against a shape production does not have.
--
-- Where this is deliberately a subset:
--   1. platform_admins keeps only (user_id, created_at). Production
--      has no other columns, so this one is exact.
--   2. audit_events keeps the 12 columns the RPCs write plus the two
--      the suite reads back. Production has 26; the rest are nullable
--      and irrelevant here. If a NOT NULL is ever added to one of
--      them, the RPCs break in production and pass here, so the
--      preconditions block below asserts the writable set.
--   3. organizations/organization_memberships come from the harness.

\set ON_ERROR_STOP on

do $$
begin
  if to_regclass('public.organizations') is null then
    raise exception 'precondition: load scripts/sql/isolated/00-harness.sql first';
  end if;
  if to_regclass('public.organization_memberships') is null then
    raise exception 'precondition: organization_memberships missing from the harness';
  end if;
  if to_regproc('public.current_org_id') is null then
    raise exception 'precondition: current_org_id() missing from the harness';
  end if;
end $$;

-- ─── organization_memberships: columns the harness omits ─────────────
-- Production carries role (not null) and is_org_admin; the harness
-- subset has neither, and assertion 5 turns on an org admin being
-- distinguishable from a plain member. Added rather than assumed.

alter table public.organization_memberships
  add column if not exists role text not null default 'member',
  add column if not exists is_org_admin boolean default false;

-- ─── organization_ai_config (post-Vault shape) ───────────────────────
-- Assertion 18 checks that switching platform funding off leaves an
-- org's own BYOK configuration intact. That needs the table to exist
-- in its CURRENT shape: byok_secret_id is a Vault pointer and
-- byok_api_key no longer exists (migration 20261110020000 dropped it
-- with the plaintext column). Recreating the dropped column here
-- would make the assertion lie.

create table if not exists public.organization_ai_config (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  byok_provider text,
  byok_model text,
  byok_enabled boolean not null default false,
  byok_secret_id uuid,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ─── platform_admins + is_platform_admin() ───────────────────────────
-- Exact copy of the production function body.

create table if not exists public.platform_admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.is_platform_admin()
returns boolean
language sql
stable security definer
set search_path to 'public'
as $function$
  SELECT EXISTS (
    SELECT 1 FROM platform_admins WHERE user_id = auth.uid()
  );
$function$;

-- ─── audit_events (subset) ───────────────────────────────────────────

create table if not exists public.audit_events (
  id uuid primary key default gen_random_uuid(),
  occurred_at timestamptz not null default now(),
  recorded_at timestamptz not null default now(),
  actor_id uuid,
  actor_type text,
  actor_role text,
  actor_email text,
  actor_name text,
  -- NOT NULL, and the two CHECKs below, are transcribed from the LIVE
  -- catalog (2026-11-30), not from a migration file. They were missing
  -- from this harness, and their absence let three RPC audit INSERTs
  -- pass here that would every one of them have RAISED in production
  -- -- taking the enclosing transaction with them, so no organization
  -- could ever have been activated. The note at the top of this file
  -- anticipated the shape of this bug and still did not catch it,
  -- because it assumed a constraint would be ADDED later rather than
  -- already being there and simply not copied.
  entity_type text not null,
  entity_id uuid not null,
  entity_display_name text,
  parent_entity_type text,
  parent_entity_id uuid,
  action_type text not null,
  action_category text not null,
  from_state jsonb,
  to_state jsonb,
  changed_fields text[],
  metadata jsonb,
  search_text text,
  asset_symbol text,
  org_id uuid,
  team_id uuid,
  checksum text not null,
  portfolio_id uuid,
  asset_id uuid,
  constraint valid_action_category check (action_category = any (array[
    'lifecycle', 'state_change', 'field_edit', 'relationship',
    'access', 'system', 'content_change', 'research_layout'
  ])),
  -- The PRE-migration list, exactly as production has it. The
  -- migration under test is what extends it, so a suite run against
  -- an un-migrated database must reject the new entity types.
  constraint valid_entity_type check (entity_type = any (array[
    'trade_idea', 'pair_trade', 'order', 'execution', 'asset', 'coverage',
    'portfolio', 'simulation', 'user', 'team', 'comment', 'attachment',
    'audit_explorer', 'lab_variant', 'trade_lab_view', 'layout_template',
    'organization', 'morph_session', 'process_run', 'process_requirement'
  ]))
);

-- `digest` is in the `extensions` schema in production, not `public`.
-- The RPCs schema-qualify it for that reason; if this harness put it
-- in public, the qualified call would fail here and pass there.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- ─── platform_ai_config (pre-migration shape) ────────────────────────
--
-- This is the shape BEFORE the changeset, deliberately: the suite has
-- to be able to run red against it. platform_model carries the retired
-- model string that is in the live row, so the migration's corrective
-- UPDATE has something real to correct.

create table if not exists public.platform_ai_config (
  id uuid primary key default '00000000-0000-0000-0000-000000000001'::uuid,
  platform_ai_enabled boolean default false,
  platform_provider text default 'anthropic',
  platform_model text default 'claude-3-5-sonnet-20241022',
  allow_byok boolean default true,
  daily_request_limit integer default 100,
  monthly_request_limit integer default 2000,
  daily_token_limit_per_user bigint default 500000,
  monthly_budget_usd_per_user numeric default 20.0000,
  max_tokens_per_request integer default 4096,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.platform_ai_config (id)
values ('00000000-0000-0000-0000-000000000001')
on conflict (id) do nothing;

alter table public.platform_ai_config enable row level security;
drop policy if exists "Platform AI config readable by authenticated users"
  on public.platform_ai_config;
create policy "Platform AI config readable by authenticated users"
  on public.platform_ai_config for select to authenticated using (true);

-- Reproduce Supabase's default grants, because the changeset's
-- REVOKEs are part of what is being tested. Without this, the revokes
-- would pass vacuously by revoking a privilege nobody had.
grant select, insert, update, delete on public.platform_ai_config to authenticated;
grant select, insert, update, delete on public.audit_events to authenticated;

do $$
declare v_missing text;
begin
  select string_agg(c, ', ') into v_missing
  from unnest(array[
    'actor_id','actor_type','entity_type','entity_id','entity_display_name',
    'action_type','action_category','from_state','to_state','org_id','metadata'
  ]) c
  where not exists (
    select 1 from information_schema.columns
     where table_schema='public' and table_name='audit_events' and column_name=c
  );
  if v_missing is not null then
    raise exception 'audit_events subset is missing: %', v_missing;
  end if;
end $$;

select 'platform-ai preconditions loaded' as status;
