import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { requirePublishableKey } from "../_shared/publishable-key.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    // Verify user is authenticated
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: 'Missing authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      requirePublishableKey((n) => Deno.env.get(n)),
      { global: { headers: { Authorization: authHeader } } }
    );

    const { data: { user }, error: userError } = await supabaseClient.auth.getUser();
    if (userError || !user) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { provider } = await req.json();

    if (!provider || !['google', 'microsoft', 'apple'].includes(provider)) {
      return new Response(
        JSON.stringify({ error: 'Invalid provider' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Answered before a state row is written, because `apple` is not a
    // provider this flow supports and the states table constrains `provider`
    // to the two that are. Without this the request would fail as a 500 on a
    // constraint violation instead of saying what it says now.
    if (provider === 'apple') {
      return new Response(
        JSON.stringify({ error: 'Apple Calendar integration coming soon' }),
        { status: 501, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let authUrl = '';

    // ── The state parameter ──────────────────────────────────────────────
    //
    // This used to be:
    //
    //   const state = btoa(JSON.stringify({ userId: user.id, provider }));
    //
    // base64 is not a signature. The callback runs at verify_jwt false and
    // trusted that `userId` to decide whose calendar tokens to write under
    // service_role, so anybody could name any user id in a crafted consent
    // URL. See supabase/migrations/20261210120000_calendar_oauth_state.sql
    // for the write-up of both attack directions.
    //
    // Now the state is an opaque random id naming a row that THIS request
    // writes, as the signed-in caller, under an RLS policy whose WITH CHECK
    // is `user_id = auth.uid()`. The URL carries no claims at all, so there
    // is nothing for an attacker to forge and nothing to strip.
    //
    // The id is generated here rather than read back from the database on
    // purpose: the table has no SELECT policy, so a returning representation
    // would be refused -- and the absence of that policy is what stops a
    // pending state from being readable. It also keeps this function free of
    // any service_role client, which
    // src/lib/security/__tests__/edge-publishable-key.test.ts asserts.
    const state = crypto.randomUUID();
    const { error: stateError } = await supabaseClient
      .from('calendar_oauth_states')
      .insert({ id: state, user_id: user.id, provider });

    if (stateError) {
      // Fail closed. With no persisted state there is nothing for the
      // callback to verify against, and handing out a consent URL whose
      // state cannot be checked is the defect this change removes.
      console.error('Failed to record OAuth state:', stateError);
      return new Response(
        JSON.stringify({ error: 'Could not start authorization. Please try again.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const redirectUri = `${Deno.env.get('SUPABASE_URL')}/functions/v1/calendar-oauth-callback`;

    if (provider === 'google') {
      const clientId = Deno.env.get('GOOGLE_CLIENT_ID');
      if (!clientId) {
        return new Response(
          JSON.stringify({ error: 'Google Calendar not configured. Please add GOOGLE_CLIENT_ID to your environment.' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const scopes = [
        'https://www.googleapis.com/auth/calendar.readonly',
        'https://www.googleapis.com/auth/calendar.events',
        'https://www.googleapis.com/auth/userinfo.email'
      ].join(' ');

      authUrl = `https://accounts.google.com/o/oauth2/v2/auth?` +
        `client_id=${clientId}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}` +
        `&response_type=code` +
        `&scope=${encodeURIComponent(scopes)}` +
        `&access_type=offline` +
        `&prompt=consent` +
        `&state=${state}`;

    } else if (provider === 'microsoft') {
      const clientId = Deno.env.get('MICROSOFT_CLIENT_ID');
      if (!clientId) {
        return new Response(
          JSON.stringify({ error: 'Microsoft Calendar not configured. Please add MICROSOFT_CLIENT_ID to your environment.' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const scopes = [
        'openid',
        'email',
        'offline_access',
        'Calendars.ReadWrite'
      ].join(' ');

      authUrl = `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?` +
        `client_id=${clientId}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}` +
        `&response_type=code` +
        `&scope=${encodeURIComponent(scopes)}` +
        `&state=${state}`;

    }
    // No `apple` branch here any more: it is answered above, before a state
    // row exists. Nothing else can reach this point -- the provider has
    // already been checked against the allowlist and stored under a CHECK
    // constraint -- so authUrl is always set.

    return new Response(
      JSON.stringify({ authUrl }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('OAuth start error:', error);
    return new Response(
      JSON.stringify({ error: 'Internal server error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
