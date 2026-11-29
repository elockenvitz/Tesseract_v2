/**
 * fetch-url-metadata — Open Graph / meta-tag scrape for a URL the caller pasted.
 *
 * One consumer: `src/hooks/useUrlMetadata.ts`, used by
 * `src/components/rich-text-editor/RichTextEditor.tsx` when a user pastes a
 * link. It is a convenience: the editor already builds a hostname-only
 * fallback when this fails, so a refusal degrades the preview rather than
 * breaking the paste.
 *
 * ── What was wrong, measured on production 2026-11-29 ────────────────────
 *
 * The DEPLOYED version (v12, last updated 2026-01-01) was
 * `verify_jwt: false`, served `Access-Control-Allow-Origin: *`, and its only
 * validation was `new URL(url)`. Anyone on the internet could make this
 * project issue an HTTP GET to any address, follow redirects to anywhere, and
 * read an unbounded body into memory. The repository had meanwhile grown a
 * five-entry string blocklist that was never deployed — and would not have
 * been enough if it had been, because a hostname can spell a loopback address
 * in four bases and a redirect was never re-checked. See the vector table in
 * `_shared/outbound-url.ts`.
 *
 * ── The gate, and why `verify_jwt` is not it ─────────────────────────────
 *
 * `verify_jwt` admits the project's publishable key, which ships inside the
 * browser bundle. Turning it on would stop nothing: the key is public. So this
 * function applies `_shared/verified-user.ts` — publishable-key client +
 * forwarded caller JWT + `getUser(token)` — exactly as `yahoo-chart-proxy`,
 * `market-events`, `market-news` and `eodhd-market-data` do. `verify_jwt` is
 * still expected to be TRUE at the gateway as a cheap first filter, and
 * `scripts/security-posture-guard.mjs` fails if production says otherwise.
 *
 * The gate runs BEFORE the destination is resolved and before any outbound
 * request exists, so a denied caller causes zero egress. That ordering is
 * asserted by
 * `src/lib/security/__tests__/fetch-url-metadata-auth.test.ts`.
 *
 * ── The residual risk, stated rather than papered over ───────────────────
 *
 * `_shared/outbound-url.ts` resolves the hostname and refuses the request if
 * ANY answer is private, loopback, link-local, CGNAT, multicast or reserved.
 * The runtime then resolves the same name again when it connects, and Deno's
 * `fetch` offers no way to pin an already-resolved address. A resolver the
 * caller controls can therefore answer public to us and private to the
 * connect — DNS rebinding — and this function does not close that.
 *
 * It is narrowed to: a verified signed-in user, rate-limited per user, one
 * GET, no redirect to a blocked destination, 256 KB, 10 seconds, an HTML-ish
 * content type, and no response content returned beyond parsed meta tags.
 *
 * AND IT SHIPS DISABLED. Decided 2026-11-29: because rebinding is not closed,
 * automatic metadata fetching stays off until there is an implementation that
 * closes it. The function responds 503 unless `URL_METADATA_ENABLED` is
 * exactly "true", so UNSET MEANS OFF and no deploy, cleared secret or typo can
 * quietly turn an SSRF-capable endpoint back on. The feature is a convenience:
 * `useUrlMetadata` already falls back to a hostname title, so links keep
 * working.
 *
 * The layered controls below are still live code, not decoration. They are
 * what makes the function safe to re-enable one day, and they are what makes
 * the 503 an honest "off" rather than a hope that nobody flips the flag.
 */
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0'

import { requirePublishableKey } from '../_shared/publishable-key.ts'
import { authorizeVerifiedUser } from '../_shared/verified-user.ts'
import { fetchUrlMetadata, isMetadataFetchEnabled, type FetchLike } from '../_shared/url-metadata.ts'
import { TokenBuckets } from '../_shared/rate-limit.ts'
import { corsHeadersFor, parseOriginAllowlist } from '../_shared/cors-allowlist.ts'

/**
 * Origins allowed to read the response.
 *
 * `*` is gone. The previous deployment served it, which let any page on the
 * internet call this from a victim's browser. The value is a comma-separated
 * allowlist in `ALLOWED_ORIGINS`; the decision itself lives in
 * `_shared/cors-allowlist.ts` so it is asserted by a test rather than by
 * reading this file.
 */
const DEFAULT_ORIGINS = ['https://tesseract.app', 'https://www.tesseract.app']

function corsHeaders(req: Request): Record<string, string> {
  return corsHeadersFor(req.headers.get('Origin'), {
    allowlist: parseOriginAllowlist(
      Deno.env.get('ALLOWED_ORIGINS') ?? Deno.env.get('ALLOWED_ORIGIN'),
      DEFAULT_ORIGINS,
    ),
  })
}

/**
 * Per-user: 15 fetches, refilling at one every four seconds.
 *
 * A user pasting links into an editor does so a handful of times a minute. The
 * burst covers a paste of several links at once; the refill makes a loop
 * pointless. Per-instance only — see `_shared/rate-limit.ts`, which says what
 * that is and is not worth.
 */
const perUser = new TokenBuckets({ capacity: 15, refillPerSecond: 0.25 })
/** Per-instance ceiling, so one warm instance cannot be the whole abuse. */
const perInstance = new TokenBuckets({ capacity: 120, refillPerSecond: 2 })

function json(body: unknown, status: number, req: Request, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), 'Content-Type': 'application/json', ...extra },
  })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(req) })
  }

  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405, req)
  }

  // ── KILL SWITCH, AND IT FAILS CLOSED ──────────────────────────────────
  //
  // The function is OFF unless URL_METADATA_ENABLED is exactly "true". Unset,
  // empty, misspelled, "1", "yes" — all off.
  //
  // This is deliberately the opposite of the usual default-on feature flag.
  // DNS rebinding is not closeable in the Deno runtime (no `lookup` hook, so a
  // resolved address cannot be pinned to the socket), so the feature ships
  // disabled by decision on 2026-11-29. An unset variable must therefore mean
  // OFF: if it meant ON, a fresh deploy, a cleared secret, a new project or a
  // typo would silently re-enable an SSRF-capable endpoint, and nothing would
  // say so. Automatic metadata fetching is a convenience; the editor degrades
  // to a hostname title without it.
  //
  // Checked before anything else so turning it off is total: no destination is
  // parsed, no DNS query is made, no socket is opened.
  if (!isMetadataFetchEnabled((n) => Deno.env.get(n))) {
    return json({ error: 'URL metadata fetching is disabled' }, 503, req)
  }

  // ── Authorize first. No destination is parsed, resolved or contacted
  // before this returns ok, so a denied caller produces zero egress.
  const authHeader = req.headers.get('Authorization')
  let userClient
  try {
    userClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      requirePublishableKey((n) => Deno.env.get(n)),
      { auth: { persistSession: false }, global: { headers: { Authorization: authHeader ?? '' } } },
    )
  } catch (err) {
    // Names the variable rather than surfacing later as a confusing 401.
    return json(
      { error: 'Server misconfigured', detail: String((err as { message?: unknown })?.message ?? err) },
      500,
      req,
    )
  }

  const authz = await authorizeVerifiedUser(authHeader, userClient)
  if (!authz.ok) {
    return json({ error: authz.error }, authz.status, req)
  }

  const nowMs = Date.now()
  const instanceBudget = perInstance.take('instance', nowMs)
  if (!instanceBudget.allowed) {
    return json({ error: 'Busy, try again shortly' }, 429, req, {
      'Retry-After': String(instanceBudget.retryAfterSeconds),
    })
  }
  const userBudget = perUser.take(authz.user.id, nowMs)
  if (!userBudget.allowed) {
    return json({ error: 'Too many metadata requests' }, 429, req, {
      'Retry-After': String(userBudget.retryAfterSeconds),
    })
  }

  let body: { url?: unknown }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Invalid JSON' }, 400, req)
  }

  const result = await fetchUrlMetadata(body?.url, {
    fetchImpl: fetch as unknown as FetchLike,
    resolve: async (hostname) => {
      // Both families, because a name with a clean A record and a loopback
      // AAAA record must be refused. An absent record for one family throws,
      // which is not a failure as long as the other answers.
      const [v4, v6] = await Promise.all([
        Deno.resolveDns(hostname, 'A').catch(() => [] as string[]),
        Deno.resolveDns(hostname, 'AAAA').catch(() => [] as string[]),
      ])
      return [...v4, ...v6]
    },
  })

  if (!result.ok) {
    const f = result.failure
    // A refused destination is 403 and says so. The previous version answered
    // 200 with `{title: hostname}` for every failure, which hid a blocked
    // address behind what looked like a successful scrape.
    switch (f.kind) {
      case 'rejected':
        return json({ error: 'URL not allowed', reason: f.reason }, 403, req)
      case 'too_many_redirects':
        return json({ error: 'Too many redirects' }, 403, req)
      case 'content_type':
        return json({ error: 'Unsupported content type' }, 415, req)
      case 'upstream_status':
        return json({ error: 'Upstream error', status: f.status }, 502, req)
      case 'timeout':
        return json({ error: 'Upstream timeout' }, 504, req)
      default:
        return json({ error: 'Failed to fetch URL metadata' }, 502, req)
    }
  }

  return json(result.metadata, 200, req)
})
