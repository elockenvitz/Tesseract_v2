/**
 * Destination validation for an Edge Function that fetches a URL the caller
 * supplied.
 *
 * ── Why a string blocklist is not enough ─────────────────────────────────
 *
 * The version of `fetch-url-metadata` committed before this module checked
 * `parsed.hostname` against a five-entry string list plus one regex for the
 * RFC1918 ranges. Every one of these reaches a loopback or link-local address
 * straight through that check, because the hostname never spells the address
 * the way the list expects:
 *
 *     http://2130706433/            127.0.0.1 as a 32-bit decimal
 *     http://0x7f000001/            the same in hex
 *     http://017700000001/          the same in octal
 *     http://127.1/                 a two-part dotted form Postgres-era
 *                                   resolvers still accept
 *     http://[::1]/                 the hostname is "[::1]" with brackets, so
 *                                   an === against '::1' misses it
 *     http://[::ffff:127.0.0.1]/    IPv4-mapped IPv6
 *     http://metadata.google.internal/   a NAME, so no IP check fires at all
 *     http://a.internal/                 ditto
 *     http://public.example/ -> 302 -> http://169.254.169.254/
 *                                   validated once, then followed anywhere,
 *                                   because `fetch` follows redirects by
 *                                   default and nothing re-checked the hop
 *
 * So validation happens in two places that cannot be skipped: the host is
 * normalised to BYTES before any range test, and every redirect hop is run
 * through the same function again.
 *
 * ── What this module cannot do, stated rather than implied ───────────────
 *
 * `resolveThenCheck` asks the injected resolver for the addresses a name
 * currently maps to and refuses the request if any of them is blocked. The
 * fetch that follows resolves the name AGAIN inside the runtime, so a resolver
 * that returns a public address to us and a private one microseconds later
 * (DNS rebinding) is not closed by this. Closing it needs a fetch that can be
 * pinned to an already-resolved address, which Deno's `fetch` does not expose:
 * there is no `lookup` hook and no connect-to-IP-with-this-Host option.
 *
 * That residual is the reason the calling function (a) admits only verified
 * signed-in users, (b) rate-limits per user, (c) refuses redirects to blocked
 * destinations, (d) caps body size and time, and (e) carries a kill switch.
 * It is narrowed, not eliminated, and `fetch-url-metadata/index.ts` says so in
 * its header. Do not describe this module as SSRF-proof.
 *
 * Deliberately free of Deno, DNS and network APIs: the resolver is injected,
 * so every vector above is exercised from vitest without a network. Same
 * reasoning as `publishable-key.ts` and `verified-user.ts`.
 */

/** Only these two schemes. `file:`, `gopher:`, `ftp:`, `data:` are refused. */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:'])

/**
 * Only the default web ports.
 *
 * An arbitrary port turns a metadata fetcher into a port scanner: the
 * difference between a connection refused and a timeout is already a signal,
 * and it is a signal about the network this function runs in. There is no
 * legitimate article URL in this product on port 11211.
 */
const ALLOWED_PORTS = new Set(['', '80', '443'])

/**
 * Names that never denote an internet host. Matched as an exact name or as a
 * dot-suffix, so `foo.internal` and `internal` both match but `myinternal.com`
 * does not.
 */
const BLOCKED_HOST_SUFFIXES = [
  'localhost',
  'local',
  'internal',
  'intranet',
  'lan',
  'home.arpa',
  'cluster.local',
  'localdomain',
]

export type RejectReason =
  | 'malformed_url'
  | 'scheme_not_allowed'
  | 'port_not_allowed'
  | 'credentials_in_url'
  | 'host_missing'
  | 'host_name_reserved'
  | 'address_blocked'
  | 'dns_unresolved'

export type UrlCheck =
  | { ok: true; url: string; host: string; addresses: string[] }
  | { ok: false; reason: RejectReason; detail: string }

/** An IPv4 or IPv6 address as its raw bytes. */
interface ParsedAddress {
  family: 4 | 6
  bytes: number[]
}

/** One number in any of the four bases a URL host may legally use. */
function parseNumericPart(part: string): number | null {
  if (part === '') return null
  let value: number
  if (/^0[xX][0-9a-fA-F]+$/.test(part)) value = parseInt(part.slice(2), 16)
  else if (/^0[0-7]+$/.test(part)) value = parseInt(part.slice(1), 8)
  else if (/^[0-9]+$/.test(part)) value = parseInt(part, 10)
  else return null
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

/**
 * An IPv4 host in any of the forms a resolver accepts: `a.b.c.d`, `a.b.c`,
 * `a.b`, and the bare 32-bit `a`, each part in decimal, octal or hex.
 *
 * This is the function that catches `2130706433`, `0x7f000001`,
 * `017700000001` and `127.1`. The naive dotted-quad regex catches none of
 * them, which is why the previous blocklist did not either.
 */
export function parseIpv4(host: string): ParsedAddress | null {
  const parts = host.split('.')
  if (parts.length === 0 || parts.length > 4) return null

  const nums: number[] = []
  for (const p of parts) {
    const n = parseNumericPart(p)
    if (n === null) return null
    nums.push(n)
  }

  // Every part but the last must fit in one byte; the last absorbs the rest.
  for (let i = 0; i < nums.length - 1; i++) if (nums[i] > 0xff) return null

  const lastMax = Math.pow(256, 4 - (nums.length - 1))
  const last = nums[nums.length - 1]
  if (last >= lastMax) return null

  let value = 0
  for (let i = 0; i < nums.length - 1; i++) value += nums[i] * Math.pow(256, 3 - i)
  value += last

  return {
    family: 4,
    bytes: [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff],
  }
}

/** An IPv6 host, with or without the URL brackets, including `::ffff:a.b.c.d`. */
export function parseIpv6(host: string): ParsedAddress | null {
  let text = host
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1)
  // A zone id (`fe80::1%eth0`) is not meaningful to us and must not defeat the
  // prefix test, so it is dropped before parsing.
  const pct = text.indexOf('%')
  if (pct !== -1) text = text.slice(0, pct)
  if (!text.includes(':')) return null

  // A trailing dotted quad is an embedded IPv4 address.
  let tailBytes: number[] | null = null
  const lastColon = text.lastIndexOf(':')
  const tail = text.slice(lastColon + 1)
  if (tail.includes('.')) {
    const v4 = parseIpv4(tail)
    if (!v4) return null
    tailBytes = v4.bytes
    text = text.slice(0, lastColon + 1) + '0:0'
  }

  const halves = text.split('::')
  if (halves.length > 2) return null

  const toGroups = (s: string): number[] | null => {
    if (s === '') return []
    const out: number[] = []
    for (const g of s.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null
      out.push(parseInt(g, 16))
    }
    return out
  }

  const head = toGroups(halves[0])
  const tailGroups = halves.length === 2 ? toGroups(halves[1]) : []
  if (head === null || tailGroups === null) return null

  let groups: number[]
  if (halves.length === 2) {
    const fill = 8 - head.length - tailGroups.length
    if (fill < 0) return null
    groups = [...head, ...new Array(fill).fill(0), ...tailGroups]
  } else {
    if (head.length !== 8) return null
    groups = head
  }

  const bytes: number[] = []
  for (const g of groups) bytes.push((g >> 8) & 0xff, g & 0xff)
  if (tailBytes) {
    bytes[12] = tailBytes[0]
    bytes[13] = tailBytes[1]
    bytes[14] = tailBytes[2]
    bytes[15] = tailBytes[3]
  }
  return { family: 6, bytes }
}

/** Either family, or null when the host is a name rather than an address. */
export function parseAddress(host: string): ParsedAddress | null {
  return parseIpv6(host) ?? parseIpv4(host)
}

/**
 * Is this address one a caller-supplied URL may never reach?
 *
 * Default-deny on everything that is not ordinary public unicast. Reserved and
 * documentation ranges are blocked too: nothing legitimate in this product
 * fetches from 198.51.100.0/24, and leaving them open leaves a probe surface
 * for no gain.
 */
export function isBlockedAddress(addr: ParsedAddress): boolean {
  if (addr.family === 6) {
    const b = addr.bytes
    // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96): judge as IPv4.
    const first10Zero = b.slice(0, 10).every((x) => x === 0)
    if (first10Zero && b[10] === 0xff && b[11] === 0xff) {
      return isBlockedAddress({ family: 4, bytes: b.slice(12) })
    }
    if (first10Zero && b[10] === 0 && b[11] === 0) {
      // ::, ::1 and the deprecated compatible range.
      return true
    }
    // NAT64 well-known prefix 64:ff9b::/96 — an IPv4 destination in disguise.
    if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
      return isBlockedAddress({ family: 4, bytes: b.slice(12) })
    }
    if ((b[0] & 0xfe) === 0xfc) return true                        // fc00::/7 unique local
    if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true        // fe80::/10 link local
    if (b[0] === 0xff) return true                                  // ff00::/8 multicast
    if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true // 2001:db8::/32
    return false
  }

  const [a, b2, c] = addr.bytes
  if (a === 0) return true                                   // 0.0.0.0/8
  if (a === 10) return true                                  // private
  if (a === 127) return true                                 // loopback
  if (a === 169 && b2 === 254) return true                   // link local, incl. 169.254.169.254
  if (a === 172 && b2 >= 16 && b2 <= 31) return true          // private
  if (a === 192 && b2 === 168) return true                   // private
  if (a === 100 && b2 >= 64 && b2 <= 127) return true         // 100.64/10 CGNAT
  if (a === 192 && b2 === 0 && c === 0) return true           // 192.0.0/24 IETF protocol
  if (a === 192 && b2 === 0 && c === 2) return true           // documentation
  if (a === 192 && b2 === 88 && c === 99) return true         // 6to4 relay anycast
  if (a === 198 && (b2 === 18 || b2 === 19)) return true      // 198.18/15 benchmarking
  if (a === 198 && b2 === 51 && c === 100) return true        // documentation
  if (a === 203 && b2 === 0 && c === 113) return true         // documentation
  if (a >= 224) return true                                   // multicast, reserved, broadcast
  return false
}

/** `localhost`, `foo.internal`, `x.cluster.local` — names, so no range test fires. */
export function isReservedHostName(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '')
  return BLOCKED_HOST_SUFFIXES.some((s) => h === s || h.endsWith('.' + s))
}

/**
 * Everything that can be decided from the URL text alone.
 *
 * Separated from the DNS step so the caller can run it on a redirect
 * `Location` before spending a resolution on it, and so the whole table of
 * literal-address vectors is testable without a resolver.
 */
export function checkUrlShape(rawUrl: unknown): UrlCheck {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    return { ok: false, reason: 'malformed_url', detail: 'not a non-empty string' }
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { ok: false, reason: 'malformed_url', detail: 'not a parseable absolute URL' }
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return { ok: false, reason: 'scheme_not_allowed', detail: parsed.protocol }
  }
  if (!ALLOWED_PORTS.has(parsed.port)) {
    return { ok: false, reason: 'port_not_allowed', detail: parsed.port }
  }
  // `http://user:pass@host/` would forward the caller's credentials to the
  // destination, and `http://expected.example@evil.example/` is a classic
  // misread of which host is contacted. Refuse both.
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'credentials_in_url', detail: 'userinfo present' }
  }

  const host = parsed.hostname
  if (!host) return { ok: false, reason: 'host_missing', detail: 'empty hostname' }

  const addr = parseAddress(host)
  if (addr) {
    if (isBlockedAddress(addr)) {
      return { ok: false, reason: 'address_blocked', detail: `literal ${host}` }
    }
    // A public literal needs no resolution.
    return { ok: true, url: parsed.toString(), host, addresses: [host] }
  }

  if (isReservedHostName(host)) {
    return { ok: false, reason: 'host_name_reserved', detail: host }
  }

  // A name that still needs resolveThenCheck. `addresses: []` marks that.
  return { ok: true, url: parsed.toString(), host, addresses: [] }
}

/** Resolves a hostname to address strings. `Deno.resolveDns` is adapted to this. */
export type Resolver = (hostname: string) => Promise<string[]>

/**
 * The full check: shape, then — for a name — every address it resolves to.
 *
 * ALL addresses must pass. A name with one public and one loopback answer is
 * refused, because which one the runtime's own second resolution picks is not
 * ours to choose.
 */
export async function validateOutboundUrl(rawUrl: unknown, resolve: Resolver): Promise<UrlCheck> {
  const shape = checkUrlShape(rawUrl)
  if (!shape.ok) return shape
  if (shape.addresses.length > 0) return shape // a public literal

  let addresses: string[]
  try {
    addresses = await resolve(shape.host)
  } catch (err) {
    return {
      ok: false,
      reason: 'dns_unresolved',
      detail: String((err as { message?: unknown })?.message ?? err),
    }
  }

  if (!addresses || addresses.length === 0) {
    return { ok: false, reason: 'dns_unresolved', detail: 'no addresses' }
  }

  for (const a of addresses) {
    const parsed = parseAddress(a)
    if (!parsed) {
      // An answer we cannot parse is an answer we cannot clear.
      return { ok: false, reason: 'address_blocked', detail: `unparseable answer ${a}` }
    }
    if (isBlockedAddress(parsed)) {
      return { ok: false, reason: 'address_blocked', detail: `${shape.host} resolves to ${a}` }
    }
  }

  return { ok: true, url: shape.url, host: shape.host, addresses }
}
