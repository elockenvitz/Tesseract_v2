import { supabase } from '../supabase'
import { typedRpcClient } from '../supabase-typed'
import {
  ApproveExecuteError,
  classifyExecutionRefusal,
  duplicateExecutionMessage,
  isDuplicateExecutionConflict,
  isOpenTradeConflict,
  openTradeConflictMessage,
} from './approve-errors'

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

/**
 * The two functions this module calls, declared so their arguments are
 * actually checked.
 *
 * An RPC argument is matched by NAME server-side. A misspelled parameter does
 * not fail loudly -- PostgREST reports "function does not exist" without
 * saying which name was wrong, at runtime, mid-approval. Declaring the
 * contract turns that into a compile error.
 *
 * Note what `Args` does NOT contain and therefore cannot be sent:
 * portfolio_id, organization_id, asset_id, the share count, the price or the
 * NAV. The server derives every one of them from the decision record. The
 * numbers that ARE here -- p_expected_price, p_expected_delta_shares,
 * p_book_digest -- are the preview's claim about what the PM saw, which the
 * server checks and refuses on disagreement. They are evidence, not
 * instructions.
 */
interface ExecutionRpcs {
  execute_decision_trade: {
    Args: {
      p_decision_request_id: string
      p_expected_price: number | null
      p_expected_delta_shares: number | null
      p_book_digest: string | null
      p_price_override: number | null
      p_price_override_reason: string | null
      p_corrects_accepted_trade_id: string | null
      p_decision_status: 'accepted' | 'accepted_with_modification'
      p_decision_note: string | null
      p_acceptance_note: string | null
      p_sizing_spec: unknown
      p_approved_sizing_weight: number | null
      p_approved_sizing_shares: number | null
      p_approved_sizing_mode: string | null
      p_sizing_input: string | null
    }
    Returns: ExecutedTradeResult
  }
  portfolio_book_digest: {
    Args: { p_portfolio_id: string }
    Returns: string | null
  }
}

const rpc = typedRpcClient<ExecutionRpcs>(supabase)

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
  /** The PM's rationale, committed with the decision rather than after it. */
  decisionNote?: string | null
  /**
   * The rationale stored on the trade itself. Falls back through the PM's
   * note, the analyst's "why now", and the idea's thesis — the existing
   * behaviour, preserved, because 15 of 52 committed production trades have
   * no note and all three sources were already in hand when that happened.
   */
  acceptanceNote?: string | null
  /** How the preview derived its size. Provenance, not an instruction. */
  sizingSpec?: unknown
  /**
   * Display-only, for the conflict messages. Not sent to the server.
   * A PM told "SHOP already has an open trade in Growth" can act; one told
   * "asset 26003bd1 already has an open trade" cannot.
   */
  symbol?: string | null
  portfolioName?: string | null
  /**
   * The size the PM actually approved, which may differ from the analyst's.
   * The TARGET is an instruction a human gave; everything derived from it —
   * price, NAV, share count, direction, notional — is still computed by the
   * boundary.
   */
  approvedSizingWeight?: number | null
  approvedSizingShares?: number | null
  approvedSizingMode?: string | null
  /** The PM's raw input string, recorded on the trade as before. */
  sizingInput?: string | null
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
  const { data, error } = await rpc.rpc('portfolio_book_digest', {
    p_portfolio_id: portfolioId,
  })
  if (error) return null
  return data ?? null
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
  const { data, error } = await rpc.rpc('execute_decision_trade', {
    p_decision_request_id: params.decisionRequestId,
    p_expected_price: params.expectedPrice ?? null,
    p_expected_delta_shares: params.expectedDeltaShares ?? null,
    p_book_digest: params.bookDigest ?? null,
    p_price_override: params.priceOverride ?? null,
    p_price_override_reason: params.priceOverrideReason ?? null,
    p_corrects_accepted_trade_id: params.correctsAcceptedTradeId ?? null,
    p_decision_status: params.modified ? 'accepted_with_modification' : 'accepted',
    // Caught by the contract above on the first compile: this was omitted, so
    // the PM's rationale would have been dropped from the committed decision
    // with no error anywhere. That is the whole reason the contract exists.
    p_decision_note: params.decisionNote ?? null,
    p_acceptance_note: params.acceptanceNote ?? null,
    p_sizing_spec: params.sizingSpec ?? null,
    /*
     * The PM's approved size. The decision record holds the ANALYST's size;
     * if the PM changed it at approval, this is the only place the changed
     * number exists, and without it the boundary would execute the analyst's
     * amount and tell nobody.
     */
    p_approved_sizing_weight: params.approvedSizingWeight ?? null,
    p_approved_sizing_shares: params.approvedSizingShares ?? null,
    p_approved_sizing_mode: params.approvedSizingMode ?? null,
    p_sizing_input: params.sizingInput ?? null,
  })

  if (error) {
    /*
     * ── Refusals reach the PM in product language, always ────────────────
     *
     * Two of these arrive as raw Postgres unique violations and must be
     * translated. Production has already shown what an untranslated
     * `duplicate key value violates unique constraint "idx_..."` does to a
     * PM mid-approval, which is why `approve-errors` exists and why these
     * reuse it rather than inventing a second vocabulary.
     *
     * Everything else the boundary refuses is already written as a sentence
     * for a PM — it names which figure disagreed and what to do about it —
     * so the message is surfaced VERBATIM. Rewriting it here would discard
     * the one thing computing the refusal server-side buys: the server knows
     * the actual numbers and the browser does not.
     *
     * The `kind` is attached either way, so a caller can branch on the
     * category without matching on prose.
     */
    if (isDuplicateExecutionConflict(error)) {
      throw new ApproveExecuteError('already_executed', duplicateExecutionMessage(params.symbol ?? null))
    }
    if (isOpenTradeConflict(error)) {
      throw new ApproveExecuteError(
        'open_trade_exists',
        openTradeConflictMessage(params.symbol ?? null, params.portfolioName ?? null),
      )
    }

    const kind = classifyExecutionRefusal(error)
    const message = error.message
      ?? 'The execution was refused, but the reason did not reach the browser. '
       + 'Reload the portfolio and check whether the trade was booked before '
       + 'trying again.'
    if (kind) throw new ApproveExecuteError(kind, message)
    throw new ExecutionRefusedError(message, error.code)
  }

  if (!data) {
    throw new ExecutionRefusedError(
      'The execution returned no result, so it cannot be confirmed that the '
      + 'trade was booked. Reload the portfolio before trying again.',
    )
  }

  return data
}
