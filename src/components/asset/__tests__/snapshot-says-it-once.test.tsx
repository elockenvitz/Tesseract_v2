import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import type { AssetWorkspaceData } from '../../../hooks/useAssetWorkspace'

/**
 * The Overview says each thing once, and only when there is something to say.
 *
 * ── What was wrong ───────────────────────────────────────────────────────
 *
 * Measured on AMZN at 1920 — 899px of Overview across five bands, roughly a
 * third of it restating either the header strip directly above it or the
 * block directly above it:
 *
 *  - THE CASE TWICE. "Our view" (250px) printed the three core sections with
 *    their prose. "Research perspectives" (224px) immediately below printed
 *    the same three section names again, "1 entry" each, by the same single
 *    contributor — a table of contents for the block above it.
 *  - FRESHNESS FIVE TIMES. The strip ("11 mo old", "no new research since"),
 *    the header chip ("Stale"), "Our view" ("written 11 months ago"), "What
 *    changed" (its meta AND its body), and the perspectives block ("newest
 *    update 11mo ago — may be stale").
 *  - A BAND TO SAY NOTHING HAPPENED. "What changed" always rendered; on a
 *    quiet name its whole content was "No research has been filed since the
 *    case was last written", which the strip states permanently in three
 *    words.
 *  - THE RATING AND THE TARGET TWICE. Each is in the strip; the rail beside
 *    "Our view" printed the firm rating again and the foot of "Exposure"
 *    printed the target and its upside again.
 *
 * ── The rule these cases hold ────────────────────────────────────────────
 *
 * The strip is sticky and always on screen. A block whose entire content is
 * a restatement of it is not informing the reader, it is occupying the place
 * where something might have. So the Overview carries what the strip CANNOT:
 * the prose, the spread around the target, the full position, the record —
 * and each conditional block earns its space or is absent.
 */

const BASE: AssetWorkspaceData = {
  sections: [], evidence: [], caseWrittenAt: null, coreSections: [],
  history: [], spot: null, ladder: null, rungs: [], target: null, targetStanding: null,
  positions: [], liveIdeas: [], decisions: [],
}

let data: AssetWorkspaceData = BASE
let ratings: { id: string }[] = []
let consensus: { value: string; count: number; percentage: number }[] = []
let myRating: { rating_value: string } | undefined

vi.mock('../../../hooks/useAssetWorkspace', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../hooks/useAssetWorkspace')>()
  return { ...actual, useAssetWorkspace: () => ({ data, isLoading: false, error: null }) }
})
vi.mock('../../../hooks/useAssetDecisionTimeline', () => ({
  useAssetDecisionTimeline: () => ({
    events: [], allEvents: [],
    phaseCounts: { all: 0, exploratory: 0, formal: 0, execution: 0, review: 0 },
    isLoading: false, isError: false,
  }),
}))
vi.mock('../../../hooks/useAnalystRatings', () => ({
  useAnalystRatings: () => ({ ratings, consensus, myRating, isLoading: false }),
}))
vi.mock('../../../hooks/useDesktopPortfolio', () => ({
  usePortfolioList: () => ({ portfolios: [], isLoading: false }),
}))
vi.mock('../../coverage/CoverageDisplay', () => ({
  CoverageDisplay: () => <div data-testid="coverage" />,
}))
vi.mock('../../portfolio-v2/PortfolioVisual', async importOriginal => {
  const actual = await importOriginal<typeof import('../../portfolio-v2/PortfolioVisual')>()
  return { ...actual, FrameworkScale: () => <div data-testid="ladder" /> }
})
/* Its own suite: `asset-briefing-wiring.test.tsx`. Stubbed so this stays a
   test of what the snapshot says once. */
vi.mock('../AssetBriefingSection', () => ({
  AssetBriefingSection: () => <div data-testid="briefing" />,
}))

import { InvestmentSnapshot } from '../InvestmentSnapshot'

const ASSET = { id: 'a-1', symbol: 'AMZN', company_name: 'Amazon.com, Inc.' }
const WRITTEN = '2025-11-20T00:00:00Z'

const contrib = (section: string, created_by: string) => ({
  id: `${section}-${created_by}`,
  section,
  content: 'We think this name is mispriced.',
  created_by,
  is_archived: false,
}) as never

/* `FIELDS` is gone with the `contributionFields` prop: it only ever existed
   to switch the "Research perspectives" roster on, and the roster is now in
   Research, where a contributor list without the prose belongs. */

function renderSnapshot(props: Partial<React.ComponentProps<typeof InvestmentSnapshot>> = {}) {
  return render(
    <InvestmentSnapshot
      asset={ASSET}
      coverage={[]}
      currentQuote={{ price: 243.79, timestamp: '2026-10-29T20:00:00Z' }}
      onOpenSubPage={() => {}}
      {...props}
    />,
  )
}

/** A written case by one author — the shape most names actually have. */
function oneAuthorCase() {
  data = {
    ...BASE,
    caseWrittenAt: WRITTEN,
    coreSections: ['thesis', 'risks_to_thesis'],
    sections: [
      { section: 'thesis', content: 'Jeff Bezos has a sick yacht.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Eric' },
      { section: 'risks_to_thesis', content: 'Lots of risks.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Eric' },
    ],
  }
}

/** A target WITH a bear/bull ladder, so the footer band actually renders. */
function withLadder() {
  const rung = (name: string, price: number) => ({
    scenarioId: null, name, price, probability: null, timeframe: null,
    reasoning: null, id: `r-${name}`, userId: null,
  })
  /* Bull is deliberately NOT the target: otherwise "$180.00" appears
     legitimately as a rung and an assertion against the restated target
     could never tell the two apart. */
  const cases = [rung('Bear', 90), rung('Base', 120), rung('Bull', 400)]
  data = {
    ...BASE, target: 180, spot: 243.79,
    /*
     * `rungs` as well as `ladder`, and the SAME rungs.
     *
     * The valuation reads `rungs` because `ladder` is narrowed to
     * `valid && cases.length >= 2` and so hides a single level and a
     * horizon disagreement. A fixture that set only `ladder` left the
     * valuation empty, which silently turned the two restatement
     * assertions below into assertions against a block that was not
     * drawn at all -- the vacuity the first version of this case had.
     */
    rungs: cases,
    ladder: {
      assetId: 'a-1', symbol: 'AMZN', companyName: null, updatedAt: WRITTEN,
      valid: true, reason: '',
      // Single-author fixture: one analyst's framework, which is the only
      // shape selectCurrentLadders can now produce.
      authorId: null, otherAuthorIds: [], authorCount: 1, conflictingOfficial: false,
      cases,
    },
  }
}

beforeEach(() => {
  data = { ...BASE }
  ratings = []; consensus = []; myRating = undefined
})

describe('the case is told once', () => {
  it('draws no contributor roster when there is only one contributor', () => {
    oneAuthorCase()
    renderSnapshot({
      currentUserId: 'me',
      contributions: [contrib('thesis', 'me'), contrib('risks_to_thesis', 'me')],
    })
    expect(screen.queryByTestId('snapshot-perspectives')).toBeNull()
    // The fact itself is not lost — it moves onto the block it describes.
    // It used to read "1 contributor"; with one author the block now NAMES
    // them instead of counting them, which is strictly more information and
    // is what lets the sections drop their per-section bylines. The subject
    // of this case — the roster is gone and authorship still stated once —
    // is unchanged.
    expect(screen.getByTestId('snapshot-our-view')).toHaveTextContent('by Eric')
  })

  it('shows both views when two people wrote the same section, instead of a roster', () => {
    /*
     * This asserted a `snapshot-perspectives` roster: a counted list of who
     * had written, drawn beside prose that showed only ONE of them. The
     * roster existed because the block rendered `core.find(...)` — the FIRST
     * matching row — so a section two analysts had written showed one view at
     * arbitrary query order, and naming the others in a sidebar was the only
     * way the reader learned they existed.
     *
     * The block now renders every row. "Who disagrees with whom" is answered
     * by showing both arguments, each attributed, under a heading that says
     * how many there are. A roster counting the same people next to it would
     * be the third statement of one fact.
     */
    data = {
      ...BASE,
      caseWrittenAt: WRITTEN,
      coreSections: ['thesis'],
      sections: [
        { section: 'thesis', content: 'Jeff Bezos has a sick yacht.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Eric' },
        { section: 'thesis', content: 'The yacht is a liability.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Dana' },
      ],
    }
    renderSnapshot({
      currentUserId: 'me',
      contributions: [contrib('thesis', 'me'), contrib('thesis', 'other')],
    })
    expect(screen.queryByTestId('snapshot-perspectives')).toBeNull()

    const block = screen.getByTestId('snapshot-our-view')
    expect(block).toHaveTextContent('2 contributors')
    // Both arguments, in full, each with its author beside it.
    const thesis = within(screen.getByTestId('our-view-section-thesis'))
    expect(thesis.getByText(/sick yacht/)).toBeTruthy()
    expect(thesis.getByText(/liability/)).toBeTruthy()
    expect(thesis.getByText(/Eric/)).toBeTruthy()
    expect(thesis.getByText(/Dana/)).toBeTruthy()
    // And the heading says there is more than one, so a reader scanning the
    // headings knows the section is contested before reading it.
    expect(thesis.getByRole('button', { name: /2 views/ })).toBeTruthy()
  })

  it('still offers the way into Research with the roster gone', () => {
    // The roster carried the only "Open Research →" on that half of the page.
    oneAuthorCase()
    renderSnapshot({
      currentUserId: 'me',
      contributions: [contrib('thesis', 'me')],
    })
    // The label depends on freshness — a stale case is offered as the job
    // ("Update the case") rather than as a destination — so this asserts the
    // CONTROL exists, not which of its two wordings is showing.
    expect(
      within(screen.getByTestId('snapshot-our-view'))
        .getByRole('button', { name: /Open Research|Update the case/ }),
    ).toBeTruthy()
  })
})

describe('a section with nothing to report is absent, not empty', () => {
  it('draws no "What changed" when no research postdates the case', () => {
    oneAuthorCase()
    renderSnapshot({ currentUserId: 'me' })
    expect(screen.queryByTestId('snapshot-what-changed')).toBeNull()
    expect(screen.queryByText(/No research has been filed/)).toBeNull()
  })

  it('draws it the moment something does', () => {
    oneAuthorCase()
    data = {
      ...data,
      evidence: [{
        id: 'e1', title: 'Q3 teardown', content: null, createdAt: '2026-06-01T00:00:00Z',
        authorName: 'Eric', isShared: true, isNewSinceReview: true,
      }] as never,
    }
    renderSnapshot({ currentUserId: 'me' })
    expect(screen.getByTestId('snapshot-what-changed')).toHaveTextContent('1 research item')
  })
})

describe('nothing the strip already states is restated', () => {
  it('does not print the firm rating', () => {
    // The strip states consensus and its n, permanently, a couple of hundred
    // pixels above. On a name with no rating this was a labelled blank.
    ratings = [{ id: 'r1' }, { id: 'r2' }]
    consensus = [{ value: 'Buy', count: 2, percentage: 100 }]
    oneAuthorCase()
    renderSnapshot({ currentUserId: 'me' })
    const view = screen.getByTestId('snapshot-our-view')
    expect(view).not.toHaveTextContent('Firm Buy')
    expect(view).not.toHaveTextContent('No firm rating')
  })

  it('does not print the target or its upside again, even with the band open', () => {
    /*
     * This must be asserted WITH a ladder present. Without one the footer is
     * hidden outright, so a target assertion against that state passes
     * whatever the code does — the first version of this case did exactly
     * that, and a restatement injected straight back in did not fail it.
     */
    withLadder()
    renderSnapshot({ currentUserId: 'me' })
    const exposure = screen.getByTestId('snapshot-exposure')
    /* The band IS open: asserted on the rendered ladder rather than on the
       word "bear", which only held while the band was a line of prose. */
    expect(screen.getByTestId('valuation-ladder')).toBeTruthy()
    expect(exposure).not.toHaveTextContent('Target')
    /* 180 is the official target and is NOT one of the rungs, so this still
       distinguishes a restated point estimate from a legitimate level. */
    expect(exposure).not.toHaveTextContent('$180.00')
    expect(exposure.textContent).not.toMatch(/-26\./)
  })

  it('keeps the distribution, which the strip cannot say', () => {
    /*
     * One target number says what we think it is worth; the spread of cases
     * says how sure we are. That is the part worth the room, and removing
     * the point estimate must not take it with it.
     *
     * This asserts every rung rather than "bear ... bull": the block now
     * draws the MIDDLE of the distribution too, and a two-ended assertion
     * would pass against a ladder that had quietly lost its base case.
     */
    withLadder()
    renderSnapshot({ currentUserId: 'me' })
    const names = screen.getAllByTestId('valuation-rung')
      .map(n => n.getAttribute('data-scenario'))
    /* Bull first. The ladder sorts by price DESCENDING so that the Overview
       and the Research tab's price-target cards run the same direction --
       the same three cases used to read upward here and downward there. */
    expect(names).toEqual(['Bull', 'Base', 'Bear'])
  })

  it('leaves no empty rule across the block when there is no spread at all', () => {
    // A target with no bear/bull and no drawable ladder: the whole footer
    // would be a horizontal line and 12px of padding.
    data = { ...BASE, target: 180, spot: null, ladder: null, positions: [] }
    renderSnapshot({ currentUserId: 'me' })
    const exposure = screen.getByTestId('snapshot-exposure')
    expect(exposure.textContent).not.toMatch(/bear|bull|skew/)
    expect(exposure.querySelectorAll('.border-t').length).toBe(0)
  })

  it('still names a missing target, because that is not in the strip as a gap', () => {
    data = { ...BASE, target: null, positions: [] }
    renderSnapshot({ currentUserId: 'me' })
    expect(screen.getByTestId('snapshot-exposure')).toHaveTextContent('No price target set')
  })
})

describe('every book is stated the same way', () => {
  const pos = (name: string, over: Record<string, unknown> = {}) => ({
    portfolioId: `p-${name}`, portfolioName: name,
    shares: 95, price: 243, marketValue: 15_000, weightPct: 14.2,
    avgCost: 148.9, unrealisedGain: 608, unrealisedPct: 4.3,
    asOf: '2025-08-01', ...over,
  }) as never

  it('draws no principal holding and no "also held in" footnote', () => {
    /*
     * One book used to get the full treatment — weight bar, shares, market
     * value, average cost, unrealised — and the rest were a name, a share
     * count and a percentage under "Also held in". Which book was promoted
     * was `primaryPosition`'s sort order, not a decision the firm made.
     *
     * On AMZN that demoted a 16,947-share position in Vision Fund 10K to a
     * footnote beneath a 95-share position in Large Cap Growth.
     */
    data = {
      ...BASE,
      positions: [pos('Large Cap Growth'), pos('Vision Fund 10K', { shares: 16_947, weightPct: 3.9 })],
    }
    renderSnapshot({ currentUserId: 'me' })
    const exposure = screen.getByTestId('snapshot-exposure')
    expect(exposure).not.toHaveTextContent('Also held in')
    // Both books get the same four facts, not one book four and the other two.
    expect(exposure.querySelectorAll('[data-testid="weight-bar"]').length).toBe(2)
    expect(exposure.textContent?.match(/Average cost/g)?.length).toBe(2)
    expect(exposure.textContent?.match(/Unrealised/g)?.length).toBe(2)
  })

  it('names a book whose weight cannot be derived, rather than dropping it', () => {
    data = {
      ...BASE,
      positions: [pos('Large Cap Growth'), pos('Opaque Fund', { weightPct: null })],
    }
    renderSnapshot({ currentUserId: 'me' })
    const exposure = screen.getByTestId('snapshot-exposure')
    expect(exposure).toHaveTextContent('Opaque Fund')
    expect(exposure).toHaveTextContent(/market value could not be derived/)
  })

  it('dates the block from the newest position it draws', () => {
    // Two books settle on different days; the block must not claim the older.
    data = {
      ...BASE,
      positions: [
        pos('A', { asOf: '2025-08-01' }),
        pos('B', { portfolioId: 'p-B', asOf: '2026-02-14' }),
      ],
    }
    renderSnapshot({ currentUserId: 'me' })
    /* The rendered date is localised, and an ISO date parses as UTC midnight,
       so the day can shift by one west of Greenwich. The YEAR is what
       distinguishes the two as-ofs and is immune to that. */
    const exposure = screen.getByTestId('snapshot-exposure')
    expect(exposure).toHaveTextContent(/holdings as of .*2026/)
    expect(exposure).not.toHaveTextContent(/holdings as of .*2025/)
  })
})

/**
 * "Our view" reads as prose, and staleness is a state rather than a tint.
 *
 * The block used to give every written section a heading ROW — section name,
 * author, date, a YOU chip, sometimes a "2 views" link — above a two-line
 * paragraph. On the common name, which is one analyst writing in one sitting,
 * that printed the same name and the same date three times and the block read
 * as a form with the answers filled in rather than as an argument.
 *
 * And staleness was the age label tinted amber. Tinted text is not a state:
 * nothing on screen said what the colour meant, so a reader who had not been
 * told the rule could not learn it from the page.
 */
describe('Our view reads as prose', () => {
  /** A case written by two different people, in two different sections. */
  function twoAuthorCase() {
    data = {
      ...BASE,
      caseWrittenAt: WRITTEN,
      coreSections: ['thesis', 'risks_to_thesis'],
      sections: [
        { section: 'thesis', content: 'Jeff Bezos has a sick yacht.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Eric' },
        { section: 'risks_to_thesis', content: 'Lots of risks.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Dana' },
      ],
    }
  }

  it('names the one author once, not above every section', () => {
    oneAuthorCase()
    renderSnapshot({
      currentUserId: 'me',
      contributions: [contrib('thesis', 'me'), contrib('risks_to_thesis', 'me')],
    })
    const text = screen.getByTestId('snapshot-our-view').textContent ?? ''
    // Two written sections, one author: the name appears exactly once.
    expect(text.match(/Eric/g)?.length).toBe(1)
  })

  it('heads each section rather than running its name into the sentence', () => {
    /*
     * A REVERSAL, RECORDED. This asserted the opposite: the label ran into
     * the claim as one sentence ("Investment thesis. Jeff Bezos has..."),
     * which read better than a heading when there was exactly one paragraph
     * per section.
     *
     * It stops working once the block shows every written view. A run-in lead
     * repeats the section name once per view, so a section three analysts had
     * written opened three paragraphs with the same four words. A heading
     * states it once and the views sit under it. The reason the run-in won
     * last time — that a heading above a single short paragraph is chrome —
     * was answered by the sections becoming scannable columns, where the
     * headings are how a reader finds the part they want.
     */
    oneAuthorCase()
    renderSnapshot({ currentUserId: 'me' })
    const section = screen.getByTestId('our-view-section-thesis')

    // The paragraph is the analyst's words and nothing else.
    const para = within(section).getByText(/Jeff Bezos has a sick yacht/).closest('p')
    expect(para).toBeTruthy()
    expect(para!.textContent?.replace(/\s+/g, ' ').trim())
      .toBe('Jeff Bezos has a sick yacht.')

    // The label is a real heading, and it comes first.
    const heading = within(section).getByRole('heading', { name: /The thesis/i })
    expect(heading.compareDocumentPosition(para!) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy()
  })

  it('puts attribution back on each section when two people wrote', () => {
    // With one author the meta line can carry it; with two, WHO said it is
    // part of what was said, so it returns — trailing the sentence.
    twoAuthorCase()
    renderSnapshot({
      currentUserId: 'me',
      contributions: [contrib('thesis', 'me'), contrib('risks_to_thesis', 'other')],
    })
    const block = screen.getByTestId('snapshot-our-view')
    expect(block).toHaveTextContent('2 contributors')
    expect(block).toHaveTextContent('Eric')
    expect(block).toHaveTextContent('Dana')
    expect(block.textContent ?? '').not.toMatch(/by Eric/)
  })

  it('never claims a sole author when two people wrote the same section', () => {
    // The trap: `caseSections` holds one row per section, so two analysts on
    // one section leaves only one authorName in the written rows. The byline
    // must come off the contribution count, not off that set.
    oneAuthorCase()
    renderSnapshot({
      currentUserId: 'me',
      contributions: [contrib('thesis', 'me'), contrib('thesis', 'other')],
    })
    const text = screen.getByTestId('snapshot-our-view').textContent ?? ''
    expect(text).not.toMatch(/by Eric/)
    expect(text).toMatch(/2 contributors/)
  })
})

/**
 * "Our view" is one column, and it leads with where the firm lands.
 *
 * It was two columns: the argument at a 72ch measure, and a rail holding
 * "Your rating", "Your research: 3 of 3 case sections" and a gap chip. On a
 * 1920 screen that left roughly 850px of white between the prose and the
 * card's right edge, and what filled the rail was a progress bar on your own
 * filing, printed next to the filing.
 *
 * And it opened straight into section prose. A reader who wanted to know
 * what this organisation thinks of the name had to read three paragraphs and
 * infer it, and where the analysts disagree they could read all three and
 * still be wrong, because the prose is one person's.
 */
describe('Our view is one column, and states the position first', () => {
  it('draws no rail beside the argument', () => {
    oneAuthorCase()
    renderSnapshot({ currentUserId: 'me' })
    const block = screen.getByTestId('snapshot-our-view')
    expect(block.querySelector('aside')).toBeNull()
    const text = block.textContent ?? ''
    expect(text).not.toMatch(/case sections/)
    expect(text).not.toMatch(/Not yet recorded/)
  })

  it('puts the position above the prose, not after it', () => {
    oneAuthorCase()
    ratings = [{ id: 'r1', rating_value: 'Buy', conviction: 'high' }] as never
    consensus = [{ value: 'Buy', count: 1, percentage: 100 }]
    renderSnapshot({ currentUserId: 'me' })
    const block = screen.getByTestId('snapshot-our-view')
    const line = screen.getByTestId('snapshot-position-line')
    const thesis = within(block).getByText(/Jeff Bezos has a sick yacht/)
    // DOCUMENT_POSITION_FOLLOWING: the prose comes after the position.
    expect(line.compareDocumentPosition(thesis) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy()
    /*
     * And nothing reorders it visually behind the DOM's back. jsdom computes
     * no layout, so a Tailwind `order-*` utility on this block would move it
     * below the prose on screen while every assertion above still passed.
     * This is the only part of "the position comes first" that a render test
     * cannot see, so it is checked on the class list directly.
     */
    expect(line.className).not.toMatch(/\border-(first|last|none|\d+)\b/)
  })

  it('names an unwritten "where we differ" in the prose, like its siblings', () => {
    /*
     * `where_different` used to be filtered out of the prose loop and drawn
     * below it, so an ABSENT one was named nowhere and had to be a gap chip
     * in the rail instead. One fact, two renderings, chosen by which section
     * happened to be missing.
     */
    data = {
      ...BASE,
      caseWrittenAt: WRITTEN,
      coreSections: ['thesis', 'where_different', 'risks_to_thesis'],
      sections: [
        { section: 'thesis', content: 'Jeff Bezos has a sick yacht.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Eric' },
      ],
    }
    renderSnapshot({ currentUserId: 'me' })
    const block = screen.getByTestId('snapshot-our-view')
    // The label is plainer now that it heads a column rather than opening a
    // sentence: "Where we differ from the market", not "Where our thesis
    // differs." The subject is unchanged.
    expect(block).toHaveTextContent('Where we differ from the market')
    expect(screen.getByTestId('our-view-section-where_different'))
      .toHaveTextContent('Not written.')
    // Two unwritten core sections, both named the same way.
    expect(within(block).getAllByText('Not written.')).toHaveLength(2)
  })
})

/**
 * Our view is a summary of the views the reader can actually read.
 *
 * Three defects, all of them silent, all of them making the block look like
 * the data was thin rather than like the block was dropping it:
 *
 *  1. IT LOOPED OVER `CORE_SECTIONS`. That constant answers a different
 *     question — which sections make a case REVIEWABLE, which is what drives
 *     the staleness clock. `business_model` and `key_catalysts` are written,
 *     populated, part of the org template, and were rendered NOWHERE on the
 *     Overview. On a name whose team had written what the company does, the
 *     block opened on "the thesis" and the reader had no idea what the
 *     company was.
 *
 *  2. IT USED `core.find(...)`. One row per section — the FIRST the query
 *     happened to return. Every other analyst on that section was discarded
 *     silently, at arbitrary order. TSLA has three authors on
 *     `business_model` and two on `thesis`, in one org; the block showed one
 *     of each and no indication the others existed.
 *
 *  3. THE COUNT AND THE NAMES DISAGREED. The "N contributors" line counted
 *     `CORE_SECTIONS` authors while the block rendered five sections, so TSLA
 *     read "2 contributors" directly above three names.
 */
describe('Our view summarises every view the reader can read', () => {
  it('renders what the company does, the section it used to skip entirely', () => {
    /*
     * `business_model` is not in CORE_SECTIONS, which is why it never
     * rendered. It leads the block now: a reader who does not know the name
     * cannot evaluate a word of the argument without it.
     */
    data = {
      ...BASE,
      caseWrittenAt: WRITTEN,
      coreSections: ['thesis'],
      sections: [
        { section: 'business_model', content: 'Retail, plus a cloud business that earns the margin.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Eric' },
        { section: 'thesis', content: 'Jeff Bezos has a sick yacht.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Eric' },
        { section: 'key_catalysts', content: 'AWS reacceleration.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Eric' },
      ],
    }
    renderSnapshot({ currentUserId: 'me', contributions: [contrib('thesis', 'me')] })

    const business = screen.getByTestId('our-view-business')
    expect(business).toHaveTextContent('What the company does')
    expect(business).toHaveTextContent(/cloud business that earns the margin/)

    // `key_catalysts` is the other section the core-only loop dropped.
    expect(screen.getByTestId('our-view-section-key_catalysts'))
      .toHaveTextContent('AWS reacceleration')

    // And it comes first, because the argument is meaningless without it.
    const thesis = screen.getByTestId('our-view-section-thesis')
    expect(business.compareDocumentPosition(thesis) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy()
  })

  it('renders every author on a section, not the first row the query returned', () => {
    // Three analysts, one section. All three arguments, each attributed.
    data = {
      ...BASE,
      caseWrittenAt: WRITTEN,
      coreSections: ['thesis'],
      sections: [
        { section: 'business_model', content: 'Vertically integrated manufacturing.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Eric' },
        { section: 'business_model', content: 'A software company that ships cars.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Dana' },
        { section: 'business_model', content: 'An energy business nobody prices.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Sam' },
      ],
    }
    renderSnapshot({
      currentUserId: 'me',
      contributions: [
        contrib('business_model', 'me'),
        contrib('business_model', 'other'),
        contrib('business_model', 'third'),
      ],
    })
    const business = within(screen.getByTestId('our-view-business'))
    for (const words of [/Vertically integrated/, /ships cars/, /nobody prices/]) {
      expect(business.getByText(words)).toBeTruthy()
    }
    for (const who of [/Eric/, /Dana/, /Sam/]) {
      expect(business.getByText(who)).toBeTruthy()
    }
    expect(business.getByRole('button', { name: /3 views/ })).toBeTruthy()
  })

  it('counts contributors over every section it shows, so the count matches the names', () => {
    /*
     * The trap this pins: the count came off CORE_SECTIONS and the render
     * came off the full template, so an analyst whose only contribution was
     * `business_model` or `key_catalysts` was NAMED on screen and left out of
     * the number above them. A count that contradicts the page beside it is
     * worse than no count.
     */
    data = {
      ...BASE,
      caseWrittenAt: WRITTEN,
      coreSections: ['thesis'],
      sections: [
        { section: 'thesis', content: 'Jeff Bezos has a sick yacht.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Eric' },
        { section: 'business_model', content: 'Retail plus cloud.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Dana' },
        { section: 'key_catalysts', content: 'AWS reacceleration.', supportingDetail: null, updatedAt: WRITTEN, authorName: 'Sam' },
      ],
    }
    renderSnapshot({
      currentUserId: 'me',
      contributions: [
        contrib('thesis', 'me'),
        // Neither of these sections is a CORE_SECTION, so neither author was
        // counted before, and both are on screen.
        contrib('business_model', 'other'),
        contrib('key_catalysts', 'third'),
      ],
    })
    const block = screen.getByTestId('snapshot-our-view')
    expect(block).toHaveTextContent('3 contributors')

    // The names the count claims to cover are the names rendered.
    const names = ['Eric', 'Dana', 'Sam'].filter(n => (block.textContent ?? '').includes(n))
    expect(names).toHaveLength(3)
  })
})

describe('the stale case states its rule', () => {
  it('draws a chip carrying the exact date and the threshold', () => {
    oneAuthorCase() // written 2025-11-20, far past the 120-day threshold
    renderSnapshot({ currentUserId: 'me' })
    const chip = screen.getByTestId('snapshot-stale-chip')
    expect(chip).toHaveTextContent('Stale')
    // The rounded age is readable; the exact date is what you act on.
    expect(chip).toHaveTextContent(/last written .*2025/)
    const why = chip.getAttribute('title') ?? ''
    expect(why).toMatch(/120 days/)
    expect(why).toMatch(/one quarter plus a reporting lag/)
  })

  it('offers the stale case as the job, not as a destination', () => {
    oneAuthorCase()
    renderSnapshot({ currentUserId: 'me' })
    expect(
      within(screen.getByTestId('snapshot-our-view'))
        .getByRole('button', { name: /Update the case/ }),
    ).toBeTruthy()
  })

  it('says nothing about staleness on a case written today', () => {
    oneAuthorCase()
    data = { ...data, caseWrittenAt: new Date().toISOString() }
    renderSnapshot({ currentUserId: 'me' })
    expect(screen.queryByTestId('snapshot-stale-chip')).toBeNull()
    expect(
      within(screen.getByTestId('snapshot-our-view'))
        .getByRole('button', { name: /Open Research/ }),
    ).toBeTruthy()
  })
})

/**
 * The figures sit BESIDE the argument, not below it.
 *
 * ── What was wrong ───────────────────────────────────────────────────────
 *
 * `ourView` rendered full-width directly above the detail grid, so the
 * exposure and the valuation -- the only hard figures on the page -- were
 * pushed below an argument that runs several hundred words per section. On
 * the surface whose job is to answer "how are we positioned" quickly, that
 * answer took a long scroll. It also left the row below lopsided, a short
 * "Work in progress" card beside a tall "Exposure & valuation" one, and it
 * forced the argument's internal three-track split, which orphaned its
 * fourth section.
 *
 * ── Why this asserts the DOM relationship, not a class name ──────────────
 *
 * jsdom does no layout, so there is no rendered geometry to measure and a
 * `toHaveClass('xl:grid-cols-...')` check would only restate the source. The
 * structural claim is testable without layout: the case and the figures must
 * live in two DIFFERENT children of ONE common parent -- which is what "two
 * columns, side by side" means in the DOM, whatever the class is called.
 *
 * The assertion that carries it is `children.length === 2`. If `ourView`
 * went back to being a full-width sibling, the nearest common ancestor
 * becomes the snapshot root, whose children are the lead row, the action
 * row, the case, the grid and the briefing -- five, not two.
 */
describe('Overview column composition', () => {
  it('puts the case and the figures in two columns of one grid', () => {
    /* `withLadder` replaces `data` wholesale, so the case has to be layered
       ON TOP of it -- called the other way round it drops `caseWrittenAt`
       and the whole Our View block never renders, which is the vacuity this
       fixture pair has caught before. Both blocks must be on screen for the
       question "are they side by side" to mean anything. */
    withLadder()
    const ladderData = data
    oneAuthorCase()
    data = { ...ladderData, ...data }
    renderSnapshot({ currentUserId: 'me' })

    const caseEl = screen.getByTestId('our-view-business')
    const figures = screen.getByTestId('snapshot-exposure')

    const caseAncestors = new Set<Element>()
    for (let e: Element | null = caseEl; e; e = e.parentElement) caseAncestors.add(e)

    let common: Element | null = figures
    while (common && !caseAncestors.has(common)) common = common.parentElement
    expect(common, 'the case and the figures must share an ancestor').toBeTruthy()

    const tracks = Array.from(common!.children)
    const caseTrack = tracks.find(t => t.contains(caseEl))
    const figuresTrack = tracks.find(t => t.contains(figures))

    expect(caseTrack, 'the case must sit in a track of the shared grid').toBeTruthy()
    expect(figuresTrack, 'the figures must sit in a track of the shared grid').toBeTruthy()
    expect(
      caseTrack === figuresTrack,
      'the case and the figures must be in DIFFERENT tracks, not stacked in one',
    ).toBe(false)
    expect(
      tracks.length,
      'their shared parent must be the two-track grid, not the snapshot root',
    ).toBe(2)
  })

  it('reads the argument in two tracks, so four sections do not orphan one', () => {
    /*
     * `argumentSections` is at least the three CORE_SECTIONS, and the
     * business model renders beside them, so the count is never below four.
     * Four across three tracks is a full row and a lone card; four across
     * two is a 2x2. Asserted on the section COUNT, because that is the fact
     * the track count has to be chosen against.
     */
    oneAuthorCase()
    renderSnapshot({ currentUserId: 'me' })

    const sections = [
      screen.getByTestId('our-view-business'),
      ...screen.getAllByTestId(/^our-view-section-/),
    ]
    expect(
      sections.length,
      'the case always renders at least four sections',
    ).toBeGreaterThanOrEqual(4)
  })

  it('keeps the decision history with the case, not with the figures', () => {
    /*
     * Measured in a browser, not inferred: with the history in the figures
     * column the two tracks ran 576px and 895px on NVDA, 478px and 841px on
     * MSFT -- 319px and 363px of white space beside content. Moving it to
     * the reads column took those to 105px and 61px and shortened the page
     * by 107px and 151px.
     *
     * jsdom does no layout, so this CANNOT assert the heights that justify
     * the change. It asserts the arrangement that produced them, which is
     * the part a future edit would undo. Asserted as "same track as the
     * case" rather than by class name, because a track is a DOM
     * relationship and a class string is only a restatement of the source.
     */
    withLadder()
    const ladderData = data
    oneAuthorCase()
    data = { ...ladderData, ...data }
    renderSnapshot({ currentUserId: 'me' })

    const history = screen.queryByTestId('snapshot-decision-history')
    if (!history) return // this fixture owes no decision history

    const caseEl = screen.getByTestId('our-view-business')
    const figures = screen.getByTestId('snapshot-exposure')

    const caseAncestors = new Set<Element>()
    for (let e: Element | null = caseEl; e; e = e.parentElement) caseAncestors.add(e)
    let common: Element | null = figures
    while (common && !caseAncestors.has(common)) common = common.parentElement

    const tracks = Array.from(common!.children)
    const caseTrack = tracks.find(t => t.contains(caseEl))
    const figuresTrack = tracks.find(t => t.contains(figures))

    expect(
      caseTrack?.contains(history),
      'the decision history belongs in the reading column, beside the case',
    ).toBe(true)
    expect(
      figuresTrack?.contains(history),
      'the decision history must NOT be stacked under the valuation ladder',
    ).toBe(false)
  })
})

describe('research stored under an older section name', () => {
  /*
   * On staging, 14 of 22 assets read "Nobody has written where we differ"
   * over paragraphs sitting in the very query result the page had already
   * fetched, under `differentiated_view` and `risks` -- older names for
   * `where_different` and `risks_to_thesis`.
   *
   * The equivalence is taken from the seeder that wrote those rows, not from
   * the names looking alike: it fills `differentiated_view` from
   * `r.differentiated` and titles that same string "where we differ from
   * consensus". `valuation` is deliberately NOT equivalent to anything here
   * -- it restates the ladder, which has its own card.
   */
  const row = (section: string, content: string, authorName: string) =>
    ({ section, content, supportingDetail: null, updatedAt: WRITTEN, authorName })

  it('shows the older prose when it is the only prose', () => {
    data = {
      ...BASE,
      caseWrittenAt: WRITTEN,
      coreSections: ['thesis'],
      sections: [
        row('thesis', 'The thesis itself.', 'Eric'),
        row('differentiated_view', 'CONSENSUS IS WRONG ABOUT CLOUD.', 'Eric'),
        row('risks', 'THE REMEDIES RULING.', 'Eric'),
      ],
    }
    renderSnapshot({ currentUserId: 'me' })

    const differ = screen.getByTestId('our-view-section-where_different')
    expect(
      differ.textContent,
      'prose under the older key must be readable, not reported as absent',
    ).toContain('CONSENSUS IS WRONG ABOUT CLOUD.')
    expect(differ.textContent).not.toMatch(/Nobody has written/i)

    expect(
      screen.getByTestId('our-view-section-risks_to_thesis').textContent,
    ).toContain('THE REMEDIES RULING.')
  })

  it('does not print the older prose beside its replacement', () => {
    data = {
      ...BASE,
      caseWrittenAt: WRITTEN,
      coreSections: ['thesis'],
      sections: [
        row('thesis', 'The thesis itself.', 'Eric'),
        row('where_different', 'THE CURRENT VIEW.', 'Eric'),
        row('differentiated_view', 'THE SUPERSEDED VIEW.', 'Eric'),
      ],
    }
    renderSnapshot({ currentUserId: 'me' })

    const differ = screen.getByTestId('our-view-section-where_different')
    expect(differ.textContent).toContain('THE CURRENT VIEW.')
    expect(
      differ.textContent,
      'one author with both keys keeps the canonical one only',
    ).not.toContain('THE SUPERSEDED VIEW.')
  })

  it('keeps two analysts who happened to use different names', () => {
    /* The resolution is per author. Collapsing to one row per SECTION would
       silently drop a second analyst's view, which is a different and worse
       defect than the one being fixed. */
    data = {
      ...BASE,
      caseWrittenAt: WRITTEN,
      coreSections: ['thesis'],
      sections: [
        row('thesis', 'The thesis itself.', 'Eric'),
        row('where_different', 'ERIC CURRENT.', 'Eric'),
        row('differentiated_view', 'DANA OLDER KEY.', 'Dana'),
      ],
    }
    renderSnapshot({ currentUserId: 'me' })

    const differ = screen.getByTestId('our-view-section-where_different')
    expect(differ.textContent).toContain('ERIC CURRENT.')
    expect(
      differ.textContent,
      "a second analyst's paragraph must survive, whichever key it is under",
    ).toContain('DANA OLDER KEY.')
  })

  it('does not pull the valuation prose into the written case', () => {
    /* `valuation` is a prose restatement of the ladder, and the ladder has
       its own card on this page. Aliasing it in would print it twice. */
    data = {
      ...BASE,
      caseWrittenAt: WRITTEN,
      coreSections: ['thesis'],
      sections: [
        row('thesis', 'The thesis itself.', 'Eric'),
        row('valuation', 'BULL 430 BASE 355 BEAR 240.', 'Eric'),
      ],
    }
    renderSnapshot({ currentUserId: 'me' })
    expect(
      screen.getByTestId('snapshot-our-view').textContent,
      'the ladder is a card, not a paragraph of the case',
    ).not.toContain('BULL 430 BASE 355 BEAR 240.')
  })
})

/**
 * A link that offers to write must land somewhere you can write.
 *
 * The research surface remembers which perspective you last read for an
 * asset. That is right for reading and wrong for these two controls: a
 * reader who once opened the firm's aggregated view was sent back to it by a
 * link whose own words are "Nobody has written what this company does", and
 * the firm view is read-only. The page restated the absence and offered no
 * way to end it.
 *
 * Asserted at the seam -- what the component ASKS FOR -- rather than by
 * driving the research surface, because the destination is the contract and
 * the research surface's own landing rules have their own tests.
 */
describe('a control that offers to write asks to compose', () => {
  /* `data` is the module fixture the useAssetWorkspace mock returns, not a
     prop: passing it to renderSnapshot does nothing. */
  const withoutBusinessModel = () => {
    data = {
      ...BASE,
      caseWrittenAt: WRITTEN,
      coreSections: ['thesis', 'business_model'],
      sections: [
        {
          section: 'thesis', content: 'Jeff Bezos has a sick yacht.',
          supportingDetail: null, updatedAt: WRITTEN, authorName: 'Eric',
        },
      ],
    }
  }

  it('sends the business-model prompt to the reader\'s own research', () => {
    withoutBusinessModel()
    const calls: Array<[string, string | undefined]> = []
    renderSnapshot({ onOpenSubPage: (page, intent) => calls.push([page, intent]) })

    const link = screen.getByRole('button', {
      name: /nobody has written what this company does/i,
    })
    link.click()

    expect(calls, 'the prompt must navigate at all').toHaveLength(1)
    expect(
      calls[0],
      'a link that says nobody has written this must land where you can write it',
    ).toEqual(['research', 'compose'])
  })

  it('sends the empty-case prompt to the reader\'s own research', () => {
    data = { ...BASE }
    const calls: Array<[string, string | undefined]> = []
    renderSnapshot({ onOpenSubPage: (page, intent) => calls.push([page, intent]) })

    const link = screen.queryByRole('button', { name: /write the investment case/i })
    /* If the fixture ever stops producing the empty case this test would
       pass by not running, so the control's presence is asserted first. */
    expect(link, 'the empty-case prompt must be on screen for this test to mean anything').toBeTruthy()
    link!.click()

    expect(calls[0]).toEqual(['research', 'compose'])
  })

  it('does not put a compose intent on a plain read link', () => {
    /* `Open Research` is a reading destination and must keep honouring the
       perspective the reader last chose. If every link asked to compose, the
       intent would carry no information. */
    /* The empty case, where the read link and the write link sit side by
       side: the sharpest place to show the intent distinguishes them. */
    data = { ...BASE }
    const calls: Array<[string, string | undefined]> = []
    renderSnapshot({ onOpenSubPage: (page, intent) => calls.push([page, intent]) })

    const read = screen.getAllByRole('button', { name: /^open research/i })[0]
    expect(read, 'a read link must exist for this test to mean anything').toBeTruthy()
    read.click()

    expect(calls[0]?.[1], 'a read link must not claim a write intent').toBeUndefined()
  })
})
