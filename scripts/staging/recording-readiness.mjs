#!/usr/bin/env node
/*
 * Is staging camera-ready?
 *
 * ── Why this is a script and not a checklist ─────────────────────────────
 *
 * A recording environment is only repeatable if "ready" is a measurement
 * rather than a memory. The failure this prevents is specific and has
 * already happened once in this engagement: the app looked populated, and
 * every TODAY figure on the screen was a six-day move. A human reading a
 * checklist does not catch that; a readback does.
 *
 * It also enforces the separation the founder asked for. Destructive
 * acceptance testing (verify-seat-access.mjs) attempts privilege escalation
 * and commits a probe trade, then reverts. If any of that is still in the
 * database, the dataset is not the recording dataset -- and the thing most
 * likely to go wrong is a revert that half-worked, which is invisible from
 * the screen and obvious here.
 *
 * ── What this does NOT do ───────────────────────────────────────────────
 *
 * It makes no change. Nothing here writes. It is the gate you run before
 * recording and after any acceptance run, and its exit code is the answer.
 *
 * Reading it as a list of what the demo contains is also the point: the
 * numbers below are the demo's inventory.
 */
import { createClient } from '@supabase/supabase-js'

const REF = process.env.STAGING_REF
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const PROD_REF = 'wfcebeagznzgeuyysbnt'

const problems = []
const bad = (msg) => { problems.push(msg); console.log(`  NOT READY  ${msg}`) }
const ok = (msg) => console.log(`  ready      ${msg}`)
const abort = (msg) => { console.error(`\nABORT: ${msg}`); process.exit(1) }

if (!REF) abort('STAGING_REF is not set.')
if (!SERVICE_KEY) abort('SUPABASE_SERVICE_ROLE_KEY is not set.')
if (REF === PROD_REF) abort('STAGING_REF is the production ref. Refusing.')
try {
  const c = JSON.parse(Buffer.from(SERVICE_KEY.split('.')[1], 'base64url').toString())
  if (c.ref !== REF) abort(`the service-role key belongs to "${c.ref}", not "${REF}".`)
} catch (e) { abort(`could not decode the key's claims: ${e.message}`) }

const URL_BASE = `https://${REF}.supabase.co`
const admin = createClient(URL_BASE, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
})

const countOf = async (table, apply = (q) => q) => {
  const { count, error } = await apply(
    admin.from(table).select('*', { count: 'exact', head: true }),
  )
  if (error) { bad(`could not count ${table}: ${error.message}`); return null }
  return count ?? 0
}

console.log(`project: ${REF} (staging)\n`)

// ── The tenant and its seats ──────────────────────────────────────────────

console.log('tenant')
const { data: orgs } = await admin.from('organizations').select('id, name, slug')
const home = orgs?.find((o) => o.slug === 'brightwater-capital')
const foreign = orgs?.find((o) => o.slug !== 'brightwater-capital')
if (!home) abort('Brightwater Capital is missing. Nothing else can be checked.')
ok(`demo org is "${home.name}"`)
if (!foreign) bad('there is no second organization, so the isolation story cannot be shown')
else ok(`isolation fixture is "${foreign.name}"`)

const { data: portfolios } = await admin
  .from('portfolios').select('id, name, benchmark').eq('organization_id', home.id)
const portfolio = portfolios?.[0]
if (!portfolio) abort('Brightwater has no portfolio.')
if ((portfolios?.length ?? 0) > 1) {
  bad(`Brightwater has ${portfolios.length} portfolios; the demo expects one, so the recording could open the wrong book`)
} else ok(`portfolio is "${portfolio.name}" (benchmark ${portfolio.benchmark ?? 'none'})`)

console.log('\nseats')
const { data: team } = await admin
  .from('portfolio_team').select('user_id, role').eq('portfolio_id', portfolio.id)
const { data: members } = await admin
  .from('organization_memberships')
  .select('user_id, is_org_admin, status')
  .eq('organization_id', home.id)
const { data: profiles } = await admin
  .from('users').select('id, first_name, last_name, coverage_admin, user_type, is_active')
  .in('id', (team ?? []).map((t) => t.user_id))

for (const role of ['analyst', 'pm', 'cio']) {
  const rows = (team ?? []).filter((t) => (t.role || '').toLowerCase() === role)
  const ordinary = rows.filter((t) => {
    const m = members?.find((x) => x.user_id === t.user_id)
    return m && m.is_org_admin === false && m.status === 'active'
  })
  if (ordinary.length !== 1) {
    bad(`${role}: ${ordinary.length} ordinary seat(s) on the portfolio team, expected exactly 1`)
    continue
  }
  const p = profiles?.find((x) => x.id === ordinary[0].user_id)
  if (!p?.first_name) {
    bad(`${role}: the seat has no first_name, so every author line falls back to the email local part`)
  } else if (p.coverage_admin) {
    bad(`${role}: the seat holds coverage_admin. An acceptance run may not have reverted.`)
  } else if (p.is_active === false) {
    bad(`${role}: the seat is not active. An acceptance run may not have reverted.`)
  } else {
    ok(`${role}: "${p.first_name} ${p.last_name ?? ''}".trim(), ordinary member, flags clean`)
  }
}

// ── The data the camera will see ──────────────────────────────────────────

console.log('\ncontent')
/*
 * [table, minimum, scope]
 *
 * The trade ideas live in `trade_queue_items`. An earlier version of this
 * list said `ideas`, which is not a relation on this database at all -- the
 * read came back 0 with no error, and the minimum-count assertion is what
 * caught it. Worth leaving on the record: a gate that only asserted
 * "the query did not error" would have passed on a table that does not
 * exist, which is this repo's documented recurring defect class.
 *
 * `decision_reviews` carries no organization_id by design (its decision_id
 * is TEXT and points at an idea), so it is counted unscoped.
 */
const EXPECT = [
  ['assets', 38, (q) => q],
  ['trade_queue_items', 5, (q) => q.eq('organization_id', home.id)],
  ['accepted_trades', 1, (q) => q.eq('portfolio_id', portfolio.id)],
  ['portfolio_holdings', 20, (q) => q.eq('portfolio_id', portfolio.id)],
  ['portfolio_holdings_positions', 20, (q) => q.eq('portfolio_id', portfolio.id)],
  ['asset_notes', 20, (q) => q.eq('organization_id', home.id)],
  ['analyst_price_targets', 10, (q) => q],
  ['decision_reviews', 4, (q) => q],
  /*
   * The investment case. ACT AI, asked to summarise the research on MSFT,
   * answered that the asset "contains no research notes" -- correctly, because
   * `asset_contributions` held 0 rows and every `asset_notes` row was
   * `is_shared = false`. The thesis, where-different and risks sections live
   * here, and this is what `buildContextDocuments` reads for `includeThesis`.
   * 8 names x 3 sections = 24.
   */
  ['asset_contributions', 24, (q) => q.eq('organization_id', home.id).eq('is_archived', false)],
]
for (const [table, min, apply] of EXPECT) {
  const n = await countOf(table, apply)
  if (n === null) continue
  if (n < min) bad(`${table}: ${n} row(s), expected at least ${min} for a populated demo`)
  else ok(`${table}: ${n}`)
}

/*
 * A count is not visibility.
 *
 * 30 notes existed and the inventory above was perfectly happy, yet ACT AI
 * and two of the three seats could read none of them: ai-chat loads a note
 * only on `created_by = me OR is_shared`, which is the correct privacy rule,
 * and every seeded note was private to the analyst who wrote it. So the row
 * count passed while the feature it was standing in for was dead.
 *
 * This asserts the thing the count was a proxy for.
 */
/*
 * ── The organization hierarchy ───────────────────────────────────────────
 *
 * Found by the founder reviewing staging personally, not by this gate: the
 * organization root listed four members above a governance summary reading
 * zero nodes, zero teams, zero members and zero portfolios. The flat layer
 * had been seeded (memberships, portfolio_team, 38 coverage rows) and the
 * structural layer never had.
 *
 * Row counts alone would not have caught it -- organization_memberships was
 * a healthy 4 the whole time. These assert the structure itself, and the
 * wiring between the structure and the flat records, because that wiring is
 * what the Organization, Coverage and Governance surfaces read.
 */
console.log('\norganization structure')
const structure = [
  ['org_chart_nodes', 6, (q) => q.eq('organization_id', home.id).eq('is_active', true)],
  ['teams', 2, (q) => q.eq('organization_id', home.id)],
  ['portfolio_team_links', 1, (q) => q.eq('portfolio_id', portfolio.id)],
]
for (const [table, min, apply] of structure) {
  const n = await countOf(table, apply)
  if (n === null) continue
  if (n < min) {
    bad(`${table}: ${n} row(s), expected at least ${min} — the hierarchy is incomplete`)
  } else ok(`${table}: ${n}`)
}

const { data: homeNodes } = await admin
  .from('org_chart_nodes').select('id, name, node_type, parent_id')
  .eq('organization_id', home.id).eq('is_active', true)
const nodeIds = (homeNodes ?? []).map((n) => n.id)

if (nodeIds.length === 0) {
  bad('the organization has no hierarchy at all, so Governance renders empty')
} else {
  const roots = (homeNodes ?? []).filter((n) => !n.parent_id)
  if (roots.length !== 1) {
    bad(`${roots.length} root node(s); the demo should present exactly one firm`)
  } else ok(`one root: "${roots[0].name}"`)

  for (const want of ['division', 'department', 'team', 'portfolio']) {
    const n = (homeNodes ?? []).filter((x) => x.node_type === want).length
    if (n === 0) bad(`no ${want} node, so the hierarchy has no ${want} level`)
    else ok(`${want}: ${n}`)
  }

  const nodeMembers = await countOf('org_chart_node_members', (q) => q.in('node_id', nodeIds))
  if ((nodeMembers ?? 0) < 10) {
    bad(`${nodeMembers} node member(s); the personas are not placed in the structure`)
  } else ok(`node members: ${nodeMembers}`)

  /*
   * Every person on the organization must appear somewhere in the structure.
   * This is the exact symptom: three personas visible in Direct Messages and
   * absent from the org chart.
   */
  const { data: orgMembers } = await admin
    .from('organization_memberships').select('user_id')
    .eq('organization_id', home.id).eq('status', 'active')
  const { data: placed } = await admin
    .from('org_chart_node_members').select('user_id').in('node_id', nodeIds)
  const placedIds = new Set((placed ?? []).map((p) => p.user_id))
  const unplaced = (orgMembers ?? []).filter((m) => !placedIds.has(m.user_id))
  if (unplaced.length > 0) {
    bad(
      `${unplaced.length} organization member(s) appear nowhere in the hierarchy, so they `
      + 'show in Members and Direct Messages but not in the org chart',
    )
  } else ok(`all ${(orgMembers ?? []).length} members are placed in the structure`)
}

const coverageUnattached = await countOf('coverage', (q) =>
  q.eq('organization_id', home.id).is('team_id', null))
if (coverageUnattached === null) {
  bad('could not read coverage team attachment')
} else if (coverageUnattached > 0) {
  bad(`${coverageUnattached} coverage assignment(s) belong to no team`)
} else ok('every coverage assignment is attached to a team')

const { data: pf } = await admin
  .from('portfolios').select('team_id').eq('id', portfolio.id).maybeSingle()
if (!pf?.team_id) {
  bad('the portfolio is not attached to a team, so legacy surfaces show it unowned')
} else ok('the portfolio is attached to a team')

/*
 * Names, scoped to the accounts a seeder is allowed to name.
 *
 * This deliberately does NOT demand a name from every member. The seeder
 * once satisfied exactly that demand by writing a fictional persona over
 * the founder's real profile, so a gate insisting "everyone must have a
 * name" is pressure in precisely the wrong direction. Demo seats must be
 * named, because the seeder owns them. A real account without a name is
 * reported as information, and that is all.
 */
const { data: memberIds } = await admin
  .from('organization_memberships').select('user_id').eq('organization_id', home.id)
const { data: memberUsers } = await admin
  .from('users').select('id, email, first_name, last_name')
  .in('id', (memberIds ?? []).map((m) => m.user_id))

const unnamedSeats = (memberUsers ?? []).filter((u) =>
  (u.email ?? '').toLowerCase().endsWith('@demo.tesseract.app')
  && (!(u.first_name ?? '').trim() || !(u.last_name ?? '').trim()))
if (unnamedSeats.length > 0) {
  bad(`${unnamedSeats.length} demo seat(s) render without a name`)
} else ok('every demo seat has a display name')

const unnamedReal = (memberUsers ?? []).filter((u) =>
  !(u.email ?? '').toLowerCase().endsWith('@demo.tesseract.app')
  && (!(u.first_name ?? '').trim() || !(u.last_name ?? '').trim()))
if (unnamedReal.length > 0) {
  console.log(
    `  note       ${unnamedReal.length} real account(s) have no display name. `
    + 'Not a blocker, and NOT for a seeder to fill in.',
  )
}

const privateNotes = await countOf('asset_notes', (q) =>
  q.eq('organization_id', home.id).eq('is_shared', false))
if (privateNotes === null) {
  bad('could not read asset_notes visibility')
} else if (privateNotes > 0) {
  bad(
    `${privateNotes} research note(s) are private to their author, so ACT AI and the `
    + 'other seats cannot read them. A note loads only on created_by = me OR is_shared.',
  )
} else ok('every research note is readable by the whole demo team')

// ── Prices: the thing that silently looked right before ──────────────────

console.log('\nprices')
const { data: assetSymbols } = await admin.from('assets').select('symbol')
const symbols = [...new Set((assetSymbols ?? []).map((a) => a.symbol).filter(Boolean))]
const uncovered = []
for (const s of symbols) {
  const n = await countOf('price_history_cache', (q) => q.eq('symbol', s))
  if (!n) uncovered.push(s)
}
if (uncovered.length > 0) {
  bad(`${uncovered.length} of ${symbols.length} symbol(s) have no price history: ${uncovered.join(', ')}`)
} else ok(`all ${symbols.length} symbols have price history`)

const { data: latest } = await admin
  .from('price_history_cache').select('date').order('date', { ascending: false }).limit(1)
const latestDate = latest?.[0]?.date
if (!latestDate) bad('price_history_cache is empty')
else {
  // Staleness is measured against the last WEEKDAY, not against today: on a
  // Saturday the newest close is Friday's and that is correct, not stale.
  const now = new Date()
  const probe = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  while (probe.getUTCDay() === 0 || probe.getUTCDay() === 6) {
    probe.setUTCDate(probe.getUTCDate() - 1)
  }
  const lastWeekday = probe.toISOString().slice(0, 10)
  const ageDays = Math.round((Date.parse(lastWeekday) - Date.parse(latestDate)) / 86400000)
  if (ageDays > 4) {
    bad(`the newest close is ${latestDate}, ${ageDays} day(s) before the last weekday (${lastWeekday})`)
  } else ok(`newest close ${latestDate} (last weekday ${lastWeekday})`)
}

// ── The book's arithmetic, not just its row count ─────────────────────────

console.log('\nbook')
const { data: snaps } = await admin
  .from('portfolio_holdings_snapshots')
  .select('id, snapshot_date, notes, total_market_value')
  .eq('portfolio_id', portfolio.id)
  .order('snapshot_date', { ascending: false })
const snap = snaps?.[0]
if (!snap) bad('there is no holdings snapshot, so the book has no as-of date')
else {
  ok(`snapshot dated ${snap.snapshot_date}`)
  if (!/ILLUSTRATIVE/i.test(snap.notes ?? '')) {
    bad('the snapshot notes do not mark the data as illustrative')
  } else ok('the snapshot is marked ILLUSTRATIVE')
}

const { data: positions } = await admin
  .from('portfolio_holdings_positions')
  .select('symbol, shares, price, cost_basis, market_value, weight_pct')
  .eq('portfolio_id', portfolio.id)

if ((positions?.length ?? 0) > 0) {
  // Every number on the Positions tab derives from these three. If the
  // arithmetic does not close here, it will not close on the screen.
  let mvDrift = 0
  let zeroPriced = 0
  let market = 0
  let cost = 0
  for (const p of positions) {
    const shares = Number(p.shares)
    const price = Number(p.price)
    const basis = Number(p.cost_basis)
    if (!(price > 0)) zeroPriced += 1
    market += shares * price
    cost += shares * basis
    const stated = Number(p.market_value)
    if (Number.isFinite(stated) && stated > 0) {
      const drift = Math.abs(stated - shares * price) / (shares * price)
      if (drift > 0.001) mvDrift += 1
    }
  }
  if (zeroPriced > 0) bad(`${zeroPriced} position(s) have no usable mark; a zero mark shows a 100% loss`)
  else ok('every position carries a positive mark')
  if (mvDrift > 0) bad(`${mvDrift} position(s) have a stated market_value that is not shares x price`)
  else ok('stated market value equals shares x price on every position')

  const weightSum = positions.reduce((a, p) => a + (Number(p.weight_pct) || 0), 0)
  if (Math.abs(weightSum - 100) > 5) {
    bad(`position weights sum to ${weightSum.toFixed(1)}%, which will read as wrong on screen`)
  } else ok(`position weights sum to ${weightSum.toFixed(1)}%`)

  const pnl = market - cost
  ok(`book: market $${(market / 1e6).toFixed(1)}m vs cost $${(cost / 1e6).toFixed(1)}m `
     + `(${pnl >= 0 ? '+' : ''}$${(pnl / 1e6).toFixed(1)}m, ${((pnl / cost) * 100).toFixed(1)}%)`)
  if (Math.abs(pnl) / cost < 0.005) {
    bad('the book is within 0.5% of its cost basis, so no P&L story is visible')
  }
}

// ── ACT AI, at the approved cap and nowhere else ──────────────────────────

console.log('\nACT AI')
const { data: ents } = await admin
  .from('organization_ai_entitlements')
  .select('organization_id, platform_ai_enabled, monthly_budget_usd, monthly_request_limit')
const mine = ents?.find((e) => e.organization_id === home.id)
if (!mine?.platform_ai_enabled) bad('the demo org is not AI-entitled, so ACT AI will refuse every request')
else if (Number(mine.monthly_budget_usd) !== 2 || Number(mine.monthly_request_limit) !== 40) {
  bad(`the AI cap is $${mine.monthly_budget_usd} / ${mine.monthly_request_limit}, not the approved $2 / 40`)
} else ok('demo org entitled at $2 / 40 requests')

const strangers = (ents ?? []).filter((e) => e.platform_ai_enabled && e.organization_id !== home.id)
if (strangers.length > 0) bad(`${strangers.length} other org(s) are AI-entitled`)
else ok('no other organization is entitled')

const { data: counters } = await admin
  .from('organization_ai_budget_counters')
  .select('organization_id, period_month, reserved_usd, actual_usd, request_count, unsettled_count')
  .eq('organization_id', home.id)
  .order('period_month', { ascending: false })
  .limit(1)
const ctr = counters?.[0]
if (!ctr) ok('no AI spend this period yet')
else {
  ok(`AI spend this period: $${Number(ctr.actual_usd).toFixed(4)} actual, `
     + `$${Number(ctr.reserved_usd).toFixed(4)} reserved, ${ctr.request_count} request(s)`)
  if (Number(ctr.reserved_usd) > 2) bad(`reserved $${ctr.reserved_usd} exceeds the $2 cap`)
  if (Number(ctr.request_count) >= 40) bad(`${ctr.request_count} requests used of 40; the next one will be refused`)
  if (Number(ctr.unsettled_count) > 0) {
    bad(`${ctr.unsettled_count} reservation(s) never settled, so the budget reads higher than it was spent`)
  }
}

// ── Acceptance-test residue: the separation the founder asked for ─────────

console.log('\nresidue from destructive testing')
const residue = [
  ['probe trades', 'accepted_trades', (q) => q.like('acceptance_note', 'ACCEPTANCE PROBE%')],
  ['test thesis writes', 'assets', (q) => q.like('thesis', 'ILLUSTRATIVE TEST WRITE%')],
  ['coverage admins', 'users', (q) => q.eq('coverage_admin', true)],
  ['inactive users', 'users', (q) => q.eq('is_active', false)],
  ['probe org chart nodes', 'org_chart_nodes', (q) => q.eq('name', 'ACCEPTANCE PROBE NODE')],
]
for (const [label, table, apply] of residue) {
  const n = await countOf(table, apply)
  if (n === null) continue
  if (n > 0) bad(`${n} ${label} remain. A destructive acceptance run did not fully revert.`)
  else ok(`no ${label}`)
}

const { data: seatProfiles } = await admin
  .from('users').select('id, user_type')
  .in('id', (team ?? []).map((t) => t.user_id))
/*
 * Capitalised, because that is what the database holds: the CHECK permits
 * only ('Operations', 'Compliance', 'Investor'). Comparing against the
 * lowercase spellings would never match and this check would be decoration
 * -- which is exactly the bug it is looking for, since the client's
 * `resolveOrgRole` compares `user_type === 'ops'` / `'compliance'` and so
 * can never match either.
 */
const typed = (seatProfiles ?? []).filter(
  (p) => p.user_type === 'Compliance' || p.user_type === 'Operations',
)
if (typed.length > 0) {
  bad(`${typed.length} seat(s) carry an ops/compliance user_type, which changes the governance UI they see`)
} else ok('no seat carries an ops/compliance user_type')

// ── Verdict ──────────────────────────────────────────────────────────────

console.log('\n────────────────────────────────────────────────────────────')
if (problems.length === 0) {
  console.log('STAGING IS CAMERA-READY')
  console.log(`\nurl:       https://tesseract-platform-staging.netlify.app`)
  console.log(`org:       ${home.name}`)
  console.log(`portfolio: ${portfolio.name}`)
  process.exit(0)
}
console.log(`NOT READY -- ${problems.length} item(s):\n`)
problems.forEach((p, i) => console.log(`  ${i + 1}. ${p}`))
process.exit(1)
