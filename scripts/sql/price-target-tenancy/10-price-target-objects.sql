-- Price target object graph for the isolated harness.
--
-- Transcribed from the live catalogue on 2026-11-28 with
-- pg_get_functiondef(), pg_get_constraintdef(), pg_get_triggerdef() and
-- pg_policies, NOT from supabase/migrations/, which does not describe
-- production. Loads on top of scripts/sql/isolated/00-harness.sql, which
-- supplies auth.users, public.users, organizations,
-- organization_memberships, assets, current_org_id() and
-- is_active_member_of_current_org().
--
-- Deliberate subset. These production objects are NOT reproduced, and no
-- assertion in the suite depends on them:
--   * track_price_target_changes / price_target_history and
--     notify_price_target_changes / notifications, both AFTER UPDATE audit
--     paths on the plain table.
--   * the draft_* columns on analyst_price_targets, which no uniqueness
--     key or policy references.
--   * check_and_expire_user_targets and the expired_targets_needing_update
--     view (a separate known exposure; see the team notes).
-- Everything the uniqueness keys, the org-stamping triggers, the outcome
-- trigger, the history trigger and the RLS policies touch IS reproduced.

\set ON_ERROR_STOP on

-- ── Preconditions: fail loudly rather than silently test a subset ─────
do $$
begin
  if to_regclass('public.assets') is null
     or to_regclass('public.organizations') is null
     or to_regclass('public.organization_memberships') is null
     or to_regclass('public.users') is null then
    raise exception 'Load scripts/sql/isolated/00-harness.sql first';
  end if;

  if to_regprocedure('public.current_org_id()') is null
     or to_regprocedure('public.is_active_member_of_current_org()') is null then
    raise exception 'Harness is missing current_org_id()/is_active_member_of_current_org()';
  end if;

  if current_setting('server_version_num')::int < 150000 then
    raise exception 'This lane needs PostgreSQL 15+ to exercise NULLS NOT DISTINCT';
  end if;
end $$;

-- ── Types ─────────────────────────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_type where typname = 'price_target_type') then
    create type public.price_target_type as enum ('bull', 'base', 'bear');
  end if;
end $$;

-- ── Shared trigger helpers (verbatim) ─────────────────────────────────
create or replace function public.update_updated_at_column()
returns trigger language plpgsql as $function$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$function$;

create or replace function public.update_analyst_price_target_timestamp()
returns trigger language plpgsql as $function$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$function$;

create or replace function public.update_scenario_timestamp()
returns trigger language plpgsql as $function$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$function$;

-- ── scenarios ─────────────────────────────────────────────────────────
-- The 46 Bull/Base/Bear rows in production are GLOBAL defaults
-- (is_default, organization_id IS NULL). That is what makes the analyst
-- table's (scenario_id, user_id) key reachable across tenants.
create table if not exists public.scenarios (
  id              uuid primary key default gen_random_uuid(),
  asset_id        uuid not null references public.assets(id) on delete cascade,
  name            text not null,
  description     text,
  color           text,
  is_default      boolean default false,
  created_by      uuid references public.users(id),
  created_at      timestamptz default now(),
  updated_at      timestamptz default now(),
  organization_id uuid,
  constraint scenarios_tenancy_check check (
    ((is_default IS TRUE) AND (organization_id IS NULL))
    OR ((is_default IS NOT TRUE) AND (organization_id IS NOT NULL))
    OR (id = ANY ('{9ae38cc0-41b4-4d49-9f27-fdd31fd0c050}'::uuid[]))
  )
);

create unique index if not exists scenarios_asset_name_creator_org_key
  on public.scenarios (asset_id, name, created_by, organization_id);

create or replace function public.scenarios_set_organization_id()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp'
as $function$
BEGIN
  IF NEW.is_default IS TRUE THEN
    NEW.organization_id := NULL;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.organization_id IS NULL AND OLD.is_default IS NOT TRUE THEN
    NEW.organization_id := NULL;
    RETURN NEW;
  END IF;

  NEW.organization_id := public.current_org_id();
  IF NEW.organization_id IS NULL THEN
    RAISE EXCEPTION 'scenarios: a custom scenario requires an active organization';
  END IF;
  RETURN NEW;
END $function$;

drop trigger if exists scenarios_set_organization_id on public.scenarios;
create trigger scenarios_set_organization_id
  before insert or update on public.scenarios
  for each row execute function public.scenarios_set_organization_id();

drop trigger if exists scenario_update_timestamp on public.scenarios;
create trigger scenario_update_timestamp
  before update on public.scenarios
  for each row execute function public.update_scenario_timestamp();

alter table public.scenarios enable row level security;

drop policy if exists scenarios_select on public.scenarios;
create policy scenarios_select on public.scenarios for select using (
  (is_default IS TRUE) OR (organization_id = current_org_id())
  OR ((organization_id IS NULL) AND (created_by = auth.uid()))
);

drop policy if exists scenarios_insert on public.scenarios;
create policy scenarios_insert on public.scenarios for insert with check (
  (is_default IS NOT TRUE) AND (created_by = auth.uid()) AND (organization_id = current_org_id())
);

-- ── price_targets (the plain, current-state table) ────────────────────
create table if not exists public.price_targets (
  id              uuid primary key default gen_random_uuid(),
  asset_id        uuid not null references public.assets(id) on delete cascade,
  type            public.price_target_type not null,
  price           numeric not null,
  timeframe       text default '12 months',
  reasoning       text default ''::text,
  created_at      timestamptz default now(),
  updated_at      timestamptz default now(),
  created_by      uuid,
  organization_id uuid references public.organizations(id) on delete cascade,
  constraint price_targets_asset_id_type_key unique (asset_id, type)
);

create or replace function public.set_price_target_org_id()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
BEGIN
  IF NEW.organization_id IS NULL THEN
    NEW.organization_id := current_org_id();
  END IF;
  RETURN NEW;
END;
$function$;

drop trigger if exists price_targets_set_org_id on public.price_targets;
create trigger price_targets_set_org_id
  before insert on public.price_targets
  for each row execute function public.set_price_target_org_id();

drop trigger if exists update_price_targets_updated_at on public.price_targets;
create trigger update_price_targets_updated_at
  before update on public.price_targets
  for each row execute function public.update_updated_at_column();

alter table public.price_targets enable row level security;

drop policy if exists "Org members can view price targets" on public.price_targets;
create policy "Org members can view price targets" on public.price_targets for select using (
  is_active_member_of_current_org() AND (organization_id = current_org_id())
);

drop policy if exists "Users can create price targets" on public.price_targets;
create policy "Users can create price targets" on public.price_targets for insert with check (
  (auth.uid() = created_by) AND is_active_member_of_current_org()
  AND ((organization_id IS NULL) OR (organization_id = current_org_id()))
);

drop policy if exists "Users can update their own price targets" on public.price_targets;
create policy "Users can update their own price targets" on public.price_targets for update
  using ((auth.uid() = created_by) AND (organization_id = current_org_id()))
  with check ((auth.uid() = created_by) AND (organization_id = current_org_id()));

drop policy if exists "Users can delete their own price targets" on public.price_targets;
create policy "Users can delete their own price targets" on public.price_targets for delete using (
  (auth.uid() = created_by) AND (organization_id = current_org_id())
);

-- ── analyst_price_targets (the live table) ────────────────────────────
create table if not exists public.analyst_price_targets (
  id              uuid primary key default gen_random_uuid(),
  asset_id        uuid not null references public.assets(id) on delete cascade,
  scenario_id     uuid not null references public.scenarios(id) on delete cascade,
  user_id         uuid not null references public.users(id),
  price           numeric not null,
  timeframe       text default '12 months',
  reasoning       text,
  probability     numeric,
  is_official     boolean default false,
  created_at      timestamptz default now(),
  updated_at      timestamptz default now(),
  timeframe_type  text default 'preset',
  target_date     date,
  is_rolling      boolean default false,
  organization_id uuid references public.organizations(id) on delete cascade,
  constraint analyst_price_targets_scenario_id_user_id_key unique (scenario_id, user_id),
  constraint analyst_price_targets_timeframe_type_check
    check (timeframe_type = ANY (ARRAY['preset'::text, 'date'::text, 'custom'::text]))
);

create table if not exists public.analyst_price_target_history (
  id              uuid primary key default gen_random_uuid(),
  price_target_id uuid references public.analyst_price_targets(id) on delete cascade,
  field_name      text not null,
  old_value       text,
  new_value       text,
  changed_by      uuid references public.users(id),
  changed_at      timestamptz default now()
);

-- ── price_target_outcomes ─────────────────────────────────────────────
-- NOTE: production has a SELECT and an UPDATE policy and NO insert or
-- delete policy, so under RLS only the SECURITY DEFINER trigger below can
-- create an outcome row. The suite relies on that.
create table if not exists public.price_target_outcomes (
  id              uuid primary key default gen_random_uuid(),
  price_target_id uuid not null unique references public.analyst_price_targets(id) on delete cascade,
  asset_id        uuid not null references public.assets(id) on delete cascade,
  user_id         uuid not null references public.users(id) on delete cascade,
  scenario_id     uuid references public.scenarios(id) on delete set null,
  target_price    numeric not null,
  target_date     date not null,
  target_set_date date not null,
  scenario_type   text,
  status          text not null default 'pending',
  hit_date        date,
  hit_price       numeric,
  price_at_expiry numeric,
  accuracy_pct    numeric,
  days_to_hit     integer,
  overshoot_pct   numeric,
  evaluated_at    timestamptz,
  notes           text,
  created_at      timestamptz default now(),
  updated_at      timestamptz default now(),
  organization_id uuid references public.organizations(id) on delete cascade,
  constraint price_target_outcomes_status_check
    check (status = ANY (ARRAY['pending'::text,'hit'::text,'missed'::text,'expired'::text,'cancelled'::text]))
);

create or replace function public.calculate_target_date(
  p_created_at timestamptz, p_timeframe text, p_timeframe_type text default 'preset',
  p_target_date date default null, p_is_rolling boolean default false
) returns date language plpgsql immutable as $function$
DECLARE
  v_base_date TIMESTAMPTZ;
BEGIN
  IF p_timeframe_type = 'date' AND p_target_date IS NOT NULL THEN
    RETURN p_target_date;
  END IF;

  IF p_is_rolling THEN
    v_base_date := NOW();
  ELSE
    v_base_date := p_created_at;
  END IF;

  RETURN CASE
    WHEN p_timeframe ILIKE '%3 month%'  THEN (v_base_date + INTERVAL '3 months')::DATE
    WHEN p_timeframe ILIKE '%6 month%'  THEN (v_base_date + INTERVAL '6 months')::DATE
    WHEN p_timeframe ILIKE '%12 month%' OR p_timeframe ILIKE '%1 year%'  THEN (v_base_date + INTERVAL '12 months')::DATE
    WHEN p_timeframe ILIKE '%18 month%' THEN (v_base_date + INTERVAL '18 months')::DATE
    WHEN p_timeframe ILIKE '%24 month%' OR p_timeframe ILIKE '%2 year%'  THEN (v_base_date + INTERVAL '24 months')::DATE
    ELSE (v_base_date + INTERVAL '12 months')::DATE
  END;
END;
$function$;

create or replace function public.create_outcome_for_target()
returns trigger language plpgsql security definer as $function$
DECLARE
  v_scenario_name TEXT;
  v_target_date DATE;
  v_base_date TIMESTAMPTZ;
BEGIN
  IF NEW.is_rolling = true THEN
    DELETE FROM price_target_outcomes WHERE price_target_id = NEW.id;
    RETURN NEW;
  END IF;

  SELECT name INTO v_scenario_name FROM scenarios WHERE id = NEW.scenario_id;

  IF TG_OP = 'UPDATE' AND COALESCE(NEW.is_rolling, false) = false THEN
    v_base_date := NOW();
  ELSE
    v_base_date := NEW.created_at;
  END IF;

  v_target_date := calculate_target_date(
    v_base_date, COALESCE(NEW.timeframe, '12 months'),
    COALESCE(NEW.timeframe_type, 'preset'), NEW.target_date,
    COALESCE(NEW.is_rolling, false)
  );

  INSERT INTO price_target_outcomes (
    price_target_id, asset_id, user_id, scenario_id,
    target_price, target_date, target_set_date, scenario_type, status
  ) VALUES (
    NEW.id, NEW.asset_id, NEW.user_id, NEW.scenario_id,
    NEW.price, v_target_date, CURRENT_DATE, v_scenario_name, 'pending'
  )
  ON CONFLICT (price_target_id) DO UPDATE SET
    target_price = NEW.price, target_date = v_target_date,
    target_set_date = CURRENT_DATE, scenario_type = v_scenario_name,
    status = 'pending', evaluated_at = NULL, hit_date = NULL, hit_price = NULL,
    price_at_expiry = NULL, accuracy_pct = NULL, days_to_hit = NULL,
    overshoot_pct = NULL, updated_at = NOW();

  RETURN NEW;
END;
$function$;

create or replace function public.track_analyst_price_target_changes()
returns trigger language plpgsql security definer as $function$
BEGIN
  IF OLD.price IS DISTINCT FROM NEW.price THEN
    INSERT INTO analyst_price_target_history (price_target_id, field_name, old_value, new_value, changed_by)
    VALUES (NEW.id, 'price', OLD.price::text, NEW.price::text, auth.uid());
  END IF;
  IF OLD.timeframe IS DISTINCT FROM NEW.timeframe THEN
    INSERT INTO analyst_price_target_history (price_target_id, field_name, old_value, new_value, changed_by)
    VALUES (NEW.id, 'timeframe', OLD.timeframe, NEW.timeframe, auth.uid());
  END IF;
  IF OLD.reasoning IS DISTINCT FROM NEW.reasoning THEN
    INSERT INTO analyst_price_target_history (price_target_id, field_name, old_value, new_value, changed_by)
    VALUES (NEW.id, 'reasoning', OLD.reasoning, NEW.reasoning, auth.uid());
  END IF;
  IF OLD.probability IS DISTINCT FROM NEW.probability THEN
    INSERT INTO analyst_price_target_history (price_target_id, field_name, old_value, new_value, changed_by)
    VALUES (NEW.id, 'probability', OLD.probability::text, NEW.probability::text, auth.uid());
  END IF;
  NEW.updated_at = now();
  RETURN NEW;
END;
$function$;

create or replace function public.price_target_outcome_org(p_price_target_id uuid)
returns uuid language sql stable security definer set search_path to 'public'
as $function$
  SELECT apt.organization_id FROM public.analyst_price_targets apt WHERE apt.id = p_price_target_id;
$function$;

create or replace function public.set_price_target_outcome_org()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.price_target_id IS DISTINCT FROM OLD.price_target_id THEN
    RAISE EXCEPTION 'price_target_outcomes.price_target_id is immutable (row %)', OLD.id;
  END IF;
  NEW.organization_id := public.price_target_outcome_org(NEW.price_target_id);
  RETURN NEW;
END;
$function$;

drop trigger if exists analyst_price_targets_set_org_id on public.analyst_price_targets;
create trigger analyst_price_targets_set_org_id
  before insert on public.analyst_price_targets
  for each row execute function public.set_price_target_org_id();

drop trigger if exists analyst_price_target_changes_trigger on public.analyst_price_targets;
create trigger analyst_price_target_changes_trigger
  before update on public.analyst_price_targets
  for each row execute function public.track_analyst_price_target_changes();

drop trigger if exists set_analyst_price_target_timestamp on public.analyst_price_targets;
create trigger set_analyst_price_target_timestamp
  before update on public.analyst_price_targets
  for each row execute function public.update_analyst_price_target_timestamp();

drop trigger if exists create_outcome_on_target_insert on public.analyst_price_targets;
create trigger create_outcome_on_target_insert
  after insert on public.analyst_price_targets
  for each row execute function public.create_outcome_for_target();

drop trigger if exists update_outcome_on_target_update on public.analyst_price_targets;
create trigger update_outcome_on_target_update
  after update of price, timeframe, timeframe_type, target_date, is_rolling
  on public.analyst_price_targets
  for each row execute function public.create_outcome_for_target();

drop trigger if exists price_target_outcomes_set_org_id on public.price_target_outcomes;
create trigger price_target_outcomes_set_org_id
  before insert or update on public.price_target_outcomes
  for each row execute function public.set_price_target_outcome_org();

alter table public.analyst_price_targets        enable row level security;
alter table public.analyst_price_target_history enable row level security;
alter table public.price_target_outcomes        enable row level security;

drop policy if exists "Org members can view analyst price targets" on public.analyst_price_targets;
create policy "Org members can view analyst price targets" on public.analyst_price_targets for select using (
  is_active_member_of_current_org() AND (organization_id = current_org_id())
);

drop policy if exists "Users can create their own price targets" on public.analyst_price_targets;
create policy "Users can create their own price targets" on public.analyst_price_targets for insert with check (
  (auth.uid() = user_id) AND is_active_member_of_current_org()
  AND ((organization_id IS NULL) OR (organization_id = current_org_id()))
);

drop policy if exists "Users can update their own price targets" on public.analyst_price_targets;
create policy "Users can update their own price targets" on public.analyst_price_targets for update
  using ((auth.uid() = user_id) AND (organization_id = current_org_id()))
  with check ((auth.uid() = user_id) AND (organization_id = current_org_id()));

drop policy if exists "Users can delete their own price targets" on public.analyst_price_targets;
create policy "Users can delete their own price targets" on public.analyst_price_targets for delete using (
  (auth.uid() = user_id) AND (organization_id = current_org_id())
);

-- Bare EXISTS, exactly as production has it. It is org scoped only
-- transitively: the subquery runs under the caller's own RLS, so the
-- inner read of analyst_price_targets is itself filtered. The suite
-- asserts that behaviour rather than trusting the reasoning.
drop policy if exists "price target history: visible with its target" on public.analyst_price_target_history;
create policy "price target history: visible with its target"
  on public.analyst_price_target_history for select using (
    EXISTS (SELECT 1 FROM analyst_price_targets t WHERE t.id = analyst_price_target_history.price_target_id)
  );

drop policy if exists price_target_outcomes_select on public.price_target_outcomes;
create policy price_target_outcomes_select on public.price_target_outcomes for select using (
  (organization_id IS NOT NULL) AND is_active_member_of_current_org() AND (organization_id = current_org_id())
);

drop policy if exists price_target_outcomes_update on public.price_target_outcomes;
create policy price_target_outcomes_update on public.price_target_outcomes for update
  using ((user_id = auth.uid()) AND ((organization_id IS NULL) OR (organization_id = current_org_id())))
  with check (user_id = auth.uid());

grant select, insert, update, delete on public.scenarios, public.price_targets,
  public.analyst_price_targets to authenticated;
grant select on public.analyst_price_target_history to authenticated;
grant select, update on public.price_target_outcomes to authenticated;

select 'price-target object graph loaded' as status;
