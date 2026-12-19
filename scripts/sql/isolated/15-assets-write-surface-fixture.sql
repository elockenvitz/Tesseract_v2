-- ============================================================================
-- Production's ACTUAL grant shape on public.assets.
--
-- Layered on top of 14-register-research-subject-fixture.sql, which builds the
-- table, the constraints and the RLS policies. This file changes one thing and
-- it is the thing the remediation turns on: WHERE the write grants live.
--
-- ── Why this file exists ──────────────────────────────────────────────────
--
-- Fixture 14 does `GRANT SELECT, INSERT, UPDATE, DELETE ON public.assets TO
-- authenticated` -- a TABLE-level grant. Production does not look like that.
-- Measured read-only on wfcebeagznzgeuyysbnt, 2026-12-15:
--
--   has_table_privilege('authenticated','public.assets','INSERT')      FALSE
--   has_table_privilege('authenticated','public.assets','UPDATE')      FALSE
--   has_table_privilege('authenticated','public.assets','SELECT')      FALSE
--   has_table_privilege('authenticated','public.assets','DELETE')      TRUE
--   has_any_column_privilege('authenticated','public.assets','INSERT') TRUE
--   has_any_column_privilege('authenticated','public.assets','UPDATE') TRUE
--   has_any_column_privilege('authenticated','public.assets','SELECT') TRUE
--
-- The write grants are COLUMN-level, on 22 of 34 columns. DELETE is the only
-- table-level one. A sweep that asks `has_table_privilege` reads this table as
-- closed for writes when it is open.
--
-- That distinction is not decoration here. The remediation's first statement is
-- `REVOKE INSERT ON TABLE public.assets FROM authenticated`, and whether a
-- TABLE-level revoke removes COLUMN-level grants is the entire question. If it
-- does not, the migration applies green and changes nothing -- the same shape
-- as the 42702 that shipped in the registration function. A fixture with
-- table-level grants cannot tell the difference, so it would pass either way.
--
-- The 12 columns deliberately NOT granted are the research fields the earlier
-- client-write-path sweep closed: completeness, listing_effective_from,
-- priority, process_stage, quick_note, quick_note_updated_at, risks_to_thesis,
-- security_id, thesis, thesis_references, where_different, workflow_id. Only
-- the ones this fixture's table actually has are named below.
-- ============================================================================

-- Start from nothing, so a leftover table-level grant cannot stand in for a
-- column-level one and make the revoke look effective when it was not.
REVOKE ALL ON public.assets FROM authenticated;
REVOKE ALL ON public.assets FROM anon;

-- SELECT: column-level on production, and the app reads these constantly.
GRANT SELECT (
  id, symbol, company_name, exchange, asset_type, currency, isin, mic,
  sector, industry, current_price, market_cap, identity_source,
  lifecycle_status, created_by, created_at, updated_at
) ON public.assets TO authenticated;

-- INSERT: the bypass. `identity_source` and `lifecycle_status` are the two
-- that matter -- a client holding these can mint a row that reads as a
-- provider-verified, active security. `current_price` and `market_cap` are
-- what make it reach the sizing and valuation paths.
GRANT INSERT (
  symbol, company_name, exchange, asset_type, currency, isin, mic,
  sector, industry, current_price, market_cap, identity_source,
  lifecycle_status, created_by
) ON public.assets TO authenticated;

-- UPDATE: as production, minus created_by (production grants UPDATE on 19
-- columns and created_by is not one of them -- a client can set the owner on
-- insert but cannot hand a row to someone else afterwards).
GRANT UPDATE (
  symbol, company_name, exchange, asset_type, currency, isin, mic,
  sector, industry, current_price, market_cap, identity_source,
  lifecycle_status
) ON public.assets TO authenticated;

-- DELETE: table-level, exactly as production has it. This is the one that
-- makes has_table_privilege return TRUE for a privilege while the three that
-- matter return FALSE, which is how the shape gets misread.
GRANT DELETE ON public.assets TO authenticated;

-- The empty-string sector default that produced ANT's blank classification on
-- staging. Reproduced so the remediation's normalisation has something to act
-- on, and so the CHECK it adds is proven against data that would violate it
-- rather than against an already-clean table.
ALTER TABLE public.assets ALTER COLUMN sector SET DEFAULT '';
ALTER TABLE public.assets ALTER COLUMN industry SET DEFAULT '';

-- One pre-existing row carrying the blank, as production holds exactly one.
-- Inserted as the table owner so it exists regardless of the policy state.
INSERT INTO public.assets (symbol, company_name, sector, industry, identity_source)
VALUES ('BLANKSEC', 'Blank Sector Holdings', '', '', 'yahoo_chart_v8:EQUITY')
ON CONFLICT ON CONSTRAINT assets_symbol_key DO NOTHING;

DO $$
BEGIN
  RAISE NOTICE 'write-surface fixture: authenticated table-INSERT=% any-column-INSERT=% table-DELETE=%',
    has_table_privilege('authenticated','public.assets','INSERT'),
    has_any_column_privilege('authenticated','public.assets','INSERT'),
    has_table_privilege('authenticated','public.assets','DELETE');
END $$;
