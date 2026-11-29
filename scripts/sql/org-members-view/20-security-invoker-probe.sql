-- Flip organization_members_v to caller rights, so the suite can measure what
-- `security_invoker = true` would actually cost.
--
-- This is NOT a proposed migration. It is the experiment that decides whether
-- one should exist. Run it between two runs of
-- supabase/tests/organization-members-view-tenant-isolation.sql and diff the
-- grids: the tenant-isolation assertions stay green either way, and the
-- FUNCTIONAL assertions (same-org profile fields, the suspended-member row,
-- platform-admin reach) go red, because the base tables' SELECT policies do
-- not admit what the view's own predicate does.
--
-- 90-rollback.sql puts it back.

\set ON_ERROR_STOP on

alter view public.organization_members_v set (security_invoker = true);

select 'organization_members_v is now security_invoker = true' as status,
       (select option_value from pg_options_to_table(
          (select reloptions from pg_class where oid = 'public.organization_members_v'::regclass))
        where option_name = 'security_invoker') as measured;
