/**
 * A1: Proposal Awaiting Decision — age-based severity tiers.
 *
 * Tiers: Stale (10d+ red), Aging (5d+ orange), Waiting (<5d blue).
 * Urgency field from the trade idea bumps severity up one tier.
 *
 * Uses per-portfolio role to determine whether the current user is
 * the decision maker (PM) or should prompt the PM.
 */

import type { DecisionItem, DecisionSeverity } from '../types'

const STALE_THRESHOLD_DAYS = 10
const AGING_THRESHOLD_DAYS = 5

function proposalSeverity(ageDays: number): DecisionSeverity {
  if (ageDays >= STALE_THRESHOLD_DAYS) return 'red'
  if (ageDays >= AGING_THRESHOLD_DAYS) return 'orange'
  return 'blue'
}

export function evaluateProposalAwaiting(data: {
  tradeIdeas?: any[]
  now: Date
  userId?: string
  role?: string
  roleByPortfolioId?: Record<string, string>
}): DecisionItem[] {
  const items: DecisionItem[] = []
  if (!data.tradeIdeas) return items

  for (const idea of data.tradeIdeas) {
    /*
     * Terminal ideas are not awaiting anything.
     *
     * `stage` is not cleared when an idea finishes: moveTradeIdea sets
     * `outcome` and leaves `stage: 'deciding'`, mirroring the result into the
     * legacy `status` field. So `stage === 'deciding'` alone matches finished
     * work, and this guard previously checked `decision_outcome` -- a
     * DIFFERENT column, which lives on the portfolio track and is null on
     * every row of trade_queue_items in production.
     *
     * The effect was that 21 of 23 "deciding" ideas were executed or rejected
     * and still surfaced on Today as "Awaiting your decision": a dead action
     * on work that was already done.
     *
     * `outcome` is authoritative. The legacy `status` check is belt and braces
     * for rows where the two disagree -- NFLX currently has outcome NULL and
     * status 'cancelled'.
     */
    /*
     * `approved` is terminal too, and was the one omission.
     *
     * `updatePortfolioTrackDecision` -- the writer behind the Ideas lens's
     * Decide control -- sets `trade_queue_items.status` to
     * 'approved' | 'cancelled' | 'rejected' once every portfolio track has
     * landed, and deliberately leaves `stage` on 'deciding'. Of those three,
     * only 'approved' was missing from this list, so an approved idea stayed
     * on Today as "Awaiting your decision" for a decision that had been made.
     *
     * It has not bitten yet only by accident: every approved idea in
     * production also carries `outcome = 'executed'`, written later by the
     * Trade Lab execute path, and the `outcome != null` test above catches it.
     * Approve an idea in Ideas and never take it to Trade Lab -- a perfectly
     * ordinary thing to do -- and nothing clears it.
     *
     * Naming it here rather than rewriting Today: this list is already the
     * place that says which states are finished, and the fix is that it was
     * one short.
     */
    const legacyTerminal = ['approved', 'executed', 'rejected', 'cancelled', 'archived', 'deleted']
    /*
     * WHAT MAKES AN IDEA AWAIT A DECISION.
     *
     * A pending decision request, OR the legacy `deciding` stage. It used to
     * be the stage alone, and that was wrong, because submitting a
     * recommendation no longer advances the stage -- `submitRecommendation`
     * Step 3 removed that on purpose and records the awaited decision on the
     * `decision_requests` row instead.
     *
     * Measured in production 2026-12-08: 33 active decision requests, of which
     * 21 sat at `ready_for_decision`, 3 at `ready_to_recommend` and 2 at
     * `deep_research` -- 26 unresolved recommendations that never reached
     * Today. Of the 7 at `deciding`, 6 carry a terminal marker and are
     * excluded below, so Today was showing at most ONE of the 33.
     *
     * `_pendingRequestId` is set by `useDecisionEngine`'s expansion step from
     * a query restricted to `status in ('pending','under_review',
     * 'needs_discussion')`. So a resolved request -- accepted, rejected,
     * deferred, withdrawn -- never sets it, and resolved work cannot reappear
     * here. That is also why this does not need its own status check: the flag
     * only exists for a request that is genuinely open.
     *
     * The stage path is kept rather than replaced so that no card rendering
     * today stops rendering. The terminal exclusions below are unchanged and
     * still have the last word over BOTH paths -- a finished idea is finished
     * however it got here.
     */
    const awaitingDecision = idea._pendingRequestId != null || idea.stage === 'deciding'
    if (
      !awaitingDecision
      || idea.decision_outcome != null
      || idea.outcome != null
      || legacyTerminal.includes(idea.status)
    ) continue

    const updatedAt = new Date(idea.updated_at || idea.created_at)
    const ageDays = Math.floor((data.now.getTime() - updatedAt.getTime()) / 86400000)

    const portfolio = idea.portfolios?.name || idea.portfolio_name || 'Unknown'
    const ticker = idea.assets?.symbol || idea.asset_symbol || ''
    const isPair = !!idea._isPairTrade

    // Determine if user is the PM (decision maker) for this proposal's portfolio
    const portfolioRole = data.roleByPortfolioId?.[idea.portfolio_id]
    const isPM = portfolioRole === 'Portfolio Manager'
    const needsPM = !isPM

    // For pair trades, navigate to the first leg's trade queue entry
    // For expanded multi-portfolio items, use the original trade idea ID
    const baseId = idea._originalTradeIdeaId ?? idea.id
    const tradeIdeaId = isPair ? idea._pairLegIds?.[0] ?? baseId : baseId

    const ctas = needsPM
      ? [{
          label: 'Prompt PM',
          actionKey: 'OPEN_PROMPT_PM' as const,
          kind: 'primary' as const,
          payload: {
            assetId: idea.asset_id,
            assetTicker: ticker,
            portfolioId: idea.portfolio_id,
            tradeIdeaId,
            prefillText: `Proposal for ${ticker} in ${portfolio} has been awaiting decision for ${ageDays} days. Can you review?`,
          },
        }]
      : [{
          label: 'Review',
          actionKey: 'OPEN_TRADE_QUEUE_PROPOSAL' as const,
          kind: 'primary' as const,
          payload: { tradeIdeaId },
        }]

    // Build pair trade display strings
    const buyTickers: string[] = idea._buyTickers ?? []
    const sellTickers: string[] = idea._sellTickers ?? []
    const pairActionLabel = isPair
      ? [
          buyTickers.length > 0 ? `Buy ${buyTickers.join(', ')}` : null,
          sellTickers.length > 0 ? `Sell ${sellTickers.join(', ')}` : null,
        ].filter(Boolean).join(' / ')
      : null

    const title = needsPM
      ? (isPair ? 'Awaiting PM Decision' : 'Awaiting PM Decision')
      : (isPair ? 'Awaiting Your Decision' : 'Awaiting Your Decision')

    items.push({
      id: `a1-proposal-${idea.id}`,
      surface: 'action',
      severity: proposalSeverity(ageDays),
      category: 'process',
      title,
      titleKey: 'PROPOSAL_AWAITING_DECISION',
      description: needsPM
        ? `Your proposal for ${ticker} needs PM sign-off (${ageDays}d).`
        : `${ticker} proposal needs your decision (${ageDays}d).`,
      chips: [
        { label: 'Portfolio', value: portfolio },
        { label: 'Ticker', value: ticker },
        ...(isPair ? [{ label: 'Type', value: 'Pair' }] : []),
        { label: 'Age', value: `${ageDays}d` },
      ].filter(c => c.value),
      context: {
        assetId: idea.asset_id,
        assetTicker: ticker,
        portfolioId: idea.portfolio_id,
        portfolioName: portfolio,
        tradeIdeaId,
        action: pairActionLabel
          ?? (idea.action ? idea.action.charAt(0).toUpperCase() + idea.action.slice(1) : undefined),
        urgency: idea.urgency || undefined,
        rationale: idea.rationale || undefined,
        proposedWeight: idea.proposed_weight ?? undefined,
        deltaWeight: idea.delta_weight ?? undefined,
        isPairTrade: isPair || undefined,
        stage: 'deciding',
        needsPM: needsPM || undefined,
      },
      ctas,
      dismissible: false,
      decisionTier: 'capital',
      sortScore: 0, // computed in postprocess
      createdAt: idea.updated_at || idea.created_at,
    })
  }

  return items
}
