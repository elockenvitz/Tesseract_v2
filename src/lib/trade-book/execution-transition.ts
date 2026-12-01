/**
 * Which execution-status transitions a trade is allowed to make.
 *
 * ── The defect this exists for ───────────────────────────────────────────
 *
 * `updateExecutionStatus` gated exactly one transition. `'complete'` reads
 * the trade, calls `emitAttestedExecutionEvent`, and throws when there is no
 * executable share quantity to record. `'cancelled'` releases the
 * one-open-trade slot. `'in_progress'` had NO gate at all: it stamped
 * `execution_started_at` and `executed_by` on whatever row it was given.
 *
 * Measured on production, 30 Nov 2026. `accepted_trades`
 * `c743234e-20a2-490a-a891-ce17f1846e5b` -- MSFT, Global Equity Core,
 * `source = 'simulation'`, created 29 Nov 21:47 with `target_shares`,
 * `delta_shares`, `notional_value` and `price_at_acceptance` all null:
 *
 *   accepted_trade_comments, the whole audit trail, one row:
 *     2026-11-30 18:14:33.471  "Execution status -> in_progress"  {actor: Emily}
 *   accepted_trades.execution_started_at
 *     2026-11-30 18:14:33.911
 *
 * 440ms apart. A person pressed the Trade Book dropdown and the product
 * accepted an assertion that execution had BEGUN on a trade that can never
 * finish -- because the `'complete'` gate will refuse it, correctly, every
 * time. The row has been `in_progress` / `pending` ever since, holding the
 * `idx_accepted_trades_unique_open` slot for (Global Equity Core, MSFT), so
 * no further MSFT trade can be accepted in that book.
 *
 * ── Why a trade with no sizing exists at all, and why that stays ─────────
 *
 * `createAcceptedTrade` passes null sizing through deliberately: "a decision
 * is never lost because it could not be priced". That invariant is right and
 * is not touched here. What was wrong is that an unsizeable COMMITMENT could
 * be relabelled as an unsizeable EXECUTION. Those are different claims:
 *
 *   approval      a PM said yes                    decision_requests
 *   commitment    the trade exists, open            accepted_trades row
 *   execution     shares moved, or a trader says so execution_status
 *   reconciliation the fills match the intent       reconciliation_status
 *
 * The gate below holds the third apart from the second.
 *
 * ── Why this module is pure ──────────────────────────────────────────────
 *
 * The `'complete'` gate lives in the service because its proof is a DB read
 * (`portfolio_trade_events` evidence), which is strictly stronger than
 * anything that can be decided from the row. This rule needs only the row,
 * so it is a pure function with its own suite -- which is what lets the
 * regression test reproduce the production transition without a database,
 * and lets the gate be shown refusing before it is trusted to allow.
 */

import type { AcceptedTrade, ExecutionStatus } from '../../types/trading'

/** The fields the rule reads. Structural, so a fixture need not be a full row. */
export type ExecutionTransitionSubject = Pick<
  AcceptedTrade,
  'target_shares' | 'delta_shares'
> & {
  execution_status?: ExecutionStatus | string | null
  sizing_input?: string | null
  asset?: { symbol?: string | null } | null
}

export const EXECUTION_TRANSITION_ERROR = 'ExecutionTransitionError' as const

export type ExecutionRefusalKind =
  /**
   * The row carries no share quantity, so there is nothing an execution
   * could move and nothing a completion could later evidence.
   */
  | 'no_executable_quantity'

export class ExecutionTransitionError extends Error {
  readonly name = EXECUTION_TRANSITION_ERROR
  constructor(
    readonly kind: ExecutionRefusalKind,
    readonly to: ExecutionStatus,
    message: string,
  ) {
    super(message)
  }
}

export const isExecutionTransitionError = (e: unknown): e is ExecutionTransitionError =>
  e instanceof Error && e.name === EXECUTION_TRANSITION_ERROR

/**
 * The share quantity this trade would move, or null when it states none.
 *
 * `target_shares` is an absolute ending position and `delta_shares` a signed
 * change; either one is executable and the apply RPC handles both. Zero is
 * NOT a quantity -- `apply_trade_to_holdings` writes nothing for it -- so it
 * is treated as absent rather than as a trade of no size, which would be a
 * trade that claims to have executed nothing.
 *
 * The same predicate `assertTradePriceIsBookable` uses for `movesPosition`,
 * deliberately: the question "does this row move a position" must have one
 * answer across the service.
 */
export function executableQuantityOf(trade: ExecutionTransitionSubject): number | null {
  const target = trade.target_shares
  if (target != null && Number.isFinite(target) && target !== 0) return target
  const delta = trade.delta_shares
  if (delta != null && Number.isFinite(delta) && delta !== 0) return delta
  return null
}

export function hasExecutableQuantity(trade: ExecutionTransitionSubject): boolean {
  return executableQuantityOf(trade) != null
}

/**
 * The statuses that ASSERT something happened in the market.
 *
 * `not_started` asserts nothing -- it is the insert default and the state an
 * unexecutable trade correctly rests in. `cancelled` asserts the trade was
 * dropped, which is true of any row and is the ONLY recovery path out of a
 * stuck commitment (it sets `is_active = false`, releasing the open-trade
 * slot). Blocking either would turn a gate into a trap.
 */
const ASSERTS_EXECUTION = new Set<ExecutionStatus>(['in_progress', 'complete'])

export type ExecutionTransitionVerdict =
  | { ok: true }
  | { ok: false; kind: ExecutionRefusalKind; reason: string }

/**
 * May this trade move to this execution status?
 *
 * Returns rather than throws, so a surface can disable a control with the
 * reason in a tooltip instead of letting a reader press it and then reporting
 * a failure. `assertExecutionTransition` is the throwing form for the write
 * boundary.
 */
export function assessExecutionTransition(
  trade: ExecutionTransitionSubject,
  to: ExecutionStatus,
): ExecutionTransitionVerdict {
  if (!ASSERTS_EXECUTION.has(to)) return { ok: true }
  if (hasExecutableQuantity(trade)) return { ok: true }

  const name = trade.asset?.symbol ?? 'This trade'
  /*
   * The sizing the PM typed is named back to them when there is one. The
   * MSFT row holds `sizing_input: "+0.5"` and a `sizing_spec` of
   * `{mode: delta, unit: weight, value: 0.5}` -- the intent survived, only
   * the conversion to shares did not, and a message that said merely "no
   * quantity" would read as if the decision had been lost.
   */
  const intent = trade.sizing_input
    ? ` The accepted sizing "${trade.sizing_input}" was never resolved into a share quantity.`
    : ''
  const verb = to === 'in_progress' ? 'be marked in progress' : 'be marked executed'

  return {
    ok: false,
    kind: 'no_executable_quantity',
    reason:
      `${name} cannot ${verb}: it has no executable share quantity, so there is `
      + `nothing to trade and nothing to record as traded.${intent} `
      + 'Add sizing with a correction, or cancel the trade to release the name.',
  }
}

/** The write boundary's form. Throws `ExecutionTransitionError` on a refusal. */
export function assertExecutionTransition(
  trade: ExecutionTransitionSubject,
  to: ExecutionStatus,
): void {
  const verdict = assessExecutionTransition(trade, to)
  if (!verdict.ok) throw new ExecutionTransitionError(verdict.kind, to, verdict.reason)
}
