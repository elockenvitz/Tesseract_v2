-- ===========================================================================
-- READ-ONLY. Emits ONE line describing the `public` schema's shape and its
-- security posture, so two databases can be compared by string equality.
--
-- Run against each project with:  psql -X -A -t -q -f verify-parity.sql
--
-- Every field is a property the release candidate depends on, not a round
-- number chosen to look thorough:
--
--   tables/columns/policies/functions/indexes/triggers/types  structure
--   fingerprint       md5 over every table's column list, types and
--                     nullability -- the field that actually proves parity.
--                     The counts can match while a column moved; this cannot.
--   policyprint       md5 over every policy's table, name, command, roles
--                     and predicates. Two databases with the same policy
--                     COUNT can have entirely different tenant rules, which
--                     is exactly how staging drifted in the first place.
--   unconditional     policies that are USING (true) or WITH CHECK (true).
--                     Production had 22, staging had 101.
--   anon_definer      SECURITY DEFINER functions the anon role can EXECUTE.
--                     Production had 118, staging had 248.
--   rls_off           tables in public with RLS disabled. Must be 0.
--   nopolicy          tables with RLS on and no policy at all.
--   defacl_anon_fn    default-privilege entries granting anon EXECUTE on
--                     FUTURE functions in public. Reported because it is the
--                     reason new functions arrive anon-callable, and because
--                     dropping the schema would silently remove it.
--   net_callers       functions calling net.http_get/post. Must be 0: it is
--                     the only way the database itself could reach outside.
--   fdw_servers       foreign servers. Must be 0.
--   custom_role       is `tesseract_audience_writer` present. Must be 1 after
--                     the restore, or two public functions have no owner.
--   auth_triggers     custom triggers on auth.users. Must be 2.
--   buckets /
--   public_buckets /
--   storage_policies  storage parity. public_buckets must be 0 on BOTH.
--   ledger_table      whether supabase_migrations.schema_migrations exists.
--                     NOT expected to match before step 7; printed so the
--                     difference is visible rather than discovered later.
--
-- Fields expected to DIFFER after a correct restore: ledger_table (until
-- step 7 creates it). Everything else must be identical, and step 6 fails if
-- it is not.
-- ===========================================================================

with
fp as (
  select md5(string_agg(t, '|' order by t)) as v
  from (
    select table_name || ':' || md5(string_agg(
             column_name || ' ' || data_type || ' ' || is_nullable,
             '|' order by column_name)) as t
    from information_schema.columns
    where table_schema = 'public'
    group by table_name
  ) x
),
pp as (
  select md5(string_agg(t, '|' order by t)) as v
  from (
    select tablename || '/' || policyname || '/' || cmd || '/' ||
           coalesce(array_to_string(roles, '+'), '') || '/' ||
           coalesce(qual, '') || '/' || coalesce(with_check, '') as t
    from pg_policies where schemaname = 'public'
  ) y
)
select concat_ws('|',
  'tables='    || (select count(*) from information_schema.tables
                     where table_schema='public' and table_type='BASE TABLE'),
  'columns='   || (select count(*) from information_schema.columns
                     where table_schema='public'),
  'policies='  || (select count(*) from pg_policies where schemaname='public'),
  'functions=' || (select count(*) from pg_proc p
                     join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public'),
  'indexes='   || (select count(*) from pg_indexes where schemaname='public'),
  'triggers='  || (select count(*) from pg_trigger t
                     join pg_class c on c.oid=t.tgrelid
                     join pg_namespace n on n.oid=c.relnamespace
                     where n.nspname='public' and not t.tgisinternal),
  'types='     || (select count(*) from pg_type t
                     join pg_namespace n on n.oid=t.typnamespace
                     where n.nspname='public' and t.typtype in ('e','d','c','r')
                       and t.typrelid = 0),
  'fingerprint='   || (select v from fp),
  'policyprint='   || (select v from pp),
  'unconditional=' || (select count(*) from pg_policies where schemaname='public'
                         and (coalesce(qual,'')='true' or coalesce(with_check,'')='true')),
  'anon_definer='  || (select count(*) from pg_proc p
                         join pg_namespace n on n.oid=p.pronamespace
                         where n.nspname='public' and p.prokind='f' and p.prosecdef
                           and has_function_privilege('anon', p.oid, 'EXECUTE')),
  'rls_off='       || (select count(*) from pg_class c
                         join pg_namespace n on n.oid=c.relnamespace
                         where n.nspname='public' and c.relkind='r'
                           and not c.relrowsecurity),
  'nopolicy='      || (select count(*) from pg_class c
                         join pg_namespace n on n.oid=c.relnamespace
                         where n.nspname='public' and c.relkind='r' and c.relrowsecurity
                           and not exists (select 1 from pg_policies p
                                             where p.schemaname='public'
                                               and p.tablename=c.relname)),
  'defacl_anon_fn=' || (select count(*) from pg_default_acl d
                          join pg_namespace n on n.oid=d.defaclnamespace
                          where n.nspname='public' and d.defaclobjtype='f'
                            and d.defaclacl::text like '%anon=X%'),
  'net_callers='   || (select count(*) from pg_proc p
                         join pg_namespace n on n.oid=p.pronamespace
                         where n.nspname='public' and p.prokind='f'
                           and pg_get_functiondef(p.oid) ~* 'net\.http_(get|post)'),
  'fdw_servers='   || (select count(*) from pg_foreign_server),
  'custom_role='   || (select count(*) from pg_roles
                         where rolname='tesseract_audience_writer'),
  'auth_triggers=' || (select count(*) from pg_trigger t
                         join pg_class c on c.oid=t.tgrelid
                         join pg_namespace n on n.oid=c.relnamespace
                         where n.nspname='auth' and c.relname='users'
                           and not t.tgisinternal),
  'buckets='       || (select count(*) from storage.buckets),
  'public_buckets=' || (select count(*) from storage.buckets where public),
  'storage_policies=' || (select count(*) from pg_policies where schemaname='storage'),
  'ledger_table='  || (select count(*) from information_schema.tables
                         where table_schema='supabase_migrations'
                           and table_name='schema_migrations')
) as parity;
