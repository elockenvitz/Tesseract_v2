import { describe, it, expect, vi } from 'vitest'

/**
 * The logo path must never leave our origin, and "no logo" must mean no icon.
 *
 * Both are security properties, not cosmetic ones. A request to the provider
 * keyed on a ticker transmits that ticker; an invented monogram dresses
 * absent data up as present data. These tests exist so neither can come back
 * by accident.
 */
vi.mock('../manifest.json', () => ({
  default: { tickers: ['NVDA', 'AAPL', 'MSFT'], acquiredAt: '2026-12-18T00:00:00Z' },
}))

const { localLogoSrc, logoCount, EXCHANGE_SUFFIX } = await import('../local-logos')

describe('logos are served from our own origin, or not at all', () => {
  it('resolves a held ticker to a local path', () => {
    expect(localLogoSrc('NVDA')).toBe('/logos/NVDA.png')
  })

  it('never produces an off-origin URL', () => {
    /* Guards a well-meaning edit to `img.logo.dev/ticker/${symbol}`, which
       would transmit every ticker a user opens to a third party. */
    for (const t of ['NVDA', 'AAPL', 'MSFT']) {
      const src = localLogoSrc(t)!
      expect(src.startsWith('/logos/')).toBe(true)
      expect(src).not.toMatch(/^https?:/)
      expect(src).not.toContain('logo.dev')
    }
  })

  it('returns null for a security we hold no logo for', () => {
    /* Null is the no-icon instruction. Anything truthy puts a placeholder
       back on the screen. */
    expect(localLogoSrc('ANT')).toBeNull()
    expect(localLogoSrc('BRK.B')).toBeNull()
  })

  it('returns null for absent, empty and whitespace symbols', () => {
    expect(localLogoSrc(null)).toBeNull()
    expect(localLogoSrc(undefined)).toBeNull()
    expect(localLogoSrc('')).toBeNull()
    expect(localLogoSrc('   ')).toBeNull()
  })

  it('matches case-insensitively, since callers pass raw symbols', () => {
    expect(localLogoSrc('nvda')).toBe('/logos/NVDA.png')
    expect(localLogoSrc(' Aapl ')).toBe('/logos/AAPL.png')
  })

  it('knows the manifest it was built from', () => {
    expect(logoCount()).toBe(3)
  })

  it('carries exchange suffixes for acquisition-time resolution', () => {
    expect(EXCHANGE_SUFFIX.LSE).toBe('.L')
    expect(EXCHANGE_SUFFIX.XTKS).toBe('.T')
  })
})
