/**
 * The LIVE CSV upload path's report.
 *
 * `useHoldingsUpload` is the path a user actually reaches, through
 * `HoldingsUploadPanel` in `PortfolioTab`. It writes
 * `portfolio_holdings_positions` (nullable `price`) and never
 * `portfolio_holdings`, so the zero-cost-holding defect that
 * `classifyIngest` exists to prevent cannot occur here.
 *
 * What WAS wrong here is narrower and was live: the upload log's `warnings`
 * held only unresolved symbols, so a file whose prices were missing or
 * unreadable was recorded `status: 'success'`, and the snapshot total treated
 * an absent market value as zero.
 */

import { describe, it, expect } from 'vitest'
import { summarizeSnapshotRows } from '../holdings-ingest-contract'

const row = (over: Partial<Parameters<typeof summarizeSnapshotRows>[0][number]> = {}) => ({
  symbol: 'AAPL',
  assetId: 'asset-aapl',
  rawPrice: '189.50',
  marketValue: 18950,
  ...over,
})

describe('summarizeSnapshotRows', () => {
  it('calls a clean file successful', () => {
    const s = summarizeSnapshotRows([row(), row({ symbol: 'MSFT', assetId: 'asset-msft' })])
    expect(s.status).toBe('success')
    expect(s.warnings).toEqual([])
  })

  it('refuses to call a file with a MISSING price successful', () => {
    const s = summarizeSnapshotRows([
      row(),
      row({ symbol: 'NVDA', assetId: 'asset-nvda', rawPrice: '' }),
    ])
    expect(s.status).toBe('partial')
    expect(s.warnings.join(' ')).toContain('NVDA')
    expect(s.warnings.join(' ')).toContain('no price supplied')
  })

  it('distinguishes an INVALID price from a missing one', () => {
    const missing = summarizeSnapshotRows([row({ rawPrice: '   ' })])
    const invalid = summarizeSnapshotRows([row({ rawPrice: 'N/A' })])
    expect(missing.warnings.join(' ')).toContain('no price supplied')
    expect(invalid.warnings.join(' ')).toContain('not a number')
    expect(invalid.warnings.join(' ')).toContain('N/A')
  })

  it('treats an explicit zero as its own finding, not as missing', () => {
    const s = summarizeSnapshotRows([row({ rawPrice: '0' })])
    expect(s.warnings.join(' ')).toContain('explicitly zero')
    expect(s.warnings.join(' ')).not.toContain('no price supplied')
  })

  it('flags a negative price', () => {
    const s = summarizeSnapshotRows([row({ rawPrice: '-12.50' })])
    expect(s.warnings.join(' ')).toContain('negative')
  })

  it('does not read a currency symbol alone as a zero price', () => {
    const s = summarizeSnapshotRows([row({ rawPrice: '$' })])
    expect(s.warnings.join(' ')).toContain('no price supplied')
    expect(s.warnings.join(' ')).not.toContain('explicitly zero')
  })

  it('still reports an unresolved symbol', () => {
    const s = summarizeSnapshotRows([row({ symbol: 'ZZZZ', assetId: null })])
    expect(s.warnings.join(' ')).toContain('ZZZZ')
    expect(s.warnings.join(' ')).toContain('not found in asset database')
  })

  it('reports BOTH problems when a row has an unresolved symbol and a bad price', () => {
    const s = summarizeSnapshotRows([row({ symbol: 'ZZZZ', assetId: null, rawPrice: 'N/A' })])
    const joined = s.warnings.join(' ')
    expect(joined).toContain('not found in asset database')
    expect(joined).toContain('not a number')
  })

  it('is failed when no row can be both identified and valued', () => {
    const s = summarizeSnapshotRows([
      row({ symbol: 'ZZZZ', assetId: null }),
      row({ symbol: 'QQQQ', assetId: 'asset-q', rawPrice: '' }),
    ])
    expect(s.status).toBe('failed')
  })

  it('is partial, not failed, when at least one row is usable', () => {
    const s = summarizeSnapshotRows([row(), row({ symbol: 'ZZZZ', assetId: null })])
    expect(s.status).toBe('partial')
    expect(s.usableCount).toBe(1)
  })

  it('never treats an absent market value as zero in the total', () => {
    const s = summarizeSnapshotRows([
      row({ marketValue: 1000 }),
      row({ symbol: 'MSFT', assetId: 'asset-msft', marketValue: null }),
    ])
    expect(s.totalMarketValue).toBe(1000)
    expect(s.valuedCount).toBe(1)
    expect(s.warnings.join(' ')).toContain('covers only 1 position')
  })

  it('says how much of the book the snapshot total actually covers', () => {
    const s = summarizeSnapshotRows([row({ marketValue: null })])
    expect(s.warnings.join(' ')).toContain('1 of 1 row(s) carried no market value')
  })

  it('keeps a supplied zero market value, which is not the same as absent', () => {
    const s = summarizeSnapshotRows([row({ marketValue: 0 })])
    expect(s.valuedCount).toBe(1)
    expect(s.warnings.join(' ')).not.toContain('carried no market value')
  })

  it('is successful on an empty file rather than failed', () => {
    const s = summarizeSnapshotRows([])
    expect(s.status).toBe('success')
    expect(s.totalMarketValue).toBe(0)
  })

  it('reports the same result for a repeated identical import', () => {
    const rows = [row(), row({ symbol: 'MSFT', assetId: 'asset-msft' })]
    expect(summarizeSnapshotRows(rows)).toEqual(summarizeSnapshotRows(rows))
  })
})
