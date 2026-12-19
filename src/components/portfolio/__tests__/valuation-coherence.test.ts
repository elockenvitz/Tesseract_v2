/**
 * One position, one price.
 *
 * ── The defect this pins ─────────────────────────────────────────────────
 *
 * The Positions table rendered its PRICE column as `q?.price ?? row.price` --
 * the live quote whenever one had arrived -- while market value, unrealised
 * P&L, return % and weight were all computed from `row.price`, the resolved
 * mark produced by `buildBook`. Two marks for one position: one on screen,
 * the other behind every figure next to it.
 *
 * Measured against Brightwater Global Equity on 2026-12-18, every holding
 * read high and not one row reconciled:
 *
 *   AAPL   shown 337.47   used 328.99   $469,235
 *   AMZN   shown 265.80   used 260.22   $359,262
 *   GOOGL  shown 282.12   used 277.59   $273,542
 *   MSFT   shown 448.16   used 442.94   $266,987
 *   AVGO   shown 389.35   used 383.61   $183,922
 *                              top five  $1,552,949
 *
 * A portfolio manager doing the first check anyone does -- shares x price
 * against market value -- found it wrong on every line, with no indication
 * which number to trust.
 *
 * `buildBook` was never the problem: it sets `marketValue = shares * price`
 * and reads `price` off the same mark, so the identity holds by construction
 * there. The table broke it on the way to the screen.
 */
import { describe, it, expect } from 'vitest'
import { buildBook } from '../../../lib/portfolio/holdings'

const PORTFOLIO = 'pf-1'

function holding(symbol: string, shares: number, cost: number, price: number) {
  return {
    id: `h-${symbol}`,
    portfolio_id: PORTFOLIO,
    asset_id: `a-${symbol}`,
    shares: String(shares),
    cost: String(cost),
    price: String(price),
    date: '2026-12-18',
    assets: { symbol, company_name: `${symbol} Inc.`, sector: 'Technology' },
  } as never
}

describe('a position carries one price, not two', () => {
  it('keeps shares x price === marketValue for every position', () => {
    const book = buildBook(PORTFOLIO, [
      holding('AAPL', 55_367, 250.42, 328.99),
      holding('AMZN', 64_384, 219.57, 260.22),
      holding('MSFT', 51_147, 497.41, 442.94),
    ])

    expect(book.positions.length).toBeGreaterThan(0)
    for (const p of book.positions) {
      // The identity the PM checks by hand. Cents of float tolerance only.
      expect(p.shares * p.price).toBeCloseTo(p.marketValue, 2)
    }
  })

  it('derives weight from the same marks it reports', () => {
    const book = buildBook(PORTFOLIO, [
      holding('AAPL', 100, 100, 200),
      holding('AMZN', 100, 100, 300),
    ])

    const total = book.positions.reduce((s, p) => s + p.marketValue, 0)
    expect(total).toBeCloseTo(book.totalValue, 2)

    for (const p of book.positions) {
      expect(p.weightPct).toBeCloseTo((p.marketValue / book.totalValue) * 100, 6)
    }
    // And they add up, which is the second thing a PM checks.
    const sum = book.positions.reduce((s, p) => s + p.weightPct, 0)
    expect(sum).toBeCloseTo(100, 6)
  })

  it('reconciles unrealised P&L against the reported price and cost', () => {
    // The AAPL numbers from the measurement above, at the mark the valuation
    // actually used. Cost basis stays historical by intent.
    const book = buildBook(PORTFOLIO, [holding('AAPL', 55_367, 250.42, 328.99)])
    const p = book.positions[0]

    const costBasis = p.shares * (p.avgCost ?? 0)
    const pnl = p.marketValue - costBasis

    expect(costBasis).toBeCloseTo(13_865_004.14, 0)
    /*
     * 4,350,185 here against the 4,350,462 the application displayed. The
     * $277 is mine, not the app's: 328.99 is the mark recovered from the
     * screen to two decimals, and 55,367 shares multiply that rounding up.
     * Pinned to the dollar at the recovered mark, which is what this test
     * can honestly assert; the identity below is the part that matters.
     */
    expect(pnl).toBeCloseTo(4_350_185, 0)
    expect(pnl / costBasis * 100).toBeCloseTo(31.4, 1)

    // And the identity that failed on screen now holds end to end.
    expect(p.shares * p.price - costBasis).toBeCloseTo(pnl, 2)
  })
})

describe('the table renders the mark it valued with', () => {
  it('does not prefer a live quote in the price column', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/portfolio/tabs/PositionsTab.tsx'),
      'utf-8',
    )
    // Comments explain the fix; they must not be able to satisfy the check.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

    expect(
      code,
      'the price column must render the valuation mark, not `q?.price ?? row.price`',
    ).not.toMatch(/q\?\.price\s*\?\?\s*row\.price/)
  })
})
