import { describe, it, expect } from 'vitest'
import { selectPublishedTarget, otherAuthorsOf } from '../published-target'
import { UNREADABLE_AUTHOR } from '../../valuation/case-resolution'

/**
 * The number the asset header prints, and the two cases it must stop printing.
 *
 * Defect 1: the header took the first `is_official` row from an unordered
 * query and labelled it "firm target". Every asset in this book with an
 * official target has several -- 22 of 22 on staging, 20 of them weighted. On
 * $NVDA the first row back was the BULL case: 240, "+94.1%", "firm target",
 * against a weighted 159.50 and a 123.62 price.
 *
 * Defect 2: weighting every official row blends ACROSS AUTHORS. `is_official`
 * comes from a trigger on `is_covering_analyst` and is never cleared when
 * coverage moves, so a previous coverer's row stays official. $AMZN and
 * $GOOGL each carry one.
 *
 * These pin the real staging ladders, because a test written against invented
 * numbers would have passed against both broken rules.
 */

/** $NVDA as the firm records it: David Mitchell, one author, all official. */
const NVDA = [
  { id: 'n1', scenario_id: 's-base', user_id: 'dm', scenarios: { name: 'Base' }, price: '150', probability: '55', is_official: true, updated_at: '2026-11-30T16:05:00Z' },
  { id: 'n2', scenario_id: 's-bull', user_id: 'dm', scenarios: { name: 'Bull' }, price: '240', probability: '25', is_official: true, updated_at: '2026-11-30T15:09:00Z' },
  { id: 'n3', scenario_id: 's-bear', user_id: 'dm', scenarios: { name: 'Bear' }, price: '85', probability: '20', is_official: true, updated_at: '2026-11-30T13:20:00Z' },
]

/**
 * $AMZN exactly as staging holds it.
 *
 * Four official rows, three cases. The PM's Bear at 25% is from October 2025,
 * when the PM covered the name; the analyst's Bear at 20% is from December
 * 2026 and is the current one. Taken raw the weights sum to 125.
 */
const AMZN = [
  { id: 'a1', scenario_id: 's-base', user_id: 'analyst', scenarios: { name: 'Base' }, price: '285', probability: '55', is_official: true, updated_at: '2026-12-14T21:17:16Z' },
  { id: 'a2', scenario_id: 's-bear', user_id: 'analyst', scenarios: { name: 'Bear' }, price: '195', probability: '20', is_official: true, updated_at: '2026-12-14T21:17:16Z' },
  { id: 'a3', scenario_id: 's-bear', user_id: 'pm', scenarios: { name: 'Bear' }, price: '195', probability: '25', is_official: true, updated_at: '2025-10-10T21:16:39Z' },
  { id: 'a4', scenario_id: 's-bull', user_id: 'analyst', scenarios: { name: 'Bull' }, price: '330', probability: '25', is_official: true, updated_at: '2026-12-14T21:17:16Z' },
]

describe('selectPublishedTarget', () => {
  it('publishes the BLEND, never the first row, when the cases are weighted', () => {
    const r = selectPublishedTarget(NVDA)
    expect(r.value).toBe(159.5)
    expect(r.basis).toEqual({ kind: 'probability_weighted', caseCount: 3, authorCount: 1 })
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

  /* ── Defect 2: two authors, one case ─────────────────────────────────── */

  it('takes ONE version of a case when two analysts both hold an official row', () => {
    const r = selectPublishedTarget(AMZN)
    // 195*0.20 + 285*0.55 + 330*0.25
    expect(r.value).toBe(278.25)
    // authorCount on a basis is how many people the NUMBER came from, which is
    // 1 by construction. How many are on the record is the top-level count,
    // and the stale author's row is preserved rather than deleted.
    expect(r.basis).toEqual({ kind: 'probability_weighted', caseCount: 3, authorCount: 1 })
    expect(r.cases).toHaveLength(3)
    expect(r.authorCount).toBe(2)
    expect(r.superseded).toHaveLength(1)
  })

  it('does NOT report four cases for an asset that has three', () => {
    // Counting before collapsing told the reader "weighted across 4 cases".
    expect(selectPublishedTarget(AMZN).basis?.caseCount).toBe(3)
  })

  it('prefers the CURRENT coverer over a stale official row, not the other way round', () => {
    const r = selectPublishedTarget(AMZN)
    // The PM's Bear carries 25%, the analyst's 20%. Picking the stale one
    // leaves the weights at 105 and refuses the blend.
    expect(r.basis?.kind).toBe('probability_weighted')
    expect(r.cases.find(c => c.scenarios?.name === 'Bear')?.user_id).toBe('analyst')
  })

  it('takes ONE author\'s framework when two people split the cases between them', () => {
    /*
     * This assertion changed deliberately when case resolution moved into
     * `lib/valuation/case-resolution`, and the new behaviour is the stricter
     * one. Two people holding one case each is not a two-case framework: it is
     * two one-case frameworks. Previously this reported `one_of_many` with
     * `authorCount: 2` -- a shape that still invited a reader to think the two
     * cases belonged together. Now one author is resolved, their single case
     * is published as `single`, and the other person's case is PRESERVED in
     * `superseded` with its attribution so a surface can show that a
     * conflicting view exists.
     */
    const split = [
      { id: 'x1', scenario_id: 's-base', user_id: 'a', price: 285, probability: 55, is_official: true, scenarios: { name: 'Base' } },
      { id: 'x2', scenario_id: 's-bull', user_id: 'b', price: 330, probability: 25, is_official: true, scenarios: { name: 'Bull' } },
    ]
    const r = selectPublishedTarget(split)
    expect(r.basis?.kind).toBe('single')
    expect(r.basis).toMatchObject({ authorCount: 1 })
    expect(r.cases).toHaveLength(1)
    // Two people are still on the record, and the other one is not deleted.
    expect(r.authorCount).toBe(2)
    expect(r.superseded).toHaveLength(1)
    expect(r.superseded[0].user_id).not.toBe(r.cases[0].user_id)
  })

  it('surfaces how many people have published, so a blend of one desk is not read as consensus', () => {
    const twoAuthorsOneCaseEach = [
      { id: 'y1', scenario_id: 's-base', user_id: 'a', price: 200, probability: 50, is_official: true, scenarios: { name: 'Base' } },
      { id: 'y2', scenario_id: 's-bull', user_id: 'b', price: 300, probability: 50, is_official: true, scenarios: { name: 'Bull' } },
    ]
    /*
     * The count moved, and this is the test that says where to.
     *
     * `basis.authorCount` used to carry it, which conflated two questions: how
     * many people the shown number came from, and how many have published at
     * all. Resolution now guarantees the first is always 1, so the second
     * needs its own field or it is simply lost -- and losing it is precisely
     * the "silently hiding a conflicting perspective" this contract forbids.
     */
    const two = selectPublishedTarget(twoAuthorsOneCaseEach)
    expect(two.authorCount).toBe(2)
    expect(two.basis?.authorCount).toBe(1)
    expect(two.superseded).toHaveLength(1)

    const one = selectPublishedTarget(NVDA)
    expect(one.authorCount).toBe(1)
    expect(one.superseded).toEqual([])
  })

  /* ── The unweighted fallbacks ────────────────────────────────────────── */

  it('names which case is on screen when several are official but unweighted', () => {
    const unweighted = NVDA.map(r => ({ ...r, probability: null }))
    const r = selectPublishedTarget(unweighted)
    expect(r.basis).toEqual({ kind: 'one_of_many', caseCount: 3, caseName: 'Bull', authorCount: 1 })
    expect(r.value).toBe(240)
  })

  it('refuses to blend a PARTIAL set of weights', () => {
    // Weighting two of three silently drops the third, and the dropped one is
    // where the risk lives. One case shown and named beats a false average.
    const partial = [NVDA[0], NVDA[1], { ...NVDA[2], probability: null }]
    expect(selectPublishedTarget(partial).basis?.kind).toBe('one_of_many')
  })

  it('refuses to blend when the weights do not sum to 100', () => {
    const wrong = [
      { id: 'w1', scenario_id: 's-bull', price: 240, probability: 25, is_official: true },
      { id: 'w2', scenario_id: 's-base', price: 150, probability: 25, is_official: true },
    ]
    expect(selectPublishedTarget(wrong).basis?.kind).toBe('one_of_many')
  })

  it('names the lone case rather than calling it the firm target', () => {
    const one = [{ id: 'o1', scenario_id: 's-base', user_id: 'dm', scenarios: { name: 'Base' }, price: 1480, is_official: true }]
    const r = selectPublishedTarget(one)
    expect(r.value).toBe(1480)
    expect(r.basis).toEqual({ kind: 'single', caseCount: 1, caseName: 'Base', authorCount: 1 })
    expect(r.freshnessRow).toBe(one[0])
  })

  it('ignores unofficial cases entirely, however many there are', () => {
    const mixed = [
      { id: 'm1', scenario_id: 's-bull', price: 999, probability: 90, is_official: false },
      { id: 'm2', scenario_id: 's-base', scenarios: { name: 'Base' }, price: 1480, is_official: true },
    ]
    const r = selectPublishedTarget(mixed)
    expect(r.value).toBe(1480)
    expect(r.basis?.kind).toBe('single')
  })

  it('publishes nothing when no case is official', () => {
    const empty = {
      value: null,
      basis: null,
      freshnessRow: null,
      cases: [],
      superseded: [],
      // Never 'firm_established': no column in analyst_price_targets expresses
      // firm-level authority, so the lowest claim is the only honest default.
      authority: 'individual_analyst',
      authorCount: 0,
      // No official rows means nothing can contradict anything.
      conflictingOfficialScenarioIds: [],
    }
    expect(selectPublishedTarget([{ price: 200, is_official: false }])).toEqual(empty)
    expect(selectPublishedTarget([])).toEqual(empty)
    expect(selectPublishedTarget(null)).toEqual(empty)
  })

  it('skips an official case with no usable price rather than counting it as zero', () => {
    const r = selectPublishedTarget([
      { id: 'p1', scenario_id: 's-base', scenarios: { name: 'Base' }, price: 1480, is_official: true },
      { id: 'p2', scenario_id: 's-bear', scenarios: { name: 'Bear' }, price: null, is_official: true },
    ])
    expect(r.value).toBe(1480)
    expect(r.basis?.kind).toBe('single')
  })

  it('does not collapse a whole ladder into one rung when rows carry no id', () => {
    // A caller may pass literals. `row:undefined` as a shared key would have
    // reduced three cases to the first one and published it alone.
    const noIds = [
      { scenarios: { name: 'Base' }, price: 150, probability: 55, is_official: true },
      { scenarios: { name: 'Bull' }, price: 240, probability: 25, is_official: true },
      { scenarios: { name: 'Bear' }, price: 85, probability: 20, is_official: true },
    ]
    const r = selectPublishedTarget(noIds)
    expect(r.basis?.caseCount).toBe(3)
    expect(r.value).toBe(159.5)
  })
})

/**
 * These exist because an injection replacing `authorNameOf` with
 * `String(row.user_id)` PASSED all 565 component tests. Those feed the
 * finished name array into the strip and never exercise the step that builds
 * it, so a UUID in the header would have shipped unobserved.
 */
describe('otherAuthorsOf', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'r1', asset_id: 'a1', scenario_id: 's1', price: 195, probability: 20,
    is_official: true, created_at: '2025-10-10', updated_at: '2025-10-10',
    ...over,
  })

  it('names the author, and never their user id', () => {
    const out = otherAuthorsOf([
      row({ user_id: 'u-thompson', users: { first_name: 'Emily', last_name: 'Thompson' } }),
    ], 'u-mitchell')
    expect(out).toEqual(['Emily Thompson'])
    expect(out.join('')).not.toContain('u-thompson')
  })

  it('excludes the covering analyst -- they are the one already on screen', () => {
    const out = otherAuthorsOf([
      row({ user_id: 'u-mitchell', users: { first_name: 'David', last_name: 'Mitchell' } }),
    ], 'u-mitchell')
    expect(out).toEqual([])
  })

  it('de-duplicates a LADDER: three superseded rungs are one analyst', () => {
    const them = { user_id: 'u-thompson', users: { first_name: 'Emily', last_name: 'Thompson' } }
    const out = otherAuthorsOf([
      row({ ...them, id: 'r1', scenario_id: 'bull' }),
      row({ ...them, id: 'r2', scenario_id: 'base' }),
      row({ ...them, id: 'r3', scenario_id: 'bear' }),
    ], 'u-mitchell')
    expect(out).toEqual(['Emily Thompson'])
  })

  it('falls back to email, then to the prose sentinel -- never a blank or an id', () => {
    const byEmail = otherAuthorsOf([
      row({ user_id: 'u-x', users: { email: 'a.analyst@example.com' } }),
    ], null)
    expect(byEmail).toEqual(['a.analyst@example.com'])

    /* A departed member: the embed comes back null under the current-org
       policy. The reader is told the name is not readable, which is true. */
    const departed = otherAuthorsOf([row({ user_id: 'u-gone', users: null })], null)
    expect(departed).toHaveLength(1)
    expect(departed[0]).toBe(UNREADABLE_AUTHOR)
    expect(departed[0]).not.toBe('')
    expect(departed[0]).not.toContain('u-gone')
  })

  it('skips a row with no author rather than rendering a blank name', () => {
    expect(otherAuthorsOf([row({ user_id: null })], null)).toEqual([])
    expect(otherAuthorsOf(null, null)).toEqual([])
    expect(otherAuthorsOf(undefined, 'u-1')).toEqual([])
  })
})
