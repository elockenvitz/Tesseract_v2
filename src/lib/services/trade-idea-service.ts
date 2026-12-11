/**
 * Trade Idea Service
 *
 * THE ONLY WAY to mutate trade ideas.
 *
 * All UI components, API routes, and background jobs MUST use this service.
 * This ensures audit events are emitted for every state change.
 *
 * Core Concepts:
 * - Stage: exploring → researching → developing → ready_to_recommend
 *   (idea MATURITY — the vocabulary and the gate live in lib/ideas/stage-model)
 * - Outcome: executed | accepted | rejected | deferred — the result of a
 *   DECISION, recorded against a mature idea. Not a stage.
 * - Visibility Tier: active | trash | archive
 *
 * Stage Change Permissions:
 * - Only owner (created_by), assignee (assigned_to), or PM can move stages
 */

import { supabase } from '../supabase'
import { typedClient } from '../supabase-typed'
import {
  FINAL_STAGE,
  INITIAL_STAGE,
  isForwardMove as isForwardStageMove,
  missingForStage,
  gateErrorMessage,
  stageLabel,
  toIdeaStage,
} from '../ideas/stage-model'
import { fetchOutcomeEligibility } from '../decisions/outcome-eligibility'
import {
  emitAuditEvent,
  checkIdempotency,
  getChangedFields,
  createStateSnapshot,
  SYSTEM_ACTORS,
} from '../audit'
import { captureDecisionPriceSnapshot, outcomeToSnapshotType } from './decision-snapshot-service'
import { syncIdeaRevisitObligation, clearIdeaRevisitObligation } from '../memory/obligation-writer'
import { ideaClearReason } from '../memory/obligations'
import type {
  TradeStage,
  TradeOutcome,
  DecisionOutcome,
  VisibilityTier,
  TradeQueueStatus,
  ActionContext,
  MoveTarget,
  StateSnapshot as TradeStateSnapshot,
} from '../../types/trading'

// ============================================================
// Types
// ============================================================

export interface TradeIdeaState {
  id: string
  stage: TradeStage
  outcome: TradeOutcome | null
  visibility_tier: VisibilityTier
  status: TradeQueueStatus // Legacy field
  action: string
  urgency: string
  asset_id: string
  portfolio_id: string
  proposed_shares?: number | null
  proposed_weight?: number | null
  rationale?: string | null
  deleted_at?: string | null
  deleted_by?: string | null
  archived_at?: string | null
  previous_state?: TradeStateSnapshot | null
}

export interface MoveTradeIdeaParams {
  tradeId: string
  target: MoveTarget
  context: ActionContext
  note?: string
}

export interface DeleteTradeIdeaParams {
  tradeId: string
  context: ActionContext
  reason?: string
}

export interface RestoreTradeIdeaParams {
  tradeId: string
  context: ActionContext
  targetStage?: TradeStage
}

export interface BulkMoveParams {
  tradeIds: string[]
  target: MoveTarget
  context: ActionContext
  /** Recorded as `outcome_note` on every idea in the batch. Provenance for
   *  where a bulk outcome came from — without it, a row records that it was
   *  executed but not by what. */
  note?: string
}

export interface CreateTradeParams {
  portfolioId: string
  assetId: string
  action: string
  proposedWeight?: number | null
  proposedShares?: number | null
  targetPrice?: number | null
  urgency: string
  rationale?: string
  sharingVisibility?: 'private' | 'portfolio' | 'team' | 'public'
  context: ActionContext
  // Co-analyst - can also move stages like owner
  assignedTo?: string | null
  // Provenance - auto-captured origin context
  originType?: string
  originEntityType?: string | null
  originEntityId?: string | null
  originRoute?: string
  originMetadata?: Record<string, unknown>
  // Context tags - entity-based categorization
  contextTags?: Array<{
    entity_type: string
    entity_id: string
    display_name: string
  }>
}

export interface CreatePairTradeParams {
  portfolioId: string
  name?: string
  description?: string
  rationale?: string
  urgency: string
  legs: Array<{
    assetId: string
    action: string
    legType: 'long' | 'short'
    proposedWeight?: number | null
    proposedShares?: number | null
    targetPrice?: number | null
  }>
  context: ActionContext
}

export interface UpdateTradeIdeaParams {
  tradeId: string
  updates: {
    rationale?: string | null
    proposedWeight?: number | null
    proposedShares?: number | null
    targetPrice?: number | null
    stopLoss?: number | null
    takeProfit?: number | null
    conviction?: 'low' | 'medium' | 'high' | null
    timeHorizon?: 'short' | 'medium' | 'long' | null
    urgency?: string
    thesisText?: string | null
    expectedPositionSize?: number | null
    maxPositionSize?: number | null
    sharingVisibility?: 'private' | 'portfolio' | 'team' | 'public' | null
    contextTags?: Array<{
      entity_type: string
      entity_id: string
      display_name: string
    }> | null
  }
  context: ActionContext
}

// ============================================================
// Helpers
// ============================================================

/**
 * Derive the legacy `status` column from stage + outcome.
 *
 * TRANSITIONAL. `trade_queue_items.status` is a second, older lifecycle column
 * that many read sites still consult. It is written here so those sites keep
 * working, and it is derived — never authoritative. When the two disagree the
 * outcome is right, which is why outcome is checked first.
 *
 * The old version of this function collapsed `deep_research` and
 * `thesis_forming` to the same status, so anything reading `status` could not
 * tell two adjacent stages apart. With four stages the mapping is no longer
 * lossy in a way that hides a boundary: the one place two stages still share a
 * status is `researching`/`developing` → `simulating`, and `simulating` never
 * meant either of them precisely. Read `stage` if you need maturity.
 */
function stageToLegacyStatus(stage: TradeStage, outcome: TradeOutcome | null): TradeQueueStatus {
  if (outcome === 'executed' || outcome === 'accepted') return 'executed'
  if (outcome === 'rejected') return 'rejected'
  if (outcome === 'deferred') return 'cancelled' // Legacy has no 'deferred'

  switch (stage) {
    case 'exploring':
      return 'idea'
    case 'researching':
      return 'discussing'
    case 'developing':
      return 'simulating'
    case 'ready_to_recommend':
      // Legacy callers read 'deciding' to mean "mature, awaiting a decision".
      // The STAGE no longer says that; the status still does.
      return 'deciding'
    default:
      return 'idea'
  }
}

/**
 * Get org_id from context (returns undefined if not set)
 */
function getOrgId(context: ActionContext): string | undefined {
  // TODO: Get org_id from user's organization
  // Return undefined to let the database use NULL
  return undefined
}

/**
 * ── The columns these tables actually have, so the writes are checked ──────
 *
 * `createClient<Database>` resolves its schema generic to `never`, so every
 * write payload in this file was being checked against `never` -- which checks
 * nothing at all. This file holds 23 writes across five tables and is "THE
 * ONLY WAY to mutate trade ideas", so a misspelled column here compiles,
 * ships, and silently drops a field from the decision record.
 *
 * One symptom was already visible before this change: an `as never` cast on
 * the `revisit_at` update, written to silence the inert schema. A cast added
 * to quiet a type error is the type system being told to stop looking.
 *
 * Transcribed from `information_schema.columns` on production 2026-12-11, not
 * from the generated types. A column is optional here when the database gives
 * it a default or allows NULL. The two that are neither -- `asset_id` and
 * `stage` on `trade_queue_items` -- are required, so an insert that omits them
 * now fails to compile rather than failing at runtime with a NOT NULL
 * violation.
 *
 * Enum columns are typed `string` rather than re-declared here. Duplicating
 * `trade_stage`'s vocabulary in a second place is how the three competing
 * stage vocabularies happened; `lib/ideas/stage-model` owns that, and this
 * contract's job is the column NAME and its nullability.
 *
 * `src/lib/supabase-typed.ts` holds the one cast and the builder plumbing.
 */
interface TradeQueueItemRow {
  id?: string
  portfolio_id?: string | null
  asset_id: string
  action?: string | null
  proposed_shares?: number | null
  proposed_weight?: number | null
  target_price?: number | null
  urgency?: string | null
  status?: string | null
  priority?: number | null
  rationale?: string | null
  created_by?: string | null
  created_at?: string
  updated_at?: string | null
  approved_by?: string | null
  approved_at?: string | null
  executed_at?: string | null
  pair_trade_id?: string | null
  pair_leg_type?: string | null
  pair_id?: string | null
  sharing_visibility?: string | null
  expires_at?: string | null
  revisit_at?: string | null
  alert_at?: string | null
  deleted_at?: string | null
  deleted_by?: string | null
  previous_state?: unknown
  stage: string
  outcome?: string | null
  outcome_at?: string | null
  outcome_by?: string | null
  outcome_note?: string | null
  visibility_tier?: string | null
  archived_at?: string | null
  origin_type?: string | null
  origin_entity_type?: string | null
  origin_entity_id?: string | null
  origin_route?: string | null
  origin_metadata?: unknown
  context_tags?: unknown
  stop_loss?: number | null
  take_profit?: number | null
  conviction?: string | null
  time_horizon?: string | null
  assigned_to?: string | null
  decision_outcome?: string | null
  decision_reason?: string | null
  decided_by?: string | null
  decided_at?: string | null
  deferred_until?: string | null
  collaborators?: unknown
  research_depth?: number | null
  catalyst_clarity?: number | null
  stage_changed_at?: string | null
  thesis_text?: string | null
  organization_id?: string | null
  stage_migrated_from?: string | null
}

interface TradeProposalRow {
  id?: string
  trade_queue_item_id: string
  user_id: string
  lab_id?: string | null
  weight?: number | null
  shares?: number | null
  sizing_mode?: string | null
  sizing_context?: unknown
  notes?: string | null
  is_active?: boolean | null
  created_at?: string
  updated_at?: string | null
  portfolio_id: string
  proposal_type?: string | null
  analyst_input_requested?: boolean | null
  analyst_input_requested_at?: string | null
}

interface TradeLabRow {
  id?: string
  portfolio_id: string
  name?: string | null
  description?: string | null
  settings?: unknown
  legacy_simulation_id?: string | null
  created_at?: string
  updated_at?: string | null
  created_by?: string | null
}

interface TradeLabIdeaLinkRow {
  id?: string
  trade_lab_id: string
  trade_queue_item_id: string
  created_by?: string | null
  created_at?: string
  proposed_weight?: number | null
  proposed_shares?: number | null
}

interface PairTradeRow {
  id?: string
  portfolio_id: string
  name?: string | null
  description?: string | null
  rationale?: string | null
  thesis_summary?: string | null
  urgency?: string | null
  status?: string | null
  created_by?: string | null
  created_at?: string
  updated_at?: string | null
  expires_at?: string | null
  revisit_at?: string | null
  alert_at?: string | null
  deleted_at?: string | null
  deleted_by?: string | null
  previous_state?: unknown
}

interface TradeIdeaTables {
  trade_queue_items: TradeQueueItemRow
  trade_proposals: TradeProposalRow
  trade_labs: TradeLabRow
  trade_lab_idea_links: TradeLabIdeaLinkRow
  pair_trades: PairTradeRow
}

/**
 * The write client. Reads stay on `supabase`: the joined shapes this file
 * selects are not rows of these tables, and typing them as if they were would
 * be claiming something untrue.
 */
const db = typedClient<TradeIdeaTables>(supabase)

/**
 * Get a trade idea by ID
 */
async function getTradeIdea(tradeId: string): Promise<TradeIdeaState | null> {
  const { data, error } = await supabase
    .from('trade_queue_items')
    .select(`
      id, stage, outcome, visibility_tier, status,
      action, urgency, asset_id, portfolio_id,
      proposed_shares, proposed_weight, rationale,
      thesis_text, target_price, stop_loss, conviction, time_horizon,
      pair_id, pair_trade_id,
      deleted_at, deleted_by, archived_at, previous_state,
      assets (symbol),
      portfolios (id, name)
    `)
    .eq('id', tradeId)
    .single()

  if (error || !data) return null
  return data as TradeIdeaState
}

/**
 * What is missing before this trade can move to `targetStage`.
 *
 * The rules themselves live in `lib/ideas/stage-model`; this is the service's
 * thin adapter onto them. Three copies of this logic used to exist — here, in
 * `lib/mobile/pipeline-rows`, and inline in `TradeQueuePage` — with
 * deliberately different completeness. They now all call the same function.
 *
 * No longer async, and no longer queries `decision_requests`. The old version
 * required an active recommendation before entering `deciding`; submitting a
 * recommendation is now an explicit action rather than a stage transition, so
 * that gate moved to `submitRecommendation` where it belongs.
 */
function validateStageRequirements(
  trade: TradeIdeaState & { thesis_text?: string | null },
  targetStage: TradeStage
): string[] {
  return missingForStage(
    { rationale: trade.rationale, thesis_text: (trade as any).thesis_text },
    targetStage,
  )
}

/**
 * Get display name for a trade idea
 */
async function getTradeDisplayName(trade: TradeIdeaState): Promise<string> {
  const { data: asset } = await supabase
    .from('assets')
    .select('symbol')
    .eq('id', trade.asset_id)
    .single()

  return `${trade.action.toUpperCase()} ${asset?.symbol || 'Unknown'}`
}

/**
 * Is this stage/outcome move legal at all?
 *
 * Movement between stages is free in both directions — research is not linear,
 * and an idea that turns out to be less understood than you thought must be
 * able to go back. What this function blocks is only the two things that are
 * genuinely incoherent.
 *
 * ── Where an outcome may be recorded ──────────────────────────────────────
 *
 * Not here. Whether an outcome may be recorded depends on whether a DECISION
 * was recorded, which is a fact about `decision_requests` and
 * `accepted_trades` — see `lib/decisions/outcome-eligibility`. It needs a
 * query, so it happens in `moveTradeIdea` rather than in this sync predicate.
 *
 * What used to be here was `stage !== 'deciding'`, mechanically renamed to
 * `stage !== 'ready_to_recommend'` in the four-stage pass. Both used maturity
 * as evidence of a decision, which it is not: an idea can sit at
 * `ready_to_recommend` for a month with no recommendation ever submitted, and
 * that rule would still have let a drag-and-drop stamp an outcome on it.
 */
function validateStageTransition(
  _fromStage: TradeStage,
  fromOutcome: TradeOutcome | null,
  target: MoveTarget
): { valid: boolean; error?: string } {
  const { outcome: toOutcome } = target

  // A decision, once recorded, is not silently rewritten. Clearing it by
  // moving the idea back down the pipeline is still allowed — that is a
  // deliberate reopening, and it is audited.
  if (fromOutcome !== null && toOutcome && toOutcome !== fromOutcome) {
    return { valid: false, error: 'Trade has already been decided. Cannot change decision.' }
  }

  return { valid: true }
}

/**
 * Check if user can modify a trade idea's stage
 * User must be: owner (created_by), assignee (assigned_to), or PM/portfolio owner
 */
export async function canUserMoveStage(tradeId: string, userId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('can_modify_trade_stage', {
    p_trade_id: tradeId,
    p_user_id: userId,
  })

  if (error) {
    console.error('Error checking stage permissions:', error)
    return false
  }

  return data === true
}

/**
 * Check if user is PM/owner of a portfolio
 */
export async function isUserPortfolioPM(portfolioId: string, userId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('is_portfolio_pm', {
    p_portfolio_id: portfolioId,
    p_user_id: userId,
  })

  if (error) {
    console.error('Error checking PM status:', error)
    return false
  }

  return data === true
}

// ============================================================
// Core Service Functions
// ============================================================

/**
 * Move a trade idea to a new stage/outcome
 *
 * This is THE function for all state changes.
 * All UI actions (drag/drop, buttons, bulk) must call this.
 */
export async function moveTradeIdea(params: MoveTradeIdeaParams): Promise<void> {
  const { tradeId, target, context, note } = params

  // Run idempotency check and state fetch in parallel
  const [idempotencyResult, currentTrade] = await Promise.all([
    context.requestId
      ? checkIdempotency({
          requestId: context.requestId,
          entityType: 'trade_idea',
          entityId: tradeId,
          actionType: 'move_stage',
        })
      : Promise.resolve(false),
    getTradeIdea(tradeId),
  ])

  if (idempotencyResult) {
    return
  }
  if (!currentTrade) {
    throw new Error(`Trade not found: ${tradeId}`)
  }

  // Check visibility - can't move items in trash or archive
  if (currentTrade.visibility_tier !== 'active') {
    throw new Error(`Cannot move trade in ${currentTrade.visibility_tier}. Restore it first.`)
  }

  // Validate transition
  const validation = validateStageTransition(
    currentTrade.stage,
    currentTrade.outcome,
    target
  )
  if (!validation.valid) {
    throw new Error(validation.error)
  }

  // No change needed
  if (
    currentTrade.stage === target.stage &&
    currentTrade.outcome === (target.outcome || null)
  ) {
    return
  }

  // An outcome may only be recorded once a decision actually has been.
  //
  // This is the check that used to read `stage !== 'ready_to_recommend'`.
  // Maturity was never evidence of a decision; `decision_requests` and
  // `accepted_trades` are. Both promotion paths in `accepted-trade-service`
  // create the accepted_trade BEFORE calling this, so the evidence is already
  // in place for them.
  if (target.outcome) {
    const eligibility = await fetchOutcomeEligibility(tradeId)
    if (!eligibility.eligible) {
      throw new Error(eligibility.reason ?? 'No recorded decision for this idea.')
    }
  }

  // Block promotions that are not yet earned. Moving backward is always
  // allowed — see `missingForStage`.
  //
  // EXCEPTION: a move that carries an outcome is RECORDING a decision, not
  // promoting the idea. Running the maturity gate there would make accepting a
  // recommendation fail inside the try/catch in
  // `acceptFromInboxToAcceptedTrade`, silently leaving the idea at its prior
  // stage and stranding a card on the board.
  if (isForwardStageMove(currentTrade.stage, target.stage) && !target.outcome) {
    const missing = validateStageRequirements(currentTrade, target.stage)
    if (missing.length > 0) {
      throw new Error(gateErrorMessage(target.stage, missing))
    }
  }

  // Build update object
  const now = new Date().toISOString()
  const updates: Record<string, unknown> = {
    stage: target.stage,
    status: stageToLegacyStatus(target.stage, target.outcome || null),
    updated_at: now,
  }

  // Handle outcome
  // NOTE: outcome='accepted' should ONLY be set via accepted-trade-service.ts
  // when an accepted_trade is actually created. Do not call moveTradeIdea with
  // outcome='accepted' from Trade Sheets, Trade Plans, or other indirect paths.
  if (target.outcome) {
    updates.outcome = target.outcome
    updates.outcome_at = now
    updates.outcome_by = context.actorId
    updates.outcome_note = note || null

    // Legacy fields
    if (target.outcome === 'executed') {
      updates.approved_by = context.actorId
      updates.approved_at = now
      updates.executed_at = now
    }
  } else if (target.stage !== FINAL_STAGE && currentTrade.outcome) {
    // Demoting a decided idea reopens it: the recorded decision no longer
    // describes where the idea is, so it is cleared rather than left to
    // contradict the stage.
    updates.outcome = null
    updates.outcome_at = null
    updates.outcome_by = null
    updates.outcome_note = null
    updates.deferred_until = null  // Clear defer date when restoring
  }

  // Leaving the end of the pipeline retracts any live recommendation — an idea
  // back in Developing is not being advocated, so it must not sit in someone's
  // Decision Inbox.
  const movingOutOfDeciding =
    currentTrade.stage === FINAL_STAGE && target.stage !== FINAL_STAGE

  // Handle deferred_until date (only for deferred outcome)
  if (target.outcome === 'deferred') {
    if (target.deferredUntil) {
      updates.deferred_until = target.deferredUntil
    }
    // Save current state so we know where to return when resurfacing
    updates.previous_state = {
      status: currentTrade.status,
      stage: currentTrade.stage,
      outcome: currentTrade.outcome,
    }
  } else if (target.outcome !== 'deferred') {
    updates.deferred_until = null
    // Clear previous_state when not deferring
    if (currentTrade.outcome === 'deferred') {
      updates.previous_state = null
    }
  }

  // Perform update — this is the critical path; everything after is fire-and-forget
  const { error } = await supabase
    .from('trade_queue_items')
    .update(updates)
    .eq('id', tradeId)

  if (error) {
    /*
     * "idea", not "trade".
     *
     * This function only ever writes `trade_queue_items`; it has never
     * touched an `accepted_trade`. The old wording was harmless shorthand
     * until this message began surfacing to a PM through the fan-in, next to
     * a trade that HAD committed — at which point "Failed to move trade"
     * reads as the trade failing, which is the opposite of what happened.
     */
    throw new Error(`Failed to update the idea: ${error.message}`)
  }

  // ── Post-update side-effects (fire-and-forget) ──
  // These must NOT block the mutation from resolving so the UI stays snappy.

  const sideEffects: Promise<void>[] = []

  // ── The work resumed, so the revisit obligation is satisfied ─────────
  //
  // A stage change is somebody picking the idea back up; a terminal outcome
  // or an archive means there is nothing to come back to. Either way the
  // promise we made when they parked it has been kept and the obligation
  // closes.
  //
  // Not cleared merely because the due date arrived, and not cleared
  // because someone looked at the idea. The due date means "eligible for
  // attention again"; an obligation that clears on sight is a reminder that
  // deletes itself the moment it becomes useful.
  //
  // `revisit_at` itself is deliberately left alone here. It is the user's
  // own note about when they wanted this back, and the suppression window
  // has already passed or they would not be moving it.
  {
    const stageChanged = currentTrade.stage !== target.stage
    const reason = ideaClearReason({
      isTerminal: !!target.outcome,
      stageAdvanced: stageChanged,
    })
    if (reason) {
      sideEffects.push(
        (async () => {
          await clearIdeaRevisitObligation({
            organizationId: (currentTrade as { organization_id?: string | null }).organization_id ?? null,
            tradeQueueItemId: tradeId,
            reason,
          })
        })(),
      )
    }
  }

  // Capture decision price snapshot on outcome set
  if (target.outcome) {
    const snapshotType = outcomeToSnapshotType(target.outcome)
    if (snapshotType) {
      sideEffects.push(
        captureDecisionPriceSnapshot({
          tradeQueueItemId: tradeId,
          assetId: currentTrade.asset_id,
          portfolioId: currentTrade.portfolio_id || null,
          snapshotType,
          actorId: context.actorId,
        }).catch(err => {
          console.error(`[TRADE] Failed to capture ${snapshotType} price snapshot for ${tradeId}:`, err)
        }) as Promise<void>
      )
    }
  }

  // Cancel all active proposals when moving out of deciding stage
  if (movingOutOfDeciding) {
    sideEffects.push(
      supabase
        .from('trade_proposals')
        .update({ is_active: false, updated_at: now })
        .eq('trade_queue_item_id', tradeId)
        .eq('is_active', true)
        .then(({ error: proposalError }) => {
          if (proposalError) {
            console.error(`Failed to cancel proposals when moving out of deciding: ${proposalError.message}`)
          }
        })
    )
  }

  // Build display name from already-fetched data (no extra DB query)
  const assetSymbol = (currentTrade as any).assets?.symbol || 'Unknown'
  const displayName = `${currentTrade.action.toUpperCase()} ${assetSymbol}`

  // Determine action type
  const isOutcomeSet = target.outcome && !currentTrade.outcome
  const actionType = isOutcomeSet ? 'set_outcome' : 'move_stage'

  // Emit audit event (fire-and-forget)
  sideEffects.push(
    emitAuditEvent({
      actor: { id: context.actorId, type: 'user', role: context.actorRole },
      entity: {
        type: 'trade_idea',
        id: tradeId,
        displayName,
      },
      action: { type: actionType, category: 'state_change' },
      state: {
        from: { stage: currentTrade.stage, outcome: currentTrade.outcome },
        to: { stage: target.stage, outcome: target.outcome || null },
      },
      changedFields: target.outcome ? ['stage', 'outcome'] : ['stage'],
      metadata: {
        request_id: context.requestId,
        ui_source: context.uiSource,
        batch_id: context.batchId,
        batch_index: context.batchIndex,
        batch_total: context.batchTotal,
        from_stage: currentTrade.stage,
        to_stage: target.stage,
        from_outcome: currentTrade.outcome,
        to_outcome: target.outcome || null,
        note,
        proposals_cancelled: movingOutOfDeciding,
      },
      orgId: getOrgId(context),
      teamId: undefined,
      actorName: context.actorName,
      actorEmail: context.actorEmail,
    }).catch(err => {
      console.error(`[TRADE] Failed to emit audit event for ${tradeId}:`, err)
    })
  )

  // Run all side-effects concurrently, don't await — let mutation resolve immediately
  Promise.allSettled(sideEffects).catch(e => console.warn('[TradeIdea] Side effects failed:', e))
}

/**
 * Delete a trade idea (soft delete to trash)
 */
export async function deleteTradeIdea(params: DeleteTradeIdeaParams): Promise<void> {
  const { tradeId, context, reason } = params

  // Idempotency check
  if (context.requestId) {
    const isDuplicate = await checkIdempotency({
      requestId: context.requestId,
      entityType: 'trade_idea',
      entityId: tradeId,
      actionType: 'delete',
    })
    if (isDuplicate) {
      return
    }
  }

  // Get current state
  const currentTrade = await getTradeIdea(tradeId)
  if (!currentTrade) {
    throw new Error(`Trade not found: ${tradeId}`)
  }

  if (currentTrade.visibility_tier === 'trash') {
    throw new Error('Trade is already in trash')
  }

  if (currentTrade.visibility_tier === 'archive') {
    throw new Error('Cannot delete archived trade')
  }

  // Snapshot previous state for restore
  const previousState: TradeStateSnapshot = {
    stage: currentTrade.stage,
    outcome: currentTrade.outcome,
    visibility_tier: currentTrade.visibility_tier,
    updated_at: new Date().toISOString(),
  }

  const now = new Date().toISOString()

  // Perform soft delete
  const { error } = await supabase
    .from('trade_queue_items')
    .update({
      visibility_tier: 'trash',
      status: 'deleted', // Legacy status
      deleted_at: now,
      deleted_by: context.actorId,
      previous_state: previousState,
      updated_at: now,
    })
    .eq('id', tradeId)

  if (error) {
    throw new Error(`Failed to delete trade: ${error.message}`)
  }

  // Get display name for audit
  const displayName = await getTradeDisplayName(currentTrade)

  // Emit audit event
  await emitAuditEvent({
    actor: { id: context.actorId, type: 'user', role: context.actorRole },
    entity: {
      type: 'trade_idea',
      id: tradeId,
      displayName,
    },
    action: { type: 'delete', category: 'lifecycle' },
    state: {
      from: { stage: currentTrade.stage, outcome: currentTrade.outcome, visibility_tier: 'active' },
      to: { stage: currentTrade.stage, outcome: currentTrade.outcome, visibility_tier: 'trash' },
    },
    changedFields: ['visibility_tier', 'deleted_at', 'deleted_by'],
    metadata: {
      request_id: context.requestId,
      ui_source: context.uiSource,
      reason,
      previous_state: previousState,
    },
    orgId: getOrgId(context),
    teamId: undefined,
    actorName: context.actorName,
    actorEmail: context.actorEmail,
  })
}

/**
 * Archive a trade idea (permanent - for compliance)
 * Archived trades cannot be restored.
 */
export async function archiveTradeIdea(params: {
  tradeId: string
  context: ActionContext
  reason?: string
}): Promise<void> {
  const { tradeId, context, reason } = params

  // Idempotency check
  if (context.requestId) {
    const isDuplicate = await checkIdempotency({
      requestId: context.requestId,
      entityType: 'trade_idea',
      entityId: tradeId,
      actionType: 'archive',
    })
    if (isDuplicate) {
      return
    }
  }

  // Get current state
  const currentTrade = await getTradeIdea(tradeId)
  if (!currentTrade) {
    throw new Error(`Trade not found: ${tradeId}`)
  }

  if (currentTrade.visibility_tier === 'archive') {
    throw new Error('Trade is already archived')
  }

  const now = new Date().toISOString()

  // Perform archive
  const { error } = await supabase
    .from('trade_queue_items')
    .update({
      visibility_tier: 'archive',
      status: 'archived',
      archived_at: now,
      updated_at: now,
    })
    .eq('id', tradeId)

  if (error) {
    throw new Error(`Failed to archive trade: ${error.message}`)
  }

  // Get display name for audit
  const displayName = await getTradeDisplayName(currentTrade)

  // Emit audit event
  await emitAuditEvent({
    actor: { id: context.actorId, type: 'user', role: context.actorRole },
    entity: {
      type: 'trade_idea',
      id: tradeId,
      displayName,
    },
    action: { type: 'archive', category: 'lifecycle' },
    state: {
      from: { stage: currentTrade.stage, outcome: currentTrade.outcome, visibility_tier: currentTrade.visibility_tier },
      to: { stage: currentTrade.stage, outcome: currentTrade.outcome, visibility_tier: 'archive' },
    },
    changedFields: ['visibility_tier', 'archived_at', 'status'],
    metadata: {
      request_id: context.requestId,
      ui_source: context.uiSource,
      reason,
    },
    orgId: getOrgId(context),
    teamId: undefined,
    actorName: context.actorName,
    actorEmail: context.actorEmail,
  })
}

/**
 * Restore a trade idea from trash
 */
export async function restoreTradeIdea(params: RestoreTradeIdeaParams): Promise<void> {
  const { tradeId, context, targetStage } = params

  // Idempotency check
  if (context.requestId) {
    const isDuplicate = await checkIdempotency({
      requestId: context.requestId,
      entityType: 'trade_idea',
      entityId: tradeId,
      actionType: 'restore',
    })
    if (isDuplicate) {
      return
    }
  }

  // Get current state
  const currentTrade = await getTradeIdea(tradeId)
  if (!currentTrade) {
    throw new Error(`Trade not found: ${tradeId}`)
  }

  if (currentTrade.visibility_tier === 'active') {
    throw new Error('Trade is not in trash')
  }

  if (currentTrade.visibility_tier === 'archive') {
    throw new Error('Cannot restore archived trades. Contact compliance for access.')
  }

  // Determine restore stage.
  //
  // `previous_state` is jsonb written when the idea was deferred or trashed,
  // and it stores the stage as free text. The four-stage migration does NOT
  // rewrite it, so this is the one path that can still hand back a retired
  // value — at any point in the future, not just during the rollout. Coerce
  // it rather than trusting it. The old fallback here was the literal
  // 'idea', which is itself now a retired value.
  const previousState = currentTrade.previous_state as TradeStateSnapshot | null
  const restoreStage = toIdeaStage(targetStage || previousState?.stage)

  const now = new Date().toISOString()

  // Perform restore
  const { error } = await supabase
    .from('trade_queue_items')
    .update({
      visibility_tier: 'active',
      stage: restoreStage,
      status: stageToLegacyStatus(restoreStage, null),
      outcome: null, // Clear outcome on restore
      deleted_at: null,
      deleted_by: null,
      previous_state: null,
      updated_at: now,
    })
    .eq('id', tradeId)

  if (error) {
    throw new Error(`Failed to restore trade: ${error.message}`)
  }

  // Get display name
  const displayName = await getTradeDisplayName(currentTrade)

  // Emit audit event
  await emitAuditEvent({
    actor: { id: context.actorId, type: 'user', role: context.actorRole },
    entity: {
      type: 'trade_idea',
      id: tradeId,
      displayName,
    },
    action: { type: 'restore', category: 'lifecycle' },
    state: {
      from: { stage: currentTrade.stage, outcome: currentTrade.outcome, visibility_tier: 'trash' },
      to: { stage: restoreStage, outcome: null, visibility_tier: 'active' },
    },
    changedFields: ['visibility_tier', 'stage', 'deleted_at', 'deleted_by'],
    metadata: {
      request_id: context.requestId,
      ui_source: context.uiSource,
      restored_to_stage: restoreStage,
    },
    orgId: getOrgId(context),
    teamId: undefined,
    actorName: context.actorName,
    actorEmail: context.actorEmail,
  })
}

/**
 * Snooze an idea: hide it now, bring it back later.
 *
 * ── Why this exists separately from a decision ────────────────────────────
 *
 * The detail modal's "Defer" wrote `outcome = 'deferred'`, which made the idea
 * terminal — `isTerminalIdea` treats ANY non-null outcome as an end state. So
 * an analyst parking an idea for three weeks was recorded as having concluded
 * it, and the idea left the live pipeline for good.
 *
 * Deferring in the Decision Inbox is a different act and keeps its meaning: a
 * decision-maker looking at a submitted recommendation and answering "not
 * now". That is a real decision, it lives on `decision_requests.status`, and
 * it still satisfies outcome eligibility. This one is a personal reminder
 * about an idea nobody has been asked to decide on yet.
 *
 * `revisit_at` is the column `useAttention`'s defer already writes; this is
 * the same mechanism, given a service function so both callers share it and
 * the action is audited.
 *
 * Writes no outcome, no status, and no stage. A snoozed idea is simply an
 * undecided idea with a date on it.
 */
export async function snoozeTradeIdea(params: {
  tradeId: string
  revisitAt: string | null
  context: ActionContext
  note?: string | null
  /**
   * What the person said they were waiting for. Optional.
   *
   * Distinct from `note` above, which is audit metadata about the action.
   * This is the user's stated INTENT and it lives on the obligation, where
   * the resurfacing card reads it — so the card can say "you parked this
   * while waiting for the Q3 print" instead of only "you asked to revisit
   * this".
   *
   * It is a record of what they said, never an evaluated condition: the
   * product has no way to know whether the thing they named happened.
   */
  waitingFor?: string | null
}): Promise<void> {
  const { tradeId, revisitAt, context, note, waitingFor } = params

  const { data: current } = await supabase
    .from('trade_queue_items')
    .select('id, revisit_at, action, organization_id, created_by, assets(symbol)')
    .eq('id', tradeId)
    .maybeSingle()

  const row = current as any
  if (!row) throw new Error(`Trade not found: ${tradeId}`)

  const { error } = await db
    .from('trade_queue_items')
    // The `as never` cast that used to be on this payload is GONE. It read
    // "the generated Database type has no Relationships, which collapses
    // every update argument to `never`" -- true, and the cast was the type
    // system being told to stop looking. The contract above checks it
    // properly, so `revisit_at` is now verified to be a real column.
    //
    // `updated_at` is deliberately NOT written here any more.
    //
    // It used to be, and it made this action actively harmful. Staleness
    // heuristics read `updated_at` as "last worked on"; snoozing bumped it,
    // so the single action a user took in order to be reminded later reset
    // the clock that might otherwise have resurfaced the idea. Parking work
    // made it LESS likely to come back.
    //
    // Scheduling a revisit is not working on the investment case. Omitting
    // the bump is the smallest correct fix: it changes this one write, not
    // what `updated_at` means anywhere else. The proper separation is a
    // `last_worked_on_at` distinct from row mtime — noted in the backlog,
    // out of scope here.
    .update({ revisit_at: revisitAt })
    .eq('id', tradeId)

  if (error) throw error

  // ── The durable half of the promise ──────────────────────────────────
  //
  // `revisit_at` is the date; the obligation is the commitment to act on
  // it. Written after the canonical column so a failure here cannot leave
  // an obligation pointing at a snooze that was never applied.
  //
  // Best-effort, like the Memory Spine writers and for the same reason: a
  // user parking an idea must not be told their snooze failed because an
  // append-only log was briefly unavailable. The cost is honest — the idea
  // is suppressed but we may not proactively resurface it. Suppression
  // reads the canonical column, so the idea still reappears on its own
  // date; what is lost is the "you asked to revisit this" prompt, not the
  // work.
  await syncIdeaRevisitObligation({
    organizationId: row.organization_id ?? null,
    tradeQueueItemId: tradeId,
    ownerId: context.actorId,
    revisitAt,
    waitingFor: waitingFor ?? null,
  })

  await emitAuditEvent({
    actor: { id: context.actorId, type: 'user', role: context.actorRole },
    entity: {
      type: 'trade_idea',
      id: tradeId,
      displayName: `${String(row.action ?? '').toUpperCase()} ${row.assets?.symbol ?? 'Unknown'}`,
    },
    // Not `set_outcome`: nothing was decided. This is a field edit.
    action: { type: 'update_field', category: 'field_edit' },
    state: {
      from: { revisit_at: row.revisit_at ?? null },
      to: { revisit_at: revisitAt },
    },
    changedFields: ['revisit_at'],
    metadata: {
      request_id: context.requestId,
      ui_source: context.uiSource,
      note: note ?? null,
      // Whether a reason was given, not the reason itself. The words live
      // on the obligation — one home, so the audit trail and the card
      // cannot end up quoting different things.
      waiting_for_given: !!waitingFor?.trim(),
    },
    orgId: getOrgId(context),
    teamId: undefined,
    actorName: context.actorName,
    actorEmail: context.actorEmail,
  }).catch((e) => console.warn('[snoozeTradeIdea] audit emit failed:', e))
}

/**
 * Clear an idea's outcome when nothing supports it any more.
 *
 * Called after an accepted trade is reverted. It does NOT assume the revert
 * invalidated the decision — it re-asks `fetchOutcomeEligibility`, the same
 * question `moveTradeIdea` asks before allowing an outcome to be written, and
 * clears only when the answer has become no.
 *
 * That distinction is the whole value of the function. An idea can carry
 * several accepted trades, and `revertAcceptedTrade` only resets the decision
 * request when `trade.source === 'inbox'` — so after reverting one simulation
 * promotion the decision may still stand, and blanking the outcome would
 * destroy a correct record.
 *
 * ── What is NOT erased ────────────────────────────────────────────────────
 *
 * `audit_events` holds the original `set_outcome` event, with its from/to
 * state and actor, and is append-only by design (`docs/adr/0001`). This
 * touches only the mutable current-state columns, and emits its own audit
 * event so the clearing is itself part of the record. The history of "this
 * was executed, then reverted" survives in full; what stops being true is the
 * row's claim that it is executed NOW.
 *
 * Returns whether it cleared anything, so callers can report it.
 */
export async function reconcileOutcomeAfterRevert(
  tradeId: string,
  context: ActionContext,
): Promise<{ cleared: boolean }> {
  const { data: current } = await supabase
    .from('trade_queue_items')
    .select('id, stage, outcome, status, action, asset_id, assets(symbol)')
    .eq('id', tradeId)
    .maybeSingle()

  const row = current as any
  if (!row || row.outcome == null) return { cleared: false }

  const eligibility = await fetchOutcomeEligibility(tradeId)
  if (eligibility.eligible) return { cleared: false }

  const { error } = await supabase
    .from('trade_queue_items')
    .update({
      outcome: null,
      outcome_at: null,
      outcome_by: null,
      outcome_note: null,
      // The legacy mirror has to come back too, or `isTerminalIdea` keeps
      // reading the idea as finished from `status` alone.
      status: stageToLegacyStatus(toIdeaStage(row.stage), null),
      // A reverted decision is not a deferral any more either.
      deferred_until: null,
      approved_by: null,
      approved_at: null,
      executed_at: null,
      updated_at: new Date().toISOString(),
    } as never)
    .eq('id', tradeId)

  if (error) throw error

  await emitAuditEvent({
    actor: { id: context.actorId, type: 'user', role: context.actorRole },
    entity: {
      type: 'trade_idea',
      id: tradeId,
      displayName: `${String(row.action ?? '').toUpperCase()} ${row.assets?.symbol ?? 'Unknown'}`,
    },
    action: { type: 'set_outcome', category: 'state_change' },
    state: {
      from: { stage: row.stage, outcome: row.outcome },
      to: { stage: row.stage, outcome: null },
    },
    changedFields: ['outcome', 'status'],
    metadata: {
      request_id: context.requestId,
      ui_source: context.uiSource,
      reason: 'accepted_trade_reverted',
      cleared_outcome: row.outcome,
    },
    orgId: getOrgId(context),
    teamId: undefined,
    actorName: context.actorName,
    actorEmail: context.actorEmail,
  }).catch((e) => console.warn('[reconcileOutcomeAfterRevert] audit emit failed:', e))

  return { cleared: true }
}

/**
 * Bulk move multiple trade ideas
 */
export async function bulkMoveTradeIdeas(params: BulkMoveParams): Promise<{
  succeeded: string[]
  failed: Array<{ tradeId: string; error: string }>
}> {
  const { tradeIds, target, context, note } = params
  const batchId = crypto.randomUUID()

  const succeeded: string[] = []
  const failed: Array<{ tradeId: string; error: string }> = []

  for (let i = 0; i < tradeIds.length; i++) {
    const tradeId = tradeIds[i]

    try {
      await moveTradeIdea({
        tradeId,
        target,
        note,
        context: {
          ...context,
          requestId: context.requestId ? `${context.requestId}-${i}` : crypto.randomUUID(),
          batchId,
          batchIndex: i,
          batchTotal: tradeIds.length,
        },
      })
      succeeded.push(tradeId)
    } catch (error) {
      failed.push({
        tradeId,
        error: error instanceof Error ? error.message : 'Unknown error',
      })
    }
  }

  return { succeeded, failed }
}

/**
 * Archive trade ideas that have been in trash for > 30 days
 *
 * Run this as a scheduled job (daily cron)
 */
export async function autoArchiveDeletedTradeIdeas(): Promise<{ archived: number }> {
  const cutoffDate = new Date()
  cutoffDate.setDate(cutoffDate.getDate() - 30)

  // Find trades to archive
  const { data: tradesToArchive, error: findError } = await supabase
    .from('trade_queue_items')
    .select('id, stage, outcome, action, asset_id, deleted_at')
    .eq('visibility_tier', 'trash')
    .not('deleted_at', 'is', null)
    .lt('deleted_at', cutoffDate.toISOString())

  if (findError) {
    throw new Error(`Failed to find trades to archive: ${findError.message}`)
  }

  if (!tradesToArchive || tradesToArchive.length === 0) {
    return { archived: 0 }
  }

  const now = new Date().toISOString()
  const batchId = crypto.randomUUID()

  // Update all to archive
  const { error: updateError } = await supabase
    .from('trade_queue_items')
    .update({
      visibility_tier: 'archive',
      archived_at: now,
      updated_at: now,
    })
    .in('id', tradesToArchive.map(t => t.id))

  if (updateError) {
    throw new Error(`Failed to archive trades: ${updateError.message}`)
  }

  // Log activity for each trade
  for (const trade of tradesToArchive) {
    const { data: asset } = await supabase
      .from('assets')
      .select('symbol')
      .eq('id', trade.asset_id)
      .single()

    const displayName = `${trade.action.toUpperCase()} ${asset?.symbol || 'Unknown'}`

    await emitAuditEvent({
      actor: SYSTEM_ACTORS.AUTO_ARCHIVE,
      entity: {
        type: 'trade_idea',
        id: trade.id,
        displayName,
      },
      action: { type: 'auto_archive', category: 'system' },
      state: {
        from: { stage: trade.stage, outcome: trade.outcome, visibility_tier: 'trash' },
        to: { stage: trade.stage, outcome: trade.outcome, visibility_tier: 'archive' },
      },
      metadata: {
        batch_id: batchId,
        reason: 'Auto-archived after 30 days in trash',
        deleted_at: trade.deleted_at,
      },
      orgId: undefined,
    })
  }

  return { archived: tradesToArchive.length }
}

// ============================================================
// Create Functions
// ============================================================

/**
 * Create a new trade idea
 */
export async function createTradeIdea(params: CreateTradeParams): Promise<{ id: string }> {
  const {
    portfolioId,
    assetId,
    action,
    proposedWeight,
    proposedShares,
    targetPrice,
    urgency,
    rationale,
    sharingVisibility,
    context,
    assignedTo,
    // Provenance
    originType,
    originEntityType,
    originEntityId,
    originRoute,
    originMetadata,
    // Context tags
    contextTags,
  } = params

  // Create the trade
  const { data, error } = await db
    .from('trade_queue_items')
    .insert({
      portfolio_id: portfolioId,
      asset_id: assetId,
      action,
      proposed_weight: proposedWeight,
      proposed_shares: proposedShares,
      target_price: targetPrice,
      urgency,
      rationale,
      sharing_visibility: sharingVisibility || 'private',
      stage: INITIAL_STAGE,
      outcome: null,
      visibility_tier: 'active',
      status: 'idea', // Legacy
      created_by: context.actorId,
      assigned_to: assignedTo || null,
      // Provenance fields
      origin_type: originType || 'manual',
      origin_entity_type: originEntityType || null,
      origin_entity_id: originEntityId || null,
      origin_route: originRoute || null,
      origin_metadata: originMetadata || {},
      // Context tags
      context_tags: contextTags || [],
    })
    // The type parameter is required: nothing can infer a row shape from a
    // `select` string. Without it the result is `unknown` and every use of
    // `data` downstream is a diagnostic -- which is what `guard:types:new`
    // reported on the first run of this change.
    .select<Array<{ id: string }>>('id')
    .single()

  if (error) {
    throw new Error(`Failed to create trade: ${error.message}`)
  }

  // Get asset symbol for display name
  const { data: asset } = await supabase
    .from('assets')
    .select('symbol')
    .eq('id', assetId)
    .single()

  const displayName = `${action.toUpperCase()} ${asset?.symbol || 'Unknown'}`

  // Emit audit event
  await emitAuditEvent({
    actor: { id: context.actorId, type: 'user', role: context.actorRole },
    entity: {
      type: 'trade_idea',
      id: data.id,
      displayName,
    },
    action: { type: 'create', category: 'lifecycle' },
    state: {
      from: null,
      to: {
        // Matches the insert above.
        stage: INITIAL_STAGE,
        outcome: null,
        visibility_tier: 'active',
        action,
        urgency,
        proposed_weight: proposedWeight,
        proposed_shares: proposedShares,
      },
    },
    changedFields: ['stage', 'action', 'urgency', 'asset_id', 'portfolio_id'],
    metadata: {
      request_id: context.requestId,
      ui_source: context.uiSource,
      asset_id: assetId,
      portfolio_id: portfolioId,
      asset_symbol: asset?.symbol,
    },
    orgId: getOrgId(context),
    teamId: undefined,
    actorName: context.actorName,
    actorEmail: context.actorEmail,
    assetSymbol: asset?.symbol,
  })

  // Auto-link to trade lab for this portfolio (create if needed)
  if (portfolioId) {
    // Find or create trade lab for this portfolio
    // This read goes through `db` as well, which is the one case where that is
    // honest: `select('id')` on `trade_labs` IS a subset of a row of that
    // table, unlike the joined shapes elsewhere in this file. It has to, or
    // `existingLab` infers as `null` from the untyped client and the
    // `existingLab = newLab` assignment below does not compile.
    let { data: existingLab } = await db
      .from('trade_labs')
      .select<Array<{ id: string }>>('id')
      .eq('portfolio_id', portfolioId)
      .single()

    if (!existingLab) {
      // Get portfolio name for lab naming
      const { data: portfolio } = await supabase
        .from('portfolios')
        .select('name')
        .eq('id', portfolioId)
        .single()

      const { data: newLab } = await db
        .from('trade_labs')
        .insert({
          portfolio_id: portfolioId,
          name: `${portfolio?.name || 'Portfolio'} Trade Lab`,
          settings: {},
          created_by: context.actorId,
        })
        .select<Array<{ id: string }>>('id')
        .single()

      existingLab = newLab
    }

    if (existingLab) {
      await db
        .from('trade_lab_idea_links')
        .insert({
          trade_queue_item_id: data.id,
          trade_lab_id: existingLab.id,
          created_by: context.actorId,
        })
    }
  }

  return { id: data.id }
}

/**
 * Update an existing trade idea
 *
 * Supports updating: rationale, sizing, risk/planning fields, context tags
 * Validates ownership and emits audit events
 */
export async function updateTradeIdea(params: UpdateTradeIdeaParams): Promise<void> {
  const { tradeId, updates, context } = params

  // Get current state
  const currentTrade = await getTradeIdea(tradeId)
  if (!currentTrade) {
    throw new Error(`Trade not found: ${tradeId}`)
  }

  // Build update object - only include fields that are being changed
  const now = new Date().toISOString()
  const dbUpdates: Record<string, unknown> = {
    updated_at: now,
  }

  const changedFields: string[] = []

  // Map camelCase to snake_case and track changes
  if (updates.rationale !== undefined) {
    dbUpdates.rationale = updates.rationale
    changedFields.push('rationale')
  }
  if (updates.thesisText !== undefined) {
    dbUpdates.thesis_text = updates.thesisText
    changedFields.push('thesis_text')
  }
  if (updates.expectedPositionSize !== undefined) {
    dbUpdates.expected_position_size = updates.expectedPositionSize
    changedFields.push('expected_position_size')
  }
  if (updates.maxPositionSize !== undefined) {
    dbUpdates.max_position_size = updates.maxPositionSize
    changedFields.push('max_position_size')
  }
  if (updates.proposedWeight !== undefined) {
    dbUpdates.proposed_weight = updates.proposedWeight
    changedFields.push('proposed_weight')
  }
  if (updates.proposedShares !== undefined) {
    dbUpdates.proposed_shares = updates.proposedShares
    changedFields.push('proposed_shares')
  }
  if (updates.targetPrice !== undefined) {
    dbUpdates.target_price = updates.targetPrice
    changedFields.push('target_price')
  }
  if (updates.stopLoss !== undefined) {
    dbUpdates.stop_loss = updates.stopLoss
    changedFields.push('stop_loss')
  }
  if (updates.takeProfit !== undefined) {
    dbUpdates.take_profit = updates.takeProfit
    changedFields.push('take_profit')
  }
  if (updates.conviction !== undefined) {
    dbUpdates.conviction = updates.conviction
    changedFields.push('conviction')
  }
  if (updates.timeHorizon !== undefined) {
    dbUpdates.time_horizon = updates.timeHorizon
    changedFields.push('time_horizon')
  }
  if (updates.urgency !== undefined) {
    dbUpdates.urgency = updates.urgency
    changedFields.push('urgency')
  }
  if (updates.sharingVisibility !== undefined) {
    dbUpdates.sharing_visibility = updates.sharingVisibility
    changedFields.push('sharing_visibility')
  }
  if (updates.contextTags !== undefined) {
    dbUpdates.context_tags = updates.contextTags
    changedFields.push('context_tags')
  }

  // No changes to make
  if (changedFields.length === 0) {
    return
  }

  // Perform update
  const { error } = await supabase
    .from('trade_queue_items')
    .update(dbUpdates)
    .eq('id', tradeId)

  if (error) {
    throw new Error(`Failed to update trade: ${error.message}`)
  }

  // Get display name for audit
  const displayName = await getTradeDisplayName(currentTrade)

  // Emit audit event
  await emitAuditEvent({
    actor: { id: context.actorId, type: 'user', role: context.actorRole },
    entity: {
      type: 'trade_idea',
      id: tradeId,
      displayName,
    },
    action: { type: 'update', category: 'content_change' },
    state: {
      from: {
        rationale: currentTrade.rationale,
      },
      to: {
        ...updates,
      },
    },
    changedFields,
    metadata: {
      request_id: context.requestId,
      ui_source: context.uiSource,
    },
    orgId: getOrgId(context),
    teamId: undefined,
    actorName: context.actorName,
    actorEmail: context.actorEmail,
  })
}

/**
 * Create a new pair trade with legs
 */
export async function createPairTrade(params: CreatePairTradeParams): Promise<{ id: string; legIds: string[] }> {
  const {
    portfolioId,
    name,
    description,
    rationale,
    urgency,
    legs,
    context,
  } = params

  // Create the pair trade
  const { data: pairTrade, error: pairError } = await db
    .from('pair_trades')
    .insert({
      portfolio_id: portfolioId,
      name,
      description,
      rationale,
      urgency,
      status: 'idea',
      created_by: context.actorId,
    })
    .select<Array<{ id: string }>>('id')
    .single()

  if (pairError) {
    throw new Error(`Failed to create pair trade: ${pairError.message}`)
  }

  // Create the legs
  const legInserts = legs.map((leg) => ({
    portfolio_id: portfolioId,
    asset_id: leg.assetId,
    action: leg.action,
    proposed_shares: leg.proposedShares,
    proposed_weight: leg.proposedWeight,
    target_price: leg.targetPrice,
    urgency,
    stage: INITIAL_STAGE,
    outcome: null,
    visibility_tier: 'active' as VisibilityTier,
    status: 'idea', // Legacy `trade_queue_status`, not a stage — still valid.
    rationale: '',
    created_by: context.actorId,
    pair_trade_id: pairTrade.id,
    pair_leg_type: leg.legType,
  }))

  const { data: createdLegs, error: legsError } = await db
    .from('trade_queue_items')
    .insert(legInserts)
    .select<Array<{ id: string; asset_id: string }>>('id, asset_id')

  if (legsError) {
    throw new Error(`Failed to create pair trade legs: ${legsError.message}`)
  }

  // Get asset symbols for display
  const assetIds = legs.map((l) => l.assetId)
  const { data: assets } = await supabase
    .from('assets')
    .select('id, symbol')
    .in('id', assetIds)

  const assetMap = new Map(assets?.map((a) => [a.id, a.symbol]) || [])

  // Generate display name
  const longSymbols = legs
    .filter((l) => l.legType === 'long')
    .map((l) => assetMap.get(l.assetId) || 'Unknown')
    .join('/')
  const shortSymbols = legs
    .filter((l) => l.legType === 'short')
    .map((l) => assetMap.get(l.assetId) || 'Unknown')
    .join('/')

  const displayName = name || `Long ${longSymbols} / Short ${shortSymbols}`

  // Emit audit event for pair trade
  await emitAuditEvent({
    actor: { id: context.actorId, type: 'user', role: context.actorRole },
    entity: {
      type: 'pair_trade',
      id: pairTrade.id,
      displayName,
    },
    action: { type: 'create', category: 'lifecycle' },
    state: {
      from: null,
      to: {
        // Matches the insert above. A literal here would record a stage the
        // row never had.
        stage: INITIAL_STAGE,
        outcome: null,
        visibility_tier: 'active',
        urgency,
        leg_count: legs.length,
      },
    },
    changedFields: ['stage', 'urgency', 'portfolio_id'],
    metadata: {
      request_id: context.requestId,
      ui_source: context.uiSource,
      portfolio_id: portfolioId,
      leg_count: legs.length,
    },
    orgId: getOrgId(context),
    teamId: undefined,
    actorName: context.actorName,
    actorEmail: context.actorEmail,
  })

  // Emit audit events for each leg
  for (const leg of createdLegs || []) {
    const symbol = assetMap.get(leg.asset_id) || 'Unknown'
    const legInfo = legs.find((l) => l.assetId === leg.asset_id)

    await emitAuditEvent({
      actor: { id: context.actorId, type: 'user', role: context.actorRole },
      entity: {
        type: 'trade_idea',
        id: leg.id,
        displayName: `${legInfo?.action.toUpperCase() || 'TRADE'} ${symbol}`,
      },
      parent: {
        type: 'pair_trade',
        id: pairTrade.id,
      },
      action: { type: 'create', category: 'lifecycle' },
      state: {
        from: null,
        to: {
          // Matches the leg insert above.
          stage: INITIAL_STAGE,
          outcome: null,
          visibility_tier: 'active',
          action: legInfo?.action,
          leg_type: legInfo?.legType,
        },
      },
      changedFields: ['stage', 'action', 'asset_id', 'pair_trade_id'],
      metadata: {
        request_id: context.requestId,
        ui_source: context.uiSource,
        via_pair_trade: true,
        asset_symbol: symbol,
      },
      orgId: getOrgId(context),
      teamId: undefined,
      actorName: context.actorName,
      actorEmail: context.actorEmail,
      assetSymbol: symbol,
    })
  }

  // Auto-link all legs to trade lab for this portfolio (create if needed)
  if (portfolioId && createdLegs && createdLegs.length > 0) {
    // Find or create trade lab for this portfolio
    // This read goes through `db` as well, which is the one case where that is
    // honest: `select('id')` on `trade_labs` IS a subset of a row of that
    // table, unlike the joined shapes elsewhere in this file. It has to, or
    // `existingLab` infers as `null` from the untyped client and the
    // `existingLab = newLab` assignment below does not compile.
    let { data: existingLab } = await db
      .from('trade_labs')
      .select<Array<{ id: string }>>('id')
      .eq('portfolio_id', portfolioId)
      .single()

    if (!existingLab) {
      // Get portfolio name for lab naming
      const { data: portfolio } = await supabase
        .from('portfolios')
        .select('name')
        .eq('id', portfolioId)
        .single()

      const { data: newLab } = await db
        .from('trade_labs')
        .insert({
          portfolio_id: portfolioId,
          name: `${portfolio?.name || 'Portfolio'} Trade Lab`,
          settings: {},
          created_by: context.actorId,
        })
        .select<Array<{ id: string }>>('id')
        .single()

      existingLab = newLab
    }

    if (existingLab) {
      const labLinks = createdLegs.map(leg => ({
        trade_queue_item_id: leg.id,
        trade_lab_id: existingLab!.id,
        created_by: context.actorId,
      }))

      await db
        .from('trade_lab_idea_links')
        .insert(labLinks)
    }
  }

  return {
    id: pairTrade.id,
    legIds: createdLegs?.map((l) => l.id) || [],
  }
}

// ============================================================
// Pair Trade Functions
// ============================================================

/**
 * Move a pair trade and all its legs to a new stage/outcome
 * Supports both pair_trades table records AND pair trades created via pair_id grouping
 */
export async function movePairTrade(params: {
  pairTradeId: string
  target: MoveTarget
  context: ActionContext
  note?: string
}): Promise<void> {
  const { pairTradeId, target, context, note } = params

  // First, try to get from pair_trades table
  const { data: pairTrade, error: fetchError } = await supabase
    .from('pair_trades')
    .select('*, trade_queue_items (id, stage, outcome)')
    .eq('id', pairTradeId)
    .single()

  // If not found in pair_trades, try to find legs by pair_id
  let legsFromPairId: { id: string; stage: string; outcome: string | null; status: string }[] = []
  let fromStatus: string | null = null
  let isPairIdOnly = false

  if (fetchError || !pairTrade) {
    // Try to find legs grouped by pair_id
    const { data: legs, error: legsQueryError } = await supabase
      .from('trade_queue_items')
      .select('id, stage, outcome, status')
      .eq('pair_id', pairTradeId)

    if (legsQueryError || !legs || legs.length === 0) {
      throw new Error(`Pair trade not found: ${pairTradeId}`)
    }

    legsFromPairId = legs
    fromStatus = legs[0].status
    isPairIdOnly = true
  } else {
    fromStatus = pairTrade.status
  }

  // A pair records ONE decision across its legs, so eligibility is checked
  // once, against the first leg — the same leg the field gate below uses.
  //
  // This path previously performed no outcome validation at all: it never
  // called `validateStageTransition`, so even the old stage rule did not apply
  // to pairs. A pair could be stamped `executed` from any stage with no
  // decision behind it.
  if (target.outcome) {
    // `pairTrade` collapses to `never` under the untyped generated Database
    // type — the same defect the field gate below already wears. Cast, rather
    // than spend a fresh type-ceiling slot on a known problem.
    const firstLegId = isPairIdOnly
      ? legsFromPairId[0]?.id
      : ((pairTrade as any)?.trade_queue_items || [])[0]?.id
    if (firstLegId) {
      const eligibility = await fetchOutcomeEligibility(firstLegId)
      if (!eligibility.eligible) {
        throw new Error(eligibility.reason ?? 'No recorded decision for this pair trade.')
      }
    }
  }

  // Validate stage prerequisites for forward moves. Any leg missing
  // required fields blocks the whole pair from advancing.
  {
    const fromStage = (isPairIdOnly ? legsFromPairId[0]?.stage : pairTrade?.trade_queue_items?.[0]?.stage) as string | undefined
    if (fromStage && isForwardStageMove(fromStage, target.stage)) {
      // Fetch first leg with full fields for validation
      const legIds: string[] = isPairIdOnly
        ? legsFromPairId.map(l => l.id)
        : (pairTrade?.trade_queue_items || []).map((l: any) => l.id)
      if (legIds.length > 0) {
        const firstLeg = await getTradeIdea(legIds[0])
        if (firstLeg) {
          const missing = validateStageRequirements(firstLeg, target.stage)
          if (missing.length > 0) {
            throw new Error(
              `Cannot move pair trade to ${stageLabel(target.stage)} — missing: ${missing.join(', ')}`
            )
          }
        }
      }
    }
  }

  const now = new Date().toISOString()

  // Update all legs
  const legUpdates: Record<string, unknown> = {
    stage: target.stage,
    status: stageToLegacyStatus(target.stage, target.outcome || null),
    updated_at: now,
  }

  if (target.outcome) {
    legUpdates.outcome = target.outcome
    legUpdates.outcome_at = now
    legUpdates.outcome_by = context.actorId
    legUpdates.outcome_note = note || null

    if (target.outcome === 'executed') {
      legUpdates.approved_by = context.actorId
      legUpdates.approved_at = now
      legUpdates.executed_at = now
    }
  }

  // Update pair_trades table and legs in parallel
  const updatePromises: Promise<void>[] = []

  if (!isPairIdOnly && pairTrade) {
    updatePromises.push(
      supabase
        .from('pair_trades')
        .update({
          status: stageToLegacyStatus(target.stage, target.outcome || null),
          updated_at: now,
        })
        .eq('id', pairTradeId)
        .then(({ error: pairError }) => {
          if (pairError) throw new Error(`Failed to update pair trade: ${pairError.message}`)
        })
    )
  }

  updatePromises.push(
    supabase
      .from('trade_queue_items')
      .update(legUpdates)
      .eq(isPairIdOnly ? 'pair_id' : 'pair_trade_id', pairTradeId)
      .then(({ error: legsError }) => {
        if (legsError) throw new Error(`Failed to update pair trade legs: ${legsError.message}`)
      })
  )

  await Promise.all(updatePromises)

  // ── Post-update side-effects (fire-and-forget) ──
  // These must NOT block the mutation from resolving so the UI stays snappy.

  const sideEffects: Promise<void>[] = []

  // Capture decision price snapshots for pair trade legs
  if (target.outcome) {
    const snapshotType = outcomeToSnapshotType(target.outcome)
    if (snapshotType) {
      sideEffects.push(
        supabase
          .from('trade_queue_items')
          .select('id, asset_id, portfolio_id')
          .eq(isPairIdOnly ? 'pair_id' : 'pair_trade_id', pairTradeId)
          .then(({ data: legDetails }) => {
            if (legDetails) {
              for (const leg of legDetails) {
                captureDecisionPriceSnapshot({
                  tradeQueueItemId: leg.id,
                  assetId: leg.asset_id,
                  portfolioId: leg.portfolio_id || null,
                  snapshotType,
                  actorId: context.actorId,
                }).catch(err => {
                  console.error(`[TRADE] Failed to capture ${snapshotType} price snapshot for leg ${leg.id}:`, err)
                })
              }
            }
          })
          .catch(err => {
            console.error(`[TRADE] Failed to fetch leg details for snapshots:`, err)
          })
      )
    }
  }

  // Determine action type
  const isOutcomeSet = target.outcome !== undefined
  const actionType = isOutcomeSet ? 'set_outcome' : 'move_stage'

  // Emit audit event for pair trade
  const legCount = isPairIdOnly ? legsFromPairId.length : (pairTrade?.trade_queue_items?.length || 0)
  sideEffects.push(
    emitAuditEvent({
      actor: { id: context.actorId, type: 'user', role: context.actorRole },
      entity: {
        type: 'pair_trade',
        id: pairTradeId,
        displayName: pairTrade?.name || 'Pair Trade',
      },
      action: { type: actionType, category: 'state_change' },
      state: {
        from: { status: fromStatus },
        to: { stage: target.stage, outcome: target.outcome || null },
      },
      changedFields: target.outcome ? ['stage', 'outcome'] : ['stage'],
      metadata: {
        request_id: context.requestId,
        ui_source: context.uiSource,
        leg_count: legCount,
        note,
        is_pair_id_only: isPairIdOnly,
      },
      orgId: getOrgId(context),
      teamId: undefined,
      actorName: context.actorName,
      actorEmail: context.actorEmail,
    }).catch(err => {
      console.error(`[TRADE] Failed to emit pair trade audit event:`, err)
    })
  )

  // Emit audit events for each leg (concurrently)
  const legsToAudit = isPairIdOnly ? legsFromPairId : (pairTrade?.trade_queue_items || [])
  for (const leg of legsToAudit) {
    sideEffects.push(
      emitAuditEvent({
        actor: { id: context.actorId, type: 'user', role: context.actorRole },
        entity: {
          type: 'trade_idea',
          id: leg.id,
        },
        parent: {
          type: 'pair_trade',
          id: pairTradeId,
        },
        action: { type: actionType, category: 'state_change' },
        state: {
          from: { stage: leg.stage, outcome: leg.outcome },
          to: { stage: target.stage, outcome: target.outcome || null },
        },
        changedFields: target.outcome ? ['stage', 'outcome'] : ['stage'],
        metadata: {
          request_id: context.requestId,
          ui_source: context.uiSource,
          via_pair_trade: true,
          note,
        },
        orgId: getOrgId(context),
        teamId: undefined,
        actorName: context.actorName,
        actorEmail: context.actorEmail,
      }).catch(err => {
        console.error(`[TRADE] Failed to emit leg audit event for ${leg.id}:`, err)
      })
    )
  }

  // Run all side-effects concurrently, don't await — let mutation resolve immediately
  Promise.allSettled(sideEffects).catch(e => console.warn('[TradeIdea] Side effects failed:', e))
}

// ============================================================
// Legacy Compatibility
// ============================================================

/**
 * @deprecated Use moveTradeIdea instead
 * Kept for backwards compatibility during migration
 */
export async function moveTrade(params: {
  tradeId: string
  targetStatus: TradeQueueStatus
  actorId: string
  actorRole?: string
  orgId: string
  teamId?: string
  metadata?: Record<string, unknown>
}): Promise<void> {
  const { tradeId, targetStatus, actorId, actorRole, metadata = {} } = params

  // Map a legacy status to a move target. Outcomes land on the end of the
  // pipeline, which is the only stage at which a decision may be recorded.
  let target: MoveTarget
  switch (targetStatus) {
    case 'executed':
    case 'approved':
      target = { stage: FINAL_STAGE, outcome: 'executed' }
      break
    case 'rejected':
      target = { stage: FINAL_STAGE, outcome: 'rejected' }
      break
    case 'cancelled':
      target = { stage: FINAL_STAGE, outcome: 'deferred' }
      break
    default:
      target = { stage: toIdeaStage(targetStatus) }
  }

  await moveTradeIdea({
    tradeId,
    target,
    context: {
      actorId,
      actorName: '',
      actorRole: actorRole as 'analyst' | 'pm' | 'admin' | 'system',
      requestId: (metadata.request_id as string) || crypto.randomUUID(),
      uiSource: metadata.ui_source as any,
    },
  })
}

/**
 * @deprecated Use deleteTradeIdea instead
 */
export async function deleteTrade(params: {
  tradeId: string
  actorId: string
  actorRole?: string
  orgId: string
  teamId?: string
  reason?: string
  metadata?: Record<string, unknown>
}): Promise<void> {
  const { tradeId, actorId, actorRole, reason, metadata = {} } = params

  await deleteTradeIdea({
    tradeId,
    context: {
      actorId,
      actorName: '',
      actorRole: actorRole as 'analyst' | 'pm' | 'admin' | 'system',
      requestId: (metadata.request_id as string) || crypto.randomUUID(),
      uiSource: metadata.ui_source as any,
    },
    reason,
  })
}

/**
 * @deprecated Use restoreTradeIdea instead
 */
export async function restoreTrade(params: {
  tradeId: string
  targetStatus?: TradeQueueStatus
  actorId: string
  actorRole?: string
  orgId: string
  teamId?: string
  metadata?: Record<string, unknown>
}): Promise<void> {
  const { tradeId, targetStatus, actorId, actorRole, metadata = {} } = params

  await restoreTradeIdea({
    tradeId,
    context: {
      actorId,
      actorName: '',
      actorRole: actorRole as 'analyst' | 'pm' | 'admin' | 'system',
      requestId: (metadata.request_id as string) || crypto.randomUUID(),
      uiSource: metadata.ui_source as any,
    },
    targetStage: targetStatus as TradeStage | undefined,
  })
}

// ============================================================
// Decision Outcome Functions
// ============================================================

export interface SetDecisionOutcomeParams {
  tradeId: string
  outcome: DecisionOutcome
  reason?: string
  context: ActionContext
}

/**
 * Set decision outcome for a trade idea (Accept/Defer/Reject)
 * Only PM/owner can set decision outcomes
 */
export async function setDecisionOutcome(params: SetDecisionOutcomeParams): Promise<void> {
  const { tradeId, outcome, reason, context } = params

  // Check if user is PM for this trade's portfolio
  const { data: trade } = await supabase
    .from('trade_queue_items')
    .select('id, portfolio_id, stage, decision_outcome, created_by')
    .eq('id', tradeId)
    .single()

  if (!trade) {
    throw new Error(`Trade not found: ${tradeId}`)
  }

  // Only PM/owner can set decision outcome
  const isPM = await isUserPortfolioPM(trade.portfolio_id, context.actorId)
  const isOwner = trade.created_by === context.actorId

  if (!isPM && !isOwner) {
    throw new Error('Only PM or trade owner can set decision outcome')
  }

  // Update the trade with decision
  const now = new Date().toISOString()
  const { error } = await supabase
    .from('trade_queue_items')
    .update({
      decision_outcome: outcome,
      decision_reason: reason || null,
      decided_by: context.actorId,
      decided_at: now,
      // Also set legacy outcome field for backwards compat
      outcome: outcome === 'accepted' ? 'executed' : outcome,
      outcome_at: now,
      outcome_by: context.actorId,
      outcome_note: reason || null,
      updated_at: now,
    })
    .eq('id', tradeId)

  if (error) {
    throw new Error(`Failed to set decision: ${error.message}`)
  }

  // Emit audit event
  const eventType = `decision_${outcome}` as const
  await emitAuditEvent({
    eventType,
    entityType: 'trade_idea',
    entityId: tradeId,
    actorId: context.actorId,
    actorRole: context.actorRole,
    metadata: {
      outcome,
      reason,
      previous_outcome: trade.decision_outcome,
    },
  })
}

/**
 * Reopen a decided trade (clear decision outcome)
 * Only PM/owner can reopen decisions
 */
export async function reopenDecision(params: {
  tradeId: string
  context: ActionContext
}): Promise<void> {
  const { tradeId, context } = params

  // Check if user is PM for this trade's portfolio
  const { data: trade } = await supabase
    .from('trade_queue_items')
    .select('id, portfolio_id, decision_outcome, created_by')
    .eq('id', tradeId)
    .single()

  if (!trade) {
    throw new Error(`Trade not found: ${tradeId}`)
  }

  if (!trade.decision_outcome) {
    throw new Error('Trade has no decision to reopen')
  }

  // Only PM/owner can reopen
  const isPM = await isUserPortfolioPM(trade.portfolio_id, context.actorId)
  const isOwner = trade.created_by === context.actorId

  if (!isPM && !isOwner) {
    throw new Error('Only PM or trade owner can reopen decision')
  }

  // Clear decision
  const now = new Date().toISOString()
  const { error } = await supabase
    .from('trade_queue_items')
    .update({
      decision_outcome: null,
      decision_reason: null,
      decided_by: null,
      decided_at: null,
      outcome: null,
      outcome_at: null,
      outcome_by: null,
      outcome_note: null,
      updated_at: now,
    })
    .eq('id', tradeId)

  if (error) {
    throw new Error(`Failed to reopen decision: ${error.message}`)
  }

  // Emit audit event
  await emitAuditEvent({
    eventType: 'decision_reopened',
    entityType: 'trade_idea',
    entityId: tradeId,
    actorId: context.actorId,
    actorRole: context.actorRole,
    metadata: {
      previous_outcome: trade.decision_outcome,
    },
  })
}

// ============================================================
// Pair Trade Leg Management
// ============================================================

export interface AddPairTradeLegParams {
  pairId: string
  portfolioId: string
  assetId: string
  action: 'buy' | 'sell'
  pairLegType: 'long' | 'short'
  userId: string
  // Optional - copy from existing legs or provide custom values
  rationale?: string | null
  urgency?: string
  stage?: TradeStage
  proposedWeight?: number | null
  proposedShares?: number | null
}

/**
 * Add a new leg to an existing pair trade
 */
export async function addPairTradeLeg(params: AddPairTradeLegParams): Promise<{
  id: string
  asset_id: string
  action: string
  pair_leg_type: string
  proposed_weight: number | null
  proposed_shares: number | null
  assets: { id: string; symbol: string; company_name: string } | null
}> {
  const {
    pairId,
    portfolioId,
    assetId,
    action,
    pairLegType,
    userId,
    rationale,
    urgency = 'medium',
    stage = 'idea',
    proposedWeight,
    proposedShares,
  } = params

  const now = new Date().toISOString()

  // Check if pairId refers to a pair_trades record or a legacy pair_id
  const { data: pairTradeRecord } = await supabase
    .from('pair_trades')
    .select('id')
    .eq('id', pairId)
    .maybeSingle()

  // Set the appropriate column based on whether this is a pair_trades record
  const pairColumns = pairTradeRecord
    ? { pair_trade_id: pairId } // FK to pair_trades table
    : { pair_id: pairId } // Legacy pair grouping UUID

  // Check for duplicate - asset should not already exist in this pair trade
  const duplicateQuery = pairTradeRecord
    ? supabase
        .from('trade_queue_items')
        .select('id, assets (symbol)')
        .eq('pair_trade_id', pairId)
        .eq('asset_id', assetId)
        .eq('visibility_tier', 'active')
        .maybeSingle()
    : supabase
        .from('trade_queue_items')
        .select('id, assets (symbol)')
        .eq('pair_id', pairId)
        .eq('asset_id', assetId)
        .eq('visibility_tier', 'active')
        .maybeSingle()

  const { data: existingLeg } = await duplicateQuery

  if (existingLeg) {
    const symbol = (existingLeg.assets as any)?.symbol || 'This asset'
    throw new Error(`${symbol} is already in this pair trade`)
  }

  const { data, error } = await db
    .from('trade_queue_items')
    .insert({
      ...pairColumns,
      portfolio_id: portfolioId,
      asset_id: assetId,
      action,
      pair_leg_type: pairLegType,
      rationale,
      urgency,
      stage,
      status: stage, // Keep legacy status in sync
      proposed_weight: proposedWeight,
      proposed_shares: proposedShares,
      created_by: userId,
      created_at: now,
      updated_at: now,
    })
    .select<Array<{
      id: string
      asset_id: string
      action: string
      pair_leg_type: string
      proposed_weight: number | null
      proposed_shares: number | null
      assets: { id: string; symbol: string; company_name: string } | null
    }>>('id, asset_id, action, pair_leg_type, proposed_weight, proposed_shares, assets (id, symbol, company_name)')
    .single()

  if (error) {
    throw new Error(`Failed to add pair trade leg: ${error.message}`)
  }

  // Emit audit event (don't fail if audit fails)
  try {
    await emitAuditEvent({
      actor: { id: userId, type: 'user', role: 'analyst' },
      entity: {
        type: 'trade_idea',
        id: data.id,
        displayName: `${pairLegType} leg`,
      },
      action: { type: 'create', category: 'lifecycle' },
      // `state` was MISSING here, and it is required. It compiled only because
      // the row returned by the insert was `any`, which made this whole
      // object literal unverifiable; typing the insert surfaced it.
      //
      // Every other create in this file records `from: null` and a `to` that
      // matches its insert -- including the sibling that creates the legs of a
      // NEW pair trade. So a leg added to an existing pair was the one leg
      // whose creation went into the audit log with no state at all. Mirrors
      // the insert above; a literal would record a stage the row never had.
      state: {
        from: null,
        to: {
          stage,
          outcome: null,
          visibility_tier: 'active',
          action,
          leg_type: pairLegType,
          urgency,
          proposed_weight: proposedWeight,
          proposed_shares: proposedShares,
        },
      },
      metadata: {
        pair_id: pairId,
        asset_id: assetId,
        pair_leg_type: pairLegType,
      },
    })
  } catch (auditError) {
    console.error('[addPairTradeLeg] Audit event failed:', auditError)
  }

  return data
}

/**
 * Remove a leg from a pair trade
 */
export async function removePairTradeLeg(legId: string, userId: string): Promise<void> {
  // First fetch the leg to get pair_id for audit
  const { data: leg, error: fetchError } = await supabase
    .from('trade_queue_items')
    .select('id, pair_id, asset_id, pair_leg_type, assets (symbol)')
    .eq('id', legId)
    .single()

  if (fetchError || !leg) {
    throw new Error(`Leg not found: ${legId}`)
  }

  // Soft delete - must set both visibility_tier and deleted_at to satisfy constraint
  const now = new Date().toISOString()
  const { error } = await supabase
    .from('trade_queue_items')
    .update({
      visibility_tier: 'trash',
      deleted_at: now,
      deleted_by: userId,
      updated_at: now,
    })
    .eq('id', legId)

  if (error) {
    throw new Error(`Failed to remove pair trade leg: ${error.message}`)
  }

  // Emit audit event (don't fail if audit fails)
  try {
    const symbol = (leg.assets as any)?.symbol || 'Unknown'
    await emitAuditEvent({
      actor: { id: userId, type: 'user', role: 'analyst' },
      entity: {
        type: 'trade_idea',
        id: legId,
        displayName: `${symbol} leg`,
      },
      action: { type: 'delete', category: 'lifecycle' },
      metadata: {
        pair_id: leg.pair_id,
        asset_id: leg.asset_id,
        pair_leg_type: leg.pair_leg_type,
        symbol,
      },
    })
  } catch (auditError) {
    console.error('[removePairTradeLeg] Audit event failed:', auditError)
  }
}

export interface UpdatePairTradeLegParams {
  legId: string
  userId: string
  updates: {
    proposedWeight?: number | null
    proposedShares?: number | null
    targetPrice?: number | null
    stopLoss?: number | null
    takeProfit?: number | null
    pairLegType?: 'long' | 'short'
  }
}

/**
 * Update properties of a pair trade leg
 */
export async function updatePairTradeLeg(params: UpdatePairTradeLegParams): Promise<void> {
  const { legId, userId, updates } = params

  const now = new Date().toISOString()
  const updatePayload: Record<string, any> = {
    updated_at: now,
  }

  if (updates.proposedWeight !== undefined) updatePayload.proposed_weight = updates.proposedWeight
  if (updates.proposedShares !== undefined) updatePayload.proposed_shares = updates.proposedShares
  if (updates.targetPrice !== undefined) updatePayload.target_price = updates.targetPrice
  if (updates.stopLoss !== undefined) updatePayload.stop_loss = updates.stopLoss
  if (updates.takeProfit !== undefined) updatePayload.take_profit = updates.takeProfit
  if (updates.pairLegType !== undefined) updatePayload.pair_leg_type = updates.pairLegType

  const { error } = await supabase
    .from('trade_queue_items')
    .update(updatePayload)
    .eq('id', legId)

  if (error) {
    throw new Error(`Failed to update pair trade leg: ${error.message}`)
  }

  // Emit audit event
  await emitAuditEvent({
    eventType: 'pair_leg_updated',
    entityType: 'trade_idea',
    entityId: legId,
    actorId: userId,
    actorRole: 'analyst',
    metadata: {
      updated_fields: Object.keys(updates),
    },
  })
}
