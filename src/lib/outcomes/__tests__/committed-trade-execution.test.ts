import { describe, it, expect } from 'vitest'
import {
  deriveExecutionStatus,
  isCommittedExecution,
  resolveCommittedTradeDecisionId,
  type ExecutionStatusInput,
} from '../committed-trade-execution'

/**
 * The false CRITICAL banner, and the three ways to get it back.
 *
 * Outcomes opened on "Trade matching problem: approved decisions have no
 * matched trades. 9 decisions unmatched after 30+ days." while every one of
 * those decisions had a committed trade reporting completed execution. The
 * tests below pin each link in that chain, and each one fails if the fix is
 * undone:
 *
 *   1. the link is resolved through the decision request, not only directly
 *   2. a waiting commitment never ages into `unmatched`
 *   3. a committed trade is not taken as an executed trade
 *
 * (3) is the one a careless fix breaks: it is tempting to treat the presence
 * of an `accepted_trades` row with a `decision_request_id` as proof the trade
 * happened. It is proof the firm committed to act, and nothing more.
 */

const UNMATCHED_AFTER = 30

const base: ExecutionStatusInput = {
  matchedCount: 0,
  hasStrongMatch: false,
  hasCommittedTrade: false,
  daysSinceDecision: 0,
  unmatchedThresholdDays: UNMATCHED_AFTER,
}

describe('resolveCommittedTradeDecisionId', () => {
  it('resolves a trade linked only through its decision request', () => {
    // The whole Brightwater corpus: `trade_queue_item_id` null on all 16,
    // `decision_request_id` set on all 16. Reading the direct column alone
    // returned nothing and the matcher saw no committed trades at all.
    expect(resolveCommittedTradeDecisionId({
      id: 'at-1',
      trade_queue_item_id: null,
      decision_request_trade_queue_item_id: 'tqi-1',
    })).toBe('tqi-1')
  })

  it('prefers the direct link when both are present', () => {
    // Production has both set on every row, which is why reading only the
    // direct column survived there. Keep that path first and unchanged.
    expect(resolveCommittedTradeDecisionId({
      id: 'at-2',
      trade_queue_item_id: 'tqi-direct',
      decision_request_trade_queue_item_id: 'tqi-via-request',
    })).toBe('tqi-direct')
  })

  it('returns null when a trade answers no decision', () => {
    expect(resolveCommittedTradeDecisionId({
      id: 'at-3',
      trade_queue_item_id: null,
      decision_request_trade_queue_item_id: null,
    })).toBeNull()
    // A decision request that itself names no idea resolves to nothing, not
    // to the request id -- otherwise the row would match a decision that does
    // not exist.
    expect(resolveCommittedTradeDecisionId({ id: 'at-4' })).toBeNull()
  })
})

describe('isCommittedExecution', () => {
  it('accepts a completed, dated execution', () => {
    expect(isCommittedExecution({
      id: 'at-1',
      execution_status: 'complete',
      execution_completed_at: '2026-10-21T14:30:00Z',
    })).toBe(true)
  })

  it('REFUSES a committed trade that has not completed', () => {
    // Committed is not executed. This is the distinction the surface must
    // keep: a trade waiting to be executed has been decided and committed,
    // and no outcome exists for it yet.
    for (const status of ['pending', 'in_progress', 'partial', 'failed', null]) {
      expect(isCommittedExecution({
        id: 'at-1',
        execution_status: status,
        execution_completed_at: null,
      })).toBe(false)
    }
  })

  it('REFUSES a completion with no date', () => {
    // "It happened, but we cannot say when" carries no lag, sits nowhere on a
    // timeline, and cannot be compared with the approval. It is not evidence.
    expect(isCommittedExecution({
      id: 'at-1',
      execution_status: 'complete',
      execution_completed_at: null,
    })).toBe(false)
    expect(isCommittedExecution({
      id: 'at-1',
      execution_status: 'complete',
      execution_completed_at: '',
    })).toBe(false)
  })

  it('REFUSES a status that merely looks complete', () => {
    // Guards against a loosened comparison -- `startsWith`, a case-insensitive
    // match, or a truthiness check -- quietly admitting the wrong rows.
    expect(isCommittedExecution({
      id: 'at-1',
      execution_status: 'completed_with_errors',
      execution_completed_at: '2026-10-21T14:30:00Z',
    })).toBe(false)
    expect(isCommittedExecution({
      id: 'at-1',
      execution_status: 'Complete',
      execution_completed_at: '2026-10-21T14:30:00Z',
    })).toBe(false)
  })

  it('REFUSES nothing at all', () => {
    expect(isCommittedExecution(null)).toBe(false)
    expect(isCommittedExecution(undefined)).toBe(false)
  })
})

describe('deriveExecutionStatus', () => {
  it('reports executed on strong evidence', () => {
    expect(deriveExecutionStatus({
      ...base, matchedCount: 1, hasStrongMatch: true,
    })).toBe('executed')
  })

  it('reports possible_match on inference alone', () => {
    // A fuzzy position match is a guess and must keep saying so, even when a
    // committed trade exists -- the two could be different trades.
    expect(deriveExecutionStatus({
      ...base, matchedCount: 1, hasStrongMatch: false, hasCommittedTrade: true,
    })).toBe('possible_match')
  })

  it('NEVER ages a waiting commitment into unmatched', () => {
    // The exact shape of the false banner: approved 200 days ago, a trade
    // committed, execution not reported complete, no trade event anywhere.
    // Before the fix this read `unmatched` and was counted as a trade
    // matching failure.
    expect(deriveExecutionStatus({
      ...base, hasCommittedTrade: true, daysSinceDecision: 200,
    })).toBe('pending')
  })

  it('still reports unmatched when nothing was committed', () => {
    // The status has to keep working. A decision approved past the window
    // with no trade committed and no position change IS unmatched, and the
    // fix must not silence that.
    expect(deriveExecutionStatus({
      ...base, hasCommittedTrade: false, daysSinceDecision: 31,
    })).toBe('unmatched')
  })

  it('reports pending inside the window with nothing committed', () => {
    expect(deriveExecutionStatus({
      ...base, hasCommittedTrade: false, daysSinceDecision: 30,
    })).toBe('pending')
  })

  it('reports pending when the decision cannot be dated', () => {
    // An undated decision must not be declared a matching failure on the
    // strength of a null.
    expect(deriveExecutionStatus({
      ...base, hasCommittedTrade: false, daysSinceDecision: null,
    })).toBe('pending')
  })

  it('reproduces the nine false unmatched rows, and clears them', () => {
    /*
     * The measured corpus: 16 accepted decisions, all with a committed trade
     * at `execution_status = 'complete'` with an `execution_completed_at`,
     * and zero `portfolio_trade_events` rows. Nine were older than thirty
     * days. The banner counted exactly those nine.
     *
     * The ages are the measured ones, read from staging on 2026-12-15 as
     * `current_date - approved_at::date`, and are frozen here as plain
     * numbers. The test reads no clock, so they cannot drift into or out of
     * the window and quietly change what is being asserted.
     */
    const ages = [55, 50, 49, 46, 43, 40, 39, 34, 33, 28, 25, 22, 15, 13, 7, 4]
    const trades = ages.map((_, i) => ({
      id: `at-${i}`,
      trade_queue_item_id: null,
      decision_request_trade_queue_item_id: `tqi-${i}`,
      execution_status: 'complete',
      execution_completed_at: '2026-11-01T00:00:00Z',
    }))

    const statuses = ages.map((age, i) => {
      const trade = trades[i]
      const executed = isCommittedExecution(trade)
      return deriveExecutionStatus({
        matchedCount: executed ? 1 : 0,
        hasStrongMatch: executed,
        hasCommittedTrade: true,
        daysSinceDecision: age,
        unmatchedThresholdDays: UNMATCHED_AFTER,
      })
    })

    expect(statuses.filter(s => s === 'unmatched')).toHaveLength(0)
    expect(statuses.filter(s => s === 'executed')).toHaveLength(16)

    // And the counterfactual that produced the banner: read only the direct
    // link, find no committed trade, and nine of the sixteen go red.
    const withoutTheFix = ages.map(age => deriveExecutionStatus({
      ...base, hasCommittedTrade: false, daysSinceDecision: age,
    }))
    expect(withoutTheFix.filter(s => s === 'unmatched')).toHaveLength(9)
  })
})
