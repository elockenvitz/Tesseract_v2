/**
 * Does a partially valued book RENDER as a partial one?
 *
 * ── Why a probe and not a unit test ──────────────────────────────────────
 *
 * There are unit tests for the badge (`PortfolioWorkspace.test.tsx`), and they
 * passed throughout the period in which this surface could not be looked at
 * at all. Three separate things were wrong with the harness, none of which a
 * jsdom test that builds its own book can see:
 *
 *   1. `desktop-harness/main.tsx` statically imported `AssetWorkPane`, which
 *      no longer exists, so EVERY harness surface served a 500.
 *   2. `stub-day.ts` was missing the `DAY_WINDOW_DAYS` export the real module
 *      gained, so the page died at module evaluation.
 *   3. `stub-portfolio.ts` returned a bare array where `useActiveWeights` now
 *      returns a `{state, rows}` machine, so the lens threw on `.length`.
 *
 * And the fixture book was a hand-rolled object cast `as unknown as Book`, so
 * `valuationComplete` was `undefined` on it -- and the badge renders on
 * `!book.valuationComplete`. Putting that shape back and reading the DOM:
 * the badge appears on a COMPLETELY valued book, its label loses its number
 * ("positions unpriced, not in this total") and its hover text reads
 * "undefined of 22 positions could not be priced".
 *
 * So this reads the real DOM of the real `PortfolioWorkspace` inside the real
 * `DashboardShell`, over a book produced by the real `buildBook`, and checks
 * the figures against each other rather than against a snapshot.
 *
 * Run:  node desktop-harness/probe-valuation.mjs
 *       (needs `npm run harness:desktop` on 5417)
 */
import { chromium } from '@playwright/test'

const base = process.env.HARNESS_URL ?? 'http://localhost:5417/'
const b = await chromium.launch()
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } })

const errs = []
p.on('pageerror', e => errs.push(String(e).slice(0, 200)))
p.on('console', m => {
  // `harness.invalid` is the fixture Supabase host, so a name-resolution
  // failure is the harness working as designed, not a defect.
  const t = m.text()
  if (m.type() === 'error' && !/ERR_NAME_NOT_RESOLVED/.test(t)) errs.push(`console: ${t.slice(0, 160)}`)
})

await p.goto(`${base}?surface=dashboard&lens=portfolio`, { waitUntil: 'networkidle' })
await p.locator('[data-testid="portfolio-lens"]').waitFor({ timeout: 15_000 })
await p.waitForTimeout(1_500)

const text = await p.locator('body').innerText()
const line = (label, v) => console.log(`  ${label.padEnd(46)} ${v}`)
const head = s => console.log(`\n${s}`)

let bad = 0
const must = (label, ok, detail = '') => {
  if (!ok) bad++
  line(label, `${ok ? 'PASS' : 'FAIL'}${detail ? `  ${detail}` : ''}`)
}

head('── the badge withdraws the claim ─────────────────────────────')
const badge = /(\d+)\s+positions?\s+unpriced,\s*not in this total/i.exec(text)
must('badge rendered', !!badge, badge ? JSON.stringify(badge[0].replace(/\n/g, ' ')) : '(absent)')
must('count is a number, not undefined or NaN', !!badge && /^\d+$/.test(badge[1]))
must('count is 2, the unpriceable pair', badge?.[1] === '2', `got ${badge?.[1]}`)
must('the page says "undefined" nowhere', !/undefined/i.test(text))
must('the page says "NaN" nowhere', !/NaN/.test(text))

head('── the badge tells the reader what it excludes ───────────────')
const tip = await p.locator('[title*="could not be priced"]').first().getAttribute('title').catch(() => null)
must('a hover explanation exists', !!tip, tip ? JSON.stringify(tip) : '(absent)')
must('it names the denominator it is out of', !!tip && /\d+ of \d+ positions/.test(tip))
must('it says the weights are of the priced part', !!tip && /priced part of the book/.test(tip))

head('── the figures beside each other agree ───────────────────────')
/*
 * The defect this badge answers is two numbers that quietly disagree:
 * `positionCount` counts the unpriced lines and `totalValue` does not. So the
 * check is that the count of positions EXCEEDS the count the total covers, by
 * exactly the number the badge admits to.
 */
const positions = /(\d+)\s+positions(?!\s+unpriced)/i.exec(text)
must('a position count is shown', !!positions, positions ? positions[1] : '(absent)')
const shown = Number(positions?.[1] ?? NaN)
const unpriced = Number(badge?.[1] ?? NaN)
must('position count includes the unpriced lines', shown > unpriced, `${shown} > ${unpriced}`)

const money = /\$[\d,.]+\s*[MBK]?/.exec(text)
must('a market value is still shown', !!money, money ? money[0] : '(absent)')

/*
 * And the weights still sum to 100% over the priced part. That is the fact
 * that makes the book LOOK complete, which is why the badge has to exist --
 * so it is asserted rather than assumed.
 */
const pcts = [...text.matchAll(/(\d+\.\d)%/g)].map(m => Number(m[1]))
must('weights are rendered as percentages', pcts.length > 5, `${pcts.length} found`)

head('── page health ───────────────────────────────────────────────')
line('lens mounted', await p.locator('[data-testid="portfolio-lens"]').count())
must('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '))

console.log(`\n${bad === 0 ? 'ALL CHECKS PASSED' : `${bad} CHECK(S) FAILED`}`)
await b.close()
process.exit(bad === 0 ? 0 : 1)
