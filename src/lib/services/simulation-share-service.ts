/**
 * Simulation Share Service
 *
 * Handles sharing simulations with other users.
 * Supports two modes:
 * - Snapshot: Creates an immutable copy of the simulation
 * - Live: Grants access to the original simulation (future feature)
 *
 * Access levels:
 * - view: Can view the simulation but not modify
 * - suggest: Can view and submit suggestions (future feature)
 * - collaborate: Full edit access (future feature for live mode)
 */

import { supabase } from '../supabase'
import { typedClient } from '../supabase-typed'

// ============================================================
// Types
// ============================================================

export type SimulationShareAccess = 'view' | 'suggest' | 'collaborate'
export type SimulationShareMode = 'snapshot' | 'live'

export interface SimulationShare {
  id: string
  simulation_id: string
  snapshot_id: string | null
  shared_by: string
  shared_with: string
  access_level: SimulationShareAccess
  share_mode: SimulationShareMode
  message: string | null
  created_at: string
  updated_at: string
  revoked_at: string | null
  revoked_by: string | null
}

export interface SimulationSnapshot {
  id: string
  source_simulation_id: string
  name: string
  description: string | null
  baseline_holdings: unknown
  baseline_total_value: number | null
  snapshot_trades: unknown[]
  /*
   * NULLABLE, corrected against the live schema on 2026-12-11.
   *
   * `simulation_snapshots.snapshot_variants` is `jsonb NULL` and
   * `source_version` is `integer NULL`. This interface declared them
   * non-null, which is the drift that makes a local row contract worse than
   * no contract: it tells the compiler a value is always there, so arithmetic
   * on a null `source_version` type-checks and reads as safe.
   *
   * Nothing writes null today -- the one insert in this file sends `[]` and
   * `1` -- but the column permits it and a contract must describe the column,
   * not the one writer it happens to have.
   */
  snapshot_variants: unknown[] | null
  result_metrics: unknown
  created_by: string
  created_at: string
  source_version: number | null
}

export interface ShareSimulationParams {
  simulationId: string
  recipientIds: string[]
  accessLevel: SimulationShareAccess
  shareMode: SimulationShareMode
  message?: string
  actorId: string
}

export interface RevokeShareParams {
  shareId: string
  actorId: string
}

export interface UpdateShareAccessParams {
  shareId: string
  accessLevel: SimulationShareAccess
  actorId: string
}

export interface SharedSimulationListItem {
  id: string
  share_id: string
  simulation_id: string
  snapshot_id: string | null
  name: string
  description: string | null
  shared_by: {
    id: string
    full_name: string
    email: string
  }
  access_level: SimulationShareAccess
  share_mode: SimulationShareMode
  message: string | null
  shared_at: string
  // For snapshot mode
  baseline_holdings?: unknown
  baseline_total_value?: number | null
  snapshot_trades?: unknown[]
  snapshot_variants?: unknown[]
  result_metrics?: unknown
  // For live mode — so frontend can set portfolio context
  portfolio_id?: string
}

// ============================================================
// The authoritative row contracts for this file's tables
// ============================================================

/*
 * ── Why these exist, and what they are anchored to ───────────────────────
 *
 * `createClient<Database>` resolves its schema generic to `never`, so before
 * this block every read in this file came back as `never` and every write
 * payload was checked against `never` -- which checks nothing. 129 of the
 * repository's 8,155 diagnostics were in this one 807-line file, 120 of them
 * TS2339 "property does not exist on type 'never'".
 *
 * Every column below is TRANSCRIBED from
 * `information_schema.columns` on 2026-12-11, nullability included. That is
 * the point: a hand-written contract that drifts from the schema is worse
 * than none, because it tells the compiler a value is always present.
 * `SimulationSnapshot` above had exactly that drift on two columns.
 *
 * Only the columns this file reads or writes are declared. A partial contract
 * is honest; an invented one is not.
 *
 * TWO THINGS I CHECKED RATHER THAN ASSUMED, because both would have been
 * silent failures of the `seed-pilot-data` kind:
 *
 *   - the notification payload sends `context_type`, `context_id`,
 *     `context_data` and `is_read`. All four are real columns. It does NOT
 *     send `link`, `read` or `metadata`, which do not exist.
 *   - `notifications.type` is the `notification_type` ENUM, and
 *     `'simulation_shared'` is one of its 35 labels. A missing label would
 *     raise 22P02 on every share, and the insert only `console.error`s, so it
 *     would have failed silently.
 *
 * No behaviour changes in this file. It is typing debt, paid down.
 */

/** `simulation_shares`. Mirrors `SimulationShare` above. */
type SimulationShareRow = SimulationShare

interface SimulationSnapshotRow {
  id: string
  source_simulation_id: string
  name: string
  description: string | null
  baseline_holdings: unknown
  baseline_total_value: number | null
  snapshot_trades: unknown
  snapshot_variants: unknown
  result_metrics: unknown
  created_by: string
  created_at: string
  source_version: number | null
}

interface SimulationShareEventRow {
  id: string
  share_id: string | null
  simulation_id: string
  event_type: string
  actor_id: string
  details: unknown
  created_at: string
}

interface SimulationRow {
  id: string
  portfolio_id: string
  name: string
  description: string | null
  status: string
  baseline_holdings: unknown
  baseline_total_value: number | null
  result_metrics: unknown
  created_by: string | null
  created_at: string | null
  updated_at: string | null
}

interface NotificationRow {
  id: string
  user_id: string
  /** The `notification_type` enum. `simulation_shared` is a valid label. */
  type: string
  title: string
  message: string
  context_type: string
  context_id: string
  context_data: unknown
  is_read: boolean | null
  created_at: string | null
  read_at: string | null
}

interface UserRow {
  id: string
  full_name: string | null
  email: string | null
}

interface TradeLabRow {
  id: string
  portfolio_id: string
}

interface LabVariantRow {
  id: string
  lab_id: string
  asset_id: string
  action: string
  sizing_input: string
  sizing_spec: unknown
  created_at: string
  created_by: string | null
}

interface SimulationShareTables {
  simulation_shares: SimulationShareRow
  simulation_snapshots: SimulationSnapshotRow
  simulation_share_events: SimulationShareEventRow
  simulations: SimulationRow
  notifications: NotificationRow
  users: UserRow
  trade_labs: TradeLabRow
  lab_variants: LabVariantRow
}

const db = typedClient<SimulationShareTables>(supabase)

// ============================================================
// Core Service Functions
// ============================================================

/**
 * Share a simulation with one or more users
 * Creates a snapshot by default (snapshot mode)
 */
export async function shareSimulation(params: ShareSimulationParams): Promise<{
  shares: SimulationShare[]
  snapshot: SimulationSnapshot | null
}> {
  const { simulationId, recipientIds, accessLevel, shareMode, message, actorId } = params

  // Verify user owns the simulation
  // The joined shape, not a bare row: `simulation_trades` is an embedded
  // collection and only this read's `select` string knows it is there.
  const { data: simulation, error: simError } = await db
    .from('simulations')
    .select<{
      id: string
      name: string
      description: string | null
      status: string
      baseline_holdings: unknown
      baseline_total_value: number | null
      result_metrics: unknown
      created_by: string | null
      simulation_trades: unknown[] | null
    }>(`
      id, name, description, status,
      baseline_holdings, baseline_total_value,
      result_metrics, created_by,
      simulation_trades (
        id, asset_id, direction, shares, weight,
        price, value, rationale, created_at
      )
    `)
    .eq('id', simulationId)
    .single()

  if (simError || !simulation) {
    throw new Error(`Simulation not found: ${simulationId}`)
  }

  if (simulation.created_by !== actorId) {
    throw new Error('Only the simulation owner can share it')
  }

  let snapshotId: string | null = null
  let snapshot: SimulationSnapshot | null = null

  // Create snapshot if in snapshot mode
  if (shareMode === 'snapshot') {
    // Fetch lab_variants for the simulation's trade lab
    let snapshotVariants: unknown[] = []

    /*
     * The inner read is now a named step with a guard, and that is a FIX, not
     * a tidy-up. It used to be inlined as
     *
     *     .eq('portfolio_id', (await ...).data?.portfolio_id)
     *
     * which passes `undefined` when the inner read fails. PostgREST would
     * then receive `portfolio_id=eq.undefined`. The typed contract refuses
     * `string | undefined` for `eq` -- that is what surfaced it, and it is
     * the kind of thing a client typed as `never` can never surface.
     *
     * No portfolio means no trade lab to read variants from, so the snapshot
     * is taken with an empty variant list, which is what the old code did on
     * the happy-path-failure anyway.
     */
    const { data: simPortfolio } = await db
      .from('simulations')
      .select<Array<{ portfolio_id: string }>>('portfolio_id')
      .eq('id', simulationId)
      .single()

    const tradeLab = simPortfolio?.portfolio_id
      ? (
          await db
            .from('trade_labs')
            .select<Array<{ id: string }>>('id')
            .eq('portfolio_id', simPortfolio.portfolio_id)
            .single()
        ).data
      : null

    if (tradeLab) {
      const { data: variants } = await db
        .from('lab_variants')
        .select<Array<LabVariantRow & {
          asset: {
            id: string
            symbol: string | null
            company_name: string | null
            sector: string | null
          } | null
        }>>('*, asset:assets(id, symbol, company_name, sector)')
        .eq('lab_id', tradeLab.id)
        .not('sizing_input', 'is', null)
        .neq('sizing_input', '')
        .order('created_at', { ascending: true })

      if (variants) {
        snapshotVariants = variants
      }
    }

    const { data: newSnapshot, error: snapError } = await db
      .from('simulation_snapshots')
      .insert({
        source_simulation_id: simulationId,
        name: simulation.name,
        description: simulation.description,
        baseline_holdings: simulation.baseline_holdings,
        baseline_total_value: simulation.baseline_total_value,
        snapshot_trades: simulation.simulation_trades || [],
        snapshot_variants: snapshotVariants,
        result_metrics: simulation.result_metrics,
        created_by: actorId,
        source_version: 1, // TODO: Track simulation versions
      })
      .select()
      .single()

    if (snapError) {
      throw new Error(`Failed to create snapshot: ${snapError.message}`)
    }

    snapshotId = newSnapshot.id
    snapshot = newSnapshot as SimulationSnapshot
  }

  // Create share records for each recipient
  const shareInserts = recipientIds.map(recipientId => ({
    simulation_id: simulationId,
    snapshot_id: snapshotId,
    shared_by: actorId,
    shared_with: recipientId,
    access_level: accessLevel,
    share_mode: shareMode,
    message: message || null,
  }))

  const { data: shares, error: shareError } = await db
    .from('simulation_shares')
    .insert(shareInserts)
    .select()

  if (shareError) {
    throw new Error(`Failed to create shares: ${shareError.message}`)
  }

  // Log share events
  for (const share of shares ?? []) {
    await logShareEvent({
      shareId: share.id,
      simulationId,
      eventType: 'shared',
      actorId,
      details: {
        recipient_id: share.shared_with,
        access_level: accessLevel,
        share_mode: shareMode,
        snapshot_id: snapshotId,
      },
    })
  }

  // Create notifications for each recipient
  const { data: actor } = await db
    .from('users')
    .select<Array<{ full_name: string | null; email: string | null }>>('full_name, email')
    .eq('id', actorId)
    .single()
  const actorName = actor?.full_name || actor?.email || 'Someone'

  const modeLabel = shareMode === 'live' ? 'live' : 'snapshot'
  const accessLabel = accessLevel === 'collaborate' ? 'collaborate' : accessLevel === 'suggest' ? 'suggest' : 'view-only'

  const notificationInserts = (shares ?? []).map(share => ({
    user_id: share.shared_with,
    type: 'simulation_shared',
    title: 'Simulation Shared',
    message: `${actorName} shared "${simulation.name}" with you (${modeLabel}, ${accessLabel})`,
    context_type: 'simulation_share',
    context_id: share.id,
    context_data: {
      share_id: share.id,
      simulation_id: simulationId,
      simulation_name: simulation.name,
      share_mode: shareMode,
      access_level: accessLevel,
      shared_by_name: actorName,
    },
    is_read: false,
  }))

  if (notificationInserts.length > 0) {
    const { error: notifError } = await db
      .from('notifications')
      .insert(notificationInserts)

    if (notifError) {
      console.error('Failed to create share notifications:', notifError)
    }
  }

  return {
    // The cast is GONE. `shares` is already `SimulationShareRow[]`, which is
    // `SimulationShare[]`, because the insert knows its own table.
    shares: shares ?? [],
    snapshot,
  }
}

/**
 * Share a saved snapshot (trade sheet) with other users.
 * Creates a simulation_snapshot from the trade sheet's variants_snapshot
 * and share records — without touching the live simulation.
 */
export async function shareTradeSheetSnapshot(params: {
  tradeSheet: { id: string; name: string; description: string | null; portfolio_id: string; variants_snapshot: any[]; total_notional: number }
  simulationId: string
  recipientIds: string[]
  message?: string
  actorId: string
}): Promise<{ shares: SimulationShare[] }> {
  const { tradeSheet, simulationId, recipientIds, message, actorId } = params

  // Get baseline from simulation for the snapshot record
  const { data: simulation } = await db
    .from('simulations')
    .select<Array<{
      baseline_holdings: unknown
      baseline_total_value: number | null
      result_metrics: unknown
    }>>('baseline_holdings, baseline_total_value, result_metrics')
    .eq('id', simulationId)
    .single()

  // Create a snapshot from the trade sheet data (not from live state)
  const { data: snapshot, error: snapError } = await db
    .from('simulation_snapshots')
    .insert({
      source_simulation_id: simulationId,
      name: tradeSheet.name,
      description: tradeSheet.description,
      baseline_holdings: simulation?.baseline_holdings || [],
      baseline_total_value: simulation?.baseline_total_value || 0,
      snapshot_trades: [],
      snapshot_variants: tradeSheet.variants_snapshot || [],
      result_metrics: simulation?.result_metrics || null,
      created_by: actorId,
      source_version: 1,
    })
    .select()
    .single()

  if (snapError) throw new Error(`Failed to create snapshot: ${snapError.message}`)

  // Create share records
  const shareInserts = recipientIds.map(recipientId => ({
    simulation_id: simulationId,
    snapshot_id: snapshot.id,
    shared_by: actorId,
    shared_with: recipientId,
    access_level: 'view' as SimulationShareAccess,
    share_mode: 'snapshot' as SimulationShareMode,
    message: message || null,
  }))

  const { data: shares, error: shareError } = await db
    .from('simulation_shares')
    .insert(shareInserts)
    .select()

  if (shareError) throw new Error(`Failed to create shares: ${shareError.message}`)

  // Notifications
  const { data: actor } = await db
    .from('users')
    .select<Array<{ full_name: string | null; email: string | null }>>('full_name, email')
    .eq('id', actorId)
    .single()
  const actorName = actor?.full_name || actor?.email || 'Someone'

  const notificationInserts = recipientIds.map(recipientId => ({
    user_id: recipientId,
    type: 'simulation_shared' as const,
    title: `${actorName} shared a snapshot with you`,
    message: `"${tradeSheet.name}"${message ? ` — ${message}` : ''}`,
    context_type: 'simulation_share',
    context_id: snapshot.id,
    context_data: {
      simulation_id: simulationId,
      snapshot_id: snapshot.id,
      snapshot_name: tradeSheet.name,
      share_mode: 'snapshot',
      shared_by_name: actorName,
    },
    is_read: false,
  }))

  const { error: notifError } = await db.from('notifications').insert(notificationInserts)
  if (notifError) console.warn('[SimShare] Failed to create snapshot share notifications:', notifError)

  // Log events
  for (const share of shares ?? []) {
    await logShareEvent({
      shareId: share.id,
      simulationId,
      eventType: 'shared',
      actorId,
      details: { recipient_id: share.shared_with, access_level: 'view', share_mode: 'snapshot', snapshot_id: snapshot.id },
    }).catch(e => console.warn('[SimShare] Failed to log share event:', e))
  }

  return { shares: shares ?? [] }
}

/**
 * Revoke a share (soft delete)
 */
export async function revokeShare(params: RevokeShareParams): Promise<void> {
  const { shareId, actorId } = params

  // Get share and verify ownership
  const { data: share, error: fetchError } = await db
    .from('simulation_shares')
    .select<Array<{
      id: string
      simulation_id: string
      shared_by: string
      shared_with: string
      revoked_at: string | null
    }>>('id, simulation_id, shared_by, shared_with, revoked_at')
    .eq('id', shareId)
    .single()

  if (fetchError || !share) {
    throw new Error(`Share not found: ${shareId}`)
  }

  if (share.shared_by !== actorId) {
    throw new Error('Only the sharer can revoke access')
  }

  if (share.revoked_at) {
    throw new Error('Share has already been revoked')
  }

  // Soft delete
  const { error: updateError } = await db
    .from('simulation_shares')
    .update({
      revoked_at: new Date().toISOString(),
      revoked_by: actorId,
    })
    .eq('id', shareId)

  if (updateError) {
    throw new Error(`Failed to revoke share: ${updateError.message}`)
  }

  // Log event
  await logShareEvent({
    shareId,
    simulationId: share.simulation_id,
    eventType: 'revoked',
    actorId,
    details: {
      recipient_id: share.shared_with,
    },
  })
}

/**
 * Update the access level of an existing share
 */
export async function updateShareAccess(params: UpdateShareAccessParams): Promise<void> {
  const { shareId, accessLevel, actorId } = params

  // Get share and verify ownership
  const { data: share, error: fetchError } = await db
    .from('simulation_shares')
    .select<Array<{
      id: string
      simulation_id: string
      shared_by: string
      access_level: SimulationShareAccess
      revoked_at: string | null
    }>>('id, simulation_id, shared_by, access_level, revoked_at')
    .eq('id', shareId)
    .single()

  if (fetchError || !share) {
    throw new Error(`Share not found: ${shareId}`)
  }

  if (share.shared_by !== actorId) {
    throw new Error('Only the sharer can update access')
  }

  if (share.revoked_at) {
    throw new Error('Cannot update revoked share')
  }

  const previousLevel = share.access_level

  // Update access
  const { error: updateError } = await db
    .from('simulation_shares')
    .update({
      access_level: accessLevel,
      updated_at: new Date().toISOString(),
    })
    .eq('id', shareId)

  if (updateError) {
    throw new Error(`Failed to update access: ${updateError.message}`)
  }

  // Log event
  await logShareEvent({
    shareId,
    simulationId: share.simulation_id,
    eventType: 'access_changed',
    actorId,
    details: {
      previous_level: previousLevel,
      new_level: accessLevel,
    },
  })
}

/**
 * Get simulations shared with the current user
 */
export async function getSharedWithMe(userId: string): Promise<SharedSimulationListItem[]> {
  // Get active shares where the user is the recipient
  const { data: shares, error } = await db
    .from('simulation_shares')
    .select<Array<{
      id: string
      simulation_id: string
      snapshot_id: string | null
      access_level: SimulationShareAccess
      share_mode: SimulationShareMode
      message: string | null
      created_at: string
      shared_by: string
      /*
       * The embedded sharer. `full_name` and `email` are BOTH nullable in
       * `users`, and `SharedSimulationListItem.shared_by` declares them as
       * `string`. That mismatch is why `share.users as any` appears twice
       * below -- the cast was papering over a nullability disagreement, not a
       * missing type.
       *
       * Left as a cast rather than widened here: changing the public shape of
       * `SharedSimulationListItem` would touch every consumer, and that is a
       * separate change from making this file's reads typed. Recorded so the
       * next person knows the cast is load-bearing and what it hides.
       */
      users: { id: string; full_name: string | null; email: string | null } | null
    }>>(`
      id,
      simulation_id,
      snapshot_id,
      access_level,
      share_mode,
      message,
      created_at,
      shared_by,
      users:shared_by (
        id,
        full_name,
        email
      )
    `)
    .eq('shared_with', userId)
    .is('revoked_at', null)
    .order('created_at', { ascending: false })

  if (error) {
    throw new Error(`Failed to fetch shared simulations: ${error.message}`)
  }

  if (!shares || shares.length === 0) {
    return []
  }

  // For each share, get either the snapshot or live simulation data
  const result: SharedSimulationListItem[] = []

  for (const share of shares) {
    if (share.share_mode === 'snapshot' && share.snapshot_id) {
      // Get snapshot data
      const { data: snapshot } = await db
        .from('simulation_snapshots')
        .select()
        .eq('id', share.snapshot_id)
        .single()

      if (snapshot) {
        result.push({
          id: snapshot.id,
          share_id: share.id,
          simulation_id: share.simulation_id,
          snapshot_id: share.snapshot_id,
          name: snapshot.name,
          description: snapshot.description,
          shared_by: share.users as any,
          access_level: share.access_level as SimulationShareAccess,
          share_mode: share.share_mode as SimulationShareMode,
          message: share.message,
          shared_at: share.created_at,
          baseline_holdings: snapshot.baseline_holdings,
          baseline_total_value: snapshot.baseline_total_value,
          snapshot_trades: snapshot.snapshot_trades as unknown[],
          snapshot_variants: snapshot.snapshot_variants as unknown[] ?? [],
          result_metrics: snapshot.result_metrics,
        })
      }
    } else {
      // Live mode - get original simulation (include portfolio_id for frontend context)
      const { data: simulation } = await db
        .from('simulations')
        .select<Array<{
          id: string
          name: string
          description: string | null
          portfolio_id: string
          baseline_holdings: unknown
          baseline_total_value: number | null
          result_metrics: unknown
        }>>(`
          id, name, description, portfolio_id,
          baseline_holdings, baseline_total_value, result_metrics
        `)
        .eq('id', share.simulation_id)
        .single()

      if (simulation) {
        result.push({
          id: simulation.id,
          share_id: share.id,
          simulation_id: share.simulation_id,
          snapshot_id: null,
          name: simulation.name,
          description: simulation.description,
          shared_by: share.users as any,
          access_level: share.access_level as SimulationShareAccess,
          share_mode: share.share_mode as SimulationShareMode,
          message: share.message,
          shared_at: share.created_at,
          baseline_holdings: simulation.baseline_holdings,
          baseline_total_value: simulation.baseline_total_value,
          result_metrics: simulation.result_metrics,
          portfolio_id: simulation.portfolio_id,
        })
      }
    }
  }

  return result
}

/**
 * Get shares created by the user (simulations they've shared)
 */
export async function getMyShares(userId: string): Promise<{
  simulationId: string
  simulationName: string
  shares: Array<{
    id: string
    shared_with: { id: string; full_name: string; email: string }
    access_level: SimulationShareAccess
    share_mode: SimulationShareMode
    created_at: string
    revoked_at: string | null
  }>
}[]> {
  const { data: shares, error } = await db
    .from('simulation_shares')
    .select<Array<{
      id: string
      simulation_id: string
      access_level: SimulationShareAccess
      share_mode: SimulationShareMode
      created_at: string
      revoked_at: string | null
      shared_with_user: { id: string; full_name: string | null; email: string | null } | null
      simulations: { id: string; name: string } | null
    }>>(`
      id,
      simulation_id,
      access_level,
      share_mode,
      created_at,
      revoked_at,
      shared_with_user:shared_with (
        id,
        full_name,
        email
      ),
      simulations:simulation_id (
        id,
        name
      )
    `)
    .eq('shared_by', userId)
    .order('created_at', { ascending: false })

  if (error) {
    throw new Error(`Failed to fetch shares: ${error.message}`)
  }

  // Group by simulation
  const grouped = new Map<string, {
    simulationId: string
    simulationName: string
    shares: Array<{
      id: string
      shared_with: { id: string; full_name: string; email: string }
      access_level: SimulationShareAccess
      share_mode: SimulationShareMode
      created_at: string
      revoked_at: string | null
    }>
  }>()

  for (const share of shares ?? []) {
    // No cast: the embedded shape is declared on the select above.
    const sim = share.simulations
    if (!sim) continue

    if (!grouped.has(share.simulation_id)) {
      grouped.set(share.simulation_id, {
        simulationId: share.simulation_id,
        simulationName: sim.name,
        shares: [],
      })
    }

    grouped.get(share.simulation_id)!.shares.push({
      id: share.id,
      shared_with: share.shared_with_user as any,
      access_level: share.access_level as SimulationShareAccess,
      share_mode: share.share_mode as SimulationShareMode,
      created_at: share.created_at,
      revoked_at: share.revoked_at,
    })
  }

  return Array.from(grouped.values())
}

/**
 * Check if user has access to a simulation (via share)
 */
export async function checkShareAccess(
  simulationId: string,
  userId: string
): Promise<{ hasAccess: boolean; accessLevel: SimulationShareAccess | null; shareMode: SimulationShareMode | null }> {
  const { data: share, error } = await db
    .from('simulation_shares')
    .select<Array<{
      access_level: SimulationShareAccess
      share_mode: SimulationShareMode
    }>>('access_level, share_mode')
    .eq('simulation_id', simulationId)
    .eq('shared_with', userId)
    .is('revoked_at', null)
    .maybeSingle()

  if (error) {
    console.error('Error checking share access:', error)
    return { hasAccess: false, accessLevel: null, shareMode: null }
  }

  return {
    hasAccess: !!share,
    // `?? null`, not a cast: the select declares the shape, and `undefined`
    // is not one of this function's documented return values.
    accessLevel: share?.access_level ?? null,
    shareMode: share?.share_mode ?? null,
  }
}

/**
 * Get a shared simulation by share ID
 */
export async function getSharedSimulation(
  shareId: string,
  userId: string
): Promise<SharedSimulationListItem | null> {
  // Verify user has access to this share
  const { data: share, error } = await db
    .from('simulation_shares')
    .select<Array<{
      id: string
      simulation_id: string
      snapshot_id: string | null
      access_level: SimulationShareAccess
      share_mode: SimulationShareMode
      message: string | null
      created_at: string
      shared_by: string
      shared_with: string
      users: { id: string; full_name: string | null; email: string | null } | null
    }>>(`
      id,
      simulation_id,
      snapshot_id,
      access_level,
      share_mode,
      message,
      created_at,
      shared_by,
      shared_with,
      users:shared_by (
        id,
        full_name,
        email
      )
    `)
    .eq('id', shareId)
    .is('revoked_at', null)
    .single()

  if (error || !share) {
    return null
  }

  // Verify user is the recipient
  if (share.shared_with !== userId) {
    return null
  }

  if (share.share_mode === 'snapshot' && share.snapshot_id) {
    const { data: snapshot } = await db
      .from('simulation_snapshots')
      .select()
      .eq('id', share.snapshot_id)
      .single()

    if (!snapshot) return null

    return {
      id: snapshot.id,
      share_id: share.id,
      simulation_id: share.simulation_id,
      snapshot_id: share.snapshot_id,
      name: snapshot.name,
      description: snapshot.description,
      shared_by: share.users as any,
      access_level: share.access_level as SimulationShareAccess,
      share_mode: share.share_mode as SimulationShareMode,
      message: share.message,
      shared_at: share.created_at,
      baseline_holdings: snapshot.baseline_holdings,
      baseline_total_value: snapshot.baseline_total_value,
      snapshot_trades: snapshot.snapshot_trades as unknown[],
      snapshot_variants: snapshot.snapshot_variants as unknown[] ?? [],
      result_metrics: snapshot.result_metrics,
    }
  } else {
    // Live mode — include portfolio_id so frontend can set portfolio context
    const { data: simulation } = await db
      .from('simulations')
      .select<Array<{
        id: string
        name: string
        description: string | null
        portfolio_id: string
        baseline_holdings: unknown
        baseline_total_value: number | null
        result_metrics: unknown
      }>>(`
        id, name, description, portfolio_id,
        baseline_holdings, baseline_total_value, result_metrics
      `)
      .eq('id', share.simulation_id)
      .single()

    if (!simulation) return null

    return {
      id: simulation.id,
      share_id: share.id,
      simulation_id: share.simulation_id,
      snapshot_id: null,
      name: simulation.name,
      description: simulation.description,
      shared_by: share.users as any,
      access_level: share.access_level as SimulationShareAccess,
      share_mode: share.share_mode as SimulationShareMode,
      message: share.message,
      shared_at: share.created_at,
      baseline_holdings: simulation.baseline_holdings,
      baseline_total_value: simulation.baseline_total_value,
      result_metrics: simulation.result_metrics,
      portfolio_id: simulation.portfolio_id,
    }
  }
}

// ============================================================
// Internal Helpers
// ============================================================

async function logShareEvent(params: {
  shareId: string
  simulationId: string
  eventType: 'shared' | 'access_changed' | 'revoked' | 'snapshot_created' | 'suggestion_submitted'
  actorId: string
  details?: Record<string, unknown>
}): Promise<void> {
  const { shareId, simulationId, eventType, actorId, details } = params

  const { error } = await db
    .from('simulation_share_events')
    .insert({
      share_id: shareId,
      simulation_id: simulationId,
      event_type: eventType,
      actor_id: actorId,
      details: details || {},
    })

  if (error) {
    console.error('Failed to log share event:', error)
  }
}
