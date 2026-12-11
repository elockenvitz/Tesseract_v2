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

/**
 * The store models migration `20261211210000`, because without it the
 * interesting half of a partial failure is invisible.
 *
 * ── Why the double has to grow a trigger ──────────────────────────────────
 *
 * This suite already proves the service REPORTS each failure distinctly. What
 * it could not see is what the failure LEAVES BEHIND, and that is where the
 * production defect lived: an upload is two separate PostgREST requests, so
 * request 1 commits the snapshot row carrying the writer's claim, and if
 * request 2 never lands the claim stands over zero positions. Measured on a
 * scratch cluster before the fix:
 *
 *     HOLE CONFIRMED: orphan snapshot still claims 250000000 / 149
 *                     with ZERO positions
 *
 * The migration closes it in the database: a BEFORE INSERT OR UPDATE trigger
 * on the snapshot overwrites both summary columns with values derived from
 * the positions, and three statement-level triggers on the positions table
 * re-derive them after any write there.
 *
 * So the store does the same two things. It is NOT emulating Postgres -- it
 * is modelling exactly the invariant the migration installs, so that a test
 * can assert the state a half-finished upload leaves. If the migration were
 * reverted, these assertions would still pass here and fail in production,
 * which is why the behavioural proof of the trigger itself lives in
 * `supabase/tests/holdings-snapshot-totals-derived.sql` against a real
 * cluster. This models it; that proves it.
 */
const deriveTotals = (snapshotId: string) => {
  const own = store.positions.filter(p => p.snapshot_id === snapshotId)
  const priced = own.filter(p => p.market_value !== null && p.market_value !== undefined)
  return {
    total_positions: own.length,
    // NULL, not 0, when nothing is priced -- `sum()` over all-NULL is NULL in
    // Postgres, and zero would assert the book is worth nothing.
    total_market_value: priced.length
      ? priced.reduce((t, p) => t + Number(p.market_value), 0)
      : null,
  }
}

/** The BEFORE INSERT OR UPDATE trigger on the snapshots table. */
const forceTotals = (snapshot: Row) => {
  Object.assign(snapshot, deriveTotals(snapshot.id))
}

/** The three AFTER statement triggers on the positions table. */
const recomputeTouched = (snapshotIds: Iterable<string>) => {
  for (const id of new Set(snapshotIds)) {
    const snap = store.snapshots.find(s => s.id === id)
    if (snap) Object.assign(snap, deriveTotals(id))
  }
}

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
        // AFTER DELETE, statement level. Read from the removed rows, which is
        // the OLD transition table.
        if (name === 'portfolio_holdings_positions') {
          recomputeTouched(removed.map(r => r.snapshot_id))
        }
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
          // BEFORE UPDATE: the writer's claim is discarded.
          forceTotals(clash)
          return { data: clash, error: null }
        }
        const created = { id: `snap-${store.nextId++}`, ...row }
        store.snapshots.push(created)
        // BEFORE INSERT: a brand-new snapshot has no positions, so 0 / NULL.
        forceTotals(created)
        return { data: created, error: null }
      }

      if (name === 'portfolio_holdings_positions') {
        if (store.failPositionsInsertWith) {
          const message = store.failPositionsInsertWith
          store.failPositionsInsertWith = null
          return { data: null, error: { message, code: 'XX000' } }
        }
        /*
         * NOT NULL, on the two columns production declares NOT NULL with no
         * DEFAULT. Read off the live schema, not assumed:
         *
         *   portfolio_id  uuid  NOT NULL  (no default)
         *   symbol        text  NOT NULL  (no default)
         *   snapshot_id   uuid  NOT NULL  (no default)  <- supplied by the
         *                                                  module itself
         *   shares        numeric NOT NULL DEFAULT 0
         *   everything else nullable
         *
         * Without this the store accepts a row Postgres would reject, and a
         * test asserting the pre-write refusal would pass whether or not the
         * refusal existed -- because the write would succeed either way. That
         * is the vacuous-gate failure mode, in a test double.
         */
        for (const row of incoming) {
          for (const column of ['portfolio_id', 'symbol', 'snapshot_id']) {
            if (row[column] === null || row[column] === undefined) {
              return {
                data: null,
                error: {
                  code: '23502',
                  message:
                    `null value in column "${column}" of relation ` +
                    '"portfolio_holdings_positions" violates not-null constraint',
                },
              }
            }
          }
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
        // AFTER INSERT, statement level.
        recomputeTouched(incoming.map(r => r.snapshot_id))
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
  rowsMissingRequiredColumns,
  describeWriteFailure,
} from '../holdings-snapshot-write'
import type { HoldingsSnapshotWriteResult } from '../holdings-snapshot-write'

/**
 * `price` is a parameter rather than a constant 100 so the unpriced case can
 * use this helper too.
 *
 * It was a constant, and `upload()` takes `ReturnType<typeof positions>` --
 * so the all-unpriced case, which overrides both price fields to null,
 * produced
 *
 *   TS2345: ... '{ price: null; market_value: null; ... }' is not assignable
 *           to '{ ...; price: number; market_value: number; ... }'
 *
 * on a run whose total had not risen. The fix is the type telling the truth
 * about the column, which is nullable, rather than a cast at the one call
 * site that needs it.
 */
function positions(symbols: Array<[string, number]>, price: number | null = 100) {
  return symbols.map(([symbol, shares]) => ({
    portfolio_id: PORTFOLIO,
    organization_id: ORG,
    asset_id: `asset-${symbol}`,
    symbol,
    shares,
    price,
    market_value: price === null ? null : shares * price,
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
      // `portfolio_id` was NOT here until the store learned NOT NULL, and
      // this test passed anyway -- on a row the real table would have
      // rejected with 23502 before it ever reached the unique index. It
      // asserted 23505 while exercising a row that could not get that far.
      // Adding the column makes it test the constraint in its own title.
      .insert([
        {
          snapshot_id: first.snapshotId,
          portfolio_id: PORTFOLIO,
          symbol: 'AAPL',
          shares: 1,
        },
      ])

    expect(error).not.toBeNull()
    expect(error.code).toBe('23505')
  })
})

/*
 * ── A position row missing a column the table requires ───────────────────
 *
 * `positionRows` is typed `Array<Record<string, unknown>>`, so nothing in the
 * type system stops a caller passing a row without `symbol` or
 * `portfolio_id`. The doc comment said "already resolved and validated";
 * that was a comment, not a check.
 *
 * What makes these tests non-vacuous is that the store above now enforces
 * NOT NULL with Postgres' real 23502. Remove the pre-write check and the
 * insert genuinely fails -- so the assertion that the snapshot was NOT
 * created is testing the guard, not testing the double.
 */
describe('a position row missing a column the table requires', () => {
  it('refuses a row with no symbol, and writes NOTHING', async () => {
    const rows = positions([['AAPL', 100], ['MSFT', 200]])
    delete (rows[1] as Record<string, unknown>).symbol

    const result = await upload(rows)

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected refusal')
    expect(result.reason).toBe('missing_required_columns')
    if (result.reason !== 'missing_required_columns') throw new Error('narrowing')
    expect(result.missing).toEqual([{ index: 1, column: 'symbol' }])

    // The whole point. Before this check the snapshot row existed with no
    // positions under it.
    expect(store.snapshots).toHaveLength(0)
    expect(store.positions).toHaveLength(0)
  })

  it('refuses a row with no portfolio_id, and writes NOTHING', async () => {
    const rows = positions([['AAPL', 100]])
    ;(rows[0] as Record<string, unknown>).portfolio_id = null

    const result = await upload(rows)

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected refusal')
    expect(result.reason).toBe('missing_required_columns')
    expect(store.snapshots).toHaveLength(0)
    expect(store.positions).toHaveLength(0)
  })

  it('refuses a symbol that is whitespace, which NOT NULL would have allowed', async () => {
    const rows = positions([['AAPL', 100]])
    ;(rows[0] as Record<string, unknown>).symbol = '   '

    const result = await upload(rows)

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected refusal')
    expect(result.reason).toBe('missing_required_columns')
    if (result.reason !== 'missing_required_columns') throw new Error('narrowing')
    expect(result.missing).toEqual([{ index: 0, column: 'symbol' }])
    expect(store.snapshots).toHaveLength(0)
  })

  it('does NOT refuse a row that merely omits a NULLABLE column', async () => {
    // asset_id, price, sector and the rest are nullable. A thin row is a
    // legitimate upload, and a check that rejected it would break the
    // feature rather than protect it.
    const result = await upload([
      { portfolio_id: PORTFOLIO, organization_id: ORG, symbol: 'AAPL', shares: 5 },
    ] as ReturnType<typeof positions>)

    expect(result.ok).toBe(true)
    expect(store.positions).toHaveLength(1)
  })

  it('does NOT require snapshot_id from the caller, which the module supplies', async () => {
    // snapshot_id is NOT NULL too, and absent from every caller's rows by
    // design -- it cannot exist until the snapshot does. A required-column
    // list that included it would reject every valid upload.
    expect(THREE.some(r => 'snapshot_id' in r)).toBe(false)
    const result = await upload(THREE)
    expect(result.ok).toBe(true)
    expect(store.positions.every(p => p.snapshot_id)).toBe(true)
  })

  it('PROVES the store would have rejected the row, so the test is not vacuous', async () => {
    // Bypass the service and write the bad row straight at the store. If this
    // succeeded, the two "writes NOTHING" assertions above would pass with
    // the guard deleted.
    // Typed rather than cast to `any`, unlike the three older probes in this
    // file: a new `any` is a new lint error, and the shape needed here is two
    // fields wide.
    type PgError = { code: string; message: string } | null
    const { supabase } = await import('../../supabase')
    const client = supabase as unknown as {
      from: (table: string) => {
        insert: (rows: unknown[]) => Promise<{ error: PgError }>
      }
    }

    const { error } = await client
      .from('portfolio_holdings_positions')
      .insert([{ snapshot_id: 'snap-x', portfolio_id: PORTFOLIO, shares: 1 }])

    if (!error) throw new Error('expected a NOT NULL violation, got none')
    expect(error.code).toBe('23502')
    expect(error.message).toContain('"symbol"')
  })
})

describe('rowsMissingRequiredColumns, directly', () => {
  it('reports the first missing column per row, not all of them', () => {
    expect(rowsMissingRequiredColumns([{}])).toEqual([
      { index: 0, column: 'portfolio_id' },
    ])
  })

  it('caps the list so a 400-line file does not render 400 errors', () => {
    const rows = Array.from({ length: 400 }, () => ({}))
    expect(rowsMissingRequiredColumns(rows)).toHaveLength(5)
    expect(rowsMissingRequiredColumns(rows, 2)).toHaveLength(2)
  })

  it('accepts a complete row', () => {
    expect(
      rowsMissingRequiredColumns([{ portfolio_id: 'p', symbol: 'AAPL' }]),
    ).toEqual([])
  })

  it('treats 0 and false as present, since neither is a missing value', () => {
    // Guards against a `!value` truthiness check, which would reject these.
    expect(
      rowsMissingRequiredColumns([{ portfolio_id: 0, symbol: false }]),
    ).toEqual([])
  })
})

describe('what the person uploading actually reads', () => {
  it('names the row and what is missing, in 1-based row numbers', async () => {
    const rows = positions([['AAPL', 100], ['MSFT', 200]])
    delete (rows[1] as Record<string, unknown>).symbol
    const result = await upload(rows)
    if (result.ok) throw new Error('expected refusal')

    const message = describeWriteFailure(result)
    // Row index 1 in the result, row 2 to a person reading the file.
    expect(message).toContain('row 2 has no symbol')
    expect(message).toContain('nothing was saved')
    // The copy guard forbids em dashes anywhere a user can see them.
    expect(message).not.toContain('\u2014')
  })

  it('has a message for EVERY failure reason, with no fallthrough', async () => {
    // describeWriteFailure switches on `reason` with no default. TypeScript
    // catches a missing case at compile time, but the repo's typecheck has a
    // known error ceiling, so this asserts it at runtime too: a new reason
    // with no case returns undefined, and that reaches a toast as "undefined".
    const reasons: Array<Extract<HoldingsSnapshotWriteResult, { ok: false }>> = [
      { ok: false, reason: 'duplicate_symbols', symbols: ['AAPL'] },
      { ok: false, reason: 'missing_required_columns', missing: [{ index: 0, column: 'symbol' }] },
      { ok: false, reason: 'snapshot_failed', message: 'x' },
      { ok: false, reason: 'clear_failed', message: 'x' },
      { ok: false, reason: 'positions_failed', message: 'x' },
      { ok: false, reason: 'clear_forbidden', removed: 0, expected: 3, snapshotId: 's' },
      {
        ok: false,
        reason: 'conflict',
        // `source` is required on SnapshotConflict and I left it out. The
        // compiler caught it; worth noting, because this file is one of the
        // few whose types are real.
        conflict: {
          snapshotId: 's',
          snapshotDate: DATE,
          positionCount: 3,
          source: 'manual_upload',
        },
      },
    ]
    for (const r of reasons) {
      const message = describeWriteFailure(r)
      expect(typeof message, `reason ${r.reason} has no message`).toBe('string')
      expect(message.length, `reason ${r.reason} has an empty message`).toBeGreaterThan(20)
      expect(message).not.toContain('undefined')
    }
  })
})

/**
 * What a half-finished upload LEAVES BEHIND, not just what it reports.
 *
 * ── The gap these close ───────────────────────────────────────────────────
 *
 * Everything above proves the service reports each failure distinctly. None
 * of it could see the snapshot ROW left behind, and that is where the
 * production defect lived.
 *
 * An upload is two separate PostgREST requests, which are two separate
 * transactions. Request 1 commits the snapshot row carrying the writer's
 * claimed total. Request 2 writes the positions. A trigger that reacts to
 * position writes cannot help when no position is ever written -- and
 * reordering the two statements cannot either, because each commits alone.
 *
 * Measured on a scratch cluster with only the position triggers installed:
 *
 *     HOLE CONFIRMED: orphan snapshot still claims 250000000 / 149
 *                     with ZERO positions
 *
 * Migration `20261211210000` closes it on the snapshot side, and the store
 * models both halves (see `deriveTotals`). These cases assert the state, so
 * the two compose.
 */
describe('a failed upload leaves no misleading summary', () => {
  it('reports the failure AND leaves 0 / NULL behind, not the claim', async () => {
    store.failPositionsInsertWith = 'connection reset'
    const result = await upload(THREE)

    // Reported, as before.
    expect(result).toMatchObject({ ok: false, reason: 'positions_failed' })

    // And the row it left is honest. Before the migration this said
    // 60000 / 3 with nothing underneath it.
    const snap = store.snapshots.find(s => s.portfolio_id === PORTFOLIO)
    expect(snap).toBeDefined()
    expect(store.positions).toHaveLength(0)
    expect(snap!.total_positions).toBe(0)
    expect(snap!.total_market_value).toBeNull()
  })

  it('is not vacuous: the claim the writer sent really was 60000 / 3', async () => {
    /*
     * Without this, the case above would pass against a service that simply
     * stopped sending the figures -- a different change with a different risk
     * profile. The writer still sends them; they are DISCARDED.
     */
    store.failPositionsInsertWith = 'connection reset'
    await upload(THREE)
    const sent = THREE.reduce((s, r) => s + (r.market_value ?? 0), 0)
    expect(sent).toBe(60000)
    expect(store.snapshots[0].total_market_value).not.toBe(sent)
  })

  it('a successful upload produces an internally consistent record', async () => {
    const result = await upload(THREE)
    expect(result).toMatchObject({ ok: true })

    const snap = store.snapshots[0]
    const own = store.positions.filter(p => p.snapshot_id === snap.id)
    expect(snap.total_positions).toBe(own.length)
    expect(snap.total_market_value).toBe(
      own.reduce((t, p) => t + Number(p.market_value), 0),
    )
    expect(snap.total_market_value).toBe(60000)
  })

  it('a REPLACEMENT that fails mid-way leaves 0 / NULL, not the old totals', async () => {
    /*
     * This writer replaces by DELETE then INSERT, so there is a window with
     * no positions. If the insert fails the window never closes.
     *
     * The honest record for that state is "no positions, value unknown" --
     * which is what it now says. Reporting the OLD totals would be worse
     * than reporting the new claim: it would describe a book that is no
     * longer there.
     */
    await upload(THREE)
    expect(store.snapshots[0].total_market_value).toBe(60000)

    store.failPositionsInsertWith = 'statement timeout'
    const result = await upload(positions([['AAPL', 1]]), { replaceExisting: true })

    expect(result).toMatchObject({ ok: false, reason: 'positions_failed' })
    expect(store.positions).toHaveLength(0)
    expect(store.snapshots[0].total_positions).toBe(0)
    expect(store.snapshots[0].total_market_value).toBeNull()
  })

  it('the RETRY after that failure lands a consistent record', async () => {
    await upload(THREE)
    store.failPositionsInsertWith = 'statement timeout'
    await upload(positions([['AAPL', 1]]), { replaceExisting: true })

    // Same payload again, nothing stubbed to fail.
    const retry = await upload(positions([['AAPL', 1]]), { replaceExisting: true })
    expect(retry).toMatchObject({ ok: true })

    const snap = store.snapshots[0]
    expect(store.snapshots).toHaveLength(1)
    expect(snap.total_positions).toBe(1)
    expect(snap.total_market_value).toBe(100)
    expect(store.positions).toHaveLength(1)
  })

  it('a clear that RLS silently blocks leaves the old record intact and consistent', async () => {
    /*
     * The non-admin case: DELETE matches nothing and reports no error. The
     * service detects it by counting returned rows and refuses with
     * `clear_forbidden`. The record must still describe the positions that
     * are genuinely there -- the OLD ones, because nothing was removed.
     */
    await upload(THREE)
    store.deleteIsSilentlyBlocked = true
    const result = await upload(positions([['AAPL', 1]]), { replaceExisting: true })

    expect(result).toMatchObject({ ok: false, reason: 'clear_forbidden' })
    const snap = store.snapshots[0]
    expect(store.positions).toHaveLength(3)
    expect(snap.total_positions).toBe(3)
    expect(snap.total_market_value).toBe(60000)
  })

  it('an all-unpriced upload reports NULL value, never zero', async () => {
    const unpriced = positions([['AAPL', 10], ['MSFT', 20]], null)
    expect(unpriced.every(r => r.market_value === null)).toBe(true)
    const result = await upload(unpriced)
    expect(result).toMatchObject({ ok: true })

    const snap = store.snapshots[0]
    expect(snap.total_positions).toBe(2)
    // Zero would assert the book is worth nothing and give a sizing surface a
    // zero denominator.
    expect(snap.total_market_value).toBeNull()
    expect(snap.total_market_value).not.toBe(0)
  })
})
