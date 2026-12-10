import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const error = url.searchParams.get('error');

  // Get the app URL for redirecting back
  const appUrl = Deno.env.get('APP_URL') || 'http://localhost:5173';

  // Error from OAuth provider
  if (error) {
    return new Response(
      `<html><body><script>window.opener.postMessage({ type: 'calendar-oauth-error', error: '${error}' }, '*'); window.close();</script></body></html>`,
      { headers: { 'Content-Type': 'text/html' } }
    );
  }

  if (!code || !state) {
    return new Response(
      `<html><body><script>window.opener.postMessage({ type: 'calendar-oauth-error', error: 'Missing code or state' }, '*'); window.close();</script></body></html>`,
      { headers: { 'Content-Type': 'text/html' } }
    );
  }

  try {
    // Decode state
    const { userId, provider } = JSON.parse(atob(state));

    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    const redirectUri = `${Deno.env.get('SUPABASE_URL')}/functions/v1/calendar-oauth-callback`;
    let tokens: { access_token: string; refresh_token?: string; expires_in?: number } | null = null;
    let userEmail: string | null = null;
    let accountId: string | null = null;

    if (provider === 'google') {
      // Exchange code for tokens
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: Deno.env.get('GOOGLE_CLIENT_ID') || '',
          client_secret: Deno.env.get('GOOGLE_CLIENT_SECRET') || '',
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

      tokens = await tokenResponse.json();

      // Get user email
      const userInfoResponse = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      const userInfo = await userInfoResponse.json();
      userEmail = userInfo.email;
      accountId = userInfo.id;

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
          client_id: Deno.env.get('MICROSOFT_CLIENT_ID') || '',
          client_secret: Deno.env.get('MICROSOFT_CLIENT_SECRET') || '',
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

      tokens = await tokenResponse.json();

      // Get user info
      const userInfoResponse = await fetch('https://graph.microsoft.com/v1.0/me', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      const userInfo = await userInfoResponse.json();
      userEmail = userInfo.mail || userInfo.userPrincipalName;
      accountId = userInfo.id;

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
    }

    // Success - close popup and notify parent
    return new Response(
      `<html><body><script>window.opener.postMessage({ type: 'calendar-oauth-success' }, '*'); window.close();</script></body></html>`,
      { headers: { 'Content-Type': 'text/html' } }
    );

  } catch (error) {
    console.error('OAuth callback error:', error);
    return new Response(
      `<html><body><script>window.opener.postMessage({ type: 'calendar-oauth-error', error: 'Failed to complete authorization' }, '*'); window.close();</script></body></html>`,
      { headers: { 'Content-Type': 'text/html' } }
    );
  }
});
