import { describe, it, expect } from 'vitest'
import {
  classifyPriceCell,
  resolveCostBasis,
  classifyIngest,
  describeIngest,
  type IngestInputRow,
} from '../holdings-ingest-contract'

describe('CSV price classification', () => {
  it('tells missing, invalid, explicit zero and negative apart', () => {
    expect(classifyPriceCell(undefined)).toEqual({ kind: 'missing' })
    expect(classifyPriceCell(null)).toEqual({ kind: 'missing' })
    expect(classifyPriceCell('')).toEqual({ kind: 'missing' })
    expect(classifyPriceCell('   ')).toEqual({ kind: 'missing' })
    expect(classifyPriceCell('N/A')).toEqual({ kind: 'invalid', raw: 'N/A' })
    expect(classifyPriceCell('--')).toEqual({ kind: 'invalid', raw: '--' })
    expect(classifyPriceCell('0')).toEqual({ kind: 'explicit_zero' })
    expect(classifyPriceCell('0.00')).toEqual({ kind: 'explicit_zero' })
    expect(classifyPriceCell('-12.5')).toEqual({ kind: 'negative', value: -12.5 })
    expect(classifyPriceCell('$1,234.56')).toEqual({ kind: 'supplied', price: 1234.56 })
  })

  it('does not read a bare currency symbol as a zero', () => {
    // `parseNumber` strips $ and then reads "" as NaN -> null, which the old
    // `|| 0` turned into a zero-priced holding.
    expect(classifyPriceCell('$')).toEqual({ kind: 'missing' })
  })
})

describe('customer cost basis', () => {
  it('keeps a per-share basis the customer supplied', () => {
    const r = resolveCostBasis({ costBasis: 300, shares: 100, price: 450 })
    expect(r.unit).toBe('per_share')
    expect(r.perShare).toBe(300)
    expect(r.fellBackToPrice).toBe(false)
  })

  it('converts a position total to per-share', () => {
    const r = resolveCostBasis({ costBasis: 30_000, shares: 100, price: 450 })
    expect(r.unit).toBe('total')
    expect(r.perShare).toBe(300)
    expect(r.fellBackToPrice).toBe(false)
  })

  it('refuses to guess when neither reading is credible, and says so', () => {
    const r = resolveCostBasis({ costBasis: 9_999_999, shares: 2, price: 450 })
    expect(r.unit).toBe('ambiguous')
    expect(r.fellBackToPrice).toBe(true)
    expect(r.note).toContain('NOT applied')
  })

  it('falls back with a note when no basis is supplied', () => {
    const r = resolveCostBasis({ costBasis: null, shares: 100, price: 450 })
    expect(r.perShare).toBe(450)
    expect(r.fellBackToPrice).toBe(true)
    expect(r.note).toContain('not an acquisition cost')
  })

  it('never substitutes a market price for a supplied historical basis', () => {
    // Bought at 120, market 450. Storing 450 would erase a real unrealized
    // gain and show the position as flat. This is the defect named explicitly.
    const r = resolveCostBasis({ costBasis: 120, shares: 10, price: 450 })
    expect(r.perShare).toBe(120)
    expect(r.unit).toBe('per_share')
  })
})

describe('ingest classification', () => {
  const row = (over: Partial<IngestInputRow> = {}): IngestInputRow => ({
    symbol: 'MSFT',
    shares: 100,
    rawPrice: '450',
    costBasis: null,
    assetId: 'asset-msft',
    ...over,
  })

  it('imports a clean file and reports success', () => {
    const r = classifyIngest([row(), row({ symbol: 'AAPL', assetId: 'asset-aapl', rawPrice: '345.87' })])
    expect(r.status).toBe('success')
    expect(r.accepted).toHaveLength(2)
    expect(r.rejected).toHaveLength(0)
  })

  it('never writes a zero-priced holding', () => {
    const r = classifyIngest([
      row({ rawPrice: '' }),
      row({ symbol: 'A', rawPrice: 'N/A' }),
      row({ symbol: 'B', rawPrice: '0' }),
      row({ symbol: 'C', rawPrice: '-5' }),
    ])
    expect(r.accepted).toHaveLength(0)
    expect(r.rejected.map(x => x.reason)).toEqual([
      'price_missing', 'price_invalid', 'price_explicit_zero', 'price_negative',
    ])
  })

  it('refuses to call a partial import successful', () => {
    const r = classifyIngest([row(), row({ symbol: 'BAD', rawPrice: '' })])
    expect(r.status).toBe('partial')
    expect(describeIngest(r)).toContain('1 rejected')
  })

  it('reports failed when nothing could be imported', () => {
    const r = classifyIngest([row({ rawPrice: '' })])
    expect(r.status).toBe('failed')
    expect(describeIngest(r)).toContain('No position was imported')
  })

  it('names an unresolved symbol instead of dropping it', () => {
    const r = classifyIngest([row({ symbol: 'ZZZZ', assetId: null })])
    expect(r.rejected[0].reason).toBe('symbol_unresolved')
    expect(describeIngest(r)).toContain('ZZZZ')
  })

  it('rejects a non-positive share quantity', () => {
    const r = classifyIngest([row({ shares: 0 }), row({ symbol: 'N', shares: -5 })])
    expect(r.rejected.map(x => x.reason)).toEqual(['shares_not_positive', 'shares_not_positive'])
  })

  it('carries the customer basis through to the stored cost', () => {
    const r = classifyIngest([row({ costBasis: 120 })])
    expect(r.accepted[0].cost).toBe(120)
    expect(r.accepted[0].price).toBe(450)
    expect(r.accepted[0].costBasisUnit).toBe('per_share')
  })

  it('is idempotent, so a repeated import classifies identically', () => {
    const rows = [row(), row({ symbol: 'BAD', rawPrice: '' }), row({ symbol: 'ZZZZ', assetId: null })]
    expect(classifyIngest(rows)).toEqual(classifyIngest(rows))
  })

  it('tells the operator both counts, never only the good one', () => {
    const r = classifyIngest([row(), row({ symbol: 'BAD', rawPrice: '' })])
    const msg = describeIngest(r)
    expect(msg).toContain('1 position(s) imported')
    expect(msg).toContain('1 rejected')
    expect(msg).toContain('retained in the snapshot')
  })

  it('reports a price problem even when the symbol is also unresolved', () => {
    // Price is checked first deliberately, so a bad symbol cannot mask a bad
    // price and hide it until the symbol is fixed on a later run.
    const r = classifyIngest([row({ symbol: 'ZZZZ', assetId: null, rawPrice: '' })])
    expect(r.rejected[0].reason).toBe('price_missing')
  })
})
