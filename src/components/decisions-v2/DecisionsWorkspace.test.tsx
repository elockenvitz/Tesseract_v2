/**
 * Focused test for the Decisions workspace.
 *
 * The data hook is mocked. What this file is for is the surface's own
 * decisions: that it opens as memory rather than as a queue, that a
 * system-written note is never presented as reasoning, that historical and
 * current facts stay apart, that price after a decision carries no verdict, and
 * that every route out reuses a seam another stage already owns.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'
import type { DecisionRecord } from '../../lib/desktop-decisions'
import { NO_OUTCOME_FACTS, type OutcomeFacts } from '../../lib/desktop-decisions/classes'
import type { BatchPnl } from '../../lib/outcomes/batch-groups'
import { subscribeToOpenIdea } from '../../lib/desktop-ideas/navigate'
import { OPEN_IDEA_EVENTS } from '../../lib/navigation/open-idea'

const DAY = 86_400_000

/**
 * ONE clock reading for the whole file.
 *
 * ── The race this closes ─────────────────────────────────────────────────
 *
 * Fixtures here build a closes series from `NOW` and then, on a LATER
 * statement, build the execution's `completedAt` from `NOW` again.
 * `anchoredWindow` selects the window with
 *
 *     history.findIndex(p => Date.parse(p.date) >= anchor)
 *
 * so if the clock advanced by even ONE MILLISECOND between those two
 * statements, the anchor lands just after the close it was meant to select,
 * that close is skipped, and the window starts one row late.
 *
 * Measured, with no React and no test runner involved -- the same four
 * closes (1000, 1100, 1150, 1200) and an anchor two days back:
 *
 *     clock does not tick between the statements : 9.09%
 *     clock ticks 1ms between the statements     : 4.35%
 *     clock ticks 50ms                           : 4.35%
 *
 * +9.09% is what "keeps the closes-derived percentage when only the P&L is
 * fabricated" asserts. +4.35% is what CI returned on 2026-12-01. It passed
 * on this machine every time because Windows' `NOW` has roughly 15ms
 * granularity, so two adjacent statements usually read the SAME millisecond;
 * CI's finer timer and heavier load make it tick.
 *
 * So this was never a date-rollover or a timezone problem, and not one test's
 * problem either: every fixture in this file that pairs a closes series with
 * an anchor is exposed to it. Freezing the reading makes the whole file
 * internally consistent, and it is the only change here -- no assertion,
 * threshold or subject is touched.
 *
 * `NOW` and not `vi.setSystemTime`: fake timers would also freeze the timers
 * this suite's debounce and subscription tests rely on.
 */
const NOW = Date.now()
const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString()

const decision = (over: Partial<DecisionRecord> = {}): DecisionRecord => ({
  id: 'dr-1', ideaId: 'tq-1',
  portfolioId: 'p1', portfolioName: 'Vision Fund 10K',
  assetId: 'a-orcl', symbol: 'ORCL', companyName: 'Oracle',
  status: 'accepted', action: 'buy',
  decidedBy: 'u1', decidedByName: 'Eric Lockenvitz', decidedAt: daysAgo(160),
  requestedByName: 'Seb Barbero', requestedAt: daysAgo(170),
  decisionNote: null, contextNote: null,
  sizingWeight: 2, sizingShares: null, baselineWeight: null,
  deferredUntil: null, execution: null,
  // Unbatched by default: a trade committed on its own is the ordinary case,
  // and the grouping must fall back to per-trade behaviour for it.
  batch: null,
  ...over,
})

const priceSeries = (days: number, rising: boolean) =>
  Array.from({ length: days }, (_, i) => ({
    date: new Date(NOW - (days - i) * DAY).toISOString().slice(0, 10),
    close: rising ? 100 + i * 0.3 : 200 - i * 0.3,
  }))

let decisions: DecisionRecord[] = []
/** What Outcomes knows, keyed by the decision's idea id. */
let outcomeFacts: Record<string, OutcomeFacts> = {}
let batchPnls: Record<string, BatchPnl> = {}
/** Whether the pilot has ended, for the seeded-record rule. */
const pilot = vi.hoisted(() => ({ graduated: false }))
let detail: any = {}
let scanError: Error | null = null
const detailRequestedFor: string[] = []

vi.mock('../../hooks/useDesktopDecisions', async importOriginal => {
  const actual = await importOriginal<typeof import('../../hooks/useDesktopDecisions')>()
  return {
    ...actual,
    useDecisionScan: () => ({ decisions, isLoading: false, error: scanError }),
    /*
     * What Outcomes knows, supplied per test.
     *
     * The real hook reads the shared `outcomes_payload`; this suite is about
     * which act is on screen and how it is classified, so the facts are given
     * rather than fetched. Default: nothing known, which is the honest state
     * for a decision Outcomes has no row for.
     */
    useDecisionOutcomeFacts: () => ({
      factsFor: (d: DecisionRecord) => outcomeFacts[d.ideaId ?? ''] ?? NO_OUTCOME_FACTS,
      pnlForBatch: (id: string | null | undefined) => (id ? batchPnls[id] ?? null : null),
      isLoading: false,
    }),
    useDecisionDetail: (d: DecisionRecord | null) => {
      if (d) detailRequestedFor.push(d.id)
      return { detail: d ? detail : undefined, isLoading: false }
    },
  }
})

const openEngagement = vi.fn()
/*
 * Graduation, off by default.
 *
 * The lens asks the pilot whether it has ended, to decide whether a seeded
 * request is still work (lib/pilot/seed-visibility). That rule has its own
 * cases below; everywhere else this suite is about genuine records.
 */
/*
 * The tile's price column reads `price_history_cache` through a real
 * `useQuery`, and this suite renders without a `QueryClientProvider` on
 * purpose -- it mocks its data hooks instead. Left unmocked, every test in
 * this file dies on "No QueryClient set" inside `PriceColumn`.
 *
 * Per test, because the closes are no longer only the chart's business: the
 * tile's headline percentage is measured from them too, and whether a record
 * earns the hero slot depends on whether there is a move to draw. A test
 * about sizing has to be able to say "this name has no stored closes".
 *
 * `A_YEAR_RISING` is the default -- dated closes reaching back a year, so the
 * reaches-the-anchor guard is satisfied and a real series renders.
 */
const A_YEAR_RISING = Array.from({ length: 300 }, (_, i) => ({
  date: new Date(NOW - (299 - i) * 86_400_000),
  value: 100 + i * 0.08,
}))
let tileCloses: { date: Date; value: number }[] = A_YEAR_RISING

vi.mock('../../hooks/useDecisionTileCloses', () => ({
  useDecisionTileCloses: () => ({ data: tileCloses, isLoading: false }),
}))

vi.mock('../../hooks/usePilotProgress', () => ({
  usePilotProgress: () => ({ hasGraduated: pilot.graduated, cachedHasGraduated: false }),
}))

vi.mock('../../lib/engagement', async importOriginal => {
  const actual = await importOriginal<typeof import('../../lib/engagement')>()
  return {
    ...actual,
    askAI: (t: any) => openEngagement('ai', t),
    discuss: (t: any) => openEngagement('discuss', t),
  }
})

/** What the lens asked the deck to expand. The seam itself is real. */
const opened: any[] = []
vi.mock('../../lib/dashboard/focus', async importOriginal => {
  const actual = await importOriginal<typeof import('../../lib/dashboard/focus')>()
  return { ...actual, openDashboardFocus: (r: any) => { opened.push(r); return true } }
})

import { DecisionsWorkspace } from './DecisionsWorkspace'

/**
 * Every explicit type size set inside a rendered region, root included.
 *
 * Walks `*` and reads `class` off each node rather than asking the selector
 * engine for `[class*="text-["]`, which matched nothing under jsdom and made
 * the two rank assertions below pass while the defect they describe was
 * sitting in the tree. The pattern takes a fractional size too, so a 10.5px
 * caption cannot slip under a floor written as 11.
 */
function sizesWithin(root: Element): number[] {
  return [root, ...root.querySelectorAll('*')].flatMap(el =>
    [...String(el.getAttribute('class') ?? '').matchAll(/text-\[([\d.]+)px\]/g)]
      .map(m => Number(m[1])),
  )
}

const tabEvents: CustomEvent[] = []
const typedEvents: CustomEvent[] = []
const onTab = (e: Event) => tabEvents.push(e as CustomEvent)
const onTyped = (e: Event) => typedEvents.push(e as CustomEvent)

beforeEach(() => {
  decisions = []
  outcomeFacts = {}
  batchPnls = {}
  tileCloses = A_YEAR_RISING
  pilot.graduated = false
  detail = {}
  scanError = null
  detailRequestedFor.length = 0
  opened.length = 0
  tabEvents.length = 0
  typedEvents.length = 0
  openEngagement.mockClear()
  window.addEventListener('decision-engine-action', onTab)
  window.addEventListener('tesseract:open-research', onTyped)
  window.addEventListener('tesseract:open-idea', onTyped)
})
afterEach(() => {
  window.removeEventListener('decision-engine-action', onTab)
  window.removeEventListener('tesseract:open-research', onTyped)
  window.removeEventListener('tesseract:open-idea', onTyped)
})

const metric = (label: string) =>
  screen.getAllByTestId('decision-metric').find(m => m.textContent?.includes(label))

/* ------------------------------------------------------------ entry state */

/*
 * ── This suite was written for a record, and the lens is now a queue ──────
 *
 * It carried the rule "it opens as memory, not as a queue", written after a
 * stage where every card shouted the same call to action. The reader has
 * since asked for the opposite in plain terms: "I should not see decisions I
 * have made, I should see decisions I need to make or decisions I have made
 * that need rationales."
 *
 * The old note diagnosed the wrong cause. What made the surface feel like an
 * inbox was not that it held work -- it was that every card demanded the SAME
 * work regardless of what it needed. Two genuinely different jobs, each with
 * its own card and its own visual, is not that.
 *
 * What survives untouched: entry still lands in the index rather than inside
 * a record, nothing auto-opens, and the detail pane still resolves ANY record
 * including the settled ones the index no longer lists.
 */
describe('it opens as a queue of work, never auto-opening one', () => {
  /*
   * All three are accepted with no written reason, so all three are work of
   * the `explain` kind and all three are listed. Longest-waiting first, so
   * the OLDEST leads -- the opposite end from the record's newest-first.
   */
  const three = () => {
    decisions = [
      decision({ id: 'newest', symbol: 'AAA', decidedAt: daysAgo(5) }),
      decision({ id: 'middle', symbol: 'BBB', decidedAt: daysAgo(50) }),
      decision({ id: 'oldest', symbol: 'CCC', decidedAt: daysAgo(500) }),
    ]
  }

  it('lands in the record, not inside one of them', () => {
    three()
    render(<DecisionsWorkspace />)
    expect(screen.getByTestId('decisions-lens')).toBeInTheDocument()
    expect(screen.queryByTestId('decision-detail')).not.toBeInTheDocument()
    expect(screen.getAllByTestId('decision-tile')).toHaveLength(3)
    // Opening the newest on arrival is the queue reading again, quieter.
    expect(detailRequestedFor).toHaveLength(0)
  })

  it('asks the deck to expand the record that was clicked', async () => {
    const user = userEvent.setup()
    three()
    render(<DecisionsWorkspace />)
    // Longest waiting first, so the first tile is the oldest unexplained
    // record -- ordering, not opening.
    await user.click(screen.getAllByTestId('decision-tile')[0])

    const req = opened[opened.length - 1]!
    expect(req.target.objectId).toBe('oldest')
    expect(req.target.originLens).toBe('decisions')
    expect(req.backLabel).toBe('Decisions')
    // The whole record travels, in date order; the deck windows it around
    // whatever is expanded, so nothing is permanently dropped.
    // The rail carries the queue in the queue's order, not the chronology's.
    expect(req.rail.map((c: any) => c.id)).toEqual(['oldest', 'middle', 'newest'])
  })

  it('gives the chosen record the whole canvas', () => {
    three()
    render(<DecisionsWorkspace focusObjectId="newest" />)
    expect(screen.getByTestId('decision-detail')).toBeInTheDocument()
    expect(screen.queryAllByTestId('decision-tile')).toHaveLength(0)
    expect(detailRequestedFor).toEqual(['newest'])
  })

  it('has no standalone card grid and no repeated revisit button', () => {
    three()
    render(<DecisionsWorkspace />)
    expect(screen.queryAllByTestId('decision-card')).toHaveLength(0)
    // Selection is the revisit; a CTA per row is what read as an inbox.
    expect(screen.queryByRole('button', { name: /Revisit this decision/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'All decisions' })).not.toBeInTheDocument()
  })

  it('orders by what has waited longest, not by what happened last', () => {
    three()
    render(<DecisionsWorkspace />)
    const rows = screen.getAllByTestId('decision-tile')
    expect(rows.map(r => within(r).getAllByText(/^[A-Z]{3}$/)[0].textContent))
      // CCC waited longest, so CCC leads.
      .toEqual(['CCC', 'BBB', 'AAA'])
  })

  it('distinguishes a read failure from an empty history', () => {
    scanError = new Error('relation lookup failed')
    render(<DecisionsWorkspace />)
    expect(screen.getByText(/could not be loaded/)).toBeInTheDocument()
    expect(screen.queryByText(/No decisions on record yet/)).not.toBeInTheDocument()
  })

  it('says nothing is recorded when nothing is', () => {
    render(<DecisionsWorkspace />)
    expect(screen.getByText(/No decisions on record yet/)).toBeInTheDocument()
  })
})

/*
 * ── Small tiles get an object of their own ───────────────────────────────
 *
 * Below `large` this lens's visual ladder ended in `null`, so a committed
 * decision with no gaps in its record, no intervals to draw and no sizing
 * question -- which is most of them -- rendered as text over text. A run of
 * those is what reads as "no variety among the smaller cards", and the
 * repetition was real: the tiles differed only in their words, and the
 * generated summary sentence that filled the space had the same shape on
 * every card.
 */
describe('the smaller tiles draw a price, not another paragraph', () => {
  const small = (over: Partial<DecisionRecord> = {}) => decision({
    symbol: 'MSFT', status: 'accepted', decidedAt: daysAgo(20),
    decisionNote: 'Added on the cloud reacceleration.',
    execution: { id: 'at-1', status: 'complete', completedAt: daysAgo(20), executedByName: 'Eric' },
    ...over,
  })

  /** Four records, so the newest takes hero/large and the rest fall below. */
  const gallery = () => {
    decisions = [0, 1, 2, 3, 4].map(i => small({
      id: `d${i}`, ideaId: `tq-${i}`, symbol: ['MSFT', 'AAPL', 'NVDA', 'AMZN', 'META'][i],
      decidedAt: daysAgo(10 + i * 5),
      execution: { id: `at-${i}`, status: 'complete', completedAt: daysAgo(10 + i * 5), executedByName: 'Eric' },
    }))
  }

  it('gives every tile below the lead a visual', () => {
    gallery()
    render(<DecisionsWorkspace />)
    const tiles = screen.getAllByTestId('decision-tile')
    const smallOnes = tiles.filter(t => {
      const s = t.getAttribute('data-size')
      return s === 'medium' || s === 'compact'
    })
    expect(smallOnes.length).toBeGreaterThan(0)
    for (const t of smallOnes) {
      /*
        ── `tile-sparkline` -> `price-since-fill`, and that IS the subject ──

        This asserted the small cards drew a sparkline, which was the right
        assertion when the alternative was drawing nothing at all. It became
        the wrong one once the sparkline was recognised as a second, lesser
        price chart: no price axis, no horizon chips, no anchor marker, the
        caption above the line rather than beside the percentage, an 11px
        readout instead of 18px, and a stroke that scaled with the SVG so the
        line changed weight along its own path. Four lenses drew
        `TilePriceChart` and this one drew that, one tab away.

        So the test keeps its name -- every tile below the lead has a visual
        -- and now names the visual the rest of the product uses. The
        carousel wraps it, hence the panel assertion beside it.
      */
      expect(within(t).getByTestId('price-since-fill')).toBeInTheDocument()
      expect(within(t).getByTestId('decision-visuals')).toHaveAttribute('data-panel', 'price')
      /* And it is no longer the sparkline anywhere in this lens. */
      expect(within(t).queryByTestId('tile-sparkline')).not.toBeInTheDocument()
    }
  })

  it('stops printing a sentence that restates the tile', () => {
    // `summaryOf` produced "Eric accepted a trim in MSFT at 2.0%" directly
    // under the eyebrow, ticker, stance and figures already carrying all four.
    decisions = [small({ decisionNote: null, contextNote: null })]
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    expect(tile.textContent).not.toMatch(/accepted a .* in MSFT/i)
  })

  it('draws nothing where the name has no stored closes', () => {
    // COIN, CLOV, CROX, GH, LRCX, PARA and TGT hold zero rows today. An
    // invented line would be worse than an absent one.
    tileCloses = []
    gallery()
    render(<DecisionsWorkspace />)
    expect(screen.queryAllByTestId('tile-sparkline')).toHaveLength(0)
  })

  it('does not claim a since-the-fill window it does not have', () => {
    // Closes that start well after the fill: there is a line worth drawing,
    // but it is not a move since the fill, and the caption must not say so.
    tileCloses = [
      { date: new Date(NOW - 2 * DAY), value: 100 },
      { date: new Date(NOW - 1 * DAY), value: 110 },
    ]
    gallery()
    render(<DecisionsWorkspace />)
    /* Same rewrite as the sibling test above: the subject is the refused
       since-claim, not which of two charts refuses it. `TilePriceChart`
       carries the same `data-reaches` contract and says "Price chart"
       instead of naming a window it does not have. */
    for (const s of screen.getAllByTestId('price-since-fill')) {
      expect(s).toHaveAttribute('data-reaches', 'false')
      expect(s).toHaveTextContent(/price chart/i)
      expect(s.textContent).not.toMatch(/since the fill/i)
    }
  })

  it('offers the record’s own object as a page rather than instead of the price', () => {
    /*
     * The defect this carousel exists for. Every visual on a decision card
     * was a rung of one `?:` chain, so a record that owed a reason AND had a
     * drawable series showed the gaps and the price was unreachable without
     * opening the record -- and which one you got was invisible from the
     * outside, so it read as charts coming and going by name.
     *
     * Measured on the live field of 26 cards before this: 11 drew record
     * gaps, 8 drew a sparkline, 7 drew nothing, 0 drew the shared chart and
     * 0 offered a second visual.
     */
    gallery()
    // A record with no written reason owes one, which is what puts the gaps
    // drawing on the card; the closes are still there to be paged to.
    decisions = decisions.map(d => ({ ...d, decisionNote: null, contextNote: null }))
    render(<DecisionsWorkspace />)
    const small = screen.getAllByTestId('decision-tile')
      .filter(t => ['medium', 'compact'].includes(t.getAttribute('data-size') ?? ''))
    expect(small.length).toBeGreaterThan(0)
    for (const t of small) {
      const car = within(t).getByTestId('decision-visuals')
      // Both pages exist, and the record's obligation still leads.
      expect(Number(car.getAttribute('data-panels'))).toBeGreaterThanOrEqual(2)
      expect(car).toHaveAttribute('data-panel', 'gaps')
      // And the gesture is the shared one, named per page.
      const tabs = within(t).getAllByTestId('visual-pager-tab')
        .map(b => b.getAttribute('data-archetype'))
      expect(tabs).toContain('price')
    }
  })

  it('does not relayout the card when a page is turned', async () => {
    /*
     * A read must not move the field under the reader's cursor. The Ideas
     * grid measured the cost of getting this wrong -- paging grew the card
     * by 39px on four of its carousels -- so the box is floored to the
     * tallest page and the page itself is taken out of flow.
     *
     * jsdom reports no geometry, so this asserts the MECHANISM: the floor is
     * on the box and the page is absolutely positioned inside it. A height
     * assertion here would pass on a 0x0 element and observe nothing.
     */
    gallery()
    decisions = decisions.map(d => ({ ...d, decisionNote: null, contextNote: null }))
    render(<DecisionsWorkspace />)
    /* A small tile, because the hero's right column already leads with the
       price and there would be no page change to observe. */
    const tile = screen.getAllByTestId('decision-tile')
      .filter(t => ['medium', 'compact'].includes(t.getAttribute('data-size') ?? ''))[0]
    const car = within(tile).getByTestId('decision-visuals')
    expect(car.style.minHeight).toMatch(/^\d+px$/)
    expect(Number.parseInt(car.style.minHeight, 10)).toBeGreaterThan(60)
    expect(car.firstElementChild).toHaveClass('absolute', 'inset-0')

    // Turning the page swaps which object is mounted, and nothing else.
    const before = car.getAttribute('data-panel')
    expect(before).toBe('gaps')
    const priceTab = within(tile).getAllByTestId('visual-pager-tab')
      .find(b => b.getAttribute('data-archetype') === 'price')!
    await userEvent.setup().click(priceTab)
    const after = within(tile).getByTestId('decision-visuals')
    expect(after.getAttribute('data-panel')).toBe('price')
    expect(after.style.minHeight).toBe(car.style.minHeight)
  })
})

/*
 * ── The reader picks the horizon ─────────────────────────────────────────
 *
 * The chart had exactly one window -- since the fill, or the whole stored
 * history captioned "Price over available history". That caption was the only
 * thing the reader could do about it, and it reads as an apology for a missing
 * control rather than as a choice, because it was one.
 *
 * The ladder is shared with the mobile price chart through
 * `lib/market-data/price-ranges`, so a chip labelled 3M selects the same 91
 * days in both places.
 */
describe('the price chart offers horizons', () => {
  const filled = (over: Partial<DecisionRecord> = {}) => decision({
    id: 'h1', ideaId: 'tq-h1', symbol: 'LLY', status: 'accepted',
    decidedAt: daysAgo(40), decisionNote: 'Sized into the franchise.',
    execution: {
      id: 'at-1', status: 'complete', completedAt: daysAgo(40), executedByName: 'Eric',
      targetWeight: 6.0, deltaWeight: 0.5, notional: 100000,
    },
    ...over,
  })

  it('defaults to the window since the fill, and offers the ladder', () => {
    decisions = [filled()]
    render(<DecisionsWorkspace />)
    const ranges = screen.getByTestId('price-ranges')
    expect(ranges).toHaveAttribute('data-range', 'since')
    expect(within(ranges).getByRole('button', { name: 'Since fill' })).toBeInTheDocument()
    // The shared ladder, not a second list declared here. The fixture holds
    // 300 closes -- a 299-day span -- so 1Y is correctly absent: see the
    // case below about never offering a window the history cannot fill.
    for (const key of ['5D', '1M', '3M', '6M', 'ALL']) {
      expect(within(ranges).getByRole('button', { name: key })).toBeInTheDocument()
    }
    expect(within(ranges).queryByRole('button', { name: '1Y' })).toBeNull()
  })

  it('changes the window and the caption when a horizon is picked', async () => {
    const user = userEvent.setup()
    decisions = [filled()]
    render(<DecisionsWorkspace />)
    await user.click(within(screen.getByTestId('price-ranges')).getByRole('button', { name: '3M' }))
    expect(screen.getByTestId('price-ranges')).toHaveAttribute('data-range', '3M')
    expect(screen.getByTestId('price-since-fill')).toHaveTextContent(/Price, last 3M/i)
  })

  it('does not open the record when a horizon is pressed', async () => {
    const user = userEvent.setup()
    decisions = [filled()]
    render(<DecisionsWorkspace />)
    await user.click(within(screen.getByTestId('price-ranges')).getByRole('button', { name: '6M' }))
    // The shell treats an unhandled click as "open this", so a control inside
    // it has to declare itself one.
    expect(detailRequestedFor).toHaveLength(0)
  })

  it('never offers a window the stored history cannot fill', () => {
    // Ninety days held: 1Y, 5Y and ALL would draw three identical lines, which
    // reads as a broken control rather than as a short history.
    tileCloses = Array.from({ length: 90 }, (_, i) => ({
      date: new Date(NOW - (89 - i) * DAY),
      value: 400 + i,
    }))
    decisions = [filled()]
    render(<DecisionsWorkspace />)
    const ranges = screen.getByTestId('price-ranges')
    expect(within(ranges).queryByRole('button', { name: '1Y' })).toBeNull()
    expect(within(ranges).queryByRole('button', { name: '5Y' })).toBeNull()
    // Everything held is always a meaningful choice, whatever its length.
    expect(within(ranges).getByRole('button', { name: 'ALL' })).toBeInTheDocument()
  })

  /* No `Since fill` chip where the closes cannot span the fill: a control
     that selects a window the data does not have is worse than its absence. */
  it('offers no since-the-fill chip where there is no such window', () => {
    tileCloses = [
      { date: new Date(NOW - 1 * DAY), value: 1150 },
      { date: new Date(NOW), value: 1152.44 },
    ]
    decisions = [filled({
      decidedAt: new Date().toISOString(),
      execution: {
        id: 'at-1', status: 'complete', completedAt: new Date().toISOString(),
        executedByName: 'Eric', targetWeight: 6.0, deltaWeight: 0.5, notional: 100000,
      },
    })]
    render(<DecisionsWorkspace />)
    const ranges = screen.getByTestId('price-ranges')
    expect(within(ranges).queryByRole('button', { name: 'Since fill' })).toBeNull()
    // It falls back to everything held, and says so in the caption.
    expect(ranges).toHaveAttribute('data-range', 'ALL')
  })
})

/*
 * ── Why there is no move, said in the reader's terms ─────────────────────
 *
 * The chart used to explain itself with "Stored closes do not cover the
 * Filled, so this is not a since-Filled move" -- unreadable, and in the
 * COMMON case untrue. Two opposite situations land on that branch:
 *
 *   - the trade filled today, so there are not yet two closes after it. The
 *     closes cover the fill perfectly well.
 *   - the cached history genuinely begins after the fill.
 *
 * Telling a PM we lack prices covering a trade that filled this morning is
 * wrong in a way they can check, which is the fastest way to lose them.
 */
describe('the chart explains a missing move without jargon', () => {
  const filled = (at: string) => decision({
    id: 'p1', ideaId: 'tq-p1', symbol: 'LLY', status: 'accepted',
    decidedAt: at, decisionNote: 'Sized into the obesity franchise.',
    execution: { id: 'at-1', status: 'complete', completedAt: at, executedByName: 'Eric' },
  })

  /*
   * The chart no longer explains its window in prose at all.
   *
   * The paragraph said, most often, "this filled on Sep 16, so there is no
   * price move to show yet. The line is the last 395 days." -- a recent fill
   * and a year-long line named in the same breath, which is the opposite of
   * clarifying. The day count beside the caption said "395d" about the same
   * fill and invited the same wrong conclusion.
   *
   * Both went, because the tile now ANSWERS the question instead of
   * apologising for it: the headline measures from the close on the fill day
   * where no window exists, and the chip row lets the reader pick any other
   * horizon. What the window is, the chips say; where it starts and ends, the
   * date axis says.
   */
  it('explains the window with controls and an axis, not a paragraph', () => {
    tileCloses = [
      { date: new Date(NOW - 2 * DAY), value: 1140 },
      { date: new Date(NOW - 1 * DAY), value: 1150 },
      { date: new Date(NOW), value: 1152.44 },
    ]
    decisions = [filled(new Date().toISOString())]
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')

    expect(screen.queryByTestId('price-absence-reason')).toBeNull()
    expect(tile.textContent).not.toMatch(/no price move to show yet/i)
    // The day count that said "395d" about a fill from two days ago.
    expect(tile.textContent).not.toMatch(/\d+d of history/i)
    expect(tile.textContent).not.toMatch(/\d+d since the/i)

    // The controls and the axis carry it instead.
    expect(screen.getByTestId('price-ranges')).toBeInTheDocument()
    expect(screen.getByTestId('price-axes')).toBeInTheDocument()
  })

  /*
   * ── A fill on the newest close still has a percentage ────────────────────
   *
   * A trade filled ON the latest close has one close at or after its fill, so
   * there is no window -- and the tile used to show nothing, which reads as
   * broken rather than as new. But a percentage needs two PRICES, not two
   * chart points, and there are two: the close the day it filled, and the
   * newest close. Where they are the same row the answer is 0.00%, which is
   * the truth and worth saying. "Nothing here" is not the same statement as
   * "it has not moved".
   */
  it('says it has not moved, rather than saying nothing', () => {
    /*
     * The live LLY shape: filled ON the newest close we hold, so exactly one
     * close sits at or after the fill and there is no window. The fill-day
     * close and the newest close are then the SAME row, so the honest answer
     * is 0.00% -- and saying it is not the same as leaving the slot empty.
     */
    tileCloses = [
      { date: new Date(NOW - 1 * DAY), value: 1150 },
      { date: new Date(NOW), value: 1152.44 },
    ]
    decisions = [filled(new Date().toISOString())]
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    expect(within(tile).getByTestId('decision-lead-move')).toHaveTextContent('0.00%')
    // And it says which price it measured from, because a 0.00% measured
    // from somewhere the reader did not expect is worse than a caption.
    expect(within(tile).getByTestId('decision-move-proxy'))
      .toHaveTextContent(/close on the fill day/i)
  })

  it('prefers the closes window, with no proxy caption, where one exists', () => {
    // Two closes after the fill: a real window, which is what the chart
    // beside it draws, so the headline must use the same rows.
    tileCloses = [
      { date: new Date(NOW - 3 * DAY), value: 1000 },
      { date: new Date(NOW - 2 * DAY), value: 1100 },
      { date: new Date(NOW - 1 * DAY), value: 1120 },
      { date: new Date(NOW), value: 1152.44 },
    ]
    decisions = [filled(daysAgo(2))]
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    // 1100 -> 1152.44 is +4.77%, measured from the fill itself.
    expect(within(tile).getByTestId('decision-lead-move')).toHaveTextContent('+4.77%')
    expect(within(tile).queryByTestId('decision-move-proxy')).toBeNull()
  })

  it('never phrases the anchor as a verb in the caption', () => {
    decisions = [filled(daysAgo(30))]
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    expect(tile).toHaveTextContent(/since the fill/i)
    // "Price since Filled" / "since-Filled" -- the old phrasings.
    expect(tile.textContent).not.toMatch(/since Filled/)
    expect(tile.textContent).not.toMatch(/since-Filled/)
  })
})

/* ---------------------------------------------------------------- metrics */

describe('the header counts say what they mean', () => {
  it('never calls submission context a decision rationale', () => {
    decisions = [
      // The header counts describe the book, not the queue -- so 'a' is
      // counted here even though, being explained, it does not tile.
      decision({ id: 'a', decisionNote: 'i like this idea, makes sense', contextNote: 'we need 2%' }),
      decision({ id: 'b', decisionNote: 'Self-proposed via Trade Lab Execute', contextNote: 'get long pal' }),
      decision({ id: 'c', decisionNote: 'Self-proposed via Trade Lab Execute', contextNote: 'earnings' }),
    ]
    render(<DecisionsWorkspace />)

    // One person wrote a reason for deciding; three wrote a reason for asking.
    expect(metric('decision rationale')).toHaveTextContent('1')
    expect(metric('with submission context')).toHaveTextContent('3')
    // The fused label that overstated the record fourfold.
    expect(screen.queryByText(/carry a written reason/)).not.toBeInTheDocument()
    expect(screen.queryByText(/3 decision rationale/)).not.toBeInTheDocument()
  })

  it('counts only human notes as rationale', () => {
    decisions = [
      decision({ id: 'a', decisionNote: 'Self-proposed via Trade Lab Execute' }),
      decision({ id: 'b', decisionNote: 'Withdrawn during cleanup — no active recommendation' }),
    ]
    render(<DecisionsWorkspace />)
    expect(metric('decision rationales')).toHaveTextContent('0')
  })

  it('never counts Trade Lab provenance as a rationale, and queues it for one', () => {
    decisions = [
      decision({ id: 'a', decisionNote: 'Accepted via Trade Lab Execute' }),
      decision({ id: 'b', decisionNote: 'Self-proposed via Trade Lab Execute' }),
    ]
    render(<DecisionsWorkspace />)
    expect(metric('decision rationales')).toHaveTextContent('0')
    expect(screen.getAllByTestId('decision-tile')).toHaveLength(2)
  })

  it('counts a linked Trade Lab trade as executed, with its batch rationale', () => {
    decisions = [
      decision({
        id: 'pilot',
        decisionNote: 'Self-proposed via Trade Lab Execute',
        execution: { id: 'at-1', status: 'complete', completedAt: daysAgo(1), executedByName: 'Pilot' },
        batch: { id: 'b-1', name: '1 buy', description: 'Adding on weakness ahead of the print.' },
      }),
      // Something still open, so the header counts render beside the queue.
      decision({ id: 'open', symbol: 'MSFT', status: 'pending', decidedAt: null, decidedByName: null, decidedBy: null }),
    ]
    render(<DecisionsWorkspace />)
    expect(metric('executed')).toHaveTextContent('1')
    expect(metric('decision rationale')).toHaveTextContent('1')
    // Decided and explained: it does not queue, so no "Never executed" card.
    const tiles = screen.getAllByTestId('decision-tile')
    expect(tiles).toHaveLength(1)
    expect(tiles[0]).not.toHaveTextContent('Never executed')
  })

  it('counts resolved and executed separately', () => {
    decisions = [
      decision({ id: 'a', status: 'accepted',
                 execution: { id: 'x', status: 'complete', completedAt: daysAgo(159), executedByName: 'Eric' } }),
      decision({ id: 'b', status: 'accepted', execution: null }),
      decision({ id: 'c', status: 'pending', decidedAt: null, decidedByName: null }),
    ]
    render(<DecisionsWorkspace />)
    expect(metric('resolved')).toHaveTextContent('2')
    expect(metric('executed')).toHaveTextContent('1')
  })
})

/* -------------------------------------------------------------- the index */

describe('the index is a queue of what still wants something', () => {
  it('lists every unexplained outcome, and never a withdrawal', () => {
    /*
     * Accepted and rejected both had a person rule on them, so both can owe a
     * reason. Withdrawn cannot: the requester pulled it before anyone ruled,
     * so there is no decision to explain and asking for one would be asking
     * the desk to justify something it never did.
     */
    decisions = [
      decision({ id: 'a', status: 'accepted', symbol: 'AAA', decidedAt: daysAgo(5) }),
      decision({ id: 'b', status: 'rejected', symbol: 'BBB', decidedAt: daysAgo(6) }),
      decision({ id: 'c', status: 'withdrawn', symbol: 'CCC', decidedAt: daysAgo(7) }),
    ]
    render(<DecisionsWorkspace />)
    expect(screen.getAllByTestId('decision-tile').map(r => r.getAttribute('data-outcome')))
      .toEqual(['declined', 'accepted'])
  })

  it('I. shows one card for a batch, and gives it one position in the queue', () => {
    /*
     * The composition half of the same problem. Five legs must not consume
     * five positions and recreate the repetition through the layout after the
     * data stopped causing it.
     */
    // Dated apart, so this asserts the real ordering rule -- longest waiting
    // first -- rather than the id tie-break.
    const b = { id: 'b-1', name: 'Semis rotation', description: null }
    decisions = [
      decision({ id: 't1', symbol: 'AAA', decisionNote: null, batch: b, decidedAt: daysAgo(200) }),
      decision({ id: 't2', symbol: 'BBB', decisionNote: null, batch: b, decidedAt: daysAgo(200) }),
      decision({ id: 't3', symbol: 'CCC', decisionNote: null, batch: b, decidedAt: daysAgo(200) }),
      decision({ id: 'solo', symbol: 'ZZZ', decisionNote: null, decidedAt: daysAgo(20) }),
    ]
    render(<DecisionsWorkspace />)
    const tiles = screen.getAllByTestId('decision-tile')
    expect(tiles).toHaveLength(2)

    // Identity is a real id, carried on the element, never a rendered string.
    expect(tiles.map(t => t.getAttribute('data-subject')))
      .toEqual(['trade_batch:b-1', 'decision_request:solo'])
    expect(tiles[0].getAttribute('data-legs')).toBe('3')

    // The legs are still inspectable on the card.
    const legs = within(tiles[0]).getByTestId('batch-legs')
    expect(legs.textContent).toContain('AAA')
    expect(legs.textContent).toContain('BBB')
    expect(legs.textContent).toContain('CCC')
  })

  it('shows the batch description, and how much of the act is explained', () => {
    /*
     * Two facts a reader needs before writing a rationale: whatever the batch
     * already says about itself, and how much of it is still owed. The
     * description is labelled by provenance, because a workflow line printed
     * unlabelled beside a request for a reason reads as though the desk had
     * already answered.
     */
    const b = {
      id: 'b-1', name: 'Semis into staples',
      description: 'Auto-created from Trade Lab execute, 3 legs.',
    }
    decisions = [
      decision({ id: 't1', symbol: 'AAA', batch: b, decisionNote: 'Trimmed into the print.' }),
      decision({ id: 't2', symbol: 'BBB', batch: b, decisionNote: null }),
      decision({ id: 't3', symbol: 'CCC', batch: b, decisionNote: null }),
    ]
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')

    expect(within(tile).getByTestId('batch-description').textContent)
      .toContain('Auto-created from Trade Lab execute')
    // A workflow line is NOT labelled as a reason.
    expect(within(tile).getByTestId('batch-description').textContent)
      .toContain('Recorded on the batch')

    expect(within(tile).getByTestId('batch-rationale-count').textContent)
      .toContain('1 of 3 explained')
    expect(within(tile).getByTestId('batch-rationale-count').textContent)
      .toContain('2 without a reason')

    // Every leg is listed, explained or not -- an explained leg does not stop
    // being part of what was committed.
    const legs = within(tile).getByTestId('batch-legs')
    for (const sym of ['AAA', 'BBB', 'CCC']) expect(legs.textContent).toContain(sym)
    expect(within(legs).getAllByLabelText('no reason recorded')).toHaveLength(2)
    expect(within(legs).getAllByLabelText('has a reason')).toHaveLength(1)
  })

  it("never shows one leg's submission note as the batch's", () => {
    /*
     * The lead is one of several trades, and its `contextNote` is why THAT
     * trade was asked for. Printing it under the batch's name says the desk
     * proposed three names for one leg's reason -- the same error as reading
     * a leg's decision note upward, made in the other field.
     */
    const b = { id: 'b-1', name: 'Semis into staples', description: null }
    decisions = [
      decision({ id: 't1', symbol: 'AAA', batch: b, decisionNote: null, contextNote: 'AAA looks cheap' }),
      decision({ id: 't2', symbol: 'BBB', batch: b, decisionNote: null, contextNote: 'BBB is crowded' }),
    ]
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    expect(tile.textContent).not.toContain('AAA looks cheap')
    expect(tile.textContent).not.toContain('BBB is crowded')
  })

  it('clears the whole batch when the batch itself carries the reason', () => {
    const b = {
      id: 'b-1', name: null,
      description: 'Rotated the semis overweight into staples ahead of the print.',
    }
    decisions = [
      decision({ id: 't1', symbol: 'AAA', decisionNote: null, batch: b }),
      decision({ id: 't2', symbol: 'BBB', decisionNote: null, batch: b }),
    ]
    render(<DecisionsWorkspace />)
    // Nothing owed, so nothing queued -- and that reads as the good state it
    // is rather than as an empty lens.
    expect(screen.queryAllByTestId('decision-tile')).toHaveLength(0)
    expect(screen.getByText(/every decision in this book carries/i)).toBeInTheDocument()
  })

  it('H. a single unbatched trade is unchanged', () => {
    decisions = [decision({ id: 'solo', symbol: 'ZZZ', decisionNote: null })]
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    // Its own identity, one leg, and no batch language anywhere on it.
    expect(tile.getAttribute('data-subject')).toBe('decision_request:solo')
    expect(tile.getAttribute('data-legs')).toBe('1')
    expect(within(tile).queryByTestId('batch-legs')).toBeNull()
    expect(tile.textContent).not.toMatch(/approved together/)
  })

  it('leaves out what was decided AND explained, and says how many', () => {
    // Not deleted -- the detail pane still opens it. It just does not spend a
    // tile on a surface whose question is what needs doing.
    decisions = [
      decision({ id: 'done', symbol: 'AAA', decisionNote: 'Sized to 2% on the cohort data.' }),
      decision({ id: 'owed', symbol: 'BBB', decisionNote: null }),
    ]
    render(<DecisionsWorkspace />)
    const tiles = screen.getAllByTestId('decision-tile')
    expect(tiles).toHaveLength(1)
    expect(tiles[0].textContent).toContain('BBB')
    expect(screen.getByText(/not listed/)).toBeInTheDocument()
  })

  it('does not drop a decision whose idea has been executed', () => {
    decisions = [decision({
      status: 'accepted',
      execution: { id: 'at', status: 'complete', completedAt: daysAgo(159), executedByName: 'Eric' },
    })]
    render(<DecisionsWorkspace />)
    // The active-Ideas filter would remove exactly this record.
    expect(screen.getAllByTestId('decision-tile')).toHaveLength(1)
  })

  it('keeps BOTH rationales for the record, and neither on the tile', () => {
    /*
     * ── Rewritten, not deleted: the tile no longer carries prose ──────────
     *
     * It asserted the opposite — that a tile renders the generated
     * `contextNote` under a "Why it was proposed" eyebrow. That block is
     * gone. The generated sentence has the same shape on every record, so a
     * run of tiles all said the same thing in three rows each; it belongs in
     * the workspace, where there is room to read it.
     *
     * The human `decisionNote` was already unreachable here and still is: an
     * explained decision is not work, so it never tiles. Both halves of the
     * old assertion therefore now point the same way, and the tile is left
     * identifying the record rather than narrating it.
     */
    decisions = [
      decision({ id: 'owed', decisionNote: null, contextNote: 'we need 2%' }),
      decision({ id: 'done', symbol: 'ZZZ', decisionNote: 'i like this idea, makes sense' }),
    ]
    render(<DecisionsWorkspace />)
    const tiles = screen.getAllByTestId('decision-tile')
    expect(tiles).toHaveLength(1)
    expect(within(tiles[0]).queryByText(/we need 2%/)).not.toBeInTheDocument()
    expect(within(tiles[0]).queryByText(/Why it was proposed/)).not.toBeInTheDocument()
    expect(screen.queryByText(/i like this idea, makes sense/)).not.toBeInTheDocument()
    // Still a usable tile: it names the decision it stands for.
    expect(within(tiles[0]).getByTestId('decision-stance')).toBeInTheDocument()
  })
})

/* --------------------------------------------------- what the lens holds */

describe('three classes, ranked', () => {
  const facts = (over: Partial<OutcomeFacts> = {}): OutcomeFacts => ({
    ...NO_OUTCOME_FACTS, executed: true, ...over,
  })
  /** Committed, explained, executed and reviewed: the record. */
  const committed = (over: Partial<DecisionRecord> = {}) => decision({
    id: 'recent-1', ideaId: 'tq-recent', symbol: 'MSFT', status: 'accepted',
    decidedAt: daysAgo(2), requestedAt: daysAgo(3),
    decisionNote: null, batch: { id: 'b-msft', name: '1 buy · 09/15/2026', description: 'test' },
    execution: { id: 'at-1', status: 'complete', completedAt: daysAgo(2), executedByName: 'Eric Lockenvitz' },
    ...over,
  })

  it('shows a committed decision instead of an empty lens', () => {
    // Bogey Cap on graduation day: one decision, made, executed and explained
    // by its batch. The old lens rendered "all 1 record is complete" over an
    // empty page, which is not an answer to "what did we decide?".
    decisions = [committed()]
    outcomeFacts = { 'tq-recent': facts({ reviewed: true, sincePct: -0.8, pnl: -670, verdictLabel: 'Working' }) }
    render(<DecisionsWorkspace />)
    const tiles = screen.getAllByTestId('decision-tile')
    expect(tiles).toHaveLength(1)
    expect(within(tiles[0]).getByText('MSFT')).toBeInTheDocument()
    expect(within(tiles[0]).getByTestId('decision-reason')).toHaveTextContent('Committed')
    /*
     * What the record actually knows, on the one strip that now carries it.
     *
     * This previously asserted the word "Executed", which this fixture never
     * earned: it carries no `execution` object at all, so the old assertion
     * was matching that word somewhere else on the card. The strip states the
     * ask, the dollar proxy and the age -- which is the point of the test:
     * a committed decision renders as a record instead of an empty lens.
     */
    const figures = within(tiles[0]).getByTestId('decision-figures')
    expect(figures).toHaveTextContent(/asked for/i)
    // P&L is a LEAD figure now, at the same weight as the percentage.
    expect(within(tiles[0]).getByTestId('decision-lead-pnl')).toHaveTextContent('P&L')
  })

  it('ranks work above the record, whatever the record carries', () => {
    decisions = [
      committed(),
      // Executed and explained, but nobody reviewed how it went: a revisit,
      // which must still rank under anything that owes an answer or a reason.
      committed({
        id: 'revisit', ideaId: 'tq-revisit', symbol: 'CCC',
        batch: null, decisionNote: 'Trimmed into strength.',
      }),
      decision({ id: 'owed', ideaId: 'tq-owed', symbol: 'AAA', decisionNote: null, decidedAt: daysAgo(1) }),
      decision({
        id: 'pending', ideaId: 'tq-pending', symbol: 'BBB', status: 'pending',
        decidedAt: null, decidedBy: null, decidedByName: null, requestedAt: daysAgo(30),
      }),
    ]
    outcomeFacts = {
      'tq-recent': facts({ reviewed: true }),
      'tq-revisit': facts({ reviewed: false, verdictLabel: 'Outcome not reviewed' }),
    }
    render(<DecisionsWorkspace />)
    const order = screen.getAllByTestId('decision-tile').map(t => t.textContent)
    expect(order[0]).toContain('BBB')   // awaiting a decision, waiting longest
    expect(order[1]).toContain('AAA')   // answered, no reason recorded
    expect(order[2]).toContain('CCC')   // done, but never looked at again
    expect(order[3]).toContain('MSFT')  // the record, last
  })

  it('asks for a revisit when the outcome was never reviewed, or has gone against us', () => {
    decisions = [committed(), committed({ id: 'r2', ideaId: 'tq-hurt', symbol: 'ORCL', batch: null })]
    outcomeFacts = {
      'tq-recent': facts({ reviewed: false, verdictLabel: 'Outcome not reviewed' }),
      'tq-hurt': facts({ hurting: true, verdictLabel: 'Hurting' }),
    }
    // ORCL has no batch, so its own note must explain it.
    decisions[1] = { ...decisions[1], decisionNote: 'Cut the position after the print.' }
    render(<DecisionsWorkspace />)
    const reasons = screen.getAllByTestId('decision-reason').map(e => e.textContent)
    expect(reasons).toContain('Outcome not reviewed')
    expect(reasons).toContain('Moving against us')
  })

  it('treats an approved decision whose execution never completed as work', () => {
    decisions = [committed({
      id: 'unconfirmed', ideaId: 'tq-unconfirmed', symbol: 'NKE', decidedAt: daysAgo(200),
      execution: { id: 'at-9', status: 'pending', completedAt: null, executedByName: null },
    })]
    render(<DecisionsWorkspace />)
    expect(screen.getByTestId('decision-reason')).toHaveTextContent('Execution unconfirmed')
  })

  it('does not resurrect an old approval nobody ever executed', () => {
    decisions = [committed({ id: 'ancient', ideaId: 'tq-ancient', decidedAt: daysAgo(240), execution: null })]
    render(<DecisionsWorkspace />)
    expect(screen.queryAllByTestId('decision-tile')).toHaveLength(0)
  })
})

describe('what happened, in Outcomes’ own numbers', () => {
  const committed = (over: Partial<DecisionRecord> = {}) => decision({
    id: 'c1', ideaId: 'tq-c1', symbol: 'MSFT', status: 'accepted',
    decidedAt: daysAgo(2), decisionNote: 'Added on the cloud reacceleration.',
    execution: { id: 'at-1', status: 'complete', completedAt: daysAgo(2), executedByName: 'Eric Lockenvitz' },
    ...over,
  })

  /*
   * ── The headline is measured from the closes, not from the snapshot ──────
   *
   * `facts.sincePct` is `move_since_decision_pct`, computed upstream against
   * `submission_snapshot.price` -- which inherits the sizing price, and that
   * price is `baseline?.price || 100` whenever the quote provider fails. So
   * on a real trade it reported roughly +1050%: LLY filled at 1152.44 and the
   * arithmetic was done against 100.
   *
   * The tile now measures the same dated closes the chart beside it draws.
   * That is the invariant these cases assert: the number and the line are the
   * same arithmetic on the same rows, so the reader can check one against the
   * other.
   */
  it('measures the headline from the closes, not from the snapshot price', () => {
    decisions = [committed()]
    // A fill two days back, and closes that rose 10% over those two days.
    tileCloses = [
      { date: new Date(NOW - 3 * DAY), value: 50 },
      { date: new Date(NOW - 2 * DAY), value: 100 },
      { date: new Date(NOW - 1 * DAY), value: 105 },
      { date: new Date(NOW), value: 110 },
    ]
    outcomeFacts = {
      'tq-c1': {
        ...NO_OUTCOME_FACTS, executed: true,
        // The corrupt figure. It must not reach the screen.
        sincePct: 1052.4, sinceBasis: 'decision', sinceDated: true,
        pnl: -670, verdictLabel: 'Outcome not reviewed',
      },
    }
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    // 100 -> 110 across the window that starts at the fill.
    expect(within(tile).getByTestId('decision-lead-move')).toHaveTextContent('+10.00%')
    expect(tile.textContent).not.toContain('1052')
    // Named by the date the window starts from, which is the fill.
    expect(tile).toHaveTextContent(/since it filled/i)
    expect(within(tile).getByTestId('decision-lead-pnl')).toHaveTextContent('−$670')
    // The class already says the outcome is unreviewed; the strip says which
    // record carries a reason, so the two are not read as one contradiction.
    expect(screen.getByTestId('decision-reason')).toHaveTextContent('Outcome not reviewed')
    expect(within(tile).getByTestId('decision-figures')).toHaveTextContent('2d ago')
    expect(tile.textContent).not.toContain('Needs rationale')
    // The reasoning itself, not a note that some exists.
    expect(tile).toHaveTextContent('Added on the cloud reacceleration.')
    expect(tile.textContent).not.toContain('No decision reason')
  })

  it('never says a reason is missing, on any card', () => {
    /*
     * The case above asserted it for a card that HAS a reason, which is the
     * easy half. Live, 23 of the 26 cards had none, so the amber line drew on
     * nearly all of them: 20px of vertical, on every card, for a fact about
     * the corpus rather than about any decision. A reader cannot write the
     * missing reason from a card, and the detail pane states the absence
     * properly, alongside what WAS recorded.
     */
    /*
     * Six, so the field renders BOTH tile branches. The first version of this
     * case rendered one record, which is a hero -- and the hero branch and
     * the stacked branch each had their own copy of the line, so it passed
     * with the stacked copy reinstated. It is asserted across every tile now.
     */
    decisions = Array.from({ length: 6 }, (_, i) => decision({
      id: `x${i}`, status: 'accepted', decidedAt: daysAgo(10 + i),
      decisionNote: null, contextNote: null,
    }))
    render(<DecisionsWorkspace />)
    const tiles = screen.getAllByTestId('decision-tile')
    expect(tiles.length).toBeGreaterThan(3)
    for (const t of tiles) expect(t.textContent).not.toContain('No decision reason')
    const tile = tiles[0]
    /*
     * The queue's own reason for listing the card survives, and is not the
     * same thing: "No reason recorded" is why this record is in front of the
     * reader, it rides in the eyebrow row where it costs no vertical, and it
     * is the one phrasing of the absence that is doing work.
     */
    expect(within(tile).getByTestId('decision-reason')).toHaveTextContent('No reason recorded')
  })

  it('puts the book on the name row, not on a row of its own', () => {
    /*
     * Measured on a 455x344 tile: the name row, the book row and the figures
     * row used 139px of 421px across and 99px down, and the chart under them
     * got 141. The book is three words; its own row spent 25px to place them
     * at x=0 with nothing to their right. 344 -> 299px after, with the text
     * above the chart down to 57px.
     */
    /*
     * Six, so the field renders BOTH tile branches -- the same blindness that
     * let the sibling case above pass with its defect reinstated. The first
     * version of THIS case rendered one record, which is a hero, and asked
     * `parentElement.querySelector(...)`: that search is recursive, so on a
     * hero it found the stance nested two levels down and passed whatever the
     * stacked branch did. Each branch is now asserted in its own shape.
     */
    decisions = Array.from({ length: 6 }, (_, i) => decision({
      id: `x${i}`, decidedAt: daysAgo(10 + i), portfolioName: 'Large Cap Core',
    }))
    render(<DecisionsWorkspace />)
    const tiles = screen.getAllByTestId('decision-tile')
    expect(tiles.length).toBeGreaterThan(3)
    let heroes = 0
    let stacked = 0
    for (const t of tiles) {
      const book = within(t).getByTestId('decision-context')
      expect(book).toHaveTextContent('Large Cap Core')
      if (book.textContent!.includes('Oracle')) {
        // The hero puts company and book in one element, on one row.
        heroes += 1
      } else {
        /*
         * The stacked tile rides its book in the identity row, as a DIRECT
         * sibling of the stance chip. `:scope >` matters: an unscoped
         * querySelector walks the whole subtree and so is satisfied by a
         * book on a row of its own, which is the defect.
         */
        expect(book.parentElement!.querySelector(':scope > [data-testid="decision-stance"]'))
          .toBeInTheDocument()
        stacked += 1
      }
    }
    expect(heroes).toBeGreaterThan(0)
    expect(stacked).toBeGreaterThan(0)
  })

  /*
   * ── The card stopped narrating itself ────────────────────────────────────
   *
   * Two blocks came off every decision tile, each of which had its own copy
   * in BOTH branches — so six records are rendered here for the same reason
   * the case above renders six: a one-record fixture only ever exercises the
   * hero, and the branch that was not looked at is where the defect lives.
   *
   *  - "Why it was proposed" plus the generated sentence under it. The
   *    sentence has the same shape on every record, so a run of tiles spent
   *    three rows each saying the same thing. It is still in the detail pane,
   *    which has room to read it and its own cases below.
   *  - The standing context rail: "Review in Outcomes" / "Review outcome →" /
   *    "Committed in a batch" / "Open the record" — a caption naming the
   *    destination of the button already in the card's top-right corner. One
   *    variant literally said "Review outcome →" beneath a shelf action
   *    labelled "Review outcome".
   *
   * `TileShelf` renders nothing without `context`, so the rail's whole
   * reserved height comes back to the card: 34px hero and large, 30 medium,
   * 26 compact.
   */
  it('draws no proposal rationale and no context rail, in EITHER branch', () => {
    decisions = Array.from({ length: 6 }, (_, i) => decision({
      id: `n${i}`, decidedAt: daysAgo(10 + i),
      decisionNote: null, contextNote: 'rebalancing toward quality',
    }))
    render(<DecisionsWorkspace />)
    const tiles = screen.getAllByTestId('decision-tile')
    expect(tiles.length).toBeGreaterThan(3)

    // Both branches are actually present, or this asserts about one shape.
    const composed = tiles.filter(t => t.getAttribute('data-composed') === 'two-column')
    expect(composed.length).toBeGreaterThan(0)
    expect(composed.length).toBeLessThan(tiles.length)

    for (const t of tiles) {
      expect(within(t).queryByText('Why it was proposed')).not.toBeInTheDocument()
      expect(within(t).queryByText(/rebalancing toward quality/)).not.toBeInTheDocument()
      expect(within(t).queryByTestId('decision-next')).not.toBeInTheDocument()
      expect(within(t).queryByTestId('tile-shelf')).not.toBeInTheDocument()
    }

    // The verbs are untouched — they live in the corner, not the rail.
    expect(screen.getAllByTestId('decision-review-outcome').length).toBeGreaterThan(0)
  })

  /*
   * ── The move has to be trustworthy to be the biggest thing on the card ───
   *
   * `lib/outcomes/current-price` falls back to `assets.current_price`, which
   * carries no timestamp anywhere in the schema and on this project was last
   * written a month before the closes beside it. A percentage measured to it
   * is unfalsifiable, and it is how MSFT's real +0.8% was once reported as
   * -23.1%. So an undated move does not get to lead.
   */
  it('refuses to lead with a move measured to an undated price', () => {
    decisions = [committed()]
    outcomeFacts = {
      'tq-c1': {
        ...NO_OUTCOME_FACTS, executed: true,
        sincePct: -23.1, sinceBasis: 'decision', sinceDated: false,
        pnl: -670, verdictLabel: 'Outcome not reviewed',
      },
    }
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    // No giant figure, and no claim about what it measures.
    expect(tile.textContent).not.toContain('since the decision')
    expect(tile.textContent).not.toContain('-23.1')
    // The rest of the record still reads: suppressing one figure is not
    // blanking the card.
    expect(within(tile).getByTestId('decision-lead-pnl')).toHaveTextContent('−$670')
  })

  /* A move with no captured decision price is the move since the FILL. That
     is a real fact against a later date, so it is labelled, not hidden. */
  it('labels a move measured from the fill as such', () => {
    decisions = [committed()]
    outcomeFacts = {
      'tq-c1': {
        ...NO_OUTCOME_FACTS, executed: true,
        sincePct: 1.4, sinceBasis: 'execution', sinceDated: true,
        pnl: 120, verdictLabel: 'Outcome not reviewed',
      },
    }
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    // Sentence-cased as a caption under the figure now.
    expect(tile).toHaveTextContent(/since it filled/i)
    expect(tile.textContent).not.toMatch(/since the decision/i)
  })

  it('says nothing where Outcomes knows nothing', () => {
    decisions = [committed({ ideaId: 'tq-unknown' })]
    render(<DecisionsWorkspace />)
    // Nothing is invented: no move, no dollars, and no lead figure claiming
    // an outcome Outcomes has no row for.
    const figures = screen.getByTestId('decision-figures')
    expect(figures.textContent).not.toMatch(/since|P&L/)
    expect(screen.getByTestId('decision-tile').textContent).not.toContain('since the decision')
  })

  it('gives a batch its own dollars and never a batch return percentage', () => {
    const b = { id: 'b-2', name: '3 trades · 09/15/2026', description: 'Rotated into staples.' }
    decisions = [
      committed({ id: 'l1', ideaId: 'tq-l1', symbol: 'AAA', batch: b, decisionNote: null }),
      committed({ id: 'l2', ideaId: 'tq-l2', symbol: 'BBB', batch: b, decisionNote: null }),
    ]
    outcomeFacts = {
      'tq-l1': { ...NO_OUTCOME_FACTS, executed: true, sincePct: 4.2, pnl: 1200, verdictLabel: 'Working' },
      'tq-l2': { ...NO_OUTCOME_FACTS, executed: true, sincePct: -1.1, pnl: -300, verdictLabel: 'Working' },
    }
    batchPnls = { 'b-2': { kind: 'total', value: 900 } }
    render(<DecisionsWorkspace />)
    const tiles = screen.getAllByTestId('decision-tile')
    expect(tiles).toHaveLength(1)
    // The batch is the container; the legs stay underneath it.
    expect(within(tiles[0]).getByTestId('batch-legs')).toHaveTextContent('AAA')
    expect(within(tiles[0]).getByTestId('batch-legs')).toHaveTextContent('BBB')
    const strip = within(tiles[0]).getByTestId('decision-figures')
    expect(strip).toHaveTextContent('+$900')
    // No batch return percentage, ever: a batch mixes names and sizes.
    expect(strip.textContent).not.toMatch(/% since/)
    expect(tiles[0].textContent).not.toContain('since the decision')
  })
})

describe('the card answers what we decided and what happened', () => {
  const executed = (over: Partial<DecisionRecord> = {}) => decision({
    id: 'c1', ideaId: 'tq-c1', symbol: 'MSFT', companyName: 'Microsoft', status: 'accepted',
    portfolioName: 'Tech & Consumer Growth', decidedAt: daysAgo(2),
    sizingWeight: 6.4, baselineWeight: 6.1, decisionNote: 'Added on the cloud reacceleration.',
    batch: { id: 'b-1', name: '1 buy · 09/15/2026', description: null },
    execution: {
      id: 'at-1', status: 'complete', completedAt: daysAgo(2), executedByName: 'Eric',
      targetWeight: 6.39, deltaWeight: 0.25, notional: 84186.48,
    },
    ...over,
  })

  it('leads with the trade, then what was committed, then the reasoning', () => {
    decisions = [executed()]
    outcomeFacts = { 'tq-c1': { ...NO_OUTCOME_FACTS, executed: true, sincePct: -0.8, pnl: -670 } }
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    // The ticker is the identity; a one-trade batch's name is context, not a title.
    expect(within(tile).getByText('MSFT')).toBeInTheDocument()
    // The book and the act it was committed in, each said once: the date is
    // in the eyebrow and the people are in the footer.
    const context = within(tile).getByTestId('decision-context').textContent ?? ''
    expect(context).toContain('Tech & Consumer Growth')
    /* The batch's own auto-generated name is not context for the trade: on a
       batch called "testing" this line read "committed in testing". The batch
       is named in its own block below; this line carries the book. */
    expect(context).not.toContain('committed in')
    expect(tile.textContent!.match(/Tech & Consumer Growth/g)).toHaveLength(1)
    // What was actually committed, in the trade's own recorded figures, in
    // the same metric strip the other lenses use.
    /*
     * Captioned, two decimals, and each unit named.
     *
     * "6.4% target" and "+0.25% change" put a WEIGHT and a DIFFERENCE of
     * weights in the same unit: the change is percentage points, not a
     * percent of anything. And one decimal on a portfolio weight hides the
     * distinction between 6.35 and 6.44.
     */
    const figures = within(tile).getByTestId('decision-figures')
    expect(figures).toHaveTextContent('Target weight')
    expect(figures).toHaveTextContent('6.39%')
    expect(figures).toHaveTextContent('Trade')
    expect(figures).toHaveTextContent('+0.25 pp')
    expect(figures).toHaveTextContent('Dollar basis')
    expect(figures).toHaveTextContent('$84K')
    expect(tile).toHaveTextContent('Added on the cloud reacceleration.')
  })

  /*
   * ── A price nobody paid does not get shown ───────────────────────────────
   *
   * `accepted_trades.price_at_acceptance` comes from the sizing computation,
   * whose price is `baseline?.price || 100` in SimulationPage when the quote
   * provider fails -- and a circuit breaker then keeps the provider off for
   * the rest of the session, so it is 100 for every trade after the first
   * failure. Live rows: META 100 against a real close of 682.31, V 100
   * against 369.93, PLTR 100 against 176.24, LLY 100 against 1152.44.
   *
   * The closes are the check. A fill booked at 100 on a day the name closed
   * at 1152 is not a stale quote, and `notional_value` is
   * `(weight/100) * total / price` on that same number, so neither figure
   * describes the trade.
   */
  it('withholds a commit price the closes contradict, and says so', () => {
    tileCloses = [
      { date: new Date(NOW - 3 * DAY), value: 1150 },
      { date: new Date(NOW - 2 * DAY), value: 1152.44 },
      { date: new Date(NOW - 1 * DAY), value: 1160 },
    ]
    decisions = [executed({
      execution: {
        id: 'at-1', status: 'complete', completedAt: daysAgo(2), executedByName: 'Eric',
        targetWeight: 6.39, deltaWeight: 0.25, notional: 84186.48,
        priceAtAcceptance: 100, deltaShares: 841,
      },
    })]
    render(<DecisionsWorkspace />)
    const figures = within(screen.getByTestId('decision-tile')).getByTestId('decision-figures')
    expect(within(figures).getByTestId('decision-basis-untrusted')).toBeInTheDocument()
    expect(figures.textContent).not.toContain('$100.00')
    // The share count and the notional are the same arithmetic on that price.
    expect(figures.textContent).not.toContain('841')
    expect(figures.textContent).not.toContain('$84K')
  })

  /*
   * ── The real populations, from production ────────────────────────────────
   *
   * Checked against the close on each trade's own fill date, `accepted_trades`
   * holds both of these, and a ratio band cannot tell them apart:
   *
   *   fabricated, but inside any sane band:
   *     PLTR x5   100 vs 132.37   ratio 0.76
   *     ABT       100 vs  90.62   ratio 1.10
   *   genuine, but far outside one:
   *     AVB    177.81 vs  60.71   ratio 2.93
   *     MNST    77.56 vs  39.12   ratio 1.98
   *
   * A half-to-double band passes six fabricated rows and rejects three real
   * ones. These cases exist so that band can never come back.
   */
  const withCommit = (price: number, closeAtFill: number) => {
    tileCloses = [
      { date: new Date(NOW - 3 * DAY), value: closeAtFill },
      { date: new Date(NOW - 2 * DAY), value: closeAtFill },
      { date: new Date(NOW - 1 * DAY), value: closeAtFill * 1.01 },
    ]
    decisions = [executed({
      execution: {
        id: 'at-1', status: 'complete', completedAt: daysAgo(2), executedByName: 'Eric',
        targetWeight: 6.39, deltaWeight: 0.25, notional: 84186.48,
        priceAtAcceptance: price, deltaShares: 200,
      },
    })]
  }
  const basisVerdict = () => {
    const figures = within(screen.getByTestId('decision-tile')).getByTestId('decision-figures')
    return within(figures).queryByTestId('decision-basis-untrusted') ? 'bad' : 'ok'
  }

  it('catches the placeholder even where the ratio looks harmless', () => {
    // PLTR: the literal 100 against a 132.37 close. Ratio 0.76.
    withCommit(100, 132.37)
    render(<DecisionsWorkspace />)
    expect(basisVerdict()).toBe('bad')
  })

  it('catches the placeholder even where the ratio looks perfect', () => {
    // ABT: the literal 100 against a 90.62 close. Ratio 1.10.
    withCommit(100, 90.62)
    render(<DecisionsWorkspace />)
    expect(basisVerdict()).toBe('bad')
  })

  it('keeps a real price sitting beside a bad close', () => {
    // AVB: a genuine 177.81 fill; the stored close of 60.71 is the wrong
    // number here, and that is the close's problem, not the trade's.
    withCommit(177.81, 60.71)
    render(<DecisionsWorkspace />)
    expect(basisVerdict()).toBe('ok')
  })

  it('keeps a real price at twice the stored close', () => {
    withCommit(77.56, 39.12) // MNST
    render(<DecisionsWorkspace />)
    expect(basisVerdict()).toBe('ok')
  })

  it('accepts a genuine fill that really did land on 100', () => {
    // 100.00 happens. When it does, the close that day is near 100 too.
    withCommit(100, 99.4)
    render(<DecisionsWorkspace />)
    expect(basisVerdict()).toBe('ok')
  })

  /*
   * ── The percentage and the dollars are one finding ───────────────────────
   *
   * The tile showed a P&L with no percentage beside it, because the
   * percentage came only from the closes WINDOW -- which does not exist for a
   * trade filled today, since there are not yet two closes after it. So the
   * half that invites checking was missing and the half that reads as
   * authoritative was not.
   *
   * Both are computed from the execution price. Where that price is
   * fabricated they are both fiction, and neither may appear: the LLY tile
   * was reporting +$3.54M, because 3,363 shares were booked at a notional of
   * 336,300 -- $100 a share against a real close of 1,152.44.
   */
  it('names the missing P&L rather than leaving a blank beside the move', () => {
    // The live LLY shape: filled 17 Sep, and 17 Sep is the newest close.
    tileCloses = [
      { date: new Date(NOW - 2 * DAY), value: 1140 },
      { date: new Date(NOW - 1 * DAY), value: 1150 },
      { date: new Date(NOW), value: 1152.44 },
    ]
    decisions = [executed({
      execution: {
        id: 'at-1', status: 'complete', completedAt: new Date().toISOString(),
        executedByName: 'Eric', targetWeight: 6.39, deltaWeight: 0.25,
        notional: 336300, priceAtAcceptance: 100, deltaShares: 3363,
      },
    })]
    outcomeFacts = { 'tq-c1': { ...NO_OUTCOME_FACTS, executed: true, pnl: 3540000 } }
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    // The fabricated figure is gone...
    expect(tile.textContent).not.toContain('3.5M')
    // ...and the gap is NAMED, because a blank beside a percentage reads as a
    // bug and the reader cannot tell it from a figure we failed to draw.
    expect(within(tile).getByTestId('decision-pnl-unavailable'))
      .toHaveTextContent(/fill price on this trade was not recorded/i)
  })

  it('shows the percentage beside the P&L on a fill from today', () => {
    // One close after the fill, so there is no window -- the case that left
    // the dollars standing alone.
    tileCloses = [
      { date: new Date(NOW - 1 * DAY), value: 400 },
      { date: new Date(NOW), value: 440 },
    ]
    decisions = [executed({
      decidedAt: new Date().toISOString(),
      execution: {
        id: 'at-1', status: 'complete', completedAt: new Date().toISOString(),
        executedByName: 'Eric', targetWeight: 6.39, deltaWeight: 0.25,
        notional: 84186.48, priceAtAcceptance: 400, deltaShares: 200,
      },
    })]
    outcomeFacts = { 'tq-c1': { ...NO_OUTCOME_FACTS, executed: true, pnl: 8000 } }
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    // Paid 400, now 440: the comparison the desk actually makes.
    expect(within(tile).getByTestId('decision-lead-move')).toHaveTextContent('+10.00%')
    expect(within(tile).getByTestId('decision-lead-pnl')).toBeInTheDocument()
  })

  it('withholds the P&L as well as the percentage when the price is fabricated', () => {
    tileCloses = [
      { date: new Date(NOW - 2 * DAY), value: 1150 },
      { date: new Date(NOW - 1 * DAY), value: 1152.44 },
      { date: new Date(NOW), value: 1152.44 },
    ]
    decisions = [executed({
      execution: {
        id: 'at-1', status: 'complete', completedAt: daysAgo(1), executedByName: 'Eric',
        targetWeight: 6.39, deltaWeight: 0.25, notional: 336300,
        priceAtAcceptance: 100, deltaShares: 3363,
      },
    })]
    // The number the tile was actually printing.
    outcomeFacts = { 'tq-c1': { ...NO_OUTCOME_FACTS, executed: true, pnl: 3540000 } }
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    expect(within(tile).queryByTestId('decision-lead-pnl')).toBeNull()
    expect(tile.textContent).not.toContain('3.5M')
  })

  /*
   * A fabricated execution price must not take a true number down with it.
   *
   * The percentage from the closes window is closes-to-closes arithmetic and
   * never touches the execution price, so it stands even where the P&L cannot.
   * A first pass suppressed both, which threw away a true number because a
   * different one was false.
   */
  it('keeps the closes-derived percentage when only the P&L is fabricated', () => {
    tileCloses = [
      { date: new Date(NOW - 3 * DAY), value: 1000 },
      { date: new Date(NOW - 2 * DAY), value: 1100 },
      { date: new Date(NOW - 1 * DAY), value: 1150 },
      { date: new Date(NOW), value: 1200 },
    ]
    decisions = [executed({
      execution: {
        id: 'at-1', status: 'complete', completedAt: daysAgo(2), executedByName: 'Eric',
        targetWeight: 6.39, deltaWeight: 0.25, notional: 336300,
        priceAtAcceptance: 100, deltaShares: 3363,
      },
    })]
    outcomeFacts = { 'tq-c1': { ...NO_OUTCOME_FACTS, executed: true, pnl: 3540000 } }
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    // 1100 -> 1200 across the window that starts at the fill: true, and the
    // reader can check it against the line beside it.
    expect(within(tile).getByTestId('decision-lead-move')).toHaveTextContent('+9.09%')
    // The dollars still go: they are computed from the fabricated price.
    expect(within(tile).queryByTestId('decision-lead-pnl')).toBeNull()
  })

  it('names which price the P&L runs from', () => {
    decisions = [executed()]
    outcomeFacts = { 'tq-c1': { ...NO_OUTCOME_FACTS, executed: true, pnl: -670 } }
    render(<DecisionsWorkspace />)
    // "P&L" alone left the reader to guess whether it ran from the decision
    // or the fill, and those are different numbers.
    expect(within(screen.getByTestId('decision-tile')).getByTestId('decision-lead-pnl'))
      .toHaveTextContent(/P&L since fill/i)
  })

  it('shows a commit price the closes agree with', () => {
    tileCloses = [
      { date: new Date(NOW - 3 * DAY), value: 418 },
      { date: new Date(NOW - 2 * DAY), value: 420.5 },
      { date: new Date(NOW - 1 * DAY), value: 425 },
    ]
    decisions = [executed({
      execution: {
        id: 'at-1', status: 'complete', completedAt: daysAgo(2), executedByName: 'Eric',
        targetWeight: 6.39, deltaWeight: 0.25, notional: 84186.48,
        priceAtAcceptance: 419.75, deltaShares: 200,
      },
    })]
    render(<DecisionsWorkspace />)
    const figures = within(screen.getByTestId('decision-tile')).getByTestId('decision-figures')
    expect(figures).toHaveTextContent('$419.75')
    expect(figures).toHaveTextContent('200 sh')
    expect(figures).toHaveTextContent('$84K')
    expect(within(figures).queryByTestId('decision-basis-untrusted')).toBeNull()
  })

  /* Unproven is not disproven: a row that never recorded a price was not
     written by the failing path, so its dollar basis still stands. */
  it('keeps the dollar basis where no commit price was recorded at all', () => {
    decisions = [executed()]
    render(<DecisionsWorkspace />)
    const figures = within(screen.getByTestId('decision-tile')).getByTestId('decision-figures')
    expect(figures).toHaveTextContent('$84K')
    expect(within(figures).queryByTestId('decision-basis-untrusted')).toBeNull()
  })

  it('quotes a one-trade batch’s own sentence as that trade’s reason', () => {
    decisions = [executed({
      decisionNote: null,
      batch: { id: 'b-1', name: '1 buy', description: 'Rotated into quality on the print.' },
    })]
    render(<DecisionsWorkspace />)
    expect(screen.getByTestId('decision-tile')).toHaveTextContent('Rotated into quality on the print.')
  })

  it('drops the sizing rail where it would only restate a number', () => {
    decisions = [executed()]
    render(<DecisionsWorkspace />)
    // The committed figures are on the line above; the rail drew the ASK,
    // which on a committed decision is neither current nor target.
    expect(screen.queryByTestId('decision-size')).not.toBeInTheDocument()
    /*
     * A real object takes its place. The price column wins the slot wherever a
     * dated series reaches the fill -- "what has it done since" is the question
     * this lens is asked -- and the requested/decided/executed track is the
     * fallback for records with no series.
     */
    expect(screen.getByTestId('decision-price-column')).toBeInTheDocument()
  })

  it('keeps the rail where it draws a real change: an undecided request', () => {
    decisions = [executed({
      id: 'open', ideaId: 'tq-open', status: 'pending', decidedAt: null, decidedBy: null,
      decidedByName: null, requestedAt: daysAgo(4), execution: null, batch: null,
    })]
    render(<DecisionsWorkspace />)
    // 6.1% held against 6.4% asked for: the question itself, and the one
    // place the rail says something the lines above cannot.
    expect(screen.getByTestId('decision-size')).toBeInTheDocument()
  })

  it('keeps the batch as the container when several trades were committed together', () => {
    const b = { id: 'b-2', name: '3 trades · 09/15/2026', description: 'Rotated into staples.' }
    decisions = [
      executed({ id: 'l1', ideaId: 'tq-l1', symbol: 'AAA', batch: b, decisionNote: null }),
      executed({ id: 'l2', ideaId: 'tq-l2', symbol: 'BBB', batch: b, decisionNote: null }),
    ]
    render(<DecisionsWorkspace />)
    const tile = screen.getByTestId('decision-tile')
    expect(within(tile).getByText('3 trades · 09/15/2026')).toBeInTheDocument()
    expect(within(tile).getByTestId('batch-legs')).toHaveTextContent('AAA')
    expect(within(tile).getByTestId('batch-legs')).toHaveTextContent('BBB')
    expect(within(tile).getByTestId('batch-description')).toHaveTextContent('Rotated into staples.')
  })
})

describe('the lens is a field of cards, not a banner', () => {
  const committed = (over: Partial<DecisionRecord> = {}) => decision({
    id: 'c1', ideaId: 'tq-c1', symbol: 'MSFT', status: 'accepted',
    portfolioName: 'Tech & Consumer Growth', decidedAt: daysAgo(2),
    decisionNote: 'Added on the cloud reacceleration.',
    execution: { id: 'at-1', status: 'complete', completedAt: daysAgo(2), executedByName: 'Eric' },
    ...over,
  })

  it('names the book inside the card, never as a page-level label', () => {
    decisions = [committed()]
    render(<DecisionsWorkspace />)
    const lens = screen.getByTestId('decisions-lens')
    const tile = screen.getByTestId('decision-tile')
    // Said once, and inside the record it belongs to.
    expect(lens.textContent!.match(/Tech & Consumer Growth/g)).toHaveLength(1)
    expect(within(tile).getByTestId('decision-context')).toHaveTextContent('Tech & Consumer Growth')
  })

  it('offers the book as a control only where there is a choice', () => {
    decisions = [committed()]
    const one = render(<DecisionsWorkspace />)
    expect(one.queryByTestId('book-filter')).not.toBeInTheDocument()
    one.unmount()

    decisions = [committed(), committed({ id: 'c2', ideaId: 'tq-c2', portfolioId: 'p2', portfolioName: 'Global Equity' })]
    render(<DecisionsWorkspace />)
    expect(screen.getByTestId('book-filter')).toBeInTheDocument()
  })

  it('uses the shared gallery and its rank sizes, not a grid of its own', () => {
    decisions = [
      committed(),
      committed({ id: 'c2', ideaId: 'tq-c2', symbol: 'ORCL' }),
      committed({ id: 'c3', ideaId: 'tq-c3', symbol: 'NKE' }),
      committed({ id: 'c4', ideaId: 'tq-c4', symbol: 'CRM' }),
    ]
    render(<DecisionsWorkspace />)
    // The same gallery every other lens renders into...
    expect(screen.getByTestId('desktop-gallery')).toBeInTheDocument()
    // ...and the shared mosaic's own sizes, in order.
    expect(screen.getAllByTestId('decision-tile').map(t => t.getAttribute('data-size')))
      .toEqual(['hero', 'large', 'medium', 'medium'])
  })

  it('keeps work ahead of the record inside that one mosaic', () => {
    decisions = [
      committed(),
      decision({ id: 'owed', ideaId: 'tq-owed', symbol: 'AAA', decisionNote: null, decidedAt: daysAgo(1) }),
    ]
    render(<DecisionsWorkspace />)
    const order = screen.getAllByTestId('decision-tile')
    expect(order[0].textContent).toContain('AAA')
    expect(order[0].getAttribute('data-size')).toBe('hero')
    expect(order[1].textContent).toContain('MSFT')
  })
})

describe('the follow-up happens where it belongs', () => {
  const tabs: Array<Record<string, unknown>> = []
  const listen = (e: Event) => tabs.push((e as CustomEvent).detail)

  beforeEach(() => {
    tabs.length = 0
    window.addEventListener('decision-engine-action', listen)
    decisions = [decision({
      id: 'c1', ideaId: 'tq-c1', symbol: 'MSFT', status: 'accepted', portfolioId: 'p1',
      decidedAt: daysAgo(2), decisionNote: 'Added on the cloud reacceleration.',
      batch: { id: 'b-msft', name: '1 buy', description: 'test' },
      execution: { id: 'at-1', status: 'complete', completedAt: daysAgo(2), executedByName: 'Eric' },
    })]
    outcomeFacts = { 'tq-c1': { ...NO_OUTCOME_FACTS, executed: true, verdictLabel: 'Outcome not reviewed' } }
  })
  afterEach(() => window.removeEventListener('decision-engine-action', listen))

  it('sends the review to Outcomes, on this decision', async () => {
    const user = userEvent.setup()
    render(<DecisionsWorkspace />)
    await user.click(screen.getByTestId('decision-review-outcome'))
    expect(tabs).toEqual([{ id: 'outcomes', title: 'Outcomes', type: 'outcomes', data: { tradeQueueItemId: 'tq-c1' } }])
  })

  it('sends the committed act to Trade Book, as a batch', async () => {
    const user = userEvent.setup()
    render(<DecisionsWorkspace />)
    await user.click(screen.getByTestId('decision-open-trade-book'))
    expect(tabs).toEqual([{
      id: 'trade-book', title: 'Trade Book', type: 'trade-book',
      data: { portfolioId: 'p1', highlightBatchId: 'b-msft', highlightTradeIds: null },
    }])
  })

  it('never grows a chart or a reflection of its own', () => {
    render(<DecisionsWorkspace />)
    const lens = screen.getByTestId('decisions-lens')
    expect(within(lens).queryByTestId('decision-reflection')).not.toBeInTheDocument()
    expect(lens.querySelectorAll('svg.recharts-surface')).toHaveLength(0)
  })
})

/* ------------------------------------------------------ the pilot's seeds */

describe('the pilot’s seeded request, after graduation', () => {
  /** The seeder's AAPL request: pending, and nobody ever answered it. */
  const seeded = (over: Partial<DecisionRecord> = {}) => decision({
    id: 'seed-aapl', ideaId: 'tq-seed', symbol: 'AAPL', companyName: 'Apple',
    status: 'pending', decidedBy: null, decidedByName: null, decidedAt: null,
    requestedAt: daysAgo(3), isPilotSeed: true, ...over,
  })
  const mine = () => decision({
    id: 'mine', ideaId: 'tq-mine', symbol: 'ORCL', status: 'pending',
    decidedBy: null, decidedByName: null, decidedAt: null, requestedAt: daysAgo(2),
  })

  it('stops being work awaiting a decision, and stops being counted', () => {
    decisions = [seeded(), mine()]
    pilot.graduated = true
    render(<DecisionsWorkspace />)
    const rows = screen.getAllByTestId('decision-tile')
    expect(rows).toHaveLength(1)
    expect(within(rows[0]).getByText('ORCL')).toBeInTheDocument()
    expect(screen.queryByText('AAPL')).not.toBeInTheDocument()
    /*
     * The tally beside the heading is gone -- it restated a field the reader
     * can see, and on a lens about which few things matter the total is the
     * least useful number on the page. The FACT it was standing in for is
     * asserted directly above: one tile, and it is not the seeded one.
     */
    expect(screen.getAllByTestId('decision-tile')).toHaveLength(1)
  })

  it('is still the work while the pilot is running', () => {
    decisions = [seeded(), mine()]
    render(<DecisionsWorkspace />)
    expect(screen.getAllByTestId('decision-tile')).toHaveLength(2)
  })

  it('keeps a seeded request the reader actually decided', () => {
    // Bogey Cap's pilot ends on a seeded idea the reader decided and
    // executed. That is their decision, and it stays in the record.
    decisions = [seeded({
      id: 'seed-msft', symbol: 'MSFT', status: 'accepted',
      decidedBy: 'u1', decidedByName: 'Eric Lockenvitz', decidedAt: daysAgo(1),
      decisionNote: null,
    })]
    pilot.graduated = true
    render(<DecisionsWorkspace />)
    const rows = screen.getAllByTestId('decision-tile')
    expect(rows).toHaveLength(1)
    expect(within(rows[0]).getByText('MSFT')).toBeInTheDocument()
  })

  it('is never deleted: the record still opens by id', () => {
    decisions = [seeded(), mine()]
    pilot.graduated = true
    render(<DecisionsWorkspace focusObjectId="seed-aapl" />)
    expect(screen.getByTestId('decision-detail')).toBeInTheDocument()
  })
})

/* -------------------------------------------------- portfolio-scoped memory */

describe('the same idea in two books is two decisions', () => {
  beforeEach(() => {
    decisions = [
      decision({ id: 'core', portfolioId: 'p1', portfolioName: 'Large Cap Core', status: 'accepted', decidedAt: daysAgo(10) }),
      decision({ id: 'growth', portfolioId: 'p2', portfolioName: 'Large Cap Growth', status: 'withdrawn', decidedAt: daysAgo(11) }),
    ]
  })

  it('queues the one that owes a reason, not the one that was pulled', () => {
    /*
     * Both books are still scanned and both records still exist. Withdrawn
     * owes nothing: the requester pulled it before anyone ruled, so there is
     * no decision to explain.
     */
    render(<DecisionsWorkspace />)
    const rows = screen.getAllByTestId('decision-tile')
    expect(rows).toHaveLength(1)
    expect(within(rows[0]).getByText('Large Cap Core')).toBeInTheDocument()
    expect(rows[0]).toHaveAttribute('data-outcome', 'accepted')
  })

  it('scopes the index when one book is chosen', async () => {
    const user = userEvent.setup()
    render(<DecisionsWorkspace />)
    await user.click(screen.getByRole('button', { name: /All portfolios/ }))
    await user.click(screen.getByRole('option', { name: /Large Cap Core/ }))
    const rows = screen.getAllByTestId('decision-tile')
    expect(rows).toHaveLength(1)
    expect(within(rows[0]).getByText('Large Cap Core')).toBeInTheDocument()
  })

  it('narrows the record without stranding the reader', async () => {
    const user = userEvent.setup()
    render(<DecisionsWorkspace />)
    await user.click(screen.getByRole('button', { name: /All portfolios/ }))
    await user.click(screen.getByRole('option', { name: /Large Cap Core/ }))

    // Never a Growth decision left open under a Core filter.
    expect(screen.queryByTestId('decision-detail')).not.toBeInTheDocument()
    const rows = screen.getAllByTestId('decision-tile')
    expect(rows).toHaveLength(1)
    expect(within(rows[0]).getByText('Large Cap Core')).toBeInTheDocument()
  })
})

/* ----------------------------------------------------------- the Why module */

describe('a system string is never shown as reasoning', () => {
  it('gives a real reason the strongest treatment on the page', () => {
    decisions = [decision({ id: 'x', decisionNote: 'i like this idea, makes sense' })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    const why = screen.getByText('Why we decided').closest('section')!
    const quote = within(why).getByText(/i like this idea, makes sense/)
    expect(quote.tagName.toLowerCase()).toBe('blockquote')
    /*
     * Larger than anything else in its section, and unboxed: a border would
     * make it a panel among panels rather than the reason the record exists.
     *
     * Re-pointed from 21 to 18, which is where the agreed type scale puts
     * "the section that IS the object". The subject did not change -- the
     * quote still has to outrank its surroundings -- so the rank is now
     * asserted directly rather than left implicit behind one magic number.
     * Pinning 21 alone is why this case went green on a size that belonged
     * to no role at all.
     */
    expect(quote.className).toMatch(/text-\[18px\]/)
    const sizes = sizesWithin(why)
    /* Non-vacuity: the first draft of this selected on `[class*="text-["]`,
       which matched nothing in jsdom and passed happily while a sibling was
       injected at 20px. A rank assertion with no count behind it is the
       decoration this repo keeps paying for. */
    expect(sizes.length).toBeGreaterThan(2)
    expect(sizes.filter(n => n > 18)).toEqual([])
    expect(why.querySelector('[data-testid="desktop-module"]')).toBeNull()
    expect(screen.queryByText('Decision record')).not.toBeInTheDocument()
  })

  it('compresses the absence instead of giving it a hero box', () => {
    decisions = [decision({ id: 'x', decisionNote: 'Self-proposed via Trade Lab Execute' })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    expect(screen.getByText('Decision record')).toBeInTheDocument()
    expect(screen.getByText('No human rationale was captured.')).toBeInTheDocument()
    expect(screen.getByText(/written by the system, not a stated rationale/)).toBeInTheDocument()
    // Never dressed up as reasoning.
    expect(screen.queryByText('Why we decided')).not.toBeInTheDocument()
  })

  it('keeps the proposal rationale separately attributed', () => {
    decisions = [decision({ id: 'x', decisionNote: null, contextNote: 'get long pal' })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    expect(screen.getByText('Why it was proposed')).toBeInTheDocument()
    expect(screen.getByText(/get long pal/)).toBeInTheDocument()
    expect(screen.getByText(/Submitted by Seb Barbero/)).toBeInTheDocument()
    expect(screen.getByText(/the proposal rationale, not the decider/)).toBeInTheDocument()
    expect(screen.queryByText('Why we decided')).not.toBeInTheDocument()
  })

  it('shows the batch’s written rationale for a Trade Lab decision, as the batch’s', () => {
    /*
     * The pilot's executed trade: its own note is Trade Lab provenance, and the
     * reason the desk wrote is Trade Book's "Why this decision?" on the batch.
     */
    decisions = [decision({
      id: 'x',
      decisionNote: 'Self-proposed via Trade Lab Execute',
      execution: { id: 'at-1', status: 'complete', completedAt: daysAgo(1), executedByName: 'Pilot' },
      batch: { id: 'b-1', name: '1 buy · 09/14/2026', description: 'Adding on weakness ahead of the print.' },
    })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    const quote = screen.getByTestId('decision-batch-reason')
    expect(quote).toHaveTextContent('Adding on weakness ahead of the print.')
    expect(quote.closest('section')).toHaveTextContent('Why this decision?')
    expect(screen.getByText(/Written for the batch · 1 buy · 09\/14\/2026/)).toBeInTheDocument()
    // Not presented as the decision note, and the system string is not a reason.
    expect(screen.queryByText('Why we decided')).not.toBeInTheDocument()
    expect(screen.queryByText('No human rationale was captured.')).not.toBeInTheDocument()
  })

  it('does not treat a system-written batch description as the batch’s rationale', () => {
    decisions = [decision({
      id: 'x',
      decisionNote: 'Accepted via Trade Lab Execute',
      batch: { id: 'b-1', name: null, description: 'Auto-generated from Trade Lab' },
    })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    expect(screen.queryByTestId('decision-batch-reason')).not.toBeInTheDocument()
    expect(screen.getByText('No human rationale was captured.')).toBeInTheDocument()
  })

  it('keeps both apart when both exist', () => {
    decisions = [decision({
      id: 'x',
      decisionNote: 'i like this idea, makes sense',
      contextNote: 'We need to be 2% in this portfolio',
    })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    expect(screen.getByText('Why we decided')).toBeInTheDocument()
    expect(screen.getByText('Why it was proposed')).toBeInTheDocument()
    expect(screen.getByText(/Submitted by Seb Barbero/)).toBeInTheDocument()
  })
})

/* ------------------------------------------------------ then versus today */

describe('what we knew then is kept apart from what is true now', () => {
  const selected = (over: Partial<DecisionRecord> = {}) => {
    decisions = [decision({ id: 'x', ...over })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    return {
      then: screen.getByText('At the decision').closest('section')!,
      now: screen.getByText('Today').closest('section')!,
    }
  }

  it('names the framework facts that were never captured, quietly', () => {
    const { then } = selected()
    const note = within(then).getByText(/Historical framework not captured/)
    expect(note).toBeInTheDocument()
    /*
     * A footnote, not the loudest thing in the column it qualifies.
     *
     * Re-pointed from 10 to 11, the floor of the agreed type scale. 10 meant
     * "smaller than the smallest role", and this case is the reason that
     * mattered: it was pinning a size the scale had abolished, so the pass
     * that lifted the four sibling panes off the floor left this red and the
     * commit reported a green suite it had not re-run. The subject is
     * quietness, so what is asserted now is that nothing in this column is
     * smaller -- a claim 10 could never satisfy once 11 was the floor.
     */
    expect(note.className).toMatch(/text-\[11px\]/)
    const sizes = sizesWithin(then)
    expect(sizes.length).toBeGreaterThan(2)
    expect(sizes.filter(n => n < 11)).toEqual([])
  })

  it('shows a decision-time weight only where the snapshot recorded one', () => {
    const { then } = selected({ baselineWeight: 3.9 })
    expect(within(then).getByText('Weight then')).toBeInTheDocument()
    expect(within(then).getByText('3.9%')).toBeInTheDocument()
  })

  it('omits it rather than borrowing today’s weight', () => {
    detail = { currentWeightPct: 1.1 }
    const { then, now } = selected({ baselineWeight: null })
    expect(within(then).queryByText('Weight then')).not.toBeInTheDocument()
    expect(within(now).getByText('Weight now')).toBeInTheDocument()
    expect(within(now).getByText('1.1%')).toBeInTheDocument()
  })

  it('labels the current column as current', () => {
    const { now } = selected()
    expect(within(now).getByText('current state')).toBeInTheDocument()
    expect(within(now).getByText(/the state right now, not the state when the decision was made/))
      .toBeInTheDocument()
  })

  it('shows a decision-time price where one was captured', () => {
    detail = { priceAtDecision: 120.5, currentPrice: 46.86 }
    const { then, now } = selected()
    expect(within(then).getByText('Price then')).toBeInTheDocument()
    expect(within(now).getByText('Price now')).toBeInTheDocument()
  })

  it('omits it rather than borrowing today’s price', () => {
    detail = { currentPrice: 46.86 }
    const { then } = selected()
    expect(within(then).queryByText('Price then')).not.toBeInTheDocument()
  })

  it('states the outcome once, not four times, before the substance', () => {
    selected({ decidedByName: 'Eric Lockenvitz' })
    const detailEl = screen.getByTestId('decision-detail')
    const header = detailEl.firstElementChild as HTMLElement
    // The actor appears in the narrative sentence and nowhere else in the header.
    expect(within(header).getAllByText(/Eric Lockenvitz/)).toHaveLength(1)
  })
})

/* -------------------------------------------------------- what happened next */

describe('price after a decision carries no verdict', () => {
  const withPath = (rising: boolean) => {
    detail = { history: priceSeries(300, rising) }
    decisions = [decision({ id: 'x', decidedAt: daysAgo(160) })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    return screen.getByTestId('price-since-decision')
  }

  /*
   * ── Three cases rewritten, with the reason, because the rule changed ────
   *
   * They pinned a GREY line here: "does not paint a fall in critical red",
   * "does not paint a rise in success green", "draws the same ink either
   * way". The argument was that a red line beside a decision's own stated
   * reason is the picture calling it a bad call while the caption denies
   * doing so, and it is a good argument in isolation.
   *
   * It did not survive the lens it was in. The TILES in this gallery draw
   * the shared `TilePriceChart`, which is graded -- so a reader saw a red
   * NKE line on the card, opened it, and got a grey line of the same series
   * one click later. Reported twice as "the chart is not the same as the
   * other lenses", and the product owner called it, exactly as they called
   * the same question for the tile charts a pass earlier.
   *
   * What these cases were really protecting is that the card and the
   * workspace cannot disagree about one series, so that is what they assert
   * now -- in the direction the product went. The neutral mode still exists
   * and `DecisionPath`, which draws the decision rather than the market,
   * still uses it.
   */
  it('grades the line the same way the card that opened it does', () => {
    const inkOf = (el: HTMLElement) => el.querySelector('svg')!.getAttribute('class') ?? ''
    expect(inkOf(withPath(false))).toMatch(/text-rose-/)

    const up = (() => {
      detail = { history: priceSeries(300, true) }
      decisions = [decision({ id: 'y', decidedAt: daysAgo(160) })]
      const { container } = render(<DecisionsWorkspace selectedDecisionId="y" />)
      return container.querySelector('[data-testid="price-since-decision"] svg')!
        .getAttribute('class') ?? ''
    })()
    expect(up).toMatch(/text-emerald-/)
  })

  it('takes the hue from the same sign the figure takes', () => {
    // The one thing that must never drift: a green line over a negative
    // number. Both come off `w.changePct >= 0` in the shared chart.
    const chart = withPath(false)
    expect(within(chart).getByText(/^-\d/)).toBeInTheDocument()
    expect(chart.querySelector('svg')!.getAttribute('class')).toMatch(/rose/)
    expect(chart.querySelector('svg')!.getAttribute('class')).not.toMatch(/emerald/)
  })

  it('keeps the sign on the number, because the sign is a fact', () => {
    const chart = withPath(false)
    expect(within(chart).getByText(/^-\d/)).toBeInTheDocument()
    expect(within(chart).getByText(/^-\d/).textContent).toMatch(/^-\d+\.\d%$/)
  })

  /*
   * The anchor is named on the x-axis now, not floated on the plot.
   *
   * `DECIDED` was 8px of letter-spaced capitals riding on the line at x=0,
   * the least legible thing the old chart drew. The shared plot states the
   * anchor where a reader looks for it -- on the axis, beside the date the
   * window actually starts at -- so the assertion follows the word rather
   * than the typography, and gains the date it never checked.
   */
  it('anchors at the decision only when history reaches it', () => {
    const chart = withPath(false)
    expect(screen.getByText('Price after decision')).toBeInTheDocument()
    expect(chart.textContent).toMatch(/decided · \w+ \d+, \d{4}/)
    expect(screen.getByText(/Not a verdict on the decision/)).toBeInTheDocument()
  })

  it('says how long the window is, and from when', () => {
    // The axis is the part of this plot the old one had nothing of: a window
    // whose span the reader had to guess from the pixel width.
    const chart = withPath(false)
    expect(chart.textContent).toContain('d since decision')
    expect(chart.querySelectorAll('[data-tick]').length).toBeGreaterThan(1)
  })

  it('refuses the claim when history starts after the decision', () => {
    detail = { history: priceSeries(30, false) }
    decisions = [decision({ id: 'x', decidedAt: daysAgo(400) })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    expect(screen.getByText('Price over available history')).toBeInTheDocument()
    expect(screen.queryByText('DECIDED')).not.toBeInTheDocument()
  })

  /*
   * The lens's private slicer claimed a since-decision move for a decision
   * the price cache had not reached yet, because `Math.max(0, findIndex(...))`
   * turned "no close after the anchor" into "start at the beginning". The
   * caption said "Price after decision", the axis said the window began at
   * the decision, and the figure was the whole series' move. The cache trails
   * by design, so this was every recent decision.
   */
  it('refuses the claim when the cache ends before the decision', () => {
    detail = { history: priceSeries(300, false) }   // ends today-ish, starts 300d back
    decisions = [decision({ id: 'x', decidedAt: new Date(NOW + 2 * 86_400_000).toISOString() })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    expect(screen.getByText('Price over available history')).toBeInTheDocument()
    expect(screen.queryByText('Price after decision')).not.toBeInTheDocument()
    const chart = screen.getByTestId('price-since-decision').textContent ?? ''
    expect(chart).not.toMatch(/decided · /)
    // Nor anywhere else on the plot. The figure beside the percentage read
    // "from decided" while the caption two inches away refused the claim.
    expect(chart).not.toContain('from decided')
  })

  it('draws the plot at the size it is measured, not stretched to fit', () => {
    /*
     * The old plot was a 340x92 viewBox with `preserveAspectRatio="none"`,
     * rendered 636px wide on the live pane: 1.87x across against 1.0x down,
     * so the end dot painted as an ellipse and the dashes came out 1.87x
     * longer than every other dash on the screen. The shared plot measures
     * its own box and draws 1:1.
     */
    const svg = withPath(false).querySelector('svg')!
    expect(svg.getAttribute('preserveAspectRatio')).toBeNull()
    // 204 is Research's height for the same slot, taken deliberately rather
    // than a number of this lens's own.
    expect(svg.getAttribute('viewBox')).toMatch(/^0 0 \d+ 204$/)
  })

  it('still dates the record when there is no price to draw', () => {
    /*
     * The chronology was a child of `{win && ...}`, so a record with no
     * cached closes -- every decision taken since the cache last ran -- lost
     * its dates along with its chart. When it was proposed, when it was
     * answered and when it executed are facts about the record; they do not
     * depend on a price series existing.
     */
    detail = {}
    decisions = [decision({
      id: 'x', status: 'accepted', requestedAt: daysAgo(12), decidedAt: daysAgo(10),
      decidedByName: 'Eric', requestedByName: 'Seb',
    })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    const chron = screen.getByTestId('decision-chronology')
    expect(within(chron).getByText(/Proposed by Seb/)).toBeInTheDocument()
    expect(within(chron).getByText(/Accepted by Eric/)).toBeInTheDocument()
    expect(screen.queryByTestId('price-since-decision')).not.toBeInTheDocument()
  })

  it('renders no module at all when nothing followed', () => {
    detail = {}
    decisions = [decision({ id: 'x' })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    expect(screen.queryByTestId('price-since-decision')).not.toBeInTheDocument()
    expect(screen.queryByText('What happened next')).not.toBeInTheDocument()
  })

  it('keeps the chronology readable beside the chart', () => {
    detail = { history: priceSeries(300, false) }
    decisions = [decision({
      id: 'x', decidedAt: daysAgo(160),
      execution: { id: 'at', status: 'complete', completedAt: daysAgo(159), executedByName: 'Eric' },
    })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    const chron = screen.getByTestId('decision-chronology')
    expect(within(chron).getByText(/Proposed by/)).toBeInTheDocument()
    expect(within(chron).getByText(/Accepted by/)).toBeInTheDocument()
    expect(within(chron).getByText(/Executed by/)).toBeInTheDocument()
  })

  it('says plainly when an accepted decision was never executed', () => {
    detail = { history: priceSeries(300, true) }
    decisions = [decision({ id: 'x', status: 'accepted', decidedAt: daysAgo(160), execution: null })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    expect(screen.getAllByText(/No execution is recorded/).length).toBeGreaterThan(0)
  })
})

/* ----------------------------------------------------------------- routing */

describe('navigating and routing', () => {
  it('switches decision without leaving the workspace', async () => {
    const user = userEvent.setup()
    decisions = [
      decision({ id: 'a', symbol: 'AAA', decidedAt: daysAgo(10) }),
      decision({ id: 'b', symbol: 'BBB', decidedAt: daysAgo(20) }),
    ]
    render(<DecisionsWorkspace />)
    // Longest waiting first, so 'b' leads and 'a' is second.
    await user.click(screen.getAllByTestId('decision-tile')[1])
    // Switching happens by rotating in the deck, which asks for the next
    // record rather than opening one here.
    expect(opened[opened.length - 1]!.target.objectId).toBe('a')
    // The rail is the queue in the queue's order: 'b' waited longer.
    expect(opened[opened.length - 1]!.rail.map((c: any) => c.id)).toEqual(['b', 'a'])
  })

  it('enriches only the decision the deck expanded', () => {
    decisions = [
      decision({ id: 'a', decidedAt: daysAgo(10) }),
      decision({ id: 'b', decidedAt: daysAgo(20) }),
    ]
    const { rerender } = render(<DecisionsWorkspace />)
    expect(detailRequestedFor).toHaveLength(0)
    rerender(<DecisionsWorkspace focusObjectId="a" />)
    expect(new Set(detailRequestedFor)).toEqual(new Set(['a']))
  })

  it('opens the asset itself, on the exact name', async () => {
    const user = userEvent.setup()
    decisions = [decision({ id: 'x', assetId: 'a-orcl' })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    await user.click(screen.getByRole('button', { name: /Review the case today/ }))

    // The case lives on the asset, and that is a tab of its own -- not the
    // Research lens standing in as a waypoint.
    const tab = tabEvents.at(-1)!.detail
    expect(tab.id).toBe('a-orcl')
    expect(tab.type).toBe('asset')
    expect(tab.data.focus).toBe('research')
    expect(tab.data.origin).toBe('decisions')
  })

  /*
   * "Open the idea" has had three destinations, and the first two were wrong.
   *
   * It first fired an `ideas-v2` tab descriptor unconditionally, which opened
   * a SECOND Dashboard tab showing the same shell -- the reader's report, word
   * for word: "it opens another tab that shows the same workspace screen."
   *
   * It then moved the Ideas LENS in place, and two cases here asserted that:
   * "moves to the idea in place when a lens is mounted to receive it" and
   * "falls back to a tab, on the exact idea, when nothing is mounted". They
   * are rewritten rather than deleted because the behaviour they pinned was
   * real and deliberate; it was simply the wrong destination. The Ideas lens
   * is a gallery for FINDING work, and a reader pressing "Open the idea" has
   * already found it.
   *
   * The destination now is the Idea Pipeline with the idea's own detail modal
   * open, which is where an idea is actually worked. That is a top-level tab,
   * and correctly so: the Pipeline is a different screen, not a lens of the
   * one the reader is on.
   */
  it('sends the reader to the Idea Pipeline with that idea open', async () => {
    const user = userEvent.setup()
    decisions = [decision({ id: 'x', ideaId: 'tq-9' })]
    const seen: Array<{ type: string; detail: Record<string, unknown> }> = []
    const record = (e: Event) => seen.push({ type: e.type, detail: (e as CustomEvent).detail })
    window.addEventListener(OPEN_IDEA_EVENTS.tab, record)
    window.addEventListener(OPEN_IDEA_EVENTS.modal, record)
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    await user.click(screen.getByRole('button', { name: 'Open the idea' }))

    // The modal event is deliberately a frame late, so the Pipeline has
    // mounted its listener before it arrives. Waiting is the point.
    await waitFor(() => expect(seen).toHaveLength(2))
    window.removeEventListener(OPEN_IDEA_EVENTS.tab, record)
    window.removeEventListener(OPEN_IDEA_EVENTS.modal, record)

    expect(seen.map(e => e.type)).toEqual([OPEN_IDEA_EVENTS.tab, OPEN_IDEA_EVENTS.modal])
    expect(seen[0].detail.selectedTradeId).toBe('tq-9')
    expect(seen[0].detail.openIdeaDetail).toBe(true)
    expect(seen[1].detail.tradeId).toBe('tq-9')
  })

  it('asks for no Ideas lens and no second Dashboard tab', async () => {
    const user = userEvent.setup()
    decisions = [decision({ id: 'x', ideaId: 'tq-9' })]
    /*
     * Subscribed through the real seam, not a raw listener: `openIdea` only
     * reports itself taken when a genuine subscriber claims it, so this is
     * the probe that would catch the lens route coming back.
     */
    const claimed: string[] = []
    const off = subscribeToOpenIdea(r => claimed.push(r.ideaId))
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    await user.click(screen.getByRole('button', { name: 'Open the idea' }))
    off()

    expect(claimed).toEqual([])
    expect(tabEvents.some(e => e.detail?.id === 'ideas-v2')).toBe(false)
  })

  it('binds Ask AI to the decision, its book and its outcome', async () => {
    const user = userEvent.setup()
    decisions = [decision({ id: 'x', portfolioId: 'p2', portfolioName: 'Large Cap Growth' })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    await user.click(screen.getByRole('button', { name: 'Ask AI' }))

    const [view, target] = openEngagement.mock.calls[0]
    expect(view).toBe('ai')
    expect(target.objectId).toBe('a-orcl')
    expect(target.portfolioId).toBe('p2')
    expect(target.origin.itemId).toBe('x')
  })

  it('shows Ask AI as an action, not as a number', () => {
    decisions = [decision({ id: 'x' })]
    render(<DecisionsWorkspace selectedDecisionId="x" />)
    const btn = screen.getByRole('button', { name: 'Ask AI' })
    // The old "Ask AI 7" was contextChips.length — an implementation detail.
    expect(btn.textContent?.trim()).toBe('Ask AI')
  })
})

/* ----------------------------------------------------------------- outcomes */

describe('outcome chips are categories, not grades', () => {
  it('uses no severity colour for a settled outcome', () => {
    /*
     * Withdrawn drops out of this case because a withdrawal owes no reason
     * and so never queues -- not because its treatment changed. The rule
     * under test is unchanged: an outcome is a category, and categories are
     * not graded.
     */
    decisions = [
      decision({ id: 'a', status: 'accepted', symbol: 'AAA', decidedAt: daysAgo(5) }),
      decision({ id: 'b', status: 'rejected', symbol: 'BBB', decidedAt: daysAgo(6) }),
    ]
    render(<DecisionsWorkspace />)
    for (const label of ['Accepted', 'Declined']) {
      const chip = screen.getAllByText(label)[0]
      expect(chip.className).not.toMatch(/rose|amber|emerald|red-|green-/)
    }
  })

  it('keeps blue for the one genuinely live state', () => {
    decisions = [decision({ status: 'pending', decidedAt: null, decidedByName: null })]
    render(<DecisionsWorkspace />)
    expect(screen.getAllByText('Awaiting decision')[0].className).toMatch(/blue/)
  })
})

/**
 * Hero is earned, and the track has to have something to draw.
 *
 * Recency hands the newest record the hero slot; recency does not know whether
 * that record has anything to put in it. A one-day decision with no captured
 * price and a complete record was 64px of reserved visual over a claim and two
 * figures -- the oversized, whitespace-heavy card this pass is about.
 */
/*
 * ── Why every date in this block is relative ──────────────────────────────
 *
 * These nine fixtures used absolute instants in September 2026. Every one of
 * them means an INTERVAL -- requested four days before the answer, filled the
 * same day, one record older than another -- and none of them means a
 * calendar date. But the lens only shows a committed decision for
 * `RECENT_DAYS` (60) after it was decided, measured against the real clock,
 * so a fixed fixture walks out of the window while the assertion stays
 * behind.
 *
 * It did exactly that. `decidedAt: '2026-09-14T10:00:00Z'` left the window at
 * 2026-11-13T10:00:00Z; CI passed at 04:54Z that morning and failed at
 * 15:23Z the same afternoon, on a documentation commit that touched no code.
 * The two cases that assert a tile is PRESENT failed. Worse, the two that
 * assert something is ABSENT had already gone quietly vacuous -- an empty
 * board satisfies them -- and would never have failed at all.
 *
 * Relative dates keep the intervals, which are the subject, and keep the
 * record inside the window, which is the precondition.
 */
describe('the hero slot is earned by having something to fill it', () => {
  beforeEach(() => { decisions = []; outcomeFacts = {} })

  const committed = (over: Partial<DecisionRecord> = {}) => decision({
    id: 'c1', ideaId: 'tq-c1', symbol: 'MSFT', status: 'accepted',
    decidedAt: daysAgo(2), decisionNote: 'Added on the cloud reacceleration.',
    execution: { id: 'at-1', status: 'complete', completedAt: daysAgo(2), executedByName: 'Eric Lockenvitz' },
    ...over,
  })

  /* Requested, decided and filled on the same day is three marks on top of
     each other and "0d" twice. The lengths ARE the finding; with no lengths
     there is no finding. */
  it('does not draw the track when every interval is zero', () => {
    const sameDay = daysAgo(10)
    decisions = [committed({
      requestedAt: sameDay, decidedAt: sameDay,
      execution: { id: 'e', status: 'completed', completedAt: sameDay, executedByName: 'PM' },
    })]
    render(<DecisionsWorkspace />)
    expect(screen.queryByTestId('decision-path')).not.toBeInTheDocument()
  })

  it('draws the track once one interval is real', () => {
    const decidedTen = daysAgo(10)
    decisions = [committed({
      requestedAt: daysAgo(14),
      decidedAt: decidedTen,
      execution: { id: 'e', status: 'completed', completedAt: decidedTen, executedByName: 'PM' },
      // No symbol, so no price series and no price column. The track is the
      // FALLBACK object, and this is what still exercises it.
      symbol: null,
    })]
    render(<DecisionsWorkspace />)
    expect(screen.getByTestId('decision-path')).toBeInTheDocument()
  })

  /* The band is a ceiling, not an allocation: a record with no object takes
     `large`, which is the same width and less height. Order is untouched. */
  it('demotes the newest record out of hero when it has no object to draw', () => {
    const sameDay = daysAgo(10)
    // Nothing cached for the name, so there is no move and no chart either --
    // which is the real case this covers: COIN, CLOV, CROX, GH, LRCX, PARA
    // and TGT all have zero rows in `price_history_cache`.
    tileCloses = []
    decisions = [committed({
      requestedAt: sameDay, decidedAt: sameDay,
      sizingWeight: null, baselineWeight: null,
      execution: { id: 'e', status: 'completed', completedAt: sameDay, executedByName: 'PM' },
    })]
    render(<DecisionsWorkspace />)
    expect(screen.getByTestId('decision-tile')).toHaveAttribute('data-size', 'large')
  })

  it('keeps hero where the record does have one', () => {
    decisions = [committed({
      requestedAt: daysAgo(14), decidedAt: daysAgo(10),
      execution: { id: 'e', status: 'completed', completedAt: daysAgo(9), executedByName: 'PM' },
    })]
    render(<DecisionsWorkspace />)
    expect(screen.getByTestId('decision-tile')).toHaveAttribute('data-size', 'hero')
  })

  /* Demotion must not reorder: the newest record is still the first tile. */
  it('changes how much room the newest record gets, never which record is newest', () => {
    const sameDay = daysAgo(10)
    tileCloses = []
    decisions = [
      committed({ id: 'new', ideaId: 'tq-new', requestedAt: sameDay, decidedAt: sameDay,
        sizingWeight: null, baselineWeight: null,
        execution: { id: 'e1', status: 'completed', completedAt: sameDay, executedByName: 'PM' } }),
      /* Older than the newest, and still inside `RECENT_DAYS` -- otherwise it
         is filtered off the board and "the newest record is still the first
         tile" is a claim about a list of one. With the old absolute date it
         WAS a list of one. */
      committed({ id: 'old', ideaId: 'tq-old', decidedAt: daysAgo(30) }),
    ]
    render(<DecisionsWorkspace />)
    const tiles = screen.getAllByTestId('decision-tile')
    expect(tiles[0]).toHaveAttribute('data-size', 'large')
    expect(tiles[0].textContent).toContain('MSFT')
  })
})

/** Contrast carries condition and direction, and only those. */
describe('the tile inks what matters', () => {
  beforeEach(() => { decisions = []; outcomeFacts = {} })

  const committed = (over: Partial<DecisionRecord> = {}) => decision({
    id: 'c1', ideaId: 'tq-c1', symbol: 'MSFT', status: 'accepted',
    decidedAt: daysAgo(2), decisionNote: 'Added on the cloud reacceleration.',
    execution: { id: 'at-1', status: 'complete', completedAt: daysAgo(2), executedByName: 'Eric Lockenvitz' },
    ...over,
  })

  /*
   * Asserted at the source, deliberately.
   *
   * The verdict line it lives on is gated on `situation.klass === 'recent'` --
   * a pre-existing gate this pass did not touch and does not want to widen, so
   * most fixtures never render it and a DOM test would be testing the gate
   * rather than the ink. What matters here is the branch: an unreviewed
   * outcome is the one condition on a committed record that asks the reader
   * for something, so it is enclosed and tinted; every other verdict stays
   * grey, because a gallery where each label is coloured says nothing.
   */
  it('tints an unreviewed outcome and leaves a reviewed one quiet', () => {
    const ws = readFileSync(
      path.join(process.cwd(), 'src/components/decisions-v2/DecisionsWorkspace.tsx'), 'utf8')
    const line = ws.slice(ws.indexOf('data-testid="decision-state"'))
    const branch = line.slice(0, line.indexOf('</p>'))
    expect(branch).toContain('facts.reviewed ? (')
    expect(branch).toContain('text-gray-500')
    expect(branch).toContain('decision-verdict-chip')
    expect(branch).toContain('bg-amber-50')
  })

  /*
   * ── "Decided" on a decision nobody has made ───────────────────────────
   *
   * Measured on staging as the Brightwater PM: NVDA's card read
   * "AWAITING DECISION ... ASKED FOR 8.00% ... DECIDED Dec 1, 26 · 17d ago".
   * Dec 1 is the day David Mitchell RAISED it. `when` is
   * `decidedAt ?? requestedAt`, and the caption was 'Decided' unless a fill
   * existed -- so the one item sitting in the PM's own queue reported itself
   * as settled 17 days ago.
   */
  describe('the date caption names the state it is in', () => {
    const open = (over: Partial<DecisionRecord> = {}) => decision({
      id: 'open-1', ideaId: 'tq-open', symbol: 'NVDA', status: 'pending',
      action: 'add', decidedAt: null, decidedBy: null, decidedByName: null,
      requestedAt: daysAgo(17), sizingWeight: 8, execution: null, batch: null,
      ...over,
    })

    it('says Raised, not Decided, while a request is still waiting', () => {
      decisions = [open()]
      render(<DecisionsWorkspace />)
      const tile = screen.getAllByTestId('decision-tile')[0]
      expect(within(tile).getByText('Raised')).toBeInTheDocument()
      expect(within(tile).queryByText('Decided')).not.toBeInTheDocument()
    })

    it('says Decided once somebody has answered it', () => {
      decisions = [open({ status: 'accepted', decidedAt: daysAgo(2), decidedByName: 'Emily Thompson' })]
      render(<DecisionsWorkspace />)
      const tile = screen.getAllByTestId('decision-tile')[0]
      expect(within(tile).getByText('Decided')).toBeInTheDocument()
      expect(within(tile).queryByText('Raised')).not.toBeInTheDocument()
    })

    it('says Filled once the trade is complete', () => {
      decisions = [open({
        status: 'accepted', decidedAt: daysAgo(2),
        execution: { id: 'at-9', status: 'complete', completedAt: daysAgo(1), executedByName: 'Eric Lockenvitz' },
      })]
      render(<DecisionsWorkspace />)
      const tile = screen.getAllByTestId('decision-tile')[0]
      expect(within(tile).getByText('Filled')).toBeInTheDocument()
      expect(within(tile).queryByText('Decided')).not.toBeInTheDocument()
    })
  })

  it('inks the stance by direction, not by severity', () => {
    decisions = [committed({ action: 'buy' })]
    const { unmount } = render(<DecisionsWorkspace />)
    expect(screen.getByTestId('decision-stance').className).toContain('emerald')
    unmount()

    decisions = [committed({ action: 'sell' })]
    render(<DecisionsWorkspace />)
    expect(screen.getByTestId('decision-stance').className).toContain('rose')
  })
})
