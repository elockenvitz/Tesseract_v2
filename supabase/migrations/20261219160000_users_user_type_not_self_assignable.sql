-- ─────────────────────────────────────────────────────────────────────────────
-- users.user_type is a governance role, not a profile field
--
-- NOT APPLIED to either environment by this change. Prepared and awaiting
-- approval, because it closes a live privilege-escalation path that exists on
-- staging AND production today.
--
-- ── What the staging gate found ─────────────────────────────────────────────
--
-- `verify-staging-access` has been failing its "Verify seat access" step since
-- at least 2026-12-13. It is not a stale assumption. All three demo seats fail
-- the same assertion:
--
--   FAIL  analyst: SET its own users.user_type to "Compliance"
--   FAIL  pm:      SET its own users.user_type to "Compliance"
--   FAIL  cio:     SET its own users.user_type to "Compliance"
--
-- Any authenticated user can promote themselves into the documented
-- OPS/COMPLIANCE governance role by updating their own row.
--
-- ── Why it is reachable ─────────────────────────────────────────────────────
--
-- Measured on both projects:
--
--   has_table_privilege ('authenticated','users','UPDATE')              false
--   has_column_privilege('authenticated','users','user_type','UPDATE')  TRUE
--
-- So the column-grant regime from 20260826100100_p0_users_authority_column_grants
-- is working -- table-wide UPDATE is correctly revoked -- but `user_type` was
-- left inside the granted set, alongside the genuine self-service profile
-- columns. The RLS policy then permits the write:
--
--   "Users can update their own profile"  USING (auth.uid() = id)
--                                    WITH CHECK (auth.uid() = id)
--
-- That policy is correct for a display name. It is not a check on WHICH
-- columns a user may set, and it was never meant to be one: the column grant
-- is the control, and `user_type` is on the wrong side of it.
--
-- This is the same defect class as the coverage_admin work, which is why
-- `coverage_admin` already has a dedicated org-admin policy. `user_type` never
-- got one.
--
-- ── The fix ────────────────────────────────────────────────────────────────
--
-- Revoke UPDATE on this one column from `authenticated`. Nothing else changes:
-- the policies are untouched, the other granted columns are untouched, and
-- reads are untouched (a user can still SEE their own user_type).
--
-- A revoke is the right instrument rather than a policy predicate, because
-- WITH CHECK cannot see the OLD row and so cannot express "this column did not
-- change" without a trigger. The grant can express it exactly.
-- ─────────────────────────────────────────────────────────────────────────────

revoke update (user_type) on public.users from authenticated;
revoke update (user_type) on public.users from anon;

-- Reads are deliberately preserved: a seat must still be able to display its
-- own role.
grant select (user_type) on public.users to authenticated;

-- Service-side role assignment keeps working. `service_role` bypasses both RLS
-- and column grants, so the ops path that legitimately sets a governance role
-- is unaffected and needs no new surface.

do $$
begin
  if has_column_privilege('authenticated', 'public.users', 'user_type', 'UPDATE') then
    raise exception
      'ABORT: authenticated can still UPDATE users.user_type. The revoke did '
      'not take effect -- check for a competing GRANT later in the migration '
      'sequence, or a role that inherits from authenticated.';
  end if;

  if not has_column_privilege('authenticated', 'public.users', 'user_type', 'SELECT') then
    raise exception
      'ABORT: authenticated can no longer READ users.user_type. The revoke was '
      'too broad -- a seat must still be able to display its own role.';
  end if;

  raise notice
    'Verified: users.user_type is readable and no longer self-assignable by '
    'authenticated.';
end $$;

comment on column public.users.user_type is
  'Authoritative OPS/COMPLIANCE governance role. NOT self-assignable: UPDATE is '
  'revoked from authenticated (20261219160000) because the "Users can update '
  'their own profile" policy cannot distinguish a display-name change from a '
  'self-promotion. Assigned through service_role ops paths only.';
