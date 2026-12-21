/**
 * TradeBookPage — Top-level page for the Trade Book.
 *
 * The SOLE canonical committed-trade surface. All committed trades live here.
 * Two views:
 *   - Trades: individual accepted trades with execution tracking
 *   - Batches: grouped trades with approval workflow (replaces old Trade Plans)
 *
 * trade_batches are the approval/grouping layer. Do not reintroduce Trade Plans.
 * Trade Sheets are snapshot artifacts only and must not mutate decision state.
 */

import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { BookOpen, Layers, List, Briefcase, ChevronDown, Search, Check, Target, ArrowRight } from 'lucide-react'
import { clsx } from 'clsx'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { useOrganization } from '../contexts/OrganizationContext'
import { useAcceptedTrades, useTradeBatches } from '../hooks/useAcceptedTrades'
import { AcceptedTradesTable } from '../components/trading/AcceptedTradesTable'
import { buildPairInfoByAsset } from '../lib/trade-lab/pair-info'
import { markStaleAcceptedTrades } from '../lib/services/trade-reconciliation-service'
import { useSyncTradeReviewObligations } from '../hooks/useTradeReviewObligations'
import { BatchListView } from '../components/trading/BatchListView'
import { TabStateManager } from '../lib/tabStateManager'
import type { ExecutionStatus, ActionContext, TradeAction } from '../types/trading'
import { usePilotMode } from '../hooks/usePilotMode'
import { usePilotProgress } from '../hooks/usePilotProgress'
import { PilotTradeBookGetStarted } from '../components/pilot/PilotTradeBookGetStarted'
import { PageLoader } from '../components/ui/PageLoader'
/* `useToastOptional`, not `useToast`: this page is mounted by harnesses and
   suites that stand up no provider, and a throw in a page costs the whole
   surface. A missing provider should cost a message, not the Trade Book. */
import { useToastOptional } from '../components/common/toast-context'
import { isExecutionTransitionError } from '../lib/trade-book/execution-transition'

// Stable key for TabStateManager — there's only ever one Trade Book
// tab open, so a literal id is fine. Used to persist view toggle,
// selected batch, and selected portfolio across tab switches so
// returning to the Trade Book puts the PM right back where they left
// off. Stored in sessionStorage via TabStateManager — clears on logout
// or explicit reset, not on page navigation within the session.
const TRADE_BOOK_TAB_ID = 'trade-book'

interface PersistedTradeBookState {
  view?: BookView
  selectedBatchId?: string | null
  selectedPortfolioId?: string
}

// ---------------------------------------------------------------------------
// View toggle type
// ---------------------------------------------------------------------------

type BookView = 'trades' | 'batches'

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface TradeBookPageProps {
  initialPortfolioId?: string
  /** Optional list of accepted_trade ids to scroll into view + briefly
   *  highlight on mount. Set by SimulationPage's "View in Trade Book" CTA in
   *  the Decision Recorded modal so the PM immediately sees what just landed. */
  highlightTradeIds?: string[]
  /** Optional trade_batch id to pre-select in the left rail. When the user
   *  arrives via the Decision Recorded modal we know exactly which batch
   *  they just committed; pre-selecting it skips a hunt-and-click. */
  highlightBatchId?: string
  /** Called once the highlight has actually been applied, so the caller can
   *  drop it from the tab. Without this the ids live on in the tab's persisted
   *  state and every later visit to Trade Book re-opens the same old commit
   *  instead of landing where Trade Book normally lands. */
  onHighlightConsumed?: () => void
}

export function TradeBookPage({ initialPortfolioId, highlightTradeIds, highlightBatchId, onHighlightConsumed }: TradeBookPageProps = {}) {
  const { user } = useAuth()
  const { currentOrgId } = useOrganization()

  // Hydrate from session-persisted state once, at mount. TabStateManager
  // stores state keyed by tab id in sessionStorage so tab-switch round
  // trips restore the user's exact context (view, selected batch,
  // selected portfolio) instead of reverting to defaults. Loaded
  // synchronously in the useState initializer so there's no first-paint
  // flash of default state before the hydration effect runs.
  const persisted: PersistedTradeBookState = useMemo(
    () => (TabStateManager.loadTabState(TRADE_BOOK_TAB_ID) as PersistedTradeBookState) || {},
    // Intentional: read once on mount. Later writes are driven by the
    // save effect, and reading again would erase in-flight local state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  // Batches view is the default — trades come in coherent groups
  // (rebalances, cash raises, individual ideas) and the batch rationale
  // + name carry the context a PM needs to recall the intent behind a
  // commit. The flat trades list is a drill-down, not the overview.
  // Always land on Batches on mount — regardless of what view the user
  // was on when they last left this tab, and regardless of whether the
  // caller handed us highlightTradeIds. The user asked for this: the
  // batch context (name, rationale, grouped trades) is the intended
  // landing. If they switch to the Trades view during the session, the
  // highlight effect below still scrolls to and flashes the new rows.
  const [view, setView] = useState<BookView>('batches')
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(
    // Caller-supplied highlightBatchId beats persisted state — it
    // means "the user just committed this batch, land on it." Without
    // this initial-state override there's a frame where the persisted
    // (stale) batch is selected before the override-on-mount effect
    // below runs, which reads as a brief flash of the wrong batch.
    highlightBatchId ?? persisted.selectedBatchId ?? null,
  )

  // One-shot: if the page mount carried a highlightBatchId AND the
  // user is on the Batches view (default), make sure the prop wins
  // even if a render after mount tries to fall back to persisted
  // state. Intentionally fires only when `highlightBatchId` flips —
  // a manual click on a different batch later in the session is not
  // overridden.
  const lastHandledBatchHighlightRef = useRef<string | null>(null)
  useEffect(() => {
    if (!highlightBatchId) return
    if (lastHandledBatchHighlightRef.current === highlightBatchId) return
    lastHandledBatchHighlightRef.current = highlightBatchId
    setSelectedBatchId(highlightBatchId)
    setView('batches')
    // Spent as soon as it has been applied. The selection is state from here
    // on, so dropping the id from the tab changes nothing on screen — it only
    // stops the next visit from re-opening this batch.
    if (!highlightTradeIds || highlightTradeIds.length === 0) onHighlightConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightBatchId])
  // Transient "pre-fill the Trades view search with this string"
  // signal. Set ONLY by handleViewBatchTrades (explicit "Open in
  // Trades" from the Batches detail panel). Intentionally NOT
  // persisted — on tab-switch return this stays null, so the Trades
  // view's search is blank unless the user just explicitly asked
  // for a batch-scoped view. This decouples "batch is selected in
  // the Batches view" from "trades view should be pre-filtered"
  // which was previously entangled and caused stale V2B-style
  // pre-fills after tab-switching.
  const [pendingTradesSearch, setPendingTradesSearch] = useState<string | null>(null)

  // Clear the pending search whenever we leave the Trades view. On
  // re-entry the value will either be null (toggle button) or
  // freshly-set (Open in Trades from Batches detail).
  useEffect(() => {
    if (view !== 'trades') setPendingTradesSearch(null)
  }, [view])

  // Portfolio selector
  const { data: portfolios = [], isLoading: portfoliosLoading } = useQuery({
    queryKey: ['portfolios-list'],
    queryFn: async () => {
      const { data } = await supabase
        .from('portfolios')
        .select('id, name, portfolio_id, holdings_source')
        .order('name')
      return data || []
    },
    staleTime: 60_000,
  })

  // Prefer the explicit initialPortfolioId prop (e.g. when the user
  // navigates in with a specific portfolio context) over the persisted
  // value. Fall back to persisted only when the prop isn't supplied.
  const [selectedPortfolioId, setSelectedPortfolioId] = useState<string | undefined>(
    initialPortfolioId ?? persisted.selectedPortfolioId,
  )

  // Persist state whenever any of the tracked fields change. The
  // initial render writes the hydrated values straight back — cheap
  // and keeps a single source of truth, so no "wait for first
  // initialization" flag is needed.
  useEffect(() => {
    TabStateManager.saveTabState(TRADE_BOOK_TAB_ID, {
      view,
      selectedBatchId,
      selectedPortfolioId,
    } satisfies PersistedTradeBookState)
  }, [view, selectedBatchId, selectedPortfolioId])
  const portfolioId = selectedPortfolioId || portfolios[0]?.id
  const [portfolioDropdownOpen, setPortfolioDropdownOpen] = useState(false)
  const [portfolioSearch, setPortfolioSearch] = useState('')
  const portfolioDropdownRef = useRef<HTMLDivElement>(null)
  const portfolioSearchRef = useRef<HTMLInputElement>(null)

  // Close dropdown on outside click
  useEffect(() => {
    if (!portfolioDropdownOpen) return
    const handler = (e: MouseEvent) => {
      if (portfolioDropdownRef.current && !portfolioDropdownRef.current.contains(e.target as Node)) {
        setPortfolioDropdownOpen(false)
        setPortfolioSearch('')
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [portfolioDropdownOpen])

  // Auto-focus search on open
  useEffect(() => {
    if (portfolioDropdownOpen) portfolioSearchRef.current?.focus()
  }, [portfolioDropdownOpen])

  const filteredPortfolios = portfolios.filter((p: any) => {
    if (!portfolioSearch) return true
    const q = portfolioSearch.toLowerCase()
    return p.name?.toLowerCase().includes(q) || p.portfolio_id?.toLowerCase().includes(q)
  })

  // Fetch user's role for this portfolio
  const { data: userRole } = useQuery({
    queryKey: ['user-portfolio-role', user?.id, portfolioId],
    queryFn: async () => {
      if (!user?.id || !portfolioId) return null
      const { data } = await supabase
        .from('portfolio_team')
        .select('role')
        .eq('user_id', user.id)
        .eq('portfolio_id', portfolioId)
        .maybeSingle()
      return data?.role as string | null
    },
    enabled: !!user?.id && !!portfolioId,
    staleTime: 60_000,
  })

  const {
    trades,
    isLoading: tradesLoading,
    updateExecutionStatus,
    updateSizing,
    revert,
    correct,
    addComment,
  } = useAcceptedTrades(portfolioId)

  const { batches, isLoading: batchesLoading } = useTradeBatches(portfolioId)

  // Treat "still resolving the portfolio id" and "either child query
  // still loading" as loading. Without this guard the page renders the
  // empty state for one frame between mount and the first query firing
  // (or between trades resolving and batches resolving) — visible as a
  // brief "No batches yet" / "No trades" flash.
  const isLoading = portfoliosLoading || !portfolioId || tradesLoading || batchesLoading

  // Pilot sequential unlock: Outcomes only unlocks when the user
  // actively clicks "Open Outcomes" from the Trade Book Get Started
  // banner (step 3). Previously this fired the moment the user landed
  // on Trade Book with any committed trade visible — but that meant a
  // pilot who accepted a trade from the Decision Inbox and casually
  // navigated to Trade Book would auto-unlock Outcomes without ever
  // going through the Trade Lab / Trade Book onboarding flow, and
  // then could click Reflect on the dashboard to skip straight to
  // graduation. Tying the unlock to the explicit banner click keeps
  // the getting-started checklist sequential.
  const pilotMode = usePilotMode()
  const { mark: markPilotStage, hasUnlockedOutcomes, hasUnlockedTradeBook } = usePilotProgress()
  useEffect(() => {
    if (!pilotMode.isPilot) return
    const handler = () => markPilotStage('outcomes_unlocked')
    window.addEventListener('pilot-tradebook:opened-outcomes', handler)
    return () => window.removeEventListener('pilot-tradebook:opened-outcomes', handler)
  }, [pilotMode.isPilot, markPilotStage])

  // Highlight newly-committed rows: when the PM clicks "View in Trade Book"
  // from the Decision Recorded modal, we receive their accepted_trade ids
  // via highlightTradeIds. Wait until the trades list actually includes the
  // target rows, then scroll the first one into view and apply a brief
  // ring animation. Fires once.
  const highlightedAppliedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!highlightTradeIds || highlightTradeIds.length === 0) return
    if (!trades || trades.length === 0) return
    const firstId = highlightTradeIds[0]
    if (highlightedAppliedRef.current === firstId) return
    // Wait until at least the first target is present in the list
    if (!trades.some(t => t.id === firstId)) return

    highlightedAppliedRef.current = firstId

    // Give the table a tick to mount
    const timeout = setTimeout(() => {
      for (const id of highlightTradeIds) {
        const el = document.querySelector<HTMLElement>(`tr[data-trade-id="${id}"]`)
        if (!el) continue
        if (id === firstId) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }
        // Flash class — a soft amber ring that fades out.
        el.classList.add('decision-recorded-flash')
        setTimeout(() => el.classList.remove('decision-recorded-flash'), 2600)
      }
      // Spent. Told here rather than a moment earlier because dropping the ids
      // re-runs this effect, and a cleanup firing before the 80ms tick would
      // cancel the very scroll-and-flash this exists to do. The ring removals
      // above are their own timers and outlive it.
      onHighlightConsumed?.()
    }, 80)

    return () => clearTimeout(timeout)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightTradeIds, trades])

  // Staleness sweep: flag pending accepted_trades whose activity clock has
  // crossed the portfolio's inactivity window. Fire once per portfolio mount
  // — the sweep is idempotent and cheap, and the Trade Book is the primary
  // surface where stale rows matter. Errors are swallowed: a failed sweep
  // must not block the page.
  const sweptPortfoliosRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!portfolioId) return
    if (sweptPortfoliosRef.current.has(portfolioId)) return
    sweptPortfoliosRef.current.add(portfolioId)
    markStaleAcceptedTrades(portfolioId).catch((e) =>
      console.warn('[TradeBook] Staleness sweep failed', e),
    )
  }, [portfolioId])

  /*
   * Turn the lifecycle rule's "needs review" into a durable obligation.
   *
   * Beside the staleness sweep above, which is the existing sync point and
   * already writes the very field the predicate reads. No new rule and no new
   * schedule: it raises what `tradeLifecyclePhase` already says is owed, and
   * clears what it no longer does. Page-local, like the sweep it rides on --
   * a portfolio nobody opens is not evaluated, which a background sweep would
   * fix and which is deliberately not invented here.
   */
  useSyncTradeReviewObligations(trades)

  // Full pair context for the Trade Book. Even if only one leg of a pair
  // has been committed to accepted_trades, we want its row to show the full
  // pair badge with all partner symbols. To do that we fetch trade_queue_items
  // for every pair_id referenced by the current accepted_trades, which gives
  // us a complete picture of every leg in each pair (accepted or not).
  const pairIds = useMemo(() => {
    const set = new Set<string>()
    for (const t of trades) {
      const pid = t.trade_queue_item?.pair_id || t.trade_queue_item?.pair_trade_id
      if (pid) set.add(pid)
    }
    return Array.from(set)
  }, [trades])

  const { data: pairContextItems = [] } = useQuery({
    queryKey: ['trade-book-pair-context', portfolioId, pairIds.sort().join(',')],
    enabled: pairIds.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('trade_queue_items')
        .select('id, asset_id, pair_id, pair_trade_id, pair_leg_type, action, assets:asset_id(symbol)')
        .or(`pair_id.in.(${pairIds.join(',')}),pair_trade_id.in.(${pairIds.join(',')})`)
      if (error) throw error
      return data || []
    },
    staleTime: 60_000,
  })

  const pairInfoByAsset = useMemo(() => {
    return buildPairInfoByAsset(
      pairContextItems.map((it: any) => ({
        asset_id: it.asset_id,
        symbol: it.assets?.symbol,
        pair_id: it.pair_id,
        pair_trade_id: it.pair_trade_id,
        pair_leg_type: it.pair_leg_type,
        action: it.action,
      })),
    )
  }, [pairContextItems])

  // Role-based permissions
  const isPM = userRole === 'pm' || userRole === 'admin'
  const isTrader = userRole === 'trader'
  const canEdit = isPM
  const canUpdateExecution = isPM || isTrader
  const canRevert = isPM

  const getContext = useCallback((): ActionContext => ({
    actorId: user!.id,
    actorName: (user as any)?.first_name || user?.email || 'User',
    actorRole: 'pm',
    requestId: `trade-book-${Date.now()}`,
  }), [user])

  /**
   * An execution-status change, and what happens when it is refused.
   *
   * ── What this was ────────────────────────────────────────────────────────
   *
   * `updateExecutionStatus({ ... })` -- `mutateAsync`, called and dropped.
   * The returned promise was never awaited and the mutation had no
   * `onError`, so every rejection became an unhandled promise rejection and
   * the PM saw nothing at all. The one that matters is the completion gate:
   * `updateExecutionStatus(id, 'complete', ...)` throws
   * "This trade cannot be marked executed: it has no executable share
   * quantity..." for exactly the trade a PM is most likely to be chasing, and
   * that sentence never reached a screen. The dropdown simply did not move.
   *
   * ── Why this is a rejection and not an optimistic update ─────────────────
   *
   * Nothing is written on a refusal -- the gates read before they update --
   * so there is no state to roll back. The honest surface is therefore: the
   * row is unchanged, and the reader is told why in words they can act on.
   * Never a success state for an action that did not happen.
   */
  const toast = useToastOptional()
  const handleUpdateExecutionStatus = useCallback(
    (id: string, status: ExecutionStatus, note: string | null, context: ActionContext) => {
      void updateExecutionStatus({ id, status, note, context }).catch((e: unknown) => {
        const message = e instanceof Error ? e.message : String(e)
        /*
         * Branched on the error's KIND, never on its message text -- the
         * rule `approve-errors` states for the same reason. A refusal the
         * product predicted is a product state with a recovery; anything
         * else is a failure and says so.
         */
        if (isExecutionTransitionError(e)) {
          toast.error('This trade cannot be moved to that state', {
            description: message,
            duration: 12_000,
          })
          return
        }
        console.error('[TradeBook] Execution status change failed', e)
        toast.error(`Could not set execution status to ${status}`, {
          description: message,
          duration: 12_000,
        })
      })
    },
    [updateExecutionStatus, toast]
  )

  const handleUpdateSizing = useCallback(
    (id: string, updates: { sizing_input?: string; action?: TradeAction }, context: ActionContext) => {
      updateSizing({ id, updates, context })
    },
    [updateSizing]
  )

  const handleRevert = useCallback(
    (id: string, reason: string, context: ActionContext) => {
      revert({ id, reason, context })
    },
    [revert]
  )

  const handleCreateCorrection = useCallback(
    (originalTradeId: string, sizingInput: string, note: string, context: ActionContext) => {
      if (!user) return
      correct({
        originalTradeId,
        acceptedBy: context.actorId || user.id,
        sizing_input: sizingInput,
        note,
      }).catch((e: any) => {
        // Surface failures inline — the prompt flow has no toast harness.
        console.error('[TradeBook] Correction failed', e)
        window.alert(`Correction failed: ${e?.message || 'unknown error'}`)
      })
    },
    [user, correct]
  )

  const handleAddComment = useCallback(
    (tradeId: string, content: string) => {
      if (!user) return
      addComment({ tradeId, userId: user.id, content })
    },
    [user, addComment]
  )

  const handleSelectBatch = useCallback((batchId: string | null) => {
    setSelectedBatchId(batchId)
  }, [])

  // "View Trades" from batch detail → switch to Trades view pre-filled
  // with the batch's NAME in the search. The batch-id is also kept as
  // the current `selectedBatchId` (so returning to Batches still shows
  // it selected), but the Trades view reads from `pendingTradesSearch`,
  // NOT `selectedBatchId`, so tab-switch persistence doesn't cause a
  // stale pre-fill.
  const handleViewBatchTrades = useCallback((batchId: string) => {
    const b = batches.find((x) => x.id === batchId)
    setPendingTradesSearch(b?.name || null)
    setSelectedBatchId(batchId)
    setView('trades')
  }, [batches])

  // Batch the user JUST committed (from the Decision Recorded modal's
  // "View in Trade Book" CTA). Derived from highlightTradeIds — we look up
  // the first highlighted accepted_trade and take its batch_id. Used to
  // badge the batch card, paint a continuity line in the detail panel,
  // and auto-select that batch on first mount so the PM lands on the
  // right context without having to find it in the left rail.
  const justCommittedBatchId = useMemo<string | null>(() => {
    if (!highlightTradeIds || highlightTradeIds.length === 0) return null
    if (!trades || trades.length === 0) return null
    for (const id of highlightTradeIds) {
      const t = trades.find(x => x.id === id)
      if (t?.batch_id) return t.batch_id
    }
    return null
  }, [highlightTradeIds, trades])

  // Auto-select the just-committed batch once, on first successful
  // resolve. We use a ref (not a state flag) so switching between the
  // Trades and Batches views within the same session doesn't re-select
  // it and fight the user's navigation.
  const autoSelectedJustCommittedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!justCommittedBatchId) return
    if (autoSelectedJustCommittedRef.current === justCommittedBatchId) return
    autoSelectedJustCommittedRef.current = justCommittedBatchId
    setSelectedBatchId(justCommittedBatchId)
  }, [justCommittedBatchId])

  // Trade Book basics are shown once the pilot has executed a trade (Trade Book
  // unlocked) and has trades here. The banner and, on a phone, the batch's Next
  // steps card and Open Outcomes button all follow this.
  const showPilotBasics = pilotMode.effectiveIsPilot && hasUnlockedTradeBook && !!trades && trades.length > 0

  /*
   * Deliberately the Outcomes page, not a decision on it.
   *
   * `focusDecisionId` exists and would open the batch's decision directly, but
   * the reader's own click on their row is what ticks step 1 of "Finish the
   * loop" — `selectTrade` dispatches `pilot-outcomes:result-inspected`, and
   * the focus path does not. Deep-linking here would open the decision under a
   * banner still asking them to open it. See the note in the handoff test.
   */
  const navigateToOutcomes = () => {
    window.dispatchEvent(
      new CustomEvent('decision-engine-action', {
        detail: { id: 'outcomes', title: 'Outcomes', type: 'outcomes', data: null },
      }),
    )
  }

  return (
    <div className="h-full flex flex-col bg-white dark:bg-gray-900">
      {/* Header.

          One non-wrapping row — title, portfolio selector, view toggle and
          "View Outcomes" — came to well over 390px, which is what ran off the
          right edge. It reflows to two lines on a phone via `order`, rather
          than by rendering the controls twice: the portfolio dropdown owns a
          ref and an open-state, so a second copy would break outside-click
          detection and open both at once. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2 px-3 sm:px-6 py-2 sm:py-3 border-b border-gray-200 dark:border-gray-700">
        <div className="flex items-center gap-2 sm:gap-3 order-1 shrink-0">
          <BookOpen className="w-5 h-5 text-primary-600 dark:text-primary-400" />
          <h1 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-white">Trade Book</h1>

          {/* Separator */}
          <div className="hidden sm:block h-5 w-px bg-gray-200 dark:bg-gray-700 mx-1" />
        </div>

        {/* Portfolio selector and the view toggle share a line. The selector
            had `flex-1`, so on a phone it consumed the whole row and pushed
            the toggle onto a third one; grouping them guarantees they stay
            together, with the selector giving up width and the toggle keeping
            its natural size. */}
        <div className="order-3 sm:order-2 flex items-center gap-2 w-full sm:w-auto min-w-0">
        <div className="relative min-w-0 flex-1 sm:flex-none" ref={portfolioDropdownRef}>
            <button
              onClick={() => setPortfolioDropdownOpen(!portfolioDropdownOpen)}
              className="w-full sm:w-auto flex items-center gap-2 px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors text-sm"
            >
              <Briefcase className="h-4 w-4 text-gray-400 flex-shrink-0" />
              <span className="text-gray-900 dark:text-white font-medium truncate min-w-0">
                {portfolios.find((p: any) => p.id === portfolioId)?.name || 'Select portfolio'}
              </span>
              <ChevronDown className={clsx("h-4 w-4 text-gray-400 transition-transform ml-auto sm:ml-0 flex-shrink-0", portfolioDropdownOpen && "rotate-180")} />
            </button>

            {portfolioDropdownOpen && (
              <div className="absolute top-full left-0 mt-1 w-72 max-w-[calc(100vw-1.5rem)] bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-50 overflow-hidden">
                {/* Search */}
                <div className="p-2 border-b border-gray-100 dark:border-gray-700">
                  <div className="relative">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                    <input
                      ref={portfolioSearchRef}
                      type="text"
                      value={portfolioSearch}
                      onChange={e => setPortfolioSearch(e.target.value)}
                      placeholder="Search portfolios..."
                      className="w-full pl-8 pr-3 py-1.5 text-sm border border-gray-200 dark:border-gray-600 rounded-md bg-gray-50 dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary-500"
                    />
                  </div>
                </div>
                {/* List */}
                <div className="max-h-64 overflow-y-auto">
                  {filteredPortfolios.length === 0 ? (
                    <div className="px-3 py-4 text-sm text-gray-500 dark:text-gray-400 text-center">No portfolios found</div>
                  ) : (
                    filteredPortfolios.map((p: any) => (
                      <button
                        key={p.id}
                        onClick={() => {
                          setSelectedPortfolioId(p.id)
                          setPortfolioDropdownOpen(false)
                          setPortfolioSearch('')
                        }}
                        className={clsx(
                          "w-full px-3 py-2 text-left text-sm flex items-center gap-2 transition-colors",
                          p.id === portfolioId
                            ? "bg-primary-50 dark:bg-primary-900/20 text-primary-700 dark:text-primary-300"
                            : "text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
                        )}
                      >
                        <Briefcase className={clsx("h-4 w-4 flex-shrink-0", p.id === portfolioId ? "text-primary-500" : "text-gray-400")} />
                        <div className="flex-1 min-w-0">
                          <div className="font-medium truncate">{p.name}</div>
                          {p.portfolio_id && (
                            <div className="text-xs text-gray-400 dark:text-gray-500 truncate">{p.portfolio_id}</div>
                          )}
                        </div>
                        {p.id === portfolioId && <Check className="h-4 w-4 text-primary-500 flex-shrink-0" />}
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
        </div>

        {/* Separator */}
        <div className="hidden sm:block h-5 w-px bg-gray-200 dark:bg-gray-700 mx-1" />

        {/* View toggle — Batches first because it's the default
            (reading surface), Trades second (operations surface). */}
        <div className="flex items-center bg-gray-100 dark:bg-gray-800 rounded-lg p-0.5 shrink-0">
          <button
            onClick={() => setView('batches')}
            className={clsx(
              'flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors',
              view === 'batches'
                ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300'
            )}
          >
            <Layers className="w-3.5 h-3.5" />
            Batches
          </button>
          <button
            onClick={() => setView('trades')}
            className={clsx(
              'flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors',
              view === 'trades'
                ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300'
            )}
          >
            <List className="w-3.5 h-3.5" />
            Trades
          </button>
        </div>
        </div>

        {/* Right side: shortcut to Outcomes — the natural next step
            after looking at committed trades. Reuses the existing
            `decision-engine-action` event the dashboard listens on
            for tab routing. For pilots, also fires the
            `pilot-tradebook:opened-outcomes` event so this button is
            an equivalent unlock path to the Get Started banner's
            "Open Outcomes" step. Without this, clicking View Outcomes
            opened the Outcomes tab but Outcomes was still 'preview'
            (since only the banner button marked the unlock), so the
            pilot saw the "Go to Trade Lab" teaser instead of the real
            page. */}
        <button
          onClick={() => {
            try {
              if (pilotMode.effectiveIsPilot) {
                window.dispatchEvent(new CustomEvent('pilot-tradebook:opened-outcomes'))
              }
              window.dispatchEvent(new CustomEvent('decision-engine-action', {
                detail: { id: 'outcomes', title: 'Outcomes', type: 'outcomes', data: null },
              }))
            } catch { /* ignore */ }
          }}
          /* Hidden on a phone while Trade Book basics is active: the batch
             page's own Open Outcomes button is the one way there, at the end
             of the steps. */
          className={clsx(
            "order-2 sm:order-4 ml-auto shrink-0 inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-900/20 hover:bg-teal-100 dark:hover:bg-teal-900/40 border border-teal-200 dark:border-teal-800/60 rounded-md transition-colors",
            showPilotBasics && 'max-md:hidden',
          )}
          data-slot="tradebook-header-outcomes"
          title="See how these decisions are performing"
        >
          {/* A quiet shortcut in the corner, not a call to action — it is the
              step after this page, not the reason you are on it. "View" is
              implied by a button. */}
          <Target className="w-3 h-3 shrink-0" />
          Outcomes
          <ArrowRight className="w-2.5 h-2.5 opacity-70 shrink-0" />
        </button>
      </div>

      {/* Pilot next-step nudge: shown once the pilot has completed the
          Trade Lab onboarding (executed a trade — `hasUnlockedTradeBook`)
          AND has trades visible here. Step 3 of THIS banner ("Open
          Outcomes") is what fires `outcomes_unlocked`, so we deliberately
          do NOT gate showing the banner on `hasUnlockedOutcomes` — the
          banner is the path that unlocks outcomes, not its consequence.
          Dismissible per-user. */}
      {showPilotBasics && (
        <PilotTradeBookGetStarted
          userId={user?.id}
          orgId={currentOrgId}
          onOpenOutcomes={navigateToOutcomes}
        />
      )}

      {/* Content.

          Both views are `h-full` and own their own scroll regions, so this
          wrapper must not scroll as well — a second scroller around one that
          already manages its height is what puts the end of a list out of
          reach on a phone, since the outer one runs out first. */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {isLoading ? (
          /* 48, not the 96 default: the page chrome above this has already
             painted, so this wait is one region resolving rather than a cold
             start handing over from the pre-JS splash. */
          <PageLoader loading size={48} className="bg-gray-50 dark:bg-gray-900" />
        ) : view === 'batches' ? (
          <BatchListView
            batches={batches}
            trades={trades}
            selectedBatchId={selectedBatchId}
            onSelectBatch={handleSelectBatch}
            onViewBatchTrades={handleViewBatchTrades}
            onAddComment={handleAddComment}
            guide={showPilotBasics ? { userId: user?.id, orgId: currentOrgId, navigateToOutcomes } : undefined}
          />
        ) : (
          <AcceptedTradesTable
            trades={trades}
            batches={batches}
            initialSearchQuery={pendingTradesSearch}
            holdingsSource={(portfolios.find((p: any) => p.id === portfolioId) as any)?.holdings_source}
            pairInfoByAsset={pairInfoByAsset}
            onUpdateExecutionStatus={handleUpdateExecutionStatus}
            onUpdateSizing={handleUpdateSizing}
            onRevert={handleRevert}
            onCreateCorrection={handleCreateCorrection}
            onAddComment={handleAddComment}
            onOpenBatch={(batchId) => {
              setSelectedBatchId(batchId)
              setPendingTradesSearch(null)
              setView('batches')
            }}
            canEdit={canEdit}
            canUpdateExecution={canUpdateExecution}
            canRevert={canRevert}
          />
        )}
      </div>
    </div>
  )
}
