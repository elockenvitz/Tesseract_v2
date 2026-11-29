-- Undo 20-security-invoker-probe.sql: back to definer rights, which is
-- production's posture and the one the remediation keeps.

\set ON_ERROR_STOP on

alter view public.organization_members_v reset (security_invoker);

select 'organization_members_v security_invoker reset' as status,
       coalesce((select option_value from pg_options_to_table(
          (select reloptions from pg_class where oid = 'public.organization_members_v'::regclass))
        where option_name = 'security_invoker'), 'unset') as measured;
