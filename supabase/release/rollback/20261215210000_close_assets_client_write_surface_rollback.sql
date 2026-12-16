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
-- ── THE DML, AND WHY IT IS EXACTLY REVERSIBLE ─────────────────────────────
--
-- Statement 3a of the migration is DML:
--
--   UPDATE public.assets SET sector = NULL WHERE sector = '';
--   UPDATE public.assets SET industry = NULL WHERE industry = '';
--
-- An earlier version of this header said the affected row was "identifiable
-- only as a row where sector IS NULL". That was too weak, and measuring
-- production settled it. The row is identified here by primary key.
--
-- MEASURED ON PRODUCTION, 2026-12-16:
--
--   rows with sector = ''        1   -- the only row statement 3a touches
--   rows with sector IS NULL     0   -- so after the migration, that row is
--                                    -- the ONLY null-sector row on production
--   rows with industry = ''      0   -- statement 3a's second UPDATE is a no-op
--   rows with industry IS NULL 507
--
--   The row:
--     id           34ef916d-2b62-4fea-9aa5-3dd478530e2c
--     symbol       DUOL
--     company_name Duolingo, Inc.
--     sector       ''            (empty string)
--     industry     NULL
--     exchange     NULL
--     created_at   2026-08-18 20:56:58+00
--     created_by   NULL
--
-- PROVENANCE OF THE BLANK. Nobody typed it. `created_by` is NULL, so the row
-- was not written by a signed-in user, and production's column default for
-- `sector` is `''::text` -- an insert that names no sector gets an empty
-- string, not NULL. `industry` has no such default on production, which is
-- why it is already NULL on the same row. So the empty string is an artifact
-- of the default, not a classification anybody recorded. Setting it to NULL
-- destroys no information: it replaces "the default fired" with "unknown",
-- which is what it always meant.
--
-- WHY THE DML CANNOT BE DROPPED FROM THE RELEASE. Statement 3b adds
-- `CHECK (sector <> '')`. For this row `'' <> ''` is FALSE, so ADD CONSTRAINT
-- raises and the whole migration aborts. The normalisation is a precondition
-- of the constraint, not a cleanup bundled beside it.
--
-- The restore below is therefore exact, and it is pinned to the primary key
-- rather than to `sector IS NULL`, so it stays correct no matter how many
-- null-sector rows production acquires later.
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

-- 1a. Restore the one value statement 3a overwrote.
--
--     Pinned to the primary key, and guarded on `sector IS NULL` so a re-run
--     after a partial rollback is a no-op rather than an overwrite of a real
--     classification somebody entered in between. Runs AFTER the constraints
--     are dropped, because the value it writes back is the one they forbid.
--
--     The empty string carries no information (see the header): this exists
--     so that the rollback restores the measured pre-migration state exactly,
--     not because a blank sector is worth having.
UPDATE public.assets
   SET sector = ''
 WHERE id = '34ef916d-2b62-4fea-9aa5-3dd478530e2c'
   AND sector IS NULL;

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
