-- ============================================================================
-- Close the client write surface on the global `assets` universe.
--
-- PREPARED FOR PRODUCTION. NOT APPLIED. Production DDL needs explicit human
-- approval for each statement. Apply to staging first, through
-- .github/apply-migration-staging.request with dry_run: true.
--
-- ── What is open today, measured on production (wfcebeagznzgeuyysbnt) on
--    2026-12-15, read-only ───────────────────────────────────────────────────
--
-- Any authenticated user can insert a row into the GLOBAL securities universe
-- with forged provenance, and every one of the 30 organisations sees it.
--
--   RLS policies on public.assets
--     SELECT  "Users can read all assets"          USING (true)
--     INSERT  "Users can create assets"            WITH CHECK (auth.uid() = created_by)
--     UPDATE  "Users can update their own assets"  USING/WITH CHECK (auth.uid() = created_by)
--     DELETE  "Users can delete their own assets"  USING (auth.uid() = created_by)
--
--   Grants, and this is the part a table-level check misses:
--     has_table_privilege('authenticated','public.assets','INSERT')      -> FALSE
--     has_any_column_privilege('authenticated','public.assets','INSERT') -> TRUE
--
--   The grants are COLUMN-level. A sweep that asks has_table_privilege reads
--   this table as closed when it is open on 22 of its 34 columns. That is the
--   documented trap from the earlier client-write-path sweep, and this table
--   is a live instance of it.
--
--   Writable by `authenticated`, by column: symbol, company_name, exchange,
--   asset_type, currency, isin, mic, sector, industry, created_by, AND
--     identity_source   -- a client can claim 'eodhd'
--     lifecycle_status  -- a client can claim 'active'
--     current_price     -- a client can state a price
--     market_cap        -- a client can state a market cap
--
-- ── Why this is the bypass, not merely an open door ───────────────────────
--
-- `register_research_subject` (20261215190000, fixed by 20261215200000)
-- validates the symbol, rate-limits to ten a day per user, and OVERRIDES the
-- provenance: a caller who claims any source other than 'eodhd' gets
-- identity_source = 'user_provisional' and lifecycle_status = 'unresolved'.
--
-- None of that binds a client that simply does not call it. A direct
-- PostgREST insert sets identity_source = 'eodhd' and lifecycle_status =
-- 'active' and the row then reads as a verified security to every surface in
-- the product, including the ones that size and price positions. The
-- validated path is only a path; it was never a gate.
--
-- ── What would break: NOTHING ─────────────────────────────────────────────
--
-- Audited before writing this, and this is the finding that makes the change
-- safe rather than merely correct:
--
--   * No client code inserts into the `assets` TABLE. A repository-wide
--     multiline search for `.from('assets')` followed by `.insert(`/`.upsert(`
--     returns three hits in `src/`, and all three are the STORAGE BUCKET also
--     named `assets` (`.from('assets').upload(...)` in NotesModelsSection,
--     useAssetModels and useModelTemplates). The only table writer in the
--     repository is `scripts/staging/seed-staging.mjs`, which uses a
--     service_role admin client, on staging only.
--
--   * Production holds no user-created row. All 912 rows carry an
--     identity_source beginning `yahoo_chart_v8:` except one. 406 have a NULL
--     created_by (a service_role bulk load on 2026-02-05); the remaining 506
--     were written by a SINGLE account during a 2025 seeding window. There is
--     no population of users whose writes this would stop.
--
--   * The RPC does not depend on these grants. It is SECURITY DEFINER owned
--     by `postgres`, and on production `pg_roles.rolbypassrls` is TRUE for
--     `postgres` while `pg_class.relforcerowsecurity` is FALSE for `assets`,
--     so the function bypasses both the policy and the grant. Proven rather
--     than reasoned: `scripts/test-assets-write-surface.mjs` removes the
--     grants on a disposable cluster and asserts the function still
--     registers while a direct client insert is denied.
--
-- SELECT stays wide open to `authenticated`. The securities universe is
-- global reference data by design -- that is the documented exception in
-- CLAUDE.md's tenant rule, not an oversight. This migration changes who may
-- WRITE it, and nothing about who may read it.
--
-- Rollback is at the bottom of this file.
-- ============================================================================

BEGIN;

-- ── 1. Remove the column-level write grants ────────────────────────────────
--
-- REVOKE at table level removes the column-level grants too, so the broad
-- form is correct here and is not relying on a table-level grant existing.
-- Listed per privilege rather than as ALL so that SELECT is visibly retained.

REVOKE INSERT ON TABLE public.assets FROM authenticated;
REVOKE UPDATE ON TABLE public.assets FROM authenticated;

-- DELETE was granted at TABLE level -- the one write privilege that was not
-- column-scoped, and the reason has_table_privilege(...,'DELETE') returns
-- TRUE while INSERT and UPDATE return FALSE. A client deleting a row from the
-- global universe orphans every holding, note, target and idea that
-- references it.
REVOKE DELETE ON TABLE public.assets FROM authenticated;

-- `anon` already holds nothing here (verified: has_any_column_privilege is
-- FALSE for SELECT, INSERT and UPDATE). Revoked anyway, so that a future
-- `GRANT ... TO public` cannot quietly reach it.
REVOKE ALL ON TABLE public.assets FROM anon;

-- ── 2. Drop the write policies ─────────────────────────────────────────────
--
-- With the grants gone these cannot admit anything, but a policy that reads
-- as permissive is how the next reader concludes the path is supported. The
-- policy and the grant must not tell different stories about the same table.

-- DISCOVERED, NOT NAMED.
--
-- This was first written as three `DROP POLICY IF EXISTS "Users can create
-- assets"` statements, using the names measured on production. The isolated
-- test caught it: the names are environment-specific, `IF EXISTS` turns a
-- wrong name into a SILENT NO-OP, and the migration applied green having
-- dropped nothing. A name-based drop can only ever be as right as the last
-- time somebody looked.
--
-- So the write policies are found by their COMMAND and dropped, whatever they
-- are called. `polcmd` is 'a' for ALL, 'r' SELECT, 'w' UPDATE, 'c' INSERT,
-- 'd' DELETE. A FOR ALL policy is included because it grants writes too --
-- leaving one behind would keep the surface open under a policy whose name
-- says nothing about what it permits.
DO $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN
    SELECT pol.polname
      FROM pg_policy pol
      JOIN pg_class c ON c.oid = pol.polrelid
      JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = 'public' AND c.relname = 'assets'
       AND pol.polcmd IN ('a', 'w', 'c', 'd')
  LOOP
    EXECUTE format('DROP POLICY %I ON public.assets', r.polname);
    RAISE NOTICE 'dropped write policy %', r.polname;
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'dropped % write policy/policies on public.assets', n;
END $$;

-- The SELECT policy -- "Users can read all assets" USING (true) on production
-- -- is DELIBERATELY LEFT IN PLACE, and `polcmd = 'r'` is excluded above so
-- that it cannot be caught by the loop. Global reference data. See the header.

-- ── 3. An empty sector is not a classification ─────────────────────────────
--
-- `register_research_subject` writes no sector at all for a provisional
-- subject, and the column default makes that an empty string rather than
-- NULL, so ANT registered on staging with sector = ''. An empty string reads
-- as a genuine classification to anything that groups or filters by sector:
-- it is a value, it is not NULL, and a GROUP BY will give it its own bucket
-- beside Technology and Health Care.
--
-- Production holds exactly ONE such row today (measured 2026-12-15).
--
-- Normalise first, then constrain, in that order and in one transaction --
-- a CHECK added before the normalisation would fail on that row, and
-- adding it NOT VALID instead would leave the constraint unproven against
-- exactly the data that motivated it.
--
-- NOTE: statement 3a is DML on production. It needs its own explicit
-- approval, separately from the DDL above.

-- 3a. DML.
UPDATE public.assets SET sector = NULL WHERE sector = '';
UPDATE public.assets SET industry = NULL WHERE industry = '';

-- 3b. And stop it coming back. A blank is either absent (NULL) or a real
--     classification; it is never the empty string.
--
--     Written as `<> ''` and NOT as `length(...) > 0` so the NULL case is
--     explicit: `NULL <> ''` evaluates to NULL, and a CHECK that evaluates to
--     NULL PASSES. That is intended here -- NULL means unknown and is allowed
--     -- and it is stated because the same behaviour silently defeated
--     `assets_asset_type_check`, which admits a NULL asset_type for exactly
--     this reason without saying so.
ALTER TABLE public.assets
  ADD CONSTRAINT assets_sector_not_blank CHECK (sector <> '');
ALTER TABLE public.assets
  ADD CONSTRAINT assets_industry_not_blank CHECK (industry <> '');

-- 3c. Remove the default that produced the blank in the first place, if it
--     is one. Guarded, because the column default differs between projects
--     and a hard ALTER would fail the whole migration on the one that lacks
--     it.
-- BOTH COLUMNS, and the test is why this says both.
--
-- The first version of this block checked `sector` alone. `industry` kept its
-- empty-string default, so the new assets_industry_not_blank CHECK rejected
-- EVERY insert that did not name an industry -- including
-- register_research_subject's own. The isolated suite reported it as
-- "register_research_subject RAISED after the write surface was closed",
-- which is precisely the production incident this change exists to avoid
-- causing: the bypass closed and the validated path closed with it, leaving a
-- user unable to add a security. Same user report, different cause.
--
-- A constraint and a column default must be changed together or the default
-- becomes a guaranteed violation.
DO $$
DECLARE col text; n int := 0;
BEGIN
  FOREACH col IN ARRAY ARRAY['sector', 'industry'] LOOP
    IF EXISTS (
      SELECT 1 FROM pg_attrdef d
      JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
      WHERE d.adrelid = 'public.assets'::regclass
        AND a.attname = col
        AND pg_get_expr(d.adbin, d.adrelid) LIKE '%''''%'
    ) THEN
      EXECUTE format('ALTER TABLE public.assets ALTER COLUMN %I DROP DEFAULT', col);
      RAISE NOTICE 'dropped empty-string DEFAULT on assets.%', col;
      n := n + 1;
    END IF;
  END LOOP;
  RAISE NOTICE 'cleared % empty-string default(s)', n;
END $$;

COMMIT;

-- ============================================================================
-- ROLLBACK
--
--   BEGIN;
--   ALTER TABLE public.assets DROP CONSTRAINT IF EXISTS assets_sector_not_blank;
--   ALTER TABLE public.assets DROP CONSTRAINT IF EXISTS assets_industry_not_blank;
--   GRANT INSERT, UPDATE, DELETE ON TABLE public.assets TO authenticated;
--   CREATE POLICY "Users can create assets" ON public.assets
--     FOR INSERT TO authenticated WITH CHECK (auth.uid() = created_by);
--   CREATE POLICY "Users can update their own assets" ON public.assets
--     FOR UPDATE TO authenticated
--     USING (auth.uid() = created_by) WITH CHECK (auth.uid() = created_by);
--   CREATE POLICY "Users can delete their own assets" ON public.assets
--     FOR DELETE TO authenticated USING (auth.uid() = created_by);
--   COMMIT;
--
-- The rollback restores TABLE-level grants where production had COLUMN-level
-- ones on 22 of 34 columns. It is therefore WIDER than what it restores, and
-- is written that way deliberately: reproducing a 22-column grant list from a
-- comment is how a rollback silently grants the 12 research columns that the
-- earlier client-write-path sweep closed. Rolling back means re-opening the
-- hole on purpose, so it should be loud. The UPDATE in 3a is not reversible:
-- the blank strings are gone and the rows that held them are identifiable
-- only as the rows where sector IS NULL, of which there are many.
-- ============================================================================
