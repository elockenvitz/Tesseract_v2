/**
 * Trading Types
 *
 * Types for the Trade Queue and Simulation system
 */

import type { PriceBasis, SizingPriceVerdict } from '../lib/market-data/sizing-price'

// Enums matching database types
// Note: 'discussing' renamed to 'working_on', 'simulating' renamed to 'modeling' in new workflow
export type TradeQueueStatus = 'idea' | 'discussing' | 'simulating' | 'deciding' | 'working_on' | 'modeling' | 'approved' | 'rejected' | 'executed' | 'cancelled' | 'archived' | 'deleted'
export type TradeAction = 'buy' | 'sell' | 'trim' | 'add'
export type SimulationStatus = 'draft' | 'running' | 'completed' | 'archived'
export type TradeUrgency = 'low' | 'medium' | 'high' | 'urgent'
export type TradeVote = 'approve' | 'reject' | 'needs_discussion'
export type PairLegType = 'long' | 'short'

// Trade sizing modes
export type TradeSizingMode =
  | 'weight'          // Absolute weight %
  | 'shares'          // Absolute shares
  | 'delta_weight'    // +/- weight change
  | 'delta_shares'    // +/- shares change
  | 'delta_benchmark' // +/- vs benchmark (future)

export interface TradeSizing {
  mode: TradeSizingMode
  value: number | null
}

// ── Idea Pipeline ───────────────────────────────────────────────────────────
//
// The canonical stage vocabulary lives in `src/lib/ideas/stage-model.ts`, not
// here. These aliases exist so the many existing imports of `ResearchStage`
// and `TradeStage` keep resolving; both now mean the same four values.
//
// `IdeaStage` is the name to use in new code.
export type { IdeaStage } from '../lib/ideas/stage-model'
import type { IdeaStage as CanonicalIdeaStage } from '../lib/ideas/stage-model'

/** @deprecated Use `IdeaStage` from `lib/ideas/stage-model`. */
export type ResearchStage = CanonicalIdeaStage
/** @deprecated Use `IdeaStage` from `lib/ideas/stage-model`. */
export type TradeStage = CanonicalIdeaStage

// Decision outcomes. These belong to the DECISION workflow, not to idea
// maturity — see the header of `lib/ideas/stage-model.ts`.
export type DecisionOutcome = 'accepted' | 'deferred' | 'rejected'
// Legacy outcome type for backwards compatibility
export type TradeOutcome = 'executed' | 'rejected' | 'deferred' | 'accepted'
export type VisibilityTier = 'active' | 'trash' | 'archive'

// Thesis/debate system
export type ThesisDirection = 'bull' | 'bear' | 'catalyst' | 'risk' | 'context'

/** Directional thesis types (bull/bear) — used for debate columns */
export type DirectionalThesisDirection = 'bull' | 'bear'
/** Non-directional context types — catalyst, risk, general context */
export type ContextThesisDirection = 'catalyst' | 'risk' | 'context'
export type ThesisConviction = 'low' | 'medium' | 'high'

export interface TradeIdeaThesis {
  id: string
  trade_queue_item_id: string
  direction: ThesisDirection
  rationale: string
  conviction: ThesisConviction | null
  portfolio_id: string | null
  created_by: string
  updated_at: string
  created_at: string
}

export interface ThesisWithUser extends TradeIdeaThesis {
  users: { id: string; email: string; first_name: string | null; last_name: string | null }
  portfolio?: { id: string; name: string; funding_model?: string | null } | null
}

export interface ThesisCounts {
  bull: number
  bear: number
  context: number
}

// Decision request urgency levels
export type DecisionRequestUrgency = 'low' | 'medium' | 'high' | 'critical'
export type DecisionRequestStatus = 'pending' | 'under_review' | 'needs_discussion' | 'accepted' | 'accepted_with_modification' | 'rejected' | 'deferred' | 'withdrawn'

/** Immutable snapshot of what was submitted for PM review */
export interface SubmissionSnapshot {
  action?: string
  symbol?: string
  company_name?: string
  portfolio_name?: string
  weight?: number | null
  shares?: number | null
  sizing_mode?: string | null
  notes?: string | null
  proposal_type?: string
  sizing_context?: Record<string, unknown>
  /** Who submitted the recommendation */
  requester_name?: string
  requester_email?: string
  /** When the recommendation was submitted (ISO 8601) */
  submitted_at?: string
  /** Set to true for records created by the historical backfill migration */
  backfilled?: boolean
  backfilled_at?: string
  proposal_created_at?: string
  /** Set when a backfill migration enriched an existing snapshot */
  enriched_at?: string
}

// Deferral trigger types for event-based resurfacing
export type DeferralTriggerType = 'price_level' | 'earnings' | 'custom'

export interface PriceLevelTrigger {
  type: 'price_level'
  symbol: string
  asset_id?: string
  condition: 'above' | 'below'
  price: number
}

export interface EarningsTrigger {
  type: 'earnings'
  symbol: string
  asset_id?: string
}

export interface CustomTrigger {
  type: 'custom'
  description: string
}

export type DeferralTrigger = PriceLevelTrigger | EarningsTrigger | CustomTrigger

export interface DecisionRequest {
  id: string
  trade_queue_item_id: string
  requested_by: string
  portfolio_id: string
  proposal_id: string | null
  accepted_trade_id: string | null
  urgency: DecisionRequestUrgency
  context_note: string | null
  status: DecisionRequestStatus
  reviewed_by: string | null
  reviewed_at: string | null
  decision_note: string | null
  deferred_until: string | null
  deferred_trigger: DeferralTrigger | null
  sizing_weight: number | null
  sizing_shares: number | null
  sizing_mode: string | null
  requested_action: string | null
  submission_snapshot: SubmissionSnapshot | null
  created_at: string
  updated_at: string
  // Joined data
  requester?: { id: string; email: string; first_name: string | null; last_name: string | null }
  /*
   * `funding_model` is joined so the approval strip can size a target weight:
   * on a book with no cash line a purchase grows the denominator the weight
   * is measured against. See DECISION_REQUEST_SELECT.
   */
  portfolio?: { id: string; name: string; funding_model?: string | null }
  trade_queue_item?: Pick<TradeQueueItem, 'id' | 'action' | 'rationale' | 'conviction' | 'urgency'> & {
    thesis_text?: string | null
    pair_id?: string | null
    pair_trade_id?: string | null
    pair_leg_type?: PairLegType | null
    created_by?: string | null
    assigned_to?: string | null
    assets?: { id: string; symbol: string; company_name: string }
  }
}

// Portfolio-scoped workflow track for a trade idea
export interface TradeIdeaPortfolio {
  id: string
  trade_queue_item_id: string
  portfolio_id: string
  stage: TradeStage
  decision_outcome: DecisionOutcome | null
  decision_reason: string | null
  decided_by: string | null
  decided_at: string | null
  deferred_until: string | null
  created_at: string
  updated_at: string
  // Joined data
  portfolio?: {
    id: string
    name: string
  }
}

// Aggregated portfolio track counts for UI display
export interface PortfolioTrackCounts {
  total: number           // Total portfolios linked to this idea
  active: number          // Portfolios with decision_outcome IS NULL
  committed: number       // Portfolios with decision_outcome = 'accepted'
  deferred: number        // Portfolios with decision_outcome = 'deferred'
  rejected: number        // Portfolios with decision_outcome = 'rejected'
}

// Input for updating a portfolio track decision
export interface UpdatePortfolioTrackInput {
  trade_queue_item_id: string
  portfolio_id: string
  decision_outcome: DecisionOutcome
  decision_reason?: string | null
  deferred_until?: string | null
}

// Input for changing a portfolio track stage
export interface UpdatePortfolioTrackStageInput {
  trade_queue_item_id: string
  portfolio_id: string
  stage: TradeStage
}

// UI action context for activity logging
/**
 * Where a mutation was initiated from, recorded on the audit event.
 *
 * `arrow_button` is the desktop card's step-a-stage control; the two `mobile_`
 * values are the phone's equivalents (the inline step arrows and the move
 * sheet). Keeping them distinct from `drag_drop` is the point — it is the only
 * way to tell from the audit trail whether the pipeline is being worked at a
 * desk or on a phone.
 */
export type UISource =
  | 'drag_drop'
  | 'dropdown'
  | 'bulk_action'
  | 'api'
  | 'keyboard'
  | 'modal'
  | 'arrow_button'
  | 'mobile_step'
  | 'mobile_sheet'
  // Two surfaces that used to write terminal state directly and so never
  // recorded where the action came from. They go through the service now, and
  // the audit trail should say which screen it was.
  | 'attention_feed'
  | 'simulation_trade_list'
  // The idea editor inside Asset Page → Work. It writes the same fields as
  // the modal through the same mutation, so the audit trail has to be able
  // to tell the two surfaces apart.
  | 'asset_work'

export interface ActionContext {
  actorId: string
  actorName: string
  actorEmail?: string
  actorRole: 'analyst' | 'pm' | 'admin' | 'system'
  requestId: string        // Idempotency key
  batchId?: string         // For bulk operations
  batchIndex?: number
  batchTotal?: number
  uiSource?: UISource
  note?: string
}

export interface MoveTarget {
  stage: TradeStage
  outcome?: TradeOutcome   // Required only when stage = 'deciding'
  deferredUntil?: string | null  // When a deferred idea should resurface
}

export interface StateSnapshot {
  stage: TradeStage
  outcome: TradeOutcome | null
  visibility_tier: VisibilityTier
  updated_at: string
}

// Pair Trade - groups related trades that should be executed together
export interface PairTrade {
  id: string
  portfolio_id: string
  name: string
  description: string
  rationale: string
  urgency: TradeUrgency
  status: TradeQueueStatus
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface PairTradeWithDetails extends PairTrade {
  portfolios: {
    id: string
    name: string
    portfolio_id: string | null
  }
  users?: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  }
  trade_queue_items?: TradeQueueItemWithDetails[]
}

// Trade Queue Item (Trade Idea)
export interface TradeQueueItem {
  id: string
  portfolio_id: string | null
  asset_id: string
  action: TradeAction
  proposed_shares: number | null
  proposed_weight: number | null
  target_price: number | null
  urgency: TradeUrgency
  priority: number
  rationale: string
  thesis_text: string | null
  expected_position_size: number | null
  max_position_size: number | null

  // Legacy status field (kept for backwards compatibility during migration)
  status: TradeQueueStatus

  // New workflow fields
  stage: TradeStage
  stage_changed_at: string | null
  outcome: TradeOutcome | null
  outcome_at: string | null
  outcome_by: string | null
  outcome_note: string | null
  deferred_until: string | null  // When a deferred idea should resurface
  /**
   * When the user asked to see this idea again — the "Snooze Idea" date.
   *
   * Distinct from `deferred_until` above, which belongs to the decision
   * lifecycle (a PM answered "not now" about a recommendation). This one is
   * a personal park on an idea nobody has been asked to decide yet, and it
   * is what `isParked` reads to suppress the idea from attention surfaces
   * until the date passes.
   *
   * The column has existed since the beginning; it was absent from this type
   * because, until now, nothing read it.
   */
  revisit_at: string | null

  // Visibility/retention
  visibility_tier: VisibilityTier
  sharing_visibility: string | null
  deleted_at: string | null
  deleted_by: string | null
  archived_at: string | null
  previous_state: StateSnapshot | null

  // Ownership & timestamps
  created_by: string | null
  assigned_to: string | null  // Co-analyst/assignee who can also move stages
  collaborators: string[] | null  // Array of user IDs who are co-analysts
  created_at: string
  updated_at: string

  // Decision fields (PM/owner controlled)
  decision_outcome: DecisionOutcome | null
  decision_reason: string | null
  decided_by: string | null
  decided_at: string | null

  // Legacy approval fields (kept for backwards compat)
  approved_by: string | null
  approved_at: string | null
  executed_at: string | null

  // Pair trade linkage
  pair_id: string | null  // Groups multiple legs into a single pair trade
  pair_trade_id: string | null  // Legacy: links to pair_trades table
  pair_leg_type: PairLegType | null

  // Risk & Planning fields
  stop_loss: number | null
  take_profit: number | null
  conviction: 'low' | 'medium' | 'high' | null
  time_horizon: 'short' | 'medium' | 'long' | null
  research_depth: number | null  // 1-5 scale
  catalyst_clarity: number | null  // 1-5 scale

  // Context tags for entity-based categorization
  context_tags: Array<{
    entity_type: string
    entity_id: string
    display_name: string
  }> | null
}

// Trade Queue Item with related data
export interface TradeQueueItemWithDetails extends TradeQueueItem {
  assets: {
    id: string
    symbol: string
    company_name: string
    sector: string | null
  }
  portfolios: {
    id: string
    name: string
    portfolio_id: string | null
  }
  users?: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  }
  assigned_user?: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  } | null
  decided_by_user?: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  } | null
  trade_queue_comments?: TradeQueueComment[]
  trade_queue_votes?: TradeQueueVote[]
  vote_summary?: {
    approve: number
    reject: number
    needs_discussion: number
  }
  pair_trades?: PairTrade | null
}

// Trade Queue Comment
export interface TradeQueueComment {
  id: string
  trade_queue_item_id: string
  user_id: string
  content: string
  suggested_shares: number | null
  suggested_weight: number | null
  created_at: string
  updated_at: string
  is_edited: boolean
}

export interface TradeQueueCommentWithUser extends TradeQueueComment {
  users: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  }
}

// Trade Queue Vote
export interface TradeQueueVote {
  id: string
  trade_queue_item_id: string
  user_id: string
  vote: TradeVote
  comment: string | null
  created_at: string
}

export interface TradeQueueVoteWithUser extends TradeQueueVote {
  users: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  }
}

// Simulation visibility
export type SimulationVisibility = 'private' | 'team' | 'public'

// Simulation collaborator permission levels
export type SimulationPermission = 'view' | 'comment' | 'edit' | 'admin'

// Simulation collaborator
export interface SimulationCollaborator {
  id: string
  simulation_id: string
  user_id: string
  permission: SimulationPermission
  invited_by: string | null
  created_at: string
  updated_at: string
}

export interface SimulationCollaboratorWithUser extends SimulationCollaborator {
  users: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  }
  invited_by_user?: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  }
}

// Simulation
export interface Simulation {
  id: string
  portfolio_id: string
  name: string
  description: string
  status: SimulationStatus
  baseline_holdings: BaselineHolding[]
  baseline_total_value: number
  result_metrics: SimulationMetrics
  created_by: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
  is_collaborative: boolean
  visibility: SimulationVisibility
}

export interface SimulationWithDetails extends Simulation {
  portfolios: {
    id: string
    name: string
    portfolio_id: string | null
  }
  users?: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  }
  simulation_trades?: SimulationTradeWithDetails[]
  simulation_collaborators?: SimulationCollaboratorWithUser[]
}

// Baseline holding snapshot
export interface BaselineHolding {
  asset_id: string
  symbol: string
  company_name: string
  sector: string | null
  shares: number
  price: number
  value: number
  weight: number
  /**
   * The holdings snapshot date `price` is as of.
   *
   * `baseline_holdings` is jsonb, so this needs no migration. It was dropped
   * on the floor at every construction site: `portfolio_holdings` is a dated
   * series, the snapshot date is selected and used to pick the latest rows,
   * and then only shares and price were copied forward. That left the book
   * rung of the sizing ladder structurally undated, which is why a trade
   * could be sized at a mark from six weeks earlier with nothing able to say
   * so. Optional because baselines written before this exist without it, and
   * an undated book mark is refused at the write rather than assumed current.
   */
  as_of?: string | null
}

// Simulation Trade
export interface SimulationTrade {
  id: string
  simulation_id: string
  trade_queue_item_id: string | null
  asset_id: string
  action: TradeAction
  shares: number | null
  weight: number | null
  price: number | null
  sort_order: number
  created_at: string
  updated_at: string
}

export interface SimulationTradeWithDetails extends SimulationTrade {
  assets: {
    id: string
    symbol: string
    company_name: string
    sector: string | null
  }
  trade_queue_items?: TradeQueueItem | null
}

// Simulation Results/Metrics
export interface SimulationMetrics {
  // Portfolio Overview
  total_value_before: number
  total_value_after: number
  value_change: number
  value_change_pct: number

  // Position Changes
  positions_added: number
  positions_removed: number
  positions_adjusted: number

  // Sector Exposure
  sector_exposure_before: Record<string, number>
  sector_exposure_after: Record<string, number>
  sector_changes: Record<string, number>

  // Concentration Metrics
  top_5_concentration_before: number
  top_5_concentration_after: number
  top_10_concentration_before: number
  top_10_concentration_after: number
  herfindahl_index_before: number
  herfindahl_index_after: number

  // Risk Metrics (simplified - could be expanded)
  position_count_before: number
  position_count_after: number
  avg_position_size_before: number
  avg_position_size_after: number

  // Factor Tilts (simplified estimates)
  estimated_beta_before?: number
  estimated_beta_after?: number

  // Holdings breakdown
  holdings_after: SimulatedHolding[]
}

// Simulated holding after trades applied
export interface SimulatedHolding {
  asset_id: string
  symbol: string
  company_name: string
  sector: string | null
  shares: number
  price: number
  value: number
  weight: number
  change_from_baseline: number // Weight change
  is_new: boolean
  is_removed: boolean
  is_short: boolean // True if this is a short position (negative shares)
}

// Form types for creating/updating
export interface CreateTradeQueueItemInput {
  portfolio_id: string
  asset_id: string
  action: TradeAction
  proposed_shares?: number | null
  proposed_weight?: number | null
  target_price?: number | null
  urgency?: TradeUrgency
  rationale?: string
  pair_trade_id?: string | null
  pair_leg_type?: PairLegType | null
}

// Pair Trade Leg - for creating individual legs of a pair trade
export interface PairTradeLegInput {
  asset_id: string
  action: TradeAction
  proposed_shares?: number | null
  proposed_weight?: number | null
  target_price?: number | null
  pair_leg_type: PairLegType
}

// Create Pair Trade Input - for creating a complete pair trade with legs
export interface CreatePairTradeInput {
  portfolio_id: string
  name: string
  description?: string
  rationale?: string
  urgency?: TradeUrgency
  legs: PairTradeLegInput[]
}

export interface UpdateTradeQueueItemInput {
  action?: TradeAction
  proposed_shares?: number | null
  proposed_weight?: number | null
  target_price?: number | null
  urgency?: TradeUrgency
  status?: TradeQueueStatus
  priority?: number
  rationale?: string
  stop_loss?: number | null
  take_profit?: number | null
  conviction?: 'low' | 'medium' | 'high' | null
  time_horizon?: 'short' | 'medium' | 'long' | null
  research_depth?: number | null
  catalyst_clarity?: number | null
  context_tags?: Array<{
    entity_type: string
    entity_id: string
    display_name: string
  }> | null
  sharing_visibility?: 'private' | 'portfolio' | 'team' | 'public' | null
}

export interface CreateSimulationInput {
  portfolio_id: string
  name: string
  description?: string
  is_collaborative?: boolean
  visibility?: SimulationVisibility
}

export interface AddSimulationTradeInput {
  simulation_id: string
  trade_queue_item_id?: string | null
  asset_id: string
  action: TradeAction
  shares?: number | null
  weight?: number | null
  price?: number | null
}

// UI State types
export interface TradeQueueFilters {
  status?: TradeQueueStatus | 'all'
  urgency?: TradeUrgency | 'all'
  action?: TradeAction | 'all'
  portfolio_id?: string | 'all'
  created_by?: string | 'all'
  search?: string
}

export interface SimulationFilters {
  status?: SimulationStatus | 'all'
  portfolio_id?: string | 'all'
  search?: string
}

// Drag and drop types
export interface DragItem {
  id: string
  type: 'trade-queue-item' | 'simulation-trade'
  data: TradeQueueItemWithDetails | SimulationTradeWithDetails
}

// =============================================================================
// Trade Lab Proposal System Types
// =============================================================================

// Event types for trade_events table
export type TradeEventType =
  | 'created'           // Trade idea created
  | 'proposal_created'  // User created a proposal
  | 'proposal_updated'  // User updated their proposal
  | 'proposal_withdrawn' // User withdrew their proposal
  | 'proposal_snapshot' // Proposal version saved
  | 'moved_to_deciding' // Trade moved to deciding stage
  | 'moved_to_simulating' // Trade moved to simulating
  | 'approved'          // Trade approved
  | 'rejected'          // Trade rejected
  | 'executed'          // Trade executed
  | 'sizing_changed'    // Sizing was changed
  | 'note_added'        // Note was added
  | 'status_changed'    // General status change

// Trade Lab Simulation Item - private sandbox membership
// Tracks which items are included in each user's private view
export interface TradeLabSimulationItem {
  id: string
  view_id: string
  trade_queue_item_id: string
  included: boolean
  created_at: string
  updated_at: string
  created_by: string | null
}

// Proposal type - distinguishes analyst proposals from PM-initiated decisions
export type ProposalType = 'analyst' | 'pm_initiated'

// Trade Proposal - one current editable proposal per user per trade idea per portfolio
export interface TradeProposal {
  id: string
  trade_queue_item_id: string
  user_id: string
  portfolio_id: string  // Required: Portfolio this proposal applies to
  lab_id: string | null
  weight: number | null
  shares: number | null
  sizing_mode: TradeSizingMode | null
  sizing_context: Record<string, unknown>
  notes: string | null
  is_active: boolean
  proposal_type: ProposalType  // 'analyst' or 'pm_initiated'
  analyst_input_requested: boolean  // For PM-initiated proposals, whether analyst input is requested
  analyst_input_requested_at: string | null  // When analyst input was requested
  created_at: string
  updated_at: string
}

export interface TradeProposalWithUser extends TradeProposal {
  users: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  }
  portfolio?: {
    id: string
    name: string
  }
}

// Trade Proposal Version - snapshots for version history
export interface TradeProposalVersion {
  id: string
  proposal_id: string
  portfolio_id: string | null  // Portfolio context at time of snapshot
  version_number: number
  weight: number | null
  shares: number | null
  sizing_mode: TradeSizingMode | null
  sizing_context: Record<string, unknown>
  notes: string | null
  trigger_event: 'moved_to_deciding' | 'manual_save' | 'before_update' | string | null
  created_at: string
  created_by: string | null
}

// Trade Event - event log for audit trail
export interface TradeEvent {
  id: string
  trade_queue_item_id: string
  event_type: TradeEventType
  actor_id: string | null
  metadata: Record<string, unknown>
  proposal_id: string | null
  proposal_version_id: string | null
  created_at: string
}

export interface TradeEventWithActor extends TradeEvent {
  users: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  } | null
}

// Input types for creating/updating proposals
export interface CreateTradeProposalInput {
  trade_queue_item_id: string
  portfolio_id: string  // Required: Portfolio this proposal applies to
  lab_id?: string | null
  weight?: number | null
  shares?: number | null
  sizing_mode?: TradeSizingMode | null
  sizing_context?: Record<string, unknown>
  notes?: string | null
  proposal_type?: ProposalType  // 'analyst' (default) or 'pm_initiated'
}

export interface UpdateTradeProposalInput {
  weight?: number | null
  shares?: number | null
  sizing_mode?: TradeSizingMode | null
  sizing_context?: Record<string, unknown>
  notes?: string | null
}

// Input for creating events
export interface CreateTradeEventInput {
  trade_queue_item_id: string
  event_type: TradeEventType
  metadata?: Record<string, unknown>
  proposal_id?: string | null
  proposal_version_id?: string | null
}

// =============================================================================
// Trade Lab v3 Types - Intent Variants & Sizing
// =============================================================================

// Re-export sizing types from parser
export type {
  SizingSpec,
  SizingFramework,
  ParseResult as SizingParseResult,
  SizingContext,
} from '../lib/trade-lab/sizing-parser'

// Portfolio roles for permission matrix
export type PortfolioRole = 'pm' | 'analyst' | 'trader' | 'viewer'

// Permission actions
export type PermissionAction =
  | 'create_variant'
  | 'edit_variant'
  | 'delete_variant'
  | 'resolve_queue_item'
  | 'create_trade_sheet'
  | 'approve_trade_sheet'
  | 'view_lab'

// Permission matrix type
export type PermissionMatrix = Record<PortfolioRole, PermissionAction[]>

// Default permission matrix
export const DEFAULT_PERMISSIONS: PermissionMatrix = {
  pm: [
    'create_variant',
    'edit_variant',
    'delete_variant',
    'resolve_queue_item',
    'create_trade_sheet',
    'approve_trade_sheet',
    'view_lab',
  ],
  analyst: [
    'create_variant',
    'edit_variant',
    'delete_variant',
    'view_lab',
  ],
  trader: [
    'view_lab',
  ],
  viewer: [
    'view_lab',
  ],
}

// Rounding policy for lot sizes (v3 spec)
// 'allow_zero' - allow result to be 0 when computed shares < lot_size
// 'round_to_one_lot' - round up to at least one lot when shares would be 0
export type MinLotBehavior = 'allow_zero' | 'round_to_one_lot' | 'round' | 'zero' | 'warn'

// Rounding configuration (per portfolio or asset override)
// v3 spec: weight->shares conversion rounds toward zero (floor for +, ceil for -)
export type RoundDirection = 'nearest' | 'up' | 'down' | 'toward_zero'

export interface RoundingConfig {
  lot_size: number              // Minimum lot size (e.g., 100 for round lots)
  min_lot_behavior: MinLotBehavior  // What to do when computed shares < lot_size
  zero_threshold?: number       // v3: Below this share count, treat as zero
  /**
   * How to round to a tradeable quantity. Default `toward_zero`.
   *
   * Applies at whatever granularity is in force: to a lot boundary when
   * `lot_size > 1`, and to a whole share when it is 1. It used to be ignored
   * entirely at `lot_size <= 1`, which is every live configuration in this
   * product, so it was dead configuration. See `applyLotRounding`.
   *
   * On a negative quantity -- a sale -- the four values genuinely differ:
   * `toward_zero` sells less than computed, `down` sells more, `nearest`
   * goes to the closer boundary.
   */
  round_direction?: RoundDirection
  /**
   * Whether a fractional share quantity may be committed. Default false.
   *
   * False means quantities are whole shares (or whole lots). True means the
   * computed quantity is committed as computed, which is correct for a book
   * that actually trades fractions; it does NOT override a real `lot_size`,
   * because a lot size plus fractional shares means fractions of a lot are
   * not tradeable.
   */
  allow_fractional?: boolean
}

// Default rounding config (v3 spec: rounds toward zero)
export const DEFAULT_ROUNDING_CONFIG: RoundingConfig = {
  lot_size: 1,
  min_lot_behavior: 'allow_zero',
  zero_threshold: 0,
  round_direction: 'toward_zero',
  allow_fractional: false,
}

// =============================================================================
// HARD SIZING CONSTRAINTS
// =============================================================================

/**
 * Ceilings a sized trade may not pass, as distinct from the target it aims at.
 *
 * THE DISTINCTION THIS TYPE EXISTS TO MAKE
 *
 * A **target weight** is an aim. "Take AAPL to 40%" is a statement about
 * where the position should end up, and landing at 39.98% or 40.02% both
 * satisfy it. Rounding is allowed to put the result on either side of it.
 *
 * A **hard maximum** is a limit. "Never above 40%", "commit at most
 * $250,000", "at most 5,000 shares", "there is $80,000 of cash" are promises
 * about what will not happen. Rounding is NOT allowed to put the result on
 * the far side of one, whatever `round_direction` says -- so a ceiling is
 * clamped after rounding, and the clamped quantity is then re-rounded toward
 * zero rather than in the configured direction.
 *
 * Conflating the two is how a system ends up either refusing legitimate
 * trades (treating every target as a limit) or quietly breaching mandates
 * (treating every limit as a target). They are separate inputs here so a
 * caller has to say which it means.
 *
 * Every field is optional and absent means unconstrained. A sale is only
 * constrained by `max_shares`; a ceiling on exposure cannot be breached by
 * reducing exposure, and cash is not consumed by raising it.
 */
export interface SizingConstraints {
  /** Hard maximum resulting portfolio weight, in percent. */
  max_weight_pct?: number | null
  /** Hard maximum absolute dollar value of this trade. */
  max_notional?: number | null
  /** Hard maximum resulting absolute share count. */
  max_shares?: number | null
  /** Cash the book actually has. Constrains purchases only. */
  available_cash?: number | null
}

export type SizingConstraintCode = keyof SizingConstraints

/** Which ceiling cut the quantity down, and by how much. */
export interface ConstraintBinding {
  code: SizingConstraintCode
  /** The configured limit. */
  limit: number
  /** Delta shares the instruction resolved to before the ceiling applied. */
  requested_delta_shares: number
  /** Delta shares after the ceiling and re-rounding toward zero. */
  allowed_delta_shares: number
  /** Plain-language reason, safe to show a user. */
  message: string
}

// Active weight source (where benchmark weight comes from)
export type ActiveWeightSource = 'portfolio_benchmark' | 'custom' | 'index'

// Active weight configuration per asset
export interface ActiveWeightConfig {
  source: ActiveWeightSource
  benchmark_weight: number | null  // Current benchmark weight for this asset
  custom_benchmark_id?: string     // If source is 'custom', the benchmark ID
}

// Computed values from normalization
export interface ComputedValues {
  direction: 'buy' | 'sell'       // Normalized trade direction
  target_shares: number           // Final share count after trade
  target_weight: number           // Final weight % after trade
  delta_shares: number            // Change in shares (signed)
  delta_weight: number            // Change in weight % (signed)
  shares_change: number           // Alias for delta_shares (v3 spec: used for conflict detection)
  delta_active_weight?: number    // Change in active weight (if benchmark available)
  target_active_weight?: number   // Final active weight (if benchmark available)
  notional_value: number          // Dollar value of the trade, at the EXECUTION price
  price_used: number              // Execution price: what the desk pays
  /**
   * The price the WEIGHTS are expressed in, which is the valuation snapshot's
   * price and not necessarily the execution price. Equal to `price_used` for
   * every caller that has a single price.
   *
   * Optional because `computed` is jsonb on `lab_variants` and rows written
   * before this field existed do not carry it. Absent means "same as
   * `price_used`".
   */
  valuation_price_used?: number
  /**
   * The weight the position actually reaches, as distinct from the instructed
   * `target_weight`. Differs from it through share rounding and through any
   * gap between the valuation and execution prices. `null` when the pro-forma
   * portfolio total is not positive.
   *
   * A target is not achieved merely because it was displayed.
   */
  achieved_weight?: number | null
  price_timestamp: string         // When this computation ran, NOT when the price was true
  /**
   * When `price_used` was true, carried through from the `AssetPrice`.
   *
   * `computed` is jsonb on `lab_variants`, so these two fields need no
   * migration. They exist because the booking guard runs at execution time,
   * long after the sizing, and `price_used` alone cannot tell it whether the
   * number was a live quote or a four-week-old book mark.
   */
  price_as_of?: string | null
  price_basis?: PriceBasis
  /**
   * True when the price was accepted only because the caller allowed a stale
   * basis. Recorded so a trade sized that way is findable afterwards.
   */
  price_gated?: boolean
}

// =============================================================================
// SIZING VALIDATION ERROR (v3 spec)
// =============================================================================

/**
 * Direction conflict error details.
 *
 * Per v3 spec: Conflict is detected when shares_change sign contradicts action.
 * - BUY/ADD + negative shares_change = CONFLICT
 * - SELL/TRIM + positive shares_change = CONFLICT
 * - shares_change === 0 is ALWAYS allowed (no conflict)
 *
 * The error includes a suggested_direction for one-click fix in the UI.
 */
export interface SizingValidationError {
  code: 'direction_conflict'
  message: string                 // Human-readable error (e.g., "BUY action conflicts with -50 share decrease")
  action: TradeAction             // The action that was attempted
  shares_change: number           // The computed shares_change that caused the conflict
  suggested_direction: TradeAction  // One-click fix: the action that would resolve conflict
  trigger: 'user_edit' | 'load_revalidation' | 'price_update'  // What caused the conflict to be detected
}

/**
 * Conflict trigger types for activity events.
 */
export type ConflictTrigger = 'user_edit' | 'load_revalidation' | 'price_update'

// Normalized sizing result (transient, computed on demand)
export interface NormalizedSizingResult {
  is_valid: boolean
  computed?: ComputedValues
  direction_conflict: SizingValidationError | null  // null = no conflict, object = conflict details
  below_lot_warning: boolean      // True if computed shares < lot_size
  rounded_shares?: number         // Shares after lot rounding (if applicable)
  error?: string                  // Error message if invalid
  /**
   * What the normalizer made of the price it was handed.
   *
   * Always present, including on a valid result, so a preview surface can say
   * "sized off a 41-day-old mark" rather than showing a share count with no
   * qualification. Under `price_enforcement: 'advisory'` an unusable verdict
   * does not invalidate the result; under `'enforce'` it does.
   */
  price_verdict?: SizingPriceVerdict
  /**
   * The hard ceiling that cut this quantity down, or null if none did.
   *
   * Present on a VALID result on purpose. A constrained trade is still a
   * legitimate trade -- "you asked for 40%, cash allows 37.2%" -- and the
   * caller needs to be able to say so rather than silently showing a smaller
   * number than the user typed.
   */
  constraint_binding?: ConstraintBinding | null
  /**
   * True when the instruction was an explicit full exit (`w0` / `#0` against
   * a held position) and the delta was therefore set to exactly the held
   * quantity rather than being rounded.
   *
   * Rounding a full exit is how a book ends up holding 0.4 shares of
   * something it was told to sell out of, which then has to be cleaned up by
   * hand. See `normalizeSizing`.
   */
  full_exit?: boolean
}

// Intent Variant - ephemeral scenario delta in Trade Lab
export interface IntentVariant {
  id: string
  lab_id: string
  view_id: string | null          // null = lab-wide, string = view-scoped
  trade_queue_item_id: string | null  // Source trade idea (if any)
  proposal_id: string | null      // Source recommendation (if imported from a proposal)
  decision_request_id: string | null  // Link to decision_request (for inbox accept undo)
  asset_id: string

  // User input
  action: TradeAction             // buy | sell | trim | add
  sizing_input: string            // Raw user input (e.g., "2.5", "+0.5", "@t0.5", "#500")
  sizing_spec: import('../lib/trade-lab/sizing-parser').SizingSpec | null  // Parsed sizing

  // Computed state (persisted for display, recomputed on price changes)
  computed: ComputedValues | null
  direction_conflict: SizingValidationError | null  // Persisted: null = no conflict, object = conflict details
  below_lot_warning: boolean      // Persisted: shares below lot size

  // Portfolio context
  portfolio_id: string
  current_position: {
    shares: number
    weight: number
    cost_basis: number | null
    active_weight: number | null
  } | null

  // Benchmark context (for active weight sizing)
  active_weight_config: ActiveWeightConfig | null

  // Metadata
  notes: string | null
  sort_order: number
  touched_in_lab_at: string | null  // v3: Last time this variant was modified in lab
  created_at: string
  updated_at: string
  created_by: string | null

  /* Soft-delete state. The columns have been on `lab_variants` since it was
   * created and `getVariantsForLab` filters `visibility_tier = 'active'`, but
   * this type never carried them, so no caller could read the tier it was
   * being filtered on. `archiveCommittedVariant` needs it: a variant whose
   * trade has committed is set to 'archive' rather than deleted, because the
   * FK from `accepted_trades.lab_variant_id` is ON DELETE SET NULL and a
   * delete erases the trade's only link to the line that produced it.
   *
   * 'archive' = executed or otherwise concluded. 'trash' = the user removed
   * it. The distinction is the only thing that tells those apart later. */
  visibility_tier?: 'active' | 'trash' | 'archive'
  deleted_at?: string | null
}

// Intent Variant with related data
export interface IntentVariantWithDetails extends IntentVariant {
  asset: {
    id: string
    symbol: string
    company_name: string
    sector: string | null
  }
  trade_queue_item?: {
    id: string
    rationale: string
    urgency: TradeUrgency
    stage: TradeStage
  } | null
}

// Create/Update inputs for Intent Variants
export interface CreateIntentVariantInput {
  lab_id: string
  view_id?: string | null
  trade_queue_item_id?: string | null
  proposal_id?: string | null
  decision_request_id?: string | null
  asset_id: string
  action: TradeAction
  sizing_input: string
  notes?: string | null
  sort_order?: number
}

export interface UpdateIntentVariantInput {
  action?: TradeAction
  sizing_input?: string
  notes?: string | null
  sort_order?: number
}

// Batch update for revalidation
export interface VariantBatchUpdate {
  id: string
  computed: ComputedValues | null
  direction_conflict: SizingValidationError | null
  below_lot_warning: boolean
  sizing_spec: import('../lib/trade-lab/sizing-parser').SizingSpec | null
}

// Trade Sheet - immutable snapshot of intent for execution
export interface TradeSheet {
  id: string
  lab_id: string
  portfolio_id: string
  name: string
  description: string | null

  // Snapshot of variants at creation time
  variants_snapshot: IntentVariant[]

  // Computed totals
  total_notional: number
  total_trades: number
  net_weight_change: number

  // Workflow state
  status: 'draft' | 'committed' | 'pending_approval' | 'approved' | 'sent_to_desk' | 'executed' | 'cancelled'
  committed_at: string | null
  committed_by: string | null
  submitted_at: string | null
  submitted_by: string | null
  approved_at: string | null
  approved_by: string | null
  executed_at: string | null

  // Audit
  created_at: string
  created_by: string | null

  // Validation state at creation
  had_conflicts: boolean          // Should always be false (blocked if true)
  had_below_lot_warnings: boolean // Allowed, but recorded for audit
}

// Decision Queue Item Resolution
export type QueueResolution = 'accept' | 'reject' | 'defer'

export interface ResolveQueueItemInput {
  trade_queue_item_id: string
  portfolio_id: string
  resolution: QueueResolution
  reason?: string
  deferred_until?: string | null  // For 'defer' resolution
}

// Price data for batch fetching
export interface AssetPrice {
  asset_id: string
  price: number
  /**
   * When this object was built.
   *
   * NOT when the price was true. Every call site sets this to `new Date()`
   * regardless of which rung of the ladder supplied the number, so a close
   * from five weeks ago and a quote from five seconds ago arrive with the same
   * stamp. `as_of` is the field that answers the question that matters.
   */
  timestamp: string
  source: 'realtime' | 'delayed' | 'close'
  /**
   * When the price was TRUE: the close's date, or the instant a quote was
   * observed. Null means undated, and an undated price cannot book a trade.
   *
   * Optional only so that preview surfaces compile unchanged. The booking
   * paths require it — see `assertBookablePrice`.
   */
  as_of?: string | null
  /** Which rung of the ladder supplied it. See `PriceBasis`. */
  basis?: PriceBasis
}

// Batch price fetch result
export interface PriceBatchResult {
  prices: Map<string, AssetPrice>
  errors: Map<string, string>
  fetched_at: string
}

// =============================================================================
// Accepted Trades (Trade Book)
// =============================================================================

export type AcceptedTradeSource = 'inbox' | 'simulation' | 'adhoc'
export type ExecutionStatus = 'not_started' | 'in_progress' | 'complete' | 'cancelled'
export type ReconciliationStatus = 'pending' | 'matched' | 'partial' | 'deviated' | 'unmatched'

export interface ReconciliationDetail {
  actual_shares?: number
  actual_weight?: number
  /** Fraction (0.05 = 5%) of |delta_shares / expected_shares|. */
  deviation_pct?: number
  /** Shares in the previous snapshot, for context when rendering partials. */
  previous_shares?: number | null
  /** Expected ending shares from the trade (target_shares, or
   *  previous + delta_shares when only delta is set). */
  expected_shares?: number
  /** actual_shares - expected_shares. Negative means shortfall. */
  delta_shares?: number
  /** ID of the snapshot that produced this reconciliation. */
  snapshot_id?: string
  feed_timestamp?: string

  /**
   * How the trade's execution was evidenced when this comparison ran, from
   * `portfolio_trade_events` via `gradeTradeExecution`. `null` when no
   * evidence row was readable.
   */
  evidence_grade?: string | null
  /**
   * Whether this comparison confirms that THIS trade filled.
   *
   * Always false today, and that is not a defect. An EOD holdings upload
   * reports positions, not fills: a position agreeing with what a trade
   * expected is consistent with the trade having filled, with a different
   * trade having filled, and with the desk having done nothing while our own
   * assumed apply moved the number. Only `broker_confirmed` evidence confirms
   * a fill, and nothing in the system writes that.
   */
  confirms_fill?: boolean
  /**
   * True when the comparison cannot confirm or deny this trade's fill and is
   * recorded for review rather than as a verdict. Set for every trade this
   * application already applied to the model book under pilot policy.
   */
  advisory?: boolean
  /**
   * True when the previous snapshot used as the comparison baseline already
   * contains this trade, because `applyTradeToHoldings` wrote it into the
   * latest snapshot's positions at approval time.
   *
   * It matters because it disables one branch of `deriveStatus`: `unmatched`
   * means "did not move at all, previous snapshot still accurate", and when
   * the baseline already includes the trade a desk that did nothing produces
   * a baseline disagreeing with reality by exactly the trade size. The
   * mismatch still surfaces, as `deviated` rather than `unmatched`.
   */
  baseline_includes_this_trade?: boolean
  /** Why the comparison is advisory, in a sentence a PM can read. */
  advisory_note?: string
}

export interface AcceptedTrade {
  id: string
  portfolio_id: string
  asset_id: string

  // Trade specification
  action: TradeAction
  sizing_input: string | null
  sizing_spec: import('../lib/trade-lab/sizing-parser').SizingSpec | null
  target_weight: number | null
  target_shares: number | null
  delta_weight: number | null
  delta_shares: number | null
  notional_value: number | null
  price_at_acceptance: number | null

  // Provenance
  source: AcceptedTradeSource
  decision_request_id: string | null
  lab_variant_id: string | null
  trade_queue_item_id: string | null
  proposal_id: string | null

  // PM decision
  accepted_by: string
  acceptance_note: string | null

  // Execution tracking
  execution_status: ExecutionStatus
  execution_started_at: string | null
  execution_completed_at: string | null
  executed_by: string | null
  execution_note: string | null

  // Reconciliation
  reconciliation_status: ReconciliationStatus
  reconciled_at: string | null
  reconciliation_detail: ReconciliationDetail | null

  // Phase 0 lifecycle — activity / staleness / correction / deadline
  /** Bumped by trigger on UPDATE and on accepted_trade_comments INSERT.
   *  Drives the staleness sweeper. */
  last_activity_at: string | null
  /** Set by the sweeper when the row crosses the portfolio inactivity
   *  window. Flag only — does NOT change reconciliation_status. */
  staleness_flagged_at: string | null
  /** Self-FK to the accepted_trade this row corrects (post-reconciliation
   *  "I need to fix this" flow). Original stays visible. */
  corrects_accepted_trade_id: string | null
  /** Optional soft deadline for execution. Informational only. */
  execution_expected_by: string | null

  // Batch grouping
  batch_id: string | null

  // Metadata
  sort_order: number
  created_at: string
  updated_at: string
  is_active: boolean
  reverted_at: string | null
  reverted_by: string | null
  revert_reason: string | null
}

export interface AcceptedTradeWithJoins extends AcceptedTrade {
  asset: {
    id: string
    symbol: string
    company_name: string
    sector: string | null
  }
  /**
   * The decision request this trade was committed against, and the
   * IMMUTABLE recommendation version it was raised on.
   *
   * This is where the Trade Book reads "the case for the idea". It used to
   * read `trade_queue_item.thesis_text` below — a live join — so editing an
   * idea rewrote the stated reasoning behind trades already executed.
   *
   * Null for a trade with no originating decision request (Trade Lab
   * promotion, direct Trade Book entry), and `proposal_version` is null for
   * any request raised before versioning existed.
   */
  decision_request?: {
    id: string
    submission_snapshot?: Record<string, unknown> | null
    sizing_weight?: number | null
    sizing_shares?: number | null
    sizing_mode?: string | null
    requested_action?: string | null
    created_at?: string | null
    proposal_version?: {
      id: string
      version_number: number
      action: string | null
      weight: number | null
      shares: number | null
      sizing_mode: string | null
      notes: string | null
      thesis_text: string | null
      rationale: string | null
      conviction: string | null
      target_price: number | null
      time_horizon: string | null
      theses: unknown
      captured_from: Record<string, unknown> | null
      submitted_at: string | null
    } | null
  } | null
  /** Joined from trade_queue_items via accepted_trades.trade_queue_item_id.
   *  Present only for trades that originated from a trade idea. Used by
   *  the Trade Book to render pair legs adjacent with a "↔ pair" badge.
   *
   *  CURRENT idea state. `rationale` and `thesis_text` here are TODAY'S
   *  values — do not render them as the historical case for a committed
   *  trade; use `decision_request.proposal_version` for that. */
  trade_queue_item?: {
    id: string
    pair_id: string | null
    pair_trade_id: string | null
    pair_leg_type: PairLegType | null
    action: TradeAction
    rationale?: string | null
    thesis_text?: string | null
  } | null
  accepted_by_user?: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  }
  executed_by_user?: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  }
}

// =============================================================================
// Trade Batches (grouped commitments, replaces Trade Plans approval workflow)
// =============================================================================

// Trade Book is post-decision. Batches are pure grouping/context objects —
// they do not gate execution or imply review/approval workflow.
export type TradeBatchStatus = 'active' | 'cancelled'

export interface TradeBatch {
  id: string
  portfolio_id: string
  name: string | null
  description: string | null
  status: TradeBatchStatus
  source_type: AcceptedTradeSource | 'mixed'
  snapshot: Record<string, unknown> | null
  metadata: Record<string, unknown>
  created_by: string
  created_at: string
  updated_at: string
}

export interface TradeBatchWithTrades extends TradeBatch {
  accepted_trades?: AcceptedTradeWithJoins[]
}

export type AcceptedTradeCommentType = 'note' | 'sizing_change' | 'execution_update' | 'system'

export interface AcceptedTradeComment {
  id: string
  accepted_trade_id: string
  user_id: string
  content: string
  comment_type: AcceptedTradeCommentType
  metadata: Record<string, unknown>
  created_at: string
  user?: {
    id: string
    email: string
    first_name: string | null
    last_name: string | null
  }
}
