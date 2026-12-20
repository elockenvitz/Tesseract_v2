-- Exact inverse of 20261220210000_anon_access_containment.sql.
--
-- Derived from the ACLs captured on production BEFORE containment, not
-- reconstructed afterwards. It restores precisely what was there and NOTHING
-- BROADER -- in particular it does NOT hand `team_access_requests` SELECT back
-- to anon, because anon never had it: that grant was already revoked on
-- 2026-12-14 and is not this change's to return.
--
-- The four helpers each carried BOTH a PUBLIC grant (`=X`) and an explicit
-- `anon=X`. Restoring only PUBLIC would leave the ACL subtly different from the
-- capture, so both are restored.
--
-- This file exists to make the containment reversible, not because reversing it
-- is expected. Running it re-opens an anonymous write surface on
-- team_access_requests.

BEGIN;

-- Tables: anon held `arwd` on the three asset-list tables, `awd` on the fourth.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_lists               TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_list_items          TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_list_collaborations TO anon;
GRANT        INSERT, UPDATE, DELETE ON TABLE public.team_access_requests       TO anon;

-- Helpers: PUBLIC and anon both.
GRANT EXECUTE ON FUNCTION public.user_is_active_member_of_org(uuid, uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.users_share_active_org(uuid, uuid)       TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_member_of_org(uuid)            TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_org_gate(uuid, uuid)                TO PUBLIC, anon;

DO $$
BEGIN
  IF NOT has_table_privilege('anon', 'public.asset_lists', 'SELECT') THEN
    RAISE EXCEPTION 'recovery did not restore anon SELECT on asset_lists';
  END IF;
  IF NOT has_table_privilege('anon', 'public.team_access_requests', 'INSERT') THEN
    RAISE EXCEPTION 'recovery did not restore anon INSERT on team_access_requests';
  END IF;
  -- And it must NOT have over-restored.
  IF has_table_privilege('anon', 'public.team_access_requests', 'SELECT') THEN
    RAISE EXCEPTION 'recovery granted anon SELECT on team_access_requests, which it never had';
  END IF;
  RAISE NOTICE 'Containment reversed to the captured pre-containment ACLs.';
END
$$;

COMMIT;
