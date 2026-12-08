/**
 * useDecisionEngine — Shared hook that runs/caches the global engine
 * and exposes filter selectors for Dashboard, Asset, and Portfolio views.
 *
 * Single source of truth: one engine run, multiple consumers.
 * All filtering happens client-side on the cached result.
 */

import { useMemo, useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../hooks/useAuth'
import { useThesisReviews } from '../../hooks/useThesisReview'
import { usePilotProgress } from '../../hooks/usePilotProgress'
import { useTradeReviewObligationsForEngine } from '../../hooks/useOpenObligations'
import { operationalAfterPilot, judgeIdeaRow } from '../../lib/pilot/seed-visibility'
import {
  runGlobalDecisionEngine,
  type GlobalDecisionEngineResult,
} from './globalDecisionEngine'
import type { DecisionItem } from './types'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface DecisionSlice {
  action: DecisionItem[]
  intel: DecisionItem[]
}

export interface UseDecisionEngineResult {
  result: GlobalDecisionEngineResult | null
  isLoading: boolean
  isError: boolean
  /** Raw trade ideas data for Execution Snapshot stats */
  tradeIdeas: any[]
  selectForDashboard: () => DecisionSlice
  selectForAsset: (assetId: string) => DecisionSlice
  selectForPortfolio: (portfolioId: string) => DecisionSlice
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Unwrap rollup children when filtering for asset/portfolio views. */
export function flattenForFilter(
  items: DecisionItem[],
  predicate: (item: DecisionItem) => boolean,
): DecisionItem[] {
  const out: DecisionItem[] = []
  for (const item of items) {
    if (item.children?.length) {
      // Rollup — extract matching children
      for (const child of item.children) {
        if (predicate(child)) out.push(child)
      }
    } else if (predicate(item)) {
      out.push(item)
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useDecisionEngine(): UseDecisionEngineResult {
  const { user } = useAuth()
  const userId = user?.id

  // ---- 1. Fetch user's portfolio coverage ----
  const { data: coverage, isLoading: coverageLoading } = useQuery({
    queryKey: ['decision-engine-coverage', userId],
    queryFn: async () => {
      if (!userId) return { portfolioIds: [], assetIds: [] }

      const [ownedRes, teamRes] = await Promise.all([
        supabase
          .from('portfolios')
          .select('id')
          .eq('created_by', userId),
        supabase
          .from('portfolio_team')
          .select('portfolio_id, role')
          .eq('user_id', userId),
      ])

      const portfolioIds = [
        ...(ownedRes.data?.map(p => p.id) ?? []),
        ...(teamRes.data?.map(t => t.portfolio_id) ?? []),
      ]
      const uniquePortfolioIds = [...new Set(portfolioIds)]

      // Build role map: portfolio owners are implicitly PMs
      const roleByPortfolioId: Record<string, string> = {}
      for (const p of ownedRes.data ?? []) {
        roleByPortfolioId[p.id] = 'Portfolio Manager'
      }
      for (const t of teamRes.data ?? []) {
        if (!roleByPortfolioId[t.portfolio_id]) {
          roleByPortfolioId[t.portfolio_id] = t.role || 'Analyst'
        }
      }

      // Assets from portfolio holdings + assets user has researched
      const [holdingsRes, researchedRes] = await Promise.all([
        uniquePortfolioIds.length > 0
          ? supabase
              .from('portfolio_holdings')
              .select('asset_id')
              .in('portfolio_id', uniquePortfolioIds)
          : Promise.resolve({ data: [] as { asset_id: string }[] }),
        supabase
          .from('asset_contributions')
          .select('asset_id')
          .eq('created_by', userId)
          .eq('is_archived', false),
      ])

      /*
       * Held and merely-researched, kept apart.
       *
       * The union below is the right universe to EVALUATE -- a name you wrote
       * up and stopped covering still has a case that can go stale. It is the
       * wrong answer to "is capital behind this", and merging them here is
       * what left every evaluator unable to tell the two apart. Same rows,
       * no extra round trip.
       */
      const heldAssetIds = new Set(
        (holdingsRes.data ?? []).map(h => h.asset_id).filter((id): id is string => !!id),
      )
      const assetIds = [...new Set([
        ...heldAssetIds,
        ...(researchedRes.data?.map(c => c.asset_id) ?? []),
      ])]

      return { portfolioIds: uniquePortfolioIds, assetIds, heldAssetIds, roleByPortfolioId }
    },
    enabled: !!userId,
    staleTime: 300_000,
  })

  /*
   * Declared HERE, above its first use, and not beside the other pilot reads
   * further down.
   *
   * It was declared at the bottom of this hook and referenced in the idea
   * query's key ~200 lines above, which is a temporal dead zone: evaluating
   * the key on first render threw "Cannot access 'hasGraduated' before
   * initialization" and the app never left the loading screen. `const` in a
   * function body is not hoisted, and a React hook body runs top to bottom
   * like any other function -- the same defect class CLAUDE.md records from
   * the banner code that once broke the feed on every render.
   *
   * `cached` covers the window before the live read resolves, so the tour does
   * not flash back into Today on a refresh.
   */
  const { hasGraduated: liveGraduated, cachedHasGraduated } = usePilotProgress()
  const hasGraduated = liveGraduated || cachedHasGraduated

  // ---- 2. Fetch trade ideas ----
  const { data: tradeIdeas, isLoading: ideasLoading } = useQuery({
    /*
     * `today-engine` distinguishes this cache entry from
     * `hooks/useGlobalDecisionEngine`, which reads the same table under the
     * same prefix with a DIFFERENT select. Two query functions sharing one key
     * is a cache-contract violation whichever of them mounts first: they
     * overwrite each other's rows and every consumer re-renders on the
     * difference. The prefix stays shared so existing
     * `invalidateQueries(['decision-engine-ideas'])` still reaches both.
     *
     * Graduation is in the key because it changes what the list contains.
     */
    queryKey: ['decision-engine-ideas', 'today-engine', userId, coverage?.portfolioIds, hasGraduated],
    queryFn: async () => {
      if (!coverage?.portfolioIds?.length) return []

      const { data, error } = await supabase
        .from('trade_queue_items')
        .select(`
          id, asset_id, portfolio_id, action, stage, status, rationale,
          decision_outcome, decided_at, outcome, outcome_at, origin_metadata,
          visibility_tier, created_by, created_at, updated_at,
          pair_id, pair_trade_id, pair_leg_type,
          proposed_weight, urgency,
          assets:asset_id (id, symbol, company_name),
          portfolios:portfolio_id (id, name)
        `)
        .in('portfolio_id', coverage.portfolioIds)
        .eq('visibility_tier', 'active')
        .order('created_at', { ascending: false })
        .limit(100)

      if (error) throw error
      /*
       * After graduation an untouched pilot seed is not live work.
       *
       * This is the hook behind TodayPage, useDashboardFeed and
       * useAttentionFeed. Its twin `hooks/useGlobalDecisionEngine` got this
       * rule first and this one was missed -- the same two-engine trap that
       * hid the thesis-review defect -- so a graduated reader's Today still
       * carried the tour's seeded recommendation.
       *
       * Filtered before pair grouping, so a suppressed leg cannot leave a
       * half-formed synthetic pair behind it.
       */
      const rows = operationalAfterPilot(
        (data || []).map((d: any) => ({
          ...d,
          asset_symbol: d.assets?.symbol,
          portfolio_name: d.portfolios?.name,
          ...judgeIdeaRow(d),
        })),
        { hasGraduated },
      )

      // Group pair trade legs into synthetic combined rows.
      // Support both pair_id (new) and pair_trade_id (legacy).
      const pairGroups = new Map<string, any[]>()
      const singles: any[] = []
      for (const row of rows) {
        const pairKey = row.pair_id || row.pair_trade_id
        if (pairKey) {
          const group = pairGroups.get(pairKey) || []
          group.push(row)
          pairGroups.set(pairKey, group)
        } else {
          singles.push(row)
        }
      }

      for (const [pairId, legs] of pairGroups) {
        if (legs.length < 2) {
          // Single leg without partner — treat as normal
          singles.push(...legs)
          continue
        }

        // Split legs by action: buy/add = long side, sell/trim = short side
        const buyLegs = legs.filter((l: any) => l.action === 'buy' || l.action === 'add')
        const sellLegs = legs.filter((l: any) => l.action === 'sell' || l.action === 'trim')

        // Build ticker labels (e.g., "LLY, PFE" / "CLOV, GH")
        const buyTickers = buyLegs.map((l: any) => l.assets?.symbol || l.asset_symbol || '').filter(Boolean)
        const sellTickers = sellLegs.map((l: any) => l.assets?.symbol || l.asset_symbol || '').filter(Boolean)

        const combinedTicker = [
          buyTickers.length > 0 ? buyTickers.join(', ') : null,
          sellTickers.length > 0 ? sellTickers.join(', ') : null,
        ].filter(Boolean).join(' / ')

        const baseLeg = buyLegs[0] || legs[0]

        // Synthetic combined row
        singles.push({
          ...baseLeg,
          id: `pair-${pairId}`,
          asset_symbol: combinedTicker,
          assets: { ...baseLeg.assets, symbol: combinedTicker },
          _isPairTrade: true,
          _pairLegIds: legs.map((l: any) => l.id),
          _buyTickers: buyTickers,
          _sellTickers: sellTickers,
          // Use earliest created_at for age
          created_at: legs.reduce(
            (earliest: string, l: any) => l.created_at < earliest ? l.created_at : earliest,
            legs[0].created_at,
          ),
        })
      }

      return singles
    },
    enabled: !!coverage?.portfolioIds?.length,
    staleTime: 60_000,
  })

  // ---- 3. Fetch lab variant proposals (for sizing enrichment) ----
  const { data: proposals, isLoading: proposalsLoading } = useQuery({
    queryKey: ['decision-engine-proposals', userId, coverage?.portfolioIds],
    queryFn: async () => {
      if (!coverage?.portfolioIds?.length) return []

      const { data, error } = await supabase
        .from('lab_variants')
        .select('id, trade_queue_item_id, asset_id, sizing_input, computed')
        .not('trade_queue_item_id', 'is', null)
        .limit(200)

      if (error) throw error
      return data || []
    },
    enabled: !!coverage?.portfolioIds?.length,
    staleTime: 120_000,
  })

  // ---- 3b. Fetch active decision_requests (multi-portfolio recommendations) ----
  const { data: tradeProposals, isLoading: tradeProposalsLoading } = useQuery({
    queryKey: ['decision-engine-recommendations', userId, coverage?.portfolioIds],
    queryFn: async () => {
      if (!coverage?.portfolioIds?.length) return []

      const { data, error } = await supabase
        .from('decision_requests')
        .select(`
          id, trade_queue_item_id, portfolio_id,
          sizing_weight, sizing_shares, submission_snapshot, status,
          portfolios:portfolio_id (id, name)
        `)
        .in('status', ['pending', 'under_review', 'needs_discussion'])
        .in('portfolio_id', coverage.portfolioIds)

      if (error) throw error
      // Map to the shape expected downstream (weight/shares from snapshot or top-level)
      return (data || []).map((r: any) => {
        const snap = r.submission_snapshot as Record<string, any> | null
        return {
          id: r.id,
          trade_queue_item_id: r.trade_queue_item_id,
          portfolio_id: r.portfolio_id,
          weight: snap?.weight ?? r.sizing_weight ?? null,
          shares: snap?.shares ?? r.sizing_shares ?? null,
          is_active: true,
          portfolios: r.portfolios,
        }
      })
    },
    enabled: !!coverage?.portfolioIds?.length,
    staleTime: 60_000,
  })

  // ---- 4. Fetch rating changes ----
  const { data: ratingChanges, isLoading: ratingsLoading } = useQuery({
    queryKey: ['decision-engine-ratings', userId, coverage?.assetIds],
    queryFn: async () => {
      if (!coverage?.assetIds?.length) return []

      const { data: ratings } = await supabase
        .from('analyst_ratings')
        .select('id, asset_id, user_id, updated_at, assets:asset_id (symbol)')
        .in('asset_id', coverage.assetIds)

      if (!ratings?.length) return []

      const ratingIds = ratings.map(r => r.id)
      const fourteenDaysAgo = new Date(Date.now() - 14 * 86400000).toISOString()

      const { data: history } = await supabase
        .from('analyst_rating_history')
        .select(`
          id, rating_id, field_name, old_value, new_value,
          changed_by, changed_at
        `)
        .in('rating_id', ratingIds)
        .eq('field_name', 'rating_value')
        .gte('changed_at', fourteenDaysAgo)
        .order('changed_at', { ascending: false })
        .limit(20)

      if (!history?.length) return []

      const ratingMap = new Map(ratings.map(r => [r.id, r]))
      return history.map(h => {
        const rating = ratingMap.get(h.rating_id)
        return {
          ...h,
          asset_id: rating?.asset_id,
          asset_symbol: (rating as any)?.assets?.symbol || '',
        }
      })
    },
    enabled: !!coverage?.assetIds?.length,
    staleTime: 120_000,
  })

  /*
   * Newest `thesis.reviewed` per asset.
   *
   * The canonical read, shared with `useGlobalDecisionEngine` -- same hook,
   * same query key, same cache entry, so there is no second source of truth
   * about what counts as a review and no extra round trip.
   *
   * This hook feeds Today, the dashboard feed, the attention feed and the
   * asset/portfolio views. Without it every one of them measured staleness
   * from the written date alone, so a recorded review cleared nothing and the
   * finding came back every morning -- the exact defect the review verb
   * exists to end, surviving on the surfaces people actually look at.
   */
  const thesisReviews = useThesisReviews()

  // ---- 5. Fetch thesis staleness ----
  const { data: thesisUpdates, isLoading: thesisLoading } = useQuery({
    queryKey: ['decision-engine-thesis', userId, coverage?.assetIds],
    queryFn: async () => {
      if (!coverage?.assetIds?.length) return []

      const { data, error } = await supabase
        .from('asset_contributions')
        .select(`
          asset_id, section, updated_at, created_by,
          assets:asset_id (id, symbol)
        `)
        .in('asset_id', coverage.assetIds)
        .in('section', ['thesis', 'where_different', 'risks_to_thesis'])
        .eq('is_archived', false)
        .order('updated_at', { ascending: false })

      if (error) throw error

      const byAsset = new Map<string, any>()
      for (const row of data || []) {
        if (!byAsset.has(row.asset_id)) {
          byAsset.set(row.asset_id, {
            ...row,
            asset_symbol: (row as any).assets?.symbol,
          })
        }
      }
      return Array.from(byAsset.values())
    },
    enabled: !!coverage?.assetIds?.length,
    staleTime: 300_000,
  })

  // ---- 6. Fetch projects with deliverables ----
  const { data: projects, isLoading: projectsLoading } = useQuery({
    queryKey: ['decision-engine-projects', userId],
    queryFn: async () => {
      if (!userId) return []

      const { data: assignments } = await supabase
        .from('project_assignments')
        .select('project_id')
        .eq('assigned_to', userId)

      if (!assignments?.length) return []

      const projectIds = assignments.map(a => a.project_id)
      const { data: projectData } = await supabase
        .from('projects')
        .select('id, title, status, priority')
        .in('id', projectIds)
        .in('status', ['planning', 'in_progress', 'blocked'])

      if (!projectData?.length) return []

      /*
       * `status` is NOT a column on project_deliverables and never was.
       *
       * The table's columns are id, project_id, title, description, completed,
       * completed_by, completed_at, created_at, updated_at, display_order,
       * due_date, assigned_to, source_comment_id. Completion state is the
       * boolean `completed`, kept consistent with completed_by/completed_at by
       * the `valid_deliverable_completion` CHECK.
       *
       * Asking for it made PostgREST reject the whole request with 42703, and
       * because the error is destructured away below rather than checked,
       * `deliverables` came back null and EVERY project reported zero
       * outstanding deliverables. A silent empty state, not a visible failure
       * — which is why it survived: Active Work looked finished.
       *
       * This is a live path: the Asset page reaches it through
       * AssetDecisionView -> useDecisionEngine -> selectForAsset.
       *
       * Nothing downstream read `d.status`, and `.eq('completed', false)`
       * already expresses the only state this query cares about, so dropping
       * the column restores the rows without changing what is computed.
       */
      const { data: deliverables } = await supabase
        .from('project_deliverables')
        .select('id, project_id, title, due_date, completed, created_at')
        .in('project_id', projectData.map(p => p.id))
        .eq('completed', false)

      const deliverablesByProject = new Map<string, any[]>()
      for (const d of deliverables || []) {
        const list = deliverablesByProject.get(d.project_id) || []
        list.push(d)
        deliverablesByProject.set(d.project_id, list)
      }

      return projectData.map(p => ({
        ...p,
        deliverables: deliverablesByProject.get(p.id) || [],
      }))
    },
    enabled: !!userId,
    staleTime: 120_000,
  })

  // ---- 7. Enrich trade ideas with variant sizing ----
  const enrichedTradeIdeas = useMemo(() => {
    if (!tradeIdeas?.length || !proposals?.length) return tradeIdeas ?? []

    // Build maps: trade_queue_item_id → target_weight + delta_weight from variant computed data
    const weightByItemId = new Map<string, { target: number; delta: number | null }>()
    for (const p of proposals) {
      if (p.trade_queue_item_id && p.computed?.target_weight != null) {
        weightByItemId.set(p.trade_queue_item_id, {
          target: p.computed.target_weight,
          delta: p.computed.delta_weight ?? null,
        })
      }
    }

    if (weightByItemId.size === 0) return tradeIdeas

    return tradeIdeas.map((idea: any) => {
      // For pair trades, sum target weights from all leg IDs
      if (idea._isPairTrade && idea._pairLegIds) {
        let totalTarget = 0
        let totalDelta = 0
        let found = false
        for (const legId of idea._pairLegIds) {
          const w = weightByItemId.get(legId)
          if (w != null) {
            totalTarget += w.target
            totalDelta += w.delta ?? 0
            found = true
          }
        }
        if (found) return { ...idea, proposed_weight: totalTarget, delta_weight: totalDelta }
        return idea
      }

      const w = weightByItemId.get(idea.id)
      if (w != null) return { ...idea, proposed_weight: w.target, delta_weight: w.delta }
      return idea
    })
  }, [tradeIdeas, proposals])

  // ---- 7b. Expand deciding trade ideas by their trade_proposals ----
  /*
   * Attach the active decision requests to the ideas they ask about.
   *
   * WHY THIS READ `stage`, AND WHY IT CANNOT ANY MORE.
   *
   * This step used to run only for `stage === 'deciding'`, because submitting
   * a recommendation used to auto-advance the idea to that stage. It does not
   * any more, and the removal was DELIBERATE -- Step 3 of
   * `submitRecommendation` in `lib/services/recommendation-service.ts` says in
   * terms that conflating idea maturity with decision workflow was the defect,
   * and that the fact a decision is awaited "is recorded on the
   * `decision_requests` row created above, which is what the Decision Inbox
   * reads."
   *
   * Today was never moved across, so its eligibility signal is one that
   * nothing sets any more. Measured in production 2026-12-08, of 33 active
   * decision requests:
   *
   *   stage `ready_for_decision`   21   none with a terminal marker
   *   stage `deciding`              7   SIX carry a terminal marker
   *   stage `ready_to_recommend`    3   none
   *   stage `deep_research`         2   none
   *
   * 26 genuinely unresolved recommendations were invisible on Today, and of
   * the 7 that could match the old rule, 6 are excluded as finished. Today was
   * surfacing at most ONE of 33.
   *
   * Note which stage dominates: `ready_for_decision`, whose NAME is what the
   * rule was reaching for. `deciding` belongs to an older stage vocabulary.
   * Keying on either string is the underlying mistake -- the authoritative
   * record of "a decision is awaited" is the request row, not a stage label.
   *
   * The legacy stage path is KEPT as an additional accepted case, not
   * replaced. Zero `deciding` ideas currently lack an active request, so it
   * costs nothing, and no card that renders today stops rendering.
   */
  const expandedTradeIdeas = useMemo(() => {
    if (!tradeProposals?.length) return enrichedTradeIdeas

    // Group requests by the idea they ask about.
    const proposalsByItemId = new Map<string, any[]>()
    for (const tp of tradeProposals) {
      const list = proposalsByItemId.get(tp.trade_queue_item_id) || []
      list.push(tp)
      proposalsByItemId.set(tp.trade_queue_item_id, list)
    }

    const result: any[] = []
    for (const idea of enrichedTradeIdeas) {
      /*
       * Terminal ideas stay terminal. An idea that has been decided or has an
       * outcome is not awaiting anything, whatever rows point at it -- six of
       * the seven `deciding` rows above are exactly this case.
       * `proposalAwaiting` repeats these checks; this one stops a finished
       * idea being expanded into several finished rows.
       */
      if (idea.decision_outcome != null || idea.outcome != null) {
        result.push(idea)
        continue
      }

      // Check for pair trade — use first leg ID for lookup
      const lookupId = idea._isPairTrade && idea._pairLegIds
        ? idea._pairLegIds[0]
        : idea.id
      const proposals = proposalsByItemId.get(lookupId)

      if (!proposals || proposals.length === 0) {
        // No active request. A legacy `deciding` idea still reaches the
        // evaluator on the strength of its stage alone.
        result.push(idea)
        continue
      }

      /*
       * One request, already on the idea's own portfolio: mark it and change
       * nothing else, INCLUDING THE ID.
       *
       * Expanding here would rewrite `id` to `<id>__portfolio_<pid>`, and
       * dismissals are keyed by id, so every card a PM had already dismissed
       * would come back once. Not worth it when expansion changes nothing
       * else about the row.
       */
      if (proposals.length === 1 && proposals[0].portfolio_id === idea.portfolio_id) {
        const tp = proposals[0]
        result.push({
          ...idea,
          _pendingRequestId: tp.id,
          proposed_weight: tp.weight != null ? Number(tp.weight) : idea.proposed_weight,
        })
        continue
      }

      /*
       * Otherwise one row per request, carrying the REQUEST's portfolio.
       *
       * `decision_requests.portfolio_id` can differ from the idea's -- three
       * of the seven `deciding` rows measured above do differ -- and the
       * request's portfolio is the one whose PM owes the decision. A card
       * naming the idea's portfolio puts it in front of the wrong person.
       */
      for (const tp of proposals) {
        const portfolioName = (tp.portfolios as any)?.name || 'Unknown'
        result.push({
          ...idea,
          // Override portfolio to match this request
          portfolio_id: tp.portfolio_id,
          portfolios: tp.portfolios,
          portfolio_name: portfolioName,
          // Use request weight if available
          proposed_weight: tp.weight != null ? Number(tp.weight) : idea.proposed_weight,
          // Unique ID per expansion so dedup doesn't collapse them
          id: `${idea.id}__portfolio_${tp.portfolio_id}`,
          _originalTradeIdeaId: idea.id,
          _pendingRequestId: tp.id,
        })
      }
    }

    return result
  }, [enrichedTradeIdeas, tradeProposals])

  // Shared with useGlobalDecisionEngine — one loader, one query, one
  // definition of "open obligation". React Query dedupes the fetch when both
  // hooks are mounted.
  const tradeReviewObligations = useTradeReviewObligationsForEngine()

  // ---- 8. Run engine (memoized) ----
  const result = useMemo<GlobalDecisionEngineResult | null>(() => {
    if (!userId || coverageLoading) return null

    return runGlobalDecisionEngine({
      userId,
      role: 'analyst',
      coverage: {
        assetIds: coverage?.assetIds ?? [],
        portfolioIds: coverage?.portfolioIds ?? [],
        heldAssetIds: coverage?.heldAssetIds,
      },
      data: {
        tradeIdeas: expandedTradeIdeas,
        proposals: proposals ?? [],
        ratingChanges: ratingChanges ?? [],
        thesisUpdates: thesisUpdates ?? [],
        // A thesis confirmed to still hold is not stale, even if nobody
        // edited it. Omitting this is what made every review invisible here.
        thesisReviews,
        // The other half of the read-end gap: this call site omitted
        // `tradeReviewObligations` too, so `evaluateTradeReviewOwed` was
        // dead on both paths into the engine.
        tradeReviewObligations,
        projects: projects ?? [],
        roleByPortfolioId: coverage?.roleByPortfolioId ?? {},
      },
    })
  }, [userId, coverage, expandedTradeIdeas, proposals, ratingChanges, thesisUpdates, thesisReviews,
      tradeReviewObligations, projects, coverageLoading])

  // ---- 8. Selectors ----
  // Rollup items have children — asset/portfolio selectors unwrap them
  // so each scoped view shows individual items, not dashboard-level rollups.

  const selectForDashboard = useCallback((): DecisionSlice => {
    if (!result) return { action: [], intel: [] }
    return {
      action: result.actionItems,
      intel: result.intelItems,
    }
  }, [result])

  const selectForAsset = useCallback((assetId: string): DecisionSlice => {
    if (!result) return { action: [], intel: [] }
    const matchesAsset = (item: DecisionItem) =>
      item.context.assetId === assetId
    return {
      action: flattenForFilter(result.actionItems, matchesAsset),
      intel: result.intelItems.filter(matchesAsset),
    }
  }, [result])

  const selectForPortfolio = useCallback((portfolioId: string): DecisionSlice => {
    if (!result) return { action: [], intel: [] }
    const matchesPortfolio = (item: DecisionItem) =>
      item.context.portfolioId === portfolioId
    return {
      action: flattenForFilter(result.actionItems, matchesPortfolio),
      intel: result.intelItems.filter(matchesPortfolio),
    }
  }, [result])

  const isLoading = coverageLoading || ideasLoading || proposalsLoading ||
    tradeProposalsLoading || ratingsLoading || thesisLoading || projectsLoading

  return {
    result,
    isLoading,
    isError: false,
    tradeIdeas: tradeIdeas ?? [],
    selectForDashboard,
    selectForAsset,
    selectForPortfolio,
  }
}
