import { describe, it, expect } from 'vitest'
import {
  weightedScenarioValue,
} from '../../../../supabase/functions/_shared/valuation-scenarios'

/**
 * The number a PM actually needs, and the four ways it must refuse.
 *
 * Asked what the analysts' cases said about $NVDA, the assistant returned the
 * three prices correctly and then said "No probability weights are recorded on
 * the scenarios... The first step is to ask Mitchell for weights." All 68 rows
 * on `analyst_price_targets` carry a weight. These tests pin the real figures
 * from that asset, and pin each refusal, because a refusal that quietly
 * becomes a number is the defect -- not an error.
 */

/** $NVDA as the firm records it: 2026-11-30, David Mitchell, all official. */
const NVDA = [
  { price: 240, probability: 25 },
  { price: 150, probability: 55 },
  { price: 85, probability: 20 },
]
/** The stored daily close as of 2026-12-14. */
const NVDA_CLOSE = 125.18

describe('weightedScenarioValue', () => {
  it('computes the figure the assistant said it could not', () => {
    // 240*.25 + 150*.55 + 85*.20 = 60 + 82.5 + 17 = 159.50
    const r = weightedScenarioValue(NVDA, NVDA_CLOSE)
    expect(r.value).toBe(159.5)
    expect(r.basis).toBe('probability_weighted')
    expect(r.scenario_count).toBe(3)
    expect(r.weight_total_pct).toBe(100)
  })

  it('states the upside against the price, which is the point of it', () => {
    // 159.50 / 125.18 - 1 = +27.4%. The bull case alone is +91.7%, and the
    // recommendation was sized off that one.
    const r = weightedScenarioValue(NVDA, NVDA_CLOSE)
    expect(r.upside_pct).toBe(27.4)
    expect(r.compared_with_price).toBe(NVDA_CLOSE)
  })

  it('accepts numeric strings, which is how PostgREST returns numerics', () => {
    // `price` and `probability` are numeric columns; the client hands them
    // back as strings. Reading them as-is would make every weight NaN and
    // every answer a refusal.
    const r = weightedScenarioValue(
      [{ price: '240', probability: '25' },
        { price: '150', probability: '55' },
        { price: '85', probability: '20' }],
      NVDA_CLOSE,
    )
    expect(r.value).toBe(159.5)
  })

  it('REFUSES when any case carries no weight', () => {
    // Weighting two of three cases silently drops the third, and the dropped
    // one is where the risk lives. The result would read as the firm's view.
    const r = weightedScenarioValue(
      [{ price: 240, probability: 25 },
        { price: 150, probability: 55 },
        { price: 85, probability: null }],
      NVDA_CLOSE,
    )
    expect(r.value).toBeNull()
    expect(r.reason).toBe('missing_probability')
    expect(r.scenario_count).toBe(3)
    expect(r.upside_pct).toBeUndefined()
  })

  it('REFUSES when the weights do not sum to 100', () => {
    const r = weightedScenarioValue(
      [{ price: 240, probability: 25 }, { price: 150, probability: 25 }],
      NVDA_CLOSE,
    )
    expect(r.value).toBeNull()
    expect(r.reason).toBe('weights_do_not_sum')
    expect(r.weight_total_pct).toBe(50)
  })

  it('tolerates a point of rounding in the weights', () => {
    // 33/33/33 is a real way to say "I have no view on which". Refusing it
    // would be pedantry; refusing 50/25 is not.
    const r = weightedScenarioValue(
      [{ price: 240, probability: 33 },
        { price: 150, probability: 33 },
        { price: 85, probability: 33 }],
      NVDA_CLOSE,
    )
    expect(r.value).not.toBeNull()
    expect(r.weight_total_pct).toBe(99)
  })

  it('REFUSES when there are no cases at all', () => {
    expect(weightedScenarioValue([], NVDA_CLOSE).reason).toBe('no_scenarios')
    expect(weightedScenarioValue(null, NVDA_CLOSE).reason).toBe('no_scenarios')
    expect(weightedScenarioValue(undefined, NVDA_CLOSE).reason).toBe('no_scenarios')
  })

  it('ignores a case with no price rather than treating it as zero', () => {
    // A case with no number is not a case worth 0. Counting it would drag the
    // weighted value toward zero and report that as the firm's view.
    const r = weightedScenarioValue(
      [{ price: 240, probability: 25 },
        { price: 150, probability: 55 },
        { price: 85, probability: 20 },
        { price: null, probability: 0 }],
      NVDA_CLOSE,
    )
    expect(r.value).toBe(159.5)
    expect(r.scenario_count).toBe(3)
  })

  it('omits the upside, rather than zeroing it, when there is no price', () => {
    // "0%" and "we do not know the price" are different claims, and a reader
    // cannot tell them apart once both are written as a number.
    for (const price of [null, 0, Number.NaN]) {
      const r = weightedScenarioValue(NVDA, price as number | null)
      expect(r.value).toBe(159.5)
      expect(r.upside_pct).toBeUndefined()
      expect(r.compared_with_price).toBeNull()
      expect(r.price_reason).toBe('no_price')
    }
  })

  it('never reports the bull case as the weighted value', () => {
    // The specific wrong answer: sizing off the best case. 159.50 must sit
    // between the base and the bull, nearer the base, because the base carries
    // the majority of the weight.
    const r = weightedScenarioValue(NVDA, NVDA_CLOSE)
    expect(r.value!).toBeGreaterThan(150)
    expect(r.value!).toBeLessThan(240)
    expect(r.value!).toBeLessThan((150 + 240) / 2)
  })
})
