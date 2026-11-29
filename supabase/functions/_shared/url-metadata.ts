/**
 * The guarded fetch-and-parse behind `fetch-url-metadata`.
 *
 * Everything that decides WHERE a request goes, HOW MUCH it reads and WHEN it
 * stops lives here, with `fetch` and the DNS resolver injected, so the whole
 * redirect walk and every limit is exercised from vitest with no network. The
 * Edge Function on top of it does authorization, rate limiting and CORS.
 *
 * The four properties worth stating, because the previous implementation had
 * none of them:
 *
 *  1. EVERY hop is validated. `redirect: 'manual'` means this module, not the
 *     runtime, decides whether a 30x is followed, and each `Location` goes
 *     through `validateOutboundUrl` again. A public host that redirects to
 *     169.254.169.254 is refused at the hop, not followed.
 *  2. The body is read through a reader with a byte budget. `response.text()`
 *     on an attacker-chosen URL is an unbounded allocation; a 4 GB response
 *     would be read in full before anything looked at its length.
 *  3. The content type must be HTML-ish. A metadata scraper has no business
 *     downloading a video, and the check happens before the body is read.
 *  4. There is one wall-clock budget for the whole walk, not one per hop, so
 *     three slow hops cannot add up to three times the timeout.
 *
 * See `outbound-url.ts` for the one thing none of this closes: DNS rebinding
 * between our resolution and the runtime's.
 */
import { validateOutboundUrl, type RejectReason, type Resolver } from './outbound-url.ts'

/**
 * Is automatic metadata fetching switched on?
 *
 * FAILS CLOSED: only the exact string "true" (trimmed, any case) enables it.
 * Unset, empty, "1", "yes", "TRUE " with a stray space, a misspelled variable
 * name — every one of those is OFF.
 *
 * The inversion is the point. A default-on flag means an unset variable
 * enables the feature, so a fresh deploy, a cleared function secret, a new
 * project or a typo would silently re-arm an SSRF-capable endpoint with
 * nothing to announce it. DNS rebinding is not closeable in the Deno runtime,
 * so the feature is off by decision (2026-11-29) and the default has to agree
 * with the decision.
 *
 * It lives here, as a pure function of a reader, so the property is TESTED
 * rather than asserted about source text: the handler's own `serve` callback
 * cannot be imported into vitest, and a regex over the file would pass whether
 * or not the comparison were the right way round.
 */
export function isMetadataFetchEnabled(readEnv: (name: string) => string | undefined): boolean {
  return (readEnv('URL_METADATA_ENABLED') ?? '').trim().toLowerCase() === 'true'
}

export interface MetadataLimits {
  /** Redirect hops followed. 0 refuses any redirect. */
  maxRedirects: number
  /** Bytes of body read before the read is abandoned. */
  maxBodyBytes: number
  /** Wall-clock budget for the entire walk, milliseconds. */
  totalTimeoutMs: number
}

export const DEFAULT_LIMITS: MetadataLimits = {
  maxRedirects: 3,
  maxBodyBytes: 256 * 1024,
  totalTimeoutMs: 10_000,
}

/** Content types a metadata scrape can do anything with. */
const ALLOWED_CONTENT_TYPES = ['text/html', 'application/xhtml+xml', 'text/plain']

export interface UrlMetadata {
  url: string
  title: string | null
  description: string | null
  imageUrl: string | null
  faviconUrl: string | null
  siteName: string | null
  type: string | null
}

export type MetadataFailure =
  | { kind: 'rejected'; reason: RejectReason; detail: string }
  | { kind: 'too_many_redirects'; detail: string }
  | { kind: 'content_type'; detail: string }
  | { kind: 'upstream_status'; status: number }
  | { kind: 'timeout'; detail: string }
  | { kind: 'fetch_failed'; detail: string }

export type MetadataResult =
  | { ok: true; metadata: UrlMetadata; hops: string[] }
  | { ok: false; failure: MetadataFailure }

/** The subset of `fetch` this module uses. */
export type FetchLike = (
  url: string,
  init: { redirect: 'manual'; signal?: AbortSignal; headers: Record<string, string> },
) => Promise<{
  status: number
  ok: boolean
  headers: { get(name: string): string | null }
  body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } } | null
}>

const USER_AGENT = 'Mozilla/5.0 (compatible; TesseractBot/1.0; +https://tesseract.app)'

/** Read at most `maxBytes`, then stop pulling. */
async function readCapped(
  body: NonNullable<Awaited<ReturnType<FetchLike>>['body']>,
  maxBytes: number,
): Promise<string> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    const room = maxBytes - total
    if (room <= 0) break
    if (value.byteLength > room) {
      chunks.push(value.subarray(0, room))
      total = maxBytes
      break
    }
    chunks.push(value)
    total += value.byteLength
  }
  const joined = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    joined.set(c, at)
    at += c.byteLength
  }
  // A cut-off multi-byte sequence at the cap is not an error; drop it.
  return new TextDecoder('utf-8', { fatal: false }).decode(joined)
}

function contentTypeAllowed(header: string | null): boolean {
  if (!header) return false
  const mime = header.split(';')[0].trim().toLowerCase()
  return ALLOWED_CONTENT_TYPES.includes(mime)
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
  '&#x27;': "'",
  '&#x2F;': '/',
  '&#x60;': '`',
}

export function decodeHtmlEntities(text: string): string {
  return text.replace(/&[#\w]+;/g, (e) => ENTITIES[e] ?? e)
}

/**
 * Pull the meta tags out of a document.
 *
 * Unchanged in substance from the previous version; it is the one part of that
 * file that was never the problem. `baseUrl` is the FINAL hop, so a relative
 * og:image resolves against where the document actually came from.
 */
export function parseMetadata(html: string, baseUrl: string): UrlMetadata {
  const parsed = new URL(baseUrl)
  const pick = (...res: RegExp[]): string | null => {
    for (const re of res) {
      const m = html.match(re)
      if (m?.[1]) return m[1]
    }
    return null
  }

  const title =
    pick(
      /<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i,
      /<meta[^>]*name=["']twitter:title["'][^>]*content=["']([^"']+)["']/i,
      /<title[^>]*>([^<]+)<\/title>/i,
    ) ?? parsed.hostname

  const description = pick(
    /<meta[^>]*property=["']og:description["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]*name=["']twitter:description["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]*name=["']description["'][^>]*content=["']([^"']+)["']/i,
  )

  const absolutise = (value: string | null): string | null => {
    if (!value) return null
    try {
      return new URL(value, baseUrl).href
    } catch {
      return null
    }
  }

  const imageUrl = absolutise(
    pick(
      /<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i,
      /<meta[^>]*name=["']twitter:image["'][^>]*content=["']([^"']+)["']/i,
    ),
  )

  const faviconUrl =
    absolutise(
      pick(
        /<link[^>]*rel=["'](?:shortcut )?icon["'][^>]*href=["']([^"']+)["']/i,
        /<link[^>]*rel=["']apple-touch-icon["'][^>]*href=["']([^"']+)["']/i,
      ),
    ) ?? `${parsed.origin}/favicon.ico`

  const siteName =
    pick(/<meta[^>]*property=["']og:site_name["'][^>]*content=["']([^"']+)["']/i) ?? parsed.hostname

  return {
    url: baseUrl,
    title: decodeHtmlEntities(title),
    description: description ? decodeHtmlEntities(description) : null,
    imageUrl,
    faviconUrl,
    siteName: decodeHtmlEntities(siteName),
    type: pick(/<meta[^>]*property=["']og:type["'][^>]*content=["']([^"']+)["']/i) ?? 'website',
  }
}

export interface MetadataDeps {
  fetchImpl: FetchLike
  resolve: Resolver
  /** Injected so the budget is testable without waiting. */
  now?: () => number
  limits?: MetadataLimits
  /** Injected so the abort path is testable. Defaults to AbortController. */
  makeAbortSignal?: (ms: number) => { signal?: AbortSignal; cancel: () => void }
}

function defaultAbort(ms: number): { signal?: AbortSignal; cancel: () => void } {
  const controller = new AbortController()
  const id = setTimeout(() => controller.abort(), ms)
  return { signal: controller.signal, cancel: () => clearTimeout(id) }
}

/**
 * Validate, walk the redirects validating each hop, read a bounded body, parse.
 *
 * Every exit is a typed failure. Notably there is NO "return partial metadata
 * built from the hostname" fallback: the previous version answered a refused
 * or failed fetch with `{title: hostname}` and HTTP 200, which made a blocked
 * destination indistinguishable from a reachable one to the caller and to a
 * reader of the logs. The browser hook already builds that fallback itself.
 */
export async function fetchUrlMetadata(
  rawUrl: unknown,
  deps: MetadataDeps,
): Promise<MetadataResult> {
  const limits = deps.limits ?? DEFAULT_LIMITS
  const now = deps.now ?? (() => Date.now())
  const makeSignal = deps.makeAbortSignal ?? defaultAbort
  const startedAt = now()
  const hops: string[] = []

  let current = rawUrl
  for (let hop = 0; hop <= limits.maxRedirects; hop++) {
    const check = await validateOutboundUrl(current, deps.resolve)
    if (!check.ok) {
      return { ok: false, failure: { kind: 'rejected', reason: check.reason, detail: check.detail } }
    }
    hops.push(check.url)

    const remaining = limits.totalTimeoutMs - (now() - startedAt)
    if (remaining <= 0) {
      return { ok: false, failure: { kind: 'timeout', detail: 'budget exhausted before request' } }
    }

    const abort = makeSignal(remaining)
    let response: Awaited<ReturnType<FetchLike>>
    try {
      response = await deps.fetchImpl(check.url, {
        redirect: 'manual',
        signal: abort.signal,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      })
    } catch (err) {
      const name = (err as { name?: string })?.name
      const detail = String((err as { message?: unknown })?.message ?? err)
      return {
        ok: false,
        failure: name === 'AbortError' ? { kind: 'timeout', detail } : { kind: 'fetch_failed', detail },
      }
    } finally {
      abort.cancel()
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) {
        return { ok: false, failure: { kind: 'upstream_status', status: response.status } }
      }
      if (hop === limits.maxRedirects) {
        return {
          ok: false,
          failure: { kind: 'too_many_redirects', detail: `more than ${limits.maxRedirects} hops` },
        }
      }
      // Resolved against the hop we are on, then re-validated at the top of
      // the next iteration. This is the check the old version did not have.
      try {
        current = new URL(location, check.url).toString()
      } catch {
        return { ok: false, failure: { kind: 'rejected', reason: 'malformed_url', detail: 'bad Location' } }
      }
      continue
    }

    if (!response.ok) {
      return { ok: false, failure: { kind: 'upstream_status', status: response.status } }
    }

    const contentType = response.headers.get('content-type')
    if (!contentTypeAllowed(contentType)) {
      return { ok: false, failure: { kind: 'content_type', detail: contentType ?? '(absent)' } }
    }

    if (!response.body) {
      return { ok: false, failure: { kind: 'fetch_failed', detail: 'no response body' } }
    }

    let html: string
    try {
      html = await readCapped(response.body, limits.maxBodyBytes)
    } catch (err) {
      const name = (err as { name?: string })?.name
      const detail = String((err as { message?: unknown })?.message ?? err)
      return {
        ok: false,
        failure: name === 'AbortError' ? { kind: 'timeout', detail } : { kind: 'fetch_failed', detail },
      }
    }

    return { ok: true, metadata: parseMetadata(html, check.url), hops }
  }

  return {
    ok: false,
    failure: { kind: 'too_many_redirects', detail: `more than ${limits.maxRedirects} hops` },
  }
}
