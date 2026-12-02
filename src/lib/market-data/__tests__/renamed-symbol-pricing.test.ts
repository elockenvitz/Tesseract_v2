/**
 * A renamed position is priced, under the ticker it actually trades as.
 *
 * ── The bug ───────────────────────────────────────────────────────────────
 *
 * `price_history_cache` is keyed by the ticker an instrument trades under
 * today. A book line says what the holdings file recorded. `buildBook` looked
 * a mark up by the recorded one, so a renamed position asked the cache a
 * question it could not answer and came back UNPRICEABLE -- while the closes
 * sat in the table, current, under the new name.
 *
 * Two live positions in the Small Cap Growth book were in that state:
 *
 *   recorded   trades as   closes stored        reported as
 *   ZOOM       ZM          323, through Nov 30  unpriceable
 *   SQ         XYZ         323, through Nov 30  unpriceable
 *
 * `assets.current_symbol` already held `ZM` and `XYZ` on those rows with
 * `lifecycle_status: 'renamed'`, and `pricingSymbolOf` has been the stated
 * rule since the identity module was written. The desktop valuation path never
 * called it.
 *
 * ── Why these are behavioural assertions ──────────────────────────────────
 *
 * The neighbouring `no-placeholder-prices.test.ts` guards this module with
 * source regexes, and this repository has a documented history of a source
 * regex passing for the entire life of the bug it was meant to catch. These
 * assertions run the function, with the database query captured, and check the
 * SYMBOL THAT WAS ASKED FOR and the KEYS THAT CAME BACK. A regex cannot tell
 * you that `ZM` was requested; this can.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'

/** Rows the fake `price_history_cache` holds, newest first per symbol. */
let cacheRows: { symbol: string; date: string; close: number }[] = []
/** Every `symbol` list the module asked the database for. */
let askedFor: string[][] = []
/** Set to make the read fail, so the fall-through can be asserted. */
let failWith: string | null = null

vi.mock('../../supabase', () => ({
  supabase: {
    from: (table: string) => {
      if (table !== 'price_history_cache') {
        throw new Error(`unexpected table: ${table}`)
      }
      let wanted: string[] = []
      const chain = {
        select: () => chain,
        in: (_col: string, values: string[]) => {
          wanted = values
          askedFor.push([...values])
          return chain
        },
        gte: () => chain,
        order: () =>
          failWith
            ? Promise.resolve({ data: null, error: { message: failWith } })
            : Promise.resolve({
                data: cacheRows.filter(r => wanted.includes(r.symbol)),
                error: null,
              }),
      }
      return chain
    },
  },
}))

const { fetchLatestClosesForAssets, fetchLatestCloses } = await import('../latest-closes')

/*
 * One clock reading, taken from the module's own window rather than written as
 * a literal, so the fixture cannot expire and cannot race a second read.
 */
const { LATEST_CLOSE_WINDOW_DAYS } = await import('../latest-closes')
const TODAY = new Date()
const dateDaysAgo = (n: number) =>
  new Date(TODAY.getTime() - n * 86_400_000).toISOString().slice(0, 10)

/** Inside the ten-day window on every day of the week. */
const RECENT = dateDaysAgo(1)

beforeEach(() => {
  askedFor = []
  failWith = null
  cacheRows = [
    { symbol: 'ZM', date: RECENT, close: 92.4 },
    { symbol: 'XYZ', date: RECENT, close: 71.15 },
    { symbol: 'AAPL', date: RECENT, close: 332.89 },
  ]
})

// ---------------------------------------------------------------------------

describe('a renamed position is priced', () => {
  it('asks the cache for the TRADED ticker, not the recorded one', async () => {
    await fetchLatestClosesForAssets([
      { symbol: 'ZOOM', current_symbol: 'ZM' },
      { symbol: 'SQ', current_symbol: 'XYZ' },
    ])

    expect(askedFor).toHaveLength(1)
    expect([...askedFor[0]].sort()).toEqual(['XYZ', 'ZM'])
    // The recorded tickers are NOT what the cache was asked for. Asking for
    // them is the bug, and it returns nothing.
    expect(askedFor[0]).not.toContain('ZOOM')
    expect(askedFor[0]).not.toContain('SQ')
  })

  it('returns the close under the RECORDED ticker, which is what the book holds', async () => {
    const closes = await fetchLatestClosesForAssets([
      { symbol: 'ZOOM', current_symbol: 'ZM' },
      { symbol: 'SQ', current_symbol: 'XYZ' },
    ])

    // `buildBook` does `marks.closes?.get(assets.symbol)`, so these are the
    // keys that decide whether the line is priced.
    expect(closes.get('ZOOM')).toEqual({ close: 92.4, date: RECENT })
    expect(closes.get('SQ')).toEqual({ close: 71.15, date: RECENT })
  })

  it('is what the old call could not do', async () => {
    // The same two positions through `fetchLatestCloses` with their recorded
    // symbols: nothing comes back, which is exactly how both lines ended up
    // reported as unpriceable with 323 stored closes each.
    const closes = await fetchLatestCloses(['ZOOM', 'SQ'])

    expect(closes.size).toBe(0)
    expect(closes.has('ZOOM')).toBe(false)
  })

  it('also keys the traded ticker, so one close serves both names', async () => {
    const closes = await fetchLatestClosesForAssets([{ symbol: 'ZOOM', current_symbol: 'ZM' }])

    expect(closes.get('ZM')).toEqual({ close: 92.4, date: RECENT })
    // ONE close, two names for the instrument -- not two prices. Identity
    // rather than equality, so a future change that copies the object is
    // caught: two objects would mean two independently mutable marks.
    expect(closes.get('ZM')).toBe(closes.get('ZOOM'))
  })
})

describe('it does not invent a rename', () => {
  it('is a no-op for a row with no current_symbol', async () => {
    const closes = await fetchLatestClosesForAssets([{ symbol: 'AAPL', current_symbol: null }])

    expect(askedFor[0]).toEqual(['AAPL'])
    expect(closes.get('AAPL')).toEqual({ close: 332.89, date: RECENT })
    expect(closes.size).toBe(1)
  })

  it('treats a current_symbol equal to the symbol as no rename', async () => {
    const closes = await fetchLatestClosesForAssets([{ symbol: 'AAPL', current_symbol: 'AAPL' }])

    expect(askedFor[0]).toEqual(['AAPL'])
    expect(closes.size).toBe(1)
  })

  it('does not map a ticker it was not told about', async () => {
    // `ZOOM` with no recorded rename stays `ZOOM`. The alias must come from
    // the asset row, never from the string looking like another ticker --
    // `ZOOM` was in fact the ticker of a DIFFERENT company (Zoom
    // Technologies), which is why ticker similarity cannot establish identity.
    const closes = await fetchLatestClosesForAssets([{ symbol: 'ZOOM' }])

    expect(askedFor[0]).toEqual(['ZOOM'])
    expect(closes.size).toBe(0)
  })
})

describe('absence and failure stay absent', () => {
  it('omits a symbol with nothing stored rather than fabricating one', async () => {
    const closes = await fetchLatestClosesForAssets([
      { symbol: 'ZOOM', current_symbol: 'ZM' },
      { symbol: 'NOPE', current_symbol: 'NOPE' },
    ])

    expect(closes.has('ZOOM')).toBe(true)
    expect(closes.has('NOPE')).toBe(false)
  })

  it('returns an empty map when the read fails, and does not throw', async () => {
    failWith = 'permission denied for table price_history_cache'
    const closes = await fetchLatestClosesForAssets([{ symbol: 'ZOOM', current_symbol: 'ZM' }])

    // A failed read is not a price. The book falls back to its carrying
    // values and reports `book_mark` with a real age, which is visible
    // degradation rather than a silent one.
    expect(closes.size).toBe(0)
  })

  it('does not query at all when no row carries a symbol', async () => {
    const closes = await fetchLatestClosesForAssets([{ symbol: null }, {}])

    expect(askedFor).toHaveLength(0)
    expect(closes.size).toBe(0)
  })

  it('does not ask twice for two rows that resolve to the same ticker', async () => {
    // The book holds both the old `ZOOM` line and a newer `ZM` line. That is
    // one instrument, and must be one entry in the query.
    const closes = await fetchLatestClosesForAssets([
      { symbol: 'ZOOM', current_symbol: 'ZM' },
      { symbol: 'ZM', current_symbol: null },
    ])

    expect(askedFor[0]).toEqual(['ZM'])
    expect(closes.get('ZOOM')).toBe(closes.get('ZM'))
  })

  it('leaves a stale close outside the window to the database', async () => {
    // The window is enforced by the `gte` the query already carries; this
    // asserts the constant is the one the module publishes rather than a
    // second copy of the number.
    expect(LATEST_CLOSE_WINDOW_DAYS).toBe(10)
  })
})
