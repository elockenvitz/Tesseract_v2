import React, { useMemo } from 'react'
import { ArrowRight, ChevronRight, AlertTriangle, FileText, FolderKanban, Activity } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { formatDistanceToNow } from 'date-fns'
import { useMarketData, useMarketStatus } from '../../../hooks/useMarketData'
import { usePendingRationaleCount } from '../../../hooks/useTradeJournal'
import { supabase } from '../../../lib/supabase'
import { sumDayPnl, dayReturnPct } from '../../../lib/portfolio/day-pnl'
import type { PortfolioHolding, CombinedUniverse, NavigateHandler } from './portfolio-tab-types'
import type { Position } from '../../../lib/portfolio/holdings'

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface OverviewTabProps {
  portfolio: any
  holdings: PortfolioHolding[] | undefined
  notes: any[] | undefined
  totalValue: number
  /**
   * `asset_id` -> the canonical `Position` from `buildBook`, supplied by
   * `PortfolioTab`. Current market value and weight are READ from these; this
   * tab derives neither.
   */
  bookPositions: Map<string, Position>
  totalReturn: number
  returnPercentage: number
  teamCount: number
  combinedUniverseAssets: CombinedUniverse
  onNavigate?: NavigateHandler
  onNavigateToTab: (tab: string) => void
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/* Null-aware at the formatter, not at each call site: every day-change figure
   on this tab became nullable at once, and a guard per render is a guard per
   render that someone writes as `?? 0`. See `EnrichedHolding.dayChange`. */
export function fmtCcy(value: number | null, opts?: { compact?: boolean; sign?: boolean }) {
  if (value == null) return '—'
  const abs = Math.abs(value)
  /*
   * A loss keeps its minus sign.
   *
   * This read `opts?.sign ? (value >= 0 ? '+' : '') : (value < 0 ? '-' : '')`,
   * so asking for a sign REMOVED the one that matters: with `sign: true` a
   * negative produced no prefix at all, and the book's YTD P&L -- a loss of
   * $3.0M -- rendered as "$3.0M", byte-identical to a $3.0M gain. Only the
   * red text distinguished them, which is no distinction at all in a
   * screenshot, in print, or for a reader who cannot separate red from green.
   *
   * `sign` means "always show the sign", not "show it only when positive".
   */
  const prefix = value < 0 ? '-' : (opts?.sign ? '+' : '')
  if (opts?.compact && abs >= 1_000_000) return `${prefix}$${(abs / 1_000_000).toFixed(1)}M`
  if (opts?.compact && abs >= 1_000) return `${prefix}$${(abs / 1_000).toFixed(0)}K`
  if (abs >= 1_000) return `${prefix}$${abs.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`
  return `${prefix}$${abs.toFixed(2)}`
}

function fmtPct(value: number | null, opts?: { sign?: boolean }) {
  if (value == null) return '—'
  const prefix = opts?.sign ? (value >= 0 ? '+' : '') : ''
  return `${prefix}${value.toFixed(2)}%`
}

function clr(v: number | null) {
  if (v == null) return 'text-gray-400 dark:text-gray-500'
  if (v > 0) return 'text-emerald-600'
  if (v < 0) return 'text-red-600'
  return 'text-gray-500 dark:text-gray-400'
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface Holding {
  symbol: string
  companyName: string
  sector: string
  shares: number
  price: number
  cost: number
  marketValue: number
  weight: number
  gainLoss: number
  returnPct: number
  /**
   * Today's move, null when the quote carried no previous close.
   *
   * These were `number` filled with `?? 0`, so `todayPnl` summed unpriced
   * holdings as contributing nothing and the hero figure read a confident
   * $0.00. See `deriveChange` in `browser-client` for where the zero came
   * from, and `PositionsTab` for the same correction on the same data.
   */
  dayChange: number | null
  dayChangePct: number | null
  dayPnl: number | null
  processStage?: string
  thesisAge?: number
}

interface Signal {
  id: string
  title: string
  detail: string
  severity: 'high' | 'medium' | 'low'
  tag: string
}

// ---------------------------------------------------------------------------
// Note type → portfolio-log labels
// ---------------------------------------------------------------------------

const LOG_LABEL: Record<string, string> = {
  // Current types
  research: 'Research', analysis: 'Analysis', earnings: 'Earnings Review',
  model_valuation: 'Model / Valuation',
  idea: 'Idea', decision: 'Decision', risk: 'Risk',
  meeting: 'Meeting', call: 'Call',
  // Legacy types (existing notes in DB)
  thesis: 'Research', thesis_update: 'Research', risk_review: 'Risk',
  trade_rationale: 'Idea', market_commentary: 'Analysis',
  general: 'Research',
  earnings_prep: 'Earnings Review', meeting_notes: 'Meeting',
  performance: 'Performance', performance_review: 'Performance',
}

function workLabel(t: string | null | undefined): string {
  if (!t) return 'Log Entry'
  return LOG_LABEL[t] || t.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

// ---------------------------------------------------------------------------
// Sector bar colors
// ---------------------------------------------------------------------------

const SEC_CLR = [
  'bg-indigo-500', 'bg-emerald-500', 'bg-amber-500', 'bg-rose-500',
  'bg-sky-500', 'bg-violet-500', 'bg-teal-500', 'bg-orange-500',
  'bg-cyan-500', 'bg-fuchsia-500', 'bg-lime-500', 'bg-pink-500',
]

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function OverviewTab({
  portfolio,
  holdings,
  notes,
  totalValue,
  bookPositions,
  totalReturn,
  returnPercentage,
  teamCount,
  combinedUniverseAssets,
  onNavigate,
  onNavigateToTab,
}: OverviewTabProps) {
  // ── Market data ──────────────────────────────────────────
  const symbols = useMemo(
    () => (holdings || []).map(h => h.assets?.symbol).filter(Boolean) as string[],
    [holdings],
  )
  const { quotes } = useMarketData(symbols, { enabled: symbols.length > 0 })
  const marketStatus = useMarketStatus()

  // ── Pending rationale count ─────────────────────────────
  const { data: pendingRationaleCount } = usePendingRationaleCount(portfolio.id)

  // ── Projects ─────────────────────────────────────────────
  const { data: relatedProjects } = useQuery({
    queryKey: ['entity-projects', 'portfolio', portfolio.id],
    enabled: !!portfolio.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('project_contexts')
        .select(`
          project:projects!inner(
            id, title, status, priority, due_date, updated_at,
            project_deliverables(id, completed)
          )
        `)
        .eq('context_type', 'portfolio')
        .eq('context_id', portfolio.id)
      if (error) throw error
      return (data || []).map((row: any) => row.project).filter(Boolean)
    },
  })

  // ── Enriched holdings ────────────────────────────────────
  const enriched = useMemo<Holding[]>(() => {
    if (!holdings?.length) return []
    return holdings.map(h => {
      const symbol = h.assets?.symbol || '?'
      /*
       * CURRENT valuation comes from the canonical book, not from this row.
       *
       * This used `price = parseFloat(h.price)`, the carrying mark, and
       * divided by a carrying `totalValue`. Internally consistent -- nothing on
       * this tab contradicted anything else on it -- and on a different basis
       * from Explore, the Portfolio lens, the asset workspace and ACT AI.
       *
       * `position.price` is the RESOLVED mark, and `shares * mark ===
       * marketValue` holds by construction in `buildBook`, so the three
       * figures below cannot drift apart.
       */
      const position = bookPositions.get(h.asset_id)
      const shares = position?.shares ?? parseFloat(h.shares) ?? 0
      const price = position?.price ?? 0
      const mv = position?.marketValue ?? 0
      /*
       * Cost basis stays HISTORICAL. `cost` is what the book paid; repricing it
       * at the current mark would make `gainLoss` and `returnPct` meaningless,
       * since both exist precisely to compare the two.
       */
      const cost = parseFloat(h.cost) || 0
      const cb = shares * cost
      const gl = mv - cb
      const ret = cb > 0 ? (gl / cb) * 100 : 0
      const q = quotes.get(symbol)
      const dc = q?.change ?? null
      const dcp = q?.changePercent ?? null
      let thesisAge: number | undefined
      if (h.assets?.updated_at) thesisAge = Math.floor((Date.now() - new Date(h.assets.updated_at).getTime()) / 86400000)
      return {
        symbol, companyName: h.assets?.company_name || '',
        sector: h.assets?.sector || 'Unknown',
        shares, price, cost, marketValue: mv,
        // Read off the authority rather than re-divided here, so this tab
        // cannot hold a denominator of its own.
        weight: position?.weightPct ?? 0,
        gainLoss: gl, returnPct: ret,
        dayChange: dc, dayChangePct: dcp, dayPnl: dc == null ? null : shares * dc,
        processStage: h.assets?.process_stage, thesisAge,
      }
    }).sort((a, b) => b.weight - a.weight)
  }, [holdings, quotes, bookPositions])

  // ── Since-inception metrics ──────────────────────────
  /*
   * These are inception-to-date, and the tiles now say so.
   *
   * They were labelled "YTD P&L" and "YTD Return" while being computed from
   * `totalReturn` / `returnPercentage` -- unrealized P&L against cost, over
   * whatever period each position has been held. The code said as much in a
   * TODO; the screen did not, and an investor reading "YTD" on an
   * institutional book has every reason to take it literally.
   *
   * Renaming is the honest fix and the cheap one. True YTD needs a Jan 1 NAV
   * snapshot from `portfolio_nav_history`, which is a data question, not a
   * labelling one, and is left where it was.
   */
  const unrealizedPnl = totalReturn
  const returnOnCostPct = returnPercentage

  // ── Today ────────────────────────────────────────────────
  /*
   * Over PRICED holdings only, with the gap counted rather than summed.
   *
   * `reduce((s, h) => s + h.dayPnl, 0)` could not fail and could not be
   * right: a book with no usable previous closes produced $0.00 and the hero
   * tile presented it as today's result. Null means "no figure", and the
   * tile says so instead of showing a number.
   */
  const { total: todayPnl, unpricedCount, pricedMarketValue } = useMemo(
    () => sumDayPnl(enriched.map(h => ({ pnl: h.dayPnl, marketValue: h.marketValue }))),
    [enriched],
  )

  // Against the priced holdings' own NAV, not the book's. See `dayReturnPct`.
  const todayReturnPct = dayReturnPct(todayPnl, pricedMarketValue)
  const hasQuotes = quotes.size > 0

  // ── Movers ───────────────────────────────────────────────
  const contributors = useMemo(() =>
    [...enriched].sort((a, b) => (b.dayPnl ?? -Infinity) - (a.dayPnl ?? -Infinity))
      .filter(h => h.dayPnl != null && h.dayPnl > 0).slice(0, 3),
    [enriched],
  )
  const detractors = useMemo(() =>
    [...enriched].sort((a, b) => (a.dayPnl ?? Infinity) - (b.dayPnl ?? Infinity))
      .filter(h => h.dayPnl != null && h.dayPnl < 0).slice(0, 3),
    [enriched],
  )
  const hasMovers = contributors.length > 0 || detractors.length > 0

  // ── Sectors ──────────────────────────────────────────────
  const sectors = useMemo(() => {
    if (!enriched.length) return []
    const m: Record<string, number> = {}
    for (const h of enriched) m[h.sector] = (m[h.sector] || 0) + h.weight
    return Object.entries(m).map(([s, w]) => ({ sector: s, weight: w })).sort((a, b) => b.weight - a.weight)
  }, [enriched])

  // ── Concentration ────────────────────────────────────────
  const top5Wt = useMemo(() => enriched.slice(0, 5).reduce((s, h) => s + h.weight, 0), [enriched])
  const posCount = holdings?.length || 0

  // ── Portfolio Signals ────────────────────────────────────
  // Single unified signal system. Portfolio-level risks first,
  // position-specific issues second. No separate "Needs Attention."
  const signals = useMemo<Signal[]>(() => {
    const items: Signal[] = []

    // --- Portfolio-level signals (show first) ---

    // Pending trade rationale
    if (pendingRationaleCount && pendingRationaleCount > 0) {
      items.push({
        id: 'pending-rationale', tag: 'Journal',
        severity: pendingRationaleCount >= 5 ? 'high' : 'medium',
        title: `${pendingRationaleCount} trade${pendingRationaleCount === 1 ? '' : 's'} awaiting rationale`,
        detail: 'Open Trade Journal to document rationale for recent portfolio actions',
      })
    }

    // Top-N concentration
    if (posCount > 0 && posCount <= 5) {
      items.push({
        id: 'concentration', tag: 'Exposure', severity: 'medium',
        title: 'High concentration',
        detail: `Portfolio concentrated in ${posCount} names`,
      })
    } else if (posCount > 5 && top5Wt > 75) {
      items.push({
        id: 'concentration', tag: 'Exposure',
        severity: top5Wt > 90 ? 'high' : 'medium',
        title: 'High concentration',
        detail: `Top 5 positions = ${top5Wt.toFixed(0)}% of portfolio`,
      })
    }

    // Sector overweight
    if (sectors.length > 0 && sectors[0].weight > 50) {
      items.push({
        id: 'sector', tag: 'Exposure',
        severity: sectors[0].weight > 70 ? 'high' : 'medium',
        title: `${sectors[0].sector} overweight`,
        detail: `${sectors[0].weight.toFixed(1)}% of portfolio in one sector`,
      })
    }

    // --- Position-level signals (show after portfolio-level) ---

    // Drawdowns
    for (const h of enriched) {
      if (h.returnPct < -10) {
        items.push({
          id: `dd-${h.symbol}`, tag: 'Position',
          severity: h.returnPct < -20 ? 'high' : 'medium',
          title: `${h.symbol} down ${Math.abs(h.returnPct).toFixed(1)}%`,
          detail: `${fmtCcy(Math.abs(h.gainLoss))} loss on ${h.shares.toLocaleString()} shares`,
        })
      }
    }

    // Stale thesis
    for (const h of enriched) {
      if (h.thesisAge !== undefined && h.thesisAge > 90) {
        items.push({
          id: `stale-${h.symbol}`, tag: 'Coverage',
          severity: h.thesisAge > 180 ? 'medium' : 'low',
          title: `${h.symbol} thesis ${h.thesisAge}d stale`,
          detail: `Last updated ${h.thesisAge} days ago`,
        })
      }
    }

    return items.slice(0, 5)
  }, [enriched, top5Wt, posCount, sectors, pendingRationaleCount])

  // Concentrated names — supporting detail for the concentration signal,
  // shown as compact inline text, not counted as individual signals.
  const concentratedNames = useMemo(
    () => enriched.filter(h => h.weight > 15).slice(0, 5),
    [enriched],
  )

  // ── Active work ──────────────────────────────────────────
  const recentNotes = useMemo(() => (notes || []).slice(0, 4), [notes])
  const activeWorkflows = useMemo(() =>
    (relatedProjects || [])
      .filter((p: any) => p.status !== 'completed' && p.status !== 'cancelled')
      .sort((a: any, b: any) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
      .slice(0, 3),
    [relatedProjects],
  )

  // ── Market badge ─────────────────────────────────────────
  const isLive = marketStatus.status === 'open'
  const mktLabel = marketStatus.status === 'open' ? 'Live'
    : marketStatus.status === 'pre-market' ? 'Pre'
    : marketStatus.status === 'after-hours' ? 'After'
    : 'Closed'

  // ================================================================
  // RENDER
  // ================================================================
  return (
    <div className="space-y-2.5">

      {/* ─── KPI STRIP ─────────────────────────────────────── */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-px bg-gray-200 rounded-lg overflow-hidden border border-gray-200 dark:border-gray-700">

        {/*
          * Same correction as the Positions header: this is market value,
          * not net asset value. No liabilities, accruals or fees are
          * modelled anywhere in the book, so the NAV label was a claim the
          * data could not support. The two surfaces now agree on both the
          * figure and what it is called.
          */}
        <div
          className="bg-white px-3.5 py-2 dark:bg-gray-800"
          title="Market value of all positions, with cash at par. Not net asset value: liabilities, accruals and fees are not modelled."
        >
          <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider leading-none">Mkt Value</p>
          <p className="text-[17px] font-semibold text-gray-900 mt-1 tabular-nums leading-none dark:text-white">
            {fmtCcy(totalValue, { compact: true })}
          </p>
        </div>

        {/* TODAY */}
        <div className={`px-3.5 py-2 ${isLive ? 'bg-gray-50/80' : 'bg-white dark:bg-gray-800'}`}>
          <div className="flex items-center gap-1">
            <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider leading-none">Today</p>
            <span className={`text-[7px] font-bold uppercase tracking-wide px-[5px] py-px rounded leading-none ${
              isLive ? 'bg-emerald-100 text-emerald-600' : 'bg-gray-100 text-gray-400 dark:bg-gray-800'
            }`}>{mktLabel}</span>
          </div>
          {hasQuotes ? (
            <>
              <p className={`text-[17px] font-bold mt-1 tabular-nums leading-none ${clr(todayPnl)}`}>
                {fmtCcy(todayPnl, { sign: true, compact: true })}
              </p>
              <p className={`text-[9px] font-medium mt-0.5 tabular-nums leading-none ${clr(todayReturnPct)}`}>
                {fmtPct(todayReturnPct, { sign: true })}
              </p>
              {/* The figure above is over priced holdings only. A partial
                  total is useful; a partial total presented as complete is
                  the defect this whole change exists to remove. */}
              {unpricedCount > 0 && (
                <p
                  className="text-[8px] font-medium mt-0.5 leading-none text-amber-600 dark:text-amber-500"
                  title={`${unpricedCount} holding${unpricedCount === 1 ? '' : 's'} had no previous close, so no day change could be computed.`}
                >
                  {unpricedCount} unpriced
                </p>
              )}
            </>
          ) : (
            <p className="text-[17px] font-semibold text-gray-300 mt-1 tabular-nums leading-none">&mdash;</p>
          )}
        </div>

        {/* YTD P&L */}
        <div className="bg-white px-3.5 py-2 dark:bg-gray-800">
          <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider leading-none" title="Unrealized profit and loss since each position was opened. Not calendar year to date.">Unrealized P&amp;L</p>
          <p className={`text-[17px] font-semibold mt-1 tabular-nums leading-none ${clr(unrealizedPnl)}`}>
            {fmtCcy(unrealizedPnl, { sign: true, compact: true })}
          </p>
        </div>

        {/* YTD Return */}
        <div className="bg-white px-3.5 py-2 dark:bg-gray-800">
          <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider leading-none" title="Return on cost since each position was opened. Not calendar year to date.">Return on Cost</p>
          <p className={`text-[17px] font-semibold mt-1 tabular-nums leading-none ${clr(returnOnCostPct)}`}>
            {fmtPct(returnOnCostPct, { sign: true })}
          </p>
        </div>

        {/* Positions */}
        <div className="bg-white px-3.5 py-2 dark:bg-gray-800">
          <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider leading-none">Positions</p>
          <div className="flex items-baseline gap-1.5 mt-1">
            <p className="text-[17px] font-semibold text-gray-900 tabular-nums leading-none dark:text-white">{posCount}</p>
            {portfolio.benchmark && (
              <p className="text-[9px] text-gray-400 truncate leading-none">vs {portfolio.benchmark}</p>
            )}
          </div>
        </div>
      </div>

      {/* ─── SIGNALS + MOVERS ──────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 sm:grid-cols-5 gap-2.5">

        {/* Portfolio Signals — single unified system, 3 cols */}
        <div className="lg:col-span-3">
          {signals.length > 0 ? (
            <div className="border border-gray-200 rounded overflow-hidden dark:border-gray-700">
              <div className="flex items-center gap-1.5 px-2.5 py-1 bg-gray-50 border-b border-gray-200 dark:border-gray-700 dark:bg-gray-900">
                <AlertTriangle className="w-3 h-3 text-amber-500" />
                <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">Portfolio Signals</span>
                <span className="text-[9px] font-bold px-1.5 py-px rounded-full tabular-nums bg-amber-100 text-amber-700">
                  {signals.length}
                </span>
              </div>

              {/* Signal rows */}
              <div className="divide-y divide-gray-100 dark:divide-gray-800">
                {signals.map(s => (
                  <div
                    key={s.id}
                    className={`flex items-start gap-2 px-2.5 py-1.5 border-l-[3px] ${
                      s.severity === 'high' ? 'border-l-red-500 bg-red-50/30' :
                      s.severity === 'medium' ? 'border-l-amber-400' :
                      'border-l-gray-300'
                    } ${s.id === 'pending-rationale' ? 'cursor-pointer hover:bg-amber-50/50' : ''}`}
                    onClick={s.id === 'pending-rationale' ? () => onNavigateToTab('journal') : undefined}
                  >
                    <div className="flex-1 min-w-0">
                      <p className={`text-[11px] font-semibold leading-tight ${s.severity === 'high' ? 'text-red-800' : 'text-gray-800 dark:text-gray-100'}`}>
                        {s.title}
                      </p>
                      <p className="text-[10px] text-gray-500 leading-snug dark:text-gray-400">{s.detail}</p>
                    </div>
                    <span className="shrink-0 text-[8px] font-bold uppercase px-1.5 py-0.5 rounded bg-gray-100 text-gray-400 mt-px dark:bg-gray-800">
                      {s.tag}
                    </span>
                  </div>
                ))}
              </div>

              {/* Concentration detail — compact supporting row */}
              {concentratedNames.length > 1 && (
                <div className="px-2.5 py-0.5 border-t border-gray-100 dark:border-gray-800">
                  <p className="text-[8px] text-gray-400/80 leading-snug">
                    <span className="font-medium">Largest weights:</span>
                    {' '}{concentratedNames.map(h => `${h.symbol} ${h.weight.toFixed(1)}%`).join(' · ')}
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 border border-gray-200 rounded h-full dark:border-gray-700">
              <Activity className="w-3 h-3 text-emerald-500" />
              <span className="text-[10px] text-gray-500 dark:text-gray-400">No signals — portfolio looks healthy</span>
            </div>
          )}
        </div>

        {/* Today's Movers — 2 cols */}
        <div className="lg:col-span-2">
          <div className="border border-gray-200 rounded overflow-hidden h-full flex flex-col dark:border-gray-700">
            <div className="px-2.5 py-1 bg-gray-50 border-b border-gray-200 dark:border-gray-700 dark:bg-gray-900">
              <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">Today's Movers</span>
            </div>
            {hasQuotes && enriched.length > 0 ? (
              <div className="flex-1 grid grid-cols-2 divide-x divide-gray-100 dark:divide-gray-800">
                <div className="px-2.5 py-1.5">
                  <p className="text-[9px] font-bold uppercase tracking-wider text-emerald-500 mb-0.5">Contributors</p>
                  {contributors.length > 0 && (
                    <div className="flex items-center py-px mb-px">
                      <span className="text-[8px] font-medium text-gray-400 uppercase w-12">Ticker</span>
                      <span className="text-[8px] font-medium text-gray-400 uppercase ml-auto">Chg%</span>
                      <span className="text-[8px] font-medium text-gray-400 uppercase w-16 text-right">P&L</span>
                    </div>
                  )}
                  {contributors.length > 0 ? contributors.map(h => (
                    <div key={h.symbol} className="flex items-center py-px">
                      <span className="text-[11px] font-semibold text-gray-900 w-12 tabular-nums dark:text-white">{h.symbol}</span>
                      <span className="text-[10px] text-emerald-600 tabular-nums ml-auto">{fmtPct(h.dayChangePct, { sign: true })}</span>
                      <span className="text-[10px] font-semibold text-emerald-600 tabular-nums w-16 text-right">{fmtCcy(h.dayPnl, { sign: true, compact: true })}</span>
                    </div>
                  )) : (
                    <p className="text-[10px] text-gray-400 py-px">None</p>
                  )}
                </div>
                <div className="px-2.5 py-1.5">
                  <p className="text-[9px] font-bold uppercase tracking-wider text-red-400 mb-0.5">Detractors</p>
                  {detractors.length > 0 && (
                    <div className="flex items-center py-px mb-px">
                      <span className="text-[8px] font-medium text-gray-400 uppercase w-12">Ticker</span>
                      <span className="text-[8px] font-medium text-gray-400 uppercase ml-auto">Chg%</span>
                      <span className="text-[8px] font-medium text-gray-400 uppercase w-16 text-right">P&L</span>
                    </div>
                  )}
                  {detractors.length > 0 ? detractors.map(h => (
                    <div key={h.symbol} className="flex items-center py-px">
                      <span className="text-[11px] font-semibold text-gray-900 w-12 tabular-nums dark:text-white">{h.symbol}</span>
                      <span className="text-[10px] text-red-500 tabular-nums ml-auto">{fmtPct(h.dayChangePct, { sign: true })}</span>
                      <span className="text-[10px] font-semibold text-red-500 tabular-nums w-16 text-right">{fmtCcy(h.dayPnl, { sign: true, compact: true })}</span>
                    </div>
                  )) : (
                    <p className="text-[10px] text-gray-400 py-px">None</p>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex-1 flex items-center justify-center py-3">
                <p className="text-[10px] text-gray-400">
                  {!hasQuotes ? 'Loading market data...' : 'No positions to track'}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ─── COMPOSITION ───────────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">

        {/* Largest Positions */}
        <div className="border border-gray-200 rounded overflow-hidden dark:border-gray-700">
          <div className="flex items-center justify-between px-2.5 py-1 bg-gray-50 border-b border-gray-200 dark:border-gray-700 dark:bg-gray-900">
            <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">Largest Positions</span>
            <button
              onClick={() => onNavigateToTab('positions')}
              className="text-[10px] font-medium text-primary-600 hover:text-primary-700 flex items-center gap-0.5"
            >
              All <ArrowRight className="w-2.5 h-2.5" />
            </button>
          </div>
          {enriched.length > 0 ? (
            <div>
              {enriched.slice(0, 5).map(h => (
                <div key={h.symbol} className="flex items-center gap-2 px-2.5 py-[5px]">
                  <span className="text-[11px] font-semibold text-gray-900 w-12 dark:text-white">{h.symbol}</span>
                  <div className="flex-1 h-[3px] bg-gray-100 rounded-full overflow-hidden dark:bg-gray-800">
                    <div
                      className="h-full bg-primary-500/70 rounded-full"
                      style={{ width: `${Math.min(h.weight * 2, 100)}%` }}
                    />
                  </div>
                  <span className="text-[11px] font-medium text-gray-700 w-10 text-right tabular-nums shrink-0 dark:text-gray-300">
                    {h.weight.toFixed(1)}%
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="px-3 py-4 text-center text-[10px] text-gray-400">No positions</div>
          )}
        </div>

        {/* Sector Allocation */}
        <div className="border border-gray-200 rounded overflow-hidden dark:border-gray-700">
          <div className="px-2.5 py-1 bg-gray-50 border-b border-gray-200 dark:border-gray-700 dark:bg-gray-900">
            <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">Sector Allocation</span>
          </div>
          {sectors.length > 0 ? (
            <div>
              {sectors.map((s, i) => (
                <div key={s.sector} className="flex items-center gap-1.5 px-2.5 py-[5px]">
                  <div className={`w-1.5 h-1.5 rounded-full shrink-0 ${SEC_CLR[i % SEC_CLR.length]}`} />
                  <span className="text-[11px] text-gray-700 truncate flex-1 min-w-0 dark:text-gray-300">{s.sector}</span>
                  <div className="w-14 h-[3px] bg-gray-100 rounded-full overflow-hidden shrink-0 dark:bg-gray-800">
                    <div
                      className={`h-full rounded-full ${SEC_CLR[i % SEC_CLR.length]}`}
                      style={{ width: `${Math.min(s.weight, 100)}%` }}
                    />
                  </div>
                  <span className="text-[11px] font-medium text-gray-700 w-10 text-right tabular-nums shrink-0 dark:text-gray-300">
                    {s.weight.toFixed(1)}%
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="px-3 py-4 text-center text-[10px] text-gray-400">No positions</div>
          )}
        </div>
      </div>

      {/* ─── ACTIVE WORK ───────────────────────────────────── */}
      {(recentNotes.length > 0 || activeWorkflows.length > 0) && (
        <div className="border border-gray-200 rounded overflow-hidden dark:border-gray-700">
          <div className="flex items-center justify-between px-2.5 py-1 bg-gray-50 border-b border-gray-200 dark:border-gray-700 dark:bg-gray-900">
            <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">Active Work</span>
            <div className="flex items-center gap-1.5">
              {recentNotes.length > 0 && (
                <button onClick={() => onNavigateToTab('log')} className="text-[9px] font-medium text-primary-600 hover:text-primary-700">
                  View Log
                </button>
              )}
              {activeWorkflows.length > 0 && (
                <button onClick={() => onNavigateToTab('processes')} className="text-[9px] font-medium text-primary-600 hover:text-primary-700">
                  All Processes
                </button>
              )}
            </div>
          </div>

          <div className="divide-y divide-gray-100 dark:divide-gray-800">
            {activeWorkflows.map((proj: any) => {
              const dels = proj.project_deliverables || []
              const done = dels.filter((d: any) => d.completed).length
              const total = dels.length
              const overdue = proj.due_date && new Date(proj.due_date) < new Date() && proj.status !== 'completed'
              const pct = total > 0 ? Math.round((done / total) * 100) : 0

              return (
                <div
                  key={proj.id}
                  className="flex items-center gap-2 px-2.5 py-1.5 hover:bg-gray-50/80 cursor-pointer"
                  onClick={() => onNavigateToTab('processes')}
                >
                  <FolderKanban className="w-3.5 h-3.5 text-violet-500 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className="text-[11px] font-semibold text-gray-900 truncate dark:text-white">{proj.title}</p>
                      <span className={`text-[8px] font-bold uppercase px-1 py-px rounded leading-none ${
                        proj.status === 'in_progress' ? 'bg-blue-50 text-blue-600' :
                        proj.status === 'review' ? 'bg-amber-50 text-amber-600' :
                        'bg-gray-100 text-gray-500 dark:text-gray-400 dark:bg-gray-800'
                      }`}>{(proj.status || '').replace('_', ' ')}</span>
                    </div>
                    {total > 0 && (
                      <div className="flex items-center gap-1.5 mt-px">
                        <div className="w-14 h-[2px] bg-gray-100 rounded-full overflow-hidden dark:bg-gray-800">
                          <div className="h-full bg-violet-400 rounded-full" style={{ width: `${pct}%` }} />
                        </div>
                        <span className="text-[9px] text-gray-400 tabular-nums">{done}/{total}</span>
                      </div>
                    )}
                  </div>
                  {overdue && (
                    <span className="text-[8px] font-bold px-1.5 py-0.5 rounded bg-red-50 text-red-600 uppercase shrink-0">Overdue</span>
                  )}
                  {!overdue && proj.due_date && (
                    <span className="text-[9px] text-gray-400 shrink-0">{formatDistanceToNow(new Date(proj.due_date), { addSuffix: true })}</span>
                  )}
                </div>
              )
            })}

            {recentNotes.map((note: any) => (
              <div
                key={note.id}
                className="flex items-center gap-2 px-2.5 py-1.5 hover:bg-gray-50/80 cursor-pointer"
                onClick={() => onNavigateToTab('log')}
              >
                <FileText className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <p className="text-[11px] font-semibold text-gray-900 truncate dark:text-white">{note.title}</p>
                    <span className="text-[8px] font-bold uppercase px-1 py-px rounded bg-gray-100 text-gray-500 leading-none dark:text-gray-400 dark:bg-gray-800">
                      {workLabel(note.note_type)}
                    </span>
                  </div>
                  <p className="text-[9px] text-gray-400 mt-px leading-none">
                    {formatDistanceToNow(new Date(note.updated_at || 0), { addSuffix: true })}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Empty state */}
      {recentNotes.length === 0 && activeWorkflows.length === 0 && (
        <div className="flex items-center justify-between px-2.5 py-1.5 border border-dashed border-gray-200 rounded dark:border-gray-700">
          <span className="text-[10px] text-gray-400">No recent log entries or processes</span>
          <div className="flex items-center gap-1.5">
            <button onClick={() => onNavigateToTab('log')} className="text-[10px] font-medium text-primary-600 hover:text-primary-700">New Entry</button>
            <span className="text-gray-300">&middot;</span>
            <button onClick={() => onNavigateToTab('processes')} className="text-[10px] font-medium text-primary-600 hover:text-primary-700">New Process</button>
          </div>
        </div>
      )}

      {/* ─── INVESTABLE UNIVERSE ───────────────────────────── */}
      {combinedUniverseAssets.total > 0 && (
        <button
          onClick={() => onNavigateToTab('universe')}
          className="flex items-center gap-1 w-full px-2.5 py-1 text-[10px] text-gray-400 hover:text-gray-600 transition-colors dark:hover:text-gray-300"
        >
          <span>Investable Universe</span>
          <span className="text-gray-300">&middot;</span>
          <span className="tabular-nums">{combinedUniverseAssets.total} assets</span>
          <span className="text-gray-300">&middot;</span>
          <span className="font-medium text-gray-500 dark:text-gray-400">Manage</span>
          <ChevronRight className="w-2.5 h-2.5 ml-auto" />
        </button>
      )}
    </div>
  )
}
