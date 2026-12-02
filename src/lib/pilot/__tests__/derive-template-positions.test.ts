/**
 * A seeded pilot portfolio may not be created on an incompatible price and
 * share basis.
 *
 * ── The production defect ─────────────────────────────────────────────────
 *
 * `TEMPLATE_PORTFOLIOS` hardcoded `{ symbol: 'NOW', shares: 1500, price:
 * 815.70, weight_pct: 2.45 }`. Internally exact against a $50M book, and
 * 815.70 is a PRE-SPLIT ServiceNow price -- NOW split 5-for-1 on 2025-12-17.
 *
 * The price cache is split-adjusted, so the application valued the seeded
 * position at 1500 x 188.46 = $282,690 against an intended $1,225,000: a
 * 0.49% weight where 2.45% was meant. 33 rows across ~30 pilot organizations.
 *
 * The test that matters is therefore NOT "does the arithmetic work". It is:
 * given a literal price that has gone stale by a split factor, does the
 * derived book still land on its intended weight? If it does, the defect
 * class is gone rather than this instance of it being patched.
 */
import { describe, expect, it } from 'vitest'
import {
  deriveTemplatePositions,
  type PriceResolver,
  type TemplatePositionIntent,
} from '../derive-template-positions'

/** The production row, with its stale pre-split literal intact. */
const NOW_INTENT: TemplatePositionIntent = {
  symbol: 'NOW', company_name: 'ServiceNow Inc.', sector: 'Technology',
  weight_pct: 2.45, price: 815.70,
}

const TOTAL = 50_000_000

/** The adjusted close, i.e. the basis the application actually values on. */
const adjusted: PriceResolver = (symbol) =>
  symbol === 'NOW' ? { price: 188.46, basis: 'stored_close', asOf: '2026-12-01' } : null

describe('a stale literal price cannot produce a wrongly weighted position', () => {
  it('lands on the INTENDED weight despite the literal being 4.3x stale', () => {
    const out = deriveTemplatePositions(
      { total_value: TOTAL, positions: [NOW_INTENT] },
      adjusted,
    )

    expect(out.positions).toHaveLength(1)
    const p = out.positions[0]

    // THE property. 2.45% was meant; 2.45% is what the book gets.
    expect(p.actualWeightPct).toBeCloseTo(2.45, 2)
    expect(p.intendedWeightPct).toBe(2.45)
  })

  it('does NOT reuse the hardcoded 1500 shares', () => {
    const out = deriveTemplatePositions(
      { total_value: TOTAL, positions: [NOW_INTENT] },
      adjusted,
    )
    // 2.45% of 50M = 1,225,000; / 188.46 = 6500.05, floored to 6500.
    // (The suite caught 6501 here: rounding DOWN is the point, so the
    // expectation has to be the floored value, not the rounded one.)
    expect(out.positions[0].shares).toBe(6500)
    expect(out.positions[0].shares).not.toBe(1500)
  })

  it('reproduces the OLD wrong weight, to show what was being fixed', () => {
    // What the hardcoded share count produced once valued at the adjusted
    // close. Not an assertion about the new code -- a record of the defect.
    const oldWeight = ((1500 * 188.46) / TOTAL) * 100
    expect(oldWeight).toBeCloseTo(0.57, 2)
    // And the derived weight is ~4.3x larger, which is the gap users saw.
    const out = deriveTemplatePositions({ total_value: TOTAL, positions: [NOW_INTENT] }, adjusted)
    expect(out.positions[0].actualWeightPct / oldWeight).toBeGreaterThan(4)
  })

  it('records the basis the shares were derived from', () => {
    const out = deriveTemplatePositions({ total_value: TOTAL, positions: [NOW_INTENT] }, adjusted)
    expect(out.positions[0].basis).toBe('stored_close')
    expect(out.positions[0].asOf).toBe('2026-12-01')
    expect(out.mixedBases).toBe(false)
  })
})

describe('rounding never over-allocates the book', () => {
  const three: TemplatePositionIntent[] = [
    { symbol: 'A', company_name: 'A', sector: 'Tech', weight_pct: 33.4 },
    { symbol: 'B', company_name: 'B', sector: 'Tech', weight_pct: 33.3 },
    { symbol: 'C', company_name: 'C', sector: 'Tech', weight_pct: 33.3 },
  ]
  // Awkward prices, so every division leaves a remainder.
  const priced: PriceResolver = () => ({ price: 333.33, basis: 'synthetic', asOf: null })

  it('rounds DOWN, so allocated value never exceeds total_value', () => {
    const out = deriveTemplatePositions({ total_value: 1_000_000, positions: three }, priced)
    const allocated = out.positions.reduce((s, p) => s + p.marketValue, 0)
    expect(allocated).toBeLessThanOrEqual(1_000_000)
  })

  it('returns the leftover as residual cash rather than hiding it in a position', () => {
    const out = deriveTemplatePositions({ total_value: 1_000_000, positions: three }, priced)
    const allocated = out.positions.reduce((s, p) => s + p.marketValue, 0)

    expect(out.residualCash).toBeGreaterThan(0)
    // The book balances exactly.
    expect(allocated + out.residualCash).toBeCloseTo(1_000_000, 6)
  })

  it('never reports negative residual cash', () => {
    const out = deriveTemplatePositions({ total_value: 1_000_000, positions: three }, priced)
    expect(out.residualCash).toBeGreaterThanOrEqual(0)
  })
})

describe('an unavailable price is handled deliberately', () => {
  const two: TemplatePositionIntent[] = [
    { symbol: 'HAVE', company_name: 'Have', sector: 'Tech', weight_pct: 10 },
    { symbol: 'MISSING', company_name: 'Missing', sector: 'Tech', weight_pct: 5 },
  ]
  const partial: PriceResolver = (s) =>
    s === 'HAVE' ? { price: 100, basis: 'stored_close', asOf: '2026-12-01' } : null

  it('skips the position instead of seeding it from a stale literal', () => {
    const out = deriveTemplatePositions({ total_value: 1_000_000, positions: two }, partial)

    expect(out.positions.map(p => p.symbol)).toEqual(['HAVE'])
    expect(out.skipped).toHaveLength(1)
    expect(out.skipped[0].symbol).toBe('MISSING')
    // The reason has to be actionable, not "error".
    expect(out.skipped[0].reason).toMatch(/no usable price/i)
    expect(out.skipped[0].intendedWeightPct).toBe(5)
  })

  it('turns the unseeded allocation into cash, so the book still balances', () => {
    const out = deriveTemplatePositions({ total_value: 1_000_000, positions: two }, partial)
    const allocated = out.positions.reduce((s, p) => s + p.marketValue, 0)

    expect(allocated).toBeCloseTo(100_000, 2)
    // The missing 5% is cash, not a phantom holding and not a silent shortfall.
    expect(allocated + out.residualCash).toBeCloseTo(1_000_000, 6)
    expect(out.residualCash).toBeCloseTo(900_000, 2)
  })

  it('never seeds a zero-share position', () => {
    // An allocation smaller than one share is a position that does not exist.
    const out = deriveTemplatePositions(
      { total_value: 1000, positions: [{ symbol: 'PRICEY', company_name: 'P', sector: 'T', weight_pct: 0.01 }] },
      () => ({ price: 5000, basis: 'stored_close', asOf: '2026-12-01' }),
    )
    expect(out.positions).toHaveLength(0)
    expect(out.skipped[0].reason).toMatch(/smaller than one share/i)
    expect(out.positions.every(p => p.shares > 0)).toBe(true)
  })
})

describe('mixing price bases is detectable', () => {
  it('flags a book priced partly from cache and partly synthetically', () => {
    // The original defect was a silent mix of bases. It must be visible.
    const out = deriveTemplatePositions(
      {
        total_value: 1_000_000,
        positions: [
          { symbol: 'CACHED', company_name: 'C', sector: 'T', weight_pct: 10 },
          { symbol: 'SYNTH', company_name: 'S', sector: 'T', weight_pct: 10 },
        ],
      },
      (s) => s === 'CACHED'
        ? { price: 100, basis: 'stored_close', asOf: '2026-12-01' }
        : { price: 50, basis: 'synthetic', asOf: null },
    )

    expect(out.mixedBases).toBe(true)
    expect(out.basesUsed).toEqual(['stored_close', 'synthetic'])
  })

  it('reports a single basis as not mixed', () => {
    const out = deriveTemplatePositions(
      {
        total_value: 1_000_000,
        positions: [
          { symbol: 'A', company_name: 'A', sector: 'T', weight_pct: 10 },
          { symbol: 'B', company_name: 'B', sector: 'T', weight_pct: 10 },
        ],
      },
      () => ({ price: 100, basis: 'stored_close', asOf: '2026-12-01' }),
    )
    expect(out.mixedBases).toBe(false)
    expect(out.basesUsed).toEqual(['stored_close'])
  })
})

describe('degenerate templates fail loudly', () => {
  it('refuses a non-positive total_value', () => {
    for (const total_value of [0, -1, Number.NaN]) {
      expect(() => deriveTemplatePositions(
        { total_value, positions: [NOW_INTENT] }, adjusted,
      ), `total_value ${total_value}`).toThrow(/positive number/i)
    }
  })

  it('skips a position whose intended weight is not positive', () => {
    const out = deriveTemplatePositions(
      { total_value: 1_000_000, positions: [{ symbol: 'X', company_name: 'X', sector: 'T', weight_pct: 0 }] },
      () => ({ price: 10, basis: 'stored_close', asOf: '2026-12-01' }),
    )
    expect(out.positions).toHaveLength(0)
    expect(out.skipped[0].reason).toMatch(/not a positive number/i)
  })
})
