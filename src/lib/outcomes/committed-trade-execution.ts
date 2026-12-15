/**
 * What counts as evidence that an approved decision was carried out.
 *
 * ── Why this is its own module ──────────────────────────────────────────────
 *
 * Outcomes opened on a red CRITICAL banner reading "Trade matching problem:
 * approved decisions have no matched trades. 9 decisions unmatched after 30+
 * days." Every one of those decisions had a committed trade sitting at
 * `execution_status = 'complete'` with an `execution_completed_at`. The
 * banner was false, and it was false because the only execution evidence the
 * accountability matcher read was `portfolio_trade_events` -- a table that
 * records changes observed in the BOOK, and that held zero rows for the
 * organization in question.
 *
 * The rules below were inline in a `useMemo` inside a ~1,700-line hook, where
 * nothing could test them. They are pure, so they live here and are tested.
 *
 * ── The five states this must not collapse ──────────────────────────────────
 *
 *   recommended  an analyst submitted a case (trade_proposal_versions)
 *   decided      a PM accepted or rejected it (decision_requests)
 *   committed    a trade was written against that decision (accepted_trades)
 *   executed     that commitment was carried out (execution_status complete)
 *   reviewed     someone assessed how it turned out (decision_reviews)
 *
 * A committed trade is NOT an executed trade. The existence of an
 * `accepted_trades` row -- even one carrying a `decision_request_id` -- says
 * only that the firm committed to act. `isCommittedExecution` is the line
 * between the third state and the fourth, and it requires the trade to say so
 * itself and to be dated.
 */

/** A committed trade, reduced to what execution accountability needs. */
export interface CommittedTradeLink {
  id: string
  /** `accepted_trades.trade_queue_item_id` -- set by the Trade Lab path. */
  trade_queue_item_id?: string | null
  /** `decision_requests.trade_queue_item_id` -- set by the approval path. */
  decision_request_trade_queue_item_id?: string | null
  execution_status?: string | null
  execution_completed_at?: string | null
}

/**
 * The decision a committed trade answers, whichever way it was linked.
 *
 * Two writing paths set two different columns. Trade Lab stamps
 * `trade_queue_item_id` directly; the decision-approval path stamps
 * `decision_request_id` and leaves the direct column null, so the decision is
 * reachable only through `decision_requests.trade_queue_item_id`. Production
 * happens to have both set on every row, which is exactly why reading only the
 * direct column survived there and failed everywhere else.
 *
 * Returns null when neither link is present -- a trade committed against no
 * decision at all, which is a discretionary trade and not this function's
 * business.
 */
export function resolveCommittedTradeDecisionId(
  trade: CommittedTradeLink,
): string | null {
  return trade.trade_queue_item_id
    || trade.decision_request_trade_queue_item_id
    || null
}

/**
 * Whether a committed trade reports its own execution as done.
 *
 * Both conditions are load-bearing:
 *
 * - `execution_status === 'complete'`. Any other value -- 'pending',
 *   'in_progress', null -- is a commitment awaiting execution. Treating the
 *   row's existence as execution is the mistake this guards against.
 * - a non-empty `execution_completed_at`. An undated completion cannot be
 *   placed in time, so it cannot carry a lag, cannot be compared with an
 *   approval date, and cannot be shown on a timeline. A claim that something
 *   happened but not when is not evidence a review can use.
 */
export function isCommittedExecution(trade: CommittedTradeLink | null | undefined): boolean {
  if (!trade) return false
  if (trade.execution_status !== 'complete') return false
  return typeof trade.execution_completed_at === 'string'
    && trade.execution_completed_at.length > 0
}

/** The inputs the status rule reads. Nothing else influences it. */
export interface ExecutionStatusInput {
  /** How many executions were matched, from any evidence source. */
  matchedCount: number
  /**
   * Whether at least one match is strong evidence -- a trade event naming this
   * decision, or the committed trade reporting completion. A fuzzy position
   * match alone is not.
   */
  hasStrongMatch: boolean
  /** Whether a trade was committed against this decision at all. */
  hasCommittedTrade: boolean
  /** Age of the decision in days, or null where it cannot be dated. */
  daysSinceDecision: number | null
  /** Days after approval with no execution before a decision reads unmatched. */
  unmatchedThresholdDays: number
}

export type DerivedExecutionStatus =
  | 'executed'
  | 'possible_match'
  | 'pending'
  | 'unmatched'

/**
 * The execution status of an approved decision.
 *
 * The ordering is the whole rule:
 *
 *   1. Matched by strong evidence  -> executed
 *   2. Matched by inference only   -> possible_match
 *   3. Committed, not yet executed -> pending, AT ANY AGE
 *   4. Nothing committed, past the window -> unmatched
 *   5. Nothing committed, inside the window -> pending
 *
 * Step 3 is the correction. `unmatched` is a claim that the firm approved
 * something and no trace of anything being done exists; a trade that was
 * committed and is waiting is a different situation, and an old one is not a
 * worse version of the first. Ageing a commitment into "no matched trades" is
 * what produced the false banner.
 */
export function deriveExecutionStatus(input: ExecutionStatusInput): DerivedExecutionStatus {
  if (input.matchedCount > 0) {
    return input.hasStrongMatch ? 'executed' : 'possible_match'
  }
  if (input.hasCommittedTrade) return 'pending'
  if (
    input.daysSinceDecision !== null
    && input.daysSinceDecision > input.unmatchedThresholdDays
  ) {
    return 'unmatched'
  }
  return 'pending'
}
