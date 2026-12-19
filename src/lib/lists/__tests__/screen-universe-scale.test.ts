/**
 * A screen larger than one list's price budget.
 *
 * The closure assignment asks for a synthetic authorized universe of more
 * than 48 securities, demonstrating that the implementation either
 * evaluates every supported record or accurately identifies its limitation.
 * This file does both, against the deterministic engine directly — no
 * network, no hook, no React.
 *
 * ── The defect it pins ───────────────────────────────────────────────────
 *
 * `useListPriceHistory` caps at 48 symbols. Before the whole-universe
 * latest-close read, security #49 onward had `_lastClose: null`, so every
 * price-dependent condition answered "insufficient data" — the engine was
 * right about the row it was given and the row was wrong. A screen over
 * production's ~912 assets would have reported 48 evaluable and the rest
 * unknown while the data sat in the cache.
 *
 * The distinction that matters, and the one asserted below: a security
 * with no close must be INSUFFICIENT, never a non-match. A non-match says
 * "we checked and it failed"; this one was never checked.
 */

import { describe, it, expect } from 'vitest'
import { countScreenResults, evaluateCriteriaTri } from '../screen-evaluation'
import type { ScreenCriteria } from '../screen-types'

const UNIVERSE_SIZE = 120
const OLD_BUDGET = 48

/**
 * A universe where every security has a target, and only the first
 * `priced` of them have a close — exactly the shape the capped read
 * produced.
 */
function universe(priced: number) {
  return Array.from({ length: UNIVERSE_SIZE }, (_, i) => {
    const close = i < priced ? 100 : null
    // Alternating targets so matches and non-matches are both present
    // among the priced names, and the three buckets are distinguishable.
    const target = i % 2 === 0 ? 130 : 102
    return {
      id: `a-${i}`,
      symbol: `S${i}`,
      sector: 'Technology',
      _lastClose: close,
      _baseTargetPrice: target,
      _priceCovered: close === null ? null : 'yes',
      // The engine divides target by basis; with no basis there is no
      // upside, which is the whole point.
      _baseUpsidePct: close === null ? null : ((target - close) / close) * 100,
    }
  })
}

const upsideOver10: ScreenCriteria = {
  id: 'g',
  combinator: 'AND',
  rules: [{ id: 'r1', field: 'base_upside_pct', op: 'gt', value: 10 }],
}

describe('a universe larger than one list price budget', () => {
  it('is larger than the budget, or this file proves nothing', () => {
    expect(UNIVERSE_SIZE).toBeGreaterThan(OLD_BUDGET)
  })

  it('evaluates every security once the whole universe is priced', () => {
    const counts = countScreenResults(universe(UNIVERSE_SIZE), upsideOver10)
    expect(counts.total).toBe(UNIVERSE_SIZE)
    expect(counts.insufficient).toBe(0)
    // Even indices get +30%, odd get +2%.
    expect(counts.matched).toBe(UNIVERSE_SIZE / 2)
    expect(counts.failed).toBe(UNIVERSE_SIZE / 2)
    expect(counts.matched + counts.failed + counts.insufficient).toBe(counts.total)
  })

  it('names its limitation exactly when only the budget is priced', () => {
    // The old behaviour, asserted so a regression is visible as a number:
    // 72 securities unevaluated, reported as insufficient — NOT as failing.
    const counts = countScreenResults(universe(OLD_BUDGET), upsideOver10)
    expect(counts.total).toBe(UNIVERSE_SIZE)
    expect(counts.insufficient).toBe(UNIVERSE_SIZE - OLD_BUDGET)
    expect(counts.matched).toBe(OLD_BUDGET / 2)
    expect(counts.failed).toBe(OLD_BUDGET / 2)
    expect(counts.matched + counts.failed + counts.insufficient).toBe(counts.total)
  })

  it('never counts an unpriced security as a failure', () => {
    // This is the financial claim. A PM reading "non-match" concludes the
    // firm priced it and it did not clear the bar.
    const rows = universe(OLD_BUDGET)
    for (const row of rows.slice(OLD_BUDGET)) {
      expect(evaluateCriteriaTri(row, upsideOver10)).toBe(null)
    }
  })

  it('does not let a missing close match a NEGATIVE condition either', () => {
    const notCheap: ScreenCriteria = {
      id: 'g',
      combinator: 'AND',
      rules: [{ id: 'r1', field: 'sector', op: 'not_equals', value: 'Healthcare' }],
    }
    // Sector IS recorded here, so this one is answerable and true...
    expect(evaluateCriteriaTri(universe(0)[0], notCheap)).toBe(true)
    // ...but a row with no sector must stay unknown rather than matching
    // "is not Healthcare" by virtue of having no sector.
    expect(evaluateCriteriaTri({ id: 'x', sector: null }, notCheap)).toBe(null)
  })

  it('reports the whole universe as the denominator, priced or not', () => {
    // §20: result counts must be truthful. The denominator is the universe
    // the reader asked about, not the subset that happened to be readable.
    for (const priced of [0, 1, OLD_BUDGET, UNIVERSE_SIZE]) {
      expect(countScreenResults(universe(priced), upsideOver10).total).toBe(UNIVERSE_SIZE)
    }
  })

  it('scales the evaluation to the universe, not to the budget', () => {
    // 120 in, 120 accounted for, at every coverage level.
    for (const priced of [0, 17, OLD_BUDGET, 99, UNIVERSE_SIZE]) {
      const c = countScreenResults(universe(priced), upsideOver10)
      expect(c.matched + c.failed + c.insufficient).toBe(UNIVERSE_SIZE)
      expect(c.insufficient).toBe(UNIVERSE_SIZE - priced)
    }
  })
})
