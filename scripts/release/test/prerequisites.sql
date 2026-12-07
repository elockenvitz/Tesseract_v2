-- Meaningful schema prerequisites for the disposable release test.
--
-- NOT a copy of production. These are the tables, columns, roles and helper
-- functions the twelve manifest migrations actually reference, so that the
-- six APPLY files execute for real rather than against a mock. Anything a
-- migration does not touch is absent on purpose: a smaller surface makes a
-- missing dependency fail loudly instead of passing by luck.
--
-- Production-specific behaviour that CANNOT be reproduced here is listed in
-- the test's own output, not papered over.

create schema if not exists auth;
create schema if not exists supabase_migrations;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;

-- The history table Supabase's CLI writes, and the only table this release
-- writes outside the migrations themselves.
create table if not exists supabase_migrations.schema_migrations (
  version text primary key,
  statements text[],
  name text
);

create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text
);

create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;

create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Test Org'
);

create table if not exists public.organization_memberships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  role_id uuid,
  is_org_admin boolean not null default false,
  title text,
  status text not null default 'active',
  joined_at timestamptz not null default now(),
  invited_at timestamptz,
  invited_by uuid,
  expires_at timestamptz,
  suspended_at timestamptz,
  suspended_by uuid,
  suspension_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Column set driven by what organization_members_v actually selects: the
-- view is 26 columns and the migration is only exercised honestly if every
-- one of them resolves.
create table if not exists public.user_profile_extended (
  user_id uuid primary key references auth.users(id) on delete cascade,
  user_type text,
  title varchar(255),
  sector_focus jsonb,
  investment_style jsonb,
  market_cap_focus jsonb,
  geography_focus jsonb,
  time_horizon jsonb,
  ops_departments jsonb,
  compliance_areas jsonb
);

create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text, first_name text, last_name text,
  coverage_admin boolean not null default false,
  current_organization_id uuid references public.organizations(id)
);

create or replace function public.current_org_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.org', true), '')::uuid $$;

create or replace function public.is_platform_admin() returns boolean language sql stable as
  $$ select coalesce(nullif(current_setting('test.platform_admin', true), '')::boolean, false) $$;

create or replace function public.is_member_of_org(p_org uuid) returns boolean language sql stable as
  $$ select exists (
       select 1 from public.organization_memberships m
       where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active') $$;

-- 20261129140000 recreates this view; the test creates a DIFFERENT earlier
-- shape so the migration has something to replace.
create table if not exists public.roles (
  id uuid primary key default gen_random_uuid(), name text, description text
);

create table if not exists public.assets (
  id uuid primary key default gen_random_uuid(),
  symbol text not null,
  company_name text,
  exchange text,
  current_price numeric,
  created_at timestamptz not null default now()
);

-- 20261203020000 adds currency/price_basis and drops the symbol+date key, so
-- that key must exist beforehand. This is the manifest's declared pre-state.
create table if not exists public.price_history_cache (
  id uuid primary key default gen_random_uuid(),
  symbol text not null,
  date date not null,
  open numeric, high numeric, low numeric, close numeric,
  volume bigint,
  source text,
  created_at timestamptz not null default now(),
  constraint price_history_cache_symbol_date_key unique (symbol, date)
);

create table if not exists public.price_targets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id),
  asset_id uuid references public.assets(id),
  type text,
  price numeric,
  created_at timestamptz not null default now()
);

create table if not exists public.analyst_price_targets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id),
  scenario_id uuid,
  user_id uuid references auth.users(id),
  price numeric,
  created_at timestamptz not null default now()
);

create table if not exists public.platform_ai_config (
  id uuid primary key default gen_random_uuid(),
  platform_funded_enabled boolean not null default false,
  platform_model text,
  monthly_budget_usd numeric,
  max_requests_per_day integer,
  credential_rotated_at timestamptz,
  last_success_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.audit_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid,
  actor_user_id uuid,
  entity_type text,
  entity_id text,
  action text,
  metadata jsonb,
  created_at timestamptz not null default now(),
  constraint valid_entity_type check (entity_type = any (array[
    'trade_idea','pair_trade','order','execution','asset','coverage',
    'portfolio','simulation','user','team','comment','attachment',
    'audit_explorer','lab_variant','trade_lab_view','layout_template',
    'organization','morph_session','process_run','process_requirement'
  ]))
);

create table if not exists public.portfolios (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id),
  name text
);

create table if not exists public.pilot_scenarios (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id),
  slug text, title text, reasoning text
);

create table if not exists public.trade_proposals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id),
  asset_id uuid references public.assets(id),
  created_at timestamptz not null default now()
);

create table if not exists public.trade_proposal_versions (
  id uuid primary key default gen_random_uuid(),
  proposal_id uuid references public.trade_proposals(id) on delete cascade,
  organization_id uuid references public.organizations(id),
  reasoning text,
  rationale text,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.decision_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id),
  asset_id uuid references public.assets(id),
  proposal_id uuid references public.trade_proposals(id),
  requested_by uuid,
  status text,
  created_at timestamptz not null default now()
);

create table if not exists public.accepted_trades (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id),
  asset_id uuid references public.assets(id),
  quantity numeric, price numeric, source text,
  created_at timestamptz not null default now()
);

create table if not exists public.trade_queue_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id),
  asset_id uuid references public.assets(id),
  trade_stage text,
  created_at timestamptz not null default now()
);

-- 20261202090000 attaches a trigger to the simulation promotion path.
create table if not exists public.trade_lab_simulations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id),
  status text,
  sizing_resolved boolean,
  created_at timestamptz not null default now()
);

-- ── Financial rows, for the demo split-basis correction (20261207230000) ────
--
-- These are reproduced at production's EXACT numeric precision, because the
-- precision is load-bearing for the migration that reads them: it divides a
-- price by a split ratio and asserts the product is unchanged to the cent. A
-- looser scale would round the difference away and let the assertion pass on
-- a number production would never produce.
--
-- Production's own definitions, read from information_schema on 2026-12-07:
--   shares numeric(15,4)   price numeric(12,4)   cost numeric(15,2)

create table if not exists public.portfolio_holdings (
  id uuid primary key default gen_random_uuid(),
  portfolio_id uuid not null references public.portfolios(id),
  asset_id uuid not null references public.assets(id),
  shares numeric(15,4) not null,
  price numeric(12,4) not null,
  cost numeric(15,2) not null,
  date date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz default now(),
  created_by uuid
);

-- `simulations` PERSISTS a copy of the book in `baseline_holdings`, which is
-- the only reason a holdings correction has to consider it at all.
create table if not exists public.simulations (
  id uuid primary key default gen_random_uuid(),
  portfolio_id uuid not null references public.portfolios(id),
  name text not null,
  status text not null,
  baseline_holdings jsonb,
  baseline_total_value numeric,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz default now()
);

-- The actual Trade Lab drafts. NOT `trade_lab_simulation_items`, which is the
-- shared-view inclusion table and holds zero rows in production.
create table if not exists public.simulation_trades (
  id uuid primary key default gen_random_uuid(),
  simulation_id uuid not null references public.simulations(id),
  asset_id uuid references public.assets(id),
  visibility_tier text default 'active',
  created_at timestamptz not null default now()
);

-- Production carries a BEFORE UPDATE trigger on each of these. Reproduced
-- because a trigger that rewrites a column during an UPDATE is exactly the
-- kind of thing that can invalidate an assertion made immediately after it.
create or replace function public.update_updated_at_column() returns trigger
language plpgsql as $$
begin new.updated_at = now(); return new; end
$$;

drop trigger if exists update_portfolio_holdings_updated_at on public.portfolio_holdings;
create trigger update_portfolio_holdings_updated_at
  before update on public.portfolio_holdings
  for each row execute function public.update_updated_at_column();

drop trigger if exists simulations_updated_at on public.simulations;
create trigger simulations_updated_at
  before update on public.simulations
  for each row execute function public.update_updated_at_column();
