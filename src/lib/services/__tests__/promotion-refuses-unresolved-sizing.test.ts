/**
 * F-003b at the promotion boundary: refused means NOTHING was written.
 *
 * `promotion-sizing.test.ts` proves the verdict. This file proves the
 * consequence, which is the part a PM experiences and the part the module
 * tests cannot reach: that a batch containing one unsized variant commits
 * zero trades, archives zero variants and advances zero ideas.
 *
 * ── Why all-or-nothing is the requirement and not a nicety ───────────────
 *
 * The old loop called `createAcceptedTrade` once per variant as it walked the
 * list. A batch of three whose second variant had never been sized would
 * therefore have committed the first trade, then produced the stuck row for
 * the second -- because the shared price gate returns early on a row that
 * moves no position -- and carried on. The PM saw a success. Production holds
 * one such row: MSFT, source `simulation`, sizing_input "+0.5", every
 * quantity NULL, execution_status `in_progress`, in Global Equity Core.
 *
 * That row is PRESERVED as evidence. What is tested here is that the path
 * which created it cannot create another.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const calls: string[] = []
const insertedRows: Array<Record<string, unknown>> = []
let variantRows: Array<Record<string, unknown>> = []
/** Make the Nth accepted_trades insert fail at the database. 0 = never. */
let failInsertNumber = 0
/** Every holdings RPC that actually ran, i.e. every real money movement. */
const holdingsApplied: string[] = []

vi.mock('../../supabase', () => {
  const chain = (table: string): Record<string, unknown> => {
    const self: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'lte', 'order', 'limit', 'update', 'delete']) {
      self[m] = (...a: unknown[]) => { calls.push(`${table}.${m}(${a.length})`); return self }
    }
    // `.in()` is where the variant fetch lands, so it resolves.
    self.in = (...a: unknown[]) => {
      calls.push(`${table}.in(${a.length})`)
      if (table === 'lab_variants') {
        return Promise.resolve({ data: variantRows, error: null })
      }
      return self
    }
    self.insert = (row: Record<string, unknown>) => {
      calls.push(`${table}.insert`)
      insertedRows.push(row)
      return self
    }
    self.single = async () => {
      const n = insertedRows.length
      // A database-level failure on the Nth insert: a unique conflict, a
      // trigger rejection, a dropped connection. Pre-validation cannot
      // prevent any of them.
      if (failInsertNumber > 0 && n === failInsertNumber) {
        return { data: null, error: { message: 'duplicate key value violates unique constraint' } }
      }
      return {
        data: { id: `trade-${n}`, ...insertedRows[n - 1] },
        error: null,
      }
    }
    self.maybeSingle = async () => ({ data: null, error: null })
    return self
  }
  return {
    supabase: {
      from: vi.fn((table: string) => chain(table)),
      rpc: vi.fn(async (name: string, args?: Record<string, unknown>) => {
        calls.push(`rpc.${name}`)
        if (name === 'apply_trade_to_holdings') {
          // This is the money moving. Record it.
          holdingsApplied.push(String(args?.p_trade_id ?? args?.p_portfolio_id ?? 'unknown'))
          return { data: { applied: true }, error: null }
        }
        return { data: { applied: true }, error: null }
      }),
    },
  }
})

// Side-effect collaborators. None of these may run on a refusal.
const archived: string[] = []
const ideasMoved: string[] = []
vi.mock('../intent-variant-service', () => ({
  archiveCommittedVariant: vi.fn(async (id: string) => { archived.push(id) }),
}))
vi.mock('../trade-idea-service', () => ({
  moveTradeIdea: vi.fn(async (a: { tradeId: string }) => { ideasMoved.push(a.tradeId) }),
  reconcileOutcomeAfterRevert: vi.fn(async () => undefined),
}))

import { bulkPromoteFromSimulation } from '../accepted-trade-service'
import { UnresolvedSizingError } from '../../trade-lab/promotion-sizing'

const BOOK = 'b7764e0d-add9-4a28-902b-5c91574213cc'

const variant = (
  id: string, symbol: string, computed: Record<string, unknown> | null,
  over: Record<string, unknown> = {},
) => ({
  id,
  asset_id: `a-${symbol}`,
  portfolio_id: BOOK,
  action: 'add',
  sizing_input: '+0.5',
  sizing_spec: null,
  computed,
  trade_queue_item_id: null,
  proposal_id: null,
  asset: { id: `a-${symbol}`, symbol, company_name: symbol, sector: 'Technology' },
  ...over,
})

/*
 * Yesterday, read once.
 *
 * This was the literal `'2026-12-01'`. `createAcceptedTrade` calls
 * `assertBookablePrice`, which judges age against the wall clock and throws
 * on a stale price, so the literal meant these cases asserted "a resolved
 * batch promotes" only for as long as 2026-12-01 stayed recent. They passed
 * on 2026-12-02 and threw `UnusablePriceError` on 2026-12-07 -- two failures
 * in a REQUIRED check, on `main`, with no code change.
 *
 * The subject here is a FRESH price, so the fixture has to stay fresh. One
 * clock reading for the whole file: two `Date.now()` calls a millisecond
 * apart have reddened CI in this repo before.
 */
const RUN_NOW = Date.now()
const YESTERDAY = new Date(RUN_NOW - 86_400_000).toISOString().slice(0, 10)

const RESOLVED = {
  target_shares: 1200,
  delta_shares: 300,
  target_weight: 4.5,
  delta_weight: 0.5,
  notional_value: 1200 * 475.46,
  price_used: 475.46,
  price_as_of: YESTERDAY,
  price_basis: 'stored_close',
}

const context = { actorId: 'user-1', actorName: 'PM' } as never

beforeEach(() => {
  calls.length = 0
  insertedRows.length = 0
  archived.length = 0
  ideasMoved.length = 0
  holdingsApplied.length = 0
  failInsertNumber = 0
})

const tradeInserts = () => calls.filter(c => c === 'accepted_trades.insert').length

describe('a refused promotion writes nothing at all', () => {
  it('commits ZERO trades when one variant of three is unsized', async () => {
    variantRows = [
      variant('v-1', 'AAPL', RESOLVED),
      variant('v-2', 'MSFT', null), // the production shape
      variant('v-3', 'NVDA', RESOLVED),
    ]

    await expect(
      bulkPromoteFromSimulation({ variantIds: ['v-1', 'v-2', 'v-3'], portfolioId: BOOK, context }),
    ).rejects.toThrow(UnresolvedSizingError)

    // THE assertion. The old loop would have committed AAPL before reaching
    // MSFT, so a non-zero count here is the defect returning.
    expect(tradeInserts(), 'no trade may be committed when the batch is refused').toBe(0)
    expect(insertedRows).toHaveLength(0)
  })

  it('archives no variant and advances no idea when refused', async () => {
    variantRows = [
      variant('v-1', 'AAPL', RESOLVED, { trade_queue_item_id: 'tq-1' }),
      variant('v-2', 'MSFT', null),
    ]

    await expect(
      bulkPromoteFromSimulation({ variantIds: ['v-1', 'v-2'], portfolioId: BOOK, context }),
    ).rejects.toThrow(UnresolvedSizingError)

    // A promoted variant is archived out of Trade Lab and its idea is moved to
    // the final stage. Both are irreversible-feeling to a PM, and neither may
    // happen for a promotion that did not occur.
    expect(archived, 'nothing may be archived out of Trade Lab').toEqual([])
    expect(ideasMoved, 'no idea may be advanced').toEqual([])
  })

  it('names every unresolved variant in the error, so the PM can re-size', async () => {
    variantRows = [
      variant('v-1', 'MSFT', null),
      variant('v-2', 'AAPL', { ...RESOLVED, price_as_of: null }),
      variant('v-3', 'NVDA', RESOLVED),
    ]

    const err = await bulkPromoteFromSimulation({
      variantIds: ['v-1', 'v-2', 'v-3'], portfolioId: BOOK, context,
    }).catch((e: unknown) => e)

    expect(err).toBeInstanceOf(UnresolvedSizingError)
    const e = err as UnresolvedSizingError
    expect(e.refusals).toHaveLength(2)
    expect(e.message).toContain('MSFT')
    expect(e.message).toContain('AAPL')
    // NVDA was fine, so it must not be blamed.
    expect(e.message).not.toContain('NVDA')
    expect(e.message).toContain('Nothing was committed')
  })

  it('refuses a variant sized against another book, even when fully resolved', async () => {
    // Correct portfolio context: the share count describes the book it was
    // sized against, and `lab_variants` has always recorded which.
    variantRows = [variant('v-1', 'MSFT', RESOLVED, { portfolio_id: 'another-book' })]

    await expect(
      bulkPromoteFromSimulation({ variantIds: ['v-1'], portfolioId: BOOK, context }),
    ).rejects.toThrow(/different portfolio/i)
    expect(tradeInserts()).toBe(0)
  })
})

describe('atomicity: a database failure part-way through the batch', () => {
  /*
   * Pre-validation is necessary and NOT sufficient.
   *
   * Every variant can pass `assessPromotionSizing` and the batch can still
   * fail at the database on the second insert -- a unique conflict, the
   * F-003b trigger, a dropped connection. Nothing in the application layer
   * can prevent that, so the question is what state it leaves behind.
   *
   * `createAcceptedTrade` inserts, then calls `apply_trade_to_holdings`,
   * which MOVES SHARES AND CASH, then updates the status. Per trade. So by
   * the time the second insert is attempted, the first trade's money has
   * already moved -- and if the second insert fails, that movement stands
   * with no second half.
   */
  it('does not move money for any trade when a later insert fails', async () => {
    variantRows = [
      variant('v-1', 'AAPL', RESOLVED),
      variant('v-2', 'MSFT', RESOLVED),
      variant('v-3', 'NVDA', RESOLVED),
    ]
    failInsertNumber = 2 // the second insert fails at the database

    await expect(
      bulkPromoteFromSimulation({ variantIds: ['v-1', 'v-2', 'v-3'], portfolioId: BOOK, context }),
    ).rejects.toThrow()

    // THE requirement: commit the whole batch, or leave no partial financial
    // write behind. A non-empty list here means trade 1's shares and cash
    // moved while trades 2 and 3 never happened.
    expect(
      holdingsApplied,
      'no holdings may move when the batch cannot complete',
    ).toEqual([])
  })

  it('archives nothing and advances no idea when an insert fails mid-batch', async () => {
    variantRows = [
      variant('v-1', 'AAPL', RESOLVED, { trade_queue_item_id: 'tq-1' }),
      variant('v-2', 'MSFT', RESOLVED),
    ]
    failInsertNumber = 2

    await expect(
      bulkPromoteFromSimulation({ variantIds: ['v-1', 'v-2'], portfolioId: BOOK, context }),
    ).rejects.toThrow()

    expect(archived, 'a failed batch may not archive variants out of Trade Lab').toEqual([])
    expect(ideasMoved, 'a failed batch may not advance ideas').toEqual([])
  })
})

describe('a fully resolved batch still promotes', () => {
  it('commits every trade when all sizings are resolved', async () => {
    // The guard must not be a blanket refusal -- that would "fix" F-003b by
    // breaking promotion.
    variantRows = [
      variant('v-1', 'AAPL', RESOLVED),
      variant('v-2', 'MSFT', RESOLVED),
    ]

    const out = await bulkPromoteFromSimulation({
      variantIds: ['v-1', 'v-2'], portfolioId: BOOK, context,
    })

    expect(out).toHaveLength(2)
    expect(tradeInserts()).toBe(2)
  })

  it('writes the resolved quantities and provenance, not nulls', async () => {
    variantRows = [variant('v-1', 'MSFT', RESOLVED)]

    await bulkPromoteFromSimulation({ variantIds: ['v-1'], portfolioId: BOOK, context })

    expect(insertedRows[0]).toMatchObject({
      source: 'simulation',
      target_shares: 1200,
      delta_shares: 300,
      target_weight: 4.5,
      delta_weight: 0.5,
      price_at_acceptance: 475.46,
    })
    // The whole point: these are no longer nullable-by-accident.
    expect(insertedRows[0].target_shares).not.toBeNull()
    expect(insertedRows[0].delta_shares).not.toBeNull()
    expect(insertedRows[0].price_at_acceptance).not.toBeNull()

    /*
     * ── INVERTED 2026-12-11, and the inversion is the point ──────────────
     *
     * This read `expect(insertedRows[0]).not.toHaveProperty('price_basis')`,
     * with a comment explaining that `accepted_trades` has no such column so
     * the insert does not carry it, and calling the resulting provenance gap
     * "an adjacent finding rather than widened into here".
     *
     * The gap is now closed --
     * `20261211170000_accepted_trade_price_provenance.sql` adds the columns
     * and the insert writes them -- so the old assertion was actively holding
     * the defect in place. A test that asserts the absence of a thing that
     * SHOULD exist turns the fix into a test failure, which is the third time
     * that pattern has appeared in this repository.
     *
     * So it now asserts the opposite: a committed trade sized off a price
     * records which price, from where, when it was true, and whether a
     * staleness rule was waived to accept it.
     */
    expect(insertedRows[0]).toHaveProperty('price_basis')
    expect(insertedRows[0]).toHaveProperty('price_as_of')
    expect(insertedRows[0]).toHaveProperty('price_gated')
    expect(insertedRows[0].price_basis).toBe('stored_close')
    expect(insertedRows[0].price_as_of).not.toBeNull()
    // `false`, not null: this price WAS judged, and no rule was waived.
    expect(insertedRows[0].price_gated).toBe(false)
  })
})
