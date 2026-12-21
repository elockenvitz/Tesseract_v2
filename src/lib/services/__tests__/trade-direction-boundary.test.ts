/**
 * A buy may not sell, at the boundary every caller passes through.
 *
 * ── Why this file exists next to the sizing tests ────────────────────────
 *
 * `accept-sizing` refuses a reversed direction, and
 * `accept-sizing-market-basis.test.ts` pins that. But `computeAcceptSizing`
 * is reached by exactly one of the six functions that reach
 * `createAcceptedTrade`:
 *
 *     acceptFromInboxToAcceptedTrade   sized    <- the only one
 *     createCorrectionTrade            unsized
 *     bulkPromoteFromSimulation        unsized
 *     createAdHocAcceptedTrade         unsized
 *     bulkPromoteWithBatch             unsized
 *     executeSimVariants (Trade Lab)   unsized
 *
 * A guard in the sizing path therefore leaves five ways to commit a buy that
 * sells. These tests exercise the funnel itself, with inputs that never go
 * near the sizing code, so they fail if the guard is ever moved back
 * upstream.
 *
 * They assert ZERO WRITES on refusal, not just that an error is raised. The
 * order matters: `apply_trade_to_holdings` moves shares AND cash, so a guard
 * that threw after the insert would leave a committed trade and a moved book
 * behind the exception.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

type Op = [string, unknown[]]

const db = vi.hoisted(() => ({
  calls: [] as Array<{ table: string; ops: Op[] }>,
  rpc: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  holdingsSource: 'manual_eod' as string,
  tradeRow: { id: 'at-1' } as Record<string, unknown> | null,
}))

vi.mock('../../supabase', () => {
  const builder = (table: string) => {
    const ops: Op[] = []
    const entry = { table, ops }
    db.calls.push(entry)
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'in', 'order', 'limit', 'is', 'neq', 'lte', 'gte']) {
      b[m] = (...a: unknown[]) => { ops.push([m, a]); return b }
    }
    for (const m of ['insert', 'update', 'upsert', 'delete']) {
      b[m] = (...a: unknown[]) => { ops.push([m, a]); return b }
    }
    b.single = async () => ({ data: db.tradeRow, error: null })
    b.maybeSingle = async () => ({
      data: table === 'portfolios' ? { holdings_source: db.holdingsSource } : db.tradeRow,
      error: null,
    })
    b.then = (res: (v: unknown) => unknown) => res({ data: [], error: null })
    return b
  }
  return {
    supabase: {
      from: (t: string) => builder(t),
      rpc: async (fn: string, args: Record<string, unknown>) => {
        db.rpc.push({ fn, args })
        return { data: { shares_before: 0, shares_after: 0, applied: true }, error: null }
      },
      auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) },
    },
  }
})

const { createAcceptedTrade, ReversedTradeDirectionError } =
  await import('../accepted-trade-service')

const TODAY = new Date().toISOString().slice(0, 10)

/** A fully-sized input, as the five unsized callers supply one. */
const base = {
  portfolio_id: 'p1',
  asset_id: 'a-msft',
  asset_symbol: 'MSFT',
  source: 'simulation' as const,
  accepted_by: 'u1',
  price_at_acceptance: 484.52,
  price_basis: 'stored_close' as const,
  price_as_of: TODAY,
}

beforeEach(() => {
  db.calls = []
  db.rpc = []
  db.holdingsSource = 'manual_eod'
  db.tradeRow = { id: 'at-1' }
})

/** Did anything at all reach the database? */
const wrote = () =>
  db.calls.some(c => c.ops.some(([m]) => m === 'insert' || m === 'update' || m === 'delete'))
  || db.rpc.length > 0

describe('the funnel refuses a reversed direction', () => {
  /*
   * The exact production record. Accepted trade 180dc9cd, MSFT, "Tech &
   * Consumer Growth", 2026-11-20: action `buy`, delta_shares -1674. It is
   * execution_status 'complete' and has never been reverted.
   */
  it('refuses the MSFT shape: a buy that sells 1,674 shares', async () => {
    await expect(createAcceptedTrade({
      ...base, action: 'buy', delta_shares: -1674, target_shares: 3126,
      notional_value: 720154.8,
    } as never)).rejects.toBeInstanceOf(ReversedTradeDirectionError)
  })

  it('names the action and the quantity, so the refusal is actionable', async () => {
    await createAcceptedTrade({
      ...base, action: 'buy', delta_shares: -1674,
    } as never).then(
      () => { throw new Error('expected a refusal') },
      (e: Error) => {
        expect(e.message).toMatch(/"buy"/)
        expect(e.message).toMatch(/1,674/)
        expect(e.message).toMatch(/increase the position/)
      },
    )
  })

  it('writes NOTHING when it refuses: no insert, no holdings RPC, no cash', async () => {
    await createAcceptedTrade({
      ...base, action: 'buy', delta_shares: -1674,
    } as never).catch(() => {})

    expect(wrote()).toBe(false)
    // Named explicitly: this RPC is what moves shares and cash.
    expect(db.rpc.find(r => r.fn === 'apply_trade_to_holdings')).toBeUndefined()
  })

  it('refuses an add that sells', async () => {
    await expect(createAcceptedTrade({
      ...base, action: 'add', delta_shares: -1,
    } as never)).rejects.toBeInstanceOf(ReversedTradeDirectionError)
  })

  it('refuses a sell that buys', async () => {
    await expect(createAcceptedTrade({
      ...base, action: 'sell', delta_shares: 500,
    } as never)).rejects.toBeInstanceOf(ReversedTradeDirectionError)
  })

  it('refuses a trim that buys', async () => {
    await expect(createAcceptedTrade({
      ...base, action: 'trim', delta_shares: 1,
    } as never)).rejects.toBeInstanceOf(ReversedTradeDirectionError)
  })
})

describe('the funnel still books every legitimate shape', () => {
  it('a buy that buys', async () => {
    await expect(createAcceptedTrade({
      ...base, action: 'buy', delta_shares: 5263, target_shares: 142486,
    } as never)).resolves.toBeTruthy()
  })

  it('a sell that sells', async () => {
    await expect(createAcceptedTrade({
      ...base, action: 'sell', delta_shares: -500,
    } as never)).resolves.toBeTruthy()
  })

  it('a trim that trims', async () => {
    await expect(createAcceptedTrade({
      ...base, action: 'trim', delta_shares: -2110,
    } as never)).resolves.toBeTruthy()
  })

  it('an add that adds', async () => {
    await expect(createAcceptedTrade({
      ...base, action: 'add', delta_shares: 100,
    } as never)).resolves.toBeTruthy()
  })

  /*
   * The shapes the guard deliberately lets through. A trade with no share
   * movement cannot reverse one -- `apply_trade_to_holdings` writes nothing
   * for it -- and 4 of production's 56 rows are legitimately unsized.
   */
  it('an unsized trade (null delta)', async () => {
    await expect(createAcceptedTrade({
      ...base, action: 'buy', delta_shares: null,
    } as never)).resolves.toBeTruthy()
  })

  it('a zero-delta trade', async () => {
    await expect(createAcceptedTrade({
      ...base, action: 'buy', delta_shares: 0,
    } as never)).resolves.toBeTruthy()
  })

  it('a hold, which is not direction-bearing', async () => {
    await expect(createAcceptedTrade({
      ...base, action: 'hold', delta_shares: -5,
    } as never)).resolves.toBeTruthy()
  })

  it('a new position: a buy from nothing', async () => {
    await expect(createAcceptedTrade({
      ...base, action: 'buy', delta_shares: 1000, target_shares: 1000,
    } as never)).resolves.toBeTruthy()
  })

  it('a full close: a sell to zero', async () => {
    await expect(createAcceptedTrade({
      ...base, action: 'sell', delta_shares: -4800, target_shares: 0,
    } as never)).resolves.toBeTruthy()
  })
})
