/**
 * CORS headers from an origin allowlist.
 *
 * `Access-Control-Allow-Origin: *` on a function that acts on the caller's
 * behalf lets any page on the internet call it from a visitor's browser. The
 * deployed `fetch-url-metadata` served exactly that. A wildcard is never
 * returned here: the request's Origin is echoed only when it is listed, and an
 * unlisted or absent Origin gets no allow-origin header at all, which is what
 * makes the browser refuse to hand over the response.
 *
 * `Vary: Origin` is not optional once the value depends on the request —
 * without it a shared cache can serve one site's allowance to another.
 *
 * Pure, so the allow/deny decision is asserted directly rather than by reading
 * the function's source.
 */

export interface CorsOptions {
  /** Origins permitted to read responses. Never contains `*`. */
  allowlist: string[]
  /** Request methods advertised on the preflight. */
  methods?: string
  /** Request headers advertised on the preflight. */
  headers?: string
}

/** Parse a comma-separated allowlist, dropping blanks and any wildcard. */
export function parseOriginAllowlist(raw: string | undefined, fallback: string[]): string[] {
  const configured = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '' && s !== '*')
  return configured.length > 0 ? configured : fallback
}

export function corsHeadersFor(
  origin: string | null | undefined,
  options: CorsOptions,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': options.headers ?? 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': options.methods ?? 'POST, OPTIONS',
    Vary: 'Origin',
  }
  if (origin && options.allowlist.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
  }
  return headers
}
