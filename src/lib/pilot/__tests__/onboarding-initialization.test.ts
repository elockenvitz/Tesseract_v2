import { describe, it, expect } from 'vitest'
import {
  buildTemplateHoldings,
  resolveMarks,
  observationAgeDays,
  describeUnresolved,
  TEMPLATE_PRICE_MAX_AGE_DAYS,
  type ObservedClose,
} from '../template-initialization'
import {
  classifyPriceCell,
  resolveCostBasis,
  classifyIngest,
  describeIngest,
  type IngestInputRow,
} from '../holdings-ingest-contract'

// One clock reading for the whole file. Two `Date.now()` calls would be a
// 1ms race that only ever reds CI.
const NOW = Date.parse('2026-12-08T12:00:00Z')
const TODAY = '2026-12-08'
const RECENT = '2026-12-04'

function close(symbol: string, c: number, date = RECENT, extra: Partial<ObservedClose> = {}): ObservedClose {
  return { symbol, close: c, date, currency: null, priceBasis: null, ...extra }
}

describe('observation age', () => {
  it('floors to whole days', () => {
    expect(observationAgeDays('2026-12-04', NOW)).toBe(4)
  })

  it('never returns a negative age for a close dated ahead of our clock', () => {
    expect(observationAgeDays('2026-12-20', NOW)).toBe(0)
  })

  it('returns null for an unparseable date', () => {
    expect(observationAgeDays('not-a-date', NOW)).toBeNull()
  })
})

describe('resolveMarks', () => {
  it('takes the newest close regardless of input order', () => {
    const { marks } = resolveMarks(
      ['MSFT'],
      [close('MSFT', 400, '2026-11-20'), close('MSFT', 450, '2026-12-04'), close('MSFT', 410, '2026-11-30')],
      NOW,
    )
    expect(marks.get('MSFT')!.price).toBe(450)
    expect(marks.get('MSFT')!.observedAt).toBe('2026-12-04')
  })

  it('reports a symbol with no observation rather than inventing one', () => {
    const { marks, unresolved } = resolveMarks(['MSFT', 'NOPE'], [close('MSFT', 450)], NOW)
    expect(marks.has('NOPE')).toBe(false)
    expect(unresolved).toEqual([{ symbol: 'NOPE', reason: 'no_observation' }])
  })

  it('rejects a stale observation and says how stale', () => {
    const { unresolved } = resolveMarks(['MSFT'], [close('MSFT', 450, '2026-10-01')], NOW)
    expect(unresolved[0].reason).toBe('stale_observation')
    expect(unresolved[0].ageDays).toBe(68)
    expect(unresolved[0].observedAt).toBe('2026-10-01')
  })

  it('treats zero and negative closes as unusable, not as prices', () => {
    const { unresolved } = resolveMarks(
      ['ZED', 'NEG'],
      [close('ZED', 0), close('NEG', -5)],
      NOW,
    )
    expect(unresolved.map(u => u.reason)).toEqual(['unusable_close', 'unusable_close'])
  })

  it('accepts a close exactly at the age limit and rejects one past it', () => {
    const atLimit = new Date(NOW - TEMPLATE_PRICE_MAX_AGE_DAYS * 86_400_000).toISOString().slice(0, 10)
    const pastLimit = new Date(NOW - (TEMPLATE_PRICE_MAX_AGE_DAYS + 1) * 86_400_000).toISOString().slice(0, 10)
    expect(resolveMarks(['A'], [close('A', 10, atLimit)], NOW).unresolved).toHaveLength(0)
    expect(resolveMarks(['B'], [close('B', 10, pastLimit)], NOW).unresolved).toHaveLength(1)
  })
})

describe('template initialization', () => {
  const allocations = [
    { symbol: 'MSFT', weight_pct: 50 },
    { symbol: 'AAPL', weight_pct: 30 },
    { symbol: 'KO', weight_pct: 20 },
  ]
  const closes = [close('MSFT', 450), close('AAPL', 345.87), close('KO', 95.72)]

  it('honours the intended weights', () => {
    const r = buildTemplateHoldings({
      allocations,
      intendedTotalValue: 10_000_000,
      closes,
      snapshotDate: TODAY,
      now: NOW,
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return

    const total = r.rows.reduce((s, row) => s + row.shares * row.price, 0)
    for (const alloc of allocations) {
      const row = r.rows.find(x => x.symbol === alloc.symbol)!
      const weight = (row.shares * row.price) / total * 100
      expect(weight).toBeCloseTo(alloc.weight_pct, 3)
    }
  })

  it('derives shares from the resolved price, not from any template literal', () => {
    const r = buildTemplateHoldings({
      allocations: [{ symbol: 'MSFT', weight_pct: 100 }],
      intendedTotalValue: 4_500_000,
      closes: [close('MSFT', 450)],
      snapshotDate: TODAY,
      now: NOW,
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.rows[0].shares).toBe(10_000)
    expect(r.rows[0].price).toBe(450)
  })

  it('puts the market observation date on the row, never the snapshot date', () => {
    const r = buildTemplateHoldings({
      allocations: [{ symbol: 'MSFT', weight_pct: 100 }],
      intendedTotalValue: 1_000_000,
      closes: [close('MSFT', 450, '2026-12-02')],
      snapshotDate: TODAY,
      now: NOW,
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.rows[0].date).toBe('2026-12-02')
    expect(r.rows[0].date).not.toBe(TODAY)
    expect(r.provenance.snapshotDate).toBe(TODAY)
  })

  it('opens unrealized P&L at zero by setting cost to the mark', () => {
    const r = buildTemplateHoldings({
      allocations,
      intendedTotalValue: 10_000_000,
      closes,
      snapshotDate: TODAY,
      now: NOW,
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    for (const row of r.rows) expect(row.cost).toBe(row.price)
    expect(r.provenance.costBasis).toBe('synthetic_initialization')
  })

  it('fails and writes nothing when any symbol cannot be priced', () => {
    const r = buildTemplateHoldings({
      allocations,
      intendedTotalValue: 10_000_000,
      closes: [close('MSFT', 450), close('AAPL', 345.87)],
      snapshotDate: TODAY,
      now: NOW,
    })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.unresolved.map(u => u.symbol)).toEqual(['KO'])
    expect(r).not.toHaveProperty('rows')
  })

  it('fails on a stale observation rather than using it', () => {
    const r = buildTemplateHoldings({
      allocations: [{ symbol: 'NOW', weight_pct: 100 }],
      intendedTotalValue: 1_000_000,
      closes: [close('NOW', 84.46, '2026-06-01')],
      snapshotDate: TODAY,
      now: NOW,
    })
    expect(r.ok).toBe(false)
  })

  it('states an unknown currency and adjustment basis as unknown', () => {
    const r = buildTemplateHoldings({
      allocations: [{ symbol: 'MSFT', weight_pct: 100 }],
      intendedTotalValue: 1_000_000,
      closes: [close('MSFT', 450)],
      snapshotDate: TODAY,
      now: NOW,
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.provenance.currencies).toEqual([null])
    expect(r.provenance.note).toContain('Currency not stated by the price source: UNKNOWN')
    expect(r.provenance.note).toContain('adjustment basis not stated')
    expect(r.provenance.note).not.toMatch(/\bUSD\b/)
  })

  it('reports a stated currency when the source has one', () => {
    const r = buildTemplateHoldings({
      allocations: [{ symbol: 'VOD', weight_pct: 100 }],
      intendedTotalValue: 1_000,
      closes: [close('VOD', 70, RECENT, { currency: 'GBp' })],
      snapshotDate: TODAY,
      now: NOW,
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    // GBp is pence. Never lowercased on the way through.
    expect(r.provenance.note).toContain('GBp')
  })

  it('says in words that the basis is not an acquisition cost', () => {
    const r = buildTemplateHoldings({
      allocations: [{ symbol: 'MSFT', weight_pct: 100 }],
      intendedTotalValue: 1_000,
      closes: [close('MSFT', 450)],
      snapshotDate: TODAY,
      now: NOW,
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.provenance.note).toContain('SYNTHETIC')
    expect(r.provenance.note).toContain('were not purchased')
  })

  it('names every unpriceable symbol in the operator message', () => {
    const msg = describeUnresolved([
      { symbol: 'DECK', reason: 'stale_observation', ageDays: 400, observedAt: '2025-11-03' },
      { symbol: 'TTD', reason: 'no_observation' },
    ])
    expect(msg).toContain('DECK')
    expect(msg).toContain('400 days old')
    expect(msg).toContain('TTD')
    expect(msg).toContain('Nothing was written')
  })

  it('reproduces the real total value the weights asked for', () => {
    const r = buildTemplateHoldings({
      allocations,
      intendedTotalValue: 50_000_000,
      closes,
      snapshotDate: TODAY,
      now: NOW,
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.provenance.realizedTotalValue).toBeCloseTo(50_000_000, 0)
  })
})

describe('the template literals are never the source of a price', () => {
  // The exact literals that shipped in template-portfolios.ts, each ABOVE its
  // symbol's whole observed history. If any of these can reach a holding row
  // again, this fails.
  const STALE = { NVDA: 875.3, DECK: 895.2, NFLX: 780.2, NOW: 815.7, HUBS: 655.8 }

  it('uses the observed close even when a stale literal is numerically available', () => {
    const r = buildTemplateHoldings({
      allocations: Object.keys(STALE).map(symbol => ({ symbol, weight_pct: 20 })),
      intendedTotalValue: 1_000_000,
      closes: [
        close('NVDA', 138.81), close('DECK', 80.31), close('NFLX', 57.98),
        close('NOW', 84.46), close('HUBS', 190.59),
      ],
      snapshotDate: TODAY,
      now: NOW,
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    for (const row of r.rows) {
      expect(row.price).not.toBe(STALE[row.symbol as keyof typeof STALE])
      expect(row.cost).not.toBe(STALE[row.symbol as keyof typeof STALE])
    }
  })

  it('has no input channel for a template price at all', () => {
    // A TemplateAllocation carries symbol and weight. If `price` is ever added
    // back to the initializer's input, this object stops being assignable.
    const allocation: Parameters<typeof buildTemplateHoldings>[0]['allocations'][number] = {
      symbol: 'NVDA',
      weight_pct: 10,
    }
    expect(Object.keys(allocation).sort()).toEqual(['symbol', 'weight_pct'])
  })
})

describe('CSV price classification', () => {
  it('tells missing, invalid, explicit zero and negative apart', () => {
    expect(classifyPriceCell(undefined)).toEqual({ kind: 'missing' })
    expect(classifyPriceCell('')).toEqual({ kind: 'missing' })
    expect(classifyPriceCell('   ')).toEqual({ kind: 'missing' })
    expect(classifyPriceCell('N/A')).toEqual({ kind: 'invalid', raw: 'N/A' })
    expect(classifyPriceCell('0')).toEqual({ kind: 'explicit_zero' })
    expect(classifyPriceCell('0.00')).toEqual({ kind: 'explicit_zero' })
    expect(classifyPriceCell('-12.5')).toEqual({ kind: 'negative', value: -12.5 })
    expect(classifyPriceCell('$1,234.56')).toEqual({ kind: 'supplied', price: 1234.56 })
  })

  it('does not read a currency symbol alone as a zero', () => {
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
    // The customer bought at 120 and the market is 450. The stored cost must
    // be theirs, which is what makes the unrealized gain real.
    const r = resolveCostBasis({ costBasis: 120, shares: 10, price: 450 })
    expect(r.perShare).toBe(120)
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
    const r = classifyIngest([row({ rawPrice: '' }), row({ symbol: 'A', rawPrice: 'N/A' }), row({ symbol: 'B', rawPrice: '0' })])
    expect(r.accepted).toHaveLength(0)
    expect(r.rejected.map(x => x.reason)).toEqual(['price_missing', 'price_invalid', 'price_explicit_zero'])
    for (const a of r.accepted) expect(a.price).toBeGreaterThan(0)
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
})
