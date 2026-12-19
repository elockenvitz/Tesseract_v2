import { useState, useRef, useEffect, useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'react-router-dom'
import {
  TrendingUp, TrendingDown, Search, Send, Loader2, ChevronDown,
  Lock, Users, FolderKanban, ArrowLeftRight, X, AlertCircle, History
} from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { INITIAL_STAGE } from '../../lib/ideas/stage-model'
import {
  isCommittedIdea,
  IDEA_EVIDENCE_SELECT,
  type IdeaLifecycleRow,
} from '../../lib/ideas/lifecycle'
import {
  isActiveIdeaWork,
  activeIdeaWork,
  ACTIVE_WORK_SELECT,
  type ActiveWorkRow,
} from '../../lib/ideas/active-work'
import { useActiveWorkContext } from '../../hooks/useActiveWorkContext'
import { useInvalidateAttention } from '../../hooks/useAttention'
import { useOrganization } from '../../contexts/OrganizationContext'
import { useAuth } from '../../hooks/useAuth'
import { emitAuditEvent } from '../../lib/audit'
import { clsx } from 'clsx'
import type { TradeAction } from '../../types/trading'
import { inferProvenance, type Provenance } from '../../lib/provenance'
import { ContextTagsInput, type ContextTag } from '../ui/ContextTagsInput'
import { AddMissingSecurity } from '../assets/AddMissingSecurity'
import { latestSnapshotRows } from '../../lib/holdings/latest-snapshot'
import { fetchLatestClosesForAssets } from '../../lib/market-data/latest-closes'
import { assetsOf, booksByPortfolio, currentValuation } from '../../lib/portfolio/book-marks'

// Shape of a row returned by the duplicate-idea queries below. Kept loose
// since we only project a handful of columns and don't need a full type.
interface ExistingIdeaRow extends IdeaLifecycleRow {
  id: string
  asset_id?: string
  action: string | null
  stage: string | null
  created_at: string
  portfolio_id: string | null
  pair_id?: string | null
  origin_metadata?: Record<string, any> | null
  users?: { id: string; email: string | null; first_name: string | null; last_name: string | null } | null
  /** Embedded by the detail-panel query, so the panel can name the book. */
  portfolios?: { id: string; name: string | null } | null
}

/**
 * Where this name is active, said precisely or not at all.
 *
 * The dropdown badge can only make the organization-level claim ("Active
 * idea") because no portfolio is known until a ticker is picked. By the time
 * this panel renders, the rows carry their `portfolios` embed, so the honest
 * and far more useful sentence is available: *which* book is working it.
 *
 * An idea with no `portfolio_id` is an organization-level idea, not an idea in
 * an unknown portfolio. Those fall back to the generic sentence rather than
 * guessing a book — naming the wrong portfolio is worse than naming none.
 */
function activeContextLabel(symbol: string, ideas: readonly ExistingIdeaRow[]): string {
  const names = Array.from(new Set(
    ideas.map(i => i.portfolios?.name).filter((n): n is string => !!n && n.trim() !== ''),
  ))
  const count = ideas.length
  const subject = count === 1 ? `${symbol} is active` : `${symbol} has ${count} active ideas`

  if (names.length === 0) return count === 1 ? `${symbol} already has an active idea` : subject
  if (names.length === 1) return `${subject} in ${names[0]}`
  if (names.length === 2) return `${subject} in ${names[0]} and ${names[1]}`
  return `${subject} in ${names[0]} and ${names.length - 1} other portfolios`
}

/**
 * Which of these assets currently have active idea work in this org.
 *
 * One fetcher for all three dropdowns (single name, pair long, pair short).
 * They were three byte-identical copies, each selecting `asset_id, status,
 * outcome` and testing liveness alone — so all three told the user "In
 * pipeline" about four untouched pilot seeds that graduation had retired from
 * the Ideas Pipeline. The columns and the question now both come from
 * `ideas/active-work`, which is the board's own definition.
 *
 * Returns a Set of asset ids so the badge lookup stays O(1) per rendered row.
 */
async function fetchActiveAssetIds(
  ids: string[],
  currentOrgId: string | null | undefined,
  hasGraduated: boolean,
): Promise<Set<string>> {
  if (ids.length === 0 || !currentOrgId) return new Set<string>()
  // Scoped by `organization_id` so the badge only reflects the CURRENT org's
  // pipeline, not another org the user happens to belong to.
  const { data, error } = await supabase
    .from('trade_queue_items')
    .select(ACTIVE_WORK_SELECT)
    .in('asset_id', ids)
    .eq('visibility_tier', 'active')
    .eq('organization_id', currentOrgId)
  if (error) throw error
  return new Set(
    activeIdeaWork(data as unknown as ActiveWorkRow[], { hasGraduated })
      .map(r => (r as { asset_id?: string | null }).asset_id)
      .filter((id): id is string => !!id),
  )
}

/**
 * How a closed idea ended, in two or three words.
 *
 * Says what happened rather than naming the status, because the reader is
 * deciding whether to write another idea and "Executed Sep 28" answers that
 * where "executed" alone does not.
 */
function historicalIdeaLabel(idea: ExistingIdeaRow): string {
  const when = idea.created_at
    ? new Date(idea.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    : ''
  const what = isCommittedIdea(idea) ? 'Executed' : 'Closed'
  return when ? `${what} · ${when}` : what
}

function formatCreatorName(idea: ExistingIdeaRow): string {
  // Pilot-seeded ideas are technically authored by the org admin (or
  // the seed user) but the UI should attribute them to "Pilot" so the
  // demo doesn't expose the seed user's display name. Mirrors the
  // same convention used in DecisionInbox / Trade Lab author labels.
  if ((idea.origin_metadata as any)?.pilot_seed === true) return 'Pilot'

  const user = idea.users
  if (!user) return 'Unknown'
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim()
  if (full) return full
  if (user.email) return user.email.split('@')[0]
  return 'Unknown'
}

// Open an existing pipeline idea: jump to the Idea Pipeline tab, then
// pop its detail modal once the tab has rendered. Mirrors the pattern
// used by LinkedObjectsPanel.
function openExistingIdea(tradeId: string) {
  try {
    window.dispatchEvent(new CustomEvent('openTradeQueue', { detail: { selectedTradeId: tradeId } }))
    requestAnimationFrame(() => {
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('openTradeIdeaModal', { detail: { tradeId } }))
      }, 50)
    })
  } catch { /* ignore */ }
}

// Render the inner content of an existing-idea row. Two-line layout:
//   row 1: action badge · stage · pair tag (left)        |  age (right)
//   row 2: creator name · portfolio name (truncated)
// Rationale is intentionally omitted — clicking the row opens the
// existing idea where the full thesis lives.
function renderExistingIdeaRow(
  idea: ExistingIdeaRow,
  portfolios: Array<{ id: string; name: string }> | undefined,
) {
  const portfolio = portfolios?.find(p => p.id === idea.portfolio_id)
  const created = new Date(idea.created_at)
  const daysAgo = Math.floor((Date.now() - created.getTime()) / 86_400_000)
  const ageLabel = daysAgo <= 0 ? 'today' : daysAgo === 1 ? '1d ago' : `${daysAgo}d ago`
  const stageLabel = (idea.stage || 'idea').replace(/_/g, ' ')
  const isLong = idea.action === 'buy' || idea.action === 'add'
  const creatorName = formatCreatorName(idea)
  return (
    <div className="flex flex-col gap-1 w-full min-w-0">
      <div className="flex items-center gap-1.5 w-full min-w-0">
        <span className={clsx(
          "px-1.5 py-0.5 rounded text-[10px] font-medium uppercase flex-shrink-0",
          isLong ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
        )}>
          {idea.action}
        </span>
        <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-100 text-gray-700 capitalize flex-shrink-0 dark:text-gray-300 dark:bg-gray-800">
          {stageLabel}
        </span>
        {idea.pair_id && (
          <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-100 text-purple-700 flex-shrink-0">
            pair
          </span>
        )}
        <span className="ml-auto text-[10px] text-gray-400 whitespace-nowrap flex-shrink-0 tabular-nums">
          {ageLabel}
        </span>
      </div>
      <div className="flex items-center gap-1.5 w-full min-w-0 text-[11px]">
        <span className="text-gray-700 font-medium truncate flex-shrink min-w-0 dark:text-gray-300">
          {creatorName}
        </span>
        {portfolio && (
          <>
            <span className="text-gray-300 flex-shrink-0">·</span>
            <span className="text-gray-500 truncate flex-1 min-w-0 dark:text-gray-400">
              {portfolio.name}
            </span>
          </>
        )}
      </div>
    </div>
  )
}

// Compact warning shown beneath each pair leg's chip stack when that
// leg's asset already has live ideas in the pipeline.
function PerLegDuplicateWarning({
  symbol,
  matches,
  portfolios,
}: {
  symbol: string
  matches: ExistingIdeaRow[]
  portfolios: Array<{ id: string; name: string }> | undefined
}) {
  return (
    <div className="mt-1 mb-2 p-2 bg-amber-50 border border-amber-200 rounded-md">
      <div className="flex items-center gap-1.5 mb-1.5">
        <AlertCircle className="h-3.5 w-3.5 text-amber-600" />
        <p className="text-[11px] font-medium text-amber-900">
          {symbol} already has {matches.length === 1 ? 'an idea' : `${matches.length} ideas`} in the pipeline
        </p>
      </div>
      <ul className="space-y-1">
        {matches.map(idea => (
          <li key={idea.id}>
            <button
              type="button"
              onClick={() => openExistingIdea(idea.id)}
              className="w-full flex items-center gap-2 px-2 py-1 bg-white border border-amber-200 rounded text-xs hover:border-amber-400 hover:bg-amber-50/60 transition-colors text-left dark:bg-gray-800"
            >
              {renderExistingIdeaRow(idea, portfolios)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

interface QuickTradeIdeaCaptureProps {
  onSuccess?: (tradeIdeaId?: string) => void
  onCancel?: () => void
  compact?: boolean
  autoFocus?: boolean
  // Provenance context (optional overrides for auto-detection)
  portfolioId?: string
  portfolioName?: string
  assetId?: string
  assetSymbol?: string
  assetName?: string
}


export function QuickTradeIdeaCapture({
  onSuccess,
  onCancel,
  compact = false,
  autoFocus = false,
  portfolioId: propPortfolioId,
  portfolioName: propPortfolioName,
  assetId: propAssetId,
  assetSymbol: propAssetSymbol,
  assetName: propAssetName,
}: QuickTradeIdeaCaptureProps) {
  const location = useLocation()
  const { user } = useAuth()
  const { currentOrgId } = useOrganization()
  /*
   * The same graduation answer the Ideas Pipeline uses.
   *
   * Part of every active-work query key below, because it changes what those
   * queries return — serving a pre-graduation cache entry afterwards would
   * put the retired tour back on the badges.
   */
  const { hasGraduated } = useActiveWorkContext()

  // Trade type: single or pair
  const [tradeType, setTradeType] = useState<'single' | 'pair'>('single')

  // Asset search - single trade or long leg for pairs
  const [assetSearch, setAssetSearch] = useState('')
  const [selectedAsset, setSelectedAsset] = useState<{ id: string; symbol: string; company_name: string } | null>(null)
  const [showAssetDropdown, setShowAssetDropdown] = useState(false)

  // Context tags (entity-based)
  const [contextTags, setContextTags] = useState<ContextTag[]>([])

  // Multiple assets for pairs - long side
  const [longAssets, setLongAssets] = useState<{ id: string; symbol: string; company_name: string }[]>([])
  const [longSearch, setLongSearch] = useState('')
  const [showLongDropdown, setShowLongDropdown] = useState(false)

  // Multiple assets for pairs - short side
  const [shortAssets, setShortAssets] = useState<{ id: string; symbol: string; company_name: string }[]>([])
  const [shortSearch, setShortSearch] = useState('')
  const [showShortDropdown, setShowShortDropdown] = useState(false)

  // Trade details
  const [action, setAction] = useState<TradeAction>('buy')
  const urgency = 'medium' as const
  const [rationale, setRationale] = useState('')

  // Portfolio - multiple selection or none
  const [selectedPortfolioIds, setSelectedPortfolioIds] = useState<string[]>([])
  const [showPortfolioMenu, setShowPortfolioMenu] = useState(false)

  // Visibility - simplified to private or portfolio
  const [visibility, setVisibility] = useState<'private' | 'portfolio'>('private')
  const [showVisibilityMenu, setShowVisibilityMenu] = useState(false)

  /*
   * Step 2 of the pilot capture tracker: the form is ready to send.
   *
   * It fired when a thesis AND a portfolio were both present, and the form
   * requires neither — Submit is enabled by an asset, or by both legs of a
   * pair, and nothing else. The thesis field is labelled optional in this
   * very form. So the step asked for one thing the form calls optional and a
   * second thing it never asks for, and a reader who followed the form
   * watched the step refuse to tick.
   *
   * The condition below is the submit button's own, so the tracker cannot
   * disagree with the control it is describing. A single-asset idea satisfies
   * it on the same action as step 1, which is the honest answer: once the
   * name is picked, the idea can be sent.
   *
   * Guarded by a ref so it fires once per form lifecycle. The event name is
   * unchanged — the listener, the flag and the storage key are all keyed on
   * it, and renaming it would silently reset progress for pilots mid-flow.
   */
  const step2FiredRef = useRef(false)
  useEffect(() => {
    if (step2FiredRef.current) return
    const ready = tradeType === 'pair'
      ? longAssets.length > 0 && shortAssets.length > 0
      : !!selectedAsset
    if (ready) {
      step2FiredRef.current = true
      try { window.dispatchEvent(new CustomEvent('pilot-capture:thesis-portfolio-set')) } catch { /* ignore */ }
    }
  }, [tradeType, selectedAsset, longAssets, shortAssets])

  // Error state for inline feedback
  const [submitError, setSubmitError] = useState<string | null>(null)

  const searchInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const queryClient = useQueryClient()
  const invalidateAttention = useInvalidateAttention()

  // Search assets - primary
  const { data: assets, isFetching: isSearchingAssets } = useQuery({
    queryKey: ['assets-search-quick', assetSearch],
    queryFn: async () => {
      if (!assetSearch || assetSearch.length < 1) return []
      const { data, error } = await supabase
        .from('assets')
        .select('id, symbol, company_name')
        .or(`symbol.ilike.%${assetSearch}%,company_name.ilike.%${assetSearch}%`)
        .limit(8)
      if (error) throw error
      return data
    },
    enabled: assetSearch.length >= 1,
  })

  // Which of the currently-visible dropdown assets already have an
  // active pipeline idea. Used to badge the row so the user can spot a
  // duplicate before selecting. Keyed off the sorted id list so we
  // don't refetch on re-renders that produce the same set.
  const visibleAssetIdsKey = useMemo(
    () => (assets ?? []).map(a => a.id).sort().join(','),
    [assets]
  )
  const { data: assetIdsInPipeline } = useQuery({
    // Graduation is part of the key for the same reason it is part of
    // `trade-queue-items`: it changes the answer, so it must refetch rather
    // than serve the pre-graduation entry.
    queryKey: ['quick-capture-active-asset-ids', 'single', visibleAssetIdsKey, currentOrgId, hasGraduated],
    queryFn: () => fetchActiveAssetIds((assets ?? []).map(a => a.id), currentOrgId, hasGraduated),
    enabled: (assets ?? []).length > 0 && !!currentOrgId,
    staleTime: 30_000,
  })

  // Keyboard navigation through the dropdown — highlight cycles with
  // ArrowUp/Down, Enter commits the highlighted row. Reset to 0
  // whenever the result set changes so a fresh search doesn't keep
  // pointing at a now-out-of-range index.
  const [highlightedAssetIndex, setHighlightedAssetIndex] = useState(0)
  useEffect(() => {
    setHighlightedAssetIndex(0)
  }, [visibleAssetIdsKey])

  // Search assets - long side for pairs
  const { data: longSearchResults } = useQuery({
    queryKey: ['assets-search-long', longSearch],
    queryFn: async () => {
      if (!longSearch || longSearch.length < 1) return []
      const { data, error } = await supabase
        .from('assets')
        .select('id, symbol, company_name')
        .or(`symbol.ilike.%${longSearch}%,company_name.ilike.%${longSearch}%`)
        .limit(8)
      if (error) throw error
      return data
    },
    enabled: longSearch.length >= 1,
  })

  // Search assets - short side for pairs
  const { data: shortSearchResults } = useQuery({
    queryKey: ['assets-search-short', shortSearch],
    queryFn: async () => {
      if (!shortSearch || shortSearch.length < 1) return []
      const { data, error } = await supabase
        .from('assets')
        .select('id, symbol, company_name')
        .or(`symbol.ilike.%${shortSearch}%,company_name.ilike.%${shortSearch}%`)
        .limit(8)
      if (error) throw error
      return data
    },
    enabled: shortSearch.length >= 1,
  })

  // Visible long/short dropdown rows. Filtering already-added chips out
  // of the result set is what the user actually sees, so we compute it
  // once and feed the same list to the keyboard nav + pipeline-status
  // query + render. Otherwise the highlight could land on a row the
  // user never sees.
  const visibleLongResults = useMemo(
    () => (longSearchResults ?? []).filter(a => !longAssets.find(la => la.id === a.id)),
    [longSearchResults, longAssets]
  )
  const visibleShortResults = useMemo(
    () => (shortSearchResults ?? []).filter(a => !shortAssets.find(sa => sa.id === a.id)),
    [shortSearchResults, shortAssets]
  )
  const visibleLongIdsKey = useMemo(
    () => visibleLongResults.map(a => a.id).sort().join(','),
    [visibleLongResults]
  )
  const visibleShortIdsKey = useMemo(
    () => visibleShortResults.map(a => a.id).sort().join(','),
    [visibleShortResults]
  )

  /*
   * Active-idea queries for the long/short dropdowns.
   *
   * Both delegate to `fetchActiveAssetIds`, the same fetcher the single-name
   * dropdown uses. These were three byte-identical copies of the query and
   * the filter, which is exactly how all three came to select too few columns
   * and ask too weak a question. One copy cannot drift from itself.
   */
  const { data: assetIdsInPipelineLong } = useQuery({
    queryKey: ['quick-capture-active-asset-ids', 'long', visibleLongIdsKey, currentOrgId, hasGraduated],
    queryFn: () => fetchActiveAssetIds(visibleLongResults.map(a => a.id), currentOrgId, hasGraduated),
    enabled: visibleLongResults.length > 0 && !!currentOrgId,
    staleTime: 30_000,
  })
  const { data: assetIdsInPipelineShort } = useQuery({
    queryKey: ['quick-capture-active-asset-ids', 'short', visibleShortIdsKey, currentOrgId, hasGraduated],
    queryFn: () => fetchActiveAssetIds(visibleShortResults.map(a => a.id), currentOrgId, hasGraduated),
    enabled: visibleShortResults.length > 0 && !!currentOrgId,
    staleTime: 30_000,
  })

  // Highlighted-row state for the long/short dropdowns. Same reset
  // pattern as the single-trade dropdown — when the visible set
  // changes, snap back to the top so the highlight can't point past
  // the end of the list.
  const [highlightedLongIndex, setHighlightedLongIndex] = useState(0)
  const [highlightedShortIndex, setHighlightedShortIndex] = useState(0)
  useEffect(() => { setHighlightedLongIndex(0) }, [visibleLongIdsKey])
  useEffect(() => { setHighlightedShortIndex(0) }, [visibleShortIdsKey])

  // Fetch portfolios
  const { data: portfolios } = useQuery({
    queryKey: ['portfolios-list-quick'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('portfolios')
        .select('id, name')
        .order('name')
      if (error) throw error
      return data
    },
  })

  // Get the current asset ID for context lookup (single trade mode)
  const currentAssetId = tradeType === 'single' ? selectedAsset?.id : null

  // Fetch which portfolios hold the selected asset (for dropdown badges)
  const { data: portfoliosHoldingAsset } = useQuery({
    queryKey: ['portfolios-holding-asset-quick', currentAssetId],
    queryFn: async () => {
      if (!currentAssetId) return []
      const { data, error } = await supabase
        .from('portfolio_holdings')
        .select('portfolio_id')
        .eq('asset_id', currentAssetId)
        .gt('shares', 0)

      if (error) throw error
      return data?.map(h => h.portfolio_id) || []
    },
    enabled: !!currentAssetId && tradeType === 'single',
  })

  // Fetch detailed holdings for selected portfolios (for context display)
  const { data: portfolioContextData } = useQuery({
    queryKey: ['portfolio-context-quick', selectedPortfolioIds, currentAssetId],
    queryFn: async () => {
      if (selectedPortfolioIds.length === 0 || !currentAssetId) return []

      /*
       * Every selected book, priced through the authority.
       *
       * This ran two queries and summed `shares * price` on the CARRYING
       * price for the denominator, then computed the asset's own market value
       * the same way. The weight shown in the capture panel therefore
       * disagreed with the Portfolio page and with the recommendation this
       * capture turns into.
       *
       * One query now -- the second was a subset of the first -- selecting
       * `asset_id` and the symbol, which the authority needs to resolve a mark.
       */
      const { data: allHoldingsRaw, error: allError } = await supabase
        .from('portfolio_holdings')
        .select('portfolio_id, asset_id, shares, price, cost, date, assets(id, symbol)')
        .in('portfolio_id', selectedPortfolioIds)

      if (allError) throw allError

      // portfolio_holdings is a series of dated snapshots; summing every row
      // multiplies the total by the number of dates. See latest-snapshot.ts.
      const allHoldings = latestSnapshotRows(allHoldingsRaw ?? [])

      const closes = await fetchLatestClosesForAssets(assetsOf(allHoldings)).catch(() => null)

      // One clock reading, shared across every selected book.
      const books = booksByPortfolio(allHoldings, { closes, now: Date.now() })

      // TODO: Add benchmark weight when benchmark_holdings table is available
      return selectedPortfolioIds.map(portfolioId => {
        const valuation = currentValuation(books, portfolioId, currentAssetId)
        const book = books.get(portfolioId)

        /*
         * `benchmarkWeight` is a BENCHMARK-RELATIVE figure and `activeWeight`
         * is the signed difference. Both are legitimately distinct from a
         * current-market weight and are left exactly as they were; neither is
         * affected by the basis correction.
         */
        const benchmarkWeight: number | null = null

        if (!valuation) {
          return {
            portfolioId,
            isOwned: false,
            shares: 0,
            marketValue: 0,
            portfolioWeight: 0,
            benchmarkWeight,
            activeWeight: null,
            totalPortfolioValue: book?.totalValue ?? 0,
          }
        }

        const portfolioWeight = valuation.weightPct
        return {
          portfolioId,
          isOwned: valuation.shares > 0,
          shares: valuation.shares,
          marketValue: valuation.marketValue,
          portfolioWeight,
          benchmarkWeight,
          activeWeight: benchmarkWeight !== null ? portfolioWeight - benchmarkWeight : null,
          totalPortfolioValue: valuation.portfolioTotalValue,
        }
      })
    },
    enabled: selectedPortfolioIds.length > 0 && !!currentAssetId && tradeType === 'single',
  })

  // Surface existing ideas for the same asset already in the pipeline so
  // the user can choose to work on the existing one instead of forking a
  // duplicate. Strictly scoped to the current org via the canonical
  // organization_id column on trade_queue_items (see migration
  // 20260603020000_trade_queue_items_organization_id.sql).
  const { data: assetIdeaHistory } = useQuery({
    queryKey: ['quick-capture-existing-ideas', currentAssetId, currentOrgId, hasGraduated],
    queryFn: async () => {
      if (!currentAssetId || !currentOrgId) return { live: [], historical: [] }
      /*
       * `outcome`, `revisit_at` and `deferred_until` were all missing here.
       *
       * The select listed `status, visibility_tier` and the filter called
       * `isLiveIdea`, which reads `outcome` FIRST and only falls back to
       * `status`. An unselected column arrives as `undefined`, so the
       * authoritative signal was silently skipped on every row and a parked
       * or concluded-by-outcome idea was reported as an open duplicate.
       *
       * `portfolios` is embedded so the panel can say which book the idea is
       * active in rather than asserting it generically.
       */
      const { data, error } = await supabase
        .from('trade_queue_items')
        .select(`
          id, action, stage, status, outcome, visibility_tier, created_at,
          revisit_at, deferred_until, portfolio_id, pair_id,
          origin_metadata, users:created_by(id, email, first_name, last_name),
          portfolios:portfolio_id(id, name),
          ${IDEA_EVIDENCE_SELECT}
        `)
        .eq('asset_id', currentAssetId)
        .eq('visibility_tier', 'active')
        .eq('organization_id', currentOrgId)
        .order('created_at', { ascending: false })
        .limit(10)
      if (error) throw error

      /*
       * Split, rather than warn about everything the table still holds.
       *
       * This asked only for `visibility_tier = 'active'`, which is not the
       * same question as "is anyone working on this". A trade executed the
       * previous day is still `active` — nothing deletes it, and nothing
       * should — so writing a fresh idea for the same name was met with
       * "AAPL is already in the pipeline" about a position the reader had
       * just put on themselves.
       *
       * The split is now `isActiveIdeaWork`, the Pipeline's own definition,
       * so this panel and the board cannot disagree about the same row.
       * Everything it rejects stays on screen as history: a retired seed or a
       * closed trade is the reason to write the next idea, not a duplicate.
       */
      const rows = (data ?? []) as unknown as ExistingIdeaRow[]
      const isActive = (r: ExistingIdeaRow) =>
        isActiveIdeaWork(r as unknown as ActiveWorkRow, { hasGraduated })
      return {
        live: rows.filter(isActive),
        historical: rows.filter(r => !isActive(r)),
      }
    },
    enabled: !!currentAssetId && !!currentOrgId && tradeType === 'single',
    staleTime: 30_000,
  })

  const existingIdeasForAsset = assetIdeaHistory?.live ?? []
  const historicalIdeasForAsset = assetIdeaHistory?.historical ?? []

  // Stable, sorted IDs for pair leg duplicate detection — used in
  // queryKeys so React Query memoizes correctly when the user reorders
  // the chip list. Sorting also makes the exact-match comparison
  // independent of insertion order.
  const longIdsKey = useMemo(
    () => longAssets.map(a => a.id).sort().join(','),
    [longAssets]
  )
  const shortIdsKey = useMemo(
    () => shortAssets.map(a => a.id).sort().join(','),
    [shortAssets]
  )

  // Pair-trade duplicate detection. Runs two queries:
  //   1) ideas for any of the proposed leg assets — used to surface
  //      per-leg warnings (e.g. "AAPL already has a buy idea active").
  //   2) ideas for any candidate pair_id touching our assets — used
  //      to find an EXACT pair match (same long set + same short set
  //      with no extra legs). Exact matches block submit.
  // Both queries are bundled into one useQuery so a single cache
  // invalidation refreshes both views.
  const { data: pairDuplicateData } = useQuery({
    queryKey: ['quick-capture-pair-duplicate-check', longIdsKey, shortIdsKey, currentOrgId, hasGraduated],
    queryFn: async (): Promise<{
      perAsset: Record<string, ExistingIdeaRow[]>
      exactMatches: Array<{ pair_id: string; legs: ExistingIdeaRow[] }>
    }> => {
      const allLegIds = [...longAssets.map(a => a.id), ...shortAssets.map(a => a.id)]
      if (allLegIds.length === 0 || !currentOrgId) return { perAsset: {}, exactMatches: [] }

      // Step 1: ideas for any of our leg assets, strictly scoped to the
      // current org via the canonical organization_id column.
      const { data: legIdeasRaw, error } = await supabase
        .from('trade_queue_items')
        .select(`
          id, asset_id, action, stage, status, outcome, visibility_tier, created_at,
          revisit_at, deferred_until, portfolio_id, pair_id, origin_metadata,
          users:created_by(id, email, first_name, last_name),
          ${IDEA_EVIDENCE_SELECT}
        `)
        .in('asset_id', allLegIds)
        .eq('visibility_tier', 'active')
        .eq('organization_id', currentOrgId)
        .order('created_at', { ascending: false })
      if (error) throw error

      /*
       * Same correction as the single path, and the same definition: a leg
       * that is not active work is history, not a duplicate.
       *
       * Applied before grouping so neither the per-leg warning nor the
       * exact-pair submit block can be triggered by finished work. This one
       * matters more than the badges — a wrong answer here does not just
       * mislabel a row, it refuses to let the user submit a legitimate pair
       * because a retired pilot seed occupies one of its legs.
       */
      const legIdeas = (legIdeasRaw ?? []).filter(
        r => isActiveIdeaWork(r as unknown as ActiveWorkRow, { hasGraduated }),
      )

      const perAsset: Record<string, ExistingIdeaRow[]> = {}
      ;(legIdeas ?? []).forEach((idea: any) => {
        const aid = idea.asset_id as string
        if (!perAsset[aid]) perAsset[aid] = []
        perAsset[aid].push(idea as ExistingIdeaRow)
      })

      // Step 2: pull all legs of any candidate pair_id and check
      // whether the FULL set of (long, short) legs matches our proposal.
      // We can't trust step 1's row set alone — a candidate pair may
      // have extra legs we didn't query for, which would falsely pass
      // a same-size comparison.
      const candidatePairIds = Array.from(
        new Set((legIdeas ?? []).map((i: any) => i.pair_id).filter(Boolean) as string[])
      )
      if (candidatePairIds.length === 0 || longAssets.length === 0 || shortAssets.length === 0) {
        return { perAsset, exactMatches: [] }
      }

      // Step 2 ALSO needs org-scoping — without it, a candidate
      // pair_id discovered in step 1 (now scoped) could pull legs from
      // OTHER orgs back in, falsely classifying the pair as an exact
      // match against a cross-org pair.
      const { data: allLegs, error: legsErr } = await supabase
        .from('trade_queue_items')
        .select(`
          id, pair_id, asset_id, action, status, outcome, visibility_tier, created_at,
          revisit_at, deferred_until, portfolio_id, stage, origin_metadata,
          users:created_by(id, email, first_name, last_name),
          ${IDEA_EVIDENCE_SELECT}
        `)
        .in('pair_id', candidatePairIds)
        .eq('visibility_tier', 'active')
        .eq('organization_id', currentOrgId)
      if (legsErr) throw legsErr

      const byPairId = new Map<string, ExistingIdeaRow[]>()
      ;(allLegs ?? []).forEach((leg: any) => {
        const pid = leg.pair_id as string | null
        if (!pid) return
        if (!byPairId.has(pid)) byPairId.set(pid, [])
        byPairId.get(pid)!.push(leg as ExistingIdeaRow)
      })

      /*
       * Which candidate pairs are still active work.
       *
       * Step 2 fetches every leg REGARDLESS of liveness on purpose: the
       * comparison below is a set-equality test, and dropping a terminal leg
       * would shrink a three-leg pair into a false match for a two-leg
       * proposal. So completeness first, liveness second.
       *
       * A pair counts as active when ANY leg does, which is the convention
       * `isRowParked` already uses for pair rows on the board — legs of one
       * pair move together, and a pair with one open leg is open work. This
       * query previously selected no liveness columns at all and filtered
       * nothing, so a fully executed pair still blocked submit.
       */
      const activePairIds = new Set(
        Array.from(byPairId.entries())
          .filter(([, legs]) => legs.some(
            l => isActiveIdeaWork(l as unknown as ActiveWorkRow, { hasGraduated }),
          ))
          .map(([pid]) => pid),
      )

      const proposedLongs = new Set(longAssets.map(a => a.id))
      const proposedShorts = new Set(shortAssets.map(a => a.id))
      const exactMatches: Array<{ pair_id: string; legs: ExistingIdeaRow[] }> = []

      for (const [pid, legs] of byPairId.entries()) {
        // A pair that is no longer active work is history, not a duplicate,
        // and must not block a resubmission of the same expression.
        if (!activePairIds.has(pid)) continue
        const existingLongs = new Set(
          legs.filter(l => l.action === 'buy' || l.action === 'add').map(l => l.asset_id as string)
        )
        const existingShorts = new Set(
          legs.filter(l => l.action === 'sell' || l.action === 'trim').map(l => l.asset_id as string)
        )
        const longsMatch =
          existingLongs.size === proposedLongs.size &&
          [...existingLongs].every(id => proposedLongs.has(id))
        const shortsMatch =
          existingShorts.size === proposedShorts.size &&
          [...existingShorts].every(id => proposedShorts.has(id))
        if (longsMatch && shortsMatch) {
          exactMatches.push({ pair_id: pid, legs })
        }
      }

      return { perAsset, exactMatches }
    },
    enabled: tradeType === 'pair' && (longAssets.length > 0 || shortAssets.length > 0),
    staleTime: 30_000,
  })

  const exactPairMatches = pairDuplicateData?.exactMatches ?? []
  const hasExactPairDuplicate = exactPairMatches.length > 0
  const perLegMatches = pairDuplicateData?.perAsset ?? {}

  useEffect(() => {
    if (autoFocus && searchInputRef.current) {
      searchInputRef.current.focus()
    }
  }, [autoFocus])

  // Auto-resize textarea
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
      textareaRef.current.style.height = Math.min(textareaRef.current.scrollHeight, 120) + 'px'
    }
  }, [rationale])

  // Auto-populate asset from props (if provided)
  useEffect(() => {
    if (propAssetId && propAssetSymbol && !selectedAsset) {
      setSelectedAsset({
        id: propAssetId,
        symbol: propAssetSymbol,
        company_name: propAssetName || '',
      })
    }
  }, [propAssetId, propAssetSymbol, propAssetName])

  // Compute provenance from current context
  const provenance = useMemo<Provenance>(() => {
    return inferProvenance({
      pathname: location.pathname,
      assetId: selectedAsset?.id || propAssetId,
      assetSymbol: selectedAsset?.symbol || propAssetSymbol,
      assetName: selectedAsset?.company_name || propAssetName,
      portfolioId: propPortfolioId,
      portfolioName: propPortfolioName,
    })
  }, [location.pathname, selectedAsset, propAssetId, propAssetSymbol, propAssetName, propPortfolioId, propPortfolioName])

  const createTradeIdea = useMutation({
    mutationFn: async () => {
      // Clear any previous error
      setSubmitError(null)

      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error('Not authenticated')

      if (tradeType === 'single' && !selectedAsset) {
        throw new Error('Missing required fields')
      }
      if (tradeType === 'pair' && (longAssets.length === 0 || shortAssets.length === 0)) {
        throw new Error('Need at least one long and one short asset for pairs trade')
      }

      // If no portfolios selected, create a single idea without portfolio
      // Generate a pair_id if this is a pairs trade
      const pairId = tradeType === 'pair' ? crypto.randomUUID() : null

      // Map visibility to database-compatible value
      const dbVisibility = visibility === 'portfolio' ? 'team' : visibility

      // Create ONE trade idea (portfolio_id = null, linked to labs via trade_lab_idea_links)
      const inserts: any[] = []

      if (tradeType === 'single' && selectedAsset) {
        // Single trade - one idea
        // Use first selected portfolio as primary portfolio_id (also linked to labs for multi-portfolio)
        inserts.push({
          created_by: user.id,
          portfolio_id: selectedPortfolioIds.length > 0 ? selectedPortfolioIds[0] : null,
          asset_id: selectedAsset.id,
          action,
          urgency,
          rationale: rationale.trim() || null,
          // `stage` is the four-stage enum; `status` is the separate legacy
          // `trade_queue_status`, where 'idea' remains valid. Same spelling,
          // different columns — which is why this one was missed.
          stage: INITIAL_STAGE,
          status: 'idea',
          pair_id: null,
          sharing_visibility: dbVisibility,
          // Provenance
          origin_type: provenance.origin_type,
          origin_entity_type: provenance.origin_entity_type,
          origin_entity_id: provenance.origin_entity_id,
          origin_route: provenance.origin_route,
          origin_metadata: provenance.origin_metadata,
          // Context tags
          context_tags: contextTags,
        })
      } else if (tradeType === 'pair') {
        // Pairs/basket trade - all longs
        // Use first selected portfolio as primary portfolio_id
        const primaryPortfolioId = selectedPortfolioIds.length > 0 ? selectedPortfolioIds[0] : null
        longAssets.forEach(asset => {
          inserts.push({
            created_by: user.id,
            portfolio_id: primaryPortfolioId,
            asset_id: asset.id,
            action: 'buy',
            urgency,
            rationale: rationale.trim() || null,
            stage: INITIAL_STAGE,
            status: 'idea',
            pair_id: pairId,
            sharing_visibility: dbVisibility,
            // Provenance
            origin_type: provenance.origin_type,
            origin_entity_type: provenance.origin_entity_type,
            origin_entity_id: provenance.origin_entity_id,
            origin_route: provenance.origin_route,
            origin_metadata: provenance.origin_metadata,
            // Context tags
            context_tags: contextTags,
          })
        })
        // Pairs/basket trade - all shorts
        shortAssets.forEach(asset => {
          inserts.push({
            created_by: user.id,
            portfolio_id: primaryPortfolioId,
            asset_id: asset.id,
            action: 'sell',
            urgency,
            rationale: rationale.trim() || null,
            stage: INITIAL_STAGE,
            status: 'idea',
            pair_id: pairId,
            sharing_visibility: dbVisibility,
            // Provenance
            origin_type: provenance.origin_type,
            origin_entity_type: provenance.origin_entity_type,
            origin_entity_id: provenance.origin_entity_id,
            origin_route: provenance.origin_route,
            origin_metadata: provenance.origin_metadata,
            // Context tags
            context_tags: contextTags,
          })
        })
      }

      const { data, error } = await supabase
        .from('trade_queue_items')
        .insert(inserts)
        .select()

      if (error) throw error

      // Auto-link to trade labs for ALL selected portfolios (create labs if needed)
      if (data && data.length > 0 && selectedPortfolioIds.length > 0) {
        // Find existing trade labs for selected portfolios
        const { data: existingLabs } = await supabase
          .from('trade_labs')
          .select('id, portfolio_id')
          .in('portfolio_id', selectedPortfolioIds)

        const existingLabPortfolioIds = new Set(existingLabs?.map(l => l.portfolio_id) || [])

        // Find portfolios that need a lab created
        const portfoliosNeedingLabs = selectedPortfolioIds.filter(id => !existingLabPortfolioIds.has(id))

        // Create labs for portfolios that don't have one
        let newLabs: { id: string; portfolio_id: string }[] = []
        if (portfoliosNeedingLabs.length > 0) {
          // Get portfolio names for lab naming
          const { data: portfolioData } = await supabase
            .from('portfolios')
            .select('id, name')
            .in('id', portfoliosNeedingLabs)

          const labInserts = portfolioData?.map(p => ({
            portfolio_id: p.id,
            name: `${p.name} Trade Lab`,
            settings: {},
            created_by: user.id,
          })) || []

          if (labInserts.length > 0) {
            const { data: createdLabs } = await supabase
              .from('trade_labs')
              .insert(labInserts)
              .select('id, portfolio_id')

            newLabs = createdLabs || []
          }
        }

        // Combine existing and new labs
        const allLabs = [...(existingLabs || []), ...newLabs]

        if (allLabs.length > 0) {
          // Link EACH trade idea to ALL labs
          const labLinks: { trade_queue_item_id: string; trade_lab_id: string; created_by: string }[] = []

          data.forEach((tradeIdea: any) => {
            allLabs.forEach(lab => {
              labLinks.push({
                trade_queue_item_id: tradeIdea.id,
                trade_lab_id: lab.id,
                created_by: user.id,
              })
            })
          })

          if (labLinks.length > 0) {
            await supabase
              .from('trade_lab_idea_links')
              .insert(labLinks)

            // Emit 'attach' audit events for each lab link
            for (const link of labLinks) {
              const lab = allLabs.find(l => l.id === link.trade_lab_id)
              const trade = data.find((t: any) => t.id === link.trade_queue_item_id)
              if (lab && trade) {
                await emitAuditEvent({
                  actor: { id: user.id, type: 'user' },
                  entity: {
                    type: 'trade_idea',
                    id: trade.id,
                    displayName: `${trade.action?.toUpperCase()} trade idea`,
                  },
                  action: { type: 'attach', category: 'relationship' },
                  state: {
                    from: null,
                    to: { trade_lab_id: lab.id },
                  },
                  metadata: {
                    ui_source: 'quick_capture',
                    trade_lab_id: lab.id,
                    portfolio_id: lab.portfolio_id,
                  },
                  orgId: user.id, // Using user.id as org_id for now
                })
              }
            }
          }
        }
      }

      // Emit 'create' audit events for each trade idea
      for (const trade of data) {
        // Get asset symbol for display
        let assetSymbol = 'Unknown'
        if (tradeType === 'single' && selectedAsset) {
          assetSymbol = selectedAsset.symbol
        } else if (tradeType === 'pair') {
          const longAsset = longAssets.find(a => a.id === trade.asset_id)
          const shortAsset = shortAssets.find(a => a.id === trade.asset_id)
          assetSymbol = longAsset?.symbol || shortAsset?.symbol || 'Unknown'
        }

        await emitAuditEvent({
          actor: { id: user.id, type: 'user' },
          entity: {
            type: 'trade_idea',
            id: trade.id,
            displayName: `${trade.action?.toUpperCase()} ${assetSymbol}`,
          },
          action: { type: 'create', category: 'lifecycle' },
          state: {
            from: null,
            to: {
              // Matches what was inserted above.
              stage: INITIAL_STAGE,
              action: trade.action,
              urgency: trade.urgency,
              visibility_tier: 'active',
            },
          },
          changedFields: ['stage', 'action', 'urgency', 'asset_id'],
          metadata: {
            ui_source: 'quick_capture',
            asset_id: trade.asset_id,
            asset_symbol: assetSymbol,
            trade_type: tradeType,
            pair_id: trade.pair_id,
          },
          orgId: user.id, // Using user.id as org_id for now
          assetSymbol,
        })
      }

      return data
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['trade-queue-items'] })
      queryClient.invalidateQueries({ queryKey: ['trade-ideas-feed'] })
      queryClient.invalidateQueries({ queryKey: ['quick-thoughts'] })
      queryClient.invalidateQueries({ queryKey: ['trade-lab-inclusion-counts'] })
      queryClient.invalidateQueries({ queryKey: ['simulations'] })
      // Also invalidate attention queries so the Attention Dashboard updates immediately
      invalidateAttention()
      // Reset form
      setTradeType('single')
      setAssetSearch('')
      setSelectedAsset(null)
      setLongAssets([])
      setLongSearch('')
      setShortAssets([])
      setShortSearch('')
      setAction('buy')
      setRationale('')
      setContextTags([])
      setSelectedPortfolioIds([])
      setVisibility('private')
      setSubmitError(null)
      // Pass the first trade idea ID to the callback
      const firstTradeId = data?.[0]?.id
      onSuccess?.(firstTradeId)
      /*
       * Announce the new idea so the pilot mission can adopt it.
       *
       * An event rather than a prop: this component is mounted several levels
       * inside the capture sidebar, and threading a pilot concern up through
       * hosts that have nothing to do with pilots would put onboarding in
       * four files instead of one. Nothing here knows what a pilot is — the
       * listener decides whether it cares, and ignores this entirely for a
       * user who is not one.
       */
      if (firstTradeId) {
        try {
          window.dispatchEvent(new CustomEvent('pilot-mission:trade-idea-created', {
            detail: { tradeIdeaId: firstTradeId },
          }))
        } catch { /* a telemetry-shaped signal must never break a save */ }
      }
    },
    onError: (error: Error) => {
      // Log error for debugging (dev only)
      if (import.meta.env.DEV) {
        console.error('Trade idea submission failed:', error)
      }

      // Show user-friendly error message
      if (error.message.includes('permission') || error.message.includes('RLS') || error.message.includes('policy')) {
        setSubmitError("Couldn't save trade idea due to permissions. Please try again or contact admin.")
      } else if (error.message.includes('Not authenticated')) {
        setSubmitError("You must be logged in to save a trade idea.")
      } else {
        setSubmitError("Failed to save trade idea. Please try again.")
      }
    },
  })

  const handleSubmit = () => {
    /*
     * The in-flight guard lives here, not on the button.
     *
     * The submit button was disabled while pending; the ⌘/Ctrl-Enter path
     * called straight through to `mutate()` with no such check. Two quick
     * presses created two trade ideas — and for a pilot, the second one is a
     * second candidate for the tutorial idea their whole mission is about.
     * Both paths come through here, so the guard belongs here and the button's
     * `disabled` becomes the visual half of one rule rather than the only
     * enforcement of it.
     */
    if (createTradeIdea.isPending) return
    if (tradeType === 'single' && !selectedAsset) return
    if (tradeType === 'pair' && (longAssets.length === 0 || shortAssets.length === 0)) return
    // Block exact-pair duplicates — user must remove a leg or open the
    // existing pair instead. Per-asset duplicates are non-blocking.
    if (tradeType === 'pair' && hasExactPairDuplicate) return
    createTradeIdea.mutate()
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      handleSubmit()
    }
    if (e.key === 'Escape') {
      onCancel?.()
    }
  }

  // Search-input-specific handler. When the dropdown is open we hijack
  // ArrowUp/Down/Enter/Escape to drive the highlighted row instead of
  // falling through to the form-wide handler — Esc here only closes
  // the dropdown rather than aborting the whole capture, and Enter
  // commits the highlighted ticker rather than waiting on Cmd+Enter.
  const handleAssetSearchKeyDown = (e: React.KeyboardEvent) => {
    const list = assets ?? []
    if (showAssetDropdown && list.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setHighlightedAssetIndex(i => (i + 1) % list.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setHighlightedAssetIndex(i => (i - 1 + list.length) % list.length)
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        const idx = Math.min(highlightedAssetIndex, list.length - 1)
        const target = list[idx]
        if (target) selectAsset(target)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setShowAssetDropdown(false)
        return
      }
    }
    handleKeyDown(e)
  }

  // Same dropdown-nav behavior for the pair long/short search inputs.
  // Enter adds the highlighted ticker to that side's chip list (rather
  // than committing the form), Esc closes the dropdown without
  // aborting.
  const handleLongSearchKeyDown = (e: React.KeyboardEvent) => {
    if (showLongDropdown && visibleLongResults.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setHighlightedLongIndex(i => (i + 1) % visibleLongResults.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setHighlightedLongIndex(i => (i - 1 + visibleLongResults.length) % visibleLongResults.length)
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        const idx = Math.min(highlightedLongIndex, visibleLongResults.length - 1)
        const target = visibleLongResults[idx]
        if (target) addLongAsset(target)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setShowLongDropdown(false)
        return
      }
    }
    handleKeyDown(e)
  }
  const handleShortSearchKeyDown = (e: React.KeyboardEvent) => {
    if (showShortDropdown && visibleShortResults.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setHighlightedShortIndex(i => (i + 1) % visibleShortResults.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setHighlightedShortIndex(i => (i - 1 + visibleShortResults.length) % visibleShortResults.length)
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        const idx = Math.min(highlightedShortIndex, visibleShortResults.length - 1)
        const target = visibleShortResults[idx]
        if (target) addShortAsset(target)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setShowShortDropdown(false)
        return
      }
    }
    handleKeyDown(e)
  }

  const selectAsset = (asset: { id: string; symbol: string; company_name: string }) => {
    setSelectedAsset(asset)
    setAssetSearch('')
    setShowAssetDropdown(false)
    // Tick step 1 of the pilot Quick Capture banner — picking a
    // ticker is the first concrete move on the form.
    try { window.dispatchEvent(new CustomEvent('pilot-capture:ticker-picked')) } catch { /* ignore */ }
  }

  const addLongAsset = (asset: { id: string; symbol: string; company_name: string }) => {
    if (!longAssets.find(a => a.id === asset.id)) {
      setLongAssets([...longAssets, asset])
    }
    setLongSearch('')
    setShowLongDropdown(false)
  }

  const removeLongAsset = (assetId: string) => {
    setLongAssets(longAssets.filter(a => a.id !== assetId))
  }

  const addShortAsset = (asset: { id: string; symbol: string; company_name: string }) => {
    if (!shortAssets.find(a => a.id === asset.id)) {
      setShortAssets([...shortAssets, asset])
    }
    setShortSearch('')
    setShowShortDropdown(false)
  }

  const removeShortAsset = (assetId: string) => {
    setShortAssets(shortAssets.filter(a => a.id !== assetId))
  }

  const getVisibilityLabel = () => {
    if (visibility === 'private') return 'Private'
    if (visibility === 'portfolio') return 'Portfolio'
    return 'Select'
  }

  const getVisibilityIcon = () => {
    if (visibility === 'private') return <Lock className="h-3.5 w-3.5" />
    if (visibility === 'portfolio') return <Users className="h-3.5 w-3.5 text-blue-500" />
    return <Lock className="h-3.5 w-3.5" />
  }

  const handleVisibilitySelect = (type: 'private' | 'portfolio') => {
    setVisibility(type)
    setShowVisibilityMenu(false)
  }

  return (
    <>
    <div className={clsx(
      "bg-white rounded-lg border border-gray-200 shadow-sm dark:border-gray-700 dark:bg-gray-800",
      compact ? "p-3" : "p-4"
    )}>
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-green-600" />
          <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Trade Idea</span>
        </div>

        {/* Trade type toggle */}
        <div className="flex items-center bg-gray-100 rounded-lg p-0.5 dark:bg-gray-800">
          <button
            type="button"
            onClick={() => {
              setTradeType('single')
              // When switching to single mode, prefill from first long asset
              if (longAssets.length > 0 && !selectedAsset) {
                setSelectedAsset(longAssets[0])
              }
              setLongAssets([])
              setShortAssets([])
              setLongSearch('')
              setShortSearch('')
            }}
            className={clsx(
              "px-2.5 py-1 text-xs font-medium rounded-md transition-all",
              tradeType === 'single'
                ? "bg-white text-gray-900 shadow-sm dark:text-white dark:bg-gray-800"
                : "text-gray-500 hover:text-gray-700 dark:hover:text-gray-200 dark:text-gray-400"
            )}
          >
            Single
          </button>
          <button
            type="button"
            onClick={() => {
              setTradeType('pair')
              // When switching to pair mode, prefill long leg from current single asset
              if (selectedAsset && longAssets.length === 0) {
                setLongAssets([selectedAsset])
              }
              setSelectedAsset(null)
              setAssetSearch('')
            }}
            className={clsx(
              "px-2.5 py-1 text-xs font-medium rounded-md transition-all flex items-center gap-1",
              tradeType === 'pair'
                ? "bg-white text-gray-900 shadow-sm dark:text-white dark:bg-gray-800"
                : "text-gray-500 hover:text-gray-700 dark:hover:text-gray-200 dark:text-gray-400"
            )}
          >
            <ArrowLeftRight className="h-3 w-3" />
            Pair
          </button>
        </div>
      </div>

      {/* Context Tags (optional, entity-based).

          A quiet row rather than a block. Collapsed it is one 26px button, so
          the margin around it was most of what it cost near the top of the
          form — and it is the optional thing above two required ones. */}
      <div className="mb-1.5 -ml-2">
        <ContextTagsInput
          value={contextTags}
          onChange={setContextTags}
          placeholder="Link to assets, themes, portfolios..."
          compact={compact}
        />
      </div>

      {/* Asset Search - Single Trade */}
      {tradeType === 'single' && (
        <>
          <div className="relative mb-3">
            {selectedAsset ? (
              <div className="flex items-center justify-between p-2 border border-gray-200 rounded-lg bg-gray-50 dark:border-gray-700 dark:bg-gray-900">
                <div>
                  <span className="font-semibold text-gray-900 dark:text-white">{selectedAsset.symbol}</span>
                  <span className="text-sm text-gray-500 ml-2 dark:text-gray-400">{selectedAsset.company_name}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedAsset(null)
                    setShowAssetDropdown(true)
                  }}
                  className="text-xs text-primary-600 hover:text-primary-700"
                >
                  Change
                </button>
              </div>
            ) : (
              <>
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  placeholder="Search asset..."
                  value={assetSearch}
                  onChange={(e) => {
                    setAssetSearch(e.target.value)
                    setShowAssetDropdown(true)
                  }}
                  onFocus={() => setShowAssetDropdown(true)}
                  onKeyDown={handleAssetSearchKeyDown}
                  className="w-full pl-10 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent dark:border-gray-700"
                />
                {/*
                  * The dropdown opens on ANY typed query, not only on a
                  * non-empty result.
                  *
                  * It used to be `assets.length > 0`, so a ticker Tesseract
                  * does not hold rendered nothing at all -- which is what
                  * stopped a real user raising an idea on ANT. An empty
                  * result is now a surface that says so and offers the way
                  * forward; `AddMissingSecurity` decides whether there is one.
                  */}
                {showAssetDropdown && assetSearch.trim().length > 0 && (
                  <div className="absolute z-20 w-full mt-1 bg-white border border-gray-200 rounded-lg shadow-lg max-h-64 overflow-y-auto dark:border-gray-700 dark:bg-gray-800">
                    {(assets ?? []).map((asset, idx) => {
                      const hasActiveIdea = assetIdsInPipeline?.has(asset.id) ?? false
                      const isHighlighted = idx === highlightedAssetIndex
                      return (
                        <button
                          key={asset.id}
                          type="button"
                          onClick={() => selectAsset(asset)}
                          onMouseEnter={() => setHighlightedAssetIndex(idx)}
                          className={clsx(
                            "w-full text-left px-3 py-2 flex items-center justify-between gap-2",
                            isHighlighted ? "bg-primary-50" : "hover:bg-gray-50"
                          )}
                        >
                          <span className="min-w-0 truncate">
                            <span className="font-medium text-gray-900 dark:text-white">{asset.symbol}</span>
                            <span className="text-sm text-gray-500 ml-2 dark:text-gray-400">{asset.company_name}</span>
                          </span>
                          {/*
                            * "Active idea", not "In pipeline".
                            *
                            * Before a ticker is selected there is no portfolio
                            * to speak of — the portfolio selector renders
                            * further down this form and starts empty. So the
                            * only true statement available here is the
                            * organization-level one: someone is working this
                            * name. "In pipeline" invited the reader to ask
                            * *whose* pipeline, which this cannot answer, and
                            * the detail panel says once a ticker is chosen.
                            */}
                          {hasActiveIdea && (
                            <span
                              className="flex-shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200"
                              title="Someone in your organization is already working an idea on this ticker"
                            >
                              Active idea
                            </span>
                          )}
                        </button>
                      )
                    })}
                    <AddMissingSecurity
                      query={assetSearch}
                      localCount={assets?.length ?? 0}
                      isSearching={isSearchingAssets}
                      onRegistered={(subject, companyName) => {
                        /* Straight into the existing selection path, so the
                           rest of the form -- rationale, direction, tags,
                           portfolio -- is untouched. */
                        selectAsset({
                          id: subject.assetId,
                          symbol: subject.symbol,
                          company_name: companyName,
                        })
                      }}
                    />
                  </div>
                )}
              </>
            )}
          </div>

          {/* Duplicate idea warning — show when the selected asset already
              has live ideas in the pipeline. Informational only (does not
              block submission); encourages the user to click through to
              the existing idea instead of forking a parallel thread. */}
          {selectedAsset && existingIdeasForAsset && existingIdeasForAsset.length > 0 && (
            <div className="mb-3 p-2.5 bg-amber-50 border border-amber-200 rounded-lg">
              <div className="flex items-start gap-2 mb-2">
                <AlertCircle className="h-4 w-4 text-amber-600 mt-0.5 flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  {/*
                    * Names the book rather than asserting "in the pipeline".
                    * The rows are already loaded with their portfolio, so the
                    * reader gets the fact they actually need to decide whether
                    * this is a duplicate — see `activeContextLabel`.
                    */}
                  <p className="text-xs font-medium text-amber-900">
                    {activeContextLabel(selectedAsset.symbol, existingIdeasForAsset)}
                  </p>
                  <p className="text-[11px] text-amber-700 mt-0.5">
                    Consider working on the existing idea instead of creating a duplicate.
                  </p>
                </div>
              </div>
              <ul className="space-y-1">
                {existingIdeasForAsset.map(idea => (
                  <li key={idea.id}>
                    <button
                      type="button"
                      onClick={() => openExistingIdea(idea.id)}
                      className="w-full flex items-center gap-2 px-2 py-1.5 bg-white border border-amber-200 rounded text-xs hover:border-amber-400 hover:bg-amber-50/60 transition-colors text-left dark:bg-gray-800"
                    >
                      {renderExistingIdeaRow(idea, portfolios)}
                    </button>
                  </li>
                ))}
              </ul>
              <p className="text-[10px] text-amber-700 mt-1.5 italic">
                Click an idea above to open it.
              </p>
            </div>
          )}

          {/* Prior activity — context, not a warning.
              Shown only when nothing live exists, so the reader is never
              given two panels about the same ticker. Grey rather than amber:
              this is the history that justifies writing the next idea, and
              nothing here should read as an objection to writing it. */}
          {selectedAsset && existingIdeasForAsset.length === 0 && historicalIdeasForAsset.length > 0 && (
            <div className="mb-3 p-2.5 bg-gray-50 border border-gray-200 rounded-lg dark:bg-gray-800/60 dark:border-gray-700">
              <div className="flex items-start gap-2 mb-2">
                <History className="h-4 w-4 text-gray-400 mt-0.5 flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-gray-700 dark:text-gray-200">
                    Prior {selectedAsset.symbol} activity
                  </p>
                  <p className="text-[11px] text-gray-500 mt-0.5 dark:text-gray-400">
                    {historicalIdeasForAsset.length === 1 ? 'One closed idea' : `${historicalIdeasForAsset.length} closed ideas`}. Nothing is open — carry on.
                  </p>
                </div>
              </div>
              <ul className="space-y-1">
                {historicalIdeasForAsset.slice(0, 3).map(idea => (
                  <li key={idea.id}>
                    <button
                      type="button"
                      onClick={() => openExistingIdea(idea.id)}
                      className="w-full flex items-center justify-between gap-2 px-2 py-1.5 bg-white border border-gray-200 rounded text-xs hover:border-gray-400 transition-colors text-left dark:bg-gray-900 dark:border-gray-700"
                    >
                      <span className="min-w-0 truncate">{renderExistingIdeaRow(idea, portfolios)}</span>
                      <span className="shrink-0 text-[10px] text-gray-400">
                        {historicalIdeaLabel(idea)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Action buttons - only for single trades */}
          <div className="flex gap-2 mb-3">
            {(['buy', 'sell'] as const).map((a) => (
              <button
                key={a}
                onClick={() => setAction(a)}
                className={clsx(
                  "flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium border transition-all capitalize",
                  action === a
                    ? a === 'buy'
                      ? "border-green-500 bg-green-50 text-green-700"
                      : "border-red-500 bg-red-50 text-red-700"
                    : "border-gray-200 text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:border-gray-700 dark:text-gray-400"
                )}
              >
                {a === 'buy' ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}
                {a}
              </button>
            ))}
          </div>
        </>
      )}

      {/* Asset Search - Pairs/Basket Trade */}
      {tradeType === 'pair' && (
        <div className="space-y-3 mb-3">
          {/* Long side */}
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-xs font-medium text-green-600 bg-green-50 px-2 py-0.5 rounded">Long</span>
              {longAssets.length > 0 && (
                <span className="text-xs text-gray-400">{longAssets.length} selected</span>
              )}
            </div>
            {/* Selected long assets */}
            {longAssets.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mb-2">
                {longAssets.map(asset => (
                  <span
                    key={asset.id}
                    className="inline-flex items-center gap-1 px-2 py-1 bg-green-50 border border-green-200 rounded-md text-xs"
                  >
                    <span className="font-medium text-green-700">{asset.symbol}</span>
                    <button
                      type="button"
                      onClick={() => removeLongAsset(asset.id)}
                      className="text-green-400 hover:text-green-600"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            {/* Per-leg duplicate warnings — long side */}
            {longAssets.map(asset => {
              const matches = perLegMatches[asset.id]
              if (!matches || matches.length === 0) return null
              return (
                <PerLegDuplicateWarning
                  key={`long-warn-${asset.id}`}
                  symbol={asset.symbol}
                  matches={matches}
                  portfolios={portfolios}
                />
              )
            })}
            {/* Long search */}
            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
              <input
                type="text"
                placeholder="Add long position..."
                value={longSearch}
                onChange={(e) => {
                  setLongSearch(e.target.value)
                  setShowLongDropdown(true)
                }}
                onFocus={() => setShowLongDropdown(true)}
                onKeyDown={handleLongSearchKeyDown}
                className="w-full pl-10 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-transparent dark:border-gray-700"
              />
              {showLongDropdown && visibleLongResults.length > 0 && (
                <div className="absolute z-20 w-full mt-1 bg-white border border-gray-200 rounded-lg shadow-lg max-h-48 overflow-y-auto dark:border-gray-700 dark:bg-gray-800">
                  {visibleLongResults.map((asset, idx) => {
                    const hasActiveIdea = assetIdsInPipelineLong?.has(asset.id) ?? false
                    const isHighlighted = idx === highlightedLongIndex
                    return (
                      <button
                        key={asset.id}
                        type="button"
                        onClick={() => addLongAsset(asset)}
                        onMouseEnter={() => setHighlightedLongIndex(idx)}
                        className={clsx(
                          "w-full text-left px-3 py-2 flex items-center justify-between gap-2",
                          isHighlighted ? "bg-green-50" : "hover:bg-gray-50"
                        )}
                      >
                        <span className="min-w-0 truncate">
                          <span className="font-medium text-gray-900 dark:text-white">{asset.symbol}</span>
                          <span className="text-sm text-gray-500 ml-2 dark:text-gray-400">{asset.company_name}</span>
                        </span>
                        {/* Same organization-level statement as the single-name
                          * dropdown above; see the note there. */}
                        {hasActiveIdea && (
                          <span
                            className="flex-shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200"
                            title="Someone in your organization is already working an idea on this ticker"
                          >
                            Active idea
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Short side */}
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-xs font-medium text-red-600 bg-red-50 px-2 py-0.5 rounded">Short</span>
              {shortAssets.length > 0 && (
                <span className="text-xs text-gray-400">{shortAssets.length} selected</span>
              )}
            </div>
            {/* Selected short assets */}
            {shortAssets.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mb-2">
                {shortAssets.map(asset => (
                  <span
                    key={asset.id}
                    className="inline-flex items-center gap-1 px-2 py-1 bg-red-50 border border-red-200 rounded-md text-xs"
                  >
                    <span className="font-medium text-red-700">{asset.symbol}</span>
                    <button
                      type="button"
                      onClick={() => removeShortAsset(asset.id)}
                      className="text-red-400 hover:text-red-600"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            {/* Per-leg duplicate warnings — short side */}
            {shortAssets.map(asset => {
              const matches = perLegMatches[asset.id]
              if (!matches || matches.length === 0) return null
              return (
                <PerLegDuplicateWarning
                  key={`short-warn-${asset.id}`}
                  symbol={asset.symbol}
                  matches={matches}
                  portfolios={portfolios}
                />
              )
            })}
            {/* Short search */}
            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
              <input
                type="text"
                placeholder="Add short position..."
                value={shortSearch}
                onChange={(e) => {
                  setShortSearch(e.target.value)
                  setShowShortDropdown(true)
                }}
                onFocus={() => setShowShortDropdown(true)}
                onKeyDown={handleShortSearchKeyDown}
                className="w-full pl-10 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-transparent dark:border-gray-700"
              />
              {showShortDropdown && visibleShortResults.length > 0 && (
                <div className="absolute z-20 w-full mt-1 bg-white border border-gray-200 rounded-lg shadow-lg max-h-48 overflow-y-auto dark:border-gray-700 dark:bg-gray-800">
                  {visibleShortResults.map((asset, idx) => {
                    const hasActiveIdea = assetIdsInPipelineShort?.has(asset.id) ?? false
                    const isHighlighted = idx === highlightedShortIndex
                    return (
                      <button
                        key={asset.id}
                        type="button"
                        onClick={() => addShortAsset(asset)}
                        onMouseEnter={() => setHighlightedShortIndex(idx)}
                        className={clsx(
                          "w-full text-left px-3 py-2 flex items-center justify-between gap-2",
                          isHighlighted ? "bg-red-50" : "hover:bg-gray-50"
                        )}
                      >
                        <span className="min-w-0 truncate">
                          <span className="font-medium text-gray-900 dark:text-white">{asset.symbol}</span>
                          <span className="text-sm text-gray-500 ml-2 dark:text-gray-400">{asset.company_name}</span>
                        </span>
                        {/* Same organization-level statement as the single-name
                          * dropdown above; see the note there. */}
                        {hasActiveIdea && (
                          <span
                            className="flex-shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200"
                            title="Someone in your organization is already working an idea on this ticker"
                          >
                            Active idea
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Exact-pair duplicate warning — same long set, same short set
          already exists in the pipeline. Disables submit so the user has
          to remove a leg or open the existing pair. */}
      {tradeType === 'pair' && hasExactPairDuplicate && (
        <div className="mb-3 p-2.5 bg-red-50 border border-red-300 rounded-lg">
          <div className="flex items-start gap-2 mb-2">
            <AlertCircle className="h-4 w-4 text-red-600 mt-0.5 flex-shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-xs font-semibold text-red-900">
                This exact pair is already in the pipeline
              </p>
              <p className="text-[11px] text-red-700 mt-0.5">
                A pair trade with these same legs already exists. Open it instead of creating a duplicate.
              </p>
            </div>
          </div>
          <ul className="space-y-1">
            {exactPairMatches.map(match => {
              const firstLeg = match.legs[0]
              if (!firstLeg) return null
              const longLegs = match.legs.filter(l => l.action === 'buy' || l.action === 'add')
              const shortLegs = match.legs.filter(l => l.action === 'sell' || l.action === 'trim')
              const created = new Date(firstLeg.created_at)
              const daysAgo = Math.floor((Date.now() - created.getTime()) / 86_400_000)
              const ageLabel = daysAgo <= 0 ? 'today' : daysAgo === 1 ? '1d ago' : `${daysAgo}d ago`
              const stageLabel = (firstLeg.stage || 'idea').replace(/_/g, ' ')
              return (
                <li key={match.pair_id}>
                  <button
                    type="button"
                    onClick={() => openExistingIdea(firstLeg.id)}
                    className="w-full flex items-center gap-2 px-2 py-1.5 bg-white border border-red-200 rounded text-xs hover:border-red-400 hover:bg-red-50/60 transition-colors text-left dark:bg-gray-800"
                  >
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-100 text-purple-700 flex-shrink-0">
                      pair
                    </span>
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-100 text-gray-700 capitalize flex-shrink-0 dark:text-gray-300 dark:bg-gray-800">
                      {stageLabel}
                    </span>
                    <span className="text-gray-700 truncate flex-1 min-w-0 dark:text-gray-300">
                      {longLegs.length} long / {shortLegs.length} short
                    </span>
                    <span className="text-gray-400 whitespace-nowrap flex-shrink-0">
                      {ageLabel}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {/* Rationale (Why Now) — 300 char limit matches the trade idea
          detail modal so long-form thoughts go in the thesis field instead */}
      <textarea
        ref={textareaRef}
        value={rationale}
        onChange={(e) => setRationale(e.target.value.slice(0, 300))}
        onKeyDown={handleKeyDown}
        placeholder="Why now? What's the catalyst or risk? (optional)"
        maxLength={300}
        className="w-full resize-none border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent text-gray-900 placeholder-gray-400 caret-gray-900 min-h-[60px] dark:border-gray-700 dark:text-white"
        rows={2}
      />
      <div className="mt-1 mb-3 text-[10px] text-gray-400 tabular-nums text-right">
        {rationale.length}/300
      </div>

      {/* Portfolio selector — drops UP so it doesn't push the submit
          row off-screen, and confirms via a sticky Done button rather
          than requiring the user to click away. */}
      {portfolios && portfolios.length > 0 && (
        <div className="relative mb-3">
          <button
            type="button"
            onClick={() => setShowPortfolioMenu(!showPortfolioMenu)}
            className={clsx(
              "w-full flex items-center justify-between px-3 py-2 text-sm border rounded-lg transition-colors",
              showPortfolioMenu
                ? "border-primary-300 bg-primary-50/40 ring-2 ring-primary-100"
                : "border-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 dark:border-gray-700"
            )}
          >
            <div className="flex items-center gap-2">
              <FolderKanban className="h-3.5 w-3.5 text-gray-400" />
              <span className="text-gray-700 dark:text-gray-300">
                {selectedPortfolioIds.length === 0
                  ? 'No specific portfolio'
                  : selectedPortfolioIds.length === 1
                    ? portfolios.find(p => p.id === selectedPortfolioIds[0])?.name
                    : `${selectedPortfolioIds.length} portfolios`}
              </span>
            </div>
            <ChevronDown className={clsx("h-4 w-4 text-gray-400 transition-transform", showPortfolioMenu && "rotate-180")} />
          </button>

          {showPortfolioMenu && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setShowPortfolioMenu(false)} />
              <div className="absolute z-20 w-full bottom-full mb-1.5 bg-white border border-gray-200 rounded-lg shadow-xl overflow-hidden flex flex-col dark:border-gray-700 dark:bg-gray-800">
                {/* Scrollable options */}
                <div className="max-h-56 overflow-y-auto py-1">
                  {/* No portfolio option */}
                  <button
                    type="button"
                    onClick={() => setSelectedPortfolioIds([])}
                    className={clsx(
                      "w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-gray-50 text-sm dark:hover:bg-gray-800",
                      selectedPortfolioIds.length === 0 && "bg-primary-50"
                    )}
                  >
                    <div className={clsx(
                      "h-4 w-4 rounded border flex items-center justify-center flex-shrink-0",
                      selectedPortfolioIds.length === 0 ? "bg-primary-500 border-primary-500" : "border-gray-300 dark:border-gray-600"
                    )}>
                      {selectedPortfolioIds.length === 0 && <span className="text-white text-xs leading-none">✓</span>}
                    </div>
                    <span className="text-gray-600 dark:text-gray-400">No specific portfolio</span>
                  </button>

                  <div className="border-t border-gray-100 my-1 dark:border-gray-800" />

                  {/* Portfolio options */}
                  {portfolios.map(p => {
                    const isSelected = selectedPortfolioIds.includes(p.id)
                    const holdsAsset = portfoliosHoldingAsset?.includes(p.id)
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          if (isSelected) {
                            setSelectedPortfolioIds(selectedPortfolioIds.filter(id => id !== p.id))
                          } else {
                            setSelectedPortfolioIds([...selectedPortfolioIds, p.id])
                          }
                        }}
                        className={clsx(
                          "w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-gray-50 text-sm dark:hover:bg-gray-800",
                          isSelected && "bg-primary-50"
                        )}
                      >
                        <div className={clsx(
                          "h-4 w-4 rounded border flex items-center justify-center flex-shrink-0",
                          isSelected ? "bg-primary-500 border-primary-500" : "border-gray-300 dark:border-gray-600"
                        )}>
                          {isSelected && <span className="text-white text-xs leading-none">✓</span>}
                        </div>
                        <span className="text-gray-700 flex-1 truncate dark:text-gray-300">{p.name}</span>
                        {holdsAsset && (
                          <span className="text-[10px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded flex-shrink-0">
                            Held
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>

                {/* Sticky footer: selection count + Done */}
                <div className="flex items-center justify-between gap-2 px-2.5 py-2 border-t border-gray-100 bg-gray-50 dark:border-gray-800 dark:bg-gray-900">
                  <span className="text-[11px] text-gray-500 dark:text-gray-400">
                    {selectedPortfolioIds.length === 0
                      ? 'No portfolio'
                      : selectedPortfolioIds.length === 1
                        ? '1 portfolio selected'
                        : `${selectedPortfolioIds.length} portfolios selected`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowPortfolioMenu(false)}
                    className="px-3 py-1 bg-primary-600 text-white text-xs font-medium rounded-md hover:bg-primary-700 transition-colors"
                  >
                    Done
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Footer with visibility and submit */}
      <div className="pt-3 border-t border-gray-100 dark:border-gray-800">
        <div className="flex items-center justify-between">
          {/* Visibility selector */}
          <div className="relative">
          <button
            onClick={() => setShowVisibilityMenu(!showVisibilityMenu)}
            className="flex items-center gap-1.5 text-xs text-gray-600 hover:text-gray-800 px-2.5 py-1.5 rounded-md border border-gray-200 hover:border-gray-300 hover:bg-gray-50 transition-colors dark:hover:bg-gray-800 dark:border-gray-700 dark:text-gray-400"
          >
            {getVisibilityIcon()}
            <span>{getVisibilityLabel()}</span>
            <ChevronDown className="h-3 w-3" />
          </button>

          {showVisibilityMenu && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setShowVisibilityMenu(false)} />
              <div className="absolute bottom-full left-0 mb-1 bg-white border border-gray-200 rounded-lg shadow-lg py-1 w-max max-w-[280px] z-20 dark:border-gray-700 dark:bg-gray-800">
                <button
                  onClick={() => handleVisibilitySelect('private')}
                  className={clsx(
                    "w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-gray-50 dark:hover:bg-gray-800",
                    visibility === 'private' && "bg-gray-50 dark:bg-gray-900"
                  )}
                >
                  <Lock className="h-4 w-4 text-gray-500 dark:text-gray-400" />
                  <div className="flex-1">
                    <div className="text-sm font-medium text-gray-900 dark:text-white">Private</div>
                    <div className="text-xs text-gray-500 dark:text-gray-400">Only visible to you</div>
                  </div>
                </button>
                <button
                  onClick={() => handleVisibilitySelect('portfolio')}
                  className={clsx(
                    "w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-gray-50 dark:hover:bg-gray-800",
                    visibility === 'portfolio' && "bg-gray-50 dark:bg-gray-900"
                  )}
                >
                  <Users className="h-4 w-4 text-blue-500" />
                  <div className="flex-1">
                    <div className="text-sm font-medium text-gray-900 dark:text-white">Portfolio</div>
                    <div className="text-xs text-gray-500 whitespace-nowrap dark:text-gray-400">Portfolio members can see</div>
                  </div>
                </button>
              </div>
            </>
          )}
        </div>

          {/* Actions */}
          <div className="flex items-center gap-2">
            {onCancel && (
              <button
                onClick={onCancel}
                className="px-3 py-1.5 text-xs font-medium text-gray-600 hover:text-gray-800 rounded-md border border-gray-200 hover:border-gray-300 hover:bg-gray-50 transition-colors dark:hover:bg-gray-800 dark:border-gray-700 dark:text-gray-400"
              >
                Cancel
              </button>
            )}
            <button
              onClick={handleSubmit}
              disabled={
                (tradeType === 'single' && !selectedAsset) ||
                (tradeType === 'pair' && (longAssets.length === 0 || shortAssets.length === 0)) ||
                (tradeType === 'pair' && hasExactPairDuplicate) ||
                createTradeIdea.isPending
              }
              className={clsx(
                "flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap",
                ((tradeType === 'single' && selectedAsset) || (tradeType === 'pair' && longAssets.length > 0 && shortAssets.length > 0 && !hasExactPairDuplicate))
                  ? "bg-green-600 text-white hover:bg-green-700 shadow-sm"
                  : "bg-gray-100 text-gray-400 cursor-not-allowed dark:bg-gray-800"
              )}
            >
              {createTradeIdea.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              <span>Add</span>
            </button>
          </div>
        </div>

        {/* Error message */}
        {submitError && (
          <div className="mt-2 p-2 bg-red-50 border border-red-200 rounded-md">
            <p className="text-xs text-red-600">{submitError}</p>
          </div>
        )}

        {/* Visibility consequence + submission outcome */}
        <div className="flex items-center justify-between mt-2 text-[10px] text-gray-400">
          <span>
            {visibility === 'private' ? 'Only you' : 'Visible to portfolio members'}
          </span>
          <span>
            Adds to Idea Pipeline
          </span>
        </div>

      </div>
    </div>

    {/* Portfolio Context - show weight info for selected asset in each portfolio */}
    {tradeType === 'single' && selectedAsset && selectedPortfolioIds.length > 0 && portfolioContextData && portfolioContextData.length > 0 && (
      <div className="mt-3 p-3 bg-gray-50 rounded-lg border border-gray-200 dark:border-gray-700 dark:bg-gray-900">
        <div className="text-xs font-medium text-gray-600 mb-2 dark:text-gray-400">Portfolio Context</div>
        <div className="space-y-2">
          {portfolioContextData.map(context => {
            const portfolio = portfolios?.find(p => p.id === context.portfolioId)
            if (!portfolio) return null

            return (
              <div
                key={context.portfolioId}
                className="p-2 rounded-md bg-white border border-gray-200 dark:border-gray-700 dark:bg-gray-800"
              >
                {/* Portfolio name and held badge */}
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-gray-800 dark:text-gray-100">{portfolio.name}</span>
                  <span className={clsx(
                    "text-[10px] px-1.5 py-0.5 rounded",
                    context.isOwned
                      ? "bg-blue-100 text-blue-700"
                      : "bg-gray-100 text-gray-500 dark:text-gray-400 dark:bg-gray-800"
                  )}>
                    {context.isOwned ? 'Held' : 'Not Held'}
                  </span>
                </div>

                {/* Weight info */}
                <div className="flex items-center gap-4 text-xs">
                  <div>
                    <div className="text-gray-400 text-[10px]">Portfolio</div>
                    <div className="font-medium text-gray-700 dark:text-gray-300">{context.portfolioWeight.toFixed(2)}%</div>
                  </div>
                  {context.benchmarkWeight !== null && (
                    <>
                      <div>
                        <div className="text-gray-400 text-[10px]">Benchmark</div>
                        <div className="font-medium text-gray-700 dark:text-gray-300">{context.benchmarkWeight.toFixed(2)}%</div>
                      </div>
                      <div>
                        <div className="text-gray-400 text-[10px]">Active</div>
                        <div className={clsx(
                          "font-medium",
                          context.activeWeight !== null && context.activeWeight > 0
                            ? "text-green-600"
                            : context.activeWeight !== null && context.activeWeight < 0
                              ? "text-red-600"
                              : "text-gray-700 dark:text-gray-300"
                        )}>
                          {context.activeWeight !== null
                            ? `${context.activeWeight >= 0 ? '+' : ''}${context.activeWeight.toFixed(2)}%`
                            : '—'}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    )}
    </>
  )
}
