/**
 * DecisionAccountabilityPage — "Decision Outcomes"
 *
 * Portfolio decision intelligence surface:
 * What did we decide → was it executed → what happened after?
 *
 * Three layers:
 * 1. Summary strip — process metrics + snapshot-backed impact metrics
 * 2. Decision ledger (main table) — decision, execution, result per row
 * 3. Detail panel — full decision → execution → result → delay analysis
 *
 * Data sources:
 * - Decisions from trade_queue_items (terminal stages)
 * - Executions from portfolio_trade_events (explicit + fuzzy matching)
 * - Decision-time prices from decision_price_snapshots
 * - Current prices from assets table (DB-cached)
 * - Rationale content from trade_event_rationales
 */

import React, { useState, useMemo, useEffect, useRef } from 'react'
import {
  Target, Search, ChevronDown, ChevronRight, Clock,
  CheckCircle2, TrendingUp, TrendingDown, Briefcase,
  AlertCircle, XCircle, X, FileText,
  ArrowRight, HelpCircle, AlertTriangle,
  DollarSign, Activity, ArrowUpRight, ArrowDownRight,
  Percent, Zap, Camera, Timer, Scale,
  Lightbulb, MessageSquare, BookOpen, Pencil, User,
  Award, Users, Link2, Unlink, Sparkles, LineChart,
} from 'lucide-react'
import { format, parseISO } from 'date-fns'
import { clsx } from 'clsx'
import { useIsMobile } from '../hooks/useMediaQuery'
import { useDismissOnBack } from '../hooks/useDismissOnBack'
import { DATE_PRESET_BUTTONS, activePresetFor, customRange, presetRange, type DatePreset } from '../lib/outcomes/date-presets'
import { OutcomesRangeControl } from '../components/mobile/OutcomesRangeControl'
import { OutcomesReviewStatusCard } from '../components/mobile/OutcomesReviewStatusCard'
import { MobileBatchList, MobileBatchView } from '../components/mobile/MobileBatchList'
import { DecisionsViewControls, type DecisionsView } from '../components/outcomes/DecisionsViewControls'
import { DesktopBatchRows } from '../components/outcomes/DesktopBatchRows'
import { groupByBatch, rowMatchesSearch } from '../lib/outcomes/batch-groups'
import { MobileDecisionLedger } from '../components/mobile/MobileDecisionLedger'
import {
  useDecisionAccountability,
  useDecisionStory,
  fetchDecisionStory,
  usePortfoliosForFilter,
  useCandidateTradeEvents,
  useManualMatch,
  useUnlinkMatch,
  useMarkDecisionSkipped,
  useDecisionReflections,
  useAddReflection,
  useAddThesis,
} from '../hooks/useDecisionAccountability'
import {
  useDecisionReview,
  useDecisionReviewsByIds,
  useUpsertDecisionReview,
  type ThesisOutcome,
} from '../hooks/useDecisionReview'
import type { CandidateTradeEvent, Reflection } from '../hooks/useDecisionAccountability'
import { PositionChart } from '../components/outcomes/PositionChart'
import { PositionChartMobile } from '../components/outcomes/PositionChartMobile'
import { PLOT_HEIGHT as MOBILE_PLOT_HEIGHT, type ChartRange, type OverlayField } from '../components/outcomes/position-chart-model'
import { fetchBenchmarkWeight, knownBenchmarkWeightPct, type BenchmarkQueryClient } from '../lib/holdings/benchmark-membership'
import {
  inferDecisionIntelligence, buildProcessHealth, buildSmartChips,
  VERDICT_DISPLAY, VERDICT_EXPLANATIONS, HEALTH_DISPLAY,
  type DecisionIntelligence, type DecisionVerdict, type ProcessHealth, type SmartChip, type ProcessFlowStage,
} from '../lib/decision-intelligence'
import {
  buildSystemInsight, buildConsiderations, buildSuggestedActions, buildAssessment, buildStateSummary,
  magnitudeTier,
  type InsightTone, type SuggestedAction, type AssessmentLabel,
} from '../lib/decision-insights'
import { usePositionLifecycle, usePositionPriceHistory, useHoldingsTimeSeries } from '../hooks/usePositionLifecycle'
import { AnalystScorecardsView, PMScorecardsView } from '../components/outcomes/ScorecardViews'
import { useAuth } from '../hooks/useAuth'
import { useOrganization } from '../contexts/OrganizationContext'
import { useToast } from '../components/common/Toast'
import { PilotOutcomesGetStarted } from '../components/pilot/PilotOutcomesGetStarted'
import { usePilotMode } from '../hooks/usePilotMode'
import { usePilotMission } from '../hooks/usePilotMission'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { MultiSelectFilter } from '../components/ui/MultiSelectFilter'
import { resolvePortfolioFilter, applyColumnFilters } from '../lib/outcomes/outcomesFilterScope'
import {
  resolveHistoricalRecommendation,
  compareRecommendedWithDecided,
} from '../lib/recommendations/historical-recommendation'
import type {
  AccountabilityFilters,
  AccountabilityRow,
  AccountabilitySummary,
  ExecutionMatchStatus,
  MatchedExecution,
  ResultDirection,
  ReviewFilter,
  SizeBasis,
} from '../types/decision-accountability'

type OutcomesSubTab = 'decisions' | 'scorecards'

// Outcomes is rendered via switch-on-active-tab in DashboardPage, so
// switching to another tab unmounts this page and resets local state.
// Persist the user-visible "place" (filters, sort, sub-tab) to
// sessionStorage so returning to the tab restores the same view.
// SessionStorage (not localStorage) — we want it to live for the
// session, not bleed across browser restarts.
//
// The SELECTED DECISION is deliberately not part of it. It is transient view
// state: on a phone it is a full-screen detail, and restoring it meant
// returning to Outcomes from any other app reopened the last decision instead
// of the page. Snapshots written before this change may still carry a
// `selectedId`; it is never read.
interface PersistedOutcomesState {
  activeTab: OutcomesSubTab
  selectedPortfolioId: string | null
  activeChipKey: string
  typeFilter: string | null
  tickerSearch: string
  nameSearch: string
  portfolioFilter: string | null
  issueSearch: string
  actionFilter: string | null
  ownerFilter: string | null
  sortBy: string
  sortDesc: boolean
  filters: Partial<AccountabilityFilters>
  /** Batches | Trades as last chosen; absent = the device default. */
  decisionsView?: DecisionsView | null
}
function outcomesStateKey(userId: string | undefined, orgId: string | null) {
  return `outcomes_page_state_${userId || 'anon'}_${orgId || 'no-org'}`
}
function readOutcomesState(userId: string | undefined, orgId: string | null): Partial<PersistedOutcomesState> | null {
  try {
    const raw = sessionStorage.getItem(outcomesStateKey(userId, orgId))
    if (!raw) return null
    return JSON.parse(raw)
  } catch { return null }
}
function writeOutcomesState(userId: string | undefined, orgId: string | null, value: PersistedOutcomesState) {
  try { sessionStorage.setItem(outcomesStateKey(userId, orgId), JSON.stringify(value)) } catch { /* ignore */ }
}

// ============================================================
// Constants
// ============================================================

const EXEC_STATUS_CONFIG: Record<ExecutionMatchStatus, {
  label: string
  color: string
  bgColor: string
  icon: typeof CheckCircle2
}> = {
  executed:       { label: 'Executed',       color: 'text-emerald-700', bgColor: 'bg-emerald-50',  icon: CheckCircle2 },
  pending:        { label: 'Pending',        color: 'text-amber-700',   bgColor: 'bg-amber-50',    icon: Clock },
  possible_match: { label: 'Possible',       color: 'text-blue-700',    bgColor: 'bg-blue-50',     icon: HelpCircle },
  unmatched:      { label: 'Unmatched',      color: 'text-red-700',     bgColor: 'bg-red-50',      icon: AlertTriangle },
  not_applicable: { label: 'No trade',       color: 'text-gray-500 dark:text-gray-400',    bgColor: 'bg-gray-100 dark:bg-gray-800',    icon: XCircle },
}

const DIRECTION_CONFIG: Record<string, { color: string; bgColor: string }> = {
  buy:  { color: 'text-emerald-700', bgColor: 'bg-emerald-50' },
  add:  { color: 'text-emerald-700', bgColor: 'bg-emerald-50' },
  long: { color: 'text-emerald-700', bgColor: 'bg-emerald-50' },
  sell: { color: 'text-red-700',     bgColor: 'bg-red-50' },
  trim: { color: 'text-red-700',     bgColor: 'bg-red-50' },
  short:{ color: 'text-violet-700',  bgColor: 'bg-violet-50' },
}

const STAGE_CONFIG: Record<string, { label: string; color: string; bgColor: string }> = {
  approved:  { label: 'Approved',  color: 'text-emerald-700', bgColor: 'bg-emerald-50' },
  rejected:  { label: 'Rejected',  color: 'text-red-700',     bgColor: 'bg-red-50' },
  // Amber: a deferral is still open, where Rejected and Cancelled are closed.
  deferred:  { label: 'Deferred',  color: 'text-amber-700',   bgColor: 'bg-amber-50' },
  cancelled: { label: 'Cancelled', color: 'text-gray-500 dark:text-gray-400',    bgColor: 'bg-gray-100 dark:bg-gray-800' },
}

/**
 * Why no trade was made, in the PM's own terms.
 *
 * One helper for what were three separate `stage === 'rejected' ? … : …`
 * ternaries. Each of them put every non-rejected row in the "cancelled"
 * branch, so when `deferred` stopped being coerced to `rejected` a deferred
 * decision would have started reading as "cancelled before reaching a
 * decision" instead. Both are wrong about a deferral, and three copies of the
 * same two-way choice is how the next stage would get mislabelled too.
 *
 * `withMove` is off where the caller renders the move itself, so the figure
 * is not stated twice.
 */
function notTradedCopy(row: AccountabilityRow, withMove = true): string {
  const move = withMove && row.move_since_decision_pct != null
    ? ` The stock has moved ${row.move_since_decision_pct > 0 ? '+' : ''}${row.move_since_decision_pct.toFixed(1)}% since then.`
    : ''
  if (row.stage === 'rejected') return `This idea was rejected. No trade was made.${move}`
  if (row.stage === 'deferred') {
    return `This idea was deferred, not rejected. No trade was made yet and it is still open.${move}`
  }
  return 'This idea was cancelled before reaching a decision.'
}

/**
 * What the move since the decision implies, where the decision is closed.
 *
 * A deferral is NOT scored. "Rejecting this was the right call" is a verdict,
 * and a deferral has not been called yet, so the same sentence would be
 * grading a decision the PM has not finished making. Deferred rows get the
 * move reported and no judgment attached.
 *
 * Previously the non-rejected branch read "Cancelling avoided a loss", which
 * a deferred row would have inherited once `deferred` stopped being coerced
 * to `rejected`.
 */
function counterfactualCopy(row: AccountabilityRow, directionalMove: number | null): string {
  if (row.stage === 'deferred') return 'Still open, so there is no call to grade yet.'
  if (directionalMove != null && directionalMove > 0.5) {
    return row.stage === 'rejected'
      ? `The ${row.direction} would have been the right call.`
      : 'This would have worked in your favor.'
  }
  if (directionalMove != null && directionalMove < -0.5) {
    return row.stage === 'rejected' ? 'Rejecting this was the right call.' : 'Cancelling avoided a loss.'
  }
  return 'Minimal movement, so no material impact either way.'
}

const RESULT_CONFIG: Record<ResultDirection, { color: string; icon: typeof TrendingUp; label: string }> = {
  positive: { color: 'text-emerald-600', icon: ArrowUpRight, label: 'Helping' },
  negative: { color: 'text-red-600',     icon: ArrowDownRight, label: 'Hurting' },
  neutral:  { color: 'text-gray-400',    icon: Activity, label: 'Flat' },
}

// ============================================================
// Formatting helpers
// ============================================================

function formatPrice(price: number | null): string {
  if (price === null) return '\u2014'
  return `$${price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function formatMovePct(pct: number | null): string {
  if (pct === null) return '\u2014'
  const sign = pct >= 0 ? '+' : ''
  return `${sign}${pct.toFixed(1)}%`
}

function formatDelayCost(pct: number | null): string {
  if (pct === null) return '\u2014'
  if (Math.abs(pct) < 0.05) return '0.0%'
  const sign = pct > 0 ? '+' : ''
  return `${sign}${pct.toFixed(1)}%`
}

function formatDollarCompact(value: number | null): string {
  if (value === null) return '\u2014'
  const abs = Math.abs(value)
  const sign = value >= 0 ? '+' : '-'
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(0)}K`
  return `${sign}$${abs.toFixed(0)}`
}

function formatNotional(value: number | null): string {
  if (value === null) return '\u2014'
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `$${(value / 1_000).toFixed(0)}K`
  return `$${value.toFixed(0)}`
}

const SIZE_BASIS_LABEL: Record<string, string> = {
  market_value_delta: 'from position values',
  qty_times_price: 'from qty \u00D7 price (proxy)',
  weight_only: 'weight only (no $ sizing)',
}

// ============================================================
// Grid template constants
// ============================================================

// Dynamic grid — with or without Portfolio column
// Uses minmax + fr to fill the full screen width
const GRID_WITH_PORTFOLIO = 'grid-cols-[110px_50px_60px_72px_minmax(100px,1fr)_minmax(80px,0.8fr)_minmax(120px,1.5fr)_84px_64px_minmax(100px,1.2fr)_100px_64px]'
const GRID_WITHOUT_PORTFOLIO = 'grid-cols-[110px_50px_60px_76px_minmax(120px,1.2fr)_minmax(140px,1.8fr)_84px_64px_minmax(120px,1.5fr)_108px_64px]'

/** Derive the review state for a row. Used consistently for borders, dots, and filters. */
function getRowReviewState(row: AccountabilityRow): 'needs_review' | 'in_progress' | 'captured' | 'reviewed' | null {
  if (row.execution_status !== 'executed') return null
  if (row.matched_executions.some(e => e.rationale_status === 'reviewed')) return 'reviewed'
  if (row.matched_executions.some(e => e.rationale_status === 'complete')) return 'captured'
  if (row.matched_executions.some(e => e.has_rationale)) return 'in_progress'
  return 'needs_review'
}
const UNMATCHED_GRID = 'grid-cols-[88px_1fr_72px_110px_80px_80px]'

// ============================================================
// Page Props
// ============================================================

interface DecisionAccountabilityPageProps {
  onItemSelect?: (item: any) => void
  /**
   * A decision to land on, by `trade_queue_item_id`.
   *
   * Supplied by the pilot mission's "Review outcome", which routes here with
   * the tutorial idea. Absent for every ordinary visit, and nothing below
   * behaves differently when it is.
   */
  focusDecisionId?: string | null
  /** Called once the focus has been honoured, so the caller can drop it and a
   *  later ordinary visit lands on the page rather than that decision. */
  onFocusConsumed?: () => void
}

// ============================================================
// Filter Bar
// ============================================================

function FilterBar({
  filters,
  onChange,
}: {
  filters: Partial<AccountabilityFilters>
  onChange: (f: Partial<AccountabilityFilters>) => void
}) {
  const { data: portfolios = [] } = usePortfoliosForFilter()

  const [showCustom, setShowCustom] = useState(false)
  const [customStart, setCustomStart] = useState('')
  const [customEnd, setCustomEnd] = useState('')

  const handlePreset = (preset: DatePreset) => {
    if (preset === 'custom') { setShowCustom(true); return }
    setShowCustom(false)
    onChange({ ...filters, dateRange: presetRange(preset) })
  }

  const applyCustomRange = () => {
    if (customStart) {
      onChange({ ...filters, dateRange: customRange(customStart, customEnd) })
      setShowCustom(false)
    }
  }

  const activePreset = useMemo(() => activePresetFor(filters.dateRange?.start), [filters.dateRange?.start])

  const toggleExecStatus = (status: ExecutionMatchStatus) => {
    const current = filters.executionStatus || []
    const next = current.includes(status)
      ? current.filter(s => s !== status)
      : [...current, status]
    onChange({ ...filters, executionStatus: next })
  }

  return (
    <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 min-w-0">
      {/* Date range */}
      <div className="relative min-w-0 max-w-full">
        <div className="flex sm:inline-flex items-center gap-0.5 p-0.5 bg-gray-100 rounded-lg dark:bg-gray-800 max-w-full overflow-x-auto no-scrollbar">
          {DATE_PRESET_BUTTONS.map(p => (
            <button
              key={p}
              onClick={() => handlePreset(p)}
              className={`shrink-0 px-2 py-1 text-[11px] font-medium rounded-md transition-colors ${
                activePreset === p ? 'bg-white text-gray-900 shadow-sm dark:text-white dark:bg-gray-800' : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-200 dark:text-gray-400'
              }`}
            >
              {p}
            </button>
          ))}
          <button
            onClick={() => handlePreset('custom')}
            className={`shrink-0 px-2 py-1 text-[11px] font-medium rounded-md transition-colors ${
              showCustom || activePreset === 'custom' ? 'bg-white text-gray-900 shadow-sm dark:text-white dark:bg-gray-800' : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-200 dark:text-gray-400'
            }`}
          >
            Custom
          </button>
        </div>

        {showCustom && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setShowCustom(false)} />
            <div className="absolute left-0 top-full mt-1 z-50 bg-white border border-gray-200 rounded-lg shadow-lg p-3 flex items-center gap-2 dark:border-gray-700 dark:bg-gray-800">
              <input
                type="date"
                value={customStart}
                onChange={e => setCustomStart(e.target.value)}
                className="text-[11px] border border-gray-200 rounded-md px-2 py-1 focus:outline-none focus:ring-1 focus:ring-primary-400 dark:border-gray-700"
              />
              <span className="text-[11px] text-gray-400">to</span>
              <input
                type="date"
                value={customEnd}
                onChange={e => setCustomEnd(e.target.value)}
                className="text-[11px] border border-gray-200 rounded-md px-2 py-1 focus:outline-none focus:ring-1 focus:ring-primary-400 dark:border-gray-700"
              />
              <button
                onClick={applyCustomRange}
                disabled={!customStart}
                className="px-3 py-1 text-[11px] font-medium bg-teal-600 text-white rounded-md hover:bg-teal-700 disabled:opacity-40"
              >
                Apply
              </button>
            </div>
          </>
        )}
      </div>


    </div>
  )
}

// ============================================================
// Summary Strip
// ============================================================

function SummaryStrip({ summary }: { summary: AccountabilitySummary }) {
  const reviewQueueCount = summary.needsReviewCount + summary.reviewInProgressCount
  const hasReviewWork = reviewQueueCount > 0

  const tiles: Array<{
    label: string
    value: string | number
    color: string
    icon: typeof CheckCircle2
    tooltip?: string
    highlight?: boolean
    sub?: string
  }> = [
    // Review Queue — first position, visually primary when actionable
    {
      label: 'Review Queue',
      value: reviewQueueCount,
      icon: Pencil,
      color: hasReviewWork ? 'text-red-600' : 'text-gray-400',
      tooltip: `${summary.needsReviewCount} missing, ${summary.reviewInProgressCount} draft`,
      highlight: hasReviewWork,
      sub: hasReviewWork ? `${summary.needsReviewCount} missing \u00B7 ${summary.reviewInProgressCount} draft` : undefined,
    },
    { label: 'Decisions', value: summary.approvedCount, icon: Target, color: 'text-gray-700 dark:text-gray-300' },
    {
      label: 'Exec Rate',
      value: summary.executionRate !== null ? `${summary.executionRate}%` : '\u2014',
      icon: Percent,
      color: summary.executionRate !== null && summary.executionRate >= 80 ? 'text-emerald-600' : 'text-amber-600',
      tooltip: 'Executed or matched / approved decisions',
    },
    {
      label: 'Avg Lag',
      value: summary.avgLagDays !== null ? `${summary.avgLagDays}d` : '\u2014',
      icon: Timer,
      color: summary.avgLagDays !== null && summary.avgLagDays > 7 ? 'text-amber-600' : 'text-gray-600 dark:text-gray-400',
    },
    {
      label: 'Since Decision',
      value: summary.avgMoveSinceDecision !== null ? formatMovePct(summary.avgMoveSinceDecision) : '\u2014',
      icon: Camera,
      color: summary.avgMoveSinceDecision !== null
        ? summary.avgMoveSinceDecision >= 0 ? 'text-emerald-600' : 'text-red-600'
        : 'text-gray-400',
      /*
       * The sample and the basis, both stated.
       *
       * This tile is coloured green or red like a verdict, and the number is
       * an unweighted mean over whichever rows carry a snapshot -- which the
       * old tooltip said, in a parenthesis, without ever saying how many
       * that was.
       *
       * The basis matters more. It measures against the CAPTURED DECISION
       * PRICE, not against the dated closes the decision tiles now use, and
       * that captured price inherits `baseline?.price || 100` -- the literal
       * 100 when the quote provider was down. LLY filled at a real 1152.44
       * and its tile read roughly +1050%. In a small sample one such row is
       * not a distortion, it is the number.
       *
       * So the tooltip names the basis and the sample, in the same register
       * "Net Impact" already uses when it says "Not exact P&L". Rebuilding
       * this aggregate to measure from closes, as the tiles do, is the real
       * fix: it needs a per-symbol close series for every row in the
       * aggregate, which is a different change, so it is on the founder
       * queue rather than bundled in here.
       */
      tooltip: summary.avgMoveSinceDecisionSampleSize > 0
        ? `Unweighted mean over ${summary.avgMoveSinceDecisionSampleSize} decision${summary.avgMoveSinceDecisionSampleSize === 1 ? '' : 's'} carrying a price snapshot. Measured against the captured decision price, not the dated closes. A snapshot price that was never verified can dominate a small sample.`
        : 'No decisions in this period carry a captured price snapshot, so there is nothing to average.',
    },
    {
      label: 'Net Impact',
      value: summary.netImpactProxy !== null ? formatDollarCompact(summary.netImpactProxy) : '\u2014',
      icon: Scale,
      color: summary.netImpactProxy !== null
        ? summary.netImpactProxy >= 0 ? 'text-emerald-600' : 'text-red-600'
        : 'text-gray-400',
      tooltip: `Size-weighted net impact proxy (${summary.sizedDecisionCount} sized). Not exact P&L.`,
    },
    {
      label: 'Delay Cost',
      value: summary.totalWeightedDelayCost !== null ? formatDollarCompact(-summary.totalWeightedDelayCost) : '\u2014',
      icon: Timer,
      color: summary.totalWeightedDelayCost !== null
        ? summary.totalWeightedDelayCost > 500 ? 'text-red-600' : 'text-gray-600 dark:text-gray-400'
        : 'text-gray-400',
      tooltip: 'Total dollar-equivalent delay cost across sized decisions (proxy)',
    },
    {
      label: 'Result',
      value: summary.positiveResultCount > 0 || summary.negativeResultCount > 0
        ? `${summary.positiveResultCount}\u2191 ${summary.negativeResultCount}\u2193`
        : '\u2014',
      icon: TrendingUp,
      color: summary.positiveResultCount >= summary.negativeResultCount ? 'text-emerald-600' : 'text-red-600',
      tooltip: 'Decisions helping vs hurting (directional proxy)',
    },
  ]

  // Eight metrics across is 48px each on a phone. Two up, then four, then the
  // full row.
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-px bg-gray-200 rounded-lg overflow-hidden border border-gray-200 dark:border-gray-700">
      {tiles.map((t, i) => {
        const Icon = t.icon
        return (
          <div
            key={t.label}
            className={`px-3 py-2.5 ${
              t.highlight ? 'bg-red-50/60' : 'bg-white dark:bg-gray-800'
            } ${i === 0 ? 'border-r-2 border-r-gray-300' : ''}`}
            title={t.tooltip}
          >
            <div className="flex items-center gap-1">
              <Icon className={`w-3.5 h-3.5 ${t.color} opacity-60`} />
              <span className={`text-[9px] font-bold uppercase tracking-wider ${t.highlight ? 'text-red-400' : 'text-gray-400'}`}>{t.label}</span>
            </div>
            <p className={`text-[18px] font-semibold mt-0.5 tabular-nums leading-none ${t.color}`}>
              {t.value}
            </p>
            {t.sub && (
              <p className="text-[9px] text-red-400/80 mt-0.5 leading-none tabular-nums">{t.sub}</p>
            )}
          </div>
        )
      })}
    </div>
  )
}

// ============================================================
// Execution Status Pill (clickable with explanation)
// ============================================================

/**
 * Build a context-specific explanation for why a decision has its execution status.
 */
function getExecStatusExplanation(row: AccountabilityRow): string {
  const sym = row.asset_symbol || 'this asset'
  const portfolio = row.portfolio_name ? ` in ${row.portfolio_name}` : ''
  const daysAgo = row.days_since_decision != null ? `${row.days_since_decision} days ago` : 'recently'
  const approvedDate = row.approved_at ? format(new Date(row.approved_at), 'MMM d') : null

  switch (row.execution_status) {
    case 'executed': {
      const exec = row.matched_executions[0]
      if (!exec) return `Matched to a trade event for ${sym}${portfolio}.`
      const method = exec.match_method === 'explicit_link'
        ? 'directly linked'
        : exec.match_method === 'committed_trade'
        /* Say where the evidence came from. This one is the committed trade
           reporting its own completion, which is the product's record of the
           order -- not a change observed in the book. */
        ? 'recorded on the committed trade, which reports its execution complete'
        : `auto-matched by asset, direction, and timing (${exec.lag_days != null ? `${exec.lag_days}d after approval` : 'fuzzy'})`
      const execDate = format(new Date(exec.event_date), 'MMM d')
      const actionPast: Record<string, string> = {
        initiate: 'bought', add: 'added to', trim: 'trimmed', exit: 'sold',
        reduce: 'reduced', buy: 'bought', sell: 'sold',
        cover: 'covered', short_initiate: 'shorted', rebalance: 'rebalanced', hedge: 'hedged',
      }
      const actionLabel = actionPast[exec.action_type] || exec.action_type
      return `${sym} was ${actionLabel} on ${execDate}${portfolio}. This trade was ${method}.`
    }

    case 'pending': {
      /* A decision with a trade committed against it is waiting on execution,
         not missing one. Decided, committed and executed are three states and
         this copy must not merge the middle one into the first. */
      if (row.committed_execution_status) {
        return `${row.direction.toUpperCase()} ${sym} was approved${approvedDate ? ` on ${approvedDate}` : ''} (${daysAgo}) and a trade is committed${portfolio}, but its execution is not reported complete (status: ${row.committed_execution_status}). Nothing is missing here; the trade is waiting.`
      }
      const window = 30 - (row.days_since_decision ?? 0)
      return `${row.direction.toUpperCase()} ${sym} was approved${approvedDate ? ` on ${approvedDate}` : ''} (${daysAgo}). No trade has been committed and no position change has been detected${portfolio} yet. The system will keep looking for ${window > 0 ? `another ${window} days` : 'a matching trade'}.`
    }

    case 'possible_match': {
      const exec = row.matched_executions[0]
      if (!exec) return `A possible trade was found for ${sym} but needs confirmation.`
      const execDate = format(new Date(exec.event_date), 'MMM d')
      return `A ${exec.action_type} of ${sym} was detected on ${execDate}${portfolio} that looks like it could be this decision, but there's no explicit link. Review and confirm if this is the right trade.`
    }

    case 'unmatched':
      return `${row.direction.toUpperCase()} ${sym} was approved${approvedDate ? ` on ${approvedDate}` : ''} (${daysAgo}), but no trade was ever committed against it and no matching position change has been found${portfolio} after 30 days. This decision may have been skipped, acted on outside the system, or carried out in a different portfolio. You can manually link it to a trade below.`

    case 'not_applicable':
      if (row.stage === 'rejected') {
        const moveNote = row.move_since_decision_pct != null
          ? ` Since then, ${sym} has moved ${row.move_since_decision_pct > 0 ? '+' : ''}${row.move_since_decision_pct.toFixed(1)}%.`
          : ''
        return `This ${row.direction} idea for ${sym} was rejected${approvedDate ? ` on ${approvedDate}` : ''}. No trade was made.${moveNote}`
      }
      if (row.stage === 'deferred') {
        const moveNote = row.move_since_decision_pct != null
          ? ` Since then, ${sym} has moved ${row.move_since_decision_pct > 0 ? '+' : ''}${row.move_since_decision_pct.toFixed(1)}%.`
          : ''
        return `This ${row.direction} idea for ${sym} was deferred${approvedDate ? ` on ${approvedDate}` : ''}, not rejected. No trade was made yet and the recommendation is still open.${moveNote}`
      }
      return `This ${row.direction} idea for ${sym} was cancelled${approvedDate ? ` on ${approvedDate}` : ''} before a decision was reached. No trade was made.`

    default:
      return ''
  }
}

function ExecStatusPill({ status, interactive = false, row }: {
  status: ExecutionMatchStatus
  interactive?: boolean
  row?: AccountabilityRow
}) {
  const [showTip, setShowTip] = useState(false)
  const cfg = EXEC_STATUS_CONFIG[status]

  // For not_applicable, show the actual reason instead of generic "No trade"
  let displayLabel = cfg.label
  let displayColor = cfg.color
  let displayBg = cfg.bgColor
  if (status === 'not_applicable' && row) {
    if (row.stage === 'rejected') {
      displayLabel = 'Not traded'
      displayColor = 'text-gray-500 dark:text-gray-400'
      displayBg = 'bg-gray-100 dark:bg-gray-800'
    } else if (row.stage === 'deferred') {
      // "Not yet traded", not "Not traded": the decision is still open.
      displayLabel = 'Not yet traded'
      displayColor = 'text-amber-700'
      displayBg = 'bg-amber-50'
    } else if (row.stage === 'cancelled') {
      displayLabel = 'Withdrawn'
      displayColor = 'text-gray-400'
      displayBg = 'bg-gray-50 dark:bg-gray-900'
    }
  }

  if (!interactive) {
    return (
      <span className={`text-[9px] font-bold uppercase tracking-wide px-1.5 py-[3px] rounded ${displayColor} ${displayBg}`}>
        {displayLabel}
      </span>
    )
  }

  const explanation = row ? getExecStatusExplanation(row) : ''

  return (
    <span className="relative inline-block">
      <button
        onClick={(e) => { e.stopPropagation(); setShowTip(!showTip) }}
        className={`text-[9px] font-bold uppercase tracking-wide px-1.5 py-[3px] rounded cursor-pointer hover:ring-1 hover:ring-gray-300 transition-shadow ${displayColor} ${displayBg}`}
      >
        {displayLabel}
      </button>
      {showTip && explanation && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setShowTip(false)} />
          <div className="absolute left-0 top-full mt-1 z-50 w-72 bg-white border border-gray-200 rounded-lg shadow-lg p-3 dark:border-gray-700 dark:bg-gray-800">
            <div className="flex items-start gap-2">
              <cfg.icon className={`w-4 h-4 mt-0.5 shrink-0 ${displayColor}`} />
              <div>
                <p className="text-[11px] font-semibold text-gray-900 mb-1 dark:text-white">{displayLabel}</p>
                <p className="text-[10px] text-gray-500 leading-relaxed dark:text-gray-400">{explanation}</p>
              </div>
            </div>
          </div>
        </>
      )}
    </span>
  )
}

// ============================================================
// Decision Table Row (mini scorecard)
// ============================================================

function DecisionRow({
  row,
  intel,
  isSelected,
  onSelect,
  gridClass,
  showPortfolio,
}: {
  row: AccountabilityRow
  intel: DecisionIntelligence
  isSelected: boolean
  onSelect: () => void
  gridClass: string
  showPortfolio: boolean
}) {
  const vd = VERDICT_DISPLAY[intel.verdict]
  const dirCfg = DIRECTION_CONFIG[row.direction] || { color: 'text-gray-600 dark:text-gray-400', bgColor: 'bg-gray-100 dark:bg-gray-800' }

  // Selected rows get a strong primary-tinted treatment so the user
  // can scan back to the row that's driving the right pane without
  // re-finding it. Unselected rows keep urgency-based left-border
  // tinting so red-flag rows still stand out.
  const borderClass = isSelected
    ? 'bg-primary-50 border-l-[4px] border-l-primary-500 ring-1 ring-primary-200 shadow-sm'
    : intel.urgency === 'critical'
      ? `border-l-[4px] ${vd.borderColor} bg-red-50/60 hover:bg-red-50/80`
      : intel.urgency === 'high'
        ? `border-l-[3px] ${vd.borderColor} bg-amber-50/30 hover:bg-amber-50/50`
        : intel.urgency === 'medium'
          ? `border-l-[2px] ${vd.borderColor} hover:bg-gray-50/60`
          : `border-l-[2px] border-l-transparent hover:bg-gray-50/30`

  // Age label with escalation
  const ageDays = intel.ageDays ?? 0
  // Always surface the age, even at 0 days, so the PM can tell fresh
  // decisions apart from ones that simply don't have an age signal.
  // Zero reads as "today" rather than a bare "0d" which looks like
  // an empty-state glitch.
  const ageLabel = ageDays <= 0 ? 'today' : `${ageDays}d`
  const ageIntensity = ageDays >= 30 ? 'text-red-700 font-black' : ageDays >= 21 ? 'text-red-600 font-bold' : ageDays >= 14 ? 'text-amber-600 font-bold' : ageDays >= 7 ? 'text-amber-500' : 'text-gray-400'

  return (
    <div
      onClick={onSelect}
      className={`grid ${gridClass} cursor-pointer transition-colors border-b border-gray-100/80 ${borderClass}`}
    >
      {/* State badge — prefer the per-row `verdictLabel` when present so
          the engine can disambiguate overloaded verdicts (e.g.
          "Executed" vs "Working" both live under verdict='working'
          depending on whether there's a directional signal). */}
      <div className="px-2 py-2 flex items-center">
        <span
          className={`text-[9px] font-bold uppercase tracking-wide px-2 py-[3px] rounded whitespace-nowrap cursor-help ${vd.color} ${vd.bgColor}`}
          title={VERDICT_EXPLANATIONS[intel.verdict]}
        >
          {intel.verdictLabel || vd.label}
        </span>
      </div>

      {/* Age */}
      <div className="py-2 flex items-center">
        {ageLabel ? (
          <span className={`text-[9px] tabular-nums ${ageIntensity}`}>
            {ageLabel}
          </span>
        ) : (
          <span className="text-[9px] text-gray-300">—</span>
        )}
      </div>

      {/* Type (direction) */}
      <div className="px-1 py-2 flex items-center">
        <span className={`text-[9px] font-bold uppercase px-1.5 py-[2px] rounded ${dirCfg.color} ${dirCfg.bgColor}`}>
          {row.direction}
        </span>
      </div>

      {/* Ticker */}
      <div className="px-1 py-2 flex items-center">
        <span className="text-[12px] font-semibold text-gray-900 dark:text-white">{row.asset_symbol || '?'}</span>
      </div>

      {/* Name */}
      <div className="px-1 py-2 flex items-center min-w-0">
        <span className="text-[10px] text-gray-400 truncate">{row.asset_name || ''}</span>
      </div>

      {/* Portfolio — only when viewing all */}
      {showPortfolio && (
        <div className="px-1 py-2 flex items-center min-w-0">
          <span className="text-[10px] text-gray-400 truncate">{row.portfolio_name || '—'}</span>
        </div>
      )}

      {/* Insight column — primaryIssue takes priority for flagged rows
          (so red-flag rationale still leads). For executed rows
          without an issue, the system insight headlines the cell.
          A small colour-coded dot precedes the text so the row's
          tone reads at a glance even before the words register:
          green = positive, red = negative, slate = neutral. */}
      <div className="px-1 py-2 flex items-center gap-1.5 min-w-0">
        {intel.primaryIssue ? (
          <>
            <span className={`flex-shrink-0 w-1.5 h-1.5 rounded-full ${
              intel.urgency === 'critical' ? 'bg-red-500'
              : intel.urgency === 'high' ? 'bg-amber-500'
              : 'bg-gray-300'
            }`} />
            <span
              className={`text-[10px] font-medium truncate ${
                intel.urgency === 'critical' ? 'text-red-600'
                : intel.urgency === 'high' ? 'text-amber-700'
                : 'text-gray-600 dark:text-gray-400'
              }`}
              title={intel.primaryIssue}
            >
              {intel.primaryIssue}
            </span>
          </>
        ) : row.execution_status === 'executed' ? (
          (() => {
            const insight = buildSystemInsight(row)
            const dotClass =
              insight.tone === 'positive' ? 'bg-emerald-500'
              : insight.tone === 'negative' ? 'bg-red-500'
              : 'bg-gray-300'
            const textClass =
              insight.tone === 'positive' ? 'text-emerald-700'
              : insight.tone === 'negative' ? 'text-red-600'
              : 'text-gray-500 dark:text-gray-400'
            return (
              <>
                <span className={`flex-shrink-0 w-1.5 h-1.5 rounded-full ${dotClass}`} />
                <span className={`text-[10px] font-medium truncate ${textClass}`} title={insight.text}>
                  {insight.text}
                </span>
              </>
            )
          })()
        ) : (
          <span className="text-[10px] text-gray-300">—</span>
        )}
      </div>

      {/* P&L (dollars) — split out from the prior combined Result column
          so cash impact has its own home and a PM can sort/scan by
          dollars without parsing a "+5.2% · +$1.2K" composite. */}
      <div className="pl-1 pr-2 py-2 flex items-center justify-end">
        {intel.pnlLabel ? (
          <span className={`text-[11px] font-semibold tabular-nums ${
            intel.resultDirection === 'positive' ? 'text-emerald-600' :
            intel.resultDirection === 'negative' ? 'text-red-600' :
            'text-gray-400'
          }`}>
            {intel.pnlLabel}
          </span>
        ) : (
          <span className="text-[10px] text-gray-300">—</span>
        )}
      </div>

      {/* Return (percent) */}
      <div className="pl-1 pr-2 py-2 flex items-center justify-end">
        {intel.returnLabel ? (
          <span className={`text-[11px] font-semibold tabular-nums ${
            intel.resultDirection === 'positive' ? 'text-emerald-600' :
            intel.resultDirection === 'negative' ? 'text-red-600' :
            'text-gray-400'
          }`}>
            {intel.returnLabel}
          </span>
        ) : (
          <span className="text-[10px] text-gray-300">—</span>
        )}
      </div>

      {/* Action cue */}
      <div className="px-1 py-2 flex items-center">
        {intel.actionNeeded ? (
          <span className={`text-[9px] font-semibold px-1.5 py-[3px] rounded ${
            intel.urgency === 'critical' ? 'text-red-700 bg-red-100 border border-red-200' :
            intel.urgency === 'high' ? 'text-amber-700 bg-amber-50 border border-amber-200' :
            'text-gray-600 bg-gray-100 dark:text-gray-400 dark:bg-gray-800'
          }`}>
            {intel.actionNeeded}
          </span>
        ) : (
          <span className="text-[9px] text-gray-300">—</span>
        )}
      </div>

      {/* Owner */}
      <div className="px-1 py-2 flex items-center min-w-0">
        <span className="text-[10px] text-gray-400 truncate">{row.owner_name || '—'}</span>
      </div>

      {/* Date */}
      <div className="px-1 py-2 flex items-center">
        <span className="text-[9px] text-gray-400 tabular-nums">
          {row.approved_at ? format(new Date(row.approved_at), 'M/d/yy') : format(new Date(row.created_at), 'M/d/yy')}
        </span>
      </div>
    </div>
  )
}

// ============================================================
// Detail Panel
// ============================================================

/** Collapsible section for the Decision Story. Defaults to COLLAPSED
 *  so a freshly-opened detail pane shows a compact, scannable outline.
 *  When a section is missing info that the PM should act on (e.g. no
 *  rationale, no reflection) pass `needsAttention` — the header shows
 *  an amber dot + "Needs info" micro-label so the section surfaces
 *  itself without forcing every panel open by default. */
function StorySection({ icon: Icon, title, children, defaultOpen = false, badge, accentBorder, needsAttention, sectionId }: {
  icon: React.ElementType
  title: string
  children: React.ReactNode
  defaultOpen?: boolean
  badge?: React.ReactNode
  accentBorder?: string
  needsAttention?: boolean
  /** Stable id used by the `outcomes:open-section` CustomEvent so the
   *  Primary Next-Action CTA can route the click into a specific
   *  collapsed section (open it + scroll into view). */
  sectionId?: string
}) {
  const isPhone = useIsMobile()
  const [open, setOpen] = useState(defaultOpen)
  const wrapperRef = React.useRef<HTMLDivElement>(null)

  // Listen for "open this specific section" events — fired by the
  // Primary CTA so a click on "Write initial reasoning" actually
  // expands the relevant section instead of feeling like a no-op.
  React.useEffect(() => {
    if (!sectionId) return
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail
      if (detail?.sectionId !== sectionId) return
      setOpen(true)
      requestAnimationFrame(() => {
        wrapperRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
    }
    window.addEventListener('outcomes:open-section', handler as EventListener)
    return () => window.removeEventListener('outcomes:open-section', handler as EventListener)
  }, [sectionId])

  // Broadcast every open transition so listeners (e.g. the pilot
  // Outcomes Get Started banner's step 2 = "Review why the decision
  // was made") can mark themselves done without prop wiring.
  React.useEffect(() => {
    if (!sectionId || !open) return
    try {
      window.dispatchEvent(new CustomEvent('outcomes:section-opened', {
        detail: { sectionId },
      }))
    } catch { /* ignore */ }
  }, [open, sectionId])

  /*
   * Phone: one card per section. The desktop header is an 11px uppercase label
   * on a 40px row, which on a phone is both hard to read and a small target.
   * Here the title is a real heading, the whole row is at least 52px, and
   * "Needs info" sits under the title instead of competing with the badge for
   * the same line. The body gets `outcomes-phone-body`, which lifts the
   * desktop-sized type and gives its buttons a 44px target (index.css).
   */
  if (isPhone) {
    return (
      <div
        ref={wrapperRef}
        data-section-id={sectionId}
        className="mx-3 mt-3 rounded-xl border border-gray-200 bg-white overflow-hidden dark:border-gray-700 dark:bg-gray-800"
      >
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="w-full min-h-[52px] px-4 py-3 flex items-center gap-3 text-left active:bg-gray-50 dark:active:bg-gray-700/50"
        >
          <Icon className={`w-4 h-4 shrink-0 ${needsAttention ? 'text-amber-500' : 'text-gray-400'}`} />
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-semibold leading-snug text-gray-900 dark:text-white">{title}</span>
            {needsAttention && (
              <span className="mt-0.5 flex items-center gap-1.5 text-[12px] text-amber-700 dark:text-amber-400">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                Needs info
              </span>
            )}
          </span>
          {badge && <span className="outcomes-phone-badge shrink-0 max-w-[40%] truncate">{badge}</span>}
          <ChevronDown className={clsx('w-4 h-4 shrink-0 text-gray-400 transition-transform', open && 'rotate-180')} />
        </button>
        {open && (
          <div className="outcomes-phone-body px-4 pt-3 pb-4 border-t border-gray-100 dark:border-gray-700/60">
            {children}
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      ref={wrapperRef}
      data-section-id={sectionId}
      className={`border-b border-gray-100 dark:border-gray-800 ${accentBorder ? `border-l-2 ${accentBorder}` : ''}`}
    >
      <button
        onClick={() => setOpen(!open)}
        className="w-full px-4 py-3 flex items-center gap-2 hover:bg-gray-50/50 transition-colors text-left"
      >
        {open ? <ChevronDown className="w-3.5 h-3.5 text-gray-400" /> : <ChevronRight className="w-3.5 h-3.5 text-gray-400" />}
        <Icon className={`w-4 h-4 ${needsAttention ? 'text-amber-500' : 'text-gray-400'}`} />
        <span className="text-[11px] font-bold uppercase tracking-wider text-gray-500 flex-1 dark:text-gray-400">{title}</span>
        {needsAttention && (
          <span
            className="inline-flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wider text-amber-600 bg-amber-50 border border-amber-200 px-1.5 py-[2px] rounded"
            title="This section is missing information you may want to add."
          >
            <span className="w-1 h-1 rounded-full bg-amber-500" />
            Needs info
          </span>
        )}
        {badge}
      </button>
      {open && <div className="px-4 pb-3.5">{children}</div>}
    </div>
  )
}

/** Empty state for missing data */
function EmptyField({ text }: { text: string }) {
  /* gray-300 on white is about 1.6:1 — legible on a desk, not outdoors on a
     phone, which is where this copy is read. gray-400 clears the same bar
     every other empty state in the panel already uses. */
  return <p className="text-[10px] text-gray-400 italic dark:text-gray-500">{text}</p>
}

/** Inline composer for attaching a thesis to an idea after the fact.
 *  Shows a collapsed "+ Add thesis" button by default. Expanding reveals
 *  a direction selector (bull / bear / neutral), a rationale textarea,
 *  and a save button. Used to retrofit context onto discretionary trades
 *  where no thesis existed at commit time. */
function AddThesisForm({ decisionId }: { decisionId: string }) {
  const { user } = useAuth()
  const addThesis = useAddThesis()
  const [open, setOpen] = useState(false)
  const [direction, setDirection] = useState<'bull' | 'bear' | 'neutral'>('bull')
  const [rationale, setRationale] = useState('')
  const [error, setError] = useState<string | null>(null)

  const canSubmit = !!user && rationale.trim().length > 0 && !addThesis.isPending

  const handleSubmit = () => {
    if (!user) { setError('Sign in required'); return }
    if (!rationale.trim()) { setError('Add a rationale'); return }
    setError(null)
    addThesis.mutate(
      { decisionId, userId: user.id, direction, rationale: rationale.trim() },
      {
        onSuccess: () => { setRationale(''); setOpen(false) },
        onError: (e: any) => setError(e?.message || 'Failed to save thesis'),
      },
    )
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="mt-3 inline-flex items-center gap-1 text-[10px] font-semibold text-primary-600 hover:text-primary-700 transition-colors"
      >
        + Add thesis
      </button>
    )
  }

  const directions: Array<{ key: 'bull' | 'bear' | 'neutral'; label: string; cls: string }> = [
    { key: 'bull',    label: 'Bull',    cls: 'bg-emerald-100 text-emerald-700 border-emerald-300' },
    { key: 'bear',    label: 'Bear',    cls: 'bg-red-100 text-red-700 border-red-300' },
    { key: 'neutral', label: 'Neutral', cls: 'bg-gray-100 text-gray-600 border-gray-300 dark:border-gray-600 dark:text-gray-400 dark:bg-gray-800' },
  ]

  return (
    <div className="mt-3 rounded border border-gray-200 bg-gray-50/40 p-2.5 space-y-2 dark:border-gray-700">
      <div className="flex items-center gap-1.5">
        {directions.map(d => (
          <button
            key={d.key}
            onClick={() => setDirection(d.key)}
            className={`text-[9px] font-bold uppercase tracking-wider px-2 py-[3px] rounded border transition-colors ${
              direction === d.key
                ? d.cls
                : 'bg-white text-gray-400 border-gray-200 hover:border-gray-300 dark:border-gray-700 dark:bg-gray-800'
            }`}
            type="button"
          >
            {d.label}
          </button>
        ))}
      </div>
      <textarea
        value={rationale}
        onChange={(e) => { setRationale(e.target.value); if (error) setError(null) }}
        rows={3}
        placeholder="Why this view? What drives the direction?"
        className="w-full px-2 py-1.5 rounded border border-gray-200 bg-white text-[11px] text-gray-800 placeholder:text-gray-400 focus:outline-none focus:ring-1 focus:ring-primary-300 resize-none dark:border-gray-700 dark:text-gray-100 dark:bg-gray-800"
        disabled={addThesis.isPending}
      />
      {error && (
        <p className="text-[10px] text-red-600">{error}</p>
      )}
      <div className="flex items-center justify-end gap-2">
        <button
          onClick={() => { setOpen(false); setRationale(''); setError(null) }}
          className="text-[10px] text-gray-500 hover:text-gray-700 dark:hover:text-gray-200 dark:text-gray-400"
          type="button"
          disabled={addThesis.isPending}
        >
          Cancel
        </button>
        <button
          onClick={handleSubmit}
          disabled={!canSubmit}
          className="text-[10px] font-semibold px-2.5 py-1 rounded bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-40"
          type="button"
        >
          {addThesis.isPending ? 'Saving…' : 'Save thesis'}
        </button>
      </div>
    </div>
  )
}

/** Rationale field row */
function RationaleField({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value) return null
  return (
    <div className="mb-2">
      <div className="text-[9px] font-semibold uppercase tracking-wider text-gray-400 mb-0.5">{label}</div>
      <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap dark:text-gray-300">{value}</p>
    </div>
  )
}

// =============================================================================
// System-guided review surfaces.
//
// Replaces the previous manual-grading "Decision Quality" panel. Product
// principle: the system thinks, the user reacts. Tesseract observes
// what happened, suggests what to consider, and offers a light place
// for the PM to record their take — no Good/Mixed/Bad self-rating.
//
// Five components in this block:
//   - SystemInsightSection      → one-line interpretation of the outcome
//   - ConsiderationsSection     → 2–3 contextual prompts to think about
//   - YourReflectionSection     → minimal user input (thesis call + note)
//   - SuggestedActionsSection   → small CTAs (follow-up idea, prompt, etc.)
//
// All four sit between OutcomeSection and LessonsSection in DetailPanel.
// Persistence reuses `decision_reviews`: thesis_played_out + process_note.
// decision_quality and sizing_quality remain in the schema for future
// system-derived use but are no longer exposed as user inputs.
// =============================================================================

const TONE_RAIL: Record<InsightTone, { rail: string; bg: string; icon: string }> = {
  positive: { rail: 'border-l-emerald-400', bg: 'bg-emerald-50/40', icon: 'text-emerald-600' },
  negative: { rail: 'border-l-red-400',     bg: 'bg-red-50/40',     icon: 'text-red-600'     },
  neutral:  { rail: 'border-l-slate-300',   bg: 'bg-slate-50/40',   icon: 'text-slate-500'   },
}

/** Tone class lookup for the System Assessment badge. Keeps the
 *  pill colour tightly coupled to the assessment so green / red /
 *  slate signal at a glance which way the system reads the row. */
const ASSESSMENT_TONE: Record<AssessmentLabel, string> = {
  'Aligned with intent':     'bg-emerald-50 text-emerald-700 border-emerald-200',
  'Conviction rewarded':     'bg-emerald-50 text-emerald-700 border-emerald-200',
  'Risk reduced as planned': 'bg-emerald-50 text-emerald-700 border-emerald-200',
  'Outcome diverged':        'bg-red-50 text-red-700 border-red-200',
  'Left upside on table':    'bg-red-50 text-red-700 border-red-200',
  'Potential timing issue':  'bg-amber-50 text-amber-700 border-amber-200',
  'Too early to assess':     'bg-slate-50 text-slate-600 border-slate-200',
}

/** System Insight banner — a compact, tone-coloured block used inside
 *  the Result section. Renders three things stacked:
 *    1. Observation (one sentence) — what happened.
 *    2. Conclusion (one sentence) — what the system thinks it means.
 *    3. Assessment badge — distilled 2–4 word verdict.
 *  The conclusion line is what gives the panel its "diagnostic" feel:
 *  the PM gets the system's takeaway, not just a description. */
function InsightBanner({ row }: { row: AccountabilityRow }) {
  const insight = useMemo(() => buildSystemInsight(row), [row])
  const assessment = useMemo(() => buildAssessment(row), [row])
  const tone = TONE_RAIL[insight.tone]
  return (
    <div className={`rounded-md border-l-2 ${tone.rail} ${tone.bg} px-2.5 py-2`}>
      <div className="flex items-center gap-1.5 mb-1">
        <Sparkles className={`w-3 h-3 ${tone.icon}`} />
        <span className="text-[9px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">System Insight</span>
      </div>
      <p className="text-[12px] leading-snug font-medium text-gray-800 dark:text-gray-100">{insight.text}</p>
      {insight.conclusion && (
        <p className="text-[11px] leading-snug text-gray-600 mt-1 flex gap-1 dark:text-gray-400">
          <span className="text-gray-400 flex-shrink-0">→</span>
          <span>{insight.conclusion}</span>
        </p>
      )}
      <div className="mt-1.5">
        <span
          className={`inline-flex items-center text-[9px] font-bold uppercase tracking-wider px-1.5 py-[2px] rounded border ${ASSESSMENT_TONE[assessment]}`}
        >
          {assessment}
        </span>
      </div>
    </div>
  )
}

/** Things to Consider — 2–3 prompts tailored to action × result.
 *  Rendered as a quiet bulleted list, no card chrome, so it reads
 *  as a follow-up to the System Insight rail above rather than a
 *  separate section. */
function ConsiderationsSection({ row, embedded = false }: { row: AccountabilityRow; embedded?: boolean }) {
  const items = useMemo(() => buildConsiderations(row), [row])
  if (items.length === 0) return null
  return (
    <div className={embedded ? 'pt-3 border-t border-gray-100 dark:border-gray-800' : 'mx-4 mt-4 mb-1.5 px-2.5 pt-3 border-t border-gray-100 dark:border-gray-800'}>
      <div className="flex items-center gap-1.5 mb-1.5">
        <HelpCircle className="w-3 h-3 text-gray-400" />
        <span className="text-[9px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">Things to consider</span>
      </div>
      <ul className="space-y-0.5">
        {items.map((q, i) => (
          <li key={i} className="text-[11px] leading-snug text-gray-600 flex gap-1.5 dark:text-gray-400">
            <span className="text-gray-300 mt-0.5">·</span>
            <span>{q}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** "How did the thesis evolve?" — observational language, not
 *  grading. Schema values stay stable (yes / partial / no / unknown);
 *  only the user-facing labels change. */
const REFLECTION_THESIS_OPTIONS: Array<{ value: ThesisOutcome; label: string }> = [
  { value: 'yes', label: 'On track' },
  { value: 'partial', label: 'Partially on track' },
  { value: 'no', label: 'Off track' },
  { value: 'unknown', label: 'Too early' },
]

/** Your Reflection — the only user-input area. Two light fields:
 *  thesis-played-out (segmented) and a short reflection note. Both
 *  are optional; persisting any value flips the row's verdict to
 *  "Reviewed". */
// =============================================================================
// Reflections — single merged surface that replaces the prior
// "Your Reflection" + "What We Learned" sections.
//
// The two sections were functionally overlapping: structured review
// (decision_reviews: thesis_played_out + process_note) on one side,
// freeform thread (decision_reflections: multi-entry notes) on the
// other. Side-by-side they read as the same prompt asked twice. The
// merged section keeps both data sources but presents them as one
// focused block: the structured "how did the thesis evolve" + a
// short note up top, then the running thread of additional notes
// underneath. Single sectionId="reflection" so the "Add a
// reflection" CTA in NextStepsSection can pop it open.
// =============================================================================

function ReflectionsSection({ row, intel }: { row: AccountabilityRow; intel: DecisionIntelligence }) {
  const { user } = useAuth()
  const toast = useToast()
  const { data: review, isLoading: reviewLoading } = useDecisionReview(row.decision_id)
  const upsert = useUpsertDecisionReview()
  const { data: threadData, isLoading: threadLoading } = useDecisionReflections(row.decision_id)
  const addReflection = useAddReflection()

  const [threadDraft, setThreadDraft] = useState('')

  const reflections = threadData?.reflections || []
  const acceptedTradeId = threadData?.acceptedTradeId || null
  const decisionRequestId = threadData?.decisionRequestId || null
  const canAddThreadEntry = !!(acceptedTradeId || decisionRequestId)
  const isPassed = row.category === 'passed'
  // Only gate on threadLoading — reviewLoading shouldn't hang the
  // reflections list. The structured review buttons (How did the
  // thesis evolve?) gracefully no-op when `review` is undefined and
  // light up the moment it lands.
  const isLoading = threadLoading

  const hasReflected = !!review?.thesis_played_out
    || !!(review?.process_note || '').trim()
    || reflections.length > 0
  // Surface the amber dot when the user hasn't reflected yet on a row
  // the engine flags as monitoring or needs_context.
  const needsReflection =
    !hasReflected && (intel.verdict === 'evaluate' || intel.verdict === 'needs_review' || intel.verdict === 'hurting')

  // Scopes the memory event to the org, which its RLS policy requires.
  const { currentOrgId } = useOrganization()

  const persist = (patch: { thesis_played_out?: ThesisOutcome | null; process_note?: string | null }) => {
    if (!user?.id) return
    upsert.mutate(
      {
        decisionId: row.decision_id,
        userId: user.id,
        patch: {
          decision_quality: review?.decision_quality ?? null,
          sizing_quality: review?.sizing_quality ?? null,
          thesis_played_out: patch.thesis_played_out !== undefined ? patch.thesis_played_out : (review?.thesis_played_out ?? null),
          process_note: patch.process_note !== undefined ? patch.process_note : (review?.process_note ?? null),
        },
        /*
         * Which table `decision_id` points at.
         *
         * It is polymorphic, and (source, category) is what disambiguates it:
         * a discretionary row's id is a `portfolio_trade_events` id, an acted
         * row's is a `trade_queue_items` id, and a passed row's is a
         * `decision_requests` id. The row knows; the writer must not guess.
         */
        subjectType: row.source === 'discretionary' ? 'trade'
          : row.category === 'passed' ? 'decision'
          : 'idea',
        organizationId: currentOrgId,
        /* So the conclusion is reachable from the asset and the portfolio.
         * Both `decision.reviewed` rows in production carry an empty
         * `related`, which is why "what have we learned about this name"
         * could not be asked of the event log. */
        assetId: row.asset_id,
        portfolioId: row.portfolio_id,
      },
    )
  }

  const handleAddThreadEntry = () => {
    if (!threadDraft.trim() || !user?.id) return
    if (!canAddThreadEntry) {
      // Surface the gate to the user instead of silently no-op'ing.
      toast.error(
        'Reflections need a decision context',
        "This decision isn't linked to an accepted trade or decision request yet — try again from a row in your Trade Book."
      )
      return
    }
    const draft = threadDraft.trim()
    addReflection.mutate(
      {
        acceptedTradeId,
        decisionRequestId,
        userId: user.id,
        content: draft,
      },
      {
        onSuccess: () => {
          toast.success('Reflection posted')
        },
        onError: (err: any) => {
          // Restore the draft so the user can retry without retyping.
          setThreadDraft(draft)
          toast.error('Could not post reflection', err?.message || 'Please try again.')
        },
      },
    )
    setThreadDraft('')
  }

  // Composite badge: "Reviewed" wins (the structured review is the
  // primary signal); a count badge takes over when only thread
  // entries exist.
  const badge = (() => {
    if (review?.thesis_played_out || (review?.process_note || '').trim()) {
      return (
        <span className="text-[8px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
          Reviewed
        </span>
      )
    }
    if (reflections.length > 0) {
      return (
        <span className="text-[8px] font-medium px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-600">
          {reflections.length}
        </span>
      )
    }
    return undefined
  })()

  const threadPlaceholder = isPassed
    ? 'In hindsight, was passing the right call? What did you learn that would change the next decision?'
    : 'What did you learn? What should you do differently next time?'

  return (
    <StorySection
      icon={Pencil}
      title="Reflections"
      defaultOpen={false}
      sectionId="reflection"
      needsAttention={needsReflection}
      badge={badge}
    >
      {isLoading ? (
        <p className="text-[10px] text-gray-400 dark:text-gray-500">Loading…</p>
      ) : (
        <div className="space-y-4">
          {/* ── Structured review (decision_reviews) ───────────── */}
          <div className="space-y-3">
            {/* Thesis evolution — single segmented row, four
                observational choices, auto-save on click. */}
            <div className="space-y-1">
              <div className="text-[9px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">How did the thesis evolve?</div>
              <div className="flex flex-wrap gap-1">
                {REFLECTION_THESIS_OPTIONS.map(opt => {
                  const selected = review?.thesis_played_out === opt.value
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={upsert.isPending}
                      onClick={() => persist({ thesis_played_out: opt.value })}
                      className={`text-[10px] font-semibold px-2 py-1 rounded border transition-colors ${
                        selected
                          ? 'border-primary-400 bg-primary-50 text-primary-700 ring-2 ring-primary-200'
                          : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 dark:border-gray-700 dark:text-gray-400 dark:bg-gray-800'
                      } ${upsert.isPending ? 'opacity-60 cursor-not-allowed' : ''}`}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
            </div>

            {upsert.isError && (
              <p className="text-[10px] text-red-600">Failed to save. {(upsert.error as any)?.message || ''}</p>
            )}
          </div>

          {/* ── Reflection notes — comment-feed style ───────────
              Single feed of dated entries (decision_reflections),
              with the prior single `process_note` from
              decision_reviews shown as a synthetic first entry so
              older sessions' notes don't disappear. New entries
              always go into the thread. */}
          {(reflections.length > 0 || (review?.process_note || '').trim() || canAddThreadEntry || (isPassed && row.decision_note)) && (
            <div className="space-y-2 pt-3 border-t border-gray-100 dark:border-gray-800">
              <div className="text-[9px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                Reflection notes
                {reflections.length > 0 && (
                  <span className="text-gray-400 normal-case font-normal ml-1.5">({reflections.length})</span>
                )}
              </div>

              {/* Synthetic first entry — older "process_note" from
                  decision_reviews when one exists. Read-only (the
                  user can append new notes via the composer below
                  to keep the feed append-only and audited). */}
              {(review?.process_note || '').trim() && (
                <div className="flex gap-2.5">
                  <div className="w-5 h-5 rounded-full bg-emerald-50 flex items-center justify-center flex-shrink-0 mt-0.5">
                    <Pencil className="w-3 h-3 text-emerald-500" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap dark:text-gray-300">{review!.process_note}</p>
                    <p className="text-[9px] text-gray-400 mt-0.5">
                      Initial reflection
                      {review?.created_at && (
                        <> &middot; {format(new Date(review.created_at), 'MMM d')}</>
                      )}
                    </p>
                  </div>
                </div>
              )}

              {reflections.length > 0 && (
                <div className="space-y-3">
                  {reflections.map(r => (
                    <div key={r.id} className="flex gap-2.5">
                      <div className="w-5 h-5 rounded-full bg-indigo-50 flex items-center justify-center flex-shrink-0 mt-0.5">
                        <User className="w-3 h-3 text-indigo-400" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap dark:text-gray-300">{r.content}</p>
                        <p className="text-[9px] text-gray-400 mt-0.5">
                          {r.user_name} &middot; {format(new Date(r.created_at), 'MMM d')}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Decision note from rejection/deferral (for passed decisions) */}
              {isPassed && row.decision_note && reflections.length === 0 && !(review?.process_note || '').trim() && (
                <div className="rounded-md bg-gray-50 border border-gray-100 px-3 py-2.5 dark:border-gray-800 dark:bg-gray-900">
                  <div className="text-[9px] font-semibold uppercase tracking-wider text-gray-400 mb-1">Decision note</div>
                  <p className="text-[11px] text-gray-600 leading-relaxed dark:text-gray-400">{row.decision_note}</p>
                </div>
              )}

              {canAddThreadEntry && (
                <div className="pt-1">
                  <textarea
                    value={threadDraft}
                    onChange={e => setThreadDraft(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleAddThreadEntry() } }}
                    placeholder={threadPlaceholder}
                    rows={2}
                    className="w-full text-[11px] px-2.5 py-1.5 rounded-md border border-gray-200 bg-white text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-1 focus:ring-indigo-400 leading-relaxed resize-none dark:border-gray-700 dark:text-white dark:bg-gray-800"
                  />
                  {threadDraft.trim() && (
                    <div className="flex flex-wrap items-center gap-2 mt-1.5">
                      <button
                        onClick={handleAddThreadEntry}
                        disabled={addReflection.isPending}
                        className="px-3 py-1.5 text-[11px] font-semibold rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 transition-colors"
                      >
                        {addReflection.isPending ? 'Saving…' : 'Post note'}
                      </button>
                      <button onClick={() => setThreadDraft('')} className="text-[10px] text-gray-500 hover:text-gray-700 dark:hover:text-gray-200 dark:text-gray-400">Cancel</button>
                      <span className="text-[9px] text-gray-300 ml-auto max-md:hidden">Enter to save, Shift+Enter for new line</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </StorySection>
  )
}

/** Map a SuggestedAction.key to the CustomEvent type the parent shell
 *  listens for. Keeping the mapping centralised so adding a new key
 *  in `decision-insights` is a one-spot change. */
const ACTION_EVENT: Record<SuggestedAction['key'], string> = {
  'create-followup': 'outcomes:create-followup-idea',
  'update-thesis':   'outcomes:update-thesis',
  'prompt-teammate': 'outcomes:prompt-from-outcome',
  'revisit-position': 'outcomes:revisit-position',
  'add-note':        'outcomes:add-note',
}

/** PrimaryNextActionCTA — the single highlighted "next move" button
 *  that lives in the always-visible primary block, directly under
 *  the System Insight. Pulls the first primary action from
 *  `buildSuggestedActions` so the PM sees one clear action without
 *  scanning the lifecycle. The fuller SuggestedActions list (with
 *  secondaries) still renders down in the tertiary block. */
/** Map a SuggestedAction.key to the section id the click should
 *  open as a fallback when no global listener is registered. Keeps
 *  the Primary CTA from feeling like a no-op even before downstream
 *  flows are wired. */
const ACTION_FALLBACK_SECTION: Partial<Record<SuggestedAction['key'], string>> = {
  'add-note': 'thesis',
  'update-thesis': 'thesis',
}

function PrimaryNextActionCTA({ row, embedded = false }: { row: AccountabilityRow; embedded?: boolean }) {
  const actions = useMemo(() => buildSuggestedActions(row), [row])
  const primary = actions.find(a => a.primary) ?? actions[0]
  if (!primary) return null
  const handleClick = () => {
    window.dispatchEvent(new CustomEvent(ACTION_EVENT[primary.key], {
      detail: {
        assetId: row.asset_id,
        assetSymbol: row.asset_symbol,
        sourceDecisionId: row.decision_id,
        label: primary.label,
      },
    }))
    // Fallback — open + scroll the most relevant collapsed section
    // so the click feels meaningful even when no downstream
    // listener is registered for the action's primary event.
    const sectionId = ACTION_FALLBACK_SECTION[primary.key]
    if (sectionId) {
      window.dispatchEvent(new CustomEvent('outcomes:open-section', {
        detail: { sectionId },
      }))
    }
  }
  return (
    <div className={embedded ? undefined : 'px-4 pb-3'}>
      <button
        type="button"
        onClick={handleClick}
        className="w-full flex items-start gap-2 px-3 py-2 rounded-md border border-primary-300 bg-primary-50 text-primary-700 hover:bg-primary-100 transition-colors text-left"
      >
        <Zap className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <div className="text-[8px] font-bold uppercase tracking-wider opacity-70 leading-tight">Next action</div>
          <div className="text-[12px] font-semibold leading-snug" title={primary.label}>
            {primary.label}
          </div>
        </div>
        <ArrowRight className="w-3.5 h-3.5 flex-shrink-0 opacity-70 mt-0.5" />
      </button>
    </div>
  )
}

/** Suggested next action — contextual CTAs sourced from
 *  `buildSuggestedActions(row)`. Labels are decision-specific
 *  ("Re-enter META on weakness", "Take partial gains on AAPL")
 *  instead of generic. Each click dispatches a CustomEvent on
 *  `window` so the dashboard shell can wire downstream flows. */
function SuggestedActionsSection({ row, embedded = false }: { row: AccountabilityRow; embedded?: boolean }) {
  const actions = useMemo(() => buildSuggestedActions(row), [row])
  if (actions.length === 0) return null

  const fire = (a: SuggestedAction) => {
    window.dispatchEvent(new CustomEvent(ACTION_EVENT[a.key], {
      detail: {
        assetId: row.asset_id,
        assetSymbol: row.asset_symbol,
        sourceDecisionId: row.decision_id,
        label: a.label,
      },
    }))
  }

  return (
    <div className={embedded ? 'pt-3 border-t border-gray-100 dark:border-gray-800' : 'mx-4 my-2 rounded-md border border-gray-100 bg-gray-50/50 px-3 py-2 dark:border-gray-800'}>
      <div className="flex items-center gap-1.5 mb-1">
        <Zap className="w-3 h-3 text-primary-500" />
        <span className="text-[9px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">Suggested next action</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {actions.map((a, i) => (
          <button
            key={i}
            type="button"
            onClick={() => fire(a)}
            className={`text-[10px] font-semibold px-2.5 py-1 rounded border transition-colors ${
              a.primary
                ? 'border-primary-300 bg-primary-50 text-primary-700 hover:bg-primary-100'
                : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300 dark:border-gray-700 dark:text-gray-300 dark:bg-gray-800'
            }`}
            title={a.label}
          >
            {a.label}
          </button>
        ))}
      </div>
    </div>
  )
}

// LessonsSection has been merged into ReflectionsSection above.
// Keeping the section split made the reflection moment feel diffuse —
// the same prompt asked twice in two different surfaces.

/** Loop footer — small horizontal "Idea → Decision → Execution →
 *  Outcome" strip rendered at the bottom of the detail panel. The
 *  current row's stage is highlighted so the PM can see at a glance
 *  where this decision sits in the loop without parsing the full
 *  lifecycle stack above. Replaces the previous pilot-only italic
 *  hint with a structural cue everyone benefits from. */
function LoopFooter({ row }: { row: AccountabilityRow }) {
  // Map the row to a current loop stage. Outcome is "active" once
  // there's a result direction (positive / negative); if a reflection
  // exists we mark the loop ✓ to communicate "fully closed".
  const stages: Array<{ key: 'idea' | 'decision' | 'execution' | 'outcome'; label: string }> = [
    { key: 'idea',      label: 'Idea' },
    { key: 'decision',  label: 'Decision' },
    { key: 'execution', label: 'Execution' },
    { key: 'outcome',   label: 'Outcome' },
  ]

  let currentStage: 'idea' | 'decision' | 'execution' | 'outcome' = 'idea'
  // Both are answers given AT the decision step, so the chain stops there.
  if (row.stage === 'rejected' || row.stage === 'deferred') {
    currentStage = 'decision'
  } else if (row.execution_status === 'executed' || row.execution_status === 'possible_match') {
    currentStage = 'outcome'
  } else if (row.stage === 'approved') {
    currentStage = 'execution'
  } else if (row.rationale_text || row.stage) {
    currentStage = 'decision'
  }

  const closed =
    row.execution_status === 'executed' &&
    (row.result_direction === 'positive' || row.result_direction === 'negative')

  const stageIndex = stages.findIndex(s => s.key === currentStage)

  return (
    <div className="px-4 py-2.5 border-t border-gray-100 bg-gray-50/40 dark:border-gray-800">
      <div className="flex items-center gap-1 text-[10px]">
        {stages.map((s, i) => {
          const passed = i < stageIndex
          const active = i === stageIndex
          return (
            <React.Fragment key={s.key}>
              <span
                className={`font-semibold ${
                  active ? 'text-gray-900 dark:text-white' : passed ? 'text-gray-500 dark:text-gray-400' : 'text-gray-300'
                }`}
              >
                {s.label}
              </span>
              {i < stages.length - 1 && (
                <span className={passed || active ? 'text-gray-400' : 'text-gray-200'}>→</span>
              )}
            </React.Fragment>
          )
        })}
        {closed && <span className="text-emerald-600 font-bold ml-1">✓</span>}
      </div>
    </div>
  )
}

/** Exported for the phone layout test only; the page is its one caller. */
/**
 * A placeholder for a story field that has not arrived yet.
 *
 * The alternative — which is what shipped — was to render "No thesis
 * recorded." while the fetch was still in flight, because `story` is
 * undefined until it lands. That is a false statement about the user's own
 * decision, and on a phone the window is seconds rather than a frame.
 * Skeleton bars say "not yet" where the sentence said "never".
 */
function StoryLoadingLine() {
  return (
    <div data-slot="story-loading" className="space-y-1.5 py-0.5">
      {/* aria-hidden on the bars only — a sibling carries the announcement,
          since aria-hidden would suppress a child too. */}
      <div aria-hidden className="h-2.5 w-3/4 animate-pulse rounded bg-gray-100 dark:bg-gray-700" />
      <div aria-hidden className="h-2.5 w-1/2 animate-pulse rounded bg-gray-100 dark:bg-gray-700" />
      <span className="sr-only">Loading…</span>
    </div>
  )
}

export function DetailPanel({
  row,
  onClose,
  onSelectDecision,
}: {
  row: AccountabilityRow
  onClose: () => void
  /** Phone only: the chart renders inside the panel there, and a tap on a
   *  decision marker selects that decision. */
  onSelectDecision?: (decisionId: string) => void
}) {
  const isPhone = useIsMobile()
  // Phone: the chart is opt-in. It used to be pinned under the panel at
  // ~270px, which on a 844px screen left the story less than half of it.
  // Kept across decision changes (a marker tap should not hide the chart it
  // came from); the panel unmounting on close resets it.
  const [chartOpen, setChartOpen] = useState(false)
  // The chart's metric and range live here, not in the chart, so hiding and
  // re-showing the chart keeps them. null range = the data's default.
  const [chartMetric, setChartMetric] = useState<OverlayField>('shares')
  const [chartRange, setChartRange] = useState<ChartRange | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const dirCfg = DIRECTION_CONFIG[row.direction] || { color: 'text-gray-600 dark:text-gray-400', bgColor: 'bg-gray-100 dark:bg-gray-800' }
  const baseIntel = inferDecisionIntelligence(row)

  // Read the user's reflection so the header verdict matches the
  // promoted state shown in the row — once a reflection is captured
  // (thesis call or note) the badge promotes "Monitoring" → "Reviewed"
  // without a refetch round-trip.
  const { data: review } = useDecisionReview(row.decision_id)
  const intel: DecisionIntelligence = useMemo(() => {
    const hasReflection = !!review?.thesis_played_out || !!(review?.process_note || '').trim()
    if (!hasReflection) return baseIntel
    if (baseIntel.verdict === 'evaluate' || baseIntel.verdict === 'working') {
      return { ...baseIntel, verdict: 'resolved', verdictLabel: 'Reviewed', actionNeeded: 'View review', urgency: 'none' }
    }
    if (baseIntel.verdict === 'hurting') {
      return { ...baseIntel, actionNeeded: 'View review', urgency: 'medium' }
    }
    return baseIntel
  }, [baseIntel, review?.thesis_played_out, review?.process_note])
  const vd = VERDICT_DISPLAY[intel.verdict]

  // Fetch the full decision story (theses, recommendation, acceptance, rationale, research)
  const firstExecId = row.matched_executions?.[0]?.event_id || null
  const { data: story, isLoading: storyLoading } = useDecisionStory(row.decision_id, firstExecId)

  // Header meta — computed once so the JSX stays clean. Age reads
  // "today" at 0 days rather than a glitchy "0d".
  const ageDays = intel.ageDays ?? 0
  const ageLabel = ageDays <= 0 ? 'today' : `${ageDays}d`
  const headerTone =
    intel.urgency === 'critical'
      ? 'border-red-300 bg-red-50/40'
      : intel.urgency === 'high'
        ? 'border-amber-200 bg-amber-50/30'
        : 'border-gray-200 dark:border-gray-700'
  const resultColor =
    intel.resultDirection === 'positive'
      ? 'text-emerald-600'
      : intel.resultDirection === 'negative'
        ? 'text-red-600'
        : 'text-gray-400'

  return (
    <div className="h-full flex flex-col bg-white dark:bg-gray-800">
      {/* ── Header: identity + verdict + result + action ─────────────
          Single dense block so the reader sees "what is this, how is
          it doing, what's next" without scanning through card chrome.
          Each element renders only when it carries information —
          blank fields don't reserve space. */}
      {isPhone ? (
        /* Phone header: identity on two wrapping lines instead of one
           truncating one (the asset name and portfolio were cut to a few
           letters at 390px), a 44px close, and the chart toggle. The state
           summary moves into the Summary card below. */
        <div className={`px-4 pt-2 pb-3 border-b shrink-0 ${headerTone}`}>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1 pt-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className={`text-[11px] font-bold uppercase tracking-wide px-2 py-0.5 rounded ${dirCfg.color} ${dirCfg.bgColor}`}>
                  {row.direction}
                </span>
                <span className="text-[20px] font-semibold leading-tight text-gray-900 break-all dark:text-white">{row.asset_symbol}</span>
                {intel.resultLabel && (
                  <span className={`text-[18px] font-black tabular-nums leading-tight ${resultColor}`}>{intel.resultLabel}</span>
                )}
              </div>
              <p className="mt-1 text-[13px] leading-snug text-gray-500 break-words dark:text-gray-400">
                {[row.asset_name, ageDays <= 0 ? 'Decided today' : `Decided ${ageDays}d ago`, row.portfolio_name].filter(Boolean).join(' · ')}
              </p>
            </div>
            {/* Compact chart control: a 32px pill inside a 44px tap area,
                pressed while the chart is showing. */}
            <button
              type="button"
              data-slot="outcomes-chart-toggle"
              aria-expanded={chartOpen}
              aria-label={chartOpen ? 'Hide chart' : 'Show chart'}
              onClick={() => {
                const next = !chartOpen
                setChartOpen(next)
                // The chart opens at the top of the story, so bring it into view.
                if (next) scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
              }}
              className="h-11 shrink-0 flex items-center"
            >
              <span className={clsx(
                'inline-flex items-center gap-1.5 h-8 px-3 rounded-full border text-[13px] font-medium',
                chartOpen
                  ? 'border-primary-300 bg-primary-50 text-primary-700 dark:border-primary-700 dark:bg-primary-950/40 dark:text-primary-300'
                  : 'border-gray-200 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200',
              )}>
                <LineChart className="w-4 h-4" />
                Chart
              </span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="-mr-2 w-11 h-11 shrink-0 flex items-center justify-center rounded-full text-gray-500 active:bg-gray-100 dark:text-gray-400 dark:active:bg-gray-700"
              aria-label="Close detail"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      ) : (
      <div className={`px-4 pt-3 pb-3 border-b shrink-0 ${headerTone}`}>
        {/* Row 1 — identity + meta + result + close, all on one line.
            Age and portfolio now ride inline next to the asset name
            (separated by middle dots) instead of taking a second row
            that sat mostly empty when there was no result number. */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className={`text-[9px] font-bold uppercase tracking-wide px-1.5 py-[2px] rounded flex-shrink-0 ${dirCfg.color} ${dirCfg.bgColor}`}>
              {row.direction}
            </span>
            <span className="text-[15px] font-semibold text-gray-900 truncate flex-shrink-0 dark:text-white">{row.asset_symbol}</span>
            {row.asset_name && (
              <span className="text-[11px] text-gray-400 truncate min-w-0">{row.asset_name}</span>
            )}
            <span className="text-gray-300 text-[10px] flex-shrink-0">·</span>
            <span className="text-[10px] text-gray-500 whitespace-nowrap flex-shrink-0 dark:text-gray-400">{ageLabel}</span>
            {row.portfolio_name && (
              <>
                <span className="text-gray-300 text-[10px] flex-shrink-0">·</span>
                <span className="text-[10px] text-gray-500 truncate min-w-0 dark:text-gray-400">{row.portfolio_name}</span>
              </>
            )}
          </div>
          {intel.resultLabel && (
            <span className={`text-[17px] font-black tabular-nums ${resultColor} flex-shrink-0`}>
              {intel.resultLabel}
            </span>
          )}
          <button
            onClick={onClose}
            className="p-1 text-gray-400 hover:text-gray-600 rounded hover:bg-gray-100 flex-shrink-0 dark:hover:text-gray-300 dark:hover:bg-gray-700"
            aria-label="Close detail"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Row 3 — STATE SUMMARY. Replaces the previous bare
            primaryIssue line with a stronger header block: an
            ALL-CAPS state category followed by one explanatory
            sentence covering why this matters and what to do next.
            Sourced from `buildStateSummary` so the copy varies by
            verdict + context (rationale presence, age, magnitude). */}
        {(() => {
          const summary = buildStateSummary(row, intel.verdict)
          return (
            <div className="mt-2.5 space-y-0.5">
              <div className={`text-[10px] font-black uppercase tracking-wider ${
                intel.urgency === 'critical' ? 'text-red-700'
                : intel.urgency === 'high' ? 'text-amber-700'
                : intel.verdict === 'resolved' ? 'text-emerald-700'
                : 'text-gray-500 dark:text-gray-400'
              }`}>
                {summary.category}
              </div>
              <p className={`text-[11px] leading-snug ${
                intel.urgency === 'critical' ? 'text-gray-900 dark:text-white' : 'text-gray-600 dark:text-gray-400'
              }`}>
                {summary.explanation}
              </p>
            </div>
          )
        })()}

        {/* (Row 4 next-action chip removed — the highlighted Primary
            Next-Action CTA below the System Insight handles this so
            the header doesn't say "Add context" three times.) */}
      </div>
      )}

      <div ref={scrollRef} className={clsx('flex-1 overflow-y-auto', isPhone && 'overscroll-contain pb-6')}>
        {/* ════════════════════════════════════════════════════════════
            PROGRESSIVE DISCLOSURE LAYOUT
            ────────────────────────────────────────────────────────────
            PRIMARY (always visible): System Insight + single Next Action
            SECONDARY (collapsed): Why made / Recommendation / Decision /
                                    What happened / Performance so far
            TERTIARY (conditional): Reflection + Learnings only on rows
                                    with a meaningful outcome
            ════════════════════════════════════════════════════════════ */}

        {isPhone ? (
          <>
            {/* Phone: the chart, when asked for, leads the story. */}
            {chartOpen && (
              // Full pane width: a rule above and below, no inset card.
              <div data-slot="outcomes-phone-chart" className="border-b border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800">
                <DeferredChartPanel
                  row={row}
                  onSelectDecision={onSelectDecision}
                  metric={chartMetric}
                  onMetricChange={setChartMetric}
                  range={chartRange}
                  onRangeChange={setChartRange}
                />
              </div>
            )}

            {/* Phone: Summary is the one section that is always open —
                where this decision stands, what the system reads into it,
                and the single next action. Everything else is a
                collapsed card below it. */}
            {(() => {
              const summary = buildStateSummary(row, intel.verdict)
              return (
                <section
                  data-section-id="summary"
                  className="outcomes-phone-body mx-3 mt-3 rounded-xl border border-gray-200 bg-white px-4 py-4 space-y-3 dark:border-gray-700 dark:bg-gray-800"
                >
                  <h2 className="text-[15px] font-semibold leading-snug text-gray-900 dark:text-white">Summary</h2>
                  <div className="space-y-1">
                    <div className={`text-[12px] font-bold uppercase tracking-wider ${
                      intel.urgency === 'critical' ? 'text-red-700'
                      : intel.urgency === 'high' ? 'text-amber-700'
                      : intel.verdict === 'resolved' ? 'text-emerald-700'
                      : 'text-gray-500 dark:text-gray-400'
                    }`}>
                      {summary.category}
                    </div>
                    <p className="text-[14px] leading-relaxed text-gray-700 dark:text-gray-300">{summary.explanation}</p>
                  </div>
                  <InsightBanner row={row} />
                  <PrimaryNextActionCTA row={row} embedded />
                </section>
              )
            })()}
          </>
        ) : (
          <>
        {/* ── PRIMARY 1 — System Insight (always visible, top of stack) */}
        <div className="px-4 pt-3 pb-1">
          <InsightBanner row={row} />
        </div>

        {/* ── PRIMARY 2 — Single highlighted next-action CTA. Pulls
            the first primary action from `buildSuggestedActions` and
            renders it big enough to read as "this is your next move".
            The full SuggestedActions tertiary list still surfaces
            additional CTAs further down. */}
        <PrimaryNextActionCTA row={row} />
          </>
        )}

        {/* ── 1. Why this decision was made ──
            Cleaner layout — lead with the rationale (the answer the
            section title actually asks), then a compact metadata
            line, then quote-style theses with a coloured side rail
            (drops the per-row uppercase badges that made the list
            feel chip-heavy). Recommendation sub-block uses the same
            quote style so the section reads as one consistent
            structure rather than three competing visual treatments. */}
        <StorySection
          sectionId="thesis"
          icon={Lightbulb}
          title="Why this decision was made"
          /* Not while the story is still loading. `story` is undefined until
             the fetch lands, so this read as "Needs info" on a decision that
             does have a thesis — a wrong claim, not just an early one, and on
             a phone the window is seconds rather than a frame. */
          /* "Needs attention" must measure the RECORD, not the idea. The old
             expression counted a thesis written today as attention already
             paid to a decision taken months ago. */
          needsAttention={
            !storyLoading &&
            !row.rationale_text &&
            !story?.recommendationVersion?.thesis_text &&
            !story?.recommendationVersion?.rationale &&
            !(story?.recommendationVersion?.theses?.length)
          }
        >
          {/* Compact metadata line — owner, date, conviction, horizon
              all on one row separated by middle dots. Sits at the top
              as the "stamp" before the three structured sub-sections. */}
          {(() => {
            const parts: string[] = []
            if (row.owner_name) parts.push(`by ${row.owner_name}`)
            parts.push(format(new Date(row.created_at), 'MMM d, yyyy'))
            // Conviction and horizon AS RECOMMENDED. `ideaExtras` holds
            // today's values, and this line sits directly under a past
            // decision — reading it live asserted the PM decided at a
            // confidence level that may have been set afterwards.
            const rv = story?.recommendationVersion
            const convictionAtSubmission = rv?.conviction ?? null
            const horizonAtSubmission = rv?.time_horizon ?? null
            if (convictionAtSubmission) parts.push(`${convictionAtSubmission} conviction`)
            if (horizonAtSubmission) parts.push(`${horizonAtSubmission} horizon`)
            return (
              <div className="text-[10px] text-gray-500 capitalize mb-3 dark:text-gray-400">
                {parts.join(' · ')}
              </div>
            )
          })()}

          {/* ── 1. THESIS ──────────────────────────────────────────────
              The thesis AS SUBMITTED, and the bull/bear cases as they stood
              at submission.

              This read `story.ideaExtras.thesis_text` and `story.theses`,
              both live. Two consequences, both silent: editing an idea
              restated the basis of every past decision on it, and the
              "Add thesis" form further down writes `trade_idea_theses` and
              invalidates this query — so a case written AFTER the decision
              appeared as part of the reasoning behind it.

              Frozen values now, with the gap stated when nothing was
              captured. Current thinking is a different question and belongs
              under its own heading, not here. */}
          {(() => {
            const frozen = story?.recommendationVersion ?? null
            const frozenThesis = frozen?.thesis_text || frozen?.rationale || null
            const frozenTheses = (frozen?.theses ?? []) as Array<{
              id: string; direction: string; rationale: string | null
            }>
            const noVersion = !storyLoading && !frozen
            return (
          <div className="border-l-2 border-gray-300 pl-2.5 dark:border-gray-600">
            <div className="text-[9px] font-bold uppercase tracking-wider text-gray-500 mb-1 dark:text-gray-400">
              Thesis at submission
            </div>
            {storyLoading ? (
              <StoryLoadingLine />
            ) : frozenThesis ? (
              <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap dark:text-gray-300">
                {frozenThesis}
              </p>
            ) : frozenTheses.length > 0 ? (
              <p className="text-[11px] text-gray-400 italic">No standalone thesis — see bull / bear cases below.</p>
            ) : noVersion ? (
              <p className="text-[11px] text-gray-400 italic">
                Submitted before reasoning was captured. The idea's current thesis is not shown here
                because it is not what this decision was made on.
              </p>
            ) : (
              <p className="text-[11px] text-gray-400 italic">No thesis recorded at submission.</p>
            )}

            {/* Bull/Bear cases sit under Thesis since they're a debate
                view of the same idea, not a separate top-level section. */}
            {frozenTheses.length > 0 && (
              <div className="mt-2 space-y-1.5">
                {frozenTheses.map(t => (
                  <div
                    key={t.id}
                    className={`border-l-2 pl-2.5 ${
                      t.direction === 'bull' ? 'border-emerald-300'
                      : t.direction === 'bear' ? 'border-red-300'
                      : 'border-gray-300 dark:border-gray-600'
                    }`}
                  >
                    <div className={`text-[9px] font-bold uppercase tracking-wider mb-0.5 ${
                      t.direction === 'bull' ? 'text-emerald-700'
                      : t.direction === 'bear' ? 'text-red-700'
                      : 'text-gray-500 dark:text-gray-400'
                    }`}>
                      {t.direction === 'bull' ? 'Bull case' : t.direction === 'bear' ? 'Bear case' : 'Neutral case'}
                    </div>
                    <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap dark:text-gray-300">{t.rationale}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
            )
          })()}

          {/* ── 2. WHY NOW ── the catalyst / what changed. */}
          <div className="mt-3 border-l-2 border-blue-300 pl-2.5">
            <div className="text-[9px] font-bold uppercase tracking-wider text-blue-700 mb-1">Why now</div>
            {row.rationale_text ? (
              <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap dark:text-gray-300">{row.rationale_text}</p>
            ) : row.recommendation_captured === false ? (
              /* Not "no catalyst recorded" — that is a claim about the
                 analyst. This decision predates reasoning capture, which is
                 a fact about our record keeping. */
              <p className="text-[11px] text-gray-400 italic">
                Submitted before reasoning was captured — not recorded at the time.
              </p>
            ) : (
              <p className="text-[11px] text-gray-400 italic">No catalyst recorded.</p>
            )}
          </div>

          {/* Linked research — quiet inline footer. */}
          {story && story.linkedResearchCount > 0 && (
            <div className="mt-2.5 text-[10px] text-primary-600 flex items-center gap-1">
              <FileText className="w-3 h-3" />
              {story.linkedResearchCount} linked research item{story.linkedResearchCount !== 1 ? 's' : ''}
            </div>
          )}

          {/* ── 3. RECOMMENDATION ── analyst's submitted sizing + context. */}
          {(() => {
            const dr = story?.decisionRequest
            const snap = dr?.submission_snapshot || {}
            const snapNotes = typeof snap.notes === 'string' ? snap.notes.trim() : ''
            const contextNote = (dr?.context_note || '').trim()

            // Compose the sizing strip inline: "ADD · 3.5% wt · 1,200 shs".
            // Prefer the frozen version; the snapshot is the pre-versioning
            // fallback and holds the same three fields.
            const ver = story?.recommendationVersion
            const recAction = ver?.action ?? snap.action ?? null
            const recWeight = ver?.weight ?? (snap.weight != null ? Number(snap.weight) : null)
            const recShares = ver?.shares ?? (snap.shares != null ? Number(snap.shares) : null)
            const sizingParts: string[] = []
            if (recAction) sizingParts.push(String(recAction).toUpperCase())
            if (recWeight != null) sizingParts.push(`${Number(recWeight).toFixed(1)}% wt`)
            if (recShares != null) sizingParts.push(`${Number(recShares).toLocaleString()} shs`)

            // What the PM actually did, against what was asked for. Both are
            // kept: a PM who takes a +100bps recommendation at +50bps has
            // made a different decision, and collapsing the two into one
            // number erases the judgement they exercised — and makes the
            // analyst look like they recommended the PM's number.
            const decided = compareRecommendedWithDecided(
              resolveHistoricalRecommendation(dr as never, (ver ?? null) as never),
              story?.acceptedTrade ?? null,
            )

            // Pilot-seeded recommendations always read as "by Pilot".
            const recommenderLabel = dr
              ? (row.owner_name === 'Pilot' ? 'Pilot' : dr.requester_name)
              : null

            const hasContent = !!dr && (sizingParts.length > 0 || !!contextNote || snapNotes.length > 0)

            return (
              <div className="mt-3 border-l-2 border-amber-300 pl-2.5">
                <div className="text-[9px] font-bold uppercase tracking-wider text-amber-700 mb-1">
                  Recommendation
                  {recommenderLabel && (
                    <span className="font-medium normal-case tracking-normal text-[10px] text-gray-500 ml-1 dark:text-gray-400">
                      by {recommenderLabel}
                    </span>
                  )}
                </div>
                {hasContent && dr ? (
                  <>
                    <div className="text-[10px] text-gray-500 mb-1 dark:text-gray-400">
                      {format(new Date(dr.created_at), 'MMM d, yyyy')}
                      {dr.urgency && <span className="capitalize"> · {dr.urgency} urgency</span>}
                    </div>
                    {sizingParts.length > 0 && (
                      <div className="text-[11px] text-gray-800 font-medium tabular-nums mb-1 dark:text-gray-100">
                        {sizingParts.join(' · ')}
                      </div>
                    )}
                    {decided.comparable && decided.modified && (
                      <div
                        data-slot="recommended-vs-decided"
                        className="mb-1 text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-1 tabular-nums dark:bg-amber-950/30 dark:text-amber-200 dark:border-amber-900"
                      >
                        PM decided differently:{' '}
                        {decided.decidedAction && decided.decidedAction !== decided.recommendedAction && (
                          <span className="uppercase">{decided.decidedAction} </span>
                        )}
                        {decided.decidedWeight != null && decided.decidedWeight !== decided.recommendedWeight && (
                          <span>{Number(decided.decidedWeight).toFixed(1)}% wt </span>
                        )}
                        {decided.decidedShares != null && decided.decidedShares !== decided.recommendedShares && (
                          <span>{Number(decided.decidedShares).toLocaleString()} shs</span>
                        )}
                        <span className="text-amber-700/80 dark:text-amber-300/80">
                          {' '}· recommendation above is unchanged
                        </span>
                      </div>
                    )}
                    {contextNote && (
                      <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap dark:text-gray-300">{contextNote}</p>
                    )}
                    {snapNotes && snapNotes !== contextNote && (
                      <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap mt-1 dark:text-gray-300">{snapNotes}</p>
                    )}
                  </>
                ) : storyLoading ? (
                  <StoryLoadingLine />
                ) : (
                  <p className="text-[11px] text-gray-400 italic">No recommendation submitted.</p>
                )}
              </div>
            )
          })()}

          {/* Add-thesis composer — lets a PM attach a thesis after the
              fact (e.g. for discretionary Trade Lab commits). */}
          <AddThesisForm decisionId={row.decision_id} />
        </StorySection>

        {/* ── 2. Decision ──
            Tight, scannable layout: one identity line (status badge +
            who + when), one fact line (decision price), and any
            notes rendered as quiet quotes with a colored side rail
            instead of heavy filled cards. Drops the vertical list of
            label/value pairs in favour of a single inline header. */}
        <StorySection icon={Target} title="Decision">
          {(() => {
            const stage = STAGE_CONFIG[row.stage] || STAGE_CONFIG.approved
            return (
              <div className="space-y-2.5">
                {/* Header — status + decision maker + date inline. */}
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-[2px] rounded ${stage.color} ${stage.bgColor}`}>
                    {stage.label}
                  </span>
                  {row.approver_name && (
                    <span className="text-[11px] text-gray-700 dark:text-gray-300">
                      by <span className="font-medium">{row.approver_name}</span>
                    </span>
                  )}
                  {row.approved_at && (
                    <span className="text-[11px] text-gray-500 dark:text-gray-400">{format(new Date(row.approved_at), 'MMM d, yyyy')}</span>
                  )}
                </div>

                {/* Optional fact — decision price. Renders inline so it
                    sits under the header without a label/value table. */}
                {row.has_decision_price && row.decision_price !== null && (
                  <div className="text-[11px] text-gray-500 dark:text-gray-400">
                    Price at decision <span className="text-gray-800 font-medium tabular-nums ml-1 dark:text-gray-100">{formatPrice(row.decision_price)}</span>
                  </div>
                )}

                {/* Notes — left-rail quotes. Quieter than filled cards
                    so the section reads as a clean summary instead of
                    two coloured callout panels stacked. */}
                {story?.decisionRequest?.decision_note && (
                  <div className="border-l-2 border-blue-300 pl-2.5 py-0.5">
                    <div className="text-[9px] font-bold uppercase tracking-wider text-blue-600 mb-0.5">PM note</div>
                    <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap dark:text-gray-300">{story.decisionRequest.decision_note}</p>
                  </div>
                )}
                {story?.acceptedTrade?.acceptance_note && (
                  <div className="border-l-2 border-emerald-300 pl-2.5 py-0.5">
                    <div className="text-[9px] font-bold uppercase tracking-wider text-emerald-600 mb-0.5">Acceptance note</div>
                    <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap dark:text-gray-300">{story.acceptedTrade.acceptance_note}</p>
                  </div>
                )}
              </div>
            )
          })()}
        </StorySection>

        {/* ── 3. Execution ──
            Cleaner layout — one identity line per execution (action +
            date + match method), one fact strip with the numeric
            deltas, and any rationale rendered as a quiet quote
            instead of an outlined card. The empty / pending states
            stay simple text + actions. */}
        {/* On a phone the status pill is plain: its tap-for-explanation
            popover is 288px wide from the pill's left edge, which at the
            right of a 390px header ran off the screen. The explanation is
            written at the top of the section instead. */}
        <StorySection icon={ArrowRight} title="Execution" badge={<ExecStatusPill status={row.execution_status} interactive={!isPhone} row={row} />}>
          {isPhone && row.execution_status !== 'not_applicable' && getExecStatusExplanation(row) && (
            <p className="text-[11px] text-gray-500 leading-snug mb-3 dark:text-gray-400">{getExecStatusExplanation(row)}</p>
          )}
          {row.execution_status === 'not_applicable' ? (
            <EmptyField text={notTradedCopy(row)} />
          ) : row.matched_executions.length === 0 ? (
            <div className="space-y-2.5">
              <p className="text-[11px] text-gray-500 dark:text-gray-400">
                {row.execution_status === 'pending'
                  ? `Not executed${row.days_since_decision !== null ? ` · ${row.days_since_decision}d since decision` : ''}`
                  : 'No matching execution found.'}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <ManualMatchPanel row={row} />
                <SkipDecisionButton decisionId={row.decision_id} />
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {row.matched_executions.map(exec => (
                <ExecutionCard key={exec.event_id} exec={exec} decisionId={row.decision_id} />
              ))}
              <ManualMatchPanel row={row} />
              {/* Section-level execution lag — quiet line at the
                  bottom so the time-from-decision-to-fill is visible
                  without scanning the per-execution facts. */}
              {row.execution_lag_days !== null && row.execution_lag_days >= 0 && (
                <div className="pt-1.5 border-t border-gray-100 flex items-center justify-between text-[10px] dark:border-gray-800">
                  <span className="text-gray-400">Execution lag</span>
                  <span className={`tabular-nums ${row.execution_lag_days > 7 ? 'text-amber-700 font-semibold' : 'text-gray-600 dark:text-gray-400'}`}>
                    {row.execution_lag_days}d
                  </span>
                </div>
              )}
            </div>
          )}
        </StorySection>

        {/* ── 5. Did It Work? — unified outcome + position ── */}
        <OutcomeSection row={row} />

        {/* ── TERTIARY (conditional) ──────────────────────────────────
            Gated on whether the row has a meaningful outcome — there's
            no point asking a PM to reflect on a 3-day-old position
            with no price movement. Once a directional signal exists
            (mild positive / negative onward), the reflection and
            learnings surfaces appear. Things-to-consider stays gated
            the same way so it shows up alongside reflection. */}
        {(() => {
          const tier = magnitudeTier(row)
          const hasMeaningfulOutcome =
            row.execution_status === 'executed' && tier !== 'noise' && tier !== 'no_data'
          // Phone: these move inside Next actions, so the story is exactly
          // the seven sections and nothing floats between the cards.
          if (!hasMeaningfulOutcome || isPhone) return null
          return (
            <>
              <ConsiderationsSection row={row} />
              {/* More suggestions below the primary CTA. Renders the
                  full 1–2 button list so the secondary actions stay
                  reachable without crowding the primary block. */}
              <SuggestedActionsSection row={row} />
            </>
          )
        })()}

        {/* Reflections / Where-to-next stay OUTSIDE the
            meaningful-outcome gate. Even a flat trade or a row with
            no price data yet benefits from capturing the user's
            read on the thesis (the system needs the reflection
            regardless of whether the price moved), and the
            next-move CTAs apply universally. ReflectionsSection has
            `sectionId="reflection"` so the "Add a reflection" CTA
            in NextStepsSection can pop it open. */}
        <ReflectionsSection row={row} intel={intel} />
        <NextStepsSection
          row={row}
          extras={isPhone && row.execution_status === 'executed' && !['noise', 'no_data'].includes(magnitudeTier(row)) ? (
            <>
              <ConsiderationsSection row={row} embedded />
              <SuggestedActionsSection row={row} embedded />
            </>
          ) : null}
        />

        {/* (Execution lag moved into the Execution section above so
            it sits with the other execution facts. The loop-footer
            strip and the heavy data-quality disclaimer were also
            removed — the disclaimer now rides as a hover tooltip on
            the result number in the header.) */}
      </div>
    </div>
  )
}

// ============================================================
// Price Journey — visual representation of decision→execution→current
// ============================================================

function PriceJourney({ row }: { row: AccountabilityRow }) {
  const prices = [
    { label: 'Decision', price: row.decision_price, qualifier: row.has_decision_price ? '(snapshot)' : null },
    { label: 'Execution', price: row.execution_price, qualifier: row.execution_price !== null ? '(proxy)' : null },
    { label: 'Current', price: row.current_price, qualifier: row.current_price !== null ? '(cached)' : null },
  ].filter(p => p.price !== null)

  if (prices.length === 0) return null

  return (
    <div className="flex flex-wrap items-center gap-1 py-1.5">
      {prices.map((p, i) => (
        <div key={p.label} className="flex items-center gap-1">
          {i > 0 && <ArrowRight className="w-3 h-3 text-gray-300 shrink-0" />}
          <div className="text-center">
            <div className="text-[8px] text-gray-400 uppercase tracking-wide">{p.label}</div>
            <div className="text-[11px] font-semibold text-gray-800 tabular-nums dark:text-gray-100">{formatPrice(p.price)}</div>
            {p.qualifier && <div className="text-[7px] text-gray-300">{p.qualifier}</div>}
          </div>
        </div>
      ))}
    </div>
  )
}

// ============================================================
// Supporting Components
// ============================================================

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[10px] text-gray-400">{label}</span>
      <span className="text-[11px] text-gray-700 text-right dark:text-gray-300">{value}</span>
    </div>
  )
}

function ExecutionCard({ exec, decisionId }: { exec: MatchedExecution; decisionId?: string }) {
  const unlinkM = useUnlinkMatch()

  // Compose the fact strip — only include slots that have data so the
  // line never reads as "Price: — Shares: — …". Each slot is one
  // unit, joined inline with middle dots.
  const facts: React.ReactNode[] = []
  if (exec.quantity_delta !== null) {
    facts.push(
      <span key="shares" className={exec.quantity_delta > 0 ? 'text-emerald-700 font-medium' : 'text-red-700 font-medium'}>
        {exec.quantity_delta > 0 ? '+' : ''}{exec.quantity_delta.toLocaleString()} shs
      </span>
    )
  }
  if (exec.execution_price !== null) {
    facts.push(<span key="price" className="text-gray-700 tabular-nums dark:text-gray-300">{formatPrice(exec.execution_price)}</span>)
  }
  if (exec.weight_delta !== null) {
    facts.push(
      <span key="weight" className={exec.weight_delta > 0 ? 'text-emerald-700' : 'text-red-700'}>
        {exec.weight_delta > 0 ? '+' : ''}{exec.weight_delta.toFixed(2)}% wt
      </span>
    )
  }
  if (exec.lag_days !== null && exec.lag_days >= 0) {
    facts.push(
      <span key="lag" className={exec.lag_days > 7 ? 'text-amber-700' : 'text-gray-500 dark:text-gray-400'}>
        {exec.lag_days}d lag
      </span>
    )
  }

  return (
    <div className="border-l-2 border-teal-300 pl-2.5 py-1">
      {/* Header — action + date + match-method pill + unlink chip. */}
      <div className="flex items-center gap-2 mb-1 flex-wrap">
        <span className="text-[9px] font-bold uppercase tracking-wider text-teal-700">
          {exec.action_type}
        </span>
        <span className="text-[10px] text-gray-500 dark:text-gray-400">{format(new Date(exec.event_date), 'MMM d, yyyy')}</span>
        {/* Name the evidence, not just its confidence. "Committed trade" is
            the product's own execution record; "Linked" is a book change that
            names this decision; "Fuzzy match" is an inference. */}
        <span className={`text-[9px] font-medium px-1 py-[1px] rounded ${
          exec.match_method === 'fuzzy_match' ? 'bg-blue-50 text-blue-700' : 'bg-emerald-50 text-emerald-700'
        }`}>
          {exec.match_method === 'explicit_link' ? 'Linked'
            : exec.match_method === 'committed_trade' ? 'Committed trade'
            : 'Fuzzy match'}
        </span>
        {exec.match_method === 'explicit_link' && decisionId && (
          /* A bare glyph whose only name was a `title` — on touch that never
             fires, so this was an unlabelled 12px icon that breaks a match.
             An aria-label names it, and the word rides alongside on a phone
             where there is no tooltip to fall back on. */
          <button
            onClick={() => unlinkM.mutate({ eventId: exec.event_id })}
            disabled={unlinkM.isPending}
            aria-label="Unlink this match"
            className="ml-auto inline-flex items-center gap-1 text-[10px] text-gray-400 hover:text-red-500 transition-colors"
            title="Unlink this match"
          >
            <Unlink aria-hidden className="w-3 h-3" />
            <span className="sm:hidden">Unlink</span>
          </button>
        )}
      </div>

      {/* Fact strip — single inline line so the eye reads it as a
          tight summary instead of a 5-row label/value table. */}
      {facts.length > 0 && (
        <div className="text-[11px] flex items-center flex-wrap gap-x-2 gap-y-0.5">
          {facts.map((f, i) => (
            <React.Fragment key={i}>
              {i > 0 && <span className="text-gray-300">·</span>}
              {f}
            </React.Fragment>
          ))}
        </div>
      )}

      {/* Position size on its own quiet line — auxiliary info. */}
      {exec.market_value_after !== null && (
        <div className="text-[10px] text-gray-500 mt-0.5 dark:text-gray-400">
          Position <span className="text-gray-700 tabular-nums ml-0.5 dark:text-gray-300">{formatPrice(exec.market_value_after)}</span>
        </div>
      )}

      {/* Rationale block removed — redundant with the rationale already
          surfaced in the "Why this decision was made" section above. */}
    </div>
  )
}

// ============================================================
// Manual Match Panel
// ============================================================

// ============================================================
// Outcome Section — unified "Result"
// ============================================================

const ACTION_SYMBOL: Record<string, { color: string; symbol: string }> = {
  buy: { color: '#22c55e', symbol: '▲' },
  add: { color: '#22c55e', symbol: '+' },
  sell: { color: '#ef4444', symbol: '▼' },
  trim: { color: '#ef4444', symbol: '−' },
  initiate: { color: '#22c55e', symbol: '▲' },
  exit: { color: '#ef4444', symbol: '▼' },
}
const getActionCfg = (a: string) => ACTION_SYMBOL[a] || { color: '#6b7280', symbol: '●' }

function OutcomeSection({ row }: { row: AccountabilityRow }) {
  const hasExecution = row.execution_status === 'executed' || row.execution_status === 'possible_match'
  const isPending = row.execution_status === 'pending' || row.execution_status === 'unmatched'
  const isNotApplicable = row.execution_status === 'not_applicable'

  const { data: lifecycle, isLoading: lcLoading } = usePositionLifecycle({
    assetId: row.asset_id,
    portfolioId: row.portfolio_id,
    symbol: row.asset_symbol,
  })

  const pnlColor = (v: number | null) => v == null ? 'text-gray-400' : v >= 0 ? 'text-emerald-600' : 'text-red-600'
  const fmtDollar = (v: number | null) => {
    if (v == null) return '—'
    const sign = v >= 0 ? '+' : '-'
    return `${sign}$${Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`
  }
  const fmtPct = (v: number | null) => v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`

  // Determine the directional move for badge
  const isBullish = row.direction === 'buy' || row.direction === 'add' || row.direction === 'long'
  const rawMove = row.move_since_decision_pct
  // Directionalize: for a buy, positive stock move = positive; for a sell, negative stock move = positive
  const directionalMove = rawMove != null ? (isBullish ? rawMove : -rawMove) : null

  // Badge
  const badgeValue = lifecycle?.totalReturnPct ?? directionalMove
  const badgeLabel = lifecycle?.totalReturnPct != null ? fmtPct(lifecycle.totalReturnPct)
    : directionalMove != null ? fmtPct(directionalMove)
    : null

  // ── Not applicable (rejected/cancelled) ──
  if (isNotApplicable) {
    return (
      <StorySection icon={TrendingUp} title="Performance so far" sectionId="performance" defaultOpen={false} badge={
        rawMove != null ? (
          <span className={`text-[8px] font-bold uppercase px-1.5 py-[2px] rounded ${
            directionalMove != null && directionalMove >= 0 ? 'text-emerald-700 bg-emerald-50' : 'text-red-700 bg-red-50'
          }`}>{fmtPct(rawMove)} since</span>
        ) : undefined
      }>
        <div className="space-y-2.5">
          <p className="text-[11px] text-gray-500 dark:text-gray-400">
            {notTradedCopy(row, false)}
          </p>

          {rawMove != null && (
            <div className="space-y-1">
              <div className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">What would have happened</div>
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-gray-600 dark:text-gray-400">{row.asset_symbol} moved</span>
                <span className={`text-[12px] font-bold tabular-nums ${pnlColor(rawMove)}`}>{fmtPct(rawMove)}</span>
              </div>
              <p className="text-[9px] text-gray-400">
                {counterfactualCopy(row, directionalMove)}
              </p>
            </div>
          )}

        </div>
      </StorySection>
    )
  }

  // ── Pending / Unmatched — approved but no trade yet ──
  if (isPending) {
    return (
      <StorySection icon={TrendingUp} title="Performance so far" sectionId="performance" defaultOpen={false} badge={
        rawMove != null ? (
          <span className={`text-[8px] font-bold uppercase px-1.5 py-[2px] rounded bg-amber-50 text-amber-700`}>
            {fmtPct(rawMove)} missed
          </span>
        ) : undefined
      }>
        <div className="space-y-2.5">
          {rawMove != null ? (
            <>
              <div className="space-y-1">
                <div className="text-[9px] font-bold text-amber-600 uppercase tracking-wider">Performance not captured</div>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-gray-600 dark:text-gray-400">{row.asset_symbol} has moved since decision</span>
                  <span className={`text-[12px] font-bold tabular-nums ${pnlColor(rawMove)}`}>{fmtPct(rawMove)}</span>
                </div>
                {row.decision_price != null && row.currentPrice != null && (
                  <div className="flex items-center gap-2 text-[10px] text-gray-400">
                    <span>${row.decision_price.toFixed(2)} at decision</span>
                    <span>→</span>
                    <span>${row.currentPrice.toFixed(2)} now</span>
                  </div>
                )}
              </div>

              <p className="text-[9px] text-gray-400">
                {directionalMove != null && directionalMove > 1
                  ? `This ${row.direction} was approved ${row.days_since_decision}d ago but hasn't been executed. The stock has moved ${fmtPct(rawMove)} — this return is not being captured.`
                  : directionalMove != null && directionalMove < -1
                    ? `This ${row.direction} was approved ${row.days_since_decision}d ago but hasn't been executed. The stock has moved against the thesis — delay may have saved the position.`
                    : `Approved ${row.days_since_decision}d ago, not yet executed. Minimal price movement so far.`}
              </p>
            </>
          ) : (
            <p className="text-[11px] text-gray-500 dark:text-gray-400">
              Approved {row.days_since_decision}d ago — awaiting execution. No price data available to measure missed return.
            </p>
          )}

        </div>
      </StorySection>
    )
  }

  // ── Executed — has matched trade ──
  return (
    <StorySection icon={TrendingUp} title="Performance so far" sectionId="performance" defaultOpen={false} badge={
      badgeLabel ? (
        <span className={`text-[8px] font-bold uppercase px-1.5 py-[2px] rounded ${
          (badgeValue || 0) >= 0 ? 'text-emerald-700 bg-emerald-50' : 'text-red-700 bg-red-50'
        }`}>{badgeLabel}</span>
      ) : undefined
    }>
      {lcLoading ? (
        <div className="flex items-center justify-center py-6">
          <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600" />
        </div>
      ) : (
        <div className="space-y-3">
          {/* Trade-level P&L — always renders when we have any usable
              data on the row itself (move %, impact proxy, notional).
              Doesn't depend on the position-lifecycle query, so a row
              that has good trade data but slow lifecycle still shows
              numbers. The position-level block below adds realized /
              unrealized once lifecycle resolves. */}
          <div className="space-y-1">
            <div className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">This Decision</div>
            <PriceJourney row={row} />

            {/* Headline P&L row — Approx $ impact + Move % since
                decision, side by side. The dollar figure is the most
                visceral P&L stat for a single trade; the percent
                gives the move that produced it. */}
            {(row.impact_proxy != null || row.move_since_decision_pct !== null) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5 mt-1">
                {row.impact_proxy != null && (
                  /* The caveat was a `title` only, so on a phone there was no
                     way to learn that this dollar figure is a proxy rather
                     than realised P&L. A qualification on a financial number
                     cannot be hover-only; it is stated in the panel now, and
                     the tooltip stays for the pointer. */
                  <DetailRow
                    label={<span title="Approximate dollar impact: trade size × directionalized price move. Not exact P&L.">P&amp;L (approx)</span>}
                    value={
                      <span className={`text-[12px] font-bold tabular-nums ${pnlColor(row.impact_proxy)}`}>
                        {fmtDollar(row.impact_proxy)}
                      </span>
                    }
                  />
                )}
                {row.impact_proxy != null && (
                  <p
                    data-slot="pnl-approx-note"
                    className="col-span-full text-[10px] leading-snug text-gray-400 dark:text-gray-500"
                  >
                    Trade size × directionalized price move — not exact P&amp;L.
                  </p>
                )}
                {row.move_since_decision_pct !== null && (
                  <DetailRow label="Since decision" value={
                    <span className={`text-[11px] font-semibold tabular-nums ${pnlColor(row.move_since_decision_pct)}`}>
                      {fmtPct(row.move_since_decision_pct)}
                    </span>
                  } />
                )}
                {row.move_since_execution_pct !== null && (
                  <DetailRow label="Since execution" value={
                    <span className={`text-[11px] font-semibold tabular-nums ${pnlColor(row.move_since_execution_pct)}`}>
                      {fmtPct(row.move_since_execution_pct)}
                    </span>
                  } />
                )}
                {row.trade_notional != null && (
                  <DetailRow label="Trade size" value={
                    <span className="text-[11px] text-gray-700 tabular-nums dark:text-gray-300">
                      {fmtDollar(row.trade_notional).replace(/^[+-]/, '')}
                    </span>
                  } />
                )}
              </div>
            )}

            {row.result_direction && (
              <div className="flex items-center gap-2 mt-1">
                <span className={`text-[9px] font-bold uppercase px-1.5 py-[2px] rounded ${
                  row.result_direction === 'positive' ? 'text-emerald-700 bg-emerald-50' :
                  row.result_direction === 'negative' ? 'text-red-700 bg-red-50' :
                  'text-gray-500 bg-gray-100 dark:text-gray-400 dark:bg-gray-800'
                }`}>{RESULT_CONFIG[row.result_direction].label}</span>
                {row.delay_cost_pct !== null && Math.abs(row.delay_cost_pct) > 0.1 && (
                  <span className={`text-[9px] tabular-nums ${row.delay_cost_pct > 0 ? 'text-red-500' : 'text-emerald-500'}`}>
                    {row.delay_cost_pct > 0 ? 'Delay cost' : 'Delay saved'} {formatDelayCost(row.delay_cost_pct)}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Position-level P&L */}
          {lifecycle && (lifecycle.realizedPnl != null || lifecycle.unrealizedPnl != null) && (
            <div className="space-y-1 border-t border-gray-100 pt-2 dark:border-gray-800">
              <div className="flex items-center justify-between">
                <span className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">
                  Position — {row.asset_symbol}
                </span>
                <span className={`text-[9px] font-bold uppercase px-1.5 py-[2px] rounded ${
                  lifecycle.isOpen ? 'bg-blue-50 text-blue-600' : 'bg-gray-100 text-gray-500 dark:text-gray-400 dark:bg-gray-800'
                }`}>{lifecycle.isOpen ? 'Open' : 'Closed'}</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5">
                {lifecycle.avgEntryPrice != null && (
                  <DetailRow label="Avg entry" value={`$${lifecycle.avgEntryPrice.toFixed(2)}`} />
                )}
                {lifecycle.currentPrice != null && (
                  <DetailRow label="Current" value={`$${lifecycle.currentPrice.toFixed(2)}`} />
                )}
                {lifecycle.currentShares > 0 && (
                  <DetailRow label="Shares" value={lifecycle.currentShares.toLocaleString()} />
                )}
                {lifecycle.holdingDays != null && (
                  <DetailRow label="Held" value={
                    lifecycle.holdingDays >= 365 ? `${(lifecycle.holdingDays / 365).toFixed(1)}y` : `${lifecycle.holdingDays}d`
                  } />
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5 border-t border-gray-100 pt-1 mt-1 dark:border-gray-800">
                {lifecycle.realizedPnl != null && (
                  <DetailRow label="Realized" value={
                    <span className={`text-[11px] font-semibold tabular-nums ${pnlColor(lifecycle.realizedPnl)}`}>
                      {fmtDollar(lifecycle.realizedPnl)}
                    </span>
                  } />
                )}
                {lifecycle.unrealizedPnl != null && (
                  <DetailRow label="Unrealized" value={
                    <span className={`text-[11px] font-semibold tabular-nums ${pnlColor(lifecycle.unrealizedPnl)}`}>
                      {fmtDollar(lifecycle.unrealizedPnl)}
                    </span>
                  } />
                )}
                {lifecycle.totalReturnPct != null && (
                  <DetailRow label="Total return" value={
                    <span className={`text-[11px] font-bold tabular-nums ${pnlColor(lifecycle.totalReturnPct)}`}>
                      {fmtPct(lifecycle.totalReturnPct)}
                    </span>
                  } />
                )}
                {lifecycle.annualizedReturnPct != null && (
                  <DetailRow label="Annualized" value={
                    <span className={`text-[11px] font-semibold tabular-nums ${pnlColor(lifecycle.annualizedReturnPct)}`}>
                      {fmtPct(lifecycle.annualizedReturnPct)}
                    </span>
                  } />
                )}
              </div>
            </div>
          )}

          {/* All decisions on this position */}
          {lifecycle && lifecycle.decisionScores.length > 1 && (
            <div className="space-y-1 border-t border-gray-100 pt-2 dark:border-gray-800">
              <div className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">
                All Decisions on {row.asset_symbol}
              </div>
              {lifecycle.decisionScores.map(ds => {
                const cfg = getActionCfg(ds.action)
                const isThis = ds.decisionId === row.decision_id
                return (
                  <div key={ds.decisionId} className={`flex items-center justify-between text-[10px] py-0.5 px-1 rounded ${isThis ? 'bg-blue-50' : ''}`}>
                    <div className="flex flex-wrap items-center gap-x-1.5 min-w-0">
                      <span className="font-bold" style={{ color: cfg.color }}>{cfg.symbol}</span>
                      <span className="text-gray-600 capitalize dark:text-gray-400">{ds.action}</span>
                      <span className="text-gray-400">@ ${ds.decisionPrice?.toFixed(2) || '—'}</span>
                      <span className="text-gray-300">{format(parseISO(ds.decisionDate), 'MMM d')}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className={`font-semibold tabular-nums ${pnlColor(ds.movePct)}`}>
                        {ds.movePct != null ? fmtPct(ds.movePct) : '—'}
                      </span>
                      {ds.correct != null && (
                        <span className={`text-[8px] font-bold px-1 rounded ${
                          ds.correct ? 'bg-emerald-50 text-emerald-600' : 'bg-red-50 text-red-600'
                        }`}>{ds.correct ? '✓' : '✗'}</span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {/* No data */}
          {row.move_since_decision_pct === null && row.move_since_execution_pct === null && !lifecycle && (
            <EmptyField text="Outcome not yet measurable — no price data available" />
          )}
        </div>
      )}
    </StorySection>
  )
}

// ─── Next actions — its OWN StorySection sibling to the
// "Performance so far" block. Splitting it out keeps the
// performance numbers focused on data and elevates the next-step
// CTAs to peer status with the other story blocks. The Reflection
// CTA dispatches `outcomes:open-section { sectionId: 'reflection' }`
// which the Your Reflection StorySection's listener catches —
// expanding that section and scrolling it into view.

function NextStepsSection({ row, extras }: { row: AccountabilityRow; extras?: React.ReactNode }) {
  // Open on desktop, as it always was; collapsed on a phone like every
  // section but Summary.
  const isPhone = useIsMobile()
  // Banner step 2 = "Capture a reflection" (look BACKWARD).
  // Banner step 3 = "Start your next research thread" (look FORWARD).
  // Each CTA fires only the event that matches its loop-half so the
  // two steps don't both tick on the same click.
  const fireReflectionCaptured = () => {
    try { window.dispatchEvent(new CustomEvent('pilot-outcomes:next-action-viewed')) } catch { /* ignore */ }
  }
  const fireResearchStarted = () => {
    try { window.dispatchEvent(new CustomEvent('pilot-outcomes:research-started')) } catch { /* ignore */ }
  }

  const handleNewIdea = () => {
    // Forward-looking action — count toward step 3.
    fireResearchStarted()
    window.dispatchEvent(new CustomEvent('openThoughtsCapture', {
      detail: { captureType: 'trade_idea', assetId: row.asset_id, assetSymbol: row.asset_symbol },
    }))
  }
  const handleUpdateResearch = () => {
    // Forward-looking action — count toward step 3.
    fireResearchStarted()
    if (!row.asset_id) return
    window.dispatchEvent(new CustomEvent('navigate-to-asset', {
      detail: {
        id: row.asset_id,
        title: row.asset_symbol || 'Asset',
        type: 'asset',
        data: { id: row.asset_id },
      },
    }))
  }
  const handleAddReflection = () => {
    // Backward-looking action — count toward step 2 only.
    fireReflectionCaptured()
    window.dispatchEvent(new CustomEvent('outcomes:open-section', {
      detail: { sectionId: 'reflection' },
    }))
  }

  return (
    <StorySection icon={ArrowUpRight} title="Next actions" defaultOpen={!isPhone}>
      <div className="space-y-2">
        <p className="text-[10px] text-gray-500 leading-snug dark:text-gray-400">
          The loop runs continuously — pick the next move on this thesis.
        </p>
        <div className="grid grid-cols-1 gap-1.5 mt-1">
          <button
            type="button"
            onClick={handleNewIdea}
            className="w-full inline-flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-amber-200 bg-amber-50 hover:bg-amber-100 dark:border-amber-800/60 dark:bg-amber-950/30 dark:hover:bg-amber-950/50 text-amber-800 dark:text-amber-200 text-[11px] font-semibold transition-colors"
          >
            <span className="flex items-center gap-1.5">
              <Lightbulb className="w-3 h-3" />
              Capture a new trade idea
            </span>
            <span className="text-[10px] font-normal text-amber-600/80 dark:text-amber-300/70">
              {row.asset_symbol ?? 'this asset'}
            </span>
          </button>
          <button
            type="button"
            onClick={handleUpdateResearch}
            className="w-full inline-flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-sky-200 bg-sky-50 hover:bg-sky-100 dark:border-sky-800/60 dark:bg-sky-950/30 dark:hover:bg-sky-950/50 text-sky-800 dark:text-sky-200 text-[11px] font-semibold transition-colors"
          >
            <span className="flex items-center gap-1.5">
              <FileText className="w-3 h-3" />
              Update research on this asset
            </span>
            <ArrowRight className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={handleAddReflection}
            className="w-full inline-flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 dark:border-emerald-800/60 dark:bg-emerald-950/30 dark:hover:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 text-[11px] font-semibold transition-colors"
          >
            <span className="flex items-center gap-1.5">
              <MessageSquare className="w-3 h-3" />
              Add a reflection on this decision
            </span>
            <ArrowRight className="w-3 h-3" />
          </button>
        </div>
        {extras}
      </div>
    </StorySection>
  )
}

// ============================================================
// Bottom Chart Panel (shows below table when a row is selected)
// ============================================================

type PositionOverlay = 'none' | 'shares' | 'weight' | 'active_weight'

// Defer the chart's mount one paint cycle so the DetailPanel on the
// right gets first paint. Renders an empty 220px placeholder during
// the brief delay so the layout doesn't reflow when the real chart
// drops in. The chart bundle is already prefetched at page level,
// so once mounted the panel reads warm cache.
function DeferredChartPanel(props: ChartPanelProps) {
  const isMobileViewport = useIsMobile()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    setReady(false)
    // Two rAFs: the first commits the DetailPanel render; the second
    // mounts the chart on the following frame. One rAF works on most
    // hardware but the second guarantees the right pane has actually
    // painted before the chart's heavier renderer kicks in.
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setReady(true))
    })
    return () => {
      cancelAnimationFrame(raf1)
      if (raf2) cancelAnimationFrame(raf2)
    }
  }, [props.row.decision_id])

  if (!ready) {
    // Reserve the height the real panel will take, so the deferred mount does
    // not shift the layout under the user's thumb one frame later.
    return (
      <div
        className={clsx('shrink-0 bg-white dark:bg-gray-800', !isMobileViewport && 'border-t border-gray-200 dark:border-gray-700')}
        style={{ height: isMobileViewport ? MOBILE_PLOT_HEIGHT + 140 : 260 }}
      />
    )
  }
  return <BottomChartPanel {...props} />
}

interface ChartPanelProps {
  row: AccountabilityRow
  onSelectDecision?: (decisionId: string) => void
  /** Phone only: metric and range owned by the detail panel so they survive
   *  the chart being hidden. Uncontrolled when omitted. */
  metric?: OverlayField
  onMetricChange?: (metric: OverlayField) => void
  range?: ChartRange | null
  onRangeChange?: (range: ChartRange) => void
}

function BottomChartPanel({ row, onSelectDecision, metric, onMetricChange, range, onRangeChange }: ChartPanelProps) {
  const [overlay, setOverlay] = useState<PositionOverlay>('shares')
  const [localMetric, setLocalMetric] = useState<OverlayField>('shares')
  const [localRange, setLocalRange] = useState<ChartRange | null>(null)

  const { data: lifecycle, isLoading: lcLoading } = usePositionLifecycle({
    assetId: row.asset_id,
    portfolioId: row.portfolio_id,
    symbol: row.asset_symbol,
  })
  const { data: priceHistory = [], isLoading: phLoading } = usePositionPriceHistory(
    row.asset_symbol,
    row.asset_id,
    row.portfolio_id,
  )
  const { data: holdingsHistory = [] } = useHoldingsTimeSeries(row.portfolio_id, row.asset_symbol, row.asset_id)

  // Per-asset benchmark weight, used for the active-weight overlay.
  //
  // Member → its weight; read the file and the asset is absent → a real 0%;
  // no benchmark file → unavailable. A failed lookup THROWS, so it is neither
  // cached nor passed off as 0% — `benchmark` stays undefined, Active weight
  // is disabled, and a retry or refetch can still fill it in. See
  // lib/holdings/benchmark-membership.
  const {
    data: benchmark,
    isLoading: benchmarkLoading,
    refetch: refetchBenchmark,
  } = useQuery({
    queryKey: ['position-chart-benchmark-weight', row.portfolio_id, row.asset_id],
    queryFn: () => fetchBenchmarkWeight(
      supabase as unknown as BenchmarkQueryClient,
      row.portfolio_id as string,
      row.asset_id as string,
    ),
    enabled: !!row.portfolio_id && !!row.asset_id,
    staleTime: 5 * 60 * 1000,
  })

  // Render the chart as soon as price history is ready — that's the
  // dominant visual element. Lifecycle (decision/event markers) and
  // holdings (overlay line) layer in when they resolve, but the user
  // shouldn't stare at a spinner while they load. If we have neither
  // a price line nor a lifecycle yet, only then show a spinner.
  const isLoading = phLoading && lcLoading
  const hasHoldings = holdingsHistory.length > 0
  const isMobileViewport = useIsMobile()
  const chartHeight = 240
  const benchmarkPct = knownBenchmarkWeightPct(benchmark)
  // An Active Wt overlay chosen before the benchmark failed draws price only
  // rather than an empty area.
  const desktopOverlay: PositionOverlay = overlay === 'active_weight' && benchmarkPct == null ? 'none' : overlay
  // PositionChart requires a non-null lifecycle. While the real
  // lifecycle loads, supply a minimal stub so the chart renders the
  // price line without markers; the markers fill in once the live
  // lifecycle data lands and React Query swaps it.
  const effectiveLifecycle = lifecycle ?? {
    symbol: row.asset_symbol || '',
    assetName: null,
    timeline: [],
    currentPrice: null,
    avgEntryPrice: null,
    totalReturnPct: null,
    realizedPnL: null,
    unrealizedPnL: null,
    currentShares: 0,
  } as any

  const selectFromChart = (sourceId: string, sourceType: 'trade_queue_item' | 'portfolio_trade_event') => {
    if (!onSelectDecision) return
    // Only decisions map to rows in the accountability list —
    // execution events aren't first-class rows yet, so clicks
    // on fuzzy-match dots are a no-op for now.
    if (sourceType === 'trade_queue_item') onSelectDecision(sourceId)
  }

  /*
   * Phone: its own chart, full pane width, with scrub, range and a metric
   * switch built in. The phone header this replaced carried the metric as an
   * OptionPicker whose bottom sheet portals to <body> at z-60 — underneath
   * this z-85 overlay — so tapping "Shares" opened a menu nobody could see.
   */
  if (isMobileViewport) {
    return (
      <div className="bg-white dark:bg-gray-800">
        {isLoading ? (
          <div className="flex items-center justify-center" style={{ height: MOBILE_PLOT_HEIGHT + 140 }}>
            <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-blue-600" />
          </div>
        ) : priceHistory.length > 0 ? (
          <PositionChartMobile
            lifecycle={effectiveLifecycle}
            priceHistory={priceHistory}
            holdingsHistory={holdingsHistory}
            benchmark={benchmark ?? null}
            benchmarkLoading={benchmarkLoading}
            onRetryBenchmark={() => { void refetchBenchmark() }}
            symbol={row.asset_symbol}
            onSelectEvent={selectFromChart}
            metric={metric ?? localMetric}
            onMetricChange={onMetricChange ?? setLocalMetric}
            range={range !== undefined ? range : localRange}
            onRangeChange={onRangeChange ?? setLocalRange}
          />
        ) : (
          <div className="flex items-center justify-center px-4 py-10 text-[13px] text-gray-500 text-center dark:text-gray-400">
            No price history available for {row.asset_symbol || 'this asset'}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="shrink-0 bg-white border-t border-gray-200 dark:border-gray-700 dark:bg-gray-800">
        <div className="flex items-center justify-between px-4 py-1.5 bg-gray-50 border-b border-gray-100 dark:border-gray-800 dark:bg-gray-900">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-3.5 h-3.5 text-blue-500" />
              <span className="text-[11px] font-semibold text-gray-700 dark:text-gray-300">
                {row.asset_symbol || 'Price'}
              </span>
              {row.portfolio_name && (
                <span className="text-[10px] text-gray-400">in {row.portfolio_name}</span>
              )}
            </div>

            {/* Position overlay toggle */}
            <div className="flex items-center gap-0.5 p-0.5 bg-gray-200/60 rounded-md">
              {([
                { value: 'none' as PositionOverlay, label: 'Price Only' },
                { value: 'shares' as PositionOverlay, label: 'Shares' },
                { value: 'weight' as PositionOverlay, label: 'Weight' },
                { value: 'active_weight' as PositionOverlay, label: 'Active Wt' },
              ]).map(opt => {
                // Active weight needs a known benchmark weight; an unknown one
                // is not 0%.
                const blocked = opt.value === 'active_weight' && benchmarkPct == null
                return (
                  <button
                    key={opt.value}
                    onClick={() => setOverlay(opt.value)}
                    disabled={blocked}
                    title={blocked ? (benchmarkLoading ? 'Loading benchmark data…' : 'Benchmark data unavailable') : undefined}
                    className={`px-2 py-0.5 text-[10px] font-medium rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                      overlay === opt.value
                        ? 'bg-white text-gray-900 shadow-sm dark:text-white dark:bg-gray-800'
                        : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-200 dark:text-gray-400'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          </div>

          {lifecycle && (
            <div className="flex items-center gap-3 text-[10px]">
              {lifecycle.avgEntryPrice != null && (
                <span className="text-gray-500 dark:text-gray-400">Entry <span className="font-medium text-gray-700 dark:text-gray-300">${lifecycle.avgEntryPrice.toFixed(2)}</span></span>
              )}
              {lifecycle.currentPrice != null && (
                <span className="text-gray-500 dark:text-gray-400">Now <span className="font-medium text-gray-700 dark:text-gray-300">${lifecycle.currentPrice.toFixed(2)}</span></span>
              )}
              {lifecycle.totalReturnPct != null && (
                <span className={`font-semibold ${lifecycle.totalReturnPct >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                  {lifecycle.totalReturnPct >= 0 ? '+' : ''}{lifecycle.totalReturnPct.toFixed(1)}%
                </span>
              )}
            </div>
          )}
        </div>
      <div className="px-2 py-1">
        {isLoading ? (
          <div className="flex items-center justify-center" style={{ height: chartHeight }}>
            <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-blue-600" />
          </div>
        ) : priceHistory.length > 0 ? (
          <PositionChart
            lifecycle={effectiveLifecycle}
            priceHistory={priceHistory}
            holdingsHistory={hasHoldings && desktopOverlay !== 'none' ? holdingsHistory : undefined}
            overlayField={desktopOverlay !== 'none' ? desktopOverlay : undefined}
            benchmarkWeightPct={benchmarkPct}
            symbol={row.asset_symbol}
            onSelectEvent={selectFromChart}
            height={chartHeight}
          />
        ) : (
          <div
            className="flex items-center justify-center text-[11px] text-gray-400 text-center px-3"
            style={{ height: chartHeight }}
          >
            No price history available for {row.asset_symbol || 'this asset'}
          </div>
        )}
      </div>
    </div>
  )
}

// ============================================================
// Manual Match Panel
// ============================================================

// ============================================================
// Skip Decision Button (mark as intentionally not executed)
// ============================================================

function SkipDecisionButton({ decisionId }: { decisionId: string }) {
  const [isOpen, setIsOpen] = useState(false)
  const [reason, setReason] = useState('')
  const skipM = useMarkDecisionSkipped()

  if (!isOpen) {
    return (
      <button
        onClick={() => setIsOpen(true)}
        className="flex items-center gap-1.5 text-[10px] text-gray-400 hover:text-gray-600 transition-colors dark:hover:text-gray-300"
      >
        <XCircle className="w-3 h-3" />
        Mark as skipped
      </button>
    )
  }

  return (
    <div className="border border-gray-200 rounded-lg p-3 bg-white dark:border-gray-700 dark:bg-gray-800">
      <div className="text-[11px] font-semibold text-gray-700 mb-2 dark:text-gray-300">Why was this not executed?</div>
      <div className="flex flex-wrap gap-1.5 mb-2">
        {['Market moved away', 'Thesis changed', 'Risk limits', 'Sizing constraint', 'Superseded by another trade'].map(r => (
          <button
            key={r}
            onClick={() => setReason(r)}
            className={`px-2 py-0.5 text-[10px] rounded-full border transition-colors ${
              reason === r
                ? 'border-gray-400 bg-gray-100 text-gray-900 dark:text-white dark:bg-gray-800'
                : 'border-gray-200 text-gray-500 hover:border-gray-300 dark:border-gray-700 dark:text-gray-400'
            }`}
          >
            {r}
          </button>
        ))}
      </div>
      <input
        type="text"
        placeholder="Or type a reason..."
        value={reason}
        onChange={e => setReason(e.target.value)}
        className="w-full text-[11px] border border-gray-200 rounded-md px-2.5 py-1.5 mb-2 focus:outline-none focus:ring-1 focus:ring-primary-400 dark:border-gray-700"
      />
      <div className="flex items-center gap-2">
        <button
          onClick={() => { if (reason.trim()) skipM.mutate({ decisionId, reason: reason.trim() }) }}
          disabled={!reason.trim() || skipM.isPending}
          className="px-3 py-1 text-[11px] font-medium bg-gray-800 text-white rounded-md hover:bg-gray-900 disabled:opacity-40"
        >
          {skipM.isPending ? 'Saving...' : 'Confirm Skip'}
        </button>
        <button
          onClick={() => { setIsOpen(false); setReason('') }}
          className="px-3 py-1 text-[11px] text-gray-500 hover:text-gray-700 dark:hover:text-gray-200 dark:text-gray-400"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

// ============================================================
// Manual Match Panel
// ============================================================

function ManualMatchPanel({ row }: { row: AccountabilityRow }) {
  const [isOpen, setIsOpen] = useState(false)
  const { data: candidates = [], isLoading } = useCandidateTradeEvents(isOpen ? row : null)
  const matchM = useManualMatch()

  // Exclude already-matched events
  const matchedIds = new Set(row.matched_executions.map(m => m.event_id))
  const available = candidates.filter(c => !matchedIds.has(c.id))

  if (row.execution_status === 'not_applicable') return null

  if (!isOpen) {
    return (
      <button
        onClick={() => setIsOpen(true)}
        className="flex items-center gap-1.5 text-[10px] text-gray-500 hover:text-teal-600 transition-colors mt-1 dark:text-gray-400"
      >
        <Link2 className="w-3 h-3" />
        Match to trade
      </button>
    )
  }

  return (
    <div className="border border-gray-200 rounded-lg p-3 bg-white mt-1 dark:border-gray-700 dark:bg-gray-800">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1.5">
          <Link2 className="w-3.5 h-3.5 text-teal-600" />
          <span className="text-[11px] font-semibold text-gray-700 dark:text-gray-300">Match to a trade event</span>
        </div>
        <button onClick={() => setIsOpen(false)} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-4">
          <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-teal-600" />
        </div>
      ) : available.length === 0 ? (
        <div className="text-center py-4">
          <p className="text-[11px] text-gray-400">No unlinked trade events found for {row.asset_symbol || 'this asset'}</p>
          <p className="text-[10px] text-gray-400 mt-1">Trade events are detected from portfolio holdings changes</p>
        </div>
      ) : (
        /* `overflow-auto` scrolled both axes. Phone scrollbars are hidden
           globally, and the overlay clips horizontally, so a row that
           overran its ~310px card scrolled sideways with nothing to show it
           — invisible and undiscoverable. The rows wrap now, so there is
           nothing to scroll horizontally, and only the list scrolls. */
        <div className="space-y-1.5 max-h-48 overflow-y-auto overflow-x-hidden">
          {available.map(evt => (
            <div
              key={evt.id}
              className="flex items-center justify-between p-2 rounded border border-gray-100 hover:border-teal-300 hover:bg-teal-50/30 transition-colors dark:border-gray-800"
            >
              {/* Wraps rather than overflowing: the phone type-lift renders
                  these ~30% wider than they were laid out for, and the
                  "linked elsewhere" chip is what tipped the row over. */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="text-[8px] font-bold uppercase tracking-wide px-1.5 py-[2px] rounded bg-gray-100 text-gray-600 shrink-0 dark:text-gray-400 dark:bg-gray-800">
                  {evt.action_type}
                </span>
                <span className="text-[10px] text-gray-500 dark:text-gray-400">{format(new Date(evt.event_date), 'MMM d, yyyy')}</span>
                {evt.quantity_delta != null && (
                  <span className={`text-[10px] font-medium ${evt.quantity_delta > 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                    {evt.quantity_delta > 0 ? '+' : ''}{evt.quantity_delta.toLocaleString()} shs
                  </span>
                )}
                {evt.linked_trade_idea_id && (
                  <span className="text-[8px] text-amber-600 bg-amber-50 px-1 py-[1px] rounded">linked elsewhere</span>
                )}
              </div>
              <button
                onClick={() => matchM.mutate({ eventId: evt.id, decisionId: row.decision_id })}
                disabled={matchM.isPending || !!evt.linked_trade_idea_id}
                className="text-[10px] font-medium text-teal-600 hover:text-teal-700 disabled:text-gray-300 shrink-0 ml-2"
              >
                {matchM.isPending ? '...' : 'Link'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ============================================================
// Main Page
// ============================================================

// ============================================================
// Scorecards View (redesigned)
// ============================================================

type ScorecardSection = 'analysts' | 'pms'

function ScorecardsView({ portfolioId }: { portfolioId: string | null }) {
  const [section, setSection] = useState<ScorecardSection>('analysts')
  const isPhone = useIsMobile()

  if (isPhone) {
    // Phone: a compact Analyst / PM switch and no horizontal scroll; the cards
    // below have their own phone layout (ScorecardViews).
    return (
      <div data-slot="scorecards-phone" className="flex-1 overflow-y-auto overflow-x-hidden px-3 pt-3 pb-6">
        <div role="tablist" aria-label="Scorecard" className="inline-flex items-center p-0.5 rounded-lg bg-gray-100 mb-3 dark:bg-gray-900">
          {(['analysts', 'pms'] as const).map(s => (
            <button
              key={s}
              type="button"
              role="tab"
              aria-selected={section === s}
              onClick={() => setSection(s)}
              className={clsx(
                'no-touch-target tap-pad h-8 min-w-[72px] px-3 rounded-md text-[13px] font-medium transition-colors',
                section === s ? 'bg-white text-gray-900 shadow-sm dark:bg-gray-700 dark:text-white' : 'text-gray-500 dark:text-gray-400',
              )}
            >
              {s === 'analysts' ? 'Analyst' : 'PM'}
            </button>
          ))}
        </div>
        {section === 'analysts' ? <AnalystScorecardsView portfolioId={portfolioId} /> : <PMScorecardsView portfolioId={portfolioId} />}
      </div>
    )
  }

  return (
    <div className="flex-1 overflow-auto p-3 sm:p-4">
      <div className="max-w-7xl mx-auto">
        {/* Section Toggle */}
        <div className="flex items-center gap-1 bg-gray-100 rounded-lg p-1 w-fit mb-4 dark:bg-gray-800">
          <button
            onClick={() => setSection('analysts')}
            className={`px-4 py-1.5 text-[12px] font-medium rounded-md transition-colors ${
              section === 'analysts'
                ? 'bg-white text-gray-900 shadow-sm dark:text-white dark:bg-gray-800'
                : 'text-gray-600 hover:text-gray-900 dark:hover:text-white dark:text-gray-400'
            }`}
          >
            Analyst Performance
          </button>
          <button
            onClick={() => setSection('pms')}
            className={`px-4 py-1.5 text-[12px] font-medium rounded-md transition-colors ${
              section === 'pms'
                ? 'bg-white text-gray-900 shadow-sm dark:text-white dark:bg-gray-800'
                : 'text-gray-600 hover:text-gray-900 dark:hover:text-white dark:text-gray-400'
            }`}
          >
            PM Performance
          </button>
        </div>

        {section === 'analysts' ? <AnalystScorecardsView portfolioId={portfolioId} /> : <PMScorecardsView portfolioId={portfolioId} />}
      </div>
    </div>
  )
}

// ============================================================
// Main Page
// ============================================================

export function DecisionAccountabilityPage({ onItemSelect, focusDecisionId = null, onFocusConsumed }: DecisionAccountabilityPageProps) {
  // Hoisted above state so the lazy initializers can hydrate from the
  // sessionStorage snapshot keyed per (user, org).
  const { user: pilotBannerUser } = useAuth()
  const { currentOrgId: pilotBannerOrgId } = useOrganization()
  const persisted = useMemo(
    () => readOutcomesState(pilotBannerUser?.id, pilotBannerOrgId),
    // Only re-hydrate on identity change, not on every render. Subsequent
    // updates flow through the writer effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pilotBannerUser?.id, pilotBannerOrgId],
  )

  const [activeTab, setActiveTab] = useState<OutcomesSubTab>(() => persisted?.activeTab ?? 'decisions')
  const [selectedPortfolioId, setSelectedPortfolioId] = useState<string | null>(() => persisted?.selectedPortfolioId ?? null)
  const { data: allPortfolios = [], isSuccess: portfoliosLoaded } = usePortfoliosForFilter()

  // The ledger, its column headers and the 440px detail column are all
  // desktop-shaped; the phone gets a list and a full-screen detail.
  const isMobileViewport = useIsMobile()

  /*
   * The portfolio filter that is actually applied.
   *
   * `selectedPortfolioId` is restored from sessionStorage without being
   * checked against the portfolios that exist now, so a snapshot naming a
   * portfolio that has since been deleted or moved out of reach kept
   * filtering the data while the `<select>` — finding no matching option —
   * displayed "All portfolios". The control and the dataset disagreed, and
   * the control was the one telling the truth about nothing.
   *
   * So an id that is not in the current list resolves to "no filter". Only
   * once the list has actually loaded: an empty array during the fetch is
   * not evidence that the id is stale, and treating it as such would drop a
   * valid filter for a frame and refetch the wrong rows.
   */
  const effectivePortfolioId = useMemo(
    () => resolvePortfolioFilter(selectedPortfolioId, allPortfolios, portfoliosLoaded),
    [selectedPortfolioId, allPortfolios, portfoliosLoaded],
  )

  // Clear the stale value at the source too, so it stops being persisted and
  // the selector, the dataset and the snapshot all say the same thing.
  useEffect(() => {
    if (selectedPortfolioId && portfoliosLoaded && effectivePortfolioId === null) {
      setSelectedPortfolioId(null)
    }
  }, [selectedPortfolioId, portfoliosLoaded, effectivePortfolioId])
  const [filters, setFilters] = useState<Partial<AccountabilityFilters>>(() => persisted?.filters ?? {
    showApproved: true,
    showRejected: true,
    showCancelled: true,
    resultFilter: 'all',
    directionFilter: [],
  })
  // Transient: never hydrated from the snapshot. See PersistedOutcomesState.
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [activeChipKey, setActiveChipKey] = useState<string>(() => persisted?.activeChipKey ?? 'all')
  const [colFilterOpen, setColFilterOpen] = useState<string | null>(null)
  const [typeFilter, setTypeFilter] = useState<string | null>(() => persisted?.typeFilter ?? null)
  const [tickerSearch, setTickerSearch] = useState(() => persisted?.tickerSearch ?? '')
  const [nameSearch, setNameSearch] = useState(() => persisted?.nameSearch ?? '')
  const [portfolioFilter, setPortfolioFilter] = useState<string | null>(() => persisted?.portfolioFilter ?? null)
  const [issueSearch, setIssueSearch] = useState(() => persisted?.issueSearch ?? '')
  const [actionFilter, setActionFilter] = useState<string | null>(() => persisted?.actionFilter ?? null)
  const [ownerFilter, setOwnerFilter] = useState<string | null>(() => persisted?.ownerFilter ?? null)
  const [sortBy, setSortBy] = useState<string>(() => persisted?.sortBy ?? 'date')
  const [sortDesc, setSortDesc] = useState(() => persisted?.sortDesc ?? true)
  // Batches | Trades. null = this device's default (phone Batches, desktop
  // Trades), resolved where the viewport is known below.
  const [decisionsViewChoice, setDecisionsViewChoice] = useState<DecisionsView | null>(() => persisted?.decisionsView ?? null)
  // Transient, like the selected decision: an ordinary return lands unsearched
  // on the batch list, not inside a batch.
  const [decisionSearch, setDecisionSearch] = useState('')
  const [openBatchId, setOpenBatchId] = useState<string | null>(null)
  const [openBatchShowAll, setOpenBatchShowAll] = useState(false)

  /* Declared above the writer that reads it, so the guard against persisting a
     focused view is never evaluating a binding defined further down. */
  const focusRef = useRef<string | null>(null)

  // Persist the user-visible "place" so leaving and returning to this
  // tab restores the same selection / filters / sort. Keyed per user+org
  // so each pilot client (and each user) tracks independently.
  useEffect(() => {
    /*
     * A focused arrival is not a place the reader chose.
     *
     * Landing here from the pilot mission widens the local filters so the one
     * decision being reviewed is actually on screen. Writing that widened view
     * to the snapshot would replace the portfolio, dates and searches the
     * reader had set, and they would find them gone on their next ordinary
     * visit. So while a focus is being honoured nothing is persisted; the
     * moment they touch a control the focus is released and this resumes.
     */
    if (focusRef.current) return
    writeOutcomesState(pilotBannerUser?.id, pilotBannerOrgId, {
      activeTab,
      selectedPortfolioId,
      activeChipKey,
      typeFilter,
      tickerSearch,
      nameSearch,
      portfolioFilter,
      issueSearch,
      actionFilter,
      ownerFilter,
      sortBy,
      sortDesc,
      filters,
      decisionsView: decisionsViewChoice,
    })
  }, [
    pilotBannerUser?.id, pilotBannerOrgId,
    activeTab, selectedPortfolioId, activeChipKey,
    typeFilter, tickerSearch, nameSearch, portfolioFilter,
    issueSearch, actionFilter, ownerFilter, sortBy, sortDesc, filters,
    decisionsViewChoice,
  ])

  /*
   * Land on the decision the mission sent them to see.
   *
   * `selectedId` is the page's own focus semantics, keyed on `decision_id`,
   * and it is reused rather than replaced. The rest is the minimum widening
   * that makes a specific decision reachable: this page scopes by portfolio,
   * by date range and by several local searches, so a pilot could arrive at
   * exactly the right screen and find their decision filtered out of it —
   * correct page, invisible row, step stuck.
   *
   * Once only, per arrival. Nothing is written to the persisted snapshot
   * while it holds, so the reader's own portfolio, dates and searches survive
   * untouched — see the writer above. The filters are widened, never
   * narrowed, so this can only ever reveal rows.
   *
   * Consumed, not remembered. The id arrives on the Outcomes tab's data, which
   * DashboardPage keeps (and persists) for the life of the tab — so honouring
   * it on every mount reopened the same decision each time the reader came
   * back to Outcomes. Having opened it, the page reports `onFocusConsumed` and
   * the shell strips the id from the tab. The effect runs when the id
   * changes, so a later "View in Outcomes" puts one back and is honoured
   * again, even for the same decision.
   */
  useEffect(() => {
    if (!focusDecisionId) return
    focusRef.current = focusDecisionId
    setSelectedPortfolioId(null)
    setPortfolioFilter(null)
    setTypeFilter(null)
    setTickerSearch('')
    setNameSearch('')
    setIssueSearch('')
    setActiveChipKey('all')
    setFilters(prev => ({
      ...prev,
      showApproved: true,
      showRejected: true,
      showCancelled: true,
      resultFilter: 'all',
      // The one that silently hides an old decision. Cleared rather than
      // widened to a guessed window, because the tutorial idea may be any age.
      dateRange: undefined,
    }))
    setSelectedId(focusDecisionId)
    onFocusConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusDecisionId])

  const pilotMode = usePilotMode()
  /*
   * `effectiveIsPilot`, not `isPilot`.
   *
   * `isPilot` is only "this org is flagged as a pilot", which stays true after
   * graduation — the flag is kept for audit. `effectiveIsPilot` is the same
   * value minus graduation, and it is what every other pilot surface reads to
   * decide whether the reader is still being taught. Reading the raw flag here
   * meant graduation did not retire the "Finish the loop" banner; it survived
   * only because the banner sets its own local dismissal on the way out, so a
   * graduated pilot whose browser storage was cleared, or who opened Outcomes
   * on another machine, was invited to finish a loop they had already
   * finished. The durable stage mark added in 7fa357f also retires it, so this
   * is the second of two guards rather than the only one — but a surface that
   * asks the wrong question is worth fixing even when something downstream
   * happens to catch it.
   */
  const showPilotOutcomesBanner = pilotMode.effectiveIsPilot && !pilotMode.isLoading
  /*
   * Arriving here is not graduating.
   *
   * This page used to write `graduated` on mount once `outcomes_unlocked` was
   * set — and that is set by Trade Book basics step 3, "Open Outcomes". So
   * finishing Trade Book basics and landing here graduated the pilot before
   * Close the loop, and graduation is what opens the whole app, the standalone
   * Ideas app included.
   *
   * The mission is the one writer now (`usePilotMission`, mounted below). It
   * writes `graduated` when all five steps are done, and step 5 is marked by
   * this page only once it has loaded the tutorial decision.
   */

  // Merge portfolio selection into filters. `effectivePortfolioId`, not the
  // raw persisted one, so a stale id can never reach the query.
  const effectiveFilters = useMemo(() => ({
    ...filters,
    portfolioIds: effectivePortfolioId ? [effectivePortfolioId] : [],
  }), [filters, effectivePortfolioId])

  const { rows, unmatchedExecutions, summary, isLoading, isError, refetch } = useDecisionAccountability({ filters: effectiveFilters })

  // Bulk-fetch structured Decision Quality reviews for every row in
  // view. The verdict engine downstream consults this map to promote
  // a row from `evaluate` → `resolved` once `decision_quality` has
  // been set on the corresponding decision_reviews row.
  const decisionIds = useMemo(() => rows.map(r => r.decision_id), [rows])
  const { data: reviewsById } = useDecisionReviewsByIds(decisionIds)

  /*
   * Pilot mission stage 5 is NOT marked here any more.
   *
   * It was marked as soon as this page loaded one of the pilot's decisions,
   * which completed "Close the loop" on arrival — before the reader had done
   * anything on Outcomes. Each stage now completes when its app's Getting
   * Started is finished, so the mark is written by PilotOutcomesGetStarted
   * once "Finish the loop" is done.
   *
   * The mission stays mounted here: it is the one graduation writer, and
   * finishing Outcomes is what completes the mission, so graduation happens
   * on this page rather than on the next visit home.
   */
  const pilotMission = usePilotMission()

  /** Promote a row's intel from `evaluate` → `resolved` once the user
   *  has captured a reflection (thesis call OR reflection note). The
   *  presence of either signal is enough — Tesseract has the context
   *  it needed. Negative-outcome rows stay 'hurting' (impact signal
   *  still leads), but their actionNeeded shifts to "View review". */
  const promoteWithReview = (intel: DecisionIntelligence, decisionId: string): DecisionIntelligence => {
    const r = reviewsById?.get(decisionId)
    const hasReflection = !!r?.thesis_played_out || !!(r?.process_note || '').trim()
    if (!hasReflection) return intel
    if (intel.verdict === 'evaluate' || intel.verdict === 'working') {
      return {
        ...intel,
        verdict: 'resolved',
        verdictLabel: 'Reviewed',
        actionNeeded: 'View review',
        urgency: 'none',
      }
    }
    if (intel.verdict === 'hurting') {
      return { ...intel, actionNeeded: 'View review', urgency: 'medium' }
    }
    return intel
  }

  // Decision intelligence
  const rowIntels = useMemo(() =>
    rows.map(row => ({ row, intel: promoteWithReview(inferDecisionIntelligence(row), row.decision_id) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, reviewsById]
  )
  const processHealth = useMemo(() => buildProcessHealth(rows), [rows])
  const smartChips = useMemo(() => buildSmartChips(processHealth.counts), [processHealth.counts])

  // Sort rows
  const sortedRows = useMemo(() => {
    const sorted = [...rows]
    sorted.sort((a, b) => {
      let cmp = 0
      switch (sortBy) {
        case 'lag': cmp = (a.days_since_decision ?? -1) - (b.days_since_decision ?? -1); break
        case 'ticker': cmp = (a.asset_symbol || '').localeCompare(b.asset_symbol || ''); break
        case 'name': cmp = (a.asset_name || '').localeCompare(b.asset_name || ''); break
        case 'portfolio': cmp = (a.portfolio_name || '').localeCompare(b.portfolio_name || ''); break
        case 'result': cmp = (a.move_since_decision_pct ?? -999) - (b.move_since_decision_pct ?? -999); break
        case 'pnl': cmp = (a.impact_proxy ?? -Infinity) - (b.impact_proxy ?? -Infinity); break
        case 'owner': cmp = (a.owner_name || '').localeCompare(b.owner_name || ''); break
        case 'state': cmp = (a.execution_status || '').localeCompare(b.execution_status || ''); break
        case 'type': cmp = (a.direction || '').localeCompare(b.direction || ''); break
        case 'date': default: {
          const aDate = a.approved_at || a.created_at
          const bDate = b.approved_at || b.created_at
          cmp = aDate.localeCompare(bDate)
          break
        }
      }
      return sortDesc ? -cmp : cmp
    })
    return sorted
  }, [rows, sortBy, sortDesc])

  // Apply chip filter
  // Urgency ranking for sort
  const URGENCY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, none: 4 }

  const displayRows = useMemo(() => {
    const activeChip = smartChips.find(c => c.key === activeChipKey)
    let mapped = sortedRows.map(row => {
      const match = rowIntels.find(ri => ri.row.decision_id === row.decision_id)
      return { row, intel: match?.intel ?? inferDecisionIntelligence(row) }
    })
    /*
     * The smart-chip selection is shared Outcomes state, not a table-view
     * preference — it is the same "what needs attention" idea the phone
     * shows as the review-status card — so it applies on both.
     */
    if (activeChip && activeChip.key !== 'all') mapped = mapped.filter(({ intel }) => activeChip.filterFn(intel))

    /*
     * The desktop column filters, applied only where their controls exist.
     * See `outcomesFilterScope` — the rule and the reasoning live with the
     * function so the tests exercise the shipped code rather than a copy.
     */
    mapped = applyColumnFilters(
      mapped,
      { typeFilter, tickerSearch, nameSearch, portfolioFilter, issueSearch, actionFilter, ownerFilter },
      { isMobileViewport },
    )
    // Sort by urgency (critical first) then by existing sort
    mapped.sort((a, b) => {
      const ua = URGENCY_RANK[a.intel.urgency] ?? 4
      const ub = URGENCY_RANK[b.intel.urgency] ?? 4
      if (ua !== ub) return ua - ub
      return 0
    })
    return mapped
  }, [sortedRows, rowIntels, activeChipKey, smartChips, typeFilter, tickerSearch, nameSearch, portfolioFilter, issueSearch, actionFilter, ownerFilter, isMobileViewport])

  const selectedRow = useMemo(
    () => sortedRows.find(r => r.decision_id === selectedId) || null,
    [sortedRows, selectedId],
  )

  // One search, both views: Trades by ticker / company / batch name; Batches
  // by batch name, or by a trade inside the batch (lib/outcomes/batch-groups).
  const searchedTrades = useMemo(
    () => (decisionSearch.trim() ? displayRows.filter(({ row }) => rowMatchesSearch(row, decisionSearch)) : displayRows),
    [displayRows, decisionSearch],
  )
  const batchGrouping = useMemo(() => groupByBatch(displayRows, decisionSearch), [displayRows, decisionSearch])
  const openBatch = openBatchId ? batchGrouping.groups.find(g => g.batch.id === openBatchId) ?? null : null
  const selectTrade = (row: AccountabilityRow) => {
    setSelectedId(row.decision_id === selectedId ? null : row.decision_id)
    // Tick step 1 of the pilot Outcomes Get Started banner — selecting a
    // decision counts as inspecting the result.
    try { window.dispatchEvent(new CustomEvent('pilot-outcomes:result-inspected')) } catch { /* ignore */ }
  }

  /*
   * A section asked for while no decision is open.
   *
   * "Finish the loop" steps 2 and 3 send `outcomes:open-section` (thesis /
   * performance). Only an open detail's StorySections listen for it, so from
   * the page itself — where Open Outcomes now lands — the arrows did nothing.
   *
   * With no detail open, the page opens the decision the mission is reviewing
   * (the first visible decision when that one is not on the list), then
   * repeats the request once the detail has mounted, so its section opens and
   * scrolls into view exactly as it does when the detail was already open.
   * With a detail open the page stays out of it.
   */
  const selectedRowRef = useRef(selectedRow)
  selectedRowRef.current = selectedRow
  const sectionTargetRef = useRef({ displayRows, sortedRows, reviewId: pilotMission.reviewIdeaId })
  sectionTargetRef.current = { displayRows, sortedRows, reviewId: pilotMission.reviewIdeaId }
  const pendingSectionRef = useRef<string | null>(null)

  useEffect(() => {
    const onOpenSection = (e: Event) => {
      const sectionId = (e as CustomEvent).detail?.sectionId as string | undefined
      if (!sectionId || selectedRowRef.current) return
      const { displayRows: visible, sortedRows: all, reviewId } = sectionTargetRef.current
      const target = (reviewId && (visible.find(d => d.row.decision_id === reviewId)?.row ?? all.find(r => r.decision_id === reviewId)))
        || visible[0]?.row
      if (!target) return
      pendingSectionRef.current = sectionId
      setSelectedId(target.decision_id)
      try { window.dispatchEvent(new CustomEvent('pilot-outcomes:result-inspected')) } catch { /* ignore */ }
    }
    window.addEventListener('outcomes:open-section', onOpenSection)
    return () => window.removeEventListener('outcomes:open-section', onOpenSection)
  }, [])

  useEffect(() => {
    const sectionId = pendingSectionRef.current
    if (!selectedRow || !sectionId) return
    pendingSectionRef.current = null
    // After the detail's own effects have registered its section listeners.
    setTimeout(() => {
      try { window.dispatchEvent(new CustomEvent('outcomes:open-section', { detail: { sectionId } })) } catch { /* ignore */ }
    }, 0)
  }, [selectedRow])

  // Prefetch chart + reflection data for the top visible rows so
  // clicking a row paints with warm cache. Without this, the user
  // hits a 1-2s cold-start (Yahoo Finance for price history, plus
  // 4-5 sequential queries for lifecycle/holdings/reflections) on
  // every first selection.
  const prefetchClient = useQueryClient()
  useEffect(() => {
    const top = sortedRows.slice(0, 5)
    if (top.length === 0) return

    // Unique (asset_id, portfolio_id, symbol) tuples — chart bundle key.
    const uniqueChartKeys = new Map<string, { assetId: string; portfolioId: string; symbol: string }>()
    for (const r of top) {
      if (r.asset_id && r.portfolio_id && r.asset_symbol) {
        uniqueChartKeys.set(`${r.asset_id}:${r.portfolio_id}:${r.asset_symbol}`, {
          assetId: r.asset_id,
          portfolioId: r.portfolio_id,
          symbol: r.asset_symbol,
        })
      }
    }

    // Fire prefetches in parallel. Each is a no-op if the cache
    // already has fresh data for that query key.
    //
    // CHART BUNDLE: one RPC returning lifecycle + price + holdings
    // source rows + Yahoo fallback if the cache is empty for that
    // symbol. By prefetching the bundle (not just price history) on
    // Outcomes mount, the click → chart-paint path is purely cache
    // reads — price line and shares overlay arrive together because
    // they're sliced from the same cached payload.
    for (const { assetId, portfolioId, symbol } of uniqueChartKeys.values()) {
      // Resolve only the RPC during prefetch — Yahoo fallback streams
      // in later through useChartBundle's effect once the bundle lands
      // in cache. Blocking prefetch on Yahoo would serialize 5 outbound
      // HTTPS calls (~5-10s) before any row click could read warm data.
      void prefetchClient.prefetchQuery({
        queryKey: ['position-chart-bundle', assetId, portfolioId, symbol],
        queryFn: async () => {
          const { data, error } = await supabase.rpc('position_chart_payload', {
            p_asset_id: assetId,
            p_portfolio_id: portfolioId,
            p_symbol: symbol,
          })
          if (error) throw error
          const bundle = (data || {}) as any
          bundle.decisions = bundle.decisions || []
          bundle.events = bundle.events || []
          bundle.snapshots = bundle.snapshots || []
          bundle.priceHistory = bundle.priceHistory || []
          bundle.holdingsEvents = bundle.holdingsEvents || []
          bundle.portfolioAum = Number(bundle.portfolioAum || 0)
          return bundle
        },
        staleTime: 2 * 60 * 1000,
      })
    }

    // Note: deliberately NOT prefetching the position-lifecycle hook —
    // its return shape is a heavily transformed PositionLifecycle
    // object (computed return %, weighted entry, timeline merge),
    // and writing a different shape into ['position-lifecycle', ...]
    // would corrupt the cache and trip the chart's renderer. Lifecycle
    // queries are 4 parallel postgres reads (~200ms total) — fast
    // enough to leave on the critical path now that price history
    // (the real bottleneck) is hot.

    for (const decision of top) {
      // Reflections — same RPC useDecisionReflections calls. Single
      // round-trip; the cache key is shared so the real hook reuses it.
      // Prefetched for all top rows (not just top 3) so any click in
      // the visible window opens to a warm reflections panel.
      void prefetchClient.prefetchQuery({
        queryKey: ['decision-reflections', decision.decision_id],
        queryFn: async () => {
          const { data, error } = await supabase.rpc('decision_reflections_payload', {
            p_decision_id: decision.decision_id,
          })
          if (error) throw error
          const payload = (data || {}) as any
          return {
            reflections: payload.reflections || [],
            acceptedTradeId: payload.acceptedTradeId ?? null,
            decisionRequestId: payload.decisionRequestId ?? null,
          }
        },
        staleTime: 5 * 60_000,
      })

      // Decision story — single RPC bundling the right pane's primary
      // payload (theses, decision request, accepted trade, execution
      // rationale, idea extras). Without this prefetch, the right pane
      // hits a cold round-trip on every first click.
      const firstExecId = decision.matched_executions?.[0]?.event_id || null
      void prefetchClient.prefetchQuery({
        queryKey: ['decision-story', decision.decision_id, firstExecId],
        queryFn: () => fetchDecisionStory(decision.decision_id, firstExecId),
        staleTime: 60_000,
      })

      // Decision review — single-row read keyed on decision_id. The
      // bulk-fetch (useDecisionReviewsByIds) already pulls these for
      // verdict promotion; seeding the per-row cache here means the
      // detail-pane's useDecisionReview hits warm cache on click.
      void prefetchClient.prefetchQuery({
        queryKey: ['decision-review', decision.decision_id],
        queryFn: async () => {
          const { data, error } = await supabase
            .from('decision_reviews')
            .select('*')
            .eq('decision_id', decision.decision_id)
            .maybeSingle()
          if (error) throw error
          return data ?? null
        },
        staleTime: 5 * 60_000,
      })
    }
    // We intentionally don't depend on `prefetchClient` because it's
    // stable; including it would re-prefetch on every render that
    // touches sortedRows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortedRows])

  const handleSort = (col: 'date' | 'lag' | 'ticker' | 'result' | 'pnl') => {
    if (sortBy === col) {
      setSortDesc(!sortDesc)
    } else {
      setSortBy(col)
      setSortDesc(true)
    }
  }

  // Column definitions — every column has sort + filter
  // Portfolio column only shows when viewing all portfolios
  type ColDef = { id: string; label: string; sortKey: string; filterType: 'dropdown' | 'search' }
  const columnHeaders: ColDef[] = useMemo(() => {
    const cols: ColDef[] = [
      { id: 'state', label: 'State', sortKey: 'state', filterType: 'dropdown' },
      { id: 'age', label: 'Age', sortKey: 'lag', filterType: 'dropdown' },
      { id: 'type', label: 'Type', sortKey: 'type', filterType: 'dropdown' },
      { id: 'ticker', label: 'Ticker', sortKey: 'ticker', filterType: 'search' },
      { id: 'name', label: 'Name', sortKey: 'name', filterType: 'search' },
    ]
    if (!effectivePortfolioId) {
      cols.push({ id: 'portfolio', label: 'Portfolio', sortKey: 'portfolio', filterType: 'dropdown' })
    }
    cols.push(
      { id: 'issue', label: 'Insight', sortKey: 'state', filterType: 'search' },
      { id: 'pnl', label: 'P&L', sortKey: 'pnl', filterType: 'dropdown' },
      { id: 'return', label: 'Return', sortKey: 'result', filterType: 'dropdown' },
      { id: 'action', label: 'Action', sortKey: 'state', filterType: 'dropdown' },
      { id: 'owner', label: 'Owner', sortKey: 'owner', filterType: 'dropdown' },
      { id: 'date', label: 'Date', sortKey: 'date', filterType: 'dropdown' },
    )
    return cols
  }, [effectivePortfolioId])

  const MAIN_GRID = effectivePortfolioId ? GRID_WITHOUT_PORTFOLIO : GRID_WITH_PORTFOLIO
  // Phone: the detail is a full-screen layer over the list, so Back closes it
  // and leaves the reader on Outcomes rather than taking them out of the app.
  useDismissOnBack(isMobileViewport && !!selectedRow, () => setSelectedId(null), { enabled: isMobileViewport })
  const decisionsView: DecisionsView = decisionsViewChoice ?? (isMobileViewport ? 'batches' : 'trades')
  // An opened batch is a level of the list: Back returns to the batches.
  useDismissOnBack(isMobileViewport && decisionsView === 'batches' && !!openBatch, () => setOpenBatchId(null), { enabled: isMobileViewport })
  const openBatchOnPhone = (batchId: string) => { setOpenBatchId(batchId); setOpenBatchShowAll(false) }

  // Unique values for dropdown filters
  const uniquePortfolios = useMemo(() => [...new Set(rows.map(r => r.portfolio_name).filter(Boolean))].sort() as string[], [rows])
  const uniqueOwners = useMemo(() => [...new Set(rows.map(r => r.owner_name).filter(Boolean))].sort() as string[], [rows])

  return (
    <div className="h-full flex flex-col bg-white dark:bg-gray-800">
      {/* ── HEADER ─────────────────────────────────────────── */}
      <div className="bg-white border-b border-gray-200 px-3 sm:px-5 shrink-0 dark:border-gray-700 dark:bg-gray-800">
        {isMobileViewport ? (
          /* Phone header: title and the Decisions / Scorecards switch on one
             line, the portfolio as a full-width compact select, and on
             Decisions the range control. The desktop "ATTENTION" strip
             becomes the review-status card at the top of the list. */
          <div data-slot="outcomes-phone-header" className="pt-2 pb-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Target className="w-4 h-4 text-teal-600 shrink-0" />
                <h1 className="text-[17px] font-semibold text-gray-900 dark:text-white">Outcomes</h1>
              </div>
              <div role="tablist" aria-label="Outcomes view" className="inline-flex shrink-0 items-center p-0.5 rounded-lg bg-gray-100 dark:bg-gray-900">
                {(['decisions', 'scorecards'] as const).map(t => (
                  <button
                    key={t}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === t}
                    onClick={() => setActiveTab(t)}
                    className={clsx(
                      'no-touch-target tap-pad h-8 px-3 rounded-md text-[13px] font-medium transition-colors',
                      activeTab === t
                        ? 'bg-white text-gray-900 shadow-sm dark:bg-gray-700 dark:text-white'
                        : 'text-gray-500 dark:text-gray-400',
                    )}
                  >
                    {t === 'decisions' ? 'Decisions' : 'Scorecards'}
                  </button>
                ))}
              </div>
            </div>
            <select
              aria-label="Portfolio"
              /* The validated id, so the control shows the filter that is
                 actually applied rather than falling back to "All
                 portfolios" while a stale id still constrains the rows. */
              value={effectivePortfolioId || ''}
              onChange={e => setSelectedPortfolioId(e.target.value || null)}
              className="no-touch-target block w-full h-9 rounded-lg border border-gray-200 bg-white px-2.5 text-[14px] text-gray-900 dark:border-gray-700 dark:bg-gray-800 dark:text-white"
            >
              <option value="">All portfolios</option>
              {allPortfolios.map(p => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            {activeTab === 'decisions' && (
              <>
                <DecisionsViewControls
                  view={decisionsView}
                  onViewChange={(v) => { setDecisionsViewChoice(v); setOpenBatchId(null) }}
                  query={decisionSearch}
                  onQueryChange={setDecisionSearch}
                />
                <OutcomesRangeControl filters={filters} onChange={setFilters} />
              </>
            )}
          </div>
        ) : (
        <>
        {/* Row 1: Title + Tabs */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-2 pb-1.5">
          <div className="flex items-center gap-2 shrink-0">
            <Target className="w-4 h-4 text-teal-600" />
            <h1 className="text-[15px] font-semibold text-gray-900 dark:text-white">Outcomes</h1>
          </div>

          {/* Segmented control — wrapped in a gray pill so users can
              tell at a glance these are toggleable buttons, not page
              titles. The active button gets a white "lifted" surface
              with a subtle shadow; inactive buttons stay in the
              recessed gray track. */}
          <div className="inline-flex items-center bg-gray-100 border border-gray-200 rounded-md p-0.5 shrink-0 dark:border-gray-700 dark:bg-gray-800">
            <button onClick={() => setActiveTab('decisions')}
              className={`px-3.5 py-1 text-[12px] font-semibold rounded transition-all ${
                activeTab === 'decisions'
                  ? 'bg-white text-teal-700 shadow-sm border border-gray-200 dark:border-gray-700 dark:bg-gray-800'
                  : 'text-gray-600 hover:text-gray-900 dark:hover:text-white dark:text-gray-400'
              }`}>
              Decisions
            </button>
            <button onClick={() => setActiveTab('scorecards')}
              className={`px-3.5 py-1 text-[12px] font-semibold rounded transition-all ${
                activeTab === 'scorecards'
                  ? 'bg-white text-indigo-700 shadow-sm border border-gray-200 dark:border-gray-700 dark:bg-gray-800'
                  : 'text-gray-600 hover:text-gray-900 dark:hover:text-white dark:text-gray-400'
              }`}>
              Scorecards
            </button>
          </div>

          {/* Portfolio selector — shared across Decisions + Scorecards */}
          <div className="flex items-center gap-1.5 min-w-0 sm:shrink-0 sm:ml-2">
            <select
              value={effectivePortfolioId || ''}
              onChange={e => setSelectedPortfolioId(e.target.value || null)}
              className="min-w-0 max-w-[55vw] sm:max-w-none text-[12px] font-semibold border border-gray-300 rounded-md px-3 py-1.5 bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 cursor-pointer dark:border-gray-600 dark:text-white dark:bg-gray-800"
            >
              <option value="">All Portfolios</option>
              {allPortfolios.map(p => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>

          {activeTab === 'decisions' && (
            <div className="min-w-0 sm:ml-2">
              <DecisionsViewControls
                compact
                view={decisionsView}
                onViewChange={setDecisionsViewChoice}
                query={decisionSearch}
                onQueryChange={setDecisionSearch}
              />
            </div>
          )}

          <div className="hidden sm:block flex-1" />
        </div>

        {/* Row 2: Diagnosis banner — compact single row.
            Label + headline live on one line so the banner isn't 3
            stacked rows of text. Narrative collapses into a single
            quiet sub-line only when it adds info. The previous
            recommendation-chips row was removed — those filters
            duplicated the column-header filter UI below the table. */}
        {activeTab === 'decisions' && processHealth.counts.total > 0 && (() => {
          const hd = HEALTH_DISPLAY[processHealth.level]
          const isSevere = processHealth.level === 'critical' || processHealth.level === 'degraded'
          const hasNarrative = processHealth.narrative && processHealth.narrative !== processHealth.headline
          return (
            <div className="pb-2">
              <div className={`flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 rounded ${isSevere ? `border ${hd.borderColor} ${hd.bgColor} px-3 py-2` : 'py-0.5'}`}>
                <div className="flex-1 min-w-0">
                  {/* Single-line headline — label + breakdown + headline
                      all inline so the banner reads as one strip,
                      not three rows. */}
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className={`text-[11px] font-black uppercase tracking-wide ${hd.color} flex-shrink-0`}>{hd.label}</span>
                    {processHealth.primaryBreakdown && (
                      <span className={`text-[10px] font-semibold ${isSevere ? 'text-gray-700 dark:text-gray-300' : 'text-gray-500 dark:text-gray-400'} flex-shrink-0`}>· {processHealth.primaryBreakdown}</span>
                    )}
                    <span className={`text-[11px] leading-snug min-w-0 ${isSevere ? 'text-gray-800 dark:text-gray-100' : 'text-gray-500 dark:text-gray-400'} line-clamp-2 sm:truncate`}>
                      {processHealth.headline}
                    </span>
                  </div>
                  {hasNarrative && (
                    <p className={`hidden sm:block text-[10px] leading-snug mt-0.5 ${isSevere ? 'text-gray-500 dark:text-gray-400' : 'text-gray-400'}`}>
                      {processHealth.narrative}
                    </p>
                  )}
                </div>
                <div className="w-full sm:w-auto sm:shrink-0 min-w-0">
                  <FilterBar filters={filters} onChange={setFilters} />
                </div>
              </div>
            </div>
          )
        })()}
        </>
        )}
      </div>

      {/* Pilot Outcomes Get Started — 3-step "Finish the loop" strip.
          Graduation now happens entirely on Outcomes (no navigation
          away), so the strip's step CTAs scroll the right pane to
          the relevant section. When all 3 steps fire the strip
          auto-retires and the global PilotGraduationModal pops in
          place over Outcomes. */}
      {showPilotOutcomesBanner && !isMobileViewport && (
        <PilotOutcomesGetStarted
          userId={pilotBannerUser?.id}
          orgId={pilotBannerOrgId}
        />
      )}

      {activeTab === 'scorecards' ? (
        <ScorecardsView portfolioId={effectivePortfolioId} />
      ) : (
      <>

      {/* ── CONTENT ────────────────────────────────────────── */}
      <div className="flex-1 min-h-0">
        {(
          /* ── Main Decision Table + Detail + Bottom Chart ── */
          <div className="h-full flex border-t border-gray-200 overflow-hidden dark:border-gray-700">
            {/* Left: Table rows + chart below */}
            <div className="flex-1 min-w-0 flex flex-col bg-white dark:bg-gray-800">
              {/* Column headers */}
              {!isMobileViewport && <div className={`grid ${MAIN_GRID} bg-gray-50 border-b border-gray-200 shrink-0`}>
                {columnHeaders.map(col => (
                  <TableColHeader
                    key={col.id} col={col}
                    sortBy={sortBy} sortDesc={sortDesc} onSort={handleSort}
                    colFilterOpen={colFilterOpen} setColFilterOpen={setColFilterOpen}
                    activeChipKey={activeChipKey} setActiveChipKey={setActiveChipKey} smartChips={smartChips}
                    typeFilter={typeFilter} setTypeFilter={setTypeFilter}
                    tickerSearch={tickerSearch} setTickerSearch={setTickerSearch}
                    nameSearch={nameSearch} setNameSearch={setNameSearch}
                    portfolioFilter={portfolioFilter} setPortfolioFilter={setPortfolioFilter}
                    issueSearch={issueSearch} setIssueSearch={setIssueSearch}
                    actionFilter={actionFilter} setActionFilter={setActionFilter}
                    ownerFilter={ownerFilter} setOwnerFilter={setOwnerFilter}
                    uniquePortfolios={uniquePortfolios} uniqueOwners={uniqueOwners}
                  />
                ))}
              </div>}

              {/* Rows */}
              <div className="flex-1 overflow-y-auto">
                {/* Phone: the pilot's "Finish the loop" is an inset card at
                    the top of the list it is about, not a full-bleed strip
                    between the controls and the list. */}
                {isMobileViewport && showPilotOutcomesBanner && (
                  <div data-slot="outcomes-phone-pilot" className="pt-2 -mb-2">
                    <PilotOutcomesGetStarted userId={pilotBannerUser?.id} orgId={pilotBannerOrgId} variant="inset" />
                  </div>
                )}
                {isLoading ? (
                  <div className="flex items-center justify-center h-48">
                    <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-teal-600" />
                  </div>
                ) : isError ? (
                  /* Retry is the only way out of this state, so on a phone it
                     is a real button rather than an underlined word sharing a
                     line with the message. */
                  <div className="flex flex-col items-center justify-center h-48 gap-2 px-6 text-center text-red-500 sm:flex-row sm:gap-2 sm:px-0">
                    <span className="inline-flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span className="text-[13px] sm:text-[11px]">Failed to load.</span>
                    </span>
                    <button
                      onClick={refetch}
                      className="no-touch-target tap-pad rounded-md border border-red-200 px-3 py-1 text-[13px] font-medium sm:border-0 sm:px-0 sm:py-0 sm:text-[11px] sm:underline"
                    >
                      Retry
                    </button>
                  </div>
                ) : sortedRows.length === 0 ? (
                  /* 10px was below the size anything readable should be on a
                     phone, and this paragraph is the only explanation of why
                     the page is empty. */
                  <div className="flex flex-col items-center justify-center h-48 px-6 text-center">
                    <Target className="w-7 h-7 text-gray-300 mb-2" />
                    <p className="text-[14px] font-medium text-gray-600 mb-1 sm:text-[12px] sm:mb-0.5 dark:text-gray-400">No decisions yet</p>
                    <p className="text-[12px] leading-relaxed text-gray-400 max-w-xs sm:text-[10px] sm:leading-normal">
                      When trade ideas reach a terminal stage (approved, rejected, cancelled),
                      they will appear here with execution matching and result tracking.
                    </p>
                  </div>
                ) : isMobileViewport ? (
                  /* The desktop row is a twelve-track pixel grid over 1000px
                     wide; it does not compress, it overflows. */
                  <div className="px-3 pt-2 pb-6 space-y-2">
                    {decisionsView === 'batches' && openBatch ? (
                      <MobileBatchView
                        group={openBatch}
                        showAll={openBatchShowAll}
                        onShowAll={() => setOpenBatchShowAll(true)}
                        onBack={() => setOpenBatchId(null)}
                        selectedId={selectedId}
                        onSelectTrade={selectTrade}
                      />
                    ) : (
                      <>
                        {processHealth.counts.total > 0 && <OutcomesReviewStatusCard health={processHealth} />}
                        {decisionsView === 'batches' ? (
                          <MobileBatchList
                            groups={batchGrouping.groups}
                            standalone={batchGrouping.standalone}
                            searching={!!decisionSearch.trim()}
                            onOpenBatch={openBatchOnPhone}
                            selectedId={selectedId}
                            onSelectTrade={selectTrade}
                          />
                        ) : (
                          <MobileDecisionLedger items={searchedTrades} selectedId={selectedId} onSelect={selectTrade} showBatch />
                        )}
                      </>
                    )}
                  </div>
                ) : decisionsView === 'batches' ? (
                  <DesktopBatchRows
                    groups={batchGrouping.groups}
                    standalone={batchGrouping.standalone}
                    searching={!!decisionSearch.trim()}
                    renderRow={({ row, intel }) => (
                      <DecisionRow
                        row={row}
                        intel={intel}
                        isSelected={row.decision_id === selectedId}
                        onSelect={() => selectTrade(row)}
                        gridClass={MAIN_GRID}
                        showPortfolio={!effectivePortfolioId}
                      />
                    )}
                  />
                ) : searchedTrades.length === 0 ? (
                  <div className="flex items-center justify-center h-32 text-[12px] text-gray-400">No batch, ticker or company matches.</div>
                ) : (
                  searchedTrades.map(({ row, intel }) => (
                    <DecisionRow
                      key={row.decision_id}
                      row={row}
                      intel={intel}
                      isSelected={row.decision_id === selectedId}
                      onSelect={() => selectTrade(row)}
                      gridClass={MAIN_GRID}
                      showPortfolio={!effectivePortfolioId}
                    />
                  ))
                )}
              </div>

              {/* Bottom chart — below table, left of detail panel.
                  Mount is deferred one frame so the DetailPanel below
                  paints first (per UX request: right pane visible
                  before the chart). The chart's data is already warm
                  via the page-level prefetch, so the visual delay is
                  ~16ms — imperceptible — but it guarantees the right
                  pane wins the first paint. */}
              {selectedRow && !isMobileViewport && (
                <DeferredChartPanel
                  row={selectedRow}
                  onSelectDecision={(decisionId) => setSelectedId(decisionId)}
                />
              )}
            </div>

            {/* Detail Panel */}
            {selectedRow && (
              /* The mobile overlay is a flex column, not a scroll container.
                 It used to be `overflow-y-auto` wrapping a DetailPanel that is
                 `h-full` with its own `overflow-y-auto` body — so the panel
                 filled the whole viewport, its inner scroller ate every
                 vertical drag, and the chart stacked below it was off-screen
                 with no reachable way to scroll to it. That is why clicking a
                 trade appeared to show no chart at all.

                 Now the panel takes the flexible region (its `h-full` resolves
                 against the wrapper, not the viewport). The chart is no longer
                 pinned under it — that took ~270px from every decision — but
                 sits behind the panel's own Show chart toggle, at the top of
                 its scroll.
                 `overflow-hidden` clips both axes: a `position: fixed` element
                 is not clipped by the app shell's `overflow-x: clip`, because
                 its containing block is the viewport — which is what let the
                 whole screen be dragged sideways. */
              <div className={clsx(
                isMobileViewport
                  ? 'fixed inset-0 z-[85] bg-white dark:bg-gray-800 pt-safe pb-safe flex flex-col overflow-hidden overscroll-none'
                  : 'w-[440px] shrink-0 border-l-2 border-l-primary-500 overflow-hidden'
              )}>
                <div className={clsx(isMobileViewport && 'flex-1 min-h-0')}>
                  <DetailPanel
                    row={selectedRow}
                    onClose={() => setSelectedId(null)}
                    onSelectDecision={(decisionId) => setSelectedId(decisionId)}
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      </>
      )}
    </div>
  )
}

// ============================================================
// Column headers
// ============================================================

function TableColHeader({ col, sortBy, sortDesc, onSort, colFilterOpen, setColFilterOpen,
  activeChipKey, setActiveChipKey, smartChips, typeFilter, setTypeFilter, tickerSearch, setTickerSearch,
  nameSearch, setNameSearch, portfolioFilter, setPortfolioFilter, issueSearch, setIssueSearch,
  actionFilter, setActionFilter, ownerFilter, setOwnerFilter, uniquePortfolios, uniqueOwners,
}: {
  col: { id: string; label: string; sortKey: string; filterType: string }
  sortBy: string; sortDesc: boolean; onSort: (col: any) => void
  colFilterOpen: string | null; setColFilterOpen: (v: string | null) => void
  activeChipKey: string; setActiveChipKey: (v: string) => void; smartChips: SmartChip[]
  typeFilter: string | null; setTypeFilter: (v: string | null) => void
  tickerSearch: string; setTickerSearch: (v: string) => void
  nameSearch: string; setNameSearch: (v: string) => void
  portfolioFilter: string | null; setPortfolioFilter: (v: string | null) => void
  issueSearch: string; setIssueSearch: (v: string) => void
  actionFilter: string | null; setActionFilter: (v: string | null) => void
  ownerFilter: string | null; setOwnerFilter: (v: string | null) => void
  uniquePortfolios: string[]; uniqueOwners: string[]
}) {
  const isSortActive = sortBy === col.sortKey
  const isFilterActive =
    (col.id === 'state' && activeChipKey !== 'all') ||
    (col.id === 'type' && typeFilter != null) ||
    (col.id === 'ticker' && tickerSearch !== '') ||
    (col.id === 'name' && nameSearch !== '') ||
    (col.id === 'portfolio' && portfolioFilter != null) ||
    (col.id === 'issue' && issueSearch !== '') ||
    (col.id === 'action' && actionFilter != null) ||
    (col.id === 'owner' && ownerFilter != null)
  const isOpen = colFilterOpen === col.id
  const isActive = isSortActive || isFilterActive

  return (
    <div className="px-1 py-2 relative flex items-center h-full">
      {/* Sort button */}
      <button
        onClick={() => onSort(col.sortKey)}
        className={`text-[10px] font-black uppercase tracking-wide select-none cursor-pointer ${isActive ? 'text-gray-800 dark:text-gray-100' : 'text-gray-500 dark:text-gray-400'} hover:text-gray-800`}
      >
        {col.label}
        {isSortActive ? <span className="ml-0.5 text-[8px]">{sortDesc ? '▼' : '▲'}</span> : <span className="ml-0.5 text-gray-300 text-[8px]">↕</span>}
      </button>

      {/* Filter button */}
      <button
        onClick={() => setColFilterOpen(isOpen ? null : col.id)}
        className={`ml-1 cursor-pointer ${isFilterActive ? 'text-gray-800 dark:text-gray-100' : 'text-gray-300'} hover:text-gray-600`}
      >
        <ChevronDown className={`w-3 h-3 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {/* Filter dropdowns */}
      {isOpen && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setColFilterOpen(null)} />
          <div className="absolute left-0 top-full mt-0.5 z-50 bg-white border border-gray-200 rounded-lg shadow-lg min-w-[120px] dark:border-gray-700 dark:bg-gray-800">
            {/* State */}
            {col.id === 'state' && (
              <div className="py-1">
                {smartChips.map(chip => (
                  <button key={chip.key} onClick={() => { setActiveChipKey(chip.key); setColFilterOpen(null) }}
                    className={`w-full text-left px-3 py-1.5 text-[10px] font-medium flex items-center justify-between ${
                      activeChipKey === chip.key ? 'bg-gray-100 text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:text-gray-400'
                    } ${chip.count === 0 && chip.key !== 'all' ? 'opacity-40' : ''}`}>
                    <span className="capitalize">{chip.label}</span>
                    <span className="text-[9px] text-gray-400 tabular-nums">{chip.count}</span>
                  </button>
                ))}
              </div>
            )}

            {/* Age */}
            {col.id === 'age' && (
              <div className="py-1">
                {[{ k: 'all', l: 'All' }, { k: 'stalled', l: 'Stalled (>14d)' }, { k: 'hurting', l: 'Hurting' }].map(o => (
                  <button key={o.k} onClick={() => { setActiveChipKey(o.k); setColFilterOpen(null) }}
                    className={`w-full text-left px-3 py-1.5 text-[10px] font-medium ${activeChipKey === o.k ? 'bg-gray-100 text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:text-gray-400'}`}>{o.l}</button>
                ))}
              </div>
            )}

            {/* Type */}
            {col.id === 'type' && (
              <div className="py-1">
                <button onClick={() => { setTypeFilter(null); setColFilterOpen(null) }}
                  className={`w-full text-left px-3 py-1.5 text-[10px] font-medium ${!typeFilter ? 'bg-gray-100 text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:text-gray-400'}`}>All</button>
                {['buy', 'sell', 'add', 'trim'].map(t => (
                  <button key={t} onClick={() => { setTypeFilter(t); setColFilterOpen(null) }}
                    className={`w-full text-left px-3 py-1.5 text-[10px] font-medium capitalize ${typeFilter === t ? 'bg-gray-100 text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:text-gray-400'}`}>{t}</button>
                ))}
              </div>
            )}

            {/* Search-based: ticker, name, issue */}
            {(col.id === 'ticker' || col.id === 'name' || col.id === 'issue') && (() => {
              const val = col.id === 'ticker' ? tickerSearch : col.id === 'name' ? nameSearch : issueSearch
              const setVal = col.id === 'ticker' ? setTickerSearch : col.id === 'name' ? setNameSearch : setIssueSearch
              return (
                <div className="p-2">
                  <input autoFocus type="text" placeholder={`Filter ${col.label.toLowerCase()}...`} value={val}
                    onChange={e => setVal(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') setColFilterOpen(null) }}
                    className="w-full text-[10px] border border-gray-200 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-primary-400 dark:border-gray-700" />
                  {val && <button onClick={() => { setVal(''); setColFilterOpen(null) }} className="text-[9px] text-gray-400 hover:text-gray-600 mt-1 dark:hover:text-gray-300">Clear</button>}
                </div>
              )
            })()}

            {/* Portfolio */}
            {col.id === 'portfolio' && (
              <div className="py-1 max-h-48 overflow-auto">
                <button onClick={() => { setPortfolioFilter(null); setColFilterOpen(null) }}
                  className={`w-full text-left px-3 py-1.5 text-[10px] font-medium ${!portfolioFilter ? 'bg-gray-100 text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:text-gray-400'}`}>All</button>
                {uniquePortfolios.map(p => (
                  <button key={p} onClick={() => { setPortfolioFilter(p); setColFilterOpen(null) }}
                    className={`w-full text-left px-3 py-1.5 text-[10px] font-medium truncate ${portfolioFilter === p ? 'bg-gray-100 text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:text-gray-400'}`}>{p}</button>
                ))}
              </div>
            )}

            {/* P&L / Return — same positive/negative chip filter applies
                to both; the cell split is purely visual. */}
            {(col.id === 'result' || col.id === 'pnl' || col.id === 'return') && (
              <div className="py-1">
                {[{ k: 'all', l: 'All' }, { k: 'hurting', l: 'Negative' }, { k: 'working', l: 'Positive' }].map(o => (
                  <button key={o.k} onClick={() => { setActiveChipKey(o.k); setColFilterOpen(null) }}
                    className={`w-full text-left px-3 py-1.5 text-[10px] font-medium ${activeChipKey === o.k ? 'bg-gray-100 text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:text-gray-400'}`}>{o.l}</button>
                ))}
              </div>
            )}

            {/* Action */}
            {col.id === 'action' && (
              <div className="py-1">
                <button onClick={() => { setActionFilter(null); setColFilterOpen(null) }}
                  className={`w-full text-left px-3 py-1.5 text-[10px] font-medium ${!actionFilter ? 'bg-gray-100 text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:text-gray-400'}`}>All</button>
                <button onClick={() => { setActionFilter('has_action'); setColFilterOpen(null) }}
                  className={`w-full text-left px-3 py-1.5 text-[10px] font-medium ${actionFilter === 'has_action' ? 'bg-gray-100 text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:text-gray-400'}`}>Has action</button>
                <button onClick={() => { setActionFilter('no_action'); setColFilterOpen(null) }}
                  className={`w-full text-left px-3 py-1.5 text-[10px] font-medium ${actionFilter === 'no_action' ? 'bg-gray-100 text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:text-gray-400'}`}>No action</button>
              </div>
            )}

            {/* Owner */}
            {col.id === 'owner' && (
              <div className="py-1 max-h-48 overflow-auto">
                <button onClick={() => { setOwnerFilter(null); setColFilterOpen(null) }}
                  className={`w-full text-left px-3 py-1.5 text-[10px] font-medium ${!ownerFilter ? 'bg-gray-100 text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:text-gray-400'}`}>All</button>
                {uniqueOwners.map(o => (
                  <button key={o} onClick={() => { setOwnerFilter(o); setColFilterOpen(null) }}
                    className={`w-full text-left px-3 py-1.5 text-[10px] font-medium truncate ${ownerFilter === o ? 'bg-gray-100 text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:text-gray-400'}`}>{o}</button>
                ))}
              </div>
            )}

            {/* Date */}
            {col.id === 'date' && (
              <div className="py-1">
                <p className="px-3 py-1 text-[9px] text-gray-400">Use date filters above</p>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function SortableColHeader({
  children,
  active,
  desc,
  onClick,
  align = 'left',
}: {
  children: React.ReactNode
  active: boolean
  desc: boolean
  onClick: () => void
  align?: 'left' | 'right' | 'center'
}) {
  return (
    <div
      onClick={onClick}
      className={`px-2 py-2 cursor-pointer select-none ${
        align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : ''
      }`}
    >
      <span className={`text-[9px] font-bold uppercase tracking-wider ${
        active ? 'text-gray-700 dark:text-gray-300' : 'text-gray-400'
      }`}>
        {children}
        {active && (
          <span className="ml-0.5">{desc ? '\u25BC' : '\u25B2'}</span>
        )}
      </span>
    </div>
  )
}
