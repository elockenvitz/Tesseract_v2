/**
 * The corporate-action warning, asserted by what it RENDERS.
 *
 * ── Why these assertions are on the DOM and not on the model ─────────────
 *
 * The model already has its own suite. What that suite cannot prove is the
 * thing that actually went wrong: `registryOk` was computed correctly for
 * weeks and reached no screen. A passing model test would have looked
 * identical the whole time.
 *
 * So every case below renders and then asks what a reader would see. In
 * particular `unverified` and `affected` must be DISTINGUISHABLE, because
 * telling a user "we could not check" in the same voice as "this is wrong"
 * trains them to treat both as noise.
 */
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'

import {
  AffectedRowMarker,
  ValuationReliabilityChip,
} from '../ValuationReliabilityChip'
import { assessValuationReliability } from '../../../lib/portfolio/valuation-reliability'
import type { Book, Position } from '../../../lib/portfolio/holdings'

function position(over: Partial<Position> = {}): Position {
  return {
    portfolioId: 'p1',
    assetId: 'a-aapl',
    symbol: 'AAPL',
    companyName: 'Apple Inc.',
    sector: 'Information Technology',
    shares: 100,
    price: 200,
    avgCost: 150,
    marketValue: 20000,
    weightPct: 100,
    asOf: '2026-12-04',
    isCash: false,
    priceOrigin: 'stored_close',
    priceAsOf: '2026-12-04',
    priceFreshness: 'current',
    priceAgeDays: 1,
    priceConcern: null,
    priced: true,
    basisCompatibility: 'compatible',
    basisCode: 'ok_no_known_event',
    ...over,
  } as Position
}

function book(positions: Position[]): Book {
  const unpriced = positions.filter(p => !p.isCash && !p.priced)
  return {
    portfolioId: 'p1',
    positions,
    totalValue: positions.reduce((t, p) => t + p.marketValue, 0),
    cashValue: 0,
    cashPct: 0,
    positionCount: positions.length,
    asOf: '2026-12-04',
    valuationComplete: unpriced.length === 0,
    unpricedCount: unpriced.length,
    unpricedAssetIds: unpriced.map(p => p.assetId),
    oldestMarkAsOf: '2026-12-04',
  } as Book
}

const ROKU = position({
  assetId: 'a-roku',
  symbol: 'ROKU',
  marketValue: 0,
  weightPct: 0,
  priced: false,
  basisCompatibility: 'incompatible',
  basisCode: 'unapplied_corporate_action',
})

const chip = () => screen.queryByTestId('valuation-reliability-chip')

describe('a clean book shows nothing at all', () => {
  it('renders no chip when the registry answered and nothing is outstanding', () => {
    const r = assessValuationReliability({ book: book([position()]), registryOk: true })
    render(<ValuationReliabilityChip reliability={r} />)
    expect(chip()).toBeNull()
  })
})

describe('a registry outage is visible and is not mistaken for good news', () => {
  const r = () => assessValuationReliability({ book: book([position()]), registryOk: false })

  it('renders a chip', () => {
    render(<ValuationReliabilityChip reliability={r()} />)
    expect(chip()).not.toBeNull()
    expect(chip()?.textContent).toBe('Unverified')
  })

  it('explains in the tooltip that nothing is confirmed', () => {
    render(<ValuationReliabilityChip reliability={r()} />)
    const title = chip()?.getAttribute('title') ?? ''
    expect(title).toMatch(/verification is unavailable/i)
    expect(title).toMatch(/Nothing is confirmed either/)
  })

  it('never says the book is verified or clear', () => {
    render(<ValuationReliabilityChip reliability={r()} />)
    const text = `${chip()?.textContent} ${chip()?.getAttribute('title')}`
    expect(text).not.toMatch(/\bverified\b/i)
    expect(text).not.toMatch(/\bclear\b/i)
  })
})

describe('a named corporate action looks different from an outage', () => {
  const affectedR = () =>
    assessValuationReliability({ book: book([position(), ROKU]), registryOk: true })
  const outageR = () =>
    assessValuationReliability({ book: book([position()]), registryOk: false })

  it('renders its own label', () => {
    render(<ValuationReliabilityChip reliability={affectedR()} />)
    expect(chip()?.textContent).toBe('Corporate action')
  })

  it('carries a different level, so the two cannot be styled alike by accident', () => {
    const { unmount } = render(<ValuationReliabilityChip reliability={affectedR()} />)
    const affectedLevel = chip()?.getAttribute('data-level')
    unmount()
    render(<ValuationReliabilityChip reliability={outageR()} />)
    const outageLevel = chip()?.getAttribute('data-level')
    expect(affectedLevel).toBe('affected')
    expect(outageLevel).toBe('unverified')
    expect(affectedLevel).not.toBe(outageLevel)
  })

  it('is rendered in a visibly different colour from the outage chip', () => {
    const { unmount } = render(<ValuationReliabilityChip reliability={affectedR()} />)
    const affectedClass = chip()?.className ?? ''
    unmount()
    render(<ValuationReliabilityChip reliability={outageR()} />)
    const outageClass = chip()?.className ?? ''
    expect(affectedClass).not.toBe(outageClass)
  })

  it('names the symbol and says the total is provisional', () => {
    render(<ValuationReliabilityChip reliability={affectedR()} />)
    const title = chip()?.getAttribute('title') ?? ''
    expect(title).toMatch(/ROKU/)
    expect(title).toMatch(/provisional/)
    expect(title).toMatch(/partial sum/)
  })
})

describe('an unpriced holding is qualified without being called a corporate action', () => {
  it('reports the count, not an event', () => {
    const unpriced = position({
      assetId: 'a-avb',
      symbol: 'AVB',
      marketValue: 0,
      priced: false,
      basisCode: 'price_basis_unknown',
      basisCompatibility: 'unknown',
    })
    const r = assessValuationReliability({ book: book([position(), unpriced]), registryOk: true })
    render(<ValuationReliabilityChip reliability={r} />)
    expect(chip()?.textContent).toBe('1 unpriced')
    expect(chip()?.getAttribute('title')).not.toMatch(/corporate action/i)
  })
})

describe('the affected row marker', () => {
  it('names the holding and says its value is unknown, not zero', () => {
    render(<AffectedRowMarker symbol="ROKU" />)
    const marker = screen.getByTestId('affected-row-marker')
    expect(marker.textContent).toBe('Corporate action')
    const title = marker.getAttribute('title') ?? ''
    expect(title).toMatch(/^ROKU has a verified corporate action/)
    expect(title).toMatch(/unknown, not zero/)
  })

  it('reads sensibly when the row has no symbol', () => {
    render(<AffectedRowMarker symbol={null} />)
    const title = screen.getByTestId('affected-row-marker').getAttribute('title') ?? ''
    expect(title).toMatch(/^This holding has a verified corporate action/)
  })

  it('says the holding is excluded from the total rather than leaving it implied', () => {
    render(<AffectedRowMarker symbol="ROKU" />)
    const title = screen.getByTestId('affected-row-marker').getAttribute('title') ?? ''
    expect(title).toMatch(/excluded from the\s+book total/)
  })
})

describe('no em dashes reach the user', () => {
  /*
   * A project rule, and worth a test rather than a review habit: these
   * strings are app copy, tooltips included.
   */
  it('holds none in any rendered chip or marker', () => {
    const states = [
      assessValuationReliability({ book: book([position(), ROKU]), registryOk: true }),
      assessValuationReliability({ book: book([position()]), registryOk: false }),
      assessValuationReliability({
        book: book([position(), position({ assetId: 'x', priced: false, marketValue: 0 })]),
        registryOk: true,
      }),
    ]
    for (const r of states) {
      const { unmount } = render(<ValuationReliabilityChip reliability={r} />)
      const el = chip()
      expect(`${el?.textContent}${el?.getAttribute('title')}`).not.toContain('—')
      unmount()
    }
    render(<AffectedRowMarker symbol="ROKU" />)
    const m = screen.getByTestId('affected-row-marker')
    expect(`${m.textContent}${m.getAttribute('title')}`).not.toContain('—')
  })
})
