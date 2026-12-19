/**
 * BatchListView — Batch grouping view for the Trade Book.
 *
 * Batches are about UNDERSTANDING, not operations. Selecting a batch
 * should tell a story: what was the PM's intent, what trades made it
 * up, and where did they end up. The full operational table (filter,
 * sort, dropdowns, correction flow) lives in the Trades view for
 * detailed drilling — this view is a reading surface.
 *
 * Layout is a split: batch cards rail on the left, detail panel on the
 * right. The detail panel surfaces the batch rationale prominently,
 * shows a phase-rollup strip computed from the batch's trades, and
 * lists the trades inline in a compact read-only table. No flipping to
 * another tab, no dropdowns, no sort/filter.
 */

import React, { useMemo, useState } from 'react'
import { formatDistanceToNow, format } from 'date-fns'
import {
  Layers,
  Inbox,
  FlaskConical,
  PenLine,
  ArrowRight,
  DollarSign,
  CalendarDays,
  FileText,
  ArrowUpRight,
  MessageSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Check as CheckIcon,
  X as XIcon,
  Loader2,
  Sparkles,
  Archive,
  Search,
} from 'lucide-react'
import { clsx } from 'clsx'
import {
  tradeLifecyclePhase,
  PHASE_META,
  type LifecyclePhase,
} from '../../lib/trade-book/lifecycle'
import { EVIDENCE_BADGE, evidenceStateFor } from '../../lib/trade-book/evidence-badge'
import {
  useExecutionProofs,
  type UseExecutionProofsResult,
} from '../../hooks/useExecutionProofs'
import { TradeRationaleLog, historicalCaseProps } from './AcceptedTradesTable'
import { MobileNoteField } from '../mobile/MobileNoteField'
import { supabase } from '../../lib/supabase'
import { useIsMobile } from '../../hooks/useMediaQuery'
import { usePilotTradeBookSteps } from '../../hooks/usePilotTradeBookSteps'
import { signedNotional, fmtSignedNotionalFull } from '../../lib/trade-book/format'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type {
  TradeBatch,
  AcceptedTradeWithJoins,
} from '../../types/trading'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SOURCE_CONFIG: Record<string, { icon: React.ElementType; label: string; pillClass: string }> = {
  inbox: {
    icon: Inbox,
    label: 'Inbox',
    pillClass:
      'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-400',
  },
  simulation: {
    icon: FlaskConical,
    label: 'Simulation',
    pillClass:
      'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400',
  },
  adhoc: {
    icon: PenLine,
    label: 'Manual',
    pillClass:
      'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  },
  mixed: {
    icon: Layers,
    label: 'Mixed',
    pillClass:
      'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300',
  },
}

// Per-trade source order used for stable rendering in source-mix pills.
const SOURCE_ORDER: Array<'inbox' | 'simulation' | 'adhoc'> = ['inbox', 'simulation', 'adhoc']

/**
 * Empty phase-count record used to seed reducers that aggregate trades
 * into phase buckets.
 */
const EMPTY_PHASE_COUNTS: Record<LifecyclePhase, number> = {
  queued: 0,
  working: 0,
  awaiting_recon: 0,
  needs_review: 0,
  settled: 0,
  cancelled: 0,
}

/**
 * Collapse a phase-count record into a single triage-signal pill for the
 * left-rail tile. Priority reflects PM attention:
 *   needs_review > working > awaiting_recon > queued > settled > cancelled.
 * Returns null when there are no trades.
 */
function batchStatusPill(counts: Record<LifecyclePhase, number>): {
  label: string
  pillClass: string
  dotClass: string
} | null {
  const order: LifecyclePhase[] = [
    'needs_review',
    'working',
    'awaiting_recon',
    'queued',
    'settled',
    'cancelled',
  ]
  for (const phase of order) {
    if (counts[phase] > 0) {
      const meta = PHASE_META[phase]
      // For active phases include the count; for terminal we just show the label.
      const label = meta.isActive
        ? `${counts[phase]} ${meta.label.toLowerCase()}`
        : meta.label
      return { label, pillClass: meta.pillClass, dotClass: meta.dotClass }
    }
  }
  return null
}

/**
 * Compute the per-source breakdown for a collection of trades. Returns
 * a map from source value to count (omitting zeros). Canonical source
 * lives on `accepted_trades.source` (per-trade), NOT on
 * `trade_batches.source_type` — the batch column is a derived rollup
 * that collapses heterogeneous batches to "mixed" and loses the
 * underlying breakdown. Read from the trades themselves so a batch
 * containing 3 inbox + 2 ad-hoc commits renders as "3 Inbox · 2 Ad-hoc"
 * instead of a vague "Mixed" badge.
 */
function computeSourceMix(trades: AcceptedTradeWithJoins[]): Map<string, number> {
  const mix = new Map<string, number>()
  for (const t of trades) {
    const s = t.source || 'adhoc'
    mix.set(s, (mix.get(s) || 0) + 1)
  }
  return mix
}

const ACTION_COLORS: Record<string, string> = {
  buy: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  add: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  sell: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  trim: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface BatchListViewProps {
  batches: TradeBatch[]
  trades: AcceptedTradeWithJoins[]
  selectedBatchId: string | null
  onSelectBatch: (batchId: string | null) => void
  /**
   * Optional escape hatch: "Open in Trades view" link inside the
   * detail panel for users who want operational controls (filter,
   * sort, dropdowns, corrections) scoped to a single batch. This is
   * intentionally a secondary action — the default flow keeps the
   * user on this screen.
   */
  onViewBatchTrades: (batchId: string) => void
  /**
   * Optional: append a new comment to an accepted trade. When provided,
   * each row in the batch's trades table gets an expandable pane with a
   * comment thread + input so a PM can add context after the trade
   * landed without switching to the full Trades view.
   */
  onAddComment?: (tradeId: string, content: string) => void
  /**
   * The pilot's Trade Book basics, when they are active. On a phone the batch
   * then leads with a Next steps card and ends with an Open Outcomes button,
   * and the latest batch opens on arrival. Desktop ignores it.
   */
  guide?: TradeBookGuide
}

export interface TradeBookGuide {
  userId: string | undefined
  orgId: string | null | undefined
  /** Navigation to Outcomes; recording the step is handled here. */
  navigateToOutcomes: () => void
}

// ---------------------------------------------------------------------------
// Batch card (left rail)
// ---------------------------------------------------------------------------

function BatchCard({
  batch,
  stats,
  sourceMix,
  phaseCounts,
  needsRationale,
  isSelected,
  onSelect,
  onAddRationale,
}: {
  batch: TradeBatch
  stats: { count: number; notional: number }
  sourceMix: Map<string, number>
  phaseCounts: Record<LifecyclePhase, number>
  needsRationale: boolean
  isSelected: boolean
  onSelect: () => void
  /** Phone only: the rationale nudge opens the batch at its editor. */
  onAddRationale?: () => void
}) {
  const statusPill = batchStatusPill(phaseCounts)
  const isCancelledBatch = batch.status === 'cancelled'
  // Icon-only source summary: one small icon per distinct source present
  // in the batch's trades. Lets the tile signal "Inbox + Simulation" at a
  // glance without the multi-row pill stack from before.
  const sourcesPresent = SOURCE_ORDER.filter((src) => (sourceMix.get(src) || 0) > 0)
  // Gross sum magnitude. `stats.notional` aggregates unsigned notional
  // values from each trade, so this is the "size of the move" — not
  // directional net. Shown as a compact magnitude (K/M) to keep the tile
  // scannable even for $50M+ batches.
  const grossAbs = Math.abs(stats.notional)

  return (
    <button
      type="button"
      onClick={(e) => {
        // The nudge sits inside the card's one button (a nested button is not
        // valid), so its tap is told apart by target rather than by element.
        if (onAddRationale && (e.target as HTMLElement).closest?.('[data-slot="batch-card-add-rationale"]')) {
          onAddRationale()
        } else {
          onSelect()
        }
      }}
      className={clsx(
        'w-full text-left rounded-lg border transition-all px-3 py-2.5',
        isCancelledBatch && 'opacity-60',
        isSelected
          ? 'border-blue-400 dark:border-blue-600 bg-blue-50/50 dark:bg-blue-950/20 shadow-sm'
          : 'border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800/50 hover:border-gray-300 dark:hover:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800/80',
      )}
    >
      {/* Row 1 — identity: selection dot + name (truncate) + notional
          (right-aligned, prominent). Notional gets its own slot on this
          row rather than being buried in a comma-separated meta line —
          the PM needs "how big is this?" at a glance. */}
      <div className="flex items-center gap-2 mb-1.5">
        <span
          className={clsx(
            'w-1.5 h-1.5 rounded-full flex-shrink-0',
            isSelected ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600',
          )}
        />
        <span
          className={clsx(
            'text-[13px] font-semibold text-gray-900 dark:text-white truncate flex-1',
            isCancelledBatch && 'line-through',
          )}
        >
          {batch.name || 'Untitled batch'}
        </span>
        {grossAbs > 0 && (
          <span
            className="text-[12px] font-semibold text-gray-700 dark:text-gray-200 tabular-nums flex-shrink-0"
            title={`Gross notional: $${grossAbs.toLocaleString()}`}
          >
            {compactCurrency(grossAbs)}
          </span>
        )}
      </div>

      {/* Row 2 — status + facts on one line: triage pill, trade count,
          source breakdown, with age right-aligned. Single-source batches
          fold their source into the trade count ("1 Manual trade"). */}
      <div className="flex items-center gap-1.5 text-[11px] text-gray-500 dark:text-gray-400 flex-wrap">
        {statusPill && (
          <span
            className={clsx(
              'inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold flex-shrink-0',
              statusPill.pillClass,
            )}
          >
            <span className={clsx('w-1 h-1 rounded-full', statusPill.dotClass)} />
            {statusPill.label}
          </span>
        )}
        {sourcesPresent.length === 1 ? (
          <span className="tabular-nums">
            {stats.count} {SOURCE_CONFIG[sourcesPresent[0]].label} trade
            {stats.count !== 1 ? 's' : ''}
          </span>
        ) : (
          <>
            <span className="tabular-nums">
              {stats.count} trade{stats.count !== 1 ? 's' : ''}
            </span>
            {sourcesPresent.map((src) => (
              <React.Fragment key={src}>
                <span className="text-gray-300 dark:text-gray-600">·</span>
                <span className="tabular-nums">
                  {sourceMix.get(src) || 0} {SOURCE_CONFIG[src].label}
                </span>
              </React.Fragment>
            ))}
          </>
        )}
        <span className="ml-auto text-[10px] text-gray-400 dark:text-gray-500 flex-shrink-0">
          {formatDistanceToNow(new Date(batch.created_at), { addSuffix: true })}
        </span>
      </div>

      {/* Row 3 (conditional) — rationale nudge. Framed as an optional
          invitation rather than an error so PMs don't feel like something
          is broken. Shown when the batch has no description AND no trade
          inside it has an acceptance_note. */}
      {needsRationale && (
        <div data-slot="batch-card-add-rationale" className="mt-1.5 flex items-center gap-1 text-[10px] font-medium text-amber-700 dark:text-amber-300">
          <Pencil className="w-3 h-3" />
          <span>Add rationale to explain this decision</span>
        </div>
      )}
    </button>
  )
}

/** Join a list of strings with commas and a trailing "and" for the final
 *  item. Used to build the readable continuity summary for a just-committed
 *  batch: `['AAPL', 'META']` → `"AAPL and META"`. */
function joinList(items: string[]): string {
  if (items.length === 0) return ''
  if (items.length === 1) return items[0]
  if (items.length === 2) return `${items[0]} and ${items[1]}`
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`
}

/** Build a short, human-readable summary of what happened in the batch —
 *  used in the continuity section when the user lands in Trade Book via
 *  the Decision Recorded modal. Examples:
 *    - "Added AAPL"
 *    - "Trimmed AAPL and META"
 *    - "Added CRM, trimmed AMZN"
 *  Buys/adds are folded into "Added"; sells/trims into "Trimmed" — the
 *  pilot's mental model is the verb pair, not the four action codes. */
function buildReadableSummary(trades: AcceptedTradeWithJoins[]): string {
  const buys: string[] = []
  const sells: string[] = []
  for (const t of trades) {
    const sym = t.asset?.symbol || '?'
    if (t.action === 'buy' || t.action === 'add') buys.push(sym)
    else sells.push(sym)
  }
  const parts: string[] = []
  if (buys.length) parts.push(`Added ${joinList(buys)}`)
  if (sells.length) parts.push(`${parts.length ? 'trimmed' : 'Trimmed'} ${joinList(sells)}`)
  return parts.join(', ')
}

/** Compact currency: 1234 → "$1.2K", 12_345_678 → "$12.3M". Used on the
 *  batch tile so the notional stays inside its slot even for large
 *  portfolios. Full value is available via the tile's title attribute. */
function compactCurrency(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(1)}B`
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`
  return `$${Math.round(n).toLocaleString()}`
}

// ---------------------------------------------------------------------------
// Phase rollup strip — read-only version of the pipeline strip, scoped
// to the selected batch. Surfaces phase counts so the PM can tell at a
// glance whether the batch is still in flight or fully done.
// ---------------------------------------------------------------------------

function PhaseRollup({ counts }: { counts: Record<LifecyclePhase, number> }) {
  // Only render phases that have at least one trade in them — this is a
  // summary, not a pipeline strip. Hide empty buckets to keep it dense.
  const order: LifecyclePhase[] = [
    'queued',
    'working',
    'awaiting_recon',
    'needs_review',
    'settled',
    'cancelled',
  ]
  const present = order.filter((p) => counts[p] > 0)
  if (present.length === 0) return null

  return (
    <div className="flex flex-wrap items-center gap-2">
      {present.map((phase) => {
        const meta = PHASE_META[phase]
        return (
          <span
            key={phase}
            className={clsx(
              'inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-semibold',
              meta.pillClass,
            )}
          >
            <span className={clsx('w-1.5 h-1.5 rounded-full', meta.dotClass)} />
            <span>{meta.label}</span>
            <span className="tabular-nums opacity-70">{counts[phase]}</span>
          </span>
        )
      })}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Inline trades list — compact, read-only rendering of the batch's
// trades. Deliberately lighter than AcceptedTradesTable: no sort, no
// filter, no dropdowns. The goal is "here's what's in this batch."
// ---------------------------------------------------------------------------

function BatchTradesList({
  trades,
  batchDescription,
  onAddComment,
  collapseSignal = 0,
}: {
  trades: AcceptedTradeWithJoins[]
  batchDescription: string | null
  onAddComment?: (tradeId: string, content: string) => void
  /** Each increment shuts any opened phone trade card. */
  collapseSignal?: number
}) {
  // Group trades by side — buys (buy, add) first, then sells (everything
  // else). A batch's buys and sells are meaningfully different: they're
  // funded differently, reviewed differently, and narrated differently.
  // Splitting them in the table lets the PM scan one side at a time.
  const { buyTrades, sellTrades } = useMemo(() => {
    const buys: AcceptedTradeWithJoins[] = []
    const sells: AcceptedTradeWithJoins[] = []
    for (const t of trades) {
      if (t.action === 'buy' || t.action === 'add') buys.push(t)
      else sells.push(t)
    }
    return { buyTrades: buys, sellTrades: sells }
  }, [trades])

  /*
   * One evidence read for the whole batch, passed down rather than fetched
   * per row. A hook inside `TradeRow` would key on that row's single id and
   * so issue one request per trade: a batch of fifty would read the same
   * table fifty times.
   */
  const tradeIds = useMemo(() => trades.map(t => t.id), [trades])
  const evidence = useExecutionProofs(tradeIds)

  if (trades.length === 0) {
    return (
      <p className="text-xs text-gray-400 dark:text-gray-500 italic">
        No trades in this batch.
      </p>
    )
  }

  return (
    <div className="space-y-3">
      {/* Phones get cards.

          The table is 720px wide with a frozen ticker column, so on a 390px
          screen reading one trade meant dragging sideways past Action, Tgt
          Wt, Δ Wt, Δ Shrs and Notional with only the symbol still anchored.
          The same fields stack instead, and tapping a card opens the same
          TradeRationaleLog the desktop row expands to — including the step-1
          event, so the tutorial's "tap a trade" is a real action here. */}
      <div className="md:hidden space-y-3">
        {buyTrades.length > 0 && (
          <MobileTradeGroup
            label={buyTrades.length === 1 ? 'Buy' : 'Buys'}
            accent="emerald"
            trades={buyTrades}
            batchDescription={batchDescription}
            onAddComment={onAddComment}
            collapseSignal={collapseSignal}
            evidence={evidence}
          />
        )}
        {sellTrades.length > 0 && (
          <MobileTradeGroup
            label={sellTrades.length === 1 ? 'Sell' : 'Sells'}
            accent="red"
            trades={sellTrades}
            batchDescription={batchDescription}
            onAddComment={onAddComment}
            collapseSignal={collapseSignal}
            evidence={evidence}
          />
        )}
      </div>

      <div className="hidden md:block rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
        {/* Ten columns. Trade Book is registered as a full mobile surface, and
            the shell clips horizontal overflow, so without this the batch's
            numbers are invisible and unreachable on a phone. Matches the
            committed-trades table in AcceptedTradesTable. */}
        <div className="mobile-scroll-x show-scrollbar">
        <table className="w-full text-xs min-w-[720px] sm:min-w-0">
          <thead className="bg-gray-50 dark:bg-gray-800/60">
            <tr className="text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              <th className="text-left px-3 py-2 max-sm:sticky max-sm:left-0 max-sm:z-20 max-sm:bg-gray-50 dark:max-sm:bg-gray-800">Symbol</th>
              <th className="text-left px-3 py-2">Action</th>
              <th className="text-right px-3 py-2">Tgt Wt</th>
              <th className="text-right px-3 py-2">Δ Wt</th>
              <th className="text-right px-3 py-2">Δ Shrs</th>
              <th className="text-right px-3 py-2">Notional</th>
              <th className="text-left px-3 py-2">Source</th>
              <th className="text-left px-3 py-2">State</th>
              <th className="w-8" aria-label="Expand" />
            </tr>
          </thead>
          {buyTrades.length > 0 && (
            <TradeGroup
              label={buyTrades.length === 1 ? 'Buy' : 'Buys'}
              count={buyTrades.length}
              accent="emerald"
              trades={buyTrades}
              batchDescription={batchDescription}
              onAddComment={onAddComment}
              evidence={evidence}
            />
          )}
          {sellTrades.length > 0 && (
            <TradeGroup
              label={sellTrades.length === 1 ? 'Sell' : 'Sells'}
              count={sellTrades.length}
              accent="red"
              trades={sellTrades}
              batchDescription={batchDescription}
              onAddComment={onAddComment}
              evidence={evidence}
            />
          )}
        </table>
        </div>
      </div>
    </div>
  )
}

/** One side of the buys/sells split, as cards. Same grouping and the same
 *  order as the table — only the row shape differs. */
function MobileTradeGroup({
  label,
  accent,
  trades,
  batchDescription,
  onAddComment,
  collapseSignal,
  evidence,
}: {
  label: string
  accent: 'emerald' | 'red'
  trades: AcceptedTradeWithJoins[]
  batchDescription: string | null
  onAddComment?: (tradeId: string, content: string) => void
  collapseSignal: number
  /** Read once per batch by `BatchTradesList` and handed down. */
  evidence: UseExecutionProofsResult
}) {
  return (
    <section>
      <div className="flex items-center gap-2 mb-1.5">
        <span className={clsx(
          'inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide',
          accent === 'emerald'
            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
            : 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
        )}>
          {label}
        </span>
        <span className="text-[11px] tabular-nums text-gray-400">{trades.length}</span>
      </div>
      <div className="space-y-1.5">
        {trades.map(t => (
          <MobileTradeCard
            key={t.id}
            trade={t}
            batchDescription={batchDescription}
            onAddComment={onAddComment}
            collapseSignal={collapseSignal}
            evidence={evidence}
          />
        ))}
      </div>
    </section>
  )
}

/** One trade, stacked. Tap opens the same rationale log the table row does. */
function MobileTradeCard({
  trade,
  batchDescription,
  onAddComment,
  collapseSignal,
  evidence,
}: {
  trade: AcceptedTradeWithJoins
  batchDescription: string | null
  onAddComment?: (tradeId: string, content: string) => void
  collapseSignal: number
  evidence: UseExecutionProofsResult
}) {
  const [expanded, setExpanded] = useState(false)
  React.useEffect(() => { if (collapseSignal > 0) setExpanded(false) }, [collapseSignal])
  const result = tradeLifecyclePhase(trade as any)
  const meta = PHASE_META[result.phase]
  const evidenceState = evidenceStateFor({
    phase: result.phase,
    proof: evidence.proofs.get(trade.id),
    unavailable: evidence.unavailable,
  })
  const hasNote = !!(trade.acceptance_note && trade.acceptance_note.trim())
  const canExpand = hasNote || !!onAddComment
  const isSellSide = trade.action === 'sell' || trade.action === 'trim'

  return (
    <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 overflow-hidden">
      <button
        type="button"
        data-slot="tradebook-mobile-trade"
        onClick={canExpand ? () => {
          setExpanded(v => !v)
          // Same step-1 event the desktop row fires, for the same act:
          // opening a committed trade's audit.
          try { window.dispatchEvent(new CustomEvent('pilot-tradebook:trade-reviewed')) } catch { /* ignore */ }
        } : undefined}
        aria-expanded={canExpand ? expanded : undefined}
        className="w-full text-left px-3 py-2 active:bg-gray-50 dark:active:bg-gray-800 no-touch-target"
      >
        <div className="flex items-center gap-2">
          <span className="text-sm font-bold text-gray-900 dark:text-white">
            {trade.asset?.symbol || 'Unknown'}
          </span>
          <span className={clsx(
            'px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase',
            ACTION_COLORS[trade.action] || 'bg-gray-100 text-gray-600 dark:text-gray-400 dark:bg-gray-800',
          )}>
            {trade.action}
          </span>
          <span className="min-w-0 flex-1 truncate text-[11px] text-gray-400">
            {trade.asset?.company_name}
          </span>
          {hasNote && <MessageSquare className="w-3 h-3 shrink-0 text-gray-400" aria-label="Has rationale" />}
          {canExpand && (expanded
            ? <ChevronDown className="w-4 h-4 shrink-0 text-gray-400" />
            : <ChevronRight className="w-4 h-4 shrink-0 text-gray-400" />)}
        </div>

        {/* The numbers that were behind a sideways drag. */}
        <dl className="mt-1.5 grid grid-cols-3 gap-x-3">
          <Cell label="Tgt Wt" value={trade.target_weight != null ? `${trade.target_weight.toFixed(2)}%` : '—'} />
          <Cell
            label="Δ Wt"
            value={trade.delta_weight != null ? `${trade.delta_weight > 0 ? '+' : ''}${trade.delta_weight.toFixed(2)}%` : '—'}
            tone={trade.delta_weight == null ? undefined : trade.delta_weight > 0 ? 'up' : trade.delta_weight < 0 ? 'down' : undefined}
          />
          <Cell
            label="Notional"
            /* `toLocaleString()` with no options rounds to THREE fraction
               digits, so a $1,874,895.985 notional printed its tenths of a
               cent on the phone card the same way it did in the table. The
               shared formatter is the one rule for this, sign included. */
            value={trade.notional_value != null
              ? fmtSignedNotionalFull(signedNotional(trade.notional_value, trade.action))
              : '—'}
            tone={isSellSide ? 'down' : undefined}
          />
        </dl>

        <div className="mt-1 flex items-center gap-2">
          <span className={clsx(
            'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] font-semibold',
            meta.pillClass,
          )}>
            <span className={clsx('w-1 h-1 rounded-full', meta.dotClass)} />
            {meta.label}
          </span>
          {evidenceState && (
            <span
              className={clsx(
                'inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wider',
                EVIDENCE_BADGE[evidenceState].pillClass,
              )}
              title={EVIDENCE_BADGE[evidenceState].title}
            >
              {EVIDENCE_BADGE[evidenceState].label}
            </span>
          )}
          <span className="text-[11px] tabular-nums text-gray-400">
            {trade.delta_shares != null && trade.delta_shares !== 0
              ? `${trade.delta_shares > 0 ? '+' : ''}${trade.delta_shares.toLocaleString()} sh`
              : ''}
          </span>
        </div>
      </button>

      {expanded && (
        <div className="border-t border-gray-100 dark:border-gray-800 px-3 py-2.5">
          <TradeRationaleLog
            tradeId={trade.id}
            acceptanceNote={trade.acceptance_note}
            batchDescription={batchDescription}
            // Thesis first, then the analyst's rationale — but read from the
            // FROZEN submission, not from the live idea. See
            // historicalCaseProps.
            {...historicalCaseProps(trade)}
            onAddComment={onAddComment}
          />
        </div>
      )}
    </div>
  )
}

function Cell({ label, value, tone }: { label: string; value: string; tone?: 'up' | 'down' }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] uppercase tracking-wider text-gray-400">{label}</dt>
      <dd className={clsx(
        'text-[12px] font-medium tabular-nums truncate',
        tone === 'up' ? 'text-emerald-600 dark:text-emerald-400'
          : tone === 'down' ? 'text-red-600 dark:text-red-400'
          : 'text-gray-700 dark:text-gray-200',
      )}>
        {value}
      </dd>
    </div>
  )
}

/** One side of the buys/sells split — renders a colored group header row
 *  followed by the trades for that side. Rendered as a separate <tbody>
 *  so the group heading is structurally distinct from the trade rows. */
function TradeGroup({
  label,
  count,
  accent,
  trades,
  batchDescription,
  onAddComment,
  evidence,
}: {
  label: string
  count: number
  accent: 'emerald' | 'red'
  trades: AcceptedTradeWithJoins[]
  batchDescription: string | null
  onAddComment?: (tradeId: string, content: string) => void
  /** Read once per batch by `BatchTradesList` and handed down. */
  evidence: UseExecutionProofsResult
}) {
  const dotClass =
    accent === 'emerald'
      ? 'bg-emerald-500 dark:bg-emerald-400'
      : 'bg-red-500 dark:bg-red-400'
  const labelClass =
    accent === 'emerald'
      ? 'text-emerald-700 dark:text-emerald-400'
      : 'text-red-700 dark:text-red-400'
  const chipClass =
    accent === 'emerald'
      ? 'bg-emerald-100/70 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
      : 'bg-red-100/70 text-red-700 dark:bg-red-900/30 dark:text-red-400'

  return (
    <tbody>
      {/* Group header — quiet grouping marker: colored dot + label +
          compact count chip on a subtle divider background. Avoids the
          "banner across the whole row" heaviness while still giving the
          group a clear visual boundary. */}
      <tr className="border-t-2 border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800/40">
        <td colSpan={9} className="px-3 py-1.5">
          <div className="flex items-center gap-2">
            <span className={clsx('w-1.5 h-1.5 rounded-full', dotClass)} />
            <span className={clsx('text-[10px] font-semibold uppercase tracking-wider', labelClass)}>
              {label}
            </span>
            <span className={clsx('text-[10px] font-semibold tabular-nums px-1.5 py-px rounded', chipClass)}>
              {count}
            </span>
          </div>
        </td>
      </tr>
      {trades.map((trade, i) => (
        <TradeRow
          key={trade.id}
          trade={trade}
          rowIndex={i}
          batchDescription={batchDescription}
          onAddComment={onAddComment}
          evidence={evidence}
        />
      ))}
    </tbody>
  )
}

/** Single row in the batch trades table. Each row is clickable to
 *  expand a detail drawer beneath it showing the trade's rationale
 *  via TradeRationaleLog — the unified "initial reason + added notes"
 *  surface that also powers the Trades view's detail pane. */
function TradeRow({
  trade,
  rowIndex,
  batchDescription,
  onAddComment,
  evidence,
}: {
  trade: AcceptedTradeWithJoins
  rowIndex: number
  batchDescription: string | null
  onAddComment?: (tradeId: string, content: string) => void
  evidence: UseExecutionProofsResult
}) {
  const [expanded, setExpanded] = useState(false)
  const result = tradeLifecyclePhase(trade as any)
  const meta = PHASE_META[result.phase]
  const evidenceState = evidenceStateFor({
    phase: result.phase,
    proof: evidence.proofs.get(trade.id),
    unavailable: evidence.unavailable,
  })
  const src = (trade.source || 'adhoc') as 'inbox' | 'simulation' | 'adhoc'
  const srcCfg = SOURCE_CONFIG[src]
  const SourceIcon = srcCfg.icon
  const rowBg = rowIndex % 2 === 0 ? 'bg-gray-50/40 dark:bg-gray-800/20' : ''
  // The frozen ticker needs an opaque fill of its own: the row banding above is
  // translucent, and a see-through sticky cell lets the scrolling columns slide
  // visibly underneath the symbol. Same reasoning, and the same pair of values,
  // as AcceptedTradesTable — the two tables sit one toggle apart in Trade Book
  // and should not disagree about this.
  //
  // `max-sm:` throughout. From 640px up `sm:min-w-0` means the table never
  // scrolls sideways, so freezing buys nothing there — and the opaque fill WOULD
  // be visible, replacing the translucent banding with a flat block. Confining
  // it to phone widths is what keeps desktop byte-identical.
  const stickyBg = rowIndex % 2 === 0
    ? 'max-sm:bg-gray-50 dark:max-sm:bg-gray-900'
    : 'max-sm:bg-white dark:max-sm:bg-gray-900'

  const hasNote = !!(trade.acceptance_note && trade.acceptance_note.trim())
  const canExpand = hasNote || !!onAddComment

  return (
    <React.Fragment>
    <tr
      className={clsx(
        'border-t border-gray-100 dark:border-gray-800',
        rowBg,
        canExpand && 'cursor-pointer hover:bg-gray-100/70 dark:hover:bg-gray-800/40',
      )}
      onClick={canExpand ? () => {
        setExpanded((v) => !v)
        // Tick step 1 of the pilot Trade Book Get Started banner —
        // expanding any trade row to see its audit counts as
        // "reviewing the recorded decision."
        try { window.dispatchEvent(new CustomEvent('pilot-tradebook:trade-reviewed')) } catch { /* ignore */ }
      } : undefined}
    >
      <td className={clsx('px-3 py-2 font-medium text-gray-900 dark:text-white max-sm:sticky max-sm:left-0 max-sm:z-10', stickyBg)}>
        {trade.asset?.symbol || 'Unknown'}
      </td>
      <td className="px-3 py-2">
        <span
          className={clsx(
            'inline-block px-1.5 py-0.5 text-[10px] font-semibold uppercase rounded',
            ACTION_COLORS[trade.action] || 'bg-gray-100 text-gray-600 dark:text-gray-400 dark:bg-gray-800',
          )}
        >
          {trade.action}
        </span>
      </td>
      <td className="px-3 py-2 text-right font-mono text-gray-600 dark:text-gray-300">
        {trade.target_weight != null ? `${trade.target_weight.toFixed(2)}%` : '—'}
      </td>
      <td className="px-3 py-2 text-right font-mono">
        {trade.delta_weight != null ? (
          <span
            className={clsx(
              'font-semibold',
              trade.delta_weight > 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : trade.delta_weight < 0
                ? 'text-red-600 dark:text-red-400'
                : 'text-gray-500 dark:text-gray-400',
            )}
          >
            {trade.delta_weight > 0 ? '+' : ''}
            {trade.delta_weight.toFixed(2)}%
          </span>
        ) : (
          <span className="text-gray-400 dark:text-gray-500">—</span>
        )}
      </td>
      <td className="px-3 py-2 text-right font-mono">
        {trade.delta_shares != null ? (
          <span
            className={clsx(
              trade.delta_shares > 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : trade.delta_shares < 0
                ? 'text-red-600 dark:text-red-400'
                : 'text-gray-500 dark:text-gray-400',
            )}
          >
            {trade.delta_shares > 0 ? '+' : ''}
            {trade.delta_shares.toLocaleString()}
          </span>
        ) : (
          <span className="text-gray-400 dark:text-gray-500">—</span>
        )}
      </td>
      <td
        className={clsx(
          'px-3 py-2 text-right font-mono',
          trade.action === 'sell' || trade.action === 'trim'
            ? 'text-red-600 dark:text-red-400'
            : 'text-gray-600 dark:text-gray-300',
        )}
      >
        {/*
          * Measured in the Trade Book on staging: eleven of sixteen settled
          * trades read "$1,874,895.985". A bare `toLocaleString()` defaults
          * to `maximumFractionDigits: 3`, so every notional that was not a
          * round number of dollars printed to a tenth of a cent, on the
          * surface that records what the firm actually traded.
          *
          * This is the near-copy `lib/trade-book/format` was written to
          * retire -- its header says so. Both the rounding and the sign rule
          * now come from there.
          */}
        {trade.notional_value != null
          ? fmtSignedNotionalFull(signedNotional(trade.notional_value, trade.action))
          : '—'}
      </td>
      <td className="px-3 py-2">
        <span
          className={clsx(
            'inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider',
            srcCfg.pillClass,
          )}
        >
          <SourceIcon className="w-2.5 h-2.5" />
          {srcCfg.label}
        </span>
      </td>
      <td className="px-3 py-2">
        <div className="flex items-center gap-1.5">
          <span
            className={clsx(
              'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] font-semibold',
              meta.pillClass,
            )}
          >
            <span className={clsx('w-1 h-1 rounded-full', meta.dotClass)} />
            {meta.label}
          </span>
          {evidenceState && (
            <span
              className={clsx(
                'inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wider',
                EVIDENCE_BADGE[evidenceState].pillClass,
              )}
              title={EVIDENCE_BADGE[evidenceState].title}
            >
              {EVIDENCE_BADGE[evidenceState].label}
            </span>
          )}
        </div>
      </td>
      {/* Expand affordance — chevron toggles, message icon indicates the
          row has a rationale or comment thread available. Kept at the
          end of the row so the numeric columns stay tightly packed. */}
      <td className="px-2 py-2 w-8">
        {canExpand && (
          <div className="flex items-center justify-end gap-1 text-gray-400 dark:text-gray-500">
            {hasNote && (
              <MessageSquare className="w-3 h-3" aria-label="Has rationale" />
            )}
            {expanded ? (
              <ChevronDown className="w-3 h-3" />
            ) : (
              <ChevronRight className="w-3 h-3" />
            )}
          </div>
        )}
      </td>
    </tr>
    {expanded && (
      <tr className={rowBg}>
        <td colSpan={9} className="px-6 py-3 border-t border-gray-100 dark:border-gray-800">
          {/* Unified rationale log: initial commit reason + any
              follow-on rationale notes, with a single input to add
              more. Matches the Trades view's detail pane so users
              see the same rationale surface on both tabs. */}
          <TradeRationaleLog
            tradeId={trade.id}
            acceptanceNote={trade.acceptance_note}
            batchDescription={batchDescription}
            // Thesis first, then the analyst's rationale — but read from the
            // FROZEN submission, not from the live idea. See
            // historicalCaseProps.
            {...historicalCaseProps(trade)}
            onAddComment={onAddComment}
          />
        </td>
      </tr>
    )}
    </React.Fragment>
  )
}

// ---------------------------------------------------------------------------
// Detail panel (right side) — the primary reading surface.
// ---------------------------------------------------------------------------

/** Thin vertical rule used between logical groups in the stats row
 *  (trades count | directional split | notional | pills). Height is
 *  matched to the text so the line aligns with the cap height rather
 *  than stretching the row. */
function StatDivider() {
  return (
    <span
      aria-hidden
      className="h-4 w-px bg-gray-200 dark:bg-gray-700"
    />
  )
}

/** How recently a batch must have been committed (in ms) for the
 *  "You just committed this decision" continuity card to render in the
 *  detail panel. Short enough that the card represents a moment, not a
 *  sticky label — a PM who comes back tomorrow shouldn't still see it. */
const JUST_COMMITTED_WINDOW_MS = 5 * 60 * 1000

function BatchDetailPanel({
  batch,
  trades,
  onViewInTradesView,
  onAddComment,
  guide,
  openRationaleOnArrival = false,
  onRationaleArrivalHandled,
}: {
  batch: TradeBatch
  trades: AcceptedTradeWithJoins[]
  onViewInTradesView: () => void
  onAddComment?: (tradeId: string, content: string) => void
  guide?: TradeBookGuide
  /** Phone: opened from the list card's rationale nudge. */
  openRationaleOnArrival?: boolean
  onRationaleArrivalHandled?: () => void
}) {
  /*
   * Phone: summary, then the trades, then "Why this decision?" — the order a
   * batch is read in, which is also the order Trade Book basics asks for. The
   * page carries no tutorial step labels: it is the same page with or without
   * Getting Started, and the amber banner alone carries tutorial progress.
   * During the tutorial it ends with one Open Outcomes button.
   */
  const isMobile = useIsMobile()
  const showGuide = isMobile && !!guide
  const { openOutcomes, done: stepsDone } = usePilotTradeBookSteps(guide?.userId, guide?.orgId)

  /*
   * Phone: take the reader to "Why this decision?".
   *
   * Reviewing a trade opens its card, and the opened card used to leave the
   * optional per-trade notes in front of the reader while the batch's required
   * answer sat below it. Moving on shuts the opened trade, scrolls the answer
   * into view, and opens its editor when it is still empty (the editor focuses
   * its own field; otherwise the section takes focus).
   */
  const rationaleRef = React.useRef<HTMLElement>(null)
  const [tradesCollapseSignal, setTradesCollapseSignal] = useState(0)
  const [rationaleRequest, setRationaleRequest] = useState(0)
  const goToRationale = React.useCallback(() => {
    setTradesCollapseSignal(n => n + 1)
    setRationaleRequest(n => n + 1)
  }, [])
  React.useEffect(() => {
    if (rationaleRequest === 0) return
    const frame = requestAnimationFrame(() => {
      const el = rationaleRef.current
      if (!el) return
      el.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
      if (!el.contains(document.activeElement)) el.focus?.({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [rationaleRequest])

  // Step 1 completing is the act of reviewing a trade while step 1 is still
  // open. Only during the tutorial, and never once step 2 is already done.
  const stepsRef = React.useRef(stepsDone)
  stepsRef.current = stepsDone
  React.useEffect(() => {
    if (!showGuide) return
    const onReviewed = () => {
      if (stepsRef.current.reviewed || stepsRef.current.rationale) return
      queueMicrotask(goToRationale)
    }
    window.addEventListener('pilot-tradebook:trade-reviewed', onReviewed)
    return () => window.removeEventListener('pilot-tradebook:trade-reviewed', onReviewed)
  }, [showGuide, goToRationale])

  // Arrived from the list card's "Add rationale to explain this decision".
  React.useEffect(() => {
    if (!openRationaleOnArrival) return
    goToRationale()
    onRationaleArrivalHandled?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRationaleOnArrival])
  // Derive "just committed" purely from batch.created_at. No prop
  // threading, no sticky flag — the continuity card appears for any
  // batch committed in the last JUST_COMMITTED_WINDOW_MS and quietly
  // disappears once the window passes.
  const isJustCommitted = useMemo(() => {
    const t = new Date(batch.created_at).getTime()
    if (!Number.isFinite(t)) return false
    return Date.now() - t < JUST_COMMITTED_WINDOW_MS
  }, [batch.created_at])
  const sourceMix = useMemo(() => computeSourceMix(trades), [trades])

  // Net notional — sum with directional sign applied. Buys/adds
  // contribute positive, sells/trims contribute negative. This shows
  // the batch's net capital flow: positive means net buy pressure,
  // negative means net reduction. Zero means it was a pure rebalance.
  // Gross magnitude is shown alongside so the PM can see total size.
  // buyCount/sellCount surface the directional split on the stats row
  // so you can tell "6 buys · 3 sells" at a glance without counting
  // rows in the trades table.
  const { netNotional, grossNotional, buyCount, sellCount } = useMemo(() => {
    let net = 0
    let gross = 0
    let buys = 0
    let sells = 0
    for (const t of trades) {
      const mag = Math.abs(t.notional_value ?? 0)
      gross += mag
      const isBuy = t.action === 'buy' || t.action === 'add'
      if (isBuy) {
        buys++
        net += mag
      } else {
        sells++
        net -= mag
      }
    }
    return { netNotional: net, grossNotional: gross, buyCount: buys, sellCount: sells }
  }, [trades])

  // Compute phase counts inline — cheap, batch trades are typically < 50 rows.
  const phaseCounts = useMemo(() => {
    const counts: Record<LifecyclePhase, number> = { ...EMPTY_PHASE_COUNTS }
    for (const t of trades) {
      counts[tradeLifecyclePhase(t as any).phase]++
    }
    return counts
  }, [trades])

  const isCancelledBatch = batch.status === 'cancelled'

  /* Rationale. Editable in-place: if empty, clicking the placeholder opens a
     textarea; if present, an Edit control. Saves to trade_batches.description.

     "Why this decision?", not "Decision rationale": it is the ONE answer for
     the whole batch — the one every trade inherited at commit — and it is what
     Trade Book basics step 2 asks for. Each trade's own log is "Trade-specific
     notes", optional. Two names for two scopes is what stops them reading as
     the same field asked twice. */
  const rationaleSection = (
    <section
      ref={rationaleRef}
      data-slot="batch-rationale-section"
      tabIndex={isMobile ? -1 : undefined}
      className={isMobile ? 'scroll-mt-3 outline-none' : undefined}
    >
      {isMobile ? (
        <div className="mb-2">
          <h3 className="flex items-center gap-1.5 text-[15px] font-semibold text-gray-900 dark:text-white">
            <FileText className="w-4 h-4 text-gray-400" />
            Why this decision?
          </h3>
          <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">One answer for the whole batch</p>
        </div>
      ) : (
        <div className="flex items-center gap-1.5 mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
          <FileText className="w-3 h-3" />
          Why this decision?
          <span className="normal-case tracking-normal font-normal text-gray-400 dark:text-gray-500">· applies to the whole batch</span>
        </div>
      )}
      <BatchRationaleEditor batch={batch} openRequest={isMobile ? rationaleRequest : 0} />
    </section>
  )

  const tradesSection = (
    <section data-slot="batch-trades-section">
      {isMobile ? (
        <div className="mb-2">
          <h3 className="text-[15px] font-semibold text-gray-900 dark:text-white">Trades in this batch</h3>
          <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">Tap a trade to review it</p>
        </div>
      ) : (
        <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
          Trades in this batch
        </div>
      )}
      <BatchTradesList
        trades={trades}
        batchDescription={batch.description}
        onAddComment={onAddComment}
        collapseSignal={tradesCollapseSignal}
      />
    </section>
  )

  return (
    <div className="h-full overflow-auto overscroll-contain">
      <div className={clsx('px-3 sm:px-6 py-3 sm:py-4 space-y-3 sm:space-y-4', showGuide && 'space-y-4 pb-6')}>
        {/* Header — identity on one line, the escape hatch under it on a
            phone rather than beside it.

            Held side by side, the name (an inline editor that grows with its
            text) and a bordered "Open in Trades" button fought for the same
            row: the button kept its width, so the name wrapped to two or three
            lines beside it and the icon, chip and button all sat at different
            heights. Baseline-aligning the identity cluster and letting the
            action own its own row fixes both. */}
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 sm:gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <Layers className="w-4 h-4 text-blue-600 dark:text-blue-400 flex-shrink-0" />
              <BatchNameEditor batch={batch} isCancelledBatch={isCancelledBatch} />
              {isCancelledBatch && (
                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-500">
                  Cancelled
                </span>
              )}
            </div>
          </div>
          {/* Not on a phone: the page's Batches / Trades control already goes there. */}
          <button
            onClick={onViewInTradesView}
            className="max-md:hidden self-start flex-shrink-0 inline-flex items-center gap-1.5 text-[11px] font-medium text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 px-2 py-1 rounded border border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600 transition-colors"
            title="Open this batch in the full Trades view (for filtering, sorting, corrections)"
          >
            Open in Trades
            <ArrowUpRight className="w-3 h-3" />
          </button>
        </div>

        {/* Continuity line — rendered only when the user lands here from
            the Decision Recorded modal's "View in Trade Book" CTA. Carries
            the emotional weight of the commit forward so the user
            recognises Trade Book as the home for their just-made decision,
            not a separate system. Short readable summary (e.g. "Trimmed
            AAPL and META") reinforces what they just did. */}
        {isJustCommitted && (
          <section
            className="rounded-lg border-l-2 border-emerald-500 bg-emerald-50/60 dark:bg-emerald-900/15 px-4 py-3"
            aria-label="Just committed"
          >
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 mb-1">
              <Sparkles className="w-3 h-3" />
              You just committed this decision
            </div>
            <p className="text-[13px] font-medium text-gray-800 dark:text-gray-100">
              {buildReadableSummary(trades) || 'Your decision is now recorded.'}
            </p>
          </section>
        )}

        {/* Status + stats — a single consolidated row. Phase rollup sits
            next to the batch's quick stats so the PM can correlate "N
            needs review" with the trade count / notional without
            scrolling. Source mix and date live here too so the header
            above can stay purely identity-focused. */}
        <section className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800/40 p-3">
          {/* Single consolidated line: headline stats (trades, gross, net)
              side-by-side with the triage pills (phase rollup) and source
              breakdown. Everything a PM needs to assess the batch lives
              on one eye-sweep row rather than three stacked sections. */}
          <div className="flex items-center flex-wrap gap-x-4 gap-y-2 text-xs">
            <div>
              <span className="text-gray-500 dark:text-gray-400">Trades</span>
              <span className="ml-1.5 font-semibold text-gray-900 dark:text-white tabular-nums">
                {trades.length}
              </span>
            </div>

            {/* Divider between trade count and the directional split. */}
            {(buyCount > 0 || sellCount > 0) && <StatDivider />}

            {/* Directional split — green for buys, red for sells. Omitted
                when zero so an all-buy (or all-sell) batch doesn't waste
                space on a 0-count pill. */}
            {buyCount > 0 && (
              <span className="inline-flex items-center text-emerald-600 dark:text-emerald-400 font-semibold tabular-nums">
                {buyCount} {buyCount === 1 ? 'buy' : 'buys'}
              </span>
            )}
            {sellCount > 0 && (
              <span className="inline-flex items-center text-red-600 dark:text-red-400 font-semibold tabular-nums">
                {sellCount} {sellCount === 1 ? 'sell' : 'sells'}
              </span>
            )}

            {/* Divider between the directional split and the notional. */}
            {grossNotional !== 0 && <StatDivider />}

            {grossNotional !== 0 && (
              <>
                <div className="inline-flex items-center">
                  <DollarSign className="w-3 h-3 text-gray-400" />
                  <span className="text-gray-500 dark:text-gray-400">Gross</span>
                  <span className="ml-1.5 font-semibold text-gray-900 dark:text-white tabular-nums">
                    ${grossNotional.toLocaleString()}
                  </span>
                </div>
                <div className="inline-flex items-center">
                  <span className="text-gray-500 dark:text-gray-400">Net</span>
                  <span
                    className={clsx(
                      'ml-1.5 font-semibold tabular-nums',
                      netNotional > 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : netNotional < 0
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-gray-900 dark:text-white',
                    )}
                  >
                    {netNotional < 0 ? '-' : netNotional > 0 ? '+' : ''}$
                    {Math.abs(netNotional).toLocaleString()}
                  </span>
                </div>
              </>
            )}

            {/* Divider before the pills block (phase rollup + source mix). */}
            {(trades.length > 0 ||
              Array.from(sourceMix.entries()).some(([, c]) => c > 0)) && (
              <StatDivider />
            )}

            {/* Phase pills — one entry per phase that has trades. Inline
                with the stats so the PM sees "Settled 3" right next to
                "Trades 3" instead of scanning down. */}
            <PhaseRollup counts={phaseCounts} />

            {/* Source pills — same row. Derived from per-trade sources,
                not the lossy batch.source_type rollup. */}
            {SOURCE_ORDER.map((src) => {
              const count = sourceMix.get(src) || 0
              if (count === 0) return null
              const cfg = SOURCE_CONFIG[src]
              const Icon = cfg.icon
              return (
                <span
                  key={src}
                  className={clsx(
                    'inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded',
                    cfg.pillClass,
                  )}
                >
                  <Icon className="w-2.5 h-2.5" />
                  {count} {cfg.label}
                </span>
              )
            })}

            {/* Date pinned to the right end of the row */}
            <div className="ml-auto inline-flex items-center gap-1 text-gray-500 dark:text-gray-400">
              <CalendarDays className="w-3 h-3" />
              <span title={formatDistanceToNow(new Date(batch.created_at), { addSuffix: true })}>
                {format(new Date(batch.created_at), 'MMM d, yyyy')}
              </span>
            </div>
          </div>
        </section>

        {/* Desktop: rationale, then trades (unchanged). Phone: the trades
            first, because reviewing one is step 1 and the batch's "Why this
            decision?" is step 2. */}
        {isMobile ? <>{tradesSection}{rationaleSection}</> : <>{rationaleSection}{tradesSection}</>}

        {showGuide && (
          <section data-slot="tradebook-outcomes-cta" className="rounded-2xl border border-teal-200 dark:border-teal-800/60 bg-teal-50/60 dark:bg-teal-900/15 p-4">
            <h3 className="text-[15px] font-semibold text-gray-900 dark:text-white">See how it plays out</h3>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
              Outcomes tracks how this decision performs.
            </p>
            <button
              type="button"
              data-slot="tradebook-open-outcomes"
              onClick={() => openOutcomes(guide!.navigateToOutcomes)}
              className="mt-3 w-full h-11 rounded-xl bg-teal-600 active:bg-teal-700 text-sm font-semibold text-white inline-flex items-center justify-center gap-1.5"
            >
              Open Outcomes
              <ArrowRight className="w-4 h-4" />
            </button>
          </section>
        )}

        {/* System-of-record reinforcement — a quiet footnote that
            reframes Trade Book from "a list of trades" into "the
            archive of every decision, ever". Kept muted so it feels
            like a truth the product holds, not a marketing line. Not
            under the tutorial's closing button, which ends the page. */}
        {!showGuide && (
          <div className="pt-1 flex items-center gap-1.5 text-[11px] text-gray-400 dark:text-gray-500">
            <Archive className="w-3 h-3" />
            <span>Every decision in Trade Book is preserved for future review.</span>
          </div>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Empty state (no batch selected on the right)
// ---------------------------------------------------------------------------

function EmptyDetail() {
  return (
    <div className="h-full flex flex-col items-center justify-center text-center px-8">
      <div className="w-12 h-12 rounded-lg bg-gray-100 dark:bg-gray-800 flex items-center justify-center mb-3">
        <Layers className="w-6 h-6 text-gray-400" />
      </div>
      <p className="text-sm font-medium text-gray-600 dark:text-gray-300">
        Select a batch
      </p>
      <p className="text-xs text-gray-400 dark:text-gray-500 mt-1 max-w-xs leading-relaxed">
        Pick a batch on the left to see its rationale, status rollup, and
        the trades it contains.
      </p>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main view
// ---------------------------------------------------------------------------

export function BatchListView({
  batches,
  trades,
  selectedBatchId,
  onSelectBatch,
  onViewBatchTrades,
  onAddComment,
  guide,
}: BatchListViewProps) {
  const isMobileViewport = useIsMobile()

  // Pre-compute per-batch stats AND per-batch source mix. Both
  // iterate the trades array once each; keeping them separate is
  // cheap and keeps the shapes isolated.
  const batchStats = useMemo(() => {
    const map = new Map<string, { count: number; notional: number }>()
    for (const t of trades) {
      if (!t.batch_id) continue
      const prev = map.get(t.batch_id) || { count: 0, notional: 0 }
      map.set(t.batch_id, {
        count: prev.count + 1,
        notional: prev.notional + (t.notional_value ?? 0),
      })
    }
    return map
  }, [trades])

  const batchSourceMixes = useMemo(() => {
    const map = new Map<string, Map<string, number>>()
    for (const t of trades) {
      if (!t.batch_id) continue
      const prev = map.get(t.batch_id) || new Map<string, number>()
      const s = t.source || 'adhoc'
      prev.set(s, (prev.get(s) || 0) + 1)
      map.set(t.batch_id, prev)
    }
    return map
  }, [trades])

  // Per-batch phase counts — drives the triage-signal pill on each tile.
  const batchPhaseCounts = useMemo(() => {
    const map = new Map<string, Record<LifecyclePhase, number>>()
    for (const t of trades) {
      if (!t.batch_id) continue
      const prev = map.get(t.batch_id) || { ...EMPTY_PHASE_COUNTS }
      prev[tradeLifecyclePhase(t as any).phase]++
      map.set(t.batch_id, prev)
    }
    return map
  }, [trades])

  // Per-batch set of trade symbols. Powers the left-rail search so a PM
  // can type "AAPL" and see every batch that touched AAPL, not just
  // batches whose name or rationale mention it. Uppercased so the search
  // can compare case-insensitively against a single uppercase query.
  const batchSymbols = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const t of trades) {
      if (!t.batch_id) continue
      const sym = t.asset?.symbol?.toUpperCase()
      if (!sym) continue
      const prev = map.get(t.batch_id) || []
      if (!prev.includes(sym)) prev.push(sym)
      map.set(t.batch_id, prev)
    }
    return map
  }, [trades])

  // Per-batch: does ANY trade carry a rationale (acceptance_note)? Combined
  // with the batch's own description, this drives the "Needs rationale"
  // flag on the left-rail card — prompts PMs to fill in context on a
  // batch they committed without narration.
  const batchHasTradeRationale = useMemo(() => {
    const map = new Map<string, boolean>()
    for (const t of trades) {
      if (!t.batch_id) continue
      const has = !!(t.acceptance_note && t.acceptance_note.trim())
      if (has || !map.has(t.batch_id)) {
        map.set(t.batch_id, has || (map.get(t.batch_id) ?? false))
      }
    }
    return map
  }, [trades])

  // Left-rail search. Matches case-insensitively against batch name,
  // batch description (rationale), and any trade symbol in the batch.
  // Debouncing isn't necessary — the batch list is in memory and the
  // filter pass is O(batches × tokens). Cleared via the in-input × icon.
  const [search, setSearch] = useState('')
  // Phone: the batch whose list-card rationale nudge was tapped, until its
  // detail has taken the reader to the editor.
  const [rationaleArrivalId, setRationaleArrivalId] = useState<string | null>(null)
  const filteredBatches = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return batches
    const qUpper = q.toUpperCase()
    return batches.filter((b) => {
      if ((b.name || '').toLowerCase().includes(q)) return true
      if ((b.description || '').toLowerCase().includes(q)) return true
      const syms = batchSymbols.get(b.id)
      if (syms && syms.some((s) => s.includes(qUpper))) return true
      return false
    })
  }, [batches, batchSymbols, search])

  /*
   * Committed trades that belong to no batch.
   *
   * These are not an edge case and not debris: the Decision Inbox's
   * Approve & Execute creates every trade with `batch_id = NULL` by design,
   * because a single approval is not a batch. Batching is for trades promoted
   * together from a simulation.
   *
   * Every aggregation below starts `if (!t.batch_id) continue`, and the
   * detail pane filters `batch_id === selectedBatchId`, so before this group
   * existed an unbatched trade rendered NOWHERE in this view — and this view
   * is where the Trade Book opens. Production lost two that way: SHOP
   * 2026-10-04 and GOOGL 2026-10-05 were both complete, matched, holdings
   * applied, and invisible.
   *
   * Nothing here creates or assigns a batch. The trades are shown as what
   * they are.
   */
  const unbatchedTrades = useMemo(
    () => trades.filter((t) => !t.batch_id),
    [trades],
  )

  /**
   * Selection sentinel for the unbatched group.
   *
   * Not a batch id and deliberately not shaped like one, so it can never
   * collide with a real `trade_batches.id` or be mistaken for one by
   * `batches.find`.
   */
  const UNBATCHED = '__unbatched__'
  const unbatchedSelected = selectedBatchId === UNBATCHED

  // Trades for the currently-selected batch. Memoed so the detail
  // panel doesn't re-filter on unrelated parent re-renders.
  const selectedBatchTrades = useMemo(() => {
    if (!selectedBatchId || selectedBatchId === UNBATCHED) return []
    return trades.filter((t) => t.batch_id === selectedBatchId)
  }, [trades, selectedBatchId])

  const selectedBatch = batches.find((b) => b.id === selectedBatchId) || null

  // Auto-select the most recent batch on first mount so the detail
  // panel isn't empty for a user landing on the Batches view. Also
  // kicks in if the persisted `selectedBatchId` points at a batch
  // that no longer exists (deleted while the user was on another
  // tab) — we fall back to the first available batch instead of
  // showing an empty right panel.
  React.useEffect(() => {
    if (batches.length === 0 && unbatchedTrades.length === 0) return
    // Not on a phone. There the detail replaces the list rather than filling
    // a pane beside it, so auto-selecting would drop the user straight into
    // the first batch — and immediately undo the "All batches" back button,
    // since leaving the detail sets the selection back to null.
    if (isMobileViewport) return
    const stillExists = selectedBatchId
      ? selectedBatchId === UNBATCHED
        ? unbatchedTrades.length > 0
        : batches.some((b) => b.id === selectedBatchId)
      : false
    if (!stillExists) {
      // Prefer a real batch; fall back to the unbatched group so a portfolio
      // whose only committed trades came from the Inbox does not land on an
      // empty pane.
      onSelectBatch(batches.length > 0 ? batches[0].id : UNBATCHED)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batches.length, unbatchedTrades.length, selectedBatchId, isMobileViewport])

  /*
   * Phone + pilot: open the latest batch on arrival, once.
   *
   * The Trade Book basics steps all happen inside a batch, and on a phone a
   * batch replaces the list — so a pilot who arrived without a selection saw a
   * list of cards and had to find the batch before any step was in view. Once
   * only, so "All batches" still takes them back to the list and stays there.
   */
  const guideOpenedRef = React.useRef(false)
  React.useEffect(() => {
    if (!isMobileViewport || !guide || guideOpenedRef.current) return
    if (batches.length === 0) return
    guideOpenedRef.current = true
    if (!selectedBatchId) onSelectBatch(batches[0].id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMobileViewport, !!guide, batches.length])

  /*
   * "No batches yet" is only honest when there are no trades either.
   *
   * This returned early on `batches.length === 0` alone, so a portfolio
   * holding committed, executed, reconciled trades from the Decision Inbox
   * showed an empty-state telling the reader to go promote something from
   * the Trade Lab. The trades below are first-class records; the absence of
   * a batch is not the absence of a trade.
   */
  if (batches.length === 0 && unbatchedTrades.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <div className="w-14 h-14 rounded-xl bg-gray-100 dark:bg-gray-800 flex items-center justify-center mb-4">
          <Layers className="w-7 h-7 text-gray-400" />
        </div>
        <p className="text-sm font-semibold text-gray-600 dark:text-gray-300">No batches yet</p>
        <p className="text-xs text-gray-400 dark:text-gray-500 mt-1.5 max-w-sm leading-relaxed">
          Batches group trades that were committed together. Promote trades
          from the Trade Lab simulation to create your first batch.
        </p>
      </div>
    )
  }

  return (
    /* A 320px rail plus a detail pane is 320px of a 390px screen spent on the
       list, so the pane it sits beside had nowhere to go and the grid ran off
       the right edge. On a phone this is one column: the list, with the
       selected batch shown as a layer over it. */
    <div className="h-full min-h-0 flex flex-col sm:grid sm:grid-cols-[320px_1fr]">
      {/* Left rail: batch cards */}
      <div className={clsx(
        'border-r border-gray-200 dark:border-gray-700 overflow-auto overscroll-contain bg-gray-50/30 dark:bg-gray-900/30',
        'flex-1 min-h-0 sm:flex-none',
        // On a phone the detail replaces the list rather than sitting beside
        // it; keeping both mounted preserves the list's scroll position.
        selectedBatch && 'max-sm:hidden',
      )}>
        <div className="px-4 py-4 space-y-2">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              Batches
            </span>
            <span className="text-[10px] text-gray-400 dark:text-gray-500 tabular-nums">
              {search.trim() ? `${filteredBatches.length} of ${batches.length}` : batches.length}
            </span>
          </div>
          {/* Search — matches name, rationale, and ticker symbols. */}
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, rationale, symbol…"
              className="w-full pl-8 pr-7 py-1.5 text-xs border border-gray-200 dark:border-gray-700 rounded-md bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                aria-label="Clear search"
              >
                <XIcon className="h-3 w-3" />
              </button>
            )}
          </div>
          {filteredBatches.length === 0 && unbatchedTrades.length === 0 && (
            <div className="px-3 py-6 text-center text-[11px] text-gray-400 dark:text-gray-500">
              No batches match "{search}"
            </div>
          )}
          {/*
            * Unbatched trades, as a first-class entry in the rail.
            *
            * Listed FIRST because these are the individually-approved trades
            * — the Decision Inbox path — and a reader who just hit Approve &
            * Execute is looking for the thing they just did.
            *
            * Exempt from `search`, which matches batch name, description and
            * symbols: there is no batch here to match on, and a filter that
            * can hide a committed trade with no way to know it did is the
            * defect this group exists to fix. Symbol search lives in the
            * Trades view, which searches the trades themselves.
            */}
          {unbatchedTrades.length > 0 && (
            <button
              type="button"
              onClick={() => onSelectBatch(UNBATCHED)}
              className={clsx(
                'w-full text-left px-3 py-2.5 rounded-lg border transition-colors',
                unbatchedSelected
                  ? 'border-primary-400 bg-white dark:bg-gray-800 ring-1 ring-primary-400'
                  : 'border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:border-gray-300 dark:hover:border-gray-600',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-gray-900 dark:text-white truncate">
                  Unbatched trades
                </span>
                <span className="text-[10px] tabular-nums text-gray-500 dark:text-gray-400 shrink-0">
                  {unbatchedTrades.length}
                </span>
              </div>
              <p className="text-[10px] text-gray-400 dark:text-gray-500 mt-0.5 leading-relaxed">
                Approved individually, not promoted as a group
              </p>
            </button>
          )}
          {filteredBatches.map((batch) => {
            const descTrimmed = (batch.description || '').trim()
            const needsRationale =
              !descTrimmed && !(batchHasTradeRationale.get(batch.id) ?? false)
            return (
              <BatchCard
                key={batch.id}
                batch={batch}
                stats={batchStats.get(batch.id) || { count: 0, notional: 0 }}
                sourceMix={batchSourceMixes.get(batch.id) || new Map()}
                phaseCounts={batchPhaseCounts.get(batch.id) || EMPTY_PHASE_COUNTS}
                needsRationale={needsRationale}
                isSelected={selectedBatchId === batch.id}
                onSelect={() => onSelectBatch(batch.id)}
                onAddRationale={isMobileViewport ? () => {
                  setRationaleArrivalId(batch.id)
                  onSelectBatch(batch.id)
                } : undefined}
              />
            )
          })}
        </div>
      </div>

      {/* Right: detail panel */}
      {unbatchedSelected ? (
        /*
          * Deliberately not `BatchDetailPanel`.
          *
          * That panel is about a batch: its name, its rationale, its
          * grouped-approval story. None of those exist here, and giving this
          * group a name or a description would be inventing the batch the
          * user told us not to invent. So it reuses `BatchTradesList` — the
          * same rows a batch shows — under a plain header.
          */
        <div className="flex-1 min-h-0 flex flex-col sm:contents">
          <button
            onClick={() => onSelectBatch(null)}
            className="sm:hidden flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-gray-600 dark:text-gray-300 border-b border-gray-200 dark:border-gray-700 shrink-0"
          >
            <ChevronLeft className="w-4 h-4" />
            All batches
          </button>
          <div className="flex-1 min-h-0 overflow-auto overscroll-contain p-4 sm:p-5">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
              Unbatched trades
            </h2>
            <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-1 mb-4 leading-relaxed">
              Committed from a single approval rather than promoted as a group.
              These are full Trade Book records — they execute, reconcile and
              revert exactly like batched trades.
            </p>
            <BatchTradesList
              trades={unbatchedTrades}
              batchDescription={null}
              onAddComment={onAddComment}
            />
          </div>
        </div>
      ) : selectedBatch ? (
        <div className="flex-1 min-h-0 flex flex-col sm:contents">
          {/* Back to the list — on a phone the detail replaced it, so without
              this there is no way out of a batch. */}
          <button
            onClick={() => onSelectBatch(null)}
            className="sm:hidden flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-gray-600 dark:text-gray-300 border-b border-gray-200 dark:border-gray-700 shrink-0"
          >
            <ChevronLeft className="w-4 h-4" />
            All batches
          </button>
          <BatchDetailPanel
            batch={selectedBatch}
            trades={selectedBatchTrades}
            onViewInTradesView={() => onViewBatchTrades(selectedBatch.id)}
            onAddComment={onAddComment}
            guide={guide}
            openRationaleOnArrival={rationaleArrivalId === selectedBatch.id}
            onRationaleArrivalHandled={() => setRationaleArrivalId(null)}
          />
        </div>
      ) : (
        <div className="hidden sm:block">
          <EmptyDetail />
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Inline editor for a batch's name (trade_batches.name). Shows the name as
// an h2; hovering reveals a small Edit affordance that swaps in a text
// input. Enter / blur saves, Escape cancels. Empty saves null so the card
// falls back to "Untitled batch".
// ---------------------------------------------------------------------------

function BatchNameEditor({
  batch,
  isCancelledBatch,
}: {
  batch: TradeBatch
  isCancelledBatch: boolean
}) {
  const queryClient = useQueryClient()
  const current = batch.name || ''
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(current)

  React.useEffect(() => {
    setDraft(current)
    setEditing(false)
  }, [batch.id, current])

  const saveM = useMutation({
    mutationFn: async (nextName: string) => {
      const trimmed = nextName.trim()
      // Only write when the value actually changed — avoids a pointless
      // UPDATE round-trip (and query invalidation) on Enter-to-cancel.
      if (trimmed === current.trim()) return trimmed
      const { error } = await supabase
        .from('trade_batches')
        .update({
          name: trimmed || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', batch.id)
      if (error) throw error
      return trimmed
    },
    onSuccess: () => {
      setEditing(false)
      queryClient.invalidateQueries({ queryKey: ['trade-batches'] })
    },
  })

  if (editing) {
    const commit = () => {
      if (saveM.isPending) return
      saveM.mutate(draft)
    }
    const cancel = () => {
      if (saveM.isPending) return
      setDraft(current)
      setEditing(false)
    }
    return (
      <input
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault()
            ;(e.target as HTMLInputElement).blur()
          }
          if (e.key === 'Escape') {
            e.preventDefault()
            cancel()
          }
        }}
        autoFocus
        placeholder="Untitled batch"
        disabled={saveM.isPending}
        className="flex-1 min-w-0 text-lg font-semibold text-gray-900 dark:text-white bg-white dark:bg-gray-900 rounded-md border border-amber-300 dark:border-amber-600 px-2 py-0.5 focus:outline-none focus:ring-2 focus:ring-amber-400"
      />
    )
  }

  // The name is the rename control, with the pencil as its affordance.
  //
  // It used to be a separate bordered "Rename" button revealed on hover. The
  // app's base layer reveals opacity-0 hover controls outright on touch and
  // forces buttons to a 44px minimum, so on a phone that landed as a bordered
  // block inline with the title — taller than the heading it sat beside, and
  // pushing the name into a truncate at the width it left behind.
  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      title="Rename batch"
      className="group inline-flex items-baseline gap-1.5 min-w-0 text-left rounded hover:bg-gray-50 dark:hover:bg-gray-800 px-1 -mx-1"
    >
      <h2
        className={clsx(
          'text-base sm:text-lg font-semibold text-gray-900 dark:text-white truncate',
          isCancelledBatch && 'line-through text-gray-400 dark:text-gray-500',
          !batch.name && 'text-gray-400 dark:text-gray-500 italic',
        )}
      >
        {batch.name || 'Untitled batch'}
      </h2>
      <Pencil className="w-3 h-3 shrink-0 self-center text-gray-300 dark:text-gray-600 group-hover:text-gray-500 dark:group-hover:text-gray-400 transition-colors" />
    </button>
  )
}

// ---------------------------------------------------------------------------
// Inline editor for a batch's rationale (trade_batches.description). Renders
// a read-only block with an "Edit" affordance when a rationale exists, and
// a dashed "Add rationale" placeholder when empty. Clicking either opens a
// textarea; saving writes back to trade_batches.description and invalidates
// the trade-batches query so every surface picks up the new text.
// ---------------------------------------------------------------------------

export function BatchRationaleEditor({
  batch,
  openRequest = 0,
}: {
  batch: TradeBatch
  /** Each increment opens the editor, when there is no rationale yet. */
  openRequest?: number
}) {
  const queryClient = useQueryClient()
  // Phones get their own composition of the same editor: same draft, same
  // mutation, same trade_batches.description. Desktop markup is unchanged.
  const isMobile = useIsMobile()
  const existing = (batch.description || '').trim()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(existing)

  // Reset draft whenever the selected batch changes or its persisted
  // description updates — otherwise the textarea keeps the previous
  // batch's text after switching in the left rail.
  React.useEffect(() => {
    setDraft(existing)
    setEditing(false)
  }, [batch.id, existing])

  // After the reset above, so a request that lands with a batch switch wins.
  // An existing rationale stays as it reads, with its Edit control.
  React.useEffect(() => {
    if (openRequest > 0 && !existing) setEditing(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest])

  const saveM = useMutation({
    mutationFn: async (nextDescription: string) => {
      const trimmed = nextDescription.trim()
      // .select() so we can detect a silent RLS denial — an UPDATE
      // that touches zero rows returns no error from PostgREST, which
      // would otherwise leave the user staring at an "I clicked save
      // and nothing happened" UI.
      const { data, error } = await supabase
        .from('trade_batches')
        .update({
          description: trimmed || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', batch.id)
        .select()
      if (error) throw error
      if (!data || data.length === 0) {
        throw new Error("Couldn't save rationale — permission denied or batch not found.")
      }
      return trimmed
    },
    onSuccess: (saved) => {
      setEditing(false)
      // Surgically update the cache so the new description shows up
      // immediately even before the refetch lands. Without this, the
      // editor closes and reopens showing the OLD description for the
      // tens-to-hundreds of milliseconds it takes the refetch to round-
      // trip — which feels like "save didn't work" even though it did.
      queryClient.setQueriesData<TradeBatch[]>(
        { queryKey: ['trade-batches'] },
        (old) => {
          if (!old) return old
          return old.map(b =>
            b.id === batch.id
              ? { ...b, description: saved || null, updated_at: new Date().toISOString() }
              : b
          )
        },
      )
      queryClient.invalidateQueries({ queryKey: ['trade-batches'] })
      // Tick step 2 of the pilot Trade Book Get Started banner —
      // editing the batch-level rationale counts as "capturing
      // rationale," same as adding a per-trade rationale comment.
      // Only fire when the saved value is non-empty so clearing
      // the field doesn't tick the step.
      if (saved && saved.length > 0) {
        try { window.dispatchEvent(new CustomEvent('pilot-tradebook:rationale-added')) } catch { /* ignore */ }
      }
    },
  })

  if (editing) {
    const handleSave = () => {
      if (saveM.isPending) return
      saveM.mutate(draft)
    }
    const handleCancel = () => {
      if (saveM.isPending) return
      setDraft(existing)
      setEditing(false)
    }
    const unchanged = draft.trim() === existing
    if (isMobile) {
      /*
       * Phone: the field full width at three lines that grows with the text,
       * with Cancel / Save right-aligned under it. No tinted box of its own
       * and no full-width buttons: it sits under the section's own heading
       * and matches the trade notes field above it. Save looks disabled only
       * while it is — nothing changed yet, or the save is in flight.
       */
      return (
        <div data-slot="batch-rationale-editor-mobile">
          <MobileNoteField
            value={draft}
            onChange={setDraft}
            minRows={3}
            autoFocus
            disabled={saveM.isPending}
            placeholder="Why these trades? What's the thesis for the batch?"
            ariaLabel="Why this decision?"
            inputClassName="bg-gray-50 dark:bg-gray-800/60 focus:bg-white dark:focus:bg-gray-900 focus:ring-primary-400"
            onSubmitShortcut={handleSave}
            onEscape={handleCancel}
            actions={
              <>
                <button
                  type="button"
                  onClick={handleCancel}
                  disabled={saveM.isPending}
                  className="ml-auto h-10 px-3 rounded-lg text-[13px] font-medium text-gray-600 dark:text-gray-300 active:bg-gray-100 dark:active:bg-gray-800 no-touch-target disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-slot="batch-rationale-save"
                  onClick={handleSave}
                  disabled={saveM.isPending || unchanged}
                  className="h-10 px-4 rounded-lg bg-primary-600 active:bg-primary-700 text-[13px] font-semibold text-white inline-flex items-center justify-center gap-1.5 no-touch-target disabled:bg-gray-100 disabled:text-gray-400 dark:disabled:bg-gray-800 dark:disabled:text-gray-500"
                >
                  {saveM.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckIcon className="w-3.5 h-3.5" />}
                  {saveM.isPending ? 'Saving…' : 'Save rationale'}
                </button>
              </>
            }
          />
          {saveM.isError && (
            <p className="text-xs text-red-600 mt-2">
              {saveM.error instanceof Error ? saveM.error.message : 'Failed to save rationale'}
            </p>
          )}
        </div>
      )
    }
    return (
      <div className="rounded-lg border border-amber-200 dark:border-amber-800/60 bg-amber-50/30 dark:bg-amber-900/10 px-3 py-2.5">
        <textarea
          value={draft}
          onChange={e => setDraft(e.target.value)}
          rows={3}
          autoFocus
          placeholder="Why these trades? What's the thesis for the batch?"
          className="w-full text-sm text-gray-800 dark:text-gray-100 bg-white dark:bg-gray-900 rounded-md border border-gray-200 dark:border-gray-700 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-amber-400 leading-relaxed"
          onKeyDown={e => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') handleSave()
            if (e.key === 'Escape') handleCancel()
          }}
        />
        <div className="flex items-center justify-end gap-2 mt-2">
          <button
            onClick={handleCancel}
            disabled={saveM.isPending}
            className="text-[11px] font-medium text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 inline-flex items-center gap-1"
          >
            <XIcon className="w-3 h-3" /> Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saveM.isPending || unchanged}
            className="text-[11px] font-semibold text-white bg-amber-600 hover:bg-amber-700 disabled:bg-gray-300 dark:disabled:bg-gray-700 disabled:text-gray-500 rounded-md px-2.5 py-1 inline-flex items-center gap-1"
          >
            {saveM.isPending
              ? <Loader2 className="w-3 h-3 animate-spin" />
              : <CheckIcon className="w-3 h-3" />}
            Save rationale
          </button>
        </div>
        {saveM.isError && (
          <p className="text-[11px] text-red-600 mt-1.5">
            {(saveM.error as any)?.message || 'Failed to save rationale'}
          </p>
        )}
      </div>
    )
  }

  if (existing && isMobile) {
    /*
     * Phone: the rationale as plain readable text, with Edit on its own row
     * underneath. The desktop layout pins a small Edit chip to the top-right
     * corner over the text, which on a narrow card sat on top of the first
     * line. Editing reopens the same editor with this text in it.
     */
    return (
      <div data-slot="batch-rationale-saved-mobile" className="rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50/60 dark:bg-gray-800/30 p-3">
        <p className="text-[15px] leading-relaxed text-gray-800 dark:text-gray-100 whitespace-pre-wrap break-words">
          {existing}
        </p>
        <div className="mt-2.5 pt-2.5 border-t border-gray-200/80 dark:border-gray-700/60 flex justify-end">
          <button
            type="button"
            data-slot="batch-rationale-edit-mobile"
            onClick={() => { setDraft(existing); setEditing(true) }}
            className="h-11 px-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 inline-flex items-center gap-1.5 text-sm font-medium text-gray-700 dark:text-gray-200 active:bg-gray-50 dark:active:bg-gray-800"
          >
            <Pencil className="w-3.5 h-3.5" />
            Edit rationale
          </button>
        </div>
      </div>
    )
  }

  if (existing) {
    return (
      <div className="group relative rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/60 dark:bg-gray-800/30 px-4 py-3 text-sm text-gray-700 dark:text-gray-200 whitespace-pre-wrap leading-relaxed">
        {existing}
        {/* Revealed on hover — and a phone has no hover, so once a batch had
            a rationale there was no way to change it there at all. Always
            visible below 768px; unchanged above it. */}
        <button
          onClick={() => setEditing(true)}
          data-slot="batch-rationale-edit"
          className="absolute top-2 right-2 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity inline-flex items-center gap-1 text-[11px] font-medium text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 bg-white/80 dark:bg-gray-900/80 rounded-md border border-gray-200 dark:border-gray-700 px-1.5 py-0.5 no-touch-target tap-pad"
        >
          <Pencil className="w-3 h-3" />
          Edit
        </button>
      </div>
    )
  }

  return (
    <button
      onClick={() => setEditing(true)}
      className="w-full text-left rounded-lg border border-dashed border-amber-300 dark:border-amber-700/60 bg-amber-50/30 dark:bg-amber-900/10 hover:bg-amber-50 dark:hover:bg-amber-900/20 px-4 py-3 transition-colors"
    >
      <div className="flex items-start gap-2">
        <Pencil className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <div className="text-[12px] font-semibold text-amber-800 dark:text-amber-300">
            Explain why you made this decision
          </div>
          <div className="text-[11px] text-amber-700/80 dark:text-amber-300/70 mt-0.5 leading-relaxed">
            One answer for every trade in this batch. You can edit it later.
          </div>
        </div>
      </div>
    </button>
  )
}
