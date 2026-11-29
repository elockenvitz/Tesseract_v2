-- =============================================================================
-- organization_members_v — put the authoritative definition and security
-- posture under version control, and record the security_invoker exemption.
--
-- STATUS: APPLIED to production 2026-11-29, by hand in the SQL Editor after
-- explicit approval. There is no gated migration workflow in this repository
-- and migrations are never applied through MCP, so this is the sanctioned
-- route. It is NOT registered in supabase_migrations.schema_migrations, which
-- is the project's pre-existing schema-drift condition and the reason every
-- statement here is safely re-runnable.
--
-- VERIFIED AFTER APPLYING, by read-only catalogue query against
-- wfcebeagznzgeuyysbnt: pg_get_viewdef md5 504a734a77a95e52fbc533bc21fbb62d,
-- byte-identical to the value measured BEFORE applying, so the body really
-- did not move. owner postgres, security_invoker unset, 26 columns, predicate
-- intact, anon SELECT false at table level AND any-column level,
-- authenticated SELECT true, comment 1063 chars carrying both the original
-- description and the posture. current_org_id() and is_platform_admin() both
-- still SECURITY DEFINER with search_path pinned to public and keyed on
-- auth.uid().
--
-- WHAT THIS CHANGED IN PRODUCTION: nothing but the comment. The view body below is
-- byte-for-byte what `pg_get_viewdef('public.organization_members_v', true)`
-- returned from `wfcebeagznzgeuyysbnt` on 2026-11-29, and the grants below are
-- what `has_table_privilege` measured there (anon false, authenticated true).
-- Applying it is a no-op against today's production and a restore against any
-- rebuild. That is the point: the object currently exists in production and in
-- NO migration.
--
-- WHY IT DID NOT EXIST
--
--   grep -rl security_invoker supabase/migrations   -> 0 of 371 files
--   grep -rl organization_members_v supabase/migrations -> 0 files
--
-- The whole `*_v` view set was created directly in production. So nothing in
-- the repository could restore this view, notice that its `security_invoker`
-- option is missing, or fail when a later edit drops its tenant predicate.
-- `docs/audit/production-verification-pack.md` asserted the option WAS set --
-- the pack was reasoning about intent, because there was no file to read.
--
-- ── THE EXEMPTION, AND THE MEASUREMENT BEHIND IT ────────────────────────────
--
-- Advisor lint 0010 flags this view as CRITICAL: owner `postgres`, no
-- `security_invoker`, therefore definer rights, therefore RLS on
-- `organization_memberships`, `users` and `user_profile_extended` is bypassed.
-- The lint is correct about the mechanism. The view is still not a cross-tenant
-- leak, because its own body ends
--
--     WHERE om.organization_id = current_org_id() OR is_platform_admin()
--
-- and `current_org_id()` is SERVER-DERIVED: it reads
-- `users.current_organization_id` for `auth.uid()` and requires an ACTIVE,
-- unexpired membership row. A caller cannot set it, there is no JWT claim
-- involved, and `anon` holds no grant on the view at all.
--
-- `security_invoker = true` was EVALUATED, not assumed, on a disposable
-- PostgreSQL 17 cluster (scripts/sql/isolated/00-harness.sql +
-- scripts/sql/org-members-view/10-org-members-view-objects.sql, flipped by
-- 20-security-invoker-probe.sql). Measured 2026-11-29 against
-- supabase/tests/organization-members-view-tenant-isolation.sql:
--
--   definer (shipped)        0 failures / 22 passes
--   security_invoker = true  7 failures / 15 passes
--
-- Every tenant-isolation assertion passed in BOTH postures. What the flip
-- broke was the feature, because the base tables' SELECT policies are strictly
-- narrower than this view's predicate:
--
--   * `organization_memberships`'s same-org policy carries
--     `AND status = 'active'`, so the SUSPENDED membership row disappears --
--     the row that `suspended_at`, `suspended_by` and `suspension_reason`
--     exist to render. OrgPeopleTab, AdminConsolePage, OrganizationPage and
--     OpsClientDetailPage all read them. Measured: 4 rows -> 3, and
--     `suspension_reason` -> null.
--   * `user_profile_extended` has an own-row policy and a `coverage_admin`
--     policy and NO same-organization policy, so under caller rights a member
--     sees only their OWN profile row. Measured: a colleague's `sector_focus`
--     -> `[]` and `profile_title` falling back to the membership title.
--   * `user_profile_extended` has no platform-admin policy either, so the ops
--     console loses profile fields for everyone. Measured: `[]`.
--
-- So the honest choice is the one taken here: KEEP definer rights, keep the
-- explicit predicate, and make the predicate a tested invariant rather than an
-- unwatched line in a view nobody owned. The alternative -- flipping the option
-- and widening three base tables' RLS to compensate -- would move the same
-- authorization decision into three more places and widen real policies to fix
-- a lint. That is a worse trade, and CLAUDE.md forbids widening a policy to
-- make a query work.
--
-- THE REGRESSION TEST IS THE CONTROL. supabase/tests/organization-members-view-
-- tenant-isolation.sql proves same-org access, cross-org denial, anonymous
-- denial, no-membership, suspended and expired denial, and platform-admin
-- reach. Proven non-vacuous on 2026-11-29 by replacing the predicate with
-- `WHERE true` in the isolated cluster: 8 assertions flipped to failures,
-- including every cross-org denial. scripts/security-posture-guard.mjs carries
-- the exemption and REQUIRES that test to exist and be executable.
--
-- ROLLBACK: none is needed, because this applies no change. To undo the
-- comment alone: COMMENT ON VIEW public.organization_members_v IS NULL;
-- =============================================================================

-- The definition, verbatim from production. CREATE OR REPLACE VIEW keeps the
-- column list identical, which is required: five call sites select from it.
create or replace view public.organization_members_v as
 select om.id,
    om.user_id,
    om.organization_id,
    om.role_id,
    om.is_org_admin,
    om.title as membership_title,
    om.status,
    om.joined_at,
    om.created_at,
    om.suspended_at,
    om.suspended_by,
    om.suspension_reason,
    u.email as user_email,
    u.first_name as user_first_name,
    u.last_name as user_last_name,
    u.coverage_admin as user_coverage_admin,
    coalesce(nullif(trim(both from (coalesce(u.first_name, ''::text) || ' '::text) || coalesce(u.last_name, ''::text)), ''::text), split_part(u.email, '@'::text, 1), 'Unknown'::text) as user_full_name,
    up.user_type as profile_user_type,
    coalesce(up.title, om.title::character varying) as profile_title,
    coalesce(up.sector_focus, '[]'::jsonb) as sector_focus,
    coalesce(up.investment_style, '[]'::jsonb) as investment_style,
    coalesce(up.market_cap_focus, '[]'::jsonb) as market_cap_focus,
    coalesce(up.geography_focus, '[]'::jsonb) as geography_focus,
    coalesce(up.time_horizon, '[]'::jsonb) as time_horizon,
    coalesce(up.ops_departments, '[]'::jsonb) as ops_departments,
    coalesce(up.compliance_areas, '[]'::jsonb) as compliance_areas
   from organization_memberships om
     join users u on u.id = om.user_id
     left join user_profile_extended up on up.user_id = om.user_id
  where om.organization_id = current_org_id() or is_platform_admin();

-- DELIBERATELY ABSENT: `ALTER VIEW ... SET (security_invoker = true)`.
-- See the header. The option stays unset, and the comment below is what a
-- future reader (and scripts/security-posture-guard.mjs) finds instead of
-- silence.
--
-- The first sentence is the comment production already carried, kept verbatim
-- so applying this does not lose it. Everything after it is the posture.
comment on view public.organization_members_v is
  'Denormalized org membership view: membership + user + profile in a single '
  'query. Replaces the 3-query waterfall in the Organization tab People '
  'section. '
  'DEFINER RIGHTS BY DESIGN: security_invoker is deliberately unset, so this '
  'view bypasses RLS on organization_memberships, users and '
  'user_profile_extended, and its own WHERE clause '
  '(organization_id = current_org_id() OR is_platform_admin()) is the ONLY '
  'tenant control. current_org_id() is server-derived from auth.uid() plus an '
  'active unexpired membership, never from a JWT claim. '
  'security_invoker = true was measured on 2026-11-29 and is INCOMPATIBLE: it '
  'keeps every isolation property and breaks the feature (the suspended '
  'membership row vanishes because the base policy requires status = active, '
  'and colleague profile fields blank out because user_profile_extended has no '
  'same-org or platform-admin SELECT policy). Do not remove or widen the WHERE '
  'clause. It is pinned by '
  'supabase/tests/organization-members-view-tenant-isolation.sql and by the '
  'view exemption in docs/security/security-posture-exemptions.json.';

-- Grants, re-asserted to match the measured posture. anon must never hold
-- SELECT here: the view carries member email addresses.
revoke all on public.organization_members_v from anon;
grant select on public.organization_members_v to authenticated;
