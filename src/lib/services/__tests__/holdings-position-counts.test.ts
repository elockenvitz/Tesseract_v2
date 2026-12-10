import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * The two defects these cover, both at the Ops display sites:
 *
 * 1. `total_positions` is a cache written once at ingestion. An executed
 *    trade adds or removes a snapshot position row without touching it, so
 *    it drifts. Three production snapshots already disagree with their own
 *    rows.
 *
 * 2. The Ops overview summed `total_positions` across EVERY snapshot date and
 *    labelled it "Positions". An org with ten daily uploads of forty holdings
 *    would have read as four hundred.
 *
 * The store below holds position ROWS and the counts are derived from them,
 * which is the point: a test that asserted against a `total_positions` field
 * it set itself would pass while the drift it is meant to catch went
 * unnoticed.
 */

const store = vi.hoisted(() => ({
  positions: [] as Array<{ snapshot_id: string; symbol: string; organization_id: string }>,
  errorOnSelect: null as null | { message: string },
  calls: 0,
  lastInFilter: [] as string[],
  reset() {
    this.positions = []
    this.errorOnSelect = null
    this.calls = 0
    this.lastInFilter = []
  },
}))

vi.mock('../../supabase', () => ({
  supabase: {
    from(table: string) {
      if (table !== 'portfolio_holdings_positions') {
        throw new Error(`unexpected table ${table}`)
      }
      const state: { ids: string[]; org: string | null } = { ids: [], org: null }
      const builder = {
        select() {
          return builder
        },
        in(_col: string, ids: string[]) {
          state.ids = ids
          store.calls += 1
          store.lastInFilter = ids
          return builder
        },
        eq(_col: string, value: string) {
          state.org = value
          return builder
        },
        then(resolve: (v: unknown) => unknown) {
          if (store.errorOnSelect) {
            return Promise.resolve({ data: null, error: store.errorOnSelect }).then(resolve)
          }
          const data = store.positions
            .filter((p) => state.ids.includes(p.snapshot_id))
            .filter((p) => (state.org ? p.organization_id === state.org : true))
            .map((p) => ({ snapshot_id: p.snapshot_id }))
          return Promise.resolve({ data, error: null }).then(resolve)
        },
      }
      return builder
    },
  },
}))

const { countPositionsBySnapshot, latestSnapshotPerPortfolio, snapshotsOnLatestDate } =
  await import('../holdings-position-counts')

const pos = (snapshot_id: string, symbol: string, organization_id = 'org-a') => ({
  snapshot_id,
  symbol,
  organization_id,
})

beforeEach(() => store.reset())

describe('counting positions from the rows', () => {
  it('counts each snapshot separately', async () => {
    store.positions = [pos('s1', 'AAPL'), pos('s1', 'MSFT'), pos('s2', 'NVDA')]
    const counts = await countPositionsBySnapshot(['s1', 's2'])
    expect(counts.get('s1')).toBe(2)
    expect(counts.get('s2')).toBe(1)
  })

  it('reports an empty snapshot as 0, not as absent', async () => {
    // "Counted, and empty" must be distinguishable from "not asked about".
    // An empty snapshot is itself a signal: it is what a half-finished
    // upload used to leave behind.
    store.positions = [pos('s1', 'AAPL')]
    const counts = await countPositionsBySnapshot(['s1', 's2'])
    expect(counts.get('s2')).toBe(0)
    expect(counts.has('s2')).toBe(true)
  })

  it('returns an empty map, and asks nothing, for no ids', async () => {
    const counts = await countPositionsBySnapshot([])
    expect(counts.size).toBe(0)
    expect(store.calls).toBe(0)
  })

  it('de-duplicates ids before querying', async () => {
    store.positions = [pos('s1', 'AAPL')]
    await countPositionsBySnapshot(['s1', 's1', 's1'])
    expect(store.lastInFilter).toEqual(['s1'])
  })

  it('drops falsy ids rather than querying for them', async () => {
    await countPositionsBySnapshot(['s1', '', undefined as unknown as string])
    expect(store.lastInFilter).toEqual(['s1'])
  })

  it('scopes to one organization when given one', async () => {
    store.positions = [pos('s1', 'AAPL', 'org-a'), pos('s1', 'MSFT', 'org-b')]
    const counts = await countPositionsBySnapshot(['s1'], 'org-a')
    expect(counts.get('s1')).toBe(1)
  })

  it('spans organizations when not given one, for the platform-admin surfaces', async () => {
    store.positions = [pos('s1', 'AAPL', 'org-a'), pos('s1', 'MSFT', 'org-b')]
    const counts = await countPositionsBySnapshot(['s1'])
    expect(counts.get('s1')).toBe(2)
  })

  it('chunks a large id list instead of building one enormous filter', async () => {
    const ids = Array.from({ length: 320 }, (_, i) => `s${i}`)
    await countPositionsBySnapshot(ids)
    expect(store.calls).toBe(3) // 150 + 150 + 20
  })

  it('still counts correctly across chunk boundaries', async () => {
    const ids = Array.from({ length: 320 }, (_, i) => `s${i}`)
    store.positions = [pos('s0', 'A'), pos('s200', 'B'), pos('s200', 'C'), pos('s319', 'D')]
    const counts = await countPositionsBySnapshot(ids)
    expect(counts.get('s0')).toBe(1)
    expect(counts.get('s200')).toBe(2)
    expect(counts.get('s319')).toBe(1)
    expect(counts.get('s5')).toBe(0)
  })

  it('throws on a query error rather than reporting zero positions', async () => {
    // Silently returning 0 would read as "this portfolio holds nothing",
    // which is a worse lie than an error.
    store.errorOnSelect = { message: 'permission denied' }
    await expect(countPositionsBySnapshot(['s1'])).rejects.toMatchObject({
      message: 'permission denied',
    })
  })
})

describe('the drift this replaces', () => {
  it('derives the real count where total_positions would be stale', async () => {
    // The exact production shape: a snapshot ingested with 36 positions,
    // then a trade bought a 37th. total_positions still says 36.
    const staleCachedValue = 36
    store.positions = Array.from({ length: 37 }, (_, i) => pos('s1', `SYM${i}`))

    const counts = await countPositionsBySnapshot(['s1'])

    expect(counts.get('s1')).toBe(37)
    expect(counts.get('s1')).not.toBe(staleCachedValue)
  })

  it('derives the real count when a position was sold out of the snapshot', async () => {
    const staleCachedValue = 36
    store.positions = Array.from({ length: 35 }, (_, i) => pos('s1', `SYM${i}`))
    const counts = await countPositionsBySnapshot(['s1'])
    expect(counts.get('s1')).toBe(35)
    expect(counts.get('s1')).toBeLessThan(staleCachedValue)
  })
})

describe('picking the snapshots that represent holdings NOW', () => {
  const snap = (id: string, portfolio_id: string, snapshot_date: string) => ({
    id,
    portfolio_id,
    snapshot_date,
  })

  it('takes only the most recent date', () => {
    const rows = [
      snap('s3', 'p1', '2026-12-09'),
      snap('s2', 'p1', '2026-12-08'),
      snap('s1', 'p1', '2026-12-07'),
    ]
    expect(snapshotsOnLatestDate(rows).map((r) => r.id)).toEqual(['s3'])
  })

  it('keeps every portfolio on that date, because those are different holdings', () => {
    const rows = [
      snap('s3', 'p1', '2026-12-09'),
      snap('s4', 'p2', '2026-12-09'),
      snap('s1', 'p1', '2026-12-01'),
    ]
    expect(snapshotsOnLatestDate(rows).map((r) => r.id).sort()).toEqual(['s3', 's4'])
  })

  it('does not depend on the input being sorted', () => {
    const rows = [
      snap('s1', 'p1', '2026-12-01'),
      snap('s3', 'p1', '2026-12-09'),
      snap('s2', 'p1', '2026-12-05'),
    ]
    expect(snapshotsOnLatestDate(rows).map((r) => r.id)).toEqual(['s3'])
  })

  it('returns nothing for no snapshots', () => {
    expect(snapshotsOnLatestDate([])).toEqual([])
  })

  it('demonstrates the over-count it replaces', () => {
    // Ten daily uploads of forty holdings. The old code summed
    // total_positions over all ten rows and called it "Positions".
    const rows = Array.from({ length: 10 }, (_, i) =>
      snap(`s${i}`, 'p1', `2026-12-0${i}`),
    )
    const oldWay = rows.length * 40
    const newWay = snapshotsOnLatestDate(rows).length * 40
    expect(oldWay).toBe(400)
    expect(newWay).toBe(40)
  })

  it('latestSnapshotPerPortfolio re-checks the date instead of trusting sort order', () => {
    const rows = [
      snap('old', 'p1', '2026-12-01'),
      snap('new', 'p1', '2026-12-09'),
    ]
    expect(latestSnapshotPerPortfolio(rows).map((r) => r.id)).toEqual(['new'])
  })

  it('latestSnapshotPerPortfolio keeps one row per portfolio', () => {
    const rows = [
      snap('a', 'p1', '2026-12-09'),
      snap('b', 'p2', '2026-12-09'),
      snap('c', 'p1', '2026-12-08'),
    ]
    expect(latestSnapshotPerPortfolio(rows).map((r) => r.id).sort()).toEqual(['a', 'b'])
  })
})
