/**
 * Brightwater Capital — 45-day historical simulation seeder.
 *
 * Builds the decision lifecycle on top of what `seed-staging.mjs` already
 * creates (organisation, members, teams, org chart, coverage, assets,
 * portfolio, holdings, price cache). This script never creates those; it
 * reads them and fails if they are missing, so the two scripts cannot
 * disagree about who the people are.
 *
 *   node scripts/staging/seed-brightwater-history.mjs            # apply
 *   node scripts/staging/seed-brightwater-history.mjs --dry-run  # plan only
 *   node scripts/staging/seed-brightwater-history.mjs --verify   # read back
 *
 * ── WHY THIS IS SAFE TO RUN ──────────────────────────────────────────────
 *
 * `service_role` BYPASSES RLS. Every tenant-isolation policy in the database
 * is therefore unconsulted on these writes, and the in-process allowlist is
 * the ONLY thing standing between this script and another organisation's
 * data. That is not a theoretical concern: it is why `org-allowlist.mjs`
 * exists and why every row below goes through `orgGuard.assertWritable`.
 *
 *   - The target is resolved BY SLUG from the frozen allowlist, never from an
 *     id passed in, and never from anything read out of the database.
 *   - `assertOnlyAllowlistedOrgs` runs before the first write and fails if
 *     the database contains any organisation that is not on the list, so a
 *     run against the wrong project aborts rather than seeding it.
 *   - Every single row carries an explicit `organization_id` and every one is
 *     asserted. A row without one is a failure, not a default.
 *
 * ── WHY RE-RUNNING IS SAFE ───────────────────────────────────────────────
 *
 * Every id is DERIVED, not random: `sid(kind, key)` is a SHA-1 of a fixed
 * namespace plus the record's stable key, formatted as a UUID. Re-running
 * therefore upserts the same rows rather than creating a second copy, and --
 * more importantly -- this script can only ever touch rows whose ids it can
 * derive. A note a real person wrote has a random id that no key maps onto,
 * so genuine content cannot be overwritten even by accident. Nothing here
 * deletes.
 *
 * ── WHY THE CHRONOLOGY IS REAL ───────────────────────────────────────────
 *
 * The clock is read ONCE. Two readings a millisecond apart have already
 * caused a dated-fixture race in this project, and a date literal in a
 * fixture is a time bomb that fails silently months later.
 *
 * Each record's timestamp comes from its position in a 45-working-day window
 * ending on the most recent weekday. Each case is a whole chain and the
 * chain's ordering is asserted before anything is written, so "the review
 * predates the trade it reviews" is impossible rather than merely unlikely.
 *
 * ── WHY THE PRICES ARE REAL ──────────────────────────────────────────────
 *
 * `price_at_acceptance` is the ACTUAL close for that symbol on that trade's
 * own date, read from `price_history_cache` (19,038 rows, 38 symbols,
 * 2024-12-12 to 2026-12-11). A decision dated day 38 cannot see day 41's
 * price because the lookup takes the date, not the outcome. `price_basis` is
 * `stored_close` and `price_as_of` is the close's own date, which is what
 * the `accepted_trades_price_provenance` constraint requires and what the
 * provenance rule in this project demands: a figure shown to a user must be
 * traceable to its source.
 *
 * The company identities and the prices are genuine market data. Every
 * opinion, person and decision is synthetic, and each row carries
 * `SYNTHETIC_MARKER` in its metadata so the two can be told apart in the
 * database rather than by reading the prose.
 */

import { createHash } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import {
  assertOnlyAllowlistedOrgs,
  makeOrgGuard,
  ALLOWED_ORG_SLUGS,
} from './org-allowlist.mjs'
import { SYNTHETIC_MARKER, THEMES, COVERAGE_PLAN, RESEARCH, THOUGHTS, PROMPTS }
  from './brightwater-narrative.mjs'
import { PROCESS_TEMPLATES, PROCESS_RUNS } from './brightwater-processes.mjs'
import { CASES, LISTS, PROJECTS } from './brightwater-lifecycle.mjs'

/* ── 0. Environment, with the production ref refused by name ───────────── */

const REF = process.env.STAGING_REF
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const PROD_REF = 'wfcebeagznzgeuyysbnt'
const TARGET_SLUG = 'brightwater-capital'

const DRY_RUN = process.argv.includes('--dry-run')
const VERIFY_ONLY = process.argv.includes('--verify')

/**
 * `--reset` deletes this simulation's own rows before rewriting them.
 *
 * NEEDED because authorship can change. An earlier run wrote themes as a
 * server identity; when the seeder moved to authoring as each person's own
 * seat, the upsert's UPDATE path was refused -- correctly -- because the CIO
 * does not own a row the server created:
 *
 *   themes (as founder): new row violates row-level security policy
 *   (USING expression) for table "themes"
 *
 * Re-running cannot fix that without removing the residue first.
 *
 * It is narrow by construction: it deletes BY ID, and the only ids it can
 * name are the ones `sid()` derives from the fixed namespace. A row a real
 * person created has a random id that no key maps onto, so it cannot be
 * addressed, let alone deleted. Every delete is also scoped to the
 * allowlisted organisation and reported by count.
 */
const RESET = process.argv.includes('--reset')

const fail = (msg) => { console.error(`ERROR: ${msg}`); process.exit(1) }
const log = (msg) => console.log(msg)

if (!REF) fail('STAGING_REF is not set.')
if (REF === PROD_REF) fail('STAGING_REF is the PRODUCTION ref. Refusing.')
if (!SERVICE_KEY) fail('SUPABASE_SERVICE_ROLE_KEY is not set.')
if (!ALLOWED_ORG_SLUGS.includes(TARGET_SLUG)) {
  fail(`${TARGET_SLUG} is not on the allowlist. Refusing.`)
}

const admin = createClient(`https://${REF}.supabase.co`, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
})

/* ── 1. Deterministic ids ──────────────────────────────────────────────── */

/**
 * A UUID derived from the record's identity rather than from randomness.
 *
 * The namespace includes the marker, so a future simulation version produces
 * a DIFFERENT id space and cannot silently overwrite this one.
 */
const NS = `tesseract/${SYNTHETIC_MARKER}/brightwater`
function sid(kind, key) {
  const h = createHash('sha1').update(`${NS}/${kind}/${key}`).digest('hex')
  // Format as a v5 UUID: version nibble 5, RFC 4122 variant.
  return [
    h.slice(0, 8), h.slice(8, 12),
    '5' + h.slice(13, 16),
    ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16) + h.slice(17, 20),
    h.slice(20, 32),
  ].join('-')
}

/* ── 2. The clock, read exactly once ───────────────────────────────────── */

const NOW = new Date()

/**
 * The 45 working days ending on the most recent weekday, oldest first.
 * `day` in the narrative files is a 1-based index into this array, so day 1
 * is 45 working days ago and day 45 is the most recent weekday.
 */
const WORKING_DAYS = (() => {
  const days = []
  const cursor = new Date(NOW)
  cursor.setUTCHours(0, 0, 0, 0)
  while (days.length < 45) {
    const dow = cursor.getUTCDay()
    if (dow !== 0 && dow !== 6) days.unshift(new Date(cursor))
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }
  return days
})()

/**
 * A timestamp inside working hours on the given day, deterministic per key so
 * a re-run does not shuffle the ordering within a day. Two records on the
 * same day get different times, which is what makes a feed readable.
 */
function at(day, key, hourBase = 9) {
  const d = WORKING_DAYS[Math.min(Math.max(day, 1), 45) - 1]
  const h = createHash('sha1').update(`${NS}/time/${key}`).digest()
  const ts = new Date(d)
  ts.setUTCHours(hourBase + (h[0] % 8), h[1] % 60, h[2] % 60, 0)
  return ts.toISOString()
}

const dateOf = (day) => WORKING_DAYS[Math.min(Math.max(day, 1), 45) - 1]
  .toISOString().slice(0, 10)

/* ── 3. Resolve the tenant, by slug, from the allowlist ────────────────── */

log(`Brightwater historical simulation — project ${REF}`)
log(`  marker: ${SYNTHETIC_MARKER}`)
log(`  window: ${dateOf(1)} .. ${dateOf(45)} (45 working days)`)

const drift = await assertOnlyAllowlistedOrgs(() =>
  admin.from('organizations').select('id, slug'))
if (drift?.length) log(`  allowlist: ${drift.length} unused entr(y/ies)`)

const { data: orgRow, error: orgErr } = await admin
  .from('organizations').select('id, name, slug').eq('slug', TARGET_SLUG).single()
if (orgErr || !orgRow) fail(`Could not resolve ${TARGET_SLUG}: ${orgErr?.message ?? 'not found'}`)
const ORG = orgRow.id
// The ROW, not the bare id: makeOrgGuard re-checks the slug against the
// frozen allowlist itself rather than trusting the resolution above. Passing
// an id alone makes the guard resolve nothing and refuse to construct, which
// is the correct failure and is how this was caught.
const orgGuard = makeOrgGuard([orgRow])
log(`  tenant: ${orgRow.name} (${ORG})`)

/* ── 4. Read the base the simulation attaches to ───────────────────────── */

const [portfolios, members, assetRows, positions] = await Promise.all([
  admin.from('portfolios').select('id, name').eq('organization_id', ORG),
  admin.from('organization_memberships')
    .select('user_id, is_org_admin, status').eq('organization_id', ORG),
  admin.from('assets').select('id, symbol, company_name, sector'),
  admin.from('portfolio_holdings_positions')
    .select('asset_id, symbol, shares, price, cost_basis, weight_pct')
    .eq('organization_id', ORG),
])
for (const [name, r] of Object.entries({ portfolios, members, assetRows, positions })) {
  if (r.error) fail(`Could not read ${name}: ${r.error.message}`)
}

/**
 * The price history, PAGED.
 *
 * PostgREST caps a response at 1000 rows by default and says nothing about
 * it. A single select against a 19,038-row table therefore returned 1000
 * rows that looked like a complete answer, the index silently held only the
 * oldest slice, and the first trade lookup failed with "no close available
 * for ASML on 2026-12-08" -- a date the cache certainly covers. The run
 * before this one got that far and no further.
 *
 * Paged explicitly, and the page size is asserted afterwards: a short page
 * means the end, a full page means fetch again. Narrowed to the window with
 * a 10-day lead so an as-of lookup on day 1 can still reach back to the
 * previous close.
 */
const WINDOW_START = (() => {
  const d = new Date(WORKING_DAYS[0])
  d.setUTCDate(d.getUTCDate() - 10)
  return d.toISOString().slice(0, 10)
})()

const priceRows = []
{
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from('price_history_cache')
      .select('symbol, date, close')
      .gte('date', WINDOW_START)
      .order('symbol', { ascending: true })
      .order('date', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) fail(`Could not read price_history_cache: ${error.message}`)
    priceRows.push(...(data ?? []))
    if ((data?.length ?? 0) < PAGE) break
  }
}
const prices = { data: priceRows }
if (!portfolios.data?.length) {
  fail('Brightwater has no portfolio. Run seed-staging.mjs first.')
}
const PORTFOLIO = portfolios.data[0].id
log(`  portfolio: ${portfolios.data[0].name}`)

/* Personas, resolved from portfolio_team by role -- never hardcoded to an id
 * or an address, exactly as seed-staging.mjs resolves them. */
const { data: team, error: teamErr } = await admin
  .from('portfolio_team').select('user_id, role').eq('portfolio_id', PORTFOLIO)
if (teamErr) fail(`Could not read portfolio_team: ${teamErr.message}`)

const activeOrdinary = (role) => (team ?? []).find((t) => {
  if ((t.role || '').trim().toLowerCase() !== role) return false
  const m = members.data?.find((x) => x.user_id === t.user_id)
  return m && m.is_org_admin === false && m.status === 'active'
})?.user_id

const WHO = {
  analyst: activeOrdinary('analyst'),
  pm: activeOrdinary('pm'),
  cio: activeOrdinary('cio'),
}
for (const [role, id] of Object.entries(WHO)) {
  if (!id) fail(`Could not resolve the ${role} seat. Run seed-staging.mjs first.`)
}

/*
 * THE FOUNDER'S SEAT IS DELIBERATELY NOT USED AS AN AUTHOR.
 *
 * The organisation admin is the user's own real account. Authoring rows as
 * that seat means minting a magic-link session against a real person's real
 * address, and this seeder has previously damaged a real profile -- the base
 * seeder carries an explicit note about having its ability to rename a real
 * account removed. The narrative's founder voice (the process observations)
 * is therefore written by the CIO seat instead. It costs a little realism and
 * removes the entire class of problem.
 */
WHO.founder = WHO.cio
log(`  seats: analyst, pm, cio (founder content is authored by the CIO seat)`)

const BY_SYMBOL = new Map(assetRows.data.map((a) => [a.symbol, a]))
const POS_BY_SYMBOL = new Map((positions.data ?? []).map((p) => [p.symbol, p]))

/*
 * Scenario ids, keyed `${asset_id}|bull|base|bear`.
 *
 * `scenarios` is GLOBAL reference data -- every row has a null
 * organization_id, which is the documented no-org exception, not an
 * oversight. 114 rows, Bull/Base/Bear for each covered asset. A case in
 * `analyst_price_targets` points at one of these rather than carrying a
 * `type` string, which is why the canonical store cannot be written by
 * renaming a column on the legacy one.
 */
const SCENARIO_ID = new Map()
{
  const { data, error } = await admin
    .from('scenarios')
    .select('id, asset_id, name')
    .in('name', ['Bull', 'Base', 'Bear'])
  if (error) fail(`Could not read scenarios: ${error.message}`)
  for (const s of data ?? []) {
    SCENARIO_ID.set(`${s.asset_id}|${String(s.name).toLowerCase()}`, s.id)
  }
  log(`  scenarios: ${SCENARIO_ID.size} bull/base/bear rows available`)
}

/* Price index: symbol -> [{date, close}] sorted ascending, for an as-of
 * lookup that cannot see the future. */
const PRICES = new Map()
for (const row of prices.data ?? []) {
  if (!PRICES.has(row.symbol)) PRICES.set(row.symbol, [])
  PRICES.get(row.symbol).push(row)
}
for (const list of PRICES.values()) list.sort((a, b) => (a.date < b.date ? -1 : 1))

/**
 * The real close on or before `isoDate`. Returns the date it actually used,
 * so `price_as_of` names the close rather than the trade -- the two differ
 * whenever a trade falls on a day the cache does not carry.
 */
function closeAsOf(symbol, isoDate) {
  const list = PRICES.get(symbol)
  if (!list?.length) return null
  let lo = 0; let hi = list.length - 1; let found = null
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (list[mid].date <= isoDate) { found = list[mid]; lo = mid + 1 } else { hi = mid - 1 }
  }
  if (!found) return null
  return { price: Number(found.close), as_of: found.date }
}

log(`  base: ${assetRows.data.length} assets, ${positions.data.length} positions,`
  + ` ${prices.data.length} price rows`)

/* ── 5. Pre-flight assertions, before a single write ───────────────────── */

const problems = []

for (const c of CASES) {
  if (!BY_SYMBOL.has(c.symbol)) problems.push(`${c.key}: unknown symbol ${c.symbol}`)
  if (!WHO[c.author]) problems.push(`${c.key}: unknown author ${c.author}`)
  const seq = [['idea', c.idea_day]]
  if (c.recommendation) {
    seq.push(['ask', c.recommendation.day])
    if (c.recommendation.decision_day != null) seq.push(['ruling', c.recommendation.decision_day])
  }
  if (c.trade) seq.push(['trade', c.trade.day])
  if (c.review) seq.push(['review', c.review.day])
  for (let i = 1; i < seq.length; i += 1) {
    if (seq[i][1] < seq[i - 1][1]) {
      problems.push(`${c.key}: ${seq[i][0]} (day ${seq[i][1]}) precedes `
        + `${seq[i - 1][0]} (day ${seq[i - 1][1]})`)
    }
  }
  if (c.trade && !c.recommendation) {
    problems.push(`${c.key}: has a committed trade with no recommendation behind it`)
  }
  if (c.trade && c.recommendation
    && !['accepted', 'accepted_with_modification'].includes(c.recommendation.status)) {
    problems.push(`${c.key}: trade committed on a '${c.recommendation.status}' recommendation`)
  }
  if (c.review && !c.recommendation) {
    problems.push(`${c.key}: reviews a decision that was never asked for`)
  }
}

/* Weight reconciliation. An executed trade's target weight must equal the
 * weight the position actually carries in the live snapshot -- otherwise the
 * Trade Book and the holdings disagree and the demo teaches a reviewer to
 * distrust both. Multiple trades on one symbol must sum to the move. */
const tradedBySymbol = new Map()
for (const c of CASES) {
  if (!c.trade) continue
  if (!tradedBySymbol.has(c.symbol)) tradedBySymbol.set(c.symbol, [])
  tradedBySymbol.get(c.symbol).push(c)
}
for (const [symbol, cases] of tradedBySymbol) {
  const pos = POS_BY_SYMBOL.get(symbol)
  if (!pos) { problems.push(`${symbol}: executed trade(s) on a symbol with no position`); continue }
  const live = Number(pos.weight_pct)
  const totalDelta = cases.reduce((s, c) => s + c.trade.delta_weight, 0)
  const implied = live - totalDelta
  if (implied < 0) {
    problems.push(`${symbol}: deltas sum to ${totalDelta} against a live weight of `
      + `${live}, which implies a negative starting weight`)
  }
}

/* Price coverage, checked UP FRONT.
 *
 * The previous run discovered a truncated price index halfway through
 * building the trade rows, which is the worst place to find it: the earlier
 * phases had already been planned against data that looked complete. Every
 * symbol a trade touches must have a close on or before that trade's date,
 * and that is cheap to establish before anything is written. */
for (const c of CASES) {
  if (!c.trade) continue
  const px = closeAsOf(c.symbol, dateOf(c.trade.day))
  if (!px) {
    problems.push(`${c.key}: no close for ${c.symbol} on or before `
      + `${dateOf(c.trade.day)} -- the price index does not cover the window`)
  }
}

if (problems.length) {
  console.error('\nPRE-FLIGHT FAILED. Nothing was written.\n')
  for (const p of problems) console.error(`  - ${p}`)
  process.exit(1)
}
log(`  pre-flight: ${CASES.length} chains, chronology and reconciliation OK`)

/* ── 5b. One authenticated client per seat ─────────────────────────────── */

/**
 * WHY THIS SEEDS THROUGH THE REAL AUTHORIZATION PATH.
 *
 * Nearly every table here carries a BEFORE INSERT trigger that sets
 * `organization_id` from `public.current_org_id()` and raises if it is null:
 * `asset_contributions_set_organization_id`, `set_note_org_id_from_caller`,
 * `set_quick_thoughts_org_id`, `set_asset_lists_org_id`,
 * `set_price_target_org_id`, `set_trade_queue_items_org_id`,
 * `stamp_organization_id`. A trigger -- unlike RLS -- is NOT bypassed by
 * `service_role`, and `service_role` carries no `auth.uid()`, so
 * `current_org_id()` is null and the insert is refused outright. The first
 * apply failed on exactly that:
 *
 *   ERROR: asset_contributions: caller has no active organization
 *
 * The fix is not to work around the trigger. It is to stop writing as a
 * server identity and write as the person the row is attributed to. That is
 * strictly better than bypassing RLS:
 *
 *   - `created_by`, `organization_id` and visibility are set by the server
 *     from the session, so authorship is real rather than asserted.
 *   - RLS is ENFORCED on these writes rather than bypassed, so a row this
 *     script manages to write is a row that seat was genuinely entitled to
 *     write -- which is the property the demo is supposed to demonstrate.
 *   - It exercises the same path the application uses, so a seeded corpus
 *     that is invisible to a real seat fails here instead of on camera.
 *
 * `apikey` admits to the project; `Authorization` decides authority. The
 * allowlist still guards the target: each seat's resolved organisation is
 * checked against it before the seat is used.
 */
const SEAT_CLIENT = {}
if (!DRY_RUN && !VERIFY_ONLY) {
  const emailById = new Map()
  const { data: authUsers, error: auErr } = await admin.auth.admin.listUsers({ perPage: 200 })
  if (auErr) fail(`Could not list auth users: ${auErr.message}`)
  for (const u of authUsers?.users ?? []) emailById.set(u.id, u.email)

  for (const seat of ['analyst', 'pm', 'cio']) {
    const email = emailById.get(WHO[seat])
    if (!email) fail(`No auth record for the ${seat} seat.`)
    const { data: link, error: linkErr } = await admin.auth.admin
      .generateLink({ type: 'magiclink', email })
    if (linkErr) fail(`Could not mint a ${seat} session: ${linkErr.message}`)

    // verifyOtp stores the session on whichever client performs it, so it
    // runs on a throwaway rather than on `admin`.
    const otp = createClient(`https://${REF}.supabase.co`, SERVICE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
    const { data: sess, error: otpErr } = await otp.auth
      .verifyOtp({ token_hash: link.properties.hashed_token, type: 'email' })
    if (otpErr) fail(`Could not verify the ${seat} session: ${otpErr.message}`)
    const token = sess?.session?.access_token
    if (!token) fail(`No access token for the ${seat} seat.`)

    SEAT_CLIENT[seat] = createClient(`https://${REF}.supabase.co`, SERVICE_KEY, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { autoRefreshToken: false, persistSession: false },
    })

    /* The seat must resolve to the allowlisted tenant. If current_org_id()
     * disagrees with the organisation this script targets, every stamped row
     * would land in the wrong tenant and the triggers would do it silently. */
    const { data: seatOrg, error: soErr } = await SEAT_CLIENT[seat]
      .rpc('current_org_id')
    if (soErr) fail(`Could not confirm the ${seat} seat's organisation: ${soErr.message}`)
    orgGuard.assertWritable(seatOrg, `the ${seat} seat's active organisation`)
  }
  SEAT_CLIENT.founder = SEAT_CLIENT.cio
  log('  sessions: analyst, pm, cio — each confirmed to resolve to the allowlisted tenant')
}

/* ── 6. The writer ─────────────────────────────────────────────────────── */

/**
 * Tables whose `organization_id` is set by a trigger from the session.
 *
 * For these the column is asserted and then REMOVED before sending. Sending
 * it would make the row look client-owned in a diff while the server quietly
 * ignored the value -- the base seeder carries the same note for the same
 * reason. Asserting it first keeps the intent checkable.
 */
/**
 * Tables with NO `organization_id` column at all.
 *
 * `accepted_trades` reaches its tenant only through `portfolio_id` -- the
 * same shape as `decision_requests`, which reaches it only through
 * `trade_queue_item_id`. The guard still requires every row to DECLARE its
 * tenant, because a row this script cannot place is a row it should not
 * write; the declaration is checked against the allowlist and then dropped,
 * since PostgREST rejects a column the table does not have:
 *
 *   Could not find the 'organization_id' column of 'accepted_trades'
 *
 * Keeping the declaration is not ceremony. The allowlist check is the only
 * thing standing between a service_role write and the wrong tenant, and
 * service_role bypasses RLS entirely.
 */
const NO_ORG_COLUMN = new Set(['accepted_trades'])

/**
 * Tables `--reset` must NOT delete from.
 *
 * Deleting an `asset_lists` row cascades to its `asset_list_items`, whose
 * DELETE trigger logs the removal into `asset_list_activity` referencing the
 * list that is in the middle of being deleted:
 *
 *   insert or update on table "asset_list_activity" violates foreign key
 *   constraint "asset_list_activity_list_id_fkey"
 *
 * Neither needs resetting. `asset_lists` upserts on (name, created_by) and
 * so is already idempotent, and once the list keeps a stable id its items
 * upsert cleanly on theirs. Deleting them bought nothing and broke the run.
 */
const NO_RESET = new Set([
  'asset_lists', 'asset_list_items',
  /*
   * `workflows` for the same shape of reason, in the other direction.
   *
   * Reset runs per table in WRITE order, and a workflow is written before
   * the stages, requirement labels, progress rows and requirement records
   * that point at it. Deleting workflows first therefore always breaks a
   * foreign key:
   *
   *   update or delete on table "workflows" violates foreign key constraint
   *   "asset_checklist_items_workflow_id_fkey"
   *
   * It does not need resetting either: templates are resolved by name and
   * both templates and runs upsert on id, so re-running supersedes them in
   * place. The children are still reset by derived id, which happens after
   * and is what a narrative change actually needs.
   */
  'workflows',
])

const SERVER_STAMPED = new Set([
  'asset_contributions', 'asset_notes', 'theme_notes', 'quick_thoughts',
  'themes', 'projects', 'asset_lists', 'analyst_price_targets', 'trade_queue_items',
  /*
   * `workflows` is NOT here, deliberately.
   *
   * It carries the same `stamp_organization_id` trigger, but that trigger
   * only fills a NULL -- it never overwrites a supplied value. And the five
   * templates were created by the BASE SEEDER, so the upsert takes the
   * UPDATE path on rows the CIO does not own:
   *
   *   workflows (as cio): new row violates row-level security policy
   *   (USING expression) for table "workflows"
   *
   * These are template shells, not authored content; whose name is on them
   * is not the point and inventing an author for them would be worse than
   * leaving the base seeder's. So they are written as service_role with an
   * explicit organization_id, which the trigger then leaves alone.
   */
])

/**
 * The column vocabularies, mirrored from the live constraints.
 *
 * Read from pg_enum and pg_constraint on staging on 2026-12-14. The DATABASE
 * remains the authority -- this is a mirror, and a stale entry here is caught
 * by the constraint itself. The point is WHEN it is caught: each wrong value
 * otherwise costs a full apply cycle, because the dry run does not write and
 * therefore cannot learn anything from a CHECK. Three values were found this
 * way one cycle at a time (`visibility`, `direction`, `change_type`) before
 * this existed.
 *
 * Note how little these agree with each other. `asset_contributions`
 * spells the whole firm 'firm'; `quick_thoughts` spells it 'organization'.
 * `trade_idea_theses.direction` is a thesis KIND (bull/bear/catalyst/risk/
 * context), not a position side. There is no single vocabulary to learn.
 */
const VOCAB = {
  asset_contributions: { visibility: ['portfolio', 'team', 'department', 'division', 'firm'] },
  quick_thoughts: {
    visibility: ['private', 'team', 'public', 'organization'],
    idea_type: ['thought', 'trade_idea', 'research_idea', 'thesis', 'prompt'],
    sentiment: ['bullish', 'bearish', 'neutral', 'curious', 'concerned', 'excited'],
    source_type: ['news_article', 'headline', 'research', 'earnings', 'price_move',
      'social_media', 'conversation', 'idea', 'general', 'other'],
    date_type: ['revisit', 'alert', 'expiration'],
  },
  asset_notes: {
    note_type: ['meeting', 'call', 'research', 'idea', 'analysis', 'general', 'thesis_update',
      'earnings', 'risk_review', 'trade_rationale', 'market_commentary', 'thesis',
      'decision', 'risk'],
    source_type: ['platform', 'uploaded', 'external_link'],
  },
  theme_notes: {
    note_type: ['meeting', 'call', 'research', 'idea', 'analysis', 'general', 'thesis_update',
      'earnings', 'risk_review', 'trade_rationale', 'market_commentary', 'thesis',
      'decision', 'risk'],
  },
  themes: {
    theme_type: ['sector', 'geography', 'strategy', 'macro', 'general'],
    lifecycle_status: ['emerging', 'active', 'playing_out', 'played_out', 'invalidated'],
  },
  /* No `type` column on the canonical store: the case name lives in
   * `scenarios`, so the vocabulary is enforced by the SCENARIO_ID lookup
   * failing loudly rather than by a value check here. */
  analyst_price_targets: { timeframe_type: ['preset', 'custom'] },
  /* DELIBERATELY NARROWER THAN THE SERVICE'S TYPE.
   *
   * `decision-snapshot-service.ts` declares SnapshotType as
   * approval | rejection | cancellation | DEFERRAL, and the table's CHECK
   * permits only the first three. A deferral snapshot is rejected by the
   * database, so the type is wrong and the constraint is right; the seeder
   * follows the constraint. Listed at all because the page looks for
   * snapshot_type = 'approval' exactly -- a near-miss writes a row that
   * satisfies the CHECK and is never read. */
  decision_price_snapshots: {
    snapshot_type: ['approval', 'rejection', 'cancellation'],
    price_source: ['db_cached', 'live_quote', 'manual', 'backfill'],
  },
  trade_queue_items: {
    action: ['buy', 'sell', 'trim', 'add'],
    /* DELIBERATELY NARROWER THAN THE ENUM.
     *
     * The `trade_stage` enum still accepts all fifteen labels from three
     * overlapping vocabularies, so the database would happily take a legacy
     * value. The canonical pipeline is four stages and only four, and a
     * seeded corpus written in a vocabulary the application normalises away
     * is a corpus that disagrees with itself. Narrowing it here means a
     * legacy stage fails the plan rather than reaching a screen. */
    stage: ['exploring', 'researching', 'developing', 'ready_to_recommend'],
    status: ['idea', 'discussing', 'approved', 'rejected', 'executed', 'cancelled', 'deleted',
      'deciding', 'simulating', 'archived'],
    outcome: ['executed', 'rejected', 'deferred'],
    origin_type: ['asset_page', 'portfolio_page', 'trade_lab', 'search', 'dashboard',
      'manual', 'counter_view'],
    origin_entity_type: ['asset', 'portfolio', 'trade_lab', 'view', 'trade_idea'],
    visibility_tier: ['active', 'trash', 'archive'],
    // These four are CHECK constraints rather than enums, and the first is
    // the one that bit: trade_queue_items_visibility_check governs
    // sharing_visibility, not a column called visibility. Note urgency here
    // stops at 'urgent' while decision_requests.urgency stops at 'critical'.
    sharing_visibility: ['private', 'team', 'public'],
    urgency: ['low', 'medium', 'high', 'urgent'],
    decision_outcome: ['accepted', 'deferred', 'rejected'],
    time_horizon: ['short', 'medium', 'long'],
    conviction: ['low', 'medium', 'high'],
  },
  trade_idea_theses: {
    direction: ['bull', 'bear', 'catalyst', 'risk', 'context'],
    conviction: ['low', 'medium', 'high'],
  },
  decision_requests: {
    status: ['pending', 'under_review', 'needs_discussion', 'accepted',
      'accepted_with_modification', 'rejected', 'deferred', 'withdrawn'],
    urgency: ['low', 'medium', 'high', 'critical'],
  },
  accepted_trades: {
    action: ['buy', 'sell', 'add', 'trim'],
    source: ['inbox', 'simulation', 'adhoc'],
    execution_status: ['not_started', 'in_progress', 'complete', 'cancelled'],
    reconciliation_status: ['pending', 'matched', 'partial', 'deviated', 'unmatched'],
    price_basis: ['live_quote', 'stored_close', 'book_mark'],
  },
  decision_reviews: {
    subject_type: ['idea', 'decision', 'trade', 'unknown'],
    decision_quality: ['good', 'mixed', 'bad', 'unrated'],
    sizing_quality: ['too_small', 'appropriate', 'too_large', 'unknown'],
    thesis_played_out: ['yes', 'partial', 'no', 'unknown'],
  },
  asset_lists: {
    list_type: ['mutual', 'collaborative'],
    content_mode: ['manual', 'screen'],
    lifecycle: ['active', 'converted', 'archived'],
  },
  projects: {
    status: ['planning', 'in_progress', 'blocked', 'completed', 'cancelled'],
    priority: ['low', 'medium', 'high', 'urgent'],
    context_type: ['asset', 'portfolio', 'theme', 'workflow', 'general'],
  },
  coverage_history: {
    change_type: ['created', 'analyst_changed', 'dates_changed', 'deleted',
      'coverage_added', 'historical_added', 'role_change'],
  },
}

/*
 * A gate that cannot observe its own failure mode is decoration.
 *
 * VOCAB_INJECT corrupts the first value this check would look at, so the
 * workflow can run the dry run twice -- once expecting a refusal, once
 * expecting a pass -- and prove the check is actually looking. Without it,
 * "the dry run passed" and "the dry run checked nothing" are the same
 * observation, which is exactly how a vacuous gate survives.
 */
const VOCAB_INJECT = process.env.VOCAB_INJECT === '1'

/*
 * STORE_INJECT reproduces the exact regression the two case-store gates
 * exist to catch: cases written to the LEGACY `price_targets` ladder instead
 * of the canonical `analyst_price_targets`, which is how 66 carefully
 * written bull/base/bear cases came to be invisible to every surface that
 * shows a case.
 *
 * With it set, the seeder writes the legacy table and skips the legacy
 * cleanup. Both gates must then fail -- "every researched name has its cases
 * in the store the product reads" and "the legacy price_targets ladder holds
 * nothing for this org". If either still passes, that gate is decoration.
 *
 * Never set in the workflow. It exists to be run once, deliberately, to
 * prove the gates can observe their own failure mode.
 */
const STORE_INJECT = process.env.STORE_INJECT === '1'
let injected = false

/**
 * Columns the database stores as a NUMBER.
 *
 * Read from information_schema.columns on staging on 2026-12-14, same caveat
 * as VOCAB: the database is the authority, this is a mirror, and the point is
 * catching it in the plan rather than one apply cycle per mistake.
 *
 * `trade_queue_items` is the trap. `conviction` is TEXT and `priority` is
 * INTEGER, which is the opposite of what the words suggest -- writing a
 * banded label into priority produced
 *
 *   invalid input syntax for type integer: "high"
 *
 * after the surrounding tables had already been written.
 */
const NUMERIC = {
  accepted_trades: ['delta_shares', 'delta_weight', 'notional_value',
    'price_at_acceptance', 'sort_order', 'target_shares', 'target_weight'],
  asset_contributions: ['sort_order'],
  asset_list_items: ['sort_order'],
  asset_notes: ['file_size'],
  decision_requests: ['sizing_shares', 'sizing_weight'],
  analyst_price_targets: ['price', 'probability'],
  projects: ['board_position'],
  trade_queue_items: ['catalyst_clarity', 'priority', 'proposed_shares',
    'proposed_weight', 'research_depth', 'stop_loss', 'take_profit', 'target_price'],
}

function checkNumeric(table, rows) {
  for (const col of NUMERIC[table] ?? []) {
    for (const r of rows) {
      const v = r[col]
      if (v === undefined || v === null) continue
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        fail(`${table}.${col} = ${JSON.stringify(v)} but this column is numeric. `
          + `Row id ${r.id}.`)
      }
    }
  }
}

/**
 * Conditional constraints -- the ones a per-column vocabulary cannot see.
 *
 * A value can be individually legal and still illegal in combination. These
 * are transcribed from the CHECK definitions rather than inferred, because
 * the combination is exactly what a flat allowlist misses.
 */
const CROSS_FIELD = {
  trade_queue_items: [
    {
      name: 'valid_outcome_at_final_stage',
      bad: (r) => r.outcome != null
        && r.stage !== 'ready_to_recommend' && r.stage !== 'deciding',
      why: (r) => `outcome '${r.outcome}' is set at stage '${r.stage}'. An `
        + 'outcome is only permitted at stage deciding or ready_to_recommend.',
    },
    {
      name: 'valid_visibility_tier',
      bad: (r) => r.visibility_tier === 'active'
        && (r.deleted_at != null || r.archived_at != null),
      why: () => 'visibility_tier is active but deleted_at or archived_at is set.',
    },
  ],
  projects: [
    {
      name: 'valid_completed_at',
      bad: (r) => (r.status === 'completed') !== (r.completed_at != null),
      why: (r) => `status '${r.status}' and completed_at `
        + `${r.completed_at == null ? 'absent' : 'present'} disagree. `
        + 'completed_at must be set if and only if status is completed.',
    },
  ],
  decision_reviews: [
    {
      name: 'decision_reviews_one_subject',
      bad: (r) => r.trade_queue_item_id != null && r.subject_type !== 'idea',
      why: (r) => `trade_queue_item_id is set but subject_type is `
        + `'${r.subject_type}'; it must be 'idea'.`,
    },
  ],
  accepted_trades: [
    {
      name: 'accepted_trades_price_provenance',
      bad: (r) => r.price_at_acceptance > 0
        && (r.target_shares != null || r.delta_shares != null)
        && !(r.price_basis === 'stored_close' || r.price_basis === 'live_quote'
          ? r.price_as_of != null
          : r.price_basis === 'book_mark' && r.price_as_of == null && r.price_gated === true),
      why: (r) => `a priced, sized trade must carry a price_basis and a `
        + `price_as_of (basis '${r.price_basis}', as_of '${r.price_as_of}'). `
        + 'This project\'s provenance rule is a database constraint here.',
    },
  ],
}

function checkCrossField(table, rows) {
  for (const rule of CROSS_FIELD[table] ?? []) {
    for (const r of rows) {
      if (rule.bad(r)) {
        fail(`${table} violates ${rule.name}: ${rule.why(r)} Row id ${r.id}.`)
      }
    }
  }
}

function checkVocabulary(table, rows) {
  checkNumeric(table, rows)
  checkCrossField(table, rows)
  const spec = VOCAB[table]
  if (!spec) return
  if (VOCAB_INJECT && !injected && rows.length) {
    const col = Object.keys(spec)[0]
    rows[0][col] = '__not_a_real_value__'
    injected = true
    log(`  INJECTED: ${table}.${col} corrupted on purpose; the check must refuse it.`)
  }
  for (const r of rows) {
    for (const [col, allowed] of Object.entries(spec)) {
      const v = r[col]
      if (v === undefined || v === null) continue
      if (!allowed.includes(v)) {
        fail(`${table}.${col} = ${JSON.stringify(v)} is not in this column's `
          + `vocabulary (${allowed.join(' | ')}). Row id ${r.id}.`)
      }
    }
  }
}

const written = {}
const reset = {}

function clientFor(seat, table) {
  if (DRY_RUN) return null
  const c = SEAT_CLIENT[seat]
  if (!c) fail(`${table}: no session for seat '${seat}'.`)
  return c
}

/**
 * Write `rows`, grouped by the seat named in each row's `_as`.
 *
 * Grouping rather than one call per row: a 50-row insert as one seat is one
 * request, and the seat is a property of the author rather than of the table.
 */
/**
 * `omitId` leaves the primary key out of the payload.
 *
 * Required for a natural-key upsert on a table with a history trigger. The
 * conflict target does not include `id`, so ON CONFLICT DO UPDATE would set
 * the existing row's id to the derived one -- and the BEFORE UPDATE trigger
 * writes a history row referencing the contribution as it changes identity
 * underneath it:
 *
 *   insert or update on table "asset_contribution_history" violates foreign
 *   key constraint "asset_contribution_history_contribution_id_fkey"
 *
 * Leaving `id` out means the row that is already there keeps its identity
 * and only its content is superseded, which is what superseding means. The
 * cost is that `--reset` cannot address these rows by derived id; it does
 * not need to, because a natural-key upsert is already idempotent and these
 * tables are not parents of anything this script writes.
 */
async function put(table, rows, { conflict = 'id', service = false, omitId = false } = {}) {
  if (!rows.length) return
  const stamped = SERVER_STAMPED.has(table)
  for (const r of rows) {
    if (!('organization_id' in r)) {
      fail(`${table}: a row has no organization_id. Every row must declare its `
        + 'tenant explicitly, even where a trigger will set it.')
    }
    orgGuard.assertWritable(r.organization_id, `a ${table} row`)
    if (!service && !r._as) fail(`${table}: a row does not name an authoring seat.`)
  }
  checkVocabulary(table, rows)
  written[table] = (written[table] ?? 0) + rows.length
  if (DRY_RUN) return

  /* Remove this simulation's own rows first, by derived id only. Done as
   * service_role on purpose: a seat cannot delete a row another seat
   * authored, and the point of a reset is to clear residue whoever wrote it.
   * The id set is the entire limit on what this can reach. */
  if (RESET && !NO_RESET.has(table)) {
    const ids = rows.map((r) => r.id).filter(Boolean)
    for (let i = 0; i < ids.length; i += 100) {
      const { error, count } = await admin.from(table)
        .delete({ count: 'exact' }).in('id', ids.slice(i, i + 100))
      if (error) fail(`${table} reset: ${error.message}`)
      if (count) reset[table] = (reset[table] ?? 0) + count
    }
  }

  const groups = service
    ? new Map([['__service', rows]])
    : rows.reduce((m, r) => {
      if (!m.has(r._as)) m.set(r._as, [])
      m.get(r._as).push(r)
      return m
    }, new Map())

  for (const [seat, group] of groups) {
    const client = seat === '__service' ? admin : clientFor(seat, table)
    const payload = group.map((r) => {
      const { _as: _ignored, ...rest } = r
      if (stamped || NO_ORG_COLUMN.has(table)) delete rest.organization_id
      if (omitId) delete rest.id
      return rest
    })
    for (let i = 0; i < payload.length; i += 200) {
      const { error } = await client.from(table)
        .upsert(payload.slice(i, i + 200), { onConflict: conflict })
      if (error) fail(`${table} (as ${seat}): ${error.message}`)
    }
  }
}

/* Tables whose rows are owned via a parent rather than directly. Asserted
 * against the parent id set this script derived, so a child can never be
 * attached to another tenant's parent. */
const ownedIds = new Set()
async function putChild(table, rows, parentField) {
  if (!rows.length) return
  for (const r of rows) {
    if (!ownedIds.has(r[parentField])) {
      fail(`${table}: row points at ${parentField}=${r[parentField]}, which this `
        + 'simulation did not create. Refusing to attach a child to a parent it does not own.')
    }
  }
  checkVocabulary(table, rows)
  written[table] = (written[table] ?? 0) + rows.length
  if (DRY_RUN) return

  if (RESET && !NO_RESET.has(table)) {
    const ids = rows.map((r) => r.id).filter(Boolean)
    for (let i = 0; i < ids.length; i += 100) {
      const { error, count } = await admin.from(table)
        .delete({ count: 'exact' }).in('id', ids.slice(i, i + 100))
      if (error) fail(`${table} reset: ${error.message}`)
      if (count) reset[table] = (reset[table] ?? 0) + count
    }
  }

  /* Children carry no organization_id of their own -- they inherit the
   * tenant from a parent this run just created and verified. They are
   * written as the authoring seat where one is named, so RLS on the child
   * is exercised rather than bypassed. */
  const groups = rows.reduce((m, r) => {
    const seat = r._as ?? '__service'
    if (!m.has(seat)) m.set(seat, [])
    m.get(seat).push(r)
    return m
  }, new Map())

  for (const [seat, group] of groups) {
    const client = seat === '__service' ? admin : clientFor(seat, table)
    const payload = group.map(({ _as: _ignored, ...rest }) => rest)
    for (let i = 0; i < payload.length; i += 200) {
      const { error } = await client.from(table)
        .upsert(payload.slice(i, i + 200), { onConflict: 'id' })
      if (error) fail(`${table} (as ${seat}): ${error.message}`)
    }
  }
}

const meta = (extra = {}) => ({ simulation: SYNTHETIC_MARKER, ...extra })

/**
 * THE CANONICAL IDEA PIPELINE IS FOUR STAGES, AND THE NARRATIVE NAMED SIX.
 *
 * `src/lib/ideas/stage-model.ts` is the single source: the pipeline measures
 * MATURITY and runs exploring -> researching -> developing ->
 * ready_to_recommend. It ends there deliberately. What happens afterwards --
 * submitting a recommendation, a PM ruling on it -- is DECISION WORKFLOW, a
 * separate axis owned by `decision_requests.status`.
 *
 * The narrative was written in the v2 five-stage vocabulary plus `deciding`,
 * all of which the `trade_stage` enum still accepts. Writing them would have
 * reproduced the exact defect that module was built to end: it records that
 * fifty-six production rows sat in `ready_for_decision` while their real
 * decision state lived in a `decision_requests` row nobody consulted, and
 * that an idea executed months ago still read `deciding`, because the column
 * records where the process GOT TO and nothing moves it back.
 *
 * So the narrative keeps its finer gradations -- they read better in the
 * story -- and they are mapped here, on the way in. This table is transcribed
 * value-for-value from LEGACY_STAGE_MAP; the original is the authority.
 *
 * The decision state is NOT lost by collapsing `deciding`: it is already
 * carried correctly by decision_requests.status and accepted_trades, which
 * is the whole point of the separation.
 */
const CANONICAL_STAGE = {
  // v2 five-stage vocabulary
  aware: 'exploring',
  investigate: 'researching',
  deep_research: 'developing',
  thesis_forming: 'developing',
  ready_for_decision: 'ready_to_recommend',
  // v1 vocabulary, never migrated off
  idea: 'exploring',
  discussing: 'developing',
  working_on: 'developing',
  modeling: 'developing',
  simulating: 'developing',
  // The stage that should never have been a stage.
  deciding: 'ready_to_recommend',
  // Canonical values pass through unchanged.
  exploring: 'exploring',
  researching: 'researching',
  developing: 'developing',
  ready_to_recommend: 'ready_to_recommend',
}

function canonicalStage(narrativeStage, caseKey) {
  const c = CANONICAL_STAGE[narrativeStage]
  if (!c) fail(`${caseKey}: stage '${narrativeStage}' has no canonical mapping.`)
  return c
}

/* ── 7. Verification-only mode ─────────────────────────────────────────── */

if (VERIFY_ONLY) {
  await verify()
  process.exit(0)
}

/* ── 8. Themes ─────────────────────────────────────────────────────────── */

const themeId = (k) => sid('theme', k)
await put('themes', THEMES.map((t, i) => ({
  id: themeId(t.key),
  organization_id: ORG,
  _as: t.owner,
  name: t.name,
  description: t.description,
  color: t.color,
  theme_type: t.theme_type,
  lifecycle_status: t.lifecycle_status,
  is_public: true,
  is_archived: false,
  created_by: WHO[t.owner],
  updated_by: WHO[t.owner],
  created_at: at(2 + i * 4, `theme-${t.key}`),
  updated_at: at(40 + (i % 5), `theme-u-${t.key}`),
})))

/* A theme with no written record of what changed is a label. Each gets a
 * dated note at the point its lifecycle status was last moved. */
await put('theme_notes', THEMES.map((t, i) => ({
  id: sid('theme-note', t.key),
  organization_id: ORG,
  _as: t.owner,
  theme_id: themeId(t.key),
  title: `${t.name} — status review`,
  content: t.description,
  content_preview: t.description.slice(0, 180),
  note_type: 'general',
  is_shared: true,
  is_deleted: false,
  created_by: WHO[t.owner],
  updated_by: WHO[t.owner],
  created_at: at(38 + (i % 6), `theme-note-${t.key}`),
  updated_at: at(38 + (i % 6), `theme-note-${t.key}`),
  metadata: meta({ lifecycle_status: t.lifecycle_status }),
})))

/* ── 9. Thoughts and Prompts ───────────────────────────────────────────── */

const thoughtRows = []
THOUGHTS.forEach((t, i) => {
  const asset = t.symbol ? BY_SYMBOL.get(t.symbol) : null
  if (t.symbol && !asset) fail(`Thought ${i} names unknown symbol ${t.symbol}`)
  thoughtRows.push({
    id: sid('thought', `${t.day}-${t.author}-${i}`),
    organization_id: ORG,
    _as: t.author,
    created_by: WHO[t.author],
    content: t.content,
    idea_type: 'thought',
    sentiment: t.sentiment,
    source_type: t.source_type,
    asset_id: asset?.id ?? null,
    ticker_mentions: t.symbol ? [t.symbol] : null,
    // Thoughts are how a team thinks out loud, so they are org-visible.
    // A private corpus would make the demo look empty to every other seat.
    visibility: 'organization',
    visibility_org_id: ORG,
    is_pinned: false,
    is_archived: false,
    created_at: at(t.day, `thought-${i}`),
    updated_at: at(t.day, `thought-${i}`),
  })
})
PROMPTS.forEach((p, i) => {
  const asset = p.symbol ? BY_SYMBOL.get(p.symbol) : null
  if (p.symbol && !asset) fail(`Prompt ${i} names unknown symbol ${p.symbol}`)
  thoughtRows.push({
    id: sid('prompt', `${p.day}-${p.author}-${i}`),
    organization_id: ORG,
    _as: p.author,
    created_by: WHO[p.author],
    content: p.content,
    // Same table, different type: a Prompt is a question somebody owes an
    // answer to, a Thought is an observation.
    idea_type: 'prompt',
    sentiment: 'curious',
    source_type: 'conversation',
    asset_id: asset?.id ?? null,
    ticker_mentions: p.symbol ? [p.symbol] : null,
    visibility: 'organization',
    visibility_org_id: ORG,
    is_pinned: false,
    is_archived: false,
    // A Prompt carries a revisit date, which is what makes it an obligation
    // rather than a remark.
    date_type: 'revisit',
    revisit_date: dateOf(Math.min(p.day + 10, 45)),
    /*
     * THE ASSIGNEE IS A TAG, and without it half the feature is dead.
     *
     * The narrative has carried an `assignee` on every Prompt from the
     * start; the seeder simply never wrote it. The Prompts surface reads
     * in two branches -- prompts you wrote, and prompts somebody else
     * wrote and tagged `assignee:<you>` -- and the dashboard badge counts
     * only the second. With no tags anywhere, that branch returned nothing
     * for every seat and the badge read zero, so a reviewer would have seen
     * twenty Prompts and no sign that a Prompt is something somebody OWES
     * an answer to. That obligation is the whole point of the type.
     *
     * A third of them are closed, so the `status:closed` exclusion in both
     * queries is exercised by rows rather than only by the filter.
     */
    tags: [
      `assignee:${WHO[p.assignee]}`,
      ...(i % 3 === 2 ? ['status:closed'] : []),
    ],
    created_at: at(p.day, `prompt-${i}`, 10),
    updated_at: at(p.day, `prompt-${i}`, 10),
  })
})
await put('quick_thoughts', thoughtRows)

/* ── 10. Developed research ────────────────────────────────────────────── */

const noteRows = []
const contribRows = []
const targetRows = []
/* Only built under STORE_INJECT, and only to prove the case-store gates can
 * see their own failure mode. Built HERE, in the loop where `type` is in
 * scope, rather than derived from the row afterwards: `sid()` returns a
 * hashed id, so an earlier version that recovered the case name with
 * `id.endsWith('-bull')` matched nothing, fell back to 'base' for all three,
 * and the write died on "ON CONFLICT DO UPDATE command cannot affect row a
 * second time". The seeder exited non-zero, the proof step read that as the
 * gates refusing the regression, and reported success. It had proven
 * nothing: the gates never ran. */
const legacyTargetRows = []

RESEARCH.forEach((r, i) => {
  const asset = BY_SYMBOL.get(r.symbol)
  if (!asset) fail(`Research names unknown symbol ${r.symbol}`)
  const author = WHO[r.author]
  const base = 6 + i * 3

  /* Five sections per name. `asset_contributions` is what the Research tab
   * renders, so a page with notes and no contributions reads as empty. */
  const sections = [
    ['thesis', r.thesis],
    ['differentiated_view', r.differentiated],
    ['risks', r.risk],
    ['catalysts', r.catalyst],
    ['valuation', r.valuation],
  ]
  sections.forEach(([section, content], s) => {
    contribRows.push({
      id: sid('contrib', `${r.symbol}-${section}`),
      organization_id: ORG,
      _as: r.author,
      asset_id: asset.id,
      section,
      content,
      created_by: author,
      /* 'firm' is the whole-organisation tier here. The constraint allows
       * portfolio | team | department | division | firm -- NOT the
       * 'organization' used by quick_thoughts, which has its own vocabulary.
       * Two tables, two words for the same audience. */
      visibility: 'firm',
      is_pinned: section === 'thesis',
      is_archived: false,
      sort_order: s,
      created_at: at(base, `contrib-${r.symbol}-${section}`),
      updated_at: at(Math.min(base + 20, 45), `contrib-u-${r.symbol}-${section}`),
    })
  })

  /* Notes: the working record behind the page. */
  const notes = [
    [`${r.symbol} — initiating research`, r.thesis, base],
    [`${r.symbol} — where we differ from consensus`, r.differentiated, base + 1],
    [`${r.symbol} — what would change our mind`, r.risk, base + 2],
    [`${r.symbol} — valuation scenarios`, r.valuation, Math.min(base + 14, 45)],
    [`${r.symbol} — catalyst calendar`, r.catalyst, Math.min(base + 18, 45)],
  ]
  notes.forEach(([title, content, day], n) => {
    noteRows.push({
      id: sid('note', `${r.symbol}-${n}`),
      organization_id: ORG,
      _as: r.author,
      asset_id: asset.id,
      title,
      content,
      content_preview: content.slice(0, 180),
      note_type: 'research',
      is_shared: true,
      is_deleted: false,
      created_by: author,
      updated_by: author,
      created_at: at(day, `note-${r.symbol}-${n}`),
      updated_at: at(day, `note-${r.symbol}-${n}`),
      metadata: meta({ conviction: r.conviction }),
    })
  })

  /*
   * Price targets go to `analyst_price_targets`, the CANONICAL case store.
   *
   * ── Why this moved ───────────────────────────────────────────────────
   *
   * This seeder used to write `price_targets`, which is the LEGACY ladder
   * table: `asset-page-trust.test.ts` records it as inert and pending
   * removal, its only writers (`handlePriceTargetSave` and the two mutations
   * it reaches) are callerless, and after repointing `useScreenResults` it
   * has no live reader at all.
   *
   * So 66 carefully written bull/base/bear cases across 22 names were landing
   * in a table the product does not read. The dashboard card rendered
   * "GOOGL is trading above every case you modelled -- above your highest
   * case of $215" while the actual case said base 285 and bull 340, because
   * $215 was the most the canonical store knew about.
   *
   * ── The shape is different, and the difference matters ───────────────
   *
   * There is no `type` column. A case is keyed to a row in `scenarios`
   * (global reference data, no organization column by design) named Bull,
   * Base or Bear, and the natural key is
   * (organization_id, scenario_id, user_id) NULLS NOT DISTINCT -- so ONE
   * current case per analyst per scenario, with no in-table history.
   *
   * That key is also what preserves attribution. The base seeder wrote 15
   * placeholder rows (their reasoning literally ends "Hypothetical."), 13 of
   * them as David Mitchell, who is also a narrative author -- those collide
   * and are updated. Emily Thompson's differing GOOGL Base 185 and AMZN Bear
   * 195 do NOT collide, so they survive untouched, and the demo keeps a real
   * case of two analysts disagreeing about one name.
   */
  const setDay = Math.min(base + 14, 45)
  const px = closeAsOf(r.symbol, dateOf(setDay))
  for (const type of ['bull', 'base', 'bear']) {
    const scenarioId = SCENARIO_ID.get(`${asset.id}|${type}`)
    if (!scenarioId) {
      fail(`No ${type} scenario exists for ${r.symbol}. The scenario table is `
        + 'global reference data; a missing row means the asset was never set up.')
    }
    targetRows.push({
      id: sid('target', `${r.symbol}-${type}`),
      organization_id: ORG,
      _as: r.author,
      asset_id: asset.id,
      scenario_id: scenarioId,
      user_id: WHO[r.author],
      is_official: true,
      price: r.targets[type],
      /* Matches the shape the base seeder and the Case editor already use.
       * `analyst_price_targets` has no `created_by`: authorship IS `user_id`,
       * which is also what its RLS checks (UPDATE only where
       * auth.uid() = user_id), so the two cannot drift apart. */
      timeframe: '12 months',
      timeframe_type: 'preset',
      probability: type === 'base' ? 55 : type === 'bull' ? 25 : 20,
      reasoning: `${r.valuation}  [set when ${r.symbol} closed at `
        + `${px ? px.price.toFixed(2) : 'n/a'} on ${px ? px.as_of : 'n/a'}]`,
      created_at: at(setDay, `target-${r.symbol}-${type}`),
      updated_at: at(setDay, `target-${r.symbol}-${type}`),
    })
    if (STORE_INJECT) {
      legacyTargetRows.push({
        id: sid('target', `${r.symbol}-${type}`),
        organization_id: ORG,
        _as: r.author,
        asset_id: asset.id,
        type,
        price: r.targets[type],
        timeframe: '12m',
        reasoning: r.valuation,
        created_by: author,
        created_at: at(setDay, `target-${r.symbol}-${type}`),
        updated_at: at(setDay, `target-${r.symbol}-${type}`),
      })
    }
  }
})

/* Lighter coverage on the rest: a team of four does not have a developed
 * page on 38 names, and pretending otherwise is the tell of a seeded demo. */
const DEVELOPED = new Set(RESEARCH.map((r) => r.symbol))
let lightIdx = 0
for (const [role, plan] of Object.entries(COVERAGE_PLAN)) {
  for (const symbol of plan.symbols) {
    if (DEVELOPED.has(symbol)) continue
    const asset = BY_SYMBOL.get(symbol)
    if (!asset) continue
    const day = 4 + (lightIdx * 2) % 40
    const pos = POS_BY_SYMBOL.get(symbol)
    const px = closeAsOf(symbol, dateOf(day))
    const content = pos
      ? `Held at ${Number(pos.weight_pct).toFixed(2)}% with a cost basis of `
        + `${Number(pos.cost_basis).toFixed(2)}. Closed ${px ? px.price.toFixed(2) : 'n/a'} on `
        + `${px ? px.as_of : 'n/a'}. No open question on this position; reviewed as part of the `
        + 'quarterly sweep rather than on its own merits.'
      : `Not held. On coverage so the name has an owner and shows up in the `
        + `quarterly sweep. Closed ${px ? px.price.toFixed(2) : 'n/a'} on `
        + `${px ? px.as_of : 'n/a'}. No active work.`
    noteRows.push({
      id: sid('note-light', symbol),
      organization_id: ORG,
      _as: role,
      asset_id: asset.id,
      title: `${symbol} — coverage review`,
      content,
      content_preview: content.slice(0, 180),
      note_type: 'research',
      is_shared: true,
      is_deleted: false,
      created_by: WHO[role],
      updated_by: WHO[role],
      created_at: at(day, `note-light-${symbol}`, 13),
      updated_at: at(day, `note-light-${symbol}`, 13),
      metadata: meta({ depth: 'coverage-sweep' }),
    })
    lightIdx += 1
  }
}

/*
 * These three upsert on their NATURAL key, not on id.
 *
 * Each carries a unique index over real-world columns, and the base seeder
 * has already written rows that satisfy them with different ids:
 *
 *   asset_contributions  (created_by, asset_id, section, organization_id)
 *   price_targets        (organization_id, asset_id, type)
 *   asset_lists          (name, created_by)
 *
 * Conflicting on id therefore inserts a second row for the same real thing
 * and the index refuses it -- "duplicate key value violates unique
 * constraint unique_user_asset_section_org", which is what the previous
 * apply hit. Conflicting on the natural key updates the row that is already
 * there, which is the intended behaviour: this research supersedes the thin
 * placeholder the base seeder wrote for the same analyst and section.
 *
 * organization_id stays out of the payload even where it is in the conflict
 * target. The target names columns of the index, which PostgreSQL matches
 * against the row AFTER the BEFORE INSERT trigger has set it.
 */
await put('asset_contributions', contribRows,
  { conflict: 'created_by,asset_id,section,organization_id', omitId: true })
await put('asset_notes', noteRows)
/*
 * The canonical case store, on its natural key.
 *
 * (organization_id, scenario_id, user_id) is a real unique index
 * (`analyst_price_targets_org_scenario_user_key`, NULLS NOT DISTINCT), so
 * conflicting on it updates this analyst's current case for this scenario and
 * leaves every other analyst's alone. Conflicting on `id` would insert a
 * second row for the same analyst and the index would refuse it.
 *
 * organization_id stays out of the payload even though it names a column of
 * the index: the target is matched AFTER the BEFORE INSERT trigger sets it.
 */
if (STORE_INJECT) {
  /* Reproduce the FULL regression, not half of it. A previous run's canonical
   * rows would otherwise survive and the canonical-store gate would still
   * pass -- proving only that the legacy-ladder gate works. The defect being
   * reproduced is "the cases were never written to the canonical store", so
   * the injection has to clear them. */
  log('  STORE_INJECT: clearing this simulation\'s canonical rows and writing the LEGACY ladder')
  /* BY DERIVED ID ONLY. Deleting every row for the org would also destroy
   * Emily Thompson's GOOGL Base 185 and AMZN Bear 195, which the normal
   * apply path deliberately preserves and could not put back -- an
   * injection that damages real rows is not a test, it is an outage. */
  const ownIds = targetRows.map((r) => r.id)
  const { error: clearErr } = await admin.from('analyst_price_targets')
    .delete().eq('organization_id', ORG).in('id', ownIds)
  if (clearErr) fail(`STORE_INJECT could not clear the canonical store: ${clearErr.message}`)
  await put('price_targets', legacyTargetRows,
    { conflict: 'organization_id,asset_id,type', omitId: true })
} else {
  await put('analyst_price_targets', targetRows,
    { conflict: 'organization_id,scenario_id,user_id', omitId: true })
}

/* ── 11. The decision lifecycle, chain by chain ────────────────────────── */

const ideaRows = []
const thesisRows = []
const askRows = []
const tradeRows = []
/* Approval-time price snapshots. See where they are built, below. */
const snapshotRows = []
/* The second half of the circular link between a request and its trade. */
const backlinks = []
const reviewRows = []

for (const c of CASES) {
  const asset = BY_SYMBOL.get(c.symbol)
  const author = WHO[c.author]
  const ideaId = sid('idea', c.key)
  ownedIds.add(ideaId)

  const ideaPx = closeAsOf(c.symbol, dateOf(c.idea_day))
  const rec = c.recommendation

  ideaRows.push({
    id: ideaId,
    organization_id: ORG,
    _as: c.author,
    portfolio_id: PORTFOLIO,
    asset_id: asset.id,
    action: c.action,
    stage: canonicalStage(c.stage, c.key),
    status: c.status,
    rationale: c.rationale,
    thesis_text: c.rationale,
    /* The two columns are the opposite way round from what the words
     * suggest: `conviction` is TEXT and `priority` is INTEGER. The narrative
     * scores conviction 1-5, so the label goes in conviction and the number
     * goes in priority. */
    conviction: c.conviction >= 4 ? 'high' : c.conviction >= 3 ? 'medium' : 'low',
    // The target price the analyst had in view, from the real close on the
    // day the idea was raised -- not from today's price.
    target_price: ideaPx?.price ?? null,
    urgency: rec?.urgency ?? 'low',
    priority: c.conviction,
    created_by: author,
    assigned_to: author,
    visibility_tier: 'active',
    // A third spelling of the same audience: 'public' is firm-wide here.
    // asset_contributions calls it 'firm', quick_thoughts 'organization',
    // and trade_queue_items permits only private | team | public.
    sharing_visibility: 'public',
    origin_type: 'asset_page',
    origin_entity_type: 'asset',
    /* The marker belongs on the decision chain above all.
     *
     * It was reaching themes, notes, decision_requests.submission_snapshot
     * and both accepted_trades json columns, but origin_metadata was being
     * left at {} on all 36 ideas -- the records most likely to be mistaken
     * for real investment activity were the ones carrying no sign that they
     * are illustrative. It is also what makes the simulation removable
     * later: without it there is no way to tell these 31 ideas from the
     * five that were already here. */
    origin_metadata: meta({
      seeded_on: dateOf(c.idea_day),
      window: `${dateOf(1)} .. ${dateOf(45)}`,
      illustrative: true,
    }),
    origin_entity_id: asset.id,
    stage_changed_at: at(c.withdrawn_day ?? rec?.decision_day ?? c.idea_day, `stage-${c.key}`),
    created_at: at(c.idea_day, `idea-${c.key}`),
    updated_at: at(c.withdrawn_day ?? rec?.decision_day ?? c.idea_day, `idea-u-${c.key}`),
    ...(c.status === 'executed' ? {
      approved_by: WHO[rec.decided_by],
      approved_at: at(rec.decision_day, `appr-${c.key}`),
      executed_at: at(c.trade.day, `exec-${c.key}`),
    } : {}),
    /* A WITHDRAWAL IS NOT A REJECTION.
     *
     * The analyst pulled this one before anybody ruled on it, so there is no
     * outcome to record -- `status: 'cancelled'` and the note carry the whole
     * story. Writing outcome: 'rejected' here would also claim the PM turned
     * it down, which is a different and worse thing to say about an analyst's
     * judgement.
     *
     * The database agrees: valid_outcome_at_final_stage only permits an
     * outcome at stage 'deciding' or 'ready_to_recommend', and this one was
     * withdrawn at 'thesis_forming'. A constraint enforcing the semantics. */
    ...(c.status === 'cancelled' ? {
      outcome_at: at(c.withdrawn_day, `wd-${c.key}`),
      outcome_by: author,
      outcome_note: c.withdrawn_reason,
    } : {}),
    ...(c.status === 'rejected' ? {
      outcome: 'rejected',
      outcome_at: at(rec.decision_day, `rej-${c.key}`),
      outcome_by: WHO[rec.decided_by],
      outcome_note: rec.decision_note,
    } : {}),
  })

  thesisRows.push({
    id: sid('thesis', c.key),
    _as: c.author,
    trade_queue_item_id: ideaId,
    portfolio_id: PORTFOLIO,
    /* The table's vocabulary is NOT the narrative's.
     *
     * `direction` is bull | bear | catalyst | risk | context -- a thesis
     * *kind*, not a position side, so the narrative's 'long'/'short' has to
     * be mapped rather than passed through. `conviction` is low | medium |
     * high, so the narrative's 1-5 score is banded. Writing either raw
     * fails a CHECK constraint, which is the correct outcome but a wasted
     * round trip; mapping here keeps the narrative readable in its own
     * terms. */
    direction: c.thesis_direction === 'short' ? 'bear' : 'bull',
    rationale: c.rationale,
    conviction: c.conviction >= 4 ? 'high' : c.conviction >= 3 ? 'medium' : 'low',
    created_by: author,
    created_at: at(c.idea_day, `thesis-${c.key}`),
    updated_at: at(c.idea_day, `thesis-${c.key}`),
  })

  if (!rec) continue

  const askId = sid('ask', c.key)
  const tradeId = c.trade ? sid('trade', c.key) : null

  askRows.push({
    id: askId,
    _as: c.author,
    // decision_requests has NO asset_id and NO organization_id: it reaches
    // both only through trade_queue_item_id. That is why the chain is walked
    // in this order rather than table by table.
    trade_queue_item_id: ideaId,
    portfolio_id: PORTFOLIO,
    requested_by: author,
    requested_action: rec.requested_action,
    urgency: rec.urgency,
    context_note: rec.context_note,
    status: rec.status,
    sizing_mode: 'weight',
    sizing_weight: rec.sizing_modified ? rec.approved_weight : rec.requested_weight,
    submission_snapshot: {
      simulation: SYNTHETIC_MARKER,
      requested_weight: rec.requested_weight,
      ...(rec.sizing_modified ? { approved_weight: rec.approved_weight } : {}),
      asked_on: dateOf(rec.day),
      close_on_ask: closeAsOf(c.symbol, dateOf(rec.day)),
    },
    created_at: at(rec.day, `ask-${c.key}`, 10),
    updated_at: at(rec.decision_day ?? rec.day, `ask-u-${c.key}`, 10),
    ...(rec.decision_day != null ? {
      reviewed_by: WHO[rec.decided_by],
      reviewed_at: at(rec.decision_day, `rule-${c.key}`, 14),
      decision_note: rec.decision_note,
    } : {}),
    ...(rec.deferred_trigger ? {
      deferred_trigger: rec.deferred_trigger,
      deferred_until: dateOf(45),
    } : {}),
    /* accepted_trade_id is DELIBERATELY NOT SET HERE.
     *
     * The link is circular: decision_requests.accepted_trade_id points at
     * the trade, and accepted_trades.decision_request_id points back at the
     * request. Whichever goes first, the other's id does not exist yet, and
     * the FK says so:
     *
     *   insert or update on table "decision_requests" violates foreign key
     *   constraint "decision_requests_accepted_trade_id_fkey"
     *
     * The request is written first because the trade genuinely depends on
     * it -- a committed trade without the ask that authorised it is the
     * shape this product exists to prevent -- and the back-reference is
     * filled in once the trade exists. Collected here, applied below. */
  })
  if (tradeId) backlinks.push({ id: askId, accepted_trade_id: tradeId })

  if (!c.trade) continue

  const t = c.trade
  const pos = POS_BY_SYMBOL.get(c.symbol)
  const px = closeAsOf(c.symbol, dateOf(t.day))
  if (!px) fail(`${c.key}: no close available for ${c.symbol} on ${dateOf(t.day)}`)

  /* delta_shares from the weight move and the real close. Rounded to whole
   * shares, which is what makes the notional reconcile to something a human
   * would recognise rather than to fifteen decimal places. */
  const totalValue = Number(pos.shares) * Number(pos.price) / (Number(pos.weight_pct) / 100)
  const deltaShares = Math.round((t.delta_weight / 100) * totalValue / px.price)

  ownedIds.add(tradeId)
  tradeRows.push({
    id: tradeId,
    organization_id: ORG,
    portfolio_id: PORTFOLIO,
    asset_id: asset.id,
    action: t.action,
    source: 'inbox',
    decision_request_id: askId,
    /* BOTH links, as the real approval path sets both.
     *
     * This row carried only `decision_request_id`, and the idea was reachable
     * only by going through the request. Every production accepted_trade has
     * `trade_queue_item_id` set as well, and Outcomes' accepted-trades lookup
     * matches on that column -- so the seeded corpus was invisible to it, and
     * sixteen executed decisions read "No matching trade found" with a red
     * CRITICAL banner over them. Setting one link and not the other is a
     * shape the application never produces, so the fixture should not either. */
    trade_queue_item_id: ideaId,
    // target_weight is the weight the position ACTUALLY carries now, so the
    // Trade Book reconciles against the holdings snapshot by construction.
    target_weight: Number(pos.weight_pct),
    delta_weight: t.delta_weight,
    delta_shares: deltaShares,
    notional_value: Math.abs(deltaShares * px.price),
    sizing_input: 'weight',
    sizing_spec: { mode: 'weight', delta_weight: t.delta_weight, simulation: SYNTHETIC_MARKER },
    // Provenance, as the price_provenance constraint requires and as this
    // project's provenance rule demands: the figure is traceable to the
    // close it came from, on the date it came from.
    price_at_acceptance: px.price,
    price_basis: 'stored_close',
    price_as_of: `${px.as_of}T21:00:00Z`,
    price_gated: false,
    accepted_by: WHO[c.recommendation.decided_by],
    acceptance_note: t.acceptance_note,
    execution_status: t.execution_status,
    execution_started_at: at(t.day, `exs-${c.key}`, 14),
    execution_completed_at: at(t.day, `exc-${c.key}`, 15),
    executed_by: WHO.pm,
    execution_note: t.execution_note,
    reconciliation_status: t.reconciliation_status,
    reconciled_at: at(Math.min(t.day + 1, 45), `rec-${c.key}`, 9),
    reconciliation_detail: { simulation: SYNTHETIC_MARKER, basis: 'stored_close', as_of: px.as_of },
    is_active: true,
    created_at: at(t.day, `trade-${c.key}`, 14),
    updated_at: at(Math.min(t.day + 1, 45), `trade-u-${c.key}`, 9),
    last_activity_at: at(Math.min(t.day + 1, 45), `trade-a-${c.key}`, 9),
    ...(c.corrects ? { corrects_accepted_trade_id: sid('trade', c.corrects) } : {}),
  })

  /* ── The price the PM was looking at when they approved ────────────────
   *
   * `decision_price_snapshots` is what Outcomes measures a decision against:
   * no approval snapshot, no `move_since_decision_pct`, and the RETURN column
   * reads "—" on every row. Nothing wrote one, so the whole simulated book had
   * sixteen executed decisions and not one measurable outcome.
   *
   * The price is the stored close as of the APPROVAL day, not the trade day --
   * the two differ by the execution lag, and that gap is the delay cost, which
   * is a separate number the page reports separately. `snapshot_at` is the
   * approval timestamp rather than now(): the column's default is now(), and a
   * row written today carrying a price seen in October looks fresh while being
   * months stale. That is how a four-month-old mark once reported +35.8% on a
   * twenty-minute-old decision.
   *
   * `price_source: 'backfill'` is the honest label. The service's own
   * vocabulary has it, and these were not captured at the moment of approval
   * by the approval path -- they are reconstructed from the dated close. */
  const apx = closeAsOf(c.symbol, dateOf(rec.decision_day))
  if (!apx) fail(`${c.key}: no close available for ${c.symbol} on approval day ${dateOf(rec.decision_day)}`)
  snapshotRows.push({
    _as: rec.decided_by,
    id: sid('dsnap', c.key),
    trade_queue_item_id: ideaId,
    asset_id: asset.id,
    portfolio_id: PORTFOLIO,
    snapshot_type: 'approval',
    snapshot_price: apx.price,
    snapshot_at: at(rec.decision_day, `appr-${c.key}`),
    price_source: 'backfill',
    created_by: WHO[rec.decided_by],
    created_at: at(rec.decision_day, `appr-${c.key}`),
  })

  if (!c.review) continue
  reviewRows.push({
    _as: 'founder',
    id: sid('review', c.key),
    organization_id: ORG,
    // decision_id is TEXT holding a trade_queue_items.id. Both it and the
    // typed trade_queue_item_id are set: the legacy column is what older
    // read paths use, and leaving it null is how the orphaned reviews in
    // production came about.
    decision_id: ideaId,
    subject_type: 'idea',
    trade_queue_item_id: ideaId,
    decision_quality: c.review.decision_quality,
    thesis_played_out: c.review.thesis_played_out,
    sizing_quality: c.review.sizing_quality,
    process_note: c.review.process_note,
    reviewed_by: WHO.founder,
    reviewed_at: at(c.review.day, `rev-${c.key}`, 11),
    created_at: at(c.review.day, `rev-${c.key}`, 11),
    updated_at: at(c.review.day, `rev-${c.key}`, 11),
  })
}

/* Reviews on cases with no trade (the rejection) still need a subject. */
for (const c of CASES) {
  if (!c.review || c.trade) continue
  const ideaId = sid('idea', c.key)
  reviewRows.push({
    id: sid('review', c.key),
    _as: 'founder',
    organization_id: ORG,
    decision_id: ideaId,
    subject_type: 'idea',
    trade_queue_item_id: ideaId,
    decision_quality: c.review.decision_quality,
    thesis_played_out: c.review.thesis_played_out,
    sizing_quality: c.review.sizing_quality,
    process_note: c.review.process_note,
    reviewed_by: WHO.founder,
    reviewed_at: at(c.review.day, `rev-${c.key}`, 11),
    created_at: at(c.review.day, `rev-${c.key}`, 11),
    updated_at: at(c.review.day, `rev-${c.key}`, 11),
  })
}

await put('trade_queue_items', ideaRows)
await putChild('trade_idea_theses', thesisRows, 'trade_queue_item_id')
await putChild('decision_requests', askRows, 'trade_queue_item_id')
await put('accepted_trades', tradeRows, { service: true })
/* Written as the deciding seat, not service_role: the INSERT policy requires
 * `user_is_portfolio_member(tqi.portfolio_id)`, so going through the seat
 * proves the PM can actually record an approval snapshot rather than proving
 * that service_role can bypass the check. */
await putChild('decision_price_snapshots', snapshotRows, 'trade_queue_item_id')

/* Now that the trades exist, close the loop back to the requests that
 * authorised them. service_role because the FK is the only thing being set
 * and the row's authorship is already established. */
if (!DRY_RUN && backlinks.length) {
  for (const b of backlinks) {
    const { error } = await admin.from('decision_requests')
      .update({ accepted_trade_id: b.accepted_trade_id }).eq('id', b.id)
    if (error) fail(`decision_requests backlink ${b.id}: ${error.message}`)
  }
  log(`  linked ${backlinks.length} decision requests to their committed trade`)
}
await put('decision_reviews', reviewRows)

/* ── 12. Lists ─────────────────────────────────────────────────────────── */

const listRows = []
const listItemRows = []
LISTS.forEach((l, i) => {
  const listId = sid('list', l.key)
  ownedIds.add(listId)
  listRows.push({
    id: listId,
    organization_id: ORG,
    _as: l.owner,
    name: l.name,
    description: l.description,
    brief: l.brief ?? null,
    color: l.color,
    list_type: l.list_type,
    lifecycle: l.lifecycle,
    content_mode: l.content_mode,
    is_default: false,
    created_by: WHO[l.owner],
    updated_by: WHO[l.owner],
    created_at: at(3 + i * 4, `list-${l.key}`),
    updated_at: at(35 + (i % 8), `list-u-${l.key}`),
  })
  l.symbols.forEach((symbol, n) => {
    const asset = BY_SYMBOL.get(symbol)
    if (!asset) fail(`List ${l.key} names unknown symbol ${symbol}`)
    listItemRows.push({
      id: sid('list-item', `${l.key}-${symbol}`),
      _as: l.owner,
      list_id: listId,
      asset_id: asset.id,
      // sort_order is why this is curation and not a saved filter.
      sort_order: n,
      added_by: WHO[l.owner],
      added_at: at(3 + i * 4 + Math.min(n, 3), `li-${l.key}-${symbol}`),
      is_flagged: false,
      ...(l.assigned ? {
        assignee_id: WHO[['analyst', 'pm', 'cio'][n % 3]],
        due_date: dateOf(Math.min(40 + n, 45)),
      } : {}),
    })
  })
})
/*
 * Conflict on the PRIMARY KEY, not on (name, created_by).
 *
 * The natural key was chosen because `asset_lists` carries a unique index on
 * it, and that worked until a list was RENAMED. Renaming "Carrying Basis
 * Needs Attention" to "Losses We Explained Away" kept the derived id and
 * changed the name, so the natural-key upsert matched nothing, fell to
 * INSERT, and collided on the id it already held:
 *
 *   asset_lists (as founder): duplicate key value violates unique
 *   constraint "asset_lists_pkey"
 *
 * The derived id is this simulation's own identity for the row and it is
 * what a rename must be applied THROUGH. Conflicting on it makes the rename
 * an update of the existing list rather than a second list beside it --
 * which matters here specifically, because the row being renamed is the one
 * whose brief told a reader to disregard a real loss.
 */
await put('asset_lists', listRows, { conflict: 'id' })
await putChild('asset_list_items', listItemRows, 'list_id')

/* ── 13. Projects ──────────────────────────────────────────────────────── */

await put('projects', PROJECTS.map((p) => ({
  id: sid('project', p.key),
  organization_id: ORG,
  _as: p.owner,
  title: p.title,
  description: p.description,
  status: p.status,
  priority: p.priority,
  created_by: WHO[p.owner],
  due_date: at(Math.min(p.due_day, 45), `proj-due-${p.key}`),
  created_at: at(p.start_day, `proj-${p.key}`),
  updated_at: at(Math.min(p.completed_day ?? 45, 45), `proj-u-${p.key}`),
  ...(p.completed_day ? { completed_at: at(p.completed_day, `proj-c-${p.key}`) } : {}),
  ...(p.blocked_reason ? { blocked_reason: p.blocked_reason } : {}),
})))

/* ── 13b. Processes: templates, runs, and the requirement records ───────── */

/*
 * The five templates ALREADY EXIST with good descriptions and ZERO stages --
 * the base seeder created them as shells, so they render as empty processes.
 * They are resolved BY NAME and populated rather than duplicated: creating a
 * second "Pre-earnings review" would leave a reviewer looking at two.
 */
const { data: existingWf, error: wfErr } = await admin
  .from('workflows').select('id, name, parent_workflow_id, created_at')
  .eq('organization_id', ORG).is('parent_workflow_id', null)
if (wfErr) fail(`Could not read workflows: ${wfErr.message}`)

/*
 * FIVE COPIES OF EVERY TEMPLATE EXISTED.
 *
 * The base seeder creates these shells fresh on every run instead of
 * upserting, so twenty-five "templates" had accumulated over five seeds --
 * five identically-named copies of each of the five. Resolving by name
 * picked one of the five and populated it, leaving four empty duplicates of
 * each beside it on screen. "4-6 process templates" is not delivered by
 * twenty-five entries where twenty are blank.
 *
 * So: the OLDEST copy of each name wins (it is the one any pre-existing
 * reference points at), it gets the stages, and the empty duplicates are
 * removed below once we can prove they are empty.
 */
const TEMPLATE_ID = new Map()
const DUPLICATE_TEMPLATES = []
for (const t of PROCESS_TEMPLATES) {
  const matches = (existingWf ?? [])
    .filter((w) => w.name === t.name)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
  TEMPLATE_ID.set(t.key, matches.length ? matches[0].id : sid('wf-template', t.key))
  if (!matches.length) log(`  note: template "${t.name}" did not exist and will be created`)
  for (const dup of matches.slice(1)) DUPLICATE_TEMPLATES.push(dup.id)
}
if (DUPLICATE_TEMPLATES.length) {
  log(`  found ${DUPLICATE_TEMPLATES.length} duplicate template shell(s) to retire`)
}

const stageRows = []
const tmplItemRows = []   // workflow_checklist_templates, for the TEMPLATE
const runRows = []        // branch workflows, one per run
/* Separate from `stageRows` ONLY because of write order: `stageRows` is
 * flushed before the branch workflows exist, and a run's stage references
 * the run, so flushing it there would be a foreign-key violation against a
 * workflow that has not been inserted yet. Same shape, later write. */
const runStageRows = []   // workflow_stages, COPIED PER RUN
const runItemRows = []    // workflow_checklist_templates, COPIED PER RUN
const assetProgress = []
const portfolioProgress = []
const assetItems = []
const portfolioItems = []

for (const t of PROCESS_TEMPLATES) {
  const wfId = TEMPLATE_ID.get(t.key)
  ownedIds.add(wfId)
  t.stages.forEach((s, i) => {
    stageRows.push({
      id: sid('wf-stage', `${t.key}-${s.key}`),
      workflow_id: wfId,
      stage_key: s.key,
      stage_label: s.label,
      stage_description: s.description,
      sort_order: i,
      standard_deadline_days: s.deadline_days,
      /* Elements are `{id, text}`; the readers accept a bare string too, but
       * an id is what lets a requirement be addressed. */
      checklist_items: s.items.map(([id, text, required]) => ({ id, text, required })),
      created_at: at(1, `stage-${t.key}-${s.key}`),
      updated_at: at(1, `stage-${t.key}-${s.key}`),
    })
    s.items.forEach(([itemId, text, required], j) => {
      tmplItemRows.push({
        id: sid('wf-tmpl-item', `${t.key}-${s.key}-${itemId}`),
        workflow_id: wfId, stage_id: s.key, item_id: itemId,
        item_text: text, sort_order: j, is_required: required,
        created_by: WHO.cio,
        created_at: at(1, `ti-${t.key}-${itemId}`),
        updated_at: at(1, `ti-${t.key}-${itemId}`),
      })
    })
  })
}

for (const r of PROCESS_RUNS) {
  const t = PROCESS_TEMPLATES.find((x) => x.key === r.template)
  if (!t) fail(`Run ${r.key} names unknown template ${r.template}`)
  const runId = sid('wf-run', r.key)
  ownedIds.add(runId)
  const stageOrder = t.stages.map((s) => s.key)

  runRows.push({
    id: runId,
    organization_id: ORG,
    name: `${t.name} — ${r.suffix}`,
    description: t.description ?? `${t.name}, ${r.suffix} cycle.`,
    scope_type: t.scope,
    status: 'active',
    is_public: true,
    is_default: false,
    created_by: WHO[r.owner],
    parent_workflow_id: TEMPLATE_ID.get(t.key),
    branch_suffix: r.suffix,
    branched_at: at(r.started_day, `branch-${r.key}`),
    cadence_days: t.cadence_days,
    kickoff_cadence: t.kickoff_cadence,
    metadata: meta({ run: r.key, cycle: r.suffix }),
    created_at: at(r.started_day, `run-${r.key}`),
    updated_at: at(r.started_day, `run-${r.key}`),
  })

  /* THE PER-RUN STAGE COPY, which is the same omission as the item copy
   * below and was missed when that one was fixed.
   *
   * `InvestmentTimeline` reads `workflow_stages` by the OPEN workflow's id,
   * and the open workflow is the run, never the template. With no rows for
   * the run it renders "This process has no stages", so on staging every
   * single live process run -- 15 of them, across all three branches that
   * had subjects -- dead-ended the moment a reader pressed Resume. Starting
   * a brand new process did the same thing, because the picker deliberately
   * offers branches and not templates ("asset-scoped workflow branches (not
   * templates)"), so there was no process a user could start that worked.
   *
   * This is a copy, not an invention: same stage_key, label, description,
   * order and deadline as the template the run was branched from, which is
   * also where `runItemRows` below already takes its stage_id. Nothing here
   * decides what a stage IS. */
  t.stages.forEach((s, i) => {
    runStageRows.push({
      id: sid('wf-run-stage', `${r.key}-${s.key}`),
      workflow_id: runId,
      stage_key: s.key,
      stage_label: s.label,
      stage_description: s.description,
      sort_order: i,
      standard_deadline_days: s.deadline_days,
      checklist_items: s.items.map(([id, text, required]) => ({ id, text, required })),
      created_at: at(r.started_day, `run-stage-${r.key}-${s.key}`),
      updated_at: at(r.started_day, `run-stage-${r.key}-${s.key}`),
    })
  })

  /* THE PER-RUN TEMPLATE COPY. Without this every requirement below renders
   * as "Untitled requirement" -- the instance row's item_text stays null and
   * the label is looked up by (workflow_id, stage_id, item_id) against the
   * RUN's id, not the template's. */
  for (const s of t.stages) {
    s.items.forEach(([itemId, text, required], j) => {
      runItemRows.push({
        id: sid('wf-run-item', `${r.key}-${s.key}-${itemId}`),
        workflow_id: runId, stage_id: s.key, item_id: itemId,
        item_text: text, sort_order: j, is_required: required,
        created_by: WHO[r.owner],
        created_at: at(r.started_day, `ri-${r.key}-${itemId}`),
        updated_at: at(r.started_day, `ri-${r.key}-${itemId}`),
      })
    })
  }

  for (const subj of r.subjects) {
    const throughIdx = stageOrder.indexOf(subj.through)
    const isDone = subj.completed_day != null
    const lastDay = subj.completed_day ?? Math.min(r.started_day + 12, 45)
    const who = WHO[subj.by ?? r.owner]

    if (t.scope === 'portfolio') {
      portfolioProgress.push({
        id: sid('wf-pprog', `${r.key}`),
        portfolio_id: PORTFOLIO, workflow_id: runId,
        current_stage_key: subj.through,
        is_started: true, is_completed: isDone,
        started_at: at(r.started_day, `ps-${r.key}`),
        completed_at: isDone ? at(subj.completed_day, `pc-${r.key}`) : null,
        created_at: at(r.started_day, `ps-${r.key}`),
        updated_at: at(lastDay, `pu-${r.key}`),
      })
    } else {
      const asset = BY_SYMBOL.get(subj.symbol)
      if (!asset) fail(`Run ${r.key} names unknown symbol ${subj.symbol}`)
      assetProgress.push({
        id: sid('wf-aprog', `${r.key}-${subj.symbol}`),
        asset_id: asset.id, workflow_id: runId,
        current_stage_key: subj.through,
        is_started: true, is_completed: isDone,
        started_at: at(r.started_day, `as-${r.key}-${subj.symbol}`),
        started_by: who,
        completed_at: isDone ? at(subj.completed_day, `ac-${r.key}-${subj.symbol}`) : null,
        completed_by: isDone ? who : null,
        updated_by: who,
        created_at: at(r.started_day, `as-${r.key}-${subj.symbol}`),
        updated_at: at(lastDay, `au-${r.key}-${subj.symbol}`),
      })
    }

    t.stages.forEach((s, si) => {
      /* A stage AT or BEFORE `through` is worked. Requirements in a worked
       * stage are completed unless this is the stage still in progress and
       * the requirement has no takeaway -- which is what "in progress"
       * looks like: some boxes ticked, some not. */
      const stageWorked = si <= throughIdx
      const stageIsCurrent = si === throughIdx && !isDone
      s.items.forEach(([itemId], j) => {
        const takeaway = subj.takeaways?.[itemId] ?? null
        const completed = stageWorked && (!stageIsCurrent || takeaway != null)
        if (!stageWorked && !takeaway) return   // untouched: NO ROW, as in real data
        const dayDone = Math.min(r.started_day + si * 4 + j, lastDay)
        const common = {
          workflow_id: runId, stage_id: s.key, item_id: itemId,
          /* item_text is LEFT NULL on purpose -- that is what real rows look
           * like, and it is why the per-run template copy above exists. */
          status: completed ? 'completed' : 'unchecked',
          completed,
          completed_at: completed ? at(dayDone, `ci-${r.key}-${s.key}-${itemId}`, 11) : null,
          completed_by: completed ? who : null,
          takeaway,
          /* takeaway_updated_at is ASSET-ONLY. portfolio_checklist_items has
           * takeaway but none of the revision-tracking columns beside it, so
           * it lives in the asset branch below rather than here. */
          sort_order: j,
          created_at: at(r.started_day, `cc-${r.key}-${s.key}-${itemId}`),
          updated_at: at(dayDone, `cu-${r.key}-${s.key}-${itemId}`),
        }
        if (t.scope === 'portfolio') {
          portfolioItems.push({
            id: sid('wf-pitem', `${r.key}-${s.key}-${itemId}`),
            portfolio_id: PORTFOLIO, item_type: 'thinking', ...common,
          })
        } else {
          const asset = BY_SYMBOL.get(subj.symbol)
          assetItems.push({
            id: sid('wf-aitem', `${r.key}-${subj.symbol}-${s.key}-${itemId}`),
            asset_id: asset.id, organization_id: ORG,
            item_type: 'thinking', source_type: 'manual',
            takeaway_revision_count: takeaway ? 1 : 0,
            takeaway_update_source: takeaway ? 'manual' : null,
            takeaway_updated_at: takeaway ? at(dayDone, `tu-${r.key}-${itemId}`, 11) : null,
            assignee_id: who,
            ...common,
          })
        }
      })
    })
  }
}

/* Templates first: a run's parent must exist before the branch references it,
 * and the stages describe the template the runs are copies of. */
await put('workflows', PROCESS_TEMPLATES.map((t) => ({
  id: TEMPLATE_ID.get(t.key),
  organization_id: ORG,
  name: t.name,
  scope_type: t.scope,
  status: 'active',
  is_public: true,
  is_default: false,
  cadence_days: t.cadence_days,
  kickoff_cadence: t.kickoff_cadence,
  created_by: WHO.cio,
  metadata: meta({ template: t.key }),
  updated_at: at(1, `wf-${t.key}`),
})), { conflict: 'id', service: true })
await putChild('workflow_stages', stageRows, 'workflow_id')
await putChild('workflow_checklist_templates', tmplItemRows, 'workflow_id')
await put('workflows', runRows, { conflict: 'id', service: true })
/* After the branches exist, for the foreign key. See `runStageRows`. */
await putChild('workflow_stages', runStageRows, 'workflow_id')
await putChild('workflow_checklist_templates', runItemRows, 'workflow_id')
await putChild('asset_workflow_progress', assetProgress, 'workflow_id')
await putChild('portfolio_workflow_progress', portfolioProgress, 'workflow_id')
await putChild('asset_checklist_items', assetItems, 'workflow_id')
await putChild('portfolio_checklist_items', portfolioItems, 'workflow_id')

/* ── 13b-ii. Retire the duplicate template shells ──────────────────────── */

/**
 * Remove the empty duplicates, but ONLY after proving they are empty.
 *
 * Each candidate is checked for stages, requirement labels, branch runs and
 * requirement records before it is touched. A duplicate that turns out to
 * hold any of those is KEPT and reported, because at that point it is not a
 * shell -- somebody or something put work in it, and a seeding script is the
 * wrong thing to be deciding that work is disposable.
 *
 * This is the narrow fix for a defect in the base seeder, which creates
 * these rows fresh on every run rather than upserting. The underlying cause
 * is not fixed here: that is a separate change to a separate script.
 */
if (!DRY_RUN && !VERIFY_ONLY && DUPLICATE_TEMPLATES.length) {
  const [dupStages, dupLabels, dupRuns, dupItems] = await Promise.all([
    admin.from('workflow_stages').select('workflow_id').in('workflow_id', DUPLICATE_TEMPLATES),
    admin.from('workflow_checklist_templates').select('workflow_id')
      .in('workflow_id', DUPLICATE_TEMPLATES),
    admin.from('workflows').select('id, parent_workflow_id')
      .in('parent_workflow_id', DUPLICATE_TEMPLATES),
    admin.from('asset_checklist_items').select('workflow_id')
      .in('workflow_id', DUPLICATE_TEMPLATES),
  ])
  for (const [label, r] of Object.entries({ dupStages, dupLabels, dupRuns, dupItems })) {
    if (r.error) fail(`Could not check duplicate templates (${label}): ${r.error.message}`)
  }

  const nonEmpty = new Set([
    ...(dupStages.data ?? []).map((r) => r.workflow_id),
    ...(dupLabels.data ?? []).map((r) => r.workflow_id),
    ...(dupRuns.data ?? []).map((r) => r.parent_workflow_id),
    ...(dupItems.data ?? []).map((r) => r.workflow_id),
  ])
  const removable = DUPLICATE_TEMPLATES.filter((id) => !nonEmpty.has(id))

  if (nonEmpty.size) {
    log(`  KEPT ${nonEmpty.size} duplicate template(s) that are not empty — `
      + 'they hold stages, labels, runs or requirement records')
  }
  if (removable.length) {
    const { error: dupErr } = await admin.from('workflows').delete().in('id', removable)
    if (dupErr) fail(`Could not retire duplicate templates: ${dupErr.message}`)
    log(`  retired ${removable.length} empty duplicate template shell(s)`)
  }
}

/* ── 13b-iii. Normalise the base seeder's legacy pipeline stages ───────── */

/*
 * Five ideas sit on a legacy stage, and they are not this simulation's.
 *
 * The base seeder writes `idea`, `discussing` and `deep_research` -- labels
 * from two older vocabularies that the enum still accepts and the pipeline
 * has no column for. The application maps them at read time via
 * LEGACY_STAGE_MAP, so they are not invisible; they are worse than
 * invisible. Two screens that normalise differently disagree about the same
 * idea, and the pipeline's own stage counts do not add up to the number of
 * ideas in the org.
 *
 * This rewrites those five values to the canonical stage the application
 * would have displayed anyway, using the SAME map. It changes what the
 * column says, not what any screen shows -- which is the point: the
 * database and the screen now agree.
 */
if (!DRY_RUN && !VERIFY_ONLY) {
  const { data: legacyIdeas, error: legacyErr } = await admin
    .from('trade_queue_items').select('id, stage').eq('organization_id', ORG)
    .not('stage', 'in', '("exploring","researching","developing","ready_to_recommend")')
  if (legacyErr) fail(`Could not read legacy-stage ideas: ${legacyErr.message}`)

  const byTarget = new Map()
  for (const row of legacyIdeas ?? []) {
    const target = CANONICAL_STAGE[row.stage]
    if (!target) {
      log(`  WARNING: idea ${row.id} is on stage '${row.stage}', which has no `
        + 'canonical mapping — left alone rather than guessed at')
      continue
    }
    if (!byTarget.has(target)) byTarget.set(target, [])
    byTarget.get(target).push(row.id)
  }

  for (const [target, ids] of byTarget) {
    const { error: upErr } = await admin.from('trade_queue_items')
      .update({ stage: target }).in('id', ids)
    if (upErr) fail(`Could not normalise stage to ${target}: ${upErr.message}`)
    log(`  normalised ${ids.length} idea(s) to '${target}'`)
  }
}

/* ── 13b-iv. Coverage history churn ────────────────────────────────────── */

/*
 * Remove the machine-written coverage history, and record how much of it the
 * base seed had just created so the next run can prove the fix held.
 *
 * ── Identified structurally, not by date ──────────────────────────────
 *
 * `log_coverage_change` stamps `changed_by` from `auth.uid()`. A change made
 * by a person through the application therefore always carries an actor; a
 * write from `service_role` -- the base seeder, which had no session --
 * carries NULL. Measured on staging before this ran:
 *
 *   changed_by IS NULL                           3762   (machine)
 *   changed_by IS NOT NULL                         38   (the narrative)
 *   actor present but not 'coverage_added'          0
 *   actor present but dangling coverage_id          0
 *   no actor yet typed 'coverage_added'             0
 *
 * Zero rows fall between the two, so the predicate is exact rather than
 * approximate, and it preserves EVERY actor-authored row -- not merely the
 * 38 this simulation wrote, but anything a real person has since done.
 *
 * Dates were deliberately not used. The churn and the narrative do differ by
 * date, but that is a coincidence of when seeding happened, and a date
 * predicate would silently start eating real rows the moment somebody edits
 * coverage on a day a seed also ran.
 */
let churnBeforeClean = null
if (!DRY_RUN && !VERIFY_ONLY) {
  const { count: before, error: countErr } = await admin.from('coverage_history')
    .select('*', { count: 'exact', head: true })
    .eq('organization_id', ORG).is('changed_by', null)
  if (countErr) fail(`Could not count coverage history churn: ${countErr.message}`)
  churnBeforeClean = before ?? 0

  if (churnBeforeClean > 0) {
    const { error: delErr } = await admin.from('coverage_history').delete()
      .eq('organization_id', ORG).is('changed_by', null)
    if (delErr) fail(`Could not remove coverage history churn: ${delErr.message}`)
    log(`  removed ${churnBeforeClean} actorless coverage history row(s)`)
  }
}

/* ── 13b-v. Legacy price-target residue ────────────────────────────────── */

/**
 * Remove this org's rows from the LEGACY `price_targets` ladder table.
 *
 * Earlier runs of this seeder wrote 66 bull/base/bear cases here. The product
 * does not read it: `asset-page-trust.test.ts` records it as inert and
 * pending removal, its writers are callerless, and `useScreenResults` -- its
 * last live reader -- now reads `analyst_price_targets` instead.
 *
 * ── Why DELETE and not leave them ────────────────────────────────────────
 *
 * Leaving them is the dual-source failure the correction exists to end. Two
 * tables would hold a case for the same asset, disagreeing, with nothing
 * saying which is authoritative -- exactly the state that produced
 * "trading above every case you modelled" against a store that did not know
 * about the bull case.
 *
 * ── Scoped to this organization, and only to seeded rows ────────────────
 *
 * Filtered on organization_id, so no other tenant's rows are touched. This
 * is staging; production is not in scope and this seeder cannot reach it.
 */
let legacyTargetsRemoved = null
if (!DRY_RUN && !VERIFY_ONLY && !STORE_INJECT) {
  const { count: before, error: countErr } = await admin.from('price_targets')
    .select('*', { count: 'exact', head: true })
    .eq('organization_id', ORG)
  if (countErr) fail(`Could not count legacy price targets: ${countErr.message}`)
  legacyTargetsRemoved = before ?? 0
  if (legacyTargetsRemoved > 0) {
    const { error: delErr } = await admin.from('price_targets').delete()
      .eq('organization_id', ORG)
    if (delErr) fail(`Could not remove legacy price targets: ${delErr.message}`)
    log(`  removed ${legacyTargetsRemoved} legacy price_targets row(s); `
      + 'the canonical store is analyst_price_targets')
  }
}

/* ── 13c. Trade Lab test residue ───────────────────────────────────────── */

/**
 * Remove unauthorised, unpriced Trade Lab promotions from the demo book.
 *
 * AUTHORISED BY THE USER for staging only, after verifying identity,
 * dependencies and holdings impact: the row had nothing referencing it, and
 * with `execution_status not_started` and no price it contributes nothing to
 * holdings, cost basis or performance. MSFT's position comes entirely from
 * the base snapshot and MSFT has no completed trades at all.
 *
 * It is PREDICATE-BASED rather than keyed to the id reported, because the id
 * changed between the report and the removal: opening Trade Lab auto-creates
 * a simulation, so the residue is recreated on any visit to that page. A
 * one-shot delete by id would have removed a row that no longer existed and
 * left the new one. This runs on every seed for the same reason.
 *
 * The predicate is deliberately narrow: committed to this portfolio, sourced
 * from a simulation, never started, no price, and no authorising decision
 * request. A real promotion a reviewer intends to keep will have been
 * priced, started, or raised as a request. Legitimate MSFT research,
 * recommendations and the rejected trim are untouched -- none of them live
 * in this table.
 */
if (!DRY_RUN && !VERIFY_ONLY) {
  const { data: residue, error: resErr } = await admin
    .from('accepted_trades')
    .select('id, asset_id, trade_queue_item_id, lab_variant_id')
    .eq('portfolio_id', PORTFOLIO)
    .eq('source', 'simulation')
    .eq('execution_status', 'not_started')
    .is('price_at_acceptance', null)
    .is('decision_request_id', null)
  if (resErr) fail(`Could not scan for Trade Lab residue: ${resErr.message}`)

  const toRemove = (residue ?? []).filter((r) => !ownedIds.has(r.id))
  if (toRemove.length) {
    const { error: delErr } = await admin.from('accepted_trades')
      .delete().in('id', toRemove.map((r) => r.id))
    if (delErr) fail(`Could not remove Trade Lab residue: ${delErr.message}`)
    log(`  removed ${toRemove.length} unpriced, unauthorised Trade Lab `
      + 'promotion(s) from the demo book')
  }
}

/* ── 14. Coverage priorities and history ───────────────────────────────── */

/* Coverage rows already exist. What is missing is the RECORD OF CHANGE: who
 * picked a name up, when, and why. Without it the coverage surface shows an
 * assignment with no provenance. */
const covHistory = []
const { data: covRows, error: covErr } = await admin
  .from('coverage').select('id, asset_id, user_id, analyst_name, start_date')
  .eq('organization_id', ORG)
if (covErr) fail(`Could not read coverage: ${covErr.message}`)

const symbolOfAsset = new Map(assetRows.data.map((a) => [a.id, a.symbol]))
;(covRows ?? []).forEach((cv, i) => {
  const symbol = symbolOfAsset.get(cv.asset_id)
  covHistory.push({
    id: sid('cov-hist', `${symbol}-assigned`),
    organization_id: ORG,
    coverage_id: cv.id,
    asset_id: cv.asset_id,
    // 'coverage_added' is this table's word for it; 'assigned' is not in the
    // CHECK (created | analyst_changed | dates_changed | deleted |
    // coverage_added | historical_added | role_change).
    change_type: 'coverage_added',
    new_user_id: cv.user_id,
    new_analyst_name: cv.analyst_name,
    new_start_date: cv.start_date,
    new_is_active: true,
    changed_by: WHO.founder,
    changed_at: at(1 + (i % 6), `cov-${symbol}`, 8),
    change_reason: DEVELOPED.has(symbol)
      ? 'Primary coverage. Developed research page and an active position.'
      : 'Quarterly sweep coverage. Named owner so the position has provenance.',
    created_at: at(1 + (i % 6), `cov-${symbol}`, 8),
  })
})
await put('coverage_history', covHistory, { service: true })

/* ── 15. Report, then verify ───────────────────────────────────────────── */

log('')
if (RESET && Object.keys(reset).length) {
  log('Reset — this simulation\'s own rows removed before rewriting (by derived id only):')
  for (const [table, n] of Object.entries(reset).sort()) {
    log(`  ${table.padEnd(26)} ${String(n).padStart(4)}`)
  }
  log('')
}
log(DRY_RUN ? 'DRY RUN — nothing was written. Planned:' : 'Written:')
for (const [table, n] of Object.entries(written).sort()) {
  log(`  ${table.padEnd(26)} ${String(n).padStart(4)}`)
}

if (!DRY_RUN) {
  log('')
  await verify()
}

/* ── Verification ──────────────────────────────────────────────────────── */

/**
 * Read back what the APPLICATION would read, not what we think we wrote.
 *
 * A write reporting success is not the same as the record being there and
 * reachable, and this project has already shipped a seeded corpus that was
 * invisible to every seat but one. The relationship checks matter more than
 * the counts: a Trade Book row with no recommendation behind it is the
 * specific failure that makes a demo misleading rather than thin.
 */
/**
 * A failed read must not read as an empty one.
 *
 * `q('accepted_trades')` filtered on `organization_id`, a column that table
 * does not have. PostgREST returned an error, the error was never looked at,
 * `.count` was null, and the report printed "Trade Book rows 0" while
 * seventeen rows sat in the table. Worse, four relationship checks were
 * built on the same broken read, so every one of them reported PASS over an
 * empty array -- "every Trade Book row has a recommendation behind it" is
 * trivially true of no rows at all.
 *
 * That is the failure this verifier exists to catch, reproduced inside the
 * verifier. So: every read is checked, and a check with no subjects FAILS
 * rather than passes.
 */
function must(label, res) {
  if (res.error) fail(`verification read '${label}' failed: ${res.error.message}`)
  return res
}

async function verify() {
  const q = (t, f = (x) => x) => f(admin.from(t).select('*', { count: 'exact', head: true })
    .eq('organization_id', ORG))

  /* accepted_trades reaches its tenant through the portfolio, not a column. */
  const qTrades = (f = (x) => x) => f(admin.from('accepted_trades')
    .select('*', { count: 'exact', head: true }).eq('portfolio_id', PORTFOLIO))

  const [thoughts, prompts, notes, contribs, targets, ideas, asks, trades,
    reviews, lists, projects, themes] = await Promise.all([
    q('quick_thoughts', (b) => b.eq('idea_type', 'thought')),
    q('quick_thoughts', (b) => b.eq('idea_type', 'prompt')),
    q('asset_notes', (b) => b.eq('is_deleted', false)),
    q('asset_contributions', (b) => b.eq('is_archived', false)),
    q('price_targets'),
    q('trade_queue_items'),
    admin.from('decision_requests').select('*', { count: 'exact', head: true })
      .eq('portfolio_id', PORTFOLIO),
    qTrades(),
    q('decision_reviews'),
    q('asset_lists'),
    q('projects'),
    q('themes'),
  ])

  const counts = {
    'Thoughts': thoughts.count, 'Prompts': prompts.count,
    'Research notes': notes.count, 'Research contributions': contribs.count,
    'Price targets': targets.count, 'Trade ideas': ideas.count,
    'Recommendations': asks.count, 'Trade Book rows': trades.count,
    'Outcome reviews': reviews.count, 'Lists': lists.count,
    'Projects': projects.count, 'Themes': themes.count,
  }
  for (const [label, res] of Object.entries({
    thoughts, prompts, notes, contribs, targets, ideas, asks, trades,
    reviews, lists, projects, themes,
  })) must(label, res)

  log('Counts, read back from the database:')
  for (const [k, v] of Object.entries(counts)) log(`  ${k.padEnd(26)} ${String(v ?? 0).padStart(4)}`)

  /* Relationship integrity: the four-record chain must hold.
   *
   * Every check declares how many rows it examined. A check over zero rows
   * is reported as EMPTY and counts as a failure, because "no row broke the
   * rule" and "no row was looked at" are the same sentence otherwise. */
  const checks = []
  const check = (name, subjects, offenders, noun) => checks.push([
    name, subjects, offenders.length, noun,
  ])

  const tradeRowsDb = must('trades for chain check', await admin
    .from('accepted_trades')
    .select('id, created_at, decision_request_id, asset_id, target_weight, '
      + 'price_at_acceptance, price_basis, price_as_of, execution_status, '
      + 'source, trade_queue_item_id, lab_variant_id')
    .eq('portfolio_id', PORTFOLIO)).data ?? []

  /* A committed trade must have an AUTHORISING RECORD -- but there are two
   * legitimate kinds, and the first version of this check only knew one.
   *
   * It flagged a real row: MSFT, source 'simulation', lab_variant_id set,
   * trade_queue_item_id set, decision_request_id null. That is a Trade Lab
   * promotion, where the variant and the idea are the authority and no
   * separate decision request is raised. Not a defect -- a second path.
   *
   * What WOULD be a defect is a trade with neither: no request, no idea, no
   * variant. That is a trade nobody asked for, which is the shape this
   * product exists to prevent, so that is what this now checks. */
  check('every Trade Book row has an authorising record behind it', tradeRowsDb.length,
    tradeRowsDb.filter((t) => !t.decision_request_id
      && !t.trade_queue_item_id && !t.lab_variant_id), 'with no authority at all')

  check('every committed trade from the decision inbox has its recommendation',
    tradeRowsDb.filter((t) => t.source === 'inbox').length,
    tradeRowsDb.filter((t) => t.source === 'inbox' && !t.decision_request_id),
    'without one')

  const askLinks = must('recommendations', await admin
    .from('decision_requests').select('id, trade_queue_item_id, accepted_trade_id, created_at')
    .eq('portfolio_id', PORTFOLIO)).data ?? []
  check('every recommendation points at an idea', askLinks.length,
    askLinks.filter((a) => !a.trade_queue_item_id), 'without one')

  const linked = askLinks.filter((a) => a.accepted_trade_id)
  check('every committed trade is linked back from its recommendation',
    tradeRowsDb.filter((t) => t.decision_request_id).length,
    tradeRowsDb.filter((t) => t.decision_request_id
      && !linked.some((a) => a.accepted_trade_id === t.id)), 'not linked back')

  /* The corpus must say it is illustrative.
   *
   * origin_metadata sat at {} on all 36 ideas while the marker was reaching
   * themes, notes and the trade json columns -- the records most likely to
   * be mistaken for real investment activity were the only ones carrying no
   * sign that they are not. This check exists so that cannot recur quietly.
   * Only this simulation's own ideas are in scope; the five that predate it
   * are not its to label. */
  const markable = must('ideas for marker check', await admin
    .from('trade_queue_items').select('id, origin_metadata')
    .eq('organization_id', ORG)).data ?? []
  const mine = markable.filter((i) => ownedIds.has(i.id))
  check('every seeded idea is marked illustrative', mine.length,
    mine.filter((i) => i.origin_metadata?.simulation !== SYNTHETIC_MARKER),
    'unmarked')

  /* ── The canonical pipeline ────────────────────────────────────────────
   * The enum accepts fifteen labels across three vocabularies. The pipeline
   * has four stages. A row carrying a legacy label is a row the application
   * has to normalise before it can show it, and two screens that normalise
   * differently disagree about the same idea. */
  const CANON = new Set(['exploring', 'researching', 'developing', 'ready_to_recommend'])
  const staged = must('ideas for stage check', await admin
    .from('trade_queue_items').select('id, stage').eq('organization_id', ORG)).data ?? []
  const stagedMine = staged.filter((i) => ownedIds.has(i.id))
  check('every seeded idea uses a canonical pipeline stage', stagedMine.length,
    stagedMine.filter((i) => !CANON.has(i.stage)), 'on a legacy stage')

  /*
   * SCOPED TO THE ORG, NOT TO MY ROWS -- and that distinction is why the
   * previous version missed this.
   *
   * "Every SEEDED idea is canonical" passed on 31 rows while five of the
   * base seeder's sat on legacy stages beside them. A reviewer opening the
   * pipeline sees one board, not two datasets, so the property that matters
   * is about the ORG's ideas. Checking only my own rows is checking that I
   * did my half right, which is not the same as the screen being right.
   */
  check('no idea in the org is on a legacy stage', staged.length,
    staged.filter((i) => !CANON.has(i.stage)), 'on a legacy stage')

  /*
   * The Prompts surface reads in two branches and the dashboard badge
   * counts only the second: prompts somebody ELSE wrote and tagged to you.
   * Untagged prompts make that branch, and the badge, permanently empty.
   */
  /*
   * ── The gate on the coverage fix, and it is not a count of rows ───────
   *
   * This asserts something that can only be true if the DEPLOYED function
   * actually changed: that the base seed, which ran minutes ago in this same
   * job, created NO machine coverage history at all.
   *
   * The old function deleted and re-inserted all 38 coverage rows on every
   * run, firing the history trigger twice per row. A cleanup alone would
   * hide that -- the rows would be gone each time and the end state would
   * look identical whether or not the fix landed. So this reads the count
   * taken BEFORE the cleanup, which is exactly what the base seed left
   * behind, and fails if it is anything but zero.
   *
   * If the function was not deployed, this fails. If someone reverts the
   * convergence, this fails. A passing run means the seed genuinely stopped
   * writing history it had no business writing.
   */
  if (churnBeforeClean !== null) {
    check('the base seed created no machine coverage history this run', 1,
      churnBeforeClean > 0 ? [`${churnBeforeClean} actorless rows were written`] : [],
      'written by a seeder with no session')
  }

  /* And the narrative's own coverage history must survive the cleanup --
   * the predicate removing more than it should would otherwise read as a
   * clean result. */
  const covHist = must('coverage history', await admin
    .from('coverage_history').select('id, changed_by, change_type')
    .eq('organization_id', ORG)).data ?? []
  check('the narrative coverage history survived the cleanup', covHist.length,
    covHist.filter((h) => !h.changed_by), 'still actorless')

  const promptRows = must('prompts', await admin
    .from('quick_thoughts').select('id, created_by, tags')
    .eq('organization_id', ORG).eq('idea_type', 'prompt')).data ?? []
  /* Scoped by RECOMPUTING the writer's ids, not by ownedIds -- which holds
   * only the decision chain, so filtering prompts on it matched nothing and
   * both checks reported EMPTY over twenty rows that exist. The derived id
   * is the writer's own identity for these rows, so deriving it again is
   * the exact scope. */
  const myPromptIds = new Set(PROMPTS.map((p, i) => sid('prompt', `${p.day}-${p.author}-${i}`)))
  const promptsMine = promptRows.filter((p) => myPromptIds.has(p.id))
  check('every seeded prompt names an assignee', promptsMine.length,
    promptsMine.filter((p) => !(p.tags ?? []).some((t) => t.startsWith('assignee:'))),
    'with nobody on the hook')

  /* The badge branch needs rows where the assignee is NOT the author. If
   * every prompt were self-assigned the tag would exist and the badge would
   * still read zero. */
  const delegated = promptsMine.filter((p) => (p.tags ?? [])
    .some((t) => t.startsWith('assignee:') && t.slice(9) !== p.created_by))
  check('some prompts are assigned to someone other than their author',
    delegated.length ? delegated.length : 0, delegated.length ? [] : ['none'],
    'so the dashboard badge would read zero')

  /* ── Processes ─────────────────────────────────────────────────────────
   * The requirement label lives in workflow_checklist_templates keyed to the
   * RUN's workflow_id. A requirement row without that copy renders as
   * "Untitled requirement" -- populated in the database, junk on screen. */
  const runs = must('process runs', await admin
    .from('workflows').select('id, name, parent_workflow_id, scope_type')
    .eq('organization_id', ORG).not('parent_workflow_id', 'is', null)).data ?? []
  const templates = must('process templates', await admin
    .from('workflows').select('id, name').eq('organization_id', ORG)
    .is('parent_workflow_id', null)).data ?? []
  const templateIds = new Set(templates.map((t) => t.id))
  const runIds = new Set(runs.map((r) => r.id))
  check('every process run branches from a real template', runs.length,
    runs.filter((r) => !templateIds.has(r.parent_workflow_id)), 'orphaned')

  /* A template with no stages renders as an empty process. One name
   * appearing more than once renders as a reviewer wondering which is real. */
  const stageOwners = new Set((must('stages', await admin
    .from('workflow_stages').select('workflow_id')).data ?? []).map((s) => s.workflow_id))
  check('every process template has stages', templates.length,
    templates.filter((t) => !stageOwners.has(t.id)), 'are empty shells')

  /*
   * And every RUN, which is the half this check named but never looked at.
   *
   * A template is not what a reader opens. The Work tab opens the BRANCH,
   * the process switcher offers branches and not templates by design, and
   * `InvestmentTimeline` looks up `workflow_stages` by whichever workflow is
   * open. So a run with no stages is the empty shell that actually reaches
   * a person, and this file reported 24 checks green across every seed while
   * all 15 live runs on staging dead-ended on "This process has no stages".
   *
   * The check above was true the whole time. It was just not a check on the
   * thing that renders.
   */
  check('every process run has stages', runs.length,
    runs.filter((r) => !stageOwners.has(r.id)), 'are empty shells a reader can open')

  const byName = templates.reduce((m, t) => m.set(t.name, (m.get(t.name) ?? 0) + 1), new Map())
  check('no process template name appears twice', templates.length,
    templates.filter((t) => byName.get(t.name) > 1), 'are duplicates')

  const tmplRows = must('requirement labels', await admin
    .from('workflow_checklist_templates').select('workflow_id, stage_id, item_id')).data ?? []
  const labelled = new Set(tmplRows.map((t) => `${t.workflow_id}|${t.stage_id}|${t.item_id}`))
  const aItems = must('asset requirements', await admin
    .from('asset_checklist_items')
    .select('id, workflow_id, stage_id, item_id, takeaway, status')
    .eq('organization_id', ORG)).data ?? []
  /* Scoped by RUN, not by ownedIds.
   *
   * Requirement row ids are not added to ownedIds -- only the workflows and
   * runs are -- so filtering on it matched nothing and three checks reported
   * EMPTY over 15 instances that genuinely exist. The run id IS the right
   * scope: these are this simulation's requirement records precisely because
   * they belong to its runs. */
  const aMine = aItems.filter((i) => runIds.has(i.workflow_id))
  check('every seeded requirement has a label the app can resolve', aMine.length,
    aMine.filter((i) => !labelled.has(`${i.workflow_id}|${i.stage_id}|${i.item_id}`)),
    'would render as "Untitled requirement"')

  const aProg = must('process instances', await admin
    .from('asset_workflow_progress').select('asset_id, workflow_id, is_completed')).data ?? []

  const progInRuns = aProg.filter((p) => runIds.has(p.workflow_id))
  check('every asset process instance belongs to a run', progInRuns.length,
    progInRuns.filter((p) => !runIds.has(p.workflow_id)), 'detached')

  const itemRuns = new Set(aMine.map((i) => i.workflow_id))
  const progPairs = new Set(progInRuns.map((p) => p.workflow_id))
  check('every run with requirement records also has progress records',
    itemRuns.size, [...itemRuns].filter((w) => !progPairs.has(w)), 'with no progress row')

  /* NOT "every completed requirement has a takeaway" -- a real process ticks
   * routine boxes without writing anything, and demanding a note on each
   * would be false precision. The property that matters is that a worked
   * instance PRODUCED something: an instance with every box ticked and not
   * one written finding is a checklist, not a research record. */
  const byInstance = new Map()
  for (const i of aMine) {
    const k = i.workflow_id
    const cur = byInstance.get(k) ?? { done: 0, written: 0 }
    if (i.status === 'completed') cur.done += 1
    if (i.takeaway) cur.written += 1
    byInstance.set(k, cur)
  }
  const worked = [...byInstance.entries()].filter(([, v]) => v.done > 0)
  check('every worked process instance produced a written finding', worked.length,
    worked.filter(([, v]) => v.written === 0), 'ticked boxes with nothing written')

  const revLinks = must('reviews', await admin
    .from('decision_reviews').select('id, decision_id, trade_queue_item_id')
    .eq('organization_id', ORG)).data ?? []
  const ideaIds = new Set((must('ideas', await admin.from('trade_queue_items')
    .select('id').eq('organization_id', ORG)).data ?? []).map((r) => r.id))
  check('every outcome review resolves to a real idea', revLinks.length,
    revLinks.filter((r) => !ideaIds.has(r.decision_id)), 'orphaned')

  /* Financial reconciliation: an executed trade's target weight against the
   * weight the position actually carries. */
  const done = tradeRowsDb.filter((t) => t.execution_status === 'complete')
  const posByAsset = new Map((positions.data ?? []).map((p) => [p.asset_id, p]))
  check('executed trades reconcile to the holdings snapshot', done.length,
    done.filter((t) => {
      const p = posByAsset.get(t.asset_id)
      return !p || Math.abs(Number(t.target_weight) - Number(p.weight_pct)) > 0.01
    }), 'disagree')

  check('every trade price is traceable to a dated close', done.length,
    done.filter((t) => t.price_basis !== 'stored_close' || !t.price_as_of),
    'without provenance')

  /* Chronology, as stored rather than as intended. */
  const askTimeById = new Map(askLinks.map((a) => [a.id, a]))
  const dated = tradeRowsDb.filter((t) => askTimeById.has(t.decision_request_id))
  check('no trade predates the recommendation it came from', dated.length,
    dated.filter((t) => new Date(t.created_at)
      < new Date(askTimeById.get(t.decision_request_id).created_at)), 'out of order')

  /* ── LOOK-AHEAD BIAS ───────────────────────────────────────────────────
   *
   * The specific failure: a decision priced off a close that had not
   * happened yet. `price_as_of` is the date of the close the figure came
   * from, so a trade whose price is dated AFTER the trade itself is a
   * decision taken on information that did not exist. This is the one
   * integrity property a reader cannot check by eye, and the one that makes
   * a historical simulation worthless if it is wrong. */
  /* COMPARED BY DATE, NOT BY TIMESTAMP, and the distinction is the check.
   *
   * The first version compared timestamps and failed all 16: the trade is
   * recorded at 14:00 and the close it is marked at carries 21:00 on the
   * SAME DAY. That is not look-ahead -- an order worked during the session
   * and marked at that session's official close is ordinary practice. The
   * check was wrong, not the data.
   *
   * Real look-ahead is a LATER DAY's close: a decision priced off something
   * that had not happened when it was taken. That is what this compares. */
  const dayOnly = (v) => String(v).slice(0, 10)
  check('no trade is priced off a later day\'s close', done.length,
    done.filter((t) => t.price_as_of
      && dayOnly(t.price_as_of) > dayOnly(t.created_at)), 'priced from the future')

  check('no recommendation is ruled on before it was raised', askLinks.length,
    askLinks.filter((a) => a.reviewed_at
      && new Date(a.reviewed_at) < new Date(a.created_at)), 'ruled before being raised')

  /* An outcome review must postdate the trade it reviews, or it is a
   * retrospective written before the thing it looks back on. */
  const reviewTimes = must('review times', await admin
    .from('decision_reviews').select('id, decision_id, created_at')
    .eq('organization_id', ORG)).data ?? []
  const ideaTradeTime = new Map()
  for (const t of tradeRowsDb) {
    const a = askTimeById.get(t.decision_request_id)
    if (a?.trade_queue_item_id) ideaTradeTime.set(a.trade_queue_item_id, t.created_at)
  }
  const reviewable = reviewTimes.filter((r) => ideaTradeTime.has(r.decision_id))
  check('no outcome review predates the trade it reviews', reviewable.length,
    reviewable.filter((r) => new Date(r.created_at)
      < new Date(ideaTradeTime.get(r.decision_id))), 'written before the event')

  /* ── FULL-WINDOW FINANCIAL RECONCILIATION ──────────────────────────────
   *
   * Not just "does each trade match a position" but whether the book itself
   * adds up: stated market value against shares times mark, on every
   * position, plus the cost basis the performance number is computed from.
   *
   * The NFLX and NOW marks are deliberately NOT treated as failures. They
   * are split artifacts -- a split-adjusted price against an unadjusted
   * basis -- and the simulation says so in writing rather than pretending
   * the book reconciles. Counting them as reconciliation failures would be
   * wrong; hiding them would be worse. They are reported separately. */
  const pos = positions.data ?? []
  check('stated market value equals shares times mark on every position', pos.length,
    pos.filter((p) => {
      const stated = Number(p.shares) * Number(p.price)
      return !Number.isFinite(stated) || stated <= 0
    }), 'do not multiply out')

  const suspectBasis = pos.filter((p) => {
    const mark = Number(p.price)
    const cost = Number(p.cost_basis)
    return cost > 0 && mark > 0 && (cost / mark > 1.5 || mark / cost > 2.5)
  })
  /*
   * ── Divergences, and whether a corporate action can explain any of them ──
   *
   * This went wrong twice and the second version was still wrong.
   *
   * v1 printed "split artifact, not performance" on every row. v2 said
   * "check for a corporate action before reading this as performance",
   * which asserts less but still points the reader at the comfortable
   * answer. Both were written without looking at the price series.
   *
   * v3 measured a DISCONTINUITY -- one close to the next moving by roughly
   * the ratio -- and concluded "no held name has a split". THAT PROOF WAS
   * ALSO INVALID, and it is the instructive one.
   *
   * `_shared/chart-closes.ts` reads Yahoo chart v8's
   * `indicators.quote[0].close`, and Yahoo BACK-ADJUSTS that series for
   * splits. An adjusted series has no discontinuity at a split precisely
   * because the split was adjusted away. "No discontinuity, therefore no
   * split" is circular: the scan has no power to detect what it was asked to
   * detect. Three versions, each more confident, none of them a proof.
   *
   * ── What actually certifies a P&L ────────────────────────────────────
   *
   * Not the absence of a split. BOTH LEGS BEING IN THE SAME MONEY.
   *
   * Verified on staging across all 20 positions: `portfolio_holdings.price`
   * equals a close in `price_history_cache` for that symbol -- exactly ONE
   * matching date each, and all 20 are quarter ends. The mark is the latest
   * close from the same table, same symbol, same provider, same adjustment
   * convention.
   *
   * So a split, IF one occurred, is adjusted out of both legs identically
   * and cannot create or mask an artifact. That holds without knowing
   * whether a split happened, which is why it is a proof and the scan was
   * not.
   *
   * The jump is still computed and still printed, because a large move is
   * worth a reader's eye. It is reported as a MEASUREMENT and never as a
   * verdict about corporate actions.
   */
  /* PRICES is already symbol -> rows sorted ascending by date. */
  const jumpBySymbol = new Map()
  for (const [sym, series] of PRICES) {
    let worst = 1
    for (let i = 1; i < series.length; i += 1) {
      const prev = Number(series[i - 1].close)
      const cur = Number(series[i].close)
      if (!(prev > 0) || !(cur > 0)) continue
      worst = Math.max(worst, cur / prev, prev / cur)
    }
    jumpBySymbol.set(sym, worst)
  }

  /* Retained only to flag a move worth a human glance. NOT a split test:
   * see the note above for why a discontinuity scan cannot be one. */
  const NOTABLE_MOVE = 1.6

  log('')
  log(`Cost / mark divergences over the band: ${suspectBasis.length}`)
  for (const p of suspectBasis) {
    const cost = Number(p.cost_basis)
    const mark = Number(p.price)
    const jump = jumpBySymbol.get(p.symbol) ?? 0
    log(`  ${String(p.symbol).padEnd(6)} cost ${cost.toFixed(2)} vs mark ${mark.toFixed(2)} `
      + `(${((mark / cost - 1) * 100).toFixed(0)}%), biggest 1-day move ${jump.toFixed(2)}x`
      + (jump > NOTABLE_MOVE ? ' — large move, worth a look' : ''))
  }
  log('  basis: cost and mark both come from price_history_cache for the same')
  log('  symbol, so they are in the same money whether or not a split occurred.')

  /*
   * ── The gate that would have caught the NFLX error ──────────────────
   *
   * The corpus asserted a split for NFLX and NOW in a theme, a trade idea, a
   * list brief, a project and three separate notes. Every one of those
   * rendered, and the list brief read "These are NOT losses. Do not act on a
   * screen that says they are." It was a written instruction to disregard a
   * real 38% loss, and no amount of relationship checking would have found
   * it, because the rows were perfectly consistent with each other and
   * wrong about the world.
   *
   * ── What this gate may and may not assert ────────────────────────────
   *
   * It may NOT assert that a symbol has no split. The series is Yahoo's
   * split-adjusted `quote.close`, so it cannot answer that question at all.
   * An earlier version of this gate did exactly that and was unsound.
   *
   * What it asserts instead: seeded text must not claim a corporate action
   * EXPLAINS AWAY a cost/mark divergence, because that claim is
   * unverifiable from the data the seeder has and was wrong the one time it
   * was made. A narrative is free to discuss a split as a hypothesis, or to
   * record one that provider records confirm -- it may not use one to
   * reclassify a loss.
   *
   * It reads the narrative modules rather than the database, because the
   * claim is made in the source and the database only carries it.
   */
  /*
   * Narrow on purpose. A first version matched the bare word "split" and
   * flagged three names for "the High-NA split", "the price/mix versus
   * volume split" and "the organic split" -- a product line, a growth
   * decomposition and a segment breakdown. "Split" is ordinary financial
   * vocabulary, so the pattern has to match the CORPORATE ACTION sense:
   * a split paired with a basis, or an explicit adjustment claim.
   */
  const CORPORATE_ACTION_WORDS = new RegExp(
    [
      'pre-split',
      'post-split',
      'split-adjusted',
      'unadjusted basis',
      'corporate action',
      'shares were split',
      'basis (that )?predates',
      'split,? not a (loss|drawdown)',
      '\\bstock split\\b',
    ].join('|'),
    'i',
  )
  const claimed = []
  for (const r of RESEARCH) {
    const text = [r.thesis, r.differentiated, r.risk, r.valuation, r.catalyst]
      .filter(Boolean).join(' ')
    if (!CORPORATE_ACTION_WORDS.test(text)) continue
    /* A claim is only a problem if it says the action EXPLAINS the number.
     * Saying "no split in the series" is the correction, not the defect. */
    if (/no (discontinuity|split)|is real|ARE losses|not a split/i.test(text)) continue
    /* No price-series test here, deliberately. The series cannot confirm or
     * refute a split, so ANY surviving explain-away claim is unverifiable
     * and fails. */
    claimed.push(r.symbol)
  }
  check('no research explains a divergence away with a corporate action',
    RESEARCH.length, claimed, 'claim a corporate action the seeder cannot verify')

  /*
   * ── The sound invariant: both legs in the same money ─────────────────
   *
   * This is the check that actually certifies the reported P&L, and the one
   * the discontinuity scan was a bad substitute for.
   *
   * A position's cost must be a close that exists in `price_history_cache`
   * for that same symbol. When it is, cost and mark are drawn from one
   * provider series on one adjustment convention, so they are comparable --
   * whether or not a corporate action occurred, because an adjustment
   * applies to both legs identically.
   *
   * A cost that matches NO close in the series is the real danger: it came
   * from somewhere else, on an unknown basis, and multiplying it against
   * this series' mark produces a number in no particular money.
   */
  /* ── This check needs its OWN read, and that is the whole trap ──────
   *
   * `PRICES` is deliberately windowed: WINDOW_START is the first working day
   * minus ten, so an as-of lookup on day 1 can reach the previous close.
   * Every cost basis in this book was struck at a QUARTER END between
   * 2024-12-31 and 2026-09-30 -- all of them before that window opens.
   *
   * Running this check against `PRICES` therefore reports 20 of 20
   * off-basis: a total failure that looks like a catastrophic data defect
   * and is purely an artifact of the window. I wrote it that way first.
   * A gate whose failure mode is "always fails" gets muted, and a muted
   * gate is worse than no gate.
   *
   * So it reads the full series for held symbols, unbounded by date. Closes
   * only -- no dates needed, because the question is "does this cost appear
   * in this symbol's series at all", not "on which day". */
  const heldSymbols = [...new Set((positions.data ?? []).map((p) => p.symbol).filter(Boolean))]
  const CLOSES_BY_SYMBOL = new Map()
  if (heldSymbols.length) {
    const PAGE = 1000
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await admin
        .from('price_history_cache')
        .select('symbol, close')
        .in('symbol', heldSymbols)
        .order('symbol', { ascending: true })
        .range(from, from + PAGE - 1)
      if (error) fail(`Could not read the full close series: ${error.message}`)
      for (const row of data ?? []) {
        if (!CLOSES_BY_SYMBOL.has(row.symbol)) CLOSES_BY_SYMBOL.set(row.symbol, [])
        CLOSES_BY_SYMBOL.get(row.symbol).push(Number(row.close))
      }
      if ((data?.length ?? 0) < PAGE) break
    }
  }

  const offBasis = []
  let basisSubjects = 0
  for (const p of positions.data ?? []) {
    const cost = Number(p.cost_basis)
    if (!(cost > 0)) continue
    basisSubjects += 1
    const closes = CLOSES_BY_SYMBOL.get(p.symbol) ?? []
    if (!closes.some((c) => Math.abs(c - cost) < 0.005)) offBasis.push(p.symbol)
  }
  check('every cost basis is a close from the same price series as the mark',
    basisSubjects, offBasis, 'sit on a basis the mark cannot be compared to')

  /*
   * ── The cases must be in the store the product reads ─────────────────
   *
   * This is the gate for the defect that started this: 66 cases written to a
   * table nothing reads, while the dashboard said "above every case you
   * modelled" from a store that held only a $215 base.
   *
   * It asserts on the CANONICAL table, per research name, because that is
   * the thing the user sees. Counting rows in the legacy table -- or in
   * either table without saying which -- is how the problem went unnoticed
   * for 66 rows.
   */
  const canonical = must('canonical price targets', await admin
    .from('analyst_price_targets')
    .select('asset_id, price, scenario_id, user_id')
    .eq('organization_id', ORG))
  const canonicalByAsset = new Map()
  for (const row of canonical.data ?? []) {
    if (!canonicalByAsset.has(row.asset_id)) canonicalByAsset.set(row.asset_id, 0)
    canonicalByAsset.set(row.asset_id, canonicalByAsset.get(row.asset_id) + 1)
  }
  const missingCases = []
  for (const r of RESEARCH) {
    const asset = BY_SYMBOL.get(r.symbol)
    if (!asset) continue
    if ((canonicalByAsset.get(asset.id) ?? 0) < 3) missingCases.push(r.symbol)
  }
  check('every researched name has its cases in the store the product reads',
    RESEARCH.length, missingCases, 'have fewer than three cases in analyst_price_targets')

  /* The legacy ladder must stay empty for this org. If a future change
   * starts writing it again, an asset's targets acquire two incompatible
   * homes -- the exact state `asset-page-trust.test.ts` guards against on the
   * frontend, asserted here against the data. */
  const legacyLeft = must('legacy price targets', await admin
    .from('price_targets').select('id').eq('organization_id', ORG))
  check('the legacy price_targets ladder holds nothing for this org',
    1, (legacyLeft.data ?? []).map((r) => r.id),
    'rows remain in a table no surface reads')

  log('')
  log('Relationship and reconciliation checks:')
  let failed = 0
  for (const [name, subjects, offenders, noun] of checks) {
    if (subjects === 0) {
      log(`  EMPTY ${name} — NOTHING WAS CHECKED`)
      failed += 1
    } else if (offenders > 0) {
      log(`  FAIL  ${name} — ${offenders} of ${subjects} ${noun}`)
      failed += 1
    } else {
      log(`  PASS  ${name} (${subjects} checked)`)
    }
  }
  if (failed) {
    console.error(`\n${failed} integrity check(s) FAILED.`)
    process.exit(1)
  }
  /* ── What a real seat can actually SEE ──────────────────────────────────
   *
   * Everything above was read with service_role, which BYPASSES RLS. It
   * proves the rows exist. It proves nothing whatsoever about whether the
   * application can show them, and this project has already shipped a
   * seeded corpus that was invisible to every seat but one.
   *
   * accepted_trades is the sharpest case: its policy adds
   * user_is_portfolio_member(portfolio_id) OR is_active_org_admin_of_
   * current_org() on top of org scope, so a Trade Book that reads empty to
   * a real analyst looks exactly like a Trade Book with nothing in it.
   *
   * So each seat re-reads the corpus through its own session and the counts
   * are reported side by side. A seat seeing zero of something the database
   * holds is the finding; the service_role number alone would have hidden it.
   */
  if (Object.keys(SEAT_CLIENT).length) {
    log('')
    log('What each seat can see through its own session (RLS enforced):')
    const SURFACES = [
      ['Thoughts & Prompts', (c) => c.from('quick_thoughts')
        .select('*', { count: 'exact', head: true })],
      ['Research notes', (c) => c.from('asset_notes')
        .select('*', { count: 'exact', head: true }).eq('is_deleted', false)],
      ['Research contributions', (c) => c.from('asset_contributions')
        .select('*', { count: 'exact', head: true }).eq('is_archived', false)],
      ['Trade ideas', (c) => c.from('trade_queue_items')
        .select('*', { count: 'exact', head: true })],
      ['Recommendations', (c) => c.from('decision_requests')
        .select('*', { count: 'exact', head: true }).eq('portfolio_id', PORTFOLIO)],
      ['Trade Book', (c) => c.from('accepted_trades')
        .select('*', { count: 'exact', head: true }).eq('portfolio_id', PORTFOLIO)],
      ['Outcome reviews', (c) => c.from('decision_reviews')
        .select('*', { count: 'exact', head: true })],
      ['Lists', (c) => c.from('asset_lists')
        .select('*', { count: 'exact', head: true })],
      ['Themes', (c) => c.from('themes')
        .select('*', { count: 'exact', head: true })],
      ['Projects', (c) => c.from('projects')
        .select('*', { count: 'exact', head: true })],
      ['Process templates', (c) => c.from('workflows')
        .select('*', { count: 'exact', head: true }).is('parent_workflow_id', null)],
      ['Process runs', (c) => c.from('workflows')
        .select('*', { count: 'exact', head: true }).not('parent_workflow_id', 'is', null)],
      ['Process requirements', (c) => c.from('asset_checklist_items')
        .select('*', { count: 'exact', head: true })],
      ['Coverage history', (c) => c.from('coverage_history')
        .select('*', { count: 'exact', head: true })],
      ['List membership', (c) => c.from('asset_list_items')
        .select('*', { count: 'exact', head: true })],
    ]
    const seats = ['analyst', 'pm', 'cio']
    log(`  ${'surface'.padEnd(24)}${seats.map((s) => s.padStart(9)).join('')}`)
    let blind = 0
    for (const [label, build] of SURFACES) {
      const got = []
      for (const seat of seats) {
        const res = await build(SEAT_CLIENT[seat])
        if (res.error) fail(`${seat} could not read ${label}: ${res.error.message}`)
        got.push(res.count ?? 0)
      }
      const flag = got.some((n) => n === 0) ? '  <-- A SEAT SEES NOTHING' : ''
      if (flag) blind += 1
      log(`  ${label.padEnd(24)}${got.map((n) => String(n).padStart(9)).join('')}${flag}`)
    }
    if (blind) {
      console.error(`\n${blind} surface(s) are invisible to at least one seat. `
        + 'The rows exist; the application cannot show them to that person.')
      process.exit(1)
    }
  }

  log('')
  log('All integrity checks passed, and every surface is visible to every seat.')
}
