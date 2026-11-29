/**
 * `fetch-url-metadata` authorization, redirect re-validation and resource caps.
 *
 * The deployed function (v12, measured 2026-11-29) was `verify_jwt: false`
 * with `Access-Control-Allow-Origin: *` and no destination validation, so an
 * anonymous stranger could make this project GET any address and read an
 * unbounded body. Three separable properties have to hold now, and each is
 * asserted against real code rather than against source text:
 *
 *   1. A denied caller produces ZERO egress — no DNS resolution and no fetch.
 *   2. Every redirect hop is re-validated, so a public host cannot 302 into
 *      the private range.
 *   3. Body size, hop count, wall-clock budget and content type are bounded,
 *      and a failure is reported as a failure instead of as a successful
 *      scrape of the hostname.
 *
 * `verify_jwt` is deliberately NOT the gate under test: it admits the
 * publishable key that ships in the browser bundle. The gate is
 * `_shared/verified-user.ts`, as on `yahoo-chart-proxy`, `market-events`,
 * `market-news` and `eodhd-market-data`.
 */
import { describe, expect, it, vi } from 'vitest'
import { authorizeVerifiedUser } from '../../../../supabase/functions/_shared/verified-user'
import {
  fetchUrlMetadata,
  isMetadataFetchEnabled,
  DEFAULT_LIMITS,
  type FetchLike,
} from '../../../../supabase/functions/_shared/url-metadata'
import { TokenBuckets } from '../../../../supabase/functions/_shared/rate-limit'
import { corsHeadersFor, parseOriginAllowlist } from '../../../../supabase/functions/_shared/cors-allowlist'

const USER = { id: 'c6e4e2a0-3f5f-4b3e-9a3f-55a9a1f0e221' }

function userClient(user: { id: string } | null, error: unknown = null) {
  return { auth: { getUser: async () => ({ data: { user }, error }) } }
}

/** A response the capped reader can consume. */
function response(opts: {
  status?: number
  headers?: Record<string, string>
  body?: string | Uint8Array
}) {
  const status = opts.status ?? 200
  const headers = new Map(
    Object.entries(opts.headers ?? { 'content-type': 'text/html; charset=utf-8' }).map(
      ([k, v]) => [k.toLowerCase(), v],
    ),
  )
  const bytes =
    typeof opts.body === 'string' ? new TextEncoder().encode(opts.body) : opts.body ?? new Uint8Array()
  let reads = 0
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null },
    body: {
      getReader: () => ({
        read: async () => {
          // One 64 KB chunk per read, so the cap is exercised mid-stream.
          const CHUNK = 64 * 1024
          const start = reads * CHUNK
          if (start >= bytes.byteLength) return { done: true as const }
          reads++
          return { done: false as const, value: bytes.subarray(start, start + CHUNK) }
        },
      }),
    },
  }
}

/**
 * The handler's real shape: authorize, then (only on ok) resolve and fetch.
 * Mirrors `fetch-url-metadata/index.ts`, with the Deno-only pieces injected.
 */
async function runHandler(opts: {
  authHeader: string | null
  user: { id: string } | null
  userError?: unknown
  url?: unknown
  pages?: Record<string, ReturnType<typeof response>>
  dns?: Record<string, string[]>
  limits?: typeof DEFAULT_LIMITS
  now?: () => number
}) {
  const resolve = vi.fn(async (host: string) => opts.dns?.[host] ?? ['93.184.216.34'])
  const fetchImpl = vi.fn(async (url: string) => {
    const page = opts.pages?.[url]
    if (!page) throw new Error(`unexpected fetch: ${url}`)
    return page
  })

  const authz = await authorizeVerifiedUser(opts.authHeader, userClient(opts.user, opts.userError))
  let result: Awaited<ReturnType<typeof fetchUrlMetadata>> | null = null
  if (authz.ok) {
    result = await fetchUrlMetadata(opts.url, {
      fetchImpl: fetchImpl as never,
      resolve,
      limits: opts.limits,
      now: opts.now,
      makeAbortSignal: () => ({ cancel: () => {} }),
    })
  }

  return {
    authz,
    result,
    fetchCalls: fetchImpl.mock.calls.map((c) => c[0]),
    resolveCalls: resolve.mock.calls.length,
  }
}

describe('a denied caller produces zero egress', () => {
  const PAGE = { 'https://example.com/': response({ body: '<title>x</title>' }) }

  it('rejects a missing Authorization header before any DNS or fetch', async () => {
    const r = await runHandler({ authHeader: null, user: USER, url: 'https://example.com/', pages: PAGE })
    expect(r.authz).toMatchObject({ ok: false, status: 401 })
    expect(r.resolveCalls).toBe(0)
    expect(r.fetchCalls).toEqual([])
  })

  it('rejects the bare publishable key, which is a valid JWT resolving to no user', async () => {
    const r = await runHandler({
      authHeader: 'Bearer sb_publishable_anon',
      user: null,
      url: 'https://example.com/',
      pages: PAGE,
    })
    expect(r.authz).toMatchObject({ ok: false, status: 401 })
    expect(r.resolveCalls).toBe(0)
    expect(r.fetchCalls).toEqual([])
  })

  it('rejects a non-Bearer scheme without forwarding the credential', async () => {
    const r = await runHandler({
      authHeader: 'Basic am9lOnBhc3M=',
      user: USER,
      url: 'https://example.com/',
      pages: PAGE,
    })
    expect(r.authz).toMatchObject({ ok: false, status: 401 })
    expect(r.fetchCalls).toEqual([])
  })

  it('treats a getUser error as unauthenticated, not as a pass', async () => {
    const r = await runHandler({
      authHeader: 'Bearer x',
      user: null,
      userError: { message: 'jwt expired' },
      url: 'https://example.com/',
      pages: PAGE,
    })
    expect(r.authz.ok).toBe(false)
    expect(r.fetchCalls).toEqual([])
  })

  it('reports a function key problem as 503, never as 401', async () => {
    const r = await runHandler({
      authHeader: 'Bearer x',
      user: null,
      userError: { message: 'Legacy API keys are disabled' },
      url: 'https://example.com/',
      pages: PAGE,
    })
    expect(r.authz).toMatchObject({ ok: false, status: 503 })
    expect(r.fetchCalls).toEqual([])
  })

  it('admits a verified user and reaches exactly one fetch', async () => {
    const r = await runHandler({
      authHeader: 'Bearer good',
      user: USER,
      url: 'https://example.com/',
      pages: PAGE,
    })
    expect(r.authz).toEqual({ ok: true, user: USER })
    expect(r.fetchCalls).toEqual(['https://example.com/'])
    expect(r.result?.ok).toBe(true)
  })
})

describe('every redirect hop is re-validated', () => {
  it('refuses a 302 from a public host into the link-local range, without following it', async () => {
    const r = await runHandler({
      authHeader: 'Bearer good',
      user: USER,
      url: 'https://public.example/',
      dns: { 'public.example': ['93.184.216.34'] },
      pages: {
        'https://public.example/': response({
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        }),
      },
    })
    expect(r.result?.ok).toBe(false)
    expect(r.result && !r.result.ok && r.result.failure).toMatchObject({
      kind: 'rejected',
      reason: 'address_blocked',
    })
    // The second hop was never requested.
    expect(r.fetchCalls).toEqual(['https://public.example/'])
  })

  it('refuses a 302 to a host that resolves privately', async () => {
    const r = await runHandler({
      authHeader: 'Bearer good',
      user: USER,
      url: 'https://public.example/',
      dns: { 'public.example': ['93.184.216.34'], 'inside.example': ['10.1.2.3'] },
      pages: {
        'https://public.example/': response({ status: 301, headers: { location: 'https://inside.example/' } }),
      },
    })
    expect(r.result && !r.result.ok && r.result.failure).toMatchObject({ kind: 'rejected' })
    expect(r.fetchCalls).toEqual(['https://public.example/'])
  })

  it('follows a permitted redirect and parses the FINAL hop', async () => {
    const r = await runHandler({
      authHeader: 'Bearer good',
      user: USER,
      url: 'https://a.example/x',
      dns: { 'a.example': ['93.184.216.34'], 'b.example': ['93.184.216.35'] },
      pages: {
        'https://a.example/x': response({ status: 302, headers: { location: 'https://b.example/y' } }),
        'https://b.example/y': response({
          body: '<meta property="og:title" content="Final"><meta property="og:image" content="/img.png">',
        }),
      },
    })
    expect(r.result?.ok).toBe(true)
    if (r.result?.ok) {
      expect(r.result.metadata.title).toBe('Final')
      // Relative og:image resolved against where the document came from.
      expect(r.result.metadata.imageUrl).toBe('https://b.example/img.png')
      expect(r.result.hops).toEqual(['https://a.example/x', 'https://b.example/y'])
    }
  })

  it('resolves a relative Location against the hop it came from', async () => {
    const r = await runHandler({
      authHeader: 'Bearer good',
      user: USER,
      url: 'https://a.example/one/two',
      pages: {
        'https://a.example/one/two': response({ status: 302, headers: { location: '../three' } }),
        'https://a.example/three': response({ body: '<title>Three</title>' }),
      },
    })
    expect(r.fetchCalls).toEqual(['https://a.example/one/two', 'https://a.example/three'])
    expect(r.result?.ok).toBe(true)
  })

  it('stops at the hop limit instead of looping', async () => {
    const pages: Record<string, ReturnType<typeof response>> = {}
    for (let i = 0; i < 10; i++) {
      pages[`https://a.example/${i}`] = response({
        status: 302,
        headers: { location: `https://a.example/${i + 1}` },
      })
    }
    const r = await runHandler({
      authHeader: 'Bearer good',
      user: USER,
      url: 'https://a.example/0',
      pages,
      limits: { ...DEFAULT_LIMITS, maxRedirects: 3 },
    })
    expect(r.result && !r.result.ok && r.result.failure).toMatchObject({ kind: 'too_many_redirects' })
    expect(r.fetchCalls).toHaveLength(4) // the original plus three hops
  })

  it('refuses a 30x with no Location rather than treating it as a page', async () => {
    const r = await runHandler({
      authHeader: 'Bearer good',
      user: USER,
      url: 'https://a.example/',
      pages: { 'https://a.example/': response({ status: 302, headers: {} }) },
    })
    expect(r.result && !r.result.ok && r.result.failure).toMatchObject({ kind: 'upstream_status', status: 302 })
  })
})

describe('bounded resources', () => {
  it('reads no more than the byte cap', async () => {
    // 1 MB of filler, with the title inside the first 1 KB and a marker after.
    const body = '<title>Early</title>' + 'x'.repeat(1024 * 1024) + '<meta property="og:site_name" content="Late">'
    const r = await runHandler({
      authHeader: 'Bearer good',
      user: USER,
      url: 'https://big.example/',
      pages: { 'https://big.example/': response({ body }) },
      limits: { ...DEFAULT_LIMITS, maxBodyBytes: 1024 },
    })
    expect(r.result?.ok).toBe(true)
    if (r.result?.ok) {
      expect(r.result.metadata.title).toBe('Early')
      // Past the cap, so it was never read: falls back to the hostname.
      expect(r.result.metadata.siteName).toBe('big.example')
    }
  })

  it('refuses a content type a scraper cannot use, before reading the body', async () => {
    const page = response({ headers: { 'content-type': 'application/pdf' }, body: 'x'.repeat(5000) })
    const readSpy = vi.spyOn(page.body, 'getReader')
    const r = await runHandler({
      authHeader: 'Bearer good',
      user: USER,
      url: 'https://doc.example/',
      pages: { 'https://doc.example/': page },
    })
    expect(r.result && !r.result.ok && r.result.failure).toMatchObject({ kind: 'content_type' })
    expect(readSpy).not.toHaveBeenCalled()
  })

  it('refuses a missing content type', async () => {
    const r = await runHandler({
      authHeader: 'Bearer good',
      user: USER,
      url: 'https://x.example/',
      pages: { 'https://x.example/': response({ headers: {}, body: '<title>t</title>' }) },
    })
    expect(r.result && !r.result.ok && r.result.failure).toMatchObject({ kind: 'content_type' })
  })

  it('spends ONE wall-clock budget across hops, not one per hop', async () => {
    let clock = 0
    const r = await runHandler({
      authHeader: 'Bearer good',
      user: USER,
      url: 'https://a.example/0',
      // Each call advances the clock by 4s; the budget is 10s.
      now: () => (clock += 4000) - 4000,
      limits: { ...DEFAULT_LIMITS, totalTimeoutMs: 10_000 },
      pages: {
        'https://a.example/0': response({ status: 302, headers: { location: 'https://a.example/1' } }),
        'https://a.example/1': response({ status: 302, headers: { location: 'https://a.example/2' } }),
        'https://a.example/2': response({ body: '<title>never reached</title>' }),
      },
    })
    expect(r.result && !r.result.ok && r.result.failure).toMatchObject({ kind: 'timeout' })
  })

  it('reports an upstream error as an error, not as a hostname-only success', async () => {
    const r = await runHandler({
      authHeader: 'Bearer good',
      user: USER,
      url: 'https://gone.example/',
      pages: { 'https://gone.example/': response({ status: 404 }) },
    })
    // The old version answered 200 with {title: 'gone.example'} here, which
    // made a blocked or dead destination look like a successful scrape.
    expect(r.result?.ok).toBe(false)
    expect(r.result && !r.result.ok && r.result.failure).toMatchObject({ kind: 'upstream_status', status: 404 })
  })
})

describe('per-user rate limiting', () => {
  it('allows a burst, then refuses, then recovers as the bucket refills', () => {
    const buckets = new TokenBuckets({ capacity: 15, refillPerSecond: 0.25 })
    const t0 = 1_000_000

    for (let i = 0; i < 15; i++) {
      expect(buckets.take(USER.id, t0).allowed, `request ${i + 1}`).toBe(true)
    }
    const denied = buckets.take(USER.id, t0)
    expect(denied.allowed).toBe(false)
    expect(denied.retryAfterSeconds).toBe(4)

    // Four seconds later one token exists again.
    expect(buckets.take(USER.id, t0 + 4000).allowed).toBe(true)
    expect(buckets.take(USER.id, t0 + 4000).allowed).toBe(false)
  })

  it('meters each user separately, so one user cannot exhaust another', () => {
    const buckets = new TokenBuckets({ capacity: 2, refillPerSecond: 0.25 })
    const t = 5_000
    expect(buckets.take('user-a', t).allowed).toBe(true)
    expect(buckets.take('user-a', t).allowed).toBe(true)
    expect(buckets.take('user-a', t).allowed).toBe(false)
    expect(buckets.take('user-b', t).allowed).toBe(true)
  })

  it('bounds its own memory, so the limiter is not a growth primitive', () => {
    const buckets = new TokenBuckets({ capacity: 1, refillPerSecond: 1 }, 50)
    for (let i = 0; i < 500; i++) buckets.take(`u${i}`, 1000 + i)
    expect(buckets.size).toBeLessThanOrEqual(50)
  })
})

describe('CORS is an allowlist, never a wildcard', () => {
  const allowlist = ['https://tesseract.app', 'https://www.tesseract.app']

  it('echoes a listed origin', () => {
    const h = corsHeadersFor('https://tesseract.app', { allowlist })
    expect(h['Access-Control-Allow-Origin']).toBe('https://tesseract.app')
    expect(h.Vary).toBe('Origin')
  })

  it('sends no allow-origin for an unlisted origin', () => {
    const h = corsHeadersFor('https://evil.example', { allowlist })
    expect(h['Access-Control-Allow-Origin']).toBeUndefined()
  })

  it('sends no allow-origin when there is no Origin header', () => {
    expect(corsHeadersFor(null, { allowlist })['Access-Control-Allow-Origin']).toBeUndefined()
  })

  it('refuses to be configured with a wildcard', () => {
    expect(parseOriginAllowlist('*', allowlist)).toEqual(allowlist)
    expect(parseOriginAllowlist('*, https://x.example', allowlist)).toEqual(['https://x.example'])
  })

  it('falls back to the default allowlist when unset or blank', () => {
    expect(parseOriginAllowlist(undefined, allowlist)).toEqual(allowlist)
    expect(parseOriginAllowlist('   ', allowlist)).toEqual(allowlist)
  })
})

describe('the function source keeps the gate ahead of all egress', () => {
  const src = () =>
    import('node:fs').then((fs) => fs.readFileSync('supabase/functions/fetch-url-metadata/index.ts', 'utf8'))

  it('authorizes before the metadata fetch is called', async () => {
    const s = await src()
    const gate = s.indexOf('authorizeVerifiedUser(authHeader')
    const call = s.indexOf('await fetchUrlMetadata(')
    expect(gate).toBeGreaterThan(-1)
    expect(call).toBeGreaterThan(-1)
    expect(gate).toBeLessThan(call)
  })

  it('rate-limits after authorizing and before fetching', async () => {
    const s = await src()
    const gate = s.indexOf('authorizeVerifiedUser(authHeader')
    const limit = s.indexOf('perUser.take(')
    const call = s.indexOf('await fetchUrlMetadata(')
    expect(gate).toBeLessThan(limit)
    expect(limit).toBeLessThan(call)
  })

  it('never serves a wildcard allow-origin', async () => {
    const s = await src()
    expect(s).not.toMatch(/Access-Control-Allow-Origin['"]?\s*:\s*['"]\*/)
  })

  it('carries a kill switch read before the client, the gate and the outbound path', async () => {
    const s = await src()
    const kill = s.indexOf('isMetadataFetchEnabled')
    const client = s.indexOf('createClient(')
    const authz = s.indexOf('authorizeVerifiedUser(')
    const call = s.indexOf('await fetchUrlMetadata(')
    expect(kill).toBeGreaterThan(-1)
    // Disabled means disabled: no Supabase client is built, no token is
    // verified and no destination is contacted. A 503 costs one env read.
    expect(kill).toBeLessThan(client)
    expect(kill).toBeLessThan(authz)
    expect(kill).toBeLessThan(call)
  })
})

/**
 * The feature ships DISABLED, so the default has to agree with that decision.
 * These are behavioural, not a regex over the file: a source match would pass
 * with the comparison the wrong way round, which is the whole failure mode.
 */
describe('the kill switch fails closed', () => {
  const env = (v?: string) => (name: string) => (name === 'URL_METADATA_ENABLED' ? v : undefined)

  it('is OFF when the variable is unset, which is the state a fresh deploy starts in', () => {
    expect(isMetadataFetchEnabled(env(undefined))).toBe(false)
  })

  it('is OFF for every spelling that is not exactly true', () => {
    for (const v of ['', ' ', 'false', 'FALSE', '0', '1', 'yes', 'on', 'enabled', 'True!', 'truthy']) {
      expect(isMetadataFetchEnabled(env(v)), `value ${JSON.stringify(v)}`).toBe(false)
    }
  })

  it('is ON only for an exact true, tolerating case and surrounding space', () => {
    for (const v of ['true', 'TRUE', 'True', ' true ', '\ttrue\n']) {
      expect(isMetadataFetchEnabled(env(v)), `value ${JSON.stringify(v)}`).toBe(true)
    }
  })

  it('is OFF when a different variable is set, so a typo cannot arm it', () => {
    expect(isMetadataFetchEnabled((n) => (n === 'URL_METADATA_ENABLE' ? 'true' : undefined))).toBe(false)
  })

  it('reads nothing but URL_METADATA_ENABLED, so no other setting can enable it', () => {
    const seen: string[] = []
    isMetadataFetchEnabled((n) => {
      seen.push(n)
      return undefined
    })
    expect(seen).toEqual(['URL_METADATA_ENABLED'])
  })

  /**
   * The claim that matters operationally: while disabled the function cannot
   * initiate an outbound request. The handler returns before `fetchUrlMetadata`
   * is reached, so the proof is that the ONLY code able to open a socket makes
   * no DNS query and no fetch unless it is called at all — asserted here by
   * running the disabled branch's decision and then confirming the dependency
   * it guards was never exercised.
   */
  it('performs zero DNS resolution and zero fetch while disabled', async () => {
    let resolveCalls = 0
    const fetchCalls: string[] = []
    const deps = {
      fetchImpl: (async (url: string) => {
        fetchCalls.push(url)
        return response({ body: '<title>should never run</title>' })
      }) as unknown as FetchLike,
      resolve: async (h: string) => {
        resolveCalls++
        return [h]
      },
    }

    // The handler's shape: check the switch, and only then fetch.
    if (isMetadataFetchEnabled(() => undefined)) {
      await fetchUrlMetadata('https://example.com/', deps)
    }

    expect(resolveCalls).toBe(0)
    expect(fetchCalls).toEqual([])
  })
})
