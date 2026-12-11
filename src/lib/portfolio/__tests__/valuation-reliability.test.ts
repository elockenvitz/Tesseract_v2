/**
 * The corporate-action reliability model.
 *
 * ── What this suite is actually defending ────────────────────────────────
 *
 * One specific failure: **unknown rendering as clear.** When the registry
 * cannot be reached, `fetchUnappliedEvents` returns an EMPTY set of affected
 * symbols, and an empty set is indistinguishable from good news unless
 * something keeps the two apart. That collapse is how ROKU sat at an undated
 * $68.50 for 35 days after Fox acquired it, with a purpose-built safeguard
 * in the codebase the whole time.
 *
 * So the cases below are weighted towards the states that LOOK fine and are
 * not, and towards the arithmetic consequence that is easy to miss: an
 * affected line is refused a valuation, so the book total is short, so every
 * weight in the book is overstated, including weights of positions that are
 * perfectly fine.
 */
import { describe, it, expect } from 'vitest'

import {
  assessValuationReliability,
  isAffectedRow,
  type ValuationReliability,
} from '../valuation-reliability'
import type { Book, Position } from '../holdings'

/** A priced, unremarkable position. Overridable field by field. */
function position(over: Partial<Position> = {}): Position {
  return {
    portfolioId: 'p1',
    assetId: over.assetId ?? 'a-aapl',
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

/** A line the authority refused on registry evidence. */
function affected(over: Partial<Position> = {}): Position {
  return position({
    assetId: 'a-roku',
    symbol: 'ROKU',
    companyName: 'Roku, Inc.',
    // Refused: value and weight are 0 because nothing could be said, NOT
    // because the holding is worthless.
    marketValue: 0,
    weightPct: 0,
    priced: false,
    basisCompatibility: 'incompatible',
    basisCode: 'unapplied_corporate_action',
    ...over,
  })
}

/** A line nothing could price, for a reason unrelated to a corporate action. */
function unpriced(over: Partial<Position> = {}): Position {
  return position({
    assetId: 'a-avb',
    symbol: 'AVB',
    marketValue: 0,
    weightPct: 0,
    priced: false,
    basisCompatibility: 'unknown',
    basisCode: 'price_basis_unknown',
    ...over,
  })
}

function book(over: Partial<Book> = {}): Book {
  const positions = over.positions ?? [position()]
  const unpricedPositions = positions.filter(p => !p.isCash && !p.priced)
  return {
    portfolioId: 'p1',
    positions,
    totalValue: positions.reduce((t, p) => t + p.marketValue, 0),
    cashValue: 0,
    cashPct: 0,
    positionCount: positions.filter(p => !p.isCash).length,
    asOf: '2026-12-04',
    valuationComplete: unpricedPositions.length === 0,
    unpricedCount: unpricedPositions.length,
    unpricedAssetIds: unpricedPositions.map(p => p.assetId),
    oldestMarkAsOf: '2026-12-04',
    ...over,
  } as Book
}

describe('unknown must never render as clear', () => {
  it('reports unverified when the registry did not answer, even with a perfect book', () => {
    const r = assessValuationReliability({ book: book(), registryOk: false })
    expect(r.level).toBe('unverified')
    expect(r.registryOk).toBe(false)
    expect(r.chip).toBe('Unverified')
    expect(r.note).toMatch(/verification is unavailable/i)
  })

  it('says plainly that nothing is known AND nothing is wrong, not one or the other', () => {
    const r = assessValuationReliability({ book: book(), registryOk: false })
    expect(r.note).toMatch(/No problem is known/)
    expect(r.note).toMatch(/Nothing is confirmed either/)
    expect(r.affectedSymbols).toEqual([])
  })

  it('does NOT call an unverified book provisional when every line was valued', () => {
    /*
     * A failed registry read changes no number. Every line was valued exactly
     * as it would have been; what is missing is the confirmation. Marking the
     * total provisional here would cry wolf on every book during an outage
     * and train the reader to ignore the label that matters.
     */
    const r = assessValuationReliability({ book: book(), registryOk: false })
    expect(r.totalIsProvisional).toBe(false)
    expect(r.unknownValue).toBe('none')
  })

  it('refuses to call sizing verified when the registry did not answer', () => {
    const r = assessValuationReliability({ book: book(), registryOk: false })
    expect(r.sizingVerified).toBe(false)
    // Not blocked: nothing is proven wrong, so the surface may still size.
    expect(r.sizingBlocked).toBe(false)
  })

  it('reports verified ONLY when the registry answered and nothing is outstanding', () => {
    const r = assessValuationReliability({ book: book(), registryOk: true })
    expect(r).toMatchObject({
      level: 'verified',
      chip: null,
      note: null,
      totalIsProvisional: false,
      unknownValue: 'none',
      sizingVerified: true,
      sizingBlocked: false,
    })
  })
})

describe('a named corporate action', () => {
  const affectedBook = () => book({ positions: [position(), affected()] })

  it('reports affected and names the symbol', () => {
    const r = assessValuationReliability({ book: affectedBook(), registryOk: true })
    expect(r.level).toBe('affected')
    expect(r.affectedSymbols).toEqual(['ROKU'])
    expect(r.affectedAssetIds).toEqual(['a-roku'])
    expect(r.chip).toBe('Corporate action')
    expect(r.note).toMatch(/ROKU/)
  })

  it('marks the total provisional and the missing value UNKNOWN, never zero', () => {
    const r = assessValuationReliability({ book: affectedBook(), registryOk: true })
    expect(r.totalIsProvisional).toBe(true)
    expect(r.unknownValue).toBe('unknown')
    // The word, not a figure: the holding's worth has no provenance path.
    expect(r.note).not.toMatch(/\$|\b0\b/)
  })

  it('BLOCKS sizing for the whole book, not only the affected row', () => {
    /*
     * The consequence that is easy to miss. The affected line contributes 0,
     * so `totalValue` is understated, so every `weightPct` is a share of a
     * partial sum. Sizing the UNAFFECTED position against that denominator is
     * still wrong.
     */
    const r = assessValuationReliability({ book: affectedBook(), registryOk: true })
    expect(r.sizingBlocked).toBe(true)
    expect(r.sizingVerified).toBe(false)
  })

  it('says in the note that every weight is a share of a partial sum', () => {
    const r = assessValuationReliability({ book: affectedBook(), registryOk: true })
    expect(r.note).toMatch(/every weight in the book is a share of a partial sum/)
  })

  it('outranks unverified: a named problem beats an unnamed one', () => {
    const r = assessValuationReliability({ book: affectedBook(), registryOk: false })
    expect(r.level).toBe('affected')
    // The failed read is still reported truthfully rather than overwritten.
    expect(r.registryOk).toBe(false)
  })

  it('names several affected symbols in a stable sorted order', () => {
    const b = book({
      positions: [
        affected({ assetId: 'a-roku', symbol: 'ROKU' }),
        affected({ assetId: 'a-abc', symbol: 'ABC' }),
        position(),
      ],
    })
    const r = assessValuationReliability({ book: b, registryOk: true })
    expect(r.affectedSymbols).toEqual(['ABC', 'ROKU'])
    expect(r.affectedAssetIds).toEqual(['a-abc', 'a-roku'])
  })

  it('still reports affected when the line has no symbol to name', () => {
    const b = book({ positions: [affected({ symbol: null }), position()] })
    const r = assessValuationReliability({ book: b, registryOk: true })
    expect(r.level).toBe('affected')
    expect(r.affectedSymbols).toEqual([])
    expect(r.affectedAssetIds).toEqual(['a-roku'])
    // Falls back to a count rather than printing an empty name.
    expect(r.note).toMatch(/1 holding/)
  })
})

describe('an unpriced line is not a corporate action', () => {
  it('does not report affected for a line refused on basis grounds', () => {
    const b = book({ positions: [position(), unpriced()] })
    const r = assessValuationReliability({ book: b, registryOk: true })
    expect(r.level).toBe('verified')
    expect(r.affectedSymbols).toEqual([])
    expect(r.sizingBlocked).toBe(false)
  })

  it('still marks the total provisional, because it is a partial sum', () => {
    const b = book({ positions: [position(), unpriced()] })
    const r = assessValuationReliability({ book: b, registryOk: true })
    expect(r.totalIsProvisional).toBe(true)
    expect(r.unknownValue).toBe('unknown')
    expect(r.chip).toBe('1 unpriced')
    expect(r.sizingVerified).toBe(false)
  })

  it('reads "1 holding" not "1 holdings"', () => {
    const b = book({ positions: [position(), unpriced()] })
    const r = assessValuationReliability({ book: b, registryOk: true })
    expect(r.note).toMatch(/^1 holding could not be valued/)
  })

  it('pluralises correctly for more than one', () => {
    const b = book({
      positions: [position(), unpriced({ assetId: 'a-1' }), unpriced({ assetId: 'a-2' })],
    })
    const r = assessValuationReliability({ book: b, registryOk: true })
    expect(r.note).toMatch(/^2 holdings could not be valued/)
    expect(r.chip).toBe('2 unpriced')
  })

  it('reports an unpriced line during a registry outage without losing either fact', () => {
    const b = book({ positions: [position(), unpriced()] })
    const r = assessValuationReliability({ book: b, registryOk: false })
    expect(r.level).toBe('unverified')
    // The unpriced line still makes the total partial, independent of the
    // registry: `valuationComplete` is reported either way.
    expect(r.totalIsProvisional).toBe(true)
    expect(r.unknownValue).toBe('unknown')
  })
})

describe('no book', () => {
  it('renders nothing rather than inventing a finding', () => {
    for (const b of [null, undefined]) {
      const r = assessValuationReliability({ book: b, registryOk: true })
      expect(r.level).toBe('verified')
      expect(r.chip).toBeNull()
    }
  })

  it('carries a failed registry read truthfully even with no book', () => {
    const r = assessValuationReliability({ book: null, registryOk: false })
    // The surface shows nothing, but a caller inspecting the flag is not
    // told the registry succeeded.
    expect(r.registryOk).toBe(false)
  })

  it('an empty book is verified, not affected', () => {
    const r = assessValuationReliability({ book: book({ positions: [] }), registryOk: true })
    expect(r.level).toBe('verified')
    expect(r.totalIsProvisional).toBe(false)
  })
})

describe('isAffectedRow', () => {
  const r = (): ValuationReliability =>
    assessValuationReliability({
      book: book({ positions: [position(), affected()] }),
      registryOk: true,
    })

  it('matches by asset id', () => {
    expect(isAffectedRow(r(), { assetId: 'a-roku' })).toBe(true)
    expect(isAffectedRow(r(), { assetId: 'a-aapl' })).toBe(false)
  })

  it('matches by symbol when the row has no asset id', () => {
    expect(isAffectedRow(r(), { symbol: 'ROKU' })).toBe(true)
    expect(isAffectedRow(r(), { symbol: 'AAPL' })).toBe(false)
  })

  it('is exact, not case-insensitive, matching the model it reads', () => {
    // Asserting the real behaviour rather than a preference: if this ever
    // needs to fold case, the MODEL has to fold it too or a marker will
    // appear on one surface and not another.
    expect(isAffectedRow(r(), { symbol: 'roku' })).toBe(false)
  })

  it('never marks a row when the book is not affected', () => {
    const clean = assessValuationReliability({ book: book(), registryOk: false })
    expect(isAffectedRow(clean, { symbol: 'ROKU', assetId: 'a-roku' })).toBe(false)
  })

  it('handles a row with neither id nor symbol', () => {
    expect(isAffectedRow(r(), {})).toBe(false)
    expect(isAffectedRow(r(), { assetId: null, symbol: null })).toBe(false)
  })
})
