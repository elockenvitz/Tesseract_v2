-- ===========================================================================
-- Server-side OAuth state for the calendar integration
-- ===========================================================================
--
-- WHAT WAS WRONG
--
-- `calendar-oauth-start` minted its state like this:
--
--     const state = btoa(JSON.stringify({ userId: user.id, provider }));
--
-- and `calendar-oauth-callback` -- which runs at verify_jwt false, with no
-- caller authorization of any kind -- decoded it and used the `userId` inside
-- it to decide whose row to write, under service_role:
--
--     const { userId, provider } = JSON.parse(atob(state));
--     ...
--     .from('calendar_connections').upsert({ user_id: userId, ... })
--
-- base64 is not a signature. Anyone could compute
-- `btoa('{"userId":"<any uuid>","provider":"google"}')`, append it to a
-- provider consent URL, and have the resulting calendar tokens written
-- against that user id. Two directions, both real:
--
--   * Attacker names their OWN id and phishes a victim into completing the
--     consent screen. The VICTIM's Google refresh token lands in the
--     ATTACKER's Tesseract account, which then has durable read/write access
--     to the victim's calendar. This is the serious one.
--   * Attacker names the VICTIM's id and completes consent with their own
--     Google account, planting a calendar the victim's app then syncs and
--     displays as their own.
--
-- This is the textbook OAuth login-CSRF, and an unguessable, server-held,
-- single-use `state` is the textbook defence. CSRF state is the one job the
-- parameter has, and the deployed implementation did not do it.
--
-- Exposure, stated honestly rather than inflated: `calendar_connections`
-- holds 0 rows, and this path additionally needs GOOGLE_CLIENT_SECRET /
-- MICROSOFT_CLIENT_SECRET configured as function secrets before a token
-- exchange can succeed at all. So this is POTENTIAL production exposure on a
-- deployed and reachable path, not a proven incident. (The reflected XSS in
-- the same function, fixed in #475, was different in kind: its branch returns
-- before any secret is read, so it needed no configuration whatsoever.)
--
-- ---------------------------------------------------------------------------
-- WHAT THIS DOES INSTEAD
-- ---------------------------------------------------------------------------
--
-- The state parameter becomes an opaque random uuid naming a row here. The
-- row -- not the URL -- holds who started the flow and which provider they
-- chose. The callback cannot be told whose tokens to write; it can only ask
-- which row a given uuid names, and that row was written by an authenticated
-- browser under RLS that forces `user_id = auth.uid()`.
--
-- Properties, each one enforced by the schema rather than by convention:
--
--   Unguessable      gen_random_uuid() / crypto.randomUUID(), 122 bits.
--   Bound to a user  `user_id` is written under an RLS policy whose WITH
--                    CHECK is `user_id = auth.uid()`. The browser cannot
--                    name somebody else even if it wants to.
--   Integrity        there is nothing to forge. The URL carries no claims,
--                    so no signature is needed and none can be stripped.
--   Expiry           `expires_at`, default 10 minutes, checked in SQL
--                    against the database clock, not a caller's clock.
--   Single use       `consumed_at` is set by the SAME statement that reads
--                    the row (UPDATE ... WHERE consumed_at IS NULL
--                    RETURNING), so two concurrent replays cannot both see
--                    an unconsumed row. A second use returns zero rows.
--   Provider pinned  the provider chosen at start is read back from the row.
--                    A tampered `provider` in the callback URL is ignored,
--                    and the CHECK constraint means the stored value is one
--                    of exactly two strings.
--
-- ---------------------------------------------------------------------------
-- TENANT POSTURE
-- ---------------------------------------------------------------------------
--
-- This is USER-owned, not org-owned, and that is deliberate: a calendar
-- connection belongs to a person, matching `calendar_connections.user_id`,
-- which has no organization_id either. CLAUDE.md's rule 5 asks for an
-- explicit stable owner, RLS on all four verbs, and a regression test; the
-- owner here is `user_id`, set at write time from `auth.uid()` and never
-- derived from a mutable session value.
--
-- RLS is ON. There is exactly ONE policy, for INSERT. That is not an
-- omission:
--
--   SELECT  no policy. A browser must never be able to read a pending
--           state, its own included -- the uuid is a bearer token for the
--           duration of the flow, and a readable table turns any SQL read
--           into a way to hijack somebody else's in-flight authorization.
--   UPDATE  no policy. Only the callback consumes, and it does so through
--           the function below.
--   DELETE  no policy. Nothing user-facing needs to delete one; they expire.
--
-- With RLS enabled and no policy for a verb, that verb is denied for every
-- non-bypassing role. `service_role` bypasses RLS, which is how the callback
-- reaches the row -- see the function's own authorization note below.
--
-- The INSERT policy is write-only from the client's point of view, so
-- `.insert()` must NOT be followed by `.select()` in the Edge Function: a
-- returning representation needs SELECT, and there is none. The id is
-- therefore generated in the function with crypto.randomUUID() and passed
-- in, which also keeps `calendar-oauth-start` free of any service_role
-- client (asserted by src/lib/security/__tests__/edge-publishable-key.test.ts).
--
-- ---------------------------------------------------------------------------
-- NOT APPLIED
-- ---------------------------------------------------------------------------
--
-- This migration is committed, not applied. Production DDL needs explicit
-- human approval for the statement, per docs/production-database-access.md,
-- and the corrected Edge Functions are held off the deploy allowlist until
-- the founder authorizes the calendar work as a whole. Until both happen the
-- deployed callback remains the old, unsigned-state build. That is recorded
-- in supabase/functions/deployed-inventory.json rather than implied here.
-- ===========================================================================

CREATE TABLE IF NOT EXISTS public.calendar_oauth_states (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider    text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  consumed_at timestamptz,
  CONSTRAINT calendar_oauth_states_provider_known
    CHECK (provider IN ('google', 'microsoft')),
  CONSTRAINT calendar_oauth_states_expiry_after_creation
    CHECK (expires_at > created_at)
);

COMMENT ON TABLE public.calendar_oauth_states IS
  'Single-use, expiring OAuth state for the calendar integration. The state '
  'parameter in the provider redirect is this row''s id and nothing else; '
  'who started the flow is read from here, never from the callback URL.';

-- Supports the opportunistic prune in consume_calendar_oauth_state().
CREATE INDEX IF NOT EXISTS calendar_oauth_states_expires_at_idx
  ON public.calendar_oauth_states (expires_at);

ALTER TABLE public.calendar_oauth_states ENABLE ROW LEVEL SECURITY;

-- Belt and braces against Supabase's default table grants: `anon` must have
-- nothing at all here, and `authenticated` gets INSERT only. RLS would stop
-- an anon read anyway; removing the privilege means there is no second thing
-- to get wrong.
-- Supabase's bootstrap grants ALL on every new table in `public` to anon,
-- authenticated AND service_role -- all eight privileges, including TRUNCATE,
-- and for BOTH creating roles. 20261109210001 fixed the `postgres` half of
-- those defaults but could not fix the `supabase_admin` half, so a new table
-- still cannot be assumed to arrive closed. These REVOKEs are therefore
-- load-bearing rather than tidy-minded, and they are spelled out one role at
-- a time so that reading this file tells you the end state.
--
-- service_role is revoked too, deliberately. The Edge Function's credential
-- gets NO direct access to this table: its only route is the single-use
-- consume function below, which cannot read a state without also spending it.
-- That is what makes "exactly once" a property of the schema rather than of
-- the function's control flow.
REVOKE ALL ON TABLE public.calendar_oauth_states FROM PUBLIC;
REVOKE ALL ON TABLE public.calendar_oauth_states FROM anon;
REVOKE ALL ON TABLE public.calendar_oauth_states FROM authenticated;
REVOKE ALL ON TABLE public.calendar_oauth_states FROM service_role;
GRANT INSERT ON TABLE public.calendar_oauth_states TO authenticated;

DROP POLICY IF EXISTS "Users start their own calendar oauth flow"
  ON public.calendar_oauth_states;
CREATE POLICY "Users start their own calendar oauth flow"
  ON public.calendar_oauth_states
  FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND consumed_at IS NULL
    AND expires_at <= now() + interval '15 minutes'
  );

-- ---------------------------------------------------------------------------
-- Consume a state exactly once
-- ---------------------------------------------------------------------------
--
-- AUTHORIZATION. The GRANT is the gate: EXECUTE is revoked from PUBLIC, anon
-- and authenticated, and granted only to service_role. A browser cannot call
-- it at all, so there is no caller to authorize and no client-supplied id to
-- validate beyond its own uuid shape. (Supabase's bootstrap grants EXECUTE on
-- new functions in `public` to anon as well -- these functions are born
-- anon-executable -- so the REVOKEs below are the thing that closes it, not a
-- formality.)
--
-- SECURITY DEFINER, and the reason matters. Nothing holds direct privilege on
-- the states table, service_role included, so an invoker-rights function
-- would have nothing to run with. Definer rights make this function the ONLY
-- door to the table, which is the point: a caller cannot read a state without
-- spending it, and cannot reach any other row or column by any other route.
-- The usual objection to SECURITY DEFINER -- that it lets an untrusted caller
-- borrow an owner's authority -- does not apply to a function no untrusted
-- role may execute, which is what the GRANT above establishes. search_path is
-- pinned so the body cannot be redirected by a caller's own setting.
--
-- CLAUDE.md asks that a privileged operation be authorized BEFORE a
-- service_role client is constructed. The callback is a top-level browser
-- redirect from Google or Microsoft and carries no user JWT, so there is no
-- caller identity to check -- the authority genuinely lives in this row, and
-- reaching it requires the privileged credential. The ordering rule is
-- honoured in substance instead: this is the FIRST thing the callback does
-- with service_role, it can touch no other table, and a request whose state
-- is missing, expired, already consumed or simply wrong gets zero rows back
-- and causes no further database or Auth side effect at all.
--
-- ATOMICITY. The read and the consume are one statement. `WHERE consumed_at
-- IS NULL` is evaluated under the UPDATE's row lock, so of two simultaneous
-- replays exactly one can return a row.
CREATE OR REPLACE FUNCTION public.consume_calendar_oauth_state(p_state uuid)
RETURNS TABLE (state_user_id uuid, state_provider text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  -- Opportunistic prune. Nothing schedules this table, and a row is useless
  -- a day after it expired. Cheap: the index above makes it a range scan.
  DELETE FROM public.calendar_oauth_states
   WHERE expires_at < now() - interval '1 day';

  UPDATE public.calendar_oauth_states
     SET consumed_at = now()
   WHERE id = p_state
     AND consumed_at IS NULL
     AND expires_at > now()
  RETURNING user_id, provider;
$$;

COMMENT ON FUNCTION public.consume_calendar_oauth_state(uuid) IS
  'Claims a pending calendar OAuth state exactly once and reports who started '
  'the flow. Returns zero rows if the state is unknown, expired or already '
  'used. service_role only; the GRANT is the authorization.';

REVOKE ALL ON FUNCTION public.consume_calendar_oauth_state(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_calendar_oauth_state(uuid) FROM anon;
REVOKE ALL ON FUNCTION public.consume_calendar_oauth_state(uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.consume_calendar_oauth_state(uuid) TO service_role;
