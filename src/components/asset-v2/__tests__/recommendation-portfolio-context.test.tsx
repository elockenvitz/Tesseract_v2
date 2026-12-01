/**
 * A recommendation's portfolio context, end to end, on the rendered surface.
 *
 * ── The defect these cases exist for ─────────────────────────────────────
 *
 * One card disagreed with itself about which book a trade was for. In a
 * single frame:
 *
 *   headline          "... asking you to answer a add in Concentrated Quality"
 *   subtitle          "raised this today against Global Equity Core"
 *   WAITING ON YOU    "add · Global Equity Core"
 *   AGAINST THE BOOK  "Concentrated Quality carries 14.50% against it."
 *
 * The data was never ambiguous: `decision_requests.portfolio_id` and
 * `trade_queue_items.portfolio_id` both said Global Equity Core for all four
 * requests in the organisation.
 *
 * The chain that produced it, measured rather than guessed:
 *
 *   1. `selectionFor` resolved the book with
 *      `(card as unknown as { books?: ... }).books?.[0]`. `SignalCard` has
 *      never declared `books` and no builder emits it, so this was
 *      `undefined` for EVERY card of EVERY family -- and the `as unknown`
 *      cast is what hid it from the typechecker.
 *   2. `selection.portfolioId` therefore null, so `AssetWorkspace` called
 *      `primaryPosition(positions, null)` -> `positions[0]`. The hook sorts
 *      positions largest-stake-first, so that is systematically the BIGGEST
 *      book, not the relevant one.
 *   3. `EntryOrientation` fell back to that position's name for the headline.
 *   4. `DecisionBand` measured "against the book" against that position's
 *      weight.
 *
 * MSFT is held 94,107 shares in Concentrated Quality against 20,119 in Global
 * Equity Core, so the product answered a Global Equity Core request with
 * Concentrated Quality's numbers -- and a PM reading "4.60% proposed" against
 * "the book carries 14.50%" sees a two-thirds REDUCTION where the record says
 * increase. The card inverted the direction of the trade.
 *
 * ── Why these cases are shaped the way they are ──────────────────────────
 *
 * Every case runs the REAL producer (`buildRecommendationCard`), the real
 * `selectionFor` and the real `entryContextFor`, then asserts the RENDERED
 * text. A test that asserted `context.portfolioId` would have passed against
 * the surface exactly as it was reported broken, because the fixture in the
 * neighbouring suite sets `portfolioId` by hand and so never crossed the dead
 * cast at all.
 *
 * And every case asserts the wrong book is ABSENT as well as the right book
 * present. Asserting only the right name would pass on a surface that printed
 * both.
 */
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { buildRecommendationCard, type RecommendationInput } from '../../../lib/signals/builders/recommendation'
import { selectionFor } from '../../../lib/desktop-ideas/selection'
import { entryContextFor } from '../../../lib/asset-workspace/entry-context'
import type { AttentionEntry } from '../../../hooks/useDesktopAttentionFeed'
import type { AssetPosition, AssetDecisionRow } from '../../../hooks/useAssetWorkspace'
import { EntryOrientation, type OrientationPageFacts } from '../EntryOrientation'
import { DecisionBand } from '../AssetWorkspace'

const DAY = 86_400_000
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString()
const ORG = 'org-demo'

const GEC = { id: 'p-gec', name: 'Global Equity Core' }
const CQ = { id: 'p-cq', name: 'Concentrated Quality' }

/**
 * MSFT as the demo organisation actually holds it, in both books.
 *
 * Ordered largest-stake-first because that is what `useAssetWorkspace` does
 * (`out.positions.sort((a, b) => (b.weightPct ?? 0) - (a.weightPct ?? 0) ...)`).
 * The order is load-bearing for this suite: `positions[0]` is what the old
 * fallback reached for, so a fixture in the other order would hide the bug.
 *
 * The two weights are materially different on purpose -- 14.50% against
 * 4.00% -- so a surface that picks the wrong one cannot produce a number that
 * looks plausible beside the right one.
 */
const POSITIONS: AssetPosition[] = [
  {
    portfolioId: CQ.id, portfolioName: CQ.name, shares: 94_107, price: 385.2,
    marketValue: 36_250_016.4, weightPct: 14.5, avgCost: 385.2,
    unrealisedGain: null, unrealisedPct: null, asOf: '2026-11-30',
  },
  {
    portfolioId: GEC.id, portfolioName: GEC.name, shares: 20_119, price: 385.2,
    marketValue: 7_749_838.8, weightPct: 4.0, avgCost: 385.2,
    unrealisedGain: null, unrealisedPct: null, asOf: '2026-11-30',
  },
]

const REQUEST: RecommendationInput = {
  id: 'tq-msft',
  assetId: 'a-msft',
  symbol: 'MSFT',
  companyName: 'Microsoft Corporation',
  action: 'add',
  proposedWeightPct: 4.6,
  currentWeightPct: 4.0,
  currentWeightAsOf: daysAgo(1),
  rationale: 'Azure re-acceleration is not in the multiple yet.',
  recommendedBy: 'David Mitchell',
  portfolioId: GEC.id,
  portfolioName: GEC.name,
  createdAt: daysAgo(0),
}

/** The entry as `useDesktopAttentionFeed` assembles it for this family. */
function recommendationEntry(over: Partial<RecommendationInput> = {}): AttentionEntry {
  const input = { ...REQUEST, ...over }
  const built = buildRecommendationCard(input)
  if (!built.ok || !built.card) {
    throw new Error(`fixture does not build a card: ${JSON.stringify(built)}`)
  }
  return {
    key: built.card.id,
    card: built.card,
    item: null,
    input: null,
    family: 'recommendation',
    /* The producer input travels as the preview source -- see
       `useDesktopAttentionFeed`, which passes `input as PreviewSource`. */
    source: input as never,
  }
}

/** Exactly what a card press hands the work pane. */
function contextFromPress(entry: AttentionEntry) {
  return entryContextFor({
    selection: selectionFor(entry),
    row: entry.source,
    organizationId: ORG,
  })
}

/**
 * The page facts, with the position in view being the WRONG book.
 *
 * `facts.position` is documented as "the book the reader arrived from, or the
 * largest one", so Concentrated Quality here is not a contrived value -- it is
 * what the facts carry whenever the reader did not arrive from a book, which
 * before the fix was always.
 */
const FACTS: OrientationPageFacts = {
  ladder: [],
  officialTarget: null,
  spot: 492.57,
  spotAsOf: '2026-11-30',
  caseWrittenAt: daysAgo(30),
  position: { portfolioName: CQ.name, weightPct: 14.5, valueUsd: 36_250_016.4 },
  alsoHeldIn: [GEC.name],
  pending: null,
}

const ACTIONS = { ask: () => {} }

function renderOrientation(entry: AttentionEntry) {
  const context = contextFromPress(entry)
  if (!context) throw new Error('no entry context was built')
  render(<EntryOrientation context={context} facts={FACTS} actions={ACTIONS} />)
  return context
}

// ---------------------------------------------------------------------------
// 1. The card carries its book as identity
// ---------------------------------------------------------------------------

/** `CardResult` is a union; narrow it rather than asserting through it. */
function cardOf(input: RecommendationInput) {
  const built = buildRecommendationCard(input)
  if (!built.ok) throw new Error(`fixture does not build a card: ${JSON.stringify(built)}`)
  return built.card
}

describe('the recommendation card', () => {
  it('carries the requesting portfolio as identity, not only as a label', () => {
    /* The id is the part that was missing. A name alone is a presentation
       string, and `selection.ts` documents why a router may not branch on
       one. */
    expect(cardOf(REQUEST).book).toEqual({ id: GEC.id, name: GEC.name })
  })

  it('names the requesting portfolio in its headline, as it always did', () => {
    const card = cardOf(REQUEST)
    expect(card.headline).toContain(GEC.name)
    expect(card.headline).not.toContain(CQ.name)
  })
})

// ---------------------------------------------------------------------------
// 2. The selection and the context resolve that book, through the real chain
// ---------------------------------------------------------------------------

describe('the selection a card press produces', () => {
  it('resolves the requesting portfolio', () => {
    const selection = selectionFor(recommendationEntry())
    expect(selection.portfolioId).toBe(GEC.id)
    expect(selection.portfolioName).toBe(GEC.name)
  })

  it('carries that portfolio into the entry context', () => {
    const context = contextFromPress(recommendationEntry())
    expect(context?.portfolioId).toBe(GEC.id)
    expect(context?.portfolioName).toBe(GEC.name)
  })

  /**
   * The row fallback, which is the second half of "from its actual
   * originating request or row".
   *
   * A card that reaches the boundary without a book still has its producer
   * row, and that row IS the request. Reading it cannot introduce a different
   * book -- which is exactly what distinguishes it from the position
   * fallback that was removed.
   */
  it('falls back to the request row when the card states no book', () => {
    const entry = recommendationEntry()
    const context = entryContextFor({
      selection: { ...selectionFor(entry), portfolioId: null, portfolioName: null },
      row: entry.source,
      organizationId: ORG,
    })
    expect(context?.portfolioId).toBe(GEC.id)
    expect(context?.portfolioName).toBe(GEC.name)
  })

  it('reports no book at all when neither the card nor the row has one', () => {
    const entry = recommendationEntry()
    const context = entryContextFor({
      selection: { ...selectionFor(entry), portfolioId: null, portfolioName: null },
      row: { ...(entry.source as object), portfolioId: null, portfolioName: null } as never,
      organizationId: ORG,
    })
    expect(context?.portfolioId).toBeNull()
    expect(context?.portfolioName).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 3. The rendered decision-preparation band
// ---------------------------------------------------------------------------

describe('the decision preparation band', () => {
  it('names the requesting book, and never the larger book in view', () => {
    renderOrientation(recommendationEntry())

    const band = screen.getByTestId('entry-decision-prep')
    expect(band.textContent).toContain(`answer a add in ${GEC.name}`)
    /* The whole defect, in one assertion: the position in view is
       Concentrated Quality (see FACTS) and it must not appear anywhere. */
    expect(band.textContent).not.toContain(CQ.name)
  })

  it('states which book on the face of the figures', () => {
    renderOrientation(recommendationEntry())
    expect(screen.getByTestId('recommendation-book').textContent).toContain(GEC.name)
    /* And the held weight says which book it is a weight OF, so the two
       numbers a PM compares cannot silently belong to different books. */
    expect(screen.getByTestId('recommendation-held').textContent).toContain(`Held in ${GEC.name}`)
    expect(screen.getByTestId('recommendation-held').textContent).toContain('4.00%')
  })

  /**
   * Missing context is represented as missing.
   *
   * A card with no book and a row with no book is the honest "unavailable"
   * case. Before the fix this was the case that fabricated: it is precisely
   * when nothing was known that the surface reached for the position in view.
   */
  it('says the book is not recorded rather than substituting the one in view', () => {
    const entry = recommendationEntry()
    const context = entryContextFor({
      selection: { ...selectionFor(entry), portfolioId: null, portfolioName: null },
      row: { ...(entry.source as object), portfolioId: null, portfolioName: null } as never,
      organizationId: ORG,
    })
    if (!context) throw new Error('no entry context was built')
    render(<EntryOrientation context={context} facts={FACTS} actions={ACTIONS} />)

    const band = screen.getByTestId('entry-decision-prep')
    expect(screen.getByTestId('recommendation-book').textContent).toContain('Not recorded')
    /* The whole point: nothing reaches for the position in view. */
    expect(band.textContent).not.toContain(CQ.name)
    /* And the title does not claim a book it does not have. */
    expect(band.textContent).not.toContain('answer a add in')
    /* The held weight is labelled without naming a book it cannot name. */
    expect(screen.getByTestId('recommendation-held').textContent).toContain('Held in this book')
    /*
     * `Global Equity Core` DOES still appear once, in the card's own
     * provenance sentence ("raised this today against Global Equity Core").
     * That is the card's recorded words and is correct -- the card knew its
     * book; this case removes it only from the selection and the row to
     * exercise the surface's absent-context path. Asserted explicitly so a
     * future reader does not "tighten" this into a wrong expectation.
     */
    expect(band.textContent).toContain(`against ${GEC.name}`)
  })

  /**
   * An unrecorded baseline weight is not a zero position.
   *
   * `RecommendationEvent` states the contract and the producer preserves it:
   * `baselineWeight` is null wherever the submission snapshot captured no
   * book weight, which is every pending request in the reviewing
   * organisation. "Not held" would be the Decision Inbox conflation again --
   * "we could not say" rendered as "we hold none" -- on the number the PM
   * compares the proposal against.
   */
  it('distinguishes an unrecorded book weight from a zero position', () => {
    renderOrientation(recommendationEntry({ currentWeightPct: null, currentWeightAsOf: null }))

    const held = screen.getByTestId('recommendation-held')
    expect(held.textContent).toContain('Not recorded')
    expect(held.textContent).not.toContain('Not held')
    expect(held.textContent).toContain('the submission snapshot captured no book weight')
  })
})

// ---------------------------------------------------------------------------
// 4. The rendered "against the book" comparison
// ---------------------------------------------------------------------------

/** A pending request on `AssetDecisionRow`, as the hook maps it. */
const PENDING: AssetDecisionRow = {
  id: 'dr-msft',
  status: 'pending',
  action: 'add',
  decidedAt: null,
  portfolioId: GEC.id,
  portfolioName: GEC.name,
  decisionNote: null,
  ideaId: 'tq-msft',
}

function renderBand(over: {
  pending?: Partial<AssetDecisionRow>
  positions?: AssetPosition[]
} = {}) {
  const decisions = [{ ...PENDING, ...over.pending }]
  render(
    <DecisionBand
      data={{
        decisions,
        liveIdeas: [],
        target: 520,
        spot: 492.57,
        ladder: null,
        positions: over.positions ?? POSITIONS,
      }}
      symbol="MSFT"
      onOpenDecisions={() => {}}
    />,
  )
  return screen.getByTestId('against-book')
}

describe('"against the book"', () => {
  it('measures the requesting book, not the largest book in view', () => {
    const el = renderBand()
    expect(el.textContent).toContain(`${GEC.name} carries 4.00% against it.`)
    expect(el.textContent).not.toContain('14.50')
    expect(el.textContent).not.toContain(CQ.name)
  })

  it('says not held in THAT book when the requesting book holds none', () => {
    /* Concentrated Quality holds it; Global Equity Core does not. The old
       code would have reported Concentrated Quality's 14.50% for a request
       against a book with no position at all. */
    const el = renderBand({ positions: [POSITIONS[0]] })
    expect(el.textContent).toContain(`Not held in ${GEC.name}.`)
    expect(el.textContent).not.toContain('14.50')
    expect(el.textContent).not.toContain(CQ.name)
  })

  it('claims no comparison when the request records no book', () => {
    const el = renderBand({ pending: { portfolioId: null, portfolioName: null } })
    expect(el.textContent).toContain('does not record which book it is for')
    expect(el.textContent).not.toContain('14.50')
    expect(el.textContent).not.toContain(CQ.name)
  })

  it('names the requesting book in the heading as well', () => {
    renderBand()
    expect(screen.getByTestId('decision-band').textContent).toContain(`add · ${GEC.name}`)
  })
})
