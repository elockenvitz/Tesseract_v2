/**
 * One valuation basis per weight.
 *
 * ── The defect ────────────────────────────────────────────────────────────
 *
 * A weight is a ratio of two quantities measured at the VALUATION price. The
 * weight-to-share conversions used to divide by the EXECUTION price, so a
 * single subtraction straddled two bases.
 *
 * Measured on production (Global Equity Core, simulation
 * 3743f3db-917b-4cd3-9cf5-3d92acffdde0): NVDA valued at 138.81, sized at a
 * separately resolved 129.86, instruction 6.07998447% target weight. The
 * product produced 133,945 shares. Sized in one basis it is ~128,991 -- about
 * 4,950 shares and $688k of over-exposure, because dividing a
 * valuation-basis dollar amount by a LOWER execution price inflates the count.
 *
 * Direction rule, which is the part worth remembering: execution price BELOW
 * the valuation price over-buys, above it under-buys. The error is zero when
 * they are equal, which is why every single-price fixture in
 * `normalize-sizing.test.ts` passed throughout.
 *
 * ── How these tests are written ───────────────────────────────────────────
 *
 * Expectations are DERIVED from the inputs inside each test, not pasted from
 * the implementation's output and not hardcoded from the production figures.
 * A test that asserts the number the code happens to print is a transcript,
 * not a check.
 */
import { describe, it, expect } from 'vitest'
import { normalizeSizing, type NormalizationContext, type CurrentPosition } from '../normalize-sizing'
import type { AssetPrice, RoundingConfig } from '../../../types/trading'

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

/** A position stated in its own terms, with the weight derived rather than asserted. */
function held(shares: number, valuationPrice: number, total: number): CurrentPosition {
  return {
    shares,
    weight: ((shares * valuationPrice) / total) * 100,
    cost_basis: null,
    active_weight: null,
  }
}

// ── The production case ────────────────────────────────────────────────────

describe('the Nvidia case, reproduced from its own inputs', () => {
  const TOTAL = 294_496_409.40144956
  const VALUATION = 138.80999755859375
  const EXECUTION = 129.86
  const SHARES = 57_111
  const TARGET = 6.07998447

  const nvda = (over: Partial<NormalizationContext> = {}) =>
    normalizeSizing(ctx({
      sizing_input: String(TARGET),
      current_position: held(SHARES, VALUATION, TOTAL),
      portfolio_total_value: TOTAL,
      price: priceAt(EXECUTION),
      valuation_price: VALUATION,
      ...over,
    }))

  it('converts the weight delta at the valuation price, not the execution price', () => {
    const got = nvda()
    expect(got.is_valid).toBe(true)

    /* Derived here, from the instruction and the snapshot alone. */
    const currentWeight = ((SHARES * VALUATION) / TOTAL) * 100
    const deltaDollars = ((TARGET - currentWeight) / 100) * TOTAL
    const expectedDelta = Math.round(deltaDollars / VALUATION)

    expect(got.computed!.delta_shares).toBe(expectedDelta)
    expect(got.computed!.target_shares).toBe(SHARES + expectedDelta)
  })

  it('is NOT the 133,945 the mixed-basis arithmetic produced', () => {
    /*
     * The old behaviour, written out: the same dollar delta divided by the
     * execution price. This is the regression this file exists for, and it
     * is asserted as a difference rather than as a magic number.
     */
    const currentWeight = ((SHARES * VALUATION) / TOTAL) * 100
    const deltaDollars = ((TARGET - currentWeight) / 100) * TOTAL
    const mixedBasis = SHARES + Math.round(deltaDollars / EXECUTION)

    expect(mixedBasis).toBeGreaterThan(133_000)      // the shape of the old answer
    expect(nvda().computed!.target_shares).toBeLessThan(mixedBasis)

    /* And materially so -- not a rounding difference. */
    const overBought = mixedBasis - nvda().computed!.target_shares
    expect(overBought).toBeGreaterThan(4_000)
    expect(overBought * VALUATION).toBeGreaterThan(500_000)
  })

  it('displays the instructed target back, not a restatement at the execution price', () => {
    /*
     * This is the half of the defect a user SEES, and it is a separate line
     * from the share count: `roundedDeltaWeight` is recomputed after lot
     * rounding and used to override whatever the switch produced. At the
     * execution price it turned a 6.07998% instruction into 5.8615%.
     *
     * CI caught this one. The first version of this fix changed the share
     * conversions and left the display restatement alone, so the count and
     * the weight were then wrong in opposite directions.
     */
    const got = nvda().computed!
    expect(got.target_weight).toBeCloseTo(TARGET, 3)
    expect(got.target_weight).toBeGreaterThan(6)

    /* The old restatement, written out, so the regression is named. */
    const currentWeight = ((SHARES * VALUATION) / TOTAL) * 100
    const atExecution = currentWeight + ((got.delta_shares * EXECUTION) / TOTAL) * 100
    expect(atExecution).toBeLessThan(5.9)
    expect(got.target_weight).not.toBeCloseTo(atExecution, 2)
  })

  it('reports the achieved weight separately from the instructed one', () => {
    const got = nvda().computed!
    expect(got.target_weight).toBeCloseTo(TARGET, 3)

    /*
     * Not equal to the target, and that is the honest answer: buying at 129.86
     * while the book marks at 138.81 adds value to the portfolio, so the
     * denominator grows and the weight dilutes slightly. A target is not
     * achieved merely because it was displayed.
     */
    expect(got.achieved_weight).not.toBeNull()
    expect(got.achieved_weight!).toBeLessThan(TARGET)
    expect(got.achieved_weight!).toBeGreaterThan(TARGET - 0.1)
  })

  it('records both prices so a reader can tell two were involved', () => {
    const got = nvda().computed!
    expect(got.price_used).toBe(EXECUTION)
    expect(got.valuation_price_used).toBe(VALUATION)
    /* Cash moves at the execution price. That one is deliberately not rebased. */
    expect(got.notional_value).toBeCloseTo(Math.abs(got.delta_shares) * EXECUTION, 2)
  })
})

// ── Direction, both ways ───────────────────────────────────────────────────

describe('the sign of the error follows the price move', () => {
  const TOTAL = 10_000_000
  const VALUATION = 200
  const SHARES = 10_000              // 20% of the book
  const TARGET = 30

  const sizeAt = (execution: number) =>
    normalizeSizing(ctx({
      sizing_input: String(TARGET),
      current_position: held(SHARES, VALUATION, TOTAL),
      portfolio_total_value: TOTAL,
      price: priceAt(execution),
      valuation_price: VALUATION,
    })).computed!

  /* 10% of $10m at $200 is 5,000 shares, whatever the execution price. */
  const expected = ((TARGET - 20) / 100) * TOTAL / VALUATION

  it('a held security that DECLINED since the baseline still sizes on the baseline', () => {
    expect(sizeAt(150).delta_shares).toBe(expected)
  })

  it('a held security that APPRECIATED since the baseline sizes the same', () => {
    expect(sizeAt(260).delta_shares).toBe(expected)
  })

  it('and the share count no longer moves with the execution price at all', () => {
    expect(sizeAt(150).delta_shares).toBe(sizeAt(260).delta_shares)
    /* Only the cash differs, which is correct: same shares, different cost. */
    expect(sizeAt(150).notional_value).toBeLessThan(sizeAt(260).notional_value)
  })
})

// ── The frameworks, each preserved ─────────────────────────────────────────

describe('each sizing instruction keeps its own meaning', () => {
  const TOTAL = 10_000_000
  const VALUATION = 200
  const base = (input: string, over: Partial<NormalizationContext> = {}) =>
    normalizeSizing(ctx({
      sizing_input: input,
      current_position: held(10_000, VALUATION, TOTAL),   // 20%
      portfolio_total_value: TOTAL,
      price: priceAt(160),
      valuation_price: VALUATION,
      ...over,
    })).computed!

  it('a target-weight INCREASE buys the valuation-basis difference', () => {
    expect(base('25').delta_shares).toBe((5 / 100) * TOTAL / VALUATION)
  })

  it('a target-weight DECREASE sells it', () => {
    expect(base('15').delta_shares).toBe(-(5 / 100) * TOTAL / VALUATION)
  })

  it('a FIXED-SHARE target stays a share count and is not re-derived from a weight', () => {
    const got = base('#12000')
    expect(got.target_shares).toBe(12_000)
    expect(got.delta_shares).toBe(2_000)
    /* Its implied weight is reported in the valuation basis, consistently. */
    expect(got.delta_weight).toBeCloseTo(((2_000 * VALUATION) / TOTAL) * 100, 6)
  })

  it('a fixed-share DELTA likewise', () => {
    const got = base('#+2000')
    expect(got.delta_shares).toBe(2_000)
    expect(got.target_shares).toBe(12_000)
    expect(got.delta_weight).toBeCloseTo(((2_000 * VALUATION) / TOTAL) * 100, 6)
  })

  it('an UNHELD security sizes from zero', () => {
    const got = normalizeSizing(ctx({
      sizing_input: '5',
      current_position: null,
      portfolio_total_value: TOTAL,
      price: priceAt(160),
      valuation_price: VALUATION,
    })).computed!
    expect(got.delta_shares).toBe((5 / 100) * TOTAL / VALUATION)
    expect(got.target_shares).toBe(got.delta_shares)
  })
})

// ── The single-price contract, unchanged ───────────────────────────────────

describe('a caller with one price is unaffected', () => {
  const one = (over: Partial<NormalizationContext> = {}) =>
    normalizeSizing(ctx({
      sizing_input: '6',
      current_position: held(1_000, 100, 2_000_000),   // 5%
      portfolio_total_value: 2_000_000,
      price: priceAt(100),
      ...over,
    })).computed!

  it('omitting valuation_price behaves exactly as passing the execution price', () => {
    expect(one().delta_shares).toBe(one({ valuation_price: 100 }).delta_shares)
  })

  it('a null or zero valuation_price falls back rather than dividing by it', () => {
    expect(one({ valuation_price: null }).delta_shares).toBe(one().delta_shares)
    expect(one({ valuation_price: 0 }).delta_shares).toBe(one().delta_shares)
    expect(Number.isFinite(one({ valuation_price: 0 }).delta_shares)).toBe(true)
  })

  it('achieved weight equals the target when the two prices agree', () => {
    const got = one()
    expect(got.achieved_weight!).toBeCloseTo(got.target_weight, 6)
  })

  it('and both recorded prices are the same number', () => {
    expect(one().valuation_price_used).toBe(one().price_used)
  })
})

// ── Rounding and the degenerate cases ──────────────────────────────────────

describe('rounding and the edges', () => {
  it('reports the achieved weight AFTER lot rounding, not before', () => {
    /* A lot size that cannot express the target exactly. */
    const got = normalizeSizing(ctx({
      sizing_input: '6',
      current_position: held(1_000, 100, 2_000_000),
      portfolio_total_value: 2_000_000,
      price: priceAt(100),
      valuation_price: 100,
      rounding_config: { lot_size: 700, min_lot_behavior: 'round', round_direction: 'nearest' },
    })).computed!
    /*
     * The lot applies to the DELTA, not to the resulting position -- the
     * 1,000 shares already held were not bought in 700-lots. So the delta is
     * a multiple of 700 and the target is 1,000 plus that.
     */
    expect(got.delta_shares % 700).toBe(0)
    expect(got.target_shares).toBe(1_000 + got.delta_shares)
    /* Derived from the rounded count, so it tells the truth about the result. */
    expect(got.achieved_weight!).toBeCloseTo(((got.target_shares * 100) / 2_000_000) * 100, 6)
    expect(got.achieved_weight!).not.toBeCloseTo(6, 6)
  })

  it('refuses a non-positive execution price rather than sizing against it', () => {
    const got = normalizeSizing(ctx({
      sizing_input: '6',
      current_position: held(1_000, 100, 2_000_000),
      portfolio_total_value: 2_000_000,
      price: priceAt(0),
      valuation_price: 100,
    }))
    expect(got.is_valid).toBe(false)
  })

  it('returns a null achieved weight rather than dividing by a zero pro-forma total', () => {
    const got = normalizeSizing(ctx({
      sizing_input: '6',
      current_position: held(1_000, 100, 2_000_000),
      portfolio_total_value: 0,
      price: priceAt(100),
      valuation_price: 100,
    }))
    /* Either refused outright, or reported as unknown. Never a number. */
    if (got.is_valid) expect(got.computed!.achieved_weight).toBeNull()
    else expect(got.computed).toBeUndefined()
  })
})
