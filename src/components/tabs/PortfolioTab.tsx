import React, { useState, useEffect, useMemo, useRef } from 'react'
import { useMutation, useQueryClient, useQuery } from '@tanstack/react-query'
import { BarChart3, TrendingUp, Briefcase, Users, RefreshCw, Globe, BookOpen, BookText, Settings, ChevronDown } from 'lucide-react'
import { Card } from '../ui/Card'
import { Badge } from '../ui/Badge'
import { clsx } from 'clsx'
import { useIsMobile } from '../../hooks/useMediaQuery'
import { supabase } from '../../lib/supabase'
import { AddTeamMemberModal } from '../portfolios/AddTeamMemberModal'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { TabStateManager } from '../../lib/tabStateManager'
import { useOrganization } from '../../contexts/OrganizationContext'
import { currentHoldings } from '../../lib/portfolio/currentHoldings'
import {
  bookFor,
  bookReliability,
  fetchBookMarks,
  marksAssetsOf,
  positionsByAsset,
} from '../../lib/portfolio/book-marks'
import { fetchAssetOverlays, applyAssetOverlay } from '../../lib/research/asset-overlay'
import { logOrgActivity } from '../../lib/org-activity-log'
import { getUserDisplayName } from '../portfolio/tabs/portfolio-tab-types'
import type { PortfolioTabType } from '../portfolio/tabs/portfolio-tab-types'

// Tab components
import { OverviewTab } from '../portfolio/tabs/OverviewTab'
import { PositionsTab } from '../portfolio/tabs/PositionsTab'
import { PerformanceTab } from '../portfolio/tabs/PerformanceTab'
import { PortfolioLogTab } from '../portfolio/tabs/PortfolioLogTab'
import { TeamTab } from '../portfolio/tabs/TeamTab'
import { ProcessesTab } from '../portfolio/tabs/ProcessesTab'
import { InvestableUniverseSection } from '../portfolio/InvestableUniverseSection'
import { TradeJournalTab } from '../portfolio/tabs/TradeJournalTab'
import { HoldingsUploadPanel } from '../portfolio/HoldingsUploadPanel'
import { PortfolioHoldingsSourceSetting } from '../portfolio/PortfolioHoldingsSourceSetting'
import { usePendingRationaleCount } from '../../hooks/useTradeJournal'
import { OptionPicker } from '../ui/OptionPicker'

interface PortfolioTabProps {
  portfolio: any
  onNavigate?: (tab: { id: string; title: string; type: string; data?: any }) => void
}

// Map old tab names to new ones for migration
const MIGRATE_TAB: Record<string, PortfolioTabType> = {
  holdings: 'positions',
  notes: 'log',
  research: 'log',
  projects: 'processes',
  workflows: 'processes',
}

const TABS: { key: PortfolioTabType; label: string; icon: React.ElementType; badgeKey?: string }[] = [
  { key: 'overview', label: 'Overview', icon: Briefcase },
  { key: 'positions', label: 'Positions', icon: TrendingUp, badgeKey: 'holdings' },
  { key: 'performance', label: 'Performance', icon: BarChart3 },
  { key: 'log', label: 'Portfolio Log', icon: BookOpen },
  { key: 'journal', label: 'Trade Journal', icon: BookText, badgeKey: 'pendingRationale' },
  { key: 'team', label: 'Team', icon: Users, badgeKey: 'team' },
  { key: 'processes', label: 'Process', icon: RefreshCw },
  { key: 'universe', label: 'Universe', icon: Globe },
  { key: 'settings', label: 'Settings', icon: Settings },
]

export function PortfolioTab({ portfolio, onNavigate }: PortfolioTabProps) {
  // The mandate paragraph is hidden behind the name on a phone; on desktop it
  // has always been visible and stays that way.
  const isMobileViewport = useIsMobile()
  const [showDescription, setShowDescription] = useState(false)
  const [activeTab, setActiveTab] = useState<PortfolioTabType>(() => {
    if (portfolio.initialTab) return portfolio.initialTab
    const savedState = TabStateManager.loadTabState(portfolio.id)
    const raw = savedState?.activeTab || 'overview'
    return MIGRATE_TAB[raw] || raw
  })
  const [hasLocalChanges, setHasLocalChanges] = useState(false)
  const [showAddTeamMemberModal, setShowAddTeamMemberModal] = useState(false)
  const [editingTeamMember, setEditingTeamMember] = useState<any | null>(null)
  const [isTabStateInitialized, setIsTabStateInitialized] = useState(false)
  const [deleteConfirm, setDeleteConfirm] = useState<{
    isOpen: boolean
    teamMemberId: string | null
    userName: string
    role: string
  }>({ isOpen: false, teamMemberId: null, userName: '', role: '' })
  const [sortColumn, setSortColumn] = useState<string>('symbol')
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc')
  const queryClient = useQueryClient()
  const { currentOrgId } = useOrganization()

  // Trade Journal pending rationale count
  const { data: pendingRationaleCount } = usePendingRationaleCount(portfolio.id)

  // Update local state when switching to a different portfolio
  useEffect(() => {
    if (portfolio.id) {
      const savedState = TabStateManager.loadTabState(portfolio.id)
      if (savedState?.activeTab) {
        const raw = savedState.activeTab
        setActiveTab(MIGRATE_TAB[raw] || raw)
      } else {
        setActiveTab('overview')
      }
      setHasLocalChanges(false)
    }
  }, [portfolio.id])

  // Navigate to a specific tab when requested externally
  useEffect(() => {
    if (portfolio.initialTab) {
      setActiveTab(portfolio.initialTab)
    }
  }, [portfolio._navTs])

  useEffect(() => { setIsTabStateInitialized(true) }, [])

  // Save tab state whenever it changes
  useEffect(() => {
    if (isTabStateInitialized && portfolio.id) {
      TabStateManager.saveTabState(portfolio.id, { activeTab })
    }
  }, [portfolio.id, activeTab, isTabStateInitialized])

  // ── Queries ──────────────────────────────────────────────

  const { data: notes } = useQuery({
    queryKey: ['portfolio-notes', portfolio.id],
    enabled: !!portfolio.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('portfolio_notes')
        .select('*, author:users!portfolio_notes_updated_by_fkey(id, email, first_name, last_name)')
        .eq('portfolio_id', portfolio.id)
        .neq('is_deleted', true)
        .order('updated_at', { ascending: false })
      if (error) throw error
      return data || []
    },
  })

  // Keyed on the organisation as well as the portfolio: the holdings themselves
  // are the same rows either way, but the asset objects hanging off them now
  // carry this organisation's research and workflow overlay, and switching org
  // must refetch rather than reuse the previous tenant's.
  const { data: holdings } = useQuery({
    queryKey: ['portfolio-holdings', portfolio.id, currentOrgId],
    enabled: !!portfolio.id,
    queryFn: async () => {
      // Global reference columns only. thesis / where_different /
      // risks_to_thesis / priority / process_stage / workflow_id are revoked
      // from `authenticated` at the column level, so requesting them through
      // the embed fails the entire holdings query, not just those fields.
      const { data, error } = await supabase
        .from('portfolio_holdings')
        .select(`
          *,
          assets(
            id, symbol, company_name, sector, industry,
            created_at, updated_at, created_by,
            price_targets(type, price, timeframe, reasoning)
          )
        `)
        .eq('portfolio_id', portfolio.id)
        .order('date', { ascending: false, nullsFirst: false })
      if (error) throw error

      // `portfolio_holdings` is a dated snapshot table — UNIQUE is
      // (portfolio_id, asset_id, date), so a portfolio that has been uploaded
      // more than once carries one row per asset *per upload*. The current
      // position is the newest row for each asset; the older ones are history.
      // Summing the raw result counted every past snapshot as a live position,
      // which showed a portfolio uploaded twice at double its real NAV.
      //
      // This was an inline Map keeping the first row per asset — correct, and
      // a fourth hand-rolled copy of the rule. `currentHoldings` IS that
      // reduction, it has its own suite, and the Dashboard surfaces already
      // call it. Scope is 'asset' because the query above is
      // `.eq('portfolio_id', ...)`: every row belongs to one book.
      const rows = currentHoldings(data ?? [], 'asset') as any[]

      // Re-attach the proprietary half from the org-scoped models, so the
      // children keep reading `h.assets?.process_stage`, `?.priority`,
      // `?.thesis` and `?.where_different` exactly as before — PositionsTab and
      // OverviewTab render all four. Dropping them from the embed without this
      // would silently blank the position detail rows rather than fail loudly.
      const overlays = await fetchAssetOverlays(
        rows.map(r => r.asset_id),
        currentOrgId,
        rows.flatMap(r => (r.assets?.price_targets ?? []).map((t: any) => ({
          asset_id: r.asset_id, type: t.type, price: t.price,
        }))),
      )
      for (const row of rows) {
        if (row.assets) row.assets = applyAssetOverlay(row.assets, overlays.get(row.asset_id))
      }
      return rows
    },
  })

  /*
   * The stored closes for this book, fetched once here rather than in each of
   * the three tabs below.
   *
   * Overview, Positions and Performance each computed their own market value
   * as `shares * parseFloat(h.price)` -- the CARRYING price -- over a
   * `totalValue` that was carrying as well. Internally consistent, so nothing
   * on a tab contradicted anything else ON that tab, which is why it went
   * unnoticed; and on a different basis from every other surface in the
   * product, so this page disagreed with Explore, the Portfolio lens, the
   * asset workspace and ACT AI.
   *
   * A failed close read degrades to the stored mark rather than blanking the
   * page: `markFor` falls back and reports the origin, so the figure stays
   * truthful about what it is.
   */
  /*
   * `fetchBookMarks`, not `fetchLatestClosesForAssets`.
   *
   * This read asked only for closes, so this page never consulted the
   * corporate-action registry at all. `holdings.ts` then saw `undefined` for
   * `unappliedEvents` and read it as "no verified event stands in the way",
   * which left the safeguard inert on the one surface that shows a book its
   * positions.
   *
   * `fetchBookMarks` asks for both on ONE clock reading and reports whether
   * the registry answered. That flag is the difference between "nothing is
   * outstanding" and "nothing is known", and the two must not render alike.
   */
  const { data: marks } = useQuery({
    queryKey: ['portfolio-holdings-marks', portfolio.id, (holdings ?? []).length],
    enabled: !!holdings?.length,
    queryFn: () => fetchBookMarks(marksAssetsOf(holdings)).catch(() => null),
  })

  /*
   * ONE canonical book for the whole page. `buildBook` is the pricing
   * authority, and every figure the three tabs show is read off its
   * `Position` records rather than recomputed.
   *
   * One clock reading for the book, so two tabs cannot value it at two
   * different instants.
   */
  const book = useMemo(() => {
    if (!holdings?.length) return null
    /*
     * `marks.now` rather than a fresh `Date.now()`: the marks were read at
     * one instant and the book must be valued at that same instant, or a
     * price age is measured against a clock the mark never saw.
     */
    return bookFor(portfolio.id, holdings, {
      closes: marks?.closes ?? null,
      unappliedEvents: marks?.unappliedEvents ?? null,
      now: marks?.now ?? Date.now(),
    })
  }, [holdings, marks, portfolio.id])

  /*
   * How much the figures on this page can be trusted, derived ONCE and handed
   * to every tab.
   *
   * Derived here rather than per tab so the overview and the positions tab
   * cannot disagree. A corporate-action warning that shows on one tab and not
   * another is worse than none, because the reader learns that the absence of
   * a warning means nothing.
   */
  const reliability = useMemo(
    () => bookReliability(book, { registryOk: marks?.registryOk === true }),
    [book, marks],
  )

  const bookPositions = useMemo(() => positionsByAsset(book), [book])

  const {
    data: teamWithUsers,
    isLoading: teamLoading,
    refetch: refetchTeamWithUsers,
    error: teamError,
  } = useQuery({
    queryKey: ['portfolio-team-with-users', portfolio.id],
    enabled: !!portfolio.id,
    refetchOnMount: 'always',
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('portfolio_team')
        .select(`
          id, portfolio_id, user_id, role, focus, created_at,
          user:users!inner (id, email, first_name, last_name)
        `)
        .eq('portfolio_id', portfolio.id)
        .order('created_at', { ascending: true })
      if (error) throw error
      return (data || []).filter(r => r.user !== null)
    },
  })

  const { data: universeAssets } = useQuery({
    queryKey: ['portfolio-universe-assets', portfolio.id],
    enabled: !!portfolio.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('portfolio_universe_assets')
        .select(`
          id, asset_id, notes, added_at,
          asset:assets!inner (id, symbol, company_name, sector, industry)
        `)
        .eq('portfolio_id', portfolio.id)
        .order('added_at', { ascending: false })
      if (error) throw error
      return data || []
    },
  })

  const { data: universeFilters } = useQuery({
    queryKey: ['portfolio-universe-filters', portfolio.id],
    enabled: !!portfolio.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('portfolio_universe_filters')
        .select('*')
        .eq('portfolio_id', portfolio.id)
        .order('created_at', { ascending: false })
      if (error) throw error
      return data || []
    },
  })

  const { data: allAssets } = useQuery({
    queryKey: ['all-assets-for-universe'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('assets')
        .select('id, symbol, company_name, sector, industry, country, exchange, market_cap')
        .order('symbol')
      if (error) throw error
      return data || []
    },
  })

  // ── Derived data ─────────────────────────────────────────

  const filteredUniverseAssets = useMemo(() => {
    if (!allAssets || !universeFilters || universeFilters.length === 0) return []
    return allAssets.filter(asset =>
      universeFilters.every((filter: any) => {
        const { filter_type, filter_operator, filter_value } = filter
        switch (filter_type) {
          case 'sector': return filter_operator === 'include' ? asset.sector === filter_value : asset.sector !== filter_value
          case 'industry': return filter_operator === 'include' ? asset.industry === filter_value : asset.industry !== filter_value
          case 'country': return filter_operator === 'include' ? asset.country === filter_value : asset.country !== filter_value
          case 'exchange': return filter_operator === 'include' ? asset.exchange === filter_value : asset.exchange !== filter_value
          case 'market_cap': {
            if (!asset.market_cap) return false
            const mcM = Number(asset.market_cap) / 1000000
            if (filter_operator === 'gt') return mcM > parseFloat(filter_value.replace(/[>M]/g, ''))
            if (filter_operator === 'lt') return mcM < parseFloat(filter_value.replace(/[<M]/g, ''))
            if (filter_operator === 'between') {
              const [minS, maxS] = filter_value.split('-')
              return mcM >= parseFloat(minS.replace('M', '')) && mcM <= parseFloat(maxS.replace('M', ''))
            }
            return true
          }
          default: return true
        }
      })
    )
  }, [allAssets, universeFilters])

  const combinedUniverseAssets = useMemo(() => {
    const manualIds = new Set(universeAssets?.map(ua => ua.asset_id) || [])
    const filtered = filteredUniverseAssets.filter(a => !manualIds.has(a.id))
    return { manual: universeAssets || [], filtered, total: (universeAssets?.length || 0) + filtered.length }
  }, [universeAssets, filteredUniverseAssets])

  const teamMembersByRole = useMemo(() => {
    if (!teamWithUsers) return {}
    const grouped: Record<string, any[]> = {}
    for (const row of teamWithUsers as any[]) {
      const role = row.role as string
      if (!grouped[role]) grouped[role] = []
      const existing = grouped[role].findIndex(m => m.user.id === row.user.id)
      if (existing !== -1) {
        grouped[role][existing].teamRecordIds.push(row.id)
      } else {
        grouped[role].push({
          id: row.id,
          teamRecordIds: [row.id],
          user: row.user,
          focus: row.focus ? (row.focus as string).split(', ').filter(Boolean) : [],
          created_at: row.created_at,
        })
      }
    }
    return grouped
  }, [teamWithUsers])

  const sortedHoldings = useMemo(() => {
    if (!holdings) return []
    return [...holdings].sort((a, b) => {
      let aValue: any, bValue: any
      switch (sortColumn) {
        case 'symbol': aValue = a.assets?.symbol || ''; bValue = b.assets?.symbol || ''; break
        case 'company': aValue = a.assets?.company_name || ''; bValue = b.assets?.company_name || ''; break
        case 'sector': aValue = a.assets?.sector || ''; bValue = b.assets?.sector || ''; break
        case 'shares': aValue = parseFloat(a.shares) || 0; bValue = parseFloat(b.shares) || 0; break
        case 'avgCost': aValue = parseFloat(a.cost) || 0; bValue = parseFloat(b.cost) || 0; break
        case 'weight': {
          aValue = (parseFloat(a.shares) || 0) * (parseFloat(a.price) || 0)
          bValue = (parseFloat(b.shares) || 0) * (parseFloat(b.price) || 0)
          break
        }
        case 'updated': {
          aValue = a.assets?.updated_at ? new Date(a.assets.updated_at).getTime() : 0
          bValue = b.assets?.updated_at ? new Date(b.assets.updated_at).getTime() : 0
          break
        }
        case 'gainLoss': {
          const aS = parseFloat(a.shares) || 0, aP = parseFloat(a.price) || 0, aC = parseFloat(a.cost) || 0
          const bS = parseFloat(b.shares) || 0, bP = parseFloat(b.price) || 0, bC = parseFloat(b.cost) || 0
          aValue = (aS * aP) - (aS * aC); bValue = (bS * bP) - (bS * bC); break
        }
        case 'returnPercent': {
          const aS = parseFloat(a.shares) || 0, aP = parseFloat(a.price) || 0, aC = parseFloat(a.cost) || 0
          const bS = parseFloat(b.shares) || 0, bP = parseFloat(b.price) || 0, bC = parseFloat(b.cost) || 0
          const aCB = aS * aC, bCB = bS * bC
          aValue = aCB > 0 ? ((aS * aP - aCB) / aCB) * 100 : 0
          bValue = bCB > 0 ? ((bS * bP - bCB) / bCB) * 100 : 0
          break
        }
        default: return 0
      }
      if (typeof aValue === 'string' && typeof bValue === 'string') {
        const c = aValue.localeCompare(bValue); return sortDirection === 'asc' ? c : -c
      }
      const c = aValue - bValue; return sortDirection === 'asc' ? c : -c
    })
  }, [holdings, sortColumn, sortDirection])

  /*
   * CURRENT market value, from the authority. Was
   * `sum(shares * parseFloat(h.price))`, the carrying basis.
   */
  const totalValue = book?.totalValue ?? 0
  /*
   * Cost basis stays on `cost`, and deliberately so. This is a HISTORICAL
   * figure -- what the book paid -- and repricing it at the current mark would
   * destroy the very comparison that `totalReturn` below exists to make. The
   * instruction is to correct current-market calculations, not to replace
   * historical ones.
   */
  const totalCost = holdings?.reduce((sum: number, h: any) => sum + (parseFloat(h.shares) || 0) * (parseFloat(h.cost) || 0), 0) || 0
  const totalReturn = totalValue - totalCost
  const returnPercentage = totalCost > 0 ? (totalReturn / totalCost) * 100 : 0

  const teamCount = teamWithUsers
    ? new Set(teamWithUsers.map(t => `${t.user_id}-${t.role}`)).size
    : 0

  // ── Mutations ────────────────────────────────────────────

  const deleteTeamMemberMutation = useMutation({
    mutationFn: async (teamMemberIds: string) => {
      const ids = teamMemberIds.split(',')
      const { error } = await supabase.from('portfolio_team').delete().in('id', ids)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['portfolio-team-with-users', portfolio.id] })
      queryClient.invalidateQueries({ queryKey: ['portfolio-team', portfolio.id] })
      queryClient.invalidateQueries({ queryKey: ['portfolio-team-all'] })
      if (currentOrgId && deleteConfirm.teamMemberId) {
        logOrgActivity({
          organizationId: currentOrgId,
          action: 'portfolio_team.removed',
          targetType: 'portfolio',
          targetId: portfolio.id,
          entityType: 'portfolio_membership',
          actionType: 'role_revoked',
          details: { portfolio_name: portfolio.name, user_name: deleteConfirm.userName, role: deleteConfirm.role },
        })
      }
      setDeleteConfirm({ isOpen: false, teamMemberId: null, userName: '', role: '' })
    },
    onError: (error) => {
      console.error('Failed to delete team member:', error)
      alert(`Error deleting team member: ${error.message}`)
    },
  })

  // ── Handlers ─────────────────────────────────────────────

  const handleSort = (column: string) => {
    if (sortColumn === column) setSortDirection(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortColumn(column); setSortDirection('asc') }
  }

  // ── Render ───────────────────────────────────────────────

  /**
   * The count beside a section's name.
   *
   * Defined once because two presentations now render it — the desktop tab row
   * as a Badge, the phone picker as a dimmed count — and a section that counts
   * differently depending on which control you are looking at would be worse
   * than one that does not count at all.
   */
  const badgeFor = (badgeKey?: string): number | null => {
    if (badgeKey === 'holdings' && holdings && holdings.length > 0) return holdings.length
    if (badgeKey === 'team' && teamCount > 0) return teamCount
    if (badgeKey === 'pendingRationale' && pendingRationaleCount && pendingRationaleCount > 0) {
      return pendingRationaleCount
    }
    return null
  }

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Header.

          The description is a mandate paragraph — several lines at text-lg,
          which on a phone is most of the first screen for something read once.
          The name becomes the control that reveals it, so the default is the
          identity and the benchmark, and the prose is there when asked for. */}
      <div className="flex items-start justify-between mb-3 sm:mb-6 flex-shrink-0">
        <div className="flex items-start sm:space-x-8 flex-1 min-w-0">
          <div className="min-w-0">
            <button
              type="button"
              onClick={() => (portfolio.description || portfolio.benchmark) && setShowDescription(v => !v)}
              aria-expanded={showDescription}
              className="text-left"
              disabled={!portfolio.description && !portfolio.benchmark}
            >
              <h1 className="text-lg sm:text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-1.5">
                <span className="min-w-0">
                  {portfolio.name}
                  {portfolio.portfolio_id && (
                    <span className="font-normal text-gray-600 dark:text-gray-400"> - {portfolio.portfolio_id}</span>
                  )}
                </span>
                {(portfolio.description || portfolio.benchmark) && (
                  <ChevronDown className={clsx(
                    'h-4 w-4 shrink-0 text-gray-400 transition-transform',
                    showDescription && 'rotate-180'
                  )} />
                )}
              </h1>
            </button>
            {portfolio.description && (showDescription || !isMobileViewport) && (
              <p className="text-sm sm:text-lg text-gray-600 mt-1 mb-1 dark:text-gray-400">{portfolio.description}</p>
            )}
            {portfolio.benchmark && (showDescription || !isMobileViewport) && (
              <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400">Benchmark: {portfolio.benchmark}</p>
            )}
          </div>
        </div>
      </div>

      {/* Tabs Card */}
      <Card
        padding="none"
        className="flex-1 flex flex-col overflow-hidden min-h-0 max-sm:-mx-3 max-sm:rounded-none max-sm:border-x-0 max-sm:shadow-none"
      >
        <div className="border-b border-gray-200 dark:border-gray-700">
          {/*
            Nine sections, one thumb.

            ── The defect this closes ────────────────────────────────────────
            The row is `overflow-x-auto no-scrollbar`, so at 390px roughly two
            and a half of the nine tabs are visible and nothing says the other
            six exist — the scrollbar that would have hinted at them is
            deliberately hidden. Worse, the active tab is not scrolled into
            view: a session restored onto Settings or Universe showed a nav
            whose highlighted item was off-screen, so the page gave no answer
            at all to "which section am I in".

            `OptionPicker` is the answer already used one level down, inside
            Positions, for the identical problem: "seven presets are a
            comfortable pill row at desktop width and a page-widening pan
            surface at 390px, so the phone gets the same choice as a picker
            rather than a shortened list." Nine tabs is that argument again.
            It names the current section in the trigger, opens a bottom sheet
            with all nine and their counts, and cannot overflow.

            Desktop keeps the tab row exactly as it was.
          */}
          {isMobileViewport ? (
            <div className="flex items-center px-3 py-1.5">
              {/* Sized to its own label, not to the screen.

                  It was `w-full`, which stretched a 28px control across the
                  whole width and read as a large empty dropdown sitting over
                  the nine portfolio sections — a permanent band that looked like it cost more than
                  it did. Compact, with the word "Section" dimmed in front of
                  the current one, it reads as a label you can change rather
                  than an empty control. */}
              <OptionPicker
                label="Portfolio section"
                prefix="Section"
                value={activeTab}
                onChange={setActiveTab}
                options={TABS.map(({ key, label, badgeKey }) => ({
                  value: key,
                  label,
                  // The same counts the desktop row carries as badges, dimmed
                  // beside the label rather than dropped on the phone.
                  count: badgeFor(badgeKey) ?? undefined,
                }))}
              />
            </div>
          ) : (
          <nav className="flex gap-4 sm:gap-8 px-3 sm:px-6 overflow-x-auto no-scrollbar" aria-label="Tabs">
            {TABS.map(({ key, label, icon: Icon, badgeKey }) => {
              const isActive = activeTab === key
              const badge = badgeFor(badgeKey)

              return (
                <button
                  key={key}
                  onClick={() => setActiveTab(key)}
                  className={`shrink-0 py-3 sm:py-4 px-1 border-b-2 font-medium text-sm transition-colors ${
                    isActive
                      ? 'border-primary-500 text-primary-600'
                      : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:hover:text-gray-200 dark:text-gray-400'
                  }`}
                >
                  <div className="flex items-center space-x-2">
                    <Icon className="h-4 w-4" />
                    <span>{label}</span>
                    {badge !== null && (
                      <Badge
                        variant={badgeKey === 'pendingRationale' ? 'warning' : 'default'}
                        size="sm"
                      >
                        {badge}
                      </Badge>
                    )}
                  </div>
                </button>
              )
            })}
          </nav>
          )}
        </div>

        {/* Tab Content */}
        <div
          className={clsx(
            'flex-1 min-h-0 sm:p-6',
            // These two are tables that want the full width; they carry their
            // own padding where they need it.
            activeTab === 'positions' || activeTab === 'universe' ? 'p-0' : 'p-3',
            // Positions and Universe scroll internally. Letting this wrapper
            // scroll as well put a second scroller around one that already
            // owned its height, and on a phone the outer one hit its end
            // first — so the last rows of the table could never be reached.
            // `none`, not `contain`: containment only stops the gesture
            // chaining to the page, which still leaves this pane rubber-banding
            // under the finger — the Portfolio Log could be dragged up off its
            // own first entry. `none` makes its edges hard stops.
            activeTab === 'universe' || activeTab === 'positions'
              ? 'flex flex-col overflow-hidden'
              : 'overflow-y-auto overscroll-none',
          )}
        >
          {activeTab === 'overview' && (
            <OverviewTab
              portfolio={portfolio}
              holdings={holdings}
              notes={notes}
              totalValue={totalValue}
              bookPositions={bookPositions}
              totalReturn={totalReturn}
              returnPercentage={returnPercentage}
              teamCount={teamCount}
              combinedUniverseAssets={combinedUniverseAssets}
              onNavigate={onNavigate}
              onNavigateToTab={(tab) => setActiveTab(tab as PortfolioTabType)}
            />
          )}

          {activeTab === 'positions' && (
            <PositionsTab
              portfolioId={portfolio.id}
              holdings={holdings}
              sortedHoldings={sortedHoldings}
              totalValue={totalValue}
              bookPositions={bookPositions}
              sortColumn={sortColumn}
              sortDirection={sortDirection}
              onSort={handleSort}
              onNavigate={onNavigate}
              reliability={reliability}
            />
          )}

          {activeTab === 'performance' && (
            <PerformanceTab
              portfolioId={portfolio.id}
              holdings={holdings}
              totalValue={totalValue}
              bookPositions={bookPositions}
              totalReturn={totalReturn}
              returnPercentage={returnPercentage}
            />
          )}

          {activeTab === 'log' && (
            <PortfolioLogTab
              portfolio={portfolio}
              portfolioId={portfolio.id}
            />
          )}

          {activeTab === 'journal' && (
            <TradeJournalTab
              portfolioId={portfolio.id}
              portfolio={portfolio}
            />
          )}

          {activeTab === 'team' && (
            <TeamTab
              portfolioId={portfolio.id}
              teamMembersByRole={teamMembersByRole}
              teamLoading={teamLoading}
              teamError={teamError}
              teamWithUsers={teamWithUsers}
              onEditMember={(member, role) => {
                setEditingTeamMember({
                  id: member.id,
                  user_id: member.user.id,
                  role,
                  focus: member.focus?.join(', ') || '',
                })
                setShowAddTeamMemberModal(true)
              }}
              onDeleteMember={(member, role) => {
                setDeleteConfirm({
                  isOpen: true,
                  teamMemberId: member.teamRecordIds.join(','),
                  userName: getUserDisplayName(member.user),
                  role,
                })
              }}
              onAddMember={() => {
                setEditingTeamMember(null)
                setShowAddTeamMemberModal(true)
              }}
            />
          )}

          {activeTab === 'processes' && (
            <ProcessesTab
              portfolio={portfolio}
              onNavigate={onNavigate}
            />
          )}

          {activeTab === 'universe' && (
            <InvestableUniverseSection portfolioId={portfolio.id} defaultExpanded collapsible={false} />
          )}
          {activeTab === 'settings' && (
            <div className="space-y-6">
              <PortfolioHoldingsSourceSetting portfolioId={portfolio.id} />
              <HoldingsUploadPanel portfolioId={portfolio.id} portfolioName={portfolio.name} />
            </div>
          )}
        </div>
      </Card>

      {showAddTeamMemberModal && (
        <AddTeamMemberModal
          isOpen={showAddTeamMemberModal}
          onClose={() => { setShowAddTeamMemberModal(false); setEditingTeamMember(null) }}
          portfolioId={portfolio.id}
          portfolioName={portfolio.name}
          editingMember={editingTeamMember}
          onMemberAdded={async () => { await refetchTeamWithUsers() }}
        />
      )}

      <ConfirmDialog
        isOpen={deleteConfirm.isOpen}
        onClose={() => setDeleteConfirm({ isOpen: false, teamMemberId: null, userName: '', role: '' })}
        onConfirm={() => { if (deleteConfirm.teamMemberId) deleteTeamMemberMutation.mutate(deleteConfirm.teamMemberId) }}
        title="Remove Team Member"
        message={`Are you sure you want to remove ${deleteConfirm.userName} as "${deleteConfirm.role}" from this portfolio?`}
        confirmText="Remove"
        cancelText="Cancel"
        variant="danger"
        isLoading={deleteTeamMemberMutation.isPending}
      />
    </div>
  )
}
