/**
 * The execution-transition rule, as a rule.
 *
 * The production case this reproduces, `accepted_trades`
 * `c743234e-20a2-490a-a891-ce17f1846e5b` (MSFT, Global Equity Core):
 *
 *   source                 simulation
 *   sizing_input           "+0.5"
 *   sizing_spec            {mode: delta, unit: weight, value: 0.5, ...}
 *   target_shares          null
 *   delta_shares           null
 *   price_at_acceptance    null
 *   execution_status       in_progress   <- asserted by a person
 *   execution_started_at   2026-11-30 18:14:33.911
 *
 * The intent survived (`sizing_input`, `sizing_spec`); the conversion into
 * shares did not. `complete` refuses such a row and always has, so once it
 * reached `in_progress` it could never leave except by cancellation -- while
 * holding the `idx_accepted_trades_unique_open` slot for its (portfolio,
 * asset), blocking every further MSFT trade in that book.
 *
 * These cases are the rule only. The write boundary has its own suite
 * (`execution-in-progress-gate.test.ts`) which proves no row is touched on a
 * refusal, and the control has its own (`execution-status-dropdown.test.tsx`).
 */
import { describe, it, expect } from 'vitest'
import {
  assessExecutionTransition,
  assertExecutionTransition,
  executableQuantityOf,
  hasExecutableQuantity,
  isExecutionTransitionError,
  ExecutionTransitionError,
  type ExecutionTransitionSubject,
} from '../execution-transition'

/** The MSFT row, field for field. */
const STUCK: ExecutionTransitionSubject = {
  target_shares: null,
  delta_shares: null,
  execution_status: 'in_progress',
  sizing_input: '+0.5',
  asset: { symbol: 'MSFT' },
}

/** The AAPL control case: the trim that resolved and completed. */
const SIZED: ExecutionTransitionSubject = {
  target_shares: 8138,
  delta_shares: -13563,
  execution_status: 'not_started',
  sizing_input: '0.9000288731100725',
  asset: { symbol: 'AAPL' },
}

describe('what counts as an executable quantity', () => {
  it('takes an absolute target', () => {
    expect(executableQuantityOf({ target_shares: 8138, delta_shares: null })).toBe(8138)
  })

  it('takes a signed delta, including a negative one', () => {
    expect(executableQuantityOf({ target_shares: null, delta_shares: -13563 })).toBe(-13563)
  })

  it('does not treat zero as a quantity', () => {
    /* `apply_trade_to_holdings` writes nothing for zero, so a trade sized at
       zero is a trade that would claim to have executed nothing. */
    expect(executableQuantityOf({ target_shares: 0, delta_shares: 0 })).toBeNull()
    expect(hasExecutableQuantity({ target_shares: 0, delta_shares: 0 })).toBe(false)
  })

  it('does not treat a non-finite number as a quantity', () => {
    expect(executableQuantityOf({ target_shares: NaN, delta_shares: null })).toBeNull()
  })

  it('reports none for the production MSFT row', () => {
    expect(hasExecutableQuantity(STUCK)).toBe(false)
  })
})

describe('a trade that states a quantity', () => {
  it('may be marked in progress', () => {
    expect(assessExecutionTransition(SIZED, 'in_progress')).toEqual({ ok: true })
  })

  it('may be marked executed', () => {
    expect(assessExecutionTransition(SIZED, 'complete')).toEqual({ ok: true })
  })
})

describe('a trade with no executable quantity', () => {
  it('may NOT be marked in progress — the transition the product allowed', () => {
    const verdict = assessExecutionTransition(STUCK, 'in_progress')
    expect(verdict.ok).toBe(false)
    expect(verdict).toMatchObject({ kind: 'no_executable_quantity' })
  })

  it('may NOT be marked executed', () => {
    expect(assessExecutionTransition(STUCK, 'complete').ok).toBe(false)
  })

  it('names the asset and the sizing the PM actually typed', () => {
    const verdict = assessExecutionTransition(STUCK, 'in_progress')
    if (verdict.ok) throw new Error('expected a refusal')
    expect(verdict.reason).toContain('MSFT')
    /* The decision was not lost, and the message must not imply it was. */
    expect(verdict.reason).toContain('"+0.5"')
  })

  it('tells the reader both ways out', () => {
    const verdict = assessExecutionTransition(STUCK, 'in_progress')
    if (verdict.ok) throw new Error('expected a refusal')
    expect(verdict.reason).toContain('correction')
    expect(verdict.reason).toContain('cancel')
  })

  // ── Recovery ────────────────────────────────────────────────────────────

  it('may ALWAYS be cancelled, which is the only way out', () => {
    /* `updateExecutionStatus('cancelled')` sets `is_active = false`, which
       releases the one-open-trade slot. Gating this would turn the gate into
       a trap: the trade could neither start, finish, nor be dropped. */
    expect(assessExecutionTransition(STUCK, 'cancelled')).toEqual({ ok: true })
  })

  it('may always be returned to not_started', () => {
    /* `not_started` asserts nothing. It is the insert default and the state
       `finalizeTradeForHoldingsSource` parks an unexecutable trade in. */
    expect(assessExecutionTransition(STUCK, 'not_started')).toEqual({ ok: true })
  })

  // ── Retry ───────────────────────────────────────────────────────────────

  it('refuses identically on a repeated attempt, with no state of its own', () => {
    const first = assessExecutionTransition(STUCK, 'in_progress')
    const second = assessExecutionTransition(STUCK, 'in_progress')
    expect(second).toEqual(first)
  })

  it('allows the transition once a correction supplies sizing', () => {
    const corrected = { ...STUCK, delta_shares: 1290 }
    expect(assessExecutionTransition(corrected, 'in_progress')).toEqual({ ok: true })
  })
})

describe('the throwing form, for the write boundary', () => {
  it('throws a typed error a caller can branch on without reading the message', () => {
    expect(() => assertExecutionTransition(STUCK, 'in_progress'))
      .toThrow(ExecutionTransitionError)
    try {
      assertExecutionTransition(STUCK, 'in_progress')
      throw new Error('expected a throw')
    } catch (e) {
      expect(isExecutionTransitionError(e)).toBe(true)
      if (!isExecutionTransitionError(e)) throw e
      expect(e.kind).toBe('no_executable_quantity')
      expect(e.to).toBe('in_progress')
    }
  })

  it('does not throw for a sizeable trade, or for a cancellation', () => {
    expect(() => assertExecutionTransition(SIZED, 'in_progress')).not.toThrow()
    expect(() => assertExecutionTransition(STUCK, 'cancelled')).not.toThrow()
  })

  it('is not mistaken for an approve-and-execute failure', () => {
    /* Different operations, different error names. A surface that branched on
       `isApproveExecuteError` must not silently swallow this one. */
    try {
      assertExecutionTransition(STUCK, 'in_progress')
    } catch (e) {
      expect((e as Error).name).toBe('ExecutionTransitionError')
    }
  })
})
