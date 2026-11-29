-- Price target uniqueness becomes tenant scoped.
--
-- STATUS: APPLIED to production 2026-11-29, by hand in the SQL Editor after
-- explicit approval. Not registered in supabase_migrations.schema_migrations,
-- which is this project's pre-existing schema-drift condition; every statement
-- here is re-runnable and the post-check asserts the end state.
--
-- VERIFIED AFTER APPLYING, by read-only catalogue query against
-- wfcebeagznzgeuyysbnt:
--
--   price_targets_org_asset_type_key
--     UNIQUE NULLS NOT DISTINCT (organization_id, asset_id, type)         present
--   analyst_price_targets_org_scenario_user_key
--     UNIQUE NULLS NOT DISTINCT (organization_id, scenario_id, user_id)   present
--   price_targets_asset_id_type_key                                       GONE
--   analyst_price_targets_scenario_id_user_id_key                         GONE
--
-- Rows preserved, unchanged from the pre-apply measurement: price_targets 14,
-- analyst_price_targets 33, analyst_price_target_history 19,
-- price_target_history 17, price_target_outcomes 33. Zero orphaned rows in
-- either child table, and zero tenantless rows in either parent, so the
-- NULLS NOT DISTINCT grouping has nothing to group.
--
-- BEFORE APPLYING, also measured on production: no inbound foreign key
-- references either dropped unique key (all three point at the primary key
-- `id`), and no application code upserts against either table -- every write
-- is select-then-insert-or-update -- so no ON CONFLICT target named a dropped
-- constraint. create_outcome_for_target() conflicts on
-- price_target_outcomes(price_target_id), which this migration does not touch.
--
-- Exercised end to end on a disposable PostgreSQL 17.11 cluster first
-- (scripts/sql/isolated + scripts/sql/price-target-tenancy):
--   baseline       3 fail / 9 pass   (the two cross-org collisions, and the
--                                     absent org-scoped constraint)
--   after applying 12 pass / 0 fail
--   after rollback 3 fail again, identical messages
-- A suite that reads green on the baseline is not testing the constraint; this
-- one goes red before and red again after reverting.
--
-- ── The defect ────────────────────────────────────────────────────────
--
-- Two price target tables each carry a uniqueness key with no tenant in
-- it, so a scenario for a security is claimed globally by whichever
-- organization reaches it first:
--
--   price_targets          UNIQUE (asset_id, type)
--   analyst_price_targets  UNIQUE (scenario_id, user_id)
--
-- `price_targets` is the plain one: one bull/base/bear row per security,
-- written from the Asset tab (createPriceTargetMutation in
-- src/components/tabs/AssetTab.tsx) and read by the screener
-- (src/hooks/lists/useScreenResults.ts). Under the old key, once ONE
-- organization holds (MSFT, base) no other organization can create one,
-- and the error names a row their own RLS policy hides from them.
--
-- `analyst_price_targets` is the live one (29 call sites, the expiry
-- trigger, the outcome records). Its key is per scenario per analyst,
-- which looks tenant safe, and for separate people it is. It is not for
-- one person in two organizations: the 46 Bull/Base/Bear scenarios are
-- GLOBAL defaults (is_default, organization_id IS NULL), deliberately
-- shared, so one user's MSFT Base target in organization A occupies the
-- same (scenario_id, user_id) slot as their MSFT Base target in
-- organization B. Measured: 8 users currently hold active memberships in
-- more than one organization, so this is reachable today, not theoretical.
--
-- ── What this does, and what it deliberately does not ─────────────────
--
-- Adds organization_id to the front of both keys. Nothing else: no column
-- is added or dropped, no row is written, no policy is touched, no
-- trigger or function is replaced, and neither table's current-state
-- semantic changes. One bull/base/bear per security per organization on
-- the plain table, one target per scenario per analyst per organization on
-- the analyst table, exactly as before within a tenant.
--
-- Historical assumptions are NOT moved here. They already have a home:
-- analyst_price_target_history records the field level revisions
-- (track_analyst_price_target_changes logs price, timeframe, reasoning
-- and probability), and price_target_outcomes records the resolved verdict
-- (create_outcome_for_target maintains it). A superseded base case is a
-- revision of the row that supersedes it, not a second row, so widening
-- the key to admit duplicate live base cases would break the very
-- unambiguity the product depends on. That is why the fix is the tenant
-- column and nothing more.
--
-- ── Why NULLS NOT DISTINCT ────────────────────────────────────────────
--
-- organization_id is nullable on both tables. A plain UNIQUE treats NULLs
-- as distinct, so a migration to (organization_id, ...) would quietly
-- REMOVE all constraint from any tenantless row and let unlimited
-- duplicates accumulate there. NULLS NOT DISTINCT (PostgreSQL 15+, and
-- production is 17) keeps tenantless rows behaving exactly as they do
-- today, as one group, so this migration cannot loosen anything.
--
-- ── Safety ────────────────────────────────────────────────────────────
--
-- Strictly a relaxation within each tenant, so no existing row can
-- violate the new key: the old key was global, and a set unique on
-- (asset_id, type) across all organizations is necessarily unique on
-- (organization_id, asset_id, type) too. Existing rows are preserved
-- untouched; measured before authoring, price_targets holds 14 rows and
-- analyst_price_targets 33 across 3 organizations, with zero null
-- organization_id in either.
--
-- The guard below is not decoration. If a tenantless row has appeared
-- since, the migration aborts rather than proceed, because the author's
-- reasoning about NULL grouping was checked against zero such rows.

begin;

-- ── Guard: refuse to run against data this was not reasoned about ─────
do $$
declare
  v_pt_null  bigint;
  v_apt_null bigint;
begin
  if current_setting('server_version_num')::int < 150000 then
    raise exception
      'NULLS NOT DISTINCT requires PostgreSQL 15 or later (found %)',
      current_setting('server_version');
  end if;

  select count(*) into v_pt_null  from public.price_targets         where organization_id is null;
  select count(*) into v_apt_null from public.analyst_price_targets where organization_id is null;

  if v_pt_null > 0 or v_apt_null > 0 then
    raise exception
      'Tenantless price target rows exist (price_targets: %, analyst_price_targets: %). Resolve their ownership before scoping the uniqueness key.',
      v_pt_null, v_apt_null;
  end if;
end $$;

-- ── price_targets: one bull/base/bear per security per organization ───
alter table public.price_targets
  drop constraint if exists price_targets_asset_id_type_key;

alter table public.price_targets
  add constraint price_targets_org_asset_type_key
  unique nulls not distinct (organization_id, asset_id, type);

-- ── analyst_price_targets: one target per scenario per analyst per org ─
alter table public.analyst_price_targets
  drop constraint if exists analyst_price_targets_scenario_id_user_id_key;

alter table public.analyst_price_targets
  add constraint analyst_price_targets_org_scenario_user_key
  unique nulls not distinct (organization_id, scenario_id, user_id);

-- ── Post-check: assert the end state rather than trust the statements ─
do $$
declare
  v_missing text;
begin
  select string_agg(expected, ', ')
    into v_missing
  from (values
    ('price_targets_org_asset_type_key'),
    ('analyst_price_targets_org_scenario_user_key')
  ) as t(expected)
  where not exists (
    select 1 from pg_constraint
    where conname = t.expected and contype = 'u'
  );

  if v_missing is not null then
    raise exception 'Expected unique constraint(s) missing after migration: %', v_missing;
  end if;

  if exists (
    select 1 from pg_constraint
    where conname in ('price_targets_asset_id_type_key',
                      'analyst_price_targets_scenario_id_user_id_key')
  ) then
    raise exception 'A global price target uniqueness key survived the migration';
  end if;
end $$;

commit;

-- ── Rollback ──────────────────────────────────────────────────────────
-- Only safe while no tenant relies on the wider key. Once two
-- organizations hold the same (asset_id, type), or one user holds the
-- same (scenario_id, user_id) in two organizations, reverting will fail
-- on the duplicate rows, which is correct: those rows are the point.
--
-- begin;
-- alter table public.analyst_price_targets
--   drop constraint if exists analyst_price_targets_org_scenario_user_key;
-- alter table public.analyst_price_targets
--   add constraint analyst_price_targets_scenario_id_user_id_key
--   unique (scenario_id, user_id);
-- alter table public.price_targets
--   drop constraint if exists price_targets_org_asset_type_key;
-- alter table public.price_targets
--   add constraint price_targets_asset_id_type_key
--   unique (asset_id, type);
-- commit;
