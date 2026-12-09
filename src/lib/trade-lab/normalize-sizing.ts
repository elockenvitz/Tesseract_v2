/**
 * Trade Lab Sizing Normalization
 *
 * Implements v3 spec: Converts user sizing input to computed values,
 * detects direction conflicts, and applies lot rounding.
 *
 * Key principle: Sign always represents exposure change, not "more of this action".
 * - BUY +0.5 → increase weight by 0.5 (no conflict)
 * - SELL -0.5 → decrease weight by 0.5 (no conflict)
 * - BUY -0.5 → CONFLICT (buying but decreasing exposure)
 * - SELL +0.5 → CONFLICT (selling but increasing exposure)
 */

import { parseSizingInput, toSizingSpec, type SizingSpec, type SizingContext } from './sizing-parser'
import { assessSizingPrice } from '../market-data/sizing-price'
import type {
  TradeAction,
  ComputedValues,
  NormalizedSizingResult,
  RoundingConfig,
  ActiveWeightConfig,
  AssetPrice,
  SizingValidationError,
  ConflictTrigger,
  SizingConstraints,
  SizingConstraintCode,
  ConstraintBinding,
} from '../../types/trading'

// =============================================================================
// TYPES
// =============================================================================

export interface CurrentPosition {
  shares: number
  weight: number
  cost_basis: number | null
  active_weight: number | null
}

export interface NormalizationContext {
  action: TradeAction
  sizing_input: string
  current_position: CurrentPosition | null
  portfolio_total_value: number
  price: AssetPrice
  rounding_config: RoundingConfig
  active_weight_config: ActiveWeightConfig | null
  has_benchmark: boolean
  trigger?: ConflictTrigger  // v3: What caused this normalization (for conflict events)
  /**
   * What to do with a price that cannot be verified.
   *
   * `'advisory'` (the default) keeps today's behaviour: the arithmetic refuses
   * only a non-positive price, and the verdict rides along on the result so a
   * preview can show it. `'enforce'` refuses an undated, unsourced or stale
   * price outright.
   *
   * Advisory is the default deliberately. The normalizer runs on every
   * keystroke in four preview components that are handed a bare number and
   * have no provenance to pass, and refusing there would blank the preview
   * rather than protect anything. The protection that matters is fail-closed
   * at the point of WRITING -- `assertBookablePrice` in
   * `execute-sim-variants-service` and `accept-sizing` -- because that is
   * where shares, cash and holdings marks actually move. A new call site is
   * therefore protected whether or not it remembers to set this.
   */
  price_enforcement?: 'advisory' | 'enforce'
  /**
   * The price at which `current_position.weight` and `portfolio_total_value`
   * were measured, where that differs from the price the trade executes at.
   *
   * ── Why this exists ──────────────────────────────────────────────────────
   *
   * `price` is the EXECUTION price. The weights come from the valuation
   * snapshot, which may be an earlier observation. Until this parameter
   * existed, the weight-to-share conversions below divided by the execution
   * price while `currentWeight` had been computed at the valuation price, so
   * a single subtraction straddled two bases and the resulting position
   * missed its target.
   *
   * Measured on production: a Global Equity Core simulation with NVDA valued
   * at 138.81 and sized at 129.86 turned an instruction of 6.07998% into
   * 5.9064%. The gap was exactly the held position's price move as a share
   * of the book -- 57,111 x (138.81 - 129.86) = $511,143, which is 0.1736%
   * of $294,496,409, and 6.07998 - 0.1736 = 5.9064 to four decimals.
   *
   * A weight is a ratio of two valuation-price quantities, so converting one
   * into shares must use the valuation price. The execution price governs
   * cash and notional, and the two together give `achieved_weight`.
   *
   * Omitted or non-positive means "the same price", which is the historical
   * behaviour and remains correct for every caller that has only one price.
   */
  valuation_price?: number | null
  /** Passed through to `assessSizingPrice`. See `AssessOptions`. */
  allow_stale_basis?: boolean
  /**
   * Passed through to `assessSizingPrice`. Defaults CLOSED, and is NOT
   * implied by `allow_stale_basis` -- see `AssessOptions` and C-1. Only a
   * path whose subject genuinely is an old dated price, such as
   * `createCorrectionTrade`, sets it.
   */
  allow_severely_stale_basis?: boolean
  /**
   * Hard ceilings this trade may not pass. Absent means unconstrained, which
   * is what every existing call site gets -- a target is not a ceiling and
   * nothing is clamped unless a caller says so.
   *
   * See `SizingConstraints` for why these are separate from the target.
   */
  constraints?: SizingConstraints | null
  /**
   * The clock this price's age is judged against. Defaults to `Date.now()`.
   *
   * Exists because the normalizer is otherwise impure in the one way that
   * matters: it decides whether a price is too old to size from, and it read
   * the wall clock to do it. So a caller with a pinned clock could not get a
   * deterministic answer.
   *
   * That is not hypothetical. `financial-lifecycle.test.ts` pins its fixture
   * at 2026-12-01 and dates its sizing price one day earlier. It passed on
   * 2026-12-02 and FAILED on 2026-12-07 with the identical fixture, because
   * only the fixture's clock was pinned and the staleness check's was not --
   * seven failures in a REQUIRED check, on `main`, from the passage of time
   * alone. Passing the clock in is the fix; faking the global one would have
   * left the real gap in place.
   */
  now?: number
}

// =============================================================================
// HARD CONSTRAINTS
// =============================================================================

/** A single ceiling expressed as a maximum signed delta in shares. */
interface Ceiling {
  code: SizingConstraintCode
  limit: number
  maxDelta: number
  describe: (limit: number) => string
}

/**
 * Clamp a rounded delta so no hard ceiling is passed.
 *
 * Runs AFTER rounding, and re-rounds toward zero rather than in the
 * configured direction. Both of those are deliberate:
 *
 *  - After, because rounding is what pushes a quantity over a boundary. A
 *    clamp applied before rounding can be undone by the rounding itself,
 *    which is the classic way a "hard" limit turns out to be breachable by a
 *    fraction of a lot.
 *  - Toward zero, because the whole point of a ceiling is that it is not
 *    exceeded. Re-rounding `up` into a limit would defeat it, and the
 *    direction the operator configured governs how a TARGET is met, not
 *    whether a LIMIT holds.
 *
 * Only exposure-increasing trades are constrained by the weight, notional and
 * cash ceilings: a ceiling on exposure cannot be breached by reducing
 * exposure, and a sale does not consume cash. `max_shares` constrains the
 * resulting position size in either direction.
 *
 * A full exit is never clamped. Selling out of a position cannot breach a
 * ceiling, and refusing part of an authorized liquidation to satisfy one
 * would leave exactly the residual this change exists to prevent.
 */
function applyHardConstraints(args: {
  deltaShares: number
  currentShares: number
  currentWeight: number
  price: number
  portfolioTotalValue: number
  constraints: SizingConstraints | null | undefined
  config: RoundingConfig
  isFullExit: boolean
}): { deltaShares: number; binding: ConstraintBinding | null } {
  const {
    deltaShares,
    currentShares,
    currentWeight,
    price,
    portfolioTotalValue,
    constraints,
    config,
    isFullExit,
  } = args

  if (!constraints || isFullExit || deltaShares === 0 || !(price > 0)) {
    return { deltaShares, binding: null }
  }

  const increasing = deltaShares > 0
  const ceilings: Ceiling[] = []

  if (increasing && portfolioTotalValue > 0 && typeof constraints.max_weight_pct === 'number') {
    const headroomPct = constraints.max_weight_pct - currentWeight
    ceilings.push({
      code: 'max_weight_pct',
      limit: constraints.max_weight_pct,
      maxDelta: (headroomPct / 100) * portfolioTotalValue / price,
      describe: (l) => `a maximum weight of ${l}%`,
    })
  }

  if (increasing && typeof constraints.max_notional === 'number') {
    ceilings.push({
      code: 'max_notional',
      limit: constraints.max_notional,
      maxDelta: constraints.max_notional / price,
      describe: (l) => `a maximum commitment of ${l.toLocaleString()}`,
    })
  }

  if (increasing && typeof constraints.available_cash === 'number') {
    ceilings.push({
      code: 'available_cash',
      limit: constraints.available_cash,
      maxDelta: constraints.available_cash / price,
      describe: (l) => `${l.toLocaleString()} of available cash`,
    })
  }

  if (typeof constraints.max_shares === 'number') {
    // Bounds the RESULTING absolute position, so it cuts a purchase at
    // `max_shares - currentShares` and a sale at the point the short side
    // would pass the same magnitude.
    ceilings.push({
      code: 'max_shares',
      limit: constraints.max_shares,
      maxDelta: increasing
        ? constraints.max_shares - currentShares
        : -constraints.max_shares - currentShares,
      describe: (l) => `a maximum of ${l.toLocaleString()} shares`,
    })
  }

  // The binding ceiling is the one that permits the least exposure change.
  let tightest: Ceiling | null = null
  for (const c of ceilings) {
    const binds = increasing ? c.maxDelta < deltaShares : c.maxDelta > deltaShares
    if (!binds) continue
    if (!tightest || (increasing ? c.maxDelta < tightest.maxDelta : c.maxDelta > tightest.maxDelta)) {
      tightest = c
    }
  }

  if (!tightest) {
    return { deltaShares, binding: null }
  }

  // Never let a clamp flip the direction of the trade. A ceiling already
  // passed -- the position is over its limit before this trade -- means the
  // headroom is negative, and the honest answer is "no room", not "sell some".
  const headroom = increasing ? Math.max(0, tightest.maxDelta) : Math.min(0, tightest.maxDelta)

  const unit = config.lot_size > 1 ? config.lot_size : 1
  const allowed = config.allow_fractional && config.lot_size <= 1
    ? headroom
    : roundToUnit(headroom, unit, 'toward_zero')

  return {
    deltaShares: allowed,
    binding: {
      code: tightest.code,
      limit: tightest.limit,
      requested_delta_shares: deltaShares,
      allowed_delta_shares: allowed,
      message:
        `Cut from ${deltaShares.toLocaleString()} to ${allowed.toLocaleString()} shares by ` +
        `${tightest.describe(tightest.limit)}.`,
    },
  }
}

// =============================================================================
// DIRECTION CONFLICT DETECTION (v3 spec)
// =============================================================================

/**
 * Get the suggested action to resolve a conflict.
 */
function getSuggestedDirection(action: TradeAction, sharesChange: number): TradeAction {
  // If shares_change is positive (increasing), suggest BUY/ADD
  // If shares_change is negative (decreasing), suggest SELL/TRIM
  if (sharesChange > 0) {
    return action === 'add' ? 'add' : 'buy'
  } else {
    return action === 'trim' ? 'trim' : 'sell'
  }
}

/**
 * Build human-readable conflict message.
 */
function buildConflictMessage(action: TradeAction, sharesChange: number): string {
  const changeDesc = sharesChange > 0
    ? `+${Math.abs(sharesChange).toLocaleString()} share increase`
    : `${Math.abs(sharesChange).toLocaleString()} share decrease`

  return `${action.toUpperCase()} action conflicts with ${changeDesc}`
}

/**
 * Detect if sizing contradicts the stated action.
 *
 * Per v3 spec:
 * - Conflict is based on shares_change (computed delta shares)
 * - shares_change === 0 is ALWAYS allowed (no conflict)
 * - BUY/ADD + negative shares_change = CONFLICT
 * - SELL/TRIM + positive shares_change = CONFLICT
 *
 * @returns SizingValidationError with details, or null if no conflict
 */
export function detectDirectionConflict(
  action: TradeAction,
  sharesChange: number,
  trigger: ConflictTrigger = 'user_edit'
): SizingValidationError | null {
  // v3 spec: shares_change === 0 is always allowed (no conflict)
  if (sharesChange === 0) {
    return null
  }

  const isIncreasing = sharesChange > 0
  const isDecreasing = sharesChange < 0

  let hasConflict = false

  // Check action vs shares_change direction
  switch (action) {
    case 'buy':
    case 'add':
      // Buying should increase exposure (positive shares_change)
      hasConflict = isDecreasing
      break

    case 'sell':
    case 'trim':
      // Selling should decrease exposure (negative shares_change)
      hasConflict = isIncreasing
      break

    default:
      hasConflict = false
  }

  if (!hasConflict) {
    return null
  }

  // Build conflict error object
  return {
    code: 'direction_conflict',
    message: buildConflictMessage(action, sharesChange),
    action,
    shares_change: sharesChange,
    suggested_direction: getSuggestedDirection(action, sharesChange),
    trigger,
  }
}

/**
 * Legacy boolean wrapper for backward compatibility.
 * @deprecated Use detectDirectionConflict which returns SizingValidationError | null
 */
export function hasDirectionConflict(
  action: TradeAction,
  sharesChange: number
): boolean {
  return detectDirectionConflict(action, sharesChange) !== null
}

// =============================================================================
// LOT ROUNDING (v3 spec)
// =============================================================================

/**
 * Round a quantity to a multiple of `unit`, honouring the configured direction.
 *
 * The four directions are NOT three names for the same thing, and the
 * difference only shows on a negative quantity -- which is to say, on every
 * sale:
 *
 *   value = -150.4, unit = 100
 *     'toward_zero'  -> -100   sell LESS than computed  (|x| shrinks)
 *     'down'         -> -200   sell MORE than computed  (toward -infinity)
 *     'up'           -> -100   toward +infinity, so also -100 here
 *     'nearest'      -> -200
 *
 * `down` and `toward_zero` previously both ran `Math.floor` over the ABSOLUTE
 * value, which made them synonyms and made `down` mean "toward zero" on a
 * sale. They are distinct now. Nothing in the product configures `down` --
 * every call site and both stored configs use `toward_zero` or `nearest` --
 * so this corrects the semantics without changing a live path.
 */
function roundToUnit(
  value: number,
  unit: number,
  direction: NonNullable<RoundingConfig['round_direction']>
): number {
  if (!(unit > 0)) return value

  switch (direction) {
    case 'toward_zero':
      // trunc: floor for positive, ceil for negative.
      return Math.trunc(value / unit) * unit
    case 'down':
      return Math.floor(value / unit) * unit
    case 'up':
      return Math.ceil(value / unit) * unit
    case 'nearest':
    default: {
      // Round half away from zero, so -0.5 -> -1 rather than JavaScript's
      // -0.5 -> -0. `Math.round` is asymmetric about zero and a sale is a
      // negative quantity, so the asymmetry would land on sales only.
      const sign = value < 0 ? -1 : 1
      return sign * Math.round(Math.abs(value) / unit) * unit
    }
  }
}

/**
 * Apply the configured rounding policy to a share count.
 *
 * WHAT WAS BROKEN
 * ---------------
 * `round_direction` was dead configuration. The function opened with
 *
 *     if (isDirectSharesInput) return [Math.round(shares), false]
 *     if (lot_size <= 1)       return [Math.round(shares), false]
 *
 * and `lot_size` is 1 everywhere in this product -- all twenty hard-coded
 * call sites, `DEFAULT_ROUNDING_CONFIG`, `PILOT_ROUNDING`, and all forty
 * stored portfolio configs. So `round_direction` was never read on any live
 * call and every quantity rounded to NEAREST, including the ones whose config
 * said `toward_zero`.
 *
 * The consequence is not cosmetic. Rounding to nearest can round a quantity
 * UP, and a quantity rounded up commits more money than the instruction asked
 * for: an approved 40% target became 40.043% -- 247 shares where the
 * instruction computed 246.4 -- about $166 of extra AAPL. Small per trade,
 * and in the wrong direction every time, because "approved" should not be a
 * number the system is free to exceed.
 *
 * WHAT IT DOES NOW
 * ----------------
 * The configured direction is honoured at whatever granularity applies:
 *
 *   - `allow_fractional` true, and no lot to respect: the quantity is
 *     committed as computed. A fractional-share book does not need rounding
 *     and should not get it.
 *   - an explicit share instruction (`#target` / `#delta`): no LOT rounding,
 *     per the v3 spec, but it is still made whole when fractional shares are
 *     not permitted -- and making it whole is a rounding decision, so it
 *     obeys `round_direction` rather than silently rounding to nearest.
 *     Under `toward_zero` an explicit "246.7 shares" becomes 246, never 247:
 *     an instruction is not rounded up past itself.
 *   - `lot_size <= 1`: rounded to whole shares in the configured direction.
 *     This is the line that was missing.
 *   - `lot_size > 1`: rounded to a lot boundary in the configured direction,
 *     as before.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * --------------------------------
 * It does not treat a target as a ceiling. A target weight is a target; under
 * `nearest` it may legitimately be passed by a fraction of a share. Hard
 * ceilings -- a maximum weight, a maximum monetary commitment, an explicit
 * share cap, available cash -- are enforced separately in `normalizeSizing`
 * via `SizingConstraints`, because a ceiling must hold whatever the rounding
 * direction is, and clamping it here would conflate the two.
 *
 * @param shares - The computed share count (signed: + increases exposure)
 * @param config - Rounding configuration
 * @param isDirectSharesInput - True for `#target` / `#delta` (no lot rounding)
 * @returns [roundedShares, belowLotWarning]
 */
export function applyLotRounding(
  shares: number,
  config: RoundingConfig,
  isDirectSharesInput: boolean = false
): [number, boolean] {
  const {
    lot_size,
    min_lot_behavior,
    zero_threshold = 0,
    round_direction = 'toward_zero',
    allow_fractional = false,
  } = config

  // A fractional-share policy commits the quantity as computed. It still
  // respects a real lot size if one is configured, because a lot size and
  // fractional shares together mean "fractions of a lot are not tradeable".
  if (allow_fractional && (isDirectSharesInput || lot_size <= 1)) {
    return [shares, false]
  }

  // v3 spec: explicit share instructions carry no LOT rounding. They are
  // still made whole, in the configured direction.
  if (isDirectSharesInput) {
    return [roundToUnit(shares, 1, round_direction), false]
  }

  // lot_size 1 is not "no rounding" -- it is rounding to whole shares, and
  // the direction is the configured one. This is the defect this change fixes.
  if (lot_size <= 1) {
    return [roundToUnit(shares, 1, round_direction), false]
  }

  const absShares = Math.abs(shares)
  const sign = shares >= 0 ? 1 : -1

  // v3: Check zero threshold
  if (zero_threshold > 0 && absShares < zero_threshold) {
    return [0, true]
  }

  // Check if below minimum lot
  if (absShares < lot_size) {
    switch (min_lot_behavior) {
      case 'allow_zero':
      case 'zero':
        return [0, true]
      case 'round_to_one_lot':
        return [sign * lot_size, true]
      case 'warn':
        // Below a lot and told to warn rather than adjust: keep the quantity,
        // made whole in the configured direction. It used to round to nearest
        // here too, for the same reason the whole function did.
        return [roundToUnit(shares, 1, round_direction), true]
      case 'round':
      default: {
        // `min_lot_behavior: 'round'` names NEAREST deliberately and is not
        // the same setting as `round_direction`. It answers a different
        // question -- "this is smaller than one lot, do we trade a lot or
        // nothing" -- and nearest is the only answer that can resolve to
        // either. `round_direction` governs rounding BETWEEN lot boundaries,
        // which is the case below.
        const roundedToLot = Math.round(absShares / lot_size) * lot_size
        return [sign * roundedToLot, roundedToLot === 0]
      }
    }
  }

  // At or above one lot: round to a lot boundary in the configured direction.
  return [roundToUnit(shares, lot_size, round_direction), false]
}

// =============================================================================
// MAIN NORMALIZATION
// =============================================================================

/**
 * Normalize sizing input to computed values.
 *
 * This is the main entry point for sizing normalization.
 * Returns a NormalizedSizingResult with computed values, conflict detection, and warnings.
 */
export function normalizeSizing(ctx: NormalizationContext): NormalizedSizingResult {
  const {
    action,
    sizing_input,
    current_position,
    portfolio_total_value,
    price,
    rounding_config,
    active_weight_config,
    has_benchmark,
  } = ctx

  // Parse the sizing input
  const sizingContext: SizingContext = { has_benchmark }
  const parseResult = parseSizingInput(sizing_input, sizingContext)

  if (!parseResult.is_valid) {
    return {
      is_valid: false,
      direction_conflict: null,
      below_lot_warning: false,
      error: parseResult.error,
    }
  }

  const sizingSpec = toSizingSpec(sizing_input, parseResult)
  if (!sizingSpec) {
    return {
      is_valid: false,
      direction_conflict: null,
      below_lot_warning: false,
      error: 'Failed to create sizing spec',
    }
  }

  // Get current state
  const currentShares = current_position?.shares ?? 0
  const currentWeight = current_position?.weight ?? 0
  const currentActiveWeight = current_position?.active_weight ?? 0
  const benchmarkWeight = active_weight_config?.benchmark_weight ?? 0

  // Compute target values based on framework
  let targetShares: number
  let targetWeight: number
  let deltaShares: number
  let deltaWeight: number

  /*
   * ── The price gate ──────────────────────────────────────────────────────
   *
   * This used to be `if (priceValue <= 0)` and nothing else, which caught an
   * absent price and nothing about a wrong one. `price.timestamp` was already
   * on the context and was never read -- and every call site sets it to
   * `new Date()`, so reading it would have proved nothing anyway.
   *
   * The verdict is computed here on every path so a preview can render it. It
   * only INVALIDATES the result under `'enforce'`; a non-positive price is
   * refused in either mode, because dividing by it is meaningless.
   */
  const priceVerdict = assessSizingPrice(
    { price: price.price, asOf: price.as_of ?? null, basis: price.basis ?? null },
    {
      allowStaleBasis: ctx.allow_stale_basis ?? false,
      allowSeverelyStaleBasis: ctx.allow_severely_stale_basis ?? false,
      // Omitted by every production call site, so `assessSizingPrice` keeps
      // its own `Date.now()` default and nothing changes for them.
      ...(ctx.now !== undefined ? { now: ctx.now } : {}),
    },
  )

  const priceValue = price.price
  /*
   * The basis the weights are expressed in. Falls back to the execution price,
   * which is both the historical behaviour and the right answer whenever the
   * caller has only one price to give.
   */
  const valuationPrice =
    ctx.valuation_price != null &&
    Number.isFinite(ctx.valuation_price) &&
    ctx.valuation_price > 0
      ? ctx.valuation_price
      : priceValue
  if (priceValue <= 0) {
    return {
      is_valid: false,
      direction_conflict: null,
      below_lot_warning: false,
      error: 'Invalid price (must be > 0)',
      price_verdict: priceVerdict,
    }
  }

  if ((ctx.price_enforcement ?? 'advisory') === 'enforce' && !priceVerdict.usable) {
    return {
      is_valid: false,
      direction_conflict: null,
      below_lot_warning: false,
      error: `This trade cannot be sized: ${priceVerdict.reason ?? 'the price cannot be verified'}.`,
      price_verdict: priceVerdict,
    }
  }

  switch (sizingSpec.framework) {
    case 'weight_target':
      // Target absolute weight
      targetWeight = sizingSpec.value
      deltaWeight = targetWeight - currentWeight
      // Convert weight delta to shares
      deltaShares = (deltaWeight / 100) * portfolio_total_value / valuationPrice
      targetShares = currentShares + deltaShares
      break

    case 'weight_delta':
      // Delta weight change
      deltaWeight = sizingSpec.value
      targetWeight = currentWeight + deltaWeight
      // Convert weight delta to shares
      deltaShares = (deltaWeight / 100) * portfolio_total_value / valuationPrice
      targetShares = currentShares + deltaShares
      break

    case 'shares_target':
      // Target absolute shares
      targetShares = sizingSpec.value
      deltaShares = targetShares - currentShares
      // Convert shares to weight
      // Valuation price, not execution price: the resulting WEIGHT is a ratio
      // against a denominator measured at valuation prices, so the numerator
      // must be too. The execution price still governs cash and notional.
      const valueChange = deltaShares * valuationPrice
      deltaWeight = (valueChange / portfolio_total_value) * 100
      targetWeight = currentWeight + deltaWeight
      break

    case 'shares_delta':
      // Delta share change
      deltaShares = sizingSpec.value
      targetShares = currentShares + deltaShares
      // Convert shares to weight
      // Valuation price, for the same reason as `shares_target` above.
      const deltaValue = deltaShares * valuationPrice
      deltaWeight = (deltaValue / portfolio_total_value) * 100
      targetWeight = currentWeight + deltaWeight
      break

    case 'active_target':
      // Target active weight (vs benchmark)
      if (!has_benchmark) {
        return {
          is_valid: false,
          direction_conflict: null,
          below_lot_warning: false,
          error: 'No benchmark configured for active weight sizing',
        }
      }
      const targetActiveWeight = sizingSpec.value
      targetWeight = benchmarkWeight + targetActiveWeight
      deltaWeight = targetWeight - currentWeight
      deltaShares = (deltaWeight / 100) * portfolio_total_value / valuationPrice
      targetShares = currentShares + deltaShares
      break

    case 'active_delta':
      // Delta active weight change
      if (!has_benchmark) {
        return {
          is_valid: false,
          direction_conflict: null,
          below_lot_warning: false,
          error: 'No benchmark configured for active weight sizing',
        }
      }
      const deltaActiveWeight = sizingSpec.value
      deltaWeight = deltaActiveWeight // Active weight delta = portfolio weight delta
      targetWeight = currentWeight + deltaWeight
      deltaShares = (deltaWeight / 100) * portfolio_total_value / valuationPrice
      targetShares = currentShares + deltaShares
      break

    default:
      return {
        is_valid: false,
        direction_conflict: null,
        below_lot_warning: false,
        error: `Unknown sizing framework: ${sizingSpec.framework}`,
      }
  }

  // v3: Direct shares inputs (#target/#delta) do NOT apply lot rounding
  const isDirectSharesInput = sizingSpec.framework === 'shares_target' || sizingSpec.framework === 'shares_delta'

  /*
   * An explicitly authorized full exit.
   *
   * `w0` ("hold 0% of this") and `#0` ("hold 0 shares of this") are not
   * targets that rounding may approximate -- they are instructions to be out
   * of the position. Rounding them is how a book ends up holding 0.4 shares
   * of a name it was told to liquidate:
   *
   *   `w0` computes its delta from the WEIGHT, as
   *   `(0 - currentWeight)/100 * totalValue / price`, which only equals
   *   `-currentShares` when the book's weight was derived from the same price
   *   and the same total. In practice it lands slightly short -- say -246.68
   *   against 246.7 held -- and `toward_zero` then truncates it to -246,
   *   leaving 0.7 shares behind. With `lot_size: 100` and 150 held it would
   *   leave 50.
   *
   * So the delta is set to exactly the held quantity and no rounding is
   * applied. This cannot over-sell: it sells precisely what is held.
   *
   * It is deliberately narrow. It fires only on an explicit zero target, not
   * on a target that merely happens to round to zero, and not on an active
   * weight target that would net to zero exposure -- neither of those is the
   * user saying "be out of this".
   */
  const isFullExit =
    currentShares !== 0 &&
    sizingSpec.value === 0 &&
    (sizingSpec.framework === 'weight_target' || sizingSpec.framework === 'shares_target')

  // Apply lot rounding first (we need rounded shares for conflict detection)
  let roundedDeltaShares: number
  let belowLotWarning = false
  if (isFullExit) {
    roundedDeltaShares = -currentShares
  } else {
    ;[roundedDeltaShares, belowLotWarning] = applyLotRounding(
      deltaShares,
      rounding_config,
      isDirectSharesInput,
    )
  }

  // Then clamp to any hard ceiling. After rounding, never before: rounding is
  // what pushes a quantity over a boundary. See `applyHardConstraints`.
  const constrained = applyHardConstraints({
    deltaShares: roundedDeltaShares,
    currentShares,
    currentWeight,
    price: priceValue,
    portfolioTotalValue: portfolio_total_value,
    constraints: ctx.constraints,
    config: rounding_config,
    isFullExit,
  })
  roundedDeltaShares = constrained.deltaShares

  const roundedTargetShares = currentShares + roundedDeltaShares

  /*
   * Recompute weight with rounded shares -- at the VALUATION price.
   *
   * This line is the half of the defect a user actually sees. It overrides
   * whatever the switch above computed, so until it was fixed the DISPLAYED
   * target weight was restated at the execution price: a 6.07998% instruction
   * came back as 5.8615% because `roundedDeltaShares` was multiplied by
   * 129.86 against a denominator measured at 138.81. The share count and the
   * displayed weight were wrong in opposite directions, which is why the row
   * could not be made to reconcile from any single price.
   *
   * `currentWeight` is a valuation-basis ratio, so the term added to it must
   * be one as well.
   */
  const roundedDeltaWeight = (roundedDeltaShares * valuationPrice / portfolio_total_value) * 100
  const roundedTargetWeight = currentWeight + roundedDeltaWeight

  // v3: Detect direction conflict using shares_change (rounded delta shares)
  // Per spec: shares_change === 0 is always allowed
  const trigger = ctx.trigger ?? 'user_edit'
  const directionConflict = detectDirectionConflict(action, roundedDeltaShares, trigger)

  // Determine direction from delta
  const direction: 'buy' | 'sell' = roundedDeltaShares >= 0 ? 'buy' : 'sell'

  // Compute active weight if benchmark available
  let targetActiveWeight: number | undefined
  let deltaActiveWeightComputed: number | undefined
  if (has_benchmark && active_weight_config) {
    targetActiveWeight = roundedTargetWeight - benchmarkWeight
    deltaActiveWeightComputed = roundedDeltaWeight
  }

  // Build computed values
  const computed: ComputedValues = {
    direction,
    target_shares: roundedTargetShares,
    target_weight: roundedTargetWeight,
    delta_shares: roundedDeltaShares,
    delta_weight: roundedDeltaWeight,
    shares_change: roundedDeltaShares,  // v3: Alias for delta_shares, used for conflict detection
    delta_active_weight: deltaActiveWeightComputed,
    target_active_weight: targetActiveWeight,
    // Cash moves at the EXECUTION price. This one is deliberately not the
    // valuation price: it is what the desk pays.
    notional_value: Math.abs(roundedDeltaShares * priceValue),
    price_used: priceValue,
    /*
     * What the weights above are expressed in, recorded so a reader weeks
     * later can tell whether one price or two were involved. Equal to
     * `price_used` for every caller that has a single price.
     */
    valuation_price_used: valuationPrice,
    /*
     * The weight the position ACTUALLY reaches, as distinct from the
     * `target_weight` that was instructed.
     *
     * These differ for two reasons, both legitimate and both worth seeing:
     * share rounding, and an execution price that differs from the valuation
     * price. Buying `d` shares at the execution price while the position is
     * valued at the valuation price moves the portfolio total by
     * `d x (valuation - execution)`, because cash leaves at one price and
     * position value arrives at the other.
     *
     * A target is not achieved merely because it was displayed, so this is
     * computed rather than assumed.
     */
    achieved_weight: (() => {
      const proFormaTotal =
        portfolio_total_value + roundedDeltaShares * (valuationPrice - priceValue)
      if (!(proFormaTotal > 0)) return null
      return ((roundedTargetShares * valuationPrice) / proFormaTotal) * 100
    })(),
    price_timestamp: price.timestamp,
    // Provenance travels with the number into `lab_variants.computed` (jsonb),
    // so the booking guard can judge the price weeks after the sizing.
    price_as_of: price.as_of ?? null,
    price_basis: price.basis,
    price_gated: priceVerdict.gated,
  }

  return {
    is_valid: true,
    computed,
    direction_conflict: directionConflict,
    below_lot_warning: belowLotWarning,
    rounded_shares: roundedTargetShares,
    price_verdict: priceVerdict,
    constraint_binding: constrained.binding,
    full_exit: isFullExit,
  }
}

// =============================================================================
// BATCH NORMALIZATION
// =============================================================================

export interface BatchNormalizationInput {
  id: string
  action: TradeAction
  sizing_input: string
  asset_id: string
  current_position: CurrentPosition | null
  active_weight_config: ActiveWeightConfig | null
  /**
   * Per asset, because each position's baseline carries its own price. See
   * `valuation_price` on `NormalizationContext`. Omitted means "same as the
   * execution price for this asset".
   */
  valuation_price?: number | null
}

export interface BatchNormalizationResult {
  id: string
  result: NormalizedSizingResult
  sizing_spec: SizingSpec | null
}

/**
 * Normalize multiple variants in a batch.
 *
 * Uses Map-based O(n) approach for efficiency.
 */
export function normalizeSizingBatch(
  inputs: BatchNormalizationInput[],
  prices: Map<string, AssetPrice>,
  portfolio_total_value: number,
  rounding_config: RoundingConfig,
  has_benchmark: boolean
): Map<string, BatchNormalizationResult> {
  const results = new Map<string, BatchNormalizationResult>()

  for (const input of inputs) {
    const price = prices.get(input.asset_id)

    if (!price) {
      results.set(input.id, {
        id: input.id,
        result: {
          is_valid: false,
          direction_conflict: null,
          below_lot_warning: false,
          error: 'No price available for asset',
        },
        sizing_spec: null,
      })
      continue
    }

    const ctx: NormalizationContext = {
      action: input.action,
      sizing_input: input.sizing_input,
      current_position: input.current_position,
      portfolio_total_value,
      price,
      valuation_price: input.valuation_price ?? null,
      rounding_config,
      active_weight_config: input.active_weight_config,
      has_benchmark,
    }

    const result = normalizeSizing(ctx)

    // Parse sizing spec for storage
    const parseResult = parseSizingInput(input.sizing_input, { has_benchmark })
    const sizing_spec = parseResult.is_valid
      ? toSizingSpec(input.sizing_input, parseResult)
      : null

    results.set(input.id, {
      id: input.id,
      result,
      sizing_spec,
    })
  }

  return results
}

// =============================================================================
// VALIDATION HELPERS
// =============================================================================

/**
 * Check if any variants have direction conflicts.
 * Used to block Trade Sheet creation.
 */
export function hasAnyConflicts(results: Map<string, BatchNormalizationResult>): boolean {
  for (const result of results.values()) {
    if (result.result.direction_conflict) {
      return true
    }
  }
  return false
}

/**
 * Check if any variants have below-lot warnings.
 */
export function hasAnyBelowLotWarnings(results: Map<string, BatchNormalizationResult>): boolean {
  for (const result of results.values()) {
    if (result.result.below_lot_warning) {
      return true
    }
  }
  return false
}

/**
 * Get summary statistics for normalization results.
 */
export function getNormalizationSummary(results: Map<string, BatchNormalizationResult>): {
  total: number
  valid: number
  invalid: number
  conflicts: number
  below_lot_warnings: number
  total_notional: number
} {
  let valid = 0
  let invalid = 0
  let conflicts = 0
  let belowLotWarnings = 0
  let totalNotional = 0

  for (const result of results.values()) {
    if (result.result.is_valid) {
      valid++
      totalNotional += result.result.computed?.notional_value ?? 0
    } else {
      invalid++
    }
    if (result.result.direction_conflict) conflicts++
    if (result.result.below_lot_warning) belowLotWarnings++
  }

  return {
    total: results.size,
    valid,
    invalid,
    conflicts,
    below_lot_warnings: belowLotWarnings,
    total_notional: totalNotional,
  }
}
