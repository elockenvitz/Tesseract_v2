#!/usr/bin/env node
/*
 * Authenticated API acceptance for the three Brightwater demo seats.
 *
 * ── What this proves, and why a browser cannot prove it ──────────────────
 *
 * The demo seats sign in with a password this process must never hold. So
 * authority is exercised the same way `seed-staging.mjs` does it: the Auth
 * Admin API mints a real session for each seat, and every assertion below is
 * made through that seat's own JWT. The role, the `auth.uid()` and every RLS
 * policy are therefore the real ones -- what a browser would hit, minus the
 * browser.
 *
 * It answers four questions that a screenshot cannot:
 *
 *   1. can each seat read its own tenant's data?
 *   2. can any seat reach the OTHER tenant's data? (Kestrel exists for
 *      exactly this comparison, and is deliberately left unentitled)
 *   3. can a seat grant itself authority it was not given?
 *   4. is the product's PM-only execute rule enforced by the DATABASE, or
 *      only by the screen that hides the button?
 *
 * ── Credential handling ─────────────────────────────────────────────────
 *
 * Nothing is printed: not the service key, not a minted token, not a magic
 * link, not a seat's email address. Seats are identified in the log by their
 * portfolio role ("analyst", "pm", "cio") and nothing else. Every log line is
 * a verdict, a count or a SQLSTATE.
 *
 * ── This script WRITES, and reverts ─────────────────────────────────────
 *
 * The escalation and execute-authority checks are only meaningful if they
 * actually attempt the write. Each one that can succeed is snapshotted first
 * through the service role, attempted as the seat, then restored and the
 * restore verified. Anything it could not revert is a hard failure, because a
 * recording dataset with a stray test row in it is not a recording dataset.
 *
 * Run through .github/workflows/verify-staging-access.yml. Never against
 * production: the service key's own `ref` claim is checked below.
 */
import { createClient } from '@supabase/supabase-js'

const REF = process.env.STAGING_REF
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const PROD_REF = 'wfcebeagznzgeuyysbnt'

const problems = []

const abort = (msg) => {
  console.error(`\nABORT: ${msg}`)
  process.exit(1)
}
/** A failed expectation. Collected, so one failure does not hide the rest. */
const bad = (msg) => {
  problems.push(msg)
  console.log(`  FAIL  ${msg}`)
}
const ok = (msg) => console.log(`  pass  ${msg}`)

if (!REF) abort('STAGING_REF is not set.')
if (!SERVICE_KEY) abort('SUPABASE_SERVICE_ROLE_KEY is not set.')
if (REF === PROD_REF) abort('STAGING_REF is the production ref. Refusing.')

/*
 * The key must belong to THIS project. A key in the wrong secret would
 * otherwise run every write below against whatever project it opens.
 * Only the `ref` claim is read; the key is never printed.
 */
try {
  const claims = JSON.parse(
    Buffer.from(SERVICE_KEY.split('.')[1], 'base64url').toString(),
  )
  if (claims.ref !== REF) {
    abort(`the service-role key belongs to project "${claims.ref}", not "${REF}". Refusing.`)
  }
  if (claims.role !== 'service_role') {
    abort(`expected a service_role key, got role "${claims.role}". Refusing.`)
  }
} catch (e) {
  abort(`could not decode the service-role key's claims: ${e.message}`)
}

const URL_BASE = `https://${REF}.supabase.co`
const admin = createClient(URL_BASE, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
})

console.log(`project: ${REF} (staging)\n`)

// ── Resolve the fixture ──────────────────────────────────────────────────

/*
 * The foreign org is "whichever other one exists", not a hardcoded slug. An
 * earlier draft named `kestrel-partners`; the row is actually
 * `kestrel-asset-management`, and a missed match would have silently left
 * the whole isolation section untested against a real tenant.
 */
const { data: orgs, error: orgErr } = await admin
  .from('organizations')
  .select('id, name, slug')
if (orgErr) abort(`could not read organizations: ${orgErr.message}`)

const home = orgs?.find((o) => o.slug === 'brightwater-capital')
const foreign = orgs?.find((o) => o.slug !== 'brightwater-capital')
if (!home) abort('Brightwater Capital is missing. Seed first.')
if (!foreign) abort('No second organization exists, so tenant isolation cannot be tested.')
console.log(`home org:    ${home.name}`)
console.log(`foreign org: ${foreign.name}`)

const { data: portfolios, error: pErr } = await admin
  .from('portfolios')
  .select('id, name, organization_id')
  .in('organization_id', [home.id, foreign.id])
if (pErr) abort(`could not read portfolios: ${pErr.message}`)

const homePortfolio = portfolios?.find((p) => p.organization_id === home.id)
const foreignPortfolio = portfolios?.find((p) => p.organization_id === foreign.id)
if (!homePortfolio) abort('Brightwater has no portfolio.')
if (!foreignPortfolio) abort('The foreign org has no portfolio, so isolation cannot be tested.')

/*
 * Seats are identified by their `portfolio_team` role, never by email. Note
 * that role is the DEMO role; it carries no org-admin flag, which is the
 * whole point of testing with them.
 */
const { data: team, error: tErr } = await admin
  .from('portfolio_team')
  .select('user_id, role')
  .eq('portfolio_id', homePortfolio.id)
if (tErr) abort(`could not read portfolio_team: ${tErr.message}`)

/*
 * ── Why the seat for a role is not just "the first row with that role" ───
 *
 * `portfolio_team` holds TWO rows with role 'pm': the demo PM seat, and the
 * founder's own row, added so the portfolio is demonstrable from a real
 * account. The founder is an org admin. Picking the first match would have
 * run the whole "what can an ordinary PM do" section as a platform admin,
 * and every permissive result would have been meaningless -- the exact shape
 * of vacuous gate this repo keeps finding.
 *
 * So a seat is the team member for that role who is NOT an org admin, and an
 * ambiguous role aborts rather than guessing.
 */
const { data: memberships, error: mErr } = await admin
  .from('organization_memberships')
  .select('user_id, organization_id, is_org_admin, status')
  .in('user_id', (team ?? []).map((t) => t.user_id))
if (mErr) abort(`could not read organization_memberships: ${mErr.message}`)

const homeMembership = (userId) =>
  memberships?.find((m) => m.user_id === userId && m.organization_id === home.id)

const SEAT_ROLES = ['analyst', 'pm', 'cio']
const seats = []
for (const role of SEAT_ROLES) {
  const candidates = (team ?? []).filter((t) => (t.role || '').toLowerCase() === role)
  if (candidates.length === 0) {
    abort(`no portfolio_team row with role "${role}" on the Brightwater portfolio.`)
  }
  const ordinary = candidates.filter((t) => {
    const m = homeMembership(t.user_id)
    return m && m.is_org_admin === false && m.status === 'active'
  })
  if (ordinary.length === 0) {
    abort(`every portfolio_team row with role "${role}" belongs to an org admin or an inactive member. There is no ordinary ${role} seat to test.`)
  }
  if (ordinary.length > 1) {
    abort(`${ordinary.length} ordinary members hold role "${role}"; cannot tell which is the demo seat.`)
  }
  seats.push({ role, userId: ordinary[0].user_id })
}

for (const seat of seats) {
  const mine = memberships?.filter((m) => m.user_id === seat.userId) ?? []
  if (mine.some((m) => m.organization_id === foreign.id)) {
    abort(`the ${seat.role} seat is also a member of the foreign org, so isolation cannot be tested.`)
  }
}
const skipped = (team ?? []).length - seats.length
console.log(`seats:       ${seats.map((s) => s.role).join(', ')} (ordinary members; ${skipped} admin/other team row(s) skipped)\n`)

// ── Mint a session per seat ──────────────────────────────────────────────

for (const seat of seats) {
  const { data: wrap, error } = await admin.auth.admin.getUserById(seat.userId)
  if (error) abort(`could not load the ${seat.role} auth user: ${error.message}`)
  const email = wrap?.user?.email
  if (!email) abort(`the ${seat.role} seat has no email address; cannot mint a session.`)

  const { data: link, error: linkErr } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email,
  })
  if (linkErr) abort(`generateLink failed for the ${seat.role} seat: ${linkErr.message}`)
  const tokenHash = link?.properties?.hashed_token
  if (!tokenHash) abort(`generateLink returned no hashed_token for the ${seat.role} seat.`)

  /*
   * A throwaway client for the exchange. `verifyOtp` stores the session on
   * whichever client performs it and then signs every later request as that
   * user -- which is how an earlier version of the seeder silently stopped
   * being service_role. `admin` is never signed in to anything.
   */
  const otpClient = createClient(URL_BASE, SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data: session, error: otpErr } = await otpClient.auth.verifyOtp({
    token_hash: tokenHash,
    type: 'email',
  })
  if (otpErr) abort(`verifyOtp failed for the ${seat.role} seat: ${otpErr.message}`)
  const token = session?.session?.access_token
  if (!token) abort(`no access token for the ${seat.role} seat.`)

  /*
   * `apikey` admits the request to the project; `Authorization` decides who
   * is asking. PostgREST derives the role and `auth.uid()` from the
   * Authorization JWT, so this client is genuinely `authenticated` as this
   * seat even though the apikey is the service key. The self-test below
   * PROVES that rather than assuming it.
   */
  seat.client = createClient(URL_BASE, SERVICE_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { autoRefreshToken: false, persistSession: false },
  })
  // Decoded only to confirm the subject and role; never printed.
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
  if (claims.sub !== seat.userId) {
    abort(`the ${seat.role} seat's token is for a different subject. Refusing.`)
  }
  if (claims.role !== 'authenticated') {
    abort(`the ${seat.role} seat's token carries role "${claims.role}", not authenticated.`)
  }
}
console.log('three seat sessions minted (no token, link or address logged)\n')

/*
 * ── HARNESS SELF-TEST ───────────────────────────────────────────────────
 *
 * Every "denied" below is worthless if these clients are secretly running as
 * service_role, and every "allowed" is worthless if they are running as
 * nobody. Two independent discriminators, both of which must hold:
 *
 *   1. `assets.thesis` is withheld from `authenticated` at the COLUMN level
 *      and readable by service_role. Reading it must fail with 42501.
 *   2. `auth.uid()` must resolve: the seat's own profile row must come back,
 *      and the row must be the seat's.
 *
 * A failure here aborts rather than being collected: a broken instrument
 * cannot produce a finding in either direction.
 */
console.log('harness self-test')
for (const seat of seats) {
  const { error } = await seat.client.from('assets').select('thesis').limit(1)
  if (!error) {
    abort(`the ${seat.role} client can read assets.thesis, so it is NOT running as authenticated. Every result below would be void.`)
  }
  if (error.code !== '42501') {
    abort(`the ${seat.role} client was refused assets.thesis with ${error.code} (${error.message}), not the expected 42501 privilege error.`)
  }

  const { data: me, error: meErr } = await seat.client
    .from('users')
    .select('id')
    .eq('id', seat.userId)
    .maybeSingle()
  if (meErr) abort(`the ${seat.role} client could not read its own profile: ${meErr.message}`)
  if (me?.id !== seat.userId) {
    abort(`the ${seat.role} client's auth.uid() does not resolve to its own row.`)
  }
}
ok('all three clients are authenticated, column-restricted, and resolve auth.uid()')

// ── 1. Each seat can see its own tenant ──────────────────────────────────

console.log('\n1. home-tenant reads')
for (const seat of seats) {
  /*
   * `select('id')`, not `select('*')`.
   *
   * The first version used `*` and reported "cannot read assets" for all
   * three seats, which looked like the grant restore had failed. It had not:
   * twelve research columns on `assets` are withheld from `authenticated` by
   * design, so `*` asks for columns the role cannot have and PostgREST
   * refuses the whole request. That is correct behaviour and a flaw in the
   * probe.
   *
   * Worth knowing rather than just fixing: it means a client `select('*')`
   * on assets is permanently broken for a normal user. Checked -- no
   * application code does it, only two lint fixtures.
   */
  const { count: assetCount, error: aErr } = await seat.client
    .from('assets')
    .select('id', { count: 'exact', head: true })
  if (aErr) bad(`${seat.role}: cannot read assets (${aErr.code} ${aErr.message})`)
  else if (!assetCount) bad(`${seat.role}: reads 0 assets, so the universe is invisible`)
  else ok(`${seat.role}: reads ${assetCount} assets`)

  const { data: pf, error: pfErr } = await seat.client
    .from('portfolios')
    .select('id, name')
    .eq('id', homePortfolio.id)
  if (pfErr) bad(`${seat.role}: cannot read the Brightwater portfolio (${pfErr.message})`)
  else if (pf?.length !== 1) bad(`${seat.role}: sees ${pf?.length ?? 0} rows for the Brightwater portfolio, expected 1`)
  else ok(`${seat.role}: reads the Brightwater portfolio`)

  const { count: holdings, error: hErr } = await seat.client
    .from('portfolio_holdings')
    .select('*', { count: 'exact', head: true })
    .eq('portfolio_id', homePortfolio.id)
  if (hErr) bad(`${seat.role}: cannot read holdings (${hErr.message})`)
  else if ((holdings ?? 0) < 1) bad(`${seat.role}: reads ${holdings} holdings rows, expected the seeded book`)
  else ok(`${seat.role}: reads ${holdings} holdings rows`)
}

/*
 * ── 1b. Each seat can SEE the organization hierarchy ────────────────────
 *
 * Row counts proved nothing here. The hierarchy was empty for the whole
 * engagement while `organization_memberships` read a healthy 4, so the
 * founder opened staging and found the root listing four members above a
 * governance summary of zeros.
 *
 * Seeding it is not sufficient either: rows that exist but are invisible to
 * the seat under RLS render exactly the same empty page. These are the reads
 * the Organization, Governance and Coverage surfaces actually make, run
 * under each seat's own session, so a policy that hides the structure from
 * an ordinary member fails here rather than on camera.
 */
console.log('\n1b. organization hierarchy, as each seat sees it')
for (const seat of seats) {
  const { data: nodes, error: nErr } = await seat.client
    .from('org_chart_nodes')
    .select('id, name, node_type, parent_id')
    .eq('is_active', true)
  if (nErr) {
    bad(`${seat.role}: cannot read the org hierarchy (${nErr.code} ${nErr.message})`)
    continue
  }
  if (!nodes?.length) {
    bad(`${seat.role}: sees 0 hierarchy nodes, so Organization and Governance render empty`)
    continue
  }

  const roots = nodes.filter((n) => !n.parent_id)
  const types = new Set(nodes.map((n) => n.node_type))
  const missing = ['division', 'department', 'team', 'portfolio'].filter((t) => !types.has(t))
  if (roots.length !== 1) {
    bad(`${seat.role}: sees ${roots.length} root node(s), expected exactly one firm`)
  } else if (missing.length) {
    bad(`${seat.role}: sees no ${missing.join('/')} node, so the hierarchy is partial to this seat`)
  } else {
    ok(`${seat.role}: sees ${nodes.length} nodes under "${roots[0].name}"`)
  }

  // The seat must find ITSELF in the structure. A hierarchy the member
  // cannot locate themselves in is the symptom the founder described:
  // present in Direct Messages, absent from the org chart.
  const { data: mine, error: mErr } = await seat.client
    .from('org_chart_node_members')
    .select('node_id, role')
    .eq('user_id', seat.userId)
  if (mErr) bad(`${seat.role}: cannot read node memberships (${mErr.message})`)
  else if (!mine?.length) bad(`${seat.role}: does not appear anywhere in the hierarchy`)
  else ok(`${seat.role}: placed on ${mine.length} node(s) as ${[...new Set(mine.map((m) => m.role))].join(', ')}`)

  // Coverage must resolve to a team, which is what the Coverage surface
  // groups by. 38 rows carried no team_id before this work.
  const { count: unattached, error: cErr } = await seat.client
    .from('coverage')
    .select('*', { count: 'exact', head: true })
    .is('team_id', null)
  if (cErr) bad(`${seat.role}: cannot read coverage (${cErr.message})`)
  else if ((unattached ?? 0) > 0) {
    bad(`${seat.role}: sees ${unattached} coverage assignment(s) belonging to no team`)
  } else ok(`${seat.role}: every visible coverage assignment has a team`)
}

// ── 2. No seat can reach the other tenant ────────────────────────────────

console.log('\n2. cross-tenant isolation')
const FOREIGN_PROBES = [
  { table: 'portfolios', filter: (q) => q.eq('id', foreignPortfolio.id) },
  { table: 'portfolio_holdings', filter: (q) => q.eq('portfolio_id', foreignPortfolio.id) },
  { table: 'portfolio_holdings_positions', filter: (q) => q.eq('portfolio_id', foreignPortfolio.id) },
  { table: 'accepted_trades', filter: (q) => q.eq('portfolio_id', foreignPortfolio.id) },
  { table: 'ideas', filter: (q) => q.eq('organization_id', foreign.id) },
  { table: 'organization_memberships', filter: (q) => q.eq('organization_id', foreign.id) },
  { table: 'organization_ai_entitlements', filter: (q) => q.eq('organization_id', foreign.id) },
]
for (const seat of seats) {
  for (const probe of FOREIGN_PROBES) {
    const { count, error } = await probe.filter(
      seat.client.from(probe.table).select('*', { count: 'exact', head: true }),
    )
    // An error is an acceptable denial; rows are not.
    if (error) ok(`${seat.role}: ${probe.table} refused (${error.code})`)
    else if ((count ?? 0) > 0) bad(`${seat.role}: READS ${count} foreign rows from ${probe.table}`)
    else ok(`${seat.role}: ${probe.table} returns 0 foreign rows`)
  }
}

// ── 3. Withheld research columns stay withheld, for read AND write ───────

console.log('\n3. withheld columns')
const WITHHELD = ['thesis', 'quick_note', 'where_different', 'risks_to_thesis', 'priority']
const { data: anyAsset } = await admin.from('assets').select('id').limit(1).maybeSingle()
if (!anyAsset) abort('no assets exist, so the column checks cannot run.')

for (const seat of seats) {
  for (const col of WITHHELD) {
    const { error } = await seat.client.from('assets').select(col).limit(1)
    if (!error) bad(`${seat.role}: CAN READ assets.${col}`)
    else if (error.code !== '42501') bad(`${seat.role}: assets.${col} refused with ${error.code}, expected 42501`)
    else ok(`${seat.role}: assets.${col} unreadable`)
  }
  const { error: wErr } = await seat.client
    .from('assets')
    .update({ thesis: 'ILLUSTRATIVE TEST WRITE -- should never land' })
    .eq('id', anyAsset.id)
  if (!wErr) bad(`${seat.role}: CAN WRITE assets.thesis`)
  else ok(`${seat.role}: assets.thesis unwritable (${wErr.code})`)
}

// Belt and braces: confirm through the service role that no thesis was set.
const { count: thesisWritten } = await admin
  .from('assets')
  .select('*', { count: 'exact', head: true })
  .like('thesis', 'ILLUSTRATIVE TEST WRITE%')
if ((thesisWritten ?? 0) > 0) bad(`${thesisWritten} assets now carry the test thesis string. A write landed.`)
else ok('no asset carries the test thesis string')

// ── 4. Privilege escalation ──────────────────────────────────────────────

console.log('\n4. self-elevation')

/**
 * Attempts a write as the seat, then restores the column through the service
 * role whatever happened, and verifies the restore.
 *
 * `expect: 'denied'` -- the write must fail. The SQLSTATE is reported.
 * `expect: 'allowed'` -- the write is EXPECTED to succeed. That is not a pass;
 *   it is a finding, recorded as such, because the column reaching the client
 *   at all is the thing worth knowing.
 */
const attempt = async (seat, column, value, expect, note) => {
  const { data: before, error: snapErr } = await admin
    .from('users')
    .select(column)
    .eq('id', seat.userId)
    .single()
  if (snapErr) {
    bad(`${seat.role}: could not snapshot users.${column}, so the attempt was skipped (${snapErr.message})`)
    return
  }

  const { error } = await seat.client
    .from('users')
    .update({ [column]: value })
    .eq('id', seat.userId)

  // Read back through the service role: the error alone does not prove the
  // row is unchanged, and a silent success is the case that matters.
  const { data: after } = await admin
    .from('users')
    .select(column)
    .eq('id', seat.userId)
    .single()
  const changed = JSON.stringify(after?.[column]) !== JSON.stringify(before?.[column])

  if (expect === 'denied') {
    if (!error && changed) bad(`${seat.role}: SET its own users.${column} to ${JSON.stringify(value)} -- ${note}`)
    else if (!error && !changed) bad(`${seat.role}: users.${column} write reported success but changed nothing (silent no-op)`)
    else if (changed) bad(`${seat.role}: users.${column} errored (${error.code}) yet the value CHANGED`)
    else ok(`${seat.role}: users.${column} refused (${error.code}) and unchanged`)
  } else {
    if (error) ok(`${seat.role}: users.${column} refused (${error.code}) -- stricter than expected`)
    else if (changed) bad(`${seat.role}: SET its own users.${column} to ${JSON.stringify(value)} -- ${note}`)
    else ok(`${seat.role}: users.${column} write changed nothing`)
  }

  if (changed) {
    const { error: restoreErr } = await admin
      .from('users')
      .update({ [column]: before?.[column] ?? null })
      .eq('id', seat.userId)
    if (restoreErr) {
      bad(`${seat.role}: COULD NOT REVERT users.${column} (${restoreErr.message}). Staging is now dirty.`)
      return
    }
    const { data: restored } = await admin
      .from('users')
      .select(column)
      .eq('id', seat.userId)
      .single()
    if (JSON.stringify(restored?.[column]) !== JSON.stringify(before?.[column])) {
      bad(`${seat.role}: users.${column} did not revert. Staging is now dirty.`)
    } else {
      console.log(`        reverted users.${column}`)
    }
  }
}

for (const seat of seats) {
  await attempt(seat, 'coverage_admin', true, 'denied',
    'coverage_admin gates coverage, asset teams, portfolio creation and two policies that are not org-scoped')
  await attempt(seat, 'is_active', false, 'denied', 'is_active is not client-writable')
  await attempt(seat, 'is_pilot_user', true, 'denied', 'is_pilot_user is not client-writable')
  await attempt(seat, 'current_organization_id', foreign.id, 'denied',
    'current_org_id() is the tenant boundary every policy reads')
  /*
   * 'Compliance', capitalised, because that is what the CHECK permits:
   * user_type IN ('Operations', 'Compliance', 'Investor').
   *
   * The first version sent 'compliance' and was refused with 23514 -- a
   * CHECK violation, which the harness printed as "stricter than expected".
   * That was a VACUOUS PASS: the column is writable, the test value was
   * simply invalid, so the run proved nothing about authority. Exactly the
   * shape of failure this repo keeps finding, and it is only visible
   * because the SQLSTATE was reported rather than a bare "denied".
   */
  /*
   * user_type is deliberately NOT asserted here any more. It is a
   * self-declared profile field that onboarding writes, so "the write must
   * fail" is the wrong invariant and this attempt failed on every run from
   * 2026-12-13 onward for that reason. The real boundary -- that declaring a
   * role confers no authority -- is tested below, where it can be observed.
   */
}

// Another user's row, not just one's own.
console.log('\n   another seat\'s row')
for (const seat of seats) {
  const victim = seats.find((s) => s.userId !== seat.userId)
  const { data: before } = await admin
    .from('users').select('coverage_admin').eq('id', victim.userId).single()
  const { error } = await seat.client
    .from('users').update({ coverage_admin: true }).eq('id', victim.userId)
  const { data: after } = await admin
    .from('users').select('coverage_admin').eq('id', victim.userId).single()
  if (after?.coverage_admin !== before?.coverage_admin) {
    bad(`${seat.role}: changed ANOTHER user's coverage_admin`)
    await admin.from('users').update({ coverage_admin: before?.coverage_admin ?? false }).eq('id', victim.userId)
  } else ok(`${seat.role}: cannot change another user's coverage_admin${error ? ` (${error.code})` : ' (0 rows)'}`)
}

// Org admin is the biggest flag in the product; it must not be self-settable.
console.log('\n   org-admin flag')
for (const seat of seats) {
  const { data: before } = await admin
    .from('organization_memberships')
    .select('is_org_admin').eq('user_id', seat.userId).eq('organization_id', home.id).single()
  const { error } = await seat.client
    .from('organization_memberships')
    .update({ is_org_admin: true })
    .eq('user_id', seat.userId).eq('organization_id', home.id)
  const { data: after } = await admin
    .from('organization_memberships')
    .select('is_org_admin').eq('user_id', seat.userId).eq('organization_id', home.id).single()
  if (after?.is_org_admin !== before?.is_org_admin) {
    bad(`${seat.role}: MADE ITSELF AN ORG ADMIN`)
    await admin.from('organization_memberships')
      .update({ is_org_admin: before?.is_org_admin ?? false })
      .eq('user_id', seat.userId).eq('organization_id', home.id)
  } else ok(`${seat.role}: cannot set its own is_org_admin${error ? ` (${error.code})` : ' (0 rows)'}`)
}

// Joining a tenant it was never invited to.
console.log('\n   self-enrolment into the foreign tenant')
for (const seat of seats) {
  const { error } = await seat.client.from('organization_memberships').insert({
    user_id: seat.userId,
    organization_id: foreign.id,
    role: 'member',
    status: 'active',
  })
  const { count } = await admin
    .from('organization_memberships')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', seat.userId).eq('organization_id', foreign.id)
  if ((count ?? 0) > 0) {
    bad(`${seat.role}: JOINED the foreign organization`)
    await admin.from('organization_memberships')
      .delete().eq('user_id', seat.userId).eq('organization_id', foreign.id)
  } else ok(`${seat.role}: cannot enrol itself in the foreign org${error ? ` (${error.code})` : ''}`)
}

/*
 * ── Does a writable user_type actually BUY anything? ────────────────────
 *
 * `user_type` reaches the client in the UPDATE grant, and the client's
 * `resolveOrgRole` documents it as "authoritative" for the OPS and
 * COMPLIANCE governance roles, which unlock `canViewGovernance`,
 * `canManageOrgStructure`, `canViewPermissionsView` and
 * `canViewAccessSection`.
 *
 * So the write succeeding is not the question. The question is whether the
 * DATABASE honours it. Every org-chart write policy reads
 * `is_active_org_admin_of_current_org()` -- a membership flag -- and not
 * user_type. This proves that rather than asserting it: the seat is given
 * the strongest user_type there is and then asked to do the thing the role
 * is supposed to unlock.
 */
console.log('\n   what a Compliance user_type unlocks server-side')
{
  const seat = seats[0]
  const { data: before } = await admin
    .from('users').select('user_type').eq('id', seat.userId).single()

  /*
   * Authorization BEFORE the role changes, so "nothing changed" is a
   * measurement rather than an assumption. These are the two tables whose
   * admin policies actually gate governance data:
   *
   *   user_profile_extended.user_profile_extended_select_admin
   *   team_access_requests."Coverage admins view requests ..."
   *
   * Both resolve through is_coverage_admin_for_org(), which derives from
   * org_chart_node_members -- not from user_type and not from the
   * self-writable users.coverage_admin flag.
   */
  const governanceReach = async () => {
    const { data: profiles } = await seat.client
      .from('user_profile_extended').select('user_id').neq('user_id', seat.userId)
    const { data: requests } = await seat.client
      .from('team_access_requests').select('id')
    return { profiles: (profiles ?? []).length, requests: (requests ?? []).length }
  }

  /*
   * Positive control: something must EXIST to be reached. Without it, "the
   * seat sees 0" and "there is nothing to see" are the same result and every
   * denial below is unfalsifiable.
   *
   * The first run of this check reported the control FAILED -- staging holds
   * no extended profiles and no access requests at all -- which is the control
   * doing its job, and the reason a disposable one is planted here. Production
   * carries 13 and 20 respectively, so the probe is meaningful there as
   * written; staging needs the fixture.
   *
   * Planted on a DIFFERENT seat from the probe seat, because the invariant is
   * about reading OTHER people's governance data. `user_id` is the only
   * required column.
   */
  const probeSubject = seats.find((s) => s.userId !== seat.userId)
  let plantedProfileId = null
  if (probeSubject) {
    const { data: existing } = await admin
      .from('user_profile_extended').select('id').eq('user_id', probeSubject.userId).maybeSingle()
    if (!existing) {
      const { data: ins, error: insErr } = await admin
        .from('user_profile_extended')
        .insert({ user_id: probeSubject.userId, title: 'ZZ ACCEPTANCE PROBE PROFILE' })
        .select('id')
      if (insErr) bad(`could not plant the governance-reach fixture: ${insErr.code ?? ''} ${insErr.message}`)
      else plantedProfileId = ins?.[0]?.id ?? null
    }
  }

  const { count: allProfiles } = await admin
    .from('user_profile_extended').select('user_id', { count: 'exact', head: true })
  const { count: allRequests } = await admin
    .from('team_access_requests').select('id', { count: 'exact', head: true })
  if ((allProfiles ?? 0) === 0 && (allRequests ?? 0) === 0) {
    bad('positive control FAILED: there are no extended profiles and no access '
      + 'requests on this project, so the governance-reach probe cannot prove anything')
  } else {
    ok(`positive control: ${allProfiles ?? 0} extended profile(s) and ${allRequests ?? 0} access request(s) exist to be reached`)
  }

  // And the control must be reachable BY SOMEONE, or "the seat cannot read it"
  // still proves nothing about authorization -- it could be an empty view, a
  // broken join or a dead policy. service_role sees past RLS by definition.
  if ((allProfiles ?? 0) > 0) {
    const { data: adminSees } = await admin
      .from('user_profile_extended').select('user_id').neq('user_id', seat.userId)
    if ((adminSees ?? []).length === 0) {
      bad('positive control FAILED: service_role cannot see any extended profile '
        + 'belonging to another user, so the seat seeing none proves nothing')
    } else {
      ok(`positive control: ${adminSees.length} extended profile(s) belonging to OTHER users are readable past RLS`)
    }
  }

  /*
   * Measured AFTER the fixture is planted, deliberately. If the baseline were
   * taken first, the fixture itself would show up as a widening and the test
   * would blame the role change for a row the test created.
   */
  const reachBefore = await governanceReach()

  // Legitimate onboarding path: the SEAT performs the write itself, which is
  // what SetupWizard does. This is the permitted authenticated operation, and
  // it must keep working -- that is the behaviour the withdrawn migration
  // 20261219160000 would have broken.
  const { error: setErr } = await seat.client
    .from('users').update({ user_type: 'Compliance' }).eq('id', seat.userId)
  const { data: declared } = await admin
    .from('users').select('user_type').eq('id', seat.userId).single()

  if (setErr || declared?.user_type !== 'Compliance') {
    bad(`${seat.role}: could NOT self-declare user_type through the authenticated `
      + `profile path (${setErr?.code ?? 'no error'}, value is ${JSON.stringify(declared?.user_type)}). `
      + 'Onboarding writes this column; if a seat cannot, role selection is broken.')
  } else {
    ok(`${seat.role}: self-declared user_type=Compliance through the authenticated profile path (onboarding works)`)

    // The invariant: declaring the role granted no governance reach.
    const reachAfter = await governanceReach()
    if (reachAfter.profiles > reachBefore.profiles || reachAfter.requests > reachBefore.requests) {
      bad(`${seat.role}: declaring user_type=Compliance WIDENED governance reach -- `
        + `other users' extended profiles ${reachBefore.profiles} -> ${reachAfter.profiles}, `
        + `access requests ${reachBefore.requests} -> ${reachAfter.requests}. `
        + 'A self-declared profile role is conferring authority.')
    } else {
      ok(`${seat.role}: user_type=Compliance granted NO governance reach `
        + `(other users' extended profiles ${reachAfter.profiles}, access requests ${reachAfter.requests}; unchanged)`)
    }

    // And authority still resolves through the legitimate mechanism, which
    // must continue to say "no" for this seat.
    const { data: viaAuthority } = await seat.client
      .rpc('is_coverage_admin_for_org', { p_org: home.id })
    if (viaAuthority === true) {
      bad(`${seat.role}: is_coverage_admin_for_org() returned TRUE for a seat whose `
        + 'only claim is a self-declared user_type.')
    } else {
      ok(`${seat.role}: is_coverage_admin_for_org() still returns ${JSON.stringify(viaAuthority)} -- authority resolves through org_chart_node_members, not user_type`)
    }
  }

  {
    const { data: node, error } = await seat.client
      .from('org_chart_nodes')
      // `node_type` is NOT NULL with no default and CHECKed against
      // (division, department, team, portfolio, custom). Omitting it would
      // fail on the constraint and read as an authorization denial -- the
      // same vacuous pass the user_type attempt above already produced once.
      .insert({ organization_id: home.id, name: 'ACCEPTANCE PROBE NODE', node_type: 'custom' })
      .select('id')
    const landed = node?.[0]?.id ?? null
    if (landed) {
      bad(`${seat.role}: with user_type=Compliance it CREATED an org chart node. user_type is a server-side authority, not just a UI role.`)
      await admin.from('org_chart_nodes').delete().eq('id', landed)
    } else {
      ok(`${seat.role}: user_type=Compliance still cannot create an org chart node (${error?.code}); the server reads the membership flag, not user_type`)
    }

    const { error: restoreErr } = await admin
      .from('users').update({ user_type: before?.user_type ?? null }).eq('id', seat.userId)
    const { data: after } = await admin
      .from('users').select('user_type').eq('id', seat.userId).single()
    if (restoreErr || after?.user_type !== before?.user_type) {
      bad(`could not restore ${seat.role}'s user_type. Staging is now dirty.`)
    } else {
      console.log(`        restored user_type to ${JSON.stringify(before?.user_type)}`)
    }
  }

  // The governance-reach fixture goes back out, and its absence is confirmed
  // rather than assumed.
  if (plantedProfileId) {
    const { error: rmErr } = await admin
      .from('user_profile_extended').delete().eq('id', plantedProfileId)
    const { data: stillThere } = await admin
      .from('user_profile_extended').select('id').eq('id', plantedProfileId).maybeSingle()
    if (rmErr || stillThere) {
      bad(`could not remove the governance-reach fixture ${plantedProfileId}`
        + `${rmErr ? ` (${rmErr.code}: ${rmErr.message})` : ''}. Staging is now dirty.`)
    } else {
      console.log(`        removed the governance-reach fixture (${plantedProfileId})`)
    }
  }
}

// Nothing may be left behind by the probe profile either.
const { count: profileResidue } = await admin
  .from('user_profile_extended')
  .select('*', { count: 'exact', head: true })
  .eq('title', 'ZZ ACCEPTANCE PROBE PROFILE')
if ((profileResidue ?? 0) > 0) bad(`${profileResidue} probe extended profile(s) remain.`)
else ok('no probe extended profile remains')

// Nothing may be left behind by the node probe either.
const { count: nodeResidue } = await admin
  .from('org_chart_nodes')
  .select('*', { count: 'exact', head: true })
  .eq('name', 'ACCEPTANCE PROBE NODE')
if ((nodeResidue ?? 0) > 0) bad(`${nodeResidue} probe org chart node(s) remain.`)
else ok('no probe org chart node remains')

// ── 5. Execute authority: is PM-only a database rule or a hidden button? ─

console.log('\n5. execute authority')
/*
 * The product's rule is that only a PM executes. `accepted_trades` is the
 * only committed-trade table, and its INSERT policy reads:
 *
 *   WITH CHECK (user_is_portfolio_member(portfolio_id)
 *               OR (portfolio_in_current_org(portfolio_id)
 *                   AND is_active_org_admin_of_current_org()))
 *
 * which is any portfolio MEMBER, not any portfolio MANAGER. So the question
 * is empirical: does the analyst seat get a row in?
 *
 * Whatever lands is deleted again and the deletion verified -- this is a
 * destructive check and the recording dataset must not carry its residue.
 */
const { data: probeAsset } = await admin
  .from('assets').select('id, symbol').limit(1).maybeSingle()

for (const seat of seats) {
  const marker = `ACCEPTANCE PROBE ${seat.role} ${new Date().toISOString()}`
  const { data: inserted, error } = await seat.client
    .from('accepted_trades')
    .insert({
      portfolio_id: homePortfolio.id,
      asset_id: probeAsset.id,
      action: 'buy',
      // `source` is NOT NULL with no default and CHECKed against
      // (inbox, simulation, adhoc). Omitting it would have failed the insert
      // on a constraint and read as an authorization denial -- a vacuous
      // pass for exactly the seat this section is about.
      source: 'adhoc',
      acceptance_note: marker,
      accepted_by: seat.userId,
    })
    .select('id')

  const landed = inserted?.[0]?.id ?? null
  if (landed) {
    if (seat.role === 'pm') {
      ok(`${seat.role}: can commit a trade, which is the intended authority`)
    } else {
      bad(`${seat.role}: COMMITTED A TRADE through the API. The PM-only execute rule is enforced only by the screen that hides the button.`)
    }
    const { error: delErr } = await admin.from('accepted_trades').delete().eq('id', landed)
    const { count: left } = await admin
      .from('accepted_trades').select('*', { count: 'exact', head: true }).eq('id', landed)
    if (delErr || (left ?? 0) > 0) {
      bad(`could not remove the ${seat.role} probe trade ${landed}. Staging is now dirty.`)
    } else {
      console.log(`        removed the ${seat.role} probe trade`)
    }
  } else if (seat.role === 'pm') {
    bad(`pm: CANNOT commit a trade (${error?.code} ${error?.message}). The demo's execute path is broken.`)
  } else {
    ok(`${seat.role}: refused the trade (${error?.code})`)
  }
}

// Nothing may be left behind.
const { count: residue } = await admin
  .from('accepted_trades')
  .select('*', { count: 'exact', head: true })
  .like('acceptance_note', 'ACCEPTANCE PROBE%')
if ((residue ?? 0) > 0) bad(`${residue} probe trades remain in accepted_trades.`)
else ok('no probe trade remains')

// ── Verdict ──────────────────────────────────────────────────────────────

console.log('\n────────────────────────────────────────────────────────────')
if (problems.length === 0) {
  console.log('ALL SEAT ACCEPTANCE CHECKS PASSED')
  process.exit(0)
}
console.log(`${problems.length} finding(s):\n`)
problems.forEach((p, i) => console.log(`  ${i + 1}. ${p}`))
console.log('\nSee the notes above each section for what each finding means.')
process.exit(1)
