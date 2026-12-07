/**
 * The canonical authority asks the basis gate, and refuses on a declared
 * mismatch.
 *
 * ── The defect ───────────────────────────────────────────────────────────
 *
 * Measured on production 2026-12-03. Ten held positions where
 * `price_history_cache` holds a SPLIT-ADJUSTED close and
 * `portfolio_holdings.shares` holds an UNADJUSTED share count:
 *
 *   BKNG   book 4,985.00   close 151.18   32.97x   546 sh -> $82,544
 *                                                  (book value $2,721,810)
 *   NFLX   book   780.20   close  60.29   12.94x
 *   NOW    book   942.30   close  89.64   10.51x
 *   ... and DECK, TTD, LULU, HUBS, NET, AMD, AVB
 *
 * Neither number is wrong about itself. Multiplying them together is a
 * category error, wrong by exactly the split factor, and because a weight
 * divides by the book total it corrupts every OTHER line in the same book.
 *
 * ── Why this file exists in ADDITION to basis-compatibility.test.ts ──────
 *
 * That file proves the predicate decides correctly. It proved nothing about
 * whether anything ASKS it, and on 2026-12-07 a repository-wide search for
 * both of its exports returned only its own test: the predicate had zero
 * production callers for four days while being reported as a shipped gate.
 *
 * `CLAUDE.md` records this exact class ("a source regex passed while search
 * was dead"), so this file asserts BEHAVIOUR through the production
 * entry points -- `markFor` and `buildBook` -- and never imports the
 * predicate. If the call inside `markFor` is removed, these tests fail.
 *
 * ── The deliberate limit, asserted rather than assumed ───────────────────
 *
 * `price_basis` is absent on every cached close until `20261203020000` is
 * applied and the backfill runs. The gate therefore refuses only where the
 * cache DECLARED a basis, and the no-regression case below pins that: an
 * undeclared basis must still value the line, because refusing there would
 * mark every non-cash position in the product unpriced.
 */
import { describe, it, expect } from 'vitest'
import { buildBook, markFor, type HoldingRow, type BookMarks } from '../holdings'
import type { CachedClose } from '../../outcomes/current-price'

const DAY = 86_400_000
// One clock reading for the whole file. Two `Date.now()` calls a millisecond
// apart have reddened CI in this repo before.
const NOW = Date.UTC(2026, 11, 4, 16, 0, 0)
const ymd = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString().slice(0, 10)

const BOOK = 'pf-concentrated-quality'

function row(
  assetId: string,
  symbol: string,
  shares: number,
  bookPrice: number | null,
  markedDaysAgo = 186,
): HoldingRow {
  return {
    portfolio_id: BOOK,
    asset_id: assetId,
    shares,
    price: bookPrice,
    cost: bookPrice,
    date: ymd(markedDaysAgo),
    assets: { id: assetId, symbol, company_name: symbol, sector: 'Technology' },
  }
}

const marks = (entries: Record<string, CachedClose>): BookMarks => ({
  closes: new Map(Object.entries(entries)),
  now: NOW,
})

// The real production pair, to the cent, from the measurement above.
const BKNG = row('a-bkng', 'BKNG', 546, 4985.0)
const close = (
  c: number,
  priceBasis?: CachedClose['priceBasis'],
  daysAgo = 1,
): CachedClose => ({ close: c, date: ymd(daysAgo), ...(priceBasis !== undefined ? { priceBasis } : {}) })

describe('markFor asks the basis gate', () => {
  it('refuses a split-adjusted close against an as-recorded share count', () => {
    const mark = markFor(BKNG, 'BKNG', marks({ BKNG: close(150.5, 'split_adjusted') }), NOW)

    expect(mark.priced).toBe(false)
    expect(mark.price).toBe(0)
    expect(mark.basis.compatibility).toBe('unknown')
    expect(mark.basis.code).toBe('adjusted_price_vs_as_recorded_quantity')
    expect(mark.basis.usableForActionable).toBe(false)
    expect(mark.concern).toMatch(/different bases/i)
  })

  it('refuses a dividend-adjusted close, which is never a quote', () => {
    const mark = markFor(
      BKNG,
      'BKNG',
      marks({ BKNG: close(150.5, 'split_and_dividend_adjusted') }),
      NOW,
    )

    expect(mark.priced).toBe(false)
    expect(mark.basis.compatibility).toBe('incompatible')
    expect(mark.basis.code).toBe('dividend_adjusted_price_is_not_a_quote')
  })

  it('prices a raw close, because raw and as-recorded are the same basis', () => {
    const mark = markFor(BKNG, 'BKNG', marks({ BKNG: close(150.5, 'raw') }), NOW)

    expect(mark.priced).toBe(true)
    expect(mark.price).toBe(150.5)
    expect(mark.origin).toBe('stored_close')
    expect(mark.basis.compatibility).toBe('compatible')
    expect(mark.basis.code).toBe('ok')
  })

  it('refuses an explicitly unknown declared basis', () => {
    const mark = markFor(BKNG, 'BKNG', marks({ BKNG: close(150.5, 'unknown') }), NOW)

    expect(mark.priced).toBe(false)
    expect(mark.basis.code).toBe('price_basis_unknown')
  })

  /*
   * The limit, pinned.
   *
   * Nothing declares a basis today. If this test ever flips to `priced: false`
   * the change has silently unpriced the entire product, which is the failure
   * the staged rollout exists to avoid. The verdict is still reported, so the
   * line is not pretending to be verified.
   */
  it('still values a line whose close declares NO basis, and says so', () => {
    const mark = markFor(BKNG, 'BKNG', marks({ BKNG: close(150.5) }), NOW)

    expect(mark.priced).toBe(true)
    expect(mark.price).toBe(150.5)
    expect(mark.basis.compatibility).toBe('unknown')
    expect(mark.basis.code).toBe('price_basis_unknown')
    expect(mark.basis.usableForActionable).toBe(false)
  })

  it('treats a book mark as self-consistent with its own share count', () => {
    // No close at all, so the carrying value wins. It came from the same
    // upload as `shares`, so the pair is consistent by construction.
    const mark = markFor(BKNG, 'BKNG', { now: NOW }, NOW)

    expect(mark.priced).toBe(true)
    expect(mark.origin).toBe('book_mark')
    expect(mark.basis.compatibility).toBe('compatible')
  })

  it('reports cash as compatible without inventing a local rule', () => {
    const cash = row('a-cash', 'CASH_USD', 250_000, 1)
    const mark = markFor(cash, 'CASH_USD', { now: NOW }, NOW)

    expect(mark.priced).toBe(true)
    expect(mark.basis.compatibility).toBe('compatible')
  })
})

describe('the refusal reaches the book, not just the mark', () => {
  const rows = [
    BKNG,
    row('a-msft', 'MSFT', 1000, 400),
    row('a-cash', 'CASH_USD', 100_000, 1),
  ]

  it('a declared mismatch makes the book incomplete and names the line', () => {
    const book = buildBook(
      BOOK,
      rows,
      marks({ BKNG: close(150.5, 'split_adjusted'), MSFT: close(472.0, 'raw') }),
    )

    expect(book.valuationComplete).toBe(false)
    expect(book.unpricedAssetIds).toEqual(['a-bkng'])

    const bkng = book.positions.find(p => p.assetId === 'a-bkng')!
    expect(bkng.priced).toBe(false)
    expect(bkng.marketValue).toBe(0)
    expect(bkng.basisCode).toBe('adjusted_price_vs_as_recorded_quantity')

    // The point of refusing: the $82,544 figure never enters the denominator,
    // so MSFT's weight is a share of a book that does not contain a number
    // nobody can justify.
    const msft = book.positions.find(p => p.assetId === 'a-msft')!
    expect(msft.priced).toBe(true)
    expect(msft.basisCompatibility).toBe('compatible')
  })

  it('every position carries the verdict, so no surface can read a value blind', () => {
    const book = buildBook(BOOK, rows, marks({ BKNG: close(150.5), MSFT: close(472.0) }))

    for (const p of book.positions) {
      expect(typeof p.basisCode).toBe('string')
      expect(p.basisCode.length).toBeGreaterThan(0)
      expect(['compatible', 'incompatible', 'unknown']).toContain(p.basisCompatibility)
    }
  })

  it('an undeclared basis leaves every number exactly as it was', () => {
    const withBasis = buildBook(BOOK, rows, marks({ BKNG: close(150.5, 'raw'), MSFT: close(472.0, 'raw') }))
    const without = buildBook(BOOK, rows, marks({ BKNG: close(150.5), MSFT: close(472.0) }))

    expect(without.totalValue).toBeCloseTo(withBasis.totalValue, 6)
    expect(without.valuationComplete).toBe(true)
    expect(without.positions.map(p => p.weightPct)).toEqual(
      withBasis.positions.map(p => p.weightPct),
    )
  })
})
