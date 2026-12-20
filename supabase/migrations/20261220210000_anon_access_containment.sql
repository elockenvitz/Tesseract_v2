-- Targeted anonymous-access containment.
--
-- Scope is EXACTLY what was approved on 2026-12-20 and nothing more: revoke the
-- anonymous role's reach into four tables and the four membership helpers their
-- policies call. No policy is rewritten, no function body changes, no
-- authenticated privilege is touched.
--
-- ── Why the order matters ─────────────────────────────────────────────────
--
-- Revoking EXECUTE on a policy-helper function from `anon` turns a silent
-- 0-row denial into `ERROR: permission denied for function`. That is a worse
-- failure mode to hit first, so the TABLE grant goes first: once anon cannot
-- reach the table at all, the helper is unreachable through that path and the
-- function revoke cannot produce a user-visible error.
--
-- ── What was captured before writing this ─────────────────────────────────
--
-- Exact ACLs read from production, read-only, on 2026-12-20:
--
--   asset_list_collaborations  anon=arwd
--   asset_list_items           anon=arwd
--   asset_lists                anon=arwd
--   team_access_requests       anon=awd    <- NOT arwd; SELECT was already
--                                             revoked on 2026-12-14 and is not
--                                             this change's to give back
--
--   is_active_member_of_org(uuid)                  =X | anon=X
--   list_org_gate(uuid, uuid)                      =X | anon=X
--   user_is_active_member_of_org(uuid, uuid)       =X | anon=X
--   users_share_active_org(uuid, uuid)             =X | anon=X
--
-- Every one of those four functions carries BOTH a PUBLIC grant (`=X`) and an
-- explicit `anon=X`, which is why each is revoked from `PUBLIC, anon` rather
-- than from anon alone. Revoking only anon would leave the PUBLIC grant, and
-- anon would still inherit EXECUTE through it.
--
-- Also checked, and all closed: no column-level grants to anon on any of the
-- four tables; anon inherits from no role; anon.rolbypassrls is false.
--
-- ── What this does NOT close, stated plainly ──────────────────────────────
--
-- `users_share_active_org` and `user_is_active_member_of_org` never reference
-- auth.uid(), and `authenticated` KEEPS EXECUTE because twelve live policies
-- need it. So after this runs, any signed-in user can still ask "do users X and
-- Y share an active organization?" for arbitrary UUIDs. One boolean, no write
-- path, UUIDs not enumerable through these functions -- low severity, but real.
-- Closing it needs different SQL against twelve working policies and is NOT in
-- this scope. See docs/security/anon-access-containment-2026-12-20.md.
--
-- Dependency found beyond the frontend call sites:
-- `asset_lists_block_org_reassignment`, a SECURITY DEFINER trigger function on
-- asset_lists that calls one of these helpers. It is unaffected: PostgreSQL
-- does not check the triggering user's EXECUTE privilege on a trigger function,
-- and as DEFINER its own call runs as the definer.

BEGIN;

-- ── 1. The tables ─────────────────────────────────────────────────────────
-- Revoked first, so the helpers below become unreachable through anon's
-- policy path before their EXECUTE is withdrawn.

REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_lists               FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_list_items          FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_list_collaborations FROM anon;
REVOKE INSERT, UPDATE, DELETE         ON TABLE public.team_access_requests      FROM anon;

-- `authenticated` is granted explicitly rather than left implicit, so that a
-- future REVOKE ... FROM PUBLIC on these tables cannot silently take the
-- legitimate path down with it.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_lists               TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_list_items          TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_list_collaborations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.team_access_requests      TO authenticated;

-- ── 2. The membership helpers ─────────────────────────────────────────────

REVOKE EXECUTE ON FUNCTION public.user_is_active_member_of_org(uuid, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.users_share_active_org(uuid, uuid)       FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_active_member_of_org(uuid)            FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.list_org_gate(uuid, uuid)                FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.user_is_active_member_of_org(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.users_share_active_org(uuid, uuid)       TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_active_member_of_org(uuid)            TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_org_gate(uuid, uuid)                TO authenticated, service_role;

-- ── 3. Verification, inside the same transaction ──────────────────────────
-- Asserted rather than described. If any of this is untrue the transaction
-- rolls back and nothing is contained halfway.

DO $$
DECLARE
  t text;
  f text;
BEGIN
  -- anon must hold NOTHING on the four tables.
  FOREACH t IN ARRAY ARRAY['asset_lists','asset_list_items',
                           'asset_list_collaborations','team_access_requests']
  LOOP
    IF has_table_privilege('anon', 'public.' || t, 'SELECT')
       OR has_table_privilege('anon', 'public.' || t, 'INSERT')
       OR has_table_privilege('anon', 'public.' || t, 'UPDATE')
       OR has_table_privilege('anon', 'public.' || t, 'DELETE') THEN
      RAISE EXCEPTION 'containment incomplete: anon still holds a privilege on %', t;
    END IF;

    -- And the legitimate path must survive. A containment that also locks out
    -- the signed-in user is a break, not a fix.
    IF NOT (has_table_privilege('authenticated', 'public.' || t, 'SELECT')
            AND has_table_privilege('authenticated', 'public.' || t, 'INSERT')) THEN
      RAISE EXCEPTION 'containment broke the authenticated path on %', t;
    END IF;
  END LOOP;

  -- anon must not be able to call any of the four helpers; authenticated must.
  FOREACH f IN ARRAY ARRAY['public.user_is_active_member_of_org(uuid, uuid)',
                           'public.users_share_active_org(uuid, uuid)',
                           'public.is_active_member_of_org(uuid)',
                           'public.list_org_gate(uuid, uuid)']
  LOOP
    -- to_regprocedure first: a wrong arity resolves to NULL and
    -- has_function_privilege would then be quietly false rather than failing.
    IF to_regprocedure(f) IS NULL THEN
      RAISE EXCEPTION 'containment names a function that does not exist: %', f;
    END IF;
    IF has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'containment incomplete: anon can still execute %', f;
    END IF;
    IF NOT has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'containment broke the authenticated path on %', f;
    END IF;
  END LOOP;

  RAISE NOTICE 'Anonymous-access containment applied: 4 tables and 4 helpers closed to anon, authenticated path verified intact.';
END
$$;

COMMIT;
