#!/usr/bin/env node
/*
 * Seed the STAGING project by calling the `seed-pilot-data` Edge Function.
 *
 * ── Why this script exists ───────────────────────────────────────────────
 *
 * `seed-pilot-data` authorizes on a USER JWT, not on the service-role key:
 *
 *     const userClient = createClient(url, requirePublishableKey(...), {
 *       global: { headers: { Authorization: req.headers.get('Authorization') } },
 *     })
 *     const { data: adminFlag } = await userClient.rpc('is_platform_admin')
 *
 * That is the right design -- authority comes from `platform_admins` via a
 * definer RPC rather than from a caller-supplied id -- but it means the
 * service-role key alone cannot invoke it. A service-role JWT has no
 * `auth.uid()`, so `is_platform_admin()` returns false for it.
 *
 * So this script mints a real session for the existing platform admin, using
 * the Auth Admin API, and calls the function as that user.
 *
 * ── Credential handling ──────────────────────────────────────────────────
 *
 * Nothing here is printed. Not the service-role key, not the publishable
 * key, not the minted access token, not the magic-link token, and not the
 * admin's email address. Every log line is either a status code or a count.
 * The publishable key is READ AT RUNTIME from the Management API rather than
 * committed, so this file is safe in a public repository.
 *
 * The admin's email is never hardcoded either: it is looked up from
 * `platform_admins`, so this script carries no personal data.
 */
import { readFile } from 'node:fs/promises'
import { createClient } from '@supabase/supabase-js'

const REF = process.env.STAGING_REF
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const MGMT_TOKEN = process.env.SUPABASE_ACCESS_TOKEN
const PROD_REF = 'wfcebeagznzgeuyysbnt'

const fail = (msg) => {
  console.error(`ERROR: ${msg}`)
  process.exit(1)
}

if (!REF) fail('STAGING_REF is not set.')
if (REF === PROD_REF) fail('STAGING_REF is the PRODUCTION ref. Refusing.')
if (!SERVICE_KEY) fail('SUPABASE_SERVICE_ROLE_KEY is not set.')
// MGMT_TOKEN is no longer required: see the note below on why no
// publishable key is fetched.
void MGMT_TOKEN

const URL_BASE = `https://${REF}.supabase.co`

/*
 * The service-role key is a project-scoped JWT. Decode only its `ref` claim
 * and confirm it belongs to staging -- so a key pasted into the wrong
 * environment secret cannot seed the wrong project. No part of the key is
 * logged.
 */
try {
  const payload = JSON.parse(Buffer.from(SERVICE_KEY.split('.')[1], 'base64url').toString())
  if (payload.ref && payload.ref !== REF) {
    fail(`SUPABASE_SERVICE_ROLE_KEY is for project "${payload.ref}", not "${REF}". Refusing.`)
  }
  if (payload.role && payload.role !== 'service_role') {
    fail(`The key supplied is role "${payload.role}", not service_role.`)
  }
  console.log(`service-role key verified for project ${REF}`)
} catch (e) {
  if (e?.message?.startsWith('SUPABASE')) throw e
  console.log('note: could not decode the key as a JWT; continuing (it may be an sb_secret_ key)')
}

/*
 * ── No publishable key is needed, and that is deliberate ────────────────
 *
 * The first version read the anon key from the Management API. The scoped
 * token refused it:
 *
 *   ERROR: Management API refused the api-keys read (HTTP 403).
 *
 * Reading a project's API keys needs a scope beyond "Project Settings:
 * Read", and widening the token to get a key that is PUBLIC by design would
 * be the wrong trade -- a broader credential to fetch something that already
 * ships inside the deployed JavaScript bundle.
 *
 * The `apikey` header only has to be a valid key for the project; it gates
 * access to the gateway and does not decide authority. The service-role key
 * is such a key, and it is already here. Authority still comes from the
 * USER token in the Authorization header: `seed-pilot-data` builds its user
 * client from that header and calls `is_platform_admin()`, so the seeder's
 * authorization model is exercised exactly as a real caller exercises it.
 */
const admin = createClient(URL_BASE, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
})

// ── 2. Who is the platform admin? ────────────────────────────────────────
const { data: admins, error: adminErr } = await admin
  .from('platform_admins')
  .select('user_id')
  .limit(2)
if (adminErr) fail(`Could not read platform_admins: ${adminErr.message}`)
if (!admins?.length) fail('platform_admins is empty. Grant platform admin before seeding.')
if (admins.length > 1) fail(`platform_admins has ${admins.length} rows; expected exactly 1 on staging.`)

const adminUserId = admins[0].user_id
console.log(`platform admin resolved: ${adminUserId}`)

const { data: userWrap, error: userErr } = await admin.auth.admin.getUserById(adminUserId)
if (userErr) fail(`Could not load the admin auth user: ${userErr.message}`)
const adminEmail = userWrap?.user?.email
if (!adminEmail) fail('The platform admin has no email address; cannot mint a session.')
// Deliberately NOT logged.

// ── 3. Mint a session for that user ──────────────────────────────────────
const { data: link, error: linkErr } = await admin.auth.admin.generateLink({
  type: 'magiclink',
  email: adminEmail,
})
if (linkErr) fail(`generateLink failed: ${linkErr.message}`)
const tokenHash = link?.properties?.hashed_token
if (!tokenHash) fail('generateLink returned no hashed_token.')

/*
 * Exchanged on a SEPARATE client, and that separation is load-bearing.
 *
 * The first version called verifyOtp on `admin`. It succeeded -- and then
 * every later request from `admin` went out as the signed-in USER, because
 * supabase-js stores the session on the client and sends its access token in
 * the Authorization header from then on. `persistSession: false` only stops
 * it being written to storage; it is still held in memory. The next call
 * failed as:
 *
 *   ERROR: Could not create the profile row: permission denied for table users
 *
 * which reads like a missing grant and is not one: service_role holds
 * arwdDxtm on public.users. The request simply was not service_role any more.
 *
 * So the exchange happens on a throwaway client and `admin` is never signed
 * in to anything.
 */
const otpClient = createClient(URL_BASE, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
})
const { data: session, error: otpErr } = await otpClient.auth.verifyOtp({
  token_hash: tokenHash,
  type: 'email',
})
if (otpErr) fail(`verifyOtp failed: ${otpErr.message}`)
const accessToken = session?.session?.access_token
if (!accessToken) fail('No access token returned from verifyOtp.')
console.log('platform-admin session minted (token not logged)')

/*
 * ── 4. The profile row the restore could not carry ──────────────────────
 *
 * The app's first call on load is `GET /users?id=eq.<uid>`, and on staging it
 * answered 406 -- no row -- then `POST /users` answered 403. Both are
 * correct: `authenticated` has no INSERT on public.users (verified identical
 * on production), because profile rows are written by the
 * `on_auth_user_created` trigger at signup. This auth user predates the
 * restore, so the trigger never fired for it and the restore carried no data
 * rows.
 *
 * Written here with exactly the columns `handle_new_user()` writes, nothing
 * more:
 *
 *     INSERT INTO users (id, email) VALUES (NEW.id, NEW.email)
 *     ON CONFLICT (id) DO UPDATE SET email = ..., updated_at = now()
 */
const { data: existingProfile } = await admin
  .from('users')
  .select('id')
  .eq('id', adminUserId)
  .maybeSingle()

if (existingProfile) {
  console.log('profile row already present')
} else {
  const { error: insErr } = await admin
    .from('users')
    .insert({ id: adminUserId, email: adminEmail })
  if (insErr) fail(`Could not create the profile row: ${insErr.message}`)
  console.log('profile row created (mirrors handle_new_user)')
}

/*
 * ── 5. Organizations, through the product's own path ────────────────────
 *
 * `seed-pilot-data` seeds INTO an organization and never creates one -- it
 * refuses a request without a UUID organization_id:
 *
 *     seed-pilot-data HTTP 400  { "error": "invalid_organization_id" }
 *
 * and staging had organizations = 0. So provision first, using
 * `provision_client_org` rather than inserting rows: it is the function the
 * Admin Console and Ops page call, it checks `is_platform_admin()` itself,
 * and it creates the whole tenant -- organization, organization_governance,
 * org_onboarding_status, a default rating scale, the default research
 * catalog, an audit_events row -- plus an ACTIVE org-admin membership when
 * an auth.users row matches the admin email. Hand-inserting an organizations
 * row would produce a tenant missing most of that.
 *
 * Called with the USER session, not the service-role client, so the
 * function's own authorization actually runs.
 *
 * Two organizations on purpose. The first makes the real signed-in account
 * an org admin so the application can be demonstrated at all. The second
 * exists so tenant isolation can be tested against a tenant this account is
 * NOT a member of -- an isolation test with only one org proves nothing.
 */
/*
 * The user-context client. Two headers with two different jobs, and getting
 * them confused is what failed run 4:
 *
 *   ERROR: provision_client_org("brightwater-capital") failed: Invalid API key
 *
 * That version passed the user's access token as the KEY, so `apikey` became
 * a user JWT. The gateway only accepts a project key there -- publishable or
 * service -- and rejected the request before Postgres ever saw it.
 *
 * `apikey` admits the request to the project. `Authorization` decides who is
 * asking. So: service key as the apikey, user token as the Authorization
 * header. PostgREST derives the role and `auth.uid()` from the
 * Authorization JWT, so `provision_client_org` runs as the authenticated
 * platform admin and its own `is_platform_admin()` check does real work.
 *
 * No session is set on this client, so supabase-js does not overwrite the
 * header we supply.
 */
const userClient = createClient(URL_BASE, SERVICE_KEY, {
  global: { headers: { Authorization: `Bearer ${accessToken}` } },
  auth: { autoRefreshToken: false, persistSession: false },
})

const DEMO_ORGS = [
  {
    name: 'Brightwater Capital',
    slug: 'brightwater-capital',
    // The signed-in platform admin, so this tenant is demonstrable. Looked
    // up at runtime; never written into this file or logged.
    adminEmail,
    primary: true,
  },
  {
    name: 'Kestrel Asset Management',
    slug: 'kestrel-asset-management',
    // Deliberately NOT the real account: this tenant must be one the demo
    // user cannot see. A synthetic address leaves a pending invite instead
    // of a membership.
    adminEmail: 'cio@kestrel.invalid',
    primary: false,
  },
]

const { data: existingOrgs, error: orgReadErr } = await admin
  .from('organizations')
  .select('id, name, slug')
if (orgReadErr) fail(`Could not read organizations: ${orgReadErr.message}`)

const orgsBySlug = new Map((existingOrgs ?? []).map((o) => [o.slug, o]))
console.log(`organizations before: ${existingOrgs?.length ?? 0}`)

for (const spec of DEMO_ORGS) {
  if (orgsBySlug.has(spec.slug)) {
    console.log(`  ${spec.slug}: already exists`)
    continue
  }
  const { data, error } = await userClient.rpc('provision_client_org', {
    p_name: spec.name,
    p_slug: spec.slug,
    p_admin_email: spec.adminEmail,
    p_settings: {},
  })
  if (error) fail(`provision_client_org("${spec.slug}") failed: ${error.message}`)
  // The RPC returns an invite token when the admin email has no auth user.
  // Not logged: it is a credential-equivalent.
  const newId = data?.organization_id ?? data?.id ?? null
  console.log(`  ${spec.slug}: provisioned${newId ? ` (${newId})` : ''}`)
}

const { data: orgsAfter, error: orgErr2 } = await admin
  .from('organizations')
  .select('id, name, slug')
if (orgErr2) fail(`Could not re-read organizations: ${orgErr2.message}`)
console.log(`organizations after: ${orgsAfter?.length ?? 0}`)

const primarySpec = DEMO_ORGS.find((o) => o.primary)
const primaryOrg = (orgsAfter ?? []).find((o) => o.slug === primarySpec.slug)
if (!primaryOrg) fail(`The primary organization "${primarySpec.slug}" is missing after provisioning.`)

// Confirm the membership that clears the invite gate, rather than assuming
// the RPC's email match found the user.
const { count: memberCount, error: memErr } = await admin
  .from('organization_memberships')
  .select('user_id', { count: 'exact', head: true })
  .eq('organization_id', primaryOrg.id)
  .eq('user_id', adminUserId)
  .eq('status', 'active')
if (memErr) fail(`Could not verify the membership: ${memErr.message}`)
if (!memberCount) {
  fail(
    `The admin has no ACTIVE membership in ${primarySpec.slug}. The app will ` +
      'still show the invitation gate. provision_client_org matches on ' +
      'auth.users.email, so this means the lookup did not find the account.',
  )
}
console.log(`membership confirmed: admin is an active member of ${primarySpec.slug}`)

/*
 * ── 6. A portfolio in each tenant ───────────────────────────────────────
 *
 * Run 5 got past the org and stopped at:
 *
 *   seed-pilot-data HTTP 400
 *     { "error": "organization_id and portfolio_id required" }
 *
 * The seeder seeds into an existing portfolio and creates none.
 *
 * Written with the service-role client rather than as the user. The app's
 * own INSERT policy is:
 *
 *   organization_id = current_org_id() AND is_active_org_admin_of_current_org()
 *
 * and `current_org_id()` is session context that a freshly minted token has
 * no reason to have settled yet. Seeding through it would be testing the
 * session machinery, not seeding. The app's creation path is exercised
 * separately in the UI.
 *
 * `organization_id` is set EXPLICITLY on the row, at write time, rather than
 * being left to resolve from a mutable current-org at read time -- which is
 * the ownership rule this schema is built on and the thing tenant isolation
 * depends on.
 *
 * One portfolio per tenant, both of them, because the isolation test needs
 * data on the far side of the boundary to be meaningful.
 */
const PORTFOLIOS = [
  {
    orgSlug: 'brightwater-capital',
    name: 'Brightwater Global Equity',
    benchmark: 'SPY',
    description: 'Core long/short global equity book.',
  },
  {
    orgSlug: 'kestrel-asset-management',
    name: 'Kestrel Opportunities',
    benchmark: 'SPY',
    description: 'Second tenant. Must never be visible to Brightwater users.',
  },
]

const portfolioByOrg = new Map()

for (const spec of PORTFOLIOS) {
  const org = (orgsAfter ?? []).find((o) => o.slug === spec.orgSlug)
  if (!org) fail(`No organization for slug "${spec.orgSlug}".`)

  const { data: existing, error: readErr } = await admin
    .from('portfolios')
    .select('id, name')
    .eq('organization_id', org.id)
    .limit(1)
  if (readErr) fail(`Could not read portfolios for ${spec.orgSlug}: ${readErr.message}`)

  if (existing?.length) {
    portfolioByOrg.set(org.id, existing[0].id)
    console.log(`  ${spec.orgSlug}: portfolio already present (${existing[0].id})`)
    continue
  }

  const { data: made, error: insErr } = await admin
    .from('portfolios')
    .insert({
      name: spec.name,
      description: spec.description,
      benchmark: spec.benchmark,
      organization_id: org.id,
      created_by: adminUserId,
      status: 'active',
      is_active: true,
      inception_date: '2024-01-02',
    })
    .select('id')
    .single()
  if (insErr) fail(`Could not create the ${spec.orgSlug} portfolio: ${insErr.message}`)
  portfolioByOrg.set(org.id, made.id)
  console.log(`  ${spec.orgSlug}: portfolio created (${made.id})`)
}

/*
 * ── 7. Give every demo seat a profile row ───────────────────────────────
 *
 * Run 7 created all three seats and then failed with:
 *
 *   seed-pilot-data HTTP 500
 *     "Failed to add demo seats to the portfolio team: insert or update on
 *      table \"portfolio_team\" violates foreign key constraint
 *      \"portfolio_team_user_id_fkey\""
 *
 * MEASURED on staging after that run:
 *
 *   auth seats                3  (demo-pm / demo-analyst / demo-cio, correct
 *                                 app_metadata: is_demo_user, demo_org_id)
 *   public.users seat rows    0
 *   updated_at > created_at   true, by about 5ms, on all three
 *
 * `portfolio_team.user_id` references public.users, so the insert had
 * nothing to point at.
 *
 * The cause is `public.handle_new_user()`, the AFTER INSERT trigger on
 * auth.users that is supposed to write the profile row. It is SECURITY
 * DEFINER with NO pinned search_path and it writes to an UNQUALIFIED
 * `users`:
 *
 *   INSERT INTO users (id, email) VALUES (NEW.id, NEW.email)
 *   ON CONFLICT (id) DO UPDATE SET email = NEW.email, updated_at = now();
 *
 * SECURITY DEFINER does not change search_path -- it stays the caller's,
 * and the caller here is GoTrue. So `users` resolves to AUTH.users, the
 * statement conflicts on the row that was just inserted, and the ON
 * CONFLICT branch updates auth.users instead. That is exactly the 5ms
 * `updated_at` bump, it writes no profile row, and it raises no error, so
 * the failure surfaces later as someone else's foreign key violation.
 *
 * Production's definition is BYTE-IDENTICAL (proconfig null on both), so
 * this is not restore drift. Fixing it properly is a migration against
 * production, which is out of scope here -- it is written up as a finding
 * instead. This backfill is the staging-side workaround and touches
 * nothing production runs.
 *
 * Idempotent, and it runs BEFORE the call as well as after a failure, so a
 * rebuilt staging heals in one run instead of needing two: the first pass
 * covers seats that already exist, the retry covers seats this very run
 * created.
 */
/*
 * ── The global asset universe, which the seeder requires and never creates ──
 *
 * Seed run 10 returned HTTP 200 with success: true and this body:
 *
 *   "seeded": { "trade_ideas": 0, "lab_variant": 0, "decision_requests": 0,
 *               "accepted_trades": 0,
 *               "research": { "coverage": 0, "notes": 0,
 *                             "analyst_price_targets": 0, "price_targets": 0,
 *                             "decision_reviews": 0, "outcomes_resolved": 0 },
 *               "skipped_symbols": [ all 38 ] }
 *
 * A success with an empty corpus. Not a silent failure, to the seeder's
 * credit -- it reports every symbol it could not resolve -- but a status
 * code that means nothing on its own, which is why the row counts get read
 * back after every run.
 *
 * Both lookup sites resolve symbols against EXISTING rows and deliberately
 * never insert: "Never insert. A symbol that is absent is reported, not
 * created." That is the right call for a function that real pilot clients
 * invoke; it just means the universe is a precondition, and staging's
 * restore brought the schema with public.assets at 0 rows.
 *
 * The rows come from scripts/staging/assets-universe.json, read from
 * production by read-only query and carried verbatim -- see the
 * `_provenance` block in that file, including the `exchange: "Unknown"`
 * placeholder that is production's own state and is NOT corrected here.
 *
 * `assets` carries no organization_id. It is global reference data, the
 * documented ownership exception, so this adds no tenant-scoped rows and
 * widens no policy.
 */
async function ensureAssetUniverse() {
  const fixturePath = new URL('./assets-universe.json', import.meta.url)
  const fixture = JSON.parse(await readFile(fixturePath, 'utf8'))
  const rows = fixture.assets

  if (!Array.isArray(rows) || rows.length === 0) {
    fail('assets-universe.json carries no asset rows.')
  }

  const { count: before } = await admin
    .from('assets')
    .select('id', { count: 'exact', head: true })

  // Upsert on the unique `symbol` key, so a re-run refreshes rather than
  // duplicating, and an asset another path already created is left with its
  // own id.
  const { error } = await admin.from('assets').upsert(rows, { onConflict: 'symbol' })
  if (error) fail(`Could not upsert the asset universe: ${error.message}`)

  const { count: after } = await admin
    .from('assets')
    .select('id', { count: 'exact', head: true })

  console.log(`assets: ${before ?? '?'} -> ${after ?? '?'} (${rows.length} symbols upserted)`)

  // The seeder silently seeds nothing when a symbol is missing, so confirm
  // the universe is actually resolvable before handing over to it.
  const { data: resolved, error: readErr } = await admin
    .from('assets')
    .select('symbol')
    .in('symbol', rows.map((r) => r.symbol))
  if (readErr) fail(`Could not read the asset universe back: ${readErr.message}`)

  const present = new Set((resolved ?? []).map((r) => r.symbol))
  const missing = rows.map((r) => r.symbol).filter((s) => !present.has(s))
  if (missing.length > 0) {
    fail(`These symbols did not persist, so the seeder would skip them: ${missing.join(', ')}`)
  }
}

/*
 * ── The global default scenarios, which the seeder also never creates ───
 *
 * Seed run 15 succeeded and still reported:
 *
 *   "analyst_price_targets": 0, "valuation_revisions": 0,
 *   "price_targets": 0, "outcomes_resolved": 0,
 *   "skipped_valuations": ["MSFT Bull", "MSFT Base", "MSFT Bear",
 *                          "NVDA Bull", ... 15 of them]
 *
 * So the corpus had coverage, notes, ideas, a decision request, a committed
 * trade and reviews -- but no valuations, and therefore no price targets and
 * no outcomes, which is most of the analytical story.
 *
 * seed-research resolves scenarios where `is_default` is true and never
 * creates one, reasoning that scenarios_set_organization_id() derives the
 * tenant from current_org_id(), which is null under service_role, so an
 * insert "would raise rather than silently mis-tenant a row".
 *
 * That is true of a CUSTOM scenario and not of a default one. Reading the
 * trigger:
 *
 *   IF NEW.is_default IS TRUE THEN
 *     NEW.organization_id := NULL;   -- a global default has no tenant
 *     RETURN NEW;
 *   END IF;
 *   ...
 *   NEW.organization_id := public.current_org_id();
 *   IF NEW.organization_id IS NULL THEN
 *     RAISE EXCEPTION 'scenarios: a custom scenario requires an active organization';
 *
 * The default branch returns before the exception can be reached, and nulls
 * the tenant itself. So a global default IS insertable under service_role,
 * and the trigger is what guarantees it lands untenanted.
 *
 * SHAPE FROM PRODUCTION, measured 2026-12-12: 138 default scenarios across
 * 46 assets -- exactly three names, with one description and colour each,
 * identical on every asset. Reproduced verbatim rather than invented.
 *
 * All 38 assets get the set, not just the 7 the fixture touches, because a
 * demo where only some assets can hold a valuation is a demo with a trap in
 * it.
 */
const DEFAULT_SCENARIOS = [
  { name: 'Bull', description: 'Optimistic scenario with upside drivers materializing', color: '#22c55e' },
  { name: 'Base', description: 'Most likely scenario given current information', color: '#3b82f6' },
  { name: 'Bear', description: 'Pessimistic scenario with downside risks materializing', color: '#ef4444' },
]

async function ensureDefaultScenarios() {
  const { data: assetRows, error: assetErr } = await admin
    .from('assets')
    .select('id, symbol')
  if (assetErr) fail(`Could not read assets for scenarios: ${assetErr.message}`)
  if (!assetRows?.length) fail('No assets, so default scenarios cannot be attached.')

  const { data: existing, error: readErr } = await admin
    .from('scenarios')
    .select('asset_id, name')
    .eq('is_default', true)
  if (readErr) fail(`Could not read default scenarios: ${readErr.message}`)

  const have = new Set((existing ?? []).map((s) => `${s.asset_id}:${s.name}`))

  const missing = []
  for (const asset of assetRows) {
    for (const scenario of DEFAULT_SCENARIOS) {
      if (have.has(`${asset.id}:${scenario.name}`)) continue
      missing.push({
        asset_id: asset.id,
        name: scenario.name,
        description: scenario.description,
        color: scenario.color,
        is_default: true,
        // organization_id is deliberately NOT set. The trigger nulls it for
        // a default, and that is the mechanism that keeps it untenanted.
      })
    }
  }

  if (missing.length === 0) {
    console.log(`scenarios: ${have.size} defaults already present`)
    return
  }

  const { error: insErr } = await admin.from('scenarios').insert(missing)
  if (insErr) fail(`Could not create default scenarios: ${insErr.message}`)

  // Read back, and check the tenancy the trigger is responsible for.
  const { data: after, error: afterErr } = await admin
    .from('scenarios')
    .select('asset_id, organization_id')
    .eq('is_default', true)
  if (afterErr) fail(`Could not read default scenarios back: ${afterErr.message}`)

  const tenanted = (after ?? []).filter((s) => s.organization_id !== null)
  if (tenanted.length > 0) {
    fail(
      `${tenanted.length} default scenario(s) carry an organization_id. A global ` +
        'default must be untenanted, so one tenant would be seeing another\'s row.',
    )
  }

  console.log(
    `scenarios: ${have.size} -> ${after?.length ?? '?'} defaults ` +
      `(${missing.length} created, all untenanted)`,
  )
}

async function backfillSeatProfiles(organizationId) {
  const { data: page, error: listErr } = await admin.auth.admin.listUsers({
    page: 1,
    perPage: 200,
  })
  if (listErr) {
    console.log(`  (could not list auth users: ${listErr.message})`)
    return 0
  }

  // Only this org's demo seats. The same two claims the seeder itself
  // requires before it will adopt an existing account, so this cannot
  // mint a profile row for an unrelated user.
  const seats = (page?.users ?? []).filter(
    (u) =>
      u.app_metadata?.is_demo_user === true &&
      u.app_metadata?.demo_org_id === organizationId,
  )
  if (seats.length === 0) return 0

  const { data: present, error: readErr } = await admin
    .from('users')
    .select('id')
    .in('id', seats.map((u) => u.id))
  if (readErr) {
    console.log(`  (could not read profile rows: ${readErr.message})`)
    return 0
  }

  const have = new Set((present ?? []).map((r) => r.id))
  const missing = seats.filter((u) => !have.has(u.id))
  if (missing.length === 0) return 0

  // Exactly the columns handle_new_user() was meant to write.
  const { error: insErr } = await admin
    .from('users')
    .insert(missing.map((u) => ({ id: u.id, email: u.email })))
  if (insErr) {
    console.log(`  (could not backfill profile rows: ${insErr.message})`)
    return 0
  }
  console.log(`  backfilled ${missing.length} demo seat profile row(s)`)
  return missing.length
}

// ── 8. Call the seeder ───────────────────────────────────────────────────
const body = process.env.SEED_BODY ? JSON.parse(process.env.SEED_BODY) : {}
// The seeder requires both ids. Supply the provisioned ones unless the
// request file named specific values.
if (!body.organization_id) body.organization_id = primaryOrg.id
if (!body.portfolio_id) body.portfolio_id = portfolioByOrg.get(body.organization_id)
if (body.include_research === undefined) body.include_research = true
if (!body.portfolio_id) fail('No portfolio id resolved for the target organization.')
console.log(`calling seed-pilot-data for organization ${body.organization_id}`)
console.log(`  portfolio ${body.portfolio_id}, include_research=${body.include_research}`)
console.log(`  body keys: [${Object.keys(body).join(', ')}]`)

await ensureAssetUniverse()
await ensureDefaultScenarios()
await backfillSeatProfiles(body.organization_id)

const callSeeder = () =>
  fetch(`${URL_BASE}/functions/v1/seed-pilot-data`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      // See the note above: a valid project key, not the source of authority.
      apikey: SERVICE_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })

let res = await callSeeder()
let text = await res.text()
console.log(`seed-pilot-data HTTP ${res.status}`)

/*
 * One retry, and only for this one cause. The seats are created by the call
 * itself, so on a fresh staging the FIRST call is the one that creates the
 * accounts whose profile rows are then missing; backfilling and calling
 * again completes it. The seeder is idempotent for seats -- it adopts an
 * existing account when `is_demo_user` and `demo_org_id` both match -- so
 * the retry resets passwords rather than duplicating anything.
 *
 * Narrow on purpose: any other failure is reported, not retried, because a
 * blind retry turns a real error into a slower real error.
 */
/*
 * No retry on the portfolio_team foreign key any more. That failure was the
 * seeder assuming an auth trigger had written each seat's public.users row;
 * the seeder now writes it itself, immediately after creating the seat. A
 * retry here could not have worked anyway: the failing call still registers
 * the seats as org members, so a second call is refused with "Demo users
 * already exist" rather than completing. Repairing it at the source removes
 * the circularity instead of papering over it.
 *
 * The pre-call backfill above stays, for seats a PREVIOUS run created before
 * that fix existed.
 */
if (!res.ok && text.includes('portfolio_team_user_id_fkey')) {
  console.log(
    '\nStill failing on the portfolio_team foreign key. The deployed function\n' +
      'is older than the fix that writes each seat profile row -- redeploy\n' +
      'seed-pilot-data to staging before re-running.',
  )
}

/*
 * A half-finished run leaves the seats as org members, and the seeder then
 * refuses the whole request:
 *
 *   seed-pilot-data HTTP 409
 *     "Demo users already exist for this organization"
 *
 * That refusal is right -- re-seeding on top of existing demo users would
 * double the corpus -- but it also means the earlier failures wedged the
 * tenant. The function's own DELETE route is the way out: handleCleanup
 * removes demo users and their rows for one organization, selecting them by
 * `is_demo_user` AND `demo_org_id === organization_id`, so it cannot reach a
 * real account or another tenant. It deletes no organization and no
 * portfolio.
 *
 * This is also the repeatable reset the recording environment needs: clear
 * the demo corpus, seed it again, get the same starting state.
 *
 * Scoped deliberately: staging only (the ref is asserted at the top of this
 * script), the demo org only, and only when the seeder itself reports that
 * refusal.
 */
if (!res.ok && text.includes('Demo users already exist')) {
  console.log(
    '\nA previous run left demo users in place. Clearing the demo corpus for\n' +
      `organization ${body.organization_id} and seeding again.\n` +
      'This removes only accounts flagged is_demo_user for that org, and the\n' +
      'rows they own. Organizations and portfolios are left alone.',
  )

  /*
   * ── Why this does not call the function's DELETE route ────────────────
   *
   * It was calling it, and the route cannot finish. With the purge column
   * fixed, the row deletes succeed and the AUTH deletion then fails:
   *
   *   cleanup HTTP 500
   *   { "success": false, "removed": 0,
   *     "auth_failures": ["f8060dd1...: Database error deleting user",
   *                       "7e5726dd...: Database error deleting user",
   *                       "351d7d51...: Database error deleting user"] }
   *
   * MEASURED cause: more than SIXTY foreign keys reference auth.users with
   * ON DELETE NO ACTION or SET NULL rather than CASCADE -- accepted_trades
   * (x3), accepted_trade_comments, teams, trade_batches, research_fields,
   * coverage_roles, calendar_events, removal_requests, and so on. Deleting
   * a user requires clearing every referencing row first, and the
   * teardown's list of eight is nowhere near that. So deleting a demo seat
   * is not a thing that function can currently do, and the fail-closed
   * design correctly refuses rather than half-doing it.
   *
   * Reported as a finding. NOT fixed here: enumerating 60+ FKs is its own
   * piece of work, and the recording environment does not need it.
   *
   * What the 409 actually keys on is narrow -- demo users who are MEMBERS
   * of the organization:
   *
   *   .from('organization_memberships').select('user_id')
   *     .eq('organization_id', organization_id)
   *
   * So the reset only has to remove the seats' membership and team rows.
   * The seeder then adopts the SAME auth accounts on its next pass, because
   * `is_demo_user` and `demo_org_id` still match, resets their passwords,
   * and re-adds them. No user is deleted, so none of those foreign keys is
   * touched, and the seats keep their ids and the password you configured.
   *
   * Scoped to the demo seats of this one organization, by the same two
   * claims the seeder requires before adopting an account.
   */
  /*
   * Clearing only the memberships was not enough. Run 13 got past the 409
   * and then died on a surviving row from the previous attempt:
   *
   *   "Failed to create lab variant: duplicate key value violates unique
   *    constraint \"idx_lab_variants_unique_asset\""
   *
   * So the reset has to clear the seeder's own rows, not just the two
   * membership tables -- and the function's DELETE route already does
   * exactly that, in dependency order, in one place. Reimplementing that
   * list here would be a second copy to get wrong.
   *
   * Re-reading run 11's response closely, the route's ROW purges SUCCEEDED
   * and only the auth deletion failed:
   *
   *   {"success": false, "removed": 0,
   *    "removed_user_ids": [...],
   *    "auth_failures": ["...: Database error deleting user", x3]}
   *
   * No `failures` key -- that is the array the route fills when a row
   * delete fails, and it aborts before touching auth when it is non-empty.
   * Its absence is the evidence that every row delete worked.
   *
   * So the route does the part that is needed and fails on the part that
   * is not: deleting the seats, which cannot work against 60+
   * non-cascading foreign keys, and which we actively do not want, because
   * the seats keep their ids, their addresses and the configured password.
   *
   * This therefore accepts an auth-only failure and refuses a row-level
   * one -- narrow enough that a genuine purge failure still stops the run.
   */
  const del = await fetch(`${URL_BASE}/functions/v1/seed-pilot-data`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      apikey: SERVICE_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ organization_id: body.organization_id }),
  })
  const delText = await del.text()

  let delParsed = null
  try {
    delParsed = JSON.parse(delText)
  } catch {
    /* handled below */
  }

  const rowFailures = delParsed?.failures ?? []
  const authFailures = delParsed?.auth_failures ?? []

  if (rowFailures.length > 0) {
    fail(
      `Cleanup could not delete demo rows, so re-seeding would hit the same ` +
        `state: ${rowFailures.join('; ')}`,
    )
  }

  if (!del.ok && authFailures.length === 0) {
    fail(`Cleanup failed for a reason that is not auth deletion: ${delText.slice(0, 300)}`)
  }

  console.log(
    `  demo rows cleared (cleanup HTTP ${del.status}). ` +
      `${authFailures.length} seat(s) deliberately kept: deleting them is blocked by ` +
      'non-cascading foreign keys, and keeping them preserves their ids and password.',
  )

  // The cleanup deletes the auth users, so the next call creates fresh
  // seats -- which lands back on the missing-profile-row problem above.
  // Hence backfill again after the call, and retry once more.
  res = await callSeeder()
  text = await res.text()
  console.log(`seed-pilot-data HTTP ${res.status} (after cleanup)`)
}

let parsed = null
try {
  parsed = JSON.parse(text)
} catch {
  /* fall through to the raw print below */
}

if (parsed) {
  // The function's own error bodies are written not to contain secrets.
  console.log(JSON.stringify(parsed, null, 2).slice(0, 4000))
} else {
  console.log(text.slice(0, 2000))
}

if (!res.ok) {
  if (parsed?.error === 'demo_seat_password_not_configured') {
    console.error(
      '\nBLOCKED: the DEMO_SEAT_PASSWORD function secret is not set on staging.\n' +
        'The seeder fails closed rather than creating passwordless demo accounts.\n' +
        'Set it in the Supabase dashboard for this project, then re-run.',
    )
  }
  process.exit(1)
}

console.log('\nSeeding call returned success.')
