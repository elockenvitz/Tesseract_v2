import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import * as jose from "npm:jose@5";
import { authorizeOrgIdentity, type OrgIdentityReads } from "./authorize.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResponse(body: Record<string, any>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

/** Write an SSO audit entry to organization_audit_log (fire-and-forget). */
async function logSsoAudit(
  supabase: any,
  orgId: string,
  action: string,
  actorId: string | null,
  details: Record<string, any>
) {
  try {
    await supabase.from('organization_audit_log').insert({
      organization_id: orgId,
      actor_id: actorId,
      action,
      target_type: 'sso',
      target_id: null,
      details,
    });
  } catch (e) {
    console.error('Failed to write SSO audit log:', e);
  }
}

/**
 * The two database reads the org-identity decision needs, bound to the
 * service-role client. The decision itself lives in ./authorize.ts so it can
 * be driven by a test; this is only the wiring.
 *
 * Both are scoped to the organization whose provider signed the token and,
 * for membership, to the resolved user. Neither takes a value from a token
 * claim beyond the email domain, which authorize.ts compares in JavaScript
 * rather than in SQL for exactly that reason.
 */
function orgIdentityReads(supabase: any): OrgIdentityReads {
  return {
    activeMemberships: (orgId, userId) =>
      supabase
        .from('organization_memberships')
        .select('id')
        .eq('organization_id', orgId)
        .eq('user_id', userId)
        .eq('status', 'active')
        .limit(1),
    verifiedDomains: (orgId) =>
      supabase
        .from('organization_domains')
        .select('domain')
        .eq('organization_id', orgId)
        .eq('status', 'verified'),
  };
}

Deno.serve(async (req: Request) => {
  // CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, serviceRoleKey);
  let orgId: string | undefined;

  try {
    const body = await req.json();
    const { code, code_verifier, redirect_uri, org_id, nonce } = body;
    orgId = org_id;

    if (!code || !redirect_uri || !org_id) {
      return jsonResponse(
        { error: 'Missing required parameters: code, redirect_uri, org_id' },
        400
      );
    }

    // Audit: login flow started
    await logSsoAudit(supabase, org_id, 'sso.login_started', null, {
      has_nonce: !!nonce,
    });

    // ── 1. Get provider config (includes decrypted client_secret) ──
    const { data: config, error: configError } = await supabase.rpc(
      'sso_get_provider_config',
      { p_org_id: org_id }
    );
    if (configError || config?.error) {
      await logSsoAudit(supabase, org_id, 'sso.login_failed', null, {
        reason: 'provider_not_found',
        error: config?.error || configError?.message,
      });
      return jsonResponse(
        { error: config?.error || configError?.message || 'Provider not found' },
        404
      );
    }

    // ── 2. Fetch OIDC discovery document ──
    const discoveryRes = await fetch(config.discovery_url);
    if (!discoveryRes.ok) {
      await logSsoAudit(supabase, org_id, 'sso.login_failed', null, {
        reason: 'discovery_fetch_failed',
      });
      return jsonResponse({ error: 'Failed to fetch OIDC discovery document' }, 502);
    }
    const oidcConfig = await discoveryRes.json();
    const tokenEndpoint: string = oidcConfig.token_endpoint;
    const jwksUri: string = oidcConfig.jwks_uri;
    const issuer: string = oidcConfig.issuer;

    if (!tokenEndpoint || !jwksUri) {
      return jsonResponse(
        { error: 'Incomplete OIDC discovery: missing token_endpoint or jwks_uri' },
        502
      );
    }

    // ── 3. Exchange authorization code for tokens ──
    const tokenParams = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri,
      client_id: config.client_id,
    });
    if (code_verifier) tokenParams.set('code_verifier', code_verifier);
    if (config.client_secret) tokenParams.set('client_secret', config.client_secret);

    const tokenRes = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenParams.toString(),
    });
    if (!tokenRes.ok) {
      const errBody = await tokenRes.text();
      console.error('Token exchange failed:', errBody);
      await logSsoAudit(supabase, org_id, 'sso.login_failed', null, {
        reason: 'token_exchange_failed',
        details: errBody.slice(0, 500),
      });
      return jsonResponse({ error: 'Token exchange failed', details: errBody }, 502);
    }

    const tokens = await tokenRes.json();
    const idToken: string | undefined = tokens.id_token;
    if (!idToken) {
      await logSsoAudit(supabase, org_id, 'sso.login_failed', null, {
        reason: 'no_id_token',
      });
      return jsonResponse({ error: 'No id_token in token response' }, 502);
    }

    // ── 4. Verify id_token signature + standard claims via JWKS ──
    const JWKS = jose.createRemoteJWKSet(new URL(jwksUri));
    let payload: jose.JWTPayload;
    try {
      const result = await jose.jwtVerify(idToken, JWKS, {
        issuer,
        audience: config.client_id,
      });
      payload = result.payload;
    } catch (verifyErr: any) {
      console.error('JWT verification failed:', verifyErr);
      await logSsoAudit(supabase, org_id, 'sso.login_failed', null, {
        reason: 'jwt_verification_failed',
        error: verifyErr?.code || verifyErr?.message || 'unknown',
      });
      return jsonResponse(
        { error: 'ID token verification failed: ' + (verifyErr?.code || verifyErr?.message) },
        401
      );
    }

    // ── 5. Validate nonce (anti-replay) ──
    //
    // Was `if (nonce && payload.nonce !== nonce)`, which skipped the check
    // entirely whenever the caller omitted `nonce` -- and the caller is
    // whoever is posting to this endpoint, so an attacker replaying a
    // captured id_token simply left the field out. A replay guard that the
    // replayer can switch off is not a guard.
    //
    // Unconditional is safe for the real client: LoginForm mints a nonce,
    // stores it in sessionStorage AND puts it in the authorize URL, and OIDC
    // requires a provider to echo it into the id_token. SsoCallbackPage
    // reads it back and sends it here.
    if (!nonce) {
      await logSsoAudit(supabase, org_id, 'sso.login_failed', null, {
        reason: 'nonce_missing',
      });
      return jsonResponse({ error: 'Missing required parameter: nonce' }, 400);
    }
    if (payload.nonce !== nonce) {
      await logSsoAudit(supabase, org_id, 'sso.login_failed', null, {
        reason: 'nonce_mismatch',
      });
      return jsonResponse({ error: 'Nonce mismatch — possible replay attack' }, 401);
    }

    // ── 6. Extract identity claims ──
    const email = ((payload as any).email as string)?.toLowerCase();
    const emailVerified = (payload as any).email_verified;
    const sub = payload.sub;
    const name: string =
      (payload as any).name ||
      (payload as any).preferred_username ||
      '';

    if (!email) {
      await logSsoAudit(supabase, org_id, 'sso.login_failed', null, {
        reason: 'no_email_claim',
      });
      return jsonResponse({ error: 'No email claim in id_token' }, 400);
    }

    // ── 7. Reject unverified emails ──
    if (emailVerified === false) {
      await logSsoAudit(supabase, org_id, 'sso.login_failed', null, {
        reason: 'email_not_verified',
        email,
      });
      return jsonResponse(
        { error: 'Email address is not verified by the identity provider' },
        403
      );
    }

    // ── 8. Account linking: find existing user by email (O(1) via index) ──
    const { data: existingUser } = await supabase
      .from('users')
      .select('id')
      .eq('email', email)
      .maybeSingle();

    let userId: string;
    const isNewUser = !existingUser;
    /**
     * Which trusted fact authorized this sign-in, recorded in the audit log.
     * null for a brand-new account, where there is no prior relationship to
     * check -- see the note on the else branch below.
     */
    let boundVia: string | null = null;

    if (existingUser) {
      // ── 8b. AUTHORIZE before issuing anybody a session ──
      //
      // The token proves the provider signed it. It does not prove the
      // account it names belongs to this organization. See ./authorize.ts.
      // Nothing below this point runs for an identity that fails the check:
      // no metadata write, no magic link, no session.
      //
      // The refusal is deliberately indistinguishable from "no such user"
      // from the caller's point of view -- one 403 with one message -- so
      // this endpoint cannot be used to enumerate which email addresses
      // have Tesseract accounts. The audit log records the detail.
      const binding = await authorizeOrgIdentity(orgIdentityReads(supabase), {
        orgId: org_id,
        userId: existingUser.id,
        email,
      });
      if (!binding.ok) {
        await logSsoAudit(supabase, org_id, 'sso.login_failed', existingUser.id, {
          reason: 'identity_not_bound_to_org',
          detail: binding.reason,
          error: binding.error,
          email,
        });
        return jsonResponse(
          { error: 'This account is not associated with the organization that signed in' },
          403,
        );
      }

      boundVia = binding.via;
      userId = existingUser.id;
      // Update SSO metadata on existing auth user (link account).
      //
      // Was `admin.updateUser(userId, ...)`, which DOES NOT EXIST on
      // GoTrueAdminApi. At runtime that is a TypeError, not a silent no-op,
      // and this is the branch every RETURNING SSO user takes -- so SSO
      // sign-in would have thrown for every user who already had an account.
      // The method is `updateUserById`.
      //
      // Caught by the Deno typecheck as TS2339 the moment the source entered
      // the repository, having been live and unreadable since 2026-02-24.
      //
      // The error is now checked rather than discarded. The previous code
      // awaited the call and ignored its result, so even a real failure to
      // link the account would have been invisible; failing to record which
      // IdP subject owns an account is an authorization-relevant fact, not
      // cosmetic metadata.
      const { error: linkError } = await supabase.auth.admin.updateUserById(userId, {
        user_metadata: {
          sso_provider: config.provider_type,
          sso_sub: sub,
          sso_org_id: org_id,
        },
      });
      if (linkError) {
        // Audited the same way the user-creation failure beside it is, so a
        // failed link is as visible as a failed create.
        await logSsoAudit(supabase, org_id, 'sso.login_failed', userId, {
          reason: 'sso_metadata_link_failed',
          email,
          error: linkError.message,
        });
        return jsonResponse({ error: 'Failed to link SSO account' }, 500);
      }
    } else {
      // Create new Supabase Auth user (password-less, SSO-only)
      // The on_auth_user_created trigger will create a public.users row.
      // We do NOT create org memberships here — routeOrgByEmail handles that
      // after sign-in, respecting the org's onboarding_policy.
      //
      // DELIBERATELY NOT GATED by identityBelongsToOrg, and the reason is
      // worth writing down rather than leaving as an omission. There is no
      // prior relationship to check: the account does not exist yet, so it
      // holds no data to take over, and membership is decided afterwards by
      // routeOrgByEmail under the organization's own onboarding policy.
      //
      // The residual risk, named rather than fixed here: an org with an IdP
      // can cause an EMPTY account to be created for an address it does not
      // own, and hold a session on it until the real owner tries to sign up.
      // That is account pre-emption, not takeover -- no data is exposed --
      // and closing it means requiring a verified domain for new users,
      // which would stop SSO onboarding working at all while
      // organization_domains holds zero verified rows. It belongs with the
      // decision to sell SSO, not with this fix.
      const { data: newUser, error: createError } =
        await supabase.auth.admin.createUser({
          email,
          email_confirm: true,
          user_metadata: {
            full_name: name,
            sso_provider: config.provider_type,
            sso_sub: sub,
            sso_org_id: org_id,
          },
        });

      if (createError || !newUser?.user) {
        await logSsoAudit(supabase, org_id, 'sso.login_failed', null, {
          reason: 'user_creation_failed',
          email,
          error: createError?.message,
        });
        return jsonResponse(
          { error: createError?.message || 'Failed to create user' },
          500
        );
      }
      userId = newUser.user.id;
    }

    // ── 9. Generate a Supabase Auth session via magic link ──
    const { data: linkData, error: linkError } =
      await supabase.auth.admin.generateLink({
        type: 'magiclink',
        email,
        options: {
          redirectTo: redirect_uri.replace('/auth/sso/callback', '/dashboard'),
        },
      });

    if (linkError || !linkData) {
      await logSsoAudit(supabase, org_id, 'sso.login_failed', userId, {
        reason: 'magic_link_generation_failed',
        email,
        error: linkError?.message,
      });
      return jsonResponse(
        { error: linkError?.message || 'Failed to generate session' },
        500
      );
    }

    // ── 10. Audit: login succeeded ──
    await logSsoAudit(supabase, org_id, 'sso.login_succeeded', userId, {
      email,
      provider_type: config.provider_type,
      sso_sub: sub,
      is_new_user: isNewUser,
      // Which trusted fact authorized this, so an auditor can tell a
      // membership-based sign-in from a domain-based one without guessing.
      bound_via: boundVia,
    });

    // Return sign-in token to the client
    const hashedToken = linkData.properties?.hashed_token;
    const actionLink = linkData.properties?.action_link;

    if (!actionLink) {
      // Fallback: return hashed token for client-side OTP verification
      return jsonResponse({
        method: 'verify_otp',
        email,
        token_hash: hashedToken,
        type: 'magiclink',
      });
    }

    return jsonResponse({
      method: 'redirect',
      action_link: actionLink,
      email,
      org_id,
    });
  } catch (err: any) {
    console.error('SSO token exchange error:', err);
    if (orgId) {
      await logSsoAudit(supabase, orgId, 'sso.login_failed', null, {
        reason: 'unexpected_error',
        error: err?.message?.slice(0, 500),
      });
    }
    return jsonResponse(
      { error: err?.message || 'Internal server error' },
      500
    );
  }
});
