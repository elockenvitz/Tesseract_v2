/**
 * Execute Sim Variants Service
 *
 * The unified pipeline for committing Trade Lab sim variants to the
 * Trade Book (`accepted_trades`).
 *
 * Replaces the older "Create Trade Sheet" CTA as the primary execute action.
 * Trade Sheets remain available as snapshot artifacts for sharing, but they
 * are no longer the unit of execution.
 *
 * For each variant the pipeline must:
 *
 *   A. **Has a linked pending DR** (via proposal_id or decision_request_id)
 *      → mark the DR accepted, insert accepted_trade pointing to it.
 *
 *   B. **Has a trade_queue_item but no pending DR** (logged idea, no
 *      analyst recommendation yet) → create a self-proposed DR
 *      (requester = decider = current PM) with status='accepted', then
 *      insert accepted_trade.
 *
 *   C. **Ad-hoc** (no linked queue item) → create a trade_queue_item from
 *      the variant's asset, then a self-proposed DR, then accepted_trade.
 *
 * All rows produced in a single Execute click share an `executed_at`
 * timestamp and a `trade_batch_id`. The batch carries an optional name
 * provided by the PM ("Rebalance round 1"), per the design (option C-iii).
 *
 * Holdings-source behavior is delegated to `createAcceptedTrade`'s built-in
 * `finalizeTradeForHoldingsSource`:
 *   - paper / manual_eod  → auto-applies to holdings, marks reconciled
 *   - live_feed           → leaves trade pending L1 reconciliation
 *
 * On success, the variants are deleted from `lab_variants` (and thus from
 * the sim table) so the PM can immediately start a new working set on top
 * of the new pro-forma baseline.
 */

import { supabase } from '../supabase'
import { FINAL_STAGE } from '../ideas/stage-model'
import { parseSizingInput } from '../trade-lab/sizing-parser'
import { nearlyEqual } from '../mobile/exploration'
import { assertBookablePrice } from '../market-data/sizing-price'
import { fetchUnappliedEvents } from '../market-data/unapplied-events'
import { latestSnapshotRows } from '../holdings/latest-snapshot'
import {
  assessCorporateActionGate,
  sizingKindOf,
  type CorporateActionGateDecision,
} from '../portfolio/corporate-action-gate'
import {
  recordDecisionRecorded,
  recordRecommendationSubmitted,
  resolveOrganizationIdForPortfolio,
} from '../memory/lifecycle-events'
import { captureRecommendationVersion } from '../recommendations/recommendation-version'
import { createAcceptedTrade, type CreateAcceptedTradeInput } from './accepted-trade-service'
import { upsertProposal } from './trade-lab-service'
import { archiveCommittedVariant } from './intent-variant-service'
import { resolveIdeaAfterDecision, type FanInResult } from '../decisions/decision-fan-in'
import type {
  IntentVariantWithDetails,
  AcceptedTradeWithJoins,
  ActionContext,
  TradeAction,
  TradeBatch,
  TradeSizingMode,
  ComputedValues,
} from '../../types/trading'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ExecuteSimVariantsParams {
  /** Variants to commit, in the order the PM wants them executed. */
  variants: IntentVariantWithDetails[]
  /** Portfolio they all belong to. Asserted to match every variant. */
  portfolioId: string
  /** Optional batch name (e.g. "Morning rebalance"). */
  batchName?: string | null
  /** Optional batch description. */
  batchDescription?: string | null
  /** PM acting on the execute. */
  context: ActionContext
  /**
   * That a person explicitly reviewed an UNVERIFIED valuation before
   * executing.
   *
   * ── Why this parameter has to exist ───────────────────────────────────
   *
   * Without it, Trade Lab Execute stops working entirely whenever the
   * corporate-action registry cannot be reached. That is not hypothetical:
   * the batched registry RPC ships in migration 20261211190000, which is
   * NOT applied, so today the registry answers nothing and every execution
   * would be refused.
   *
   * A safeguard that turns the product off does not survive. It gets
   * deleted, or routed around, and the next version of this rule is a flag
   * someone sets to get work done. So the honest reading of "require
   * explicit review at commitment" is a review a person can actually give.
   *
   * It cannot widen anything: the gate consults it only in the branch where
   * the registry gave no answer, and it has no effect on a security with a
   * verified unapplied action or a weight-based commit against a short book
   * total. Those come from this service's own registry read.
   */
  acknowledgedUnverified?: boolean
  /** Optional per-variant reason/rationale. Keys are variant IDs. The
   *  string lands on accepted_trade.acceptance_note for each committed
   *  trade, so the context is permanent on the Trade Book row and the
   *  Outcomes surface. Missing / empty entries fall back to the
   *  variant's existing notes, then null. */
  reasonsByVariantId?: Record<string, string>
}

export interface ExecuteSimVariantsResult {
  batch: TradeBatch
  trades: AcceptedTradeWithJoins[]
  /** Variants that failed to commit (e.g. missing sizing). One entry per failure. */
  failures: Array<{ variantId: string; symbol: string; reason: string }>
  /**
   * Resolves when the post-commit background work has finished: the
   * pro-forma fold into every active simulation's `baseline_holdings`, the
   * `simulation_trades` cleanup and the variant deletes.
   *
   * The commit itself is already durable when this result is returned — this
   * is only about the derived simulation state. A caller that then writes
   * `baseline_holdings` itself MUST await this first, or the two writers race
   * on one JSONB column and the loser's value is what the user sees. Never
   * rejects: the background task catches its own failures.
   */
  settled: Promise<void>
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Determine the trade source bucket for a variant. Maps to the
 * `accepted_trades.source` enum.
 */
function classifyVariantSource(v: IntentVariantWithDetails): 'inbox' | 'simulation' | 'adhoc' {
  if (v.proposal_id || v.decision_request_id) return 'inbox'
  if (v.trade_queue_item_id) return 'simulation'
  return 'adhoc'
}

/**
 * Find any pending decision_request that the variant should resolve. We
 * prefer an explicit decision_request_id link, then fall back to the
 * proposal_id, then the trade_queue_item_id + portfolio combo.
 */
async function findExistingPendingDR(v: IntentVariantWithDetails): Promise<string | null> {
  if (v.decision_request_id) {
    const { data } = await supabase
      .from('decision_requests')
      .select('id, status')
      .eq('id', v.decision_request_id)
      .maybeSingle()
    if (data && (data as any).status === 'pending') return (data as any).id
  }

  if (v.proposal_id && v.portfolio_id) {
    const { data } = await supabase
      .from('decision_requests')
      .select('id, status')
      .eq('proposal_id', v.proposal_id)
      .eq('portfolio_id', v.portfolio_id)
      .in('status', ['pending', 'under_review', 'needs_discussion'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (data) return (data as any).id
  }

  if (v.trade_queue_item_id && v.portfolio_id) {
    const { data } = await supabase
      .from('decision_requests')
      .select('id, status')
      .eq('trade_queue_item_id', v.trade_queue_item_id)
      .eq('portfolio_id', v.portfolio_id)
      .in('status', ['pending', 'under_review', 'needs_discussion'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (data) return (data as any).id
  }

  return null
}

/**
 * Create a self-proposed DR (requester = decider) for a variant that has
 * no existing pending DR. Used for cases B and C (logged idea or ad-hoc).
 *
 * The DR is inserted directly with status='accepted' so we don't need a
 * second update step. The PM is both the requester and the reviewer.
 *
 * ── Why this freezes a version before it writes the request ──────────────
 *
 * This INSERT writes both halves of the chain at once: `requested_by` is the
 * recommendation, `reviewed_by` is the ruling on it. Until 2026-11-26 it
 * carried no `proposal_id`, no `proposal_version_id` and no
 * `submission_snapshot`, so the recommendation half preserved NOTHING about
 * what was actually recommended.
 *
 * That is not a display defect. `resolveHistoricalRecommendation` is honest
 * about it — the row resolves to tier `'none'`, `reasoningUnavailable: true`,
 * and no surface substitutes today's thesis for it. The loss is that the
 * investment case behind the decision becomes UNRECONSTRUCTABLE: the variant
 * is deleted on execute, the idea's thesis, conviction and target keep moving,
 * and nothing anywhere records what they said at the moment the PM committed.
 * Two such decisions exist in production (2026-10-12 and 2026-10-21) and
 * neither can ever be explained.
 *
 * `submitRecommendation` already solves this, so this path now uses the same
 * two writers rather than a second copy of the logic:
 *
 *   `upsertProposal`                 the proposal a version must hang from
 *                                    (`trade_proposal_versions.proposal_id`
 *                                    is NOT NULL with an FK, so there is no
 *                                    version without one)
 *   `captureRecommendationVersion`   the append-only freeze, deduped by
 *                                    fingerprint and numbered per proposal
 *
 * ORDER, and which partial failure it chooses. Proposal, then version, then
 * the request — the same order and the same reasoning as Step 2b of
 * `submitRecommendation`. Both of the first two THROW, and a throw here
 * propagates to the per-variant catch in `executeSimVariants`, so the variant
 * is reported as a failure and NO `accepted_trade` is written. The reachable
 * partial failure is therefore a stranded proposal or version row that
 * nothing renders, and that the next Execute adopts: `upsertProposal` finds
 * the existing proposal by (idea, actor, portfolio) and
 * `captureRecommendationVersion` finds the existing version by fingerprint.
 * The alternative order would commit a trade whose decision cannot say what
 * was recommended, which is the defect this closes.
 *
 * `proposal_type: 'pm_initiated'` is the honest label: a PM proposing their
 * own trade is not an analyst submission, and the two should stay
 * distinguishable in the record.
 */
async function createSelfProposedAcceptedDR(
  v: IntentVariantWithDetails,
  tradeQueueItemId: string,
  ctx: ActionContext,
): Promise<string> {
  const now = new Date().toISOString()

  // Resolved BEFORE the insert now, because the version freeze below needs it.
  // It used to be read after, for the memory emits alone.
  const organizationId = await resolveOrganizationIdForPortfolio(v.portfolio_id)

  const sizingWeight = v.computed?.target_weight ?? null
  const sizingShares = v.computed?.target_shares ?? null
  const sizingMode = v.sizing_spec?.kind ?? null

  // A variant promoted from an inbox recommendation already has a proposal;
  // reuse it so the version lands on the existing lineage and gets the next
  // version_number rather than starting a parallel one. Only an ad-hoc or
  // logged-idea variant needs a proposal created here.
  const proposalId =
    v.proposal_id ??
    (
      await upsertProposal(
        {
          trade_queue_item_id: tradeQueueItemId,
          portfolio_id: v.portfolio_id,
          weight: sizingWeight,
          shares: sizingShares,
          sizing_mode: sizingMode as TradeSizingMode | null,
          sizing_context: (v.sizing_spec ?? {}) as Record<string, unknown>,
          notes: v.notes ?? null,
          lab_id: v.lab_id ?? null,
          proposal_type: 'pm_initiated',
        },
        ctx,
      )
    ).id

  // Throws on failure, deliberately. A committed trade whose decision cannot
  // say what was recommended is the thing being prevented, so this must fail
  // the variant rather than succeed into an unreconstructable history.
  const version = await captureRecommendationVersion({
    proposalId,
    tradeQueueItemId,
    portfolioId: v.portfolio_id,
    organizationId,
    actorId: ctx.actorId,
    weight: sizingWeight,
    shares: sizingShares,
    sizingMode,
    sizingContext: (v.sizing_spec ?? {}) as Record<string, unknown>,
    notes: v.notes ?? null,
    action: v.action ?? null,
  })

  // Built as a value rather than inline so the memory event below can be
  // derived from the SAME object that was written. Reading the variant twice
  // would let the row and the event drift apart silently — the event would
  // then describe a recommendation slightly different from the one that
  // exists, which is worse than no event at all.
  const row = {
    trade_queue_item_id: tradeQueueItemId,
    portfolio_id: v.portfolio_id,
    requested_by: ctx.actorId,
    requested_action: v.action,
    sizing_weight: sizingWeight,
    sizing_shares: sizingShares,
    sizing_mode: sizingMode,
    status: 'accepted',
    reviewed_by: ctx.actorId,
    reviewed_at: now,
    decision_note: 'Self-proposed via Trade Lab Execute',
    context_note: v.notes ?? null,
    proposal_id: proposalId,
    proposal_version_id: version.id,
  }

  const { data, error } = await supabase
    .from('decision_requests')
    .insert(row)
    .select('id')
    .single()

  if (error || !data) {
    throw new Error(`Failed to create self-proposed DR: ${error?.message || 'unknown'}`)
  }
  const decisionRequestId = (data as any).id as string

  // ── The seventh decision path, and the cause of both production misses ──
  //
  // This is the only INSERT in the codebase that creates an ALREADY-RESOLVED
  // decision request: `status: 'accepted'`, `reviewed_by`, `reviewed_at`, all
  // in one statement. Every other decision writer resolves an existing row by
  // UPDATE, and the memory emit was added to the update paths — so this one
  // was never wired, and a PM proposing and executing their own trade in one
  // action left no record of having decided anything.
  //
  // Proven against production on 2026-11-15, record by record. Of the four
  // decision requests resolved since `memory_events` was created
  // (2026-09-16), exactly two carry a `decision.recorded` event and two do
  // not, and the split is total:
  //
  //   decision_note                           reviewed_at vs created_at  event
  //   'Accepted via Trade Lab Execute'        61s later                    yes
  //   'Accepted via Trade Lab Execute'        1 day later                  yes
  //   'Self-proposed via Trade Lab Execute'   257ms EARLIER                no
  //   'Self-proposed via Trade Lab Execute'    80ms EARLIER                no
  //
  // Both misses carry the note THIS function writes, and both have a
  // `reviewed_at` that precedes their own `created_at` — the client-minted
  // `now` above against the column default — which is only possible for a row
  // inserted already resolved. Neither is an RLS refusal, a lost client
  // write, or a status that should not emit: the same actor's
  // `execution.recorded` landed moments later in both cases.
  //
  // So a trigger on `accepted_trades` would have been the wrong remedy for
  // this as well. The gap is one unwired call site.
  //
  // `reviewed_at` is `now`, the exact value this INSERT wrote, which makes the
  // event's identity reproducible from the row — see
  // `dedupeKeys.decisionRecorded`. No rationale is carried: the
  // `decision_note` above is boilerplate this code composed, not a reason the
  // PM gave. Non-fatal, like every other emit here: a failed history write
  // must not undo a committed trade.
  //
  // `organizationId` is resolved at the top of this function now, because the
  // version freeze needs it before the insert.
  if (organizationId) {
    // ── The recommendation, before the decision on it ────────────────────
    //
    // This INSERT writes BOTH halves of the chain in one statement:
    // `requested_by` is the recommendation, `reviewed_by` is the ruling on
    // it. Only the second half was recorded, which left a `decision.recorded`
    // pointing at a recommendation the Spine had no event for — the PM
    // decided, and nothing says what they decided ON.
    //
    // That is not a cosmetic gap. The chain the product reconstructs is
    // Research -> Idea -> Recommendation -> Decision -> Trade, and a reader
    // walking it backwards from the trade stops here.
    //
    // Nothing is invented to fill it. Every field is read from the row this
    // function just wrote or the variant it was built from:
    //
    //   actor      ctx.actorId, the same id written to `requested_by`
    //   identity   the decision request, plus the idea as the subject
    //   timestamp  implicit in the event; the row's own `now`
    //   evidence   the variant's action and sizing, as inserted above
    //
    // `proposalId` and `proposalVersionId` were null here until 2026-11-26,
    // because this path created no `trade_proposals` row and froze no version.
    // Both are now real ids, pointing at the proposal and the immutable
    // version frozen above — the same ids written to the decision request, not
    // a second read, so the event and the row cannot disagree. A reader can
    // still tell a self-proposed decision from an analyst submission: the
    // `ui:trade-lab:self-proposed` provenance and the proposal's
    // `pm_initiated` type both say so, which is the honest distinction rather
    // than an absent version standing in for one.
    //
    // ORDER MATTERS, and it is recommendation-then-decision. Both emits are
    // non-fatal, so either can be lost independently; losing the decision
    // leaves a recommendation awaiting a ruling, which is a true statement
    // about an incomplete record. The reverse leaves a ruling on nothing,
    // which is the defect being fixed. Awaited, not fire-and-forget, for the
    // same reason the submission path awaits: the user navigates on execute.
    await recordRecommendationSubmitted({
      organizationId,
      actorId: ctx.actorId,
      tradeQueueItemId,
      decisionRequestId,
      proposalId: row.proposal_id,
      proposalVersionId: row.proposal_version_id,
      portfolioId: row.portfolio_id ?? null,
      assetId: v.asset_id ?? null,
      action: row.requested_action ?? null,
      sizingMode: row.sizing_mode ?? null,
      weight: row.sizing_weight,
      shares: row.sizing_shares,
      provenance: 'ui:trade-lab:self-proposed',
    })

    await recordDecisionRecorded({
      organizationId,
      actorId: ctx.actorId,
      decisionRequestId,
      status: 'accepted',
      reviewedAt: now,
      tradeQueueItemId,
      proposalId: row.proposal_id,
      portfolioId: v.portfolio_id ?? null,
      provenance: 'ui:trade-lab:self-proposed',
    })
  }

  return decisionRequestId
}

/**
 * Ensure a trade_queue_item exists for the variant. Returns the id of an
 * existing item if linked, otherwise reuses the most recent active TQI
 * for the same (asset, portfolio) pair, or creates a fresh ad-hoc one.
 *
 * Why look up by (asset, portfolio) when there's no trade_queue_item_id:
 * direct-edit variants on baseline positions (e.g. the PM clicks an
 * existing holding and types "trim 0.5%") don't carry a TQI reference,
 * but the asset may already have one from an earlier idea. Reusing it
 * keeps the Trade Book history coherent and avoids polluting the queue
 * with ad-hoc items for every follow-on action on the same asset.
 */
async function ensureTradeQueueItem(
  v: IntentVariantWithDetails,
  ctx: ActionContext,
): Promise<string> {
  if (v.trade_queue_item_id) return v.trade_queue_item_id

  // Try to find an existing non-terminal TQI for this asset+portfolio.
  if (v.portfolio_id) {
    const { data: existing } = await supabase
      .from('trade_queue_items')
      .select('id')
      .eq('asset_id', v.asset_id)
      .eq('portfolio_id', v.portfolio_id)
      .eq('visibility_tier', 'active')
      .in('status', ['idea', 'discussing', 'simulating', 'deciding'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (existing) return (existing as any).id
  }

  // No existing candidate → create a fresh ad-hoc TQI. Populate every
  // NOT NULL column AND portfolio_id, because the SELECT RLS policy
  // requires portfolio_in_current_org(portfolio_id) — without it the
  // post-insert .select() fails with an RLS violation even though the
  // INSERT policy (auth.uid() = created_by) passed.
  const { data, error } = await supabase
    .from('trade_queue_items')
    .insert({
      asset_id: v.asset_id,
      portfolio_id: v.portfolio_id ?? null,
      created_by: ctx.actorId,
      action: v.action,
      // `status` is the legacy `trade_queue_status`, where 'deciding' remains
      // a valid label; `stage` is the four-stage enum, where it is not. An
      // ad-hoc idea created straight from Trade Lab Execute is mature by
      // construction — it exists because somebody is executing it.
      status: 'deciding',
      stage: FINAL_STAGE,
      visibility_tier: 'active',
      origin_type: 'manual',
      origin_metadata: { source: 'trade_lab_execute', variant_id: v.id },
      context_tags: [],
      rationale: v.notes ?? 'Created from Trade Lab Execute (ad-hoc)',
      urgency: 'medium',
    })
    .select('id')
    .single()

  if (error || !data) {
    throw new Error(`Failed to create ad-hoc trade_queue_item: ${error?.message || 'unknown'}`)
  }
  return (data as any).id
}

/**
 * Build the CreateAcceptedTradeInput from a variant + resolved DR.
 */
/**
 * Refuse to execute a variant whose `computed` numbers contradict its
 * `sizing_input` string.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * `sizing_input` is what the user typed or nudged, and what the sheet's
 * readout is derived from. `computed` is what actually sizes the trade. They
 * are produced at different moments by different code, and nothing downstream
 * compares them — `createAcceptedTrade` is a pure pass-through insert, so a
 * disagreement becomes a real position change with no error anywhere.
 *
 * A live AAPL trade went out that way: a sheet showing +0.25% committed the
 * string "-0.25", and the trade trimmed 25bps instead of adding 25.
 *
 * ── What it checks, and what it deliberately does not ────────────────────
 *
 * Only that the SIGN and MAGNITUDE of the sizing agree with the string. That
 * needs no price and no NAV, so it can run at the point of execution where
 * neither is in scope — and sign disagreement is the failure that inverts a
 * trade. Share and notional conversions are the normalizer's job and are not
 * re-derived here; duplicating that arithmetic is what this whole class of bug
 * is made of.
 *
 * Tolerance comes from `nearlyEqual`, which is already the codebase's
 * money-and-percentage comparison. Exact float equality would reject rounding
 * the normalizer legitimately applies.
 */
export function assertSizingAgreesWithInput(v: {
  id?: string
  sizing_input?: string | null
  computed?: { target_weight?: number | null; delta_weight?: number | null } | null
}): void {
  const input = v.sizing_input?.trim()
  const computed = v.computed
  if (!input || !computed) return // the caller's own guard handles missing sizing

  const parsed = parseSizingInput(input, { has_benchmark: true })
  if (!parsed.is_valid || parsed.value == null) return

  const refuse = (detail: string): never => {
    throw new Error(
      `Refusing to execute: the sizing shown does not match the sizing computed for this trade (${detail}). ` +
      `Re-enter the size and try again.`,
    )
  }

  // `parsed.value` is already signed; `input_sign` is display metadata.
  if (parsed.framework === 'weight_delta') {
    const actual = computed.delta_weight
    if (actual == null) return
    if (!nearlyEqual(actual, parsed.value, 1e-3)) {
      refuse(`input "${input}" means ${parsed.value}% but the trade is sized at ${actual.toFixed(4)}%`)
    }
  } else if (parsed.framework === 'weight_target') {
    const actual = computed.target_weight
    if (actual == null) return
    if (!nearlyEqual(actual, parsed.value, 1e-3)) {
      refuse(`input "${input}" targets ${parsed.value}% but the trade is sized to ${actual.toFixed(4)}%`)
    }
  }
  // shares_* and active_* resolve through price and benchmark weight, which are
  // not available here. The normalizer owns those; this guard stays silent
  // rather than re-deriving them badly.
}

/**
 * The execution was refused because the corporate-action registry could not
 * be reached, and a person can settle that by reviewing it.
 *
 * ── Why this is its own type ─────────────────────────────────────────────
 *
 * It is the ONLY refusal on this path a human decision can clear. An
 * affected security and a weight against a short book total are facts: no
 * amount of looking makes the share count right. An unreachable registry is
 * an uncertainty, and a PM is entitled to accept it.
 *
 * So the screen needs to tell those apart, and it must not do so by reading
 * the message. The sentences live in the gate, so a caller matching on
 * `includes('verification is unavailable')` would start offering a review
 * for every refusal the day someone rewords one. The type carries the
 * decision with it, so the prompt can quote the gate's own words.
 *
 * Catching this is NOT consent. It permits asking. The acknowledgement has
 * to come back from the person through a second, explicit call.
 */
export class CorporateActionReviewRequiredError extends Error {
  readonly decision: CorporateActionGateDecision
  constructor(message: string, decision: CorporateActionGateDecision) {
    super(message)
    this.name = 'CorporateActionReviewRequiredError'
    this.decision = decision
  }
}

/**
 * Refuse a Trade Lab execution that an unapplied corporate action invalidates.
 *
 * ── Why this is in the execute service and not in the UI ─────────────────
 *
 * Trade Lab's execute path is a canonical trade commit path: it writes
 * accepted trades and moves the modeled book. A check that lives only in the
 * screen is a check a second caller skips, and this service already has one
 * other caller besides the button.
 *
 * It reads the registry ITSELF rather than accepting a verdict from the
 * client. The screen's answer may be minutes old, and a simulation can sit
 * open for a long time: production records Trade Lab auto-creating a
 * simulation on page load, so an open tab is not evidence of a recent read.
 *
 * ── What it refuses, and what it deliberately lets through ───────────────
 *
 * The decision is `assessCorporateActionGate`'s, not this function's. It
 * supplies the facts and raises the first refusal. So:
 *
 *   - a variant whose own security has a verified unapplied action is
 *     refused, because its share count is wrong by the event ratio
 *   - a WEIGHT-based variant is refused while another holding is affected,
 *     because the book total it divides by is a partial sum
 *   - a SHARE-based variant proceeds, because it does not divide by that
 *     total
 *   - every variant is refused if the registry could not be reached AND no
 *     review was recorded, so an outage is not read as a clean book
 *
 * The whole batch is refused on the first blocked variant rather than
 * committing the rest. A batch is a single intent and a partial execution of
 * it is the harder thing to unwind: the PM would have to work out which half
 * went through.
 */
export async function assertCorporateActionAllowsExecution(
  variants: readonly IntentVariantWithDetails[],
  portfolioId: string,
  acknowledgedUnverified?: boolean,
  /**
   * Whether an unreachable registry blocks this execution.
   *
   * ── Now TRUE by default, and why that changed ─────────────────────────
   *
   * It defaulted to `false` when Trade Lab had no way to ask a person
   * anything. Blocking would have turned Execute off completely while the
   * registry was unreachable, which is today's state, and a safeguard that
   * stops all work gets deleted rather than fixed.
   *
   * Trade Lab now has a real review step, so there is somebody to ask and
   * the honest reading of "require explicit review at commitment" is
   * available: this throws `CorporateActionReviewRequiredError`, the screen
   * offers the review, and the PM's answer comes back as
   * `acknowledgedUnverified` on a SECOND call.
   *
   * The parameter stays rather than being hardcoded, because a caller
   * without a user to ask still exists in principle, and such a caller must
   * say so explicitly rather than inherit a silent pass. It is named for
   * what it does, so nothing anywhere passes
   * `acknowledgedUnverified: true` on a person's behalf. A manufactured
   * acknowledgement would look like consent in the code and in any audit
   * built on it, which is worse than no check at all.
   *
   * The cases that matter most ignore this flag entirely. A security with a
   * verified unapplied action, and a weight-based execution against a book
   * total known to be short, are refused outright either way.
   */
  blockWhenRegistryUnavailable = true,
): Promise<void> {
  /*
   * The WHOLE book, not just the assets being traded.
   *
   * Asking only about the variants would miss the case the gate exists for.
   * ROKU is held in this product's books and is not being traded: its
   * unapplied action makes the book total a partial sum, which invalidates
   * the WEIGHT of every other trade in the batch. A registry read scoped to
   * the traded assets would return clean and let all of them through.
   *
   * Holdings rows are read, not the valued book, because only the asset ids
   * and symbols are needed and the registry scopes itself to the caller's
   * org inside the function.
   */
  const { data: holdings } = await supabase
    .from('portfolio_holdings')
    .select('asset_id, portfolio_id, date, assets(symbol)')
    .eq('portfolio_id', portfolioId)

  /*
   * ── The LATEST snapshot only, not every dated row ─────────────────────
   *
   * `portfolio_holdings` is a series of dated snapshots, so an unfiltered
   * read returns every date this portfolio has ever had. The card-layout
   * guard flagged this, correctly.
   *
   * It is not a summing bug here, because this collects distinct asset ids
   * rather than adding anything up. But filtering is the MORE correct
   * answer regardless: an asset held three snapshots ago and sold since
   * would otherwise be asked about, and a corporate action on a position
   * the portfolio no longer holds would block a trade for no reason.
   *
   * `latestSnapshotRows` groups per portfolio rather than taking one global
   * max date, which matters because portfolios are uploaded on different
   * schedules.
   */
  const bookAssets = new Map<string, string | null>()
  for (const h of latestSnapshotRows((holdings ?? []) as unknown as Array<{
    asset_id: string | null
    portfolio_id?: string | null
    date?: string | null
    assets?: { symbol?: string | null } | null
  }>)) {
    if (h.asset_id) bookAssets.set(h.asset_id, h.assets?.symbol ?? null)
  }
  // The traded assets too: a variant can open a position the book does not
  // hold yet, and that security's own corporate action still matters.
  for (const v of variants) {
    if (v.asset_id) bookAssets.set(v.asset_id, v.asset?.symbol ?? null)
  }

  const registry = await fetchUnappliedEvents(
    [...bookAssets].map(([id, symbol]) => ({ id, symbol })),
  )

  for (const v of variants) {
    const input = v.sizing_input?.trim()
    if (!input) continue
    const parsed = parseSizingInput(input, { has_benchmark: true })
    if (!parsed.is_valid || !parsed.framework) continue

    const decision = assessCorporateActionGate({
      intent: 'commit',
      sizingKind: sizingKindOf(parsed.framework),
      symbol: v.asset?.symbol ?? null,
      registryOk: registry.ok,
      affectedSymbols: registry.symbols,
      /*
       * A real review clears it when one was given. Absent that, an
       * unreachable registry does not block here unless the caller asked
       * for it: see `blockWhenRegistryUnavailable` above for why, and for
       * what is still refused regardless.
       */
      acknowledgedUnverified:
        acknowledgedUnverified || (!registry.ok && !blockWhenRegistryUnavailable),
    })

    if (!decision.allow) {
      const message =
        `Refusing to execute ${v.asset?.symbol ?? 'this variant'}: ${decision.blockedReason}`
      /*
       * A TYPED error for the one refusal a person can actually settle, so
       * the screen can offer the review step instead of showing a dead end.
       *
       * Typed rather than string-matched on purpose. A caller testing
       * `message.includes('verification is unavailable')` would silently
       * start offering a review for every refusal the day someone reworded
       * a sentence, and the sentences live in the gate, not here.
       *
       * Every other refusal stays a plain Error, which is how the screen
       * knows a review would not help: an affected security and a short
       * book total are facts, not uncertainties.
       */
      if (decision.requiresReview) {
        throw new CorporateActionReviewRequiredError(message, decision)
      }
      throw new Error(message)
    }
  }
}

/**
 * Refuse to book a variant whose price cannot be verified.
 *
 * ── Why here ─────────────────────────────────────────────────────────────
 *
 * This is the narrowest point that protects all three consequential
 * operations at once. `price_at_acceptance` is written from
 * `computed.price_used` four lines below; `apply_trade_to_holdings` then puts
 * that same number into `portfolio_holdings.price`, `.cost` and the
 * portfolio's CASH line. Everything upstream -- the normalizer, the preview,
 * the optimistic cache patch -- can be wrong without consequence. From here
 * on it cannot.
 *
 * Guarding here rather than in `normalizeSizing` is deliberate. The
 * normalizer runs on every keystroke in four preview components that hold a
 * bare number and have no provenance to give it, so a refusal there blanks a
 * preview without protecting a write. This runs once, at the write.
 *
 * ── What it refuses ──────────────────────────────────────────────────────
 *
 * A price with no recorded basis, no date, or a date outside
 * `DAILY_CLOSE_POLICY`. Stale is refused here and NOT gated: on this path an
 * old number is simply the newest one the pipeline managed to store, which is
 * exactly the state the October ingestion outage left the product in for 35
 * days. `accept-sizing` is the one path that gates instead of refusing,
 * because there the old number is the book's own carrying price and the
 * approved weight was expressed in it.
 *
 * ── The transition cost, stated ──────────────────────────────────────────
 *
 * A variant sized before this shipped carries no basis, so it is refused and
 * the PM re-enters the size, which recomputes `computed` with provenance.
 * There are 21 such variants in production and the oldest is from May, priced
 * at 310.92; one still carries the literal 100. None of them should execute at
 * the price they are holding, so the refusal is the right answer rather than a
 * migration problem.
 */
export function assertVariantPriceIsBookable(v: IntentVariantWithDetails): void {
  const computed = v.computed as ComputedValues | null | undefined
  if (!computed) return // the caller's own guard handles missing sizing

  assertBookablePrice(
    v.asset?.symbol || v.asset_id,
    {
      price: computed.price_used,
      asOf: computed.price_as_of ?? null,
      basis: computed.price_basis ?? null,
    },
    { allowStaleBasis: false },
  )
}

function buildAcceptedTradeInput(
  v: IntentVariantWithDetails,
  decisionRequestId: string,
  tradeQueueItemId: string,
  batchId: string,
  ctx: ActionContext,
  reason?: string | null,
  batchDescription?: string | null,
): CreateAcceptedTradeInput {
  const computed = v.computed

  // ── Last line: what executes must be what the sizing string says ────────
  //
  // `computed` is trusted by everything below, and it is produced at a
  // different moment from `sizing_input` — optimistic cache patches null it,
  // the server recomputes it, and `SimulationPage` rebuilds it from the cache
  // when it is missing. Any of those can leave the two describing different
  // trades, and nothing downstream would notice: an accepted_trade is a pure
  // pass-through insert.
  //
  // So re-derive from the string and refuse if they disagree. This is a
  // safety net, not the calculation — the numbers used are still `computed`.
  assertSizingAgreesWithInput(v)

  // ── And what executes must be priced at something we can vouch for ──────
  //
  // `price_at_acceptance` below becomes `portfolio_holdings.price` and moves
  // the portfolio's cash. See `assertVariantPriceIsBookable`.
  assertVariantPriceIsBookable(v)

  // Shares columns on accepted_trades are integers. If the baseline has
  // fractional holdings (e.g. AZO 1,075.12) and the user trims to a
  // rounded delta (e.g. -1,075), the resulting target_shares is
  // 1075.12 + (-1075) = 0.12 — a non-integer float that fails the
  // Postgres integer coercion at insert time. Round both values before
  // shipping. The client-side row display is also integer (fmtShares
  // uses Math.round) so this doesn't change what the PM sees.
  const roundIntOrNull = (v: number | null | undefined): number | null =>
    v == null || !Number.isFinite(v) ? null : Math.round(v)
  return {
    portfolio_id: v.portfolio_id,
    asset_id: v.asset_id,
    action: v.action as TradeAction,
    sizing_input: v.sizing_input,
    sizing_spec: v.sizing_spec ?? null,
    target_weight: computed?.target_weight ?? null,
    target_shares: roundIntOrNull(computed?.target_shares),
    delta_weight: computed?.delta_weight ?? null,
    delta_shares: roundIntOrNull(computed?.delta_shares),
    // ComputedValues uses `notional_value` and `price_used` — the earlier
    // shorter names `notional` / `price` don't exist on the type, so
    // reading them returned undefined → NULL at insert time. That broke
    // foldTradesIntoActiveSimulations (which early-returns when
    // price_at_acceptance is null) and silently skipped the sim baseline
    // update for every trade executed through this path.
    notional_value: computed?.notional_value ?? null,
    price_at_acceptance: computed?.price_used ?? null,
    /*
     * The same provenance `assertVariantPriceIsBookable` just checked,
     * carried through to the write boundary, which checks it again.
     *
     * Not redundant. This one is the earlier, friendlier refusal: it names
     * the variant and fires before a batch is created. The gate inside
     * `createAcceptedTrade` is the guarantee, because it is the only place
     * every path has to pass through.
     *
     * `allow_stale_basis` is left unset, so false. Trade Lab is exactly the
     * path where an old number is just the newest one the pipeline managed
     * to store rather than a deliberate basis.
     */
    price_basis: computed?.price_basis ?? null,
    price_as_of: computed?.price_as_of ?? null,
    asset_symbol: v.asset?.symbol ?? null,
    source: classifyVariantSource(v),
    decision_request_id: decisionRequestId,
    lab_variant_id: v.id,
    trade_queue_item_id: tradeQueueItemId,
    proposal_id: v.proposal_id ?? null,
    accepted_by: ctx.actorId,
    // Precedence for the permanent note on the accepted_trade:
    //   1. Explicit per-trade reason from the Execute modal
    //   2. Batch rationale / description (inherited when the PM wrote
    //      one overall "why" and skipped the per-trade fields — the
    //      common case for cash raises / rebalances where every trade
    //      shares the same motivation)
    //   3. Variant's own notes (from earlier editing)
    //   4. null — PM can backfill context later in Trade Book/Outcomes
    acceptance_note:
      (reason && reason.trim())
      || (batchDescription && batchDescription.trim())
      || v.notes
      || null,
    batch_id: batchId,
  }
}

/**
 * Bulk-delete `simulation_trades` rows for many assets at once. Used by
 * the parallelized execute pipeline so we replace N round-trips (one
 * sims+delete per committed variant) with a single SELECT + DELETE.
 */
async function bulkDeleteSimulationTradesForAssets(
  portfolioId: string,
  assetIds: string[],
): Promise<void> {
  if (assetIds.length === 0) return
  const { data: sims, error: simsErr } = await supabase
    .from('simulations')
    .select('id')
    .eq('portfolio_id', portfolioId)
    .is('completed_at', null)
  if (simsErr || !sims || sims.length === 0) return
  const simIds = (sims as any[]).map(s => s.id)

  const { error } = await supabase
    .from('simulation_trades')
    .delete()
    .in('simulation_id', simIds)
    .in('asset_id', assetIds)
  if (error) {
    console.warn('[ExecuteSim] Bulk delete simulation_trades failed', error)
  }
}

/**
 * Aggregated fold: apply ALL committed trades to the baseline of every
 * active simulation in a single pass per sim. Replaces calling
 * foldTradeIntoActiveSimulations once per variant, which re-fetched the
 * same sims repeatedly and — worse — caused last-write-wins races when
 * parallelized, since every variant read+wrote the same JSONB column.
 *
 * Model B semantics preserved: baseline_total_value stays fixed; only
 * position shares/values/weights mutate. Same rules for new positions,
 * full exits, and existing-position updates as the single-trade helper.
 */
async function foldTradesIntoActiveSimulations(
  trades: AcceptedTradeWithJoins[],
  portfolioId: string,
): Promise<void> {
  if (trades.length === 0) return

  // Gate on holdings_source — only paper/manual_eod mutate the sim baseline.
  const { data: portfolio } = await supabase
    .from('portfolios')
    .select('holdings_source')
    .eq('id', portfolioId)
    .single()
  const source = (portfolio as any)?.holdings_source as
    | 'paper'
    | 'manual_eod'
    | 'live_feed'
    | undefined
  if (!source || source === 'live_feed') return

  const { data: sims, error: simsErr } = await supabase
    .from('simulations')
    .select('id, baseline_holdings, baseline_total_value')
    .eq('portfolio_id', portfolioId)
    .is('completed_at', null)
  if (simsErr || !sims || sims.length === 0) return

  await Promise.all(
    (sims as any[]).map(async (sim) => {
      const baseline: any[] = Array.isArray(sim.baseline_holdings)
        ? sim.baseline_holdings.map((h: any) => ({ ...h }))
        : []

      // Track total cash impact of this trade batch — every share
      // increase at baseline price debits cash by the same amount,
      // every share decrease credits it. Without this, total holding
      // value drifts away from `baseline_total_value` and weights
      // sum to over (or under) 100%. Buys + sells in one batch
      // net out as a single cash adjustment at the end.
      let cashDelta = 0

      for (const trade of trades) {
        const tradePrice = trade.price_at_acceptance != null ? Number(trade.price_at_acceptance) : null
        if (tradePrice == null || !Number.isFinite(tradePrice)) continue

        const targetShares = trade.target_shares != null ? Number(trade.target_shares) : null
        const deltaShares = trade.delta_shares != null ? Number(trade.delta_shares) : null
        if (targetShares == null && deltaShares == null) continue

        const idx = baseline.findIndex((h: any) => h.asset_id === trade.asset_id)
        const prevShares = idx >= 0 ? Number(baseline[idx].shares) || 0 : 0
        let newShares: number
        if (targetShares != null) {
          newShares = targetShares
        } else {
          newShares = prevShares + (deltaShares ?? 0)
        }
        const sharesChange = newShares - prevShares

        if (newShares <= 0) {
          if (idx >= 0) {
            // Position fully closed — credit cash for the disposed
            // shares at the (preserved) baseline price.
            const closedPrice = Number(baseline[idx].price) || tradePrice
            cashDelta += prevShares * closedPrice
            baseline.splice(idx, 1)
          }
        } else if (idx >= 0) {
          // Keep the EXISTING baseline price — the fold tracks
          // ownership (shares) changes, not a mark-to-market. Cash
          // moves by sharesChange × baseline price so the total
          // value stays pegged to baseline_total_value.
          const preservedPrice = Number(baseline[idx].price) || tradePrice
          baseline[idx].shares = newShares
          baseline[idx].price = preservedPrice
          baseline[idx].value = newShares * preservedPrice
          cashDelta -= sharesChange * preservedPrice
        } else {
          // New position — no prior baseline mark, so the trade
          // price is the best we have. Cash debits by the full
          // notional at trade price. Refreshes on next EOD mark.
          const asset: any = (trade as any).asset || {}
          baseline.push({
            asset_id: trade.asset_id,
            symbol: asset.symbol || '',
            company_name: asset.company_name || '',
            sector: asset.sector || null,
            shares: newShares,
            price: tradePrice,
            value: newShares * tradePrice,
            weight: 0,
          })
          cashDelta -= newShares * tradePrice
        }
      }

      // Apply the net cash adjustment to CASH_USD so the total
      // holdings value stays equal to baseline_total_value and
      // weights sum to ~100%.
      if (cashDelta !== 0) {
        const cashIdx = baseline.findIndex(
          (h: any) => h.symbol === 'CASH_USD' || h.symbol === 'CASH',
        )
        if (cashIdx >= 0) {
          const newCash = (Number(baseline[cashIdx].shares) || 0) + cashDelta
          baseline[cashIdx].shares = newCash
          baseline[cashIdx].price = 1
          baseline[cashIdx].value = newCash
        }
      }

      // baseline_total_value stays fixed (Model B). Re-derive weights from
      // the fixed total so cash shows up as the residual.
      const fixedTotal =
        Number(sim.baseline_total_value) || baseline.reduce((s, h) => s + (Number(h.value) || 0), 0)
      for (const h of baseline) {
        h.weight = fixedTotal > 0 ? (Number(h.value) / fixedTotal) * 100 : 0
      }

      const { error: updErr } = await supabase
        .from('simulations')
        .update({
          baseline_holdings: baseline,
          updated_at: new Date().toISOString(),
        })
        .eq('id', sim.id)
      if (updErr) {
        console.warn('[ExecuteSim] Aggregated fold update failed for sim', sim.id, updErr)
      }
    }),
  )
}

/**
 * After an accepted_trade is created from a sim-lab execute, advance the
 * linked trade_queue_item so the Decision Outcomes surface (which
 * filters on `trade_queue_items.status IN ('approved','executed',...)`)
 * picks it up. Without this the TQI stays at its working status
 * ('deciding' for ad-hoc trades, whatever for imported ideas) and the
 * trade is invisible on the accountability page.
 *
 * Mirrors the post-commit advancement `acceptFromInboxToAcceptedTrade`
 * does via moveTradeIdea, but scoped to a single portfolio's track. If
 * the TQI is shared across multiple portfolios (trade_idea_portfolios
 * with one row per portfolio), we only flip the global TQI status once
 * every portfolio's track has a terminal decision_outcome. Otherwise we
 * update just this portfolio's track and leave the global status alone.
 *
 * Non-fatal: failures log a warning; the accepted_trade is already
 * committed and the PM can manually advance the idea via the kanban.
 */
async function advanceTradeIdeaAfterExecute(
  tradeQueueItemId: string,
  portfolioId: string,
  ctx: ActionContext,
): Promise<FanInResult> {
  const now = new Date().toISOString()

  // 1. Update this portfolio's track, if one exists.
  try {
    await supabase
      .from('trade_idea_portfolios')
      .update({
        decision_outcome: 'accepted',
        decided_by: ctx.actorId,
        decided_at: now,
      })
      .eq('trade_queue_item_id', tradeQueueItemId)
      .eq('portfolio_id', portfolioId)
  } catch (e) {
    console.warn('[ExecuteSim] Failed to update per-portfolio track', e)
  }

  /*
   * 2. Conclude the idea through the canonical fan-in.
   *
   * This used to scan the tracks itself and then write
   * `status: 'executed'` straight onto `trade_queue_items`, leaving
   * `outcome` NULL and `stage` untouched. Two things were wrong with that.
   *
   * `status` is DERIVED from `stage` + `outcome` by `stageToLegacyStatus`.
   * Writing it directly writes to a cache: production carried AAPL
   * `a1f81ecf` as `status='executed', outcome=NULL` after a Trade Lab bulk
   * execute on 2026-10-05, which is a row asserting through its cache
   * something its authoritative columns deny.
   *
   * And the track scan was a third copy of the fan-in rule.
   * `decision-fan-in` exists precisely because that rule was implemented
   * three times and the three disagreed; its own docstring names this
   * function as one of them. The Inbox path was converted; this one was
   * not, so it kept the behaviour the module was written to end.
   *
   * `resolveIdeaAfterDecision` owns both halves: it reads the tracks, holds
   * the idea open while any portfolio still owes a decision, and when none
   * does writes `stage` + `outcome` together through `moveTradeIdea` — which
   * derives `status`, emits the audit event this path never wrote, and reads
   * the row back to confirm the write landed.
   *
   * Still non-fatal: the accepted_trade is already committed, and losing a
   * kanban advance must not fail an execution. But the reason is now
   * returned and recorded rather than discarded.
   */
  const fanIn = await resolveIdeaAfterDecision({
    tradeQueueItemId,
    outcome: 'executed',
    context: ctx,
    note: 'All portfolios resolved — trade idea concluded after Trade Lab execute',
  })
  if (fanIn.status === 'failed') {
    console.error('[ExecuteSim] Idea not concluded after execute:', fanIn.reason)
  }
  return fanIn
}

/**
 * After a variant is committed to an accepted_trade, resolve any other
 * artifacts that represent the same trade idea for this portfolio:
 *
 *  - Deactivate every active `trade_proposal` linked to the same TQI
 *    + portfolio. Without this the proposal stays visible as a
 *    recommendation in the Trade Lab left pane even though the PM
 *    already executed it — and clicking the pane re-imports it as
 *    a fresh variant, appearing to undo the execute.
 *  - Advance every pending `decision_request` for the same TQI
 *    + portfolio to 'accepted', linking to the new accepted_trade.
 *    (The DR we explicitly resolved earlier is skipped to avoid a
 *    redundant update — path A uses `markDRAccepted` directly.)
 *
 * Both steps mirror what `acceptFromInboxToAcceptedTrade` does for the
 * inbox path. Without them, the Trade Lab's proposal and DR layers
 * drift out of sync with the Trade Book.
 *
 * Non-fatal: failures here don't roll back the accepted_trade.
 */
async function resolveOrphanedIdeaArtifacts(params: {
  tradeQueueItemId: string
  portfolioId: string
  acceptedTradeId: string
  excludeDecisionRequestId: string | null
  ctx: ActionContext
}): Promise<void> {
  const { tradeQueueItemId, portfolioId, acceptedTradeId, excludeDecisionRequestId, ctx } = params
  const now = new Date().toISOString()

  // 1. Deactivate any still-active proposals for this TQI/portfolio.
  try {
    const { error } = await supabase
      .from('trade_proposals')
      .update({ is_active: false, updated_at: now })
      .eq('trade_queue_item_id', tradeQueueItemId)
      .eq('portfolio_id', portfolioId)
      .eq('is_active', true)
    if (error) console.warn('[ExecuteSim] Failed to deactivate proposals', error)
  } catch (e) {
    console.warn('[ExecuteSim] Deactivate proposals threw', e)
  }

  // 2. Find every pending DR for the same TQI/portfolio besides the one we
  // explicitly resolved in the main loop. Mark them accepted and link to
  // the same accepted_trade so the inbox no longer surfaces them.
  try {
    let query = supabase
      .from('decision_requests')
      .select('id, proposal_id')
      .eq('trade_queue_item_id', tradeQueueItemId)
      .eq('portfolio_id', portfolioId)
      .in('status', ['pending', 'under_review', 'needs_discussion'])
    if (excludeDecisionRequestId) query = query.neq('id', excludeDecisionRequestId)

    const { data: staleDRs, error: fetchErr } = await query
    if (fetchErr) {
      console.warn('[ExecuteSim] Failed to scan orphan DRs', fetchErr)
      return
    }
    if (!staleDRs || staleDRs.length === 0) return

    const siblings = staleDRs as { id: string; proposal_id?: string | null }[]
    const ids = siblings.map(r => r.id)
    const { error: updErr } = await supabase
      .from('decision_requests')
      .update({
        status: 'accepted',
        reviewed_by: ctx.actorId,
        reviewed_at: now,
        decision_note: 'Resolved by Trade Lab Execute (sibling of committed trade)',
        accepted_trade_id: acceptedTradeId,
        updated_at: now,
      })
      .in('id', ids)
    if (updErr) {
      console.warn('[ExecuteSim] Failed to resolve orphan DRs', updErr)
      return
    }

    // ── The sixth decision path, and the one that recorded nothing ───────
    //
    // This bulk update moves every sibling decision request to `accepted`
    // and links it to the committed trade. That is a resolution of a real
    // recommendation by a real actor, identical in kind to the one
    // `markDRAccepted` emits for 30 lines above — and it emitted nothing,
    // so the Spine showed one decision where N were made.
    //
    // Measured in production on 2026-11-15: of the 4 decision requests
    // resolved since the Spine shipped, 2 carry a `decision.recorded`
    // event and 2 do not. This path is a proven structural gap. It is not
    // the proven cause of those particular two (their `decision_note` is
    // user-authored, so they came through an inbox accept), which is why
    // the detector in `src/lib/memory/capture-reconciliation.ts` exists:
    // the next miss should be countable rather than re-derived.
    //
    // One emit per sibling, not one per batch. The event's subject is the
    // decision, and N decisions were resolved. Dedupe is
    // `decision.recorded:<drId>:accepted:<tradeId>`, deterministic from
    // rows that still exist, so a retry of the same Execute lands once.
    //
    // Loop rather than Promise.all: these are append-only inserts with no
    // shared row, the batches are small (N sibling DRs for one idea in one
    // portfolio), and a serial loop keeps the ordering of the events the
    // same as the ordering of the rows. Still non-fatal — a memory write
    // must not undo a committed trade.
    const organizationId = await resolveOrganizationIdForPortfolio(portfolioId)
    if (organizationId) {
      for (const sibling of siblings) {
        await recordDecisionRecorded({
          organizationId,
          actorId: ctx.actorId,
          decisionRequestId: sibling.id,
          status: 'accepted',
          // `now` is the exact value this function's bulk UPDATE wrote to
          // `reviewed_at` for every sibling, so the key is reproducible from
          // the row afterwards. See `dedupeKeys.decisionRecorded`.
          reviewedAt: now,
          tradeQueueItemId,
          proposalId: sibling.proposal_id ?? null,
          portfolioId,
          acceptedTradeId,
          provenance: 'ui:trade-lab:sibling',
        })
      }
    }
  } catch (e) {
    console.warn('[ExecuteSim] Resolve orphan DRs threw', e)
  }
}

/**
 * Mark an existing DR accepted via direct update. Used in case A.
 *
 * Note: we don't go through `updateDecisionRequest` because that helper
 * has stage-validation side effects we don't want here (the DR is being
 * resolved as part of an Execute click, not a normal inbox accept).
 */
async function markDRAccepted(decisionRequestId: string, ctx: ActionContext): Promise<void> {
  const now = new Date().toISOString()
  const { data, error } = await supabase
    .from('decision_requests')
    .update({
      status: 'accepted',
      reviewed_by: ctx.actorId,
      reviewed_at: now,
      decision_note: 'Accepted via Trade Lab Execute',
      updated_at: now,
    })
    .eq('id', decisionRequestId)
    .select('id, portfolio_id, trade_queue_item_id, proposal_id')
    .single()
  if (error) throw error

  // This is the fifth decision path, and it bypasses `updateDecisionRequest`
  // deliberately (see the note above) — which means it also bypasses the
  // memory write that lives there. It still has to emit: a PM resolving a
  // request by clicking Execute made a real decision, identical in kind to
  // an inbox accept, and the Spine would otherwise show executions in Trade
  // Lab with no decision preceding them.
  //
  // `decision_note` here is boilerplate the code wrote, not a reason the PM
  // gave, so it is not carried into the event. The event says accepted; it
  // does not pretend to say why.
  const row = data as {
    portfolio_id?: string | null
    trade_queue_item_id?: string | null
    proposal_id?: string | null
  } | null
  const organizationId = await resolveOrganizationIdForPortfolio(row?.portfolio_id)
  if (organizationId) {
    await recordDecisionRecorded({
      organizationId,
      actorId: ctx.actorId,
      decisionRequestId,
      status: 'accepted',
      // THIS is the path whose key was unreproducible. The trade does not
      // exist yet — `linkDecisionRequestToTrade` writes `accepted_trade_id`
      // after `createAcceptedTrade` returns — so the old key froze a field
      // that the canonical row would contradict minutes later. `now` is what
      // this UPDATE wrote to `reviewed_at` and it does not move again.
      reviewedAt: now,
      tradeQueueItemId: row?.trade_queue_item_id ?? null,
      proposalId: row?.proposal_id ?? null,
      portfolioId: row?.portfolio_id ?? null,
      provenance: 'ui:trade-lab',
    })
  }
}

/**
 * Record which trade executed the request, once the trade exists.
 *
 * The request is resolved (case A) or created (cases B/C) before
 * `createAcceptedTrade` runs, so neither write can carry the trade's id. The
 * trade already names its request (`accepted_trades.decision_request_id`); this
 * writes the other direction, `decision_requests.accepted_trade_id`, which is
 * what the Inbox accept path writes and what desktop Decisions reads. Without
 * it an executed Trade Lab trade showed there as never executed.
 *
 * Only fills an empty link, so it never repoints a request another path
 * already linked. Non-fatal like the other post-commit steps: the trade is
 * committed, and Decisions can still resolve an unlinked request from the
 * trade side (lib/desktop-decisions/execution-link).
 */
async function linkDecisionRequestToTrade(decisionRequestId: string, acceptedTradeId: string): Promise<void> {
  try {
    const { error } = await supabase
      .from('decision_requests')
      // The generated client types `decision_requests` updates as `never` (the
      // same error every other update in this file carries); cast rather than
      // add one more to the repo count.
      .update({ accepted_trade_id: acceptedTradeId, updated_at: new Date().toISOString() } as never)
      .eq('id', decisionRequestId)
      .is('accepted_trade_id', null)
    if (error) console.warn('[ExecuteSim] Failed to link decision request to its trade', error)
  } catch (e) {
    console.warn('[ExecuteSim] Link decision request to trade threw', e)
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Commit a working set of sim variants to the Trade Book.
 *
 * Failures on individual variants are caught and reported in `failures`
 * rather than aborting the whole batch — the PM gets partial-success
 * feedback and can re-execute the failures after fixing them.
 *
 * The `batch_id` is created up-front so that even partial success groups
 * the committed trades coherently. If ALL variants fail, the (empty) batch
 * is rolled back.
 */
export async function executeSimVariants(
  params: ExecuteSimVariantsParams,
): Promise<ExecuteSimVariantsResult> {
  const {
    variants, portfolioId, batchName, batchDescription, context, reasonsByVariantId,
    acknowledgedUnverified,
  } = params

  // Defensive: assert all variants belong to the requested portfolio.
  for (const v of variants) {
    if (v.portfolio_id !== portfolioId) {
      throw new Error(
        `Variant ${v.id} (${v.asset?.symbol || '?'}) belongs to portfolio ${v.portfolio_id}, expected ${portfolioId}`,
      )
    }
  }

  /*
   * ── The corporate-action gate, BEFORE anything is written ─────────────
   *
   * Placed above the batch insert on purpose. A refused execution must
   * leave no trace: the batch row below is a real write, and creating it
   * first would mean a denied request still produced a row someone has to
   * reconcile.
   *
   * This is Trade Lab's half of "the same rule everywhere". The Decision
   * Inbox asks the same function with the same intent; only the surface
   * differs. Simulation inside Trade Lab is NOT gated here, because a
   * provisional what-if is how a PM discovers the reconciliation is worth
   * doing. This is the EXECUTE path, where the money moves.
   */
  await assertCorporateActionAllowsExecution(variants, portfolioId, acknowledgedUnverified)

  // 1. Create the batch up-front.
  const sourceBuckets = new Set(variants.map(classifyVariantSource))
  const sourceType = sourceBuckets.size > 1 ? 'mixed' : Array.from(sourceBuckets)[0] || 'simulation'

  const { data: batchRow, error: batchErr } = await supabase
    .from('trade_batches')
    .insert({
      portfolio_id: portfolioId,
      name: batchName ?? null,
      description: batchDescription ?? null,
      status: 'active',
      source_type: sourceType,
      created_by: context.actorId,
    })
    .select('*')
    .single()

  if (batchErr || !batchRow) {
    throw new Error(`Failed to create trade_batch: ${batchErr?.message || 'unknown'}`)
  }
  const batch = batchRow as unknown as TradeBatch

  // 2. Commit each variant in PARALLEL.
  //
  // Previously this loop ran sequentially, firing ~10 DB round-trips
  // per variant (ensure TQI → resolve DR → insert accepted_trade →
  // finalize holdings → fold into sims → delete sim_trades → delete
  // variant). A 20-trade batch therefore needed ~200 sequential hops and
  // felt noticeably slow to PMs.
  //
  // Different variants touch disjoint rows for the common case (one
  // trade per asset per batch), so phase 1 — the commit itself plus the
  // idempotent resolve/advance steps — is safe to parallelize. Phase 2
  // (fold + sim_trade cleanup + variant delete) is hoisted out so it
  // runs ONCE across the whole batch: a single aggregated fold per
  // active simulation prevents last-write-wins races on the shared
  // `baseline_holdings` JSONB column, and a single `.in(...)` delete
  // replaces N sim-fetch + delete round-trips.
  type CommitSuccess = { ok: true; trade: AcceptedTradeWithJoins; variantId: string }
  type CommitFailure = { ok: false; failure: ExecuteSimVariantsResult['failures'][number] }
  type CommitResult = CommitSuccess | CommitFailure

  const commitResults: CommitResult[] = await Promise.all(
    variants.map(async (v): Promise<CommitResult> => {
      try {
        if (!v.sizing_input || !v.computed) {
          return {
            ok: false,
            failure: {
              variantId: v.id,
              symbol: v.asset?.symbol || '?',
              reason: 'No sizing entered',
            },
          }
        }

        const tradeQueueItemId = await ensureTradeQueueItem(v, context)

        let decisionRequestId = await findExistingPendingDR(v)
        if (decisionRequestId) {
          await markDRAccepted(decisionRequestId, context)
        } else {
          decisionRequestId = await createSelfProposedAcceptedDR(v, tradeQueueItemId, context)
        }
        const resolvedExistingDR = decisionRequestId

        const reason = reasonsByVariantId?.[v.id] ?? null
        const trade = await createAcceptedTrade(
          buildAcceptedTradeInput(v, decisionRequestId, tradeQueueItemId, batch.id, context, reason, batchDescription),
        )
        await linkDecisionRequestToTrade(decisionRequestId, trade.id)

        // Resolve orphan proposals + sibling DRs, and advance the TQI
        // in parallel — both are idempotent and non-fatal. Their helpers
        // wrap DB errors internally, so Promise.all won't surface a
        // rejection that would roll back the committed trade.
        if (tradeQueueItemId) {
          await Promise.all([
            resolveOrphanedIdeaArtifacts({
              tradeQueueItemId,
              portfolioId,
              acceptedTradeId: trade.id,
              excludeDecisionRequestId: resolvedExistingDR,
              ctx: context,
            }),
            advanceTradeIdeaAfterExecute(tradeQueueItemId, portfolioId, context),
          ])
        }

        return { ok: true, trade, variantId: v.id }
      } catch (e: any) {
        return {
          ok: false,
          failure: {
            variantId: v.id,
            symbol: v.asset?.symbol || '?',
            reason: e?.message || 'Unknown error',
          },
        }
      }
    }),
  )

  const trades: AcceptedTradeWithJoins[] = []
  const failures: ExecuteSimVariantsResult['failures'] = []
  const committedVariantIds: string[] = []
  for (const r of commitResults) {
    if (r.ok) {
      trades.push(r.trade)
      committedVariantIds.push(r.variantId)
    } else {
      failures.push(r.failure)
    }
  }

  // 3. If everything failed, drop the empty batch so it doesn't pollute
  // the Trade Book history.
  if (trades.length === 0) {
    await supabase.from('trade_batches').delete().eq('id', batch.id)
    // Nothing committed, so there is no background work to wait on — but the
    // field is not optional, so a caller can await it unconditionally.
    return { batch, trades, failures, settled: Promise.resolve() }
  }

  // 4. Post-commit cleanup — fire-and-forget.
  //
  // Previously this awaited a fold + bulk-delete + per-variant deletes
  // before returning. Those are housekeeping (keep sim baselines in sync,
  // clear the working set, drop lab_variants rows) and don't affect
  // whether the trades were committed. The Decision Recorded modal was
  // therefore delayed by the full cleanup time on a large batch —
  // hundreds of ms of perceived "still executing" after the actual
  // commits had already landed. Running cleanup in the background lets
  // the UI flip to the Decision Recorded moment immediately; the
  // client's optimistic cache patches already hide the committed
  // variants, so the user sees the new working set at the same time
  // they see the modal. Invalidations in the mutation's onSuccess pick
  // up the real rows from the server a moment later.
  //
  // Order inside the background task is preserved (fold before sim_trade
  // delete) so the SimulationPage sync effect can't observe an orphaned
  // sim_trade mid-flight.
  const committedAssetIds = Array.from(new Set(trades.map(t => t.asset_id)))
  // Handed back as `settled` rather than dropped on the floor. It was
  // fire-and-forget, which meant a caller that also writes
  // `baseline_holdings` — SimulationPage re-snapshots it from
  // portfolio_holdings after a bulk execute — was a second unordered writer
  // on the same column. Whichever landed last won: re-snapshot last gave the
  // right holdings, fold last added the trade's deltas to a baseline that
  // already contained them and doubled the position. Still not awaited here,
  // so the Decision Recorded modal appears as immediately as before.
  const settled = (async () => {
    try {
      await foldTradesIntoActiveSimulations(trades, portfolioId)
      await Promise.all([
        bulkDeleteSimulationTradesForAssets(portfolioId, committedAssetIds),
        Promise.all(
          /*
           * ARCHIVED, not deleted.
           *
           * `createAcceptedTrade` above wrote `lab_variant_id = v.id`, the
           * only record of which simulated line produced this trade. The FK
           * is ON DELETE SET NULL, so hard-deleting the variant here erased
           * that link seconds after writing it. Measured on production
           * 2026-11-15: 0 of 53 accepted trades carry a variant id, including
           * all 10 whose `source` is 'simulation'.
           *
           * `getVariantsForLab` filters `visibility_tier = 'active'`, so the
           * variant still leaves the working set and the Lab is unchanged.
           */
          committedVariantIds.map(vid =>
            archiveCommittedVariant(vid, context).catch(e => {
              console.warn('[ExecuteSim] archiveCommittedVariant failed (non-fatal, trade already committed)', vid, e)
            }),
          ),
        ),
      ])
    } catch (e) {
      console.warn('[ExecuteSim] background cleanup failed (non-fatal, trades committed)', e)
    }
  })()

  return { batch, trades, failures, settled }
}
