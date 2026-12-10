import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

import { parseOAuthTokens } from "./tokens.ts";

/**
 * The popup's reply to the app, as HTML.
 *
 * ── Why this is a function and not a template string ─────────────────────
 *
 * The deployed version built this inline and interpolated the OAuth `error`
 * query parameter straight into the <script> block:
 *
 *   `...postMessage({ type: 'calendar-oauth-error', error: '${error}' }...`
 *
 * This endpoint runs with verify_jwt false, and that branch is reached
 * BEFORE any authentication, any database lookup and any secret -- the
 * `error` parameter is read and reflected within the first dozen lines. So
 * anybody could execute script on the project's own Supabase origin with a
 * crafted link:
 *
 *   /calendar-oauth-callback?error='%3B<payload>//
 *
 * A reflected XSS, live and unauthenticated, since 2026-01-24. It was
 * invisible because the function was deployed with no source in the
 * repository.
 *
 * What it is worth to an attacker is narrower than "XSS" sounds, and worth
 * stating accurately rather than inflating: the origin is the project's
 * supabase.co subdomain, not the app's own domain, so it cannot read the
 * app's session -- Supabase keeps those under the app origin. What it CAN do
 * is run script on a domain the user has reason to trust, and reach
 * `window.opener`, which is the real application window because the app opens
 * this as a popup. Navigating the opener to a credential-phishing page is the
 * obvious use. That is a genuine attack, not a theoretical one.
 *
 * Two escapes, because one is not enough:
 *   JSON.stringify   produces a correctly quoted and escaped JS string
 *                    literal, closing the quote breakout.
 *   < for `<`   closes the `</script>` breakout, which JSON.stringify
 *                    does NOT handle: the HTML parser ends a script block at
 *                    a literal `</script>` even inside a JS string.
 *
 * `window.opener?` rather than `window.opener`: opened directly rather than
 * as a popup, the old code threw a TypeError and left a blank page instead
 * of closing.
 *
 * NOT changed: the `'*'` target origin. It is wider than it needs to be, but
 * the payload carries no secret -- a message type and an error code -- and
 * narrowing it to APP_URL would mean a misconfigured APP_URL silently breaks
 * the handshake instead of visibly failing. Recorded as a follow-up rather
 * than changed quietly here.
 */
function popupReply(payload: Record<string, string>) {
  const json = JSON.stringify(payload).replace(/</g, '\\u003c');
  return new Response(
    `<html><body><script>window.opener?.postMessage(${json}, '*'); window.close();</script></body></html>`,
    { headers: { 'Content-Type': 'text/html' } },
  );
}

/**
 * An OAuth error code, or a generic stand-in when it is not one.
 *
 * Belt and braces over the escaping above. Google sends codes like
 * `access_denied`; anything outside that shape is not a provider error, so
 * reflecting it serves nobody.
 */
function safeOauthError(raw: string | null) {
  if (!raw) return 'unknown_error';
  return /^[A-Za-z0-9_.-]{1,64}$/.test(raw) ? raw : 'invalid_error_code';
}

/** Canonical lowercase uuid. Nothing else is worth a database round trip. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;


Deno.serve(async (req) => {
  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const error = url.searchParams.get('error');

  // Error from OAuth provider
  if (error) {
    return popupReply({ type: 'calendar-oauth-error', error: safeOauthError(error) });
  }

  if (!code || !state) {
    return popupReply({ type: 'calendar-oauth-error', error: 'Missing code or state' });
  }

  if (!UUID.test(state)) {
    return popupReply({ type: 'calendar-oauth-error', error: 'invalid_state' });
  }

  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!serviceRoleKey) {
    // Fail closed rather than build a client with an empty key and discover
    // it at the first write.
    console.error('SUPABASE_SERVICE_ROLE_KEY is not configured');
    return popupReply({ type: 'calendar-oauth-error', error: 'server_misconfigured' });
  }

  try {
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      serviceRoleKey
    );

    // ── Whose flow is this? ──────────────────────────────────────────────
    //
    // It used to be whoever the URL said:
    //
    //   const { userId, provider } = JSON.parse(atob(state));
    //
    // which this endpoint then trusted to pick the row it wrote under
    // service_role, at verify_jwt false, with no caller authorization. See
    // supabase/migrations/20261210120000_calendar_oauth_state.sql.
    //
    // Now the URL carries only an opaque id. The answer comes from a row
    // written by an authenticated browser under an RLS policy that forces
    // `user_id = auth.uid()`, and the same statement that reads it marks it
    // consumed, so it works exactly once and only inside its expiry window.
    // Zero rows back means unknown, expired or replayed -- all three are the
    // same refusal, deliberately, because telling them apart tells an
    // attacker which ids exist.
    //
    // This is the first and only privileged call made before the state is
    // established. The RPC is granted to service_role alone and can touch no
    // other table, so a request that fails here causes no database or Auth
    // side effect whatsoever.
    const { data: claimed, error: claimError } = await supabaseClient
      .rpc('consume_calendar_oauth_state', { p_state: state });

    if (claimError) {
      console.error('Failed to claim OAuth state:', claimError);
      return popupReply({ type: 'calendar-oauth-error', error: 'invalid_state' });
    }

    const claim = Array.isArray(claimed) ? claimed[0] : claimed;
    if (!claim?.state_user_id || !claim?.state_provider) {
      return popupReply({ type: 'calendar-oauth-error', error: 'invalid_state' });
    }

    const userId: string = claim.state_user_id;
    const provider: string = claim.state_provider;

    const redirectUri = `${Deno.env.get('SUPABASE_URL')}/functions/v1/calendar-oauth-callback`;

    // `tokens`, `userEmail` and `accountId` used to be declared here, outside
    // the provider branches, as `let ... | null`. Nothing after the branches
    // reads them -- each branch writes its own connection row and the function
    // then returns -- so the only thing the wider scope bought was twelve
    // null-possibility diagnostics. They are block-local below.

    // Fail closed on missing OAuth client credentials. `|| ''` used to send
    // empty strings to the provider, which answers with an opaque 400 that
    // reads as a user error; "not configured" is a server fault and should
    // say so in the log.
    const clientId = Deno.env.get(
      provider === 'google' ? 'GOOGLE_CLIENT_ID' : 'MICROSOFT_CLIENT_ID',
    );
    const clientSecret = Deno.env.get(
      provider === 'google' ? 'GOOGLE_CLIENT_SECRET' : 'MICROSOFT_CLIENT_SECRET',
    );
    if (!clientId || !clientSecret) {
      console.error(`OAuth client credentials are not configured for ${provider}`);
      return popupReply({ type: 'calendar-oauth-error', error: 'server_misconfigured' });
    }

    if (provider === 'google') {
      // Exchange code for tokens
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        }),
      });

      if (!tokenResponse.ok) {
        const errorText = await tokenResponse.text();
        console.error('Google token exchange failed:', errorText);
        throw new Error('Failed to exchange code for tokens');
      }

      const tokens = parseOAuthTokens(await tokenResponse.json());
      if (!tokens) {
        // A 200 with an unusable body. Refusing here is the difference between
        // "connect failed, try again" and a stored connection holding an
        // undefined access token that can never sync.
        console.error('Google token exchange returned 200 with no usable access_token');
        return popupReply({ type: 'calendar-oauth-error', error: 'token_exchange_failed' });
      }

      // Get user email
      const userInfoResponse = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      const userInfo = await userInfoResponse.json();
      const userEmail: string | null = userInfo?.email ?? null;
      const accountId: string | null = userInfo?.id ?? null;

      // Get calendars list
      const calendarsResponse = await fetch('https://www.googleapis.com/calendar/v3/users/me/calendarList', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      const calendarsData = await calendarsResponse.json();

      // Save connection and calendars
      const { data: connection, error: connError } = await supabaseClient
        .from('calendar_connections')
        .upsert({
          user_id: userId,
          provider: 'google',
          provider_account_id: accountId,
          provider_email: userEmail,
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token,
          token_expires_at: tokens.expires_in
            ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
            : null,
          scopes: ['calendar.readonly', 'calendar.events', 'userinfo.email'],
          is_active: true,
          updated_at: new Date().toISOString(),
        }, {
          onConflict: 'user_id,provider,provider_account_id',
        })
        .select()
        .single();

      if (connError) {
        console.error('Failed to save connection:', connError);
        throw new Error('Failed to save connection');
      }

      // Save calendars
      if (calendarsData.items) {
        const calendars = calendarsData.items.map((cal: any) => ({
          connection_id: connection.id,
          external_calendar_id: cal.id,
          calendar_name: cal.summary || cal.id,
          calendar_color: cal.backgroundColor,
          is_primary: cal.primary || false,
          sync_enabled: cal.primary || false, // Only auto-enable primary
        }));

        await supabaseClient
          .from('connected_calendars')
          .upsert(calendars, {
            onConflict: 'connection_id,external_calendar_id',
          });
      }

    } else if (provider === 'microsoft') {
      // Exchange code for tokens
      const tokenResponse = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        }),
      });

      if (!tokenResponse.ok) {
        const errorText = await tokenResponse.text();
        console.error('Microsoft token exchange failed:', errorText);
        throw new Error('Failed to exchange code for tokens');
      }

      const tokens = parseOAuthTokens(await tokenResponse.json());
      if (!tokens) {
        console.error('Microsoft token exchange returned 200 with no usable access_token');
        return popupReply({ type: 'calendar-oauth-error', error: 'token_exchange_failed' });
      }

      // Get user info
      const userInfoResponse = await fetch('https://graph.microsoft.com/v1.0/me', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      const userInfo = await userInfoResponse.json();
      const userEmail: string | null = userInfo?.mail ?? userInfo?.userPrincipalName ?? null;
      const accountId: string | null = userInfo?.id ?? null;

      // Get calendars
      const calendarsResponse = await fetch('https://graph.microsoft.com/v1.0/me/calendars', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      const calendarsData = await calendarsResponse.json();

      // Save connection
      const { data: connection, error: connError } = await supabaseClient
        .from('calendar_connections')
        .upsert({
          user_id: userId,
          provider: 'microsoft',
          provider_account_id: accountId,
          provider_email: userEmail,
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token,
          token_expires_at: tokens.expires_in
            ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
            : null,
          scopes: ['Calendars.ReadWrite'],
          is_active: true,
          updated_at: new Date().toISOString(),
        }, {
          onConflict: 'user_id,provider,provider_account_id',
        })
        .select()
        .single();

      if (connError) {
        console.error('Failed to save connection:', connError);
        throw new Error('Failed to save connection');
      }

      // Save calendars
      if (calendarsData.value) {
        const calendars = calendarsData.value.map((cal: any) => ({
          connection_id: connection.id,
          external_calendar_id: cal.id,
          calendar_name: cal.name,
          calendar_color: cal.color ? `#${cal.color.replace('preset', '')}` : null,
          is_primary: cal.isDefaultCalendar || false,
          sync_enabled: cal.isDefaultCalendar || false,
        }));

        await supabaseClient
          .from('connected_calendars')
          .upsert(calendars, {
            onConflict: 'connection_id,external_calendar_id',
          });
      }
    } else {
      // Unreachable: `provider` comes from a column constrained to
      // ('google','microsoft'). It is here so that a future provider added to
      // the constraint and not to this function reports a server fault rather
      // than returning success having written nothing.
      console.error(`Unhandled calendar provider: ${provider}`);
      return popupReply({ type: 'calendar-oauth-error', error: 'unsupported_provider' });
    }

    // Success - close popup and notify parent
    return popupReply({ type: 'calendar-oauth-success' });

  } catch (error) {
    console.error('OAuth callback error:', error);
    return popupReply({ type: 'calendar-oauth-error', error: 'Failed to complete authorization' });
  }
});
