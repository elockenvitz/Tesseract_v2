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
-- ── It commits in BATCHES, and that is not a style choice ───────────────
--
-- The first version wrapped everything in one `begin; ... commit;`. On
-- 2026-12-12 it died on the 205th table:
--
--   ERROR: out of shared memory
--   HINT:  You might need to increase "max_locks_per_transaction".
--   CONTEXT: SQL statement "drop table if exists public.list_tags cascade"
--
-- `DROP TABLE ... CASCADE` takes an AccessExclusiveLock on the table and a
-- lock on every dependent object -- indexes, constraints, policies, the toast
-- table, owned sequences, dependent views. A lock is held until the
-- transaction ends, so 286 tables in one transaction means thousands of
-- simultaneous locks. The shared lock table is sized at
-- `max_locks_per_transaction * (max_connections + max_prepared_transactions)`
-- and is shared with every other session on the instance. Raising it needs a
-- server configuration change and a restart, which is not available here and
-- is not the right fix anyway: the transaction did not need to be that large.
--
-- So the drops commit every `tq.reset_batch` objects (default 20). Locks are
-- released at each commit and peak usage stays flat regardless of how many
-- objects there are.
--
-- The cost is that the reset is no longer atomic. That is paid for by making
-- it RESUMABLE instead: the script is idempotent, it tolerates a partially
-- emptied schema, and re-running it finishes the job. A partially reset
-- staging database is not a damaged one -- it is one that needs the same
-- command again. Step 6 proves the end state; the transaction boundary never
-- did.
--
-- ── Why the loops build an array first ──────────────────────────────────
--
-- `COMMIT` inside a `FOR r IN SELECT ...` loop raises "cannot commit while a
-- portal is pinned": the loop holds an open cursor. Each category is
-- therefore collected into an array in one shot, and the loop walks the array
-- by index, which pins nothing.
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
--
-- A different batch size, if ever needed:
--   $env:PGOPTIONS = '-c tq.allow_populated=1 -c tq.reset_batch=10'
-- ===========================================================================

\set ON_ERROR_STOP on

-- NO `begin;` HERE, DELIBERATELY. An explicit transaction block would make
-- the COMMIT statements below illegal ("cannot commit while a portal is
-- pinned" / "invalid transaction termination") and would recreate the exact
-- lock exhaustion this file exists to avoid. Each statement below is its own
-- transaction, and the drop loop commits as it goes.

-- ── Lock headroom, for the record ───────────────────────────────────────
\echo '-- lock headroom on this instance (this is why the drops are batched):'
select current_setting('max_locks_per_transaction') as max_locks_per_transaction,
       current_setting('max_connections') as max_connections,
       current_setting('max_locks_per_transaction')::int
         * (current_setting('max_connections')::int
            + current_setting('max_prepared_transactions')::int) as approx_lock_slots_total,
       (select count(*) from pg_locks) as locks_held_right_now,
       coalesce(current_setting('tq.reset_batch', true), '20') as batch_size;

do $guard$
declare
  v_ledger   int := 0;
  v_assets   bigint;
  v_prices   bigint;
  v_objects  int;
  v_allow    boolean := current_setting('tq.allow_populated', true) = '1';
begin
  -- Tell 1: the migration ledger. Production has one with 830 rows. Staging
  -- has no `supabase_migrations` schema. This check has NO override, and it
  -- keeps working on a partially reset database because the ledger lives
  -- outside `public` and so is never touched by this script.
  if exists (select 1 from pg_namespace where nspname = 'supabase_migrations')
     and to_regclass('supabase_migrations.schema_migrations') is not null then
    execute 'select count(*) from supabase_migrations.schema_migrations' into v_ledger;
    if v_ledger > 100 then
      raise exception
        'REFUSING TO RESET: this database has % migration-ledger rows. '
        'Production had 830 and staging had no ledger schema at all. '
        'This is not the staging database.', v_ledger;
    end if;
  end if;

  -- Tell 2 and 3: row counts, if the tables exist at all. `to_regclass` first
  -- because a relation name in a statement is resolved at PARSE time, so a
  -- direct count against a dropped table is a syntax error rather than a
  -- zero -- and a dropped table is precisely the state a resumed run is in.
  if to_regclass('public.assets') is not null then
    execute 'select count(*) from public.assets' into v_assets;
    if v_assets > 50 and not v_allow then
      raise exception
        'REFUSING TO RESET: public.assets holds % rows. Production held 149 and '
        'staging held 10. Set tq.allow_populated=1 only if you are certain this '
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

  select (select count(*) from pg_class c join pg_namespace s on s.oid = c.relnamespace
            where s.nspname = 'public' and c.relkind in ('r','v','m','S')
              and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e'))
       + (select count(*) from pg_proc p join pg_namespace s on s.oid = p.pronamespace
            where s.nspname = 'public'
              and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e'))
    into v_objects;

  raise notice 'target check passed: ledger=% assets=% price_rows=% objects_in_public=%',
    v_ledger, coalesce(v_assets, -1), coalesce(v_prices, -1), v_objects;

  if v_objects = 0 then
    raise notice 'public already holds no non-extension objects. This is a RESUMED or repeated run; the drop phase has nothing to do.';
  end if;
end $guard$;

-- ── Record what the default privileges were, so step 6 can prove they did
--    not change. A session temp table, NOT `on commit drop`: the drop phase
--    below commits repeatedly and the snapshot has to outlive those commits.
drop table if exists _reset_defacl_before;
create temporary table _reset_defacl_before as
select coalesce(n.nspname, '(all)') as schema_name,
       d.defaclobjtype::text as objtype,
       d.defaclacl::text as acl
from pg_default_acl d left join pg_namespace n on n.oid = d.defaclnamespace
where coalesce(n.nspname, '') = 'public';

\echo '-- default privileges on public BEFORE the reset:'
select schema_name, objtype, acl from _reset_defacl_before order by objtype, acl;

-- ── Drop every object in public, committing every `tq.reset_batch`. ──────
--
-- Objects that belong to an EXTENSION are skipped. `DROP FUNCTION` on an
-- extension member fails with "extension X requires it", which under
-- ON_ERROR_STOP would abort the whole reset for a reason that has nothing to
-- do with the schema being replaced. On both Tesseract projects every
-- extension lives in `extensions` or `pg_catalog`, so this skips nothing
-- today -- but a project where somebody installed an extension into public
-- would otherwise be unresettable, and the count is printed so a skip is
-- never silent.
--
-- Each category is collected AFTER the previous category has committed, on
-- purpose: dropping a table also removes its implicit row type and its owned
-- sequences, so gathering those lists early would name objects that no longer
-- exist. Gathering late keeps the lists short and accurate.
do $drop$
declare
  v_batch   int := coalesce(nullif(current_setting('tq.reset_batch', true), '')::int, 20);
  v_names   text[];
  v_sigs    text[];
  v_kinds   text[];
  i         int;
  n_done    int := 0;
  n_commits int := 0;
  n_mat int := 0; n_view int := 0; n_tab int := 0;
  n_fn int := 0; n_type int := 0; n_seq int := 0;
  n_ext_skipped int := 0;
begin
  if v_batch < 1 then v_batch := 1; end if;

  select (select count(*) from pg_depend d
            join pg_class c on c.oid = d.objid
            join pg_namespace s on s.oid = c.relnamespace
          where d.deptype = 'e' and s.nspname = 'public')
       + (select count(*) from pg_depend d
            join pg_proc p on p.oid = d.objid
            join pg_namespace s on s.oid = p.pronamespace
          where d.deptype = 'e' and s.nspname = 'public')
    into n_ext_skipped;
  if n_ext_skipped > 0 then
    raise notice 'skipping % extension-owned object(s) in public; they belong to an extension, not to the schema', n_ext_skipped;
  end if;

  raise notice 'dropping in batches of %; locks are released at each commit', v_batch;

  -- Materialized views, then views, then tables. CASCADE handles any order;
  -- this order just keeps the NOTICEs legible.
  select coalesce(array_agg(c.relname order by c.relname), '{}')
    into v_names
  from pg_class c join pg_namespace s on s.oid = c.relnamespace
  where s.nspname = 'public' and c.relkind = 'm'
    and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e');
  for i in 1 .. coalesce(array_length(v_names, 1), 0) loop
    if to_regclass('public.' || quote_ident(v_names[i])) is not null then
      execute format('drop materialized view if exists public.%I cascade', v_names[i]);
      n_mat := n_mat + 1;
    end if;
    n_done := n_done + 1;
    if n_done % v_batch = 0 then commit; n_commits := n_commits + 1; end if;
  end loop;

  select coalesce(array_agg(c.relname order by c.relname), '{}')
    into v_names
  from pg_class c join pg_namespace s on s.oid = c.relnamespace
  where s.nspname = 'public' and c.relkind = 'v'
    and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e');
  for i in 1 .. coalesce(array_length(v_names, 1), 0) loop
    if to_regclass('public.' || quote_ident(v_names[i])) is not null then
      execute format('drop view if exists public.%I cascade', v_names[i]);
      n_view := n_view + 1;
    end if;
    n_done := n_done + 1;
    if n_done % v_batch = 0 then commit; n_commits := n_commits + 1; end if;
  end loop;

  select coalesce(array_agg(c.relname order by c.relname), '{}')
    into v_names
  from pg_class c join pg_namespace s on s.oid = c.relnamespace
  where s.nspname = 'public' and c.relkind = 'r'
    and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e');
  for i in 1 .. coalesce(array_length(v_names, 1), 0) loop
    -- Re-checked each time: a CASCADE from an earlier drop may already have
    -- taken this one, and the counter should say what actually happened.
    if to_regclass('public.' || quote_ident(v_names[i])) is not null then
      execute format('drop table if exists public.%I cascade', v_names[i]);
      n_tab := n_tab + 1;
    end if;
    n_done := n_done + 1;
    if n_done % v_batch = 0 then
      commit;
      n_commits := n_commits + 1;
      raise notice '  ... %/% tables considered', i, array_length(v_names, 1);
    end if;
  end loop;
  commit;
  n_commits := n_commits + 1;

  -- Routines: functions, procedures and aggregates.
  -- `pg_get_function_identity_arguments` gives the exact signature, which is
  -- the only safe way to drop an overloaded name.
  select coalesce(array_agg(format('public.%I(%s)', p.proname,
                                   pg_get_function_identity_arguments(p.oid))
                            order by p.proname), '{}'),
         coalesce(array_agg(p.prokind::text order by p.proname), '{}')
    into v_sigs, v_kinds
  from pg_proc p join pg_namespace s on s.oid = p.pronamespace
  where s.nspname = 'public'
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e');
  for i in 1 .. coalesce(array_length(v_sigs, 1), 0) loop
    if v_kinds[i] = 'a' then
      execute format('drop aggregate if exists %s cascade', v_sigs[i]);
    elsif v_kinds[i] = 'p' then
      execute format('drop procedure if exists %s cascade', v_sigs[i]);
    else
      execute format('drop function if exists %s cascade', v_sigs[i]);
    end if;
    n_fn := n_fn + 1;
    n_done := n_done + 1;
    if n_done % v_batch = 0 then commit; n_commits := n_commits + 1; end if;
  end loop;
  commit;
  n_commits := n_commits + 1;

  -- Types and domains, excluding the implicit row types that belonged to the
  -- tables already dropped. Gathered now, after those commits, so the list
  -- does not name types that have already gone with their tables.
  select coalesce(array_agg(t.typname order by t.typname), '{}')
    into v_names
  from pg_type t join pg_namespace s on s.oid = t.typnamespace
  where s.nspname = 'public' and t.typtype in ('e', 'd', 'c', 'r')
    and t.typrelid = 0
    and not exists (select 1 from pg_depend d where d.objid = t.oid and d.deptype = 'e');
  for i in 1 .. coalesce(array_length(v_names, 1), 0) loop
    execute format('drop type if exists public.%I cascade', v_names[i]);
    n_type := n_type + 1;
    n_done := n_done + 1;
    if n_done % v_batch = 0 then commit; n_commits := n_commits + 1; end if;
  end loop;
  commit;
  n_commits := n_commits + 1;

  -- Sequences that were not owned by a dropped table.
  select coalesce(array_agg(c.relname order by c.relname), '{}')
    into v_names
  from pg_class c join pg_namespace s on s.oid = c.relnamespace
  where s.nspname = 'public' and c.relkind = 'S'
    and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e');
  for i in 1 .. coalesce(array_length(v_names, 1), 0) loop
    if to_regclass('public.' || quote_ident(v_names[i])) is not null then
      execute format('drop sequence if exists public.%I cascade', v_names[i]);
      n_seq := n_seq + 1;
    end if;
    n_done := n_done + 1;
    if n_done % v_batch = 0 then commit; n_commits := n_commits + 1; end if;
  end loop;
  commit;
  n_commits := n_commits + 1;

  raise notice 'dropped: % matview(s), % view(s), % table(s), % routine(s), % type(s), % sequence(s); % extension-owned object(s) left in place; % commit(s)',
    n_mat, n_view, n_tab, n_fn, n_type, n_seq, n_ext_skipped, n_commits;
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
    raise exception
      'public is not empty after the drop: % non-extension object(s) remain. '
      'Re-run this script -- it is resumable and will continue from here.', v_left;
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
