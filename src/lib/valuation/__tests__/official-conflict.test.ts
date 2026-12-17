/**
 * Two analysts, both official, on the SAME scenario.
 *
 * `otherAuthorIds` already said "a colleague also has a view", which is
 * normal and is surfaced as "Also on record". This is a different and worse
 * fact: the data contradicts itself about who the official holder of a case
 * IS, and precedence silently picks one. Measured on production 2026-12-16 --
 * 7 scenarios across 4 assets.
 *
 * The cause is upstream of this module and cannot be fixed inside it:
 * `is_official` is set by a trigger from `is_covering_analyst` and is never
 * cleared when coverage moves, so a previous coverer's row stays official for
 * good. These tests pin the REPORTING of the contradiction, which is all a
 * pure selector can honestly do about it.
 */
import { describe, it, expect } from 'vitest'
import { resolveValuationCases, type ValuationCaseRow } from '../case-resolution'

const row = (o: Partial<ValuationCaseRow>): ValuationCaseRow => ({
  id: 'r',
  asset_id: 'a',
  scenario_id: 's-base',
  user_id: 'u-1',
  price: 100,
  probability: null,
  is_official: true,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ...o,
} as ValuationCaseRow)

describe('conflictingOfficialScenarioIds', () => {
  it('is empty for a single author holding a whole ladder', () => {
    const r = resolveValuationCases([
      row({ id: '1', scenario_id: 's-bear', price: 145 }),
      row({ id: '2', scenario_id: 's-base', price: 180 }),
      row({ id: '3', scenario_id: 's-bull', price: 250 }),
    ])
    expect(r.conflictingOfficialScenarioIds).toEqual([])
    // The paired positive: the ladder is intact, so this is not reporting
    // "no conflict" because it found nothing at all.
    expect(r.cases).toHaveLength(3)
  })

  it('is empty when a colleague holds a DIFFERENT scenario -- that is coverage, not contradiction', () => {
    const r = resolveValuationCases([
      row({ id: '1', scenario_id: 's-base', price: 180, user_id: 'u-1' }),
      row({ id: '2', scenario_id: 's-bull', price: 250, user_id: 'u-2' }),
    ])
    expect(r.conflictingOfficialScenarioIds).toEqual([])
    // WHICH of the two leads is not this test's subject, and asserting it
    // wrongly is how this test first failed: with both rows tied on every
    // timestamp, `supersedes` falls back to the greatest id, so u-2 leads.
    // What matters here is that a second author is reported at all, and that
    // it is exactly one.
    expect(r.otherAuthorIds).toHaveLength(1)
    expect(r.authorCount).toBe(2)
  })

  it('names the scenario when two analysts are both official on it', () => {
    const r = resolveValuationCases([
      row({ id: '1', scenario_id: 's-bull', price: 250, user_id: 'u-1' }),
      row({ id: '2', scenario_id: 's-bull', price: 450, user_id: 'u-2' }),
    ])
    expect(r.conflictingOfficialScenarioIds).toEqual(['s-bull'])
  })

  it('does NOT report one analyst holding two official versions of their own case', () => {
    // A supersession. `cases` resolves it by recency; it is not a conflict,
    // and calling it one would cry wolf on every ordinary revision.
    const r = resolveValuationCases([
      row({ id: '1', scenario_id: 's-base', price: 180, updated_at: '2026-01-01T00:00:00Z' }),
      row({ id: '2', scenario_id: 's-base', price: 200, updated_at: '2026-06-01T00:00:00Z' }),
    ])
    expect(r.conflictingOfficialScenarioIds).toEqual([])
    expect(r.cases).toHaveLength(1)
    expect(r.cases[0].price).toBe(200)
    expect(r.superseded).toHaveLength(1)
  })

  it('ignores rows that are not official, and rows that are not priced', () => {
    const r = resolveValuationCases([
      row({ id: '1', scenario_id: 's-bull', price: 250, user_id: 'u-1' }),
      row({ id: '2', scenario_id: 's-bull', price: 450, user_id: 'u-2', is_official: false }),
      row({ id: '3', scenario_id: 's-bull', price: 0, user_id: 'u-3' }),
    ])
    expect(r.conflictingOfficialScenarioIds).toEqual([])
  })

  it('skips rows with no scenario -- they cannot contradict anything about one', () => {
    const r = resolveValuationCases([
      row({ id: '1', scenario_id: null, price: 250, user_id: 'u-1' }),
      row({ id: '2', scenario_id: null, price: 450, user_id: 'u-2' }),
    ])
    expect(r.conflictingOfficialScenarioIds).toEqual([])
  })

  it('reports every conflicting scenario, sorted, and is order-independent', () => {
    const rows = [
      row({ id: '1', scenario_id: 's-bull', price: 250, user_id: 'u-1' }),
      row({ id: '2', scenario_id: 's-bull', price: 450, user_id: 'u-2' }),
      row({ id: '3', scenario_id: 's-bear', price: 90, user_id: 'u-1' }),
      row({ id: '4', scenario_id: 's-bear', price: 140, user_id: 'u-2' }),
      row({ id: '5', scenario_id: 's-base', price: 180, user_id: 'u-1' }),
    ]
    const forward = resolveValuationCases(rows)
    const reversed = resolveValuationCases([...rows].reverse())

    expect(forward.conflictingOfficialScenarioIds).toEqual(['s-bear', 's-bull'])
    // Order-independence is a documented property of this module, and a Set's
    // insertion order would have quietly broken it.
    expect(reversed.conflictingOfficialScenarioIds)
      .toEqual(forward.conflictingOfficialScenarioIds)
    expect(reversed.otherAuthorIds).toEqual(forward.otherAuthorIds)
  })

  it('reports the conflict even when the COVERING analyst is one of the two', () => {
    // The case most likely to be dismissed as fine. Coverage settles whose
    // ladder is used; it does not make the other official row disappear, and
    // the reader still needs to know a colleague is on the record as official
    // for the same case.
    const r = resolveValuationCases(
      [
        row({ id: '1', scenario_id: 's-bull', price: 250, user_id: 'u-cover' }),
        row({ id: '2', scenario_id: 's-bull', price: 450, user_id: 'u-prev' }),
        row({ id: '3', scenario_id: 's-base', price: 180, user_id: 'u-cover' }),
      ],
      { coveringUserId: 'u-cover' },
    )
    expect(r.authority).toBe('current_coverage')
    expect(r.authorId).toBe('u-cover')
    expect(r.conflictingOfficialScenarioIds).toEqual(['s-bull'])
  })

  it('is empty for no rows at all', () => {
    expect(resolveValuationCases([]).conflictingOfficialScenarioIds).toEqual([])
    expect(resolveValuationCases(null).conflictingOfficialScenarioIds).toEqual([])
  })
})
