import { describe, it, expect } from 'vitest'

import { scenarioLanguage, type ScenarioState, type CaseAuthorship } from '../scenario-state'

/**
 * The card must not claim the cases are the reader's when they are not.
 *
 * ── The defect, as measured ───────────────────────────────────────────────
 *
 * `analyst_price_targets` is keyed `(organization_id, scenario_id, user_id)`,
 * so one scenario holds a case per analyst. The ladder a card renders is a
 * merge across those rows. In Brightwater on staging, GOOGL Base is held at
 * $215 by Mitchell and $185 by Thompson, BOTH flagged `is_official` -- because
 * that flag is per-analyst, not per-firm.
 *
 * The card rendered "GOOGL is trading above every case you modelled -- above
 * your highest case of $215" to a reader who was neither of them. Three
 * falsehoods in one line: not the reader's case, not the highest case on the
 * name, and "every case" described a merge the reader could not see.
 *
 * These tests pin the distinction the product actually has to make.
 */

const ladder = (lowest: number, highest: number): ScenarioState =>
  ({
    position: 'above_all',
    lowest: { name: 'Bear', price: lowest },
    highest: { name: 'Bull', price: highest },
    cases: [],
    allOneSide: true,
  }) as unknown as ScenarioState

const below = (lowest: number, highest: number): ScenarioState =>
  ({ ...ladder(lowest, highest), position: 'below_all' }) as unknown as ScenarioState

describe('case authorship changes what the card may claim', () => {
  it('says "you" ONLY when every case is the reader\'s own', () => {
    const mine = scenarioLanguage(300, ladder(190, 215), 'GOOGL', { kind: 'mine' })
    expect(mine.headline).toBe('GOOGL is trading above every case you modelled')
    expect(mine.metricLabel).toBe('Above your highest case of $215')
  })

  it('NEVER says "you" when the authorship is unknown -- the default', () => {
    // The default is the whole point: a caller that has not resolved
    // authorship must not get possessive copy. Defaulting to `mine` is how
    // the original defect happened, so this asserts the DEFAULT, with no
    // fourth argument at all.
    const unknown = scenarioLanguage(300, ladder(190, 215), 'GOOGL')
    expect(unknown.headline).toBe('GOOGL is trading above every recorded case')
    expect(unknown.metricLabel).toBe('Above the highest case of $215')

    // The neutral form must be NO LONGER than the possessive it replaces, or
    // it can truncate a width-calibrated mobile cell that cannot be measured
    // from here. This asserts the property rather than trusting the review.
    expect('every recorded case'.length).toBeLessThanOrEqual('every case you modelled'.length)
    expect('the highest case'.length).toBeLessThanOrEqual('your highest case'.length)
    expect('the lowest case'.length).toBeLessThanOrEqual('your lowest case'.length)

    for (const s of [unknown.headline, unknown.metricLabel, unknown.summary]) {
      expect(s).not.toMatch(/\byou\b|\byour\b/i)
    }
  })

  it('names the analyst when the cases all belong to one other person', () => {
    const single = scenarioLanguage(300, ladder(190, 215), 'GOOGL', {
      kind: 'single',
      analyst: 'D. Mitchell',
    })
    expect(single.headline).toBe('GOOGL is trading above every case D. Mitchell modelled')
    expect(single.metricLabel).toBe("Above D. Mitchell's highest case of $215")
    expect(single.headline).not.toMatch(/\byou\b|\byour\b/i)
  })

  it('says how many analysts disagree, rather than implying one view', () => {
    // This is the GOOGL case as it actually stands in Brightwater.
    const many = scenarioLanguage(300, ladder(185, 215), 'GOOGL', {
      kind: 'disagreeing',
      analysts: 2,
    })
    expect(many.headline).toBe('GOOGL is trading above every case on file, from 2 analysts')
    expect(many.metricLabel).toBe('Above the highest case of $215')
    expect(many.headline).not.toMatch(/\byou\b|\byour\b/i)
  })

  it('distinguishes an established firm case from an analyst case', () => {
    const firm = scenarioLanguage(300, ladder(190, 215), 'GOOGL', { kind: 'firm' })
    expect(firm.headline).toBe("GOOGL is trading above the firm's case")
    expect(firm.metricLabel).toBe("Above the firm's highest case of $215")
    // A firm case is NOT the reader's personal case, so no possessive.
    expect(firm.headline).not.toMatch(/\byou\b|\byour\b/i)
  })

  it('applies the same distinction to the below-all state, not just above-all', () => {
    // A gate that covers one branch proves one branch. The possessive was in
    // BOTH, and the below state is the one a reader acts on under stress.
    const unknown = scenarioLanguage(100, below(190, 215), 'GOOGL')
    expect(unknown.headline).toBe('GOOGL is trading below every recorded case')
    expect(unknown.metricLabel).toBe('Below the lowest case of $190')
    expect(unknown.headline).not.toMatch(/\byou\b|\byour\b/i)

    const mine = scenarioLanguage(100, below(190, 215), 'GOOGL', { kind: 'mine' })
    expect(mine.headline).toBe('GOOGL is trading below every case you modelled')
    expect(mine.metricLabel).toBe('Below your lowest case of $190')
  })

  it('keeps the distance identical whoever owns the cases', () => {
    // The gap is a property of the ladder, not of authorship. If a wording
    // change moved a number, that would be a correctness regression dressed
    // as a copy fix.
    const kinds: CaseAuthorship[] = [
      { kind: 'mine' },
      { kind: 'single', analyst: 'D. Mitchell' },
      { kind: 'disagreeing', analysts: 3 },
      { kind: 'firm' },
      { kind: 'unknown' },
    ]
    const values = kinds.map((k) => scenarioLanguage(300, ladder(190, 215), 'GOOGL', k).metricValue)
    expect(new Set(values).size).toBe(1)
  })
})
