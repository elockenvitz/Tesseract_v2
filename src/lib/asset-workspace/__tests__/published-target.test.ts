import { describe, it, expect } from 'vitest'
import { selectPublishedTarget } from '../published-target'

/**
 * The number the asset header prints, and the case it must stop printing.
 *
 * The header took the first `is_official` row from an unordered query and
 * labelled it "firm target". Every asset in this book with an official target
 * has several -- 22 of 22 on staging, 20 of them weighted. On $NVDA the first
 * row back was the BULL case: 240, "+94.1%", "firm target", against a weighted
 * 159.50 and a 123.62 price.
 *
 * These pin the real $NVDA ladder, because a test written against invented
 * numbers would have passed against the broken rule too.
 */

/** $NVDA as the firm records it: 2026-11-30, David Mitchell, all official. */
const NVDA = [
  { scenarios: { name: 'Base' }, price: '150', probability: '55', is_official: true },
  { scenarios: { name: 'Bull' }, price: '240', probability: '25', is_official: true },
  { scenarios: { name: 'Bear' }, price: '85', probability: '20', is_official: true },
]

describe('selectPublishedTarget', () => {
  it('publishes the BLEND, never the first row, when the cases are weighted', () => {
    const r = selectPublishedTarget(NVDA)
    expect(r.value).toBe(159.5)
    expect(r.basis).toEqual({ kind: 'probability_weighted', caseCount: 3 })
  })

  it('does not depend on the order the rows arrive in', () => {
    // The whole defect was order sensitivity: an unordered query, a `.find()`.
    const forward = selectPublishedTarget(NVDA).value
    const reversed = selectPublishedTarget([...NVDA].reverse()).value
    const bullFirst = selectPublishedTarget([NVDA[1], NVDA[0], NVDA[2]]).value
    expect(new Set([forward, reversed, bullFirst]).size).toBe(1)
  })

  it('NEVER publishes the bull case as the firm number', () => {
    // The specific wrong answer, stated as the thing that must not happen.
    const r = selectPublishedTarget(NVDA)
    expect(r.value).not.toBe(240)
    expect(r.value!).toBeLessThan(240)
    expect(r.value!).toBeGreaterThan(150)
  })

  it('hands the freshness verdict NO single case when the number is a blend', () => {
    // A horizon belongs to a case. Three cases with three dates have no single
    // answer to "does this still stand", so the caller judges the ladder.
    expect(selectPublishedTarget(NVDA).freshnessRow).toBeNull()
  })

  it('names which case is on screen when several are official but unweighted', () => {
    const unweighted = NVDA.map(r => ({ ...r, probability: null }))
    const r = selectPublishedTarget(unweighted)
    expect(r.basis).toEqual({ kind: 'one_of_many', caseCount: 3, caseName: 'Base' })
    expect(r.value).toBe(150)
    expect(r.freshnessRow).toBe(unweighted[0])
  })

  it('refuses to blend a PARTIAL set of weights', () => {
    // Weighting two of three silently drops the third, and the dropped one is
    // where the risk lives. One case shown and named beats a false average.
    const partial = [NVDA[0], NVDA[1], { ...NVDA[2], probability: null }]
    expect(selectPublishedTarget(partial).basis?.kind).toBe('one_of_many')
  })

  it('refuses to blend when the weights do not sum to 100', () => {
    const wrong = [
      { price: 240, probability: 25, is_official: true },
      { price: 150, probability: 25, is_official: true },
    ]
    expect(selectPublishedTarget(wrong).basis?.kind).toBe('one_of_many')
  })

  it('keeps the old behaviour when there really is one official case', () => {
    const one = [{ scenarios: { name: 'Base' }, price: 1480, is_official: true }]
    const r = selectPublishedTarget(one)
    expect(r.value).toBe(1480)
    expect(r.basis).toEqual({ kind: 'single', caseCount: 1 })
    expect(r.freshnessRow).toBe(one[0])
  })

  it('ignores unofficial cases entirely, however many there are', () => {
    const mixed = [
      { price: 999, probability: 90, is_official: false },
      { scenarios: { name: 'Base' }, price: 1480, is_official: true },
    ]
    const r = selectPublishedTarget(mixed)
    expect(r.value).toBe(1480)
    expect(r.basis).toEqual({ kind: 'single', caseCount: 1 })
  })

  it('publishes nothing when no case is official', () => {
    expect(selectPublishedTarget([{ price: 200, is_official: false }]))
      .toEqual({ value: null, basis: null, freshnessRow: null })
    expect(selectPublishedTarget([])).toEqual({ value: null, basis: null, freshnessRow: null })
    expect(selectPublishedTarget(null)).toEqual({ value: null, basis: null, freshnessRow: null })
  })

  it('skips an official case with no usable price rather than counting it as zero', () => {
    const r = selectPublishedTarget([
      { scenarios: { name: 'Base' }, price: 1480, is_official: true },
      { scenarios: { name: 'Bear' }, price: null, is_official: true },
    ])
    expect(r.value).toBe(1480)
    expect(r.basis).toEqual({ kind: 'single', caseCount: 1 })
  })
})
