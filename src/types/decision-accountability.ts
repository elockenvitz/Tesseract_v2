/**
 * Decision Outcomes Types
 *
 * Data contracts for the Decision Outcomes page.
 * Tracks the full lifecycle: Decision → Execution → Result / Impact.
 *
 * Decisions come from trade_queue_items at terminal stages.
 * Executions come from portfolio_trade_events.
 * Decision-time prices from decision_price_snapshots.
 * Results derived from snapshot/execution/current prices.
 *
 * METRIC HONESTY:
 * - decision_price: from decision_price_snapshots (DB-cached at approval time)
 * - execution_price: derived from trade event market_value / quantity (proxy)
 * - current_price: from assets table (DB-cached, may lag real-time)
 * - move_since_decision_pct: directionalized, from snapshot (proxy)
 * - move_since_execution_pct: directionalized, from proxy exec price (proxy)
 * - delay_cost_pct: directionalized, snapshot vs proxy exec price (proxy)
 *
 * SIZE-AWARE IMPACT:
 * - trade_notional: absolute change in position value from the trade event.
 *   Primary: |market_value_after - market_value_before|. Fallback: |quantity_delta * execution_price|.
 *   This is the best available measure of how large the trade was in dollar terms.
 * - weight_impact: weight_delta from trade event (portfolio weight change in %).
 *   Direct from DB where available. Null if not populated.
 * - impact_proxy: trade_notional * directionalized_move_pct / 100.
 *   Approximates the dollar-equivalent directional P&L of the decision.
 *   This is a PROXY, not exact P&L. It ignores fees, partial fills, and timing.
 * - weighted_delay_cost: trade_notional * delay_cost_pct / 100.
 *   Approximates dollar cost of execution delay.
 *
 * These are directional proxies, NOT exact P&L attribution.
 * Exact portfolio-level alpha requires position sizing + benchmark data.
 */

// ============================================================
// Direction / Stage / Result
// ============================================================

export type DecisionDirection = 'buy' | 'sell' | 'long' | 'short' | 'pair' | 'add' | 'trim' | 'unknown'

/**
 * A PM's terminal answer on a decision request.
 *
 * `deferred` is a real answer and must be its own member. It used to be
 * absent, so `useDecisionAccountability` coerced it: `d.status === 'deferred'
 * ? 'rejected'`. A PM who deferred META was shown, in the Outcomes log of
 * record, as having REJECTED it. Those are different decisions with different
 * accountability: a rejection closes the idea, a deferral keeps it alive and
 * says "not yet".
 */
export type DecisionStage = 'approved' | 'rejected' | 'deferred' | 'cancelled'

/**
 * Whether the market move since execution validated the decision direction.
 * - positive: price moved in the direction the decision intended
 * - negative: price moved against the decision direction
 * - neutral:  negligible move or insufficient data
 */
export type ResultDirection = 'positive' | 'negative' | 'neutral'

// ============================================================
// Execution Match Status
// ============================================================

/**
 * How a decision relates to actual portfolio actions:
 *
 * - executed:       Execution is evidenced, either by a trade event (explicit
 *                   link) or by the committed trade reporting completion.
 * - pending:        Approved, and no execution is evidenced yet. Also where a
 *                   trade IS committed but its execution has not completed --
 *                   see `committed_execution_status`. A commitment awaiting
 *                   execution is not an accountability failure, however old.
 * - possible_match: Fuzzy match found but low confidence — needs review
 * - unmatched:      Approved, past the expected window, with NO execution
 *                   evidence and NO committed trade. Nothing was done.
 * - not_applicable: Decision was rejected or cancelled — execution not expected
 */
export type ExecutionMatchStatus =
  | 'executed'
  | 'pending'
  | 'possible_match'
  | 'unmatched'
  | 'not_applicable'

// ============================================================
// Matched Execution (from portfolio_trade_events)
// ============================================================

export interface MatchedExecution {
  event_id: string
  event_date: string
  action_type: string
  source_type: string
  quantity_delta: number | null
  weight_delta: number | null
  asset_symbol?: string
  portfolio_name?: string
  /**
   * How the match was found.
   *
   * - explicit_link:   a `portfolio_trade_events` row names this decision.
   * - fuzzy_match:     a position change in the same portfolio and name, in
   *                    the right direction and window, with nothing naming it.
   * - committed_trade: the committed trade itself reports completed execution
   *                    (`accepted_trades.execution_status = 'complete'` with an
   *                    `execution_completed_at`). This is the product's own
   *                    record of the execution, not a position diff, so it is
   *                    at least as strong as an explicit link -- but it says
   *                    nothing about the BOOK, which is what a trade event
   *                    measures. A `committed_trade` match therefore carries
   *                    no before/after position values and no execution price.
   */
  match_method: 'explicit_link' | 'fuzzy_match' | 'committed_trade'
  /** Rationale status on the trade event, if any */
  rationale_status?: string | null
  /** Has structured rationale been captured? */
  has_rationale: boolean
  /** First line of execution rationale (reason_for_action) if captured */
  execution_rationale_summary: string | null
  /** Days between decision approval and execution */
  lag_days: number | null
  /** Position value before execution (from trade event) */
  market_value_before: number | null
  /** Position value after execution (from trade event) */
  market_value_after: number | null
  /** Shares before execution */
  quantity_before: number | null
  /** Shares after execution */
  quantity_after: number | null
  /** Derived: approximate price per share at execution time */
  execution_price: number | null
  /** Portfolio weight before (from trade event, may be null) */
  weight_before: number | null
  /** Portfolio weight after (from trade event, may be null) */
  weight_after: number | null
}

// ============================================================
// Size basis — how the trade notional was determined
// ============================================================

export type SizeBasis = 'market_value_delta' | 'qty_times_price' | 'weight_only' | null

// ============================================================
// Accountability Row — the primary data object for the page
// ============================================================

export type RowSource = 'decision' | 'discretionary'
export type DecisionCategory = 'acted' | 'passed'

export interface AccountabilityRow {
  /** trade_queue_item ID (or trade event ID for discretionary, or decision_request ID for passed) */
  decision_id: string
  created_at: string
  approved_at: string | null

  /** Where this row originated */
  source: RowSource

  /** Whether this was acted on or explicitly passed */
  category: DecisionCategory

  /** Decision info */
  direction: DecisionDirection
  stage: DecisionStage
  /**
   * The recommendation's rationale AS SUBMITTED, not the idea's current
   * text. Null when none was captured — see `recommendation_captured`, which
   * separates "the analyst gave no reason" from "we never recorded one".
   */
  rationale_text: string | null
  /** True only when a frozen recommendation version backs this row. */
  recommendation_captured?: boolean
  /** When the recommendation was submitted, if a version exists. */
  recommended_at?: string | null

  /** PM's note when rejecting/deferring (passed decisions) */
  decision_note: string | null

  /** Deferred until date (passed-deferred decisions) */
  deferred_until: string | null

  /**
   * The committed trade's own execution state, where one was committed.
   *
   * `accepted_trades` is the only committed trade in this product; its
   * `execution_status` is the product's own record of whether that commitment
   * was carried out. Null means no trade was committed against this decision
   * at all -- which is a different thing from one committed and not yet done,
   * and the surface must not merge the two. Decided, committed and executed
   * are three states, and only the third is an outcome.
   */
  committed_execution_status?: string | null

  /** Asset */
  asset_id: string | null
  asset_symbol: string | null
  asset_name: string | null

  /** Portfolio */
  portfolio_id: string | null
  portfolio_name: string | null

  /** People */
  owner_name: string | null
  approver_name: string | null

  /** Execution matching */
  execution_status: ExecutionMatchStatus
  matched_executions: MatchedExecution[]
  /**
   * A `decision_reviews` row exists for this decision.
   *
   * The authoritative answer to "has this been reviewed", attached by
   * `useDecisionAccountability`. Distinct from `rationale_status`, which is
   * about whether a REASON was captured in Trade Book -- capturing why a trade
   * was taken and reviewing how it turned out are different acts.
   */
  has_decision_review?: boolean
  /** First execution's lag in days (for summary metrics) */
  execution_lag_days: number | null

  /** Age of the decision in days */
  days_since_decision: number | null

  // ── Price snapshot fields ─────────────────────────────────

  decision_price: number | null
  decision_price_at: string | null
  has_decision_price: boolean

  // ── Result / Impact fields ──────────────────────────────────

  current_price: number | null
  /**
   * The date the current price is as of -- the cached close's own date.
   *
   * Null where the only price available was `assets.current_price`, which
   * carries no date anywhere in the schema (lib/outcomes/current-price). A
   * surface showing a move may say how current the comparison is; one that
   * cannot date it should not imply it is live.
   */
  current_price_as_of: string | null
  execution_price: number | null
  move_since_decision_pct: number | null
  move_since_execution_pct: number | null
  result_direction: ResultDirection | null
  delay_cost_pct: number | null

  // ── Size-aware impact fields (PROXY) ──────────────────────

  /**
   * Absolute dollar value of the trade. Primary: |mv_after - mv_before|.
   * Fallback: |qty_delta * execution_price|. Null if no sizing data.
   * This is the strongest available measure of trade magnitude.
   */
  trade_notional: number | null

  /**
   * How the trade_notional was determined.
   * 'market_value_delta' = from trade event market values (best quality)
   * 'qty_times_price' = derived from quantity_delta * execution_price (proxy)
   * 'weight_only' = only weight_delta available, no dollar sizing
   * null = no sizing data available
   */
  size_basis: SizeBasis

  /**
   * Portfolio weight change from the trade event (weight_delta).
   * Direct from DB. Null if not populated.
   */
  weight_impact: number | null

  /**
   * Dollar-equivalent directional impact proxy.
   * = trade_notional × (move_since_decision_pct or move_since_execution_pct) / 100
   * Positive = favorable impact. Negative = unfavorable.
   * PROXY — not exact P&L. Ignores fees, partial fills, benchmark.
   */
  impact_proxy: number | null

  /**
   * Dollar-equivalent delay cost proxy.
   * = trade_notional × delay_cost_pct / 100
   * Positive = delay cost money. Negative = delay saved money.
   * PROXY — not exact slippage.
   */
  weighted_delay_cost: number | null

  /**
   * Batches this decision was committed in, newest first — from its active
   * accepted trades. Empty for a decision never committed through a batch
   * (rejected, passed, ad hoc). Usually one; a decision executed more than
   * once has one per execution. Absent until the Outcomes payload carries
   * batch fields.
   */
  batches?: RowBatch[]
}

/** The batch a decision was committed in (`trade_batches`). */
export interface RowBatch {
  id: string
  /** Null when the batch was never named. */
  name: string | null
  /** When the batch was committed (`trade_batches.created_at`). */
  committedAt: string | null
}

// ============================================================
// Unmatched Execution — trade events with no linked decision
// ============================================================

export interface UnmatchedExecution {
  event_id: string
  event_date: string
  action_type: string
  source_type: string
  quantity_delta: number | null
  weight_delta: number | null
  asset_id: string
  asset_symbol: string | null
  asset_name: string | null
  portfolio_id: string
  portfolio_name: string | null
  status: string
  has_rationale: boolean
}

// ============================================================
// Summary Statistics
// ============================================================

export interface AccountabilitySummary {
  // ── Operational counts ──
  totalDecisions: number
  approvedCount: number
  rejectedCount: number
  cancelledCount: number
  executedCount: number
  pendingCount: number
  possibleMatchCount: number
  unmatchedCount: number
  avgLagDays: number | null
  unmatchedExecutionCount: number

  // ── Directional metrics (unweighted proxies) ──
  avgMoveSinceDecision: number | null
  /**
   * How many rows the "since decision" average is actually a mean OF.
   *
   * Reported because the figure is an unweighted mean over whichever rows
   * happen to carry a `submission_snapshot`, and the surface displayed it as
   * a green/red verdict with no sample beside it. A mean of three rows and a
   * mean of ninety are not the same claim.
   *
   * It also bounds how far one bad row can move the number, which matters
   * here specifically: `move_since_decision_pct` is measured against the
   * captured snapshot price, and that price inherits `baseline?.price || 100`
   * -- the literal 100 when the quote provider was down. LLY filled at a real
   * 1152.44 and its tile read roughly +1050%. One such row in a sample of
   * four is not a distortion, it is the whole number.
   */
  avgMoveSinceDecisionSampleSize: number
  avgMoveSinceExecution: number | null
  avgDelayCost: number | null
  positiveResultCount: number
  negativeResultCount: number
  executionRate: number | null
  snapshotCoverage: number

  // ── Size-aware impact metrics (weighted proxies) ──
  /** Sum of impact_proxy across all rows with data. Dollar-equivalent net impact. */
  netImpactProxy: number | null
  /** Sum of |weighted_delay_cost| — total dollar delay cost */
  totalWeightedDelayCost: number | null
  /** How many rows have trade_notional data */
  sizedDecisionCount: number
  /** Top positive impact row symbol (for quick reference) */
  topPositiveSymbol: string | null
  /** Top negative impact row symbol */
  topNegativeSymbol: string | null
  /** Executed decisions with no rationale at all */
  needsReviewCount: number
  /** Executed decisions with draft rationale (in progress) */
  reviewInProgressCount: number
  /** Executed decisions with complete or reviewed rationale */
  reviewCapturedCount: number
}

// ============================================================
// Filters
// ============================================================

export type ReviewFilter = 'all' | 'needs_review' | 'in_progress' | 'captured' | 'reviewed'

export interface AccountabilityFilters {
  dateRange: { start: string | null; end: string | null }
  portfolioIds: string[]
  ownerUserIds: string[]
  assetSearch: string
  showApproved: boolean
  showRejected: boolean
  showCancelled: boolean
  executionStatus: ExecutionMatchStatus[]
  resultFilter: 'all' | 'positive' | 'negative'
  directionFilter: DecisionDirection[]
  reviewFilter: ReviewFilter
}

export const DEFAULT_ACCOUNTABILITY_FILTERS: AccountabilityFilters = {
  dateRange: { start: null, end: null },
  portfolioIds: [],
  ownerUserIds: [],
  assetSearch: '',
  showApproved: true,
  showRejected: false,
  showCancelled: false,
  executionStatus: [],
  resultFilter: 'all',
  directionFilter: [],
  reviewFilter: 'all',
}
