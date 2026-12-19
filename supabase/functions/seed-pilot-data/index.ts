/**
 * seed-pilot-data — Creates demo users and sample content for pilot clients.
 *
 * Called after ClientOnboardingWizard completes. Creates two demo users
 * (Emily Thompson as PM, David Mitchell as Analyst) with realistic trade
 * workflow content so the pilot user sees a populated platform.
 *
 * Endpoints:
 * - POST /seed-pilot-data          — Seed demo users + sample content
 * - DELETE /seed-pilot-data        — Remove all demo data for an org
 *
 * Input (POST): { organization_id, portfolio_id }
 * Input (DELETE): { organization_id }
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requirePublishableKey } from '../_shared/publishable-key.ts'
import { typedClient } from '../_shared/supabase-typed.ts'
import { authorizeSeedRequest } from './authorize.ts'
import {
  MIN_SEAT_PASSWORD_LENGTH,
  authorizeDemoResearchSeeding,
  expectedDemoOrganizationName,
  isSeatPasswordAcceptable,
} from './demo-org.ts'
import { deleteResearchRows, seedResearch } from './seed-research.ts'

/**
 * An auth user, as the three `listUsers()` callbacks in this file read one.
 *
 * `deno check` reports five `TS7006: Parameter 'u' implicitly has an 'any'
 * type` on those callbacks. The import is `@supabase/supabase-js@2` with no
 * patch pin, so the element type of `data.users` stopped being inferable when
 * the resolved release changed -- no code here moved. The aggregate total did
 * not rise (5 against a baseline of 30), which is why only the per-file
 * baseline catches it.
 *
 * Narrow on purpose: these are the only three fields the callbacks touch, so
 * the annotation cannot silently widen into an `any` again if the upstream
 * type moves. `app_metadata` is a bag of unknowns rather than a typed shape --
 * it is whatever was written at sign-up, and `is_demo_user` is read as a
 * truthy flag, not asserted to be a boolean.
 */
type AuthUserRef = {
  id: string
  email?: string | null
  app_metadata?: Record<string, unknown> | null
}

// ============================================================================
// The columns these tables actually have, so the writes are checked
// ============================================================================
//
// `createClient(url, key)` with no schema generic resolves the row type for
// every table to `never`, so every payload below was checked against `never`
// -- which checks nothing -- and every property read off a result was a
// diagnostic. All 30 of this file's entries in
// `docs/audit/edge-diagnostics-baseline.json` are that one cause.
//
// Transcribed from `information_schema.columns` on production 2026-12-11. A
// column is optional here when the database gives it a default or allows
// NULL; the ones that are neither are required, so an insert that omits one
// now fails to compile rather than failing at runtime.
//
// Enum columns are typed `string` rather than re-declared. Duplicating
// `trade_stage`'s vocabulary in a second place is how three competing stage
// vocabularies happened, and this contract's job is the column NAME and its
// nullability.
//
// DELIBERATELY ABSENT from `AcceptedTradeRow`: `price_basis`, `price_as_of`
// and `price_gated`. `20261211170000_accepted_trade_price_provenance.sql`
// adds them and it is NOT APPLIED, so a seeder that sent them would fail with
// PGRST204. When that migration runs, add them here.

interface OrganizationRow {
  id?: string
  name: string
  slug: string
  description?: string | null
  logo_url?: string | null
  settings?: unknown
  created_at?: string
  updated_at?: string
  onboarding_policy?: string
}

interface UserRow {
  id: string
  email?: string | null
  created_at?: string
  updated_at?: string
  first_name?: string | null
  last_name?: string | null
  coverage_admin?: boolean | null
  is_active?: boolean | null
  user_type?: string | null
  full_name?: string | null
  current_organization_id?: string | null
  timezone?: string | null
  is_pilot_user?: boolean
  pilot_progress?: unknown
}

interface OrganizationMembershipRow {
  id?: string
  organization_id: string
  user_id: string
  role_id?: string | null
  is_org_admin?: boolean | null
  title?: string | null
  status?: string | null
  joined_at?: string | null
  created_at?: string
  updated_at?: string
  suspended_at?: string | null
  suspended_by?: string | null
  suspension_reason?: string | null
  expires_at?: string | null
  role?: string
}

interface PortfolioTeamRow {
  id?: string
  portfolio_id: string
  user_id: string
  role: string
  created_at?: string
  focus?: string | null
  source_team_node_id?: string | null
}

/*
 * Transcribed from the live schema, MEASURED on both projects 2026-12-12 via
 * information_schema.columns, identical on each:
 *
 *   id, accepted_trade_id, user_id, content, comment_type, metadata, created_at
 *
 * The seeder does not insert into this table; the interface exists because the
 * TEARDOWN deletes from it, and the teardown named a `created_by` column that
 * has never existed on either project. There was no declaration here for that
 * name to disagree with, so nothing caught it. With the row shape declared,
 * the purge-pair check in
 * src/lib/security/__tests__/seed-pilot-data-column-agreement.test.ts has
 * something to verify against.
 */
interface AcceptedTradeCommentRow {
  id?: string
  accepted_trade_id: string
  user_id: string
  content: string
  comment_type?: string | null
  metadata?: Record<string, unknown> | null
  created_at?: string
}

interface AssetRow {
  id?: string
  symbol: string
  company_name: string
  sector?: string | null
  priority?: string | null
  process_stage?: string | null
  created_at?: string
  updated_at?: string
  created_by?: string | null
  thesis?: string | null
  where_different?: string | null
  risks_to_thesis?: string | null
  workflow_id?: string | null
  completeness?: number | null
  industry?: string | null
  country?: string | null
  exchange?: string | null
  market_cap?: number | null
  quick_note?: string | null
  quick_note_updated_at?: string | null
  thesis_references?: unknown
  current_price?: number | null
  asset_type?: string | null
  currency?: string | null
  isin?: string | null
  figi?: string | null
  mic?: string | null
  identity_source?: string | null
  lifecycle_status?: string | null
  current_symbol?: string | null
  lifecycle_checked_at?: string | null
  lifecycle_note?: string | null
  security_id?: string | null
  listing_effective_from?: string | null
}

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
  stage: string
  outcome?: string | null
  outcome_at?: string | null
  outcome_by?: string | null
  outcome_note?: string | null
  visibility_tier?: string | null
  thesis_text?: string | null
  organization_id?: string | null
  assigned_to?: string | null
  conviction?: string | null
  time_horizon?: string | null
  stage_changed_at?: string | null
  context_tags?: unknown
  origin_type?: string | null
  origin_route?: string | null
  origin_metadata?: unknown
  collaborators?: unknown
  research_depth?: number | null
  catalyst_clarity?: number | null
  deleted_at?: string | null
  deleted_by?: string | null
  expires_at?: string | null
  revisit_at?: string | null
  alert_at?: string | null
  archived_at?: string | null
  approved_by?: string | null
  approved_at?: string | null
  executed_at?: string | null
  pair_trade_id?: string | null
  pair_leg_type?: string | null
  pair_id?: string | null
  sharing_visibility?: string | null
  previous_state?: unknown
  stop_loss?: number | null
  take_profit?: number | null
  decision_outcome?: string | null
  decision_reason?: string | null
  decided_by?: string | null
  decided_at?: string | null
  deferred_until?: string | null
  origin_entity_type?: string | null
  origin_entity_id?: string | null
  stage_migrated_from?: string | null
}

interface TradeLabRow {
  id?: string
  portfolio_id: string
  name?: string
  description?: string | null
  settings?: unknown
  legacy_simulation_id?: string | null
  created_at?: string
  updated_at?: string
  created_by?: string | null
}

interface LabVariantRow {
  id?: string
  lab_id: string
  view_id?: string | null
  trade_queue_item_id?: string | null
  asset_id: string
  portfolio_id: string
  action: string
  sizing_input: string
  sizing_spec?: unknown
  computed?: unknown
  direction_conflict?: unknown
  below_lot_warning?: boolean
  current_position?: unknown
  active_weight_config?: unknown
  notes?: string | null
  sort_order?: number
  touched_in_lab_at?: string | null
  created_at?: string
  updated_at?: string
  created_by?: string | null
  visibility_tier?: string
  deleted_at?: string | null
  proposal_id?: string | null
  decision_request_id?: string | null
}

/*
 * Transcribed from the live schema, MEASURED on staging 2026-12-12. Only the
 * columns this seeder sets or the teardown purges by are declared; the table
 * has more.
 *
 * `simulation_trades.simulation_id` is NOT NULL and references
 * simulations(id), so a simulation trade cannot exist without one of these.
 */
interface SimulationRow {
  id?: string
  portfolio_id: string
  name: string
  status?: string
  baseline_total_value?: number | null
  created_by?: string | null
}

interface SimulationTradeRow {
  id?: string
  simulation_id: string
  trade_queue_item_id?: string | null
  asset_id: string
  action?: string
  shares?: number | null
  weight?: number | null
  price?: number | null
  sort_order?: number | null
  created_at?: string
  updated_at?: string
  view_id?: string | null
  lab_id?: string | null
  notes?: string | null
  tags?: readonly string[] | null
  last_autosave_at?: string | null
  autosave_version?: number
  created_by?: string | null
  updated_by?: string | null
  visibility_tier?: string
  deleted_at?: string | null
}

interface DecisionRequestRow {
  id?: string
  trade_queue_item_id: string
  requested_by: string
  portfolio_id: string
  urgency?: string
  context_note?: string | null
  status?: string
  reviewed_by?: string | null
  reviewed_at?: string | null
  created_at?: string
  updated_at?: string
  decision_note?: string | null
  deferred_until?: string | null
  sizing_weight?: number | null
  sizing_shares?: number | null
  sizing_mode?: string | null
  proposal_id?: string | null
  submission_snapshot?: unknown
  requested_action?: string | null
  deferred_trigger?: unknown
  accepted_trade_id?: string | null
  proposal_version_id?: string | null
}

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

interface PilotTables {
  organizations: OrganizationRow
  users: UserRow
  organization_memberships: OrganizationMembershipRow
  portfolio_team: PortfolioTeamRow
  accepted_trade_comments: AcceptedTradeCommentRow
  assets: AssetRow
  trade_queue_items: TradeQueueItemRow
  trade_labs: TradeLabRow
  lab_variants: LabVariantRow
  simulations: SimulationRow
  simulation_trades: SimulationTradeRow
  decision_requests: DecisionRequestRow
  accepted_trades: AcceptedTradeRow
}

// ============================================================================
// CORS
// ============================================================================

const corsHeaders = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') || 'https://tesseract.app',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// ============================================================================
// Demo User Definitions
// ============================================================================

const DEMO_PM = {
  name: 'Emily Thompson',
  email_prefix: 'demo-pm',
  role: 'pm' as const,
}

const DEMO_ANALYST = {
  name: 'David Mitchell',
  email_prefix: 'demo-analyst',
  role: 'analyst' as const,
}

/**
 * A third seat, for the investment-leadership walkthrough.
 *
 * Created ONLY when research seeding is requested for an allowlisted
 * demo organization. Real pilot onboarding still gets exactly the two
 * users it got before, because adding a third would change what every
 * genuine pilot client sees.
 *
 * `organization_memberships.role` is free text and the existing seeder
 * already writes 'pm' and 'analyst' into it, so 'cio' needs no new role
 * architecture and widens no permission.
 */
const DEMO_CIO = {
  name: 'Margaret Chen',
  email_prefix: 'demo-cio',
  role: 'cio' as const,
}

// ============================================================================
// Sample Content — Trade ideas seeded per portfolio template
// ============================================================================

// We pick from well-known tickers that appear in all templates.
// The seed function resolves these against the assets table at runtime.
const SAMPLE_TRADE_IDEAS = [
  // PM ideas (Emily) — mix of stages
  {
    authorRole: 'pm' as const,
    symbol: 'NVDA',
    action: 'add',
    stage: 'idea',
    rationale: 'AI infrastructure spend continues to accelerate. Data center revenue beat estimates by 18% last quarter. Adding to existing position ahead of next earnings cycle.',
    urgency: 'medium',
  },
  {
    authorRole: 'pm' as const,
    symbol: 'AAPL',
    action: 'trim',
    stage: 'discussing',
    rationale: 'iPhone cycle peaking and services growth decelerating. Valuation stretched at 32x forward — trimming to fund higher-conviction names.',
    urgency: 'low',
  },
  {
    authorRole: 'pm' as const,
    symbol: 'MSFT',
    action: 'add',
    stage: 'deep_research',
    rationale: 'Azure growth re-accelerating with AI workloads. Copilot monetization starting to show in enterprise segment. Increasing weight to reflect durable cloud tailwind.',
    urgency: 'medium',
  },
  // Analyst ideas (David) — proposals flowing up to PM
  {
    authorRole: 'analyst' as const,
    symbol: 'AMZN',
    action: 'buy',
    stage: 'idea',
    rationale: 'AWS margin expansion story underappreciated. Retail profitability inflecting. Sum-of-parts analysis suggests 20% upside from current levels.',
    urgency: 'medium',
  },
  {
    authorRole: 'analyst' as const,
    symbol: 'META',
    action: 'add',
    stage: 'discussing',
    rationale: 'Reels monetization gap closing faster than consensus expects. Cost discipline holding. Engagement metrics across family of apps at all-time highs.',
    urgency: 'low',
  },
]

// Simulation variant (PM sizes a trade in the lab)
const SAMPLE_VARIANT = {
  authorRole: 'pm' as const,
  symbol: 'NVDA',
  action: 'add' as const,
  sizing_input: '+0.5',
  /* The share count this variant resolves to, carried onto its
   * simulation_trades row. Synthetic and a round lot, like
   * SAMPLE_ACCEPTED_TRADE.resolved_delta_shares. */
  resolved_shares: 800,
}

// Decision request (analyst asks PM to review)
const SAMPLE_DECISION_REQUEST = {
  // References the AMZN trade idea (index 3 in SAMPLE_TRADE_IDEAS)
  tradeIdeaIndex: 3,
  urgency: 'medium',
  context_note: 'AWS re-acceleration thesis is well-supported by channel checks. Recommend initiating at 2% weight.',
}

// Accepted trade (PM committed one)
const SAMPLE_ACCEPTED_TRADE = {
  symbol: 'MSFT',
  action: 'add',
  sizing_input: '+0.5',
  /* The resolved share count the promotion commits. See the F-003b comment
   * at the insert: the trigger refuses a simulation-sourced trade that
   * carries neither resolved shares nor a price, and shares is the honest
   * one to supply because it asserts nothing about a market. Synthetic, and
   * a round lot so it reads as illustrative. */
  resolved_delta_shares: 1200,
  acceptance_note: 'Adding 50bps on Azure re-acceleration thesis. Will revisit after Q2 earnings.',
  /* 'trade_lab' is NOT an accepted value. Measured 2026-11-29:
   *   accepted_trades_source_check
   *     CHECK (source = ANY (ARRAY['inbox','simulation','adhoc']))
   * 'simulation' is the right one: this trade is committed out of the Trade
   * Lab, which is the simulation surface. accepted_trades.source is the
   * canonical per-trade provenance field, so it has to be a value the Trade
   * Book can actually read back. */
  source: 'simulation',
}

// ============================================================================
// Main Handler
// ============================================================================

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!

  // ── Authorization gate ──────────────────────────────────────────────────
  // Runs BEFORE any service_role client is constructed, so a denied request has
  // zero database or Auth side effects. The caller is identified from a VERIFIED
  // JWT (auth.getUser on a request-scoped client that forwards their header —
  // not the mere presence of an Authorization header), and platform-admin status
  // is derived from trusted server data (is_platform_admin() → platform_admins),
  // never from caller-controlled JWT claims.
  let body: Record<string, unknown> = {}
  try {
    body = await req.json()
  } catch {
    body = {}
  }

  const authHeader = req.headers.get('Authorization') ?? ''
  const userClient = createClient(supabaseUrl, requirePublishableKey((n) => Deno.env.get(n)), {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data: { user } } = await userClient.auth.getUser()
  let isPlatformAdmin = false
  if (user) {
    const { data: adminFlag } = await userClient.rpc('is_platform_admin')
    isPlatformAdmin = adminFlag === true
  }

  const decision = authorizeSeedRequest({
    method: req.method,
    hasVerifiedUser: !!user,
    isPlatformAdmin,
    organizationId: (body as { organization_id?: unknown }).organization_id,
  })
  if (!decision.ok) {
    return new Response(JSON.stringify({ error: decision.reason }), {
      status: decision.status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  // Authorized platform admin only past this point — now build the service_role client.
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  try {
    if (req.method === 'POST') {
      return await handleSeed(body, admin)
    } else if (req.method === 'DELETE') {
      return await handleCleanup(body, admin)
    }

    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    console.error('seed-pilot-data error:', message)
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})

// ============================================================================
// Seed Handler
// ============================================================================

/*
 * `SupabaseClient`, not `ReturnType<typeof createClient>`.
 *
 * `createClient` is generic, so `ReturnType<typeof createClient>`
 * instantiates it with its DEFAULT type arguments. In supabase-js 2.120 the
 * defaults no longer match what an actual `createClient(url, key, opts)` call
 * infers, so passing the real client to a parameter typed that way is a
 * TS2345 -- a type error about nothing, caused by naming the signature's
 * defaults instead of the client.
 */
async function handleSeed(body: Record<string, unknown>, rawAdmin: SupabaseClient) {
  /*
   * `admin` is the TYPED view of the same client, so every `.from(...)` below
   * is checked against the row shapes declared at the top of this file. The
   * raw client stays reachable as `rawAdmin` for the two things the contract
   * deliberately does not cover: `auth.admin.*`, which is not a table, and a
   * `.from(table)` where the table name is a runtime string -- a typed client
   * refusing that is correct, not a limitation.
   */
  const admin = typedClient<PilotTables>(rawAdmin)
  const { organization_id, portfolio_id, include_research } = body as {
    organization_id?: string
    portfolio_id?: string
    include_research?: boolean
  }

  if (!organization_id || !portfolio_id) {
    return new Response(JSON.stringify({ error: 'organization_id and portfolio_id required' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  // ── Demo-organization gate, BEFORE anything is created ──────────────
  // Only reached when the caller asks for research content. Without the
  // flag the request behaves exactly as it did before this change, which
  // is what keeps real pilot onboarding working.
  //
  // This runs before the first createUser so that a request naming the
  // wrong organization has zero side effects, the same ordering rule the
  // platform-admin gate above follows.
  const wantsResearch = include_research === true
  if (wantsResearch) {
    const gate = authorizeDemoResearchSeeding(organization_id)
    if (!gate.ok) {
      return new Response(JSON.stringify({ error: gate.reason }), {
        status: gate.status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // Second signal, not the authorization. The id already authorized the
    // request; this catches an allowlist entry that has drifted off the
    // organization it was added for, for instance after a rename or a
    // mistyped id that happens to exist.
    const { data: org } = await admin
      .from('organizations')
      // The type parameter is required: nothing can infer a row shape from a
      // `select` string, and without it the result is `{}` and every use of
      // it downstream is a diagnostic.
      .select<Array<{ name: string }>>('name')
      .eq('id', organization_id)
      .maybeSingle()

    if (!org) {
      return new Response(JSON.stringify({ error: 'organization_not_found' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    /*
     * The expected name now comes from the allowlist entry for THIS id, not
     * from a constant shared by every entry -- production's demo org is
     * `Tesseract Demo` and staging's is `Brightwater Capital`. Still a hard
     * refusal on mismatch; still a second signal rather than the
     * authorization, which remains the id.
     */
    const expectedName = expectedDemoOrganizationName(organization_id)
    if (org.name !== expectedName) {
      return new Response(JSON.stringify({
        error: 'allowlisted_organization_name_mismatch',
        detail: `Allowlisted id resolves to "${org.name}", expected "${expectedName}". Refusing to seed.`,
      }), {
        status: 409,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
  }

  // Check if demo users already exist for this org
  const { data: existingMembers } = await admin
    .from('organization_memberships')
    .select<Array<{ user_id: string }>>('user_id')
    .eq('organization_id', organization_id)

  const existingIds = (existingMembers ?? []).map(m => m.user_id)

  // Check if any existing members are demo users
  if (existingIds.length > 0) {
    const { data: existingDemoUsers } = await rawAdmin.auth.admin.listUsers()
    const demoUsersAlready = existingDemoUsers?.users?.filter(
      (u: AuthUserRef) => u.app_metadata?.is_demo_user && existingIds.includes(u.id)
    )
    if (demoUsersAlready && demoUsersAlready.length > 0) {
      return new Response(JSON.stringify({
        error: 'Demo users already exist for this organization',
        demo_user_ids: demoUsersAlready.map((u: AuthUserRef) => u.id),
      }), {
        status: 409,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
  }

  const orgShort = organization_id.slice(0, 8)

  /* ── The demo seats need a password, and it must not be ours ──────────
   *
   * Measured 2026-11-29: createUser was called with no `password` at all.
   * The seats were created, email_confirm true, and then nobody could sign
   * in as any of them -- a passwordless Supabase user has no password to
   * present, and the only recovery paths are email based. These addresses
   * are @demo.tesseract.app, which receives no mail, so there was no route
   * in at all. The demo organization would have been unusable for the one
   * thing it exists for.
   *
   * The password comes from a function secret rather than this source, and
   * rather than being generated here and returned in the response, because
   * either of those would put a working credential for three accounts into
   * a git history or an HTTP response body that gets pasted around. The
   * operator sets the secret, and nothing in this repository, this response
   * or any transcript ever holds the value.
   *
   * FAILS CLOSED. An unset secret aborts BEFORE the first createUser, so a
   * run cannot quietly recreate the unusable passwordless accounts. A short
   * value is refused for the same reason: these are real auth users on the
   * production project, reachable from the public sign-in page. */
  const seatPassword = Deno.env.get('DEMO_SEAT_PASSWORD') ?? ''
  if (!isSeatPasswordAcceptable((n) => Deno.env.get(n))) {
    return new Response(JSON.stringify({
      error: 'demo_seat_password_not_configured',
      /* Reports only whether the secret is absent or too short -- never its
       * length and never any part of its value. A response body travels
       * through logs and gets pasted into tickets. */
      detail: seatPassword.length === 0
        ? 'Set the DEMO_SEAT_PASSWORD function secret before seeding. The demo seats '
          + 'cannot be signed into without it, and this function will not create '
          + 'passwordless accounts.'
        : `DEMO_SEAT_PASSWORD is set but shorter than ${MIN_SEAT_PASSWORD_LENGTH} characters. `
          + 'Set a longer one.',
    }), { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
  }

  /* ── 1. Create demo auth users, RESUMABLY ────────────────────────────
   *
   * Measured 2026-11-29: a run created all three seats and then failed
   * further down, on a CHECK constraint while seeding trade ideas. An Edge
   * Function is not a transaction, so the seats survived the failure, and
   * the next run died immediately -- createUser on an existing address is
   * an error, and the old code threw on it. That left provisioning wedged:
   * it could neither finish nor start again, and the only ways out were to
   * hand-delete production auth users or to edit the function.
   *
   * So a seat is now ensured rather than created. An address that already
   * carries is_demo_user for THIS organization is adopted, and its metadata
   * and password are reset to the values this run intends, so adopting a
   * seat from a half-finished run cannot leave stale claims behind. The
   * recording guard reads exactly those claims, and the whole point of
   * provisioning is that they are right.
   *
   * It refuses to adopt an address that is NOT a demo seat of this
   * organization. That is the case where a collision means something has
   * gone wrong -- a real account, or another tenant's seat -- and taking it
   * over would reset a live user's password. */
  const resolveSeat = async (
    email: string,
    fullName: string,
    demoRole: 'pm' | 'analyst' | 'cio',
  ): Promise<string> => {
    const metadata = {
      user_metadata: {
        full_name: fullName,
        is_demo_user: true,
        demo_org_id: organization_id,
      },
      app_metadata: {
        is_demo_user: true,
        demo_org_id: organization_id,
        demo_role: demoRole,
      },
    }

    const created = await rawAdmin.auth.admin.createUser({
      password: seatPassword,
      email,
      email_confirm: true,
      ...metadata,
    })

    if (!created.error) return created.data.user.id

    // Not a collision: a real failure, and it should still stop the run.
    const { data: listed, error: listErr } = await rawAdmin.auth.admin.listUsers()
    if (listErr) {
      throw new Error(
        `Failed to create ${demoRole} seat (${created.error.message}) and could not `
        + `list users to check for an existing one: ${listErr.message}`,
      )
    }

    const existing = listed?.users?.find(
      (u: AuthUserRef) => u.email?.toLowerCase() === email.toLowerCase(),
    )
    if (!existing) {
      throw new Error(`Failed to create ${demoRole} seat: ${created.error.message}`)
    }

    // Adopt ONLY a demo seat of this organization.
    const isSeatOfThisOrg = existing.app_metadata?.is_demo_user === true
      && existing.app_metadata?.demo_org_id === organization_id
    if (!isSeatOfThisOrg) {
      throw new Error(
        `Refusing to take over ${email}: it exists but is not a demo seat of `
        + `organization ${organization_id}. Resolve the collision by hand.`,
      )
    }

    const updated = await rawAdmin.auth.admin.updateUserById(existing.id, {
      password: seatPassword,
      email_confirm: true,
      ...metadata,
    })
    if (updated.error) {
      throw new Error(
        `Adopted the existing ${demoRole} seat but could not reset it: ${updated.error.message}`,
      )
    }
    return existing.id
  }

  /*
   * ── The seat needs a public.users row, and the trigger does not make one ──
   *
   * `portfolio_team.user_id`, `organization_memberships.user_id` and most of
   * what follows reference public.users. Creating an auth user is supposed to
   * produce that row through the AFTER INSERT trigger
   * `on_auth_user_created` -> `public.handle_new_user()`.
   *
   * MEASURED on staging 2026-12-12, immediately after a run that created all
   * three seats:
   *
   *   auth seats                3
   *   public.users seat rows    0
   *   updated_at > created_at   true on all three, by about 5ms
   *   error raised              none
   *
   * `handle_new_user()` is SECURITY DEFINER with NO pinned search_path and it
   * writes to an UNQUALIFIED `users`. SECURITY DEFINER does not change
   * search_path -- it stays the CALLER's, and the caller is GoTrue -- so
   * `users` resolves to AUTH.users, the statement conflicts with the row just
   * inserted, and `ON CONFLICT (id) DO UPDATE SET email, updated_at = now()`
   * updates auth.users instead. Hence the 5ms bump, the missing profile row,
   * and the silence. The breakage then surfaces much later as a foreign key
   * violation on portfolio_team, which is where this was actually found:
   *
   *   "Failed to add demo seats to the portfolio team: insert or update on
   *    table \"portfolio_team\" violates foreign key constraint
   *    \"portfolio_team_user_id_fkey\""
   *
   * Production's definition is byte-identical (proconfig null on both), so
   * this is not restore drift and the trigger is a latent problem on both
   * projects. Repairing it is a migration and is deliberately NOT done here.
   *
   * What IS done here: this function creates its users through the Admin API,
   * so it owns the invariant and must not assume a trigger ran. The upsert is
   * idempotent, writes the identity columns the product reads, and leaves an
   * existing row's other columns untouched.
   */
  const ensureSeat = async (
    email: string,
    fullName: string,
    demoRole: 'pm' | 'analyst' | 'cio',
  ): Promise<string> => {
    const userId = await resolveSeat(email, fullName, demoRole)

    /**
     * The name goes in the profile row, not just the auth metadata.
     *
     * resolveSeat sets `full_name` in the Admin API's user_metadata, which is
     * where auth keeps it. Nothing in the product reads that. Every surface
     * that renders an author reads public.users.first_name / .last_name --
     * the dashboard's own query is
     * `users?select=id,email,first_name,last_name`.
     *
     * With those null, the UI falls back to the email local part, so a seeded
     * demo attributes all of its research and trade ideas to
     * "demo-pm-456942a9" instead of "Emily Thompson". That is the single most
     * visible flaw in a recorded demo, and it is a data defect rather than a
     * rendering one.
     *
     * First token is the given name, the remainder the family name, so a
     * two-part surname survives.
     */
    const trimmed = fullName.trim()
    const split = trimmed.indexOf(' ')
    const firstName = split === -1 ? trimmed : trimmed.slice(0, split)
    const lastName = split === -1 ? null : trimmed.slice(split + 1).trim() || null

    const { error: profileErr } = await admin
      .from('users')
      .upsert(
        { id: userId, email, first_name: firstName, last_name: lastName },
        { onConflict: 'id' },
      )
    if (profileErr) {
      throw new Error(
        `Created the ${demoRole} seat but could not write its public.users row: `
        + `${profileErr.message}. Everything downstream references that row.`,
      )
    }

    return userId
  }

  const pmId = await ensureSeat(
    `${DEMO_PM.email_prefix}-${orgShort}@demo.tesseract.app`, DEMO_PM.name, 'pm',
  )
  const analystId = await ensureSeat(
    `${DEMO_ANALYST.email_prefix}-${orgShort}@demo.tesseract.app`, DEMO_ANALYST.name, 'analyst',
  )

  // The leadership seat exists only for the allowlisted demo org.
  let cioId: string | null = null
  if (wantsResearch) {
    cioId = await ensureSeat(
      `${DEMO_CIO.email_prefix}-${orgShort}@demo.tesseract.app`, DEMO_CIO.name, 'cio',
    )
  }

  // ── 2. Set current_organization_id on users table ─────────────

  await admin.from('users').update({ current_organization_id: organization_id }).eq('id', pmId)
  await admin.from('users').update({ current_organization_id: organization_id }).eq('id', analystId)
  if (cioId) {
    await admin.from('users').update({ current_organization_id: organization_id }).eq('id', cioId)
  }

  // ── 3. Add to organization_memberships ────────────────────────

  /* upsert, not insert: a resumed run re-adds the same seats, and
   * organization_memberships is UNIQUE (organization_id, user_id). A plain
   * insert made the second run die here. */
  /* role is 'member' for all three seats, NOT 'pm'/'analyst'/'cio'.
   * Measured 2026-11-29:
   *   organization_memberships_role_check
   *     CHECK (role = ANY (ARRAY['admin','member','ops','compliance','coverage_admin']))
   * so 'pm', 'analyst' and 'cio' were ALL rejected and this step could never
   * have succeeded. Organization role is about administrative authority --
   * the whole production fleet uses only 'admin' and 'member' -- while the
   * INVESTMENT role is carried by portfolio_team.role and by the demo_role
   * claim. No seat here is given organization-administrative authority.
   *
   * (Those seat claims identify WHICH demo seat a user is, for the recording
   * guard. They are never read as authorization; authority comes from
   * is_platform_admin() and from org membership, and a test in
   * src/lib/security/__tests__/seed-pilot-data-auth.test.ts enforces that.) */
  const { error: orgMemberErr } = await admin
    .from('organization_memberships')
    .upsert([
      {
        organization_id,
        user_id: pmId,
        role: 'member',
        status: 'active',
        is_org_admin: false,
      },
      {
        organization_id,
        user_id: analystId,
        role: 'member',
        status: 'active',
        is_org_admin: false,
      },
      ...(cioId ? [{
        organization_id,
        user_id: cioId,
        role: 'member',
        status: 'active',
        is_org_admin: false,
      }] : []),
    ], { onConflict: 'organization_id,user_id' })

  if (orgMemberErr) {
    throw new Error(`Failed to add demo seats to the organization: ${orgMemberErr.message}`)
  }

  // ── 4. Add to portfolio_team ──────────────────────────────────

  /* portfolio_team has NO unique constraint on (portfolio_id, user_id)
   * (measured 2026-11-29: only portfolio_team_pkey on id), so a resumed run
   * would add a SECOND row per seat and the team panel would show the same
   * person twice. Clear this portfolio's seat rows first, then insert. Only
   * the three demo seat ids are touched, never a real member's row. */
  const seatIds = [pmId, analystId, ...(cioId ? [cioId] : [])]
  // Checked. Unchecked, a failed clear is invisible and the insert below then
  // creates the duplicate seat rows this clear exists to prevent -- so the
  // protection would silently not happen, which is worse than not having it.
  const { error: seatClearErr } = await admin
    .from('portfolio_team')
    .delete()
    .eq('portfolio_id', portfolio_id)
    .in('user_id', seatIds)
  if (seatClearErr) {
    throw new Error(`Failed to clear existing demo seats: ${seatClearErr.message}`)
  }

  const { error: teamErr } = await admin.from('portfolio_team').insert([
    { portfolio_id, user_id: pmId, role: 'pm' },
    { portfolio_id, user_id: analystId, role: 'analyst' },
    ...(cioId ? [{ portfolio_id, user_id: cioId, role: 'cio' }] : []),
  ])
  if (teamErr) throw new Error(`Failed to add demo seats to the portfolio team: ${teamErr.message}`)

  /*
   * ── Step 5 was a write to a table that does not exist ───────────────────
   *
   * It inserted three rows of 14 boolean capability flags into
   * `user_capabilities`, with NO error check, and discarded the result.
   *
   * `user_capabilities` is not in production. `pg_class` has no such
   * relation; its creating migration
   * `20260201100004_create_user_capabilities.sql` has no row in
   * `supabase_migrations.schema_migrations`, and neither does
   * `20260201200000_create_trade_labs_architecture.sql` which also declares
   * it. Nothing under `src/` reads it -- the only references in the entire
   * tree were this function and those two never-applied migrations.
   *
   * So the insert returned an error on every seeding run since this function
   * was deployed, the error was thrown away, and the demo seats were created
   * without the capabilities this block appeared to grant. The adjacent
   * `portfolio_team` insert immediately above DOES check its error, which is
   * what made the omission visible.
   *
   * Removed rather than repaired. Creating the table would be inventing a
   * permission model that nothing reads, and the flags it carried
   * (`can_approve_trade_plans`, `can_send_to_desk`) describe product rules
   * that are enforced elsewhere -- `trade_queue_items` and `portfolio_team`
   * role -- not here. If a per-user capability table is ever wanted, the two
   * migrations above are still in the repository and state the intended
   * shape.
   */

  // ── 6. Resolve asset IDs from symbols ─────────────────────────

  const allSymbols = [
    ...SAMPLE_TRADE_IDEAS.map(t => t.symbol),
    SAMPLE_VARIANT.symbol,
    SAMPLE_ACCEPTED_TRADE.symbol,
  ]
  const uniqueSymbols = [...new Set(allSymbols)]

  const { data: assets } = await admin
    .from('assets')
    .select<Array<{ id: string; symbol: string }>>('id, symbol')
    .in('symbol', uniqueSymbols)

  // The `[string, string]` annotation is load-bearing: `.map` returning an
  // array literal infers `string[]`, not a tuple, and `new Map` wants tuples.
  const assetMap = new Map<string, string>(
    (assets ?? []).map((a): [string, string] => [a.symbol, a.id]),
  )

  // Skip content seeding for symbols not in the assets table
  const resolvedTradeIdeas = SAMPLE_TRADE_IDEAS.filter(t => assetMap.has(t.symbol))

  // ── 7. Seed trade ideas (trade_queue_items) ───────────────────

  /* Clear this portfolio's demo-authored ideas first, so a resumed run
   * replaces them instead of stacking a second copy. Scoped to the three
   * seat ids and this portfolio, so a real member's idea is never touched.
   * The research seeder already does the equivalent via deleteResearchRows;
   * trade ideas are seeded here and had no such step. */
  // Checked, for the same reason as the seat clear above: a silent failure
  // here stacks a second copy of every seeded trade idea.
  const { error: ideaClearErr } = await admin
    .from('trade_queue_items')
    .delete()
    .eq('portfolio_id', portfolio_id)
    .in('created_by', seatIds)
  if (ideaClearErr) {
    throw new Error(`Failed to clear existing demo trade ideas: ${ideaClearErr.message}`)
  }

  const tradeIdeaRows = resolvedTradeIdeas.map(idea => ({
    portfolio_id,
    asset_id: assetMap.get(idea.symbol)!,
    action: idea.action,
    stage: idea.stage,
    status: 'idea',
    rationale: idea.rationale,
    thesis_text: idea.rationale,
    urgency: idea.urgency,
    created_by: idea.authorRole === 'pm' ? pmId : analystId,
    /* 'portfolio' is NOT an accepted value and never was. Measured against
     * production 2026-11-29, trade_queue_items_visibility_check allows only
     * private / team / public, so every run of this seeder died here:
     *   new row for relation "trade_queue_items" violates check constraint
     *   "trade_queue_items_visibility_check"
     * 'team' is the intended meaning -- an idea the investment team can see,
     * not one private to its author. */
    sharing_visibility: 'team',
    visibility_tier: 'active',
    origin_type: 'manual',
  }))

  const { data: insertedIdeas, error: ideasErr } = await admin
    .from('trade_queue_items')
    .insert(tradeIdeaRows)
    .select<Array<{ id: string; asset_id: string; action: string; created_by: string }>>(
      'id, asset_id, action, created_by',
    )

  if (ideasErr) throw new Error(`Failed to seed trade ideas: ${ideasErr.message}`)

  // ── 8. Seed trade lab + variant ───────────────────────────────

  // trade_labs has a 1:1 relationship with portfolios — check if one exists
  let labId: string

  const { data: existingLab } = await admin
    .from('trade_labs')
    .select<Array<{ id: string }>>('id')
    .eq('portfolio_id', portfolio_id)
    .maybeSingle()

  if (existingLab) {
    labId = existingLab.id
  } else {
    const { data: newLab, error: labErr } = await admin
      .from('trade_labs')
      .insert({
        portfolio_id,
        name: 'Trade Lab',
        created_by: pmId,
      })
      .select<Array<{ id: string }>>('id')
      .single()

    if (labErr) throw new Error(`Failed to create trade lab: ${labErr.message}`)
    labId = newLab.id
  }

  // Create a variant if the symbol resolved
  let variantId: string | null = null
  if (assetMap.has(SAMPLE_VARIANT.symbol)) {
    const variantAssetId = assetMap.get(SAMPLE_VARIANT.symbol)!

    // Find the matching trade idea for linking
    // No parameter annotation: the row shape comes from the `select` above,
    // which is now authoritative. A hand-written annotation here would be a
    // second, drifting copy of it.
    const matchingIdea = insertedIdeas?.find(i => i.asset_id === variantAssetId)

    const { data: variant, error: varErr } = await admin
      .from('lab_variants')
      .insert({
        lab_id: labId,
        asset_id: variantAssetId,
        portfolio_id,
        action: SAMPLE_VARIANT.action,
        sizing_input: SAMPLE_VARIANT.sizing_input,
        sizing_spec: {
          framework: 'weight_delta',
          raw_input: SAMPLE_VARIANT.sizing_input,
          value: 0.5,
          unit: 'weight',
          mode: 'delta',
        },
        trade_queue_item_id: matchingIdea?.id || null,
        created_by: pmId,
        visibility_tier: 'active',
      })
      .select<Array<{ id: string }>>('id')
      .single()

    if (varErr) throw new Error(`Failed to create lab variant: ${varErr.message}`)
    variantId = variant.id

    /*
     * ── A REAL DEFECT the typing found, and it was silent ────────────────
     *
     * This payload carried `portfolio_id`, and `simulation_trades` HAS NO
     * SUCH COLUMN -- verified against `information_schema.columns` on
     * production 2026-12-11: 21 columns, none of them `portfolio_id`.
     * PostgREST rejects the whole insert with
     *
     *     PGRST204  Could not find the 'portfolio_id' column of
     *               'simulation_trades'
     *
     * and the call was `await ...` with no `const { error }`, so the
     * rejection was DISCARDED. The seeder reported success while creating no
     * simulation trade at all. Exactly the shape the contract exists to stop:
     * a column name nobody checked, on a write nobody checked either.
     *
     * The association is already carried by `simulation_id`. `lab_id` is
     * deliberately not added -- that would be a behaviour change beyond the
     * fix, and this seeder's intent is the legacy simulation link.
     */
    /*
     * ── simulation_id is NOT the lab id ─────────────────────────────────
     *
     * This read `simulation_id: labId`, passing a trade_labs id into a
     * column that references simulations(id). Seed run 12:
     *
     *   "Failed to create simulation trade: insert or update on table
     *    \"simulation_trades\" violates foreign key constraint
     *    \"simulation_trades_simulation_id_fkey\""
     *
     * MEASURED on staging 2026-12-12:
     *
     *   simulation_trades.simulation_id  NOT NULL -> simulations(id)
     *   simulation_trades.lab_id         nullable -> trade_labs(id)
     *   public.simulations               0 rows
     *
     * So the table has a column for the lab, and it is not this one. The
     * lab id went in the simulation slot, and the only reason it ever
     * looked plausible is that both are uuids.
     *
     * A simulation is therefore created first -- portfolio_id and name are
     * its only NOT NULL columns without a default -- and the trade then
     * points at the simulation through simulation_id and at the lab through
     * lab_id, which is what each column is for.
     */
    const { data: simulation, error: simErr } = await admin
      .from('simulations')
      .insert({
        portfolio_id,
        name: `${SAMPLE_VARIANT.symbol} sizing work`,
        created_by: pmId,
      })
      /*
       * The row type is named, because `Write.select<R>` has no default for
       * `R`. Left off, it infers `{}` and `simulation.id` is then a
       * diagnostic -- the shape the contract in `_shared/supabase-typed.ts`
       * is designed to make you state rather than guess.
       */
      .select<{ id: string }>('id')
      .single()

    if (simErr || !simulation) {
      throw new Error(
        `Failed to create the simulation the trade belongs to: ${simErr?.message ?? 'no row returned'}`,
      )
    }

    const { error: simTradeErr } = await admin.from('simulation_trades').insert({
      simulation_id: simulation.id,
      lab_id: labId,
      asset_id: variantAssetId,
      action: SAMPLE_VARIANT.action,
      created_by: pmId,
      /*
       * The resolved share count, so the simulation and the trade promoted
       * out of it agree on one number. F-003b's wording is the reason this
       * matters: "a promotion commits a number the simulation ALREADY
       * RESOLVED". A lab row with an empty sizing column next to a
       * committed trade carrying 1,200 shares would contradict the story
       * the demo is telling about its own record keeping.
       */
      shares: SAMPLE_VARIANT.resolved_shares,
    })

    if (simTradeErr) {
      throw new Error(`Failed to create simulation trade: ${simTradeErr.message}`)
    }
  }

  // ── 9. Seed decision request ──────────────────────────────────

  let decisionRequestId: string | null = null
  const drIdea = resolvedTradeIdeas[SAMPLE_DECISION_REQUEST.tradeIdeaIndex]
  /*
   * `drIdea` can be undefined: `resolvedTradeIdeas` is FILTERED to the
   * symbols that resolved to an asset, so a fixed index into it may not
   * exist. This used to read `assetMap.get(drIdea?.symbol)`, passing
   * `string | undefined` to a `Map<string, string>.get` -- which the typing
   * caught, and which at runtime matched `undefined` against every row's
   * `asset_id` and quietly found nothing. Seeding no decision request is the
   * correct outcome there, but it should be reached deliberately.
   */
  const drAssetId = drIdea ? assetMap.get(drIdea.symbol) : undefined
  const drTradeItem = drAssetId
    ? insertedIdeas?.find(i => i.asset_id === drAssetId && i.created_by === analystId)
    : undefined

  if (drTradeItem) {
    const { data: dr, error: drErr } = await admin
      .from('decision_requests')
      .insert({
        trade_queue_item_id: drTradeItem.id,
        portfolio_id,
        requested_by: analystId,
        urgency: SAMPLE_DECISION_REQUEST.urgency,
        context_note: SAMPLE_DECISION_REQUEST.context_note,
        status: 'pending',
      })
      .select<Array<{ id: string }>>('id')
      .single()

    if (drErr) throw new Error(`Failed to create decision request: ${drErr.message}`)
    decisionRequestId = dr.id
  }

  // ── 10. Seed accepted trade ───────────────────────────────────

  let acceptedTradeId: string | null = null
  if (assetMap.has(SAMPLE_ACCEPTED_TRADE.symbol)) {
    const atAssetId = assetMap.get(SAMPLE_ACCEPTED_TRADE.symbol)!
    const matchingIdea = insertedIdeas?.find(
      i => i.asset_id === atAssetId && i.created_by === pmId,
    )

    const { data: at, error: atErr } = await admin
      .from('accepted_trades')
      .insert({
        portfolio_id,
        asset_id: atAssetId,
        action: SAMPLE_ACCEPTED_TRADE.action,
        sizing_input: SAMPLE_ACCEPTED_TRADE.sizing_input,
        sizing_spec: {
          framework: 'weight_delta',
          raw_input: SAMPLE_ACCEPTED_TRADE.sizing_input,
          value: 0.5,
          unit: 'weight',
          mode: 'delta',
        },
        /*
         * ── F-003b: a committed trade carries the resolved number ────────
         *
         * Without this the insert is refused by the database:
         *
         *   F-003b: refusing to commit a simulation trade with no resolved
         *   sizing (asset_id ..., sizing_input +0.5). A promotion commits a
         *   number the simulation already resolved; re-size in Trade Lab
         *   and promote again.
         *
         * public.assert_simulation_sizing_resolved() raises when source is
         * 'simulation' AND coalesce(target_shares, delta_shares) is null AND
         * price_at_acceptance is null. The seeder was sending a weight delta
         * and nothing else, so it was committing a trade whose sizing had
         * never been resolved -- precisely what that trigger exists to stop.
         * The guard was right and the fixture was wrong.
         *
         * SHARES, NOT A PRICE. Either column satisfies the trigger, and
         * shares is the honest one: a share count is a decision output that
         * the Trade Lab resolves, whereas price_at_acceptance asserts a
         * market figure. Staging has no price history and no holdings, so
         * any price here would be invented and would travel into the app as
         * though it were real. A share count asserts nothing about a market.
         *
         * The value is synthetic, like every other number in this corpus,
         * and is deliberately a round lot so it reads as illustrative.
         */
        delta_shares: SAMPLE_ACCEPTED_TRADE.resolved_delta_shares,
        source: SAMPLE_ACCEPTED_TRADE.source,
        acceptance_note: SAMPLE_ACCEPTED_TRADE.acceptance_note,
        accepted_by: pmId,
        trade_queue_item_id: matchingIdea?.id || null,
        lab_variant_id: variantId,
        execution_status: 'not_started',
        reconciliation_status: 'pending',
        is_active: true,
      })
      .select<Array<{ id: string }>>('id')
      .single()

    if (atErr) throw new Error(`Failed to create accepted trade: ${atErr.message}`)
    acceptedTradeId = at.id
  }

  // ── 11. Seed the research side (allowlisted demo org only) ────

  let research = null
  if (wantsResearch && cioId) {
    /*
      Reviews attach to the idea rows just inserted, because
      decision_reviews carries one TYPED subject per row rather than a
      free-text reference. Mapping asset -> idea here means the review
      points at a real record a demo viewer can open, which is the whole
      claim the product makes about its own record keeping.
    */
    const ideasByAssetId = new Map<string, string>(
      (insertedIdeas ?? []).map((i): [string, string] => [i.asset_id, i.id]),
    )

    research = await seedResearch(
      // `rawAdmin`: `seed-research.ts` declares its own parameter type and
      // owns its own tables. Handing it the typed view would make this file's
      // row declarations its contract, which they are not.
      rawAdmin,
      organization_id,
      portfolio_id,
      { analyst: analystId, pm: pmId, cio: cioId },
      { analyst: DEMO_ANALYST.name, pm: DEMO_PM.name, cio: DEMO_CIO.name },
      ideasByAssetId,
    )
  }

  // ── Done ──────────────────────────────────────────────────────

  return new Response(JSON.stringify({
    success: true,
    demo_users: {
      pm: { id: pmId, name: DEMO_PM.name },
      analyst: { id: analystId, name: DEMO_ANALYST.name },
      ...(cioId ? { cio: { id: cioId, name: DEMO_CIO.name } } : {}),
    },
    seeded: {
      trade_ideas: insertedIdeas?.length || 0,
      lab_variant: variantId ? 1 : 0,
      decision_requests: decisionRequestId ? 1 : 0,
      accepted_trades: acceptedTradeId ? 1 : 0,
      ...(research ? { research } : {}),
    },
    processedAt: new Date().toISOString(),
  }), {
    status: 200,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

// ============================================================================
// Cleanup Handler — Remove all demo data for an org
// ============================================================================

// See `handleSeed` for why this is `SupabaseClient` and not
// `ReturnType<typeof createClient>`.
async function handleCleanup(body: Record<string, unknown>, rawAdmin: SupabaseClient) {
  // See `handleSeed`: `admin` is the typed view, `rawAdmin` is kept for
  // `auth.admin.*` and for the dynamic-table purge below.
  const admin = typedClient<PilotTables>(rawAdmin)
  const { organization_id } = body as { organization_id?: string }

  if (!organization_id) {
    return new Response(JSON.stringify({ error: 'organization_id required' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  // Find demo users for this org via app_metadata
  const { data: allUsers } = await rawAdmin.auth.admin.listUsers()
  const demoUsers = allUsers?.users?.filter(
    (u: AuthUserRef) =>
      u.app_metadata?.is_demo_user && u.app_metadata?.demo_org_id === organization_id
  ) || []

  if (demoUsers.length === 0) {
    return new Response(JSON.stringify({ success: true, removed: 0 }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  const demoUserIds = demoUsers.map((u: AuthUserRef) => u.id)

  // Delete in dependency order (most dependent first)
  // accepted_trade_comments, decision_requests, accepted_trades,
  // lab_variants, simulation_trades, trade_queue_items,
  // user_capabilities, portfolio_team, organization_memberships

  /*
    Research rows first, because price_target_outcomes references
    price_targets and decision_reviews references trade_queue_items,
    which the block below removes.

    deleteResearchRows matches on organization_id AND demo authorship,
    both required. The organization_id here is the caller-supplied one,
    but it has already been narrowed twice: demoUsers were selected by
    app_metadata.demo_org_id === organization_id, so if no demo user
    carries that stamp this function returned 0 above and never reaches
    this line. A non-demo organization therefore has no reachable rows.
  */
  /*
   * `rawAdmin`, for the same reason as `seedResearch` above.
   *
   * The workflow templates are NOT removed here, and the first attempt to
   * remove them was wrong about what this route is.
   *
   * This cleanup runs as part of the ordinary re-seed cycle -- the base
   * seeder calls it on every run before seeding -- so it is not a wholesale
   * teardown, whatever its name suggests. Deleting the templates here fails
   * the moment the demo is populated, because a stage, a requirement label
   * or a branch run holds a foreign key into them:
   *
   *   update or delete on table "workflows" violates foreign key constraint
   *   "asset_checklist_items_workflow_id_fkey"
   *
   * The old code hid that by discarding the error. Deleting the dependent
   * rows first and letting the next step recreate them would just move the
   * churn somewhere else, which is the problem this change exists to stop.
   * The templates no longer need clearing anyway: `seedResearch` skips names
   * that already exist, so they cannot accumulate.
   */
  await deleteResearchRows(rawAdmin, organization_id, demoUserIds, false)

  /*
   * ── Every one of these used to be unchecked, and then the auth user was
   *    deleted anyway ──────────────────────────────────────────────────────
   *
   * Nine `await ... .delete()` calls with no `const { error }`, followed
   * unconditionally by `admin.auth.admin.deleteUser(userId)` and a
   * `success: true` response.
   *
   * So a single failed delete -- a foreign key this list does not cover, a
   * table that is not there, a transient 503 -- left rows referencing a user
   * that was then removed from `auth.users`, and reported success. Orphaned
   * demo rows attributed to a user id that no longer resolves is the worst
   * outcome available here: worse than failing, because a reset that reports
   * success is one nobody re-runs.
   *
   * Now: collect the failures, and if there are any, delete NO auth users and
   * say so. The rows are still there to retry against, which is the
   * recoverable state.
   */
  const deleteFailures: string[] = []
  const purge = async (
    table: string,
    column: string,
  ): Promise<void> => {
    // `rawAdmin`, because `table` is a runtime string. A typed client cannot
    // check a table name it does not know at compile time, and should not
    // pretend to -- the purge list is asserted by
    // `scripts/__tests__/seed-pilot-teardown.test.mjs` instead.
    const { error } = await rawAdmin.from(table).delete().in(column, demoUserIds)
    if (error) deleteFailures.push(`${table}.${column}: ${error.message}`)
  }

  /*
   * `user_id`, not `created_by`. accepted_trade_comments has NEVER had a
   * created_by column -- MEASURED on both projects 2026-12-12, and the
   * column list is identical on each:
   *
   *   id, accepted_trade_id, user_id, content, comment_type, metadata,
   *   created_at
   *
   * So every teardown ever attempted aborted here, on
   *
   *   "column accepted_trade_comments.created_by does not exist"
   *
   * and removed nothing. The fail-closed design above is what made that
   * visible rather than silently orphaning rows, and it is also why the bug
   * could sit here unnoticed: the reset path is not on the happy path.
   *
   * The other seven pairs were checked against the live schema at the same
   * time and are all correct.
   */
  await purge('accepted_trade_comments', 'user_id')
  await purge('decision_requests', 'requested_by')
  await purge('accepted_trades', 'accepted_by')
  await purge('lab_variants', 'created_by')
  await purge('simulation_trades', 'created_by')
  // AFTER simulation_trades, which references it. The seeder creates this
  // row now, so the teardown has to remove it or every reset leaves an
  // orphaned simulation behind.
  await purge('simulations', 'created_by')
  /*
   * trade_labs was missing from this list, so a reset left the lab behind
   * and the next run died on a unique index rather than a foreign key:
   *
   *   "Failed to create lab variant: duplicate key value violates unique
   *    constraint \"idx_lab_variants_unique_asset\""
   *
   * MEASURED on staging: lab_variants carries idx_lab_variants_unique_asset
   * and idx_lab_variants_unique_asset_view, so a surviving variant blocks
   * re-seeding the same asset. AFTER lab_variants and simulation_trades,
   * both of which reference trade_labs.
   */
  await purge('trade_labs', 'created_by')
  await purge('trade_queue_items', 'created_by')
  await purge('portfolio_team', 'user_id')
  await purge('organization_memberships', 'user_id')

  if (deleteFailures.length > 0) {
    // Deliberately BEFORE any auth deletion. The demo rows remain, so this is
    // retryable; removing the users first would make it permanent.
    console.error(`[seed-pilot-data] teardown aborted: ${deleteFailures.join('; ')}`)
    return new Response(JSON.stringify({
      success: false,
      error: 'Teardown aborted before removing any demo user, because demo rows could not be deleted.',
      failures: deleteFailures,
      removed: 0,
      processedAt: new Date().toISOString(),
    }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  // Delete auth users. Only reached when every row above is gone.
  const authFailures: string[] = []
  for (const userId of demoUserIds) {
    const { error } = await rawAdmin.auth.admin.deleteUser(userId)
    if (error) authFailures.push(`${userId}: ${error.message}`)
  }

  return new Response(JSON.stringify({
    success: authFailures.length === 0,
    removed: demoUsers.length - authFailures.length,
    removed_user_ids: demoUserIds,
    ...(authFailures.length > 0 ? { auth_failures: authFailures } : {}),
    processedAt: new Date().toISOString(),
  }), {
    status: authFailures.length === 0 ? 200 : 500,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
