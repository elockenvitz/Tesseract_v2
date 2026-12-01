/**
 * `currentHoldings` — the reduction `guard:holdings` now recognises by name.
 *
 * The ratchet in `scripts/holdings-collapse-audit.mjs` treats a block that
 * mentions `currentHoldings` as safe. That is only legitimate while the
 * property behind the name is pinned somewhere, or the guard becomes the
 * rubber stamp its own notes warn about. This is that pin.
 *
 * `currentRows` / `buildBook` / `weightsByAsset` / `largestWeightByAsset` are
 * pinned by `holdings-parity.test.ts`; `currentBook` by
 * `lib/holdings/__tests__/portfolio-context.test.ts`.
 */
import { describe, it, expect } from 'vitest'
import { currentHoldings } from '../currentHoldings'

/**
 * Production, 30 Nov 2026, as the Supabase read returns it: newest first.
 *
 * Global Equity Core held AAPL at 21,701 shares dated the 29th and 8,138
 * dated the 30th, after the trim settled. Concentrated Quality holds the same
 * name on both dates at an unchanged 4,100.
 */
const AAPL_ROWS = [
  { portfolio_id: 'p-gec', asset_id: 'a-aapl', shares: 8138, price: 276.49, date: '2026-11-30' },
  { portfolio_id: 'p-cq', asset_id: 'a-aapl', shares: 4100, price: 276.49, date: '2026-11-30' },
  { portfolio_id: 'p-gec', asset_id: 'a-aapl', shares: 21701, price: 276.49, date: '2026-11-29' },
  { portfolio_id: 'p-cq', asset_id: 'a-aapl', shares: 4100, price: 276.49, date: '2026-11-29' },
]

describe('scope: portfolio-asset — several books, one asset', () => {
  it('returns one row per book, not one per snapshot', () => {
    /* This is the F-012a defect in one assertion: four rows in, two
       positions out. The surfaces rendered four cards. */
    expect(currentHoldings(AAPL_ROWS, 'portfolio-asset')).toHaveLength(2)
  })

  it('keeps the NEWEST share count for each book, not the first-written one', () => {
    const out = currentHoldings(AAPL_ROWS, 'portfolio-asset')
    const gec = out.find(r => r.portfolio_id === 'p-gec')
    expect(gec?.shares).toBe(8138)
    expect(gec?.date).toBe('2026-11-30')
  })

  it('does not collapse a name held in two books into one line', () => {
    const books = currentHoldings(AAPL_ROWS, 'portfolio-asset').map(r => r.portfolio_id)
    expect(new Set(books)).toEqual(new Set(['p-gec', 'p-cq']))
  })

  it('survives a book whose share count did not change between snapshots', () => {
    /* Identical values on two dates are still two rows in the table, and
       still one position. */
    const cq = currentHoldings(AAPL_ROWS, 'portfolio-asset')
      .filter(r => r.portfolio_id === 'p-cq')
    expect(cq).toHaveLength(1)
    expect(cq[0]!.shares).toBe(4100)
  })
})

describe('scope: asset — one book, several assets', () => {
  const BOOK = [
    { portfolio_id: 'p-gec', asset_id: 'a-aapl', shares: 8138, date: '2026-11-30' },
    { portfolio_id: 'p-gec', asset_id: 'a-msft', shares: 5200, date: '2026-11-30' },
    { portfolio_id: 'p-gec', asset_id: 'a-aapl', shares: 21701, date: '2026-11-29' },
    { portfolio_id: 'p-gec', asset_id: 'a-nvda', shares: 900, date: '2026-11-29' },
  ]

  it('keeps one row per asset', () => {
    expect(currentHoldings(BOOK, 'asset')).toHaveLength(3)
  })

  it('keeps a position that is absent from the newest snapshot date', () => {
    /*
     * The documented difference from `latestSnapshotRows`, which keeps the
     * newest DATE and so drops NVDA entirely. Neither is wrong; they answer
     * different questions, and this one answers "what does the book hold".
     */
    const nvda = currentHoldings(BOOK, 'asset').find(r => r.asset_id === 'a-nvda')
    expect(nvda?.shares).toBe(900)
  })

  it('defaults to asset scope', () => {
    expect(currentHoldings(BOOK)).toHaveLength(3)
  })
})

describe('what it refuses to paper over', () => {
  it('trusts the caller s order and does NOT re-sort', () => {
    /*
     * Oldest-first input yields the OLDEST row, deliberately. Re-sorting here
     * would mean a query that forgot `.order('date')` silently produced a
     * plausible answer, and the whole defect class is a reader that looks
     * right while being wrong. This is also why `guard:holdings` still
     * requires the order at the query site.
     */
    const oldestFirst = [...AAPL_ROWS].reverse()
    const gec = currentHoldings(oldestFirst, 'portfolio-asset')
      .find(r => r.portfolio_id === 'p-gec')
    expect(gec?.shares).toBe(21701)
  })

  it('drops a row with no asset_id rather than keying it to empty string', () => {
    const rows = [
      { portfolio_id: 'p-gec', asset_id: null, shares: 1, date: '2026-11-30' },
      { portfolio_id: 'p-gec', asset_id: 'a-aapl', shares: 8138, date: '2026-11-30' },
    ]
    expect(currentHoldings(rows, 'portfolio-asset')).toHaveLength(1)
  })

  it('returns an empty array for null, undefined and empty input', () => {
    expect(currentHoldings(null)).toEqual([])
    expect(currentHoldings(undefined)).toEqual([])
    expect(currentHoldings([])).toEqual([])
  })
})
