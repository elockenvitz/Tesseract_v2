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
import {
  assertAllowlistCoversDemoOrgs,
  assertOnlyAllowlistedOrgs,
  makeOrgGuard,
} from './org-allowlist.mjs'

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

/*
 * ── The demo-organization allowlist, checked BEFORE anything is written ────
 *
 * This process holds the service-role key, and service_role BYPASSES RLS. Every
 * tenant-isolation policy this project ships -- the ones each feature lands
 * with a cross-org regression test for -- is simply not consulted on any write
 * made here. The usual protection is absent exactly at this point, so an
 * explicit check in this process is the only thing keeping demo seeding inside
 * the demo tenants.
 *
 * Naming two organizations in DEMO_ORGS is not that property: creating only
 * two says nothing about which organization the hundreds of subsequent row
 * writes land in.
 *
 * The check refuses if ANY organization on the database is not on the
 * allowlist, which is stronger than comparing row counts afterwards -- it
 * stops before the first write rather than detecting damage after it. If
 * staging legitimately gains a third tenant this refuses, and someone decides
 * deliberately whether it belongs. The failure mode of an allowlist should be
 * a stopped run, never a widened one.
 */
const demoDrift = assertAllowlistCoversDemoOrgs(DEMO_ORGS.map((o) => o.slug))
if (demoDrift.unused.length > 0) {
  console.log(`note: allowlisted but not provisioned this run: ${demoDrift.unused.join(', ')}`)
}

let allowlistState
try {
  allowlistState = await assertOnlyAllowlistedOrgs(() =>
    admin.from('organizations').select('id, name, slug'))
} catch (e) {
  fail(e.message)
}
console.log(
  `org allowlist: ${allowlistState.checked} organization(s) on this database, all allowlisted`,
)

const existingOrgs = allowlistState.orgs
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

/*
 * Re-checked after provisioning, not just before. `provision_client_org`
 * creates a whole tenant, so this is the one step in the run that can add an
 * organization -- and therefore the one place a new non-allowlisted tenant
 * could appear mid-run.
 */
let orgsAfter
try {
  const after = await assertOnlyAllowlistedOrgs(() =>
    admin.from('organizations').select('id, name, slug'))
  orgsAfter = after.orgs
} catch (e) {
  fail(e.message)
}
console.log(`organizations after: ${orgsAfter?.length ?? 0}`)

/*
 * The per-write half. `assertOnlyAllowlistedOrgs` establishes that the
 * database holds nothing it should not; this establishes that a given
 * organization_id is one the seeder may write to, and is used below wherever
 * the run resolves a tenant to write into.
 */
const orgGuard = makeOrgGuard(orgsAfter)
console.log(`org allowlist: ${orgGuard.allowedIds.size} writable organization id(s)`)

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

  // Identity columns, names included. Auth keeps the name in user_metadata
  // as `full_name`, and nothing in the product reads that -- every surface
  // rendering an author reads public.users.first_name / .last_name. Leaving
  // them null makes the UI fall back to the email local part, so the demo
  // attributes its research to "demo-pm-456942a9" rather than to
  // "Emily Thompson".
  const { error: insErr } = await admin.from('users').insert(
    missing.map((u) => {
      const full = (u.user_metadata?.full_name ?? '').trim()
      const cut = full.indexOf(' ')
      return {
        id: u.id,
        email: u.email,
        first_name: full ? (cut === -1 ? full : full.slice(0, cut)) : null,
        last_name: cut === -1 ? null : full.slice(cut + 1).trim() || null,
      }
    }),
  )
  if (insErr) {
    console.log(`  (could not backfill profile rows: ${insErr.message})`)
    return 0
  }
  console.log(`  backfilled ${missing.length} demo seat profile row(s)`)
  return missing.length
}

/**
 * Repair seat names on rows that already exist.
 *
 * backfillSeatProfiles only INSERTS the rows that are missing. The three
 * seats were created by an earlier run that wrote `{id, email}` and nothing
 * else, and they cannot be deleted and recreated -- auth deletion is blocked
 * by 60+ non-cascading foreign keys to auth.users. So an idempotent repair
 * is the only way those rows ever get a name.
 *
 * Writes a name only where one is absent, so a name edited in the app is
 * never overwritten by a reseed.
 */
async function repairSeatNames(organizationId) {
  const { data: page, error: listErr } = await admin.auth.admin.listUsers({
    page: 1,
    perPage: 200,
  })
  if (listErr) {
    console.log(`  (could not list auth users: ${listErr.message})`)
    return 0
  }

  const seats = (page?.users ?? []).filter(
    (u) =>
      u.app_metadata?.is_demo_user === true &&
      u.app_metadata?.demo_org_id === organizationId,
  )
  if (seats.length === 0) return 0

  const { data: rows, error: readErr } = await admin
    .from('users')
    .select('id, first_name, last_name')
    .in('id', seats.map((u) => u.id))
  if (readErr) {
    console.log(`  (could not read seat profile rows: ${readErr.message})`)
    return 0
  }

  const nameless = new Set(
    (rows ?? []).filter((r) => !r.first_name && !r.last_name).map((r) => r.id),
  )
  let repaired = 0
  for (const u of seats) {
    if (!nameless.has(u.id)) continue
    const full = (u.user_metadata?.full_name ?? '').trim()
    if (!full) continue
    const cut = full.indexOf(' ')
    const { error: updErr } = await admin
      .from('users')
      .update({
        first_name: cut === -1 ? full : full.slice(0, cut),
        last_name: cut === -1 ? null : full.slice(cut + 1).trim() || null,
      })
      .eq('id', u.id)
    if (updErr) {
      console.log(`  (could not name seat ${u.id}: ${updErr.message})`)
      continue
    }
    repaired += 1
  }

  // Read back rather than trust the update count.
  const { data: after } = await admin
    .from('users')
    .select('id, first_name')
    .in('id', seats.map((u) => u.id))
  const stillNameless = (after ?? []).filter((r) => !r.first_name).length
  console.log(
    `  seat names: ${repaired} repaired, ${stillNameless} still without a first name`,
  )
  if (stillNameless > 0) {
    fail(
      `${stillNameless} demo seat(s) have no first_name after the repair. Every card `
      + `in the app would be attributed to an email local part.`,
    )
  }
  return repaired
}

/**
 * Fill price_history_cache through the function that owns it.
 *
 * Staging had ZERO price rows, and that is why the portfolio's Unrealised
 * P&L column read "+$0 +0.0%" on all 20 positions while every row showed a
 * cost basis and a price. portfolio_holdings.price holds the COST BASIS, so
 * the mark has to come from the price authority, and with an empty cache the
 * authority has nothing to return. The column was not broken; it had no
 * second number to subtract.
 *
 * Written by CALLING yahoo-chart-proxy, not by inserting rows. That function
 * is the sole writer to price_history_cache, deliberately: the cache used to
 * be filled by the BROWSER through two upserts in usePositionLifecycle, which
 * let any logged-in user of any organisation insert any (symbol, date).
 * Seeding the table directly would reintroduce a second writer and prove
 * nothing about the path the app actually uses. Going through the proxy also
 * exercises its authorization gate and its gap-fill, so a fill that would
 * fail in the app fails here.
 *
 * No new cost: the proxy fetches Yahoo's free chart endpoint. 38 calls, one
 * per symbol in the universe, serialised with a small delay rather than
 * fired in parallel.
 */
async function warmPriceHistory() {
  const { data: assetRows, error: aErr } = await admin
    .from('assets')
    .select('symbol')
    .order('symbol')
  if (aErr) {
    console.log(`  (could not read assets for the price warm-up: ${aErr.message})`)
    return
  }
  const symbols = (assetRows ?? []).map((a) => a.symbol).filter(Boolean)
  if (symbols.length === 0) {
    console.log('  (no symbols to warm)')
    return
  }

  let ok = 0
  const failures = []
  for (const symbol of symbols) {
    try {
      const res = await fetch(`${URL_BASE}/functions/v1/yahoo-chart-proxy`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          apikey: SERVICE_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ symbol, interval: '1d', range: '2y' }),
      })
      if (res.ok) ok += 1
      else failures.push(`${symbol} HTTP ${res.status}`)
    } catch (err) {
      failures.push(`${symbol} ${String(err?.message || err)}`)
    }
    await new Promise((r) => setTimeout(r, 250))
  }

  // Read the cache back. The proxy returns 200 whether or not its cache fill
  // landed -- the fill is deliberately best-effort so a chart still renders
  // when the write fails, and its own log says "CACHE FILL DEAD" for that
  // case. So HTTP 200 is not evidence.
  const { count: rows } = await admin
    .from('price_history_cache')
    .select('*', { count: 'exact', head: true })

  /**
   * Coverage is counted per symbol, with a HEAD request each.
   *
   * NOT by selecting the symbol column and counting distinct values in
   * JavaScript. PostgREST caps a response at its configured maximum rows
   * (1000 by default) regardless of `.limit(20000)`, so that approach read
   * one symbol's worth of rows out of 18,537 and reported "2 of 38 symbols
   * covered" while the cache was in fact almost complete. A truncated read
   * that looks like a total is worse than no measurement, because it fails
   * the run for the wrong reason.
   */
  const covered = []
  const uncovered = []
  for (const symbol of symbols) {
    const { count } = await admin
      .from('price_history_cache')
      .select('*', { count: 'exact', head: true })
      .eq('symbol', symbol)
    if ((count ?? 0) > 0) covered.push(symbol)
    else uncovered.push(symbol)
  }

  console.log(
    `  price history: ${ok}/${symbols.length} proxy calls ok, ${rows ?? 0} rows,`
    + ` ${covered.length}/${symbols.length} symbols covered`,
  )
  if (failures.length > 0) {
    console.log(`  (price warm-up failures: ${failures.slice(0, 8).join(', ')})`)
  }
  if (uncovered.length > 0) {
    console.log(`  (no price history: ${uncovered.join(', ')})`)
  }

  /**
   * The hard requirement is the BOOK, not the universe.
   *
   * A covered name with no holding shows an empty chart, which is a visible
   * gap but not a wrong number. A HELD position with no mark makes Unrealised
   * P&L read +$0 for that row and silently understates the portfolio, so that
   * is what fails the run.
   *
   * Known shortfall: Yahoo spells class shares with a hyphen, so BRK.B is
   * rejected (HTTP 502 from the proxy) and keeps no history here. Production
   * has BRK.B history, so it arrived there by another path -- the proxy's
   * handling of a dotted ticker is a real gap, recorded rather than papered
   * over by rewriting the symbol, which would store it under a ticker no
   * asset row matches.
   */
  const bookSymbols = JSON.parse(
    await readFile(new URL('./holdings-book.json', import.meta.url), 'utf8'),
  ).positions.map((p) => p.symbol)
  const heldWithoutPrice = bookSymbols.filter((s) => !covered.includes(s))
  if (heldWithoutPrice.length > 0) {
    fail(
      `${heldWithoutPrice.length} HELD position(s) have no price history: `
      + `${heldWithoutPrice.join(', ')}. Unrealised P&L would read +$0 on those rows.`,
    )
  }
  if (covered.length === 0) {
    fail(
      'price_history_cache is still empty after the warm-up. No chart would render.',
    )
  }
}

/**
 * Put the platform admin on the portfolio's team.
 *
 * The three demo seats get portfolio_team rows from the seeder. The founder's
 * own account does not, so reviewing the demo as themselves shows an org with
 * a portfolio they are not on.
 *
 * Written to BOTH membership tables, because the product reads both and they
 * disagree. SimulationPage decides execute authority as
 *
 *   portfolio_team.role in ('pm','portfolio manager')
 *   OR portfolio_memberships.is_portfolio_manager
 *   OR is_active_org_admin_of_current_org()
 *
 * so writing one and not the other leaves a half-provisioned account whose
 * rights depend on which surface is asked. The admin already qualifies by the
 * third arm; these rows make the first two agree with it.
 *
 * Role 'pm' is deliberate: it is the only role with execute authority, and
 * this account exists to review every path. It does mean the founder appears
 * in on-screen team lists alongside the three personas.
 */
async function ensureAdminOnPortfolioTeam(organizationId, portfolioId) {
  /**
   * Check-then-insert, not upsert.
   *
   * portfolio_team has no unique constraint on (portfolio_id, user_id). Its
   * only unique index is
   *
   *   (portfolio_id, user_id, role, COALESCE(focus, ''))
   *
   * PostgREST cannot name a COALESCE expression as a conflict target, so an
   * upsert here fails with 42P10 rather than being idempotent. The index also
   * permits one user under two different roles on the same portfolio, so
   * "already on this team" has to be asked as (portfolio_id, user_id) and not
   * left to the constraint.
   */
  const { data: existingTeam, error: teamReadErr } = await admin
    .from('portfolio_team')
    .select('id, role')
    .eq('portfolio_id', portfolioId)
    .eq('user_id', adminUserId)
  if (teamReadErr) {
    console.log(`  (could not read portfolio_team: ${teamReadErr.message})`)
  } else if ((existingTeam ?? []).length === 0) {
    const { error: teamErr } = await admin
      .from('portfolio_team')
      .insert({ portfolio_id: portfolioId, user_id: adminUserId, role: 'pm' })
    if (teamErr) {
      console.log(`  (could not add admin to portfolio_team: ${teamErr.message})`)
    }
  }

  const { error: memErr2 } = await admin
    .from('portfolio_memberships')
    .upsert(
      {
        portfolio_id: portfolioId,
        user_id: adminUserId,
        is_portfolio_manager: true,
        title: 'Portfolio Manager',
        access_permissions: {
          can_view: true,
          can_edit: true,
          can_trade: true,
          can_manage: true,
        },
      },
      { onConflict: 'portfolio_id,user_id' },
    )
  if (memErr2) {
    console.log(`  (could not add admin to portfolio_memberships: ${memErr2.message})`)
  }

  // Read back. A silent upsert failure here is the difference between the
  // founder seeing the book and seeing an empty org.
  const [{ count: teamCount }, { count: memCount }] = await Promise.all([
    admin.from('portfolio_team').select('*', { count: 'exact', head: true })
      .eq('portfolio_id', portfolioId).eq('user_id', adminUserId),
    admin.from('portfolio_memberships').select('*', { count: 'exact', head: true })
      .eq('portfolio_id', portfolioId).eq('user_id', adminUserId),
  ])
  console.log(
    `  admin on portfolio team: portfolio_team=${teamCount ?? 0}, portfolio_memberships=${memCount ?? 0}`,
  )
  if (!teamCount) {
    fail('The platform admin is not on the portfolio team after the upsert.')
  }
}

/**
 * Entitle ACT AI for this organization only, and leave it SWITCHED OFF.
 *
 * Two separate reasons for the two halves of that.
 *
 * Scope: a platform-wide switch is how this codebase previously entitled
 * every organization at once. `organization_ai_entitlements` is keyed by
 * organization_id, so the row is written for the demo org and for nothing
 * else. Staging has two orgs and the second (Kestrel, the cross-tenant
 * fixture) is deliberately left unentitled -- that asymmetry is itself a
 * tenant-isolation test.
 *
 * Off: every ACT AI request bills a real Anthropic API call. The budget is
 * the founder's to approve, so the row lands with platform_ai_enabled false
 * and a deliberately small cap. Enabling it is then one boolean, not a
 * seeding run.
 *
 * platform_ai_config mirrors production's values (read by read-only query on
 * 2026-12-12: anthropic / claude-sonnet-5-5, allow_byok true, 100 daily and
 * 2000 monthly requests, 500k daily tokens per user, 4096 max tokens per
 * request) EXCEPT the money, which is cut to a staging-sized figure.
 */
const STAGING_AI_MONTHLY_BUDGET_USD = 5
const STAGING_AI_MONTHLY_REQUESTS = 200

/*
 * ── The approved validation cap ──────────────────────────────────────────
 *
 * Approved by the founder on 2026-12-13: $2 and 40 requests for the demo
 * org, for the ACT AI validation pass. These are NOT the staging platform
 * defaults above; they are the narrower ceiling the demo org runs under.
 *
 * `reserve_platform_ai_budget` reads `coalesce(e.monthly_budget_usd,
 * c.default_org_monthly_budget_usd)`, so the org row's $2 is what binds, not
 * the platform's $5.
 *
 * The approval was conditional on the enforcement being real, server-side
 * and safe under concurrency. Verified before this was switched on:
 *
 *   - both ceilings sit in ONE `update ... where reserved_usd + estimate <=
 *     budget and request_count < limit` inside reserve_platform_ai_budget.
 *     The WHERE both tests the cap and takes the row lock, so under READ
 *     COMMITTED a second concurrent request blocks, re-evaluates against the
 *     committed row, and is refused. Two requests cannot both pass on the
 *     same pre-spend total.
 *   - it is reserve-BEFORE-call: the estimate is booked before the provider
 *     is contacted, and settle_platform_ai_usage returns the unspent
 *     difference afterwards in a single statement.
 *   - it fails closed on both shapes of "no": no entitlement row, and a row
 *     switched off.
 *   - `authenticated` holds SELECT and nothing else on
 *     organization_ai_budget_counters (no INSERT, UPDATE or DELETE), RLS is
 *     on, so the counter cannot be rewritten from a browser. Enforcement
 *     lives entirely in the two SECURITY DEFINER functions.
 *   - the ON CONFLICT target (organization_id, period_month) is the table's
 *     primary key, so the counter upsert cannot fail the way three others in
 *     this codebase did.
 *
 * What it still does not bound: `request_count` is incremented on reserve and
 * not decremented on settle, so a failed provider call consumes one of the 40.
 * That is the conservative direction and is left alone.
 */
const DEMO_ORG_AI_BUDGET_USD = 2
const DEMO_ORG_AI_REQUESTS = 40

async function ensureAiEntitlement(organizationId) {
  const { count: platformRows } = await admin
    .from('platform_ai_config')
    .select('*', { count: 'exact', head: true })

  if (!platformRows) {
    const { error: pErr } = await admin.from('platform_ai_config').insert({
      platform_ai_enabled: true,
      platform_provider: 'anthropic',
      platform_model: 'claude-sonnet-5-5',
      allow_byok: true,
      daily_request_limit: 100,
      monthly_request_limit: STAGING_AI_MONTHLY_REQUESTS,
      daily_token_limit_per_user: 500000,
      monthly_budget_usd_per_user: STAGING_AI_MONTHLY_BUDGET_USD,
      max_tokens_per_request: 4096,
      platform_model_allowlist: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
      default_org_monthly_budget_usd: STAGING_AI_MONTHLY_BUDGET_USD,
    })
    if (pErr) {
      console.log(`  (could not write platform_ai_config: ${pErr.message})`)
    } else {
      console.log('  platform_ai_config created (staging-sized budgets)')
    }
  } else {
    console.log(`  platform_ai_config already present (${platformRows} row(s)), left alone`)
  }

  const { error: eErr } = await admin.from('organization_ai_entitlements').upsert(
    {
      organization_id: organizationId,
      // ON, under the founder-approved cap. See DEMO_ORG_AI_BUDGET_USD for
      // the enforcement that was verified before this was flipped.
      platform_ai_enabled: true,
      monthly_budget_usd: DEMO_ORG_AI_BUDGET_USD,
      monthly_request_limit: DEMO_ORG_AI_REQUESTS,
      model_allowlist: ['claude-haiku-5-5', 'claude-sonnet-5-5'],
      notes:
        'Staging demo org. Illustrative environment. Enabled 2026-12-13 under an '
        + `approved cap of $${DEMO_ORG_AI_BUDGET_USD} and ${DEMO_ORG_AI_REQUESTS} requests `
        + 'per month for the ACT AI validation pass.',
    },
    { onConflict: 'organization_id' },
  )
  if (eErr) {
    console.log(`  (could not write organization_ai_entitlements: ${eErr.message})`)
    return
  }

  /*
   * ── Read back, and fail on anything WIDER than what was approved ───────
   *
   * The gate did read "0 enabled" while the entitlement was off. That
   * assertion is now wrong, and replacing it with "1 enabled" would be the
   * weaker test -- it would pass with a $500 budget. So the readback checks
   * the three things that actually bound the spend, and that no OTHER
   * organization became entitled, which is how this codebase previously
   * turned one switch into thirty entitled orgs.
   */
  const { data: ents } = await admin
    .from('organization_ai_entitlements')
    .select('organization_id, platform_ai_enabled, monthly_budget_usd, monthly_request_limit')
  const enabledRows = (ents ?? []).filter((e) => e.platform_ai_enabled)
  console.log(
    `  org AI entitlements: ${(ents ?? []).length} row(s), ${enabledRows.length} enabled`,
  )

  const mine = (ents ?? []).find((e) => e.organization_id === organizationId)
  if (!mine) fail('The demo org has no AI entitlement row after the upsert.')
  if (mine.platform_ai_enabled !== true) {
    fail('The demo org AI entitlement did not come back enabled.')
  }
  if (Number(mine.monthly_budget_usd) !== DEMO_ORG_AI_BUDGET_USD) {
    fail(
      `The demo org AI budget read back as $${mine.monthly_budget_usd}, not the approved `
      + `$${DEMO_ORG_AI_BUDGET_USD}. Refusing to leave a cap that was not approved.`,
    )
  }
  if (Number(mine.monthly_request_limit) !== DEMO_ORG_AI_REQUESTS) {
    fail(
      `The demo org AI request limit read back as ${mine.monthly_request_limit}, not the `
      + `approved ${DEMO_ORG_AI_REQUESTS}.`,
    )
  }
  console.log(
    `  demo org entitled: $${mine.monthly_budget_usd} / ${mine.monthly_request_limit} requests per month`,
  )

  const strangers = enabledRows.filter((e) => e.organization_id !== organizationId)
  if (strangers.length > 0) {
    fail(
      `${strangers.length} OTHER organization(s) are AI-entitled. Only the demo org was `
      + 'approved; the cross-tenant fixture must stay unentitled.',
    )
  }
  console.log('  no other organization is entitled (the isolation fixture holds)')
}

/**
 * Build the demo book: 20 positions with a real cost basis and a real mark.
 *
 * Reads scripts/staging/holdings-book.json, whose `_provenance` block records
 * where every price came from. The positions, share counts and weights are
 * invented; the prices are production's own closes from
 * public.price_history_cache, source yahoo_chart_v8, and nothing is
 * interpolated.
 *
 * Three tables, each to the convention production actually uses:
 *
 *   portfolio_holdings             the current book. `price` and `cost` are
 *                                  EQUAL on every production row and both
 *                                  hold the COST BASIS per share -- market
 *                                  value is resolved by the price authority,
 *                                  not from this table. `date` is the
 *                                  snapshot date, and the table carries one
 *                                  row per (portfolio, asset, date).
 *   portfolio_holdings_snapshots   the as-of record, carrying the total and
 *                                  the illustrative-data marker.
 *   portfolio_holdings_positions   the snapshot's lines, where `price` IS
 *                                  the mark and cost_basis is separate.
 *
 * Why not `|| 0` anywhere: the ingest contract rejects a priceless row rather
 * than writing a zero-valued holding, because a zero mark contributes nothing
 * to market value and shows a 100% loss against any target. Every row here
 * has a real price, and a symbol that cannot be resolved to an asset is
 * reported and counted, never silently dropped.
 */
async function ensureHoldingsBook(organizationId, portfolioId) {
  const raw = JSON.parse(
    await readFile(new URL('./holdings-book.json', import.meta.url), 'utf8'),
  )
  const snapshotDate = raw.snapshot_date
  const totalPortfolioValue = raw.total_market_value_usd
  const specs = raw.positions

  // Resolve symbols to assets, and take the sector from the asset row so the
  // position's sector is the universe's own, not a second opinion.
  const symbols = specs.map((p) => p.symbol)
  const { data: assetRows, error: aErr } = await admin
    .from('assets')
    .select('id, symbol, sector')
    .in('symbol', symbols)
  if (aErr) fail(`Could not read assets for the holdings book: ${aErr.message}`)

  const bySymbol = new Map((assetRows ?? []).map((a) => [a.symbol, a]))
  const unresolved = symbols.filter((s) => !bySymbol.has(s))
  if (unresolved.length > 0) {
    fail(
      `${unresolved.length} holdings symbol(s) have no asset row: ${unresolved.join(', ')}. `
      + 'Run ensureAssetUniverse first; a missing asset would otherwise become a dropped position.',
    )
  }

  // Share counts from the documented formula, then the realised weight.
  const lines = specs.map((p) => {
    const shares = Math.round((p.target_weight_pct / 100) * totalPortfolioValue / p.last_close)
    const marketValue = Number((shares * p.last_close).toFixed(2))
    return {
      ...p,
      asset: bySymbol.get(p.symbol),
      shares,
      marketValue,
      weightPct: Number(((marketValue / totalPortfolioValue) * 100).toFixed(4)),
    }
  })

  // A share count rounded to a whole share moves the weight slightly. Prove
  // the drift is immaterial rather than assuming rounding is harmless.
  const drifted = lines.filter((l) => Math.abs(l.weightPct - l.target_weight_pct) > 0.15)
  if (drifted.length > 0) {
    fail(
      'Rounding moved a position weight more than 0.15pp from target: '
      + drifted.map((l) => `${l.symbol} ${l.weightPct} vs ${l.target_weight_pct}`).join('; '),
    )
  }

  const equityValue = Number(lines.reduce((s, l) => s + l.marketValue, 0).toFixed(2))
  const costValue = Number(lines.reduce((s, l) => s + l.shares * l.cost, 0).toFixed(2))

  // Idempotent: clear this portfolio's book for this snapshot date, then
  // write it. Scoped to the one portfolio and the one date.
  await admin.from('portfolio_holdings').delete()
    .eq('portfolio_id', portfolioId).eq('date', snapshotDate)
  const { data: oldSnaps } = await admin
    .from('portfolio_holdings_snapshots')
    .select('id')
    .eq('portfolio_id', portfolioId)
    .eq('snapshot_date', snapshotDate)
  for (const s of oldSnaps ?? []) {
    await admin.from('portfolio_holdings_positions').delete().eq('snapshot_id', s.id)
  }
  await admin.from('portfolio_holdings_snapshots').delete()
    .eq('portfolio_id', portfolioId).eq('snapshot_date', snapshotDate)

  const { data: snapshot, error: sErr } = await admin
    .from('portfolio_holdings_snapshots')
    .insert({
      portfolio_id: portfolioId,
      organization_id: organizationId,
      snapshot_date: snapshotDate,
      source: 'staging_demo_seed',
      total_market_value: equityValue,
      total_positions: lines.length,
      uploaded_by: adminUserId,
      notes:
        'ILLUSTRATIVE DEMO DATA. Positions, share counts and weights are synthetic. '
        + 'Prices are real closes from production price_history_cache (source '
        + `yahoo_chart_v8): each cost basis is the actual close on its acquisition `
        + `date, each mark the close of ${snapshotDate}. Equity market value `
        + `${equityValue.toFixed(2)} against a ${totalPortfolioValue} fund; the `
        + 'remainder is cash and is not represented as a position.',
    })
    .select('id')
    .single()
  if (sErr) fail(`Could not create the holdings snapshot: ${sErr.message}`)

  const { error: posErr } = await admin.from('portfolio_holdings_positions').insert(
    lines.map((l) => ({
      snapshot_id: snapshot.id,
      portfolio_id: portfolioId,
      organization_id: organizationId,
      asset_id: l.asset.id,
      symbol: l.symbol,
      shares: l.shares,
      // In THIS table price is the mark and cost_basis is separate.
      price: l.last_close,
      market_value: l.marketValue,
      cost_basis: l.cost,
      weight_pct: l.weightPct,
      sector: l.asset.sector ?? null,
    })),
  )
  if (posErr) fail(`Could not write snapshot positions: ${posErr.message}`)

  const { error: hErr } = await admin.from('portfolio_holdings').insert(
    lines.map((l) => ({
      portfolio_id: portfolioId,
      asset_id: l.asset.id,
      shares: l.shares,
      // Production writes the cost basis to BOTH columns. Mirrored here
      // rather than guessing that `price` means the mark.
      price: l.cost,
      cost: l.cost,
      date: snapshotDate,
      created_by: adminUserId,
    })),
  )
  if (hErr) fail(`Could not write the current book: ${hErr.message}`)

  // Read the counts back from the database rather than trusting the inserts.
  const [{ count: holdCount }, { count: posCount }] = await Promise.all([
    admin.from('portfolio_holdings').select('*', { count: 'exact', head: true })
      .eq('portfolio_id', portfolioId).eq('date', snapshotDate),
    admin.from('portfolio_holdings_positions').select('*', { count: 'exact', head: true })
      .eq('snapshot_id', snapshot.id),
  ])
  console.log(
    `  holdings book: ${holdCount ?? 0} current rows, ${posCount ?? 0} snapshot positions,`
    + ` market ${(equityValue / 1e6).toFixed(1)}m vs cost ${(costValue / 1e6).toFixed(1)}m`,
  )
  if (holdCount !== lines.length || posCount !== lines.length) {
    fail(
      `Expected ${lines.length} rows in each holdings table, got ${holdCount} and ${posCount}.`,
    )
  }
}

/**
 * The investment case, and making the existing research visible.
 *
 * ── What the ACT AI validation found ─────────────────────────────────────
 *
 * Asked to summarise the research on MSFT, ACT AI answered -- correctly and
 * honestly -- that the asset "contains no research notes". Two measured
 * reasons, neither of them a product defect:
 *
 *   1. `asset_contributions` was EMPTY. 0 rows. That table is where the
 *      thesis, where-different and risks sections live, and it is what
 *      `buildContextDocuments` reads for `includeThesis`. There was no
 *      investment case anywhere in the demo -- not for ACT AI, and not on
 *      the Research surface either.
 *   2. All 30 `asset_notes` were `is_shared = false`. ai-chat loads a note
 *      only when `created_by = me OR is_shared`, which is the correct
 *      privacy rule. But the notes were authored by the analyst seat, so
 *      the PM and CIO seats -- and any question either of them asks -- saw
 *      nothing. The fix is to share demo content, never to widen the rule.
 *
 * ── Why the narrative is aligned to the book's P&L ───────────────────────
 *
 * A thesis that reads as working while the position sits 32% underwater
 * makes the product look broken on camera, and it makes ACT AI's answers
 * incoherent. Each case in research-book.json is written to match the sign
 * and rough size of that position's real unrealised P&L on the 2026-12-11
 * marks -- NFLX is written as a broken thesis under review because it is the
 * worst position in the book, and NVDA as genuinely challenged.
 *
 * ── Provenance ───────────────────────────────────────────────────────────
 *
 * Every row's `supporting_detail` begins "ILLUSTRATIVE DEMO CONTENT." so the
 * synthetic origin travels on the row rather than living only in a seeding
 * log. The prose is in `content` so the case reads naturally on screen.
 *
 * `visibility: 'firm'` deliberately: the default is 'team', which is what
 * would leave the case invisible to the very seats the demo shows reading
 * it. Authored as the ANALYST seat, because that is who writes a case in
 * this product's workflow.
 *
 * Idempotent through `unique_user_asset_section_org`
 * (created_by, asset_id, section, organization_id) -- a real unique index,
 * so the conflict target names something PostgREST can use. A target naming
 * an expression fails with 42P10 instead of being idempotent, which has
 * happened three times in this codebase.
 */
async function ensureResearchCorpus(organizationId, portfolioId) {
  const raw = JSON.parse(
    await readFile(new URL('./research-book.json', import.meta.url), 'utf8'),
  )

  // The analyst seat authors the case. Resolved, never hardcoded.
  const { data: team, error: tErr } = await admin
    .from('portfolio_team')
    .select('user_id, role')
    .eq('portfolio_id', portfolioId)
  if (tErr) fail(`Could not read portfolio_team for the research corpus: ${tErr.message}`)

  const { data: memberRows } = await admin
    .from('organization_memberships')
    .select('user_id, is_org_admin, status')
    .eq('organization_id', organizationId)

  const analyst = (team ?? []).find((t) => {
    if ((t.role || '').toLowerCase() !== 'analyst') return false
    const m = memberRows?.find((x) => x.user_id === t.user_id)
    return m && m.is_org_admin === false && m.status === 'active'
  })
  if (!analyst) fail('No ordinary analyst seat on the portfolio team to author the research.')

  const symbols = raw.assets.map((a) => a.symbol)
  const { data: assetRows, error: aErr } = await admin
    .from('assets')
    .select('id, symbol')
    .in('symbol', symbols)
  if (aErr) fail(`Could not read assets for the research corpus: ${aErr.message}`)

  const bySymbol = new Map((assetRows ?? []).map((a) => [a.symbol, a.id]))
  const unresolved = symbols.filter((s) => !bySymbol.has(s))
  if (unresolved.length > 0) {
    fail(
      `${unresolved.length} research symbol(s) have no asset row: ${unresolved.join(', ')}. `
      + 'A missing asset would silently drop that name\'s investment case.',
    )
  }

  const rows = []
  for (const a of raw.assets) {
    for (const section of raw.sections) {
      const content = a[section]
      if (!content || !content.trim()) {
        fail(`${a.symbol} has no ${section} content in research-book.json.`)
      }
      rows.push({
        asset_id: bySymbol.get(a.symbol),
        organization_id: organizationId,
        created_by: analyst.user_id,
        section,
        content,
        supporting_detail:
          'ILLUSTRATIVE DEMO CONTENT. Synthetic investment case written for a '
          + 'demonstration environment. Not investment advice and not a real view. '
          + `Aligned to this position's actual unrealised P&L (${a.pnl_direction}) `
          + 'on the 2026-12-11 closes.',
        visibility: 'firm',
        is_archived: false,
      })
    }
  }

  /*
   * ── Why this writes as the analyst, not as the service role ───────────
   *
   * `asset_contributions_set_organization_id` is a BEFORE INSERT trigger
   * that OVERWRITES organization_id with `current_org_id()` and raises
   * "caller has no active organization" when that is null. The service role
   * bypasses RLS but not a trigger, and it carries no JWT, so a service-role
   * insert here cannot succeed at all -- it failed exactly that way on seed
   * run 22.
   *
   * That trigger is the server-derived-ownership pattern this codebase wants:
   * ownership is set at write time from the session, never taken from the
   * request body. So the fix is not to work around it. The research is
   * written through a real analyst session, which means the rows are owned,
   * authored and authorized the same way a real analyst's would be -- and
   * the insert doubles as a check that an ordinary analyst is actually
   * permitted to write a contribution.
   */
  const { data: seatUser } = await admin.auth.admin.getUserById(analyst.user_id)
  const analystEmail = seatUser?.user?.email
  if (!analystEmail) fail('The analyst seat has no email address, so no session can be minted.')

  const { data: link, error: linkErr } = await admin.auth.admin.generateLink({
    type: 'magiclink', email: analystEmail,
  })
  if (linkErr) fail(`Could not mint an analyst session: ${linkErr.message}`)

  // verifyOtp stores the session on whichever client performs it, so it runs
  // on a throwaway rather than on `admin`.
  const otpClient = createClient(URL_BASE, SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data: sess, error: otpErr } = await otpClient.auth.verifyOtp({
    token_hash: link.properties.hashed_token, type: 'email',
  })
  if (otpErr) fail(`Could not verify the analyst session: ${otpErr.message}`)
  const seatToken = sess?.session?.access_token
  if (!seatToken) fail('No access token for the analyst seat.')

  // apikey admits to the project; Authorization decides authority.
  const asAnalyst = createClient(URL_BASE, SERVICE_KEY, {
    global: { headers: { Authorization: `Bearer ${seatToken}` } },
    auth: { autoRefreshToken: false, persistSession: false },
  })

  /*
   * organization_id is deliberately NOT sent: the trigger sets it from the
   * session and would overwrite anything passed here. Sending it would make
   * the row look client-owned in a diff while the server ignored the value.
   */
  const seatRows = rows.map(({ organization_id: _ignored, ...rest }) => rest)

  const { error: upErr } = await asAnalyst
    .from('asset_contributions')
    .upsert(seatRows, { onConflict: 'created_by,asset_id,section,organization_id' })
  if (upErr) fail(`Could not write the research corpus as the analyst: ${upErr.message}`)

  /*
   * Share the seeded notes.
   *
   * Scoped to this organization and to notes that are not already shared, so
   * it cannot reach anything a real user wrote in another tenant. The
   * privacy RULE is untouched -- these are demo notes authored by demo seats
   * for a demo team to read.
   */
  const { error: shareErr } = await admin
    .from('asset_notes')
    .update({ is_shared: true })
    .eq('organization_id', organizationId)
    .eq('is_shared', false)
  if (shareErr) console.log(`  (could not share seeded notes: ${shareErr.message})`)

  // Read back. The write reporting success is not the same as the corpus
  // being there, and an empty corpus is what started this.
  const [{ count: contribCount }, { count: sharedNotes }, { count: privateNotes }] =
    await Promise.all([
      admin.from('asset_contributions').select('*', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('is_archived', false),
      admin.from('asset_notes').select('*', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('is_shared', true),
      admin.from('asset_notes').select('*', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('is_shared', false),
    ])

  console.log(
    `  research corpus: ${contribCount ?? 0} contributions across ${raw.assets.length} names,`
    + ` ${sharedNotes ?? 0} shared notes, ${privateNotes ?? 0} still private`,
  )
  if ((contribCount ?? 0) < rows.length) {
    fail(`Expected at least ${rows.length} contributions, found ${contribCount}.`)
  }
  if ((privateNotes ?? 0) > 0) {
    fail(
      `${privateNotes} seeded note(s) are still private, so ACT AI and the other `
      + 'seats cannot read them. That is the defect this step exists to fix.',
    )
  }
}

/**
 * The organization hierarchy.
 *
 * ── What was wrong ───────────────────────────────────────────────────────
 *
 * The flat layer was seeded and the structural layer was not. Measured on
 * 2026-12-13: 4 organization_memberships, 4 portfolio_team rows, 4
 * portfolio_memberships and 38 coverage rows, against
 *
 *   org_chart_nodes          0
 *   org_chart_node_members   0
 *   teams                    0
 *   portfolio_team_links     0
 *   team_memberships         0
 *   portfolios.team_id       0 of 2 set
 *   coverage.team_id         0 of 38 set
 *
 * So the organization root listed four members above an entirely empty
 * governance summary, and the three personas appeared in Direct Messages
 * while being absent from the structure. Nothing was broken; a whole layer
 * was simply never written.
 *
 * ── The canonical model ──────────────────────────────────────────────────
 *
 * `org_chart_nodes` is canonical, established by the foreign keys rather
 * than by preference: coverage.team_id, asset_contributions.team_id,
 * asset_page_templates.team_id, contribution_visibility_targets.node_id,
 * projects.org_group_id, quick_thoughts.visibility_org_node_id and
 * portfolio_team_links.team_node_id all reference it.
 *
 * `teams` is the legacy table and carries teams.org_chart_node_id pointing
 * BACK at a node. Older surfaces still reach it through portfolios.team_id
 * and the *_collaborations tables, so each team node gets a shadow `teams`
 * row -- second, derived from the node, never a competing source of truth.
 * That is the opposite of creating a parallel model: it is filling in the
 * legacy pointer so both generations of surface agree.
 *
 * ── Idempotency ──────────────────────────────────────────────────────────
 *
 * `org_chart_nodes` has no unique constraint beyond its primary key, so
 * nodes are matched by (organization_id, parent_id, name) read-then-insert
 * rather than upserted against a key that does not exist. The other three
 * tables do have usable keys: teams (organization_id, slug),
 * org_chart_node_links (node_id, linked_node_id) and portfolio_team_links
 * (portfolio_id, team_node_id).
 *
 * org_chart_node_members is UNIQUE (node_id, user_id, role, focus) with a
 * nullable `focus`, and Postgres treats NULLs as distinct in a default
 * unique index -- so an upsert there would insert a duplicate on every run.
 * Members are read first and only the missing ones inserted.
 */
async function ensureOrgStructure(organizationId, portfolioId) {
  const spec = JSON.parse(
    await readFile(new URL('./org-structure.json', import.meta.url), 'utf8'),
  )

  // ── Resolve the personas. Never hardcoded to an id or an address. ──────
  const { data: team, error: tErr } = await admin
    .from('portfolio_team').select('user_id, role').eq('portfolio_id', portfolioId)
  if (tErr) fail(`Could not read portfolio_team for the org structure: ${tErr.message}`)

  const { data: memberRows, error: mErr } = await admin
    .from('organization_memberships')
    .select('user_id, is_org_admin, status').eq('organization_id', organizationId)
  if (mErr) fail(`Could not read organization_memberships: ${mErr.message}`)

  const ordinary = (role) => (team ?? []).find((t) => {
    if ((t.role || '').trim().toLowerCase() !== role) return false
    const m = memberRows?.find((x) => x.user_id === t.user_id)
    return m && m.is_org_admin === false && m.status === 'active'
  })

  const seats = {
    analyst: ordinary('analyst')?.user_id,
    pm: ordinary('pm')?.user_id,
    cio: ordinary('cio')?.user_id,
    founder: (memberRows ?? []).find((m) => m.is_org_admin === true && m.status === 'active')?.user_id,
  }
  for (const [name, id] of Object.entries(seats)) {
    if (!id) fail(`Could not resolve the ${name} seat for the org structure.`)
  }

  // ── Nodes, parents first ──────────────────────────────────────────────
  const { data: existingNodes, error: nErr } = await admin
    .from('org_chart_nodes').select('id, name, parent_id, node_type')
    .eq('organization_id', organizationId)
  if (nErr) fail(`Could not read org_chart_nodes: ${nErr.message}`)

  const nodeId = new Map()        // fixture key -> uuid
  const existing = existingNodes ?? []

  for (const n of spec.nodes) {
    const parentId = n.parent === null ? null : nodeId.get(n.parent)
    if (n.parent !== null && !parentId) {
      fail(`Fixture node "${n.key}" names parent "${n.parent}", which is not defined before it.`)
    }

    const match = existing.find(
      (e) => e.name === n.name && (e.parent_id ?? null) === (parentId ?? null),
    )
    if (match) {
      nodeId.set(n.key, match.id)
      // Keep the presentation fields in step with the fixture without
      // touching identity: name and parent are what matched.
      const { error } = await admin.from('org_chart_nodes').update({
        node_type: n.node_type,
        description: n.description ?? null,
        icon: n.icon ?? 'folder',
        color: n.color ?? '#6366f1',
        sort_order: n.sort_order ?? 0,
        is_non_investment: n.is_non_investment === true,
        is_active: true,
      }).eq('id', match.id)
      if (error) fail(`Could not refresh node "${n.name}": ${error.message}`)
      continue
    }

    const { data: inserted, error } = await admin.from('org_chart_nodes').insert({
      organization_id: organizationId,
      parent_id: parentId,
      node_type: n.node_type,
      name: n.name,
      description: n.description ?? null,
      icon: n.icon ?? 'folder',
      color: n.color ?? '#6366f1',
      sort_order: n.sort_order ?? 0,
      is_non_investment: n.is_non_investment === true,
      created_by: seats.founder,
    }).select('id').single()
    if (error) fail(`Could not create node "${n.name}": ${error.message}`)
    nodeId.set(n.key, inserted.id)
    existing.push({ id: inserted.id, name: n.name, parent_id: parentId, node_type: n.node_type })
  }

  // ── Members ───────────────────────────────────────────────────────────
  const { data: existingMembers, error: emErr } = await admin
    .from('org_chart_node_members')
    .select('node_id, user_id, role, is_coverage_admin')
    .in('node_id', [...nodeId.values()])
  if (emErr) fail(`Could not read org_chart_node_members: ${emErr.message}`)

  let membersAdded = 0
  for (const m of spec.members) {
    const nid = nodeId.get(m.node)
    if (!nid) fail(`Fixture member names unknown node "${m.node}".`)
    const uid = seats[m.seat]
    if (!uid) fail(`Fixture member names unknown seat "${m.seat}".`)

    const already = (existingMembers ?? []).find(
      (e) => e.node_id === nid && e.user_id === uid && e.role === m.role,
    )
    if (already) {
      if (already.is_coverage_admin !== (m.is_coverage_admin === true)) {
        const { error } = await admin.from('org_chart_node_members')
          .update({ is_coverage_admin: m.is_coverage_admin === true })
          .eq('node_id', nid).eq('user_id', uid).eq('role', m.role)
        if (error) fail(`Could not set coverage admin on "${m.node}": ${error.message}`)
      }
      continue
    }

    const { error } = await admin.from('org_chart_node_members').insert({
      node_id: nid,
      user_id: uid,
      role: m.role,
      is_coverage_admin: m.is_coverage_admin === true,
      created_by: seats.founder,
    })
    if (error) fail(`Could not add ${m.seat} to "${m.node}": ${error.message}`)
    membersAdded += 1
  }

  // ── Links (portfolio <-> supporting team) ─────────────────────────────
  for (const l of spec.links ?? []) {
    const a = nodeId.get(l.node)
    const b = nodeId.get(l.linked_node)
    if (!a || !b) fail(`Fixture link names an unknown node: ${l.node} -> ${l.linked_node}`)
    const { error } = await admin.from('org_chart_node_links')
      .upsert({ node_id: a, linked_node_id: b }, { onConflict: 'node_id,linked_node_id' })
    if (error) fail(`Could not link ${l.node} to ${l.linked_node}: ${error.message}`)
  }

  // ── Legacy `teams` shadow, derived from the node ──────────────────────
  const teamsByKey = new Map()
  for (const t of spec.teams_shadow ?? []) {
    const nid = nodeId.get(t.node)
    if (!nid) fail(`Fixture teams_shadow names unknown node "${t.node}".`)
    const node = spec.nodes.find((n) => n.key === t.node)
    const { data: row, error } = await admin.from('teams').upsert({
      organization_id: organizationId,
      slug: t.slug,
      name: node.name,
      description: node.description ?? null,
      org_chart_node_id: nid,
      is_active: true,
      created_by: seats.founder,
    }, { onConflict: 'organization_id,slug' }).select('id').single()
    if (error) fail(`Could not create the legacy teams row for "${t.slug}": ${error.message}`)
    teamsByKey.set(t.node, row.id)
  }

  // ── Wire the flat records to the structure ────────────────────────────
  const portfolioNodeKey = spec.portfolio_team_node
  const portfolioTeamNodeId = nodeId.get(portfolioNodeKey)
  if (!portfolioTeamNodeId) fail(`Unknown portfolio_team_node "${portfolioNodeKey}".`)

  const { error: ptlErr } = await admin.from('portfolio_team_links').upsert({
    organization_id: organizationId,
    portfolio_id: portfolioId,
    team_node_id: portfolioTeamNodeId,
    is_lead: true,
  }, { onConflict: 'portfolio_id,team_node_id' })
  if (ptlErr) fail(`Could not link the portfolio to its team node: ${ptlErr.message}`)

  const shadowTeamId = teamsByKey.get(spec.portfolio_teams_shadow)
  if (!shadowTeamId) fail(`No legacy teams row for "${spec.portfolio_teams_shadow}".`)
  const { error: pErr } = await admin.from('portfolios')
    .update({ team_id: shadowTeamId }).eq('id', portfolioId)
  if (pErr) fail(`Could not set portfolios.team_id: ${pErr.message}`)

  const coverageNodeId = nodeId.get(spec.coverage_team_node)
  if (!coverageNodeId) fail(`Unknown coverage_team_node "${spec.coverage_team_node}".`)
  const { error: cErr } = await admin.from('coverage')
    .update({ team_id: coverageNodeId })
    .eq('organization_id', organizationId)
    .is('team_id', null)
  if (cErr) fail(`Could not attach coverage to the research team: ${cErr.message}`)

  // ── Read back ─────────────────────────────────────────────────────────
  const [nodes, nodeMembers, links, teamsCount, ptLinks, coverageAttached, coverageTotal] =
    await Promise.all([
      admin.from('org_chart_nodes').select('*', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('is_active', true),
      admin.from('org_chart_node_members').select('*', { count: 'exact', head: true })
        .in('node_id', [...nodeId.values()]),
      admin.from('org_chart_node_links').select('*', { count: 'exact', head: true })
        .in('node_id', [...nodeId.values()]),
      admin.from('teams').select('*', { count: 'exact', head: true })
        .eq('organization_id', organizationId),
      admin.from('portfolio_team_links').select('*', { count: 'exact', head: true })
        .eq('portfolio_id', portfolioId),
      admin.from('coverage').select('*', { count: 'exact', head: true })
        .eq('organization_id', organizationId).not('team_id', 'is', null),
      admin.from('coverage').select('*', { count: 'exact', head: true })
        .eq('organization_id', organizationId),
    ])

  console.log(
    `  org structure: ${nodes.count ?? 0} nodes, ${nodeMembers.count ?? 0} node members,`
    + ` ${links.count ?? 0} link(s), ${teamsCount.count ?? 0} legacy team row(s),`
    + ` ${ptLinks.count ?? 0} portfolio link(s), coverage attached`
    + ` ${coverageAttached.count ?? 0}/${coverageTotal.count ?? 0}`
    + (membersAdded ? ` (+${membersAdded} new member rows)` : ''),
  )

  if ((nodes.count ?? 0) < spec.nodes.length) {
    fail(`Expected ${spec.nodes.length} nodes, found ${nodes.count}.`)
  }
  if ((nodeMembers.count ?? 0) < spec.members.length) {
    fail(`Expected ${spec.members.length} node members, found ${nodeMembers.count}.`)
  }
  if ((coverageAttached.count ?? 0) !== (coverageTotal.count ?? 0)) {
    fail(
      `${(coverageTotal.count ?? 0) - (coverageAttached.count ?? 0)} coverage row(s) carry no `
      + 'team, so Coverage shows assignments that belong to no team.',
    )
  }
}

/**
 * Presentable identities.
 *
 * ── A seeder must never rename a real person ─────────────────────────────
 *
 * The first version of this step did. It saw a null `first_name` on the
 * org-admin row, concluded "the firm's principal needs a name", and wrote
 * "Jonathan Brightwater" over the founder's own account. That is not a
 * cosmetic bug: a demo seeder reached into a real human's profile and
 * replaced their identity with a fictional persona.
 *
 * The rule now is structural rather than careful:
 *
 *   A generated name is only ever written to a DEMO SEAT.
 *
 * A demo seat is identified by its address being under DEMO_EMAIL_DOMAIN --
 * these accounts are created by `seed-pilot-data` and exist only for the
 * demonstration. Every other account is a real person's, and this step will
 * not invent a name for one under any circumstance, whatever its fields look
 * like.
 *
 * A real account can still be given a display name, but only from
 * REAL_ACCOUNT_NAMES: an explicit map, keyed by user id, holding a name its
 * own owner supplied. Nothing is derived, guessed, or titled from a role.
 * If a real account is missing a name and is not in that map, this step says
 * so and leaves it alone -- an empty name is a smaller problem than a wrong
 * one.
 *
 * No email, password or auth field is read or written here.
 */
const DEMO_EMAIL_DOMAIN = '@demo.tesseract.app'

/*
 * Real accounts, named by their owner.
 *
 * Keyed by user id so it cannot accidentally match anyone else, and holding
 * only a display name -- no address, no credential. The founder asked for
 * this correction on 2026-12-13 after the seeder overwrote his profile.
 */
const REAL_ACCOUNT_NAMES = Object.freeze({
  '9dfa436a-7032-42ee-b2cb-0645bf3362d1': { first_name: 'Eric', last_name: 'Lockenvitz' },
})

async function ensurePresentableIdentities(organizationId) {
  const { data: members, error } = await admin
    .from('organization_memberships')
    .select('user_id').eq('organization_id', organizationId)
  if (error) fail(`Could not read memberships for identity repair: ${error.message}`)

  const ids = (members ?? []).map((m) => m.user_id)
  const { data: rows, error: uErr } = await admin
    .from('users').select('id, email, first_name, last_name').in('id', ids)
  if (uErr) fail(`Could not read users for identity repair: ${uErr.message}`)

  let seatsNamed = 0
  let realRestored = 0
  const leftAlone = []

  for (const u of rows ?? []) {
    const isDemoSeat = (u.email ?? '').toLowerCase().endsWith(DEMO_EMAIL_DOMAIN)
    const owner = REAL_ACCOUNT_NAMES[u.id]

    if (!isDemoSeat) {
      /*
       * A real person's account. The ONLY write permitted here is the
       * owner-supplied name, and it is applied even when the row already
       * holds something -- because what it may hold is the fictional
       * persona this step wrongly wrote, and leaving that in place would
       * make the mistake permanent.
       */
      if (!owner) {
        const named = (u.first_name ?? '').trim() && (u.last_name ?? '').trim()
        if (!named) leftAlone.push(u.id)
        continue
      }
      const wrong = u.first_name !== owner.first_name || u.last_name !== owner.last_name
      if (!wrong) continue
      const { error: wErr } = await admin.from('users').update(owner).eq('id', u.id)
      if (wErr) fail(`Could not restore the owner-supplied name: ${wErr.message}`)
      realRestored += 1
      continue
    }

    // A demo seat. Generated names are fine here, and only where missing.
    const hasFirst = (u.first_name ?? '').trim().length > 0
    const hasLast = (u.last_name ?? '').trim().length > 0
    if (hasFirst && hasLast) continue
    const { error: wErr } = await admin.from('users').update({
      first_name: hasFirst ? u.first_name : 'Alex',
      last_name: hasLast ? u.last_name : 'Reed',
    }).eq('id', u.id)
    if (wErr) fail(`Could not name a demo seat: ${wErr.message}`)
    seatsNamed += 1
  }

  console.log(
    `  identities: ${realRestored} real account(s) restored to the owner-supplied name,`
    + ` ${seatsNamed} demo seat(s) named`
    + (leftAlone.length ? `, ${leftAlone.length} real account(s) left alone without a name` : ''),
  )

  /*
   * Only demo seats are required to have a name. A real account without one
   * is reported, never invented -- so this cannot fail the seeder into
   * renaming somebody.
   */
  const demoIds = (rows ?? [])
    .filter((u) => (u.email ?? '').toLowerCase().endsWith(DEMO_EMAIL_DOMAIN))
    .map((u) => u.id)
  if (demoIds.length > 0) {
    const { count: unnamed } = await admin
      .from('users').select('*', { count: 'exact', head: true })
      .in('id', demoIds).or('first_name.is.null,last_name.is.null')
    if ((unnamed ?? 0) > 0) fail(`${unnamed} demo seat(s) still render without a name.`)
  }

  for (const [id, want] of Object.entries(REAL_ACCOUNT_NAMES)) {
    if (!ids.includes(id)) continue
    const { data: check } = await admin
      .from('users').select('first_name, last_name').eq('id', id).maybeSingle()
    if (check?.first_name !== want.first_name || check?.last_name !== want.last_name) {
      fail(
        `A real account is not showing its owner-supplied name `
        + `(found "${check?.first_name} ${check?.last_name}").`,
      )
    }
  }
}

// ── 8. Call the seeder ───────────────────────────────────────────────────
const body = process.env.SEED_BODY ? JSON.parse(process.env.SEED_BODY) : {}
// The seeder requires both ids. Supply the provisioned ones unless the
// request file named specific values.
if (!body.organization_id) body.organization_id = primaryOrg.id
/*
 * THE WRITE TARGET IS CALLER-SUPPLIED, so it is checked.
 *
 * `body` comes from SEED_BODY, which comes from the request file. Without this
 * the request file could name ANY organization_id and the seeder -- holding
 * service_role, with RLS bypassed -- would seed into it. Defaulting to
 * primaryOrg is not protection: it only applies when the field is absent.
 *
 * This is the single most important line in the allowlist work. Everything
 * else establishes which tenants exist; this decides which one gets written.
 */
try {
  orgGuard.assertWritable(body.organization_id, 'the seed request')
} catch (e) {
  fail(e.message)
}
if (!body.portfolio_id) body.portfolio_id = portfolioByOrg.get(body.organization_id)
if (body.include_research === undefined) body.include_research = true
if (!body.portfolio_id) fail('No portfolio id resolved for the target organization.')
console.log(`calling seed-pilot-data for organization ${body.organization_id}`)
console.log(`  portfolio ${body.portfolio_id}, include_research=${body.include_research}`)
console.log(`  body keys: [${Object.keys(body).join(', ')}]`)

await ensureAssetUniverse()
await ensureDefaultScenarios()
await backfillSeatProfiles(body.organization_id)
await repairSeatNames(body.organization_id)
await warmPriceHistory()
await ensureAdminOnPortfolioTeam(body.organization_id, body.portfolio_id)
await ensureAiEntitlement(body.organization_id)
await ensureHoldingsBook(body.organization_id, body.portfolio_id)
/*
 * ensureResearchCorpus deliberately does NOT run here. `seed-pilot-data` is
 * invoked BELOW, and it re-creates the asset notes as private, so sharing
 * them at this point is undone a few seconds later. On seed run 23 this step
 * reported "30 shared notes, 0 still private" -- accurately, at the time --
 * and the readiness gate, running after the Edge Function, correctly found
 * all 30 private again. The read-back was not wrong; it was early.
 *
 * The corpus step is therefore the LAST thing the script does, after every
 * seeding path including the 409 delete-and-retry.
 */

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

/*
 * The research corpus goes LAST, after every seeding path above has settled.
 *
 * `seed-pilot-data` re-creates the asset notes, private to their author, so
 * anything that shares them has to run after it rather than before. See the
 * note at the earlier `ensure*` block for the run that proved this.
 */
await ensurePresentableIdentities(body.organization_id)
await ensureOrgStructure(body.organization_id, body.portfolio_id)
await ensureResearchCorpus(body.organization_id, body.portfolio_id)
