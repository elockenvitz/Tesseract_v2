/**
 * How much of a template's intended allocation could not be priced.
 *
 * `DerivedPortfolio.skipped` was read only by a `console.warn` at both call
 * sites, so an operator provisioning a pilot org saw nothing. Measured against
 * the live `price_history_cache` on 2026-12-08, the figure is not small:
 *
 *   Concentrated Value      23.22% of intended weight unpriceable (10 of 25)
 *   US Large Cap Growth     13.58% (8 of 40)
 *   Tech & Consumer Growth   0.85% (1 of 35)
 *   US Core Equity           0.00% (0 of 69)
 *
 * Leaving that weight as cash is correct. Doing it silently is not.
 */

import { describe, it, expect } from 'vitest'
import { describeSkippedWeight } from '../derive-template-positions'

const skip = (symbol: string, intendedWeightPct: number) => ({
  symbol,
  intendedWeightPct,
  reason: 'no usable price was available on an authorized basis, so its allocation was left as cash',
})

describe('describeSkippedWeight', () => {
  it('reports nothing for a fully priced book', () => {
    expect(describeSkippedWeight({ skipped: [] })).toEqual({
      count: 0,
      weightPct: 0,
      symbols: [],
    })
  })

  it('sums the intended weight that fell to cash', () => {
    const got = describeSkippedWeight({
      skipped: [skip('INTU', 2.23), skip('SNPS', 2.11), skip('PANW', 2.04)],
    })
    expect(got.count).toBe(3)
    expect(got.weightPct).toBe(6.38)
    expect(got.symbols).toEqual(['INTU', 'SNPS', 'PANW'])
  })

  // The real Concentrated Value shortfall, so a regression in the arithmetic
  // shows up against a number that was actually measured.
  it('reproduces the measured Concentrated Value shortfall', () => {
    const got = describeSkippedWeight({
      skipped: [
        skip('C', 2.7), skip('MMM', 2.68), skip('MET', 2.64), skip('GM', 2.47),
        skip('VLO', 2.44), skip('CI', 2.34), skip('F', 2.21), skip('USB', 2),
        skip('NUE', 1.94), skip('IP', 1.8),
      ],
    })
    expect(got.count).toBe(10)
    expect(got.weightPct).toBe(23.22)
  })

  it('rounds to two decimals, because a tenth of a percent of $75m is $75,000', () => {
    const got = describeSkippedWeight({ skipped: [skip('A', 1.005), skip('B', 1.005)] })
    expect(got.weightPct).toBe(2.01)
  })

  it('does not let a non-finite weight poison the total', () => {
    const got = describeSkippedWeight({
      skipped: [skip('GOOD', 3.5), skip('BAD', Number.NaN), skip('WORSE', Infinity)],
    })
    expect(got.weightPct).toBe(3.5)
    expect(got.count).toBe(3)
  })

  it('tolerates an absent skipped array rather than throwing', () => {
    expect(describeSkippedWeight({} as { skipped: [] }).count).toBe(0)
  })

  it('keeps every symbol, so the caller decides how many to display', () => {
    const many = Array.from({ length: 12 }, (_, i) => skip(`S${i}`, 1))
    const got = describeSkippedWeight({ skipped: many })
    expect(got.symbols).toHaveLength(12)
    expect(got.weightPct).toBe(12)
  })
})
