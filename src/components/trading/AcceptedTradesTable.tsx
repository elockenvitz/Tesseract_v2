/**
 * AcceptedTradesTable — Reusable table component for the Trade Book.
 *
 * Displays accepted trades with sorting, filtering, expandable comment threads,
 * and role-based actions.
 */

import { useState, useMemo, useCallback } from 'react'
import { formatDistanceToNow, format } from 'date-fns'
import {
  ChevronRight,
  MessageSquare,
  Undo2,
  Wrench,
  Inbox,
  FlaskConical,
  PenLine,
  ArrowUpDown,
  Layers,
  Search,
  X,
} from 'lucide-react'
import { clsx } from 'clsx'
import { ExecutionStatusDropdown } from './ExecutionStatusDropdown'
import {
  assessExecutionTransition,
  type ExecutionTransitionSubject,
} from '../../lib/trade-book/execution-transition'
import { PairBadge } from './PairBadge'
import { CreateCorrectionModal } from './CreateCorrectionModal'
import { buildPairInfoByAsset } from '../../lib/trade-lab/pair-info'
import {
  resolveHistoricalRecommendation,
  reasoningFallbackNote,
} from '../../lib/recommendations/historical-recommendation'
import { useAcceptedTradeComments } from '../../hooks/useAcceptedTrades'
import { useIsMobile } from '../../hooks/useMediaQuery'
import {
  signedNotional, fmtSignedNotional, fmtSignedNotionalFull,
  fmtTargetWeight, fmtDeltaWeight, fmtDeltaShares, directionalToneClass,
  fmtTotalNotional,
} from '../../lib/trade-book/format'
import { MobileTradeRows } from './MobileTradeRows'
import { MobileNoteField } from '../mobile/MobileNoteField'
import { useAuth } from '../../hooks/useAuth'
import {
  tradeLifecyclePhase,
  nextActionCopy,
  PHASE_META,
  SEVERITY_META,
  type LifecyclePhase,
} from '../../lib/trade-book/lifecycle'
import { EVIDENCE_BADGE, evidenceStateFor } from '../../lib/trade-book/evidence-badge'
import { useExecutionProofs } from '../../hooks/useExecutionProofs'
import type {
  AcceptedTradeWithJoins,
  AcceptedTradeComment,
  TradeBatch,
  ExecutionStatus,
  ActionContext,
  TradeAction,
} from '../../types/trading'
import type { HoldingsSource } from '../../types/organization'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const ACTION_COLORS: Record<string, string> = {
  buy: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  add: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  sell: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  trim: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
}

const SOURCE_ICONS: Record<string, React.ElementType> = {
  inbox: Inbox,
  simulation: FlaskConical,
  adhoc: PenLine,
}

const SOURCE_LABELS: Record<string, string> = {
  inbox: 'Inbox',
  simulation: 'Sim',
  adhoc: 'Manual',
}

type SortKey = 'symbol' | 'action' | 'target_weight' | 'delta_weight' | 'delta_shares' | 'notional_value' | 'state' | 'created_at'
type SortDir = 'asc' | 'desc'

/**
 * Directional notional for display. `accepted_trades.notional_value` is
 * stored as an unsigned magnitude; we apply the sign at render time
 * using the trade's action. Sells/trims render as negative dollars so a
 * PM skimming the Trade Book can tell at a glance which rows are adds
 * and which are reductions without reading the action column.
 */
/* Lifted to `lib/trade-book/format` so the phone row, the batch card and this
   table format one trade the same way — and, more importantly, apply the
   sign-from-action rule from one place. See that file. */

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface AcceptedTradesTableProps {
  trades: AcceptedTradeWithJoins[]
  batches?: TradeBatch[]
  /**
   * Optional initial search query. Used when the parent navigates
   * in via an explicit action (e.g., the Batches detail panel's
   * "Open in Trades" button) that wants to pre-filter the list.
   * One-shot — only applied at mount via the useState initializer.
   * The parent should NOT persist this across tab switches; a
   * transient signal is enough to carry intent across the view
   * toggle without contaminating unrelated re-mounts.
   */
  initialSearchQuery?: string | null
  /**
   * Portfolio's holdings_source. Controls whether the execution_status cell
   * shows the full trader dropdown ('live_feed'/'manual_eod') or an inert
   * "Auto" badge ('paper' — trades auto-complete on accept and there is no
   * trader workflow). Undefined falls back to dropdown for safety.
   */
  holdingsSource?: HoldingsSource
  /**
   * Optional override for pair info. When the parent fetches full pair
   * context (trade_queue_items joined by pair_id) this lets the badge
   * render even when only one leg of a pair has been committed to
   * accepted_trades. If omitted, pair info is built from the trades array
   * alone — which means singleton-committed pairs won't get a badge.
   */
  pairInfoByAsset?: Map<string, import('../../lib/trade-lab/pair-info').PairLegInfo>
  onUpdateExecutionStatus: (id: string, status: ExecutionStatus, note: string | null, context: ActionContext) => void
  onUpdateSizing?: (id: string, updates: { sizing_input?: string; action?: TradeAction }, context: ActionContext) => void
  onRevert?: (id: string, reason: string, context: ActionContext) => void
  /** Post-reconciliation correction flow. Takes an existing accepted_trade
   *  and a new sizing_input, creates a second accepted_trade pointing back
   *  at the original via corrects_accepted_trade_id. The original stays
   *  visible with a "→ corrected by" link. */
  onCreateCorrection?: (
    originalTradeId: string,
    sizingInput: string,
    note: string,
    context: ActionContext,
  ) => void
  onAddComment?: (tradeId: string, content: string) => void
  /** Navigate to the Batches view with this batch selected. Used by the
   *  Batch chip so clicking it jumps to the batch's detail instead of
   *  filtering the trades list. */
  onOpenBatch?: (batchId: string) => void
  canEdit?: boolean
  canUpdateExecution?: boolean
  canRevert?: boolean
}

// Batches are pure grouping objects — no review/approval semantics.
const BATCH_STATUS_STYLES: Record<string, string> = {
  active: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  cancelled: 'bg-gray-100 text-gray-400 dark:bg-gray-800 dark:text-gray-500',
}

// ---------------------------------------------------------------------------
// Reason Block
// ---------------------------------------------------------------------------

/**
 * Render the PM rationale for a single committed trade. The reason is
 * persisted on `accepted_trades.acceptance_note` with this precedence
 * (set at execute time by buildAcceptedTradeInput):
 *
 *   1. Per-trade reason typed in the Execute modal
 *   2. Batch rationale / description (inherited — common for cash
 *      raises and rebalances where every trade shares one overall why)
 *   3. Variant notes from earlier editing
 *   4. null
 *
 * When the acceptance_note exactly equals the parent batch's
 * description, we label it "From batch rationale" so the PM can tell
 * whether a reason was trade-specific or inherited. Otherwise it's
 * shown as a trade-level note.
 */
export function ReasonBlock({
  acceptanceNote,
  batchDescription,
}: {
  acceptanceNote: string | null | undefined
  batchDescription?: string | null
}) {
  const note = (acceptanceNote || '').trim()
  const batchDesc = (batchDescription || '').trim()

  if (!note) {
    return (
      <div className="rounded-md border border-dashed border-gray-200 dark:border-gray-700 px-3 py-2 text-[11px] text-gray-400 dark:text-gray-500 italic">
        No reason was captured for this trade.
      </div>
    )
  }

  const isInherited = batchDesc.length > 0 && note === batchDesc

  return (
    <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800/60 px-3 py-2">
      <div className="flex items-center gap-1.5 mb-1 text-[9px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
        {isInherited ? 'From batch rationale' : 'Why'}
      </div>
      <div className="text-xs text-gray-700 dark:text-gray-200 whitespace-pre-wrap leading-relaxed">
        {note}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Trade Rationale Log
// ---------------------------------------------------------------------------

/**
 * Unified view of a committed trade's decision narrative.
 *
 *   1. The INITIAL rationale is whatever acceptance_note was captured at
 *      commit time. We label it "At commit" so the reader knows that was
 *      the PM's stated reason as of the moment the trade landed. When
 *      the note exactly matches the batch description we label it
 *      "From batch rationale" so batch-level context isn't misread as
 *      trade-specific.
 *   2. ADDITIONS are rows on accepted_trade_comments. The DB calls them
 *      comments for historical reasons, but in the UI we treat them as
 *      follow-on rationale entries — a running log of "what else we
 *      learned" after the commit.
 *
 *   Collapsed together into a single log with a single input so the PM
 *   sees the trade's full "why" story in one place instead of navigating
 *   between a reason block and a separate discussion thread.
 */
/**
 * The case for the idea, as it read WHEN THE TRADE WAS COMMITTED.
 *
 * This used to be `trade.trade_queue_item?.thesis_text || …rationale`, a live
 * read of a mutable row. A committed trade is a historical fact; editing the
 * idea behind it rewrote the stated reasoning for a trade already executed,
 * with no trace that it had changed.
 *
 * Resolution order is frozen version → pre-versioning snapshot (which holds
 * no reasoning, so this yields the honest note instead) → nothing. Current
 * idea state is deliberately absent from that list.
 */
export function historicalCaseProps(trade: {
  decision_request?: {
    proposal_version?: unknown
    submission_snapshot?: Record<string, unknown> | null
  } | null
}): { originalCase: string | null; originalCaseNote: string | null } {
  const dr = trade.decision_request ?? null
  const history = resolveHistoricalRecommendation(
    dr as never,
    (dr?.proposal_version ?? null) as never,
  )
  const text = history.thesisText.value || history.rationale.value || null
  return {
    originalCase: text,
    originalCaseNote: text ? null : reasoningFallbackNote(history),
  }
}

export function TradeRationaleLog({
  tradeId,
  acceptanceNote,
  batchDescription,
  originalCase,
  originalCaseNote,
  onAddComment,
}: {
  tradeId: string
  acceptanceNote: string | null | undefined
  batchDescription?: string | null
  /** The analyst's case on the originating idea, read through the FK the
   *  committed trade already carries. Shown BEFORE the commit note because it
   *  came first: it is why anybody wanted the trade, where `acceptance_note`
   *  is why the PM took it. Absent for a trade with no originating idea. */
  originalCase?: string | null
  /** Set when the case was never captured. Shown in place of silence, so an
   *  absent record is not mistaken for an analyst who gave no reason. */
  originalCaseNote?: string | null
  onAddComment?: (tradeId: string, content: string) => void
}) {
  const { data: additions = [] } = useAcceptedTradeComments(tradeId)
  const [draft, setDraft] = useState('')
  const isMobile = useIsMobile()

  const initial = (acceptanceNote || '').trim()
  const batchDesc = (batchDescription || '').trim()
  const isInherited = initial.length > 0 && initial === batchDesc
  /* Not shown when the PM's note simply repeats it -- one paragraph twice
     under two labels reads as two findings. */
  const original = (originalCase || '').trim()
  const showOriginal = original.length > 0 && original !== initial && original !== batchDesc
  // Only when there is nothing to show. A note alongside a real case would
  // read as a disclaimer on the case itself.
  const showCaseGap = !showOriginal && !!originalCaseNote

  const handleSubmit = () => {
    if (!draft.trim() || !onAddComment) return
    onAddComment(tradeId, draft.trim())
    // Deliberately no Trade Book basics event: a trade-specific note is
    // optional, and step 2 is the batch's "Why this decision?".
    setDraft('')
  }

  if (isMobile) {
    /*
     * Phone: the same log and the same write, stacked.
     *
     * Desktop runs a 64px label column beside each entry and a one-line input
     * beside its button; at 390px that left the placeholder cut off and the
     * button crowding the field. Here the commit-time reason is its own tinted
     * block with its label on top, later notes follow as a plain list with who
     * and when, and the note field is full width with Add note under it. An
     * inherited batch rationale is shown as inherited — nothing asks for it
     * again.
     */
    /*
     * No box of its own. It renders inside a trade card that has just been
     * opened, and a bordered box with a divided header inside that card read
     * as a second panel to open. One section, one header line, then the log
     * and a compact field.
     */
    return (
      <div data-slot="trade-rationale-mobile" className="space-y-2.5">
        {/* "Trade-specific notes", not "Trade rationale": the batch already has
            the one rationale — "Why this decision?" — and this is the per-trade
            log beside it. The hint beside the title says so. */}
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h4 className="text-[13px] font-semibold text-gray-900 dark:text-white">Trade-specific notes</h4>
          <span className="text-[11px] text-gray-500 dark:text-gray-400">Optional · only for this trade</span>
        </div>

        {/* Why anybody wanted the trade, before why the PM took it. Read
            through the idea this trade already points at. */}
        {showOriginal && (
          <div data-slot="trade-rationale-original" className="rounded-lg border-l-2 border-indigo-300 dark:border-indigo-700 bg-indigo-50/50 dark:bg-indigo-950/20 px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
              The case for the idea
            </div>
            <p className="mt-0.5 text-[13px] leading-relaxed text-gray-800 dark:text-gray-100 whitespace-pre-wrap break-words">{original}</p>
          </div>
        )}

        {showCaseGap && (
          <p data-slot="trade-rationale-case-gap" className="text-[11px] leading-relaxed text-gray-500 dark:text-gray-400 italic">
            {originalCaseNote}
          </p>
        )}

        <div data-slot="trade-rationale-initial" className="rounded-lg border-l-2 border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-800/60 px-3 py-2">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
            {initial ? (isInherited ? 'From “Why this decision?”' : 'At commit') : 'At commit'}
          </div>
          {initial ? (
            <p className="mt-0.5 text-[13px] leading-relaxed text-gray-800 dark:text-gray-100 whitespace-pre-wrap break-words">{initial}</p>
          ) : (
            <p className="mt-0.5 text-[13px] italic text-gray-400 dark:text-gray-500">No reason was captured at commit time.</p>
          )}
        </div>

        {additions.length > 0 && (
          <ul data-slot="trade-rationale-additions" className="space-y-2 pl-3">
            {additions.map((c: AcceptedTradeComment) => (
              <li key={c.id} className="min-w-0">
                <div className="text-[11px] text-gray-500 dark:text-gray-400">
                  <span className="font-semibold uppercase tracking-wider text-[10px]">Added</span>
                  {' · '}
                  {c.user?.first_name || c.user?.email?.split('@')[0] || 'User'}
                  {' · '}
                  {formatDistanceToNow(new Date(c.created_at), { addSuffix: true })}
                </div>
                <p className="mt-0.5 text-[13px] leading-relaxed text-gray-800 dark:text-gray-100 whitespace-pre-wrap break-words">{c.content}</p>
              </li>
            ))}
          </ul>
        )}

        {onAddComment && (
          <MobileNoteField
            value={draft}
            onChange={setDraft}
            minRows={2}
            placeholder="Add a note about this trade…"
            ariaLabel="Add a trade-specific note"
            inputClassName="bg-gray-50 dark:bg-gray-800/60 focus:bg-white dark:focus:bg-gray-900 focus:ring-primary-400"
            onSubmitShortcut={handleSubmit}
            dataSlot="trade-rationale-add-mobile"
            actions={
              // Optional, so not a full-width primary: a right-aligned button
              // that stays quiet until there is something to add.
              <button
                type="button"
                data-slot="trade-rationale-add-note"
                onClick={handleSubmit}
                disabled={!draft.trim()}
                className="ml-auto h-10 px-4 rounded-lg bg-primary-600 active:bg-primary-700 text-[13px] font-semibold text-white no-touch-target disabled:bg-gray-100 disabled:text-gray-400 dark:disabled:bg-gray-800 dark:disabled:text-gray-500"
              >
                Add note
              </button>
            }
          />
        )}
      </div>
    )
  }

  return (
    <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800/60">
      <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-700/60 text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
        Trade-specific notes
      </div>

      <div className="px-3 py-2 space-y-2.5">
        {/* The analyst's case, first, because it came first. Joined from the
            originating idea rather than copied, so it stays whatever the idea
            says. */}
        {showOriginal && (
          <div data-slot="trade-rationale-original" className="flex gap-2.5">
            <span className="text-[9px] font-semibold uppercase tracking-wider text-indigo-500 dark:text-indigo-400 whitespace-nowrap pt-0.5 w-16 flex-shrink-0">
              The case
            </span>
            <p className="text-xs text-gray-700 dark:text-gray-200 whitespace-pre-wrap leading-relaxed flex-1">
              {original}
            </p>
          </div>
        )}

        {showCaseGap && (
          <div data-slot="trade-rationale-case-gap" className="flex gap-2.5">
            <span className="text-[9px] font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500 whitespace-nowrap pt-0.5 w-16 flex-shrink-0">
              The case
            </span>
            <p className="text-[11px] text-gray-500 dark:text-gray-400 italic leading-relaxed flex-1">
              {originalCaseNote}
            </p>
          </div>
        )}

        {/* Initial rationale — the reason captured at commit time. */}
        {initial ? (
          <div className="flex gap-2.5">
            <span className="text-[9px] font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500 whitespace-nowrap pt-0.5 w-16 flex-shrink-0">
              {isInherited ? 'From batch' : 'At commit'}
            </span>
            <p className="text-xs text-gray-700 dark:text-gray-200 whitespace-pre-wrap leading-relaxed flex-1">
              {initial}
            </p>
          </div>
        ) : (
          <div className="flex gap-2.5">
            <span className="text-[9px] font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500 whitespace-nowrap pt-0.5 w-16 flex-shrink-0">
              At commit
            </span>
            <p className="text-xs italic text-gray-400 dark:text-gray-500 flex-1">
              No reason was captured at commit time.
            </p>
          </div>
        )}

        {/* Additions — timestamped follow-ons. Stored in
            accepted_trade_comments; presented here as continuations of
            the rationale, not as a separate discussion. */}
        {additions.map((c: AcceptedTradeComment) => (
          <div key={c.id} className="flex gap-2.5">
            <span className="text-[9px] font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500 whitespace-nowrap pt-0.5 w-16 flex-shrink-0">
              Added
            </span>
            <div className="flex-1 min-w-0">
              <p className="text-xs text-gray-700 dark:text-gray-200 whitespace-pre-wrap leading-relaxed">
                {c.content}
              </p>
              <div className="mt-0.5 text-[10px] text-gray-400 dark:text-gray-500">
                {c.user?.first_name || c.user?.email?.split('@')[0] || 'User'}
                {' · '}
                {formatDistanceToNow(new Date(c.created_at), { addSuffix: true })}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Add-to-rationale input */}
      {onAddComment && (
        <div className="px-3 py-2 border-t border-gray-100 dark:border-gray-700/60 flex gap-2">
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
            placeholder="Add a note about this trade — what's changed, what you learned…"
            className="flex-1 text-xs px-2 py-1.5 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder:text-gray-400"
          />
          <button
            onClick={handleSubmit}
            disabled={!draft.trim()}
            className="text-xs px-2.5 py-1.5 rounded bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-40 transition-colors whitespace-nowrap"
          >
            Add note
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * Why this trade may not enter this status, or null when it may.
 *
 * A thin adapter over the shared rule rather than a local predicate: the
 * control must refuse exactly what the write boundary refuses, and a second
 * copy of "does this row move a position" is how the two start disagreeing.
 */
function blockedReason(
  trade: ExecutionTransitionSubject,
  to: ExecutionStatus,
): string | null {
  const verdict = assessExecutionTransition(trade, to)
  return verdict.ok ? null : verdict.reason
}

// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------

export function AcceptedTradesTable({
  trades,
  batches,
  initialSearchQuery,
  onUpdateExecutionStatus,
  onUpdateSizing,
  onRevert,
  onCreateCorrection,
  onAddComment,
  onOpenBatch,
  canEdit = false,
  canUpdateExecution = false,
  canRevert = false,
  holdingsSource,
  pairInfoByAsset: externalPairInfo,
}: AcceptedTradesTableProps) {
  const { user } = useAuth()
  // `selectedTradeId` drives the right-side detail pane. Clicking
  // the chevron, the row, or the comment icon all open the pane for
  // that trade. The pane shows the reason (acceptance_note) and the
  // comment thread together — previously both lived in an inline
  // expanded row underneath the trade which crowded the table and
  // pushed other trades out of view.
  // The twelve-column table is desktop grammar; a phone gets rows.
  const isMobileViewport = useIsMobile()
  const [selectedTradeId, setSelectedTradeId] = useState<string | null>(null)
  const [correctionTradeId, setCorrectionTradeId] = useState<string | null>(null)
  const [sortKey, setSortKey] = useState<SortKey>('created_at')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [filterPhase, setFilterPhase] = useState<LifecyclePhase | 'all'>('all')
  const [filterSource, setFilterSource] = useState<string | 'all'>('all')
  // Free-text search — matches against symbol, company name, batch
  // name, and the trade's acceptance_note (the "why"). One-shot
  // pre-fill from `initialSearchQuery` (captured here in the
  // useState initializer so later prop changes don't clobber the
  // user's edits). That prop is set by the parent ONLY when an
  // explicit navigation wants to carry intent — tab-switch
  // re-mounts with a null initialSearchQuery and the search stays
  // blank.
  const [searchQuery, setSearchQuery] = useState(initialSearchQuery || '')

  // Tag every trade with its lifecycle phase ONCE. Every downstream
  // consumer (filter, sort, cell render, next-action column) reads
  // from this cached field via `phaseByTradeId.get(trade.id)` so the
  // derivation never happens more than once per trade per render and
  // the State pill + Next action + phase filter all stay in lock-step.
  const phaseByTradeId = useMemo(() => {
    const m = new Map<string, ReturnType<typeof tradeLifecyclePhase>>()
    for (const t of trades) {
      m.set(t.id, tradeLifecyclePhase(t as any, holdingsSource))
    }
    return m
  }, [trades, holdingsSource])

  /*
   * What each execution claim is actually worth, from the evidence table.
   *
   * Additive to the phase above, never a substitute for it: the pill still
   * renders from the trade's own columns and does not wait on this. A failed
   * or still-loading read surfaces as `unavailable`, which is a different
   * badge from "no evidence" because it is a different claim.
   */
  const tradeIds = useMemo(() => trades.map(t => t.id), [trades])
  const { proofs: executionProofs, unavailable: proofsUnavailable } =
    useExecutionProofs(tradeIds)

  // Build batch lookup
  const batchMap = useMemo(() => {
    const m = new Map<string, TradeBatch>()
    batches?.forEach(b => m.set(b.id, b))
    return m
  }, [batches])

  // Pair info lookup. Prefer the external map passed in by the parent
  // (TradeBookPage fetches full trade_queue_items context so pairs with
  // only some legs committed still get a badge). Fall back to building
  // from the trades array alone for callers that haven't wired full context.
  const pairInfoByAsset = useMemo(() => {
    if (externalPairInfo) return externalPairInfo
    return buildPairInfoByAsset(
      trades.map(t => ({
        asset_id: t.asset_id,
        symbol: t.asset?.symbol,
        pair_id: t.trade_queue_item?.pair_id ?? null,
        pair_trade_id: t.trade_queue_item?.pair_trade_id ?? null,
        pair_leg_type: t.trade_queue_item?.pair_leg_type ?? null,
        action: t.trade_queue_item?.action ?? t.action,
      })),
    )
  }, [trades, externalPairInfo])

  // Correction chain lookup. Walks the current trades array and builds a
  // map from a trade id to its corrected-by successor (the newer trade
  // that points at it via corrects_accepted_trade_id). Used for the inline
  // "→ corrected by" / "← corrects" links in the symbol cell.
  const correctionLinks = useMemo(() => {
    // forward: originalId → { symbol, id } of the correction that replaces it
    // backward: correctionId → { symbol, id } of the original it corrects
    const forward = new Map<string, { id: string; symbol: string }>()
    const backward = new Map<string, { id: string; symbol: string }>()
    const byId = new Map<string, AcceptedTradeWithJoins>()
    for (const t of trades) byId.set(t.id, t)
    for (const t of trades) {
      const originalId = (t as any).corrects_accepted_trade_id as string | null
      if (!originalId) continue
      const original = byId.get(originalId)
      forward.set(originalId, { id: t.id, symbol: t.asset?.symbol || '?' })
      if (original) {
        backward.set(t.id, { id: original.id, symbol: original.asset?.symbol || '?' })
      }
    }
    return { forward, backward }
  }, [trades])

  const toggleSort = useCallback((key: SortKey) => {
    if (sortKey === key) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    } else {
      setSortKey(key)
      setSortDir('asc')
    }
  }, [sortKey])

  const filtered = useMemo(() => {
    let list = trades
    if (filterPhase !== 'all') {
      list = list.filter(t => phaseByTradeId.get(t.id)?.phase === filterPhase)
    }
    if (filterSource !== 'all') {
      list = list.filter(t => t.source === filterSource)
    }
    // Free-text search. Lowercased single-pass match across the four
    // fields that a PM is likely to scan for: symbol, company name,
    // the parent batch name, and the trade's acceptance_note (the
    // "why"). Empty query is a no-op so the filter is transparent
    // when the user hasn't typed anything.
    const q = searchQuery.trim().toLowerCase()
    if (q.length > 0) {
      list = list.filter(t => {
        const batchName = t.batch_id ? batchMap.get(t.batch_id)?.name || '' : ''
        const symbol = t.asset?.symbol || ''
        const company = t.asset?.company_name || ''
        const note = (t as any).acceptance_note || ''
        return (
          symbol.toLowerCase().includes(q)
          || company.toLowerCase().includes(q)
          || batchName.toLowerCase().includes(q)
          || note.toLowerCase().includes(q)
        )
      })
    }
    return list
  }, [trades, filterPhase, filterSource, searchQuery, phaseByTradeId, batchMap])

  const sorted = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1
    type T = typeof filtered[number]

    // Extract the user's primary sort key as a comparable number or string.
    // Returning a tuple keeps the comparator simple.
    const primaryKey = (t: T): [number | string, 'num' | 'str'] => {
      switch (sortKey) {
        case 'symbol': return [t.asset?.symbol || '', 'str']
        case 'action': return [t.action, 'str']
        case 'target_weight': return [t.target_weight ?? 0, 'num']
        case 'delta_weight': return [t.delta_weight ?? 0, 'num']
        case 'delta_shares': return [t.delta_shares ?? 0, 'num']
        case 'notional_value': return [t.notional_value ?? 0, 'num']
        case 'state': return [PHASE_META[phaseByTradeId.get(t.id)?.phase ?? 'queued'].order, 'num']
        case 'created_at': return [t.created_at, 'str']
        default: return [0, 'num']
      }
    }
    const comparePrimary = (a: T, b: T): number => {
      const [ka, kind] = primaryKey(a)
      const [kb] = primaryKey(b)
      if (kind === 'num') return dir * ((ka as number) - (kb as number))
      return dir * (ka as string).localeCompare(kb as string)
    }

    // Group trades so that pair legs stay adjacent. Singleton trades live in
    // their own group of one. Pair groups preserve their legs in a stable
    // order (long first, then by symbol) so CLOV always renders the same way.
    interface Group { anchor: string; members: T[]; representative: T }
    const groupMap = new Map<string, Group>()
    for (const t of filtered) {
      const pid = t.trade_queue_item?.pair_id || t.trade_queue_item?.pair_trade_id
      const info = pid ? pairInfoByAsset.get(t.asset_id) : null
      const anchor = info ? `pair:${pid}` : `single:${t.id}`
      const existing = groupMap.get(anchor)
      if (existing) {
        existing.members.push(t)
      } else {
        groupMap.set(anchor, { anchor, members: [t], representative: t })
      }
    }

    // Sort each pair group's members by direction (long → short) then symbol
    for (const g of groupMap.values()) {
      if (g.members.length <= 1) continue
      g.members.sort((a, b) => {
        const da = pairInfoByAsset.get(a.asset_id)?.direction || 'z'
        const db = pairInfoByAsset.get(b.asset_id)?.direction || 'z'
        if (da !== db) return da.localeCompare(db)
        return (a.asset?.symbol || '').localeCompare(b.asset?.symbol || '')
      })
      // Use the first member as the group's sort representative so the whole
      // cluster travels together when the user re-sorts.
      g.representative = g.members[0]
    }

    // Sort groups by the user's primary key (applied to the representative)
    const groups = Array.from(groupMap.values())
    groups.sort((ga, gb) => comparePrimary(ga.representative, gb.representative))
    return groups.flatMap(g => g.members)
  }, [filtered, sortKey, sortDir, pairInfoByAsset])

  const totalNotional = useMemo(() => trades.reduce((s, t) => s + (t.notional_value ?? 0), 0), [trades])

  const getContext = useCallback((): ActionContext => ({
    actorId: user!.id,
    actorName: (user as any)?.first_name || user?.email || 'User',
    actorRole: 'pm',
    requestId: `trade-book-${Date.now()}`,
  }), [user])

  const SortHeader = ({ label, k, align, sticky }: { label: string; k: SortKey; align?: string; sticky?: boolean }) => (
    <th
      className={clsx(
        'py-2 px-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 cursor-pointer hover:text-gray-700 dark:hover:text-gray-300 select-none',
        align === 'right' ? 'text-right' : 'text-left',
        // Frozen symbol column. It carries its own background because a
        // transparent sticky cell lets the scrolling columns show through it.
        sticky && 'sticky left-8 z-20 bg-white dark:bg-gray-900 border-r border-gray-200 dark:border-gray-700',
      )}
      onClick={() => toggleSort(k)}
    >
      <span className="inline-flex items-center gap-1">
        {label}
        {sortKey === k && (
          <ArrowUpDown className="w-3 h-3 opacity-60" />
        )}
      </span>
    </th>
  )

  if (trades.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center">
        <div className="w-12 h-12 rounded-full bg-gray-100 dark:bg-gray-800 flex items-center justify-center mb-3">
          <Inbox className="w-6 h-6 text-gray-400" />
        </div>
        <p className="text-sm font-medium text-gray-500 dark:text-gray-400">No accepted trades</p>
        <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">
          Accept recommendations from the Decision Inbox or promote trades from the simulation
        </p>
      </div>
    )
  }

  const selectedTrade = selectedTradeId ? trades.find(t => t.id === selectedTradeId) : null

  return (
    <div className="flex h-full min-h-0">
      {/* Main column */}
      <div className="flex-1 flex flex-col min-w-0">
      {/* Filters. Two selects, a search field and the running total on one
          non-wrapping row is well past 390px — it wraps on a phone, with the
          search taking the second line in full. */}
      <div className="flex flex-wrap items-center gap-2 sm:gap-3 px-3 sm:px-4 py-2 border-b border-gray-200 dark:border-gray-700">
        <select
          value={filterPhase}
          onChange={e => setFilterPhase(e.target.value as any)}
          className="text-xs px-2 py-1 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300"
        >
          <option value="all">All States</option>
          <option value="queued">{PHASE_META.queued.label}</option>
          <option value="working">{PHASE_META.working.label}</option>
          <option value="awaiting_recon">{PHASE_META.awaiting_recon.label}</option>
          <option value="needs_review">{PHASE_META.needs_review.label}</option>
          <option value="settled">{PHASE_META.settled.label}</option>
          <option value="cancelled">{PHASE_META.cancelled.label}</option>
        </select>
        <select
          value={filterSource}
          onChange={e => setFilterSource(e.target.value)}
          className="text-xs px-2 py-1 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300"
        >
          <option value="all">All Sources</option>
          <option value="inbox">Inbox</option>
          <option value="simulation">Simulation</option>
          <option value="adhoc">Manual</option>
        </select>
        {/* Free-text search. Matches symbol, company name, batch
            name, or reason. Replaces the old per-batch dropdown —
            batch-name is still searchable, and the PM can also find
            trades by ticker, reason keyword, or company without
            opening a dropdown. */}
        <div className="relative w-full sm:flex-1 sm:w-auto sm:max-w-xs order-last sm:order-none">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3 h-3 text-gray-400 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search symbol, batch, reason..."
            className="w-full text-xs pl-7 pr-7 py-1 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 placeholder:text-gray-400 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
              title="Clear search"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
        <div className="hidden sm:block flex-1" />
        {/* Count and total as one quiet line. The desktop footer printed the
            exact sum — eight figures and three decimals — which is most of a
            phone line and a number nobody reads at a glance. Same value,
            abbreviated by the same rule as every other figure here; the exact
            total is still on the `title`. */}
        <span
          data-slot="trades-total"
          className="text-xs text-gray-500 dark:text-gray-400 ml-auto sm:ml-0 shrink-0"
          title={totalNotional !== 0 ? `${fmtSignedNotionalFull(Math.abs(totalNotional))} total notional` : undefined}
        >
          {filtered.length} trade{filtered.length !== 1 ? 's' : ''}
          {totalNotional !== 0 && ` · ${fmtTotalNotional(totalNotional)} total notional`}
        </span>
      </div>

      {/* Table — Trade Book is the sole canonical committed-trade surface.

          Thirteen columns do not compress to 390px, and the app shell clips
          horizontal overflow rather than scrolling it, so without its own
          scroller the right-hand columns would be both invisible and
          unreachable. `.mobile-scroll-x` is the project's opt-in for exactly
          this: a wide table that scrolls independently of the page. */}
      {/* A phone gets rows, not a 720px table behind a sideways drag — and the
          execution-status control comes with them instead of sitting in the
          twelfth column. One branch or the other renders, never both. */}
      {isMobileViewport ? (
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-none">
          <MobileTradeRows
            trades={sorted}
            selectedTradeId={selectedTradeId}
            onSelect={id => setSelectedTradeId(selectedTradeId === id ? null : id)}
            renderState={trade => {
              // Same PHASE_META the table's State cell reads, so a trade's
              // state is named and coloured identically on both.
              const meta = PHASE_META[phaseByTradeId.get(trade.id)?.phase ?? 'queued']
              return (
                <span className={clsx(
                  'inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[10px] font-semibold',
                  meta.pillClass,
                )}>
                  <span className={clsx('w-1 h-1 rounded-full', meta.dotClass)} />
                  {meta.label}
                </span>
              )
            }}
            canUpdateExecution={holdingsSource !== 'paper' && canUpdateExecution}
            onUpdateExecutionStatus={(tradeId, status) =>
              onUpdateExecutionStatus(tradeId, status, null, getContext())}
            isTerminalPhase={trade => {
              const phase = phaseByTradeId.get(trade.id)?.phase
              return phase === 'settled' || phase === 'cancelled'
            }}
          />
        </div>
      ) : (
      <div className="flex-1 min-h-0 overflow-auto overscroll-none">
      <table className="w-full min-w-[720px] sm:min-w-0">
        <thead className="border-b border-gray-200 dark:border-gray-700">
          <tr>
            {/* expand column — frozen with the symbol so the two travel
                together; the ticker is what identifies the row you are
                reading numbers off, so it must not scroll away. */}
            <th className="w-8 sticky left-0 z-20 bg-white dark:bg-gray-900" />
            <SortHeader label="Symbol" k="symbol" sticky />
            <SortHeader label="Action" k="action" />
            {/* Sizing column merged into Tgt Wt: target weight is the
                canonical display and the raw sizing_input is only shown
                as a secondary hint when the framework differs (shares,
                delta, active). For plain weight-target inputs like "2.5"
                the two were identical so we drop the duplicate. */}
            <SortHeader label="Tgt Wt" k="target_weight" align="right" />
            <SortHeader label="Δ Wt" k="delta_weight" align="right" />
            <SortHeader label="Δ Shrs" k="delta_shares" align="right" />
            <SortHeader label="Notional" k="notional_value" align="right" />
            <SortHeader label="State" k="state" />
            <th className="py-2 px-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 text-left">Next action</th>
            <th className="py-2 px-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 text-left">Source</th>
            <th className="py-2 px-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 text-left">Batch</th>
            <th className="py-2 px-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((trade, idx) => {
            const isSelected = selectedTradeId === trade.id
            const SourceIcon = SOURCE_ICONS[trade.source] || PenLine
            // The frozen cells need an opaque fill of their own: the row's
            // banding is translucent, and a see-through sticky cell lets the
            // scrolling columns slide visibly underneath the ticker.
            const stickyBg = isSelected
              ? 'bg-primary-50 dark:bg-primary-950'
              : idx % 2 === 0
                ? 'bg-gray-50 dark:bg-gray-900'
                : 'bg-white dark:bg-gray-900'
            return (
              <React.Fragment key={trade.id}>
                <tr
                  data-trade-id={trade.id}
                  onClick={() => setSelectedTradeId(isSelected ? null : trade.id)}
                  className={clsx(
                    'border-b border-gray-100 dark:border-gray-800 cursor-pointer transition-colors',
                    isSelected
                      ? 'bg-primary-50/80 dark:bg-primary-950/30'
                      : idx % 2 === 0
                      ? 'bg-gray-50/30 dark:bg-gray-800/10 hover:bg-gray-50/70 dark:hover:bg-gray-800/40'
                      : 'hover:bg-gray-50/70 dark:hover:bg-gray-800/40',
                  )}
                >
                  <td className={clsx('pl-2 py-2 sticky left-0 z-10', stickyBg)}>
                    <ChevronRight
                      className={clsx(
                        'w-3.5 h-3.5 text-gray-400 transition-transform',
                        isSelected && 'rotate-90',
                      )}
                    />
                  </td>
                  <td className={clsx(
                    'py-2 px-3 text-sm font-medium text-gray-900 dark:text-white',
                    'sticky left-8 z-10 border-r border-gray-100 dark:border-gray-800',
                    stickyBg,
                  )}>
                    <span className="inline-flex items-center gap-1.5 flex-wrap">
                      <span>{trade.asset?.symbol || 'Unknown'}</span>
                      {pairInfoByAsset.get(trade.asset_id) && (
                        <PairBadge info={pairInfoByAsset.get(trade.asset_id)!} />
                      )}
                      {/* Correction chain: if this row was later corrected,
                          show "→ corrected"; if this row IS a correction,
                          show "corrects ←". Both badges scroll the peer
                          row into view on click. */}
                      {correctionLinks.forward.get(trade.id) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            const peer = correctionLinks.forward.get(trade.id)
                            if (peer) setSelectedTradeId(peer.id)
                          }}
                          className="inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400 hover:bg-amber-200 dark:hover:bg-amber-900/50"
                          title="This trade was corrected by a later trade"
                        >
                          → corrected
                        </button>
                      )}
                      {correctionLinks.backward.get(trade.id) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            const peer = correctionLinks.backward.get(trade.id)
                            if (peer) setSelectedTradeId(peer.id)
                          }}
                          className="inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-400 hover:bg-indigo-200 dark:hover:bg-indigo-900/50"
                          title={`Corrects earlier trade (${correctionLinks.backward.get(trade.id)?.symbol})`}
                        >
                          corrects ←
                        </button>
                      )}
                      {/* Staleness flag — set by the sweeper when a pending
                          trade crosses the portfolio inactivity window. */}
                      {(trade as any).staleness_flagged_at && trade.reconciliation_status === 'pending' && (
                        <span
                          className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400"
                          title={`Flagged stale ${formatDistanceToNow(new Date((trade as any).staleness_flagged_at), { addSuffix: true })} — exceeded portfolio inactivity window`}
                        >
                          stale
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="py-2 px-3">
                    <span className={clsx(
                      'inline-block px-1.5 py-0.5 text-[10px] font-semibold uppercase rounded',
                      ACTION_COLORS[trade.action] || 'bg-gray-100 text-gray-600 dark:text-gray-400 dark:bg-gray-800'
                    )}>
                      {trade.action}
                    </span>
                  </td>
                  <td className="py-2 px-3 text-sm font-mono text-right text-gray-600 dark:text-gray-300">
                    <div className="flex flex-col items-end leading-tight">
                      <span>{fmtTargetWeight(trade.target_weight)}</span>
                      {(() => {
                        // Show the raw sizing_input as a muted secondary
                        // line only when the PM's framework wasn't a plain
                        // weight-target (i.e. when it carries information
                        // not captured by the target_weight figure alone).
                        //
                        //   #500       shares-based → show "#500"
                        //   @t0.5      active target → show "@t0.5"
                        //   +0.5 / -1  weight delta → show "+0.5%"
                        //   2.5        plain weight target → hide (redundant)
                        const raw = (trade.sizing_input || '').trim()
                        if (!raw) return null
                        const isShares = raw.startsWith('#')
                        const isActive = raw.startsWith('@')
                        const isDelta = raw.startsWith('+') || raw.startsWith('-')
                        if (!isShares && !isActive && !isDelta) return null
                        return (
                          <span className="text-[10px] text-gray-400 dark:text-gray-500 font-mono">
                            {raw}
                          </span>
                        )
                      })()}
                    </div>
                  </td>
                  {/* Δ Wt — directional color. */}
                  <td className="py-2 px-3 text-sm font-mono text-right">
                    <span className={clsx('font-semibold', directionalToneClass(trade.delta_weight))}>
                      {fmtDeltaWeight(trade.delta_weight)}
                    </span>
                  </td>
                  {/* Δ Shrs — directional color. */}
                  <td className="py-2 px-3 text-sm font-mono text-right">
                    <span className={directionalToneClass(trade.delta_shares)}>
                      {fmtDeltaShares(trade.delta_shares)}
                    </span>
                  </td>
                  {/* Notional — signed by action. Sells/trims render
                      with a leading minus so reductions are visually
                      distinct from adds. Source magnitude comes from
                      accepted_trades.notional_value which is unsigned. */}
                  <td
                    className={clsx(
                      'py-2 px-3 text-sm font-mono text-right whitespace-nowrap tabular-nums',
                      trade.action === 'sell' || trade.action === 'trim'
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-gray-600 dark:text-gray-300',
                    )}
                    title={fmtSignedNotionalFull(signedNotional(trade.notional_value, trade.action))}
                  >
                    {fmtSignedNotional(signedNotional(trade.notional_value, trade.action))}
                  </td>
                  <td className="py-2 px-3">
                    {/* State pill — single source of truth derived from
                        (execution_status, reconciliation_status, stale flag)
                        by tradeLifecyclePhase(). Replaces the old
                        Exec Status + Recon columns. For needs_review rows
                        a secondary severity badge distinguishes a fill
                        mismatch from missing/stale fills. The raw
                        reconciliation detail lives in the tooltip so PMs
                        can eyeball the diff without opening a panel. */}
                    {(() => {
                      const result = phaseByTradeId.get(trade.id) || { phase: 'queued' as const }
                      const meta = PHASE_META[result.phase]
                      const detail = trade.reconciliation_detail
                      // null on phases that claim no execution, so a queued
                      // row does not grow evidence wording about a fill
                      // nobody has asserted yet.
                      const evidenceState = evidenceStateFor({
                        phase: result.phase,
                        proof: executionProofs.get(trade.id),
                        unavailable: proofsUnavailable,
                      })
                      const reconTooltip = detail
                        ? [
                            detail.expected_shares != null && `Expected: ${detail.expected_shares.toLocaleString()}`,
                            detail.actual_shares != null && `Actual: ${detail.actual_shares.toLocaleString()}`,
                            detail.delta_shares != null && `Δ: ${detail.delta_shares > 0 ? '+' : ''}${detail.delta_shares.toLocaleString()} sh`,
                            detail.deviation_pct != null && `${(detail.deviation_pct * 100).toFixed(1)}% off`,
                            /*
                             * The pill above is derived from the trade's own
                             * status columns, which an advisory comparison
                             * deliberately does not write. Without this line
                             * the numbers would sit under a pill that looks
                             * like a verdict on them, and a PM would read
                             * "Settled · Expected 9,890 · Actual 7,780" as a
                             * reconciled trade. The note is the whole reason
                             * the comparison was recorded.
                             */
                            detail.advisory && detail.advisory_note,
                          ].filter(Boolean).join(' · ')
                        : undefined
                      return (
                        <div className="flex flex-col items-start gap-0.5">
                          <span
                            className={clsx(
                              'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold',
                              meta.pillClass,
                            )}
                            title={reconTooltip}
                          >
                            <span className={clsx('w-1.5 h-1.5 rounded-full', meta.dotClass)} />
                            {meta.label}
                          </span>
                          {result.phase === 'needs_review' && result.severity && (
                            <span
                              className={clsx(
                                'inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wider',
                                SEVERITY_META[result.severity].pillClass,
                              )}
                            >
                              {SEVERITY_META[result.severity].label}
                            </span>
                          )}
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
                          {(result.phase === 'needs_review' || result.phase === 'awaiting_recon') &&
                            detail?.delta_shares != null && (
                              <span className="text-[10px] tabular-nums text-gray-500 dark:text-gray-400">
                                {(detail.delta_shares > 0 ? '+' : '')}
                                {detail.delta_shares.toLocaleString()} sh
                              </span>
                            )}
                        </div>
                      )
                    })()}
                  </td>
                  <td className="py-2 px-3 text-xs text-gray-600 dark:text-gray-300">
                    {nextActionCopy(phaseByTradeId.get(trade.id) || { phase: 'queued' })}
                  </td>
                  {/* Source — trade origin (idea / manual / proposal etc.) */}
                  <td className="py-2 px-3">
                    <span className="inline-flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
                      <SourceIcon className="w-3 h-3" />
                      {SOURCE_LABELS[trade.source]}
                    </span>
                  </td>
                  {/* Batch — parent grouping. Clicking jumps to the
                      Batches view with this batch selected so the PM sees
                      the batch's full context (rationale, grouped trades,
                      commit metadata). Falls back to search-filter when
                      no onOpenBatch handler is provided. */}
                  <td className="py-2 px-3">
                    {trade.batch_id && batchMap.get(trade.batch_id) ? (
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          const id = trade.batch_id!
                          if (onOpenBatch) onOpenBatch(id)
                          else setSearchQuery(batchMap.get(id)?.name || '')
                        }}
                        className={clsx(
                          'inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded w-fit cursor-pointer hover:ring-1 hover:ring-indigo-300 dark:hover:ring-indigo-600 transition-shadow',
                          BATCH_STATUS_STYLES[batchMap.get(trade.batch_id)!.status] || BATCH_STATUS_STYLES.active
                        )}
                        title={onOpenBatch ? 'Open batch detail' : 'Filter to this batch'}
                      >
                        <Layers className="w-2.5 h-2.5" />
                        {batchMap.get(trade.batch_id)!.name || 'Batch'}
                      </button>
                    ) : (
                      <span className="text-[10px] text-gray-300 dark:text-gray-600">—</span>
                    )}
                  </td>
                  <td
                    className="py-2 px-3 text-right"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-end gap-1">
                      {/* Trader workflow: advance execution_status. Only
                          shown on non-paper portfolios for users with
                          permission, and only while the trade is still
                          in a phase where the dropdown has meaning
                          (cancelled / settled rows don't get one). Paper
                          portfolios auto-complete on accept so the
                          dropdown is irrelevant there. */}
                      {holdingsSource !== 'paper' && canUpdateExecution && (() => {
                        const phase = phaseByTradeId.get(trade.id)?.phase
                        if (phase === 'settled' || phase === 'cancelled') return null
                        return (
                          <ExecutionStatusDropdown
                            status={trade.execution_status}
                            onChange={(status) => onUpdateExecutionStatus(trade.id, status, null, getContext())}
                            /*
                             * The same rule the service enforces, read here so
                             * the control cannot offer a press that the write
                             * boundary will refuse. `assessExecutionTransition`
                             * is the single authority; this is not a second
                             * copy of the predicate, it is the same function.
                             *
                             * `cancelled` is deliberately absent from this map:
                             * it is always allowed, and it is the only way out
                             * of a trade that can neither start nor finish.
                             */
                            blocked={{
                              in_progress: blockedReason(trade, 'in_progress'),
                              complete: blockedReason(trade, 'complete'),
                            }}
                          />
                        )
                      })()}
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          setSelectedTradeId(isSelected ? null : trade.id)
                        }}
                        className="p-1 rounded hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                        title="Reason & comments"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                      </button>
                      {canRevert && trade.execution_status === 'not_started' && (
                        <button
                          onClick={() => {
                            if (onRevert && window.confirm('Revert this trade? It will be removed from the Trade Book.')) {
                              onRevert(trade.id, 'Reverted by PM', getContext())
                            }
                          }}
                          className="p-1 rounded hover:bg-red-100 dark:hover:bg-red-900/20 text-gray-400 hover:text-red-600"
                          title="Revert"
                        >
                          <Undo2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {/* Correction flow. Only makes sense once execution has
                          started or finished — pre-execution, the PM should
                          edit sizing in place. Also hidden if this row is
                          already a correction or has already been corrected
                          (no chains of chains for now). */}
                      {onCreateCorrection
                        && canRevert
                        && trade.execution_status !== 'not_started'
                        && !correctionLinks.forward.get(trade.id)
                        && !correctionLinks.backward.get(trade.id) && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation()
                            setCorrectionTradeId(trade.id)
                          }}
                          className="p-1 rounded hover:bg-amber-100 dark:hover:bg-amber-900/20 text-gray-400 hover:text-amber-600"
                          title="Create correction trade"
                        >
                          <Wrench className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>

              </React.Fragment>
            )
          })}
        </tbody>
      </table>
      </div>
      )}

      {/* Footer */}
      <div className="flex items-center justify-between gap-3 px-3 sm:px-4 py-2 border-t border-gray-200 dark:border-gray-700 text-xs text-gray-500 dark:text-gray-400 shrink-0">
        <span className="shrink-0">{trades.length} trade{trades.length !== 1 ? 's' : ''}</span>
        <span className="truncate">${Math.abs(totalNotional).toLocaleString()} total notional</span>
      </div>
      </div>

      {/* Right-side detail pane — reason + comments. Opens when a row
          is clicked or the comment icon is pressed. Fixed-width column
          next to the table so the main list stays visible while the
          user reads context. Close via the × button or by re-clicking
          the same row. */}
      {selectedTrade && (
        <TradeDetailPane
          trade={selectedTrade}
          batchDescription={selectedTrade.batch_id ? batchMap.get(selectedTrade.batch_id)?.description : null}
          batchName={selectedTrade.batch_id ? batchMap.get(selectedTrade.batch_id)?.name : null}
          onClose={() => setSelectedTradeId(null)}
          onAddComment={onAddComment}
        />
      )}

      {/* Correction modal — proper form replacing the old twin
          window.prompt() dialogs. Shows the original trade's context so
          the PM knows what they're correcting. */}
      <CreateCorrectionModal
        isOpen={!!correctionTradeId}
        trade={correctionTradeId ? trades.find(t => t.id === correctionTradeId) || null : null}
        onClose={() => setCorrectionTradeId(null)}
        onSubmit={(sizingInput, note) => {
          if (!correctionTradeId || !onCreateCorrection) return
          onCreateCorrection(
            correctionTradeId,
            sizingInput,
            note || 'PM correction',
            getContext(),
          )
          setCorrectionTradeId(null)
        }}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Right-side detail pane
// ---------------------------------------------------------------------------

/**
 * Fixed-width column that opens on the right when the PM selects a
 * trade row. Shows the reason (acceptance_note) and the comment
 * thread together — the two things a PM reads when they want to
 * remember or discuss a specific commit. Replaces the old inline
 * expand-row pattern which crowded the table and pushed other trades
 * out of view.
 */
/**
 * What this trade actually was, in one block.
 *
 * Deliberately not every column: the source, the next action and the
 * correction chain stay where they are. This is the set a reader needs to
 * recognise the trade they tapped and to judge the rationale underneath it —
 * how big, what it did to the weight, how many shares, and where it stands.
 *
 * Symbol and action are absent on purpose. The pane header names both
 * immediately above; repeating them here would put the same fact on screen
 * twice and read it twice to a screen reader.
 */
function TradeSummary({
  trade,
  batchName,
}: {
  trade: AcceptedTradeWithJoins
  batchName?: string | null
}) {
  const signed = signedNotional(trade.notional_value, trade.action)
  const company = trade.asset?.company_name

  return (
    <dl data-slot="trade-summary" className="mb-3 space-y-2 border-b border-gray-100 pb-3 dark:border-gray-800">
      {company && (
        <div className="text-[12px] text-gray-500 dark:text-gray-400">{company}</div>
      )}

      {/* Notional leads: it is the first thing asked of a committed trade. */}
      <div className="flex items-baseline justify-between gap-3">
        <dt className="text-[11px] uppercase tracking-wide text-gray-400">Notional</dt>
        <dd
          className={clsx('text-[15px] font-semibold tabular-nums', directionalToneClass(signed))}
          title={fmtSignedNotionalFull(signed)}
        >
          {fmtSignedNotional(signed)}
        </dd>
      </div>

      <div className="grid grid-cols-3 gap-x-3">
        <div>
          <dt className="text-[10px] uppercase tracking-wide text-gray-400">Tgt Wt</dt>
          <dd className="text-[13px] font-medium tabular-nums text-gray-800 dark:text-gray-200">
            {fmtTargetWeight(trade.target_weight)}
          </dd>
        </div>
        <div>
          <dt className="text-[10px] uppercase tracking-wide text-gray-400">Δ Wt</dt>
          <dd className={clsx('text-[13px] font-medium tabular-nums', directionalToneClass(trade.delta_weight))}>
            {fmtDeltaWeight(trade.delta_weight)}
          </dd>
        </div>
        <div>
          <dt className="text-[10px] uppercase tracking-wide text-gray-400">Δ Shrs</dt>
          <dd className={clsx('text-[13px] font-medium tabular-nums', directionalToneClass(trade.delta_shares))}>
            {fmtDeltaShares(trade.delta_shares)}
          </dd>
        </div>
      </div>

      {/* Provenance, only where the trade actually carries it. */}
      {(batchName || trade.created_at) && (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px] text-gray-500 dark:text-gray-400">
          {batchName && <span className="truncate">{batchName}</span>}
          {batchName && trade.created_at && <span className="text-gray-300">·</span>}
          {trade.created_at && <span>{format(new Date(trade.created_at), 'MMM d, yyyy')}</span>}
          {trade.source && <><span className="text-gray-300">·</span><span className="capitalize">{trade.source}</span></>}
        </div>
      )}
    </dl>
  )
}

function TradeDetailPane({
  trade,
  batchDescription,
  batchName,
  onClose,
  onAddComment,
}: {
  trade: AcceptedTradeWithJoins
  batchDescription?: string | null
  batchName?: string | null
  onClose: () => void
  onAddComment?: (tradeId: string, content: string) => void
}) {
  return (
    /* A fixed 384px column cannot sit beside a 390px screen — it pushed the
       table off the right edge. On a phone it is a full-screen layer over the
       list instead; the close button was already there. */
    <aside className="max-sm:fixed max-sm:inset-0 max-sm:z-[80] max-sm:pt-safe max-sm:pb-safe sm:w-96 flex-shrink-0 border-l border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 flex flex-col min-h-0 overscroll-none">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-gray-200 dark:border-gray-700">
        <div className="min-w-0">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
            Trade detail
          </div>
          <div className="flex items-center gap-2 mt-0.5">
            <span className="text-sm font-semibold text-gray-900 dark:text-white truncate">
              {trade.asset?.symbol || 'Unknown'}
            </span>
            <span
              className={clsx(
                'inline-block px-1.5 py-0.5 text-[10px] font-semibold uppercase rounded',
                ACTION_COLORS[trade.action] || 'bg-gray-100 text-gray-600 dark:text-gray-400 dark:bg-gray-800',
              )}
            >
              {trade.action}
            </span>
          </div>
        </div>
        <button
          onClick={onClose}
          className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-400 hover:text-gray-600 flex-shrink-0 dark:hover:text-gray-300"
          title="Close"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Body — the trade, then why it was made.

          This pane used to open straight onto "Trade-specific notes": the
          header named the symbol and the action, and every number stayed
          behind in the row. On a phone the row is no longer on screen when
          the pane is open, so the reader was being asked to judge a
          rationale with no idea of the trade's size, its weight change or
          its state. The summary comes first for that reason, and it does not
          repeat the symbol or the action, which the header directly above
          already carries. */}
      <div className="flex-1 overflow-auto px-4 py-3">
        <TradeSummary trade={trade} batchName={batchName} />
        <TradeRationaleLog
          tradeId={trade.id}
          acceptanceNote={trade.acceptance_note}
          batchDescription={batchDescription ?? null}
          {...historicalCaseProps(trade)}
          onAddComment={onAddComment}
        />
      </div>
    </aside>
  )
}

// Need React import for JSX fragments
import React from 'react'
