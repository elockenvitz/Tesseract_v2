-- organization_members_v object graph for the isolated harness.
--
-- Transcribed from the live catalogue on 2026-11-29 with pg_get_viewdef(),
-- pg_get_functiondef(), pg_policy/pg_get_expr() and information_schema.columns
-- -- NOT from supabase/migrations/, which does not describe production. In this
-- case the migrations say nothing at all: `grep -rl security_invoker
-- supabase/migrations` matches zero of 371 files, and the only migration that
-- even mentions one of these views (20261106150000) does not create it. The
-- whole view set was created directly in production.
--
-- Loads on top of scripts/sql/isolated/00-harness.sql, which supplies
-- auth.users, public.users, organizations, organization_memberships and
-- current_org_id().
--
-- Deliberate subset. These production objects are NOT reproduced, and no
-- assertion in the suite depends on them:
--   * the other 24 columns of user_profile_extended (market-data preferences,
--     notification settings, free-text descriptions). The seven the view
--     selects are reproduced.
--   * organization_memberships.role_id's foreign key to user_role_definitions;
--     the view selects the id and never joins it.
--   * every policy that is not a SELECT policy on the three base tables. The
--     question this suite asks is a read question.
--
-- Everything the view's predicate, the three base tables' SELECT policies,
-- current_org_id() and is_platform_admin() touch IS reproduced.

\set ON_ERROR_STOP on

-- ── Preconditions: fail loudly rather than silently test a subset ─────────
do $$
begin
  if to_regclass('public.users') is null
     or to_regclass('public.organizations') is null
     or to_regclass('public.organization_memberships') is null then
    raise exception 'load scripts/sql/isolated/00-harness.sql first';
  end if;
  if to_regprocedure('public.current_org_id()') is null then
    raise exception 'current_org_id() missing: load 00-harness.sql first';
  end if;
end $$;

-- ── Columns the view reads that the harness subset does not carry ─────────
alter table public.users add column if not exists email text;
alter table public.users add column if not exists first_name text;
alter table public.users add column if not exists last_name text;
alter table public.users add column if not exists coverage_admin boolean default false;

alter table public.organization_memberships add column if not exists role_id uuid;
alter table public.organization_memberships add column if not exists is_org_admin boolean default false;
alter table public.organization_memberships add column if not exists title text;
alter table public.organization_memberships add column if not exists joined_at timestamptz;
alter table public.organization_memberships add column if not exists created_at timestamptz default now();
alter table public.organization_memberships add column if not exists suspended_at timestamptz;
alter table public.organization_memberships add column if not exists suspended_by uuid;
alter table public.organization_memberships add column if not exists suspension_reason text;

-- ── user_profile_extended (the seven columns the view selects) ────────────
create table if not exists public.user_profile_extended (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  title varchar,
  user_type varchar(50),
  investment_style jsonb,
  time_horizon jsonb,
  market_cap_focus jsonb,
  geography_focus jsonb,
  sector_focus jsonb,
  ops_departments jsonb,
  compliance_areas jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- ── platform_admins + is_platform_admin() ────────────────────────────────
create table if not exists public.platform_admins (
  user_id uuid primary key references public.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from platform_admins where user_id = auth.uid()
  );
$$;

-- ── RLS and the SELECT policies, verbatim from pg_policy ─────────────────
--
-- These are the policies that decide what `security_invoker = true` would
-- admit. Note what user_profile_extended has and does NOT have: an own-row
-- policy and a coverage_admin policy, and NO same-organization policy and NO
-- platform-admin policy. That asymmetry is the whole finding.
alter table public.users enable row level security;
alter table public.organization_memberships enable row level security;
alter table public.user_profile_extended enable row level security;
alter table public.platform_admins enable row level security;

drop policy if exists "Users can read their own profile" on public.users;
create policy "Users can read their own profile" on public.users
  for select to authenticated using (auth.uid() = id);

drop policy if exists "Users can read users in current org" on public.users;
create policy "Users can read users in current org" on public.users
  for select using (
    (auth.uid() = id) or (exists (
      select 1 from organization_memberships om
      where om.user_id = users.id
        and om.organization_id = current_org_id()
        and om.status = 'active'))
  );

drop policy if exists "Platform admins can read all users" on public.users;
create policy "Platform admins can read all users" on public.users
  for select to authenticated using (is_platform_admin());

drop policy if exists "Users can read own memberships" on public.organization_memberships;
create policy "Users can read own memberships" on public.organization_memberships
  for select using (user_id = auth.uid());

drop policy if exists "Users can view current org memberships" on public.organization_memberships;
create policy "Users can view current org memberships" on public.organization_memberships
  for select using (organization_id = current_org_id() and status = 'active');

drop policy if exists "Platform admins can read all memberships" on public.organization_memberships;
create policy "Platform admins can read all memberships" on public.organization_memberships
  for select to authenticated using (is_platform_admin());

drop policy if exists user_profile_extended_select_own on public.user_profile_extended;
create policy user_profile_extended_select_own on public.user_profile_extended
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists user_profile_extended_select_admin on public.user_profile_extended;
create policy user_profile_extended_select_admin on public.user_profile_extended
  for select to authenticated using (
    exists (select 1 from users where users.id = auth.uid() and users.coverage_admin = true)
  );

-- ── Grants, matching production's measured posture ───────────────────────
grant select on public.users, public.organization_memberships, public.user_profile_extended
  to authenticated;
revoke all on public.platform_admins from anon, authenticated;

-- ── The view, definer-rights, exactly as production holds it ─────────────
--
-- No `WITH (security_invoker = true)`. That is production's posture, and
-- 20-security-invoker-probe.sql flips it so the suite can measure what the
-- flip costs.
create or replace view public.organization_members_v as
 select om.id,
    om.user_id,
    om.organization_id,
    om.role_id,
    om.is_org_admin,
    om.title as membership_title,
    om.status,
    om.joined_at,
    om.created_at,
    om.suspended_at,
    om.suspended_by,
    om.suspension_reason,
    u.email as user_email,
    u.first_name as user_first_name,
    u.last_name as user_last_name,
    u.coverage_admin as user_coverage_admin,
    coalesce(nullif(trim(both from (coalesce(u.first_name, ''::text) || ' '::text) || coalesce(u.last_name, ''::text)), ''::text), split_part(u.email, '@'::text, 1), 'Unknown'::text) as user_full_name,
    up.user_type as profile_user_type,
    coalesce(up.title, om.title::character varying) as profile_title,
    coalesce(up.sector_focus, '[]'::jsonb) as sector_focus,
    coalesce(up.investment_style, '[]'::jsonb) as investment_style,
    coalesce(up.market_cap_focus, '[]'::jsonb) as market_cap_focus,
    coalesce(up.geography_focus, '[]'::jsonb) as geography_focus,
    coalesce(up.time_horizon, '[]'::jsonb) as time_horizon,
    coalesce(up.ops_departments, '[]'::jsonb) as ops_departments,
    coalesce(up.compliance_areas, '[]'::jsonb) as compliance_areas
   from organization_memberships om
     join users u on u.id = om.user_id
     left join user_profile_extended up on up.user_id = om.user_id
  where om.organization_id = current_org_id() or is_platform_admin();

-- anon holds no grant on the view in production; keep it that way here so the
-- suite's anonymous assertion is measuring the real control.
revoke all on public.organization_members_v from anon;
grant select on public.organization_members_v to authenticated;

select 'org-members-view objects loaded' as status;
