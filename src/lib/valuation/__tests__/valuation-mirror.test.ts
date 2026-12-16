/**
 * The pin between the `src` copies and the Deno copies of the valuation rule.
 *
 * ── Why this file is the point ────────────────────────────────────────────
 *
 * `published-target.ts` carried this comment for two releases:
 *
 *   "`lib/valuation/__tests__/weighted-scenarios-mirror.test.ts` runs both
 *    copies over the same inputs so they cannot drift."
 *
 * That file did not exist. The two copies of the weighting arithmetic sat
 * unpinned, and a comment asserting a gate is not a gate. (The `src` copy was
 * honest about it -- "THE MIRROR TEST IS NOT HERE YET, and that is a real gap,
 * not a decision" -- which is how the discrepancy was found.)
 *
 * A test file may import a Deno module; production `src` may not, because the
 * module sits outside the app's tsconfig graph and an unresolved import fails
 * in everything that reaches it, not in one file. That asymmetry is the whole
 * reason the duplication exists, and the whole reason the pin has to live
 * here.
 *
 * Two pairs are pinned:
 *   weightedScenarioValue   the arithmetic
 *   resolveValuationCases   which rows the arithmetic may be run over
 *
 * They are tested over the REAL Brightwater ladders, read from staging on
 * 2026-12-15, because the disagreement this contract fixes was specific to
 * data no invented fixture would have produced: one stale author.
 */
import { describe, it, expect } from 'vitest'

import { weightedScenarioValue as srcWeighted } from '../weighted-scenarios'
import { resolveValuationCases as srcResolve, authorNameOf as srcAuthorName, UNREADABLE_AUTHOR as SRC_UNREADABLE } from '../case-resolution'

import { weightedScenarioValue as edgeWeighted } from '../../../../supabase/functions/_shared/valuation-scenarios'
import { resolveValuationCases as edgeResolve, authorNameOf as edgeAuthorName, UNREADABLE_AUTHOR as EDGE_UNREADABLE } from '../../../../supabase/functions/_shared/valuation-cases'

const MITCHELL = 'mitchell-user-id'
const THOMPSON = 'thompson-user-id'

const row = (o: Record<string, unknown>) => ({
  is_official: true,
  ...o,
})

/*
 * The real ladders. Prices, weights, authors and dates as they stand on
 * staging; ids and scenario ids shortened but kept distinct in the same shape.
 */
const AMZN = [
  row({ id: 'a1', scenario_id: 'base', user_id: MITCHELL, price: 285, probability: 55, updated_at: '2026-12-14', scenarios: { name: 'Base' } }),
  row({ id: 'a2', scenario_id: 'bear', user_id: MITCHELL, price: 195, probability: 20, updated_at: '2026-12-14', scenarios: { name: 'Bear' } }),
  row({ id: 'a3', scenario_id: 'bull', user_id: MITCHELL, price: 330, probability: 25, updated_at: '2026-12-14', scenarios: { name: 'Bull' } }),
  // The stale author. Same scenario_id as Mitchell's Bear, 14 months older.
  row({ id: 'a4', scenario_id: 'bear', user_id: THOMPSON, price: 195, probability: 25, updated_at: '2025-10-10', scenarios: { name: 'Bear' } }),
]

const GOOGL = [
  row({ id: 'g1', scenario_id: 'base', user_id: MITCHELL, price: 285, probability: 55, updated_at: '2026-12-14', scenarios: { name: 'Base' } }),
  row({ id: 'g2', scenario_id: 'bear', user_id: MITCHELL, price: 190, probability: 20, updated_at: '2026-12-03', scenarios: { name: 'Bear' } }),
  row({ id: 'g3', scenario_id: 'bull', user_id: MITCHELL, price: 340, probability: 25, updated_at: '2026-12-03', scenarios: { name: 'Bull' } }),
  row({ id: 'g4', scenario_id: 'base', user_id: THOMPSON, price: 185, probability: 55, updated_at: '2025-08-01', scenarios: { name: 'Base' } }),
]

const NVDA = [
  row({ id: 'n1', scenario_id: 'base', user_id: MITCHELL, price: 150, probability: 55, updated_at: '2026-12-14', scenarios: { name: 'Base' } }),
  row({ id: 'n2', scenario_id: 'bear', user_id: MITCHELL, price: 85, probability: 20, updated_at: '2026-12-14', scenarios: { name: 'Bear' } }),
  row({ id: 'n3', scenario_id: 'bull', user_id: MITCHELL, price: 240, probability: 25, updated_at: '2026-12-14', scenarios: { name: 'Bull' } }),
]

/** Interleaved by date, so a per-scenario collapse would MIX the two authors. */
const INTERLEAVED = [
  row({ id: 'x1', scenario_id: 'base', user_id: MITCHELL, price: 300, probability: 50, updated_at: '2026-12-01', scenarios: { name: 'Base' } }),
  row({ id: 'x2', scenario_id: 'bear', user_id: MITCHELL, price: 200, probability: 50, updated_at: '2026-12-01', scenarios: { name: 'Bear' } }),
  row({ id: 'x3', scenario_id: 'bull', user_id: THOMPSON, price: 400, probability: 50, updated_at: '2026-12-05', scenarios: { name: 'Bull' } }),
  row({ id: 'x4', scenario_id: 'bear', user_id: THOMPSON, price: 100, probability: 50, updated_at: '2026-12-05', scenarios: { name: 'Bear' } }),
]

/*
 * Two rows that tie on EVERY ordering field except the id.
 *
 * Added because an injected one-character drift -- `>` to `<` in the edge
 * copy's tiebreak -- passed the whole suite. Nothing else here ties on
 * timestamp, so the deterministic tiebreak, the thing that stops the answer
 * depending on the order PostgREST happened to return the rows in, was never
 * executed by a single assertion. The gate could not observe its own failure
 * mode, which makes it decoration on that line.
 */
const TIED = [
  row({ id: 'id-aaa', scenario_id: 'base', user_id: MITCHELL, price: 100, probability: 100, updated_at: '2026-12-14T00:00:00Z', scenarios: { name: 'Base' } }),
  row({ id: 'id-zzz', scenario_id: 'base', user_id: MITCHELL, price: 900, probability: 100, updated_at: '2026-12-14T00:00:00Z', scenarios: { name: 'Base' } }),
]

/** The same tie, between two DIFFERENT authors, which picks the author too. */
const TIED_AUTHORS = [
  row({ id: 'id-aaa', scenario_id: 'base', user_id: MITCHELL, price: 100, probability: 100, updated_at: '2026-12-14T00:00:00Z' }),
  row({ id: 'id-zzz', scenario_id: 'base', user_id: THOMPSON, price: 900, probability: 100, updated_at: '2026-12-14T00:00:00Z' }),
]

const LADDERS: Array<[string, typeof AMZN]> = [
  ['AMZN', AMZN],
  ['GOOGL', GOOGL],
  ['NVDA', NVDA],
  ['interleaved authors', INTERLEAVED],
  ['rows tied on every field but id', TIED],
  ['two authors tied on every field but id', TIED_AUTHORS],
  ['empty', [] as unknown as typeof AMZN],
]

describe('the src and Deno copies of the valuation rule agree', () => {
  it.each(LADDERS)('resolveValuationCases gives identical output for %s', (_name, rows) => {
    expect(edgeResolve(rows)).toEqual(srcResolve(rows))
  })

  it.each(LADDERS)('resolveValuationCases agrees for %s with a covering analyst supplied', (_name, rows) => {
    expect(edgeResolve(rows, { coveringUserId: MITCHELL }))
      .toEqual(srcResolve(rows, { coveringUserId: MITCHELL }))
  })

  it('resolveValuationCases agrees when the covering analyst holds NO rows', () => {
    // The fallback branch. Easy to mirror wrongly, because the two copies get
    // `supersedes` from different places -- src imports the ladder module, the
    // Deno copy declares its own.
    expect(edgeResolve(AMZN, { coveringUserId: 'nobody' }))
      .toEqual(srcResolve(AMZN, { coveringUserId: 'nobody' }))
  })

  it.each(LADDERS)('weightedScenarioValue gives identical output for the resolved %s cases', (_name, rows) => {
    const cases = srcResolve(rows).cases.map((r) => ({ price: r.price, probability: r.probability }))
    expect(edgeWeighted(cases, 250)).toEqual(srcWeighted(cases, 250))
    expect(edgeWeighted(cases, null)).toEqual(srcWeighted(cases, null))
  })

  it('weightedScenarioValue agrees on each refusal, not just the happy path', () => {
    const noWeights = [{ price: 100 }, { price: 200 }]
    const dontSum = [{ price: 100, probability: 10 }, { price: 200, probability: 10 }]
    const noPrice = [{ price: null, probability: 50 }, { price: '', probability: 50 }]
    for (const set of [noWeights, dontSum, noPrice, []]) {
      expect(edgeWeighted(set, 150)).toEqual(srcWeighted(set, 150))
    }
  })

  it('agrees on the exact EDGE of the weight tolerance, not just far outside it', () => {
    /*
     * Added because widening the edge copy's tolerance from 1 to 5 -- the
     * one-character edit somebody makes to stop $AMZN refusing -- passed the
     * whole suite. Every refusal fixture above sits at 20% or 125%, which
     * both copies reject at either tolerance, so nothing exercised WHERE the
     * line is. A 104% set is the dangerous one: outside the real tolerance,
     * inside a widened one, and a published number rather than a refusal.
     */
    const at104 = [
      { price: 100, probability: 52 },
      { price: 200, probability: 52 },
    ]
    const at100p5 = [
      { price: 100, probability: 50.25 },
      { price: 200, probability: 50.25 },
    ]
    for (const set of [at104, at100p5]) {
      expect(edgeWeighted(set, 150)).toEqual(srcWeighted(set, 150))
    }
    // Pinned to a verdict, not merely to agreement: 104% is a REFUSAL.
    expect(srcWeighted(at104, 150).value).toBeNull()
    expect(srcWeighted(at104, 150).reason).toBe('weights_do_not_sum')
    // and 100.5% is inside the tolerance a rounded ladder needs.
    expect(srcWeighted(at100p5, 150).value).not.toBeNull()
  })
})

describe('the resolved cases are the current coverer\'s, never a blend', () => {
  it('drops the stale author from AMZN and leaves the weights summing to 100', () => {
    const r = srcResolve(AMZN, { coveringUserId: MITCHELL })
    expect(r.authority).toBe('current_coverage')
    expect(r.cases).toHaveLength(3)
    expect(r.cases.every((c) => c.user_id === MITCHELL)).toBe(true)
    const w = srcWeighted(r.cases.map((c) => ({ price: c.price, probability: c.probability })), null)
    expect(w.weight_total_pct).toBe(100)
    expect(w.value).toBe(278.25)
  })

  it('resolves GOOGL to 279.75, which the 155% raw sum would have refused', () => {
    const r = srcResolve(GOOGL, { coveringUserId: MITCHELL })
    const w = srcWeighted(r.cases.map((c) => ({ price: c.price, probability: c.probability })), null)
    expect(w.value).toBe(279.75)
    expect(r.superseded.map((s) => s.id)).toEqual(['g4'])
  })

  it('leaves NVDA alone: one author, three cases, 159.50', () => {
    const r = srcResolve(NVDA, { coveringUserId: MITCHELL })
    expect(r.superseded).toEqual([])
    expect(r.authorCount).toBe(1)
    const w = srcWeighted(r.cases.map((c) => ({ price: c.price, probability: c.probability })), null)
    expect(w.value).toBe(159.5)
  })

  it('NEVER mixes two authors, even when their rows interleave by date', () => {
    /*
     * The property a per-scenario collapse cannot provide. Thompson's rows are
     * newer, so a collapse keyed only on scenario would keep Thompson's Bull
     * and Bear and Mitchell's Base -- three cases, 150% here, and with other
     * weights it would sum to 100 and publish two people's views as one
     * number. Resolution must return ONE author's rows and nothing else.
     */
    const r = srcResolve(INTERLEAVED)
    const authors = new Set(r.cases.map((c) => c.user_id))
    expect(authors.size).toBe(1)
    expect(r.cases.every((c) => c.user_id === r.authorId)).toBe(true)
  })

  it('PRESERVES the other analyst rather than deleting them', () => {
    const r = srcResolve(AMZN, { coveringUserId: MITCHELL })
    expect(r.superseded).toHaveLength(1)
    expect(r.superseded[0].user_id).toBe(THOMPSON)
    expect(r.superseded[0].price).toBe(195)
    expect(r.otherAuthorIds).toEqual([THOMPSON])
    // and it still reports that two people are on the record
    expect(r.authorCount).toBe(2)
  })

  it('keeps an analyst\'s own older version of a case out of the weighting but on the record', () => {
    const twoBases = [
      row({ id: 'b1', scenario_id: 'base', user_id: MITCHELL, price: 300, probability: 100, updated_at: '2026-12-14' }),
      row({ id: 'b2', scenario_id: 'base', user_id: MITCHELL, price: 250, probability: 100, updated_at: '2026-06-01' }),
    ]
    const r = srcResolve(twoBases, { coveringUserId: MITCHELL })
    expect(r.cases.map((c) => c.id)).toEqual(['b1'])
    expect(r.superseded.map((c) => c.id)).toEqual(['b2'])
    expect(r.otherAuthorIds).toEqual([])
  })

  it('reports individual_analyst when coverage is not supplied, rather than guessing upward', () => {
    expect(srcResolve(NVDA).authority).toBe('individual_analyst')
    expect(srcResolve(NVDA, { coveringUserId: MITCHELL }).authority).toBe('current_coverage')
  })

  it('is order-independent: shuffling the AMZN rows cannot change the answer', () => {
    const base = srcResolve(AMZN, { coveringUserId: MITCHELL })
    const orders = [
      [3, 2, 1, 0],
      [1, 3, 0, 2],
      [2, 0, 3, 1],
    ]
    for (const order of orders) {
      const shuffled = order.map((i) => AMZN[i])
      const r = srcResolve(shuffled, { coveringUserId: MITCHELL })
      expect(new Set(r.cases.map((c) => c.id))).toEqual(new Set(base.cases.map((c) => c.id)))
      expect(new Set(r.superseded.map((c) => c.id))).toEqual(new Set(base.superseded.map((c) => c.id)))
    }
  })

  it('breaks a dead tie by the GREATER id, in both copies', () => {
    /*
     * Pinned to a direction, not merely to "they agree". Two copies that both
     * take the smaller id agree with each other and disagree with
     * `selectCurrentLadders`, which is the drift that puts a different case in
     * the header and the ladder on the same screen.
     */
    const r = srcResolve(TIED, { coveringUserId: MITCHELL })
    expect(r.cases.map((c) => c.id)).toEqual(['id-zzz'])
    expect(r.superseded.map((c) => c.id)).toEqual(['id-aaa'])
    expect(edgeResolve(TIED, { coveringUserId: MITCHELL })).toEqual(r)

    // And when the tie decides WHOSE set it is, with no coverage to appeal to.
    const a = srcResolve(TIED_AUTHORS)
    expect(a.authorId).toBe(THOMPSON)
    expect(edgeResolve(TIED_AUTHORS)).toEqual(a)
  })

  it('ignores an unpriced or non-official row entirely', () => {
    const mixed = [
      ...NVDA,
      row({ id: 'z1', scenario_id: 'moon', user_id: MITCHELL, price: null, probability: 10 }),
      { id: 'z2', scenario_id: 'draft', user_id: MITCHELL, price: 999, probability: 10, is_official: false },
    ]
    const r = srcResolve(mixed, { coveringUserId: MITCHELL })
    expect(r.cases.map((c) => c.id).sort()).toEqual(['n1', 'n2', 'n3'])
    expect(r.superseded).toEqual([])
  })
})

/**
 * The author-name helper, pinned across both copies.
 *
 * Added because ACT AI, asked about $AMZN, said "I can't name either author
 * from what I have" -- it held `author_user_id` and no name. A UUID is a
 * reference, not an attribution.
 *
 * The null case is the load-bearing one: `public.users` is readable only for
 * an ACTIVE member of the current org, and a superseded case belongs by
 * definition to a PREVIOUS coverer. The embed returns null with no error, so
 * the helper must say WHY rather than return something that reads as "no
 * author".
 */
describe('authorNameOf, in both copies', () => {
  const CASES: Array<[string, unknown, string]> = [
    ['a full name', { users: { first_name: 'Emily', last_name: 'Thompson' } }, 'Emily Thompson'],
    ['a first name only', { users: { first_name: 'Emily', last_name: null } }, 'Emily'],
    ['a last name only', { users: { first_name: null, last_name: 'Thompson' } }, 'Thompson'],
    ['blank names fall back to the email', { users: { first_name: '  ', last_name: '', email: 'a@b.c' } }, 'a@b.c'],
  ]

  for (const [label, row, expected] of CASES) {
    it(`agrees on ${label}`, () => {
      expect(srcAuthorName(row)).toBe(expected)
      expect(edgeAuthorName(row)).toBe(expected)
    })
  }

  it('agrees that an unreadable profile SAYS SO rather than reading as unattributed', () => {
    for (const row of [null, undefined, {}, { users: null }, { users: { first_name: null, last_name: null, email: null } }]) {
      expect(srcAuthorName(row)).toBe(SRC_UNREADABLE)
      expect(edgeAuthorName(row)).toBe(EDGE_UNREADABLE)
      // Never empty, and never something a reader could mistake for a name.
      expect(srcAuthorName(row)).not.toBe('')
      expect(srcAuthorName(row)).toMatch(/not readable/)
    }
  })

  it('both copies carry the IDENTICAL sentinel string', () => {
    /* Character for character: the two copies are duplicated-and-pinned, and a
       sentinel that differs between them would make the edge answer and any
       future src surface describe the same absence in two ways. */
    expect(SRC_UNREADABLE).toBe(EDGE_UNREADABLE)
    expect(SRC_UNREADABLE).toContain('no longer an active member')
  })
})
