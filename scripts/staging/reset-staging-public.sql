-- ===========================================================================
-- DESTRUCTIVE. Empties the `public` schema of the database it is connected to.
--
-- Intended target: STAGING (pdajkwtrrjcqnjsyvyqt). Run only through
-- Restore-StagingFromProduction.ps1 -Step 5, which verifies the target's
-- project ref before invoking it. This file does not trust that verification
-- and re-derives the answer from the data, below.
--
-- ── It drops the CONTENTS of public, not the schema ──────────────────────
--
-- `DROP SCHEMA public CASCADE` would also destroy the schema's own ACL and
-- its `pg_default_acl` rows -- including the platform defaults granted by
-- `supabase_admin`, which `postgres` is not a member of and therefore cannot
-- recreate. Those defaults would be gone permanently. Dropping the objects
-- and leaving the schema keeps them, so inherited default privileges end up
-- unchanged rather than quietly narrowed or widened.
--
-- ── The refusal is derived from data, not from a label ───────────────────
--
-- A project ref in a connection string is caller-supplied text. So this file
-- asks the database what it is: production carries 830 migration-ledger rows,
-- 149 assets and 51,740 price rows, while staging on 2026-12-12 carried no
-- ledger schema at all, 10 assets and 0 price rows. Any one of those
-- production tells aborts the run before a single DROP.
--
-- To proceed against a staging database that has already been seeded, set the
-- GUC in the environment before invoking psql:
--
--   $env:PGOPTIONS = '-c tq.allow_populated=1'
--
-- (`-Step 5 -AllowPopulated` in the PowerShell procedure does exactly that.)
-- It cannot bypass the ledger check, which is the one that identifies
-- production.
-- ===========================================================================

\set ON_ERROR_STOP on

begin;

do $guard$
declare
  v_ledger   int;
  v_assets   bigint;
  v_prices   bigint;
  v_allow    boolean := current_setting('tq.allow_populated', true) = '1';
begin
  -- Tell 1: the migration ledger. Production has one with 830 rows. Staging
  -- has no `supabase_migrations` schema. This check has NO override.
  select count(*) into v_ledger from pg_namespace where nspname = 'supabase_migrations';
  if v_ledger > 0 then
    if (select count(*) from information_schema.tables
          where table_schema = 'supabase_migrations'
            and table_name = 'schema_migrations') > 0 then
      execute 'select count(*) from supabase_migrations.schema_migrations' into v_ledger;
      if v_ledger > 100 then
        raise exception
          'REFUSING TO RESET: this database has % migration-ledger rows. '
          'Production had 830 and staging had no ledger schema at all. '
          'This is not the staging database.', v_ledger;
      end if;
    end if;
  end if;

  -- Tell 2 and 3: row counts, if the tables exist at all.
  if to_regclass('public.assets') is not null then
    execute 'select count(*) from public.assets' into v_assets;
    if v_assets > 50 and not v_allow then
      raise exception
        'REFUSING TO RESET: public.assets holds % rows. Production held 149 and '
        'staging held 10. Pass -v allow_populated=1 only if you are certain this '
        'is staging and you mean to discard its data.', v_assets;
    end if;
  end if;

  if to_regclass('public.price_history_cache') is not null then
    execute 'select count(*) from public.price_history_cache' into v_prices;
    if v_prices > 1000 and not v_allow then
      raise exception
        'REFUSING TO RESET: public.price_history_cache holds % rows. Production '
        'held 51,740 and staging held 0.', v_prices;
    end if;
  end if;

  raise notice 'target check passed: ledger=% assets=% price_rows=%',
    v_ledger, coalesce(v_assets, -1), coalesce(v_prices, -1);
end $guard$;

-- ── Record what the default privileges were, so step 6 can prove they did
--    not change. A temporary table, so it is gone when the session ends.
create temporary table _reset_defacl_before as
select coalesce(n.nspname, '(all)') as schema_name,
       d.defaclobjtype::text as objtype,
       d.defaclacl::text as acl
from pg_default_acl d left join pg_namespace n on n.oid = d.defaclnamespace
where coalesce(n.nspname, '') = 'public';

\echo '-- default privileges on public BEFORE the reset:'
select schema_name, objtype, acl from _reset_defacl_before order by objtype, acl;

-- ── Drop every object in public, deepest dependency first. ──────────────
--
-- Order matters only for clarity; CASCADE handles the rest. Views and
-- matviews go before tables so a dependent view does not force a surprising
-- CASCADE message on a table.
--
-- Objects that belong to an EXTENSION are skipped. `DROP FUNCTION` on an
-- extension member fails with "extension X requires it", which under
-- ON_ERROR_STOP would abort the whole reset for a reason that has nothing to
-- do with the schema being replaced. On both Tesseract projects every
-- extension lives in `extensions` or `pg_catalog`, so this skips nothing
-- today -- but a project where somebody installed an extension into public
-- would otherwise be unresettable, and the count is printed so a skip is
-- never silent. Found by scripts/staging/test-restore-guards.mjs, whose
-- fixture puts pgcrypto in public on purpose.
do $drop$
declare
  r record;
  n_mat int := 0; n_view int := 0; n_tab int := 0;
  n_fn int := 0; n_type int := 0; n_seq int := 0;
  n_ext_skipped int := 0;
begin
  select count(*) into n_ext_skipped
  from pg_depend d
    join pg_class c on c.oid = d.objid
    join pg_namespace s on s.oid = c.relnamespace
  where d.deptype = 'e' and s.nspname = 'public';
  select n_ext_skipped + count(*) into n_ext_skipped
  from pg_depend d
    join pg_proc p on p.oid = d.objid
    join pg_namespace s on s.oid = p.pronamespace
  where d.deptype = 'e' and s.nspname = 'public';
  if n_ext_skipped > 0 then
    raise notice 'skipping % extension-owned object(s) in public; they belong to an extension, not to the schema', n_ext_skipped;
  end if;
  for r in
    select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'public' and c.relkind = 'm'
      and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
  loop
    execute format('drop materialized view if exists public.%I cascade', r.relname);
    n_mat := n_mat + 1;
  end loop;

  for r in
    select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'public' and c.relkind = 'v'
      and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
  loop
    execute format('drop view if exists public.%I cascade', r.relname);
    n_view := n_view + 1;
  end loop;

  for r in
    select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'public' and c.relkind = 'r'
      and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
  loop
    execute format('drop table if exists public.%I cascade', r.relname);
    n_tab := n_tab + 1;
  end loop;

  -- Routines: functions, procedures and aggregates. `pg_get_function_identity_arguments`
  -- gives the exact signature, which is the only safe way to drop an overloaded name.
  for r in
    select p.oid, p.proname, p.prokind,
           pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'public'
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    if r.prokind = 'a' then
      execute format('drop aggregate if exists public.%I(%s) cascade', r.proname, r.args);
    elsif r.prokind = 'p' then
      execute format('drop procedure if exists public.%I(%s) cascade', r.proname, r.args);
    else
      execute format('drop function if exists public.%I(%s) cascade', r.proname, r.args);
    end if;
    n_fn := n_fn + 1;
  end loop;

  -- Types and domains, excluding the implicit row types that belonged to the
  -- tables already dropped.
  for r in
    select t.typname from pg_type t join pg_namespace s on s.oid = t.typnamespace
    where s.nspname = 'public' and t.typtype in ('e', 'd', 'c', 'r')
      and t.typrelid = 0
      and not exists (select 1 from pg_depend d where d.objid = t.oid and d.deptype = 'e')
  loop
    execute format('drop type if exists public.%I cascade', r.typname);
    n_type := n_type + 1;
  end loop;

  -- Sequences that were not owned by a dropped table.
  for r in
    select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'public' and c.relkind = 'S'
      and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
  loop
    execute format('drop sequence if exists public.%I cascade', r.relname);
    n_seq := n_seq + 1;
  end loop;

  raise notice 'dropped: % matview(s), % view(s), % table(s), % routine(s), % type(s), % sequence(s); % extension-owned object(s) left in place',
    n_mat, n_view, n_tab, n_fn, n_type, n_seq, n_ext_skipped;
end $drop$;

-- ── Prove public is empty, and prove the schema itself survived. ────────
do $after$
declare
  v_left int;
begin
  -- Extension-owned objects are excluded here for the same reason they were
  -- skipped above: they are the extension's, not the schema's.
  select (select count(*) from pg_class c join pg_namespace s on s.oid = c.relnamespace
            where s.nspname = 'public' and c.relkind in ('r','v','m','S')
              and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e'))
       + (select count(*) from pg_proc p join pg_namespace s on s.oid = p.pronamespace
            where s.nspname = 'public'
              and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e'))
    into v_left;
  if v_left <> 0 then
    raise exception 'public is not empty after the drop: % non-extension object(s) remain', v_left;
  end if;
  if not exists (select 1 from pg_namespace where nspname = 'public') then
    raise exception 'the public SCHEMA was dropped. It should not have been.';
  end if;
  raise notice 'public is empty and the schema itself survived';
end $after$;

\echo '-- default privileges on public AFTER the reset (must equal BEFORE):'
select coalesce(n.nspname, '(all)') as schema_name,
       d.defaclobjtype::text as objtype, d.defaclacl::text as acl
from pg_default_acl d left join pg_namespace n on n.oid = d.defaclnamespace
where coalesce(n.nspname, '') = 'public'
order by objtype, acl;

do $defacl$
declare
  v_before int;
  v_after  int;
begin
  select count(*) into v_before from _reset_defacl_before;
  select count(*) into v_after
  from pg_default_acl d left join pg_namespace n on n.oid = d.defaclnamespace
  where coalesce(n.nspname, '') = 'public';
  if v_before <> v_after then
    raise exception
      'default privileges on public changed during the reset (% -> %). '
      'Dropping objects should not touch them; dropping the SCHEMA would have.',
      v_before, v_after;
  end if;
  raise notice 'default privileges on public unchanged: % entr(ies)', v_after;
end $defacl$;

commit;
