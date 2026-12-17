-- Fixture: the authorization surface behind the Ops "Invite a member"
-- control.
--
-- Everything below is copied from the live catalogue (pg_proc.prosrc,
-- information_schema.columns) on 2026-12-16, not written from memory. The
-- subject under test is `create_org_invite`'s authority check -- the claim
-- that a platform administrator may invite into ANY organization and that an
-- ordinary authenticated user may invite into NONE, including an
-- organization they are themselves an active member of.
--
-- The harness (00-harness.sql) already provides: the anon / authenticated /
-- service_role roles, schema auth, auth.uid() reading request.jwt.claims,
-- public.users mirrored from auth.users, organizations and
-- organization_memberships, and current_org_id(). This file adds only what
-- the invite path needs on top of that.

-- auth.users in the harness is `(id uuid)` only. create_org_invite resolves
-- identity through `lower(email)` and orders by `created_at`, and
-- accept_org_invite reads `email_confirmed_at`, so those columns have to
-- exist for the function body to be the real one.
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

CREATE TABLE IF NOT EXISTS public.platform_admins (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.organization_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  email text NOT NULL,
  invited_by uuid,
  status text NOT NULL DEFAULT 'pending',
  token uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  accepted_at timestamptz,
  accepted_by uuid,
  invited_is_org_admin boolean NOT NULL DEFAULT false,
  revoked_at timestamptz,
  revoked_by uuid,
  preassignments jsonb
);

CREATE TABLE IF NOT EXISTS public.organization_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid,
  actor_id uuid,
  action text,
  target_type text,
  target_id uuid,
  details jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.early_access_grandfathered_identities (
  user_id uuid PRIMARY KEY
);

-- The membership table in the harness may lack the columns the invite path
-- writes. Added idempotently rather than recreated, so the harness's own
-- policies and the other suites keep working.
ALTER TABLE public.organization_memberships
  ADD COLUMN IF NOT EXISTS is_org_admin boolean NOT NULL DEFAULT false;

-- Both create_org_invite and accept_org_invite write
-- `ON CONFLICT (organization_id, user_id)`, which Postgres rejects with
-- 42P10 unless a matching unique constraint exists. Production has one; the
-- harness's table did not. Caught by check 14 rather than assumed -- the
-- earlier checks never reached the conflict clause because their invitee had
-- no auth.users row yet, which is exactly the kind of gap a suite that only
-- tested denials would have shipped green.
CREATE UNIQUE INDEX IF NOT EXISTS organization_memberships_org_user_key
  ON public.organization_memberships (organization_id, user_id);

-- ── the authority helpers, verbatim from production ─────────────────────────

CREATE OR REPLACE FUNCTION public.is_platform_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1 FROM platform_admins WHERE user_id = auth.uid()
  );
$$;

-- Verbatim. The comment is production's own, and it is the subject of this
-- suite: authority is platform-controlled and organization admin status is
-- deliberately not consulted.
CREATE OR REPLACE FUNCTION public.can_invite_members() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  -- Early Access: invitation authority is platform-controlled. Organization
  -- admin status alone grants nothing here, by design.
  SELECT public.is_platform_admin();
$$;

-- ── create_org_invite, verbatim from production pg_proc.prosrc ──────────────

CREATE OR REPLACE FUNCTION public.create_org_invite(
  p_organization_id uuid,
  p_email text,
  p_is_org_admin boolean,
  p_preassignments jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
  v_caller_uid uuid := auth.uid();
  v_invite_id uuid;
  v_token uuid;
  v_email text := lower(btrim(p_email));
  v_existing_user_id uuid;
  v_existing_membership_id uuid;
BEGIN
  IF v_caller_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = 'P0001';
  END IF;

  -- Early Access: invitation authority is platform-controlled. Org admin
  -- status is deliberately not consulted.
  IF NOT public.can_invite_members() THEN
    RAISE EXCEPTION 'Not authorized: invitations are created by Tesseract platform administrators during Early Access'
      USING ERRCODE = 'P0042';
  END IF;

  IF v_email IS NULL OR v_email !~ '^[^@\s,]+@[^@\s,]+\.[^@\s,]+$' THEN
    RAISE EXCEPTION 'Invalid email address: "%"', p_email USING ERRCODE = 'P0023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM organizations WHERE id = p_organization_id) THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;

  -- Identity comes from auth.users — the address the person actually
  -- authenticates with — never from the client-writable profile row.
  SELECT id INTO v_existing_user_id
  FROM auth.users
  WHERE lower(email) = v_email
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_existing_user_id IS NOT NULL THEN
    SELECT id INTO v_existing_membership_id
    FROM organization_memberships
    WHERE organization_id = p_organization_id
      AND user_id = v_existing_user_id
      AND status = 'active';

    IF v_existing_membership_id IS NOT NULL THEN
      RAISE EXCEPTION 'User is already an active member of this organization'
        USING ERRCODE = 'P0020';
    END IF;
  END IF;

  INSERT INTO organization_invites (
    organization_id, email, invited_by, invited_is_org_admin, preassignments
  )
  VALUES (p_organization_id, v_email, v_caller_uid, p_is_org_admin, p_preassignments)
  RETURNING id, token INTO v_invite_id, v_token;

  IF v_existing_user_id IS NOT NULL THEN
    INSERT INTO organization_memberships (organization_id, user_id, status, is_org_admin)
    VALUES (p_organization_id, v_existing_user_id, 'invited', p_is_org_admin)
    ON CONFLICT (organization_id, user_id) DO UPDATE
      SET status = 'invited',
          is_org_admin = p_is_org_admin
      WHERE organization_memberships.status IN ('inactive');
  END IF;

  -- The token is the invitation secret; it stays out of the audit trail.
  INSERT INTO organization_audit_log
    (organization_id, actor_id, action, target_type, target_id, details)
  VALUES (
    p_organization_id, v_caller_uid, 'invite.created', 'invite', v_invite_id,
    jsonb_build_object(
      'email', v_email,
      'invited_is_org_admin', p_is_org_admin,
      'preassignments', p_preassignments
    )
  );

  RETURN jsonb_build_object(
    'invite_id', v_invite_id,
    'token', v_token,
    'email', v_email,
    'existing_user', v_existing_user_id IS NOT NULL
  );
END;
$fn$;

-- ── accept_org_invite's address check ───────────────────────────────────────
--
-- Only the identity half is reproduced, because that is what this suite
-- asserts the control change did not touch: the accepting caller's CONFIRMED
-- auth.users address must equal the invited address, and the address check
-- runs BEFORE the status checks so a stranger holding a leaked token learns
-- nothing about the invitation's state. The grant half is exercised by the
-- onboarding flow test, not here.
CREATE OR REPLACE FUNCTION public.accept_org_invite(p_token uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
  v_caller_uid uuid := auth.uid();
  v_caller_email text;
  v_caller_confirmed_at timestamptz;
  v_grandfathered boolean;
  v_invite RECORD;
BEGIN
  IF v_caller_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_invite FROM organization_invites WHERE token = p_token FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invite not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT lower(email), email_confirmed_at
    INTO v_caller_email, v_caller_confirmed_at
  FROM auth.users WHERE id = v_caller_uid;

  IF v_caller_email IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = 'P0001';
  END IF;

  IF v_caller_email IS DISTINCT FROM lower(v_invite.email) THEN
    RAISE EXCEPTION 'This invite was sent to a different email address'
      USING ERRCODE = 'P0022';
  END IF;

  IF v_invite.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invite has been revoked' USING ERRCODE = 'P0025';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM early_access_grandfathered_identities WHERE user_id = v_caller_uid
  ) INTO v_grandfathered;

  IF v_caller_confirmed_at IS NULL AND NOT v_grandfathered THEN
    RAISE EXCEPTION 'Confirm your email address before accepting this invitation'
      USING ERRCODE = 'P0026';
  END IF;

  UPDATE organization_invites
  SET status = 'accepted', accepted_at = now(), accepted_by = v_caller_uid
  WHERE id = v_invite.id;

  INSERT INTO organization_memberships (organization_id, user_id, status, is_org_admin)
  VALUES (v_invite.organization_id, v_caller_uid, 'active', v_invite.invited_is_org_admin)
  ON CONFLICT (organization_id, user_id) DO UPDATE
    SET status = 'active',
        is_org_admin = organization_memberships.is_org_admin OR v_invite.invited_is_org_admin
    WHERE organization_memberships.status IN ('invited', 'inactive', 'pending');

  RETURN jsonb_build_object(
    'organization_id', v_invite.organization_id,
    'status', 'accepted',
    'is_org_admin', v_invite.invited_is_org_admin
  );
END;
$fn$;

-- ── grants, as production has them ──────────────────────────────────────────
--
-- A SECURITY DEFINER function in Postgres is born EXECUTE-able by PUBLIC, so
-- the revoke is the control, not the grant.
REVOKE ALL ON FUNCTION public.create_org_invite(uuid, text, boolean, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accept_org_invite(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_org_invite(uuid, text, boolean, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accept_org_invite(uuid) TO authenticated;

-- The browser holds no write privilege on the invite table itself; every
-- write goes through the definer functions above.
REVOKE ALL ON TABLE public.organization_invites FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, organization_id, email, status, created_at, invited_is_org_admin)
  ON public.organization_invites TO authenticated;
