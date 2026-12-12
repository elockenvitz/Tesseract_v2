-- ===========================================================================
-- STAGING ONLY. Grants platform-administrator access to the one existing
-- staging auth account, and proves it took.
--
-- Run it in the STAGING project's SQL editor (pdajkwtrrjcqnjsyvyqt), which
-- connects as `postgres`.
--
-- ── Why it cannot be done from the application ──────────────────────────
--
-- public.platform_admins has RLS on and all four policies gated on
-- is_platform_admin(), which reads platform_admins itself:
--
--   platform_admins_select  SELECT  roles={authenticated}  USING (is_platform_admin())
--   platform_admins_insert  INSERT  roles={authenticated}  CHECK (is_platform_admin())
--   platform_admins_update  UPDATE  roles={authenticated}  USING (is_platform_admin())
--   platform_admins_delete  DELETE  roles={authenticated}  USING (is_platform_admin())
--
-- With zero rows, is_platform_admin() is false for everyone, so no
-- `authenticated` user can insert the first row. That is a bootstrap
-- deadlock by design: the first administrator has to be seeded by a role
-- that bypasses RLS. `postgres` has rolbypassrls = true, so the SQL editor
-- can do it and the application never can.
--
-- There is no recursion risk: is_platform_admin() is SECURITY DEFINER owned
-- by `postgres`, and platform_admins is owned by `postgres` with
-- relforcerowsecurity = false, so the policy's own subquery is not
-- re-filtered by the policy.
--
-- ── The staging guard ───────────────────────────────────────────────────
--
-- Measured 2026-12-12, read-only, on both projects:
--
--                                   staging    production
--   auth.users rows                 1          32
--   this account's uuid present     yes        no
--   platform_admins rows            0          3
--
-- The guard refuses on all three counts if this is pasted into the wrong
-- project, so it fails closed rather than granting platform admin on
-- production. It is one statement, so a failed check rolls the insert back.
--
-- ── What it does NOT change ─────────────────────────────────────────────
--
-- No policy, grant, role or function is touched. One row is inserted. The
-- account's table privileges and the table's RLS posture are already at
-- parity with production, verified: `authenticated` holds SELECT on both,
-- `anon` holds the table grant on both but matches no policy, so it reads
-- zero rows either way.
-- ===========================================================================

-- ── Statement 1: guard, grant, verify. Silence means it worked. ─────────
-- Any failure raises and rolls the insert back. A DO block is a single
-- statement, so this is atomic without BEGIN/COMMIT and behaves the same in
-- the Dashboard editor and in psql.
do $grant$
declare
  v_user     uuid := '9dfa436a-7032-42ee-b2cb-0645bf3362d1';
  v_email    text := 'elockenvitz@yahoo.com';
  n_users    integer;
  n_admins   integer;
  v_found    text;
  v_inserted boolean;
  v_is_admin boolean;
  n_visible  integer;
begin
  -- 1. Refuse unless this is staging.
  select count(*) into n_users  from auth.users;
  select count(*) into n_admins from public.platform_admins;
  select email    into v_found  from auth.users where id = v_user;

  if v_found is null then
    raise exception 'ABORT: no auth user % here. Production does not have this uuid, so this is not staging.', v_user;
  end if;
  if v_found <> v_email then
    raise exception 'ABORT: auth user % has email %, expected %. Wrong account or wrong project.', v_user, v_found, v_email;
  end if;
  if n_users <> 1 then
    raise exception 'ABORT: auth.users holds % row(s). Staging holds exactly 1; production holds 32. Stop and check which project this is.', n_users;
  end if;
  if n_admins > 1 then
    raise exception 'ABORT: platform_admins already holds % row(s). Staging held 0; production held 3. Stop.', n_admins;
  end if;
  raise notice 'staging confirmed: % is the only auth user, platform_admins holds % row(s)', v_email, n_admins;

  -- 2. Grant. Idempotent, so re-running this file is harmless.
  insert into public.platform_admins (user_id)
  values (v_user)
  on conflict (user_id) do nothing;

  v_inserted := found;
  if v_inserted then
    raise notice 'inserted platform_admins row for %', v_email;
  else
    raise notice 'platform_admins row for % was already there; nothing to do', v_email;
  end if;

  if not exists (select 1 from public.platform_admins where user_id = v_user) then
    raise exception 'ABORT: the row is absent after the insert. Nothing was granted.';
  end if;

  -- 3. Prove the EFFECTIVE access, not just the row. Impersonate the account
  --    the way a request does -- auth.uid() reads request.jwt.claims ->> 'sub'
  --    -- and call the real function every policy depends on. A row that
  --    exists while is_platform_admin() stays false would be a false success.
  perform set_config('request.jwt.claims',
                     json_build_object('sub', v_user::text, 'role', 'authenticated')::text,
                     true);
  execute 'set local role authenticated';

  select public.is_platform_admin() into v_is_admin;
  select count(*) into n_visible from public.platform_admins;

  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);

  if v_is_admin is not true then
    raise exception 'ABORT: the row exists but is_platform_admin() returned % for %. Every policy depends on that function, so admin access does NOT work.', coalesce(v_is_admin::text, 'null'), v_email;
  end if;
  if n_visible <> 1 then
    raise exception 'ABORT: is_platform_admin() is true but the account reads % row(s) through the SELECT policy, expected 1.', n_visible;
  end if;

  raise notice 'VERIFIED: is_platform_admin() = true for %, and the account reads % row(s) through its own RLS policy', v_email, n_visible;
end $grant$;

-- ── Statement 2: the end state, visible. Expect exactly one row. ────────
-- The Dashboard editor may not surface RAISE NOTICE, so this is the part you
-- read. One row, your account, total_admins = 1.
select pa.user_id,
       u.email,
       pa.created_at,
       (select count(*) from public.platform_admins) as total_admins,
       (select count(*) from auth.users)             as total_auth_users
from public.platform_admins pa
  join auth.users u on u.id = pa.user_id
order by pa.created_at;
