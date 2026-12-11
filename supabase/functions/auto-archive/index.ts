/**
 * Auto-Archive Edge Function — NOT DEPLOYABLE AS WRITTEN
 *
 * ┌──────────────────────────────────────────────────────────────────────────┐
 * │ DISPOSITION, 2026-12-11: preserved, explicitly nondeployable.            │
 * │ Founder's decision is not to deploy automatic archiving.                 │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * There is NO deployed build of this function. It has never run against
 * production. Nothing below is an incident; it is a description of what would
 * happen if someone deployed it.
 *
 * ── Why it must not be deployed: it archives without an audit record ───────
 *
 * Measured against production on 2026-12-11.
 *
 * The `trade_queue_items` UPDATE at `archiveTradeIdeas` is CHECKED and throws
 * on failure. The `audit_events` inserts that follow it are UNCHECKED, and
 * both of them would fail on every row:
 *
 *   • `org_id` is `uuid` in production. This function sends the string
 *     `'default-org'`, which raises `22P02 invalid input syntax for type uuid`.
 *   • `checksum` is `text NOT NULL` with NO default -- "SHA-256 hash of core
 *     fields for tamper detection", per the column comment in
 *     `20260201100000_create_audit_events.sql`. This function never supplies
 *     it, which raises `23502`.
 *
 * So the archive would succeed, every audit row would fail, the errors would
 * be discarded, and the function would return success. An automated sweep that
 * silently moves live rows out of view with no record of having done it is the
 * one thing this must not be.
 *
 * Exactly this defect was already fixed once elsewhere:
 * `20260418000000_fix_morph_session_audit.sql` repaired an RPC that "omitted
 * org_id + checksum". That migration is the canonical pattern for anyone who
 * later decides this function should live.
 *
 * ── Second reason: one of its three targets does not exist ─────────────────
 *
 * `archiveTradePlans` reads and writes `trade_plans`. There is no such
 * relation in production: `20260201100003` was never applied, and nothing
 * under `src/` references the table. That half of the function cannot run at
 * all. (Same never-applied batch as `user_capabilities`, removed from
 * `seed-pilot-data` on the same day.)
 *
 * `trade_queue_items` and `audit_events`, by contrast, are real tables with
 * real data -- which is precisely why this is preserved rather than deleted.
 * It is not dead code against a dead schema; it is live-data code that would
 * work badly.
 *
 * ── The nondeployable state is enforced, not asserted ──────────────────────
 *
 * 1. `AUTO_ARCHIVE_ENABLED` must be exactly `'true'`. Unset or anything else
 *    returns 503 and performs no read, no write and no service_role
 *    construction. Fails closed, so deploying this by accident archives
 *    nothing.
 * 2. It is absent from `.github/workflows/deploy-edge-function.yml`'s function
 *    allowlist, so CI cannot deploy it.
 * 3. `scripts/__tests__/auto-archive-nondeployable.test.mjs` asserts both of
 *    the above, and that the gate precedes the privileged client.
 *
 * Removing the env gate is therefore a deliberate act that turns a test red.
 * Before doing it, fix the audit path first -- auditability is the condition,
 * not a nice-to-have.
 *
 * ── What it was meant to do ────────────────────────────────────────────────
 *
 * Archive items in trash longer than the retention period, as a daily cron.
 * POST /auto-archive runs the job; GET /auto-archive/status reports counts.
 * Default retention 30 days, batch size 100.
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { authorizeAutomationRequest } from '../_shared/automation-auth.ts'

// Not a browser endpoint: this is a scheduler-only maintenance sweep that runs
// with the service-role key across every organization. No CORS headers, so no
// page on any origin can read a response; the x-automation-secret gate below is
// the only thing that may reach the service_role client.

// ============================================================================
// Types
// ============================================================================

interface ArchiveResult {
  tradeIdeasArchived: number
  tradePlansArchived: number
  errors: string[]
  processedAt: string
}

interface TrashStatus {
  tradeIdeasInTrash: number
  tradePlansInTrash: number
  oldestTradeIdea: string | null
  oldestTradePlan: string | null
}

// ============================================================================
// Configuration
// ============================================================================

const DEFAULT_RETENTION_DAYS = 30
const DEFAULT_BATCH_SIZE = 100

// System actor for audit events
const SYSTEM_ACTOR = {
  id: '00000000-0000-0000-0000-000000000001',
  type: 'system',
  role: 'system',
}

// ============================================================================
// Main Handler
// ============================================================================

serve(async (req: Request) => {
  /*
   * Fail closed, BEFORE authorization and before any privileged client.
   *
   * This runs first deliberately. A disabled function should not evaluate a
   * secret or build a service_role client at all, and ordering it ahead of the
   * auth gate cannot weaken anything: the only thing a caller learns is that
   * the function is off.
   *
   * See the header for why. In short: the archive UPDATE is checked and the
   * `audit_events` inserts are not, and both of those inserts fail on every
   * row against the production schema -- so enabling this archives live rows
   * with no record of it.
   */
  if (Deno.env.get('AUTO_ARCHIVE_ENABLED') !== 'true') {
    console.warn('[auto-archive] Refused: AUTO_ARCHIVE_ENABLED is not "true". Nothing was read or written.')
    return new Response(
      JSON.stringify({
        error: 'auto-archive is disabled',
        reason:
          'This function is preserved but not deployable. Its audit writes fail against the production schema (org_id is uuid, checksum is NOT NULL with no default), so it would archive live rows without recording that it did. Fix the audit path before enabling it.',
      }),
      { status: 503, headers: { 'Content-Type': 'application/json' } },
    )
  }

  // Authorize before any service_role client or privileged read/write exists.
  // The run is a global retention sweep; the body only tunes retention/batch and
  // can never name an org, so a rejected caller causes no side effects at all.
  const auth = authorizeAutomationRequest(
    req.method,
    req.headers,
    Deno.env.get('AUTOMATION_SECRET'),
  )
  if (!auth.ok) {
    console.warn(`[auto-archive] Rejected: ${auth.reason}`)
    return new Response(
      JSON.stringify({ error: auth.status === 405 ? 'method not allowed' : 'unauthorized' }),
      {
        status: auth.status,
        headers: auth.status === 405
          ? { 'Content-Type': 'application/json', 'Allow': 'POST' }
          : { 'Content-Type': 'application/json' },
      },
    )
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const supabase = createClient(supabaseUrl, supabaseServiceKey)

    let retentionDays = DEFAULT_RETENTION_DAYS
    let batchSize = DEFAULT_BATCH_SIZE
    try {
      const body = await req.json()
      retentionDays = body.retention_days ?? DEFAULT_RETENTION_DAYS
      batchSize = body.batch_size ?? DEFAULT_BATCH_SIZE
    } catch {
      // Use defaults if body parsing fails.
    }

    const result = await runAutoArchive(supabase, retentionDays, batchSize)
    return new Response(JSON.stringify(result), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error) {
    console.error('Auto-archive error:', error)
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : 'Unknown error',
        processedAt: new Date().toISOString(),
      }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    )
  }
})

// ============================================================================
// Auto-Archive Logic
// ============================================================================

async function runAutoArchive(
  supabase: ReturnType<typeof createClient>,
  retentionDays: number,
  batchSize: number
): Promise<ArchiveResult> {
  const result: ArchiveResult = {
    tradeIdeasArchived: 0,
    tradePlansArchived: 0,
    errors: [],
    processedAt: new Date().toISOString(),
  }

  const cutoffDate = new Date()
  cutoffDate.setDate(cutoffDate.getDate() - retentionDays)
  const cutoffIso = cutoffDate.toISOString()

  const batchId = crypto.randomUUID()

  // Archive trade ideas
  try {
    const tradeIdeaCount = await archiveTradeIdeas(
      supabase,
      cutoffIso,
      batchSize,
      batchId,
      retentionDays
    )
    result.tradeIdeasArchived = tradeIdeaCount
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    result.errors.push(`Trade ideas: ${message}`)
    console.error('Failed to archive trade ideas:', error)
  }

  // Archive trade plans
  try {
    const tradePlanCount = await archiveTradePlans(
      supabase,
      cutoffIso,
      batchSize,
      batchId,
      retentionDays
    )
    result.tradePlansArchived = tradePlanCount
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    result.errors.push(`Trade plans: ${message}`)
    console.error('Failed to archive trade plans:', error)
  }

  console.log(
    `[AutoArchive] Completed: ${result.tradeIdeasArchived} ideas, ${result.tradePlansArchived} plans archived`
  )

  return result
}

async function archiveTradeIdeas(
  supabase: ReturnType<typeof createClient>,
  cutoffIso: string,
  batchSize: number,
  batchId: string,
  retentionDays: number
): Promise<number> {
  // Find trade ideas to archive
  const { data: items, error: findError } = await supabase
    .from('trade_queue_items')
    .select('id, stage, outcome, action, asset_id, portfolio_id, deleted_at')
    .eq('visibility_tier', 'trash')
    .not('deleted_at', 'is', null)
    .lt('deleted_at', cutoffIso)
    .limit(batchSize)

  if (findError) {
    throw new Error(`Failed to find trade ideas: ${findError.message}`)
  }

  if (!items || items.length === 0) {
    return 0
  }

  const now = new Date().toISOString()

  // Update to archive
  const { error: updateError } = await supabase
    .from('trade_queue_items')
    .update({
      visibility_tier: 'archive',
      archived_at: now,
      updated_at: now,
    })
    .in(
      'id',
      items.map((t) => t.id)
    )

  if (updateError) {
    throw new Error(`Failed to update trade ideas: ${updateError.message}`)
  }

  // Emit audit events
  for (const item of items) {
    await supabase.from('audit_events').insert({
      occurred_at: now,
      actor_id: SYSTEM_ACTOR.id,
      actor_type: SYSTEM_ACTOR.type,
      actor_role: SYSTEM_ACTOR.role,
      entity_type: 'trade_idea',
      entity_id: item.id,
      entity_display_name: `${item.action.toUpperCase()} trade`,
      action_type: 'auto_archive',
      action_category: 'system',
      from_state: {
        stage: item.stage,
        outcome: item.outcome,
        visibility_tier: 'trash',
      },
      to_state: {
        stage: item.stage,
        outcome: item.outcome,
        visibility_tier: 'archive',
      },
      changed_fields: ['visibility_tier', 'archived_at'],
      metadata: {
        batch_id: batchId,
        reason: `Auto-archived after ${retentionDays} days in trash`,
        deleted_at: item.deleted_at,
        portfolio_id: item.portfolio_id,
      },
      org_id: 'default-org',
    })
  }

  return items.length
}

async function archiveTradePlans(
  supabase: ReturnType<typeof createClient>,
  cutoffIso: string,
  batchSize: number,
  batchId: string,
  retentionDays: number
): Promise<number> {
  // Find trade plans to archive
  const { data: items, error: findError } = await supabase
    .from('trade_plans')
    .select('id, name, status, portfolio_id, deleted_at')
    .eq('visibility_tier', 'trash')
    .not('deleted_at', 'is', null)
    .lt('deleted_at', cutoffIso)
    .limit(batchSize)

  if (findError) {
    throw new Error(`Failed to find trade plans: ${findError.message}`)
  }

  if (!items || items.length === 0) {
    return 0
  }

  const now = new Date().toISOString()

  // Update to archive
  const { error: updateError } = await supabase
    .from('trade_plans')
    .update({
      visibility_tier: 'archive',
      archived_at: now,
      updated_at: now,
    })
    .in(
      'id',
      items.map((p) => p.id)
    )

  if (updateError) {
    throw new Error(`Failed to update trade plans: ${updateError.message}`)
  }

  // Emit audit events
  for (const item of items) {
    await supabase.from('audit_events').insert({
      occurred_at: now,
      actor_id: SYSTEM_ACTOR.id,
      actor_type: SYSTEM_ACTOR.type,
      actor_role: SYSTEM_ACTOR.role,
      entity_type: 'trade_plan',
      entity_id: item.id,
      entity_display_name: item.name,
      action_type: 'auto_archive',
      action_category: 'system',
      from_state: {
        status: item.status,
        visibility_tier: 'trash',
      },
      to_state: {
        status: item.status,
        visibility_tier: 'archive',
      },
      changed_fields: ['visibility_tier', 'archived_at'],
      metadata: {
        batch_id: batchId,
        reason: `Auto-archived after ${retentionDays} days in trash`,
        deleted_at: item.deleted_at,
        portfolio_id: item.portfolio_id,
      },
      org_id: 'default-org',
    })
  }

  return items.length
}

// ============================================================================
// Status Helper
// ============================================================================

async function getTrashStatus(
  supabase: ReturnType<typeof createClient>
): Promise<TrashStatus> {
  // Get trade ideas in trash
  const { data: tradeIdeas, error: ideaError } = await supabase
    .from('trade_queue_items')
    .select('id, deleted_at')
    .eq('visibility_tier', 'trash')
    .order('deleted_at', { ascending: true })
    .limit(1000)

  if (ideaError) {
    throw new Error(`Failed to get trade ideas: ${ideaError.message}`)
  }

  // Get trade plans in trash
  const { data: tradePlans, error: planError } = await supabase
    .from('trade_plans')
    .select('id, deleted_at')
    .eq('visibility_tier', 'trash')
    .order('deleted_at', { ascending: true })
    .limit(1000)

  if (planError) {
    throw new Error(`Failed to get trade plans: ${planError.message}`)
  }

  return {
    tradeIdeasInTrash: tradeIdeas?.length || 0,
    tradePlansInTrash: tradePlans?.length || 0,
    oldestTradeIdea: tradeIdeas?.[0]?.deleted_at || null,
    oldestTradePlan: tradePlans?.[0]?.deleted_at || null,
  }
}
