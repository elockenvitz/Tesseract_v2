/**
 * Probability-weighted valuation, and the conditions under which it refuses.
 *
 * ── Why this is a duplicate, and why that is correct here ──────────────────
 *
 * The same rule lives in `supabase/functions/_shared/valuation-scenarios.ts`,
 * where ACT AI uses it. That file is a DENO module: it sits outside the app's
 * tsconfig graph, and importing it from `src` does not resolve. The first
 * version of this change did exactly that and broke twelve unrelated test
 * suites through the module graph, because an unresolved import does not fail
 * in one file -- it fails in everything that reaches it.
 *
 * So this repository duplicates and pins instead, as
 * `src/lib/market-data/eodhd-series.ts` already does for `_shared/eodhd.ts`.
 *
 * The mirror test LANDED in #606: `__tests__/valuation-mirror.test.ts` imports
 * both copies of this rule AND both copies of the case-resolution rule, runs
 * them over the same fixtures, and requires identical output. Four injections
 * against it fail by name; two of them initially PASSED and exposed real gaps
 * (no fixture tied on timestamp, nothing near the tolerance line), which is
 * why there are now `TIED` and 104% / 100.5% fixtures.
 *
 * This paragraph previously said the test did not exist. It is corrected
 * rather than deleted: a comment asserting the absence of a gate is as
 * load-bearing as one asserting its presence, and this file's own history is
 * that the opposite claim -- a comment promising a mirror test that was never
 * written -- survived two releases.
 *
 * ── Why the rule exists ────────────────────────────────────────────────────
 *
 * Asked what the analysts' cases said about $NVDA, ACT AI returned Bull 240 /
 * Base 150 / Bear 85 correctly and then said the scenarios carried no weights.
 * All 68 rows carry one; those three are 25 / 55 / 20. And the asset header
 * published 240 as "firm target" at "+94.1%" -- one official case out of
 * three, picked by an unordered query. The weighted value is 159.50, which
 * against a 123.62 price is +29.0%, not +94.1%.
 *
 * ── Why it refuses more often than it answers ──────────────────────────────
 *
 * A value is returned only when EVERY case carries a weight and the weights
 * sum to 100 within a point of rounding. Weighting an incomplete set produces
 * something that looks like an expected value and is not one: dropping the
 * bear case silently removes precisely the part of the distribution the
 * question is about, and the result reads as the firm's considered view.
 */

/** One row of `analyst_price_targets`, as the valuation reads select it. */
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
 * firm's view.
 */
function isNumeric(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return false
  return Number.isFinite(Number(v))
}
