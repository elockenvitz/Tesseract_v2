-- Restore the two column-level SELECT grants the staging restore dropped.
--
-- RUN ON STAGING ONLY: project pdajkwtrrjcqnjsyvyqt.
-- Never on production (wfcebeagznzgeuyysbnt), which already has these and is
-- the source they were measured from.
--
-- ─────────────────────────────────────────────────────────────────────────
-- WHY
--
-- The staging app rendered as a fully working shell with no data in it:
-- "No assets found", "Nothing in the feed yet", "Nothing to explore here
-- yet", every dashboard lens empty -- while the database held 38 assets, 38
-- coverage rows, 30 notes, 15 analyst price targets, 13 price targets, 5
-- trade ideas, a committed trade and 4 decision reviews.
--
-- `authenticated` had NO grant on public.assets, so every read of an asset
-- failed, and almost every surface in the product joins to an asset.
--
-- The policy was not the problem. public.assets carries
--
--   "Users can read all assets" [SELECT] TO authenticated USING (true)
--
-- and that policy is live. A policy filters rows a role may already read; it
-- does not grant the privilege to read them. With no GRANT, a permissive
-- policy is decoration. This is the reason to measure
-- has_any_column_privilege and not read a policy list and conclude access
-- works.
--
-- ─────────────────────────────────────────────────────────────────────────
-- WHY COLUMN-LEVEL, AND NOT `GRANT SELECT ON assets`
--
-- A table-level grant would make staging MORE permissive than production and
-- would quietly turn staging into a false test of it. Production grants
-- `authenticated` 22 of the 34 columns of public.assets and withholds 12:
--
--   priority, process_stage, thesis, where_different, risks_to_thesis,
--   workflow_id, completeness, quick_note, quick_note_updated_at,
--   thesis_references, security_id, listing_effective_from
--
-- Those are the research-bearing and workflow columns. public.assets is
-- GLOBAL reference data with no organization_id, so a tenant's thesis,
-- differentiated view, risks and quick notes must not be readable there by
-- every authenticated user of every org. The withheld list is the mechanism
-- that stops it.
--
-- organization_invites withholds exactly one column: `token`. A member can
-- see that an invite exists without being able to read the token that would
-- let them accept somebody else's.
--
-- Both column lists below were read from production by read-only query on
-- 2026-12-12 and are reproduced verbatim. If production's lists change,
-- re-measure rather than editing these by hand:
--
--   select string_agg(a.attname, ', ' order by a.attnum)
--   from pg_attribute a
--   where a.attrelid = 'public.assets'::regclass
--     and a.attnum > 0 and not a.attisdropped
--     and has_column_privilege('authenticated','public.assets',a.attname,'SELECT');
--
-- ─────────────────────────────────────────────────────────────────────────
-- SCOPE OF THE DRIFT, measured on both projects
--
--                                     production   staging
--   base tables in public                    305       306
--   with table-level SELECT                  303       303
--   unreadable to authenticated                0         3
--
-- The three on staging are assets, organization_invites and
-- calendar_oauth_states. The first two are fixed here. The third does not
-- exist on production at all -- it is left alone, and unreadable is the
-- right posture for OAuth state.
--
-- Nothing else is granted, revoked or altered. No policy is created or
-- widened. No row is touched.

begin;

grant select (
  id,
  symbol,
  company_name,
  sector,
  created_at,
  updated_at,
  created_by,
  industry,
  country,
  exchange,
  market_cap,
  current_price,
  asset_type,
  currency,
  isin,
  figi,
  mic,
  identity_source,
  lifecycle_status,
  current_symbol,
  lifecycle_checked_at,
  lifecycle_note
) on public.assets to authenticated;

grant select (
  id,
  organization_id,
  email,
  invited_by,
  status,
  created_at,
  expires_at,
  accepted_at,
  accepted_by,
  invited_is_org_admin,
  revoked_at,
  revoked_by,
  preassignments
) on public.organization_invites to authenticated;

-- Verification, in the same transaction. Each row must read exactly as the
-- comment says, and the withheld columns must still be withheld. If the
-- `*_withheld` counts are not 12 and 1, something granted more than
-- intended -- roll back rather than commit.
select
  has_any_column_privilege('authenticated','public.assets','SELECT')               as assets_readable,
  (select count(*) from pg_attribute a
     where a.attrelid='public.assets'::regclass and a.attnum>0 and not a.attisdropped
       and has_column_privilege('authenticated','public.assets',a.attname,'SELECT')) as assets_granted,   -- expect 22
  (select count(*) from pg_attribute a
     where a.attrelid='public.assets'::regclass and a.attnum>0 and not a.attisdropped
       and not has_column_privilege('authenticated','public.assets',a.attname,'SELECT')) as assets_withheld, -- expect 12
  has_table_privilege('authenticated','public.assets','SELECT')                    as assets_table_level, -- expect false
  has_column_privilege('authenticated','public.assets','thesis','SELECT')          as thesis_readable,    -- expect false
  has_any_column_privilege('authenticated','public.organization_invites','SELECT') as invites_readable,
  (select count(*) from pg_attribute a
     where a.attrelid='public.organization_invites'::regclass and a.attnum>0 and not a.attisdropped
       and not has_column_privilege('authenticated','public.organization_invites',a.attname,'SELECT')) as invites_withheld, -- expect 1
  has_column_privilege('authenticated','public.organization_invites','token','SELECT') as token_readable; -- expect false

commit;
