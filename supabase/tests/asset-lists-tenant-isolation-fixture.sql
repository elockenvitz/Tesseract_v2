-- =============================================================================
-- Local fixture for the investment-list tenant-isolation test
--
-- SCRATCH CLUSTER ONLY. Its first statement drops and recreates `public`.
-- Start a throwaway PostgreSQL and run:
--
--   pg_ctl -D <scratch> -o "-p 5599" start
--   psql -h 127.0.0.1 -p 5599 -U postgres \
--     -f supabase/tests/asset-lists-tenant-isolation-fixture.sql \
--     -f supabase/migrations/20261219150000_asset_lists_tenant_isolation.sql \
--     -f supabase/migrations/20261219151000_list_item_activity_cascade_integrity.sql \
--     -f supabase/tests/asset-lists-tenant-isolation.sql
--
-- Omit the two migrations to run the assertions against the LIVE policies and
-- see which of them the current production state fails. That before/after pair
-- is the evidence; a test that has only ever been run against the fix proves
-- the fix compiles, not that it fixes anything.
--
-- -----------------------------------------------------------------------------
-- WHY A FIXTURE AND NOT THE REAL SCHEMA
-- -----------------------------------------------------------------------------
--
-- The real database holds 316 relations and this lane is authorized to touch
-- three of them. Reproducing the whole schema locally would be a larger and
-- less trustworthy artifact than the thing under test.
--
-- What this fixture reproduces EXACTLY, read from production on 2026-12-19:
--   * the four tables' columns, nullability, defaults and foreign keys,
--     including both ON DELETE CASCADE edges into asset_lists
--   * the live RLS policies, verbatim, so "before" is really before
--   * the live helper functions user_has_list_collaboration, current_org_id,
--     is_member_of_org, with their SECURITY DEFINER property intact
--   * the log_list_item_activity trigger wiring (AFTER INSERT OR DELETE, plus
--     the separate AFTER UPDATE trigger)
--   * auth.uid() resolving from the JWT claim, as it does in Supabase
--
-- What it does NOT reproduce, and what therefore CANNOT be concluded from a
-- green run here: PostgREST's behaviour, the Supabase grants matrix, real
-- auth.users rows, or any other policy in the schema that might interact.
-- Those need the authenticated staging acceptance that this lane is not
-- authorized to perform.
-- =============================================================================

drop schema if exists public cascade;
create schema public;
drop schema if exists auth cascade;
create schema auth;

-- Supabase's two roles. `authenticated` is what every policy below targets.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
end $$;

grant usage on schema public to authenticated, anon;
grant usage on schema auth to authenticated, anon;

-- auth.uid(), as Supabase defines it: the subject claim of the request's JWT.
-- The tests set that claim to impersonate each identity, which is how a test
-- exercises USER-level authorization rather than the superuser's.
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

grant execute on function auth.uid() to authenticated, anon;

-- -----------------------------------------------------------------------------
-- Tables, matching the live shapes
-- -----------------------------------------------------------------------------

create table public.organizations (
  id   uuid primary key default gen_random_uuid(),
  name text not null
);

create table public.users (
  id                      uuid primary key,
  email                   text,
  current_organization_id uuid references public.organizations(id)
);

create table public.organization_memberships (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  user_id         uuid not null references public.users(id),
  status          text default 'active',
  expires_at      timestamptz
);

create table public.assets (
  id           uuid primary key default gen_random_uuid(),
  symbol       text,
  company_name text
);

create table public.list_statuses (
  id   uuid primary key default gen_random_uuid(),
  name text
);

create table public.asset_lists (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  description     text,
  color           text,
  is_default      boolean default false,
  list_type       text not null default 'mutual',
  lifecycle       text not null default 'active',
  content_mode    text not null default 'manual',
  organization_id uuid references public.organizations(id),
  created_by      uuid references public.users(id),
  created_at      timestamptz default now(),
  updated_at      timestamptz default now()
);

create table public.asset_list_items (
  id          uuid primary key default gen_random_uuid(),
  -- Both cascade edges are the point of the deletion test.
  list_id     uuid references public.asset_lists(id) on delete cascade,
  asset_id    uuid references public.assets(id),
  added_by    uuid not null references public.users(id),
  notes       text,
  status_id   uuid references public.list_statuses(id),
  assignee_id uuid references public.users(id),
  due_date    date,
  is_flagged  boolean not null default false
);

create table public.asset_list_collaborations (
  id         uuid primary key default gen_random_uuid(),
  list_id    uuid references public.asset_lists(id) on delete cascade,
  user_id    uuid references public.users(id),
  permission text default 'read'
);

create table public.asset_list_activity (
  id            uuid primary key default gen_random_uuid(),
  list_id       uuid not null references public.asset_lists(id) on delete cascade,
  actor_id      uuid,
  activity_type text not null,
  metadata      jsonb,
  created_at    timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Live helper functions, verbatim
-- -----------------------------------------------------------------------------

create or replace function public.user_has_list_collaboration(p_list_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from asset_list_collaborations
    where list_id = p_list_id and user_id = auth.uid()
  );
$$;

create or replace function public.current_org_id()
returns uuid language sql stable security definer set search_path to 'public' as $$
  select u.current_organization_id
  from users u
  where u.id = auth.uid()
    and exists (
      select 1 from organization_memberships om
      where om.user_id = u.id
        and om.organization_id = u.current_organization_id
        and om.status = 'active'
        and (om.expires_at is null or om.expires_at > now())
    );
$$;

create or replace function public.is_member_of_org(p_org_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from organization_memberships m
    where m.organization_id = p_org_id
      and m.user_id = auth.uid()
      and coalesce(m.status, 'active') = 'active'
  );
$$;

-- -----------------------------------------------------------------------------
-- The live audit trigger, verbatim -- INCLUDING the defect
-- -----------------------------------------------------------------------------
-- Reproduced without the fix so the deletion assertions fail here before the
-- migration is applied. Note the absent `SET search_path`, also as live.

create or replace function public.log_list_item_activity()
returns trigger language plpgsql security definer as $function$
DECLARE
  v_symbol text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT symbol INTO v_symbol FROM assets WHERE id = NEW.asset_id;
    INSERT INTO asset_list_activity (list_id, actor_id, activity_type, metadata)
    VALUES (NEW.list_id, auth.uid(), 'item_added', jsonb_build_object(
      'asset_id', NEW.asset_id, 'asset_symbol', COALESCE(v_symbol, 'Unknown')));
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT symbol INTO v_symbol FROM assets WHERE id = OLD.asset_id;
    INSERT INTO asset_list_activity (list_id, actor_id, activity_type, metadata)
    VALUES (OLD.list_id, auth.uid(), 'item_removed', jsonb_build_object(
      'asset_id', OLD.asset_id, 'asset_symbol', COALESCE(v_symbol, 'Unknown')));
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$function$;

create trigger log_list_item_activity
  after insert or delete on public.asset_list_items
  for each row execute function public.log_list_item_activity();

-- -----------------------------------------------------------------------------
-- The live policies, verbatim
-- -----------------------------------------------------------------------------

alter table public.asset_lists               enable row level security;
alter table public.asset_list_items          enable row level security;
alter table public.asset_list_collaborations enable row level security;
alter table public.asset_list_activity       enable row level security;
alter table public.organization_memberships  enable row level security;

create policy "Users can read own or shared lists" on public.asset_lists
  for select to authenticated
  using ((created_by = auth.uid()) or user_has_list_collaboration(id));

create policy "Users can create their own lists" on public.asset_lists
  for insert to authenticated
  with check (created_by = auth.uid());

create policy "Simple ownership update access for asset lists" on public.asset_lists
  for update to authenticated
  using (created_by = auth.uid())
  with check (created_by = auth.uid());

create policy "Users can delete their own lists" on public.asset_lists
  for delete to authenticated
  using (created_by = auth.uid());

create policy "Users can read list items for accessible lists" on public.asset_list_items
  for select to authenticated
  using (exists (
    select 1 from asset_lists l
    where l.id = asset_list_items.list_id
      and ((l.created_by = auth.uid()) or exists (
        select 1 from asset_list_collaborations c
        where c.list_id = l.id and c.user_id = auth.uid()))));

create policy "Users can add items to lists they have write access to" on public.asset_list_items
  for insert to authenticated
  with check (exists (
    select 1 from asset_lists l
    where l.id = asset_list_items.list_id
      and ((l.created_by = auth.uid()) or exists (
        select 1 from asset_list_collaborations c
        where c.list_id = l.id and c.user_id = auth.uid() and c.permission = 'write'))));

create policy "List item notes are edited by their author, or by anyone on a m" on public.asset_list_items
  for update to authenticated
  using (exists (
    select 1 from asset_lists l
    where l.id = asset_list_items.list_id
      and ((l.created_by = auth.uid()) or exists (
        select 1 from asset_list_collaborations c
        where c.list_id = l.id and c.user_id = auth.uid() and c.permission = 'write'))
      and ((l.list_type = 'mutual') or asset_list_items.added_by = auth.uid())))
  with check (exists (
    select 1 from asset_lists l
    where l.id = asset_list_items.list_id
      and ((l.created_by = auth.uid()) or exists (
        select 1 from asset_list_collaborations c
        where c.list_id = l.id and c.user_id = auth.uid() and c.permission = 'write'))
      and ((l.list_type = 'mutual') or asset_list_items.added_by = auth.uid())));

create policy "List items are removed by their author, or by anyone on a mutua" on public.asset_list_items
  for delete to authenticated
  using (exists (
    select 1 from asset_lists l
    where l.id = asset_list_items.list_id
      and ((l.created_by = auth.uid()) or exists (
        select 1 from asset_list_collaborations c
        where c.list_id = l.id and c.user_id = auth.uid() and c.permission = 'write'))
      and ((l.list_type = 'mutual') or asset_list_items.added_by = auth.uid())));

-- The ALL policy with NO WITH CHECK. Reproduced precisely because the point of
-- the exercise is that its USING expression IS applied to writes.
create policy "List owners can manage all collaboration records" on public.asset_list_collaborations
  for all to authenticated
  using (exists (
    select 1 from asset_lists l
    where l.id = asset_list_collaborations.list_id and l.created_by = auth.uid()));

create policy "Users can view their own collaborations" on public.asset_list_collaborations
  for select to authenticated
  using (user_id = auth.uid());

create policy "activity readable with the list" on public.asset_list_activity
  for select to authenticated
  using (exists (select 1 from asset_lists l where l.id = asset_list_activity.list_id));

create policy "memberships readable by their subject" on public.organization_memberships
  for select to authenticated using (user_id = auth.uid());

grant select, insert, update, delete on all tables in schema public to authenticated;
grant execute on all functions in schema public to authenticated;
