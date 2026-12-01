/**
 * `in_progress` at the write boundary: refused, and refused with zero writes.
 *
 * ── The defect ───────────────────────────────────────────────────────────
 *
 * `updateExecutionStatus` gated one transition out of four. `'complete'`
 * reads the trade and refuses when there is no executable share quantity.
 * `'cancelled'` releases the open-trade slot. `'in_progress'` stamped
 * `execution_started_at` and `executed_by` on whatever row it was handed, and
 * then wrote an auto-comment saying the status had changed.
 *
 * Production, 30 Nov 2026, `c743234e-20a2-490a-a891-ce17f1846e5b`:
 *
 *   accepted_trade_comments (the entire audit trail -- one row)
 *     18:14:33.471  execution_update  "Execution status -> in_progress"
 *   accepted_trades.execution_started_at
 *     18:14:33.911
 *
 * A person pressed the Trade Book dropdown on a trade whose `target_shares`,
 * `delta_shares`, `notional_value` and `price_at_acceptance` were all null.
 * It has been `in_progress` / `pending` since, holding
 * `idx_accepted_trades_unique_open` for (Global Equity Core, MSFT).
 *
 * ── Why these assertions are about WRITES and not about the throw ────────
 *
 * A gate that throws after it has already stamped the row has not prevented
 * anything. So every case below asserts on the recorded operations: no UPDATE
 * carrying `execution_status`, and no comment INSERT. The auto-comment matters
 * as much as the row -- it is the only audit trail this table has, and a
 * comment claiming a status change that did not happen is the misleading
 * success state in written form.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Op = [string, unknown[]]

const db = vi.hoisted(() => ({
  calls: [] as Array<{ table: string; ops: Op[] }>,
  /** The row `accepted_trades` returns on a read. The knob each case sets. */
  tradeRow: { id: 'at-msft', portfolio_id: 'p-gec', asset_id: 'a-msft' } as Record<string, unknown>,
  /** Set to simulate the read itself failing. */
  readError: null as { message: string } | null,
  evidence: [] as Array<{ metadata: Record<string, unknown> }>,
}))

const has = (ops: Op[], name: string) => ops.some(([op]) => op === name)
const arg0 = (ops: Op[], name: string) =>
  ops.find(([op]) => op === name)?.[1][0] as Record<string, unknown> | undefined

vi.mock('../../supabase', () => ({
  supabase: {
    rpc: async () => ({ data: null, error: null }),
    from: (table: string) => {
      const call = { table, ops: [] as Op[] }
      db.calls.push(call)
      const chain: Record<string, unknown> = {}
      for (const op of [
        'select', 'insert', 'update', 'delete', 'upsert', 'eq', 'neq', 'in',
        'is', 'not', 'order', 'limit', 'maybeSingle', 'single',
      ]) {
        chain[op] = (...args: unknown[]) => { call.ops.push([op, args]); return chain }
      }
      chain.then = (resolve: (v: unknown) => unknown) => {
        if (table === 'accepted_trades' && db.readError && !has(call.ops, 'update')) {
          return Promise.resolve({ data: null, error: db.readError }).then(resolve)
        }
        let data: unknown = null
        if (table === 'portfolios') {
          data = { holdings_source: 'manual_eod', organization_id: 'org-1' }
        } else if (table === 'portfolio_trade_events' && has(call.ops, 'select')) {
          data = db.evidence
        } else if (table === 'accepted_trades' && has(call.ops, 'update')) {
          data = { ...db.tradeRow, ...arg0(call.ops, 'update') }
        } else if (table === 'accepted_trades') {
          data = db.tradeRow
        } else if (has(call.ops, 'select') && !has(call.ops, 'single') && !has(call.ops, 'maybeSingle')) {
          data = []
        }
        return Promise.resolve({ data, error: null }).then(resolve)
      }
      return chain
    },
  },
}))

vi.mock('../../memory/lifecycle-events', () => ({
  recordExecutionRecorded: vi.fn(async () => {}),
  recordDecisionReverted: vi.fn(async () => {}),
  resolveOrganizationIdForPortfolio: vi.fn(async () => 'org-1'),
}))
vi.mock('../decision-request-service', () => ({
  updateDecisionRequest: vi.fn(async () => {}),
}))
vi.mock('../intent-variant-service', () => ({
  deleteVariant: vi.fn(async () => {}),
  archiveCommittedVariant: vi.fn(async () => {}),
}))
vi.mock('../trade-idea-service', () => ({
  moveTradeIdea: vi.fn(async () => {}),
  reconcileOutcomeAfterRevert: vi.fn(async () => {}),
}))

import { updateExecutionStatus } from '../accepted-trade-service'
import { isExecutionTransitionError } from '../../trade-book/execution-transition'

const CONTEXT = { actorId: 'u-emily', actorName: 'Emily' } as never

/** The MSFT row exactly as production holds it. */
const UNSIZEABLE = {
  id: 'at-msft',
  portfolio_id: 'p-gec',
  asset_id: 'a-msft',
  action: 'add',
  source: 'simulation',
  sizing_input: '+0.5',
  target_shares: null,
  delta_shares: null,
  price_at_acceptance: null,
  execution_status: 'not_started',
  reconciliation_status: 'pending',
  is_active: true,
  asset: { id: 'a-msft', symbol: 'MSFT', company_name: 'Microsoft', sector: 'Tech' },
}

/** The AAPL control: a trim that resolved its sizing. */
const SIZEABLE = {
  ...UNSIZEABLE,
  id: 'at-aapl',
  sizing_input: '0.9000288731100725',
  target_shares: 8138,
  delta_shares: -13563,
  price_at_acceptance: 276.49,
  asset: { id: 'a-aapl', symbol: 'AAPL', company_name: 'Apple', sector: 'Tech' },
}

const statusUpdates = () =>
  db.calls.filter(
    c => c.table === 'accepted_trades'
      && has(c.ops, 'update')
      && arg0(c.ops, 'update')?.execution_status !== undefined,
  )
const commentInserts = () =>
  db.calls.filter(c => c.table === 'accepted_trade_comments' && has(c.ops, 'insert'))

beforeEach(() => {
  db.calls = []
  db.readError = null
  db.evidence = []
  db.tradeRow = UNSIZEABLE
})

describe('marking a trade in progress', () => {
  it('is refused when the trade has no executable share quantity', async () => {
    await expect(
      updateExecutionStatus('at-msft', 'in_progress', null, CONTEXT),
    ).rejects.toSatisfy(isExecutionTransitionError)
  })

  it('writes NOTHING on that refusal — no status, no started_at, no comment', async () => {
    await updateExecutionStatus('at-msft', 'in_progress', null, CONTEXT).catch(() => {})
    expect(statusUpdates()).toHaveLength(0)
    /* The production row's only audit entry was exactly this comment,
       asserting a change that should never have been accepted. */
    expect(commentInserts()).toHaveLength(0)
  })

  it('names the asset and the unresolved sizing in the refusal', async () => {
    const err = await updateExecutionStatus('at-msft', 'in_progress', null, CONTEXT)
      .then(() => null, (e: unknown) => e as Error)
    expect(err?.message).toContain('MSFT')
    expect(err?.message).toContain('"+0.5"')
  })

  it('succeeds for a trade that states a quantity', async () => {
    db.tradeRow = SIZEABLE
    await updateExecutionStatus('at-aapl', 'in_progress', null, CONTEXT)
    const update = arg0(statusUpdates()[0]!.ops, 'update')
    expect(update?.execution_status).toBe('in_progress')
    expect(update?.execution_started_at).toBeTruthy()
    expect(update?.executed_by).toBe('u-emily')
  })

  it('refuses rather than proceeding when the trade cannot be read', async () => {
    /* Proceeding on an unread row is what an ungated transition looked like. */
    db.readError = { message: 'permission denied' }
    await expect(
      updateExecutionStatus('at-msft', 'in_progress', null, CONTEXT),
    ).rejects.toThrow()
    expect(statusUpdates()).toHaveLength(0)
    expect(commentInserts()).toHaveLength(0)
  })
})

describe('the recovery path stays open', () => {
  it('cancels an unsizeable trade and releases the open-trade slot', async () => {
    await updateExecutionStatus('at-msft', 'cancelled', 'no longer wanted', CONTEXT)
    const update = arg0(statusUpdates()[0]!.ops, 'update')
    expect(update?.execution_status).toBe('cancelled')
    /* `idx_accepted_trades_unique_open` keys on
       `is_active = true AND execution_status <> 'complete'`, so only
       `is_active = false` actually frees the name. */
    expect(update?.is_active).toBe(false)
  })

  it('returns an unsizeable trade to not_started', async () => {
    await updateExecutionStatus('at-msft', 'not_started', null, CONTEXT)
    expect(arg0(statusUpdates()[0]!.ops, 'update')?.execution_status).toBe('not_started')
  })
})

describe('retrying and repeating', () => {
  it('refuses a second attempt exactly as it refused the first, still writing nothing', async () => {
    await updateExecutionStatus('at-msft', 'in_progress', null, CONTEXT).catch(() => {})
    await updateExecutionStatus('at-msft', 'in_progress', null, CONTEXT).catch(() => {})
    expect(statusUpdates()).toHaveLength(0)
    expect(commentInserts()).toHaveLength(0)
  })

  it('accepts the transition once a correction has supplied sizing', async () => {
    await updateExecutionStatus('at-msft', 'in_progress', null, CONTEXT).catch(() => {})
    expect(statusUpdates()).toHaveLength(0)

    db.tradeRow = { ...UNSIZEABLE, delta_shares: 1290 }
    await updateExecutionStatus('at-msft', 'in_progress', null, CONTEXT)
    expect(statusUpdates()).toHaveLength(1)
  })
})

describe('completion is still refused for the same trade', () => {
  it('cannot be marked executed, so in_progress would have been a dead end', async () => {
    /*
     * The reason `in_progress` had to be gated rather than merely warned
     * about: `complete` refuses this row and always did. A trade allowed into
     * `in_progress` could then only ever leave by cancellation, while
     * occupying its (portfolio, asset) slot.
     */
    await expect(
      updateExecutionStatus('at-msft', 'complete', null, CONTEXT),
    ).rejects.toThrow()
    expect(statusUpdates()).toHaveLength(0)
  })
})
