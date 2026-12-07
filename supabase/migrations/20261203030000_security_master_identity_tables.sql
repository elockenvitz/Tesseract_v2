-- =====================================================================
-- Security master: issuer, security and relationship identity
-- =====================================================================
--
-- Stage 2 of the identity workstream. Four new global reference tables and
-- TWO nullable columns on `assets`.
--
-- ADDITIVE ONLY. No column removed, no FK re-pointed, no existing row
-- changed. `assets.id` remains the permanent listing identity, because 61
-- tables carry a foreign key to it.
--
-- ---------------------------------------------------------------------
-- A CORRECTION TO THE DESIGN DOCUMENT, FOUND BY READING PRODUCTION
-- ---------------------------------------------------------------------
--
-- The design document specifies THREE new columns on `assets`, the third
-- being `listing_status text null` described as "distinct from
-- lifecycle_status".
--
-- That column is NOT created here, because it would have been a parallel
-- system. The live CHECK constraint on `assets.lifecycle_status` is:
--
--     'active' | 'renamed' | 'delisted' | 'unresolved'
--
-- That is already listing lifecycle, with exactly the vocabulary a listing
-- needs. `renamed` and `delisted` are listing events, not company events.
-- Adding `listing_status` beside it would have created two columns that
-- answer the same question and can disagree, which is the defect class the
-- brief's section 5 prohibits.
--
-- So: `lifecycle_status` IS the listing status. This migration adds
-- `security_id` and `listing_effective_from` only.
--
-- While establishing that, a separate pre-existing defect surfaced and is
-- recorded as a finding, NOT fixed here: `src/types/database.ts` declares
-- `lifecycle_status` as 'emerging' | 'active' | 'playing_out' |
-- 'played_out' | 'invalidated', which is a DIFFERENT vocabulary from the
-- live constraint. `src/lib/market-data/identity.ts` has it right. The
-- generated types file would let TypeScript accept 'emerging' (which the
-- database rejects) and reject 'delisted' (which the database requires).
-- Nothing in this migration depends on that file.
--
-- ---------------------------------------------------------------------
-- TENANT ISOLATION POSTURE (CLAUDE.md rule 5, stated here, not later)
-- ---------------------------------------------------------------------
--
-- All four tables are GLOBAL REFERENCE DATA with no `organization_id` --
-- the documented exception in rule 5. Who issued a share class is not a
-- fact about any customer.
--
-- Concretely, for every one of the four:
--
--   * RLS ENABLED.
--   * SELECT granted to `authenticated` only. NO anon grant.
--   * INSERT / UPDATE / DELETE restricted to `is_platform_admin()`,
--     which reads `platform_admins` through a SECURITY DEFINER function --
--     trusted server-side data, never a JWT claim.
--   * All four verbs have an explicit policy. A verb with no policy is
--     denied by RLS, but an explicit policy is what makes the intent
--     reviewable and what the regression test can assert.
--
-- NO TENANT MAY WRITE REFERENCE DATA. This is not conservatism. A
-- tenant-writable issuer graph is a cross-tenant inference channel: if
-- org A can create a `security_relationships` row and observe a
-- constraint violation or a row count change, it learns something about
-- what org B has registered. Section 50 of the brief requires that a
-- globally observable corporate action must not reveal which customers
-- hold the affected security, and a writable global graph breaks that
-- before any corporate action exists.
--
-- The corporate action PROCESSING records are the opposite -- they are
-- organization-owned -- and are a later stage, not this one.
--
-- `assets` itself is already global and its RLS is NOT touched here.
-- Adding `security_id` to it introduces no cross-tenant join: both sides
-- are global, so the FK reveals nothing about which organization holds
-- which security.
--
-- ---------------------------------------------------------------------
-- WHAT THIS MIGRATION DELIBERATELY DOES NOT DO
-- ---------------------------------------------------------------------
--
--   * It BACKFILLS NOTHING. All 912 `assets` rows keep `security_id`
--     NULL and keep working unchanged. Section 9's "existing
--     single-listing assets should continue working without manual
--     restructuring" is satisfied by doing nothing to them.
--   * It MERGES NO IDENTITIES. Not one row is written. Deciding that two
--     listings are the same security requires evidence this migration
--     does not have.
--   * It PROMOTES NO RESEARCH. GOOG and GOOGL each keep their own
--     `thesis`. Sharing an issuer does not make research shared.
--   * It CREATES NO FX. Currency conversion is a separate decision.
--
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. issuers -- the business
-- ---------------------------------------------------------------------

create table if not exists public.issuers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  country text null,
  lei text null,
  -- How we came to believe this issuer exists. Provider data is EVIDENCE,
  -- not an instruction to merge, so the basis is recorded per row.
  identity_source text not null default 'manual'
    check (identity_source in ('manual', 'provider', 'inferred', 'unknown')),
  confidence text not null default 'unverified'
    check (confidence in ('verified', 'probable', 'unverified', 'disputed')),
  source_evidence jsonb null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.issuers is
  'Global reference data: the issuing business. No organization_id by design '
  '(CLAUDE.md rule 5 exception). Writes are platform-admin only.';
comment on column public.issuers.confidence is
  'Never defaults to verified. An unverified issuer must not drive a merge.';

-- A name is not an identity. Two real issuers can share a name, so this is
-- deliberately NOT unique. LEI, where present, IS a real global identifier.
create unique index if not exists issuers_lei_key
  on public.issuers (lei) where lei is not null;
create index if not exists idx_issuers_name on public.issuers (lower(name));

-- ---------------------------------------------------------------------
-- 2. issuer_names -- effective-dated historical names
-- ---------------------------------------------------------------------
--
-- Section 31: a renamed company must remain continuous with its own
-- history. A name change is an effective-dated fact, not an overwrite.

create table if not exists public.issuer_names (
  id uuid primary key default gen_random_uuid(),
  issuer_id uuid not null references public.issuers(id) on delete cascade,
  name text not null,
  effective_from date not null,
  effective_to date null,
  source_evidence jsonb null,
  created_at timestamptz not null default now(),
  -- An interval that ends before it starts is not a fact about anything.
  constraint issuer_names_interval_ordered
    check (effective_to is null or effective_to >= effective_from)
);

comment on table public.issuer_names is
  'Effective-dated issuer names. A rename appends a row; it never '
  'overwrites, so historical research stays attributable to the name in '
  'use at the time.';

create index if not exists idx_issuer_names_issuer
  on public.issuer_names (issuer_id, effective_from desc);

-- ---------------------------------------------------------------------
-- 3. securities -- the instrument / share class
-- ---------------------------------------------------------------------
--
-- The layer that does not exist today. `assets` is a LISTING; this is the
-- security that one or more listings quote.

create table if not exists public.securities (
  id uuid primary key default gen_random_uuid(),
  issuer_id uuid not null references public.issuers(id) on delete restrict,
  -- 'Class A', 'Class C', 'ADS', 'Ordinary'. NULL where the issuer has a
  -- single class, which is the common case.
  class_label text null,
  -- Mirrors the live assets.asset_type CHECK and SecurityClass in
  -- src/lib/market-data/identity.ts. Verified against production:
  -- CHECK (asset_type = ANY (ARRAY['stock','etf','mutual_fund','crypto',
  -- 'forex','commodity','index','bond','warrant','preferred','unknown']))
  security_class text not null default 'unknown'
    check (security_class in ('stock','etf','mutual_fund','crypto','forex',
                              'commodity','index','bond','warrant',
                              'preferred','unknown')),
  isin text null,
  figi text null,
  identity_source text not null default 'manual'
    check (identity_source in ('manual', 'provider', 'inferred', 'unknown')),
  confidence text not null default 'unverified'
    check (confidence in ('verified', 'probable', 'unverified', 'disputed')),
  source_evidence jsonb null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.securities is
  'Global reference data: the security / share class. One security may be '
  'quoted by several listings (assets rows). Writes are platform-admin only.';

-- ISIN and FIGI are real global identifiers, so they are unique WHERE
-- PRESENT. They are NULL on every one of the 912 existing assets rows,
-- which is exactly why a partial index is correct here: a NOT NULL
-- constraint would be unsatisfiable and a plain unique index would allow
-- only one NULL-bearing row.
create unique index if not exists securities_isin_key
  on public.securities (isin) where isin is not null;
create unique index if not exists securities_figi_key
  on public.securities (figi) where figi is not null;
create index if not exists idx_securities_issuer
  on public.securities (issuer_id);

-- ---------------------------------------------------------------------
-- 4. security_relationships -- four DISTINCT financial relationships
-- ---------------------------------------------------------------------
--
-- The enumeration is the point. Collapsing these into "related ticker" is
-- the error being legislated against: it is what lets a system copy a
-- price from one share class to another.
--
--   same_issuer_different_class  GOOG <-> GOOGL   NOT interchangeable, NO ratio
--   convertible_class            BRK.A -> BRK.B   ONE-WAY, ratio required
--   cross_listing_same_security  RY.TO <-> RY.NYSE same security, different currency
--   depositary_receipt           BABA <-> 9988.HK ratio required, effective-dated

create table if not exists public.security_relationships (
  id uuid primary key default gen_random_uuid(),
  from_security_id uuid not null references public.securities(id) on delete cascade,
  to_security_id uuid not null references public.securities(id) on delete cascade,
  relationship_type text not null
    check (relationship_type in ('same_issuer_different_class',
                                 'convertible_class',
                                 'cross_listing_same_security',
                                 'depositary_receipt')),
  ratio numeric null,
  ratio_numerator integer null,
  ratio_denominator integer null,
  effective_from date not null default current_date,
  effective_to date null,
  source_evidence jsonb null,
  verification_status text not null default 'unverified'
    check (verification_status in ('verified', 'probable', 'unverified', 'disputed')),
  created_at timestamptz not null default now(),

  -- A security is not related to itself.
  constraint security_relationships_not_self
    check (from_security_id <> to_security_id),

  constraint security_relationships_interval_ordered
    check (effective_to is null or effective_to >= effective_from),

  -- THE STRUCTURAL GUARANTEE. `same_issuer_different_class` carries NO
  -- ratio, because there is no exchange rate between GOOG and GOOGL. The
  -- database refuses to store one, so no reader can find one to misuse.
  -- This is what prevents section 34's "do not copy financial values from
  -- another share class" at the storage layer rather than by convention.
  constraint security_relationships_class_pair_has_no_ratio
    check (
      relationship_type <> 'same_issuer_different_class'
      or (ratio is null and ratio_numerator is null and ratio_denominator is null)
    ),

  -- Conversely, the two types that ARE a quantity conversion must carry
  -- one. A depositary receipt with no ratio is unusable and would invite a
  -- 1:1 assumption, which is wrong for most DRs.
  constraint security_relationships_ratio_required
    check (
      relationship_type not in ('convertible_class', 'depositary_receipt')
      or ratio is not null
      or (ratio_numerator is not null and ratio_denominator is not null)
    ),

  -- A ratio that is zero or negative is not a ratio.
  constraint security_relationships_ratio_positive
    check (ratio is null or ratio > 0),
  constraint security_relationships_ratio_parts_positive
    check (
      (ratio_numerator is null or ratio_numerator > 0)
      and (ratio_denominator is null or ratio_denominator > 0)
    )
);

comment on table public.security_relationships is
  'Four DISTINCT relationship types, deliberately enumerated. '
  'same_issuer_different_class is constrained to carry NO ratio, so no '
  'reader can find a factor to convert between share classes.';
comment on column public.security_relationships.relationship_type is
  'Never generic. A "related ticker" with no type is what lets a system '
  'substitute one share class for another.';

-- One live relationship of a given type per ordered pair. Historical rows
-- (effective_to set) are allowed to accumulate, which is what makes a
-- superseded depositary ratio auditable rather than overwritten.
create unique index if not exists security_relationships_live_pair_key
  on public.security_relationships (from_security_id, to_security_id, relationship_type)
  where effective_to is null;

create index if not exists idx_security_relationships_from
  on public.security_relationships (from_security_id);
create index if not exists idx_security_relationships_to
  on public.security_relationships (to_security_id);

-- ---------------------------------------------------------------------
-- 5. assets gains TWO nullable columns
-- ---------------------------------------------------------------------
--
-- `listing_status` from the design document is deliberately omitted: the
-- live `lifecycle_status` CHECK is already
-- 'active'|'renamed'|'delisted'|'unresolved', which IS listing lifecycle.
-- See the header.

alter table public.assets
  add column if not exists security_id uuid null
    references public.securities(id) on delete set null,
  add column if not exists listing_effective_from date null;

comment on column public.assets.security_id is
  'The security this listing quotes. NULL on every pre-existing row and '
  'that is correct -- NULL means nobody has established it, never that '
  'the listing stands alone. A reader must not infer "unique security" '
  'from NULL.';
comment on column public.assets.listing_effective_from is
  'When this listing began quoting its security. Distinct from the '
  'issuer''s or security''s own history.';

create index if not exists idx_assets_security_id
  on public.assets (security_id) where security_id is not null;

-- ---------------------------------------------------------------------
-- 6. RLS: enabled, with an explicit policy for all four verbs
-- ---------------------------------------------------------------------

alter table public.issuers enable row level security;
alter table public.issuer_names enable row level security;
alter table public.securities enable row level security;
alter table public.security_relationships enable row level security;

-- Also FORCE it, so that even a table owner connecting directly is subject
-- to the policies. Without this, RLS is silently bypassed for the owner.
alter table public.issuers force row level security;
alter table public.issuer_names force row level security;
alter table public.securities force row level security;
alter table public.security_relationships force row level security;

-- issuers
drop policy if exists issuers_select_authenticated on public.issuers;
create policy issuers_select_authenticated on public.issuers
  for select to authenticated using (true);
drop policy if exists issuers_insert_platform_admin on public.issuers;
create policy issuers_insert_platform_admin on public.issuers
  for insert to authenticated with check (public.is_platform_admin());
drop policy if exists issuers_update_platform_admin on public.issuers;
create policy issuers_update_platform_admin on public.issuers
  for update to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());
drop policy if exists issuers_delete_platform_admin on public.issuers;
create policy issuers_delete_platform_admin on public.issuers
  for delete to authenticated using (public.is_platform_admin());

-- issuer_names
drop policy if exists issuer_names_select_authenticated on public.issuer_names;
create policy issuer_names_select_authenticated on public.issuer_names
  for select to authenticated using (true);
drop policy if exists issuer_names_insert_platform_admin on public.issuer_names;
create policy issuer_names_insert_platform_admin on public.issuer_names
  for insert to authenticated with check (public.is_platform_admin());
drop policy if exists issuer_names_update_platform_admin on public.issuer_names;
create policy issuer_names_update_platform_admin on public.issuer_names
  for update to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());
drop policy if exists issuer_names_delete_platform_admin on public.issuer_names;
create policy issuer_names_delete_platform_admin on public.issuer_names
  for delete to authenticated using (public.is_platform_admin());

-- securities
drop policy if exists securities_select_authenticated on public.securities;
create policy securities_select_authenticated on public.securities
  for select to authenticated using (true);
drop policy if exists securities_insert_platform_admin on public.securities;
create policy securities_insert_platform_admin on public.securities
  for insert to authenticated with check (public.is_platform_admin());
drop policy if exists securities_update_platform_admin on public.securities;
create policy securities_update_platform_admin on public.securities
  for update to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());
drop policy if exists securities_delete_platform_admin on public.securities;
create policy securities_delete_platform_admin on public.securities
  for delete to authenticated using (public.is_platform_admin());

-- security_relationships
drop policy if exists security_relationships_select_authenticated on public.security_relationships;
create policy security_relationships_select_authenticated on public.security_relationships
  for select to authenticated using (true);
drop policy if exists security_relationships_insert_platform_admin on public.security_relationships;
create policy security_relationships_insert_platform_admin on public.security_relationships
  for insert to authenticated with check (public.is_platform_admin());
drop policy if exists security_relationships_update_platform_admin on public.security_relationships;
create policy security_relationships_update_platform_admin on public.security_relationships
  for update to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());
drop policy if exists security_relationships_delete_platform_admin on public.security_relationships;
create policy security_relationships_delete_platform_admin on public.security_relationships
  for delete to authenticated using (public.is_platform_admin());

-- ---------------------------------------------------------------------
-- 7. Grants: authenticated reads, nobody else, no anon
-- ---------------------------------------------------------------------
--
-- Supabase grants nothing on a new table by default, but every public
-- function is born anon-executable and defaults have drifted before, so
-- the revoke is explicit rather than assumed.

revoke all on public.issuers from anon, public;
revoke all on public.issuer_names from anon, public;
revoke all on public.securities from anon, public;
revoke all on public.security_relationships from anon, public;

grant select on public.issuers to authenticated;
grant select on public.issuer_names to authenticated;
grant select on public.securities to authenticated;
grant select on public.security_relationships to authenticated;

-- Write privileges are granted so the POLICY is what decides, rather than
-- a missing privilege. That matters: if `authenticated` had no INSERT
-- privilege, a non-admin insert would fail with a privilege error and the
-- regression test would pass without ever exercising the policy. The
-- policy is the control; the grant makes it the control that fires.
grant insert, update, delete on public.issuers to authenticated;
grant insert, update, delete on public.issuer_names to authenticated;
grant insert, update, delete on public.securities to authenticated;
grant insert, update, delete on public.security_relationships to authenticated;

commit;

-- =====================================================================
-- VERIFICATION (read-only, run after applying)
-- =====================================================================
--
-- Expect 4 rows, all rls_enabled and rls_forced true, each with 4 policies:
--
--   select c.relname, c.relrowsecurity as rls_enabled,
--          c.relforcerowsecurity as rls_forced,
--          (select count(*) from pg_policies p
--            where p.schemaname='public' and p.tablename=c.relname) as policies
--     from pg_class c join pg_namespace n on n.oid=c.relnamespace
--    where n.nspname='public'
--      and c.relname in ('issuers','issuer_names','securities',
--                        'security_relationships')
--    order by 1;
--
-- Expect ZERO rows (no anon privilege anywhere):
--
--   select table_name, privilege_type from information_schema.table_privileges
--    where table_schema='public' and grantee='anon'
--      and table_name in ('issuers','issuer_names','securities',
--                         'security_relationships');
--
-- Expect all four tables EMPTY, and all 912 assets rows with security_id NULL:
--
--   select (select count(*) from issuers) as issuers,
--          (select count(*) from securities) as securities,
--          (select count(*) from assets where security_id is not null)
--            as assets_linked;
--
-- =====================================================================
-- RECOVERY (exact inverse; run in this order)
-- =====================================================================
--
-- Safe only while every table is empty and no assets row has a
-- security_id. Dropping with rows present destroys reference data.
--
--   begin;
--   drop index if exists public.idx_assets_security_id;
--   alter table public.assets
--     drop column if exists listing_effective_from,
--     drop column if exists security_id;
--   drop table if exists public.security_relationships;
--   drop table if exists public.issuer_names;
--   drop table if exists public.securities;
--   drop table if exists public.issuers;
--   commit;
--
-- =====================================================================
