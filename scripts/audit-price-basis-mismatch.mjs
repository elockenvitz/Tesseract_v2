#!/usr/bin/env node
/**
 * Which holdings are valued by multiplying a share count and a price that are
 * on DIFFERENT corporate-action bases.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * `price_history_cache` has no column saying whether a close is as-traded or
 * split-adjusted. Its `source` names the PROVIDER ('yahoo'), not the basis.
 * `portfolio_holdings` likewise records a share count with no statement of
 * which basis it is on.
 *
 * So nothing in the schema prevents a pre-split share count being multiplied
 * by a split-adjusted close, and nothing reports it when it happens. The
 * product just shows a smaller position and a smaller weight, and every
 * number downstream stays internally consistent.
 *
 * Measured consequences, all from this one gap:
 *
 *   - Tesseract Demo holds NOW at 942.30 carrying against a 188.46 adjusted
 *     close. NOW split 5-for-1 on 2025-12-17. Exactly 5.0000x.
 *   - BKNG, 25-for-1 on 2026-04-02, same shape.
 *   - ~30 pilot organizations were seeded with NOW at 1500 shares and a
 *     pre-split 815.70, which against the adjusted close is 4.33x -- a split
 *     factor PLUS price drift, so the ratio is not a clean integer.
 *
 * That last case is why this reports two tiers rather than one.
 *
 * ── THIS IS A REPORT, NOT A REJECTION RULE ───────────────────────────────
 *
 * A blanket "reject any price more than 3x the last close" rule was proposed
 * and explicitly turned down, and rightly: a real position can legitimately
 * sit far from its carrying price after a long hold, and a rule that refuses
 * it would block real work to prevent a reporting problem.
 *
 * So nothing here rejects, blocks, writes or corrects anything. It names the
 * rows whose two bases disagree and shows the dates, so a person can judge.
 * The only claim it makes is "these two numbers may not be in the same
 * money" -- never "this price is wrong".
 *
 * ── This script does not write ───────────────────────────────────────────
 *
 * It reuses `assertReadOnly` and `readQueryBody` from
 * `audit-trade-price-contamination.mjs` rather than re-implementing them.
 * Those are the proven boundary: `read_only: true` makes Postgres itself
 * reject a write with SQLSTATE 25006 before it touches a row, and the
 * tripwire refuses a write-shaped query before the request is even built.
 *
 * Importing them is deliberate. A second hand-rolled copy of a safety
 * boundary is a second thing that can drift from it.
 *
 * Usage:
 *   node scripts/audit-price-basis-mismatch.mjs --self-test
 *   SUPABASE_MGMT_TOKEN=... node scripts/audit-price-basis-mismatch.mjs
 *   ... --json          machine-readable
 *   ... --limit=60      more rows
 *   ... --min-factor=3  only larger disagreements
 */
import { fileURLToPath } from 'node:url'
import { assertReadOnly, readQueryBody } from './audit-trade-price-contamination.mjs'

const PROJECT_REF = process.env.SUPABASE_PROJECT_REF ?? 'wfcebeagznzgeuyysbnt'

/**
 * Below this, two prices are just two prices.
 *
 * 2x is the smallest split anyone does, so a smaller gap carries no signal
 * about corporate actions at all -- it is ordinary drift, and reporting it
 * would bury the real cases.
 */
export const MIN_FACTOR = 2

/**
 * How close to a whole number a ratio must be to read as a clean split.
 *
 * 2% of the integer. NOW's demo rows are exactly 5.0000 because the carrying
 * price was literally the pre-split price on the same day. A real book that
 * has drifted since the split will not be this clean, which is the point of
 * having two tiers.
 */
export const INTEGER_TOLERANCE = 0.02

// ─────────────────────────────────────────────────────────────────────────
// The classifier
// ─────────────────────────────────────────────────────────────────────────

/**
 * Classify one holding's carrying price against its latest close.
 *
 * Returns `null` when there is nothing to say: no usable pair of prices, or
 * a ratio inside `MIN_FACTOR`.
 *
 * Verdicts, worst first:
 *
 *   `clean_split_factor`  the ratio is within tolerance of a whole number
 *                         >= 2. The strongest available signal that the two
 *                         numbers are on different bases, because drift does
 *                         not land on integers.
 *   `large_disagreement`  >= MIN_FACTOR but not near a whole number. Could be
 *                         a split plus drift (the pilot NOW rows, 4.33x), or
 *                         a genuinely stale carrying price, or a real move.
 *                         Needs a person.
 */
export function classifyBasis(row, { minFactor = MIN_FACTOR, tolerance = INTEGER_TOLERANCE } = {}) {
  const carrying = Number(row?.carrying_price)
  const close = Number(row?.close)

  // A missing or non-positive price on either side is not a mismatch, it is
  // an absence. `price-authority` owns that case; conflating the two would
  // report every unpriced holding as a corporate-action problem.
  if (!Number.isFinite(carrying) || carrying <= 0) return null
  if (!Number.isFinite(close) || close <= 0) return null

  const ratio = carrying / close
  // Direction matters for the message but not for detection: a share count
  // can be stale in either direction depending on which side was refreshed.
  const factor = ratio >= 1 ? ratio : 1 / ratio
  if (!(factor >= minFactor)) return null

  const nearest = Math.round(factor)
  const nearInteger = nearest >= 2 && Math.abs(factor - nearest) <= tolerance * nearest

  return {
    symbol: row.symbol ?? null,
    portfolio: row.portfolio_name ?? null,
    organization: row.organization_name ?? null,
    shares: Number(row.shares) || 0,
    carrying_price: carrying,
    carrying_date: row.holding_date ?? null,
    close,
    close_date: row.close_date ?? null,
    factor: Number(factor.toFixed(4)),
    // Which side is the larger number, stated rather than implied.
    direction: ratio >= 1 ? 'carrying_above_close' : 'close_above_carrying',
    verdict: nearInteger ? 'clean_split_factor' : 'large_disagreement',
    suspected_split_ratio: nearInteger ? nearest : null,
  }
}

/** Group and count, worst tier first. */
export function summarize(findings) {
  const clean = findings.filter((f) => f.verdict === 'clean_split_factor')
  const large = findings.filter((f) => f.verdict === 'large_disagreement')
  const symbols = [...new Set(findings.map((f) => f.symbol))].sort()
  return {
    total: findings.length,
    clean_split_factor: clean.length,
    large_disagreement: large.length,
    symbols,
    // A symbol appearing across many books is a seeding artifact rather than
    // one desk's data-entry slip, which changes who has to fix it.
    by_symbol: symbols.map((s) => ({
      symbol: s,
      rows: findings.filter((f) => f.symbol === s).length,
      organizations: [...new Set(
        findings.filter((f) => f.symbol === s).map((f) => f.organization),
      )].length,
    })).sort((a, b) => b.rows - a.rows),
  }
}

// ─────────────────────────────────────────────────────────────────────────
// The query
// ─────────────────────────────────────────────────────────────────────────

/**
 * One row per (portfolio, asset) on each portfolio's LATEST snapshot date,
 * beside the newest close at or before that date.
 *
 * `latest` collapses to the newest date per portfolio first. Summing or
 * joining across every snapshot date would multiply each position by the
 * number of uploads, which is the documented holdings-collapse defect.
 *
 * The close is taken at or before the holding date, not simply the newest
 * close, so a position dated months ago is compared against the mark that
 * was current for it rather than against today's.
 */
export const Q_BASIS = `
with latest as (
  select portfolio_id, max(date) as d
  from portfolio_holdings
  group by portfolio_id
),
rows as (
  select distinct on (h.portfolio_id, h.asset_id)
    h.portfolio_id, h.asset_id, h.shares, h.price as carrying_price,
    h.date as holding_date,
    a.symbol, p.name as portfolio_name, o.name as organization_name
  from portfolio_holdings h
  join latest l on l.portfolio_id = h.portfolio_id and l.d = h.date
  join assets a on a.id = h.asset_id
  join portfolios p on p.id = h.portfolio_id
  left join organizations o on o.id = p.organization_id
  where a.symbol is not null
    and a.symbol not like 'CASH%'
    and h.shares is not null
    and h.price is not null
)
select
  r.symbol, r.portfolio_name, r.organization_name,
  r.shares, r.carrying_price, r.holding_date,
  c.close, c.date as close_date
from rows r
left join lateral (
  select close, date
  from price_history_cache
  where symbol = r.symbol and date <= r.holding_date
  order by date desc
  limit 1
) c on true
where c.close is not null
`

// ─────────────────────────────────────────────────────────────────────────
// Self-test
// ─────────────────────────────────────────────────────────────────────────

function selfTest() {
  let failures = 0
  const log = (...a) => console.log(...a)
  const check = (cond, label) => {
    if (!cond) { failures += 1; log(`  FAIL  ${label}`) } else { log(`  ok    ${label}`) }
  }

  log('the recorded production cases are reproduced:')

  // NOW in Tesseract Demo. Exactly 5x, because the carrying price IS the
  // pre-split price for the same day.
  const now = classifyBasis({
    symbol: 'NOW', carrying_price: 942.30, close: 188.46, shares: 18572,
    holding_date: '2026-11-29', close_date: '2026-11-29',
    portfolio_name: 'Concentrated Quality', organization_name: 'Tesseract Demo',
  })
  check(now?.verdict === 'clean_split_factor', 'NOW 942.30/188.46 reads as a clean split factor')
  check(now?.suspected_split_ratio === 5, 'NOW names the 5-for-1 ratio')
  check(now?.direction === 'carrying_above_close', 'NOW says which side is larger')

  // The pilot template rows. 4.33x: a split factor PLUS drift, so NOT clean.
  // This is the case a near-integer-only test would miss.
  const pilot = classifyBasis({
    symbol: 'NOW', carrying_price: 815.70, close: 188.46, shares: 1500,
    holding_date: '2026-11-20', close_date: '2026-11-20',
  })
  check(pilot?.verdict === 'large_disagreement', 'the pilot 815.70/188.46 is reported, as a large disagreement')
  check(pilot?.suspected_split_ratio === null, 'and it does NOT claim a clean ratio it cannot support')

  // BKNG, 25-for-1.
  const bkng = classifyBasis({ symbol: 'BKNG', carrying_price: 4985.00, close: 199.40 })
  check(bkng?.verdict === 'clean_split_factor', 'BKNG 4985.00/199.40 reads as a clean split factor')
  check(bkng?.suspected_split_ratio === 25, 'BKNG names the 25-for-1 ratio')

  log('\nordinary data is left alone:')

  check(classifyBasis({ symbol: 'MSFT', carrying_price: 385.20, close: 475.46 }) === null,
    'a 1.23x drift is not reported')
  check(classifyBasis({ symbol: 'X', carrying_price: 100, close: 100 }) === null,
    'an exact match is not reported')
  check(classifyBasis({ symbol: 'X', carrying_price: 199, close: 100 }) === null,
    '1.99x sits below the floor and is not reported')
  check(classifyBasis({ symbol: 'X', carrying_price: 201, close: 100 })?.verdict === 'clean_split_factor',
    '2.01x is reported')

  log('\nan absent price is an absence, not a mismatch:')

  for (const [label, row] of [
    ['null carrying', { carrying_price: null, close: 100 }],
    ['null close', { carrying_price: 100, close: null }],
    ['zero carrying', { carrying_price: 0, close: 100 }],
    ['zero close', { carrying_price: 100, close: 0 }],
    ['negative', { carrying_price: -500, close: 100 }],
    ['NaN', { carrying_price: Number.NaN, close: 100 }],
    ['undefined row', undefined],
  ]) {
    check(classifyBasis(row) === null, `${label} is not reported as a mismatch`)
  }

  log('\nthe direction is detected both ways:')
  const inverted = classifyBasis({ symbol: 'X', carrying_price: 100, close: 500 })
  check(inverted?.factor === 5, 'a close 5x above the carrying price is still 5x')
  check(inverted?.direction === 'close_above_carrying', 'and the direction says so')

  log('\nthe query asks postgres for a read-only transaction:')
  const body = readQueryBody(Q_BASIS)
  check(body.read_only === true, 'readQueryBody sets read_only: true')
  let refused = false
  try { assertReadOnly('update price_history_cache set close = 1') } catch { refused = true }
  check(refused, 'the imported tripwire refuses a write')
  let bodyRefused = false
  try { readQueryBody('delete from portfolio_holdings') } catch { bodyRefused = true }
  check(bodyRefused, 'readQueryBody runs the tripwire before building a body')

  log('\nthe summary separates the tiers:')
  const s = summarize([now, pilot, bkng].filter(Boolean))
  check(s.total === 3, 'counts every finding')
  check(s.clean_split_factor === 2, 'counts the clean split factors')
  check(s.large_disagreement === 1, 'counts the large disagreements')
  check(s.by_symbol[0].rows >= 1, 'groups by symbol')

  log(failures === 0
    ? '\nself-test PASS: the classifier reproduces the recorded cases, leaves ordinary data alone, and refuses every write'
    : `\nself-test FAIL: ${failures} assertion(s) did not hold`)
  return failures
}

// ─────────────────────────────────────────────────────────────────────────
// Runner
// ─────────────────────────────────────────────────────────────────────────

const pad = (v, n) => String(v ?? '-').padEnd(n)
const padL = (v, n) => String(v ?? '-').padStart(n)

async function run(argv) {
  const flag = (name) => argv.some((a) => a === `--${name}`)
  const value = (name, fallback) => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`))
    return hit ? hit.slice(name.length + 3) : fallback
  }

  if (flag('self-test')) return selfTest() === 0 ? 0 : 2

  const token = process.env.SUPABASE_MGMT_TOKEN
  if (!token) {
    console.error('SUPABASE_MGMT_TOKEN is not set. This audit needs a lateral join, which')
    console.error('PostgREST cannot express, so it goes through the Management API read')
    console.error('endpoint rather than the service-role key.')
    console.error('')
    console.error('Run `node scripts/audit-price-basis-mismatch.mjs --self-test` to exercise')
    console.error('the classifier with no database and no credential.')
    return 2
  }

  const limit = Number(value('limit', 40))
  const minFactor = Number(value('min-factor', MIN_FACTOR))
  const asJson = flag('json')
  const out = asJson ? () => {} : (...a) => console.log(...a)

  const res = await fetch(`https://api.supabase.com/v1/projects/${PROJECT_REF}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    // Do not hand-roll this body: readQueryBody runs the tripwire AND asks
    // postgres for a read-only transaction.
    body: JSON.stringify(readQueryBody(Q_BASIS)),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`)
  const rows = JSON.parse(text)
  if (!Array.isArray(rows)) throw new Error(`expected rows, got ${typeof rows}`)

  const findings = rows.map((r) => classifyBasis(r, { minFactor })).filter(Boolean)
    .sort((a, b) => b.factor - a.factor)
  const summary = summarize(findings)

  if (asJson) {
    console.log(JSON.stringify({ scanned: rows.length, summary, findings }, null, 2))
    return findings.length > 0 ? 1 : 0
  }

  out('')
  out(`holdings compared                : ${rows.length}`)
  out(`  share/price basis disagreements: ${summary.total}`)
  out(`    clean split factor           : ${summary.clean_split_factor}`)
  out(`    large, needs a person        : ${summary.large_disagreement}`)
  out('')

  if (findings.length === 0) {
    out('No holding is valued across two corporate-action bases.')
    out('')
    out('This is a REPORT, not a gate: it refuses nothing and writes nothing.')
    return 0
  }

  out(`${pad('SYMBOL', 8)}${padL('FACTOR', 8)}  ${pad('VERDICT', 20)}${padL('CARRYING', 11)}${padL('CLOSE', 11)}  ${pad('AS OF', 12)}ORGANIZATION / PORTFOLIO`)
  for (const f of findings.slice(0, limit)) {
    out(
      pad(f.symbol, 8) +
      padL(`${f.factor}x`, 8) + '  ' +
      pad(f.verdict === 'clean_split_factor' ? `split ${f.suspected_split_ratio}-for-1?` : 'large', 20) +
      padL(f.carrying_price, 11) +
      padL(f.close, 11) + '  ' +
      pad(f.carrying_date, 12) +
      `${f.organization ?? '-'} / ${f.portfolio ?? '-'}`,
    )
  }
  if (findings.length > limit) out(`\n... ${findings.length - limit} more (--limit=${findings.length})`)

  out('')
  out('By symbol, because a symbol spanning many organizations is a seeding')
  out('artifact rather than one desk\'s slip:')
  for (const s of summary.by_symbol) {
    out(`  ${pad(s.symbol, 8)} ${padL(s.rows, 4)} row(s) across ${s.organizations} organization(s)`)
  }

  out('')
  out('This is a REPORT, not a gate. It refuses nothing, writes nothing and')
  out('corrects nothing. A large factor can be a legitimate long hold; the')
  out('dates are shown so a person can judge. Exit 1 means "findings exist",')
  out('not "something is broken".')
  return 1
}

const IS_MAIN = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (IS_MAIN) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { console.error(err?.message ?? err); process.exit(2) },
  )
}
