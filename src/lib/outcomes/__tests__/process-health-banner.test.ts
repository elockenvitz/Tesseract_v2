import { describe, it, expect } from 'vitest'
import { buildProcessHealth } from '../../decision-intelligence'
import { buildSystemInsight } from '../../decision-insights'
import type { AccountabilityRow } from '../../../types/decision-accountability'

/**
 * Two things the Outcomes surface said that were not true.
 *
 * 1. The banner opened with a zero. `Review discipline` scored
 *    `needsReview + needsEvaluation`, so it fired whenever EITHER was
 *    non-zero and then led with the other. From the Brightwater PM seat on
 *    staging: "Your decisions aren't being fully reviewed" over "0 decisions
 *    are missing context and 3 are still being monitored".
 *
 * 2. A row badged REVIEWED also said "This decision has no recorded
 *    reasoning". Both statements were true of the data -- `decision_reviews`
 *    holds 18 rows for Brightwater and `trade_event_rationales` holds none --
 *    and the screen contradicted itself because the insight keyed on the
 *    second and the badge on the first.
 */

const BASE: AccountabilityRow = {
  decision_id: 'd1',
  source: 'decision_request',
  category: 'acted',
  direction: 'buy',
  stage: 'approved',
  rationale_text: null,
  decision_note: null,
  deferred_until: null,
  asset_id: 'a1',
  asset_symbol: 'NVDA',
  asset_name: 'NVIDIA Corporation',
  execution_status: 'executed',
  matched_executions: [],
  days_since_decision: 20,
  move_since_decision_pct: 0.2,
  result_direction: 'neutral',
} as unknown as AccountabilityRow

const row = (over: Partial<AccountabilityRow>, i = 0): AccountabilityRow =>
  ({ ...BASE, ...over, decision_id: `d${i}` }) as AccountabilityRow

describe('the banner never leads with a count of zero', () => {
  /**
   * The staging shape exactly: every executed decision reviewed, none
   * missing context, three not yet resolved.
   */
  const reviewed = (i: number) => row({ has_decision_review: true, rationale_text: 'why' }, i)
  /* `evaluate` is reached through `reviewState === 'captured'`, which comes
     from a matched execution carrying a rationale -- not from
     `rationale_text`. Pinning the real path, not an invented one. */
  const monitored = (i: number) => row({
    has_decision_review: false,
    rationale_text: 'why',
    matched_executions: [{ has_rationale: true, rationale_status: 'complete' }],
    days_since_decision: 4,
    move_since_decision_pct: 0.1,
  } as unknown as Partial<AccountabilityRow>, i)

  it('does not accuse the reader of a lapse when nothing is missing context', () => {
    const health = buildProcessHealth([reviewed(1), reviewed(2), monitored(3), monitored(4), monitored(5)])
    expect(health.counts.needsReview).toBe(0)
    expect(`${health.headline} ${health.narrative}`).not.toMatch(/\b0 decision/)
    expect(health.headline).not.toMatch(/aren't being fully reviewed/)
  })

  it('leads with a zero on NO branch, for any combination of counts', () => {
    /*
     * The general form of the defect, so a future branch cannot reintroduce
     * it in a combination nobody wrote a test for. "0 " at the head of either
     * string, or anywhere in it, is the thing being forbidden.
     */
    const kinds = [
      () => reviewed(0),
      () => monitored(0),
      () => row({ has_decision_review: false, rationale_text: null }),
      () => row({ execution_status: 'pending', stage: 'approved', days_since_decision: 40 }),
      // `passed` is the category, not a direction: the proposal still had one.
      // `DecisionDirection` has no 'reject' member and a cast here would have
      // hidden that -- guard:types:new caught the literal where the aggregate
      // ceiling could not, because the repo total did not rise.
      () => row({ category: 'passed', direction: 'buy' }),
      () => row({ move_since_decision_pct: -9 }),
    ]
    for (let mask = 1; mask < 1 << kinds.length; mask++) {
      const rows = kinds
        .filter((_, i) => mask & (1 << i))
        .map((f, i) => ({ ...f(), decision_id: `m${mask}-${i}` }) as AccountabilityRow)
      const h = buildProcessHealth(rows)
      const text = `${h.headline} ${h.narrative}`
      expect(text, `mask ${mask}: ${text}`).not.toMatch(/(^|\s)0\s+\w/)
    }
  })

  it('still names the real count when context IS missing', () => {
    const health = buildProcessHealth([
      row({ has_decision_review: false, rationale_text: null }, 1),
      row({ has_decision_review: false, rationale_text: null }, 2),
    ])
    expect(health.headline).toMatch(/2 decisions have no recorded context/)
  })
})

/*
 * ── The banner spoke for a count it never took ───────────────────────────
 *
 * Measured on staging, Brightwater: the attention banner read "3 outcomes
 * are still open. Every decision has its context recorded." and the three
 * rows beneath it each read "This decision has no recorded reasoning."
 *
 * `needsReview` was 0 because `getReviewState` returns null for anything not
 * yet `executed` and 'reviewed' as soon as a `decision_reviews` row exists.
 * `decision_reviews` holds 18 rows; `trade_event_rationales` -- where the
 * reasoning at the time of the call lives -- holds zero. So the branch
 * asserted universal context capture on a corpus where NO decision had any.
 */
describe('the monitoring banner claims only what it measured', () => {
  const monitoredNoContext = (i: number) => row({
    has_decision_review: false,
    rationale_text: null,
    matched_executions: [{ has_rationale: true, rationale_status: 'complete' }],
    days_since_decision: 4,
    move_since_decision_pct: 0.1,
  } as unknown as Partial<AccountabilityRow>, i)

  it('does not claim every decision has its context recorded', () => {
    const rows = [monitoredNoContext(1), monitoredNoContext(2), monitoredNoContext(3)]
    const health = buildProcessHealth(rows)
    expect(health.primaryBreakdown).toBe('Outcome monitoring')
    expect(health.headline).toMatch(/3 outcomes are still open/)
    expect(`${health.headline} ${health.narrative}`).not.toMatch(/context recorded/i)
  })

  it('does not contradict the row insight sitting underneath it', () => {
    // The same row, through the surface that writes the row-level sentence.
    const r = monitoredNoContext(1)
    const insight = buildSystemInsight(r)
    const health = buildProcessHealth([r, monitoredNoContext(2), monitoredNoContext(3)])
    expect(insight.text).toMatch(/no recorded reasoning/i)
    expect(health.narrative).not.toMatch(/every decision/i)
  })

  it('still says the outcomes have not resolved', () => {
    const health = buildProcessHealth([monitoredNoContext(1), monitoredNoContext(2), monitoredNoContext(3)])
    expect(health.narrative).toMatch(/not resolved far enough to judge/)
  })
})

describe('a review is not the reasoning', () => {
  it('does not tell a REVIEWED decision it has no recorded reasoning', () => {
    const insight = buildSystemInsight(row({ has_decision_review: true, rationale_text: null }))
    expect(insight.text).not.toMatch(/has no recorded reasoning/)
  })

  it('says both things: reviewed, and the reasoning was never captured', () => {
    // Suppressing the message would lose the real gap. The distinction is the
    // point: a review written after the fact knows the outcome.
    const insight = buildSystemInsight(row({ has_decision_review: true, rationale_text: null }))
    expect(insight.text).toMatch(/has been reviewed/)
    expect(insight.text).toMatch(/reasoning at the time was never recorded/)
    expect(insight.conclusion).toMatch(/separately from what the review concluded/)
  })

  it('keeps the original prompt for a decision with neither', () => {
    const insight = buildSystemInsight(row({ has_decision_review: false, rationale_text: null }))
    expect(insight.text).toMatch(/has no recorded reasoning/)
  })

  it('says neither thing when the reasoning WAS captured', () => {
    const insight = buildSystemInsight(row({ has_decision_review: true, rationale_text: 'the thesis' }))
    expect(insight.text).not.toMatch(/recorded reasoning|reasoning at the time/)
  })
})
