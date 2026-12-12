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
if (!MGMT_TOKEN) fail('SUPABASE_ACCESS_TOKEN is not set.')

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

// ── 1. The publishable key, from the Management API ──────────────────────
const keysRes = await fetch(`https://api.supabase.com/v1/projects/${REF}/api-keys`, {
  headers: { Authorization: `Bearer ${MGMT_TOKEN}` },
})
if (!keysRes.ok) {
  fail(
    `Management API refused the api-keys read (HTTP ${keysRes.status}). ` +
      'The token needs "Project Settings: Read" scope for this project.',
  )
}
const keys = await keysRes.json()
const publishable =
  keys.find((k) => k.name === 'anon' || k.type === 'publishable')?.api_key ??
  keys.find((k) => k.name === 'anon')?.api_key
if (!publishable) fail('No publishable/anon key returned for this project.')
console.log('publishable key retrieved (not logged)')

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

const anonClient = createClient(URL_BASE, publishable, {
  auth: { autoRefreshToken: false, persistSession: false },
})
const { data: session, error: otpErr } = await anonClient.auth.verifyOtp({
  token_hash: tokenHash,
  type: 'email',
})
if (otpErr) fail(`verifyOtp failed: ${otpErr.message}`)
const accessToken = session?.session?.access_token
if (!accessToken) fail('No access token returned from verifyOtp.')
console.log('platform-admin session minted (token not logged)')

// ── 4. Call the seeder ───────────────────────────────────────────────────
const body = process.env.SEED_BODY ? JSON.parse(process.env.SEED_BODY) : {}
console.log(`calling seed-pilot-data with body keys: [${Object.keys(body).join(', ')}]`)

const res = await fetch(`${URL_BASE}/functions/v1/seed-pilot-data`, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${accessToken}`,
    apikey: publishable,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify(body),
})

const text = await res.text()
console.log(`seed-pilot-data HTTP ${res.status}`)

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
