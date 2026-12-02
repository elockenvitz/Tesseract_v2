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
    self.single = async () => ({
      data: { id: `trade-${insertedRows.length}`, ...insertedRows[insertedRows.length - 1] },
      error: null,
    })
    self.maybeSingle = async () => ({ data: null, error: null })
    return self
  }
  return {
    supabase: {
      from: vi.fn((table: string) => chain(table)),
      rpc: vi.fn(async (name: string) => {
        calls.push(`rpc.${name}`)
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

const RESOLVED = {
  target_shares: 1200,
  delta_shares: 300,
  target_weight: 4.5,
  delta_weight: 0.5,
  notional_value: 1200 * 475.46,
  price_used: 475.46,
  price_as_of: '2026-12-01',
  price_basis: 'stored_close',
}

const context = { actorId: 'user-1', actorName: 'PM' } as never

beforeEach(() => {
  calls.length = 0
  insertedRows.length = 0
  archived.length = 0
  ideasMoved.length = 0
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
     * `price_basis` and `price_as_of` are deliberately absent from this
     * expectation: `accepted_trades` has no such columns, so the insert does
     * not carry them. They are consumed by `assertTradePriceIsBookable` at
     * the write boundary and then dropped.
     *
     * That the committed row records no basis or effective date for the price
     * it was booked at is a real provenance gap, noted as an adjacent finding
     * rather than widened into here. What this change is responsible for is
     * that the gate RECEIVES them, which the refusal tests above exercise.
     */
    expect(insertedRows[0]).not.toHaveProperty('price_basis')
  })
})
