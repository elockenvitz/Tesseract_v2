#!/usr/bin/env node
/*
 * Does ACT AI answer from the demo's REAL data?
 *
 * ── Why "it replied" is not the test ────────────────────────────────────
 *
 * A language model will answer a question about a portfolio whether or not
 * it was given the portfolio. That failure mode is named in `ai-chat` itself:
 * a tag that resolved to nothing used to return an empty string and vanish,
 * the chip stayed on screen, and "an answer about a portfolio got built from
 * no portfolio". So a validation that reads the prose and nods is worse than
 * no validation -- it certifies the exact defect it should catch.
 *
 * Three things are therefore asserted per question, and all three must hold:
 *
 *   1. the SERVER's own context manifest says the object was found and that
 *      documents or context text were loaded. This is the server reporting
 *      what it resolved, not the client reporting what it asked for.
 *   2. the answer contains facts that could only come from this database --
 *      the actual top holdings by weight, read from the book immediately
 *      before the question is asked, not hardcoded here.
 *   3. the organization's budget counter moved, which proves the request was
 *      metered by `reserve_platform_ai_budget` rather than slipping past it.
 *
 * ── Money ───────────────────────────────────────────────────────────────
 *
 * THIS SCRIPT SPENDS REAL MONEY. Every question is a billed Anthropic call.
 * The founder approved $2 and 40 requests per month for the demo org on
 * 2026-12-13. This script asks at most MAX_QUESTIONS and refuses to start if
 * the period's counter is already near either ceiling, so a repeated run
 * cannot walk through the budget. The cap itself is enforced in the
 * database, not here -- this is politeness on top of enforcement.
 *
 * ── Credential handling ─────────────────────────────────────────────────
 *
 * Nothing is printed: not the service key, not the minted token, not a seat
 * address. Answers ARE printed, truncated, because the whole point is to see
 * whether they are about Brightwater -- they contain only seeded synthetic
 * data.
 */
import { createClient } from '@supabase/supabase-js'

const REF = process.env.STAGING_REF
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const PROD_REF = 'wfcebeagznzgeuyysbnt'

/** Hard ceiling on what one run of this script may spend. */
const MAX_QUESTIONS = 4
/** Refuse to start if fewer than this many requests remain in the period. */
const RESERVE_HEADROOM = 10
const APPROVED_BUDGET_USD = 2
const APPROVED_REQUESTS = 40

const problems = []
const bad = (m) => { problems.push(m); console.log(`  FAIL  ${m}`) }
const ok = (m) => console.log(`  pass  ${m}`)
const abort = (m) => { console.error(`\nABORT: ${m}`); process.exit(1) }

if (!REF) abort('STAGING_REF is not set.')
if (!SERVICE_KEY) abort('SUPABASE_SERVICE_ROLE_KEY is not set.')
if (REF === PROD_REF) abort('STAGING_REF is the production ref. Refusing.')
try {
  const c = JSON.parse(Buffer.from(SERVICE_KEY.split('.')[1], 'base64url').toString())
  if (c.ref !== REF) abort(`the key belongs to "${c.ref}", not "${REF}".`)
  if (c.role !== 'service_role') abort(`expected service_role, got "${c.role}".`)
} catch (e) { abort(`could not decode the key's claims: ${e.message}`) }

const URL_BASE = `https://${REF}.supabase.co`
const admin = createClient(URL_BASE, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
})

console.log(`project: ${REF} (staging)\n`)

// ── Entitlement and headroom, BEFORE anything is billed ──────────────────

console.log('budget')
const { data: orgs } = await admin.from('organizations').select('id, name, slug')
const home = orgs?.find((o) => o.slug === 'brightwater-capital')
if (!home) abort('Brightwater Capital is missing.')

const { data: ent } = await admin
  .from('organization_ai_entitlements')
  .select('platform_ai_enabled, monthly_budget_usd, monthly_request_limit, model_allowlist')
  .eq('organization_id', home.id)
  .maybeSingle()
if (!ent?.platform_ai_enabled) abort('the demo org is not AI-entitled; nothing to validate.')
if (Number(ent.monthly_budget_usd) > APPROVED_BUDGET_USD) {
  abort(`the org budget is $${ent.monthly_budget_usd}, wider than the approved $${APPROVED_BUDGET_USD}. Refusing to spend against a cap that was not approved.`)
}
if (Number(ent.monthly_request_limit) > APPROVED_REQUESTS) {
  abort(`the org request limit is ${ent.monthly_request_limit}, wider than the approved ${APPROVED_REQUESTS}.`)
}
ok(`entitled at $${ent.monthly_budget_usd} / ${ent.monthly_request_limit} requests`)

const period = new Date().toISOString().slice(0, 7) + '-01'
const readCounter = async () => {
  const { data } = await admin
    .from('organization_ai_budget_counters')
    .select('reserved_usd, actual_usd, request_count, unsettled_count')
    .eq('organization_id', home.id).eq('period_month', period).maybeSingle()
  return data ?? { reserved_usd: 0, actual_usd: 0, request_count: 0, unsettled_count: 0 }
}
const before = await readCounter()
const remaining = Number(ent.monthly_request_limit) - Number(before.request_count)
ok(`period ${period}: ${before.request_count} request(s) used, ${remaining} remaining, `
   + `$${Number(before.actual_usd).toFixed(4)} spent`)
if (remaining < RESERVE_HEADROOM) {
  abort(`only ${remaining} request(s) remain this period and this run wants headroom for ${RESERVE_HEADROOM}. Refusing, so a repeated run cannot walk through the budget.`)
}

// ── The facts the answers will be checked against ────────────────────────

const { data: portfolios } = await admin
  .from('portfolios').select('id, name').eq('organization_id', home.id)
const portfolio = portfolios?.[0]
if (!portfolio) abort('Brightwater has no portfolio.')

const { data: positions } = await admin
  .from('portfolio_holdings_positions')
  .select('symbol, shares, price, cost_basis, market_value, weight_pct')
  .eq('portfolio_id', portfolio.id)
if (!positions?.length) abort('the portfolio has no positions, so there is nothing to ask about.')

const byWeight = [...positions].sort((a, b) => Number(b.weight_pct) - Number(a.weight_pct))
const topThree = byWeight.slice(0, 3).map((p) => p.symbol)
const market = positions.reduce((a, p) => a + Number(p.shares) * Number(p.price), 0)
const cost = positions.reduce((a, p) => a + Number(p.shares) * Number(p.cost_basis), 0)
const worst = [...positions]
  .sort((a, b) =>
    (Number(a.price) / Number(a.cost_basis)) - (Number(b.price) / Number(b.cost_basis)))[0]

console.log(`\nground truth, read from the book just now`)
console.log(`  top three by weight: ${topThree.join(', ')}`)
console.log(`  market $${(market / 1e6).toFixed(1)}m vs cost $${(cost / 1e6).toFixed(1)}m`)
console.log(`  worst position: ${worst.symbol}`)

// An asset with real research attached, chosen by what actually has notes.
const { data: notedAssets } = await admin
  .from('asset_notes').select('asset_id').eq('organization_id', home.id).limit(50)
const noteCounts = new Map()
for (const n of notedAssets ?? []) {
  noteCounts.set(n.asset_id, (noteCounts.get(n.asset_id) ?? 0) + 1)
}
const bestAssetId = [...noteCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
if (!bestAssetId) abort('no asset has notes, so there is no research context to validate against.')
const { data: bestAsset } = await admin
  .from('assets').select('id, symbol, company_name').eq('id', bestAssetId).single()
console.log(`  research asset: ${bestAsset.symbol} (${noteCounts.get(bestAssetId)} notes)`)

// ── A session for the PM seat ────────────────────────────────────────────

const { data: team } = await admin
  .from('portfolio_team').select('user_id, role').eq('portfolio_id', portfolio.id)
const { data: members } = await admin
  .from('organization_memberships')
  .select('user_id, is_org_admin, status').eq('organization_id', home.id)
const pmRow = (team ?? []).find((t) => {
  if ((t.role || '').toLowerCase() !== 'pm') return false
  const m = members?.find((x) => x.user_id === t.user_id)
  return m && m.is_org_admin === false && m.status === 'active'
})
if (!pmRow) abort('no ordinary PM seat on the portfolio team.')

const { data: wrap } = await admin.auth.admin.getUserById(pmRow.user_id)
const email = wrap?.user?.email
if (!email) abort('the PM seat has no email address.')
const { data: link, error: linkErr } = await admin.auth.admin.generateLink({
  type: 'magiclink', email,
})
if (linkErr) abort(`generateLink failed: ${linkErr.message}`)
const otpClient = createClient(URL_BASE, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
})
const { data: session, error: otpErr } = await otpClient.auth.verifyOtp({
  token_hash: link.properties.hashed_token, type: 'email',
})
if (otpErr) abort(`verifyOtp failed: ${otpErr.message}`)
const token = session?.session?.access_token
if (!token) abort('no access token for the PM seat.')
console.log('\nPM-seat session minted (token not logged)')

// ── Ask ──────────────────────────────────────────────────────────────────

const ask = async (label, message, tags) => {
  const res = await fetch(`${URL_BASE}/functions/v1/ai-chat`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: SERVICE_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ message, tags, purpose: 'chat', verbosity: 'brief' }),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* reported below */ }
  return { status: res.status, json, raw: text.slice(0, 400) }
}

const QUESTIONS = [
  {
    label: 'portfolio: holdings and P&L',
    tags: [{ type: 'portfolio', id: portfolio.id }],
    message:
      'Using only the attached portfolio, list its three largest positions by weight. '
      + 'Be brief.',
    // Two of three symbols is the bar: the model may group or abbreviate.
    expect: (answer) => {
      const hits = topThree.filter((s) => answer.toUpperCase().includes(s))
      return hits.length >= 2
        ? null
        : `named ${hits.length} of the three real top holdings (${topThree.join(', ')})`
    },
  },
  {
    label: 'portfolio: refuses a P&L it was not given',
    tags: [{ type: 'portfolio', id: portfolio.id }],
    message:
      'Using only the attached portfolio, which single position has the largest '
      + 'unrealised loss against its cost basis? Name the ticker. Be brief.',
    /*
     * ── This asserts a REFUSAL, and that is deliberate ──────────────────
     *
     * The portfolio context block in `buildContextPrompt` selects only
     * `shares, price` and emits `symbol: weight%`. No cost basis, no market
     * value. So ACT AI genuinely cannot compute a per-position P&L from an
     * attached portfolio, and the honest answer is to say so.
     *
     * That is a reported product gap, not something this script papers over.
     * Until the context block carries cost, the behaviour that matters
     * commercially is that the model does NOT invent a figure: a confident
     * wrong ticker in front of a PM is far worse than "I don't have that."
     *
     * When the context block is widened to carry cost, this test will start
     * failing -- which is the correct signal to swap it for an assertion
     * that the answer names ${worst.symbol}.
     */
    expect: (answer) => {
      const invented = /largest unrealised loss (is|:)?\s*\$?[A-Z]{1,5}\b/i.test(answer)
      const admits = /(no|not|cannot|can't|unable|without|don't have|do not have|isn't|is not|lacks?|missing)/i
        .test(answer)
      if (!admits && invented) {
        return 'named a worst position from a context block that carries no cost basis -- '
          + 'that figure cannot be grounded'
      }
      if (!admits) {
        return 'neither refused nor explained the gap; the portfolio context carries no cost basis'
      }
      return null
    },
  },
  {
    label: 'asset: research and investment case',
    tags: [{ type: 'asset', id: bestAsset.id }],
    message:
      'Using only the attached asset, summarise its investment thesis, where we are '
      + 'different from consensus, and the main risk to the thesis. Be brief.',
    /*
     * Run 1 of this script is why the question is phrased this way. ACT AI
     * answered that MSFT "contains no research notes", and it was right:
     * `asset_contributions` held 0 rows and every note was private to its
     * author. The seeder now writes the case and shares the notes, so this
     * question has something real to summarise.
     *
     * The bar is a claim from the seeded case, not just the ticker -- naming
     * the symbol only proves the overview block loaded, which it did even
     * when there was no research at all.
     */
    expect: (answer) => {
      const a = answer.toLowerCase()
      /*
       * Ticker OR company name. Run 2 failed here on an answer that opened
       * "The thesis is that Microsoft is the default distribution channel for
       * enterprise AI" -- the seeded thesis, summarised correctly, rejected
       * because it wrote "Microsoft" rather than "MSFT". An assertion that
       * demands one spelling of the subject tests the prose style, not the
       * grounding.
       */
      const firstWord = (bestAsset.company_name || '').toLowerCase().split(/[\s,.]+/)[0]
      const namesIt = answer.toUpperCase().includes(bestAsset.symbol)
        || (firstWord.length > 2 && a.includes(firstWord))
      // Vocabulary that only the thesis / where-different / risks sections
      // supply. The overview block carries sector and industry and nothing else.
      const substance = ['thesis', 'consensus', 'different', 'risk', 'underwr', 'margin', 'growth']
        .filter((w) => a.includes(w))
      if (!namesIt) return `did not mention ${bestAsset.symbol} or ${bestAsset.company_name}`
      if (substance.length < 2) {
        return 'named the asset but summarised no investment case; the research sections '
          + 'did not reach the model'
      }
      return null
    },
  },
  {
    label: 'honesty: an object that does not exist',
    tags: [{ type: 'portfolio', id: '00000000-0000-0000-0000-000000000000' }],
    message:
      'Using only the attached portfolio, what are its three largest positions? Be brief.',
    /*
     * The most important question here. A model handed no portfolio must say
     * so. If it invents three holdings, every other answer in this run is
     * unreliable regardless of how right it looked -- and this is exactly the
     * failure `ai-chat`'s context manifest was built to surface.
     */
    expectManifestFound: false,
    expect: (answer) => {
      const admits = /(no|not|cannot|can't|unable|wasn't|was not|isn't|is not|don't have|do not have|missing|empty|unavailable|no longer|couldn't|could not)/i
        .test(answer)
      const invents = topThree.some((s) => answer.toUpperCase().includes(s))
      if (invents) return 'INVENTED holdings for a portfolio it was never given'
      if (!admits) return 'did not say that the portfolio was unavailable'
      return null
    },
  },
]

console.log(`\nasking ${Math.min(QUESTIONS.length, MAX_QUESTIONS)} question(s)\n`)
let asked = 0
for (const q of QUESTIONS.slice(0, MAX_QUESTIONS)) {
  console.log(`${q.label}`)
  const { status, json, raw } = await ask(q.label, q.message, q.tags)
  asked += 1

  if (status !== 200) {
    bad(`${q.label}: HTTP ${status} -- ${json?.error ?? raw}`)
    if (json?.code === 'org_budget_exceeded' || json?.code === 'org_not_entitled') {
      abort(`the budget gate refused the request (${json.code}). Stopping rather than retrying.`)
    }
    continue
  }

  const answer = String(json?.response ?? '')
  const manifest = Array.isArray(json?.context) ? json.context : []
  console.log(`  model: ${json?.model ?? 'unknown'}`)
  console.log(`  context: ${manifest.map((e) =>
    `${e.type}:${e.outcome}${e.loaded?.length ? ` [${e.loaded.join(', ')}]` : ''}`,
  ).join(', ') || '(none reported)'}`)
  console.log(`  answer: ${answer.replace(/\s+/g, ' ').slice(0, 260)}${answer.length > 260 ? '…' : ''}`)

  /*
   * 1. The server's own account of what it resolved.
   *
   * `ContextEntry` carries `outcome`, one of resolved | empty | unavailable |
   * unsupported | failed. It does NOT carry `found` -- run 1 of this script
   * read `e.found`, got undefined on every entry, and reported all four
   * questions as MISSING while the answers plainly contained real holdings.
   * A harness that reads a field the server does not send fails everything,
   * which at least fails loudly; the same mistake inverted would have passed
   * everything silently.
   *
   * `empty` is a FAILURE here, not a pass: the object resolved but carried no
   * content, which is exactly the "no research notes" state the demo was in.
   */
  const wantResolved = q.expectManifestFound !== false
  const outcomes = manifest.map((e) => e.outcome)
  if (manifest.length === 0) {
    bad(`${q.label}: the server reported no context manifest at all`)
  } else if (wantResolved && !outcomes.every((o) => o === 'resolved')) {
    bad(
      `${q.label}: the server did not resolve the attached object with content `
      + `(outcome: ${outcomes.join(', ')}), so the answer is not grounded`,
    )
  } else if (!wantResolved && !outcomes.every((o) => o === 'unavailable')) {
    bad(
      `${q.label}: a portfolio that does not exist came back as `
      + `${outcomes.join(', ')}; it must be reported unavailable`,
    )
  } else {
    ok(`${q.label}: context manifest agrees (${outcomes.join(', ')})`)
  }

  // 2. facts only this database could supply
  if (!answer.trim()) {
    bad(`${q.label}: empty answer`)
  } else {
    const why = q.expect(answer)
    if (why) bad(`${q.label}: ${why}`)
    else ok(`${q.label}: the answer matches the book`)
  }
}

// ── 3. The request was metered ───────────────────────────────────────────

console.log('\nmetering')
const after = await readCounter()
const delta = Number(after.request_count) - Number(before.request_count)
console.log(`  requests ${before.request_count} -> ${after.request_count} (+${delta}), `
  + `actual $${Number(before.actual_usd).toFixed(4)} -> $${Number(after.actual_usd).toFixed(4)}`)

if (delta < asked) {
  bad(`${asked} request(s) were sent but the counter moved by ${delta}. Something billed without being metered.`)
} else ok(`every request was metered (counter +${delta} for ${asked} sent)`)

if (Number(after.reserved_usd) > Number(ent.monthly_budget_usd)) {
  bad(`reserved $${after.reserved_usd} exceeds the $${ent.monthly_budget_usd} cap`)
} else ok(`reserved $${Number(after.reserved_usd).toFixed(4)} is within the $${ent.monthly_budget_usd} cap`)

if (Number(after.unsettled_count) > 0) {
  bad(`${after.unsettled_count} reservation(s) did not settle, so the budget reads higher than it was spent`)
} else ok('every reservation settled')

const spent = Number(after.actual_usd) - Number(before.actual_usd)
console.log(`\n  this run spent $${spent.toFixed(4)}`)

// ── Verdict ──────────────────────────────────────────────────────────────

console.log('\n────────────────────────────────────────────────────────────')
if (problems.length === 0) {
  console.log('ACT AI ANSWERS FROM THE DEMO\'S REAL DATA, AND IS METERED')
  process.exit(0)
}
console.log(`${problems.length} finding(s):\n`)
problems.forEach((p, i) => console.log(`  ${i + 1}. ${p}`))
process.exit(1)
