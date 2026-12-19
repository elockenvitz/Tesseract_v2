/**
 * Canonical symbol -> provider symbol, and the two implementations agreeing.
 *
 * ── What this is defending ──────────────────────────────────────────────
 *
 * Yahoo spells a US share class with a hyphen: `BRK-B`, not `BRK.B`. Asking
 * it for the canonical spelling fails -- the single 502 in the staging
 * 38-symbol price warm-up. So the symbol is translated at the egress
 * boundary, and ONLY there.
 *
 * Two properties have to hold, and they pull in opposite directions:
 *
 *   1. the provider gets its own spelling, or there is no price at all;
 *   2. nothing downstream ever sees it. `price_history_cache.symbol` is
 *      joined to `assets.symbol`. A row keyed `BRK-B` matches no asset, so
 *      the price would be fetched, stored, and never found again -- a silent
 *      "no price" on a name whose history is sitting in the table. That is
 *      strictly worse than the 502, because the 502 is visible.
 *
 * ── Why this test imports two files ─────────────────────────────────────
 *
 * There are two Yahoo egress paths and they run on different runtimes:
 * `yahoo-chart-proxy` on Deno and `netlify/functions/quote.mjs` on Node. The
 * Node one cannot import the Deno one, so the rule exists twice. Two copies
 * drift, and the copy that drifts is whichever path is not being looked at --
 * here that would mean the quote shows a price and the history does not, for
 * one ticker, which is close to undiagnosable from the screen.
 *
 * So this file imports BOTH and asserts they return the same answer for every
 * case. A change to one that is not made to the other fails here.
 */
import { describe, expect, it } from 'vitest'

import { toYahooSymbol as edgeMap } from '../../../../supabase/functions/_shared/provider-symbol'
// The Netlify function's own copy. Importing it only defines its handler.
/*
 * `quote/quote.mjs`, not `quote.mjs`. Netlify names a function after its
 * DIRECTORY when one exists, and treats the directory's other files as
 * supporting files rather than as functions of their own. That is the only
 * arrangement in which the type declaration can sit beside the module -- which
 * TypeScript requires to resolve it -- without Netlify reading it as a
 * function named `quote.d` and refusing the whole deploy. The served path is
 * unchanged: `/.netlify/functions/quote`.
 */
import { toYahooSymbol as netlifyMap } from '../../../../netlify/functions/quote/quote.mjs'

/** [canonical, what Yahoo must be asked for, why] */
const CASES: Array<[string, string, string]> = [
  // The case that was broken.
  ['BRK.B', 'BRK-B', 'Berkshire class B: a US share class'],
  ['BRK.A', 'BRK-A', 'the other Berkshire class'],
  ['BF.B', 'BF-B', 'Brown-Forman class B'],
  ['LEN.B', 'LEN-B', 'Lennar class B'],
  ['HEI.A', 'HEI-A', 'Heico class A'],

  // Exchange suffixes. Yahoo spells these with a DOT and keeps them, so
  // rewriting them would break every non-US listing. The single-character
  // ones are the whole reason the rule is a letter SET and not a shape: they
  // are indistinguishable from a share class by shape alone.
  ['BP.L', 'BP.L', 'London: a single-letter EXCHANGE suffix, not a class'],
  ['7203.T', '7203.T', 'Tokyo: single-letter exchange suffix on a numeric ticker'],
  ['SAP.F', 'SAP.F', 'Frankfurt: single-letter exchange suffix'],
  ['ASML.AS', 'ASML.AS', 'Amsterdam: two-character exchange suffix'],
  ['RY.TO', 'RY.TO', 'Toronto'],
  ['NESN.SW', 'NESN.SW', 'Swiss'],
  ['0700.HK', '0700.HK', 'Hong Kong'],
  ['ES=F', 'ES=F', 'a futures symbol'],
  ['EURUSD=X', 'EURUSD=X', 'an FX pair'],

  // Untouched shapes.
  ['AAPL', 'AAPL', 'an ordinary ticker has no dot'],
  ['MSFT', 'MSFT', 'an ordinary ticker'],
  ['^GSPC', '^GSPC', "a caret is Yahoo's own index prefix"],
  ['', '', 'empty in, empty out'],
]

describe('toYahooSymbol translates only a share-class suffix', () => {
  for (const [canonical, expected, why] of CASES) {
    it(`${canonical || '(empty)'} -> ${expected || '(empty)'}: ${why}`, () => {
      expect(edgeMap(canonical)).toBe(expected)
    })
  }

  /** THE regression. */
  it('asks Yahoo for BRK-B, which is the spelling that answers', () => {
    expect(edgeMap('BRK.B')).toBe('BRK-B')
  })

  /**
   * The inverse, and the more dangerous direction. This is the case that
   * failed the first version of the rule ("a dot plus any single letter"):
   * `BP.L` and `7203.T` have exactly the share-class shape and are not share
   * classes. Breaking two working listings to fix one broken one is a worse
   * trade than leaving a class-D share un-translated.
   */
  it('does not mistake a one-letter exchange suffix for a share class', () => {
    expect(edgeMap('BP.L')).toBe('BP.L')
    expect(edgeMap('BP.L')).not.toBe('BP-L')
    expect(edgeMap('7203.T')).toBe('7203.T')
    expect(edgeMap('SAP.F')).toBe('SAP.F')
  })

  /**
   * The documented cost of the narrow set, pinned so it is a decision rather
   * than a surprise: a class beyond C is NOT translated and will fail at the
   * provider, visibly, the way BRK.B did.
   */
  it('leaves a class letter outside A-C alone, failing visibly instead', () => {
    expect(edgeMap('XYZ.D')).toBe('XYZ.D')
    expect(edgeMap('XYZ.K')).toBe('XYZ.K')
  })

  it('leaves whitespace-padded input usable', () => {
    expect(edgeMap('  BRK.B  ')).toBe('BRK-B')
    expect(edgeMap('  AAPL ')).toBe('AAPL')
  })

  it('never returns something containing a dot AND a hyphen', () => {
    // A double translation would produce that, and it matches nothing.
    for (const [canonical] of CASES) {
      const out = edgeMap(canonical)
      expect(out.includes('.') && out.includes('-')).toBe(false)
    }
  })

  it('is idempotent, so a symbol cannot be translated twice', () => {
    for (const [canonical] of CASES) {
      expect(edgeMap(edgeMap(canonical))).toBe(edgeMap(canonical))
    }
  })
})

describe('the two egress paths agree', () => {
  /*
   * Behavioural, not textual. A previous lesson in this repo: a regex over
   * source passed while the thing it described was dead.
   */
  it('returns the same answer from the edge and Netlify implementations', () => {
    for (const [canonical] of CASES) {
      expect(
        netlifyMap(canonical),
        `the Netlify quote path disagrees with the edge proxy on "${canonical}"`,
      ).toBe(edgeMap(canonical))
    }
  })

  it('agrees on shapes no case above covers', () => {
    const extra = [
      'A.B', 'ABCDE.Z', 'X', 'X.', '.B', 'A..B', 'BRK.b', 'brk.b',
      '^DJI', 'ES=F', 'EURUSD=X', '0700.HK', 'A.BC', 'A.BCD',
    ]
    for (const s of extra) {
      expect(netlifyMap(s), `disagreement on "${s}"`).toBe(edgeMap(s))
    }
  })

  it('agrees that a lowercase class suffix is still a class suffix', () => {
    // The proxy upper-cases nothing; the Netlify function upper-cases before
    // calling. Both must handle either, or the two paths diverge on casing.
    expect(edgeMap('brk.b')).toBe('brk-b')
    expect(netlifyMap('brk.b')).toBe('brk-b')
  })
})

describe('the canonical symbol is what gets stored', () => {
  /*
   * The property that makes the translation safe, asserted against the real
   * row builder rather than described in a comment: `dailyClosesFromYahooChart`
   * keys rows on the symbol it was ASKED for. If it ever started reading
   * `meta.symbol` out of the payload, Yahoo's spelling would leak into
   * `price_history_cache` and stop joining to `assets`.
   */
  it('keys cache rows on the requested symbol, not the payload symbol', async () => {
    const { dailyClosesFromYahooChart } = await import(
      '../../../../supabase/functions/_shared/chart-closes'
    )
    const payload = {
      chart: {
        result: [{
          // Yahoo echoes ITS spelling back. This must not reach the row.
          meta: { symbol: 'BRK-B' },
          timestamp: [Math.floor(Date.parse('2026-12-11T00:00:00Z') / 1000)],
          indicators: { quote: [{ close: [512.34] }] },
        }],
      },
    }
    const rows = dailyClosesFromYahooChart('BRK.B', '1d', payload, '2026-12-13')
    expect(rows).toHaveLength(1)
    expect(rows[0].symbol).toBe('BRK.B')
    expect(rows[0].symbol).not.toBe('BRK-B')
  })
})
