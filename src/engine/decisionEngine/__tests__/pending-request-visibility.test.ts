/**
 * Today must surface a pending decision request, whatever the idea's stage.
 *
 * The rule used to be `stage === 'deciding'` alone. That stage is no longer
 * set by submitting a recommendation -- `submitRecommendation` Step 3 removed
 * the auto-advance on purpose and records the awaited decision on the
 * `decision_requests` row. Today was never moved across.
 *
 * Measured in production 2026-12-08, of 33 active decision requests:
 *
 *   `ready_for_decision`   21   none terminal
 *   `deciding`              7   SIX terminal
 *   `ready_to_recommend`    3   none
 *   `deep_research`         2   none
 *
 * So 26 unresolved recommendations never reached Today, and Today was showing
 * at most one of the 33. The real pending MSFT request
 * (88758ddc-423f-412c-9f8e-16090ae0384b, Global Equity Core) sits at
 * `deep_research` and is one of the invisible ones.
 */

import { describe, it, expect } from 'vitest'
import { evaluateProposalAwaiting } from '../evaluators/proposalAwaiting'

const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString()

function idea(over: Record<string, any> = {}): any {
  return {
    id: 't1',
    asset_id: 'a1',
    portfolio_id: 'p1',
    stage: 'ready_for_decision',
    action: 'buy',
    decision_outcome: null,
    outcome: null,
    status: 'idea',
    visibility_tier: 'active',
    created_at: daysAgo(3),
    updated_at: daysAgo(3),
    asset_symbol: 'MSFT',
    portfolio_name: 'Global Equity Core',
    ...over,
  }
}

const run = (ideas: any[], roleByPortfolioId: Record<string, string> = { p1: 'Portfolio Manager' }) =>
  evaluateProposalAwaiting({
    tradeIdeas: ideas,
    now: new Date(),
    userId: 'u1',
    roleByPortfolioId,
  })

describe('a pending decision request reaches Today', () => {
  // The defect, in one test. Before the fix this returned zero items.
  it('surfaces a pending request on an idea at ready_for_decision', () => {
    const got = run([idea({ stage: 'ready_for_decision', _pendingRequestId: 'dr1' })])
    expect(got).toHaveLength(1)
  })

  // The actual MSFT shape.
  it('surfaces a pending request on an idea at deep_research', () => {
    const got = run([idea({ stage: 'deep_research', _pendingRequestId: 'dr-msft' })])
    expect(got).toHaveLength(1)
  })

  it('surfaces a pending request on an idea at ready_to_recommend', () => {
    const got = run([idea({ stage: 'ready_to_recommend', _pendingRequestId: 'dr3' })])
    expect(got).toHaveLength(1)
  })

  // No card may stop rendering because of this change.
  it('still surfaces a legacy deciding idea with no request at all', () => {
    const got = run([idea({ stage: 'deciding', _pendingRequestId: undefined })])
    expect(got).toHaveLength(1)
  })

  it('does not surface an idea with neither a request nor the deciding stage', () => {
    const got = run([idea({ stage: 'ready_for_decision', _pendingRequestId: undefined })])
    expect(got).toHaveLength(0)
  })
})

describe('resolved work stays resolved', () => {
  /*
   * A resolved request never sets `_pendingRequestId` -- the expansion step
   * reads it from a query restricted to pending/under_review/needs_discussion.
   * These assert the terminal guards still have the last word even when a
   * pending flag IS present, which is the dangerous direction: the fix must
   * not resurrect finished work onto a PM's list.
   */
  it('excludes a decided idea even with a pending request flag', () => {
    const got = run([idea({ _pendingRequestId: 'dr1', decision_outcome: 'accepted' })])
    expect(got).toHaveLength(0)
  })

  it('excludes an idea with an outcome even with a pending request flag', () => {
    const got = run([idea({ _pendingRequestId: 'dr1', outcome: 'executed' })])
    expect(got).toHaveLength(0)
  })

  it.each(['approved', 'executed', 'rejected', 'cancelled', 'archived', 'deleted'])(
    'excludes legacy terminal status %s even with a pending request flag',
    (status) => {
      expect(run([idea({ _pendingRequestId: 'dr1', status })])).toHaveLength(0)
    },
  )

  // The six measured `deciding` rows that carry a terminal marker.
  it('excludes a deciding idea that has already finished', () => {
    const got = run([idea({ stage: 'deciding', outcome: 'executed' })])
    expect(got).toHaveLength(0)
  })
})

describe('one decision, one card', () => {
  it('does not emit two items for an idea that is both deciding and pending', () => {
    const got = run([idea({ stage: 'deciding', _pendingRequestId: 'dr1' })])
    expect(got).toHaveLength(1)
  })

  it('emits one card per expanded portfolio row, each identified separately', () => {
    const got = run(
      [
        idea({ id: 't1__portfolio_p1', portfolio_id: 'p1', _pendingRequestId: 'dr1', _originalTradeIdeaId: 't1' }),
        idea({ id: 't1__portfolio_p2', portfolio_id: 'p2', _pendingRequestId: 'dr2', _originalTradeIdeaId: 't1' }),
      ],
      { p1: 'Portfolio Manager', p2: 'Portfolio Manager' },
    )
    expect(got).toHaveLength(2)
    expect(new Set(got.map(i => i.id)).size).toBe(2)
  })
})

describe('portfolio responsibility is preserved', () => {
  /*
   * `roleByPortfolioId` decides whether the viewer is the decision maker or is
   * being asked to chase one. The fix must not change who is answerable, only
   * whether the card appears at all.
   */
  it('still produces a card for a non-PM viewer', () => {
    const got = run([idea({ _pendingRequestId: 'dr1' })], { p1: 'Analyst' })
    expect(got).toHaveLength(1)
  })

  it('distinguishes the PM view from the non-PM view', () => {
    const pm = run([idea({ _pendingRequestId: 'dr1' })], { p1: 'Portfolio Manager' })
    const analyst = run([idea({ _pendingRequestId: 'dr1' })], { p1: 'Analyst' })
    expect(pm).toHaveLength(1)
    expect(analyst).toHaveLength(1)
    // Same subject, different ask. If these ever read identically the role
    // distinction has been lost.
    expect(pm[0].title).not.toBe(analyst[0].title)
  })
})

describe('age severity still works off the idea, not the request', () => {
  it('escalates a stale pending request', () => {
    const fresh = run([idea({ _pendingRequestId: 'dr1', updated_at: daysAgo(1) })])
    const stale = run([idea({ _pendingRequestId: 'dr1', updated_at: daysAgo(12) })])
    expect(fresh[0].severity).toBe('blue')
    expect(stale[0].severity).toBe('red')
  })
})
