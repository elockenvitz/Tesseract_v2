/**
 * useAcceptedTrades — React Query hooks for the Trade Book (accepted_trades).
 *
 * Pattern follows useIntentVariants.ts: surgical setQueryData, realtime, staleTime: 30s.
 */

import { useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import {
  getAcceptedTradesForPortfolio,
  createAcceptedTrade,
  updateAcceptedTradeSizing,
  revertAcceptedTrade,
  createCorrectionTrade,
  updateExecutionStatus,
  acceptFromInboxToAcceptedTrade,
  bulkPromoteFromSimulation,
  bulkPromoteWithBatch,
  createAdHocAcceptedTrade,
  addComment,
  getComments,
  getTradeBatchesForPortfolio,
  createTradeBatch,
  refuseUnintegratedExecution,
} from '../lib/services/accepted-trade-service'
import type {
  AcceptedTradeWithJoins,
  AcceptedTradeComment,
  TradeBatch,
  ActionContext,
  ExecutionStatus,
  TradeAction,
  DecisionRequest,
} from '../types/trading'
import type { AcceptFromInboxToTradeBookParams, BulkPromoteParams, CreateCorrectionTradeInput } from '../lib/services/accepted-trade-service'

// ---------------------------------------------------------------------------
// Main hook
// ---------------------------------------------------------------------------

/*
 * ── FOUR EXECUTION PATHS, DISABLED PENDING INTEGRATION ─────────────────────
 *
 * `bulkPromoteFromSimulation`, `createAdHocAcceptedTrade`,
 * `createCorrectionTrade` and `bulkPromoteWithBatch` all still commit through
 * `createAcceptedTrade`, which inserts a trade and then separately calls
 * `apply_trade_to_holdings`. A failure between the two leaves a trade recorded
 * with no position behind it. The Decision Inbox no longer works that way — it
 * goes through `execute_decision_trade`, one transaction — and these have not
 * been moved onto it yet.
 *
 * ── Why the refusal is HERE and not inside the service ────────────────────
 *
 * It was in the service functions first. That blocked nine test suites, 51
 * tests, covering sizing, price provenance, sibling memory and decision
 * identity — logic that is still correct and that this change does not touch.
 * Breaking those proves nothing and discards the coverage that will be needed
 * when these paths ARE integrated.
 *
 * Gating at the hook instead disables the capability for the application —
 * these four mutations are the only non-test callers — while leaving the
 * service functions unit-testable.
 *
 * ── What actually enforces this ──────────────────────────────────────────
 *
 * Not this. Containment (20261219210000) revoked INSERT on `accepted_trades`
 * and EXECUTE on `apply_trade_to_holdings` from `authenticated`, so these
 * paths already fail at the database for every client, including one that
 * bypasses this file. The refusal here exists because the server's answer is
 * `permission denied for table accepted_trades`, which tells a portfolio
 * manager nothing about what to do next.
 */
export function useAcceptedTrades(portfolioId: string | undefined) {
  const queryClient = useQueryClient()

  // ---- Query ----
  const tradesQuery = useQuery<AcceptedTradeWithJoins[]>({
    queryKey: ['accepted-trades', portfolioId],
    queryFn: () => getAcceptedTradesForPortfolio(portfolioId!),
    enabled: !!portfolioId,
    staleTime: 30_000,
  })

  // ---- Realtime ----
  useEffect(() => {
    if (!portfolioId) return

    const channel = supabase
      .channel(`accepted-trades-${portfolioId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'accepted_trades',
          filter: `portfolio_id=eq.${portfolioId}`,
        },
        () => {
          queryClient.invalidateQueries({ queryKey: ['accepted-trades', portfolioId] })
        }
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [portfolioId, queryClient])

  // ---- Mutations ----

  const acceptFromInboxM = useMutation({
    mutationFn: (params: AcceptFromInboxToTradeBookParams) =>
      acceptFromInboxToAcceptedTrade(params),
    onSuccess: (newTrade) => {
      // Surgical insert
      queryClient.setQueryData<AcceptedTradeWithJoins[]>(
        ['accepted-trades', newTrade.portfolio_id],
        (old) => old ? [...old, newTrade] : [newTrade]
      )
      queryClient.invalidateQueries({ queryKey: ['decision-requests'] })
    },
  })

  const bulkPromoteM = useMutation({
    mutationFn: (params: BulkPromoteParams) => {
      refuseUnintegratedExecution('promoting a simulation to the Trade Book')
      return bulkPromoteFromSimulation(params)
    },
    onSuccess: (newTrades) => {
      if (newTrades.length === 0) return
      const pid = newTrades[0].portfolio_id
      queryClient.setQueryData<AcceptedTradeWithJoins[]>(
        ['accepted-trades', pid],
        (old) => old ? [...old, ...newTrades] : newTrades
      )
      queryClient.invalidateQueries({ queryKey: ['intent-variants'] })
    },
  })

  const createAdHocM = useMutation({
    mutationFn: (params: {
      portfolioId: string
      assetId: string
      action: TradeAction
      sizingInput?: string
      note?: string
      context: ActionContext
    }) => {
      refuseUnintegratedExecution('recording an ad-hoc trade')
      return createAdHocAcceptedTrade(params)
    },
    onSuccess: (newTrade) => {
      queryClient.setQueryData<AcceptedTradeWithJoins[]>(
        ['accepted-trades', newTrade.portfolio_id],
        (old) => old ? [...old, newTrade] : [newTrade]
      )
    },
  })

  const updateSizingM = useMutation({
    mutationFn: (params: {
      id: string
      updates: {
        sizing_input?: string
        action?: TradeAction
        target_weight?: number | null
        target_shares?: number | null
        delta_weight?: number | null
        delta_shares?: number | null
        notional_value?: number | null
      }
      context: ActionContext
    }) => updateAcceptedTradeSizing(params.id, params.updates, params.context),
    onSuccess: (updated) => {
      queryClient.setQueryData<AcceptedTradeWithJoins[]>(
        ['accepted-trades', updated.portfolio_id],
        (old) => old?.map(t => t.id === updated.id ? updated : t) ?? []
      )
    },
  })

  const updateExecutionStatusM = useMutation({
    mutationFn: (params: {
      id: string
      status: ExecutionStatus
      note: string | null
      context: ActionContext
    }) => updateExecutionStatus(params.id, params.status, params.note, params.context),
    onSuccess: (updated) => {
      queryClient.setQueryData<AcceptedTradeWithJoins[]>(
        ['accepted-trades', updated.portfolio_id],
        (old) => old?.map(t => t.id === updated.id ? updated : t) ?? []
      )
    },
    /*
     * A refusal must leave a trace even when the caller drops the promise.
     *
     * This mutation had no `onError`, and `TradeBookPage` called `mutateAsync`
     * without awaiting it -- so the completion gate's message ("this trade
     * cannot be marked executed: it has no executable share quantity...")
     * became an unhandled promise rejection and the PM saw nothing move. The
     * page now catches and shows it; this is the floor underneath that, for
     * any future caller that forgets.
     *
     * The cache is deliberately NOT touched here: both gates read before they
     * write, so on a refusal the stored row is still correct and invalidating
     * it would only make a refused action look like a change.
     */
    onError: (e: unknown, params) => {
      console.error(
        `[AcceptedTrades] execution status -> ${params.status} refused for ${params.id}`,
        e,
      )
    },
  })

  const revertM = useMutation({
    mutationFn: (params: { id: string; reason: string; context: ActionContext }) =>
      revertAcceptedTrade(params.id, params.reason, params.context),
    onSuccess: (_data, variables) => {
      // Remove from cache
      queryClient.setQueryData<AcceptedTradeWithJoins[]>(
        ['accepted-trades', portfolioId],
        (old) => old?.filter(t => t.id !== variables.id) ?? []
      )
      queryClient.invalidateQueries({ queryKey: ['decision-requests'] })
    },
  })

  const correctM = useMutation({
    mutationFn: (input: CreateCorrectionTradeInput) => {
      refuseUnintegratedExecution('recording a correction against an existing trade')
      return createCorrectionTrade(input)
    },
    onSuccess: (newTrade) => {
      // Append the correction to the cache. The original stays in place —
      // corrections are additive, not replacements.
      queryClient.setQueryData<AcceptedTradeWithJoins[]>(
        ['accepted-trades', portfolioId],
        (old) => (old ? [...old, newTrade] : [newTrade]),
      )
    },
  })

  const addCommentM = useMutation({
    mutationFn: (params: { tradeId: string; userId: string; content: string; commentType?: string }) =>
      addComment(params.tradeId, params.userId, {
        content: params.content,
        comment_type: params.commentType,
      }),
    onSuccess: (_data, params) => {
      // Refresh the per-trade comment thread so the newly-added note
      // appears immediately in TradeRationaleLog.
      queryClient.invalidateQueries({ queryKey: ['accepted-trade-comments', params.tradeId] })
    },
  })

  // ---- Batch mutations ----

  const bulkPromoteWithBatchM = useMutation({
    mutationFn: (params: {
      variantIds: string[]
      portfolioId: string
      batchName?: string
      context: ActionContext
    }) => {
      refuseUnintegratedExecution('promoting a batch of trades')
      return bulkPromoteWithBatch(params)
    },
    onSuccess: ({ trades: newTrades }) => {
      if (newTrades.length === 0) return
      const pid = newTrades[0].portfolio_id
      queryClient.setQueryData<AcceptedTradeWithJoins[]>(
        ['accepted-trades', pid],
        (old) => old ? [...old, ...newTrades] : newTrades
      )
      queryClient.invalidateQueries({ queryKey: ['intent-variants'] })
      queryClient.invalidateQueries({ queryKey: ['trade-batches', portfolioId] })
    },
  })

  return {
    trades: tradesQuery.data ?? [],
    isLoading: tradesQuery.isLoading,
    error: tradesQuery.error,

    acceptFromInbox: acceptFromInboxM.mutateAsync,
    acceptFromInboxM,
    bulkPromote: bulkPromoteM.mutateAsync,
    bulkPromoteM,
    bulkPromoteWithBatch: bulkPromoteWithBatchM.mutateAsync,
    bulkPromoteWithBatchM,
    createAdHoc: createAdHocM.mutateAsync,
    createAdHocM,
    updateSizing: updateSizingM.mutateAsync,
    updateSizingM,
    updateExecutionStatus: updateExecutionStatusM.mutateAsync,
    updateExecutionStatusM,
    revert: revertM.mutateAsync,
    revertM,
    correct: correctM.mutateAsync,
    correctM,
    addComment: addCommentM.mutateAsync,
    addCommentM,
  }
}

// ---------------------------------------------------------------------------
// Comments hook (per-trade)
// ---------------------------------------------------------------------------

export function useAcceptedTradeComments(tradeId: string | undefined) {
  return useQuery<AcceptedTradeComment[]>({
    queryKey: ['accepted-trade-comments', tradeId],
    queryFn: () => getComments(tradeId!),
    enabled: !!tradeId,
    staleTime: 30_000,
  })
}

// ---------------------------------------------------------------------------
// Trade Batches hook
// ---------------------------------------------------------------------------

// Batches are pure grouping/context objects. No review/approval workflow.
export function useTradeBatches(portfolioId: string | undefined) {
  const batchesQuery = useQuery<TradeBatch[]>({
    queryKey: ['trade-batches', portfolioId],
    queryFn: () => getTradeBatchesForPortfolio(portfolioId!),
    enabled: !!portfolioId,
    staleTime: 30_000,
  })

  return {
    ...batchesQuery,
    batches: batchesQuery.data ?? [],
  }
}
