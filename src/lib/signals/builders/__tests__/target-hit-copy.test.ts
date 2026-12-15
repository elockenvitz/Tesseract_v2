/**
 * What the target-hit card is allowed to SAY.
 *
 * The builder's prose had no test at all. Several suites carry the string
 * "AAPL has reached the target you set for it", but every one of them passes
 * it IN as a fixture for the asset workspace to render -- none asserted that
 * the builder produced it. So the sentence on the most prominent card on the
 * dashboard could be changed, or be wrong, without a single test moving.
 *
 * It was wrong. On Brightwater, GOOGL rendered "has reached the target you set
 * for it" at $190 against a market of $269.72, where $190 was a BEAR case
 * belonging to a different analyst than the reader, and the author's own base
 * case was $285 and unreached. See `ladder-per-analyst.test.ts` for the
 * mechanism; this file guards the words.
 */
import { describe, it, expect } from 'vitest'
import { buildTargetHitCard } from '../legacy-kinds'
import { targetBreachRow } from '../../../tile-engine/adopt/__tests__/fixtures'

const card = (over = {}) => {
  const r = buildTargetHitCard(targetBreachRow(over))
  if (!r.ok) throw new Error(`suppressed: ${r.reason}`)
  return r.card
}

describe('the card names the case it means', () => {
  it('puts the scenario in the headline', () => {
    expect(card().headline).toContain('Base case')
  })

  it('puts the scenario in the metric label, with the number', () => {
    expect(card().metric?.label).toBe('Past the $520 Base case')
  })

  it('names the scenario in the body rather than saying "a target"', () => {
    expect(card().body).toContain('a Base case of $520.00')
  })

  it('falls back to neutral wording when the row has no scenario', () => {
    /* Honest rather than invented: a row with no scenario says so by not
       naming one, and must still never claim the reader wrote it. */
    const c = card({ caseName: null })
    expect(c.headline).toBe('MSFT has passed the case set for it')
    expect(c.metric?.label).toBe('Past a $520 case')
  })
})

describe('the card does not claim the reader wrote the case', () => {
  it('never says "you set"', () => {
    /*
     * `analyst_price_targets` is keyed per analyst, so the case may belong to
     * a colleague. "The target you set for it" is a provenance claim this
     * builder has no basis for -- `TargetBreach` carries no reader identity.
     */
    for (const c of [card(), card({ caseName: null }), card({ ladderAuthors: 3 })]) {
      expect(c.headline).not.toMatch(/\byou\b|\byour\b/i)
    }
  })
})

describe('a view among several is not reported as the firm position', () => {
  it('says so in the headline when more than one analyst holds a ladder', () => {
    expect(card({ ladderAuthors: 2 }).headline)
      .toBe("MSFT has passed its Base case — one of 2 analysts' views")
  })

  it('says so in the body too, where there is room to be explicit', () => {
    expect(card({ ladderAuthors: 2 }).body)
      .toContain("2 analysts hold cases on this name and this is one of them, not the firm's position")
  })

  it('stays quiet about authorship when there is only one ladder', () => {
    /* Not a caveat on every card: a single-analyst name has nothing to
       disclose, and a disclaimer that is always present is not read. */
    const c = card({ ladderAuthors: 1 })
    expect(c.headline).toBe('MSFT has passed its Base case')
    expect(c.body).not.toContain('analysts hold cases')
  })
})
