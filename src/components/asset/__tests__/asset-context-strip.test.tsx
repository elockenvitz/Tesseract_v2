/**
 * UX1a — the persistent investment-context strip.
 *
 * The strip is a pure pass-through of two org-scoped hooks, so these tests pin
 * the two things the design brief is explicit about and that are easy to get
 * wrong: (1) absence is shown quietly, never as a header full of "Not set";
 * (2) the FIRM consensus and the reader's OWN rating are never blurred.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'

type Row = Record<string, unknown>
const ws = vi.hoisted(() => ({ data: null as Row | null, isLoading: false }))
const rt = vi.hoisted(() => ({ consensus: [] as Row[], ratings: [] as Row[], myRating: null as Row | null }))

vi.mock('../../../hooks/useAssetWorkspace', () => ({
  useAssetWorkspace: () => ws,
  // real-enough: pick the named book, else the first position
  primaryPosition: (positions: Array<{ portfolioId?: string }>, portfolioId: string | null) =>
    (portfolioId ? positions.find(p => p.portfolioId === portfolioId) : positions[0]) ?? null,
}))
vi.mock('../../../hooks/useAnalystRatings', () => ({ useAnalystRatings: () => rt }))

import { AssetContextStrip } from '../AssetContextStrip'

const EMPTY_WS = {
  sections: [], evidence: [], caseWrittenAt: null, spot: null, target: null,
  positions: [], liveIdeas: [], decisions: [],
}
const monthsAgo = (n: number) => new Date(Date.now() - n * 30.44 * 86_400_000).toISOString()

beforeEach(() => {
  cleanup()
  ws.data = { ...EMPTY_WS }; ws.isLoading = false
  rt.consensus = []; rt.ratings = []; rt.myRating = null
})

function renderStrip(spot: number | null = null) {
  return render(<AssetContextStrip assetId="a1" symbol="LLY" spot={spot} />)
}

describe('AssetContextStrip — absence is quiet, never "Not set"', () => {
  it('an asset with no data shows no "Not set" anywhere', () => {
    renderStrip()
    expect(screen.queryByText(/not set/i)).toBeNull()
    /* "Not assigned", not "No rating yet": a rating is an explicit act, and
       its absence says nothing about whether research exists. This cell sits
       beside a written thesis and a three-case ladder on a covered name. It
       still belongs to this test's family -- specific wording per cell, never
       a generic "Not set". */
    expect(screen.getByText('Not assigned')).toBeTruthy()
    expect(screen.queryByText(/no rating yet/i)).toBeNull()
    expect(screen.getByText('No target yet')).toBeTruthy()
    expect(screen.getByText('Not held')).toBeTruthy()
    expect(screen.getByText('None open')).toBeTruthy()
    expect(screen.getByText('No case yet')).toBeTruthy()
  })

  it('always labels the firm-vs-personal cell as the FIRM rating', () => {
    renderStrip()
    expect(screen.getByText('Firm rating')).toBeTruthy()
  })
})

describe('AssetContextStrip — firm consensus vs the reader', () => {
  it('shows the consensus value and the count when the reader agrees (or has not rated)', () => {
    rt.consensus = [{ value: 'Buy', count: 2, percentage: 100 }]
    rt.ratings = [{}, {}]
    renderStrip()
    expect(screen.getByText('Buy')).toBeTruthy()
    expect(screen.getByText('2 of 2')).toBeTruthy()
    expect(screen.queryByText(/^You:/)).toBeNull()
  })

  it('never rounds a single analyst up to a firm position — the count travels with it', () => {
    // Guarantee migrated from the old conclusion band.
    rt.consensus = [{ value: 'UW', count: 1, percentage: 100 }]
    rt.ratings = [{}]
    renderStrip()
    expect(screen.getByText('UW')).toBeTruthy()
    expect(screen.getByText('1 of 1')).toBeTruthy()
  })

  it('surfaces the reader’s OWN rating separately when it diverges', () => {
    rt.consensus = [{ value: 'Buy', count: 2, percentage: 66 }]
    rt.ratings = [{}, {}, {}]
    rt.myRating = { rating_value: 'Hold' }
    renderStrip()
    expect(screen.getByText('Buy')).toBeTruthy()           // firm, unchanged
    expect(screen.getByText(/You:\s*Hold/)).toBeTruthy()   // personal, not merged
  })
})

describe('AssetContextStrip — target, upside, exposure attribution, freshness', () => {
  it('computes upside from the live spot, and says nothing about whose target it is', () => {
    // A target with no basis is a number the hook could not attribute. The
    // old assertion wanted "firm target" here, which attributed it to the
    // whole firm on no evidence at all.
    ws.data = { ...EMPTY_WS, target: 1480 }
    renderStrip(1240)
    expect(screen.getByText('$1,480')).toBeTruthy()
    expect(screen.getByText('+19.4%')).toBeTruthy() // (1480-1240)/1240
    expect(screen.queryByText('firm target')).toBeNull()
  })

  /*
   * The strip published an ARBITRARY CASE as the firm's number.
   *
   * Every asset in this book with an official target has several: Bull, Base
   * and Bear are each `is_official`. Measured on staging, Brightwater, 22 of
   * 22. The strip took whichever row the unordered query returned first,
   * labelled it "firm target", and printed its upside beside it. On $NVDA
   * that was the bull case -- 240 at "+94.1%" against a weighted 159.50 and a
   * 123.62 price, a gap that averages $129.75 across the 20 weighted assets.
   *
   * The label must now say what the number is. These three tests pin the
   * three answers; the sub-label is the whole point, so each asserts it.
   */
  it('says the number is a BLEND, not the firm target, when the cases are weighted', () => {
    // 240*.25 + 150*.55 + 85*.20 = 159.50, the real $NVDA ladder.
    ws.data = {
      ...EMPTY_WS,
      target: 159.5,
      targetBasis: { kind: 'probability_weighted', caseCount: 3, authorCount: 1 },
      // The real $NVDA position: Mitchell covers it and nobody else has
      // published, so the number IS the current coverage case.
      targetAuthority: 'current_coverage',
      targetAuthorCount: 1,
    }
    renderStrip(125.18)
    expect(screen.getByText('coverage view, weighted across 3 cases')).toBeTruthy()
    // The old label would be a lie here, so it must be gone.
    expect(screen.queryByText('firm target')).toBeNull()
    expect(screen.getByText('+27.4%')).toBeTruthy()
    // One author: nothing to say about anyone else.
    expect(screen.queryByText(/other analyst/)).toBeNull()
  })

  it('says COVERAGE, never FIRM, and never implies an authority the schema lacks', () => {
    /*
     * The distinction the whole contract turns on.
     *
     * A complete weighted set from the current coverer is the current
     * coverage case. It is not the firm's target, because
     * `analyst_price_targets` has no column that expresses firm-level
     * authority -- `is_official` is set by a trigger from
     * `is_covering_analyst` and records who wrote the row, not who endorsed
     * it. Any surface printing "firm" is claiming an authority that does not
     * exist in the data.
     */
    ws.data = {
      ...EMPTY_WS,
      target: 278.25,
      targetBasis: { kind: 'probability_weighted', caseCount: 3, authorCount: 1 },
      targetAuthority: 'current_coverage',
      targetAuthorCount: 2,
    }
    renderStrip(250)
    expect(screen.getByText('coverage view, weighted across 3 cases')).toBeTruthy()
    /*
     * Scoped to the price-target sub-label on purpose. A blanket /firm/i here
     * matched "Firm rating", which is a DIFFERENT and legitimate fact: a
     * rating is an established firm-level position, a probability-weighted
     * valuation is not. The claim under test is about this cell only.
     */
    expect(screen.queryByText(/firm target/i)).toBeNull()
    expect(screen.queryByText(/firm view/i)).toBeNull()
    expect(screen.queryByText(/firm.*weighted|weighted.*firm/i)).toBeNull()
  })

  it('tells the reader that another analyst is on the record, rather than hiding them', () => {
    /*
     * $AMZN and $GOOGL. The contract preserves the stale coverer's case
     * instead of deleting it to make the weights sum to 100 -- and preserving
     * a row the reader never sees is the same as hiding it, which is the one
     * outcome this work was told not to produce.
     */
    ws.data = {
      ...EMPTY_WS,
      target: 278.25,
      targetBasis: { kind: 'probability_weighted', caseCount: 3, authorCount: 1 },
      targetAuthority: 'current_coverage',
      targetAuthorCount: 2,
    }
    renderStrip(250)
    expect(screen.getByText('1 other analyst on record')).toBeTruthy()
  })

  it('NAMES the other analyst when the name is readable', () => {
    /*
     * "1 other analyst on record" is the least useful half of the fact. On
     * $AMZN the other analyst is the PM, and whether a dissenting view is the
     * PM's or a junior's changes what the reader does next.
     */
    ws.data = {
      ...EMPTY_WS,
      target: 278.25,
      targetBasis: { kind: 'probability_weighted', caseCount: 3, authorCount: 1 },
      targetAuthority: 'current_coverage',
      targetAuthorCount: 2,
      targetOtherAuthors: ['Emily Thompson'],
    }
    renderStrip(250)
    expect(screen.getByText('Also on record: Emily Thompson')).toBeTruthy()
    // The bare count is GONE -- the name replaces it, it does not join it.
    expect(screen.queryByText('1 other analyst on record')).toBeNull()
  })

  it('names two, and counts beyond two', () => {
    ws.data = {
      ...EMPTY_WS,
      target: 278.25,
      targetAuthority: 'current_coverage',
      targetAuthorCount: 3,
      targetOtherAuthors: ['Emily Thompson', 'Sarah Chen'],
    }
    const { unmount } = renderStrip(250)
    expect(screen.getByText('Also on record: Emily Thompson and Sarah Chen')).toBeTruthy()
    unmount()

    ws.data = {
      ...EMPTY_WS,
      target: 278.25,
      targetAuthority: 'current_coverage',
      targetAuthorCount: 4,
      targetOtherAuthors: ['Emily Thompson', 'Sarah Chen', 'James Park'],
    }
    renderStrip(250)
    expect(screen.getByText('Also on record: Emily Thompson and 2 others')).toBeTruthy()
  })

  it('falls back to the COUNT when no name is readable, rather than dropping the fact', () => {
    /*
     * A departed member's row is not visible under the current-org policy, so
     * the hook can report an author count it cannot name. The disagreement is
     * still real and must still be stated -- silence here would hide exactly
     * what the contract preserves these rows to surface.
     */
    ws.data = {
      ...EMPTY_WS,
      target: 278.25,
      targetAuthority: 'current_coverage',
      targetAuthorCount: 2,
      targetOtherAuthors: [],
    }
    renderStrip(250)
    expect(screen.getByText('1 other analyst on record')).toBeTruthy()
  })

  it('says nothing when nobody else is on the record', () => {
    ws.data = {
      ...EMPTY_WS,
      target: 278.25,
      targetAuthority: 'current_coverage',
      targetAuthorCount: 1,
      targetOtherAuthors: [],
    }
    renderStrip(250)
    expect(screen.queryByText(/other analyst/)).toBeNull()
    expect(screen.queryByText(/Also on record/)).toBeNull()
  })

  it('drops to the lower authority when coverage is unknown, rather than claiming the higher one', () => {
    // A failed or empty coverage read must not promote a number. `analyst`
    // is the honest word when nothing says who covers the name.
    ws.data = {
      ...EMPTY_WS,
      target: 159.5,
      targetBasis: { kind: 'probability_weighted', caseCount: 3, authorCount: 1 },
      targetAuthority: 'individual_analyst',
      targetAuthorCount: 1,
    }
    renderStrip(125.18)
    expect(screen.getByText('analyst view, weighted across 3 cases')).toBeTruthy()
  })

  it('names WHICH case is on screen when several are official and unweighted', () => {
    // No blend is honest without weights, so one case is shown -- and the
    // reader is told it is one of several rather than the firm's view.
    ws.data = {
      ...EMPTY_WS,
      target: 240,
      targetBasis: { kind: 'one_of_many', caseCount: 3, caseName: 'Bull', authorCount: 1 },
    }
    renderStrip(125.18)
    expect(screen.getByText('Bull of 3, unweighted')).toBeTruthy()
    expect(screen.queryByText('firm target')).toBeNull()
  })

  it('names the lone case instead of calling it the firm target', () => {
    /*
     * This used to assert the string "firm target", on the reasoning that one
     * official case made the old label right. It does not. `is_official` is
     * set by a trigger from `is_covering_analyst` and means "the covering
     * analyst wrote this" -- it is one person's target for one scenario, and
     * on staging it can even be a PREVIOUS coverer's, because the flag is
     * never cleared when coverage moves. Calling that the firm's target is
     * the same overclaim as the bull case, with a smaller denominator.
     */
    ws.data = {
      ...EMPTY_WS,
      target: 1480,
      targetBasis: { kind: 'single', caseCount: 1, caseName: 'Base', authorCount: 1 },
    }
    renderStrip(1240)
    expect(screen.getByText('Base only, not weighted')).toBeTruthy()
    expect(screen.queryByText('firm target')).toBeNull()
  })

  it('never prints the words "firm target" on any basis the hook can produce', () => {
    // One assertion over every branch, so a future label cannot quietly
    // reintroduce the claim in a case nobody wrote a test for.
    const bases = [
      { kind: 'probability_weighted', caseCount: 3, authorCount: 1 },
      { kind: 'probability_weighted', caseCount: 3, authorCount: 2 },
      { kind: 'one_of_many', caseCount: 4, caseName: 'Bull', authorCount: 2 },
      { kind: 'one_of_many', caseCount: 2, caseName: null, authorCount: 1 },
      { kind: 'single', caseCount: 1, caseName: 'Base', authorCount: 1 },
      { kind: 'single', caseCount: 1, caseName: null, authorCount: 1 },
      null,
    ] as const
    for (const basis of bases) {
      ws.data = { ...EMPTY_WS, target: 200, targetBasis: basis }
      const { container, unmount } = renderStrip(150)
      expect(container.textContent ?? '').not.toMatch(/firm target/i)
      unmount()
    }
  })

  it('shows a target with no upside when there is no spot to compare', () => {
    // Guarantee migrated from the old conclusion band: a target with no price
    // to compare is a number, not a return.
    ws.data = { ...EMPTY_WS, target: 180 }
    renderStrip(null)
    expect(screen.getByText('$180')).toBeTruthy()
    expect(screen.queryByText(/%/)).toBeNull()
  })

  it('describes exposure without ever judging the sizing', () => {
    // Migrated guarantee: a landing surface states the weight, it does not
    // offer an over/underweight sizing opinion.
    ws.data = { ...EMPTY_WS, positions: [{ portfolioId: 'p1', portfolioName: 'Growth', weightPct: 2.1 }] }
    const { container } = renderStrip()
    expect(container.textContent ?? '').not.toMatch(/overweight|underweight|too small|too large|should/i)
  })

  it('attributes exposure to a named book and counts the rest', () => {
    ws.data = {
      ...EMPTY_WS,
      positions: [
        { portfolioId: 'p1', portfolioName: 'Vision Fund 10K', weightPct: 2.1 },
        { portfolioId: 'p2', portfolioName: 'Growth', weightPct: 0.4 },
      ],
    }
    renderStrip()
    expect(screen.getByText('2.1%')).toBeTruthy()
    expect(screen.getByText(/Vision Fund 10K · \+1 book/)).toBeTruthy()
  })

  it('flags a stale case and counts items written since', () => {
    ws.data = {
      ...EMPTY_WS,
      caseWrittenAt: monthsAgo(10),
      evidence: [{ isNewSinceReview: true }, { isNewSinceReview: true }, { isNewSinceReview: false }],
    }
    renderStrip()
    expect(screen.getByText('10 mo old')).toBeTruthy()
    expect(screen.getByText('2 new items since the case was written')).toBeTruthy()
  })

  it('an old case with no newer research is never called "up to date"', () => {
    // Refinement 1: case AGE and evidence freshness are separate facts.
    ws.data = { ...EMPTY_WS, caseWrittenAt: monthsAgo(11), evidence: [] }
    renderStrip()
    expect(screen.getByText('11 mo old')).toBeTruthy()
    expect(screen.getByText('nothing new since the case was written')).toBeTruthy()
    expect(screen.queryByText(/up to date/i)).toBeNull()
  })
})

describe('AssetContextStrip — a ruling owed is not "nothing waiting"', () => {
  /*
   * The strip counted live IDEAS only, so a name with a buy request sitting
   * unanswered read "None open · nothing waiting" in a header that never
   * scrolls away -- directly above an Overview leading with the request. Two
   * parts of one screen disagreeing, with the sticky one wrong.
   */
  const request = (over: Row = {}): Row => ({
    id: 'dr-7', status: 'pending', action: 'buy', decidedAt: null,
    portfolioId: 'p1', portfolioName: 'Large Cap Growth', decisionNote: null,
    ideaId: null, ...over,
  })

  it('says a decision is waiting, and which book it is in', () => {
    ws.data = { ...EMPTY_WS, decisions: [request()] }
    renderStrip()
    expect(screen.getByText('Awaiting a decision')).toBeTruthy()
    expect(screen.getByText(/buy · Large Cap Growth/)).toBeTruthy()
    expect(screen.queryByText('None open')).toBeNull()
  })

  it('counts them when more than one is waiting', () => {
    ws.data = {
      ...EMPTY_WS,
      decisions: [request(), request({ id: 'dr-8', portfolioName: 'Equity Income', action: 'trim' })],
    }
    renderStrip()
    expect(screen.getByText('2 awaiting a decision')).toBeTruthy()
  })

  it('outranks an idea in play, because somebody is blocked on a human', () => {
    ws.data = {
      ...EMPTY_WS,
      decisions: [request()],
      liveIdeas: [{ id: 'idea-9', action: 'add', stage: 'exploring', portfolioName: 'Equity Income' }],
    }
    renderStrip()
    expect(screen.getByText('Awaiting a decision')).toBeTruthy()
  })

  it('counts a request raised on an idea once, as the Overview does', () => {
    /* One piece of work, not two. The strip's total and the Overview's rows
       are derived the same way so they cannot disagree. */
    ws.data = {
      ...EMPTY_WS,
      decisions: [],
      liveIdeas: [
        { id: 'idea-9', action: 'add', stage: 'deciding', portfolioName: 'Equity Income' },
        { id: 'idea-10', action: 'buy', stage: 'exploring', portfolioName: 'Equity Income' },
      ],
    }
    renderStrip()
    expect(screen.getByText('2 open')).toBeTruthy()

    cleanup()
    ws.data = {
      ...EMPTY_WS,
      decisions: [request({ ideaId: 'idea-9' })],
      liveIdeas: [
        { id: 'idea-9', action: 'add', stage: 'deciding', portfolioName: 'Equity Income' },
        { id: 'idea-10', action: 'buy', stage: 'exploring', portfolioName: 'Equity Income' },
      ],
    }
    renderStrip()
    /* The pair plus the loose idea is two, not three. */
    expect(screen.getByText('Awaiting a decision')).toBeTruthy()
  })

  it('ignores a request nobody is waiting on', () => {
    /* A withdrawn request is never ruled on, so its `reviewed_at` stays
       null. Filtering on that alone would leave it in the strip forever. */
    ws.data = { ...EMPTY_WS, decisions: [request({ status: 'withdrawn' })] }
    renderStrip()
    expect(screen.getByText('None open')).toBeTruthy()
    expect(screen.queryByText(/awaiting a decision/i)).toBeNull()
  })
})
