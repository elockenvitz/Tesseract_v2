/**
 * The configured rounding policy is honoured, and a ceiling is not a target.
 *
 * WHAT THIS SUITE IS ABOUT
 *
 * `round_direction` was dead configuration. `applyLotRounding` opened with
 * `if (lot_size <= 1) return [Math.round(shares), false]`, and `lot_size` is 1
 * in every live configuration in this product -- all twenty hard-coded call
 * sites, `DEFAULT_ROUNDING_CONFIG`, `PILOT_ROUNDING`, and all forty stored
 * portfolio configs. So the setting was never read and every quantity rounded
 * to NEAREST, which can round UP, which commits more money than the
 * instruction asked for.
 *
 * The tests under "the defect" below are the ones that fail on the code before
 * this change. They are written as behaviour -- a share count, a resulting
 * weight, a residual holding -- and not as assertions about which branch runs,
 * because a source-level assertion is exactly what let this live: the setting
 * was present, spelled correctly, typed correctly, and ignored.
 *
 * The suite is also the record of a distinction the brief asked for and the
 * code did not make: a TARGET is an aim that rounding may approximate, a HARD
 * CEILING is a limit that rounding may not pass. Both are exercised.
 */

import { describe, it, expect } from 'vitest'
import { applyLotRounding, normalizeSizing, type NormalizationContext } from './normalize-sizing'
import {
  DEFAULT_ROUNDING_CONFIG,
  type RoundingConfig,
  type SizingConstraints,
  type AssetPrice,
} from '../../types/trading'

// ---------------------------------------------------------------------------
// FIXTURE
// ---------------------------------------------------------------------------

/*
 * One clock reading, derived rather than written as a literal, so the fixture
 * does not become a time bomb and cannot race a second `Date.now()`.
 */
const NOW = new Date('2026-12-01T16:00:00.000Z')
const NOW_ISO = NOW.toISOString()

/**
 * The AAPL approval this change exists for.
 *
 * A 4% target on a $1,000,000 book at $162.00 computes 246.913... shares.
 * Rounded to nearest that is 247, which lands the position at 4.0014% -- past
 * a target the PM approved at 4%. Rounded toward zero it is 246, which lands
 * at 3.9852% and is inside it.
 *
 * The numbers are chosen so the two directions disagree and so the difference
 * is visible in the resulting WEIGHT, not only in the share count. A test that
 * only checked shares would not show that the approved figure was passed.
 */
const BOOK_VALUE = 1_000_000
const PRICE = 162

const price: AssetPrice = {
  asset_id: 'a-aapl',
  price: PRICE,
  timestamp: NOW_ISO,
  source: 'close',
  as_of: NOW_ISO,
  basis: 'market_close',
}

/** `PILOT_ROUNDING` from `accept-sizing`, which is the decision-approval path. */
const PILOT: RoundingConfig = {
  lot_size: 1,
  min_lot_behavior: 'round',
  round_direction: 'toward_zero',
}

const NEAREST: RoundingConfig = { ...PILOT, round_direction: 'nearest' }

function ctx(overrides: {
  sizing: string
  shares?: number
  weight?: number
  config?: RoundingConfig
  constraints?: SizingConstraints | null
  action?: NormalizationContext['action']
}): NormalizationContext {
  const shares = overrides.shares ?? 0
  return {
    action: overrides.action ?? (shares > 0 ? 'add' : 'buy'),
    sizing_input: overrides.sizing,
    current_position:
      shares === 0
        ? null
        : {
            shares,
            weight: overrides.weight ?? (100 * shares * PRICE) / BOOK_VALUE,
            cost_basis: null,
            active_weight: null,
          },
    portfolio_total_value: BOOK_VALUE,
    price,
    rounding_config: overrides.config ?? PILOT,
    active_weight_config: null,
    has_benchmark: false,
    constraints: overrides.constraints ?? null,
  }
}

/** The normalizer's result, with the failure reason surfaced on a bad fixture. */
function sized(c: NormalizationContext) {
  const r = normalizeSizing(c)
  if (!r.is_valid || !r.computed) {
    throw new Error(`fixture did not size: ${r.error ?? 'unknown'}`)
  }
  return r
}

// ---------------------------------------------------------------------------
// THE DEFECT
// ---------------------------------------------------------------------------

describe('the defect: a configured direction that was never read', () => {
  it('rounds a whole-share quantity in the configured direction, not to nearest', () => {
    // 246.7 is the shape that matters: nearest rounds it UP to 247, toward
    // zero truncates it to 246. Before this change both configs returned 247.
    expect(applyLotRounding(246.7, PILOT)[0]).toBe(246)
    expect(applyLotRounding(246.7, NEAREST)[0]).toBe(247)
  })

  it('does not commit more than an approved target weight', () => {
    const r = sized(ctx({ sizing: '4', config: PILOT }))

    expect(r.computed!.delta_shares).toBe(246)
    // 246 shares is 3.9852% of the book: inside the approved 4%.
    expect(r.computed!.target_weight).toBeLessThanOrEqual(4)
    expect(r.computed!.target_weight).toBeCloseTo(3.9852, 4)
  })

  it('is what the old behaviour would have done, for comparison', () => {
    // The same instruction under `nearest`, which is what EVERY path did
    // before this change regardless of its config. It exceeds the approval.
    const r = sized(ctx({ sizing: '4', config: NEAREST }))

    expect(r.computed!.delta_shares).toBe(247)
    expect(r.computed!.target_weight).toBeGreaterThan(4)
    expect(r.computed!.target_weight).toBeCloseTo(4.0014, 4)
  })

  it('costs real money: the difference is one share of commitment', () => {
    const towardZero = sized(ctx({ sizing: '4', config: PILOT })).computed!
    const nearest = sized(ctx({ sizing: '4', config: NEAREST })).computed!

    expect(nearest.notional_value - towardZero.notional_value).toBeCloseTo(PRICE, 6)
    expect(nearest.delta_shares - towardZero.delta_shares).toBe(1)
  })

  it('the shipped default is toward_zero, so an unconfigured caller is protected', () => {
    expect(DEFAULT_ROUNDING_CONFIG.round_direction).toBe('toward_zero')
    expect(applyLotRounding(246.7, DEFAULT_ROUNDING_CONFIG)[0]).toBe(246)
  })
})

// ---------------------------------------------------------------------------
// SIGN: PURCHASES, SALES, TRIMS
// ---------------------------------------------------------------------------

describe('signed quantities', () => {
  it('toward_zero shrinks the magnitude on both sides of zero', () => {
    expect(applyLotRounding(246.7, PILOT)[0]).toBe(246)
    expect(applyLotRounding(-246.7, PILOT)[0]).toBe(-246)
  })

  it('a trim does not sell more than the instruction computed', () => {
    // Hold 1000 shares (16.2% of the book). Trim to 10%: that is
    // -0.062 * 1e6 / 162 = -382.7 shares. Toward zero sells 382, not 383.
    const r = sized(ctx({ sizing: '10', shares: 1000, action: 'trim', config: PILOT }))

    expect(r.computed!.delta_shares).toBe(-382)
    expect(r.computed!.target_shares).toBe(618)
    // Lands just ABOVE the 10% target, because it sold slightly less. A trim
    // rounded toward zero under-sells; that is the direction the policy picks.
    expect(r.computed!.target_weight).toBeGreaterThan(10)
  })

  it('down and toward_zero are not synonyms on a sale', () => {
    const lots: RoundingConfig = { lot_size: 100, min_lot_behavior: 'round' }

    // -150.4 shares, in 100-share lots.
    expect(applyLotRounding(-150.4, { ...lots, round_direction: 'toward_zero' })[0]).toBe(-100)
    expect(applyLotRounding(-150.4, { ...lots, round_direction: 'down' })[0]).toBe(-200)
    expect(applyLotRounding(-150.4, { ...lots, round_direction: 'up' })[0]).toBe(-100)
    expect(applyLotRounding(-150.4, { ...lots, round_direction: 'nearest' })[0]).toBe(-200)

    // Both previously returned -100: `down` ran `Math.floor` over the
    // ABSOLUTE value, which is toward zero, so "round down" silently meant
    // "sell less" on every sale.
  })

  it('nearest is symmetric about zero', () => {
    // `Math.round(-0.5)` is -0 in JavaScript, so a naive implementation
    // rounds a half-share sale to nothing while rounding the same purchase up.
    expect(applyLotRounding(0.5, NEAREST)[0]).toBe(1)
    expect(applyLotRounding(-0.5, NEAREST)[0]).toBe(-1)
  })
})

// ---------------------------------------------------------------------------
// FULL LIQUIDATION
// ---------------------------------------------------------------------------

describe('an authorized full liquidation leaves nothing behind', () => {
  it('exits completely from a fractional holding under toward_zero', () => {
    /*
     * 246.7 shares held. `w0` computes its delta from the weight, which lands
     * at about -246.7, and truncating that leaves 0.7 shares of a position the
     * PM said to be out of. The residual then has to be cleaned up by hand,
     * and in the meantime the book reports a holding nobody intends.
     */
    const r = sized(ctx({ sizing: '0', shares: 246.7, action: 'sell', config: PILOT }))

    expect(r.full_exit).toBe(true)
    expect(r.computed!.target_shares).toBe(0)
    expect(r.computed!.delta_shares).toBe(-246.7)
    expect(r.computed!.target_weight).toBeCloseTo(0, 10)
  })

  it('exits completely when a lot size would otherwise strand a part-lot', () => {
    // 150 shares in 100-share lots. Lot rounding would sell 100 and leave 50.
    const lots: RoundingConfig = { lot_size: 100, min_lot_behavior: 'round', round_direction: 'toward_zero' }
    const r = sized(ctx({ sizing: '0', shares: 150, action: 'sell', config: lots }))

    expect(r.computed!.target_shares).toBe(0)
    expect(r.computed!.delta_shares).toBe(-150)
  })

  it('exits completely on an explicit zero-share instruction', () => {
    const r = sized(ctx({ sizing: '#0', shares: 246.7, action: 'sell', config: PILOT }))

    expect(r.full_exit).toBe(true)
    expect(r.computed!.target_shares).toBe(0)
  })

  it('does not treat a small non-zero target as a full exit', () => {
    // 0.01% of a $1m book at $162 is 0.617 shares, which truncates to 0. The
    // position ends up flat, but the INSTRUCTION was not a liquidation and
    // must not be reported as one -- the difference matters to anything that
    // reads `full_exit` to decide whether a position was intentionally closed.
    const r = sized(ctx({ sizing: '0.01', shares: 246.7, action: 'trim', config: PILOT }))

    expect(r.full_exit).toBe(false)
  })

  it('does not fire on a zero target when nothing is held', () => {
    const r = normalizeSizing(ctx({ sizing: '0', shares: 0, config: PILOT }))
    // Nothing to exit from: there is no position, so this is not a
    // liquidation and the normalizer still refuses a no-op elsewhere.
    expect(r.full_exit).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// FRACTIONAL SHARES
// ---------------------------------------------------------------------------

describe('fractional-share policy', () => {
  const FRACTIONAL: RoundingConfig = { ...PILOT, allow_fractional: true }

  it('commits the computed quantity when fractions are permitted', () => {
    expect(applyLotRounding(246.913, FRACTIONAL)[0]).toBeCloseTo(246.913, 10)
  })

  it('hits a target weight exactly when fractions are permitted', () => {
    const r = sized(ctx({ sizing: '4', config: FRACTIONAL }))

    expect(r.computed!.target_weight).toBeCloseTo(4, 10)
    expect(r.computed!.delta_shares).toBeCloseTo(246.9135802, 6)
  })

  it('still respects a real lot size, because a fraction of a lot is not tradeable', () => {
    const fractionalLots: RoundingConfig = {
      lot_size: 100,
      min_lot_behavior: 'round',
      round_direction: 'toward_zero',
      allow_fractional: true,
    }
    expect(applyLotRounding(250.9, fractionalLots)[0]).toBe(200)
  })

  it('defaults closed: an unset policy means whole shares', () => {
    expect(DEFAULT_ROUNDING_CONFIG.allow_fractional).toBe(false)
    expect(applyLotRounding(246.913, PILOT)[0]).toBe(246)
  })
})

// ---------------------------------------------------------------------------
// EXPLICIT SHARE INSTRUCTIONS
// ---------------------------------------------------------------------------

describe('an explicit share instruction is not rounded up past itself', () => {
  it('truncates a fractional explicit quantity under toward_zero', () => {
    // `isDirectSharesInput` carried no lot rounding, per the v3 spec, but it
    // still ran `Math.round`, so "#246.7 shares" bought 247.
    expect(applyLotRounding(246.7, PILOT, true)[0]).toBe(246)
    expect(applyLotRounding(246.7, NEAREST, true)[0]).toBe(247)
  })

  it('applies no LOT rounding to an explicit quantity', () => {
    const lots: RoundingConfig = { lot_size: 100, min_lot_behavior: 'round', round_direction: 'toward_zero' }
    // Not cut to 200: the spec is that an explicit instruction bypasses lots.
    expect(applyLotRounding(246.7, lots, true)[0]).toBe(246)
  })

  it('carries an explicit quantity through the normalizer', () => {
    const r = sized(ctx({ sizing: '#500', config: PILOT }))
    expect(r.computed!.target_shares).toBe(500)
  })
})

// ---------------------------------------------------------------------------
// LOT SIZES
// ---------------------------------------------------------------------------

describe('lot sizes of 1 and greater than 1', () => {
  it('honours the direction at a lot boundary', () => {
    const lots = (round_direction: RoundingConfig['round_direction']): RoundingConfig => ({
      lot_size: 100,
      min_lot_behavior: 'round',
      round_direction,
    })

    expect(applyLotRounding(250, lots('toward_zero'))[0]).toBe(200)
    expect(applyLotRounding(250, lots('up'))[0]).toBe(300)
    expect(applyLotRounding(250, lots('down'))[0]).toBe(200)
    expect(applyLotRounding(250, lots('nearest'))[0]).toBe(300)
  })

  it('honours the direction at whole shares, which is the case that was skipped', () => {
    const unit = (round_direction: RoundingConfig['round_direction']): RoundingConfig => ({
      lot_size: 1,
      min_lot_behavior: 'round',
      round_direction,
    })

    expect(applyLotRounding(2.5, unit('toward_zero'))[0]).toBe(2)
    expect(applyLotRounding(2.5, unit('up'))[0]).toBe(3)
    expect(applyLotRounding(2.5, unit('down'))[0]).toBe(2)
    expect(applyLotRounding(2.5, unit('nearest'))[0]).toBe(3)
  })

  it('keeps min_lot_behavior answering its own question', () => {
    // Below one lot, `min_lot_behavior` decides whether a lot trades at all.
    // It is NOT `round_direction` and is not overridden by it: a 40-share
    // computation under `toward_zero` still rounds to nothing rather than
    // being truncated to 0 by a different rule.
    const lots: RoundingConfig = { lot_size: 100, min_lot_behavior: 'round', round_direction: 'toward_zero' }
    expect(applyLotRounding(40, lots)).toEqual([0, true])
    expect(applyLotRounding(60, lots)).toEqual([100, false])

    expect(applyLotRounding(40, { ...lots, min_lot_behavior: 'zero' })).toEqual([0, true])
    expect(applyLotRounding(40, { ...lots, min_lot_behavior: 'round_to_one_lot' })).toEqual([100, true])
  })

  it('rounds a below-lot warn quantity in the configured direction', () => {
    const lots: RoundingConfig = { lot_size: 100, min_lot_behavior: 'warn', round_direction: 'toward_zero' }
    expect(applyLotRounding(40.9, lots)).toEqual([40, true])
    expect(applyLotRounding(-40.9, lots)).toEqual([-40, true])
  })
})

// ---------------------------------------------------------------------------
// HARD CEILINGS
// ---------------------------------------------------------------------------

describe('a hard ceiling is not a target', () => {
  it('leaves an unconstrained target alone', () => {
    const r = sized(ctx({ sizing: '4', config: NEAREST, constraints: null }))
    // 247 shares, 4.0014%: past the TARGET, which a target permits.
    expect(r.computed!.delta_shares).toBe(247)
    expect(r.constraint_binding).toBeNull()
  })

  it('does not pass a hard maximum weight, even under a direction that rounds up', () => {
    const r = sized(ctx({ sizing: '4', config: NEAREST, constraints: { max_weight_pct: 4 } }))

    expect(r.computed!.delta_shares).toBe(246)
    expect(r.computed!.target_weight).toBeLessThanOrEqual(4)
    expect(r.constraint_binding?.code).toBe('max_weight_pct')
    expect(r.constraint_binding?.requested_delta_shares).toBe(247)
    expect(r.constraint_binding?.allowed_delta_shares).toBe(246)
  })

  it('does not pass a maximum monetary commitment', () => {
    // $20,000 at $162 is 123.45 shares.
    const r = sized(ctx({ sizing: '4', config: PILOT, constraints: { max_notional: 20_000 } }))

    expect(r.computed!.delta_shares).toBe(123)
    expect(r.computed!.notional_value).toBeLessThanOrEqual(20_000)
    expect(r.constraint_binding?.code).toBe('max_notional')
  })

  it('does not spend cash the book does not have', () => {
    // $10,000 of cash at $162 is 61.7 shares.
    const r = sized(ctx({ sizing: '4', config: PILOT, constraints: { available_cash: 10_000 } }))

    expect(r.computed!.delta_shares).toBe(61)
    expect(r.computed!.notional_value).toBeLessThanOrEqual(10_000)
    expect(r.constraint_binding?.code).toBe('available_cash')
  })

  it('does not pass an explicit share cap', () => {
    const r = sized(ctx({ sizing: '4', shares: 100, config: PILOT, constraints: { max_shares: 200 } }))

    expect(r.computed!.target_shares).toBe(200)
    expect(r.constraint_binding?.code).toBe('max_shares')
  })

  it('reports the tightest ceiling when several bind', () => {
    const r = sized(
      ctx({
        sizing: '4',
        config: PILOT,
        constraints: { max_notional: 20_000, available_cash: 10_000, max_weight_pct: 50 },
      }),
    )

    expect(r.constraint_binding?.code).toBe('available_cash')
    expect(r.computed!.delta_shares).toBe(61)
  })

  it('answers "no room" rather than "sell some" when a limit is already passed', () => {
    // Holding 10% against a 5% maximum. There is no headroom, and the honest
    // answer to "buy more" is nothing -- not a sale the user did not ask for.
    const r = normalizeSizing(
      ctx({ sizing: '12', shares: 617.28, config: PILOT, constraints: { max_weight_pct: 5 } }),
    )

    expect(r.computed?.delta_shares).toBe(0)
    expect(r.constraint_binding?.allowed_delta_shares).toBe(0)
  })

  it('does not constrain a sale by a ceiling on exposure or cash', () => {
    const r = sized(
      ctx({
        sizing: '2',
        shares: 1000,
        action: 'trim',
        config: PILOT,
        constraints: { max_weight_pct: 1, available_cash: 0, max_notional: 1 },
      }),
    )

    // Reducing exposure cannot breach a weight ceiling, and a sale does not
    // consume cash. Clamping here would block the very trade that fixes the
    // breach.
    expect(r.computed!.delta_shares).toBeLessThan(0)
    expect(r.constraint_binding).toBeNull()
  })

  it('does not clamp an authorized full liquidation', () => {
    const r = sized(
      ctx({
        sizing: '0',
        shares: 246.7,
        action: 'sell',
        config: PILOT,
        constraints: { max_shares: 10, available_cash: 0, max_notional: 1, max_weight_pct: 0 },
      }),
    )

    expect(r.computed!.target_shares).toBe(0)
    expect(r.constraint_binding).toBeNull()
  })

  it('rounds a clamped quantity toward zero even when the config rounds up', () => {
    const up: RoundingConfig = { ...PILOT, round_direction: 'up' }
    // Cash allows 61.7 shares. Rounding the clamp UP to 62 would spend
    // $10,044 against $10,000 of cash, which is the whole point of a ceiling.
    const r = sized(ctx({ sizing: '4', config: up, constraints: { available_cash: 10_000 } }))

    expect(r.computed!.delta_shares).toBe(61)
    expect(r.computed!.notional_value).toBeLessThanOrEqual(10_000)
  })

  it('rounds a clamped quantity down to a lot boundary', () => {
    const lots: RoundingConfig = { lot_size: 100, min_lot_behavior: 'round', round_direction: 'nearest' }
    // Cash allows 617.2 shares; the nearest lot is 600, and 700 would overspend.
    const r = sized(ctx({ sizing: '20', config: lots, constraints: { available_cash: 100_000 } }))

    expect(r.computed!.delta_shares).toBe(600)
    expect(r.computed!.notional_value).toBeLessThanOrEqual(100_000)
  })
})

// ---------------------------------------------------------------------------
// NO SILENT CHANGE TO UNCONSTRAINED CALLERS
// ---------------------------------------------------------------------------

describe('callers that pass no constraints keep their shape', () => {
  it('reports no binding and no full exit on an ordinary purchase', () => {
    const r = sized(ctx({ sizing: '4', config: PILOT }))

    expect(r.constraint_binding).toBeNull()
    expect(r.full_exit).toBe(false)
    expect(r.below_lot_warning).toBe(false)
    expect(r.is_valid).toBe(true)
  })

  it('still detects a direction conflict after rounding and clamping', () => {
    // A BUY that resolves to a reduction in exposure is a conflict, and the
    // check runs on the FINAL quantity rather than the computed one.
    const r = normalizeSizing(ctx({ sizing: '1', shares: 1000, action: 'buy', config: PILOT }))

    expect(r.direction_conflict?.code).toBe('direction_conflict')
    expect(r.direction_conflict?.shares_change).toBeLessThan(0)
  })
})
