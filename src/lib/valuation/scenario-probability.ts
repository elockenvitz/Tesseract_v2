/**
 * Scenario probability: one place that knows the units.
 *
 * `analyst_price_targets.probability` stores WHOLE PERCENTAGE POINTS — 20
 * means 20%, not 2000% and not 0.2%. Three independent things agree, which is
 * why this is a convention and not a guess:
 *
 *   1. The stored data. All 68 rows carrying a probability sit between 20 and
 *      55, and not one is at or below 1. A fraction-encoded column would be
 *      full of 0.2s.
 *   2. The writer. `MobileCaseTargets` saves `parseFloat(probability)` from a
 *      plain number field and reads it straight back as
 *      `Number(t.probability).toFixed(0)}%` — no scaling on either side.
 *   3. The valuation authority. `weightedScenarioValue` computes
 *      `price * probability / 100`, which is only correct for whole points.
 *
 * Nothing in the database enforces this. There is no CHECK constraint on the
 * column, so the convention lives entirely in code — which is exactly how two
 * consumers came to multiply by 100 a second time and print 2000%, 5500% and
 * 2500% for a set of cases summing to 100.
 *
 * This function exists so the next consumer has something to call instead of
 * deciding the units for itself.
 */

/**
 * Format a stored scenario probability for display.
 *
 * Returns null when there is nothing to show, so callers render nothing at
 * all rather than a placeholder — an absent probability is not 0%.
 */
export function formatScenarioProbability(
  probability: number | string | null | undefined
): string | null {
  if (probability === null || probability === undefined || probability === '') return null

  const value = Number(probability)
  if (!Number.isFinite(value)) return null

  return `${Math.round(value)}%`
}
