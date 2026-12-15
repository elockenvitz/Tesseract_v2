/**
 * A ladder belongs to ONE analyst, and a bear case is never an achievement.
 *
 * ── The card this suite exists for ───────────────────────────────────────
 *
 * Measured on deployed staging, Brightwater, 2026-12-14. GOOGL at $269.72
 * with four `is_official` rows in `analyst_price_targets`:
 *
 *     $185  Base  Emily Thompson
 *     $190  Bear  David Mitchell
 *     $285  Base  David Mitchell
 *     $340  Bull  David Mitchell
 *
 * `usePortfolioLenses` keyed its case map on `asset_id` alone, so all four
 * merged into one list and were sorted by price. `reachedCase` then applied
 * its "the lowest case is the floor, not a goal" rule to that merged list --
 * dropping THOMPSON'S BASE as though it were a bear case -- and returned the
 * highest remaining rung the price had passed, which was MITCHELL'S BEAR.
 *
 * The dashboard rendered: "GOOGL has reached the target you set for it",
 * $190, while the author's own base case sat 5.4% ABOVE the market and
 * unreached. It reported a thesis playing out by pointing at the downside
 * scenario, and attributed it to a reader who had not written it.
 *
 * Two rules now stop that, and they are independent on purpose:
 *
 *   - POSITIONAL (rule 1, pre-existing): drop the lowest rung. Correct only
 *     when the ladder is one analyst's, which is what the grouping fix
 *     restores.
 *   - NOMINAL (rule 2, new): a case named as the downside never counts,
 *     wherever it sits. Needed because a one-rung ladder has no floor to
 *     drop, so an analyst holding only a Bear case would still trigger.
 *
 * Each rule is tested where the other cannot save it.
 */
import { describe, it, expect } from 'vitest'
import { reachedCase, isDownsideCase, groupLaddersByAnalyst } from '../target-basis'
import type { LadderRow } from '../target-basis'

type Case = { id: string; name: string; price: number }

/** Mitchell's ladder on GOOGL, ascending, as the fix now groups it. */
const MITCHELL: Case[] = [
  { id: 'm-bear', name: 'Bear', price: 190 },
  { id: 'm-base', name: 'Base', price: 285 },
  { id: 'm-bull', name: 'Bull', price: 340 },
]

/** Thompson's, which is a single Base and nothing else. */
const THOMPSON: Case[] = [{ id: 't-base', name: 'Base', price: 185 }]

/** What the old asset-keyed map produced: both analysts, sorted by price. */
const MERGED: Case[] = [...THOMPSON, ...MITCHELL].sort((a, b) => a.price - b.price)

const GOOGL_PRICE = 269.72

describe('the GOOGL card, as it was and as it must be', () => {
  it('reports nothing for the analyst whose base case is still above the market', () => {
    /*
     * The headline assertion. $269.72 is past Mitchell's Bear and short of
     * his Base, so there is no achievement to report on his ladder at all.
     */
    expect(reachedCase(GOOGL_PRICE, MITCHELL)).toBeNull()
  })

  it('never returns a Bear case, even from the merged list that produced the bug', () => {
    /*
     * Belt and braces: even if a caller regresses to merging analysts, the
     * NOMINAL rule alone prevents the specific claim that shipped. This is
     * what makes the two rules independent rather than two spellings of one.
     */
    const hit = reachedCase(GOOGL_PRICE, MERGED)
    expect(hit?.name).not.toBe('Bear')
    expect(hit?.price).not.toBe(190)
  })

  it('still reports a genuine reach on a single-case ladder', () => {
    // Thompson's only stated case is $185 and the price is well above it.
    // Suppressing this would be over-correction: it is a real, if stale, view.
    expect(reachedCase(GOOGL_PRICE, THOMPSON)?.price).toBe(185)
  })
})

describe('rule 2 covers what rule 1 structurally cannot', () => {
  it('suppresses a lone Bear case, which has no floor to drop', () => {
    /*
     * The hole rule 1 leaves. One rung means `ladderAscending.slice(1)` is
     * skipped, so the positional rule passes the Bear straight through and
     * the card announces an objective achieved for the downside not
     * happening.
     */
    const lonelyBear: Case[] = [{ id: 'b', name: 'Bear', price: 100 }]
    expect(reachedCase(150, lonelyBear)).toBeNull()
  })

  it('suppresses a Bear that is not the lowest rung', () => {
    /* A Downside written above someone else's rung, or a mis-entered ladder.
       Position says "reachable"; the name says never. */
    const odd: Case[] = [
      { id: 'a', name: 'Base', price: 80 },
      { id: 'b', name: 'Bear', price: 100 },
    ]
    expect(reachedCase(150, odd)).toBeNull()
  })

  it('reports the highest NON-downside case the price has passed', () => {
    const ladder: Case[] = [
      { id: 'a', name: 'Bear', price: 100 },
      { id: 'b', name: 'Base', price: 150 },
      { id: 'c', name: 'Bull', price: 200 },
    ]
    expect(reachedCase(175, ladder)?.name).toBe('Base')
    expect(reachedCase(250, ladder)?.name).toBe('Bull')
  })
})

/**
 * The grouping, which is the half that had NO test and silently regressed.
 *
 * Proven vacuous before these existed: reverting `usePortfolioLenses` to key
 * its case map on `asset_id` alone left all 1,135 tests in the signals and
 * mobile suites green. The rule lived inside a hook that issues Supabase
 * queries, so nothing could reach it, which is why it was wrong for months.
 * `groupLaddersByAnalyst` exists so the rule is assertable at all.
 */
describe('a ladder is grouped per analyst, not per asset', () => {
  /** GOOGL exactly as `analyst_price_targets` holds it on Brightwater. */
  const GOOGL_ROWS: LadderRow[] = [
    { id: 't1', assetId: 'googl', authorId: 'thompson', scenarioName: 'Base', price: 185 },
    { id: 'm1', assetId: 'googl', authorId: 'mitchell', scenarioName: 'Bear', price: 190 },
    { id: 'm2', assetId: 'googl', authorId: 'mitchell', scenarioName: 'Base', price: 285 },
    { id: 'm3', assetId: 'googl', authorId: 'mitchell', scenarioName: 'Bull', price: 340 },
  ]

  it('keeps two analysts apart instead of merging them into one list', () => {
    const l = groupLaddersByAnalyst(GOOGL_ROWS)
    expect(l.ladderFor('googl', 'mitchell').map(c => c.price)).toEqual([190, 285, 340])
    expect(l.ladderFor('googl', 'thompson').map(c => c.price)).toEqual([185])
  })

  it('reports how many analysts hold a ladder, so the card can say so', () => {
    expect(groupLaddersByAnalyst(GOOGL_ROWS).authorsFor('googl')).toBe(2)
  })

  it('produces the correct answer end to end on the card that was wrong', () => {
    /*
     * The regression test for the shipped defect, composed of both halves.
     * Group, then evaluate the AUTHOR'S ladder -- the author of the row that
     * ranked first, which is Mitchell -- and the answer is "nothing to
     * report", not "$190 target reached".
     */
    const l = groupLaddersByAnalyst(GOOGL_ROWS)
    expect(reachedCase(GOOGL_PRICE, l.ladderFor('googl', 'mitchell'))).toBeNull()
  })

  it('sorts each ladder ascending regardless of row order', () => {
    /* `reachedCase`'s positional rule depends on this and cannot check it. */
    const shuffled = [...GOOGL_ROWS].reverse()
    expect(groupLaddersByAnalyst(shuffled).ladderFor('googl', 'mitchell').map(c => c.name))
      .toEqual(['Bear', 'Base', 'Bull'])
  })

  it('does not fold an unattributed row into a named analyst ladder', () => {
    /*
     * 7 of the production rows have no author. Merging them into whoever
     * happens to be asked for would invent a case that analyst never wrote.
     */
    const rows: LadderRow[] = [
      { id: 'a', assetId: 'x', authorId: 'mitchell', scenarioName: 'Base', price: 100 },
      { id: 'b', assetId: 'x', authorId: null, scenarioName: 'Bull', price: 200 },
    ]
    const l = groupLaddersByAnalyst(rows)
    expect(l.ladderFor('x', 'mitchell').map(c => c.id)).toEqual(['a'])
    expect(l.ladderFor('x', null).map(c => c.id)).toEqual(['b'])
    expect(l.authorsFor('x')).toBe(2)
  })

  it('drops rows that cannot be a case rather than carrying a zero', () => {
    /* A zero or a missing asset would render as a position that collapsed. */
    const rows: LadderRow[] = [
      { id: 'ok', assetId: 'x', authorId: 'm', scenarioName: 'Base', price: 100 },
      { id: 'zero', assetId: 'x', authorId: 'm', scenarioName: 'Bull', price: 0 },
      { id: 'nan', assetId: 'x', authorId: 'm', scenarioName: 'Bull', price: 'abc' },
      { id: 'noasset', assetId: null, authorId: 'm', scenarioName: 'Bull', price: 300 },
    ]
    expect(groupLaddersByAnalyst(rows).ladderFor('x', 'm').map(c => c.id)).toEqual(['ok'])
  })

  it('names an unnamed scenario "Target" rather than leaving it blank', () => {
    const rows: LadderRow[] = [{ id: 'a', assetId: 'x', authorId: 'm', scenarioName: null, price: 100 }]
    expect(groupLaddersByAnalyst(rows).ladderFor('x', 'm')[0].name).toBe('Target')
  })

  it('returns an empty ladder, not undefined, for an analyst with no cases', () => {
    const l = groupLaddersByAnalyst(GOOGL_ROWS)
    expect(l.ladderFor('googl', 'nobody')).toEqual([])
    expect(l.authorsFor('unknown-asset')).toBe(0)
  })
})

describe('isDownsideCase is narrow on purpose', () => {
  it('matches the vocabulary the product actually writes', () => {
    for (const n of ['Bear', 'bear', 'Downside', 'Worst case', 'Low']) {
      expect(isDownsideCase(n), n).toBe(true)
    }
  })

  it('does not suppress an ordinary case', () => {
    /*
     * A false positive silently hides a real card, which is harder to notice
     * than a false negative. "Bullish" must not match on the substring
     * "bull"-adjacent reasoning, and "Below consensus" is a Base case with an
     * unfortunate name -- neither is the downside scenario.
     */
    for (const n of ['Base', 'Bull', 'Target', 'Upside', 'Blue sky', 'Below consensus']) {
      expect(isDownsideCase(n), n).toBe(false)
    }
  })

  it('treats an absent name as an ordinary case', () => {
    expect(isDownsideCase(null)).toBe(false)
    expect(isDownsideCase(undefined)).toBe(false)
    expect(isDownsideCase('')).toBe(false)
  })
})
