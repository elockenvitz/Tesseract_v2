/**
 * Accepted Trade Service
 *
 * CRUD and orchestration for accepted_trades — the Trade Book.
 * Follows the pattern of intent-variant-service.ts.
 *
 * INVARIANT: All committed trades must exist in accepted_trades.
 * This is the SOLE canonical commit system. Trade ideas should only
 * reach outcome='accepted' when an accepted_trade is created here.
 * Trade Sheets do NOT create decision state — they are snapshot artifacts only.
 * Trade Plans are REMOVED — use trade_batches for grouped commits.
 */

import { supabase } from '../supabase'
import { typedClient } from '../supabase-typed'
import { updateDecisionRequest } from './decision-request-service'
import { archiveCommittedVariant } from './intent-variant-service'
import { moveTradeIdea, reconcileOutcomeAfterRevert } from './trade-idea-service'
import { FINAL_STAGE } from '../ideas/stage-model'
import { resolveAcceptSizingBasis, computeAcceptSizing, isRefusal } from '../decisions/accept-sizing'
import { executeDecisionTrade, fetchBookDigest } from '../decisions/execute-decision-trade'
import {
  assertBookablePrice,
  type PriceBasis,
  type SizingPriceVerdict,
} from '../market-data/sizing-price'
import { resolveIdeaAfterDecision, type FanInResult } from '../decisions/decision-fan-in'
import {
  ApproveExecuteError,
  isOpenTradeConflict,
  openTradeConflictMessage,
} from '../decisions/approve-errors'
import { assertExecutionTransition } from '../trade-book/execution-transition'
import {
  assessPromotionSizing,
  UnresolvedSizingError,
  type PromotionRefusal,
} from '../trade-lab/promotion-sizing'
import {
  recordDecisionReverted,
  recordExecutionRecorded,
  resolveOrganizationIdForPortfolio,
} from '../memory/lifecycle-events'
import type {
  AcceptedTrade,
  AcceptedTradeWithJoins,
  AcceptedTradeComment,
  AcceptedTradeSource,
  ExecutionStatus,
  TradeAction,
  ActionContext,
  DecisionRequest,
  IntentVariant,
} from '../../types/trading'

// ---------------------------------------------------------------------------
// Joins
// ---------------------------------------------------------------------------

// NOTE: accepted_by and executed_by FK to auth.users, not public.users.
// PostgREST cannot resolve cross-schema FK joins, so user joins are omitted.
// Use a separate query to resolve user display names if needed.
//
// trade_queue_item join exposes pair_id/pair_trade_id/pair_leg_type so the
// Trade Book can render pair legs adjacent with a "↔ pair" badge. Without
// this join there's no path from an accepted_trade to its pair grouping.
// `rationale` and `thesis_text` come from the SAME join that was already here.
//
// The chain from a committed trade back to why anybody wanted it was never
// broken in the schema -- `accepted_trades.trade_queue_item_id` is populated on
// every row -- it was broken in this SELECT. Trade Book could therefore only
// ever show `acceptance_note` (often null on an inbox accept) and the batch
// description, and the analyst's original case was unreachable from the one
// surface that records what the desk actually did.
//
// Two columns on an existing embed. No new query, no copy of the text, and no
// second place for it to drift from.
//
// ── Correction, Memory Spine slice 2 ───────────────────────────────────────
// Reaching the analyst's case through this embed restored the link, but it
// reached the CURRENT case. A committed trade is a historical fact and its
// "case for the idea" was re-reading `trade_queue_items` live, so editing an
// idea silently rewrote the stated reasoning behind trades already executed
// against it.
//
// `decision_request.proposal_version` is the frozen submission. The
// `trade_queue_item` embed stays for pair wiring and for the current action,
// which are current facts by nature — but its `rationale`/`thesis_text` must
// not be rendered as the historical case. See AcceptedTradesTable's
// `originalCase`.
/**
 * ── The columns `accepted_trades` actually has, so the writes are checked ──
 *
 * `createClient<Database>` resolves its schema generic to `never`, so every
 * write payload below was being checked against `never` -- which checks
 * nothing. On this table that is the worst place for it: `accepted_trades` is
 * the SOLE canonical commit system, and a misspelled column in the insert
 * would compile, ship, and silently drop a financial field from the committed
 * trade record with no error anywhere.
 *
 * Transcribed from production on 2026-12-11 (`information_schema.columns`),
 * not from the generated types. Columns with a database default are optional
 * here, because the writes legitimately omit them.
 *
 * `src/lib/supabase-typed.ts` holds the one cast and the builder plumbing.
 *
 * ── The provenance gap, now closed in code and PENDING in the database ────
 *
 * This header used to record a finding: `CreateAcceptedTradeInput` carried
 * `price_basis` and `price_as_of`, neither column existed, so the gate read
 * the provenance, judged it, and discarded it. Measured 2026-12-11: 56
 * accepted trades, 52 priced, zero with any provenance.
 *
 * `20261211170000_accepted_trade_price_provenance.sql` adds `price_basis`,
 * `price_as_of` and `price_gated`, and the insert below writes all three.
 *
 * **THAT MIGRATION IS NOT APPLIED.** Applying it is production DDL and needs
 * explicit approval for the statement. Until it runs, these three keys in the
 * insert payload will be rejected by PostgREST as unknown columns, which
 * means this change must be DEPLOYED AFTER THE MIGRATION, never before. The
 * regression test in `__tests__/accepted-trade-price-provenance.test.ts`
 * asserts the migration and the payload agree, so the two cannot drift.
 */
interface AcceptedTradeRow {
  id?: string
  portfolio_id: string
  asset_id: string
  action: string
  sizing_input?: string | null
  sizing_spec?: unknown
  target_weight?: number | null
  target_shares?: number | null
  delta_weight?: number | null
  delta_shares?: number | null
  notional_value?: number | null
  price_at_acceptance?: number | null
  // Added by 20261211170000_accepted_trade_price_provenance.sql, NOT YET
  // APPLIED. See the header: deploy this file only after that migration runs.
  price_basis?: PriceBasis | null
  price_as_of?: string | null
  price_gated?: boolean | null
  source: string
  decision_request_id?: string | null
  lab_variant_id?: string | null
  trade_queue_item_id?: string | null
  proposal_id?: string | null
  accepted_by: string
  acceptance_note?: string | null
  execution_status?: string
  execution_started_at?: string | null
  execution_completed_at?: string | null
  executed_by?: string | null
  execution_note?: string | null
  reconciliation_status?: string
  reconciled_at?: string | null
  reconciliation_detail?: unknown
  sort_order?: number | null
  created_at?: string
  updated_at?: string
  is_active?: boolean
  reverted_at?: string | null
  reverted_by?: string | null
  revert_reason?: string | null
  batch_id?: string | null
  last_activity_at?: string
  staleness_flagged_at?: string | null
  corrects_accepted_trade_id?: string | null
  execution_expected_by?: string | null
}

interface AcceptedTradeTables {
  accepted_trades: AcceptedTradeRow
}

/**
 * The write client for this table. Reads still go through `supabase`: a
 * `TRADE_SELECT` join shape is not a row of this table and typing it here
 * would be claiming something untrue.
 */
const db = typedClient<AcceptedTradeTables>(supabase)

const TRADE_SELECT = `
  *,
  asset:assets(id, symbol, company_name, sector),
  decision_request:decision_requests!accepted_trades_decision_request_id_fkey(
    id, submission_snapshot, sizing_weight, sizing_shares, sizing_mode, requested_action, created_at,
    proposal_version:proposal_version_id(
      id, version_number, action, weight, shares, sizing_mode, notes,
      thesis_text, rationale, conviction, target_price, time_horizon,
      theses, captured_from, submitted_at
    )
  ),
  trade_queue_item:trade_queue_items!accepted_trades_trade_queue_item_id_fkey(id, pair_id, pair_trade_id, pair_leg_type, action, rationale, thesis_text)
`

// Select comment rows; user display info is fetched separately so the
// embed isn't coupled to the FK constraint name (which PostgREST can't
// always resolve when the FK targets auth.users instead of public.users).
const COMMENT_SELECT = `*`

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export async function getAcceptedTradesForPortfolio(
  portfolioId: string
): Promise<AcceptedTradeWithJoins[]> {
  const { data, error } = await supabase
    .from('accepted_trades')
    .select(TRADE_SELECT)
    .eq('portfolio_id', portfolioId)
    .eq('is_active', true)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })

  if (error) throw error
  return (data as unknown as AcceptedTradeWithJoins[]) || []
}

export interface CreateAcceptedTradeInput {
  portfolio_id: string
  asset_id: string
  action: TradeAction
  sizing_input?: string | null
  sizing_spec?: any
  target_weight?: number | null
  target_shares?: number | null
  delta_weight?: number | null
  delta_shares?: number | null
  notional_value?: number | null
  price_at_acceptance?: number | null
  /**
   * Where `price_at_acceptance` came from, and when it was true.
   *
   * Required in practice for any trade that carries a share quantity, because
   * `assertTradePriceIsBookable` refuses an unsourced or undated price at the
   * write boundary. Optional in the type so a decision recorded WITHOUT
   * executable sizing -- an Inbox accept that could not be priced, an ad-hoc
   * entry -- still compiles and still records the decision.
   *
   * `price_as_of` is when the price was TRUE, never when it was read. For a
   * `book_mark` it is null by construction: nothing in `portfolio_holdings`
   * records when a mark was last a market price.
   */
  price_basis?: PriceBasis | null
  price_as_of?: string | null
  /**
   * Accept a price the policy would otherwise reject: one older than the
   * daily-close window, or a book mark, whose age cannot be established at
   * all. Set only where sizing against an old basis is the deliberate rule.
   *
   * `accept-sizing` sets it because `target = current + delta` only closes
   * when both sides are in the same money. A correction sets it because it is
   * re-booking a past fill at that day's price on purpose. Trade Lab's
   * execute path does not.
   */
  allow_stale_basis?: boolean
  /**
   * C-1: admit a price past `SEVERE_STALE_AFTER_MS`. NOT implied by
   * `allow_stale_basis`, and defaulted closed, so a commitment path that
   * sets the flag above does not silently inherit this one. Only
   * `createCorrectionTrade` sets it, because an old dated close is that
   * path's legitimate subject.
   */
  allow_severely_stale_basis?: boolean
  /**
   * Insert the trade but do NOT move shares or cash yet.
   *
   * ── Why this exists: batch atomicity ────────────────────────────────────
   *
   * `createAcceptedTrade` normally inserts, then calls
   * `apply_trade_to_holdings` -- which moves shares and cash -- then records
   * the outcome. For a SINGLE trade that is right, and each step is already
   * individually fail-safe.
   *
   * For a BATCH it is not. `bulkPromoteFromSimulation` walked its list
   * calling this once per variant, so by the time the second insert was
   * attempted the first trade's money had already moved. A database failure
   * on that second insert -- a unique conflict, the F-003b trigger, a
   * dropped connection -- left the first movement standing with no second
   * half. Measured, with a three-variant batch failing on insert 2: holdings
   * applied for trade 1, and its idea advanced to `executed`.
   *
   * Validating every variant up front does not prevent this, and nothing in
   * the application layer can: PostgREST gives the client no transaction
   * spanning several statements.
   *
   * So the batch path sets this flag, inserts everything first, and applies
   * holdings only once EVERY insert has succeeded. A failure during the
   * insert phase then moves no money at all -- which is the property that
   * matters, because a partial set of unexecuted records is recoverable
   * while a partial set of share and cash movements is not.
   */
  defer_holdings_apply?: boolean
  source: AcceptedTradeSource
  decision_request_id?: string | null
  lab_variant_id?: string | null
  trade_queue_item_id?: string | null
  proposal_id?: string | null
  accepted_by: string
  acceptance_note?: string | null
  batch_id?: string | null
  /** Post-reconciliation correction link. When set, this trade corrects
   *  the referenced accepted_trade. The original stays visible with a
   *  "corrected by →" link. */
  corrects_accepted_trade_id?: string | null
  /** Optional soft deadline for execution. Informational only. */
  execution_expected_by?: string | null
  /**
   * Display-only, for the open-trade conflict message. Not persisted — a
   * PM told "AAPL already has an open trade in Growth" can act; one told
   * "asset 26003bd1 already has an open trade" cannot.
   */
  asset_symbol?: string | null
  portfolio_name?: string | null
  /**
   * Provenance for the execution evidence this create may produce.
   * Omitted means `observed`. The Inbox accept path sets `pmAssumed`.
   */
  execution_origin?: string
  /**
   * Why this trade carries no executable quantity, when it does not.
   *
   * Set by a caller that already tried to size and failed, so the stored
   * note names the ACTUAL obstacle — no price on the snapshot date, an
   * unparseable instruction — rather than the generic fallback. The decision
   * is still recorded; only the execution is withheld.
   */
  unexecutable_reason?: string | null
}

/** Whole shares. Mirrors the Trade Lab execute path's rounding exactly. */
const roundIntOrNull = (v: number | null | undefined): number | null =>
  v == null || !Number.isFinite(v) ? null : Math.round(v)

/**
 * The price-validity gate, at the shared write boundary.
 *
 * ── Why it is HERE, and not at the call sites ───────────────────────────
 *
 * `createAcceptedTrade` holds the only `INSERT INTO accepted_trades` in the
 * codebase. Every other write to that table is an UPDATE of a row this
 * function already created. Verified by grep over `src/`: the inserts are
 * one, here; the updates are `finalizeTradeForHoldingsSource`,
 * `updateAcceptedTradeSizing`, `revertAcceptedTrade`, `updateExecutionStatus`
 * and `trade-reconciliation-service`. So every production path funnels
 * through this one function --
 *
 *   createAdHocAcceptedTrade          ad hoc
 *   acceptFromInboxToAcceptedTrade    inbox
 *   bulkPromoteFromSimulation         simulation
 *   bulkPromoteWithBatch              batch promotion
 *   createCorrectionTrade             correction
 *   executeSimVariants                Trade Lab
 *
 * -- and `applyTradeToHoldings`, which moves shares and cash, is called from
 * inside it. Gating here is therefore complete coverage by construction
 * rather than by enumeration, which matters because the first version of
 * this safeguard sat in `buildAcceptedTradeInput` on the Trade Lab path
 * alone. That path had produced 0 of the 50 priced trades in production,
 * while both known-contaminated trades came in through ad hoc and inbox.
 *
 * ── It covers exactly the gap the database cannot see ──────────────────
 *
 * `apply_trade_to_holdings` already fails closed on the two things SQL can
 * judge for itself:
 *
 *   no share quantity    returns `applied: false` and writes nothing
 *   null or <= 0 price   RAISEs, so nothing moves
 *
 * What it cannot judge is whether a positive number is a REAL price. 100.00
 * is positive. A five-month-old mark is positive. That is this gate's job,
 * and the division of labour matters, because a decision must survive a
 * missing price.
 *
 * So two cases are deliberately passed through rather than refused:
 *
 * A trade with no share quantity. Nothing moves, so there is nothing to
 * protect. Three of the 53 production trades are this shape -- an Inbox
 * accept that could not be priced, an ad-hoc entry awaiting sizing.
 *
 * A trade with shares and NO price. The RPC refuses the apply, the trade
 * rests at `not_started`, and the reason lands on `execution_note` -- the
 * behaviour `execution-truth.test.ts` pins, and the invariant this service
 * states throughout: a decision is never lost because it could not be
 * priced. Refusing here would delete the decision in order to prevent a
 * write that was already impossible.
 *
 * What is NOT passed through is a price that is present and unverifiable.
 * That is the dangerous shape, because it looks fine and moves money: the
 * literal 100 that booked 16,550 shares of ABT, the 228.50 book mark that
 * bought 743 shares where the real close bought ~510.
 *
 * A past transaction date is not blocked either. This judges the PRICE's
 * effective date, not the trade's, so a correction re-booking a June fill at
 * June's close passes with `allow_stale_basis`.
 */
function assertTradePriceIsBookable(
  input: CreateAcceptedTradeInput,
): SizingPriceVerdict | null {
  /*
   * Returns the verdict now, rather than void, so the caller can PERSIST it.
   *
   * `sizing-price.ts` asks for exactly this, about the `gated` flag: "Callers
   * must record this on whatever they write, so that a trade sized off a
   * four-week-old book mark can be found later." Until this change no caller
   * could -- the gate read the provenance, judged it, and dropped it, because
   * `accepted_trades` had nowhere to put it.
   *
   * `null` is returned for the two shapes deliberately passed through below.
   * It means "this gate formed no opinion", which is different from "the
   * price had no provenance", and the two must not be conflated: the first
   * writes NULL because none was asked for, the second is refused outright.
   */
  const movesPosition = input.target_shares != null || input.delta_shares != null
  if (!movesPosition) return null

  // See above: absent and non-positive are the database's to refuse, and it
  // does, without losing the decision.
  const price = input.price_at_acceptance
  if (price == null || !(price > 0)) return null

  /*
   * ── C-1: a correction is authorized for a severely stale basis ──────────
   *
   * Derived from the ROW, not from which function built the input. A trade
   * carrying `corrects_accepted_trade_id` is re-booking a fill that genuinely
   * happened at an old price, and that is the one case where a months-old
   * dated close is the legitimate subject rather than a failure to refresh.
   *
   * Written this way because the first draft put the exemption only on
   * `createCorrectionTrade`'s own flag, and a test immediately found the hole:
   * a caller that writes a correction through `createAcceptedTrade` directly
   * -- which the codebase does -- carried the correction id but not the flag,
   * and was refused. An authorization that depends on the caller remembering
   * to declare it is the shape of defect this whole lane is about.
   *
   * The explicit flag is still honoured, for an authorized exception that is
   * not a correction. It is an OR, not a replacement.
   */
  const isCorrection = input.corrects_accepted_trade_id != null
  return assertBookablePrice(
    input.asset_symbol ?? `asset ${input.asset_id}`,
    {
      price: input.price_at_acceptance ?? null,
      asOf: input.price_as_of ?? null,
      basis: input.price_basis ?? null,
    },
    {
      allowStaleBasis: input.allow_stale_basis ?? false,
      allowSeverelyStaleBasis: (input.allow_severely_stale_basis ?? false) || isCorrection,
    },
  )
}

/**
 * A committed trade may not contradict the action it claims to be.
 *
 * ── Why this is here and not only in `computeAcceptSizing` ───────────────
 *
 * `accept-sizing` refuses a reversed direction too, which is what gives the
 * PM a useful message in the approval preview. But `computeAcceptSizing` is
 * reached by exactly ONE of the six callers that reach this function:
 *
 *     acceptFromInboxToAcceptedTrade   sized   <- the only one
 *     createCorrectionTrade            unsized
 *     bulkPromoteFromSimulation        unsized
 *     createAdHocAcceptedTrade         unsized
 *     bulkPromoteWithBatch             unsized
 *     executeSimVariants (Trade Lab)   unsized
 *
 * So a guard placed only in the sizing path leaves five ways to book a buy
 * that sells. `createAcceptedTrade` is the funnel all six pass through, and
 * it is where `assertTradePriceIsBookable` already stands for the same
 * reason -- so the direction rule goes beside it, not upstream of it.
 *
 * ── What is deliberately allowed ─────────────────────────────────────────
 *
 * A null or zero `delta_shares` passes. A trade with no share movement
 * cannot reverse one: `apply_trade_to_holdings` writes nothing for it, and 4
 * of production's 56 rows are legitimately unsized. A `hold` action, a new
 * position and a full close all pass, because none of them pairs a
 * direction-bearing action with a delta of the opposite sign.
 *
 * This is the application-side half. The database constraint in
 * `20261219120000_accepted_trade_direction_invariant.sql` is the same rule
 * at the only boundary a client cannot route around, because
 * `accepted_trades` is inserted directly through PostgREST and its RLS
 * policies gate WHO may write, never WHAT.
 */
export class ReversedTradeDirectionError extends Error {
  readonly action: string
  readonly deltaShares: number
  constructor(subject: string, action: string, deltaShares: number) {
    const claimed = action === 'buy' || action === 'add' ? 'increase' : 'reduce'
    const actual = deltaShares > 0 ? 'buys' : 'sells'
    super(
      `Refusing to book ${subject}: the trade is recorded as "${action}", which should `
      + `${claimed} the position, but it ${actual} ${Math.abs(deltaShares).toLocaleString()} `
      + 'shares. A committed trade may not reverse the action it is recorded as. '
      + 'Re-size the trade, or record it explicitly as the action it has become.',
    )
    this.name = 'ReversedTradeDirectionError'
    this.action = action
    this.deltaShares = deltaShares
  }
}

/** Throws `ReversedTradeDirectionError` when the action and the delta disagree. */
function assertTradeDirectionMatchesAction(input: CreateAcceptedTradeInput): void {
  const delta = input.delta_shares
  const action = input.action
  if (delta == null || delta === 0 || !action) return

  const increases = action === 'buy' || action === 'add'
  const decreases = action === 'sell' || action === 'trim'
  if (!increases && !decreases) return

  if ((increases && delta < 0) || (decreases && delta > 0)) {
    throw new ReversedTradeDirectionError(
      input.asset_symbol ?? `asset ${input.asset_id}`,
      action,
      delta,
    )
  }
}

/**
 * Raised when an execution path that has not yet been moved onto the
 * authoritative boundary tries to write a trade.
 */
export class ExecutionPathNotIntegratedError extends Error {
  readonly capability: string
  constructor(capability: string, message: string) {
    super(message)
    this.name = 'ExecutionPathNotIntegratedError'
    this.capability = capability
  }
}

/**
 * Refuse an execution path that has not yet been moved onto the authoritative
 * boundary.
 *
 * ── Why a client-side refusal when the database already refuses ──────────
 *
 * It does not replace the database control and must not be mistaken for one.
 * After containment (20261219210000), `authenticated` holds no INSERT on
 * `accepted_trades` and no EXECUTE on `apply_trade_to_holdings`, so all five
 * of these paths already fail at the server. That grant is the actual
 * boundary: it holds whatever the browser believes, including against a user
 * who edits this bundle or calls PostgREST directly.
 *
 * What the server cannot do is explain itself. It answers
 * `permission denied for table accepted_trades`, which tells a portfolio
 * manager nothing about what to do next. This throws first so the message
 * names the capability and the reason, with the grant standing behind it as
 * the thing that is actually load-bearing.
 *
 * ── Why at the entry points rather than inside `createAcceptedTrade` ─────
 *
 * It was written there first. Two problems. The gates at the top of that
 * function — the price check and the direction invariant — would have been
 * masked: a reversed trade would stop reporting
 * `ReversedTradeDirectionError` and start reporting "this path is
 * unavailable", so the tests proving the direction invariant would still
 * pass while no longer observing it. And an unconditional throw mid-function
 * left ~200 lines of unreachable code that TypeScript then reported two new
 * diagnostics against.
 *
 * Refusing at each entry point keeps those gates intact and observable,
 * creates no dead code, and makes every blocked path greppable by this
 * function's name.
 *
 * ── Why not delete these paths ───────────────────────────────────────────
 *
 * Each is a real feature with its own preview, callers and tests. Deleting
 * them would be a larger change than the correction they are blocked by and
 * would discard working UI that only needs rerouting.
 */
export function refuseUnintegratedExecution(capability: string): void {
  /*
   * Declared `void`, not `never`, and that is deliberate rather than sloppy.
   *
   * A `never` return tells TypeScript the call cannot complete, so every
   * statement after it in the calling function becomes unreachable and its
   * control-flow analysis types the lot as `never`. Measured: 59 new
   * diagnostics across these five entry points, things like
   * "Property 'map' does not exist on type 'never'" — noise that buries any
   * real error in files this correction has to stay reviewable in.
   *
   * `void` keeps the bodies analyzed exactly as before. The runtime
   * behaviour is identical: it throws, and nothing after it runs.
   */
  throw new ExecutionPathNotIntegratedError(
    capability,
    `${capability.charAt(0).toUpperCase()}${capability.slice(1)} is temporarily `
    + `unavailable. Committing a trade now goes through a single transaction `
    + `that moves the position, the cash and the decision together, and this `
    + `path has not been moved onto it yet, so it could still leave a trade `
    + `recorded with no position behind it. Approving a recommendation from `
    + `the Decision Inbox works normally. Simulations can still be built and `
    + `reviewed; only promoting one to a committed trade is blocked.`,
  )
}

export async function createAcceptedTrade(
  input: CreateAcceptedTradeInput
): Promise<AcceptedTradeWithJoins> {
  /*
   * ── THIS IS THE LEGACY WRITE PATH, AND IT IS CLOSED ─────────────────────
   *
   * Six entry points used to reach `accepted_trades` through this function.
   * The Decision Inbox no longer does — it calls `execute_decision_trade`,
   * which commits the trade, holdings, cash, event, decision status and
   * proposal lifecycle in one transaction. The other five still arrive here,
   * and this function cannot offer them any of those guarantees: it inserts,
   * then separately calls `apply_trade_to_holdings`, and a failure between
   * the two leaves a trade with no position behind it.
   *
   * ── Why a client-side refusal when the database already refuses ─────────
   *
   * It does not replace the database control, and it must not be mistaken
   * for one. After containment (20261219210000), `authenticated` holds no
   * INSERT on `accepted_trades` and no EXECUTE on `apply_trade_to_holdings`,
   * so every one of these paths already fails at the server. That is the
   * actual boundary, and it holds whatever the browser believes — a user
   * editing this bundle, or calling PostgREST directly, still cannot write.
   *
   * What the server CANNOT do is explain itself. It answers
   * `permission denied for table accepted_trades`, which tells a portfolio
   * manager nothing about what to do next. So this throws first, naming the
   * capability and the reason, and the grant stands behind it as the thing
   * that is actually load-bearing.
   *
   * ── Why not simply delete these paths ──────────────────────────────────
   *
   * Each is a real feature with its own preview, its own tests and its own
   * callers. Deleting them would be a larger change than the correction they
   * are blocked by, and it would discard working UI that only needs
   * rerouting. They are disabled, not removed, and the refusal names what is
   * needed to restore each.
   *
   * Trade Lab simulation itself is untouched: building, editing and viewing
   * a simulation writes to `simulations`, not to `accepted_trades`, and
   * remains fully available. Only PROMOTING one to a committed trade is
   * blocked.
   */
  // Before the insert, and therefore before `applyTradeToHoldings` below.
  // Throws `UnusablePriceError`, naming the asset and the reason.
  const priceVerdict = assertTradePriceIsBookable(input)

  /*
   * Same position in the sequence, and for the same reason: a refused trade
   * must cause zero writes. Both of these run before the insert, so before
   * any holdings movement, any cash movement and any decision-status change.
   */
  assertTradeDirectionMatchesAction(input)

  const { data, error } = await db
    .from('accepted_trades')
    .insert({
      portfolio_id: input.portfolio_id,
      asset_id: input.asset_id,
      action: input.action,
      sizing_input: input.sizing_input ?? null,
      sizing_spec: input.sizing_spec ?? null,
      target_weight: input.target_weight ?? null,
      target_shares: input.target_shares ?? null,
      delta_weight: input.delta_weight ?? null,
      delta_shares: input.delta_shares ?? null,
      notional_value: input.notional_value ?? null,
      price_at_acceptance: input.price_at_acceptance ?? null,
      /*
       * ── The price's provenance, now actually stored ───────────────────
       *
       * Prefer the VERDICT's values over the input's. The verdict is what the
       * gate actually judged, and for a book mark it is the only one that is
       * right: `assessSizingPrice` returns a book mark as undated by
       * construction, because `portfolio_holdings` records no date on which
       * its `price` was last a market price. A caller may still have passed
       * an `as_of` -- the snapshot date, usually -- and storing that would
       * re-create the exact defect this lane fixed, where a book traded once
       * read fresh and an untouched one warned.
       *
       * The input is the fallback for the shapes the gate passes through: a
       * trade with no share quantity, or no usable price. Recording what the
       * caller claimed is better than recording nothing, and the database
       * constraint exempts those shapes for the same reason the gate does.
       */
      price_basis: priceVerdict?.basis ?? input.price_basis ?? null,
      price_as_of:
        priceVerdict?.basis === 'book_mark'
          ? null
          : (priceVerdict?.asOf ?? input.price_as_of ?? null),
      // `null` means the gate formed no opinion, NOT "not gated".
      price_gated: priceVerdict ? priceVerdict.gated : null,
      source: input.source,
      decision_request_id: input.decision_request_id ?? null,
      lab_variant_id: input.lab_variant_id ?? null,
      trade_queue_item_id: input.trade_queue_item_id ?? null,
      proposal_id: input.proposal_id ?? null,
      accepted_by: input.accepted_by,
      acceptance_note: input.acceptance_note ?? null,
      batch_id: input.batch_id ?? null,
      corrects_accepted_trade_id: input.corrects_accepted_trade_id ?? null,
      execution_expected_by: input.execution_expected_by ?? null,
    })
    .select<AcceptedTradeWithJoins[]>(TRADE_SELECT)
    .single()

  /*
   * `idx_accepted_trades_unique_open` allows one active, non-complete
   * accepted trade per (portfolio_id, asset_id). That invariant is correct
   * and stays — a name cannot carry two unfinished trades at once.
   *
   * What was wrong is what the PM saw when they hit it: the raw string
   * `duplicate key value violates unique constraint
   * "idx_accepted_trades_unique_open"`. The conflict is a legitimate,
   * explicable product state — Trade Lab or an ad-hoc entry may already
   * hold the slot — so it gets an explicable product message, naming the
   * asset and how to clear it.
   *
   * Matched on the index name, not the bare 23505, so an unrelated unique
   * violation is not mislabelled as an open-trade conflict. The existing
   * trade is never reused or overwritten: it belongs to a different
   * decision and silently repurposing it would lose that.
   */
  if (error) {
    if (isOpenTradeConflict(error)) {
      throw new ApproveExecuteError(
        'open_trade_exists',
        openTradeConflictMessage(input.asset_symbol ?? null, input.portfolio_name ?? null),
      )
    }
    throw error
  }
  const trade = data as unknown as AcceptedTradeWithJoins

  /*
   * Batch atomicity: stop here, before any money moves.
   *
   * The caller is inserting several trades and will apply holdings for all of
   * them only once every insert has succeeded. Returning now means a database
   * failure on a LATER insert finds no share or cash movement to leave half
   * done. See `defer_holdings_apply` on the input type for the measurement
   * that made this necessary.
   *
   * `executionProven` is false because no execution has been attempted, which
   * is the honest value: the trade rests at `not_started` until phase two.
   */
  if (input.defer_holdings_apply) {
    return trade
  }

  // Post-insert: apply holdings_source behavior.
  // - paper/manual_eod: apply to holdings, auto-complete execution.
  // - live_feed: leave execution_status='not_started' for trader workflow.
  const { trade: finalized, executionProven } = await finalizeTradeForHoldingsSource(
    trade,
    input.accepted_by,
    input.execution_origin ?? EXECUTION_ORIGIN.observed,
    input.unexecutable_reason ?? null,
  )

  // ── Record the execution in organisational memory ─────────────────────
  //
  // Gated on `executionProven`, which is true only when the holdings apply
  // reported that it moved shares. The decision is recorded either way by
  // the caller; this event is specifically the claim that the portfolio
  // changed, and it may only exist when the portfolio actually changed.
  //
  // It previously fired on every create. An Inbox accept carries no share
  // sizing, so the apply RPC returned `applied: false` without raising and
  // the event asserted an execution that never happened — permanently, in
  // an append-only table.
  //
  // `decision_request_id` is passed through as-is and is frequently null:
  // simulation promotion and direct Trade Book entry both commit trades with
  // no decision request behind them. That absence is recorded faithfully
  // rather than papered over — an active accepted_trade is itself the
  // decision evidence on those paths, and inventing a request would put a
  // decision nobody made into the permanent record.
  if (executionProven) {
    const organizationId = await resolveOrganizationIdForPortfolio(input.portfolio_id)
    if (organizationId) {
      await recordExecutionRecorded({
        organizationId,
        actorId: input.accepted_by,
        acceptedTradeId: finalized.id,
        portfolioId: input.portfolio_id,
        assetId: input.asset_id,
        decisionRequestId: input.decision_request_id ?? null,
        tradeQueueItemId: input.trade_queue_item_id ?? null,
        proposalId: input.proposal_id ?? null,
        action: input.action,
        // The other grade of proof is 'attested:trader', written by
        // updateExecutionStatus. Keeping them distinguishable is what stops
        // the Spine implying it watched something a person asserted.
        provenance: `observed:holdings-apply:${input.source}`,
      })
    }
  }

  return finalized
}

/**
 * The result of attempting execution at accept time.
 *
 * `executionProven` is the single authority for whether Tesseract may claim
 * this trade executed. It is true ONLY when the holdings apply reported that
 * it moved shares. Every caller that wants to assert execution — the
 * `execution_status` stamp, the `portfolio_trade_events` evidence row, the
 * append-only `execution.recorded` memory event — must gate on it.
 */
type FinalizeOutcome = {
  trade: AcceptedTradeWithJoins
  executionProven: boolean
}

/**
 * The note recorded when execution was attempted and did not happen.
 *
 * Not a new status value. `execution_status` is a TEXT column whose CHECK
 * constraint in production allows only
 * not_started/in_progress/complete/cancelled. Writing a 'failed' value would
 * need a migration applied first, and a release where the code writes a value
 * the database rejects turns a silent wrong state into a hard runtime error on
 * the PM's click. The additive CHECK change is proposed in
 * docs/decision-execution-truth.md and deliberately not taken here.
 *
 * So an unproven execution rests at `not_started` / `pending` — which are
 * also the insert defaults, and which `tradeLifecyclePhase` already renders
 * as "Queued · Waiting on trader" — and the reason lands here, where
 * `updateExecutionStatus` already writes execution commentary.
 */
const UNEXECUTABLE_SIZING_NOTE =
  'Awaiting execution: the accepted sizing has no executable share quantity, '
  + 'so no holdings were changed.'

/**
 * Post-create finalization based on portfolios.holdings_source.
 *
 * For paper/manual_eod portfolios this is where the trade becomes "real":
 * holdings get updated and execution_status flips to 'complete'. For
 * live_feed portfolios this is a no-op — fills arrive later from the feed.
 *
 * ── The invariant this function now enforces ─────────────────────────────
 *
 * Completion is claimed only on proof. Previously the `complete` /
 * `matched` stamp at the end ran unconditionally, so three different
 * non-executions were all recorded as executed-and-reconciled:
 *
 *   1. A trade with no share sizing. `apply_trade_to_holdings` checks for
 *      missing shares BEFORE its price guard and RETURNs `applied: false`
 *      instead of raising, so nothing threw. This is every Decision Inbox
 *      accept, which passes no share columns at all.
 *   2. A trade whose price the RPC refused. That one does raise, and the
 *      exception was caught by the outer handler below, which returned the
 *      un-finalized trade — truthful by accident, and invisible.
 *   3. A failed `portfolio_trade_events` insert, which was caught and
 *      ignored while the completion stamp proceeded.
 *
 * Case 1 was the P0: 47 of 49 production trades completed within 5 seconds
 * of creation, and two Inbox rows read `complete` with null sizing and no
 * event row. `reconciliation_status='matched'` was the worse half — the
 * reconciler skips trades with no share columns, so nothing downstream
 * would ever revisit a stamp it did not earn.
 *
 * Safe to call once per created trade. On failure it records the attempt on
 * `execution_note` and reports `executionProven: false`; it never throws,
 * so a decision is never lost because execution could not be completed.
 */
async function finalizeTradeForHoldingsSource(
  trade: AcceptedTradeWithJoins,
  actorId: string,
  /** Provenance for the evidence row this writes. See `EXECUTION_ORIGIN`. */
  executionOrigin: string = EXECUTION_ORIGIN.observed,
  /** A caller-diagnosed reason this trade cannot execute, if it cannot. */
  unexecutableReason: string | null = null,
): Promise<FinalizeOutcome> {
  try {
    const { data: portfolio, error } = await supabase
      .from('portfolios')
      .select('holdings_source')
      .eq('id', trade.portfolio_id)
      .single()

    if (error || !portfolio) {
      console.warn('[AcceptedTrade] Could not read holdings_source for portfolio', trade.portfolio_id, error)
      return { trade, executionProven: false }
    }

    const source = (portfolio as any).holdings_source as 'live_feed' | 'manual_eod' | 'paper'
    if (source === 'live_feed') {
      // Hands off — external feed drives holdings + execution state. No
      // execution has happened yet, so nothing may claim one: the trade
      // stays not_started and `executionProven` stays false. The event for
      // the eventual fill has to come from whatever marks that fill; see
      // the known gap in docs/decision-execution-truth.md.
      return { trade, executionProven: false }
    }

    // paper / manual_eod: attempt the apply, then record what actually
    // happened — in ONE write, whose payload is chosen by the outcome.
    let applyResult: ApplyTradeResult | null = null
    let refusal: string | null = null
    try {
      applyResult = await applyTradeToHoldings(trade.portfolio_id, trade)
    } catch (e) {
      // The RPC refused the trade — a missing or non-positive price is the
      // known case. The decision stands; execution did not occur.
      refusal = e instanceof Error ? e.message : String(e)
      console.warn('[AcceptedTrade] Holdings apply refused; execution not recorded', refusal)
    }

    // `applied: false` means the RPC ran and chose to write nothing, which
    // it does when the trade carries no share information. Nothing moved,
    // so nothing below may say otherwise.
    const executionProven = !refusal && !!applyResult?.applied
    const now = new Date().toISOString()
    let updates: Record<string, unknown>

    if (!executionProven) {
      updates = {
        execution_status: 'not_started',
        execution_note: refusal
          ? `Execution could not be applied: ${refusal}`
          // A caller that already diagnosed the obstacle says what it was.
          // "No price for SHOP on or before 2026-09-29" is actionable;
          // "no executable share quantity" sends the reader hunting.
          : (unexecutableReason ?? UNEXECUTABLE_SIZING_NOTE),
        updated_at: now,
      }
    } else {
      // Emit a portfolio_trade_events row so the Decision Accountability
      // surface (which matches decisions against events) picks up the
      // execution. Without this, paper/manual_eod executes would show as
      // "awaiting execution" in Outcomes forever — there's no holdings
      // feed running the diff-based event generator, so the event must be
      // produced inline when the trade is applied.
      //
      // A failure here does not un-execute the trade — the shares have
      // moved — so it does not block completion. It is recorded on the
      // trade rather than only in the console, because that missing
      // evidence row is exactly what Outcomes reads.
      let eventNote: string | null = null
      try {
        await emitPaperTradeEvent(trade, applyResult as ApplyTradeResult, actorId, executionOrigin)
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e)
        console.warn('[AcceptedTrade] Failed to emit paper trade event', e)
        eventNote = `Executed, but the execution evidence row could not be written: ${reason}`
      }

      // `reconciliation_status='matched'` is only honest on this branch:
      // the holdings were just written from this trade's own numbers, so
      // there is nothing left to reconcile. This matters for
      // pro-forma-baseline queries which key off pending L1 rows.
      updates = {
        execution_status: 'complete',
        execution_completed_at: now,
        executed_by: actorId,
        reconciliation_status: 'matched',
        reconciled_at: now,
        updated_at: now,
        ...(eventNote ? { execution_note: eventNote } : {}),
      }
    }

    const { data: updated, error: updateError } = await db
      .from('accepted_trades')
      .update(updates)
      .eq('id', trade.id)
      .select<AcceptedTradeWithJoins[]>(TRADE_SELECT)
      .single()

    if (updateError || !updated) {
      // If the shares moved but the row still says not_started, that is an
      // understatement rather than a false claim, so the execution event is
      // still allowed: the portfolio really did change.
      console.warn('[AcceptedTrade] Failed to record execution outcome', updateError)
      return { trade, executionProven }
    }
    return { trade: updated as unknown as AcceptedTradeWithJoins, executionProven }
  } catch (e) {
    console.warn('[AcceptedTrade] finalizeTradeForHoldingsSource failed:', e)
    return { trade, executionProven: false }
  }
}

// ---------------------------------------------------------------------------
// Correction trades
// ---------------------------------------------------------------------------

export interface CreateCorrectionTradeInput {
  /** The accepted_trade being corrected. */
  originalTradeId: string
  /** PM initiating the correction. */
  acceptedBy: string
  /** Required: the correction's sizing. The PM must state the new intent —
   *  a correction with identical sizing to the original would be a no-op. */
  sizing_input: string
  /** Parsed sizing spec (the caller typically parses via parseSizingInput). */
  sizing_spec?: any
  target_weight?: number | null
  target_shares?: number | null
  delta_weight?: number | null
  delta_shares?: number | null
  notional_value?: number | null
  price_at_acceptance?: number | null
  /**
   * Where the correction's price came from, and when it was true.
   *
   * A correction normally re-books a past fill at the price that was real on
   * the fill's own date, so `price_as_of` is expected to be in the past and
   * `allow_stale_basis` defaults to true below. That is the point: a dated
   * historical close used deliberately is a legitimate basis, and refusing it
   * would make it impossible to correct the very trades this lane found.
   *
   * What is still refused is a correction with shares and no verifiable
   * price at all -- undated, unsourced, absent or non-positive -- because
   * that is how the original damage was done.
   */
  price_basis?: PriceBasis | null
  price_as_of?: string | null
  /** Defaults to true. See `price_as_of`. */
  allow_stale_basis?: boolean
  /** Defaults to true for a correction only. See `price_as_of` and C-1. */
  allow_severely_stale_basis?: boolean
  /** Action override. Defaults to the original trade's action (most
   *  corrections are same-direction sizing tweaks). */
  action?: TradeAction
  /** Reason note — lands on both the new row's acceptance_note and as a
   *  comment on the original. */
  note: string
  /** Optional: group the correction into an existing batch. */
  batch_id?: string | null
}

/**
 * Create a correction trade that points back at the original via
 * `corrects_accepted_trade_id`. Copies portfolio / asset from the original
 * and takes new sizing from the caller.
 *
 * Note: the original row is NOT reverted or deactivated. The design is
 * "original stays visible with a corrected-by link" — both rows coexist.
 * Reverting would lose the audit trail of what was originally committed.
 *
 * Drops an auto-comment on the original pointing at the correction, so
 * anyone looking at the original sees "→ corrected by <new_id>: <note>".
 */
export async function createCorrectionTrade(
  input: CreateCorrectionTradeInput
): Promise<AcceptedTradeWithJoins> {
  // 1. Fetch the original (we need portfolio_id / asset_id / action / source).
  const { data: original, error: fErr } = await supabase
    .from('accepted_trades')
    .select('id, portfolio_id, asset_id, action, source, is_active')
    .eq('id', input.originalTradeId)
    .single()

  if (fErr || !original) {
    throw new Error(`Original accepted_trade ${input.originalTradeId} not found`)
  }
  if (!(original as any).is_active) {
    throw new Error('Cannot correct a reverted/inactive trade')
  }

  // 2. Build the correction via the standard create path so
  // holdings_source finalization runs for paper/manual_eod portfolios.
  const correction = await createAcceptedTrade({
    portfolio_id: (original as any).portfolio_id,
    asset_id: (original as any).asset_id,
    action: input.action ?? ((original as any).action as TradeAction),
    sizing_input: input.sizing_input,
    sizing_spec: input.sizing_spec ?? null,
    target_weight: input.target_weight ?? null,
    target_shares: input.target_shares ?? null,
    delta_weight: input.delta_weight ?? null,
    delta_shares: input.delta_shares ?? null,
    notional_value: input.notional_value ?? null,
    price_at_acceptance: input.price_at_acceptance ?? null,
    price_basis: input.price_basis ?? null,
    price_as_of: input.price_as_of ?? null,
    /*
     * Defaults to true, because a correction's whole job is to re-book a past
     * fill at the price that was real on its own date. Blocking that would
     * make the trades this lane found uncorrectable. A correction carrying
     * shares and no verifiable price is still refused at the boundary.
     */
    allow_stale_basis: input.allow_stale_basis ?? true,
    /*
     * C-1 narrowed `allow_stale_basis` so it no longer admits a price past
     * SEVERE_STALE_AFTER_MS. This path has to opt back in EXPLICITLY, because
     * it is the one place where a months-old dated close is the legitimate
     * subject rather than a failure to refresh: the fill being corrected
     * genuinely happened then, at that price.
     *
     * Spelled as its own flag rather than folded into the one above so that
     * "corrections may use an old price" stays a decision somebody made here,
     * visible in a diff, instead of a side effect of a shared default.
     */
    allow_severely_stale_basis: input.allow_severely_stale_basis ?? true,
    // Corrections keep the original's provenance bucket — they're
    // post-reconciliation touch-ups, not fresh inbox/simulation output.
    source: (original as any).source as AcceptedTradeSource,
    accepted_by: input.acceptedBy,
    acceptance_note: `Correction of ${input.originalTradeId}: ${input.note}`,
    batch_id: input.batch_id ?? null,
    corrects_accepted_trade_id: input.originalTradeId,
  })

  // 3. Audit comment on the original so it's obvious when reviewing.
  try {
    await addComment(input.originalTradeId, input.acceptedBy, {
      content: `Corrected by new trade: ${input.note}`,
      comment_type: 'correction',
      metadata: {
        correction_trade_id: correction.id,
        new_sizing: input.sizing_input,
      },
    })
  } catch (e) {
    // Non-fatal — the correction trade is already committed.
    console.warn('[AcceptedTrade] Failed to add correction audit comment', e)
  }

  return correction
}

export async function updateAcceptedTradeSizing(
  id: string,
  updates: {
    sizing_input?: string
    action?: TradeAction
    target_weight?: number | null
    target_shares?: number | null
    delta_weight?: number | null
    delta_shares?: number | null
    notional_value?: number | null
  },
  context: ActionContext
): Promise<AcceptedTradeWithJoins> {
  // Fetch old values for auto-comment
  const { data: old } = await supabase
    .from('accepted_trades')
    .select('sizing_input, action')
    .eq('id', id)
    .single()

  const { data, error } = await db
    .from('accepted_trades')
    .update({
      ...updates,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select<AcceptedTradeWithJoins[]>(TRADE_SELECT)
    .single()

  if (error) throw error

  // Auto-comment on sizing change
  if (old && (old.sizing_input !== updates.sizing_input || old.action !== updates.action)) {
    await addComment(id, context.actorId, {
      content: `Sizing changed: ${old.sizing_input || '—'} → ${updates.sizing_input || '—'}`,
      comment_type: 'sizing_change',
      metadata: { old_sizing: old.sizing_input, new_sizing: updates.sizing_input, actor: context.actorName },
    })
  }

  return data as unknown as AcceptedTradeWithJoins
}

export async function revertAcceptedTrade(
  id: string,
  reason: string,
  context: ActionContext
): Promise<void> {
  // Fetch the full trade row — we need sizing fields to reverse holdings
  // and asset_id/portfolio_id for the lookup.
  const { data: trade, error: fetchError } = await supabase
    .from('accepted_trades')
    .select('*, asset:assets(id, symbol, company_name, sector)')
    .eq('id', id)
    .single()

  if (fetchError || !trade) throw fetchError || new Error('Trade not found')

  // Reverse the holdings application BEFORE soft-deleting the trade. For
  // paper/manual_eod portfolios Phase 1 auto-applied this trade to holdings
  // on accept; reverting means undoing that apply so the portfolio state
  // matches pre-accept. For live_feed portfolios nothing was applied, so
  // the reverse is a no-op.
  try {
    const { data: portfolio } = await supabase
      .from('portfolios')
      .select('holdings_source')
      .eq('id', (trade as any).portfolio_id)
      .single()
    const source = (portfolio as any)?.holdings_source as 'live_feed' | 'manual_eod' | 'paper' | undefined

    /*
     * Reverse only what this application actually applied.
     *
     * Reverting a decision and reversing a position are two different acts,
     * and this used to conflate them: any non-live_feed portfolio got a
     * reversal attempt regardless of whether the accept had moved shares.
     *
     * The gate is system-applied EVIDENCE, not `execution_status`. A status
     * is a claim and can be set by hand — a trader can walk a trade to
     * 'complete' through the execution dropdown without the app ever
     * touching holdings, and on a priced-but-refused trade (one that has
     * delta_shares but whose price the RPC rejected) reversing on status
     * alone would subtract shares the portfolio never gained.
     *
     * Attested evidence is deliberately NOT enough either: that execution
     * happened at the desk, so the app's holdings were never incremented by
     * it and the next EOD upload is what carries it.
     *
     * An un-executed decision therefore reverts as a decision only: the row
     * is soft-deleted, the request goes back to pending, and holdings are
     * untouched because they were never touched.
     */
    if (source && source !== 'live_feed' && await hasSystemAppliedEvidence(id)) {
      await reverseTradeOnHoldings((trade as any).portfolio_id, trade as unknown as AcceptedTradeWithJoins)
    }
  } catch (e) {
    console.warn('[AcceptedTrade] Failed to reverse holdings on revert', e)
    // Continue — a holdings-reverse failure must not block the revert
    // itself. The PM can reconcile manually if needed.
  }

  // Soft-delete the trade and clear its reconciliation status — the trade
  // no longer represents a decision so stale recon state would be misleading.
  const { error } = await db
    .from('accepted_trades')
    .update({
      is_active: false,
      reverted_at: new Date().toISOString(),
      reverted_by: context.actorId,
      revert_reason: reason,
      reconciliation_status: 'pending',
      reconciled_at: null,
      reconciliation_detail: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)

  if (error) throw error

  // If source=inbox, revert decision request back to pending + clear linkage
  if (trade.source === 'inbox' && trade.decision_request_id) {
    await updateDecisionRequest(trade.decision_request_id, {
      status: 'pending',
      decisionNote: null,
      acceptedTradeId: null,
    })
  }

  // The idea may now be claiming an outcome that nothing supports.
  //
  // Reverting is a statement that the decision no longer stands, but the
  // outcome columns on `trade_queue_items` were left exactly as they were —
  // so the idea kept reading `executed` while its decision request sat back
  // at `pending`. Production has a row in precisely that state. Worse, the
  // overwrite guard in `moveTradeIdea` then refuses to change an existing
  // outcome, so the reopened idea could never be decided again.
  //
  // This does NOT unconditionally clear the outcome. It re-asks the canonical
  // question — is there still evidence of a decision? — and clears only if
  // the answer is no. That matters because an idea can have several accepted
  // trades, or a decided request that this revert did not touch (revert only
  // resets the request for `source === 'inbox'`), and in those cases the
  // outcome is still correct.
  if (trade.trade_queue_item_id) {
    await reconcileOutcomeAfterRevert(trade.trade_queue_item_id, context)
  }

  // ── Record the reversal in organisational memory ──────────────────────
  //
  // Nothing above leaves a legible trail that a decision was undone: the
  // trade is soft-deleted, the decision request is reset to `pending`, its
  // `decision_note` is nulled, and the idea's outcome may be cleared. Read
  // afterwards, the canonical rows say the decision never happened — not
  // that it was reversed. This event is the difference.
  //
  // It appends; it does not alter the earlier `decision.recorded` or
  // `execution.recorded` events, which remain true statements about what was
  // decided at the time.
  const organizationId = await resolveOrganizationIdForPortfolio((trade as any).portfolio_id)
  if (organizationId) {
    await recordDecisionReverted({
      organizationId,
      actorId: context.actorId,
      acceptedTradeId: id,
      decisionRequestId: (trade as any).decision_request_id ?? null,
      tradeQueueItemId: (trade as any).trade_queue_item_id ?? null,
      portfolioId: (trade as any).portfolio_id ?? null,
      provenance: context.uiSource ? `ui:${context.uiSource}` : 'ui:trade-book',
    })
  }
}

/**
 * Reverse a previously paper-applied trade from portfolio_holdings.
 *
 * Applied deltas are reversed by applying their negation. Trades that
 * specified only `target_shares` (absolute end state) cannot be cleanly
 * reversed without knowing the pre-trade baseline; in that case we log a
 * warning and leave holdings alone. Callers must guard on holdings_source.
 */
async function reverseTradeOnHoldings(
  portfolioId: string,
  trade: AcceptedTradeWithJoins,
): Promise<void> {
  const today = new Date().toISOString().split('T')[0]
  const assetId = trade.asset_id

  // Find today's holding row.
  const { data: existing } = await supabase
    .from('portfolio_holdings')
    .select('id, shares, price')
    .eq('portfolio_id', portfolioId)
    .eq('asset_id', assetId)
    .eq('date', today)
    .maybeSingle()

  if (!existing) {
    console.warn('[AcceptedTrade] Cannot reverse: no holding row for today', assetId)
    return
  }

  // Compute the reversal delta. Prefer delta_shares (we know exactly what
  // was added/removed). If only target_shares is set we don't know the
  // pre-trade baseline — log and skip.
  let reverseDelta: number | null = null
  if (trade.delta_shares != null) {
    reverseDelta = -Number(trade.delta_shares)
  } else {
    console.warn(
      '[AcceptedTrade] Cannot cleanly reverse trade with only target_shares and no delta',
      trade.id,
    )
    return
  }

  /*
    The result of a holdings write is checked, not discarded.

    These two statements dropped their error. `portfolio_holdings` carries RLS
    that can refuse a write — the UPDATE and DELETE policies require the caller
    to be the row's creator or an active admin of the org that owns the
    portfolio — so a refusal is an ordinary outcome, not an exotic one. Ignoring
    it meant a reversal that never happened reported the same as one that did,
    and the book silently kept a position the desk believed it had unwound.

    Thrown rather than logged: the caller is reversing an accepted trade, and
    continuing as though the book matched the trade record is the failure worth
    interrupting.
  */
  // `as any` on the row id follows this file's existing idiom for reading
  // columns off a Supabase result the generated types resolve to `never`.
  // Hoisted once so the id is named in the filter and the message without
  // adding four more instances of that pre-existing typing defect.
  const rowId = (existing as any).id as string

  const newShares = Number(existing.shares) + reverseDelta
  if (newShares <= 0) {
    const { error } = await supabase.from('portfolio_holdings').delete().eq('id', rowId)
    if (error) throw new Error(`Failed to reverse holding ${rowId} (delete): ${error.message}`)
  } else {
    const { error } = await supabase
      .from('portfolio_holdings')
      .update({ shares: newShares, updated_at: new Date().toISOString() })
      .eq('id', rowId)
    if (error) throw new Error(`Failed to reverse holding ${rowId} (update): ${error.message}`)
  }

  // Also reverse on the latest snapshot positions if Phase 1 wrote there.
  try {
    const { data: latestSnapshot } = await supabase
      .from('portfolio_holdings_snapshots')
      .select('id')
      .eq('portfolio_id', portfolioId)
      .order('snapshot_date', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (!latestSnapshot) return

    const { data: pos } = await supabase
      .from('portfolio_holdings_positions')
      .select('shares')
      .eq('snapshot_id', latestSnapshot.id)
      .eq('asset_id', assetId)
      .maybeSingle()
    if (!pos) return

    const snapNewShares = Number(pos.shares) + reverseDelta
    if (snapNewShares <= 0) {
      await supabase
        .from('portfolio_holdings_positions')
        .delete()
        .eq('snapshot_id', latestSnapshot.id)
        .eq('asset_id', assetId)
    } else {
      await supabase
        .from('portfolio_holdings_positions')
        .update({ shares: snapNewShares })
        .eq('snapshot_id', latestSnapshot.id)
        .eq('asset_id', assetId)
    }
  } catch (e) {
    console.warn('[AcceptedTrade] Failed to reverse snapshot positions', e)
  }
}

// ---------------------------------------------------------------------------
// Orchestrators
// ---------------------------------------------------------------------------

export interface AcceptFromInboxToTradeBookParams {
  decisionRequest: DecisionRequest
  sizingInput: string
  decisionNote?: string
  context: ActionContext
  /**
   * That a person explicitly reviewed an UNVERIFIED valuation before
   * committing.
   *
   * ── Why accepting this from the caller is safe ─────────────────────────
   *
   * It is not an authorization claim and it cannot widen anything. The gate
   * consults it in exactly one branch: the registry did not answer, so
   * nothing is known either way. It has no effect when the registry DID
   * answer, and it cannot unblock a security with a verified unapplied
   * action or a weight-based commit against a short book total. Those are
   * decided from the server's own registry read, which happens inside
   * `resolveAcceptSizingBasis` and never from anything a client sends.
   *
   * So the worst a forged value achieves is committing a trade against a
   * book whose verification was unavailable, which is what the reviewing PM
   * is entitled to do anyway. What it buys is that the commit does not
   * silently treat the unknown as clear.
   */
  acknowledgedUnverified?: boolean
}

/**
 * The committed trade, plus what happened to the idea behind it.
 *
 * Widened rather than changed: it is still an `AcceptedTradeWithJoins`, so
 * existing callers compile untouched, but a caller that cares whether the
 * idea actually left the pipeline can now find out instead of guessing.
 */
export type AcceptedTradeWithFanIn = AcceptedTradeWithJoins & { fanIn: FanInResult }

export async function acceptFromInboxToAcceptedTrade(
  params: AcceptFromInboxToTradeBookParams
): Promise<AcceptedTradeWithFanIn> {
  const { decisionRequest, sizingInput, decisionNote, context, acknowledgedUnverified } = params

  const assetId = decisionRequest.trade_queue_item?.assets?.id
  if (!assetId) throw new Error('Decision request has no linked asset')

  const rawAction = (decisionRequest.requested_action || decisionRequest.trade_queue_item?.action || 'buy') as TradeAction

  // Determine if PM modified the analyst's sizing
  const analystSizing = decisionRequest.sizing_weight != null
    ? String(decisionRequest.sizing_weight)
    : null
  const isModified = analystSizing != null && sizingInput !== analystSizing

  /*
   * PILOT EXECUTION CONTRACT — size the approval so it can actually execute.
   *
   * Tesseract has no OMS/EMS/broker integration, so a PM's approval is taken
   * as sufficient cause to move the modeled book. That only works if the
   * approval carries a share quantity, and until now this path carried none:
   * it wrote `sizing_input` and left every numeric column null, so the
   * holdings RPC had nothing to apply.
   *
   * On refusal the trade is still created — the DECISION happened and must
   * be recorded — but with no quantities, so the existing machinery leaves
   * it `not_started` with the reason on `execution_note`. A decision is
   * never lost because it could not be priced, and sizing is never invented
   * to make the flow look complete.
   */
  /*
   * The preview's book read and the digest of that book, issued together.
   *
   * `resolveAcceptSizingBasis` loads the holdings the preview is computed
   * from; `fetchBookDigest` asks the server to describe the same snapshot.
   * They are issued concurrently so they observe the book as nearly at one
   * moment as two statements can, and the digest then travels with the
   * approval: if any position moves before the PM commits, the authoritative
   * boundary refuses rather than sizing against a book that no longer exists.
   *
   * The digest is computed SERVER-side, by `portfolio_book_digest`, and never
   * recomputed here. A second implementation of the same hash in the browser
   * is the duplication this correction exists to remove -- and a digest the
   * client could compute is a digest the client could also fabricate.
   */
  const [basis, previewBookDigest] = await Promise.all([
    resolveAcceptSizingBasis(
      decisionRequest.portfolio_id,
      assetId,
      decisionRequest.trade_queue_item?.assets?.symbol ?? null,
    ),
    fetchBookDigest(decisionRequest.portfolio_id),
  ])
  /*
   * ── The authoritative corporate-action check ──────────────────────────
   *
   * `basis` carries a registry answer that `resolveAcceptSizingBasis` just
   * read server-side from the book it just loaded. The gate decides from
   * THAT, never from anything the preview computed: a preview can be
   * minutes stale, or crafted.
   *
   * `intent: 'commit'` is explicit rather than left to the default, because
   * this is the line where money moves and the stricter reading should be
   * stated out loud where a reader can see it.
   */
  const sized = isRefusal(basis)
    ? basis
    : computeAcceptSizing(basis, sizingInput, rawAction, assetId, {
        intent: 'commit',
        acknowledgedUnverified,
      })

  /*
   * No executable sizing, no accepted trade — and no decision either.
   *
   * This used to create the row anyway, with every quantity null, and let
   * the finalizer park it at `not_started`. That row then occupied
   * `idx_accepted_trades_unique_open` — one active non-complete trade per
   * (portfolio, asset) — while representing nothing that could ever
   * execute. Production proved the consequence: a stranded SHOP row from
   * 2026-10-04 made the NEXT recommendation on SHOP fail with a raw
   * `duplicate key value violates unique constraint`. An unexecutable
   * trade is not a trade; it is a decision whose execution failed, and it
   * must not hold the slot a real trade needs.
   *
   * Throwing before any write is also the only honest status. Under the
   * pilot contract Approve & Execute is ONE promise — record the decision
   * and move the book. Marking the request `accepted` with no trade behind
   * it would assert a commitment that does not exist, and would let the
   * idea conclude as `executed` when nothing executed. So the request
   * stays `pending`, the PM is told exactly what blocked it, and they can
   * approve again once it is resolved. Nothing to unwind, because nothing
   * was written.
   */
  if (!sized.ok) {
    throw new ApproveExecuteError('unsizable', sized.reason)
  }
  const computed = sized.computed

  /*
   * ── THE COMMIT. One call, one transaction. ──────────────────────────────
   *
   * This replaced a sequence of writes that could each fail independently:
   * createAcceptedTrade (which itself inserted the trade and then called
   * apply_trade_to_holdings), then updateDecisionRequest, then the proposal
   * deactivation. A failure between any two left the book in a state nobody
   * decided -- a trade with no holdings move, holdings moved with the
   * decision still pending, a committed trade whose proposal stayed open.
   *
   * `execute_decision_trade` commits the trade, the holdings row, the cash
   * line, the execution event with its price provenance, the decision status
   * and the proposal lifecycle together, or commits none of them.
   *
   * ── What the preview is now FOR ─────────────────────────────────────────
   *
   * Everything above still runs: the book is read, the corporate-action
   * registry is consulted, the price is gated, the size is computed. But the
   * resulting numbers are no longer what gets written. They are sent as
   * `expectedPrice` and `expectedDeltaShares` -- a claim about what the PM
   * saw -- and the server refuses the commit if its own computation
   * disagrees. The preview proposes; the boundary decides.
   *
   * That inversion is the point. Previously the browser decided the share
   * count and the database wrote whatever it was handed, so a preview
   * computed on a stale book, or on the wrong basis, committed silently.
   *
   * ── NO FALLBACK ────────────────────────────────────────────────────────
   *
   * If this call fails, the approval fails. There is deliberately no retry
   * through the old path and no catch that degrades to a direct insert.
   * `authenticated` no longer holds INSERT on accepted_trades or EXECUTE on
   * apply_trade_to_holdings, so a fallback could not succeed anyway -- but
   * the absence of one here is the readable statement of intent, rather than
   * something a reader has to infer from a grant.
   */
  const committed = await executeDecisionTrade({
    decisionRequestId: decisionRequest.id,
    // What the PM saw. Checked, not trusted.
    expectedPrice: computed.price_used ?? null,
    expectedDeltaShares: roundIntOrNull(computed.delta_shares),
    // The book the preview was computed against.
    bookDigest: previewBookDigest,
    modified: isModified,
    decisionNote: decisionNote || null,
    /*
     * The acceptance note's existing fallback chain, preserved exactly.
     *
     * An explicit PM note wins; otherwise the analyst's "why now" on the
     * request, then the idea's thesis, then its rationale. Falls back, never
     * overwrites. 15 of 52 committed production trades carry no note at all
     * while all of these were sitting in this very object -- that is the
     * defect this chain fixed, and moving the write into the RPC must not
     * undo it.
     */
    acceptanceNote:
      (decisionNote && decisionNote.trim())
      || (decisionRequest.context_note && decisionRequest.context_note.trim())
      || (decisionRequest.trade_queue_item?.thesis_text?.trim())
      || (decisionRequest.trade_queue_item?.rationale?.trim())
      || null,
    sizingSpec: sized.spec ?? null,
    /*
     * The PM's approved size, from the preview that just resolved it. The
     * decision record holds the ANALYST's number; this is the one the PM
     * actually approved, and the boundary sizes against it.
     */
    approvedSizingWeight: computed.target_weight ?? null,
    approvedSizingMode: 'weight',
    sizingInput,
    // Display-only, so a conflict names the security rather than a UUID.
    symbol: decisionRequest.trade_queue_item?.assets?.symbol ?? null,
    portfolioName: (decisionRequest as { portfolio?: { name?: string } }).portfolio?.name ?? null,
  })

  /*
   * Read the committed row back for the caller's shape.
   *
   * A plain read, AFTER the transaction committed. It cannot partially
   * succeed and it writes nothing, so it is outside the boundary on purpose
   * -- putting a projection inside a financial transaction would mean a
   * formatting problem could roll back a trade.
   */
  const { data: committedRow, error: readBackError } = await supabase
    .from('accepted_trades')
    .select(TRADE_SELECT)
    .eq('id', committed.accepted_trade_id)
    .single()

  if (readBackError || !committedRow) {
    /*
     * The trade IS committed -- this is a read failing, not the execution.
     * Saying "the approval failed" here would be a lie that invites the PM to
     * approve again, and the duplicate guard would then refuse the retry with
     * a message about an already-executed recommendation. So the message says
     * what actually happened.
     */
    throw new Error(
      `The trade was committed (${committed.accepted_trade_id}) but could not be `
      + `read back to update this screen. Do NOT approve again — the position `
      + `has already moved. Reload the portfolio to see it.`,
    )
  }

  const trade = committedRow as unknown as AcceptedTradeWithJoins

  /*
   * ── The Memory Spine's execution event ──────────────────────────────────
   *
   * RESTORED. The first version of this rewire dropped it, and a test caught
   * it: `execution.recorded` used to be emitted inside
   * `createAcceptedTrade`'s `executionProven` branch, which the inbox path no
   * longer goes through. Removing the legacy sequence quietly removed the
   * Spine event with it, so an executed trade would have left no execution
   * record in memory at all.
   *
   * It stays AFTER the commit, deliberately. The trade is already durable;
   * this is a derived record, and a failure to write it must not roll back a
   * position that has moved. `provenance` says `pm-assumed` rather than
   * `observed:holdings-apply` because the governed boundary moved the modeled
   * book on a PM's authority — nobody observed a fill, and the Spine must not
   * imply otherwise.
   */
  if (committed.delta_shares !== 0) {
    const organizationId = await resolveOrganizationIdForPortfolio(decisionRequest.portfolio_id)
    if (organizationId) {
      await recordExecutionRecorded({
        organizationId,
        actorId: context.actorId,
        acceptedTradeId: committed.accepted_trade_id,
        portfolioId: decisionRequest.portfolio_id,
        assetId,
        decisionRequestId: decisionRequest.id,
        tradeQueueItemId: decisionRequest.trade_queue_item_id ?? null,
        proposalId: decisionRequest.proposal_id ?? null,
        action: committed.action,
        provenance: `pm-assumed:execute_decision_trade:${committed.funding}`,
      })
    }
  }

  // Per-portfolio resolution: mark THIS portfolio's track as accepted, but
  // leave other portfolios' tracks untouched. The trade idea card stays
  // visible on the kanban for any portfolio that still has an unresolved
  // track. Only when ALL portfolios with active tracks have a terminal
  // decision_outcome do we advance the global trade_queue_items status.
  if (decisionRequest.trade_queue_item_id) {
    try {
      const { error: trackErr } = await supabase
        .from('trade_idea_portfolios')
        .update({
          decision_outcome: isModified ? 'accepted_with_modification' as any : 'accepted',
          decided_by: context.actorId,
          decided_at: new Date().toISOString(),
        })
        .eq('trade_queue_item_id', decisionRequest.trade_queue_item_id)
        .eq('portfolio_id', decisionRequest.portfolio_id)
      if (trackErr) {
        console.warn('[AcceptedTrade] Failed to update per-portfolio track decision', trackErr)
      }
    } catch (e) {
      console.warn('[AcceptedTrade] Per-portfolio track update threw', e)
    }
  }

  // Notify the originating analyst that their recommendation was accepted.
  // Best-effort — failures don't block the accept.
  if (decisionRequest.requested_by && decisionRequest.requested_by !== context.actorId) {
    try {
      const symbol = (decisionRequest.trade_queue_item as any)?.assets?.symbol || 'an idea'
      const portfolioName = (decisionRequest as any)?.portfolio?.name || ''
      const portfolioPart = portfolioName ? ` for ${portfolioName}` : ''
      const noteSuffix = isModified ? ' (sizing modified)' : ''
      await supabase.from('notifications').insert({
        user_id: decisionRequest.requested_by,
        type: 'recommendation_decided',
        title: `Recommendation accepted${noteSuffix}`,
        message: `${context.actorName || 'A PM'} accepted your recommendation on ${symbol}${portfolioPart}.`,
        context_type: 'trade_idea',
        context_id: decisionRequest.trade_queue_item_id,
        context_data: {
          decision_request_id: decisionRequest.id,
          accepted_trade_id: trade.id,
          portfolio_id: decisionRequest.portfolio_id,
          outcome: isModified ? 'accepted_with_modification' : 'accepted',
        },
      })
    } catch (e) {
      console.warn('[AcceptedTrade] Failed to notify analyst on accept', e)
    }
  }

  // Conclude trade idea lifecycle ONLY when no other portfolios are still
  // pending a decision. For multi-portfolio ideas this prevents the first
  // PM's accept from prematurely dropping the card off the kanban for
  // other PMs whose decisions are still pending.
  //
  // Errors here are logged loudly. We do NOT throw — the accepted_trade
  // already exists and the per-portfolio track is updated; failing to
  // advance the global status is recoverable.
  const fanIn = await resolveIdeaAfterDecision({
    tradeQueueItemId: decisionRequest.trade_queue_item_id,
    outcome: 'executed',
    context,
    note: 'All portfolios resolved — trade idea concluded after approval',
  })

  /*
   * A failed conclusion is reported, not swallowed.
   *
   * The accepted trade exists and the decision is recorded, so this must not
   * throw — losing a committed decision because a kanban card did not move
   * would be far worse. But the previous `console.error` meant the only
   * trace lived in a browser tab nobody had open: a real production accept
   * left the idea sitting in `ready_to_recommend` with no database record of
   * why. The result is attached to the returned trade so the caller can tell
   * the PM, and so a test can assert on it.
   */
  if (fanIn.status === 'failed') {
    console.error('[AcceptedTrade] Idea not concluded after approval:', fanIn.reason)
  }

  return { ...trade, fanIn }
}

export interface BulkPromoteParams {
  variantIds: string[]
  portfolioId: string
  context: ActionContext
}

export async function bulkPromoteFromSimulation(
  params: BulkPromoteParams
): Promise<AcceptedTradeWithJoins[]> {
  const { variantIds, portfolioId, context } = params

  // Fetch variants with computed values
  const { data: variants, error: fetchError } = await supabase
    .from('lab_variants')
    .select('*, asset:assets(id, symbol, company_name, sector)')
    .in('id', variantIds)

  if (fetchError || !variants) throw fetchError || new Error('Failed to fetch variants')

  /*
   * ── F-003b: every variant is checked BEFORE any row is written ──────────
   *
   * This loop used to read `variant.computed as any` and spread it through
   * `?? null`, so a variant that had never been sized became a committed
   * trade carrying an instruction and no quantity. One such row is in
   * production: MSFT, source `simulation`, sizing_input "+0.5", target_shares
   * / delta_shares / price_at_acceptance all NULL, sitting in `in_progress`.
   * It can never execute -- `apply_trade_to_holdings` writes nothing without
   * a share quantity -- and nothing said so.
   *
   * The shared price gate cannot catch it: it returns early when a row moves
   * no position, which is correct for the Inbox and ad-hoc rows it protects.
   * So the refusal is here, where a promotion is specifically the act of
   * committing an ALREADY RESOLVED number.
   *
   * Validated in FULL before the first insert, not per iteration. The old
   * loop created rows one at a time, so a batch of eight whose third variant
   * was unsized would have committed two trades, archived nothing, and thrown
   * -- leaving the PM with a half-promoted simulation and no way to tell
   * which half. All-or-nothing needs no database transaction here, only the
   * discipline of checking everything first.
   */
  /*
   * Cast the ROW once, not each property.
   *
   * These rows come back typed `never` -- the repo's ungenerated Supabase
   * types -- which is why the line below already read `variant.asset` through
   * a row cast. Reading four more fields off `never` would have added four
   * errors to the repo-wide count for no benefit, so the shape is declared
   * once here and every read goes through it.
   */
  type VariantRow = {
    id: string
    asset_id: string
    portfolio_id: string | null
    action: string
    sizing_input: string | null
    sizing_spec: unknown
    computed: unknown
    trade_queue_item_id: string | null
    proposal_id: string | null
    asset?: { symbol?: string } | null
  }
  const rows = variants as unknown as VariantRow[]

  const refusals: PromotionRefusal[] = []
  const plan: { row: VariantRow; sizing: ReturnType<typeof assessPromotionSizing> }[] = []

  for (const row of rows) {
    const symbol = row.asset?.symbol ?? null
    const verdict = assessPromotionSizing(
      {
        id: row.id,
        assetSymbol: symbol,
        sizingInput: row.sizing_input,
        portfolioId: row.portfolio_id,
        computed: row.computed,
      },
      portfolioId,
    )
    if (!verdict.promotable) {
      refusals.push({ variantId: row.id, assetSymbol: symbol, reasons: verdict.reasons })
    }
    plan.push({ row, sizing: verdict })
  }

  // Nothing is written, nothing is archived, no idea is advanced.
  if (refusals.length > 0) throw new UnresolvedSizingError(refusals)

  const results: AcceptedTradeWithJoins[] = []

  for (const { row, sizing: verdict } of plan) {
    // Narrowed by the refusal check above; every entry is promotable here.
    if (!verdict.promotable) continue
    const computed = verdict.sizing
    const trade = await createAcceptedTrade({
      portfolio_id: portfolioId,
      asset_id: row.asset_id,
      action: row.action as TradeAction,
      sizing_input: row.sizing_input ?? undefined,
      sizing_spec: row.sizing_spec as never,
      // Typed, and each already asserted present by `assessPromotionSizing`.
      // No `?? null` left to stand in for "this was never resolved".
      target_weight: computed.targetWeight,
      target_shares: computed.targetShares,
      delta_weight: computed.deltaWeight,
      delta_shares: computed.deltaShares,
      notional_value: computed.notionalValue,
      price_at_acceptance: computed.priceUsed,
      /*
       * Provenance stored on the variant when it was sized, replayed here.
       *
       * `allow_stale_basis` is NOT set. A promotion commits a number the
       * pipeline resolved at simulation time, and if that number has since
       * become unverifiable the right answer is to re-size, not to book it.
       * Twenty of the twenty-one active variants in production carry prices
       * from before the October recovery, so this will refuse some of them
       * loudly -- which is the intended behaviour, and the reason a variant
       * carries its own `price_as_of` rather than being re-dated on promote.
       */
      price_basis: computed.priceBasis as PriceBasis,
      price_as_of: computed.priceAsOf,
      // `VariantRow` above is the row cast this used to do inline.
      asset_symbol: row.asset?.symbol ?? null,
      source: 'simulation',
      lab_variant_id: row.id,
      trade_queue_item_id: row.trade_queue_item_id ?? undefined,
      proposal_id: row.proposal_id ?? undefined,
      accepted_by: context.actorId,
      /*
       * PHASE ONE: insert only. No shares move, no cash moves.
       *
       * This is what makes the batch atomic in the way that matters. The
       * previous loop inserted a trade and immediately applied it to
       * holdings, so a failure on insert 2 of 3 left insert 1's shares and
       * cash moved with no second half -- measured, and now covered by
       * `promotion-refuses-unresolved-sizing.test.ts`.
       */
      defer_holdings_apply: true,
    })
    results.push(trade)
  }

  /*
   * PHASE TWO. Every insert succeeded, so there is no longer a later
   * statement that can fail and strand a half-applied batch. Only now does
   * money move and only now is an idea advanced.
   *
   * A failure WITHIN this phase is the already-handled single-trade case:
   * `finalizeTradeForHoldingsSource` catches a refused apply, leaves the
   * trade at `not_started` and records the reason on `execution_note`. The
   * decision survives, visibly unexecuted. That is a recoverable state; a
   * half-moved book is not.
   */
  for (let i = 0; i < results.length; i++) {
    const row = plan[i].row
    const { trade: finalized } = await finalizeTradeForHoldingsSource(
      results[i],
      context.actorId,
      EXECUTION_ORIGIN.observed,
      null,
    )
    results[i] = finalized

    // Conclude trade idea if linked
    if (row.trade_queue_item_id) {
      try {
        await moveTradeIdea({
          tradeId: row.trade_queue_item_id,
          target: { stage: FINAL_STAGE, outcome: 'executed' },
          context,
          note: 'Trade promoted from simulation → Trade Book',
        })
      } catch (e) {
        console.warn(`[AcceptedTrade] Failed to advance idea ${row.trade_queue_item_id}:`, e)
      }
    }
  }

  // Archive promoted variants and their simulation_trades from simulation.
  // This removes them from the Trade Lab view so the simulation reverts
  // to baseline for those assets. Committed trades live in Trade Book.
  //
  // ARCHIVED, not deleted. The insert above set `lab_variant_id: variant.id`
  // and `source: 'simulation'`; the FK is ON DELETE SET NULL, so deleting the
  // variant here erased the link in the same loop that wrote it. Measured on
  // production 2026-11-15: 0 of 53 accepted trades carry a variant id,
  // including all 10 whose source is 'simulation'.
  const promotedAssetIds = rows.map(r => r.asset_id)
  for (const variantId of variantIds) {
    try {
      await archiveCommittedVariant(variantId, context)
    } catch (e) {
      console.warn(`[AcceptedTrade] Failed to archive variant ${variantId}:`, e)
    }
  }

  // Clean up simulation_trades for promoted assets
  if (promotedAssetIds.length > 0) {
    // Find the simulation_id from the lab's simulation
    const { data: simData } = await supabase
      .from('simulations')
      .select('id')
      .eq('trade_lab_id', variants[0]?.lab_id)
      .eq('is_active', true)
      .limit(1)
      .single()

    if (simData?.id) {
      await supabase
        .from('simulation_trades')
        .delete()
        .eq('simulation_id', simData.id)
        .in('asset_id', promotedAssetIds)
    }
  }

  // Holdings application + execution_status finalization is handled inside
  // createAcceptedTrade → finalizeTradeForHoldingsSource, gated on the
  // portfolio's holdings_source. No explicit apply needed here.

  return results
}

/**
 * Apply a single committed trade to portfolio_holdings + the latest
 * snapshot positions (paper trading).
 *
 * Semantics:
 * - target_shares set → upsert holding with that absolute share count
 * - delta_shares set  → adjust existing holding by delta
 * - no share data     → no-op (return silently)
 * - final shares ≤ 0  → remove the holding (full exit)
 *
 * Called from createAcceptedTrade after the insert, gated on the
 * portfolio's holdings_source. Errors are caught by the caller
 * (finalizeTradeForHoldingsSource) so a failure here does not roll back
 * the accepted_trade row — the trade still exists in the Trade Book and
 * can be reconciled manually.
 */
interface ApplyTradeResult {
  sharesBefore: number
  sharesAfter: number
  priceUsed: number
  applied: boolean
}

async function applyTradeToHoldings(
  portfolioId: string,
  trade: AcceptedTradeWithJoins
): Promise<ApplyTradeResult> {
  const price = trade.price_at_acceptance || 0
  const assetId = trade.asset_id

  /*
   * ── portfolio_holdings (daily view) ──
   *
   * One RPC, not four statements.
   *
   * This used to read (portfolio, asset, CURRENT_DATE) and insert a row when
   * it found nothing — which on the first trade of any day it always does.
   * The result was a dated snapshot containing only the traded position, with
   * every other holding left behind on the previous date. `latestSnapshotRows`
   * then correctly returned that one row as "current holdings", so the traded
   * name read 100% and everything else looked newly opened at 0%.
   *
   * Rolling the prior date forward first is the fix, and it cannot be done
   * from here: executeSimVariants commits a batch with Promise.all, so N
   * concurrent callers would each see an empty date and each clone it. The
   * carry-forward, the apply and the cash adjustment happen inside one
   * transaction behind a per-portfolio advisory lock instead.
   *
   * The RPC is SECURITY INVOKER, so every write it performs is still subject
   * to exactly the policies these client statements were subject to.
   */
  const { data: applied, error: applyError } = await supabase.rpc('apply_trade_to_holdings', {
    p_portfolio_id: portfolioId,
    p_asset_id: assetId,
    p_target_shares: trade.target_shares ?? null,
    p_delta_shares: trade.delta_shares ?? null,
    p_price: price,
  })

  if (applyError) {
    throw new Error(
      `Failed to apply trade to holdings for asset ${assetId} in portfolio ${portfolioId}: ${applyError.message}`,
    )
  }

  const result = (applied ?? {}) as {
    shares_before?: number
    shares_after?: number
    applied?: boolean
  }
  const sharesBefore = Number(result.shares_before ?? 0)
  const sharesAfter = Number(result.shares_after ?? 0)

  if (result.applied === false) {
    // No share information on the trade — nothing was written.
    return { sharesBefore, sharesAfter: sharesBefore, priceUsed: price, applied: false }
  }

  const newShares = sharesAfter

  // ── portfolio_holdings_snapshots (keep latest snapshot in sync) ──
  try {
    const { data: latestSnapshot } = await supabase
      .from('portfolio_holdings_snapshots')
      .select('id')
      .eq('portfolio_id', portfolioId)
      .order('snapshot_date', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (!latestSnapshot) {
      return { sharesBefore, sharesAfter, priceUsed: price, applied: true }
    }

    // For snapshot positions we have to recompute delta against the snapshot,
    // not the daily holding, because the two can diverge.
    let snapNewShares: number | null = null
    if (trade.target_shares != null) {
      snapNewShares = trade.target_shares
    } else if (trade.delta_shares != null) {
      const { data: pos } = await supabase
        .from('portfolio_holdings_positions')
        .select('shares')
        .eq('snapshot_id', latestSnapshot.id)
        .eq('asset_id', assetId)
        .maybeSingle()
      snapNewShares = (pos?.shares ?? 0) + trade.delta_shares
    }
    if (snapNewShares == null) {
      return { sharesBefore, sharesAfter, priceUsed: price, applied: true }
    }

    if (snapNewShares <= 0) {
      await supabase
        .from('portfolio_holdings_positions')
        .delete()
        .eq('snapshot_id', latestSnapshot.id)
        .eq('asset_id', assetId)
    } else {
      await supabase.from('portfolio_holdings_positions').upsert(
        {
          snapshot_id: latestSnapshot.id,
          portfolio_id: portfolioId,
          asset_id: assetId,
          symbol: (trade as any).asset?.symbol || '',
          shares: snapNewShares,
          price,
          market_value: snapNewShares * price,
        },
        { onConflict: 'snapshot_id,symbol' }
      )
    }
  } catch (e) {
    console.warn('[PaperTrade] Failed to update snapshot positions:', e)
  }

  return { sharesBefore, sharesAfter, priceUsed: price, applied: true }
}

/**
 * Emit a portfolio_trade_events row for a paper/manual_eod execute.
 *
 * The Decision Accountability surface matches decisions against events
 * in `portfolio_trade_events`. For live_feed portfolios the event is
 * generated by the holdings-diff job when fills land. For paper and
 * manual_eod portfolios there is no feed — so we have to write the
 * event ourselves when the trade is applied, otherwise every Trade Lab
 * execute sits as "awaiting" in Outcomes forever.
 *
 * Action mapping (accepted_trades.action → trade_event_action):
 *  - sell + full exit (newShares == 0) → exit
 *  - sell / trim                       → trim
 *  - buy + no prior position           → initiate
 *  - buy / add                         → add
 *
 * Linked back to the trade idea via `linked_trade_idea_id` so the
 * accountability hook's `eventsByLinkedIdea` lookup finds it as an
 * explicit match.
 */
/**
 * Which direction an execution event records, from the shares that moved.
 *
 * Direction NEVER comes from `trade.action`. That is the IDEA's thesis word;
 * the trade is a weight move, and the two disagree whenever a position is
 * already heavier than the target a bullish idea asks for. A `buy` sized from
 * 6.14% down to 4.00% REDUCES the holding, and `action` still says `buy`.
 *
 * Reading the thesis word wrote `action_type='add'` on a row whose own
 * `quantity_delta` was -1674 (MSFT, 4800 -> 3126 shares, 2026-11-20). The
 * event contradicted itself, and any consumer trusting the typed action over
 * the delta sign had a real position change backwards.
 *
 * `sharesAfter - sharesBefore` is ground truth: it is what was applied to the
 * book. The endpoints then separate a full exit from a partial trim, and an
 * initiation from an add.
 *
 * Exported for `__tests__/execution-event-direction.test.ts`, which pins the
 * invariant that the returned type never disagrees with the sign of the delta
 * it is stored beside.
 */
export function executionActionType(
  { sharesBefore, sharesAfter }: { sharesBefore: number; sharesAfter: number },
): 'initiate' | 'add' | 'trim' | 'exit' {
  const delta = sharesAfter - sharesBefore
  if (delta < 0) return sharesAfter <= 0 ? 'exit' : 'trim'
  return sharesBefore <= 0 ? 'initiate' : 'add'
}

async function emitPaperTradeEvent(
  trade: AcceptedTradeWithJoins,
  apply: ApplyTradeResult,
  actorId: string,
  /**
   * Why we believe this executed. Defaults to `observed` — the app applied
   * the trade as book of record. The Inbox accept path passes `pmAssumed`,
   * because under the pilot contract nothing observed a fill; a PM decision
   * implied one. Same row shape, same holdings effect, honest label.
   */
  origin: string = EXECUTION_ORIGIN.observed,
): Promise<void> {
  if (!apply.applied) return

  const { sharesBefore, sharesAfter, priceUsed } = apply
  const delta = sharesAfter - sharesBefore
  if (delta === 0) return

  const actionType = executionActionType({ sharesBefore, sharesAfter })

  const mvBefore = sharesBefore * priceUsed
  const mvAfter = sharesAfter * priceUsed

  await insertExecutionEvent({
    portfolio_id: trade.portfolio_id,
    asset_id: trade.asset_id,
    source_type: origin === EXECUTION_ORIGIN.observed ? 'holdings_diff' : 'manual',
    action_type: actionType,
    event_date: new Date().toISOString().split('T')[0],
    quantity_before: sharesBefore,
    quantity_after: sharesAfter,
    quantity_delta: delta,
    market_value_before: mvBefore,
    market_value_after: mvAfter,
    /*
     * Only a genuinely observed apply was detected BY the system. An assumed
     * execution was caused by a person's decision and observed by nobody, so
     * it reports `false` and `source_type: 'manual'` — the table's existing
     * way of saying "a human put this here, we did not watch it happen".
     */
    detected_by_system: origin === EXECUTION_ORIGIN.observed,
    linked_trade_idea_id: trade.trade_queue_item_id ?? null,
    linked_decision_id: trade.decision_request_id ?? null,
    metadata: {
      origin,
      accepted_trade_id: trade.id,
      batch_id: (trade as any).batch_id ?? null,
    },
    // The rationale lives on accepted_trades.acceptance_note — no
    // separate trade_event_rationale capture is needed for paper
    // executes, so skip pending_rationale and go straight to complete.
    status: 'complete',
    created_by: actorId,
  })
}

/**
 * The one place an execution evidence row is written.
 *
 * Both grades of proof — observed and attested — go through here, so the
 * canonical row has a single shape and a single writer.
 */
async function insertExecutionEvent(row: Record<string, unknown>): Promise<void> {
  const { error } = await supabase.from('portfolio_trade_events').insert(row)
  if (error) throw error
}

// ---------------------------------------------------------------------------
// Execution evidence
// ---------------------------------------------------------------------------

/*
 * `portfolio_trade_events` is the canonical record that a trade executed.
 * Two things can produce one, and they are not interchangeable:
 *
 *   OBSERVED  — the system applied the trade to holdings itself and watched
 *               the position change. `source_type: 'holdings_diff'`,
 *               `detected_by_system: true`.
 *   ATTESTED  — a PM or trader states that the trade was executed away from
 *               the app, on a manual_eod book where fills arrive by EOD
 *               upload. `source_type: 'manual'`, `detected_by_system: false`.
 *
 * Both are evidence of execution. Only the first is evidence that THIS
 * application moved the numbers, which is what reversal depends on — see
 * `hasSystemAppliedEvidence`. The enum already carried both values
 * ('holdings_diff' and 'manual'), so no schema change was needed to tell
 * them apart.
 */
export const EXECUTION_ORIGIN = {
  observed: 'paper_execute',
  attested: 'trader_attested',
  /**
   * PILOT POLICY: the PM approved, so we assume it filled.
   *
   * Tesseract has no OMS/EMS/broker integration. For the pilot, a PM's
   * "Approve & Execute" is treated as sufficient cause to move the modeled
   * book — but that assumption is written down rather than hidden. This row
   * says "no system and no human observed a fill; a decision implied one."
   *
   * It is deliberately NOT `paper_execute`: that value means the app applied
   * the trade and watched the position change as the book of record. And it
   * is deliberately not `trader_attested`: nobody attested anything.
   *
   * The whole point is the upgrade path. When broker confirmation exists,
   * these rows are trivially separable from real fills — by provenance, not
   * by guessing from timestamps.
   */
  pmAssumed: 'pm_assumed_execution',
  /**
   * An authority outside Tesseract says the shares changed hands.
   *
   * **Nothing writes this.** There is no OMS/EMS/broker integration, no
   * ingestion path that could produce it, and zero such rows in production.
   * It is declared anyway, for one reason: the grade it maps to is the only
   * one entitled to say a trade really happened in the market, and without a
   * name of its own that claim gets made by `paper_execute` — which means
   * nothing more than that our own arithmetic moved the model book.
   *
   * Deliberately NOT in `SYSTEM_APPLIED_ORIGINS`. A broker confirmation says
   * a fill occurred at the desk; it says nothing about whether this
   * application incremented holdings, so a revert must not subtract on the
   * strength of it. If a confirmation path is ever built, whether it also
   * applies holdings is a decision to make there, explicitly, and to record
   * on the row it writes.
   */
  brokerConfirmed: 'broker_confirmed',
} as const

/**
 * Origins where THIS application moved the holdings.
 *
 * `pm_assumed_execution` belongs here and `trader_attested` does not, and
 * the distinction is about mechanics, not credibility. An attested execution
 * happened at the desk, so our holdings were never incremented by it. An
 * assumed execution ran through `apply_trade_to_holdings` exactly like an
 * observed one — the app added those shares, so the app must take them back
 * on revert. Leaving `pmAssumed` out of this set would strand a position
 * that a revert is supposed to remove.
 */
const SYSTEM_APPLIED_ORIGINS: readonly string[] = [
  EXECUTION_ORIGIN.observed,
  EXECUTION_ORIGIN.pmAssumed,
]

/** Every execution evidence row recorded against a trade. */
async function executionEvidenceFor(tradeId: string): Promise<Array<{ origin: string }>> {
  const { data, error } = await supabase
    .from('portfolio_trade_events')
    .select('metadata')
    .eq('metadata->>accepted_trade_id', tradeId)

  if (error) {
    // Treat an unreadable evidence table as "no proof". Callers use this to
    // decide whether to mutate holdings; failing closed is the safe side.
    console.warn('[AcceptedTrade] Could not read execution evidence', error)
    return []
  }
  return ((data ?? []) as Array<{ metadata: { origin?: string } | null }>)
    .map(r => ({ origin: r.metadata?.origin ?? '' }))
}

/**
 * Did THIS application apply the trade to holdings?
 *
 * The gate for reversal. An attested execution happened at the desk, so the
 * app's holdings were never incremented by it and must not be decremented
 * on revert — the next EOD upload is what carries that reality. Reversing
 * on attested evidence would subtract a position the app never added.
 */
async function hasSystemAppliedEvidence(tradeId: string): Promise<boolean> {
  return (await executionEvidenceFor(tradeId)).some(e => SYSTEM_APPLIED_ORIGINS.includes(e.origin))
}

/**
 * Record that a human states this trade was executed away from the app.
 *
 * Writes the same canonical row the observed path writes, with provenance
 * that keeps the two distinguishable forever. Returns false when the trade
 * cannot support the claim — an execution nobody can size is not evidence,
 * and the observed path already declines to write a zero-delta row for the
 * same reason.
 *
 * Idempotent: a trade that already carries evidence does not get a second
 * row, so a retried or repeated completion cannot double-count.
 */
async function emitAttestedExecutionEvent(
  trade: AcceptedTradeWithJoins,
  actorId: string,
): Promise<boolean> {
  /*
   * Idempotent on REAL evidence; an assumption does not count as evidence.
   *
   * This used to return on any existing row. Under the pilot that is wrong
   * in one direction: an accept writes a `pm_assumed_execution` row
   * immediately, so a trader who later confirms the actual fill would have
   * been told "already evidenced" and their attestation never recorded —
   * the assumption permanently crowding out the fact it was standing in for.
   *
   * It is still right in the other direction. An OBSERVED execution means
   * the system applied the trade and watched it; a later attestation adds
   * nothing and would double-record. A second ATTESTATION is the
   * double-click this guard was written for. So both of those still
   * suppress, and only the pilot's assumption yields to the real thing.
   */
  const existing = await executionEvidenceFor(trade.id)
  if (existing.some(e => e.origin !== EXECUTION_ORIGIN.pmAssumed)) {
    return true
  }

  // What the trader is attesting moved. Read the current position so the
  // row states before/after rather than a bare delta.
  const { data: holding } = await supabase
    .from('portfolio_holdings')
    .select('shares')
    .eq('portfolio_id', trade.portfolio_id)
    .eq('asset_id', trade.asset_id)
    .order('date', { ascending: false })
    .limit(1)
    .maybeSingle()

  const sharesBefore = Number((holding as { shares?: number } | null)?.shares ?? 0)
  const delta = trade.delta_shares != null
    ? Number(trade.delta_shares)
    : trade.target_shares != null
      ? Number(trade.target_shares) - sharesBefore
      : null

  if (delta == null || delta === 0) return false

  const sharesAfter = sharesBefore + delta
  const action = trade.action as TradeAction
  let actionType: 'initiate' | 'add' | 'trim' | 'exit'
  if (action === 'sell' || action === 'trim') {
    actionType = sharesAfter <= 0 ? 'exit' : 'trim'
  } else if (action === 'buy') {
    actionType = sharesBefore <= 0 ? 'initiate' : 'add'
  } else {
    actionType = 'add'
  }

  const price = trade.price_at_acceptance != null ? Number(trade.price_at_acceptance) : null

  await insertExecutionEvent({
    portfolio_id: trade.portfolio_id,
    asset_id: trade.asset_id,
    // 'manual' and detected_by_system:false are the standing way this table
    // says "a person entered this, the system did not see it happen".
    source_type: 'manual',
    action_type: actionType,
    event_date: new Date().toISOString().split('T')[0],
    quantity_before: sharesBefore,
    quantity_after: sharesAfter,
    quantity_delta: delta,
    market_value_before: price != null ? sharesBefore * price : null,
    market_value_after: price != null ? sharesAfter * price : null,
    detected_by_system: false,
    linked_trade_idea_id: trade.trade_queue_item_id ?? null,
    linked_decision_id: trade.decision_request_id ?? null,
    metadata: {
      origin: EXECUTION_ORIGIN.attested,
      accepted_trade_id: trade.id,
      batch_id: (trade as any).batch_id ?? null,
      attested_by: actorId,
    },
    status: 'complete',
    created_by: actorId,
  })
  return true
}

export async function createAdHocAcceptedTrade(params: {
  portfolioId: string
  assetId: string
  action: TradeAction
  sizingInput?: string
  note?: string
  context: ActionContext
}): Promise<AcceptedTradeWithJoins> {
  return createAcceptedTrade({
    portfolio_id: params.portfolioId,
    asset_id: params.assetId,
    action: params.action,
    sizing_input: params.sizingInput || null,
    source: 'adhoc',
    accepted_by: params.context.actorId,
    acceptance_note: params.note || null,
  })
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

/**
 * The trader workflow: a human moves a trade through execution by hand.
 *
 * Marking a trade 'complete' here is an ATTESTATION — the person is stating
 * that the trade executed away from the app, which is the normal shape of a
 * manual_eod book where fills arrive by EOD upload. It is not a PM decision,
 * and it is not the system observing a position change.
 *
 * Before this, completing a trade flipped `execution_status` and nothing
 * else: no holdings moved, no `portfolio_trade_events` row was written, no
 * memory event was emitted. Three surfaces then read the bare status and
 * said "Executed" while Decision Accountability — which reads evidence —
 * correctly said "Pending". The status was a claim with nothing behind it.
 *
 * Now the attestation writes the canonical evidence row first, and the
 * status flip only happens if that succeeded. Completion is refused for a
 * trade nobody can size, because an execution with no quantity is not
 * evidence of anything; such a trade can still be cancelled, or corrected
 * with real sizing.
 *
 * The ordering matters and matches `finalizeTradeForHoldingsSource`: record
 * the proof, then make the claim.
 */
export async function updateExecutionStatus(
  id: string,
  status: ExecutionStatus,
  note: string | null,
  context: ActionContext
): Promise<AcceptedTradeWithJoins> {
  const now = new Date().toISOString()
  const updates: Record<string, unknown> = {
    execution_status: status,
    execution_note: note,
    updated_at: now,
  }

  let attested = false
  if (status === 'in_progress') {
    /*
     * ── The gate this transition never had ────────────────────────────────
     *
     * `'complete'` below has always been gated on evidence and `'cancelled'`
     * has always released the name. `'in_progress'` stamped
     * `execution_started_at` and `executed_by` unconditionally, so a PM could
     * assert that execution had BEGUN on a trade that `'complete'` will then
     * refuse forever -- leaving the row permanently `in_progress` / `pending`
     * while it holds the `idx_accepted_trades_unique_open` slot for its
     * (portfolio, asset). That is the production MSFT row
     * `c743234e-20a2-490a-a891-ce17f1846e5b`, which has been in that state
     * since 2026-11-30 18:14:33.
     *
     * Read BEFORE the update, so a refused transition causes zero writes --
     * no row change, no `execution_started_at`, and no auto-comment claiming
     * a status change that did not happen. `assertExecutionTransition` throws
     * `ExecutionTransitionError`, which the Trade Book surfaces by kind
     * rather than by string-matching the message.
     *
     * A read failure refuses too. The alternative is to proceed on an unread
     * row, which is how an ungated transition looked in the first place.
     */
    const { data: subject, error: readError } = await supabase
      .from('accepted_trades')
      .select(TRADE_SELECT)
      .eq('id', id)
      .single()

    if (readError || !subject) throw readError || new Error('Trade not found')
    assertExecutionTransition(
      subject as unknown as AcceptedTradeWithJoins,
      'in_progress',
    )

    updates.execution_started_at = now
    updates.executed_by = context.actorId
  } else if (status === 'cancelled') {
    /*
     * Cancelling must RELEASE the name, not just relabel the row.
     *
     * `idx_accepted_trades_unique_open` keys on
     * `is_active = true AND execution_status <> 'complete'`, and
     * `'cancelled' <> 'complete'`. So a cancelled trade left active went on
     * occupying the one-open-trade slot for that (portfolio, asset) — for
     * good. Cancellation was the documented escape hatch for a trade that
     * cannot execute ("such a trade can still be cancelled", above) and it
     * did not actually free anything: the next recommendation on the name
     * still failed on the unique index.
     *
     * `is_active = false` is the existing terminal marker — the same one
     * revert uses — so lineage is preserved rather than deleted. The row
     * keeps its decision_request_id, its sizing and its history; it simply
     * stops being an OPEN commitment, which it no longer is.
     */
    updates.is_active = false
  } else if (status === 'complete') {
    const { data: existing, error: readError } = await supabase
      .from('accepted_trades')
      .select(TRADE_SELECT)
      .eq('id', id)
      .single()

    if (readError || !existing) throw readError || new Error('Trade not found')
    const trade = existing as unknown as AcceptedTradeWithJoins

    const evidenced = await emitAttestedExecutionEvent(trade, context.actorId)
    if (!evidenced) {
      throw new Error(
        'This trade cannot be marked executed: it has no executable share '
        + 'quantity, so there is nothing to record as having been traded. '
        + 'Add sizing with a correction, or cancel it.',
      )
    }
    attested = true

    updates.execution_completed_at = now
    updates.executed_by = context.actorId
  }

  const { data, error } = await supabase
    .from('accepted_trades')
    .update(updates)
    .eq('id', id)
    .select(TRADE_SELECT)
    .single()

  if (error) throw error

  /*
   * The memory event is emitted from the evidence, never from the status.
   *
   * `provenance` carries which KIND of proof this was, so the Spine never
   * implies it observed something a person asserted. Dedupe is on the trade
   * id, so a trade already evidenced by the observed path cannot gain a
   * second execution event here.
   */
  if (attested) {
    const row = data as unknown as AcceptedTradeWithJoins
    const organizationId = await resolveOrganizationIdForPortfolio(row.portfolio_id)
    if (organizationId) {
      await recordExecutionRecorded({
        organizationId,
        actorId: context.actorId,
        acceptedTradeId: id,
        portfolioId: row.portfolio_id,
        assetId: row.asset_id,
        decisionRequestId: row.decision_request_id ?? null,
        tradeQueueItemId: row.trade_queue_item_id ?? null,
        proposalId: (row as any).proposal_id ?? null,
        action: row.action as TradeAction,
        provenance: 'attested:trader',
      })
    }
  }

  // Auto-comment
  await addComment(id, context.actorId, {
    content: `Execution status → ${status}${note ? `: ${note}` : ''}`,
    comment_type: 'execution_update',
    metadata: { status, actor: context.actorName },
  })

  return data as unknown as AcceptedTradeWithJoins
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

export async function addComment(
  tradeId: string,
  userId: string,
  input: {
    content: string
    comment_type?: string
    metadata?: Record<string, unknown>
  }
): Promise<AcceptedTradeComment> {
  const { data, error } = await supabase
    .from('accepted_trade_comments')
    .insert({
      accepted_trade_id: tradeId,
      user_id: userId,
      content: input.content,
      comment_type: input.comment_type || 'note',
      metadata: input.metadata || {},
    })
    .select(COMMENT_SELECT)
    .single()

  if (error) throw error
  const row = data as unknown as AcceptedTradeComment
  // Attach display info with a separate lookup (see getComments for why
  // we don't use a PostgREST embed here).
  const { data: userRow } = await supabase
    .from('users')
    .select('id, email, first_name, last_name')
    .eq('id', userId)
    .maybeSingle()
  return { ...row, user: (userRow ?? undefined) as AcceptedTradeComment['user'] }
}

export async function getComments(tradeId: string): Promise<AcceptedTradeComment[]> {
  const { data, error } = await supabase
    .from('accepted_trade_comments')
    .select(COMMENT_SELECT)
    .eq('accepted_trade_id', tradeId)
    .order('created_at', { ascending: true })

  if (error) throw error
  const rows = (data as unknown as AcceptedTradeComment[]) || []
  if (rows.length === 0) return rows

  // Attach display info by looking up public.users in a second round
  // trip. Doing this client-side avoids a PostgREST embed that breaks
  // when the FK on accepted_trade_comments.user_id points at auth.users
  // instead of public.users.
  const userIds = Array.from(new Set(rows.map((r) => r.user_id).filter(Boolean)))
  if (userIds.length === 0) return rows
  const { data: users } = await supabase
    .from('users')
    .select('id, email, first_name, last_name')
    .in('id', userIds)
  const byId = new Map((users || []).map((u) => [u.id as string, u]))
  return rows.map((r) => ({
    ...r,
    user: byId.get(r.user_id) as AcceptedTradeComment['user'],
  }))
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export async function findAcceptedTradeForDecisionRequest(
  decisionRequestId: string
): Promise<string | null> {
  const { data, error } = await supabase
    .from('accepted_trades')
    .select('id')
    .eq('decision_request_id', decisionRequestId)
    .eq('is_active', true)
    .limit(1)
    .maybeSingle()

  if (error) return null
  return data?.id ?? null
}

// ---------------------------------------------------------------------------
// Trade Batches — pure grouping/context objects.
// Trade Book is post-decision. Batches group trades that were committed together.
// They do not gate execution or imply review/approval workflow.
// ---------------------------------------------------------------------------

import type { TradeBatch } from '../../types/trading'

export async function createTradeBatch(params: {
  portfolioId: string
  name?: string
  description?: string
  sourceType: 'inbox' | 'simulation' | 'adhoc' | 'mixed'
  createdBy: string
}): Promise<TradeBatch> {
  const { data, error } = await supabase
    .from('trade_batches')
    .insert({
      portfolio_id: params.portfolioId,
      name: params.name || null,
      description: params.description || null,
      source_type: params.sourceType,
      created_by: params.createdBy,
    })
    .select()
    .single()

  if (error) throw error
  return data as TradeBatch
}

export async function getTradeBatchesForPortfolio(
  portfolioId: string
): Promise<TradeBatch[]> {
  const { data, error } = await supabase
    .from('trade_batches')
    .select()
    .eq('portfolio_id', portfolioId)
    .eq('status', 'active')
    .order('created_at', { ascending: false })

  if (error) throw error
  return (data as TradeBatch[]) || []
}

/**
 * Bulk promote from simulation into a named batch.
 * Creates a trade_batch, then creates accepted_trades linked to it.
 */
export async function bulkPromoteWithBatch(params: {
  variantIds: string[]
  portfolioId: string
  batchName?: string
  context: ActionContext
}): Promise<{ batch: TradeBatch; trades: AcceptedTradeWithJoins[] }> {
  // Create the batch first
  const batch = await createTradeBatch({
    portfolioId: params.portfolioId,
    name: params.batchName || `Promoted ${new Date().toLocaleDateString()}`,
    sourceType: 'simulation',
    createdBy: params.context.actorId,
  })

  // Fetch variants
  const { data: variants, error: fetchError } = await supabase
    .from('lab_variants')
    .select('*, asset:assets(id, symbol, company_name, sector)')
    .in('id', params.variantIds)

  if (fetchError || !variants) throw fetchError || new Error('Failed to fetch variants')

  const results: AcceptedTradeWithJoins[] = []
  for (const variant of variants) {
    const computed = variant.computed as any
    const trade = await createAcceptedTrade({
      portfolio_id: params.portfolioId,
      asset_id: variant.asset_id,
      action: variant.action,
      sizing_input: variant.sizing_input,
      sizing_spec: variant.sizing_spec,
      target_weight: computed?.target_weight ?? null,
      target_shares: computed?.target_shares ?? null,
      delta_weight: computed?.delta_weight ?? null,
      delta_shares: computed?.delta_shares ?? null,
      notional_value: computed?.notional_value ?? null,
      price_at_acceptance: computed?.price_used ?? null,
      // Same rule as `bulkPromoteFromSimulation`: the variant's own recorded
      // provenance, and no stale allowance. A batch promote is still a
      // promote.
      price_basis: computed?.price_basis ?? null,
      price_as_of: computed?.price_as_of ?? null,
      // Cast the ROW, not the property: these rows come back typed `never`
      // (the repo's ungenerated Supabase types), so reading `variant.asset`
      // directly would add to the repo-wide error count for no benefit.
      asset_symbol: (variant as { asset?: { symbol?: string } | null }).asset?.symbol ?? null,
      source: 'simulation',
      lab_variant_id: variant.id,
      trade_queue_item_id: variant.trade_queue_item_id,
      proposal_id: variant.proposal_id,
      accepted_by: params.context.actorId,
      batch_id: batch.id,
    })
    results.push(trade)

    // Conclude linked trade idea — outcome only advances via accepted_trade creation
    if (variant.trade_queue_item_id) {
      try {
        await moveTradeIdea({
          tradeId: variant.trade_queue_item_id,
          target: { stage: FINAL_STAGE, outcome: 'accepted' },
          context: params.context,
          note: 'Trade promoted from simulation → Trade Book',
        })
      } catch (e) {
        console.warn(`[AcceptedTrade] Failed to advance idea ${variant.trade_queue_item_id}:`, e)
      }
    }
  }

  // Archive promoted variants from simulation. Not deleted: the insert above
  // set `lab_variant_id: variant.id`, and the FK is ON DELETE SET NULL, so a
  // delete here erases this trade's only link to the line that produced it.
  for (const variantId of params.variantIds) {
    try {
      await archiveCommittedVariant(variantId, params.context)
    } catch (e) {
      console.warn(`[AcceptedTrade] Failed to archive variant ${variantId}:`, e)
    }
  }

  return { batch, trades: results }
}
