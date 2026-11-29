/**
 * Destination validation for `fetch-url-metadata`.
 *
 * The table below is the point of this file. Each row is a URL that the
 * blocklist shipped in the repository before 2026-11-29 would have ACCEPTED,
 * because that check compared `parsed.hostname` against five strings and one
 * RFC1918 regex, and a hostname can spell a loopback address in four bases,
 * wrap it in IPv6 brackets, or not be an address at all.
 *
 * Asserting behaviour, not source text: every case drives the real
 * `validateOutboundUrl` with an injected resolver.
 */
import { describe, expect, it } from 'vitest'
import {
  checkUrlShape,
  isBlockedAddress,
  parseAddress,
  parseIpv4,
  parseIpv6,
  validateOutboundUrl,
} from '../../../../supabase/functions/_shared/outbound-url'

const noResolve = async () => {
  throw new Error('resolver must not be reached for a literal address')
}
const resolvesTo = (...addrs: string[]) => async () => addrs

describe('literal-address spellings the old blocklist missed', () => {
  const vectors: [string, string][] = [
    ['http://2130706433/', '127.0.0.1 as a 32-bit decimal'],
    ['http://0x7f000001/', '127.0.0.1 in hex'],
    ['http://017700000001/', '127.0.0.1 in octal'],
    ['http://127.1/', 'two-part dotted loopback'],
    ['http://127.0.1/', 'three-part dotted loopback'],
    ['http://[::1]/', 'IPv6 loopback, brackets included in hostname'],
    ['http://[::ffff:127.0.0.1]/', 'IPv4-mapped IPv6 loopback'],
    ['http://[::ffff:7f00:1]/', 'IPv4-mapped loopback in hex groups'],
    ['http://[0:0:0:0:0:ffff:169.254.169.254]/', 'IPv4-mapped link-local'],
    ['http://2852039166/', '169.254.169.254 as a decimal'],
    ['http://[fd00::1]/', 'IPv6 unique-local'],
    ['http://[fe80::1]/', 'IPv6 link-local'],
    ['http://[64:ff9b::7f00:1]/', 'NAT64-wrapped loopback'],
    ['http://100.64.0.1/', 'CGNAT space'],
    ['http://192.0.0.1/', 'IETF protocol assignments'],
    ['http://255.255.255.255/', 'broadcast'],
    ['http://224.0.0.1/', 'multicast'],
  ]

  for (const [url, why] of vectors) {
    it(`refuses ${url} (${why})`, async () => {
      const r = await validateOutboundUrl(url, noResolve)
      expect(r.ok, `${url} was accepted`).toBe(false)
      if (!r.ok) expect(r.reason).toBe('address_blocked')
    })
  }
})

describe('reserved names, which no range test can catch', () => {
  for (const url of [
    'http://localhost/',
    'http://LOCALHOST/',
    'http://metadata.google.internal/',
    'http://anything.internal/',
    'http://db.cluster.local/',
    'http://printer.lan/',
    'http://host.home.arpa/',
    'http://box.localdomain/',
    'http://thing.local./',
  ]) {
    it(`refuses ${url}`, async () => {
      const r = await validateOutboundUrl(url, noResolve)
      expect(r.ok, `${url} was accepted`).toBe(false)
      if (!r.ok) expect(r.reason).toBe('host_name_reserved')
    })
  }

  it('does not refuse a public name that merely ends in those letters', async () => {
    const r = await validateOutboundUrl('https://myinternal.com/a', resolvesTo('93.184.216.34'))
    expect(r.ok).toBe(true)
  })
})

describe('scheme, port and userinfo', () => {
  it('refuses a non-http scheme', async () => {
    for (const u of ['file:///etc/passwd', 'gopher://x.example/', 'ftp://x.example/', 'data:text/html,hi']) {
      const r = await validateOutboundUrl(u, resolvesTo('93.184.216.34'))
      expect(r.ok, u).toBe(false)
      if (!r.ok) expect(r.reason).toBe('scheme_not_allowed')
    }
  })

  it('refuses a non-web port, so this is not a port scanner', async () => {
    const r = await validateOutboundUrl('http://example.com:11211/', resolvesTo('93.184.216.34'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('port_not_allowed')
  })

  it('allows the default web ports', async () => {
    for (const u of ['http://example.com/', 'http://example.com:80/', 'https://example.com:443/']) {
      const r = await validateOutboundUrl(u, resolvesTo('93.184.216.34'))
      expect(r.ok, u).toBe(true)
    }
  })

  it('refuses userinfo, which both leaks a credential and misreads the host', async () => {
    const r = await validateOutboundUrl('http://expected.example@evil.example/', resolvesTo('93.184.216.34'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('credentials_in_url')
  })

  it('refuses a relative or unparseable URL', async () => {
    for (const u of ['/just/a/path', 'not a url', '', null, 42]) {
      const r = await validateOutboundUrl(u, resolvesTo('93.184.216.34'))
      expect(r.ok, String(u)).toBe(false)
      if (!r.ok) expect(r.reason).toBe('malformed_url')
    }
  })
})

describe('resolve-then-check', () => {
  it('refuses a public name that resolves to a private address', async () => {
    const r = await validateOutboundUrl('https://rebind.example/', resolvesTo('10.0.0.5'))
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toBe('address_blocked')
      expect(r.detail).toContain('rebind.example resolves to 10.0.0.5')
    }
  })

  it('refuses when ANY answer is blocked, not only the first', async () => {
    const r = await validateOutboundUrl('https://mixed.example/', resolvesTo('93.184.216.34', '169.254.169.254'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('address_blocked')
  })

  it('refuses a name with no addresses', async () => {
    const r = await validateOutboundUrl('https://nx.example/', resolvesTo())
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('dns_unresolved')
  })

  it('refuses when the resolver throws, rather than proceeding unchecked', async () => {
    const r = await validateOutboundUrl('https://broken.example/', async () => {
      throw new Error('SERVFAIL')
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('dns_unresolved')
  })

  it('refuses an answer it cannot parse, instead of clearing it', async () => {
    const r = await validateOutboundUrl('https://weird.example/', resolvesTo('not-an-address'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('address_blocked')
  })

  it('accepts a public name resolving only to public addresses', async () => {
    const r = await validateOutboundUrl('https://example.com/article', resolvesTo('93.184.216.34', '2606:2800:220:1::1'))
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.host).toBe('example.com')
      expect(r.addresses).toEqual(['93.184.216.34', '2606:2800:220:1::1'])
    }
  })

  it('does not resolve a public literal: the shape check already settled it', async () => {
    const r = await validateOutboundUrl('http://93.184.216.34/x', noResolve)
    expect(r.ok).toBe(true)
  })
})

describe('the parsers themselves', () => {
  it('parses every IPv4 spelling to the same bytes', () => {
    const expected = [127, 0, 0, 1]
    for (const form of ['127.0.0.1', '2130706433', '0x7f000001', '017700000001', '127.1', '127.0.1']) {
      expect(parseIpv4(form)?.bytes, form).toEqual(expected)
    }
  })

  it('rejects out-of-range and non-numeric parts', () => {
    for (const form of ['256.0.0.1', '1.2.3.4.5', 'example.com', '1.2.3.4.', '']) {
      expect(parseIpv4(form), form).toBeNull()
    }
  })

  it('errs toward "this is a literal" on a malformed octal, which is the safe direction', () => {
    /*
     * `09` is not valid octal, and inet_aton would refuse the whole host. This
     * parser falls through to decimal and reads it as 9. That is deliberate:
     * returning non-null means "treat the host as an address and range-check
     * it", so a permissive parse can only ever cause an extra range check,
     * never skip one. The failure mode of the opposite choice is the bug this
     * module exists to fix.
     */
    expect(parseIpv4('0177.0.0.09')?.bytes).toEqual([127, 0, 0, 9])
    expect(isBlockedAddress(parseIpv4('0177.0.0.09')!)).toBe(true)
  })

  it('parses IPv6 with and without brackets, compression and zone ids', () => {
    // Indexed from 15 rather than `.at(-1)`: tsconfig.app.json's lib target
    // predates Array.prototype.at, and a test that only runs under Vitest's
    // own transform would hide that from `npm run typecheck`.
    expect(parseIpv6('[::1]')?.bytes[15]).toBe(1)
    expect(parseIpv6('::1')?.bytes[15]).toBe(1)
    expect(parseIpv6('fe80::1%eth0')?.bytes[0]).toBe(0xfe)
    expect(parseIpv6('2606:2800:220:1:248:1893:25c8:1946')?.bytes[0]).toBe(0x26)
    expect(parseIpv6('example.com')).toBeNull()
  })

  it('judges a public address public', () => {
    expect(isBlockedAddress(parseAddress('93.184.216.34')!)).toBe(false)
    expect(isBlockedAddress(parseAddress('2606:2800:220:1::1')!)).toBe(false)
    expect(isBlockedAddress(parseAddress('8.8.8.8')!)).toBe(false)
  })
})

describe('checkUrlShape is usable on a redirect Location before spending a resolution', () => {
  it('marks a name as needing resolution and a literal as settled', () => {
    const name = checkUrlShape('https://example.com/')
    expect(name.ok && name.addresses).toEqual([])
    const literal = checkUrlShape('https://93.184.216.34/')
    expect(literal.ok && literal.addresses).toEqual(['93.184.216.34'])
  })
})
