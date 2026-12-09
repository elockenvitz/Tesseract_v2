/**
 * The weight a simulated position REACHES, as against the one instructed.
 *
 * ── Why this file exists ─────────────────────────────────────────────────
 *
 * `achieved_weight` had three references in the whole repository: the line
 * that computes it, the line that types it, and a sentence in a comment. No
 * consumer and no test.
 *
 * So the one number that distinguishes "what the desk asked for" from "what
 * the book would hold" was itself ungated, while Trade Lab's card -- labelled
 * "Simulation Result" -- printed the instruction.
 *
 * Two different things are tested here:
 *
 *   the arithmetic    that `normalizeSizing` computes `achieved_weight`
 *                     correctly, INCLUDING the pro-forma adjustment, which is
 *                     the term easiest to drop
 *   the disclosure    that a surface is told to print it exactly when it
 *                     would read differently
 *
 * The arithmetic half calls the real engine. My first draft re-implemented
 * the formula in this file and asserted against the copy, which would have
 * passed forever no matter what `normalize-sizing.ts` did -- a transcript of
 * my own understanding rather than a check on the product. Expectations are
 * derived from the inputs, following the convention in
 * `sizing-valuation-basis.test.ts`.
 */

import { describe, it, expect } from 'vitest'
import { normalizeSizing, type NormalizationContext, type CurrentPosition } from '../normalize-sizing'
import type { AssetPrice, RoundingConfig } from '../../../types/trading'
import { weightDisclosure } from '../weight-disclosure'

const LOT: RoundingConfig = { lot_size: 1, min_lot_behavior: 'round', round_direction: 'nearest' }

const priceAt = (price: number): AssetPrice => ({
  asset_id: 'asset-1',
  price,
  timestamp: '2026-12-08T21:00:00Z',
  source: 'close',
  as_of: '2026-12-08',
  basis: 'stored_close',
})

function ctx(over: Partial<NormalizationContext> = {}): NormalizationContext {
  return {
    action: 'buy',
    sizing_input: '6',
    current_position: null,
    portfolio_total_value: 1_000_000,
    price: priceAt(100),
    rounding_config: LOT,
    active_weight_config: null,
    has_benchmark: false,
    ...over,
  }
}

function held(shares: number, valuationPrice: number, total: number): CurrentPosition {
  return {
    shares,
    weight: ((shares * valuationPrice) / total) * 100,
    cost_basis: null,
    active_weight: null,
  }
}

/* NVDA on Global Equity Core, where this divergence was first visible. */
const TOTAL = 294_496_409.40144956
const VALUATION = 138.80999755859375
const EXECUTION = 129.86
const SHARES = 57_111
const TARGET = 6.07998447

describe('normalizeSizing computes the weight actually reached', () => {
  const sized = (over: Partial<NormalizationContext> = {}) =>
    normalizeSizing(ctx({
      sizing_input: String(TARGET),
      current_position: held(SHARES, VALUATION, TOTAL),
      portfolio_total_value: TOTAL,
      price: priceAt(EXECUTION),
      valuation_price: VALUATION,
      ...over,
    }))

  it('reports an achieved weight at all', () => {
    const c = sized().computed!
    expect(c.achieved_weight).not.toBeNull()
    expect(Number.isFinite(c.achieved_weight!)).toBe(true)
  })

  it('includes the pro-forma adjustment for paying less than the valuation price', () => {
    const c = sized().computed!

    /*
     * Derived from the inputs. Cash leaves at the EXECUTION price and
     * position value arrives at the VALUATION price, so the book's total
     * moves by the difference on every share traded.
     *
     * Dropping this term is the subtle version of the defect: the share
     * count is right, the denominator is stale, and the row cannot be
     * reconciled from any single price.
     */
    const proForma = TOTAL + c.delta_shares! * (VALUATION - EXECUTION)
    const expected = ((c.target_shares! * VALUATION) / proForma) * 100

    expect(c.achieved_weight!).toBeCloseTo(expected, 10)

    // And the adjustment is not cosmetic: without it the answer differs.
    const unadjusted = ((c.target_shares! * VALUATION) / TOTAL) * 100
    expect(Math.abs(c.achieved_weight! - unadjusted)).toBeGreaterThan(0)
  })

  it('lands BELOW the naive figure when the desk pays under the valuation mark', () => {
    // Buying below the mark leaves the book worth more than the cash paid, so
    // the denominator rises and the same share count is a smaller share of it.
    const c = sized().computed!
    const naive = ((c.target_shares! * VALUATION) / TOTAL) * 100
    expect(c.achieved_weight!).toBeLessThan(naive)
  })

  it('lands ABOVE it when the desk pays over the valuation mark', () => {
    const c = sized({ price: priceAt(150) }).computed!
    const naive = ((c.target_shares! * VALUATION) / TOTAL) * 100
    expect(c.achieved_weight!).toBeGreaterThan(naive)
  })

  it('does NOT simply echo the instructed target weight', () => {
    /*
     * The assertion that makes this file worth having. If `achieved_weight`
     * were ever assigned from `target_weight`, every test above still passes
     * on the single-price fixtures -- this is the one that fails.
     */
    const c = sized().computed!
    expect(c.achieved_weight!).not.toBeCloseTo(c.target_weight!, 6)
  })

  it('agrees with the target when one price does both jobs', () => {
    // The case where there is genuinely one number. Every single-price
    // fixture in the older suites sits here, which is why the divergence
    // could hide: the error is exactly zero when the prices are equal.
    const c = sized({ price: priceAt(VALUATION) }).computed!
    const oneShareInPct = (VALUATION / TOTAL) * 100
    expect(Math.abs(c.achieved_weight! - c.target_weight!)).toBeLessThan(oneShareInPct)
  })
})

describe('the disclosure rule prints a second number only when it reads differently', () => {
  it('stays silent when both round to the same displayed value', () => {
    const wd = weightDisclosure(6.0812, 6.0798)
    expect(wd).not.toBeNull()
    // Both print 6.08%. A second identical row teaches a reader to skip the
    // row, which costs more than it adds.
    expect(wd!.diverges).toBe(false)
  })

  it('speaks up for the measured Trade Lab case', () => {
    // The real one: a 6.07998% instruction that reached 5.8615%.
    const wd = weightDisclosure(6.07998, 5.8615)
    expect(wd!.diverges).toBe(true)
    expect(wd!.achieved).toBe(5.8615)
    expect(wd!.instructed).toBe(6.07998)
  })

  it('speaks up for a one-hundredth divergence, the smallest that is visible', () => {
    // 6.08 vs 6.09. The rule is "would it print differently", not "is it big".
    expect(weightDisclosure(6.084, 6.092)!.diverges).toBe(true)
  })

  it('honours the precision the surface actually prints at', () => {
    expect(weightDisclosure(6.07998, 5.8615, 0)!.diverges).toBe(false)
    expect(weightDisclosure(6.07998, 5.8615, 1)!.diverges).toBe(true)
  })

  it('returns null when there is no achieved weight, rather than claiming a match', () => {
    /*
     * The distinction that matters. `achieved_weight` is null when the
     * pro-forma total is not positive -- it was never computed, which is not
     * the same as "it agreed". Reporting `diverges: false` would assert an
     * agreement nobody established.
     */
    expect(weightDisclosure(6.08, null)).toBeNull()
    expect(weightDisclosure(6.08, undefined)).toBeNull()
    expect(weightDisclosure(6.08, Number.NaN)).toBeNull()
  })

  it('returns null when there is no instructed weight either', () => {
    expect(weightDisclosure(null, 5.86)).toBeNull()
    expect(weightDisclosure(undefined, 5.86)).toBeNull()
  })

  it('handles a full exit, where the achieved weight is zero and must still print', () => {
    // Zero is a real weight and falsy. A truthiness check anywhere in this
    // path would silently drop the most consequential row of all.
    const wd = weightDisclosure(0, 0.004)
    expect(wd).not.toBeNull()
    expect(wd!.achieved).toBe(0.004)
    expect(wd!.diverges).toBe(false)

    expect(weightDisclosure(0, 0.02)!.diverges).toBe(true)
  })
})
