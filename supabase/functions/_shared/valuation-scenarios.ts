/**
 * Probability-weighted valuation, and the conditions under which it refuses.
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 *
 * Asked what the analysts' cases said about $NVDA, the assistant returned
 * Bull 240 / Base 150 / Bear 85 correctly and then said:
 *
 *   "No probability weights are recorded on the scenarios, so I can't say
 *    whether the skew favours an add. The first step is to ask Mitchell for
 *    weights."
 *
 * The weights were recorded. All 68 rows on `analyst_price_targets` carry one;
 * those three are 25 / 55 / 20. That puts the weighted value at 159.50 against
 * a 125.18 close -- +27.4%, not the +91.7% of the bull case the recommendation
 * was sized off. The assistant had reached the prices sideways, through
 * `price_target_outcomes`, which a trigger derives from the canonical table and
 * which carries no weights. Telling a PM to go and ask a colleague for a figure
 * the firm already holds is worse than saying nothing: it is confidently wrong
 * about the firm's own research.
 *
 * ── Why the arithmetic is here and not in the prose ────────────────────────
 *
 * A sum of products over stored numbers is not a thing to ask a language model
 * for. Nothing downstream can check it, and one slipped digit reads exactly
 * like a correct answer. It is computed once, against the resolved price, so
 * the tool result and anything said about it cannot disagree.
 */

/** One row of `analyst_price_targets`, as the valuation read selects it. */
export interface ScenarioRow {
  price?: number | string | null
  probability?: number | string | null
}

export type WeightedScenarioRefusal =
  | 'no_scenarios'
  | 'missing_probability'
  | 'weights_do_not_sum'

export interface WeightedScenarioValue {
  /** The weighted value, or null where it cannot honestly be computed. */
  value: number | null
  /** Named only when `value` is null. */
  reason?: WeightedScenarioRefusal
  basis?: 'probability_weighted'
  scenario_count?: number
  weight_total_pct?: number
  compared_with_price?: number | null
  upside_pct?: number
  price_reason?: 'no_price'
}

/**
 * The probability-weighted value of a set of valuation cases.
 *
 * It returns a value only when EVERY case carries a weight and the weights sum
 * to 100 within a point of rounding. Weighting an incomplete set produces
 * something that looks like an expected value and is not one: dropping the bear
 * case silently removes precisely the part of the distribution the question is
 * about, and the result would read as the firm's considered view.
 *
 * `upside_pct` is omitted, not zeroed, when there is no price to compare
 * against. A return of 0% and "we do not know the price" are different claims
 * and a reader cannot tell them apart once both are written as a number.
 */
export function weightedScenarioValue(
  rows: ScenarioRow[] | null | undefined,
  price: number | null,
): WeightedScenarioValue {
  const scenarios = (rows || []).filter((r) => isNumeric(r?.price))
  if (scenarios.length === 0) return { value: null, reason: 'no_scenarios' }

  const unweighted = scenarios.some((r) => !isNumeric(r.probability))
  if (unweighted) {
    return { value: null, reason: 'missing_probability', scenario_count: scenarios.length }
  }

  const weightTotal = scenarios.reduce((sum, r) => sum + Number(r.probability), 0)
  if (Math.abs(weightTotal - 100) > 1) {
    return {
      value: null,
      reason: 'weights_do_not_sum',
      weight_total_pct: round2(weightTotal),
      scenario_count: scenarios.length,
    }
  }

  const value = round2(scenarios.reduce(
    (sum, r) => sum + (Number(r.price) * Number(r.probability) / 100), 0,
  ))

  const out: WeightedScenarioValue = {
    value,
    basis: 'probability_weighted',
    scenario_count: scenarios.length,
    weight_total_pct: round2(weightTotal),
  }

  if (price !== null && Number.isFinite(price) && price > 0) {
    out.compared_with_price = price
    out.upside_pct = Math.round(((value / price) - 1) * 1000) / 10
  } else {
    out.compared_with_price = null
    out.price_reason = 'no_price'
  }
  return out
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/**
 * A usable number, where null is NOT one.
 *
 * `Number(null)` is 0 and `Number('')` is 0, both finite. So the obvious
 * `Number.isFinite(Number(x))` admits a case with no price as a case worth
 * zero, which drags the weighted value toward zero and reports that as the
 * firm's view. The first version of this module did exactly that and the test
 * "ignores a case with no price rather than treating it as zero" caught it.
 */
function isNumeric(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return false
  return Number.isFinite(Number(v))
}
