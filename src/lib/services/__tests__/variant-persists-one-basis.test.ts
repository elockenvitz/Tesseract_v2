/**
 * The PERSISTED Trade Lab row is computed in one valuation basis.
 *
 * ── Why this file exists, and why the unit tests were not enough ──────────
 *
 * `normalize-sizing.ts` was corrected in #445 and 20 unit tests passed. I then
 * reported the application defect fixed. That was wrong, and this file is the
 * check that would have caught it.
 *
 * The three call sites I had fixed in `SimulationPage.tsx` are the OPTIMISTIC
 * TEMP ROWS -- the placeholder a checkbox paints before the server answers.
 * The row the pro-forma table actually renders comes from
 * `lab_variants.computed`, written by `createVariant` and `updateVariant` in
 * `intent-variant-service.ts`. Those built their `NormalizationContext`
 * without `valuation_price`, so the STORED row was still computed in two
 * bases while every unit test passed.
 *
 * The lesson generalises: a corrected pure function plus a green unit suite
 * says nothing about whether the caller that writes the database passes the
 * new argument. So this test asserts on the INSERT PAYLOAD, which is the
 * thing the table reads.
 *
 * Fixture is the production case: Global Equity Core, NVDA valued at 138.81
 * in the simulation baseline, sized at a separately resolved 129.86.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { AssetPrice, RoundingConfig } from '../../../types/trading'

type Op = [string, unknown[]]
const db = { calls: [] as { table: string; ops: Op[] }[] }

vi.mock('../../supabase', () => ({
  supabase: {
    rpc: async () => ({ data: null, error: null }),
    from: (table: string) => {
      const call = { table, ops: [] as Op[] }
      db.calls.push(call)
      const chain: Record<string, unknown> = {}
      for (const op of ['select', 'insert', 'update', 'delete', 'eq', 'neq', 'in', 'is',
                        'not', 'order', 'limit', 'maybeSingle', 'single']) {
        chain[op] = (...args: unknown[]) => { call.ops.push([op, args]); return chain }
      }
      chain.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: { id: 'v1' }, error: null }).then(resolve)
      return chain
    },
  },
}))

vi.mock('../../audit/emit', () => ({ emitAuditEvent: vi.fn(async () => {}) }))
vi.mock('../audit-service', () => ({ emitAuditEvent: vi.fn(async () => {}) }))

const { createVariant } = await import('../intent-variant-service')

const TOTAL = 294_496_409.40144956
const VALUATION = 138.80999755859375
const EXECUTION = 129.86
const SHARES = 57_111
const TARGET = 6.07998447

const LOT: RoundingConfig = { lot_size: 1, min_lot_behavior: 'round', round_direction: 'nearest' }

const execPrice: AssetPrice = {
  asset_id: 'nvda', price: EXECUTION, timestamp: '2026-12-08T21:00:00Z',
  source: 'realtime', as_of: '2026-12-08', basis: 'stored_close',
}

const ctx = {
  actorId: 'u1', actorName: 'Pilot', actorRole: 'pm',
  requestId: 'req-1', uiSource: 'test', actorEmail: 'pm@test.invalid',
} as never

/** The `computed` block that was actually handed to the database. */
async function persistedComputed(valuationPrice: number | null) {
  db.calls = []
  await createVariant({
    input: {
      lab_id: 'lab-1', view_id: null, asset_id: 'nvda',
      action: 'buy', sizing_input: String(TARGET),
    } as never,
    portfolioId: 'gec',
    currentPosition: {
      shares: SHARES,
      weight: ((SHARES * VALUATION) / TOTAL) * 100,
      cost_basis: null,
      active_weight: null,
    },
    price: execPrice,
    valuationPrice,
    portfolioTotalValue: TOTAL,
    roundingConfig: LOT,
    hasBenchmark: false,
    context: ctx,
  })

  const insert = db.calls
    .filter(c => c.table === 'lab_variants')
    .flatMap(c => c.ops)
    .find(([op]) => op === 'insert')
  expect(insert, 'createVariant did not insert into lab_variants').toBeTruthy()
  return (insert![1][0] as { computed: Record<string, number | null> }).computed
}

beforeEach(() => { db.calls = [] })

describe('the row written to lab_variants is sized in one basis', () => {
  it('threads valuationPrice all the way into the persisted computed block', async () => {
    const computed = await persistedComputed(VALUATION)

    /* Derived here from the instruction and the snapshot, not copied from output. */
    const currentWeight = ((SHARES * VALUATION) / TOTAL) * 100
    const deltaDollars = ((TARGET - currentWeight) / 100) * TOTAL
    const expectedDelta = Math.round(deltaDollars / VALUATION)

    expect(computed.delta_shares).toBe(expectedDelta)
    expect(computed.target_shares).toBe(SHARES + expectedDelta)
    /* The proof the argument survived the whole call chain. */
    expect(computed.valuation_price_used).toBe(VALUATION)
    expect(computed.price_used).toBe(EXECUTION)
  })

  it('persists the instructed target weight, not a restatement at the execution price', async () => {
    const computed = await persistedComputed(VALUATION)
    expect(computed.target_weight!).toBeCloseTo(TARGET, 3)
  })

  it('persists an achieved weight distinct from the instructed target', async () => {
    const computed = await persistedComputed(VALUATION)
    expect(computed.achieved_weight).not.toBeNull()
    expect(computed.achieved_weight!).toBeLessThan(TARGET)
    expect(computed.achieved_weight!).toBeGreaterThan(TARGET - 0.1)
  })

  it('persists a cash impact at the EXECUTION price, which is what the desk pays', async () => {
    const computed = await persistedComputed(VALUATION)
    expect(computed.notional_value!).toBeCloseTo(Math.abs(computed.delta_shares!) * EXECUTION, 2)
  })

  /*
   * The falsifier. Omitting the argument must reproduce the OLD stored row,
   * which is both the backward-compatibility guarantee and the proof that
   * these assertions are sensitive to the argument at all. If this test
   * produced the same numbers as the one above, none of them would mean
   * anything.
   */
  it('reproduces the old two-basis row when the caller omits it, and they DIFFER', async () => {
    const fixed = await persistedComputed(VALUATION)
    const legacy = await persistedComputed(null)

    expect(legacy.valuation_price_used).toBe(EXECUTION)
    expect(legacy.delta_shares).not.toBe(fixed.delta_shares)
    /* Execution below valuation over-buys, so the old row holds MORE shares. */
    expect(legacy.delta_shares!).toBeGreaterThan(fixed.delta_shares!)
    /* And materially: thousands of shares, not a rounding step. */
    expect(legacy.delta_shares! - fixed.delta_shares!).toBeGreaterThan(4_000)
  })
})
