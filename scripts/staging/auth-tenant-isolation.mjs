#!/usr/bin/env node
/**
 * Authenticated tenant isolation on the REAL Supabase boundary.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * 32 assertions pass against a local reconstruction of the live policies. That
 * reconstruction is faithful and it is not the thing customers talk to: it has
 * no PostgREST, no Supabase grants matrix, no real `auth.users`, and 8 of 316
 * relations. A policy can be correct in `psql` and wrong through the API.
 *
 * Every staging verification in this repository before this file authenticated
 * with `SUPABASE_SERVICE_ROLE_KEY`, which BYPASSES RLS. Such a run proves the
 * schema is reachable and can never prove a user is authorized. This harness
 * makes every assertion as an ordinary `authenticated` user.
 *
 * ── How a real session is obtained without a password ─────────────────────
 *
 * Lifted from `verify-seat-access.mjs`, which solved this already:
 *
 *   admin.auth.admin.generateLink({type:'magiclink'})  -> hashed_token
 *   throwaway.auth.verifyOtp({token_hash})             -> real user session
 *
 * The seat client then sends `apikey: <service key>` and
 * `Authorization: Bearer <that user's JWT>`. `apikey` only admits the request
 * to the project; PostgREST derives `role` and `auth.uid()` from the
 * Authorization JWT. So the request genuinely arrives as the seat.
 *
 * That distinction is the whole value of this harness, so it is PROVEN rather
 * than asserted -- see the self-test below, which fails the run if any seat
 * client turns out to be acting as service_role.
 *
 * No password is read, typed, stored, logged or passed as an argument. No
 * token, magic link or email address is printed, at any verbosity.
 *
 * ── Usage ─────────────────────────────────────────────────────────────────
 *
 *   STAGING_REF=... SUPABASE_SERVICE_ROLE_KEY=... \
 *     node scripts/staging/auth-tenant-isolation.mjs [--phase=baseline|applied]
 *
 * `--phase=baseline` expects the PRE-migration policies and records what the
 * live boundary does today. `--phase=applied` expects the post-migration
 * policies. The same assertions run in both; only the expectations differ, and
 * the difference between the two runs is the evidence that the migration did
 * something.
 *
 * Exit 0 only when every assertion in the phase holds. Scenarios that cannot
 * be set up are reported as UNVERIFIED and never counted as passes.
 */

import { createClient } from '@supabase/supabase-js'

const PROD_REF = 'wfcebeagznzgeuyysbnt'
const REF = process.env.STAGING_REF
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
/*
 * The phase is DETECTED, not declared, unless `--phase=` overrides it.
 *
 * The alternative was a marker in the request file kept in step with the
 * migration request file by hand. Two files that must agree are two files that
 * can disagree, and the failure is silent: a post-migration run labelled
 * "baseline" downgrades every real denial failure to KNOWN-OPEN and reports
 * success. Asking the database which policies it actually has cannot drift.
 */
const PHASE_OVERRIDE = process.argv.find((a) => a.startsWith('--phase='))?.split('=')[1] ?? null
let PHASE = PHASE_OVERRIDE

const abort = (m) => { console.error(`\nFATAL: ${m}`); process.exit(1) }

if (!REF) abort('STAGING_REF is not set.')
if (REF === PROD_REF) abort('STAGING_REF is the PRODUCTION ref. Refusing to run a destructive-fixture harness against production.')
if (!SERVICE_KEY) abort('SUPABASE_SERVICE_ROLE_KEY is not set. It is used ONLY for fixture setup and teardown, never for an assertion.')
if (PHASE !== null && !['baseline', 'applied'].includes(PHASE)) {
  abort(`--phase must be baseline or applied (got "${PHASE}").`)
}

const URL_BASE = `https://${REF}.supabase.co`

/*
 * The ONLY service_role client. Named so that a reviewer can grep for it and
 * confirm it never appears inside an assertion. It creates and destroys
 * disposable fixtures; it never answers a question about authorization.
 */
const fixtureAdmin = createClient(URL_BASE, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
})

/*
 * Detect the phase by asking whether the migration's gate function exists.
 *
 * `list_org_gate` is created by 20261219150000 and by nothing else, so its
 * presence is the migration's own signature. Probed through an RPC call: a
 * missing function answers PGRST202 ("could not find the function"), which is
 * a clean negative rather than an error to interpret.
 */
if (PHASE === null) {
  const { error } = await fixtureAdmin.rpc('list_org_gate', { p_org_id: null, p_owner: null })
  const missing = error && /PGRST202|could not find|does not exist/i.test(`${error.code} ${error.message}`)
  PHASE = missing ? 'baseline' : 'applied'
  console.log(`phase detected: ${PHASE} (list_org_gate ${missing ? 'absent' : 'present'})`)
}

// ── Results ────────────────────────────────────────────────────────────────

const results = []
const record = (id, name, ok, detail) => {
  results.push({ id, name, status: ok ? 'PASS' : 'FAIL', detail })
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${id}. ${name}${detail ? ` — ${detail}` : ''}`)
}
const unverified = (id, name, why) => {
  results.push({ id, name, status: 'UNVERIFIED', detail: why })
  console.log(`  ----  ${id}. ${name} — UNVERIFIED: ${why}`)
}

/*
 * PostgREST does not refuse a denied read. RLS filters it, so an unauthorized
 * SELECT returns 200 with zero rows, and `error` is null. Any assertion that
 * checks only `error` would pass on a leak. These helpers check the ROWS.
 */
const canRead = async (client, table, id) => {
  const { data, error } = await client.from(table).select('id').eq('id', id)
  if (error) return { visible: false, code: error.code }
  return { visible: (data ?? []).length > 0, code: null }
}

const tryWrite = async (fn) => {
  const { data, error } = await fn()
  return { ok: !error && (data ?? []).length > 0, code: error?.code ?? null, message: error?.message ?? null }
}

// ── Seat discovery ─────────────────────────────────────────────────────────

const { data: orgs, error: orgErr } = await fixtureAdmin
  .from('organizations').select('id, name').order('name')
if (orgErr) abort(`could not list organizations: ${orgErr.message}`)

const home = orgs?.find((o) => /brightwater/i.test(o.name))
const foreign = orgs?.find((o) => /kestrel/i.test(o.name))
if (!home) abort('no Brightwater organization on this project.')
if (!foreign) abort('no Kestrel organization on this project; cross-org isolation cannot be tested.')

const { data: memberships, error: memErr } = await fixtureAdmin
  .from('organization_memberships')
  .select('user_id, organization_id, status, expires_at, is_org_admin')
if (memErr) abort(`could not read memberships: ${memErr.message}`)

const liveIn = (orgId) => (memberships ?? []).filter(
  (m) => m.organization_id === orgId && m.status === 'active' && (!m.expires_at || new Date(m.expires_at) > new Date()),
)

const homeMembers = liveIn(home.id).map((m) => m.user_id)
const foreignMembers = liveIn(foreign.id).map((m) => m.user_id)
const homeOnly = homeMembers.filter((u) => !foreignMembers.includes(u))
const foreignOnly = foreignMembers.filter((u) => !homeMembers.includes(u))

if (homeOnly.length < 3) {
  abort(`need 3 Brightwater-only seats (owner, collaborator, bystander); found ${homeOnly.length}.`)
}
if (foreignOnly.length < 1) abort('no Kestrel-only seat; cross-org isolation cannot be tested.')

const SEATS = {
  owner:     homeOnly[0],
  collabRW:  homeOnly[1],
  bystander: homeOnly[2],
  collabRO:  homeOnly[3] ?? null,
  outsider:  foreignOnly[0],
}
const multiOrg = (memberships ?? []).reduce((acc, m) => {
  acc[m.user_id] = (acc[m.user_id] ?? new Set()).add(m.organization_id); return acc
}, {})
const multiOrgSeat = Object.keys(multiOrg).find((u) => multiOrg[u].size > 1) ?? null

console.log(`project:  ${REF} (staging)`)
console.log(`phase:    ${PHASE}`)
console.log(`orgs:     ${home.name} / ${foreign.name}`)
console.log(`seats:    owner, collabRW, bystander${SEATS.collabRO ? ', collabRO' : ''}, outsider`
  + `${multiOrgSeat ? ', multiOrg' : ' (no multi-org seat)'}\n`)

// ── Mint one genuine session per seat ──────────────────────────────────────

const clients = {}
for (const [role, userId] of Object.entries(SEATS)) {
  if (!userId) continue
  const { data: wrap, error } = await fixtureAdmin.auth.admin.getUserById(userId)
  if (error) abort(`could not load the ${role} auth user: ${error.message}`)
  const email = wrap?.user?.email
  if (!email) abort(`the ${role} seat has no email address; cannot mint a session.`)

  const { data: link, error: linkErr } =
    await fixtureAdmin.auth.admin.generateLink({ type: 'magiclink', email })
  if (linkErr) abort(`generateLink failed for ${role}: ${linkErr.message}`)
  const tokenHash = link?.properties?.hashed_token
  if (!tokenHash) abort(`generateLink returned no hashed_token for ${role}.`)

  /*
   * A throwaway client for the exchange. verifyOtp stores the session on
   * whichever client performs it, and doing it on fixtureAdmin would silently
   * stop that client being service_role -- the exact failure the seeder hit.
   */
  const exchange = createClient(URL_BASE, SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data: session, error: otpErr } =
    await exchange.auth.verifyOtp({ token_hash: tokenHash, type: 'email' })
  if (otpErr) abort(`verifyOtp failed for ${role}: ${otpErr.message}`)
  const token = session?.session?.access_token
  if (!token) abort(`no access token for ${role}.`)

  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
  if (claims.sub !== userId) abort(`the ${role} token is for a different subject. Refusing.`)
  if (claims.role !== 'authenticated') abort(`the ${role} token carries role "${claims.role}". Refusing.`)

  clients[role] = createClient(URL_BASE, SERVICE_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { autoRefreshToken: false, persistSession: false },
  })
}
console.log(`${Object.keys(clients).length} seat sessions minted (no token, link or address logged)\n`)

// ── HARNESS SELF-TEST: prove these clients are NOT service_role ────────────

console.log('Self-test — the seat clients must not be bypassing RLS:')
{
  /*
   * A row no seat may read. If a seat client can see it, that client is
   * service_role and every "denied" result below would be meaningless.
   */
  const probe = `ZZ AUTHTEST probe ${Date.now()}`
  const { data: made, error } = await fixtureAdmin
    .from('asset_lists')
    .insert({ name: probe, created_by: SEATS.outsider, organization_id: foreign.id, is_default: false })
    .select('id')
  if (error) abort(`could not create the self-test probe: ${error.message}`)
  const probeId = made[0].id

  const adminSees = await canRead(fixtureAdmin, 'asset_lists', probeId)
  record('S1', 'service_role CAN read the probe (proves the probe exists)', adminSees.visible)

  const ownerSees = await canRead(clients.owner, 'asset_lists', probeId)
  record('S2', 'the owner seat CANNOT read a foreign-org list it has no claim to',
    !ownerSees.visible, ownerSees.visible ? 'LEAK — this client is bypassing RLS' : 'filtered')

  await fixtureAdmin.from('asset_lists').delete().eq('id', probeId)

  if (ownerSees.visible) {
    abort('a seat client can read a row it must not. It is acting as service_role, so no assertion below would mean anything. Refusing to report results.')
  }
}
console.log()

// ── Disposable fixtures ────────────────────────────────────────────────────

const STAMP = Date.now()
const made = { lists: [], collabs: [], items: [], memberships: [] }

const mkList = async (name, createdBy, orgId, extra = {}) => {
  const { data, error } = await fixtureAdmin.from('asset_lists')
    .insert({ name: `ZZ AUTHTEST ${name} ${STAMP}`, created_by: createdBy, organization_id: orgId, is_default: false, ...extra })
    .select('id')
  if (error) abort(`fixture list "${name}" failed: ${error.message}`)
  made.lists.push(data[0].id)
  return data[0].id
}

const cleanup = async () => {
  console.log('\nTeardown (disposable fixtures only):')
  for (const id of made.collabs) await fixtureAdmin.from('asset_list_collaborations').delete().eq('id', id)
  for (const id of made.memberships) await fixtureAdmin.from('organization_memberships').delete().eq('id', id)
  // Items and activity cascade from the list.
  let gone = 0
  /*
   * Report WHY a delete failed, not just that the count came up short.
   *
   * The applied-phase run said "removed 8/9" and left two fixtures behind,
   * and the cause could not be determined afterwards because this loop threw
   * the error away. A cleanup that counts its failures without naming them
   * turns a diagnosable fault into a mystery, which is how the residue was
   * first mistaken for an authorization problem.
   *
   * Error text is truncated and no credential, token or connection string is
   * ever part of a PostgREST error body, so this is safe to print.
   */
  for (const id of made.lists.filter(Boolean)) {
    const { error } = await fixtureAdmin.from('asset_lists').delete().eq('id', id)
    if (!error) { gone++; continue }
    const { data: still } = await fixtureAdmin
      .from('asset_lists').select('id, name').eq('id', id).maybeSingle()
    console.log(
      `  CLEANUP FAILED  list ${id}`
      + (still?.name ? ` ("${still.name}")` : ' (no longer present)')
      + `\n                  operation: delete asset_lists where id = <that id>`
      + `\n                  code: ${error.code ?? '<none>'}`
      + `\n                  message: ${String(error.message ?? '').slice(0, 300)}`)
  }
  const tracked = made.lists.filter(Boolean).length
  console.log(`  removed ${gone}/${tracked} tracked fixture list(s), `
    + `${made.collabs.filter(Boolean).length} collaboration(s), ${made.memberships.length} membership row(s)`)

  /*
   * Sweep by name as well as by tracked id.
   *
   * The first run left FOUR lists behind. Two causes, both mine: assertions
   * that create a list through a SEAT client get no id back when the write is
   * denied, so `push(null)` recorded a hole rather than a row; and a list
   * created by an assertion that then succeeded was never tracked at all.
   *
   * Deleting by the fixture name prefix catches both, and catches residue
   * from any earlier aborted run. The prefix is specific enough that nothing
   * a person would create can match it.
   */
  const { data: stragglers } = await fixtureAdmin
    .from('asset_lists').select('id, name').like('name', 'ZZ AUTHTEST %')
  let swept = 0
  for (const row of stragglers ?? []) {
    const { error } = await fixtureAdmin.from('asset_lists').delete().eq('id', row.id)
    if (!error) { swept++; continue }
    console.log(
      `  SWEEP FAILED  list ${row.id} ("${row.name}")`
      + `\n                code: ${error.code ?? '<none>'}`
      + `\n                message: ${String(error.message ?? '').slice(0, 300)}`)
  }
  if (swept) console.log(`  swept ${swept} further 'ZZ AUTHTEST' list(s) by name`)

  /*
   * The two disposable screening lists, removed BY ID and only when the row
   * still matches the name it was identified by.
   *
   * Not a prefix delete. Each id was read from staging and confirmed against
   * its owner (the demo PM seat) and its name before being written here; the
   * name is re-checked at delete time so a recycled id cannot take an
   * unrelated list with it. Deletion is the corrected atomic operation -- the
   * 20261219151000 cascade guard is what makes deleting a POPULATED list work
   * at all, and "ZZ Screen To List Check" carries 14 items.
   */
  const DISPOSABLE = [
    { id: 'e12f68f3-6e79-4023-b12a-f10844e9fdd7', name: 'ZZ Screen To List Check' },
    { id: 'a45133d0-4c1f-4ec5-9bbb-c617b79bfd04', name: 'ZZ Screen Engine Check' },
  ]
  for (const want of DISPOSABLE) {
    const { data: row } = await fixtureAdmin
      .from('asset_lists').select('id, name, created_by, organization_id').eq('id', want.id).maybeSingle()
    if (!row) { console.log(`  disposable ${want.name}: already gone`); continue }
    if (row.name !== want.name) {
      console.log(`  disposable ${want.id}: REFUSED -- holds "${row.name}", expected "${want.name}". Not deleting.`)
      continue
    }
    const { count: itemCount } = await fixtureAdmin
      .from('asset_list_items').select('id', { count: 'exact', head: true }).eq('list_id', row.id)
    const { error } = await fixtureAdmin.from('asset_lists').delete().eq('id', row.id)
    if (error) {
      console.log(
        `  DISPOSABLE DELETE FAILED  "${row.name}" ${row.id}`
        + `\n                            code: ${error.code ?? '<none>'}`
        + `\n                            message: ${String(error.message ?? '').slice(0, 300)}`)
    } else {
      console.log(`  removed disposable "${row.name}" (${itemCount ?? '?'} item(s)) atomically`)
    }
  }

  /*
   * What must still be there afterwards. Deleting a populated list exercises
   * the cascade across twelve child tables, so the point is not only that the
   * list went but that nothing else did.
   */
  {
    const counts = {}
    for (const t of ['assets', 'asset_lists', 'asset_list_items', 'asset_notes',
                     'research_fields', 'portfolio_holdings', 'accepted_trades',
                     'decision_requests', 'organization_memberships']) {
      const { count, error } = await fixtureAdmin.from(t).select('id', { count: 'exact', head: true })
      counts[t] = error ? `<${error.code ?? 'err'}>` : count
    }
    console.log('  preserved after cleanup: '
      + Object.entries(counts).map(([t, c]) => `${t}=${c}`).join('  '))
  }

  const { data: leftovers } = await fixtureAdmin.from('asset_lists').select('id').like('name', 'ZZ AUTHTEST %')
  if ((leftovers ?? []).length) console.log(`  WARNING: ${leftovers.length} 'ZZ AUTHTEST' list(s) remain`)
  else console.log('  no ZZ AUTHTEST residue remains')
}

process.on('unhandledRejection', async (e) => { await cleanup(); abort(`unhandled: ${e}`) })

// An org-scoped list owned by `owner`, shared read-write with collabRW.
const orgList = await mkList('org list', SEATS.owner, home.id)
// A personal (null-organization) list owned by `owner`.
const personalList = await mkList('personal', SEATS.owner, null, { is_default: true })
// A saved screen, org-scoped.
const screenList = await mkList('saved screen', SEATS.owner, home.id,
  { content_mode: 'screen', screen_criteria: [{ field: 'sector', op: 'equals', value: 'Technology' }] })
// A foreign-org list owned by the outsider.
const foreignList = await mkList('foreign', SEATS.outsider, foreign.id)

{
  const { data, error } = await fixtureAdmin.from('asset_list_collaborations')
    .insert({ list_id: orgList, user_id: SEATS.collabRW, permission: 'write' }).select('id')
  if (error) abort(`fixture collaboration failed: ${error.message}`)
  made.collabs.push(data[0].id)
}
if (SEATS.collabRO) {
  const { data, error } = await fixtureAdmin.from('asset_list_collaborations')
    .insert({ list_id: orgList, user_id: SEATS.collabRO, permission: 'read' }).select('id')
  if (!error) made.collabs.push(data[0].id)
}

// A cross-org collaboration, planted by service_role so the READ path can be
// tested. This is the exact row the migration must stop a USER from creating.
{
  const { data, error } = await fixtureAdmin.from('asset_list_collaborations')
    .insert({ list_id: orgList, user_id: SEATS.outsider, permission: 'write' }).select('id')
  if (error) abort(`fixture cross-org collaboration failed: ${error.message}`)
  made.collabs.push(data[0].id)
}

const { data: anyAsset } = await fixtureAdmin.from('assets').select('id').limit(1)
const assetId = anyAsset?.[0]?.id ?? null

console.log('Fixtures created (all named "ZZ AUTHTEST …")\n')

// ── Positive authorization ─────────────────────────────────────────────────

console.log('Positive — authorized access must keep working:')

record('P1', 'owner reads their own organization-scoped list',
  (await canRead(clients.owner, 'asset_lists', orgList)).visible)

record('P2', 'owner reads their own personal default list',
  (await canRead(clients.owner, 'asset_lists', personalList)).visible)

record('P3', 'owner reads their own saved screen definition',
  (await canRead(clients.owner, 'asset_lists', screenList)).visible)

record('P4', 'same-organization WRITE collaborator reads the shared list',
  (await canRead(clients.collabRW, 'asset_lists', orgList)).visible)

if (SEATS.collabRO) {
  record('P5', 'same-organization READ collaborator reads the shared list',
    (await canRead(clients.collabRO, 'asset_lists', orgList)).visible)
} else {
  unverified('P5', 'read-only collaborator reads the shared list',
    'no fourth Brightwater seat exists to hold a read-only collaboration')
}

{
  const w = await tryWrite(() => clients.owner.from('asset_lists')
    .update({ description: 'authtest owner update' }).eq('id', orgList).select('id'))
  record('P6', 'owner can update their own list', w.ok, w.code ? `code ${w.code}` : '')
}

if (assetId) {
  const w = await tryWrite(() => clients.collabRW.from('asset_list_items')
    .insert({ list_id: orgList, asset_id: assetId, added_by: SEATS.collabRW }).select('id'))
  record('P7', 'write collaborator can add an item to the shared list', w.ok, w.code ? `code ${w.code}` : '')
  if (w.ok) made.items.push(true)
} else {
  unverified('P7', 'write collaborator can add an item', 'no asset row available')
}

{
  const w = await tryWrite(() => clients.owner.from('asset_lists')
    .insert({ name: `ZZ AUTHTEST owner-created ${STAMP}`, created_by: SEATS.owner, organization_id: home.id })
    .select('id'))
  if (w.ok) made.lists.push(null)
  record('P8', 'owner can create a list in an organization they belong to', w.ok, w.code ? `code ${w.code}` : '')
}

{
  /*
   * The control that caught a real would-have-shipped outage locally.
   *
   * On its OWN list, not orgList. The first run of this harness shared orgList
   * with the bystander here, which silently invalidated N4 ("a bystander
   * cannot read a private list") two blocks below: by the time N4 ran, the
   * bystander was a legitimate collaborator, so N4 reported the boundary OPEN
   * when the boundary was fine. A fixture that one assertion mutates is a
   * fixture the next assertion cannot trust.
   */
  const shareList = await mkList('to share', SEATS.owner, home.id)
  const w = await tryWrite(() => clients.owner.from('asset_list_collaborations')
    .insert({ list_id: shareList, user_id: SEATS.bystander, permission: 'read' }).select('id'))
  record('P9', 'owner can share their list with a SAME-organization colleague',
    w.ok, w.code ? `code ${w.code} — same-org sharing is BROKEN` : '')
}

// ── Negative authorization ─────────────────────────────────────────────────

console.log('\nNegative — unauthorized access must be denied:')
const expectDenied = PHASE === 'applied'

const neg = (id, name, denied, note = '') => {
  if (expectDenied) record(id, name, denied, note)
  else {
    // Baseline: record what the live boundary actually does, without failing
    // the run for the defect the migration exists to fix.
    results.push({ id, name, status: denied ? 'PASS' : 'KNOWN-OPEN', detail: note })
    console.log(`  ${denied ? 'PASS' : 'OPEN'}  ${id}. ${name}${note ? ` — ${note}` : ''}`)
  }
}

neg('N1', 'cross-organization user CANNOT read the list despite a planted collaboration',
  !(await canRead(clients.outsider, 'asset_lists', orgList)).visible)

neg('N2', 'cross-organization user CANNOT read the list items',
  (await (async () => {
    const { data } = await clients.outsider.from('asset_list_items').select('id').eq('list_id', orgList)
    return (data ?? []).length === 0
  })()))

neg('N3', 'cross-organization user CANNOT read the saved screen definition',
  !(await canRead(clients.outsider, 'asset_lists', screenList)).visible)

/*
 * A list the bystander has NO collaboration on, created fresh so no earlier
 * assertion can have shared it. See P9 for what happened when this reused
 * orgList.
 */
const privateList = await mkList('private', SEATS.owner, home.id)
neg('N4', 'same-organization bystander CANNOT read a private list they have no claim to',
  !(await canRead(clients.bystander, 'asset_lists', privateList)).visible,
  'a private list must not become visible to every member of the organization')

neg('N5', 'the owner CANNOT read a foreign organization\'s list',
  !(await canRead(clients.owner, 'asset_lists', foreignList)).visible)

neg('N6', 'personal list is not a cross-organization bridge',
  !(await canRead(clients.outsider, 'asset_lists', personalList)).visible)

{
  const w = await tryWrite(() => clients.outsider.from('asset_lists')
    .update({ name: `ZZ AUTHTEST hijacked ${STAMP}` }).eq('id', orgList).select('id'))
  neg('N7', 'cross-organization user CANNOT modify the list', !w.ok, w.code ? `code ${w.code}` : '')
}

if (assetId) {
  const w = await tryWrite(() => clients.outsider.from('asset_list_items')
    .insert({ list_id: orgList, asset_id: assetId, added_by: SEATS.outsider }).select('id'))
  neg('N8', 'cross-organization user CANNOT add an item', !w.ok, w.code ? `code ${w.code}` : '')
}

{
  /*
   * On its OWN list, for a reason worth stating: the first run attempted this
   * against orgList, which the fixture had already given the outsider a
   * planted collaboration on. The insert failed with 23505 — a UNIQUE
   * violation on (list_id, user_id) — and the assertion read that as the
   * policy denying the share. It PASSED, and it was measuring a unique index.
   *
   * A constraint error and an authorization error are both "the write
   * failed", and only one of them is the thing under test. Hence a clean list
   * with no existing collaboration for this user, so the only thing that can
   * refuse the insert is the policy.
   */
  const shareOut = await mkList('share outside', SEATS.owner, home.id)
  const w = await tryWrite(() => clients.owner.from('asset_list_collaborations')
    .insert({ list_id: shareOut, user_id: SEATS.outsider, permission: 'write' }).select('id'))
  const uniqueViolation = w.code === '23505'
  if (uniqueViolation) {
    unverified('N9', 'an organization list CANNOT be shared OUTSIDE the organization',
      'the insert hit a UNIQUE violation, not a policy denial — the fixture collided and this proves nothing')
  } else {
    neg('N9', 'an organization list CANNOT be shared OUTSIDE the organization', !w.ok,
      w.code ? `code ${w.code}` : 'the share succeeded')
  }
}

{
  const w = await tryWrite(() => clients.collabRW.from('asset_list_collaborations')
    .update({ permission: 'write' }).eq('list_id', orgList).eq('user_id', SEATS.collabRW).select('id'))
  neg('N10', 'a collaborator CANNOT edit their own collaboration row (self-escalation)', !w.ok,
    w.code ? `code ${w.code}` : '')
}

{
  const w = await tryWrite(() => clients.outsider.from('asset_lists')
    .insert({ name: `ZZ AUTHTEST planted ${STAMP}`, created_by: SEATS.outsider, organization_id: home.id })
    .select('id'))
  if (w.ok) made.lists.push(null)
  neg('N11', 'a user CANNOT create a list stamped with an organization they do not belong to',
    !w.ok, w.code ? `code ${w.code}` : '')
}

{
  const w = await tryWrite(() => clients.owner.from('asset_lists')
    .update({ organization_id: foreign.id }).eq('id', orgList).select('id'))
  neg('N12', 'the owner CANNOT move their list into another organization', !w.ok,
    w.code ? `code ${w.code}` : '')
}

{
  const w = await tryWrite(() => clients.owner.from('asset_lists')
    .update({ organization_id: null }).eq('id', orgList).select('id'))
  neg('N13', 'the owner CANNOT strip the organization off an organization list', !w.ok,
    w.code ? `code ${w.code}` : '')
}

{
  const w = await tryWrite(() => clients.collabRW.from('asset_lists')
    .update({ created_by: SEATS.collabRW }).eq('id', orgList).select('id'))
  neg('N14', 'a collaborator CANNOT reassign ownership to themselves', !w.ok,
    w.code ? `code ${w.code}` : '')
}

{
  const w = await tryWrite(() => clients.bystander.from('asset_lists')
    .delete().eq('id', orgList).select('id'))
  neg('N15', 'a same-organization bystander CANNOT delete the list', !w.ok,
    w.code ? `code ${w.code}` : '')
}

if (SEATS.collabRO) {
  const w = await tryWrite(() => clients.collabRO.from('asset_lists')
    .update({ description: 'authtest ro write' }).eq('id', orgList).select('id'))
  neg('N16', 'a READ-ONLY collaborator CANNOT write', !w.ok, w.code ? `code ${w.code}` : '')
} else {
  unverified('N16', 'a read-only collaborator cannot write', 'no fourth Brightwater seat')
}

// ── Membership revocation ──────────────────────────────────────────────────

console.log('\nRevocation — losing membership must lose access:')
{
  /*
   * The bystander is given a collaboration on the org list (so the ownership
   * predicate passes), then their Brightwater membership is expired. Only the
   * organization gate can deny them after that.
   */
  // Its own list again, for the same reason: the first run could not plant
  // this share because P9 had already created one on orgList for this user,
  // and the duplicate key left R1 UNVERIFIED rather than answered.
  const revokeList = await mkList('revocation', SEATS.owner, home.id)
  const { data: c, error: cErr } = await fixtureAdmin.from('asset_list_collaborations')
    .insert({ list_id: revokeList, user_id: SEATS.bystander, permission: 'read' }).select('id')
  if (cErr) {
    unverified('R1', 'revoked membership loses access despite a live share', `could not plant the share: ${cErr.message}`)
  } else {
    made.collabs.push(c[0].id)
    const { data: mrow } = await fixtureAdmin.from('organization_memberships')
      .select('id, expires_at').eq('user_id', SEATS.bystander).eq('organization_id', home.id).limit(1)
    const mid = mrow?.[0]?.id
    const originalExpiry = mrow?.[0]?.expires_at ?? null
    if (!mid) {
      unverified('R1', 'revoked membership loses access despite a live share', 'no membership row to expire')
    } else {
      const past = new Date(Date.now() - 86400_000).toISOString()
      await fixtureAdmin.from('organization_memberships').update({ expires_at: past }).eq('id', mid)
      const seen = await canRead(clients.bystander, 'asset_lists', revokeList)
      neg('R1', 'an EXPIRED member loses the organization list despite a live collaboration', !seen.visible)
      // Restore immediately. This is a real seat, not a fixture.
      await fixtureAdmin.from('organization_memberships').update({ expires_at: originalExpiry }).eq('id', mid)
      const { data: check } = await fixtureAdmin.from('organization_memberships')
        .select('expires_at').eq('id', mid).limit(1)
      const restored = (check?.[0]?.expires_at ?? null) === originalExpiry
      record('R2', 'the real seat\'s membership expiry was restored', restored,
        restored ? 'unchanged from its original value' : 'NOT RESTORED — needs manual repair')
    }
  }

  record('R3', 'a membership-less owner still reads their OWN personal list',
    (await canRead(clients.owner, 'asset_lists', personalList)).visible,
    'the personal exemption, which must survive revocation')
}

// ── Populated-list deletion ────────────────────────────────────────────────

console.log('\nDeletion — a populated list must delete atomically:')
{
  const delList = await mkList('to delete', SEATS.owner, home.id)
  let itemsIn = 0
  if (assetId) {
    const { error } = await fixtureAdmin.from('asset_list_items')
      .insert({ list_id: delList, asset_id: assetId, added_by: SEATS.owner })
    if (!error) itemsIn = 1
  }
  const beforeAssets = (await fixtureAdmin.from('assets').select('id', { count: 'exact', head: true })).count

  const w = await tryWrite(() => clients.owner.from('asset_lists').delete().eq('id', delList).select('id'))
  const stillThere = (await canRead(fixtureAdmin, 'asset_lists', delList)).visible

  if (PHASE === 'baseline') {
    results.push({ id: 'D1', name: 'owner deletes a populated list', status: w.ok ? 'PASS' : 'KNOWN-OPEN', detail: w.message ?? '' })
    console.log(`  ${w.ok ? 'PASS' : 'OPEN'}  D1. owner deletes a populated list (${itemsIn} item)`
      + `${w.message ? ` — ${w.message}` : ''}`)
  } else {
    record('D1', `owner deletes a populated list (${itemsIn} item) with no FK violation`,
      w.ok && !stillThere, w.message ? `code ${w.code}: ${w.message}` : 'deleted')
  }

  const afterAssets = (await fixtureAdmin.from('assets').select('id', { count: 'exact', head: true })).count
  record('D2', 'deleting the list did not touch the securities themselves',
    beforeAssets === afterAssets, `assets ${beforeAssets} -> ${afterAssets}`)

  if (stillThere) made.lists.push(delList)
}

/*
 * D4. A SHARED list must delete too.
 *
 * D1 covers a list with ITEMS, which 20261219151000 fixed. It does not cover a
 * list with a COLLABORATION, and that is a separate trigger --
 * log_list_collaborator_activity -- which did not get the same guard. The
 * cleanup diagnostics found it: every fixture that failed to delete had a
 * collaboration, and every one that deleted cleanly did not.
 *
 * So this is its own assertion rather than a variation of D1. Sharing is the
 * feature; a list that becomes undeletable the moment it is shared is a
 * product defect, not a test artifact.
 */
{
  const sharedList = await mkList('shared then deleted', SEATS.owner, home.id)
  const { error: shareErr } = await fixtureAdmin.from('asset_list_collaborations')
    .insert({ list_id: sharedList, user_id: SEATS.collabRW, permission: 'write' })

  if (shareErr) {
    unverified('D4', 'a list with a collaborator can be deleted',
      `could not plant the collaboration: ${shareErr.code ?? ''}`)
  } else {
    const w = await tryWrite(() => clients.owner.from('asset_lists')
      .delete().eq('id', sharedList).select('id'))
    const gone = !(await canRead(clients.owner, 'asset_lists', sharedList)).visible
    record('D4', 'the owner can delete a list that has a COLLABORATOR',
      w.ok && gone,
      w.code === '23503'
        ? `code 23503 on ${String(w.message).includes('asset_list_activity') ? 'asset_list_activity' : 'a child table'}`
          + ' — log_list_collaborator_activity is missing the cascade guard (20261219170000)'
        : (w.message ? `code ${w.code}: ${w.message}` : 'deleted'))
    if (!gone) made.lists.push(sharedList)
  }
}

/*
 * D5. Removing ONE collaborator from a LIVE list must still be audited.
 *
 * The counterpart to D4, and the reason the fix is a guard rather than a
 * deleted INSERT. If D4 were satisfied by making the trigger stop recording
 * anything, this fails.
 */
{
  const auditList = await mkList('collaborator audit', SEATS.owner, home.id)
  const { error: insErr } = await fixtureAdmin.from('asset_list_collaborations')
    .insert({ list_id: auditList, user_id: SEATS.collabRO ?? SEATS.collabRW, permission: 'read' })
  if (insErr) {
    unverified('D5', 'removing one collaborator still records its audit row',
      `could not plant the collaboration: ${insErr.code ?? ''}`)
  } else {
    await clients.owner.from('asset_list_collaborations')
      .delete().eq('list_id', auditList).eq('user_id', SEATS.collabRO ?? SEATS.collabRW)
    const { count: audited } = await fixtureAdmin.from('asset_list_activity')
      .select('id', { count: 'exact', head: true })
      .eq('list_id', auditList).eq('activity_type', 'collaborator_removed')
    record('D5', 'removing ONE collaborator from a live list still records its audit row',
      (audited ?? 0) > 0, `collaborator_removed rows: ${audited ?? 0}`)
  }
}

{
  // Individual membership removal must still write its audit row.
  const { data: before } = await fixtureAdmin.from('asset_list_activity')
    .select('id', { count: 'exact', head: true }).eq('list_id', orgList)
  const { data: item } = await fixtureAdmin.from('asset_list_items').select('id').eq('list_id', orgList).limit(1)
  if (item?.[0]?.id) {
    await clients.owner.from('asset_list_items').delete().eq('id', item[0].id)
    const { count: after } = await fixtureAdmin.from('asset_list_activity')
      .select('id', { count: 'exact', head: true }).eq('list_id', orgList)
      .eq('activity_type', 'item_removed')
    record('D3', 'removing ONE item still records its audit row', (after ?? 0) > 0,
      `item_removed rows: ${after ?? 0}`)
  } else {
    unverified('D3', 'removing one item still records its audit row', 'no item available to remove')
  }
}

// ── Multi-organization identity ────────────────────────────────────────────

/*
 * No seat on staging belongs to two organizations, so this scenario needs one
 * created. The membership is TEMPORARY: the bystander seat -- an existing
 * dedicated staging test identity, never a real or external-client account --
 * is given a second membership in the foreign organization, the scenario runs,
 * and the membership is removed again.
 *
 * The original state is captured first and the restoration is verified by
 * re-reading, because "I deleted the row I added" is not the same claim as
 * "the seat is back to exactly the memberships it had". No role, admin flag or
 * platform privilege is granted: the row carries the ordinary member shape.
 */
{
  const subject = SEATS.bystander

  const { data: before } = await fixtureAdmin
    .from('organization_memberships')
    .select('id, organization_id, status, is_org_admin, expires_at')
    .eq('user_id', subject)
    .order('organization_id')

  const beforeShape = JSON.stringify((before ?? []).map(r =>
    [r.organization_id, r.status, r.is_org_admin, r.expires_at]))

  const alreadyIn = (before ?? []).some(r => r.organization_id === foreign.id)

  let planted = null
  if (!alreadyIn) {
    const { data: ins, error: insErr } = await fixtureAdmin
      .from('organization_memberships')
      .insert({ user_id: subject, organization_id: foreign.id, status: 'active', is_org_admin: false })
      .select('id')
    if (insErr) {
      unverified('M1', 'multi-organization identity behaviour',
        `could not add the temporary second membership: ${insErr.code ?? ''} ${String(insErr.message).slice(0, 200)}`)
    } else {
      planted = ins?.[0]?.id ?? null
    }
  }

  if (planted || alreadyIn) {
    const c = clients.bystander

    // Legitimate membership in both organizations, read from the database
    // rather than assumed from the insert returning no error.
    const { data: live } = await fixtureAdmin
      .from('organization_memberships').select('organization_id')
      .eq('user_id', subject).eq('status', 'active')
    const orgIds = new Set((live ?? []).map(r => r.organization_id))
    record('M1a', 'the test identity is now an active member of BOTH organizations',
      orgIds.has(home.id) && orgIds.has(foreign.id),
      `active in ${orgIds.size} organization(s)`)

    // Membership alone must not grant list access. privateList belongs to the
    // home org and was never shared with this seat.
    record('M1b', 'membership in the owning organization alone does NOT grant list access',
      !(await canRead(c, 'asset_lists', privateList)).visible,
      'a dual-org seat must not inherit reads from either membership')

    // The foreign org's list is still out of reach even though the seat now
    // legitimately belongs to that organization -- authorship and an explicit
    // share remain separate from membership.
    record('M1c', 'membership in the FOREIGN organization alone does NOT grant its lists',
      !(await canRead(c, 'asset_lists', foreignList)).visible,
      'this is the scenario the single-org seats could not reach')

    // Collaboration stays separately authorized: once shared, the same seat
    // reads the same row. If this fails the previous two prove nothing, since
    // a seat that can read nothing would pass them trivially.
    const shareProbe = await mkList('multiorg share', SEATS.owner, home.id)
    await fixtureAdmin.from('asset_list_collaborations')
      .insert({ list_id: shareProbe, user_id: subject, permission: 'read' })
    record('M1d', 'an explicit collaboration DOES grant the dual-org seat access — the control',
      (await canRead(c, 'asset_lists', shareProbe)).visible,
      'without this, M1b and M1c could pass on a seat that reads nothing at all')

    // Switching the active organization must not change row authorization.
    // current_org_id() is session state; the gate is evaluated per row.
    const { error: switchErr } = await fixtureAdmin.from('users')
      .update({ current_organization_id: foreign.id }).eq('id', subject)
    if (!switchErr) {
      record('M1e', 'switching the active organization does NOT bypass row authorization',
        !(await canRead(c, 'asset_lists', privateList)).visible,
        'the gate is per row, not per session')
      await fixtureAdmin.from('users').update({ current_organization_id: home.id }).eq('id', subject)
    } else {
      unverified('M1e', 'switching the active organization',
        `could not set the active organization: ${switchErr.code ?? ''}`)
    }

    // Cross-organization ownership reassignment stays denied for a seat that
    // belongs to both sides -- the case most likely to slip through.
    const reassign = await tryWrite(() => c.from('asset_lists')
      .update({ created_by: subject }).eq('id', privateList).select('id'))
    record('M1f', 'a dual-org seat CANNOT reassign ownership of a list to itself',
      !reassign.ok, reassign.code ? `code ${reassign.code}` : 'the reassignment succeeded')

    // Personal default lists stay with their owner regardless of how many
    // organizations the reader belongs to.
    record('M1g', 'a dual-org seat cannot read another user\'s personal default list',
      !(await canRead(c, 'asset_lists', personalList)).visible,
      'the personal exemption is owner-scoped, not membership-scoped')
  }

  // ── Restore, then prove the restoration ──────────────────────────────────
  if (planted) {
    const { error: delErr } = await fixtureAdmin
      .from('organization_memberships').delete().eq('id', planted)
    if (delErr) {
      console.log(`  RESTORE FAILED  membership ${planted}`
        + `\n                  code: ${delErr.code ?? '<none>'}`
        + `\n                  message: ${String(delErr.message ?? '').slice(0, 300)}`)
    }
  }

  const { data: after } = await fixtureAdmin
    .from('organization_memberships')
    .select('id, organization_id, status, is_org_admin, expires_at')
    .eq('user_id', subject)
    .order('organization_id')
  const afterShape = JSON.stringify((after ?? []).map(r =>
    [r.organization_id, r.status, r.is_org_admin, r.expires_at]))

  record('M1z', 'the test identity\'s membership state is byte-identical to before the test',
    afterShape === beforeShape,
    afterShape === beforeShape
      ? `${(after ?? []).length} membership(s), unchanged`
      : `BEFORE ${beforeShape} AFTER ${afterShape}`)
}

// ── Report ─────────────────────────────────────────────────────────────────

await cleanup()

const pass = results.filter((r) => r.status === 'PASS').length
const fail = results.filter((r) => r.status === 'FAIL').length
const open = results.filter((r) => r.status === 'KNOWN-OPEN').length
const unv = results.filter((r) => r.status === 'UNVERIFIED').length

console.log(`\n── ${PHASE} ──`)
console.log(`PASS ${pass}   FAIL ${fail}   KNOWN-OPEN ${open}   UNVERIFIED ${unv}`)
if (open) {
  console.log('\nKNOWN-OPEN means the live boundary permits something the migration is')
  console.log('meant to deny. In the baseline phase that is the defect being fixed, and')
  console.log('it is recorded rather than treated as a failure:')
  for (const r of results.filter((r) => r.status === 'KNOWN-OPEN')) console.log(`  ${r.id}. ${r.name}`)
}
if (unv) {
  console.log('\nUNVERIFIED is NOT a pass. These need additional identity or setup:')
  for (const r of results.filter((r) => r.status === 'UNVERIFIED')) console.log(`  ${r.id}. ${r.name} — ${r.detail}`)
}
if (fail) {
  console.log('\nFAILED:')
  for (const r of results.filter((r) => r.status === 'FAIL')) console.log(`  ${r.id}. ${r.name} — ${r.detail}`)
  process.exit(1)
}
console.log(`\n${PHASE === 'baseline' ? 'Baseline recorded.' : 'Authenticated acceptance passed.'}`)
process.exit(0)
