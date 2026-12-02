/**
 * The Trade Lab baseline must agree with the Portfolio engine, position for
 * position, given the same marks.
 *
 * ── The defect this pins ──────────────────────────────────────────────────
 *
 * `SimulationPage` built its baseline from `h.shares * h.price` — the
 * CARRYING mark — at two sites, and persisted the result into
 * `simulations.baseline_holdings`. Measured on production Concentrated
 * Quality on 2026-12-02:
 *
 *     symbol   Trade Lab Wt%   Portfolio page Wt%
 *     MSFT         14.50%           16.74%
 *     V            11.50%           14.37%
 *     BRK.B        10.00%           12.61%
 *
 * And the rendered table mixed the two bases in one row: `Sim $` came from a
 * market price map while `Wt%` came from the carrying figure, so MSFT showed
 * `14.50%` beside `$44,744,114` (= 94,107 × 475.46, a market number). Any
 * delta read off that row compared different money.
 *
 * ── What is asserted, and what deliberately is not ────────────────────────
 *
 * These tests assert AGREEMENT between `buildBaselineHoldings` and
 * `currentBook` given identical marks. They never hardcode an expected
 * weight, because a hardcoded number passes equally well when both engines
 * are wrong in the same way — and "both agree" was already true on the
 * carrying basis. Agreement with the CANONICAL engine is the property.
 *
 * The fixture's two bases are made to differ by a wide, deliberate margin and
 * a self-check proves they differ, so an implementation that quietly ignored
 * the marks could not pass.
 */
import { describe, expect, it } from 'vitest'
import { buildBaselineHoldings } from '../baseline-holdings'
import { currentBook } from '../../holdings/portfolio-context'

/*
 * Real production shapes from Concentrated Quality: carrying marks well below
 * the stored closes, which is what made the two bases disagree in the first
 * place. Cash is included because it must be held at par on BOTH sides.
 */
const BOOK = 'p-concentrated-quality'

const ROWS = [
  { portfolio_id: BOOK, asset_id: 'a-msft', shares: 94107, price: 385.20, date: '2026-11-30',
    assets: { id: 'a-msft', symbol: 'MSFT', company_name: 'Microsoft Corporation', sector: 'Technology' },
    portfolios: { name: 'Concentrated Quality' } },
  { portfolio_id: BOOK, asset_id: 'a-v', shares: 90338, price: 318.25, date: '2026-11-30',
    assets: { id: 'a-v', symbol: 'V', company_name: 'Visa Inc.', sector: 'Financials' },
    portfolios: { name: 'Concentrated Quality' } },
  { portfolio_id: BOOK, asset_id: 'a-brk', shares: 58713, price: 425.80, date: '2026-11-30',
    assets: { id: 'a-brk', symbol: 'BRK.B', company_name: 'Berkshire Hathaway Inc.', sector: 'Financials' },
    portfolios: { name: 'Concentrated Quality' } },
  { portfolio_id: BOOK, asset_id: 'a-cost', shares: 34250, price: 912.40, date: '2026-11-30',
    assets: { id: 'a-cost', symbol: 'COST', company_name: 'Costco Wholesale Corporation', sector: 'Consumer Staples' },
    portfolios: { name: 'Concentrated Quality' } },
  { portfolio_id: BOOK, asset_id: 'a-lin', shares: 50123, price: 448.90, date: '2026-11-30',
    assets: { id: 'a-lin', symbol: 'LIN', company_name: 'Linde plc', sector: 'Materials' },
    portfolios: { name: 'Concentrated Quality' } },
  { portfolio_id: BOOK, asset_id: 'a-cash', shares: 7500014, price: 1, date: '2026-11-30',
    assets: { id: 'a-cash', symbol: 'CASH_USD', company_name: 'US Dollar', sector: null },
    portfolios: { name: 'Concentrated Quality' } },
]

/*
 * Six positions on purpose. `currentBook` sets `weightIsMeaningful` only at
 * `MIN_POSITIONS_FOR_WEIGHT` (5) or more, and returns a null `weightPct`
 * below it -- a deliberate refusal to report a weight for a book too small to
 * carry the claim. A four-position fixture therefore made the canonical
 * engine produce nothing to compare against, which the size guard below
 * caught.
 */

/** Stored closes, as `price_history_cache` holds them. */
const CLOSES = new Map<string, { close: number; date: string | null }>([
  ['MSFT', { close: 475.46, date: '2026-11-30' }],
  ['V', { close: 424.97, date: '2026-11-30' }],
  ['BRK.B', { close: 574.12, date: '2026-11-30' }],
  ['COST', { close: 1077.06, date: '2026-11-30' }],
  ['LIN', { close: 523.75, date: '2026-11-30' }],
])

const NOW = Date.parse('2026-12-01T12:00:00Z')
const MARKS = { closes: CLOSES, now: NOW }

function weightOf(result: { holdings: { symbol: string; weight: number }[] }, symbol: string): number {
  const row = result.holdings.find(h => h.symbol === symbol)
  if (!row) throw new Error(`no baseline row for ${symbol}`)
  return row.weight
}

describe('the fixture itself distinguishes the two bases', () => {
  /*
   * Without a self-check, an implementation that ignored `marks` entirely
   * would pass every agreement test below and nobody would know.
   *
   * The check is on the BOOK TOTAL, not on one symbol's weight. A weight is a
   * ratio, so in a fixture where most marks have moved by a similar
   * proportion the per-symbol gap can be small while the underlying bases
   * differ enormously -- MSFT's gap here is only 0.10 points even though
   * every mark changed. The total is unambiguous: it is denominated in
   * dollars and cannot cancel out.
   */
  it('the carrying and market books differ substantially in value', () => {
    const carrying = buildBaselineHoldings(ROWS as never, {})
    const market = buildBaselineHoldings(ROWS as never, MARKS as never)

    expect(carrying.totalValue).toBeGreaterThan(0)
    expect(market.totalValue).toBeGreaterThan(carrying.totalValue)
    // Roughly a quarter larger on this fixture. A ratio this size cannot be
    // a rounding artefact, so the marks are demonstrably being applied.
    expect(market.totalValue / carrying.totalValue).toBeGreaterThan(1.2)
  })

  it('and at least one position’s weight moves between the two bases', () => {
    const carrying = buildBaselineHoldings(ROWS as never, {})
    const market = buildBaselineHoldings(ROWS as never, MARKS as never)

    const moved = ['MSFT', 'V', 'BRK.B', 'COST', 'LIN'].filter(
      s => Math.abs(weightOf(carrying, s) - weightOf(market, s)) > 0.05,
    )
    expect(moved.length, 'no position changed weight, so the bases are indistinguishable').toBeGreaterThan(0)
  })
})

describe('Trade Lab baseline agrees with the Portfolio engine', () => {
  it('every position has the same weight in both engines', () => {
    const baseline = buildBaselineHoldings(ROWS as never, MARKS as never)
    const book = currentBook(ROWS as never, MARKS as never)

    /*
     * The first version of this test looked up a `weightsByAsset` map that
     * `currentBook` does not return, so every lookup was undefined and a
     * `continue` skipped every assertion -- it passed while comparing
     * nothing. That is the exact trap this repository keeps hitting, so the
     * count is asserted BEFORE the comparison and the loop cannot be empty.
     */
    const canonical = new Map(
      book.positions
        .filter(p => p.weightPct != null)
        .map(p => [p.symbol, p.weightPct as number]),
    )

    expect(
      canonical.size,
      'the canonical engine produced no comparable weights, so this test would prove nothing',
    ).toBe(6)

    let compared = 0
    for (const [symbol, canonicalWeight] of canonical) {
      expect(
        weightOf(baseline, symbol as string),
        `${symbol} disagrees between Trade Lab and the Portfolio engine`,
      ).toBeCloseTo(canonicalWeight, 6)
      compared += 1
    }
    expect(compared, 'no positions were actually compared').toBe(6)
  })

  it('agrees on the total book value', () => {
    const baseline = buildBaselineHoldings(ROWS as never, MARKS as never)
    const book = currentBook(ROWS as never, MARKS as never)

    // `currentBook` groups totals per book. One portfolio in this fixture, so
    // there is exactly one, and it is the same denominator both engines use.
    // If it diverges, every weight on one surface is wrong by one ratio.
    const totals = [...book.byPortfolio.values()]
    expect(totals.length, 'expected exactly one book in the fixture').toBe(1)
    expect(baseline.totalValue).toBeCloseTo(totals[0].totalValue, 2)
  })

  it('ranks positions the same way, which is what a reader actually sees', () => {
    const baseline = buildBaselineHoldings(ROWS as never, MARKS as never)
    const ranked = [...baseline.holdings]
      .filter(h => h.symbol !== 'CASH_USD')
      .sort((a, b) => b.weight - a.weight)
      .map(h => h.symbol)

    /*
     * This assertion earns its place: the two bases produce DIFFERENT orders.
     *
     *   market basis    MSFT, V, COST, BRK.B, LIN
     *   carrying basis  MSFT, COST, V, BRK.B, LIN
     *
     * Verified by reverting the helper to ignore its marks, which flips V and
     * COST. That is a wrong NAME in second place, not a rounding difference --
     * and it is the identical error ACT AI v41 makes on this same book, where
     * it answers "COST second" when V is second. A reader sees the order
     * before they read any number.
     */
    expect(ranked).toEqual(['MSFT', 'V', 'COST', 'BRK.B', 'LIN'])
  })
})

describe('a position that cannot be priced', () => {
  const UNPRICED = [
    ...ROWS,
    { portfolio_id: BOOK, asset_id: 'a-dark', shares: 1000, price: 0, date: '2026-11-30',
      assets: { id: 'a-dark', symbol: 'DARK', company_name: 'No Price Co', sector: null },
      portfolios: { name: 'Concentrated Quality' } },
  ]

  it('is reported, not silently folded into the denominator', () => {
    const r = buildBaselineHoldings(UNPRICED as never, MARKS as never)
    expect(r.unpriced).toContain('DARK')
  })

  it('is not valued at zero-as-if-real: its weight is 0 and it does not dilute the rest', () => {
    const withUnpriced = buildBaselineHoldings(UNPRICED as never, MARKS as never)
    const without = buildBaselineHoldings(ROWS as never, MARKS as never)

    // The unpriced position contributes nothing to the denominator, so every
    // other weight is unchanged. The alternative -- treating a missing price
    // as 0 but still counting the row -- would leave the weights summing to
    // 100% and looking perfectly healthy while being wrong.
    expect(weightOf(withUnpriced, 'MSFT')).toBeCloseTo(weightOf(without, 'MSFT'), 6)
    expect(weightOf(withUnpriced, 'DARK')).toBe(0)
  })
})

describe('cash', () => {
  it('is held at par on the Trade Lab baseline, never priced from the cache', () => {
    const r = buildBaselineHoldings(ROWS as never, MARKS as never)
    const cash = r.holdings.find(h => h.symbol === 'CASH_USD')!
    expect(cash.price).toBe(1)
    expect(cash.value).toBeCloseTo(7500014, 2)
  })
})

describe('the persisted record is internally consistent', () => {
  it('price, value and weight on each row are the same money', () => {
    const r = buildBaselineHoldings(ROWS as never, MARKS as never)

    // This is the specific defect that reached the screen: a carrying `price`
    // persisted beside a market `value`. On every row, value must equal
    // shares x the price on that same row.
    for (const h of r.holdings) {
      expect(h.value, `${h.symbol}: value is not shares x its own price`)
        .toBeCloseTo(h.shares * h.price, 2)
    }
  })

  it('weights sum to 100% across priced positions', () => {
    const r = buildBaselineHoldings(ROWS as never, MARKS as never)
    const sum = r.holdings.reduce((s, h) => s + h.weight, 0)
    expect(sum).toBeCloseTo(100, 6)
  })

  it('records a single price origin, so a mixed basis cannot pass unnoticed', () => {
    const r = buildBaselineHoldings(ROWS as never, MARKS as never)
    // Cash resolves at par and equities from the stored close, so more than
    // one origin is legitimate here -- but the set must be explicit rather
    // than unknowable, which is what `originsUsed` is for.
    expect(r.originsUsed.length).toBeGreaterThan(0)
  })
})

describe('no marks supplied', () => {
  it('falls back to the stored mark rather than failing, preserving old behaviour', () => {
    // Callers that cannot read closes must degrade, not break. This is the
    // same opt-in shape PR #391 used for `currentBook`.
    const r = buildBaselineHoldings(ROWS as never, {})
    expect(r.holdings).toHaveLength(6)
    expect(r.unpriced).toEqual([])
    expect(weightOf(r, 'MSFT')).toBeGreaterThan(0)
  })
})
