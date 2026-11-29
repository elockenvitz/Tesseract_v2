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
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requirePublishableKey } from '../_shared/publishable-key.ts'
import { authorizeSeedRequest } from './authorize.ts'
import {
  DEMO_ORGANIZATION_NAME,
  MIN_SEAT_PASSWORD_LENGTH,
  authorizeDemoResearchSeeding,
  isSeatPasswordAcceptable,
} from './demo-org.ts'
import { deleteResearchRows, seedResearch } from './seed-research.ts'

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

async function handleSeed(body: Record<string, unknown>, admin: ReturnType<typeof createClient>) {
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
      .select('name')
      .eq('id', organization_id)
      .maybeSingle()

    if (!org) {
      return new Response(JSON.stringify({ error: 'organization_not_found' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    if (org.name !== DEMO_ORGANIZATION_NAME) {
      return new Response(JSON.stringify({
        error: 'allowlisted_organization_name_mismatch',
        detail: `Allowlisted id resolves to "${org.name}", expected "${DEMO_ORGANIZATION_NAME}". Refusing to seed.`,
      }), {
        status: 409,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
  }

  // Check if demo users already exist for this org
  const { data: existingMembers } = await admin
    .from('organization_memberships')
    .select('user_id')
    .eq('organization_id', organization_id)

  const existingIds = (existingMembers || []).map((m: { user_id: string }) => m.user_id)

  // Check if any existing members are demo users
  if (existingIds.length > 0) {
    const { data: existingDemoUsers } = await admin.auth.admin.listUsers()
    const demoUsersAlready = existingDemoUsers?.users?.filter(
      u => u.app_metadata?.is_demo_user && existingIds.includes(u.id)
    )
    if (demoUsersAlready && demoUsersAlready.length > 0) {
      return new Response(JSON.stringify({
        error: 'Demo users already exist for this organization',
        demo_user_ids: demoUsersAlready.map(u => u.id),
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
  const ensureSeat = async (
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

    const created = await admin.auth.admin.createUser({
      password: seatPassword,
      email,
      email_confirm: true,
      ...metadata,
    })

    if (!created.error) return created.data.user.id

    // Not a collision: a real failure, and it should still stop the run.
    const { data: listed, error: listErr } = await admin.auth.admin.listUsers()
    if (listErr) {
      throw new Error(
        `Failed to create ${demoRole} seat (${created.error.message}) and could not `
        + `list users to check for an existing one: ${listErr.message}`,
      )
    }

    const existing = listed?.users?.find(
      (u) => u.email?.toLowerCase() === email.toLowerCase(),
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

    const updated = await admin.auth.admin.updateUserById(existing.id, {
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
  await admin.from('portfolio_team').delete().eq('portfolio_id', portfolio_id).in('user_id', seatIds)

  const { error: teamErr } = await admin.from('portfolio_team').insert([
    { portfolio_id, user_id: pmId, role: 'pm' },
    { portfolio_id, user_id: analystId, role: 'analyst' },
    ...(cioId ? [{ portfolio_id, user_id: cioId, role: 'cio' }] : []),
  ])
  if (teamErr) throw new Error(`Failed to add demo seats to the portfolio team: ${teamErr.message}`)

  // ── 5. Set user_capabilities ──────────────────────────────────

  await admin.from('user_capabilities').insert([
    {
      user_id: pmId,
      portfolio_id,
      can_create_trade_ideas: true,
      can_move_trade_ideas: true,
      can_delete_trade_ideas: true,
      can_restore_trade_ideas: true,
      can_create_shared_views: true,
      can_manage_portfolio_working_set: true,
      can_create_trade_plans: true,
      can_send_to_desk: true,
      can_approve_trade_plans: true,
      can_view_archived_activity: true,
      can_export_activity: true,
      is_portfolio_admin: true,
      is_org_admin: false,
    },
    {
      user_id: analystId,
      portfolio_id,
      can_create_trade_ideas: true,
      can_move_trade_ideas: true,
      can_delete_trade_ideas: false,
      can_restore_trade_ideas: false,
      can_create_shared_views: true,
      can_manage_portfolio_working_set: false,
      can_create_trade_plans: true,
      can_send_to_desk: false,
      can_approve_trade_plans: false,
      can_view_archived_activity: false,
      can_export_activity: false,
      is_portfolio_admin: false,
      is_org_admin: false,
    },
    /*
      Leadership seat. Oversight, not execution: it can see and export
      the record but cannot create, move or approve trade plans, and
      cannot send to desk. Execution stays with the portfolio manager,
      which is the product's existing rule rather than a demo concession.
      No capability here is wider than one the two existing seats
      already hold.
    */
    ...(cioId ? [{
      user_id: cioId,
      portfolio_id,
      can_create_trade_ideas: false,
      can_move_trade_ideas: false,
      can_delete_trade_ideas: false,
      can_restore_trade_ideas: false,
      can_create_shared_views: true,
      can_manage_portfolio_working_set: false,
      can_create_trade_plans: false,
      can_send_to_desk: false,
      can_approve_trade_plans: false,
      can_view_archived_activity: true,
      can_export_activity: true,
      is_portfolio_admin: false,
      is_org_admin: false,
    }] : []),
  ])

  // ── 6. Resolve asset IDs from symbols ─────────────────────────

  const allSymbols = [
    ...SAMPLE_TRADE_IDEAS.map(t => t.symbol),
    SAMPLE_VARIANT.symbol,
    SAMPLE_ACCEPTED_TRADE.symbol,
  ]
  const uniqueSymbols = [...new Set(allSymbols)]

  const { data: assets } = await admin
    .from('assets')
    .select('id, symbol')
    .in('symbol', uniqueSymbols)

  const assetMap = new Map<string, string>((assets || []).map((a: { id: string; symbol: string }) => [a.symbol, a.id]))

  // Skip content seeding for symbols not in the assets table
  const resolvedTradeIdeas = SAMPLE_TRADE_IDEAS.filter(t => assetMap.has(t.symbol))

  // ── 7. Seed trade ideas (trade_queue_items) ───────────────────

  /* Clear this portfolio's demo-authored ideas first, so a resumed run
   * replaces them instead of stacking a second copy. Scoped to the three
   * seat ids and this portfolio, so a real member's idea is never touched.
   * The research seeder already does the equivalent via deleteResearchRows;
   * trade ideas are seeded here and had no such step. */
  await admin.from('trade_queue_items')
    .delete()
    .eq('portfolio_id', portfolio_id)
    .in('created_by', seatIds)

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
    .select('id, asset_id, action, created_by')

  if (ideasErr) throw new Error(`Failed to seed trade ideas: ${ideasErr.message}`)

  // ── 8. Seed trade lab + variant ───────────────────────────────

  // trade_labs has a 1:1 relationship with portfolios — check if one exists
  let labId: string

  const { data: existingLab } = await admin
    .from('trade_labs')
    .select('id')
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
      .select('id')
      .single()

    if (labErr) throw new Error(`Failed to create trade lab: ${labErr.message}`)
    labId = newLab.id
  }

  // Create a variant if the symbol resolved
  let variantId: string | null = null
  if (assetMap.has(SAMPLE_VARIANT.symbol)) {
    const variantAssetId = assetMap.get(SAMPLE_VARIANT.symbol)!

    // Find the matching trade idea for linking
    const matchingIdea = insertedIdeas?.find(
      (i: { asset_id: string }) => i.asset_id === variantAssetId
    )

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
      .select('id')
      .single()

    if (varErr) throw new Error(`Failed to create lab variant: ${varErr.message}`)
    variantId = variant.id

    // Also create matching simulation_trade
    await admin.from('simulation_trades').insert({
      simulation_id: labId,
      asset_id: variantAssetId,
      portfolio_id,
      action: SAMPLE_VARIANT.action,
      created_by: pmId,
    })
  }

  // ── 9. Seed decision request ──────────────────────────────────

  let decisionRequestId: string | null = null
  const drIdea = resolvedTradeIdeas[SAMPLE_DECISION_REQUEST.tradeIdeaIndex]
  const drTradeItem = insertedIdeas?.find(
    (i: { asset_id: string; created_by: string }) =>
      i.asset_id === assetMap.get(drIdea?.symbol) && i.created_by === analystId
  )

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
      .select('id')
      .single()

    if (drErr) throw new Error(`Failed to create decision request: ${drErr.message}`)
    decisionRequestId = dr.id
  }

  // ── 10. Seed accepted trade ───────────────────────────────────

  let acceptedTradeId: string | null = null
  if (assetMap.has(SAMPLE_ACCEPTED_TRADE.symbol)) {
    const atAssetId = assetMap.get(SAMPLE_ACCEPTED_TRADE.symbol)!
    const matchingIdea = insertedIdeas?.find(
      (i: { asset_id: string; created_by: string }) =>
        i.asset_id === atAssetId && i.created_by === pmId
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
        source: SAMPLE_ACCEPTED_TRADE.source,
        acceptance_note: SAMPLE_ACCEPTED_TRADE.acceptance_note,
        accepted_by: pmId,
        trade_queue_item_id: matchingIdea?.id || null,
        lab_variant_id: variantId,
        execution_status: 'not_started',
        reconciliation_status: 'pending',
        is_active: true,
      })
      .select('id')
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
      (insertedIdeas || []).map((i: { id: string; asset_id: string }) => [i.asset_id, i.id]),
    )

    research = await seedResearch(
      admin,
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

async function handleCleanup(body: Record<string, unknown>, admin: ReturnType<typeof createClient>) {
  const { organization_id } = body as { organization_id?: string }

  if (!organization_id) {
    return new Response(JSON.stringify({ error: 'organization_id required' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  // Find demo users for this org via app_metadata
  const { data: allUsers } = await admin.auth.admin.listUsers()
  const demoUsers = allUsers?.users?.filter(
    u => u.app_metadata?.is_demo_user && u.app_metadata?.demo_org_id === organization_id
  ) || []

  if (demoUsers.length === 0) {
    return new Response(JSON.stringify({ success: true, removed: 0 }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  const demoUserIds = demoUsers.map(u => u.id)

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
  await deleteResearchRows(admin, organization_id, demoUserIds)

  await admin.from('accepted_trade_comments').delete().in('created_by', demoUserIds)
  await admin.from('decision_requests').delete().in('requested_by', demoUserIds)
  await admin.from('accepted_trades').delete().in('accepted_by', demoUserIds)
  await admin.from('lab_variants').delete().in('created_by', demoUserIds)
  await admin.from('simulation_trades').delete().in('created_by', demoUserIds)
  await admin.from('trade_queue_items').delete().in('created_by', demoUserIds)
  await admin.from('user_capabilities').delete().in('user_id', demoUserIds)
  await admin.from('portfolio_team').delete().in('user_id', demoUserIds)
  await admin.from('organization_memberships').delete().in('user_id', demoUserIds)

  // Delete auth users
  for (const userId of demoUserIds) {
    await admin.auth.admin.deleteUser(userId)
  }

  return new Response(JSON.stringify({
    success: true,
    removed: demoUsers.length,
    removed_user_ids: demoUserIds,
    processedAt: new Date().toISOString(),
  }), {
    status: 200,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
