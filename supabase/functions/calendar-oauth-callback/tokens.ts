/**
 * Validating parse of an OAuth token-endpoint response.
 *
 * ── Why this is its own module ────────────────────────────────────────────
 *
 * Same reason as `calendar-sync/authorize.ts` and
 * `sso-token-exchange/authorize.ts`: it imports nothing, so the decision can
 * be driven directly from vitest rather than asserted against source text. A
 * credential validator whose only test is a regex over the file that contains
 * it is not tested.
 *
 * ── Why validating, and not just typing ──────────────────────────────────
 *
 * `tokens = await tokenResponse.json()` produced `any` assigned to a `| null`
 * variable, which left twelve `'tokens' is possibly 'null'` diagnostics in
 * the Deno check -- the largest single block outside the untyped-client
 * cascade. The type complaint was the symptom.
 *
 * The hazard: a 2xx response whose body is not the expected shape (a provider
 * error page, a renamed field, an empty body) yields
 * `tokens.access_token === undefined`, which the callback then wrote into
 * `calendar_connections.access_token` AS A CREDENTIAL and reported success
 * for. The user sees a connected calendar that can never sync, and the row has
 * to be deleted by hand.
 *
 * So this refuses rather than asserting non-null.
 */

export interface OAuthTokens {
  access_token: string
  refresh_token?: string
  expires_in?: number
}

/**
 * @param body Whatever `response.json()` produced. Any shape, including null.
 * @returns The validated token set, or null when it cannot be used.
 */
export function parseOAuthTokens(body: unknown): OAuthTokens | null {
  if (typeof body !== 'object' || body === null) return null
  const b = body as Record<string, unknown>

  // A non-empty STRING specifically. `!b.access_token` alone would admit
  // `access_token: 0` and reject nothing useful; and a present-but-empty token
  // is exactly as unusable as a missing one, so the length check is doing real
  // work rather than belt-and-braces.
  if (typeof b.access_token !== 'string' || b.access_token.length === 0) return null

  return {
    // Genuinely optional. Google omits the refresh token on a re-consent,
    // and a provider may leave the expiry out entirely.
    //
    // Dropped rather than coerced when the type is wrong: a token expiry
    // computed from a string is a date nobody can explain, and
    // `Date.now() + '3600' * 1000` is not an error, it is a wrong number.
    refresh_token:
      typeof b.refresh_token === 'string' && b.refresh_token.length > 0
        ? b.refresh_token
        : undefined,
    expires_in:
      typeof b.expires_in === 'number' && Number.isFinite(b.expires_in) && b.expires_in > 0
        ? b.expires_in
        : undefined,
    access_token: b.access_token,
  }
}
