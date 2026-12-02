/**
 * ACT AI must report the same portfolio weights the portfolio page shows.
 *
 * ── The production measurement ────────────────────────────────────────────
 *
 * 2026-12-01, Tesseract Demo, Concentrated Quality. Asked for its three
 * largest positions by weight, ACT AI answered:
 *
 *     MSFT 14.5%,  COST 12.5%,  V 11.5%
 *
 * Those are the CARRYING weights -- `shares * portfolio_holdings.price`. On
 * the basis the Portfolio lens renders, which is the latest stored close, the
 * same three positions on the same day are:
 *
 *     MSFT 16.74%,  V 14.37%,  COST 13.80%
 *
 * Two separate defects in one answer:
 *
 *   1. Every weight was understated -- MSFT by 2.2pp, V by 2.9pp.
 *   2. The RANKING was wrong. It named COST the second-largest position when
 *      V is. A user who read the portfolio page and then asked the assistant
 *      about it got a different second-largest name, not a rounding
 *      difference they could shrug off.
 *
 * The fixture below is the real production data for those positions, so the
 * assertions are about actual figures rather than invented ones.
 */
import { describe, expect, it } from 'vitest'
import {
  weightHoldings,
  closesFromCacheRows,
  pricedSymbolsOf,
  type HoldingRow,
} from '../../../../supabase/functions/_shared/portfolio-ideas.ts'

const DATE = '2026-11-29'

/** Production rows: Concentrated Quality's four largest, plus a cash line. */
const rows = [
  { asset_id: 'a-msft', portfolio_id: 'cq', date: DATE, shares: 94107, price: 385.20,
    asset: { id: 'a-msft', symbol: 'MSFT', company_name: 'Microsoft', sector: 'Technology' } },
  { asset_id: 'a-v', portfolio_id: 'cq', date: DATE, shares: 90338, price: 318.25,
    asset: { id: 'a-v', symbol: 'V', company_name: 'Visa', sector: 'Financials' } },
  { asset_id: 'a-cost', portfolio_id: 'cq', date: DATE, shares: 34250, price: 912.40,
    asset: { id: 'a-cost', symbol: 'COST', company_name: 'Costco', sector: 'Consumer Staples' } },
  { asset_id: 'a-brkb', portfolio_id: 'cq', date: DATE, shares: 58713, price: 425.80,
    asset: { id: 'a-brkb', symbol: 'BRK.B', company_name: 'Berkshire', sector: 'Financials' } },
] as unknown as HoldingRow[]

/** Production closes from `price_history_cache`. */
const cacheRows = [
  { symbol: 'MSFT', close: 475.4599914550781, date: '2026-12-01' },
  { symbol: 'V', close: 424.9700012207031, date: '2026-12-01' },
  { symbol: 'COST', close: 1077.06005859375, date: '2026-12-01' },
  { symbol: 'BRK.B', close: 574.1199951171875, date: '2026-11-30' },
  // An older row for a symbol already seen. Must be ignored.
  { symbol: 'MSFT', close: 1.23, date: '2020-01-01' },
]

const bySymbol = (s: ReturnType<typeof weightHoldings>) =>
  new Map(s.holdings.map(h => [h.symbol, h]))

describe('the ranking the assistant reports', () => {
  it('names V second-largest, as the portfolio page does', () => {
    const snap = weightHoldings(rows, 15, closesFromCacheRows(cacheRows))
    expect(snap.holdings.map(h => h.symbol)).toEqual(['MSFT', 'V', 'COST', 'BRK.B'])
  })

  it('reproduces the WRONG ranking without closes, which is what shipped', () => {
    // Not an endorsement -- this is the defect, pinned so the fix is visible.
    const snap = weightHoldings(rows, 15)
    expect(snap.holdings.map(h => h.symbol)).toEqual(['MSFT', 'COST', 'V', 'BRK.B'])
  })
})

describe('the weights themselves', () => {
  it('matches the market basis the portfolio page renders', () => {
    const w = bySymbol(weightHoldings(rows, 15, closesFromCacheRows(cacheRows)))
    // Market weights computed from production holdings and closes. These are
    // over the four positions only, so they differ from the full-book figures
    // in the header comment; what matters is that they are the CLOSE basis.
    const total = 94107 * 475.4599914550781 + 90338 * 424.9700012207031
      + 34250 * 1077.06005859375 + 58713 * 574.1199951171875

    expect(w.get('MSFT')!.weight_pct).toBeCloseTo(
      (94107 * 475.4599914550781 / total) * 100, 1)
    expect(w.get('V')!.weight_pct).toBeCloseTo(
      (90338 * 424.9700012207031 / total) * 100, 1)
  })

  it('does NOT report the carrying weight for MSFT', () => {
    const market = bySymbol(weightHoldings(rows, 15, closesFromCacheRows(cacheRows)))
    const carrying = bySymbol(weightHoldings(rows, 15))
    expect(market.get('MSFT')!.weight_pct).not.toBeCloseTo(
      carrying.get('MSFT')!.weight_pct!, 1)
  })

  it('prices each position at its stored close, not its carrying price', () => {
    const w = bySymbol(weightHoldings(rows, 15, closesFromCacheRows(cacheRows)))
    expect(w.get('MSFT')!.price).toBeCloseTo(475.46, 2)
    expect(w.get('BRK.B')!.price).toBeCloseTo(574.12, 2)
  })

  it('ignores a stale duplicate row for a symbol', () => {
    // The 2020 MSFT row at 1.23 must not win over the 2026-12-01 close.
    const w = bySymbol(weightHoldings(rows, 15, closesFromCacheRows(cacheRows)))
    expect(w.get('MSFT')!.price).not.toBeCloseTo(1.23, 2)
  })
})

describe('the basis is stated, not implied', () => {
  it('says how many positions are marked at a close', () => {
    const snap = weightHoldings(rows, 15, closesFromCacheRows(cacheRows))
    expect(snap.weight_basis).toMatch(/4 positions are marked at their latest stored close/)
    expect(snap.weight_basis).toMatch(/same basis the portfolio page shows/)
  })

  it('warns when it had to fall back to carrying prices', () => {
    const partial = closesFromCacheRows([{ symbol: 'MSFT', close: 475.46, date: '2026-12-01' }])
    const snap = weightHoldings(rows, 15, partial)
    expect(snap.weight_basis).toMatch(/1 position is marked at its latest stored close/)
    expect(snap.weight_basis).toMatch(/3 at the carrying price/)
  })

  it('says plainly when NOTHING came from a close', () => {
    const snap = weightHoldings(rows, 15)
    expect(snap.weight_basis).toMatch(/All positions are marked at the carrying price/)
    expect(snap.weight_basis).toMatch(/can differ from the portfolio page/)
  })
})

describe('cash and symbol selection', () => {
  it('never asks the cache about a cash line', () => {
    const withCash = [...rows, {
      asset_id: 'a-cash', portfolio_id: 'cq', date: DATE, shares: 1, price: 5_000_000,
      asset: { id: 'a-cash', symbol: 'CASH_USD', company_name: 'US Dollar', sector: null },
    }] as unknown as HoldingRow[]

    const syms = pricedSymbolsOf(withCash)
    expect(syms).not.toContain('CASH_USD')
    expect(syms).toContain('MSFT')
  })

  it('values cash at par even when closes are supplied', () => {
    const withCash = [...rows, {
      asset_id: 'a-cash', portfolio_id: 'cq', date: DATE, shares: 1, price: 5_000_000,
      asset: { id: 'a-cash', symbol: 'CASH_USD', company_name: 'US Dollar', sector: null },
    }] as unknown as HoldingRow[]

    const w = bySymbol(weightHoldings(withCash, 15, closesFromCacheRows(cacheRows)))
    expect(w.get('CASH_USD')!.market_value).toBeCloseTo(5_000_000, 2)
  })

  it('deduplicates symbols so the cache query stays small', () => {
    const dupes = [...rows, rows[0]] as unknown as HoldingRow[]
    const syms = pricedSymbolsOf(dupes)
    expect(syms.length).toBe(new Set(syms).size)
  })
})

describe('closesFromCacheRows rejects unusable rows', () => {
  it('drops zero, negative, null and non-numeric closes', () => {
    const m = closesFromCacheRows([
      { symbol: 'A', close: 0, date: '2026-12-01' },
      { symbol: 'B', close: -5, date: '2026-12-01' },
      { symbol: 'C', close: null, date: '2026-12-01' },
      { symbol: 'D', close: Number.NaN, date: '2026-12-01' },
      { symbol: null, close: 10, date: '2026-12-01' },
      { symbol: 'E', close: 10, date: '2026-12-01' },
    ])
    expect([...m.keys()]).toEqual(['E'])
  })

  it('handles a null or empty input', () => {
    expect(closesFromCacheRows(null).size).toBe(0)
    expect(closesFromCacheRows([]).size).toBe(0)
  })
})
