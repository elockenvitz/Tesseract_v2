/**
 * Three-valued screen evaluation.
 *
 * These tests are written against the two financial errors a boolean
 * evaluator cannot avoid, so each one names the error rather than the
 * mechanism:
 *
 *   - a negated condition must not match a value that was never recorded
 *   - "fails the test" and "we have not done the work" must not arrive in
 *     the same bucket
 *
 * Each describe below is paired with the specific guard it exercises. If a
 * guard is deleted, the test named after it must fail — not merely some test.
 */

import { describe, it, expect } from 'vitest'
import {
  evaluateCriteriaTri, evaluateRuleTri, triAnd, triOr,
  explainCriteria, countScreenResults,
  screenPriceBasis, screenUpsidePct,
} from '../screen-evaluation'
import { latestClose } from '../price-metrics'
import type { ScreenCriteria, ScreenRule } from '../screen-types'

const rule = (field: string, op: ScreenRule['op'], value?: unknown): ScreenRule =>
  ({ id: `r-${field}-${op}`, field, op, value })

const criteria = (
  combinator: 'AND' | 'OR',
  rules: ScreenCriteria['rules'],
): ScreenCriteria => ({ id: 'g-root', combinator, rules })

/** A security the firm has fully worked up. */
const covered = {
  symbol: 'NVDA', company_name: 'NVIDIA', sector: 'Technology',
  country: 'USA', exchange: 'NASDAQ', thesis: 'Accelerated compute',
  completeness: 80, _baseUpsidePct: 22, _hasCoverage: 'yes',
  updated_at: new Date().toISOString(),
}

/** A registered security with nothing recorded against it. */
const bare = {
  symbol: 'ZZZ', company_name: 'Unworked Co', sector: null,
  country: null, exchange: 'NYSE', thesis: null,
  completeness: null, _baseUpsidePct: null, _hasCoverage: null,
  updated_at: null,
}

describe('a negated condition does not match a value nobody recorded', () => {
  it('does not report an unrecorded sector as "sector is not Technology"', () => {
    // The whole defect in one line: a boolean evaluator answers true here,
    // because `!matchExact(null, 'Technology')` is true, and the security
    // lands in the result set as though the firm had checked its sector.
    expect(evaluateRuleTri(bare, rule('sector', 'is_not', 'Technology'))).toBe(null)
    expect(evaluateRuleTri(covered, rule('sector', 'is_not', 'Technology'))).toBe(false)
    expect(evaluateRuleTri(covered, rule('sector', 'is_not', 'Healthcare'))).toBe(true)
  })

  it('does not report a security with no thesis as "thesis does not mention China"', () => {
    expect(evaluateRuleTri(bare, rule('thesis', 'not_contains', 'China'))).toBe(null)
    expect(evaluateRuleTri(covered, rule('thesis', 'not_contains', 'China'))).toBe(true)
    expect(evaluateRuleTri(covered, rule('thesis', 'not_contains', 'compute'))).toBe(false)
  })

  it('does not report an unrecorded country as "country is none of"', () => {
    expect(evaluateRuleTri(bare, rule('country', 'not_in', ['USA', 'Canada']))).toBe(null)
    expect(evaluateRuleTri(covered, rule('country', 'not_in', ['USA', 'Canada']))).toBe(false)
  })

  it('does not report an unrecorded sector as "sector does not equal X"', () => {
    expect(evaluateRuleTri(bare, rule('sector', 'not_equals', 'Technology'))).toBe(null)
  })
})

describe('an absence of work is not a failing test', () => {
  it('separates "no price target" from "priced at a low return"', () => {
    const priced = { ...covered, _baseUpsidePct: 2 }
    const r = rule('base_upside_pct', 'gte', 15)
    // Three securities, three different answers. A boolean engine gives the
    // last two the same one, which is what makes a research-gap screen
    // impossible to build.
    expect(evaluateRuleTri(covered, r)).toBe(true)   // 22% — a view, and it passes
    expect(evaluateRuleTri(priced, r)).toBe(false)   // 2%  — a view, and it fails
    expect(evaluateRuleTri(bare, r)).toBe(null)      // no view at all
  })

  it('counts each security into exactly one bucket', () => {
    const priced = { ...covered, _baseUpsidePct: 2 }
    const c = criteria('AND', [rule('base_upside_pct', 'gte', 15)])
    const counts = countScreenResults([covered, priced, bare], c)
    expect(counts).toEqual({ total: 3, matched: 1, failed: 1, insufficient: 1 })
    expect(counts.matched + counts.failed + counts.insufficient).toBe(counts.total)
  })

  it('still lets a user ask for the gap directly, through presence', () => {
    // is_empty / is_not_empty are total by design: their subject IS whether
    // the value exists, so they answer rather than abstain.
    expect(evaluateRuleTri(bare, rule('base_upside_pct', 'is_empty'))).toBe(true)
    expect(evaluateRuleTri(covered, rule('base_upside_pct', 'is_empty'))).toBe(false)
    expect(evaluateRuleTri(bare, rule('has_coverage', 'is_not_empty'))).toBe(false)
    expect(evaluateRuleTri(covered, rule('has_coverage', 'is_not_empty'))).toBe(true)
  })
})

describe('missing information propagates through AND and OR', () => {
  it('lets a definitive failure exclude a security even when the rest is unknown', () => {
    expect(triAnd([false, null])).toBe(false)
    expect(triAnd([true, null])).toBe(null)
    expect(triAnd([true, true])).toBe(true)
  })

  it('lets a definitive pass include a security even when the rest is unknown', () => {
    expect(triOr([true, null])).toBe(true)
    expect(triOr([false, null])).toBe(null)
    expect(triOr([false, false])).toBe(false)
  })

  it('treats an empty screen as matching everything', () => {
    expect(triAnd([])).toBe(true)
    expect(triOr([])).toBe(true)
    expect(evaluateCriteriaTri(bare, criteria('AND', []))).toBe(true)
    expect(evaluateCriteriaTri(bare, null)).toBe(true)
  })

  it('applies the same rule inside a nested group', () => {
    const nested = criteria('AND', [
      rule('exchange', 'is', 'NYSE'),
      { id: 'g-1', combinator: 'OR', rules: [
        rule('base_upside_pct', 'gte', 15),
        rule('completeness', 'gte', 50),
      ] },
    ])
    // Outer AND passes on exchange; inner OR is all-unknown → whole screen unknown.
    expect(evaluateCriteriaTri(bare, nested)).toBe(null)
    // Flip the outer condition to a definitive failure and it wins outright.
    expect(evaluateCriteriaTri({ ...bare, exchange: 'NASDAQ' }, nested)).toBe(false)
  })
})

describe('an unanswerable condition is unknown, not false', () => {
  it('does not empty the screen while a threshold is still being typed', () => {
    expect(evaluateRuleTri(covered, rule('completeness', 'gte', ''))).toBe(null)
    expect(evaluateRuleTri(covered, rule('completeness', 'gte', 'abc'))).toBe(null)
  })

  it('treats a reversed range as a typo rather than a filter', () => {
    // 80 is inside [50,90] and outside [90,50]. The second is not a
    // statement about NVIDIA, it is an unfinished input.
    expect(evaluateRuleTri(covered, rule('completeness', 'between', [50, 90]))).toBe(true)
    expect(evaluateRuleTri(covered, rule('completeness', 'between', [90, 50]))).toBe(null)
    expect(evaluateRuleTri(covered, rule('completeness', 'between', [10, 20]))).toBe(false)
  })

  it('treats an empty category list as no test stated', () => {
    expect(evaluateRuleTri(covered, rule('sector', 'in', []))).toBe(null)
    expect(evaluateRuleTri(covered, rule('sector', 'in', ['Technology']))).toBe(true)
  })

  it('does not silently empty a saved screen whose field was retired', () => {
    // A screen saved last quarter naming a field this build no longer has
    // must read as unevaluable, not as "nothing in the market qualifies".
    expect(evaluateRuleTri(covered, rule('forward_pe', 'lt', 25))).toBe(null)
    const c = criteria('AND', [rule('forward_pe', 'lt', 25)])
    expect(countScreenResults([covered, bare], c))
      .toEqual({ total: 2, matched: 0, failed: 0, insufficient: 2 })
  })

  it('rejects a negative lookback window', () => {
    expect(evaluateRuleTri(covered, rule('updated_at', 'within_last_days', -5))).toBe(null)
    expect(evaluateRuleTri(covered, rule('updated_at', 'within_last_days', 30))).toBe(true)
  })

  it('treats a non-finite stored number as missing, not as a value', () => {
    expect(evaluateRuleTri({ ...covered, completeness: NaN }, rule('completeness', 'gte', 50)))
      .toBe(null)
  })
})

describe('expected return divides by the price the row actually shows', () => {
  it('reads the close the price-history helper produces, by that name', () => {
    // This is the regression that shipped for one commit: the hook read
    // `lastClose.price`, and LatestClose carries `close`. Every expected
    // return went undefined and all 39 securities reported insufficient
    // data. Building the input through `latestClose` itself means a rename
    // on either side breaks this test rather than going quiet in the UI.
    const points = [
      { date: '2026-12-16', close: 1000 },
      { date: '2026-12-17', close: 1041.02 },
    ]
    const basis = screenPriceBasis({ lastClose: latestClose(points) })
    expect(basis).toBe(1041.02)
  })

  it('matches the upside the list row renders for COST', () => {
    // Measured on staging 2026-12-18: last close 1041.02, base target
    // 1102.50, row shows +5.9%. The screen must not disagree with the row.
    const pct = screenUpsidePct(1102.50, 1041.02)
    expect(pct).toBeCloseTo(5.905, 2)
  })

  it('returns null rather than 0 when there is no target or no price', () => {
    expect(screenUpsidePct(null, 1041.02)).toBe(null)
    expect(screenUpsidePct(1102.5, null)).toBe(null)
    // A security with no price target does not have a 0% expected return.
    expect(screenUpsidePct(undefined, 1041.02)).not.toBe(0)
  })

  it('refuses a non-positive or absent close instead of dividing by it', () => {
    expect(screenPriceBasis({ lastClose: { close: 0, date: 'd' } })).toBe(null)
    expect(screenPriceBasis({ lastClose: { close: -4, date: 'd' } })).toBe(null)
    expect(screenPriceBasis({ lastClose: null })).toBe(null)
    expect(screenPriceBasis(null)).toBe(null)
    expect(screenPriceBasis(undefined)).toBe(null)
  })
})

describe('the diagnostics name every condition, including the ones it could not judge', () => {
  it('reports one verdict per condition in tree order', () => {
    const c = criteria('AND', [
      rule('sector', 'is', 'Technology'),
      rule('base_upside_pct', 'gte', 15),
      rule('forward_pe', 'lt', 25),
    ])
    const verdicts = explainCriteria(bare, c)
    expect(verdicts.map(v => v.verdict)).toEqual([null, null, null])
    expect(verdicts.map(v => v.field)).toEqual(['sector', 'base_upside_pct', 'forward_pe'])
    // A retired field is flagged as such, so the panel can say "this screen
    // names a field we no longer carry" instead of "no data".
    expect(verdicts[2].unknownField).toBe(true)
    expect(verdicts[0].unknownField).toBeUndefined()
  })

  it('agrees with the engine on every condition', () => {
    const c = criteria('AND', [
      rule('sector', 'is', 'Technology'),
      rule('completeness', 'gte', 50),
    ])
    const verdicts = explainCriteria(covered, c)
    expect(verdicts.map(v => v.verdict)).toEqual([true, true])
    expect(triAnd(verdicts.map(v => v.verdict))).toBe(evaluateCriteriaTri(covered, c))
    expect(verdicts[1].actual).toBe(80)
  })
})
