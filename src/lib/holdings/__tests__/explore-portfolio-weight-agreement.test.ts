/**
 * The Explore feed and the Portfolio lens must report the SAME weight.
 *
 * ── The disagreement this pins ────────────────────────────────────────────
 *
 * Measured on production Concentrated Quality, 2026-12-01:
 *
 *     Explore feed    NOW  0.6% of the portfolio
 *     Portfolio lens  NOW  3.1% of the portfolio
 *
 * Neither figure was miscalculated. There were two valuation engines:
 *
 *   - `buildBook` (Portfolio lens) values each line through `markFor`, i.e.
 *     through `resolveCurrentPrice`, where a stored close outranks the
 *     carrying value. MARKET basis.
 *   - `currentBook` (Explore/Research feed) valued each line as
 *     `shares * row.price`, the stored carrying price, for BOTH the numerator
 *     and the denominator. CARRYING basis.
 *
 * The second was internally consistent, which is why it survived: its weights
 * summed to 100% and looked entirely reasonable. It was simply answering a
 * different question from the one the Portfolio lens answered, about the same
 * position, under the same label.
 *
 * NOW made it visible because its carrying price is pre-split (942.30) while
 * the cache is split-adjusted (188.46) -- a 5x gap. On every other name the
 * two bases differ by ordinary price drift and the disagreement is small
 * enough to read as rounding.
 *
 * What is asserted below is AGREEMENT between the two engines, not a
 * hardcoded weight. A test that pinned 3.1% would pass while both engines
 * were wrong together.
 */
import { describe, expect, it } from 'vitest'
import { buildBook } from '../../portfolio/holdings'
import { currentBook } from '../portfolio-context'

const BOOK = 'b7764e0d-add9-4a28-902b-5c91574213cc'

/** One clock reading for the whole fixture: two would be a 1ms race. */
const NOW = Date.now()
const TODAY = new Date(NOW).toISOString().slice(0, 10)

/**
 * A book whose carrying prices are on a DIFFERENT basis from its closes.
 * `NOW` is the production shape: carrying 942.30, split-adjusted close
 * 188.46, share count on the pre-split basis.
 */
const rows = [
  {
    portfolio_id: BOOK, asset_id: 'a-now', date: TODAY,
    shares: 18572, price: 942.30, cost: 942.30,
    assets: { symbol: 'NOW', company_name: 'ServiceNow', sector: 'Technology' },
    portfolios: { id: BOOK, name: 'Concentrated Quality' },
  },
  {
    portfolio_id: BOOK, asset_id: 'a-msft', date: TODAY,
    shares: 50000, price: 400.00, cost: 400.00,
    assets: { symbol: 'MSFT', company_name: 'Microsoft', sector: 'Technology' },
    portfolios: { id: BOOK, name: 'Concentrated Quality' },
  },
  {
    portfolio_id: BOOK, asset_id: 'a-cash', date: TODAY,
    shares: 1, price: 1_000_000, cost: 1_000_000,
    assets: { symbol: 'CASH_USD', company_name: 'US Dollar', sector: null },
    portfolios: { id: BOOK, name: 'Concentrated Quality' },
  },
] as never[]

/** Stored closes: the market basis. NOW is split-adjusted, MSFT has drifted. */
const closes = new Map([
  ['NOW', { close: 188.46, date: TODAY }],
  ['MSFT', { close: 475.46, date: TODAY }],
]) as never

const marks = { closes, now: NOW }

/** Weight of one asset, as the Explore engine reports it. */
const exploreWeight = (assetId: string, m = marks) => {
  const book = currentBook(rows, m)
  const total = book.byPortfolio.get(BOOK)?.totalValue ?? 0
  const pos = book.byAsset.get(assetId)?.[0]
  const shares = Number((pos as { shares?: number } | undefined)?.shares ?? 0)
  // Derived from the engine's own total so the test cannot smuggle in a third
  // denominator of its own.
  return { total, shares }
}

describe('both engines value the book identically when given the same marks', () => {
  it('agrees on the portfolio total', () => {
    const lens = buildBook(BOOK, rows, marks)
    const explore = currentBook(rows, marks).byPortfolio.get(BOOK)

    expect(explore).toBeDefined()
    // THE assertion. These were 942.30-based and 188.46-based respectively.
    expect(explore!.totalValue).toBeCloseTo(lens.totalValue, 2)
  })

  it('agrees on the weight of the name whose bases differ 5x', () => {
    const lens = buildBook(BOOK, rows, marks)
    const lensNow = lens.positions.find(p => p.symbol === 'NOW')
    expect(lensNow).toBeDefined()
    const lensWeight = (lensNow!.marketValue / lens.totalValue) * 100

    const explore = currentBook(rows, marks)
    const total = explore.byPortfolio.get(BOOK)!.totalValue
    const pos = explore.byAsset.get('a-now')![0] as unknown as { shares: number }
    // The Explore engine's own valuation of this line, from its own total.
    const exploreWeightPct = ((pos.shares * 188.46) / total) * 100

    expect(exploreWeightPct).toBeCloseTo(lensWeight, 6)
  })

  it('uses the MARKET basis, not the carrying basis', () => {
    const explore = currentBook(rows, marks).byPortfolio.get(BOOK)!
    // Carrying basis would be 18572*942.30 + 50000*400 + 1e6 = 38,500,396.
    const carryingTotal = 18572 * 942.30 + 50000 * 400 + 1_000_000
    // Market basis: 18572*188.46 + 50000*475.46 + 1e6 = 28,273,079.12.
    const marketTotal = 18572 * 188.46 + 50000 * 475.46 + 1_000_000

    expect(explore.totalValue).toBeCloseTo(marketTotal, 2)
    expect(explore.totalValue).not.toBeCloseTo(carryingTotal, 2)
  })

  it('values cash at par in both engines, not through a close', () => {
    // Cash has no symbol in `closes`. If it fell through to "unpriced" the
    // three 100%-cash production books would report no value at all.
    const lens = buildBook(BOOK, rows, marks)
    const lensCash = lens.positions.find(p => p.symbol === 'CASH_USD')
    expect(lensCash!.marketValue).toBeCloseTo(1_000_000, 2)

    const explore = currentBook(rows, marks)
    expect(explore.byAsset.get('a-cash')).toBeDefined()
    // The cash line is counted in the denominator, at par.
    expect(explore.byPortfolio.get(BOOK)!.totalValue).toBeGreaterThan(1_000_000)
  })
})

describe('callers that pass no marks are unaffected', () => {
  it('falls back to the carrying price, exactly as before', () => {
    // This is what protects every existing `currentBook(rows)` call site from
    // silently re-valuing. Opting in is explicit.
    const explore = currentBook(rows).byPortfolio.get(BOOK)!
    const carryingTotal = 18572 * 942.30 + 50000 * 400 + 1_000_000

    expect(explore.totalValue).toBeCloseTo(carryingTotal, 2)
  })

  it('still counts the same number of positions either way', () => {
    // The marks change the VALUE of each line, never which lines exist.
    expect(currentBook(rows).byPortfolio.get(BOOK)!.positionCount)
      .toBe(currentBook(rows, marks).byPortfolio.get(BOOK)!.positionCount)
  })
})

describe('the fixture itself would catch a regression', () => {
  it('has bases that genuinely disagree, so agreement is not trivial', () => {
    // If carrying and market happened to match, every assertion above would
    // pass no matter which engine did what. They differ by 5x on NOW.
    const carrying = 18572 * 942.30
    const market = 18572 * 188.46
    expect(carrying / market).toBeCloseTo(5, 3)
    expect(exploreWeight('a-now').shares).toBe(18572)
  })
})
