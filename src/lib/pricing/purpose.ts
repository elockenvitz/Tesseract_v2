/**
 * What a price is FOR, and what that implies about fitness.
 *
 * ── Why purpose is part of the question ──────────────────────────────────
 *
 * There is no single answer to "is this price good enough". A 40-day-old
 * close is perfectly fine beside a chart and unacceptable as the divisor
 * that turns a target weight into a share count. The product had been
 * answering the question once, with one five-day window, and then every
 * consumer either ignored the verdict or re-derived its own -- which is how
 * the same instrument came to show four different prices on one screen.
 *
 * So the purpose is an ARGUMENT to resolution, not a property of the data.
 * The same stored close resolves to `ok` for a chart and `refused` for
 * sizing, from one authority, with one set of inputs.
 *
 * ── The classes are the eight consumer classes from the F-013 design ─────
 *
 * Deliberately not a free-form string. A new consumer has to pick one of
 * these and therefore has to decide what it is doing with the number, which
 * is the decision that kept being skipped.
 */

import {
  DAILY_CLOSE_POLICY,
  INTRADAY_QUOTE_POLICY,
  type FreshnessPolicy,
} from '../market-data/freshness'
/**
 * Past this age a price stops being evidence of what something is worth,
 * rather than merely being old.
 *
 * ── Why this constant lives HERE ─────────────────────────────────────────
 *
 * C-1 (PR #381) introduced the same threshold in
 * `market-data/sizing-price.ts`, because sizing was the first consumer to
 * need it. That was the right place for one consumer and the wrong place for
 * the product: "how old is too old to commit against" is a pricing-authority
 * policy that valuation, simulation, AI context and sizing must all answer
 * identically. Two constants meaning the same thing is precisely the quiet
 * disagreement this module exists to prevent.
 *
 * So this is the canonical declaration, and `sizing-price.ts` must import it
 * from here rather than redeclare it.
 *
 * CONSOLIDATED (C-1, #381): `sizing-price.ts` re-exports this binding and no
 * longer declares its own. An earlier draft of THIS file imported the
 * constant from there, before C-1 merged, and silently got `undefined` --
 * which made every purpose skip the severe tier and accept a 400-day price
 * to size a commitment. Five tests failed and said so. The direction is now
 * fixed: policy is declared here and consumed there, never the reverse.
 *
 * ── Why 30 days, and why it is still provisional ─────────────────────────
 *
 * `DAILY_CLOSE_POLICY.maxAgeMs` is 5 days, and measured against production
 * the book's median current mark is 186 days old, with 1,098 of 1,204
 * positions marked more than 30 days ago. Refusing everything past the
 * freshness policy would refuse acceptance in eleven of twelve
 * organizations, including the only one with real trade history -- which is
 * why there are two tiers rather than one stricter tier.
 *
 * 30 days is the point past which 91% of the book sits, which makes it the
 * smallest threshold that is not simply "all of it". That measures the
 * CORPUS, not the age at which a price stops being evidence of value, so the
 * value remains a PLACEHOLDER pending the user's decision.
 *
 * It is a classification boundary, not a licence. 30 days is NOT an
 * acceptable actionable pricing age: everything inside it is still judged by
 * the ordinary freshness policy, and `sizing` refuses outright past it.
 */
export const SEVERE_STALE_AFTER_MS = 30 * 24 * 60 * 60 * 1000

export type PricePurpose =
  /** Class 1. Asset header, charts, lists, screens. Never refuse a price for age. */
  | 'informational'
  /** Class 2. NAV, weights, concentration. Indicative, always labelled. */
  | 'valuation'
  /** Class 4. Trade Lab variants. Shown, but not promotable when unfit. */
  | 'simulation'
  /** Class 5. Weight to shares, decision commitment. May and must refuse. */
  | 'sizing'
  /** Class 6. Pre-trade notional. Shown, labelled, never blocking. */
  | 'execution_estimate'
  /** Class 8. ACT AI financial context and derived judgments. */
  | 'ai_context'

/**
 * Class 3 (historical valuation) and class 7 (confirmed execution) are
 * deliberately NOT purposes here.
 *
 * Class 7 is immutable: a recorded execution price is never re-resolved, so
 * asking this module for one would be a category error. Class 3 asks a
 * different question -- "what was the close ON a date" -- which is a lookup,
 * not a resolution of "current", and conflating the two is exactly how a
 * historical valuation ends up silently using today's price. Both are named
 * here so the omission reads as a decision.
 */
export type NonResolvablePriceClass = 'historical_valuation' | 'confirmed_execution'

/** What a consumer must do when the resolved price is not fully fit. */
export type UnfitBehaviour =
  /** Show it, label it with its as-of. Never hide a price for being old. */
  | 'label'
  /** Show it, but block the action it would otherwise authorize. */
  | 'block_action'
  /** Do not use it at all. */
  | 'refuse'

export interface PurposePolicy {
  purpose: PricePurpose
  /** The freshness window this purpose judges a price by. */
  freshness: FreshnessPolicy
  /**
   * Past this age the price stops being evidence, not merely old.
   * `null` means this purpose has no severity tier -- informational display
   * does not, because an old price is still the truth about an old price.
   */
  severeAfterMs: number | null
  /** What happens at the stale tier. */
  onStale: UnfitBehaviour
  /** What happens at the severe tier, where one exists. */
  onSevere: UnfitBehaviour
  /**
   * Whether an undated price (no `effectiveAt`) may be used.
   *
   * False everywhere that money moves. `assets.current_price` is the undated
   * case in practice: the column has no timestamp anywhere in the schema, so
   * nothing can establish when it was true.
   */
  allowUndated: boolean
  /**
   * Whether the raw-versus-adjusted distinction must be known.
   *
   * True only where a split would change the answer materially. Every close
   * currently stored is `'unknown'`, so a purpose that required this would
   * refuse everything today -- which is why only `sizing` asks, and asks as
   * a label rather than a refusal. See `adjustmentIsBlocking`.
   */
  requiresKnownAdjustment: boolean
}

/**
 * Every purpose that can move money reads the SAME `SEVERE_STALE_AFTER_MS`
 * declared above, and C-1's sizing path reads it from here too. That is the
 * point of the table: the severe tier is one number with one owner, so a
 * change to it cannot land for sizing and miss valuation.
 */
const POLICIES: Record<PricePurpose, PurposePolicy> = {
  informational: {
    purpose: 'informational',
    freshness: DAILY_CLOSE_POLICY,
    // No severity tier. A year-old close is still honestly a year-old close,
    // and hiding it leaves the reader with nothing, which is worse.
    severeAfterMs: null,
    onStale: 'label',
    onSevere: 'label',
    allowUndated: true,
    requiresKnownAdjustment: false,
  },
  valuation: {
    purpose: 'valuation',
    freshness: DAILY_CLOSE_POLICY,
    severeAfterMs: SEVERE_STALE_AFTER_MS,
    onStale: 'label',
    // Still shown -- a portfolio with no value at all is useless -- but the
    // label becomes mandatory and the figure is indicative, never a mark.
    onSevere: 'label',
    allowUndated: false,
    requiresKnownAdjustment: false,
  },
  simulation: {
    purpose: 'simulation',
    freshness: DAILY_CLOSE_POLICY,
    severeAfterMs: SEVERE_STALE_AFTER_MS,
    onStale: 'label',
    // The variant still prices and still displays. What it may not do is
    // become a committed trade. That is F-003b's dependency.
    onSevere: 'block_action',
    allowUndated: false,
    requiresKnownAdjustment: false,
  },
  sizing: {
    purpose: 'sizing',
    freshness: DAILY_CLOSE_POLICY,
    severeAfterMs: SEVERE_STALE_AFTER_MS,
    // Usable but recorded as gated -- the deliberate book-basis rule.
    onStale: 'label',
    onSevere: 'refuse',
    allowUndated: false,
    requiresKnownAdjustment: true,
  },
  execution_estimate: {
    purpose: 'execution_estimate',
    freshness: DAILY_CLOSE_POLICY,
    severeAfterMs: SEVERE_STALE_AFTER_MS,
    onStale: 'label',
    onSevere: 'label',
    allowUndated: false,
    requiresKnownAdjustment: false,
  },
  ai_context: {
    purpose: 'ai_context',
    freshness: DAILY_CLOSE_POLICY,
    severeAfterMs: SEVERE_STALE_AFTER_MS,
    onStale: 'label',
    /*
     * Labelled, not refused, but the label is load-bearing: the measured
     * failure was "NVDA is larger than its conviction" stated flatly from a
     * stale input. An AI answer may use an old price only while saying how
     * old, which is the same rule as valuation with a stricter obligation
     * to speak it.
     */
    onSevere: 'label',
    allowUndated: false,
    requiresKnownAdjustment: false,
  },
}

export function purposePolicy(purpose: PricePurpose): PurposePolicy {
  return POLICIES[purpose]
}

/** Every purpose, for exhaustiveness tests and for the ops diagnostic. */
export const ALL_PRICE_PURPOSES = Object.keys(POLICIES) as PricePurpose[]

/**
 * Whether an unknown raw/adjusted distinction should BLOCK rather than label.
 *
 * Currently always false, and that is a deliberate, documented concession
 * rather than an oversight: `price_history_cache` has no adjustment column,
 * so every stored close resolves as `'unknown'`. A blocking rule would refuse
 * every price in the product on day one.
 *
 * It is a function rather than a constant so that the day the column exists,
 * the switch is here, with this comment attached, instead of being rediscovered.
 */
export function adjustmentIsBlocking(purpose: PricePurpose): boolean {
  // Referenced so the parameter is not dead weight, and so the day this
  // becomes per-purpose the signature does not have to change.
  void purpose
  return false
}

/**
 * The window a LIVE QUOTE is judged by, whatever the purpose.
 *
 * Deliberately purpose-independent, unlike the daily-close window. A quote is
 * either current or it is not a quote, and fifteen minutes is the provider's
 * delay rather than a tolerance we get to tune per consumer. A purpose that
 * wants more slack than this should be reading a close, not a quote.
 */
export const LIVE_QUOTE_POLICY: FreshnessPolicy = INTRADAY_QUOTE_POLICY
