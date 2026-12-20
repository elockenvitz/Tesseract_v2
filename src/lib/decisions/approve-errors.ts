/**
 * Why an Approve & Execute could not proceed, in words a PM can act on.
 *
 * Both of these stop the operation BEFORE any write, which is the point.
 * Under the pilot contract "Approve & Execute" is a single promise — the
 * decision is recorded AND the book moves. When the second half cannot
 * happen, recording the first half alone would claim a commitment that
 * does not exist: a decision request marked accepted, pointing at no
 * trade, on an idea that could then conclude as `executed`.
 *
 * So the approval fails intact. The recommendation stays pending, the PM
 * is told exactly what blocked it, and they can act again once it is
 * resolved. Nothing to unwind, because nothing was written.
 */

/** Discriminator so callers can branch without string-matching messages. */
export const APPROVE_ERROR = 'ApproveExecuteError' as const

export type ApproveFailureKind =
  /** The approved sizing could not be converted into shares. */
  | 'unsizable'
  /** Another open trade already holds this portfolio+asset slot. */
  | 'open_trade_exists'
  /**
   * This recommendation has already been executed, for all time.
   *
   * Distinct from `open_trade_exists`, and the distinction matters to a PM.
   * That one says "finish the other trade on this name, then come back";
   * this one says "this decision is spent — do not approve it again". The
   * guard behind it is not scoped to active trades, so reverting the
   * original does not make the recommendation approvable a second time.
   */
  | 'already_executed'
  /**
   * The book moved, or the price did, after the preview was built. The
   * approval described a transaction the boundary would no longer produce.
   */
  | 'stale_preview'
  /** The funding treatment could not be established, so nothing was written. */
  | 'funding_unknown'
  /** The caller is not authorized to execute on this portfolio. */
  | 'not_authorized'

export class ApproveExecuteError extends Error {
  readonly name = APPROVE_ERROR
  constructor(
    readonly kind: ApproveFailureKind,
    message: string,
  ) {
    super(message)
  }
}

export const isApproveExecuteError = (e: unknown): e is ApproveExecuteError =>
  e instanceof Error && e.name === APPROVE_ERROR

/**
 * Postgres unique-violation on the one-open-trade-per-name index.
 *
 * `idx_accepted_trades_unique_open` enforces at most one active,
 * non-complete accepted trade per (portfolio_id, asset_id). It is a correct
 * invariant and stays — but a PM must never be shown
 * `duplicate key value violates unique constraint "..."`, which is what
 * production did.
 *
 * Matched on the index name rather than the bare code, so an unrelated
 * unique violation keeps its own error instead of being mislabelled as an
 * open-trade conflict.
 */
export const OPEN_TRADE_INDEX = 'idx_accepted_trades_unique_open'

export function isOpenTradeConflict(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null
  if (!e) return false
  const text = `${e.message ?? ''}`
  return e.code === '23505' && text.includes(OPEN_TRADE_INDEX)
}

export function openTradeConflictMessage(symbol: string | null, portfolioName: string | null): string {
  const name = symbol ?? 'This asset'
  const where = portfolioName ? ` in ${portfolioName}` : ''
  return (
    `${name} already has an open trade${where}. A name can carry only one trade `
    + 'that has not finished executing. Complete, cancel or revert the existing '
    + 'trade in the Trade Book, then approve this recommendation again.'
  )
}

/**
 * One execution per recommendation, for all time.
 *
 * `idx_accepted_trades_one_execution_per_decision` is UNIQUE on
 * `decision_request_id` and is deliberately NOT predicated on `is_active` or
 * `execution_status`: a revert must not free the slot and let a completed
 * recommendation book a second position.
 *
 * Matched on the index name rather than the bare code, for the same reason as
 * `isOpenTradeConflict` above — an unrelated unique violation must keep its
 * own error rather than being mislabelled.
 */
export const DUPLICATE_EXECUTION_INDEX = 'idx_accepted_trades_one_execution_per_decision'

export function isDuplicateExecutionConflict(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null
  if (!e) return false
  return e.code === '23505' && `${e.message ?? ''}`.includes(DUPLICATE_EXECUTION_INDEX)
}

export function duplicateExecutionMessage(symbol: string | null): string {
  const name = symbol ?? 'This recommendation'
  return (
    `${name} has already been executed against this recommendation. Approving `
    + 'again would book the position twice, so it is refused even if the '
    + 'original trade was later reverted. If the original was wrong, record a '
    + 'correction against it rather than approving this recommendation again.'
  )
}

/**
 * Classify a refusal that came back from `execute_decision_trade`.
 *
 * The boundary writes its refusals as sentences meant for a PM — they name
 * which figure disagreed and what to do — so the message is surfaced
 * verbatim. What this adds is the `kind`, so a caller can branch on the
 * category without matching on prose.
 */
export function classifyExecutionRefusal(error: unknown): ApproveFailureKind | null {
  const e = error as { code?: string; message?: string } | null
  if (!e) return null
  const text = `${e.message ?? ''}`
  if (isDuplicateExecutionConflict(e)) return 'already_executed'
  if (isOpenTradeConflict(e)) return 'open_trade_exists'
  if (/no cash line and no declared funding model|no overdraft is created/.test(text)) {
    return 'funding_unknown'
  }
  if (/changed after this preview|the preview showed|the preview priced this at/.test(text)) {
    return 'stale_preview'
  }
  if (/Not authorized|not in your organization|execute authority/.test(text)) {
    return 'not_authorized'
  }
  return null
}
