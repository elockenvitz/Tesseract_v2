/**
 * The table row and the panel beneath it must not contradict each other.
 *
 * These are regression tests for defects the founder found by reading one
 * screenshot: META's row said "ADD · Recommendation ready" while the Overview
 * lens under it said "ADD · Developing", and the Work lens headline counted
 * two new items above a list showing one.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stageLabel } from '../../../lib/lists/work-state'

const read = (f: string) => readFileSync(join(__dirname, '..', f), 'utf-8')

describe('the row and the panel name a stage in the same words', () => {
  /*
   * The two spellings that actually diverged. The panel de-underscored the raw
   * enum, so `ready_to_recommend` read "Ready to recommend" there and
   * "Recommendation ready" in the row -- the same state printed two ways,
   * one directly above the other.
   */
  it('maps ready_to_recommend to the desk wording, not the de-underscored enum', () => {
    expect(stageLabel('ready_to_recommend')).toBe('Recommendation ready')
    expect(stageLabel('ready_to_recommend')).not.toBe('Ready to recommend')
  })

  /*
   * Only the stages where the two transforms genuinely disagree.
   *
   * `deep_research` and `thesis_forming` map to the same string either way,
   * so asserting a difference on them fails against correct code -- which is
   * what the first version of this test did.
   */
  it('maps the stages where the two transforms disagree to the desk wording', () => {
    expect(stageLabel('ready_for_decision')).toBe('Decision ready')
    expect(stageLabel('working_on')).toBe('In progress')
    expect(stageLabel('aware')).toBe('Watching')
    expect(stageLabel('investigate')).toBe('Investigating')
    for (const raw of ['ready_for_decision', 'working_on', 'aware', 'investigate']) {
      const naive = raw.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())
      expect(stageLabel(raw), `${raw} must not print as storage`).not.toBe(naive)
    }
  })

  /*
   * The property the fix relies on. The comment defending the hand-rolled
   * transform argued a lookup would need editing when a stage is added; it
   * does not -- `stageLabel` already falls back to the de-underscored value,
   * so the canonical function covers the unknown case AND agrees with the row.
   */
  it('still reads an unmapped stage sensibly, which is why no second transform is needed', () => {
    expect(stageLabel('some_future_stage')).toBe('some future stage')
  })

  it('the expansion routes its stage through the shared vocabulary', () => {
    const src = read('ListRowExpansion.tsx')
    expect(src).toContain('stageLabel(')
    // The ad-hoc transform that produced the contradiction.
    expect(src).not.toMatch(/String\(\s*\w*[Ii]dea\.stage\s*\)\s*\.replace/)
  })

  it('the expansion labels the SAME record the row does', () => {
    const src = read('ListRowExpansion.tsx')
    // The row reads `signal.idea`; the panel must prefer it over its own query.
    expect(src).toContain('signal?.idea ?? activeIdea')
  })
})

describe('the Work headline counts the list it renders', () => {
  it('derives the count from the rendered collection, not a second one', () => {
    const src = read('ListModeViews.tsx')
    expect(src).toContain('{unread.length} new since the case was written')
    expect(src).not.toContain('{p.newSinceReview} new since the case was written')
  })

  it('names any remainder instead of folding it into the headline', () => {
    const src = read('ListModeViews.tsx')
    expect(src).toContain('p.newSinceReview > unread.length')
    expect(src).toContain('unread.length > 5')
  })
})

describe('the Position lens reconciles its own arithmetic', () => {
  it('shows the mark the market value was struck at', () => {
    const src = read('ListModeViews.tsx')
    expect(src).toContain("'Mark'")
    expect(src).toContain('r.marketValue / r.shares')
  })

  it('names the valuation basis rather than leaving two prices unexplained', () => {
    const src = read('ListModeViews.tsx')
    expect(src).toMatch(/at mark/)
  })
})

describe('the market data label claims only what the source supports', () => {
  it('does not assert real-time delivery', () => {
    const src = read('ListRowExpansion.tsx')
    expect(src).toContain("'intraday'")
    expect(src).not.toMatch(/corroborated \? 'live'/)
  })
})
