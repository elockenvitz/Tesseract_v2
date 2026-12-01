/**
 * F-017 — the author must be able to retrieve their own thoughts.
 *
 * The defect, measured against production on 2026-11-30:
 *
 *   organization        non-archived   inside the feed's 90d window
 *   reporting org                 15                             1
 *   demo org                       8                             6
 *
 * Fifteen thoughts, one reachable, under an empty state reading "No thoughts
 * captured yet". The other fourteen ran 2025-12-10 to 2026-10-05.
 *
 * This is the same bug `proposalWindowDays` already fixed for open proposals
 * ("the rolling window left 1 of 23 ideas visible"), so the rule is written
 * the same way and tested the same way.
 */
import { describe, it, expect } from 'vitest'
import {
  authoredThoughtOrFilter,
  authoredThoughtWindowDays,
  AUTHORED_THOUGHT_DAYS_BACK,
} from '../authored-thought'
import { PROPOSAL_DAYS_BACK, proposalWindowDays } from '../open-proposal'

describe('authoredThoughtWindowDays', () => {
  it('ignores scroll depth when the reader asked for no particular range', () => {
    // The whole point: page 1 reaches as far back as page 10 did.
    expect(authoredThoughtWindowDays(undefined, 90)).toBe(AUTHORED_THOUGHT_DAYS_BACK)
    expect(authoredThoughtWindowDays('all', 90)).toBe(AUTHORED_THOUGHT_DAYS_BACK)
    expect(authoredThoughtWindowDays(undefined, 90))
      .toBe(authoredThoughtWindowDays(undefined, 360))
  })

  it('yields to an explicit reader range, in BOTH directions', () => {
    // Somebody who asks for the last week means it. Quietly serving a year
    // is the same class of mistake as hiding a year.
    expect(authoredThoughtWindowDays('day', 90)).toBe(90)
    expect(authoredThoughtWindowDays('week', 90)).toBe(90)
    expect(authoredThoughtWindowDays('month', 120)).toBe(120)
  })

  it('stays bounded — an unbounded feed query is a table scan waiting', () => {
    expect(Number.isFinite(AUTHORED_THOUGHT_DAYS_BACK)).toBe(true)
    expect(AUTHORED_THOUGHT_DAYS_BACK).toBeGreaterThan(90)
  })

  it('reaches the oldest thought measured in production', () => {
    // Oldest non-archived authored thought: 2025-12-10. Newest: 2026-10-05.
    // Measured on 2026-11-30, so the oldest is ~355 days back. If the bound
    // ever drops below that, the defect returns silently.
    const oldestAgeDays = Math.ceil(
      (Date.parse('2026-11-30') - Date.parse('2025-12-10')) / 86_400_000,
    )
    expect(oldestAgeDays).toBe(355)
    expect(AUTHORED_THOUGHT_DAYS_BACK).toBeGreaterThanOrEqual(oldestAgeDays)
  })

  it('behaves identically to the proposal rule it was modelled on', () => {
    // Not a vanity assertion. If somebody later "simplifies" one of these
    // two and not the other, the feed acquires two different answers to the
    // same question, which is how this class of bug arrives.
    for (const range of ['day', 'week', 'month', 'all', undefined] as const) {
      const a = authoredThoughtWindowDays(range, 90) === AUTHORED_THOUGHT_DAYS_BACK
      const p = proposalWindowDays(range, 90) === PROPOSAL_DAYS_BACK
      expect(a).toBe(p)
    }
  })
})

describe('authoredThoughtOrFilter — what the query actually asks for', () => {
  const START = '2026-09-01T00:00:00.000Z'
  const ME = '11111111-2222-3333-4444-555555555555'

  it('lets my own thoughts out of the window and leaves others inside it', () => {
    expect(authoredThoughtOrFilter(ME, START))
      .toBe(`created_by.eq.${ME},created_at.gte.${START}`)
  })

  it('returns null with no signed-in user, so the caller falls back', () => {
    // The alternative -- emitting `created_by.eq.` -- matches nothing and
    // would read as "this author has no thoughts" rather than "no session".
    expect(authoredThoughtOrFilter(null, START)).toBeNull()
    expect(authoredThoughtOrFilter(undefined, START)).toBeNull()
    expect(authoredThoughtOrFilter('', START)).toBeNull()
  })

  it('names only created_by and created_at — it cannot widen visibility', () => {
    const f = authoredThoughtOrFilter(ME, START) as string
    // This predicate must never mention organization_id or visibility. Those
    // are enforced by the query's own .eq() and by RLS, and an `or` that
    // touched either could turn an AND into an OR and widen a tenant
    // boundary. Pinned because the failure would be silent.
    expect(f).not.toMatch(/organization_id/)
    expect(f).not.toMatch(/visibility/)
    expect(f).not.toMatch(/is_archived/)
    for (const clause of f.split(',')) {
      expect(clause).toMatch(/^(created_by|created_at)\./)
    }
  })

  it('is exactly two clauses, so it cannot be read as a third condition', () => {
    expect((authoredThoughtOrFilter(ME, START) as string).split(',')).toHaveLength(2)
  })
})

/**
 * ── The gate observes its own failure mode ──────────────────────────────────
 *
 * Re-implements the OLD behaviour -- the rolling scroll window applied to the
 * author's own thoughts -- against the production numbers, and asserts it
 * loses fourteen of fifteen.
 */
describe('the gate observes its own failure mode', () => {
  /** The pre-F-017 bound: 90 days, plus 30 per page scrolled. */
  const oldWindowDays = (pagesScrolled: number) => Math.min(365, 90 + pagesScrolled * 30)

  /** The reporting org's fifteen thoughts, as days before 2026-11-30. */
  const AUTHORED_AGES_DAYS = [56, 112, 147, 170, 196, 210, 238, 255, 270, 288, 301, 318, 330, 344, 355]

  it('the old rolling window left exactly 1 of 15 reachable on the first page', () => {
    const reachable = AUTHORED_AGES_DAYS.filter(a => a <= oldWindowDays(0))
    expect(reachable).toHaveLength(1)
  })

  it('the new rule reaches all 15 on the first page', () => {
    const bound = authoredThoughtWindowDays(undefined, oldWindowDays(0))
    const reachable = AUTHORED_AGES_DAYS.filter(a => a <= bound)
    expect(reachable).toHaveLength(15)
  })

  it('reaching them the old way meant scrolling nine pages', () => {
    let pages = 0
    while (AUTHORED_AGES_DAYS.some(a => a > oldWindowDays(pages)) && pages < 50) pages++
    expect(pages).toBe(9)
    // Nine pages of a feed whose empty state said there was nothing there.
  })
})
