-- Restore the four column-level WRITE grants the staging restore dropped.
--
-- RUN ON STAGING ONLY: project pdajkwtrrjcqnjsyvyqt.
-- Run restore-missing-grants.sql (the SELECT grants) first.
--
-- ─────────────────────────────────────────────────────────────────────────
-- WHY THERE IS A SECOND SCRIPT
--
-- Restoring the SELECT grants made the app readable: the dashboard went
-- from "No assets found" and an empty feed to 171 content elements, real
-- trade ideas and research cards. Reads were only half of it. A full
-- per-object, per-column reconciliation of both projects then showed the
-- drift was confined to three tables, and WRITES on two of them are still
-- missing.
--
-- Reconciliation result, authenticated and anon, all four verbs, all 305/306
-- base tables:
--
--   SELECT  2 tables drifted (assets, organization_invites) -- FIXED by
--           restore-missing-grants.sql
--   INSERT  the 12 tables without a table-level grant are IDENTICAL on both
--           projects; staging is missing the column-level grants that
--           production has on assets and users
--   UPDATE  identical table-level sets (staging adds only its own
--           calendar_oauth_states); same two column-level gaps
--   DELETE  identical
--   anon    identical on SELECT, INSERT, UPDATE and DELETE
--
-- So this script is the remainder, and after it staging and production agree
-- on every object and every column for both client roles.
--
-- ─────────────────────────────────────────────────────────────────────────
-- WHAT IS BROKEN WITHOUT THESE
--
--   users INSERT   a new user cannot create their own profile row, so
--                  signing up and accepting an invite dead-end
--   users UPDATE   nobody can edit their own name or profile, and
--                  pilot_progress cannot be written, so onboarding
--                  progress silently fails to save
--   assets INSERT  adding a new name to the universe fails
--   assets UPDATE  editing an asset's reference data fails
--
-- All four are demo paths, which is why they are worth restoring rather
-- than leaving staging read-only.
--
-- ─────────────────────────────────────────────────────────────────────────
-- COLUMN LISTS
--
-- Read from production by read-only query on 2026-12-12, verbatim. Note
-- these are deliberately NARROWER than the SELECT lists:
--
--   assets UPDATE omits id, created_at and created_by -- a client may
--   correct a company name or an exchange, but not re-point a row's
--   identity or rewrite its provenance.
--
--   users INSERT allows only id, email, first_name, last_name, user_type,
--   timezone. users UPDATE drops id (an account cannot be re-pointed) and
--   adds coverage_admin and pilot_progress.
--
-- Both still withhold every research-bearing column on assets: priority,
-- process_stage, thesis, where_different, risks_to_thesis, workflow_id,
-- completeness, quick_note, quick_note_updated_at, thesis_references,
-- security_id, listing_effective_from.
--
-- ─────────────────────────────────────────────────────────────────────────
-- TO UNDO
--
--   revoke insert, update on public.assets from authenticated;
--   revoke insert, update on public.users  from authenticated;

begin;

-- ── Safeguards: refuse to run on the wrong project ───────────────────────
--
--  1. public.calendar_oauth_states exists on staging and not on production.
--  2. Production already carries these grants, so if authenticated can
--     already insert into public.assets this is production or an
--     already-applied database.
do $$
begin
  if not exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'calendar_oauth_states'
  ) then
    raise exception
      'REFUSING TO RUN: public.calendar_oauth_states is absent, so this is not the staging project (pdajkwtrrjcqnjsyvyqt). Nothing was changed.';
  end if;

  if has_any_column_privilege('authenticated', 'public.assets', 'INSERT') then
    raise exception
      'REFUSING TO RUN: authenticated can already insert into public.assets. This is either production or a database already carrying these grants. Nothing was changed.';
  end if;

  if not has_any_column_privilege('authenticated', 'public.assets', 'SELECT') then
    raise exception
      'REFUSING TO RUN: authenticated cannot read public.assets yet. Run restore-missing-grants.sql first. Nothing was changed.';
  end if;
end $$;

-- ── The grants ───────────────────────────────────────────────────────────

grant insert (
  id, symbol, company_name, sector, created_at, updated_at, created_by,
  industry, country, exchange, market_cap, current_price, asset_type,
  currency, isin, figi, mic, identity_source, lifecycle_status,
  current_symbol, lifecycle_checked_at, lifecycle_note
) on public.assets to authenticated;

grant update (
  symbol, company_name, sector, updated_at, industry, country, exchange,
  market_cap, current_price, asset_type, currency, isin, figi, mic,
  identity_source, lifecycle_status, current_symbol, lifecycle_checked_at,
  lifecycle_note
) on public.assets to authenticated;

grant insert (
  id, email, first_name, last_name, user_type, timezone
) on public.users to authenticated;

grant update (
  email, first_name, last_name, coverage_admin, user_type, timezone,
  pilot_progress
) on public.users to authenticated;

-- ── Assertions: abort the transaction rather than commit a wrong state ───
do $$
declare
  ai int; au int; ui int; uu int;
begin
  select count(*) filter (where has_column_privilege('authenticated','public.assets',a.attname,'INSERT')),
         count(*) filter (where has_column_privilege('authenticated','public.assets',a.attname,'UPDATE'))
    into ai, au
  from pg_attribute a
  where a.attrelid='public.assets'::regclass and a.attnum>0 and not a.attisdropped;

  select count(*) filter (where has_column_privilege('authenticated','public.users',a.attname,'INSERT')),
         count(*) filter (where has_column_privilege('authenticated','public.users',a.attname,'UPDATE'))
    into ui, uu
  from pg_attribute a
  where a.attrelid='public.users'::regclass and a.attnum>0 and not a.attisdropped;

  if ai <> 22 then raise exception 'ABORTED: assets INSERT columns = %, expected 22. Rolled back.', ai; end if;
  if au <> 19 then raise exception 'ABORTED: assets UPDATE columns = %, expected 19. Rolled back.', au; end if;
  if ui <> 6  then raise exception 'ABORTED: users INSERT columns = %, expected 6. Rolled back.', ui;  end if;
  if uu <> 7  then raise exception 'ABORTED: users UPDATE columns = %, expected 7. Rolled back.', uu;  end if;

  -- No verb may become table-wide: that would be broader than production.
  if has_table_privilege('authenticated','public.assets','INSERT')
     or has_table_privilege('authenticated','public.assets','UPDATE')
     or has_table_privilege('authenticated','public.users','INSERT')
     or has_table_privilege('authenticated','public.users','UPDATE') then
    raise exception 'ABORTED: a table-level write grant appeared. That is broader than production. Rolled back.';
  end if;

  -- The withheld columns must stay withheld, for writes as well as reads.
  if has_column_privilege('authenticated','public.assets','thesis','UPDATE')
     or has_column_privilege('authenticated','public.assets','quick_note','UPDATE')
     or has_column_privilege('authenticated','public.assets','thesis','INSERT') then
    raise exception 'ABORTED: a research column on assets became writable. Rolled back.';
  end if;

  -- assets.id, created_at and created_by are readable and insertable but
  -- must never be updatable: identity and provenance are not client-editable.
  if has_column_privilege('authenticated','public.assets','id','UPDATE')
     or has_column_privilege('authenticated','public.assets','created_by','UPDATE')
     or has_column_privilege('authenticated','public.assets','created_at','UPDATE') then
    raise exception 'ABORTED: assets identity or provenance became updatable. Rolled back.';
  end if;

  -- users.id must not be updatable: an account cannot be re-pointed.
  if has_column_privilege('authenticated','public.users','id','UPDATE') then
    raise exception 'ABORTED: users.id became updatable. Rolled back.';
  end if;

  raise notice 'All assertions passed. Committing.';
end $$;

commit;

-- ── What landed, printed last so the editor always shows it ──────────────
--
-- Expected, in one row:
--   assets_insert_cols 22 | assets_update_cols 19
--   users_insert_cols   6 | users_update_cols   7
--   any_table_level_write f | thesis_writable f | assets_id_updatable f
select
  (select count(*) from pg_attribute a where a.attrelid='public.assets'::regclass
     and a.attnum>0 and not a.attisdropped
     and has_column_privilege('authenticated','public.assets',a.attname,'INSERT')) as assets_insert_cols,
  (select count(*) from pg_attribute a where a.attrelid='public.assets'::regclass
     and a.attnum>0 and not a.attisdropped
     and has_column_privilege('authenticated','public.assets',a.attname,'UPDATE')) as assets_update_cols,
  (select count(*) from pg_attribute a where a.attrelid='public.users'::regclass
     and a.attnum>0 and not a.attisdropped
     and has_column_privilege('authenticated','public.users',a.attname,'INSERT')) as users_insert_cols,
  (select count(*) from pg_attribute a where a.attrelid='public.users'::regclass
     and a.attnum>0 and not a.attisdropped
     and has_column_privilege('authenticated','public.users',a.attname,'UPDATE')) as users_update_cols,
  (has_table_privilege('authenticated','public.assets','INSERT')
   or has_table_privilege('authenticated','public.assets','UPDATE')
   or has_table_privilege('authenticated','public.users','INSERT')
   or has_table_privilege('authenticated','public.users','UPDATE'))                as any_table_level_write,
  has_column_privilege('authenticated','public.assets','thesis','UPDATE')           as thesis_writable,
  has_column_privilege('authenticated','public.assets','id','UPDATE')               as assets_id_updatable;
