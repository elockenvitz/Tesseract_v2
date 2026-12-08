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

  it('refuses to call a file with an unvaluable row successful', () => {
    const s = summarizeSnapshotRows([
      row(),
      row({ symbol: 'NVDA', assetId: 'asset-nvda', rawPrice: '', marketValue: null }),
    ])
    expect(s.status).toBe('partial')
    expect(s.warnings.join(' ')).toContain('NVDA')
    expect(s.warnings.join(' ')).toContain('cannot be valued')
  })

  // `price` is optional in the import contract: STANDARD_FIELDS requires only
  // symbol and shares. A file of symbol + shares + market_value is valid and
  // must not be downgraded.
  it('accepts a file with market values and NO price column at all', () => {
    const s = summarizeSnapshotRows([
      row({ rawPrice: null, marketValue: 18950 }),
      row({ symbol: 'MSFT', assetId: 'asset-msft', rawPrice: null, marketValue: 42000 }),
    ])
    expect(s.status).toBe('success')
    expect(s.warnings).toEqual([])
    expect(s.usableCount).toBe(2)
  })

  it('flags a row with neither a price nor a market value', () => {
    const s = summarizeSnapshotRows([row({ rawPrice: null, marketValue: null })])
    expect(s.warnings.join(' ')).toContain('no price and no market value')
    expect(s.usableCount).toBe(0)
  })

  it('still reports a PRESENT but unusable price even when a market value exists', () => {
    const s = summarizeSnapshotRows([row({ rawPrice: 'N/A', marketValue: 18950 })])
    expect(s.warnings.join(' ')).toContain('not a number')
    // The row is still valued, so the file is partial rather than failed.
    expect(s.status).toBe('partial')
    expect(s.usableCount).toBe(1)
  })

  it('distinguishes an INVALID price from a missing one', () => {
    const missing = summarizeSnapshotRows([row({ rawPrice: '   ', marketValue: null })])
    const invalid = summarizeSnapshotRows([row({ rawPrice: 'N/A' })])
    expect(missing.warnings.join(' ')).toContain('no price and no market value')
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
    const s = summarizeSnapshotRows([row({ rawPrice: '$', marketValue: null })])
    expect(s.warnings.join(' ')).toContain('no price and no market value')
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
      // Unidentified, so unusable however well valued.
      row({ symbol: 'ZZZZ', assetId: null }),
      // Identified, but neither a price nor a market value.
      row({ symbol: 'QQQQ', assetId: 'asset-q', rawPrice: '', marketValue: null }),
    ])
    expect(s.status).toBe('failed')
    expect(s.usableCount).toBe(0)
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
