-- ============================================================================
-- ROLLBACK for 20261215210000_close_assets_client_write_surface.sql
--
-- READ THIS BEFORE RUNNING IT.
--
-- This script REINSTATES the vulnerability the migration exists to close.
-- After it runs, any authenticated user can again INSERT, UPDATE and DELETE
-- rows in the GLOBAL securities universe that all 30 organizations share, and
-- can again set identity_source = 'eodhd' and lifecycle_status = 'active' on a
-- row they invented, which makes it read as a verified security to every
-- surface that prices and sizes positions.
--
-- It is for an availability emergency -- a legitimate workflow discovered to
-- depend on these grants after the fact -- and not for second thoughts.
--
-- ── IT IS WIDER THAN WHAT IT RESTORES, DELIBERATELY ───────────────────────
--
-- Production's INSERT and UPDATE grants were COLUMN-level, on 22 of the
-- table's 34 columns. This script restores them at TABLE level, which grants
-- all 34 -- including the twelve research columns that the earlier
-- client-write-path sweep deliberately closed.
--
-- That is a conscious choice. Reproducing a 22-column grant list from a
-- comment is precisely how a rollback silently re-opens something nobody
-- meant to re-open. Rolling this back means re-opening the hole on purpose,
-- so it should be loud and visible rather than quietly faithful. If the
-- narrow grant is genuinely needed, write it explicitly from a fresh reading
-- of the live column ACLs, not from here.
--
-- ── WHAT IT CANNOT UNDO ───────────────────────────────────────────────────
--
-- Statement 3a of the migration is DML:
--
--   UPDATE public.assets SET sector = NULL WHERE sector = '';
--   UPDATE public.assets SET industry = NULL WHERE industry = '';
--
-- On production that was ONE row for sector and ZERO for industry (measured
-- 2026-12-16, when production held zero null-sector rows). The blank strings
-- are gone. The affected row is identifiable only as a row where sector IS
-- NULL, so it is recoverable by hand ONLY for as long as production still has
-- exactly one such row. This script does not attempt to restore it: writing
-- an empty string back into a classification column is not a repair.
--
-- ── POLICY NAMES ──────────────────────────────────────────────────────────
--
-- The three policies below are recreated with the names measured on
-- production on 2026-12-16. The migration drops write policies by COMMAND
-- rather than by name, precisely because names are environment-specific; this
-- script has to name them to recreate them, so if it is ever run against a
-- database whose policies were called something else, it restores
-- production's names and not that database's.
-- ============================================================================

BEGIN;

-- 1. Drop the constraints added by the migration.
ALTER TABLE public.assets DROP CONSTRAINT IF EXISTS assets_sector_not_blank;
ALTER TABLE public.assets DROP CONSTRAINT IF EXISTS assets_industry_not_blank;

-- 2. Restore the write grants. TABLE level -- see the header.
GRANT INSERT, UPDATE, DELETE ON TABLE public.assets TO authenticated;

-- 3. Restore the three write policies.
--
--    Guarded with IF NOT EXISTS semantics via DROP-then-CREATE so the script
--    is re-runnable: a partial rollback that already recreated one policy
--    must not fail the whole transaction on the second attempt.
DROP POLICY IF EXISTS "Users can create assets" ON public.assets;
CREATE POLICY "Users can create assets" ON public.assets
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = created_by);

DROP POLICY IF EXISTS "Users can update their own assets" ON public.assets;
CREATE POLICY "Users can update their own assets" ON public.assets
  FOR UPDATE TO authenticated
  USING (auth.uid() = created_by)
  WITH CHECK (auth.uid() = created_by);

DROP POLICY IF EXISTS "Users can delete their own assets" ON public.assets;
CREATE POLICY "Users can delete their own assets" ON public.assets
  FOR DELETE TO authenticated
  USING (auth.uid() = created_by);

-- 4. The empty-string column DEFAULT is NOT restored.
--
--    The migration dropped it because it is what produced the blank
--    classification in the first place. Restoring it would guarantee new
--    blank rows, and nothing depends on it: register_research_subject writes
--    no sector at all, which now yields NULL, which is the correct
--    representation of "not yet classified".
--
--    The SELECT policy and the column-level SELECT grants were never touched
--    by the migration and are not touched here.

COMMIT;

-- ── Verify the rollback did what it says ───────────────────────────────────
--
--   select
--     (select count(*) from pg_policy
--       where polrelid = 'public.assets'::regclass
--         and polcmd in ('a','w','c','d')) = 3                        as policies_back,
--     has_any_column_privilege('authenticated','public.assets','INSERT') as insert_back,
--     has_table_privilege('authenticated','public.assets','DELETE')      as delete_back,
--     (select count(*) from pg_constraint
--       where conrelid = 'public.assets'::regclass
--         and conname in ('assets_sector_not_blank',
--                         'assets_industry_not_blank')) = 0            as checks_gone,
--     has_any_column_privilege('authenticated','public.assets','SELECT') as reads_intact;
--
-- All five must be true. `reads_intact` uses has_any_column_privilege and not
-- has_table_privilege: SELECT on this table is a COLUMN-level grant on both
-- databases, and the table-level question answers FALSE on a table that is
-- perfectly readable.
-- ============================================================================
