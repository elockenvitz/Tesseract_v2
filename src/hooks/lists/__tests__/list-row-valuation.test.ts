/**
 * A list row and the asset header must publish the SAME number.
 *
 * ── The defect ────────────────────────────────────────────────────────────
 *
 * `useBatchedTargets` selected `asset_id, price, is_official, updated_at`,
 * ordered by `updated_at` descending, and took one row per asset through
 * `pickPerAsset`. A row of `analyst_price_targets` is ONE SCENARIO of a
 * ladder, so the list published a single scenario as "the view".
 *
 * Measured on deployed staging, from the PM seat, on "Positions Under
 * Review":
 *
 *   NVDA  list said $85.00  (-28.7%)   header and ACT AI said $160 (+33.8%)
 *   MSFT  list said $620.00 (+46.8%)   weighted value is $506.00
 *   UNH   list said $470.00 (+39.2%)   weighted value is $365.50
 *   PG    list said $165.00            weighted value is $166.50
 *   META  list said $720.00            weighted value is $720.00
 *
 * NVDA surfaced its BEAR, MSFT and UNH their BULL, PG and META their Base.
 * Not consistently any scenario -- all three rows of each ladder were written
 * the same day, so `updated_at` tied and the winner was whatever Postgres
 * returned first. NVDA is the asset the recording package designates as the
 * safe one to film.
 *
 * ── What this test pins ───────────────────────────────────────────────────
 *
 * The fixtures are the REAL staging ladders. The expected values are the ones
 * the asset header and ACT AI publish. A regression that re-collapses the
 * ladder fails here by name, naming the scenario it wrongly surfaced.
 */
import { describe, it, expect } from 'vitest'
import { resolveValuationCases } from '../../../lib/valuation/case-resolution'
import { weightedScenarioValue } from '../../../lib/valuation/weighted-scenarios'

const ANALYST = 'demo-analyst-456942a9'

/** The ladders exactly as staging holds them, same-day timestamps included. */
const LADDERS: Record<string, Array<{ scenario: string; price: number; probability: number }>> = {
  NVDA: [
    { scenario: 'Bull', price: 240, probability: 25 },
    { scenario: 'Base', price: 150, probability: 55 },
    { scenario: 'Bear', price: 85, probability: 20 },
  ],
  MSFT: [
    { scenario: 'Bull', price: 620, probability: 25 },
    { scenario: 'Base', price: 500, probability: 55 },
    { scenario: 'Bear', price: 380, probability: 20 },
  ],
  UNH: [
    { scenario: 'Bull', price: 470, probability: 25 },
    { scenario: 'Base', price: 360, probability: 55 },
    { scenario: 'Bear', price: 250, probability: 20 },
  ],
  PG: [
    { scenario: 'Bull', price: 195, probability: 25 },
    { scenario: 'Base', price: 165, probability: 55 },
    { scenario: 'Bear', price: 135, probability: 20 },
  ],
  META: [
    { scenario: 'Bull', price: 880, probability: 25 },
    { scenario: 'Base', price: 720, probability: 55 },
    { scenario: 'Bear', price: 520, probability: 20 },
  ],
}

/** The value the asset header and ACT AI publish for each. */
const EXPECTED: Record<string, number> = {
  NVDA: 159.5,
  MSFT: 506,
  UNH: 365.5,
  PG: 166.5,
  META: 720,
}

/** What the broken read surfaced, so the test can say it is NOT that. */
const WRONG: Record<string, { price: number; scenario: string }> = {
  NVDA: { price: 85, scenario: 'Bear' },
  MSFT: { price: 620, scenario: 'Bull' },
  UNH: { price: 470, scenario: 'Bull' },
  PG: { price: 165, scenario: 'Base' },
  META: { price: 720, scenario: 'Base' },
}

/**
 * Rows as the list read returns them: every scenario, one author, all written
 * the same instant. The identical timestamp is the point -- it is what made
 * the old `order by updated_at` non-deterministic.
 */
function rowsFor(symbol: string, userId = ANALYST) {
  const SAME_INSTANT = '2026-11-30T12:00:00Z'
  return LADDERS[symbol].map((c) => ({
    id: `${symbol}-${c.scenario}`,
    asset_id: symbol,
    user_id: userId,
    scenario_id: `sc-${c.scenario}`,
    price: c.price,
    probability: c.probability,
    is_official: true,
    created_at: SAME_INSTANT,
    updated_at: SAME_INSTANT,
    scenarios: { name: c.scenario },
  }))
}

/** Exactly what the hook now does per asset. */
function resolveLikeTheList(symbol: string, coveringUserId: string | null = ANALYST) {
  const resolved = resolveValuationCases(rowsFor(symbol), { coveringUserId })
  const weighted = weightedScenarioValue(resolved.cases, null)
  return { resolved, weighted }
}

describe('a list row resolves the ladder, not one row out of it', () => {
  for (const symbol of Object.keys(LADDERS)) {
    it(`${symbol} publishes ${EXPECTED[symbol]}, the same value as the asset header`, () => {
      const { weighted } = resolveLikeTheList(symbol)
      expect(weighted.value).toBeCloseTo(EXPECTED[symbol], 2)
    })

    it(`${symbol} does NOT publish its ${WRONG[symbol].scenario} case alone`, () => {
      const { weighted } = resolveLikeTheList(symbol)
      if (EXPECTED[symbol] === WRONG[symbol].price) {
        /*
         * PG and META coincide: their Base happens to sit at or near the
         * weighted value, which is exactly why the bug survived review -- two
         * of the five rows on screen looked right. Asserted explicitly so the
         * coincidence is recorded rather than read as a passing check.
         */
        expect(weighted.value).toBeCloseTo(EXPECTED[symbol], 2)
        return
      }
      expect(weighted.value).not.toBeCloseTo(WRONG[symbol].price, 2)
    })

    it(`${symbol} spans all three cases`, () => {
      const { resolved } = resolveLikeTheList(symbol)
      expect(resolved.cases).toHaveLength(3)
    })
  }

  it('NVDA is the one the recording package films, and it moves 65 points', () => {
    /*
     * Stated as its own assertion because this is the number that matters
     * commercially: the designated filming asset showed -28.7% where the
     * firm's coverage case is +33.8%.
     */
    const { weighted } = resolveLikeTheList('NVDA')
    expect(weighted.value).toBeCloseTo(159.5, 2)
    const wrongUpside = (85 - 119.22) / 119.22 * 100
    const rightUpside = (159.5 - 119.22) / 119.22 * 100
    expect(wrongUpside).toBeCloseTo(-28.7, 1)
    expect(rightUpside).toBeCloseTo(33.8, 1)
  })
})

describe('refusals produce no number rather than a fallback row', () => {
  it('an incoherent weight set yields null, not the nearest case', () => {
    const rows = rowsFor('NVDA').map(r =>
      r.scenario_id === 'sc-Bear' ? { ...r, probability: 45 } : r,
    )
    const resolved = resolveValuationCases(rows, { coveringUserId: ANALYST })
    const weighted = weightedScenarioValue(resolved.cases, null)
    expect(weighted.value).toBeNull()
    expect(weighted.reason).toBe('weights_do_not_sum')
    /* The fallback is the bug. A reader seeing 150 here would believe the
       firm's view is the Base case. */
    expect(weighted.value).not.toBe(150)
  })

  it('a missing probability yields null', () => {
    const rows = rowsFor('NVDA').map(r =>
      r.scenario_id === 'sc-Bull'
        ? { ...r, probability: null as number | null }
        : r,
    )
    const resolved = resolveValuationCases(rows, { coveringUserId: ANALYST })
    expect(weightedScenarioValue(resolved.cases, null).value).toBeNull()
  })

  it('no cases at all yields null, with a distinguishable reason', () => {
    const resolved = resolveValuationCases([], { coveringUserId: ANALYST })
    const weighted = weightedScenarioValue(resolved.cases, null)
    expect(weighted.value).toBeNull()
    expect(weighted.reason).toBe('no_scenarios')
  })
})

describe('the list never blends two analysts', () => {
  it('a second analyst on the same asset does not enter the number', () => {
    const mine = rowsFor('NVDA', 'analyst-a')
    const theirs = rowsFor('NVDA', 'analyst-b').map(r => ({
      ...r,
      id: `${r.id}-b`,
      price: Number(r.price) * 2,
    }))
    const resolved = resolveValuationCases([...mine, ...theirs], {
      coveringUserId: 'analyst-a',
    })
    const weighted = weightedScenarioValue(resolved.cases, null)
    // The covering analyst's ladder, untouched by the other one.
    expect(weighted.value).toBeCloseTo(159.5, 2)
    expect(resolved.cases).toHaveLength(3)
    expect(resolved.cases.every(c => c.user_id === 'analyst-a')).toBe(true)
    // ...and the other analyst is preserved, not discarded.
    expect(resolved.superseded.length).toBeGreaterThan(0)
  })

  it('with no coverage on record it still picks ONE author, not a blend', () => {
    const mine = rowsFor('NVDA', 'analyst-a')
    const theirs = rowsFor('NVDA', 'analyst-b').map(r => ({
      ...r,
      id: `${r.id}-b`,
      price: Number(r.price) * 2,
    }))
    const resolved = resolveValuationCases([...mine, ...theirs], {
      coveringUserId: null,
    })
    const authors = new Set(resolved.cases.map(c => c.user_id))
    expect(authors.size).toBe(1)
    expect(resolved.authority).toBe('individual_analyst')
  })
})
