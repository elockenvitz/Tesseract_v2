import { supabase } from '../supabase'

/**
 * The client half of the transactional execution boundary.
 *
 * This module is deliberately thin. It does NOT size a trade, value a book,
 * resolve a price or decide a funding treatment — `execute_decision_trade`
 * does all of that server-side, from the decision record, under one
 * transaction and one set of row locks.
 *
 * What the client contributes is a PREVIEW, and the preview's only privilege
 * is the right to be checked. The figures the PM actually looked at are sent
 * along as `expectedPrice` and `expectedDeltaShares`, and the server refuses
 * the commit if its own computation disagrees. That is the inversion that
 * matters: the browser used to decide the share count and the database wrote
 * whatever it was handed. Now the database decides and the browser's number
 * is evidence about what was on screen.
 *
 * It also carries `bookDigest` — an opaque string obtained from
 * `portfolio_book_digest` when the preview was built. If any position in the
 * book moved in between, including one unrelated to the security being
 * traded, the digest will not match and the commit is refused. An unrelated
 * position changing NAV changes the target share count, so a preview built
 * against the old book is stale even though the traded line is untouched.
 */

export interface ExecuteDecisionTradeParams {
  decisionRequestId: string
  /** The price the PM saw. The server refuses if its own price differs. */
  expectedPrice?: number | null
  /** The share delta the PM saw. The server refuses if its own differs. */
  expectedDeltaShares?: number | null
  /** From `fetchBookDigest`, taken when the preview was built. */
  bookDigest?: string | null
  /** Whether the PM changed the analyst's sizing. Audit trail, not control. */
  modified?: boolean
  /** Correction trades only. */
  correctsAcceptedTradeId?: string | null
  priceOverride?: number | null
  priceOverrideReason?: string | null
}

export interface ExecutedTradeResult {
  accepted_trade_id: string
  action: 'buy' | 'sell' | 'add' | 'trim'
  current_shares: number
  target_shares: number
  delta_shares: number
  price: number
  price_basis: string
  price_as_of: string | null
  notional: number
  current_weight: number
  target_weight: number
  weight_after: number
  nav_before: number
  nav_after: number
  funding: 'cash_funded' | 'unfunded_model'
  decision_status: 'accepted' | 'accepted_with_modification'
  book_digest: string
}

/**
 * Thrown when the server refused the commit. The message is the server's own
 * sentence, which is written to be shown to a PM: it names what disagreed and
 * what to do about it, rather than reporting a constraint name.
 */
export class ExecutionRefusedError extends Error {
  readonly code: string | undefined
  constructor(message: string, code?: string) {
    super(message)
    this.name = 'ExecutionRefusedError'
    this.code = code
  }
}

/**
 * Read the digest of the book a preview is being computed against.
 *
 * Call this at PREVIEW time and hold the result until commit. Calling it at
 * commit time would defeat the purpose — it would always agree with itself.
 *
 * Returns null when the caller is outside the portfolio's organization, which
 * the commit then treats as "no digest supplied" rather than as a match.
 */
export async function fetchBookDigest(portfolioId: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('portfolio_book_digest', {
    p_portfolio_id: portfolioId,
  })
  if (error) return null
  return (data as string | null) ?? null
}

/**
 * Commit a trade against a recommendation.
 *
 * Every consequential write — the accepted trade, the holdings row, the cash
 * line, the execution event with its price provenance, the decision status
 * and the proposal lifecycle — happens inside this single call and commits
 * together or not at all. There is no partially-executed state for a caller
 * to observe or for a retry to have to clean up.
 */
export async function executeDecisionTrade(
  params: ExecuteDecisionTradeParams,
): Promise<ExecutedTradeResult> {
  const { data, error } = await supabase.rpc('execute_decision_trade', {
    p_decision_request_id: params.decisionRequestId,
    p_expected_price: params.expectedPrice ?? null,
    p_expected_delta_shares: params.expectedDeltaShares ?? null,
    p_book_digest: params.bookDigest ?? null,
    p_price_override: params.priceOverride ?? null,
    p_price_override_reason: params.priceOverrideReason ?? null,
    p_corrects_accepted_trade_id: params.correctsAcceptedTradeId ?? null,
    p_decision_status: params.modified ? 'accepted_with_modification' : 'accepted',
  })

  if (error) {
    /*
     * The server's refusals are written as sentences for a PM. Surface them
     * verbatim rather than wrapping them in a generic failure message — the
     * whole point of computing the refusal server-side is that it can say
     * precisely which figure disagreed.
     *
     * The one exception is the duplicate-execution index, which surfaces as
     * a raw Postgres constraint violation. Production has already shown what
     * an unexplained "duplicate key value violates unique constraint" does to
     * a PM mid-approval, so it is translated here.
     */
    if (
      error.message?.includes('idx_accepted_trades_one_execution_per_decision')
      || error.code === '23505'
    ) {
      throw new ExecutionRefusedError(
        'This recommendation has already been executed. A trade already exists '
        + 'against it, so approving again would book the position twice. If the '
        + 'original trade was wrong, record a correction against it rather than '
        + 'executing this recommendation a second time.',
        error.code,
      )
    }
    throw new ExecutionRefusedError(error.message, error.code)
  }

  if (!data) {
    throw new ExecutionRefusedError(
      'The execution returned no result, so it cannot be confirmed that the '
      + 'trade was booked. Reload the portfolio before trying again.',
    )
  }

  return data as ExecutedTradeResult
}
