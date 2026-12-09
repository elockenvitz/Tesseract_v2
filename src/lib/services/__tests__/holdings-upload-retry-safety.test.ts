/**
 * What happens when the same holdings file is uploaded twice.
 *
 * ── Why this is tested against a constraint-enforcing store ───────────────
 *
 * Every interesting behaviour here is a behaviour of the two unique
 * constraints, which are real and were verified in production:
 *
 *     portfolio_holdings_snapshots   UNIQUE (portfolio_id, snapshot_date)
 *     portfolio_holdings_positions   UNIQUE (snapshot_id, symbol)
 *
 * A stub that accepts every write cannot observe any of it. So the double
 * below is a small store that REJECTS a write the real database would reject,
 * with the real Postgres error code (23505). If a future change goes back to
 * a plain `.insert()` on the snapshot, these tests fail on the duplicate key,
 * exactly as production would.
 *
 * The thing under test is the real `writeHoldingsSnapshot`. Nothing here
 * re-implements its sequencing: the test asserts the STATE of the store
 * afterwards, not the calls made against it.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const PORTFOLIO = 'pf-1111'
const ORG = 'org-1111'
const DATE = '2026-12-09'
const USER = 'user-1111'

type Row = Record<string, any>

/**
 * A tiny stand-in for the two tables, enforcing their unique constraints and
 * nothing else. Deliberately small: it exists to make a violation observable,
 * not to emulate Postgres.
 */
const store = vi.hoisted(() => {
  const state = {
    snapshots: [] as Row[],
    positions: [] as Row[],
    logs: [] as Row[],
    /** Set to a message to make the next positions insert fail. */
    failPositionsInsertWith: null as string | null,
    /** Set to a message to make the next positions delete fail. */
    failPositionsDeleteWith: null as string | null,
    /**
     * Make DELETE on positions remove nothing and report no error, which is
     * what RLS does to a member who is not an active org admin: the policy
     * hides the rows, so the statement matches none of them.
     */
    deleteIsSilentlyBlocked: false,
    /** Set to a message to make the next upload-log insert fail. */
    failLogInsertWith: null as string | null,
    nextId: 1,
  }
  return state
})

const dupError = (constraint: string) => ({
  code: '23505',
  message: `duplicate key value violates unique constraint "${constraint}"`,
})

vi.mock('../../supabase', () => {
  const table = (name: string) => {
    const filters: Array<[string, unknown]> = []
    let mode: 'select' | 'insert' | 'upsert' | 'delete' = 'select'
    let payload: Row | Row[] = {}
    let onConflict: string | undefined
    let headCount = false

    const rows = () =>
      name === 'portfolio_holdings_snapshots'
        ? store.snapshots
        : name === 'portfolio_holdings_positions'
          ? store.positions
          : store.logs

    const matching = () =>
      rows().filter(r => filters.every(([col, val]) => r[col] === val))

    const run = (): { data: any; error: any; count?: number } => {
      if (mode === 'select') {
        const found = matching()
        if (headCount) return { data: null, error: null, count: found.length }
        return { data: found, error: null, count: found.length }
      }

      if (mode === 'delete') {
        if (name === 'portfolio_holdings_positions' && store.failPositionsDeleteWith) {
          const message = store.failPositionsDeleteWith
          store.failPositionsDeleteWith = null
          return { data: null, error: { message, code: 'XX000' } }
        }
        if (name === 'portfolio_holdings_positions' && store.deleteIsSilentlyBlocked) {
          // No error, no rows removed, no rows returned. Exactly RLS.
          return { data: [], error: null }
        }
        const removed = matching()
        const keep = rows().filter(r => !filters.every(([c, v]) => r[c] === v))
        rows().length = 0
        rows().push(...keep)
        return { data: removed, error: null }
      }

      const incoming = Array.isArray(payload) ? payload : [payload]

      if (name === 'portfolio_holdings_snapshots') {
        const row = incoming[0]
        const clash = store.snapshots.find(
          s =>
            s.portfolio_id === row.portfolio_id &&
            s.snapshot_date === row.snapshot_date,
        )
        if (clash) {
          if (mode === 'insert') {
            // What the live path used to do.
            return {
              data: null,
              error: dupError('portfolio_holdings_snapshots_portfolio_id_snapshot_date_key'),
            }
          }
          if (onConflict !== 'portfolio_id,snapshot_date') {
            // An upsert naming the wrong constraint is still a violation.
            return {
              data: null,
              error: dupError('portfolio_holdings_snapshots_portfolio_id_snapshot_date_key'),
            }
          }
          Object.assign(clash, row)
          return { data: clash, error: null }
        }
        const created = { id: `snap-${store.nextId++}`, ...row }
        store.snapshots.push(created)
        return { data: created, error: null }
      }

      if (name === 'portfolio_holdings_positions') {
        if (store.failPositionsInsertWith) {
          const message = store.failPositionsInsertWith
          store.failPositionsInsertWith = null
          return { data: null, error: { message, code: 'XX000' } }
        }
        // Checked across the whole batch AND against what is already stored,
        // which is what UNIQUE (snapshot_id, symbol) does.
        const seen = new Set(
          store.positions.map(p => `${p.snapshot_id}:${p.symbol}`),
        )
        for (const row of incoming) {
          const key = `${row.snapshot_id}:${row.symbol}`
          if (seen.has(key)) {
            return {
              data: null,
              error: dupError('portfolio_holdings_positions_snapshot_id_symbol_key'),
            }
          }
          seen.add(key)
        }
        for (const row of incoming) {
          store.positions.push({ id: `pos-${store.nextId++}`, ...row })
        }
        return { data: incoming, error: null }
      }

      if (store.failLogInsertWith) {
        const message = store.failLogInsertWith
        store.failLogInsertWith = null
        return { data: null, error: { message, code: '42501' } }
      }
      for (const row of incoming) store.logs.push({ id: `log-${store.nextId++}`, ...row })
      return { data: incoming, error: null }
    }

    const chain: any = {
      select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
        if (opts?.head) headCount = true
        return chain
      },
      insert: (p: Row | Row[]) => {
        mode = 'insert'
        payload = p
        return chain
      },
      upsert: (p: Row | Row[], opts?: { onConflict?: string }) => {
        mode = 'upsert'
        payload = p
        onConflict = opts?.onConflict
        return chain
      },
      delete: () => {
        mode = 'delete'
        return chain
      },
      eq: (col: string, val: unknown) => {
        filters.push([col, val])
        return chain
      },
      maybeSingle: async () => {
        const r = run()
        if (r.error) return { data: null, error: r.error }
        const d = Array.isArray(r.data) ? (r.data[0] ?? null) : r.data
        return { data: d, error: null }
      },
      single: async () => {
        const r = run()
        if (r.error) return { data: null, error: r.error }
        const d = Array.isArray(r.data) ? (r.data[0] ?? null) : r.data
        return { data: d, error: null }
      },
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(run()).then(resolve),
    }
    return chain
  }

  return { supabase: { from: (name: string) => table(name) } }
})

import {
  writeHoldingsSnapshot,
  findSnapshotConflict,
  duplicateSymbolsIn,
  describeWriteFailure,
} from '../holdings-snapshot-write'

function positions(symbols: Array<[string, number]>) {
  return symbols.map(([symbol, shares]) => ({
    portfolio_id: PORTFOLIO,
    organization_id: ORG,
    asset_id: `asset-${symbol}`,
    symbol,
    shares,
    price: 100,
    market_value: shares * 100,
    cost_basis: null,
    weight_pct: null,
    sector: null,
    asset_class: null,
  }))
}

function upload(
  rows: ReturnType<typeof positions>,
  opts: { replaceExisting?: boolean; date?: string } = {},
) {
  return writeHoldingsSnapshot({
    portfolioId: PORTFOLIO,
    organizationId: ORG,
    snapshotDate: opts.date ?? DATE,
    source: 'manual_upload',
    uploadedBy: USER,
    totalMarketValue: rows.reduce((s, r) => s + (r.market_value ?? 0), 0),
    totalPositions: rows.length,
    positionRows: rows,
    replaceExisting: opts.replaceExisting,
  })
}

const THREE = positions([['AAPL', 100], ['MSFT', 200], ['NVDA', 300]])

beforeEach(() => {
  store.snapshots.length = 0
  store.positions.length = 0
  store.logs.length = 0
  store.failPositionsInsertWith = null
  store.failPositionsDeleteWith = null
  store.deleteIsSilentlyBlocked = false
  store.failLogInsertWith = null
  store.nextId = 1
})

describe('a first upload', () => {
  it('writes the snapshot and every position', async () => {
    const result = await upload(THREE)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.replaced).toBe(false)
    expect(result.removedPositions).toBe(0)
    expect(store.snapshots).toHaveLength(1)
    expect(store.positions).toHaveLength(3)
    expect(store.positions.map(p => p.symbol).sort()).toEqual(['AAPL', 'MSFT', 'NVDA'])
  })

  it('stamps every position with the snapshot it belongs to', async () => {
    const result = await upload(THREE)
    if (!result.ok) throw new Error('expected success')

    for (const p of store.positions) {
      expect(p.snapshot_id).toBe(result.snapshotId)
    }
  })

  it('reports the snapshot id the positions were actually written under', async () => {
    const result = await upload(THREE)
    if (!result.ok) throw new Error('expected success')
    expect(result.snapshotId).toBe(store.snapshots[0].id)
  })
})

describe('the same date uploaded twice', () => {
  it('is REPORTED, not overwritten, when replace was not asked for', async () => {
    await upload(THREE)
    const second = await upload(positions([['AAPL', 999]]))

    expect(second.ok).toBe(false)
    if (second.ok) return
    expect(second.reason).toBe('conflict')
    if (second.reason !== 'conflict') return
    expect(second.conflict.positionCount).toBe(3)
    expect(second.conflict.snapshotDate).toBe(DATE)

    // Nothing moved.
    expect(store.positions).toHaveLength(3)
    expect(store.positions.find(p => p.symbol === 'AAPL')!.shares).toBe(100)
  })

  it('does NOT create a second snapshot row for the date', async () => {
    await upload(THREE)
    await upload(positions([['AAPL', 999]]))
    expect(store.snapshots).toHaveLength(1)
  })

  it('replaces the holdings when replace IS asked for', async () => {
    await upload(THREE)
    const second = await upload(positions([['AAPL', 999], ['TSLA', 50]]), {
      replaceExisting: true,
    })

    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.replaced).toBe(true)
    expect(second.removedPositions).toBe(3)

    expect(store.snapshots).toHaveLength(1)
    expect(store.positions).toHaveLength(2)
    expect(store.positions.map(p => p.symbol).sort()).toEqual(['AAPL', 'TSLA'])
    expect(store.positions.find(p => p.symbol === 'AAPL')!.shares).toBe(999)
    // MSFT and NVDA are gone, which is what replace means.
    expect(store.positions.find(p => p.symbol === 'MSFT')).toBeUndefined()
  })

  it('keeps the SAME snapshot id across a replace, so references survive', async () => {
    const first = await upload(THREE)
    if (!first.ok) throw new Error('expected success')
    const second = await upload(positions([['AAPL', 1]]), { replaceExisting: true })
    if (!second.ok) throw new Error('expected success')

    expect(second.snapshotId).toBe(first.snapshotId)
  })

  it('refreshes the stored totals on a replace rather than leaving the old ones', async () => {
    await upload(THREE)
    await upload(positions([['AAPL', 1]]), { replaceExisting: true })

    expect(store.snapshots[0].total_positions).toBe(1)
  })

  it('a DIFFERENT date is not a conflict at all', async () => {
    await upload(THREE)
    const other = await upload(THREE, { date: '2026-12-10' })

    expect(other.ok).toBe(true)
    expect(store.snapshots).toHaveLength(2)
    expect(store.positions).toHaveLength(6)
  })
})

describe('the half-written snapshot, which used to be terminal', () => {
  it('leaves the snapshot row behind when the positions insert fails', async () => {
    store.failPositionsInsertWith = 'connection reset'
    const result = await upload(THREE)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('positions_failed')
    expect(store.snapshots).toHaveLength(1)
    expect(store.positions).toHaveLength(0)
  })

  it('and the RETRY now succeeds, where before it could never succeed again', async () => {
    store.failPositionsInsertWith = 'connection reset'
    const failed = await upload(THREE)
    expect(failed.ok).toBe(false)

    // The second attempt sees the orphan snapshot and reports it, naming zero
    // positions so the UI can say the earlier attempt did not finish.
    const second = await upload(THREE)
    expect(second.ok).toBe(false)
    if (second.ok || second.reason !== 'conflict') throw new Error('expected a conflict')
    expect(second.conflict.positionCount).toBe(0)

    // Replacing an empty snapshot is the recovery.
    const third = await upload(THREE, { replaceExisting: true })
    expect(third.ok).toBe(true)
    expect(store.positions).toHaveLength(3)
    expect(store.snapshots).toHaveLength(1)
  })

  it('says so in words, including that uploading again fixes it', async () => {
    store.failPositionsInsertWith = 'connection reset'
    const result = await upload(THREE)
    if (result.ok) throw new Error('expected failure')

    const text = describeWriteFailure(result)
    expect(text).toContain('Uploading the file again will fix it')
    expect(text).not.toContain('23505')
  })
})

describe('a failed clear changes nothing', () => {
  it('keeps the existing holdings when the delete fails', async () => {
    await upload(THREE)
    store.failPositionsDeleteWith = 'statement timeout'

    const result = await upload(positions([['AAPL', 999]]), { replaceExisting: true })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('clear_failed')

    // The whole point: the old holdings are still there.
    expect(store.positions).toHaveLength(3)
    expect(store.positions.find(p => p.symbol === 'AAPL')!.shares).toBe(100)
    expect(describeWriteFailure(result)).toContain('still in place')
  })
})

describe('a replace by someone RLS will not let delete', () => {
  /*
   * DELETE on portfolio_holdings_positions is scoped to
   *   organization_id = current_org_id() AND is_active_org_admin_of_current_org()
   * so an ordinary org member's delete removes nothing and raises nothing.
   * Verified against the live policy, not assumed.
   */
  it('does NOT report the wrong failure, and leaves the holdings alone', async () => {
    await upload(THREE)
    store.deleteIsSilentlyBlocked = true

    const result = await upload(positions([['AAPL', 999]]), { replaceExisting: true })

    expect(result.ok).toBe(false)
    if (result.ok) return
    // Not `positions_failed`, which is what a bare delete would have produced
    // once the insert collided with UNIQUE (snapshot_id, symbol).
    expect(result.reason).toBe('clear_forbidden')
    if (result.reason !== 'clear_forbidden') return
    expect(result.removed).toBe(0)
    expect(result.expected).toBe(3)

    expect(store.positions).toHaveLength(3)
    expect(store.positions.find(p => p.symbol === 'AAPL')!.shares).toBe(100)
    expect(store.positions.find(p => p.symbol === 'MSFT')).toBeDefined()
  })

  it('tells the user who can do it, not to retry', async () => {
    await upload(THREE)
    store.deleteIsSilentlyBlocked = true
    const result = await upload(positions([['AAPL', 1]]), { replaceExisting: true })
    if (result.ok) throw new Error('expected failure')

    const text = describeWriteFailure(result)
    expect(text).toContain('organization administrator')
    expect(text).toContain('still in place')
    expect(text).not.toContain('could not be saved')
  })
})

describe('a file listing the same symbol twice', () => {
  it('is refused BEFORE anything is written', async () => {
    const result = await upload(positions([['AAPL', 100], ['MSFT', 1], ['AAPL', 200]]))

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('duplicate_symbols')
    if (result.reason !== 'duplicate_symbols') return
    expect(result.symbols).toEqual(['AAPL'])

    // No half-written snapshot: this is the whole reason the check is first.
    expect(store.snapshots).toHaveLength(0)
    expect(store.positions).toHaveLength(0)
  })

  it('names the symbols instead of quoting a constraint', async () => {
    const result = await upload(positions([['AAPL', 1], ['AAPL', 2], ['TSLA', 3], ['TSLA', 4]]))
    if (result.ok) throw new Error('expected failure')

    const text = describeWriteFailure(result)
    expect(text).toContain('AAPL')
    expect(text).toContain('TSLA')
    expect(text).not.toContain('unique constraint')
  })

  it('finds duplicates in first-seen order and reports each once', () => {
    expect(
      duplicateSymbolsIn([
        { symbol: 'MSFT' }, { symbol: 'AAPL' }, { symbol: 'MSFT' },
        { symbol: 'AAPL' }, { symbol: 'MSFT' },
      ]),
    ).toEqual(['MSFT', 'AAPL'])
  })

  it('treats a clean file as clean', () => {
    expect(duplicateSymbolsIn([{ symbol: 'A' }, { symbol: 'B' }])).toEqual([])
  })
})

describe('the conflict report is counted, not read off total_positions', () => {
  it('reports the real row count when total_positions has drifted', async () => {
    await upload(THREE)
    // A trade adding a position to the latest snapshot, which is what
    // accepted-trade-service does. `total_positions` is not maintained.
    store.positions.push({
      id: 'pos-extra',
      snapshot_id: store.snapshots[0].id,
      portfolio_id: PORTFOLIO,
      organization_id: ORG,
      symbol: 'TSLA',
      shares: 10,
    })
    expect(store.snapshots[0].total_positions).toBe(3)

    const conflict = await findSnapshotConflict(PORTFOLIO, DATE, ORG)
    expect(conflict).not.toBeNull()
    expect(conflict!.positionCount).toBe(4)
  })

  it('returns null when the portfolio has nothing for that date', async () => {
    expect(await findSnapshotConflict(PORTFOLIO, DATE, ORG)).toBeNull()
  })

  it('does NOT count another organisation rows', async () => {
    await upload(THREE)
    store.positions.push({
      id: 'pos-other-org',
      snapshot_id: store.snapshots[0].id,
      organization_id: 'org-SOMEONE-ELSE',
      symbol: 'SPY',
      shares: 1,
    })

    const conflict = await findSnapshotConflict(PORTFOLIO, DATE, ORG)
    expect(conflict!.positionCount).toBe(3)
  })
})

describe('the double itself is honest', () => {
  it('REJECTS a plain insert of a second snapshot for the same date', async () => {
    // If this ever passes, every conflict test above is vacuous.
    const { supabase } = await import('../../supabase')
    await upload(THREE)

    const { error } = await (supabase as any)
      .from('portfolio_holdings_snapshots')
      .insert({ portfolio_id: PORTFOLIO, snapshot_date: DATE, organization_id: ORG })
      .select('id')
      .single()

    expect(error).not.toBeNull()
    expect(error.code).toBe('23505')
  })

  it('REJECTS a second position row for the same snapshot and symbol', async () => {
    const { supabase } = await import('../../supabase')
    const first = await upload(THREE)
    if (!first.ok) throw new Error('expected success')

    const { error } = await (supabase as any)
      .from('portfolio_holdings_positions')
      .insert([{ snapshot_id: first.snapshotId, symbol: 'AAPL', shares: 1 }])

    expect(error).not.toBeNull()
    expect(error.code).toBe('23505')
  })
})
